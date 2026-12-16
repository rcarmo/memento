package graphdebug

import (
	"database/sql"
	"fmt"
	"testing"
)

// Generate the persisted pair matrix directly. Cache construction and vector
// inference aren't part of an overview request. Use the actual pair schema.
func semanticSnapshot(t testing.TB, count int, mixed, sparse bool) (*SnapshotService, []Node, OverviewOptions) {
	t.Helper()
	root, path := nodeDB(t)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`DELETE FROM concepts; DELETE FROM links; DELETE FROM concept_embeddings; DELETE FROM graph_metrics;
 CREATE INDEX chunk_source ON concept_embedding_chunks(concept_id,ordinal);
 CREATE INDEX link_source ON links(source_id);
 CREATE INDEX link_target ON links(target_id)`)
	exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<?)
 INSERT INTO concepts SELECT printf('%08x-0000-4000-8000-000000000000',i),printf('/group-%d/%d.md',i%3,i),'concept','Note '||i,'active','["test"]','now','main','Body','hash-'||i FROM seq`, count)
	exec(`INSERT INTO concept_embeddings(concept_id,status,model_id,dimensions,embedding_revision,model_revision,updated_at,embedding_text_hash)
 SELECT id,'ready','model',2,'rev-'||rowid,'checkpoint','now',content_hash FROM concepts;
 INSERT INTO concept_embedding_policy SELECT id,'test-policy' FROM concepts;
 INSERT INTO concept_embedding_chunks SELECT id,0,content_hash,'checkpoint','fixture',NULL,NULL FROM concepts;
 INSERT INTO semantic_graph_items(concept_id,document_hash,model_id,model_revision,dimensions,policy,algorithm)
 SELECT id,content_hash,'model','checkpoint',2,'test-policy','mean-normalized-chunks-v1' FROM concepts`)
	score := "1.0"
	if mixed {
		score = "((a.rowid*71+b.rowid*139)%1000)/1000.0"
	}
	exec(`INSERT INTO semantic_graph_pairs SELECT a.id,b.id,` + score + ` FROM concepts a JOIN concepts b ON a.id<b.id`)
	if !sparse {
		exec(`INSERT INTO links SELECT a.id,b.id,b.path,b.path,NULL,'internal','resolved','main','main' FROM concepts a JOIN concepts b ON b.rowid=1`)
	}
	s := NewSnapshotService(root, path, emptyControlDB(t))
	s.EmbeddingPolicy = "test-policy"
	nodes, err := s.Nodes(t.Context(), nil, count, nil, false)
	if err != nil || len(nodes) != count {
		t.Fatal(len(nodes), err)
	}
	return s, nodes, OverviewOptions{DirectNodeLimit: 2000, EdgeLimit: 12000, Semantic: SemanticConfig{Neighbours: 12, MinSimilarity: .75, NodeLimit: 2000, EdgeLimit: 1500}}
}

func BenchmarkSemanticEdges(b *testing.B) {
	for _, tc := range []struct {
		count int
		mixed bool
	}{{120, false}, {300, true}, {300, false}, {497, true}, {497, false}} {
		b.Run(fmt.Sprintf("nodes%d/mixed=%t", tc.count, tc.mixed), func(b *testing.B) {
			s, nodes, opts := semanticSnapshot(b, tc.count, tc.mixed, false)
			b.ReportAllocs()
			for b.Loop() {
				edges, err := s.SemanticEdges(b.Context(), nodes, Revisions{Repository: "main"}, opts.Semantic, opts.EdgeLimit)
				if err != nil || len(edges) == 0 || len(edges) > opts.Semantic.EdgeLimit {
					b.Fatal(len(edges), err)
				}
			}
		})
	}
}
func BenchmarkSemanticOverview(b *testing.B) {
	for _, sparse := range []bool{false, true} {
		b.Run(fmt.Sprintf("sparse=%t", sparse), func(b *testing.B) {
			s, _, opts := semanticSnapshot(b, 120, false, sparse)
			b.ReportAllocs()
			for b.Loop() {
				got, err := s.Overview(b.Context(), nil, opts)
				if err != nil || got.Metrics.MemoryCount != 120 || (got.Mode == "aggregated") != sparse {
					b.Fatal(got.Mode, got.Metrics, err)
				}
			}
		})
	}
}

// Exercise diagnostics on the whole permitted snapshot even when only a
// small page or a single selected memory is returned. No model is required.
func BenchmarkScopedGraph(b *testing.B) {
	s, nodes, opts := semanticSnapshot(b, 300, true, false)
	db, err := sql.Open("sqlite", s.DerivedDBPath)
	if err != nil {
		b.Fatal(err)
	}
	_, err = db.Exec(`DELETE FROM links; INSERT INTO links SELECT a.id,b.id,b.path,b.path,NULL,'internal','resolved','main','main' FROM concepts a JOIN concepts b ON (b.rowid-a.rowid+300)%300 BETWEEN 1 AND 6`)
	db.Close()
	if err != nil {
		b.Fatal(err)
	}
	opts.Semantic = SemanticConfig{}
	opts.DirectNodeLimit = 100
	b.Run("aggregate", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			got, e := s.Overview(b.Context(), nil, opts)
			if e != nil || got.Mode != "aggregated" || got.Metrics.ExplicitEdges != 1800 {
				b.Fatal(got.Mode, e)
			}
		}
	})
	b.Run("neighbours", func(b *testing.B) {
		o := NeighbourhoodOptions{Depth: 1, SemanticNodeLimit: 300, EdgeLimit: 12000, ExpansionNodeLimit: 50}
		b.ReportAllocs()
		for b.Loop() {
			got, e := s.Neighbourhood(b.Context(), nodes[0].ID, nil, o)
			if e != nil || len(got.Nodes) != 13 || got.Truncated {
				b.Fatal(len(got.Nodes), e)
			}
		}
	})
}
