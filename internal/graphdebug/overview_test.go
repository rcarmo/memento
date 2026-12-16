package graphdebug

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"os"
	"testing"

	"github.com/rcarmo/memento/internal/access"
)

func TestOverviewFixture(t *testing.T) {
	root, path := nodeDB(t)
	service := NewSnapshotService(root, path, fixtureControlDB(t))
	policy := access.EffectivePolicy{Principal: "reader", Roles: []string{"reader"}, ReadPrefixes: []string{"/"}, ProtectedReadPrefixes: []string{"/private/"}}
	got, err := service.Overview(context.Background(), &policy, OverviewOptions{DirectNodeLimit: 2000, EdgeLimit: 12000})
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Overview Overview `json:"overview"`
	}
	raw, err := os.ReadFile("../../testdata/parity/graph-snapshot-foundation.json")
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(fixture.Overview)
	if string(a) != string(b) {
		t.Fatal(string(a), string(b))
	}
}
func TestSemanticOverviewFixture(t *testing.T) {
	root, path := nodeDB(t)
	db, _ := sql.Open("sqlite", path)
	_, _ = db.Exec("UPDATE index_state SET value='main' WHERE key='semantic_embedding_revision'; DELETE FROM concept_embeddings")
	_, _ = db.Exec(`INSERT INTO concept_embeddings(concept_id,status,model_id,dimensions,embedding_revision,model_revision,updated_at,error_message,embedding_blob,embedding_norm) VALUES('5c8fd31c-35f4-4fb2-a9b7-dd2e5935443d','ready','model',2,'main','v1','now',NULL,?,NULL),('6d9fe42d-46a5-4fc3-b8c8-ee3f6046554e','ready','model',2,'main','v1','now',NULL,?,NULL)`, blob(1, 0), blob(.9, .1))
	seedGraphChunks(t, db)
	db.Close()
	service := NewSnapshotService(root, path, fixtureControlDB(t))
	policy := access.EffectivePolicy{Principal: "reader", Roles: []string{"reader"}, ReadPrefixes: []string{"/"}, ProtectedReadPrefixes: []string{"/private/"}}
	got, err := service.Overview(context.Background(), &policy, OverviewOptions{DirectNodeLimit: 2000, EdgeLimit: 12000, Semantic: SemanticConfig{Neighbours: 12, MinSimilarity: .5, NodeLimit: 300, EdgeLimit: 1500}})
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Overview Overview `json:"fresh_overview"`
	}
	raw, _ := os.ReadFile("../../testdata/parity/graph-snapshot-foundation.json")
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(fixture.Overview)
	if string(a) != string(b) {
		t.Fatal(string(a), string(b))
	}
}
func TestOverviewOrphanMetric(t *testing.T) {
	root, path := nodeDB(t)
	db, _ := sql.Open("sqlite", path)
	_, _ = db.Exec("DELETE FROM links")
	db.Close()
	service := NewSnapshotService(root, path, emptyControlDB(t))
	got, err := service.Overview(context.Background(), nil, OverviewOptions{DirectNodeLimit: 10, EdgeLimit: 10})
	if err != nil || got.Metrics.OrphanCount != 2 {
		t.Fatal(got, err)
	}
}
func TestSparseOverview(t *testing.T) {
	few := make([]Node, 4)
	if sparseOverview(few, nil) {
		t.Fatal("few")
	}
	many := make([]Node, 20)
	for i := range many {
		many[i].Orphan = true
	}
	if !sparseOverview(many, nil) {
		t.Fatal("sparse")
	}
	target := "b"
	edges := []Edge{}
	for i := 0; i < 5; i++ {
		edges = append(edges, Edge{Kind: "explicit", Target: &target})
	}
	if sparseOverview(many, edges) {
		t.Fatal("connected")
	}
}
func TestOverviewTruncated(t *testing.T) {
	root, path := nodeDB(t)
	service := NewSnapshotService(root, path, fixtureControlDB(t))
	policy := access.EffectivePolicy{Principal: "reader", Roles: []string{"reader"}, ReadPrefixes: []string{"/"}, ProtectedReadPrefixes: []string{"/private/"}}
	got, err := service.Overview(context.Background(), &policy, OverviewOptions{DirectNodeLimit: 1, EdgeLimit: 12000, RefreshMaxPaths: 2000})
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Overview Overview `json:"aggregated_overview"`
	}
	raw, _ := os.ReadFile("../../testdata/parity/graph-snapshot-foundation.json")
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	want := fixture.Overview
	if len(got.Clusters) != len(want.Clusters) {
		t.Fatal(got, want)
	}
	for i := range got.Clusters {
		a, b := got.Clusters[i].CoarsePosition, want.Clusters[i].CoarsePosition
		if math.Abs(a.X-b.X) > 1e-14 || math.Abs(a.Y-b.Y) > 1e-14 || math.Abs(a.Z-b.Z) > 1e-14 {
			t.Fatal(a, b)
		}
		got.Clusters[i].CoarsePosition = Position{}
		want.Clusters[i].CoarsePosition = Position{}
	}
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(want)
	if string(a) != string(b) {
		t.Fatal(string(a), string(b))
	}
}

func TestSparseOverviewReusesPermittedSnapshot(t *testing.T) {
	s, nodes, o := semanticSnapshot(t, 18, false, true)
	db, err := sql.Open("sqlite", s.DerivedDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// The second link is visible to the direct view, but not to a capped layout.
	if _, err = db.Exec(`INSERT INTO links SELECT a.id,b.id,b.path,b.path,NULL,'internal','resolved','main','main' FROM concepts a JOIN concepts b ON a.rowid=1 AND b.rowid IN (2,18)`); err != nil {
		t.Fatal(err)
	}
	base := s.open
	reads := 0
	s.open = func(ctx context.Context, path string) (*sql.DB, error) {
		if path == s.ControlDBPath {
			reads++
		}
		return base(ctx, path)
	}
	for _, cap := range []int{20, 5} {
		reads = 0
		o.RefreshMaxPaths = cap
		got, e := s.Overview(t.Context(), nil, o)
		if e != nil || got.Mode != "aggregated" || reads != 1 || got.Truncated != (cap < 18) || got.Metrics.MemoryCount != min(18, cap) || got.Metrics.ExplicitEdges != cap/20+1 {
			t.Fatal(cap, reads, got.Mode, got.Metrics, e)
		}
		if cap < 18 {
			for _, d := range got.Diagnostics {
				for _, id := range d.ConceptIDs {
					if id > nodes[cap-1].ID {
						t.Fatal("out-of-scope diagnostic", d)
					}
				}
			}
		}
	}
}
