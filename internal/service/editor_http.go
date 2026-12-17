package service

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"io"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/rcarmo/memento/internal/access"
	"github.com/rcarmo/memento/internal/control"
	"github.com/rcarmo/memento/internal/envelope"
	"github.com/rcarmo/memento/internal/repository"
	"github.com/rcarmo/memento/umcp"
)

//go:embed editor_static
var editorStatic embed.FS

type editorHTTP struct {
	navigation uiNavigation
	jobs       *Jobs
	sessions   *BrowserSessions
	readOnly   bool
}

func (h editorHTTP) authenticate(ctx context.Context, headers map[string]string) (*access.Principal, error) {
	principal, err := h.jobs.Identity.AuthenticateHeaders(ctx, headers)
	if headers["authorization"] != "" || h.sessions == nil || sessionCookie(headers) == "" {
		return principal, err
	}
	if !h.sessions.sameOrigin(headers) {
		return nil, nil
	}
	return h.sessions.Authenticate(ctx, headers)
}

// Only the application shell is public. Neither simulated graph identity nor
// client-supplied roles, metadata or arbitrary proposal changes are accepted.
func (h editorHTTP) handle(ctx context.Context, method, route string, headers map[string]string, body []byte) (*umcp.HTTPResponse, error) {
	if method == "GET" {
		file := strings.TrimPrefix(route, "/editor/")
		if route == "/editor" || file == "" || file == "proposals" {
			file = "index.html"
		}
		content, err := editorStatic.ReadFile("editor_static/" + file)
		if err != nil {
			return adminNotFound(), nil
		}
		if file == "index.html" {
			section := "editor"
			if route == "/editor/proposals" {
				section = "proposals"
			}
			content = h.navigation.page(content, section)
		}
		mime := graphStaticTypes[path.Ext(file)]
		if mime == "" {
			mime = "text/plain; charset=utf-8"
		}
		return &umcp.HTTPResponse{Status: 200, Body: content, ContentType: &mime, Headers: [][2]string{
			{"Cache-Control", "no-store"}, {"X-Content-Type-Options", "nosniff"}, {"Referrer-Policy", "no-referrer"},
			{"Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"},
		}}, nil
	}
	action, ok := strings.CutPrefix(route, "/editor/api/")
	if method != "POST" || !ok {
		return adminNotFound(), nil
	}
	principal, err := h.authenticate(ctx, headers)
	if err != nil {
		return nil, err
	}
	if principal == nil {
		return adminError("A valid bearer credential is required.", 401)
	}
	// Bound JSON string escaping as well as the decoded concept size below.
	if len(body) > 6*h.jobs.Controls.MaxConceptBytes+16384 {
		return adminError("Request too large.", 413)
	}
	var req *editorRequest
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if !utf8.Valid(body) || decoder.Decode(&req) != nil || req == nil || decoder.Decode(new(any)) != io.EOF {
		return adminError("Invalid editor request.", 400)
	}
	// A separate method name makes Jobs.run hold the transaction lock across
	// policy resolution, reading the checkout, checking main and creating a proposal.
	const job = "editor"
	result, err := h.jobs.Workers.Call(ctx, job, func(ctx context.Context) (any, error) {
		return h.jobs.run(ctx, *principal, nil, job, func(ctx context.Context, c *ProposalControls, actor ProposalActor) (map[string]any, SuccessOptions, error) {
			current, err := h.authenticate(ctx, headers)
			if err != nil {
				return nil, SuccessOptions{}, err
			}
			if current == nil || current.Name != actor.Policy.Principal {
				return nil, SuccessOptions{}, &Error{"forbidden", "Credential changed. Sign in again."}
			}
			return req.run(ctx, c, actor, action, h.readOnly)
		}, control.Connect)
	})
	if err != nil {
		return nil, err
	}
	if failure, ok := result.(envelope.Failure); ok {
		status := 400
		switch failure.ErrorClass {
		case "forbidden":
			status = 403
		case "conflict", "needs_rebase", "idempotency_conflict":
			status = 409
		case "derived_index_unavailable":
			status = 503
		case "not_found":
			status = 404
		}
		return adminJSON(failure, status)
	}
	// Worker admission failures (busy or indeterminate) are not domain envelopes.
	if _, ok := result.(map[string]any); ok {
		return adminJSON(result, 503)
	}
	return adminJSON(result, 200)
}

var errEditorUnchanged = &Error{"validation_error", "No changes after Markdown normalisation."}

type editorRequest struct {
	Query    string         `json:"query"`
	Mode     string         `json:"mode"`
	Path     string         `json:"path"`
	Cursor   *string        `json:"cursor"`
	Base     string         `json:"base_revision"`
	Body     *string        `json:"body"`
	Intent   string         `json:"intent"`
	ID       string         `json:"proposal_id"`
	Status   *string        `json:"status"`
	Version  *editorVersion `json:"version"`
	Decision string         `json:"decision"`
	Comment  string         `json:"comment"`
	Key      string         `json:"idempotency_key"`
}

func (r editorRequest) run(ctx context.Context, c *ProposalControls, actor ProposalActor, action string, readOnly bool) (map[string]any, SuccessOptions, error) {
	var opts SuccessOptions
	policy := actor.Policy
	if err := access.RequireRole(policy, "reader"); err != nil {
		return nil, opts, err
	}
	proposer := access.RequireRole(policy, "proposer") == nil
	repo := defaultProposalRepository()
	switch action {
	case "tree":
		if r.Path == "" {
			r.Path = "/"
		}
		if err := validateInventoryPrefix(r.Path); err != nil {
			return nil, opts, err
		}
		if !inventoryPrefixReadable(policy, r.Path) {
			return nil, opts, &Error{"forbidden", "No access to this directory."}
		}
		paths, err := c.inventoryPaths(policy, r.Path)
		return map[string]any{"paths": paths, "principal": policy.Principal, "proposer": proposer, "semantic": c.editorSemantic()}, opts, err
	case "search":
		return r.editorSearch(ctx, c, actor)
	case "files":
		if r.Path == "" {
			r.Path = "/"
		}
		files, options, err := c.Inventory(ctx, actor, r.Path, []string{"path", "title", "type"}, 100, r.Cursor)
		if err == nil {
			files["principal"] = policy.Principal
			files["proposer"] = proposer
		}
		return files, options, err
	case "history":
		data, err := c.listProposals(ctx, actor, r.Status, 30, r.Cursor, repo)
		return data, opts, err
	case "proposal":
		data, err := c.editorProposal(ctx, actor, r.ID, readOnly)
		return data, opts, err
	case "review", "apply", "rebase":
		return r.manageProposal(ctx, c, actor, action, readOnly)
	case "read", "diff", "propose", "audit":
	default:
		return nil, opts, &Error{"not_found", "Unknown editor action."}
	}
	if !strings.HasSuffix(r.Path, ".md") || repository.IsReservedBundlePath(r.Path) || !readable(policy, r.Path) {
		return nil, opts, &Error{"forbidden", "No access to this Markdown file."}
	}
	_, writeErr := access.AuthorizePath(policy, r.Path, "write")
	writable := writeErr == nil && proposer && !strings.HasPrefix(r.Path, "/trash/")
	if action == "read" {
		entry, err := repo.read(c.Queue.Paths.CurrentDir, r.Path)
		if err != nil {
			return nil, opts, err
		}
		doc := entry.Document
		meta, err := repository.SerializeCopiedConcept(repository.ConceptDocument{Frontmatter: doc.Frontmatter})
		if err != nil {
			return nil, opts, err
		}
		return map[string]any{"path": r.Path, "title": doc.Frontmatter.Title, "tags": doc.Frontmatter.Tags, "description": doc.Frontmatter.Description, "yaml": strings.TrimSpace(meta), "body": doc.Body, "editable": writable && !readOnly, "auditable": writable}, opts, nil
	}
	if !writable {
		return nil, opts, &Error{"forbidden", "Proposer role and write access required."}
	}
	revision, err := repo.main(c.Queue.Paths)
	if err != nil {
		return nil, opts, err
	}
	if revision != r.Base {
		return nil, opts, &Error{"conflict", "The repository changed. Copy your draft, reload the file and review the changes again."}
	}
	opts.RepoRevision = &revision
	if action == "audit" {
		return c.Audit(ctx, actor, AuditOptions{Path: &r.Path, Limit: 100, Cursor: r.Cursor})
	}
	if readOnly {
		return nil, opts, &Error{"forbidden", "This service is read-only."}
	}
	if r.Body == nil || len(*r.Body) > c.MaxConceptBytes {
		return nil, opts, &Error{"validation_error", "A Markdown body within the concept size limit is required."}
	}
	change := map[string]any{"kind": "patch", "path": r.Path, "body": repository.NormalizeConceptBody(*r.Body)}
	if action == "diff" {
		diff, err := (WorktreeMutator{MaxConceptBytes: c.MaxConceptBytes}).PreviewChanges(c.Queue.Paths.CurrentDir, []ProposalChange{change})
		if err != nil {
			return nil, opts, err
		}
		if diff == "" {
			return nil, opts, errEditorUnchanged
		}
		return map[string]any{"diff": diff}, opts, nil
	}
	// propose already builds the full diff. Reject no-ops without computing it twice.
	entry, err := repo.read(c.Queue.Paths.CurrentDir, r.Path)
	if err != nil {
		return nil, opts, err
	}
	if repository.NormalizeConceptBody(entry.Document.Body) == change["body"] {
		return nil, opts, errEditorUnchanged
	}
	intent := strings.TrimSpace(r.Intent)
	if intent == "" || len(intent) > 500 {
		return nil, opts, &Error{"validation_error", "Describe the change in 1–500 bytes."}
	}
	data, err := c.propose(ctx, actor, intent, revision, []any{change}, nil, repo)
	return data, opts, err
}
