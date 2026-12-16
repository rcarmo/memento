package service

import (
	"encoding/json"
	"testing"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/internal/control"
	"github.com/rcarmo/memento/internal/repository"
)

func editorDecision(t *testing.T, h editorHTTP, id, decision, key string) editorRequest {
	t.Helper()
	data := editorCall(t, h, "curator", "proposal", editorRequest{ID: id}, 200)["data"].(map[string]any)
	if data["can_review"] != true {
		t.Fatal("curator cannot review")
	}
	raw, _ := json.Marshal(data["version"])
	var version editorVersion
	if err := json.Unmarshal(raw, &version); err != nil {
		t.Fatal(err)
	}
	return editorRequest{ID: id, Version: &version, Decision: decision, Key: key, Comment: "Comment: " + decision}
}

func TestEditorQueue(t *testing.T) {
	h, base := editorFixture(t)
	body := "Edited Markdown"
	submission := editorRequest{Path: "/a.md", Base: base, Body: &body, Intent: "Clarify example"}
	created := editorCall(t, h, "writer", "propose", submission, 200)["data"].(map[string]any)["proposal"].(map[string]any)
	id := created["proposal_id"].(string)
	for _, who := range []string{"writer", "limited"} {
		data := editorCall(t, h, who, "proposal", editorRequest{ID: id}, 200)["data"].(map[string]any)
		if data["can_review"] != false {
			t.Fatal("exposed review", who)
		}
	}
	editorCall(t, h, "writer", "proposal", editorRequest{ID: "proposal"}, 403)
	queued := "submitted"
	for actor, n := range map[string]int{"writer": 1, "curator": 1, "limited": 0} {
		result := editorCall(t, h, actor, "history", editorRequest{Status: &queued}, 200)
		if len(result["data"].(map[string]any)["proposals"].([]any)) != n {
			t.Fatal(actor, result)
		}
	}
	approve := editorDecision(t, h, id, "approve", "approve")
	for _, who := range []string{"writer", "limited", "reader"} {
		editorCall(t, h, who, "review", approve, 403)
		editorCall(t, h, who, "apply", approve, 403)
	}
	h.readOnly = true
	editorCall(t, h, "curator", "review", approve, 403)
	h.readOnly = false
	editorCall(t, h, "curator", "apply", approve, 409)
	editorCall(t, h, "curator", "review", editorRequest{ID: id}, 400)
	bad := approve
	bad.ID = "unknown"
	bad.Version = &editorVersion{ID: bad.ID}
	editorCall(t, h, "curator", "review", bad, 404)
	bad = approve
	bad.Decision = "reject"
	bad.Comment = "   "
	editorCall(t, h, "curator", "review", bad, 400)
	bad.Decision = "delete"
	editorCall(t, h, "curator", "review", bad, 400)
	request := editorDecision(t, h, id, "request_changes", "request")
	first := editorCall(t, h, "curator", "review", request, 200)
	again := editorCall(t, h, "curator", "review", request, 200)
	if first["operation_id"] != again["operation_id"] || again["data"].(map[string]any)["replayed"] != true {
		t.Fatal("review duplicated")
	}
	request.Comment = "A different request"
	editorCall(t, h, "curator", "review", request, 409)
	editorCall(t, h, "curator", "apply", request, 409)
	editorCall(t, h, "curator", "review", approve, 409)
	reject := editorDecision(t, h, id, "reject", "reject")
	if reject.Version.Status != "draft" {
		t.Fatal(reject.Version)
	}
	// Keep the status and fixture timestamp identical: only event_id changes.
	editorCall(t, h, "curator", "review", editorDecision(t, h, id, "request_changes", "correction"), 200)
	editorCall(t, h, "curator", "review", reject, 409)
	editorCall(t, h, "curator", "review", editorDecision(t, h, id, "reject", "reject"), 200)
	approve = editorDecision(t, h, id, "approve", "approve")
	if approve.Version.Status != "rejected" {
		t.Fatal(approve.Version)
	}
	editorCall(t, h, "curator", "review", approve, 200)
	if revision, _ := repository.GetMainRevision(h.jobs.Controls.Queue.Paths); revision != base {
		t.Fatal("approval published")
	}
	publish := editorDecision(t, h, id, "", "publish")
	if publish.Version.Status != "approved" {
		t.Fatal(publish.Version)
	}
	editorCall(t, h, "limited", "apply", publish, 403)
	committed := editorCall(t, h, "curator", "apply", publish, 200)
	replay := editorCall(t, h, "curator", "apply", publish, 200)
	if replay["operation_id"] != committed["operation_id"] || replay["repo_revision"] != committed["repo_revision"] || committed["repo_revision"] == base {
		t.Fatal("publication replay failed")
	}
	publish.Key = "fresh"
	editorCall(t, h, "curator", "apply", publish, 409)
	saved := editorCall(t, h, "writer", "read", submission, 200)
	if saved["data"].(map[string]any)["body"] != body || saved["repo_revision"] != committed["repo_revision"] {
		t.Fatal(saved)
	}
	editorCall(t, h, "curator", "review", editorDecision(t, h, id, "reject", "terminal"), 409)
	other := editorDecision(t, h, "proposal", "approve", "other")
	if other.Version.Status != "conflicted" {
		t.Fatal(other.Version)
	}
	editorCall(t, h, "curator", "review", other, 409)
	editorCall(t, h, "curator", "rebase", other, 409)
}

func TestEditorRebase(t *testing.T) {
	h, base := editorFixture(t)
	c := h.jobs.Controls
	_, err := c.Queue.Proposals.Create(t.Context(), control.ProposalRequest{ProposalID: "new-doc", AuthorPrincipal: "writer", BaseRevision: base, Intent: "new", Patch: map[string]any{"changes": []any{map[string]any{"kind": "create", "path": "/other.md", "title": "New", "body": "New", "concept_type": "concept"}}}})
	if err != nil {
		t.Fatal(err)
	}
	old := editorDecision(t, h, "new-doc", "approve", "old")
	editorCall(t, h, "curator", "apply", editorDecision(t, h, "proposal", "", "publish"), 200)
	editorCall(t, h, "curator", "review", old, 409)
	req := editorDecision(t, h, "new-doc", "", "rebase")
	if req.Version.Status != "needs_rebase" {
		t.Fatal(req.Version)
	}
	c.Metadata, _ = NewModelsOffMetadata("standard")
	editorCall(t, h, "writer", "rebase", req, 403)
	c.Metadata, _ = NewModelsOffMetadata("compact")
	first := editorCall(t, h, "writer", "rebase", req, 200)
	again := editorCall(t, h, "writer", "rebase", req, 200)
	updated := editorDecision(t, h, "new-doc", "approve", "new")
	if first["operation_id"] != again["operation_id"] || updated.Version.Base != req.Version.Current || updated.Version.Status != "submitted" {
		t.Fatal(updated.Version)
	}
}

func TestEditorProposalFailures(t *testing.T) {
	for _, target := range []string{"operations", "proposal_events", "git"} {
		h, _ := editorFixture(t)
		c := h.jobs.Controls
		r := editorDecision(t, h, "proposal", "reject", "fail")
		if target == "git" {
			c.Queue.Paths.BareDir = t.TempDir()
		} else if _, err := c.Queue.Proposals.DB.Exec("DROP TABLE " + target); err != nil {
			t.Fatal(err)
		}
		actor := ProposalActor{Policy: access.EffectivePolicy{Principal: "curator", Roles: []string{"proposer", "curator", "reader"}, ReadPrefixes: []string{"/"}, WritePrefixes: []string{"/"}}}
		if _, _, err := r.manageProposal(t.Context(), c, actor, "review", false); err == nil {
			t.Fatal("failure hidden", target)
		}
	}
}
