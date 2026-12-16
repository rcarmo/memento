package service

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rcarmo/memento/internal/derived"
)

type editorTestEncoder struct{ runtimeSemanticClient }

func (editorTestEncoder) ModelInfo() derived.SemanticModelInfo {
	return derived.SemanticModelInfo{ModelID: "test", Dimensions: 2, Revision: "test"}
}
func (editorTestEncoder) Embed(text string) ([]float32, error) {
	if strings.Contains(text, "recovery") || strings.Contains(text, "WAL") || strings.Contains(text, "Node 003") {
		return []float32{0, 1}, nil
	}
	return []float32{1, 0}, nil
}

func TestEditorSearch(t *testing.T) {
	h, base := editorFixture(t)
	ctx := t.Context()
	c := h.jobs.Controls
	c.Index = nil
	for _, action := range []string{"tree", "search"} {
		editorCall(t, h, "invalid", action, struct{}{}, 401)
		editorCall(t, h, "agent", action, struct{}{}, 403)
		editorCall(t, h, "reader", action, []byte(`{"principal":"curator"}`), 400)
	}
	for _, q := range []editorRequest{{Mode: "semantic", Query: " "}, {Mode: "hybrid", Query: "text"}, {Mode: "lexical", Query: "a\x00b"}, {Mode: "lexical", Query: strings.Repeat("€", 513)}} {
		editorCall(t, h, "reader", "search", q, 400)
	}
	editorCall(t, h, "reader", "tree", editorRequest{Path: "/../"}, 400)
	editorCall(t, h, "reader", "tree", editorRequest{Path: "/private/"}, 403)
	q := editorRequest{Mode: "lexical", Query: "target"}
	editorCall(t, h, "reader", "search", q, 503)
	files := map[string]string{}
	paths := []string{"/a.md"}
	for i, path := range []string{"/notes/logs.md", "/private/secret.md", "/other.md"} {
		text := strings.Replace(mutationConcept, "12345678", fmt.Sprintf("%08d", i+1), 1)
		if i != 2 {
			text += "Restore from WAL\n"
		}
		if i == 1 {
			text += "classified\n"
		}
		files[path] = text
		paths = append(paths, path)
	}
	installMutationFiles(t, c.Queue.Paths.CurrentDir, files)
	index := &derived.Index{Path: filepath.Join(t.TempDir(), "derived.db"), DeferEmbeddings: true}
	if err := index.Rebuild(ctx, c.Queue.Paths.CurrentDir, base); err != nil {
		t.Fatal(err)
	}
	c.Index = index
	h.readOnly = true
	call := func(action string, req editorRequest) map[string]any {
		reply := editorCall(t, h, "reader", action, req, 200)
		raw, _ := json.Marshal(reply)
		if strings.Contains(string(raw), "private") || strings.Contains(string(raw), "classified") || reply["repo_revision"] != base {
			t.Fatal(string(raw))
		}
		return reply["data"].(map[string]any)
	}
	tree := call("tree", editorRequest{})
	if tree["semantic"] != false || len(tree["paths"].([]any)) != 3 || len(call("tree", editorRequest{Path: "/notes/"})["paths"].([]any)) != 1 {
		t.Fatal(tree)
	}
	for _, cursor := range []string{"offset:-1", "x:1", "offset:2147483648"} {
		q.Cursor = &cursor
		editorCall(t, h, "reader", "search", q, 400)
	}
	offset := "offset:1"
	q.Cursor = &offset
	if hits := call("search", q)["results"].([]any); len(hits) != 2 || hits[0].(map[string]any)["score"] != nil {
		t.Fatal(hits)
	}
	q.Cursor = nil
	q.Query = "classified"
	if hits := call("search", q)["results"].([]any); len(hits) != 0 {
		t.Fatal(hits)
	}
	q.Query = "WAL"
	if hits := call("search", q)["results"].([]any); len(hits) != 1 || hits[0].(map[string]any)["path"] != "/notes/logs.md" {
		t.Fatal(hits)
	}
	q.Query = "recovery"
	q.Mode = "semantic"
	editorCall(t, h, "reader", "search", q, 503)
	c.SemanticClient = editorTestEncoder{}
	if hits := call("search", q)["results"].([]any); len(hits) != 0 {
		t.Fatal(hits)
	}
	if err := index.RefreshEmbeddingPaths(ctx, base, paths, derived.SemanticRefreshConfig{ModelID: "test", Dimensions: 2, MaxInputChars: 4096, MaxBatch: 4}, c.SemanticClient); err != nil {
		t.Fatal(err)
	}
	hits := call("search", q)["results"].([]any)
	if call("tree", editorRequest{})["semantic"] != true || len(hits) != 3 || hits[0].(map[string]any)["path"] != "/notes/logs.md" || hits[0].(map[string]any)["score"].(float64) < .999 {
		t.Fatal(hits)
	}
	db, err := derived.Connect(ctx, index.Path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`UPDATE concepts SET path='/log.md' WHERE path='/a.md'`); err != nil {
		t.Fatal(err)
	}
	q.Mode = "lexical"
	q.Query = "target"
	editorCall(t, h, "reader", "search", q, 503)
	if err := index.SetRepoRevision(ctx, "later"); err != nil {
		t.Fatal(err)
	}
	editorCall(t, h, "reader", "search", q, 409)
	c.Queue.Paths.BareDir = t.TempDir()
	if _, err := h.handle(ctx, "POST", "/editor/api/search", map[string]string{"authorization": "Bearer reader"}, []byte(`{"mode":"lexical","query":"target"}`)); err == nil {
		t.Fatal("missing checkout")
	}
}
