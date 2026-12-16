package service

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/internal/repository"
)

func editorFixture(t *testing.T) (editorHTTP, string) {
	t.Helper()
	jobs, base := jobsTest(t)
	roles := []string{"reader", "proposer"}
	all := []string{"/"}
	curator := []string{"reader", "proposer", "curator"}
	config := access.AuthorizationConfig{ProtectedReadPrefixes: []string{"/private/"}, Principals: map[string]access.NamespacePolicy{
		"writer":  {Roles: roles, ReadPrefixes: all, WritePrefixes: all},
		"curator": {Roles: curator, ReadPrefixes: all, WritePrefixes: all},
		"limited": {Roles: curator, ReadPrefixes: all, WritePrefixes: []string{"/own/"}},
		"reader":  {Roles: []string{"reader"}, ReadPrefixes: all},
		"agent":   {Roles: []string{"proposer"}, ReadPrefixes: all},
	}}
	jobs.Controls.Metadata, _ = NewModelsOffMetadata("compact")
	tokens := []BearerPrincipal{}
	for name, p := range config.Principals {
		tokens = append(tokens, BearerPrincipal{name, access.Principal{Name: name, Roles: p.Roles}})
	}
	jobs.Identity, _ = NewIdentity(tokens, config, nil, nil)
	return editorHTTP{jobs: jobs}, base
}

func editorCall(t *testing.T, h editorHTTP, actor, action string, payload any, status int) map[string]any {
	t.Helper()
	raw, ok := payload.([]byte)
	if !ok {
		raw, _ = json.Marshal(payload)
	}
	res, err := h.handle(t.Context(), "POST", "/editor/api/"+action, map[string]string{"authorization": "Bearer " + actor, "x-memento-simulated-principal": "writer"}, raw)
	if err != nil {
		t.Fatal(action, err)
	}
	if res.Status != status {
		t.Fatalf("%s: wanted %d, got %d: %s", action, status, res.Status, res.Body)
	}
	var data map[string]any
	if err = json.Unmarshal(res.Body, &data); err != nil {
		t.Fatal(err)
	}
	return data
}
func TestEditorHTTP(t *testing.T) {
	h, base := editorFixture(t)
	ctx := t.Context()
	for _, path := range []string{"/editor", "/editor/", "/editor/proposals", "/editor/proposals.js", "/editor/editor.js", "/editor/api.js", "/editor/editor.css", "/editor/search.js", "/editor/vendor/trees.js", "/editor/vendor/Trees-LICENSE.txt", "/editor/vendor/codemirror.js", "/editor/vendor/CodeMirror-LICENSE.txt"} {
		res, err := h.handle(ctx, "GET", path, nil, nil)
		if err != nil || res.Status != 200 || len(res.Body) == 0 || res.Headers[0][1] != "no-store" {
			t.Fatal(path, err)
		}
	}
	for _, path := range []string{"/editor/../admin_static/app.js", "/editor/api/read", "/editor/unknown"} {
		res, _ := h.handle(ctx, "GET", path, nil, nil)
		if res.Status != 404 {
			t.Fatal(path)
		}
	}
	if res, _ := h.handle(ctx, "PUT", "/editor", nil, nil); res.Status != 404 {
		t.Fatal(res.Status)
	}
	editorCall(t, h, "invalid", "files", struct{}{}, 401)
	for _, raw := range []string{"null", "[]", "{", "{}{}", "\xff", `{"principal":"admin"}`, `{"changes":[]}`} {
		editorCall(t, h, "writer", "files", []byte(raw), 400)
	}
	editorCall(t, h, "writer", "read", make([]byte, 500000), 413)
	editorCall(t, h, "agent", "files", struct{}{}, 403)
	editorCall(t, h, "writer", "unknown", struct{}{}, 404)
	editorCall(t, h, "reader", "history", struct{}{}, 403)
	editorCall(t, h, "writer", "files", editorRequest{Path: "/../"}, 400)
	files := editorCall(t, h, "writer", "files", struct{}{}, 200)["data"].(map[string]any)
	if files["principal"] != "writer" || files["proposer"] != true || len(files["entries"].([]any)) != 1 {
		t.Fatal(files)
	}
	for _, path := range []string{"/log.md", "/index.md", "/a.txt", "/private/x.md", "/.assets/x.md", "/../a.md", "a.md"} {
		for _, action := range []string{"read", "diff", "audit", "propose"} {
			editorCall(t, h, "writer", action, editorRequest{Path: path}, 403)
		}
	}
	body := "# Edited\n\n**bold**\n"
	r := editorRequest{Path: "/a.md", Base: base, Body: &body, Intent: "Clarify example"}
	for _, action := range []string{"audit", "diff", "propose"} {
		editorCall(t, h, "reader", action, r, 403)
	}
	reader := editorCall(t, h, "reader", "read", r, 200)["data"].(map[string]any)
	if reader["editable"] != false || reader["auditable"] != false {
		t.Fatal(reader)
	}
	saved := editorCall(t, h, "writer", "read", r, 200)
	doc := saved["data"].(map[string]any)
	if doc["editable"] != true || saved["repo_revision"] != base || !strings.Contains(doc["yaml"].(string), "updated_by: original") {
		t.Fatal(saved)
	}
	audit := editorCall(t, h, "writer", "audit", r, 200)["data"].(map[string]any)
	if len(audit["issues"].([]any)) != 1 {
		t.Fatal(audit)
	}
	h.readOnly = true
	editorCall(t, h, "writer", "propose", r, 403)
	if editorCall(t, h, "writer", "read", r, 200)["data"].(map[string]any)["editable"] != false {
		t.Fatal("read only")
	}
	h.readOnly = false
	editorCall(t, h, "writer", "propose", editorRequest{Path: "/a.md", Base: base}, 400)
	editorCall(t, h, "writer", "propose", editorRequest{Path: "/a.md", Base: base, Body: &body}, 400)
	same := doc["body"].(string) + "  \n"
	for _, action := range []string{"diff", "propose"} {
		editorCall(t, h, "writer", action, editorRequest{Path: r.Path, Base: base, Body: &same, Intent: r.Intent}, 400)
		editorCall(t, h, "writer", action, editorRequest{Path: "/missing.md", Base: base, Body: &body, Intent: r.Intent}, 400)
	}
	editorCall(t, h, "writer", "read", editorRequest{Path: "/missing.md"}, 400)
	diff := editorCall(t, h, "writer", "diff", r, 200)["data"].(map[string]any)["diff"].(string)
	if !strings.Contains(diff, "+# Edited") || !strings.Contains(diff, "-[target]") {
		t.Fatal(diff)
	}
	result := editorCall(t, h, "writer", "propose", r, 200)["data"].(map[string]any)["proposal"].(map[string]any)
	if result["author_principal"] != "writer" || result["status"] != "submitted" || result["diff"] != diff || result["base_revision"] != base {
		t.Fatal(result)
	}
	id := result["proposal_id"].(string)
	detail := editorCall(t, h, "writer", "proposal", editorRequest{ID: id}, 200)["data"].(map[string]any)["proposal"].(map[string]any)
	if detail["status"] != "submitted" || detail["proposal_id"] != id {
		t.Fatal(detail)
	}
	history := editorCall(t, h, "writer", "history", struct{}{}, 200)["data"].(map[string]any)
	if len(history["proposals"].([]any)) != 1 {
		t.Fatal(history)
	}
	if got := editorCall(t, h, "writer", "read", r, 200); got["repo_revision"] != base || got["data"].(map[string]any)["body"] != doc["body"] {
		t.Fatal("proposal modified checkout")
	}
	// Publish the independent pre-approved fixture proposal and reject this stale draft.
	actor := ProposalActor{Policy: access.EffectivePolicy{Principal: "curator", Roles: []string{"curator"}, ReadPrefixes: []string{"/"}, WritePrefixes: []string{"/"}}}
	if _, err := h.jobs.Controls.Apply(ctx, actor, "proposal", base, "editor-race"); err != nil {
		t.Fatal(err)
	}
	detail = editorCall(t, h, "writer", "proposal", editorRequest{ID: id}, 200)["data"].(map[string]any)["proposal"].(map[string]any)
	if detail["status"] != "conflicted" || len(detail["history"].([]any)) == 0 {
		t.Fatal(detail)
	}
	for _, action := range []string{"diff", "audit", "propose"} {
		editorCall(t, h, "writer", action, r, 409)
	}
	if n := len(tableRows(t, h.jobs.Controls.Queue.Proposals.DB, "SELECT proposal_id FROM proposals")); n != 2 {
		t.Fatalf("stale submission persisted: %d rows", n)
	}
}

func TestEditorFailures(t *testing.T) {
	h, base := editorFixture(t)
	ctx := t.Context()
	h.jobs.Workers.SetExecuteBusy(true)
	editorCall(t, h, "writer", "files", struct{}{}, 503)
	h.jobs.Workers.SetExecuteBusy(false)
	c := h.jobs.Controls
	if err := os.WriteFile(filepath.Join(c.Queue.Paths.CurrentDir, "no-status.md"), []byte(strings.Replace(mutationConcept, "status: active\n", "", 1)), 0600); err != nil {
		t.Fatal(err)
	}
	editorCall(t, h, "writer", "read", editorRequest{Path: "/no-status.md"}, 400)
	c.Queue.Paths.BareDir = t.TempDir()
	if _, err := h.handle(ctx, "POST", "/editor/api/diff", map[string]string{"authorization": "Bearer writer"}, []byte(`{"path":"/a.md"}`)); err == nil {
		t.Fatal("missing Git store", base)
	}
	h.jobs.Identity.managed = identityStore{authErr: errors.New("offline")}
	if _, err := h.handle(ctx, "POST", "/editor/api/files", map[string]string{"authorization": "Bearer writer"}, nil); err == nil {
		t.Fatal("authentication failure hidden")
	}
}

func TestEditorLiveAccess(t *testing.T) {
	for _, failure := range []bool{false, true} {
		h, base := editorFixture(t)
		ctx := t.Context()
		store, err := access.OpenStore(ctx, h.jobs.Controls.Queue.Proposals.DB, "synthetic")
		if err != nil {
			t.Fatal(err)
		}
		_, credential, err := store.Create(ctx, "bootstrap", "writer", []string{"reader", "proposer"}, []string{"/"}, []string{"/"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		h.jobs.Identity.managed = store
		body := "changed"
		r := editorRequest{Path: "/a.md", Base: base, Body: &body, Intent: "Update"}
		editorCall(t, h, credential, "diff", r, 200)
		// Invalidate the credential while the worker waits to enter the repository lock.
		done := make(chan error, 1)
		err = repository.WithTransactionLock(ctx, h.jobs.Controls.Queue.Paths, func() error {
			go func() {
				raw, _ := json.Marshal(r)
				response, err := h.handle(ctx, "POST", "/editor/api/propose", map[string]string{"authorization": "Bearer " + credential}, raw)
				if failure && err == nil || !failure && (err != nil || response.Status != 403) {
					done <- errors.New("queued request was not rejected")
					return
				}
				done <- nil
			}()
			until := time.Now().Add(5 * time.Second)
			for !h.jobs.Workers.ExecuteBusy() {
				if time.Now().After(until) {
					return errors.New("worker did not start")
				}
				time.Sleep(time.Millisecond)
			}
			if failure {
				return h.jobs.Controls.Queue.Proposals.DB.Close()
			}
			_, err := store.Revoke(ctx, "bootstrap", "writer")
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if err = <-done; err != nil {
			t.Fatal(err)
		}
		if !failure {
			editorCall(t, h, credential, "read", r, 401)
		}
	}
}
