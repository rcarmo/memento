package service

import (
	"context"
	"strconv"
	"strings"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/internal/control"
)

// A revision alone cannot distinguish competing reviews. Status can cycle,
// and two reviews can have the same timestamp. The newest append-only event
// distinguishes those cases; send it as a decimal string for JS clients.
type editorVersion struct {
	ID      string `json:"id"`
	Status  string `json:"status"`
	Base    string `json:"base"`
	Current string `json:"current"`
	Event   string `json:"event"`
}

// Rebase is an execute-only operation on the current catalogues.
func (c *ProposalControls) editorRebaseEnabled() bool {
	return c.Metadata != nil && c.Metadata.Catalog != nil && c.Metadata.Catalog.execute
}

func (c *ProposalControls) editorProposal(ctx context.Context, actor ProposalActor, id string, readOnly bool) (map[string]any, error) {
	data, err := c.getProposal(ctx, actor, id, "detailed", defaultProposalRepository())
	if err != nil {
		return nil, err
	}
	p := data["proposal"].(map[string]any)
	version := editorVersion{ID: id, Status: p["status"].(string), Base: p["base_revision"].(string), Current: p["current_revision"].(string)}
	if history := p["history"].([]any); len(history) > 0 {
		version.Event = strconv.FormatInt(history[0].(map[string]any)["event_id"].(int64), 10)
	}
	data["version"] = version
	// getProposal has already normalised this immutable patch and checked all
	// read grants. Control actions also require writes on every affected path.
	changes, validationErr := NormalizeProposalChanges(p["changes"].([]any))
	writable := !readOnly && validationErr == nil && ValidateChangeAuthorization(actor.Policy, changes, "write") == nil
	data["can_propose"] = writable
	data["can_review"] = writable && access.RequireRole(actor.Policy, "curator") == nil
	data["can_rebase"] = writable && c.editorRebaseEnabled()
	return data, nil
}

// Called only under Jobs.run's repository lock. Reuse the service's review,
// rebase and publication pipelines, including their principal-scoped journals.
func (r editorRequest) manageProposal(ctx context.Context, c *ProposalControls, actor ProposalActor, action string, readOnly bool) (map[string]any, SuccessOptions, error) {
	var opts SuccessOptions
	canManage := access.RequireRole(actor.Policy, "curator") == nil
	if action == "rebase" {
		canManage = c.editorRebaseEnabled()
	}
	if readOnly || !canManage || access.RequireRole(actor.Policy, "proposer") != nil {
		return nil, opts, &Error{"forbidden", "This action is not permitted for this account or service."}
	}
	if r.Version == nil || r.Version.ID != r.ID || r.ID == "" || len(r.Key) > 128 || strings.TrimSpace(r.Key) == "" {
		return nil, opts, &Error{"validation_error", "A proposal version and unique operation key are required."}
	}
	args := map[string]any{"proposal_id": r.ID, "idempotency_key": r.Key, "expected_revision": r.Version.Current}
	if action == "review" {
		if (r.Decision != "approve" && r.Decision != "reject" && r.Decision != "request_changes") || len(r.Comment) > 4000 || (r.Decision != "approve" && strings.TrimSpace(r.Comment) == "") {
			return nil, opts, &Error{"validation_error", "Choose a review decision. Explain rejections and requested changes in the comment."}
		}
		args["decision"], args["comment"] = r.Decision, r.Comment
	}
	record, err := c.Queue.Proposals.Get(ctx, r.ID)
	if err != nil {
		return nil, opts, err
	}
	if err = RequireProposalAccess(actor.Policy, record, true); err != nil {
		return nil, opts, err
	}
	method := "memory_proposal_" + action
	previous, err := (control.Operations{DB: c.Queue.Proposals.DB}).ByIdempotency(ctx, actor.Policy.Principal, r.Key)
	if err != nil {
		return nil, opts, err
	}
	if previous != nil {
		// Only an already committed operation may bypass the freshness check.
		// The domain handler verifies the original request before replaying it.
		if previous.ToolName != method || previous.State != control.Succeeded || (action == "apply" && record.Status != control.Applied) {
			return nil, opts, &Error{"conflict", "Operation key already in use. Reconcile this operation before continuing."}
		}
	} else {
		revision, err := defaultProposalRepository().main(c.Queue.Paths)
		if err != nil {
			return nil, opts, err
		}
		var event string
		if err = c.Queue.Proposals.DB.QueryRowContext(ctx, "SELECT coalesce(cast(max(event_id) AS TEXT),'') FROM proposal_events WHERE proposal_id=?", r.ID).Scan(&event); err != nil {
			return nil, opts, err
		}
		current := editorVersion{ID: r.ID, Status: string(record.Status), Base: record.BaseRevision, Current: revision, Event: event}
		if current != *r.Version {
			return nil, opts, &Error{"conflict", "This proposal or the repository changed. Refresh and review the current diff."}
		}
	}
	return runProposalTool(ctx, c, actor, method, args)
}
