package derived

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rcarmo/memento/internal/access"
)

// Isolate SQLite retrieval and ranking from the separately measured encoder.
// Half the corpus is protected; six chunks per concept exercise late matches
// and the repeated metadata carried with each vector.
func BenchmarkSearchSemanticScoped(b *testing.B) {
	ctx := b.Context()
	info := SemanticModelInfo{"bench", 384, "bench"}
	index := &Index{Path: filepath.Join(b.TempDir(), "derived.sqlite")}
	if err := index.withCore(ctx, true, func(ContentStore) error { return nil }); err != nil {
		b.Fatal(err)
	}
	db, err := Connect(ctx, index.Path)
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	query := make([]float32, 384)
	query[0] = 1
	match := semanticBlob(query...)
	other := make([]float32, 384)
	other[1] = 1
	miss := semanticBlob(other...)
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		b.Fatal(err)
	}
	defer tx.Rollback()
	for _, sql := range []string{chunkSchema, `UPDATE index_state SET value='bench' WHERE key IN ('repo_revision','index_revision')`} {
		if _, err = tx.Exec(sql); err != nil {
			b.Fatal(err)
		}
	}
	for i := range 800 {
		ns := "/projects/"
		if i%2 != 0 {
			ns = "/private/"
		}
		id := fmt.Sprintf("item-%04d", i)
		path := ns + id + ".md"
		if _, err = tx.Exec(`INSERT INTO concepts(id,path,type,title,status,tags_json,aliases_json,body,content_hash,updated_at,repo_revision) VALUES(?,?,'concept',?,'active','["bench","scope"]','[]','','h','now','bench')`, id, path, id); err != nil {
			b.Fatal(err)
		}
		if _, err = tx.Exec(`INSERT INTO concept_embeddings VALUES(?,?,'h','bench',384,'bench','ready','bench',?,1,'now',NULL)`, id, path, miss); err != nil {
			b.Fatal(err)
		}
		if _, err = tx.Exec(`INSERT INTO concept_embedding_policy VALUES(?,?)`, id, ChunkPolicy(info, 4096)); err != nil {
			b.Fatal(err)
		}
		for n := range 6 {
			blob := miss
			if n == 5 && i >= 760 {
				blob = match
			}
			if _, err = tx.Exec(`INSERT INTO concept_embedding_chunks VALUES(?,?,'h','bench',?,?,1)`, id, n, strings.Repeat("Longer example passage with a few relevant technical terms. ", 19), blob); err != nil {
				b.Fatal(err)
			}
		}
	}
	if err = tx.Commit(); err != nil {
		b.Fatal(err)
	}
	client := &semanticChunkClientStub{semanticClientStub: semanticClientStub{info: info, vector: query}}
	opts := SemanticSearchOptions{SearchOptions: SearchOptions{Query: "technical terms", Syntax: "plain", Limit: 20}}
	policy := access.EffectivePolicy{ReadPrefixes: []string{"/"}, ProtectedReadPrefixes: []string{"/private/"}}
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		page, err := index.SearchSemantic(ctx, policy, opts, client)
		if err != nil || len(page.Results) != 20 || page.Results[0].Path != "/projects/item-0760.md" || page.Results[19].Path != "/projects/item-0798.md" || page.Results[0].Score != 1 || page.NextCursor == nil {
			b.Fatal(page, err)
		}
	}
}
