package service

import (
	"context"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/rcarmo/memento/internal/repository"
)

func (c *ProposalControls) editorSemantic() bool {
	_, ok := c.Index.(SemanticReadIndex)
	return ok && c.SemanticClient != nil
}

// Unlike the MCP default, an explicit Semantic selection must never silently
// show lexical results. No client-supplied policy, FTS expression or SQL limit.
func (r editorRequest) editorSearch(ctx context.Context, c *ProposalControls, actor ProposalActor) (map[string]any, SuccessOptions, error) {
	var opts SuccessOptions
	query := strings.TrimSpace(r.Query)
	if (r.Mode != "lexical" && r.Mode != "semantic") || query == "" || utf8.RuneCountInString(query) > 512 || strings.ContainsRune(query, 0) {
		return nil, opts, &Error{"validation_error", "Choose full text or semantic search and enter 1–512 characters."}
	}
	if r.Cursor != nil {
		raw, ok := strings.CutPrefix(*r.Cursor, "offset:")
		if _, err := strconv.ParseUint(raw, 10, 31); !ok || err != nil {
			return nil, opts, &Error{"validation_error", "Invalid search cursor."}
		}
	}
	if r.Mode == "semantic" && !c.editorSemantic() {
		return nil, opts, &Error{"derived_index_unavailable", "Semantic search is unavailable. Try full text."}
	}
	data, opts, err := c.Search(ctx, actor, query, nil, 20, r.Cursor, &r.Mode, "plain")
	if err != nil {
		return nil, opts, err
	}
	// Do not display snippets from a superseded checkout, e.g. after a move
	// into a protected namespace. Opening a hit rechecks the saved file.
	revision, err := defaultProposalRepository().main(c.Queue.Paths)
	if err != nil {
		return nil, opts, err
	}
	if revision != *opts.IndexRevision || revision != *opts.RepoRevision {
		return nil, opts, &Error{"conflict", "The search index is catching up. Try again shortly."}
	}
	// Recheck at the output boundary and omit corpus-wide lexical scores.
	for _, item := range data["results"].([]any) {
		hit := item.(map[string]any)
		path := hit["path"].(string)
		if !strings.HasSuffix(path, ".md") || strings.HasPrefix(path, "/trash/") || repository.IsReservedBundlePath(path) || !readable(actor.Policy, path) {
			return nil, opts, &Error{"derived_index_unavailable", "Search results could not be verified."}
		}
		if r.Mode == "lexical" {
			delete(hit, "score")
		}
	}
	return data, opts, nil
}
