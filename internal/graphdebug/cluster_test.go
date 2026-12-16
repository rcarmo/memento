package graphdebug

import (
	"context"
	"encoding/json"
	"github.com/rcarmo/memento/internal/access"
	"math"
	"os"
	"testing"
)

func TestClusterExpansionFixture(t *testing.T) {
	root, path := nodeDB(t)
	s := NewSnapshotService(root, path, fixtureControlDB(t))
	policy := &access.EffectivePolicy{Principal: "reader", Roles: []string{"reader"}, ReadPrefixes: []string{"/"}, ProtectedReadPrefixes: []string{"/private/"}}
	o := ClusterOptions{RefreshMaxPaths: 2000, EdgeLimit: 12000, ExpansionNodeLimit: 1, ClusterLimit: 1, Semantic: SemanticConfig{Neighbours: 12, MinSimilarity: .75, NodeLimit: 300, EdgeLimit: 1500}}
	got, err := s.ExpandCluster(context.Background(), "cluster:overflow", policy, o)
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Expansion ClusterExpansion `json:"cluster_expansion"`
	}
	raw, _ := os.ReadFile("../../testdata/parity/graph-snapshot-foundation.json")
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	a, b := got.ParentPosition, fixture.Expansion.ParentPosition
	if math.Abs(a.X-b.X) > 1e-14 || math.Abs(a.Y-b.Y) > 1e-14 || math.Abs(a.Z-b.Z) > 1e-14 {
		t.Fatal(a, b)
	}
	// Truncation is now explicit; remaining fields retain the reference contract.
	if !got.Truncated {
		t.Fatal("pagination must report incomplete display")
	}
	got.Truncated = false
	got.ParentPosition = Position{}
	fixture.Expansion.ParentPosition = Position{}
	// Diagnostics are additive and tested by TestFreshSelectionDiagnostics.
	if len(got.Diagnostics) == 0 {
		t.Fatal("missing scoped diagnostics")
	}
	got.Diagnostics = nil
	ga, _ := json.Marshal(got)
	fa, _ := json.Marshal(fixture.Expansion)
	if string(ga) != string(fa) {
		t.Fatal(string(ga), string(fa))
	}
}
func TestClusterExpansionGuards(t *testing.T) {
	root, path := nodeDB(t)
	s := NewSnapshotService(root, path, emptyControlDB(t))
	if _, err := s.ExpandCluster(context.Background(), "x", nil, ClusterOptions{Cursor: -1}); err == nil {
		t.Fatal("cursor")
	}
	o := ClusterOptions{RefreshMaxPaths: 10, EdgeLimit: 10, ExpansionNodeLimit: 1, ClusterLimit: 10, Semantic: SemanticConfig{NodeLimit: 10, EdgeLimit: 10, Neighbours: 1}}
	if _, err := s.ExpandCluster(context.Background(), "missing", nil, o); err == nil {
		t.Fatal("cluster")
	}
	overview, _ := s.Overview(context.Background(), nil, OverviewOptions{DirectNodeLimit: 1, EdgeLimit: 10, RefreshMaxPaths: 10, ClusterLimit: 10})
	got, err := s.ExpandCluster(context.Background(), overview.Clusters[0].ID, nil, ClusterOptions{Cursor: 99, RefreshMaxPaths: 10, EdgeLimit: 10, ExpansionNodeLimit: 1, ClusterLimit: 10})
	if err != nil || len(got.Nodes) != 0 || got.NextCursor != nil {
		t.Fatal(got, err)
	}
}

func TestExpandedClusterRanksWithinPage(t *testing.T) {
	s, n, opts := semanticSnapshot(t, 12, false, true)
	// A global 2-link budget would be used up by the lowest pair IDs outside
	// this group. The page itself has three members and three eligible pairs.
	opts.DirectNodeLimit = 3
	opts.Semantic.NodeLimit = 3
	opts.Semantic.EdgeLimit = 2
	opts.ClusterLimit = 10
	overview, err := s.Overview(t.Context(), nil, opts)
	if err != nil || len(overview.Clusters) != 3 || overview.SemanticNodeLimit != 3 {
		t.Fatal(err, len(overview.Clusters))
	}
	id := overview.Clusters[2].ID
	detail, err := s.ExpandCluster(t.Context(), id, nil, ClusterOptions{RefreshMaxPaths: 12, EdgeLimit: 10, ExpansionNodeLimit: 3, ClusterLimit: 10, Semantic: opts.Semantic})
	if err != nil || len(detail.Edges) != 2 || len(detail.Nodes) != 3 || !detail.Truncated {
		t.Fatal(err, len(detail.Edges), len(detail.Nodes))
	}
	visible := map[string]bool{}
	for _, node := range detail.Nodes {
		visible[node.ID] = true
	}
	if visible[n[0].ID] {
		t.Fatal("fixture accidentally contains global winner")
	}
	for _, e := range detail.Edges {
		if e.Kind != "semantic_similarity" || !visible[e.Source] || !visible[*e.Target] {
			t.Fatal(e)
		}
	}
}
