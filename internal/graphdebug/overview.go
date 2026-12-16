package graphdebug

import (
	"context"

	"github.com/rcarmo/memento/internal/access"
)

type Metrics struct {
	MemoryCount   int   `json:"memory_count"`
	MarkdownBytes int64 `json:"markdown_bytes"`
	AssetBytes    int64 `json:"asset_bytes"`
	ExplicitEdges int   `json:"explicit_edges"`
	BrokenEdges   int   `json:"broken_edges"`
	OrphanCount   int   `json:"orphan_count"`
}

type Overview struct {
	SemanticLimits
	SchemaVersion int             `json:"schema_version"`
	Mode          string          `json:"mode"`
	Revisions     Revisions       `json:"revisions"`
	Metrics       Metrics         `json:"metrics"`
	Nodes         []Node          `json:"nodes"`
	Edges         []Edge          `json:"edges"`
	Clusters      []AggregateNode `json:"clusters"`
	ClusterEdges  []AggregateEdge `json:"cluster_edges"`
	Memberships   []CountPair     `json:"memberships"`
	LayoutSeed    string          `json:"layout_seed"`
	LayoutVersion string          `json:"layout_version"`
	Diagnostics   []Diagnostic    `json:"diagnostics"`
	Truncated     bool            `json:"truncated"`
}

func sparseOverview(nodes []Node, edges []Edge) bool {
	if len(nodes) < 12 {
		return false
	}
	resolved := 0
	for _, edge := range edges {
		if edge.Kind == "explicit" && edge.Target != nil {
			resolved++
		}
	}
	if resolved >= max(1, len(nodes)/4) {
		return false
	}
	orphans := 0
	for _, node := range nodes {
		if node.Orphan {
			orphans++
		}
	}
	return float64(orphans)/float64(len(nodes)) >= .5
}

type OverviewOptions struct {
	DirectNodeLimit int
	EdgeLimit       int
	IncludeTrash    bool
	Semantic        SemanticConfig
	RefreshMaxPaths int
	ClusterLimit    int
}

func unlimitedEdgeLimit() int { return int(^uint(0) >> 1) }

func (s *SnapshotService) completeExplicitEdges(ctx context.Context, ids []string, sourceID, targetID *string, policy *access.EffectivePolicy) ([]Edge, error) {
	return s.ExplicitEdges(ctx, ids, sourceID, targetID, unlimitedEdgeLimit(), policy)
}

func truncateExplicitEdges(edges []Edge, limit int) ([]Edge, bool) {
	if limit <= 0 {
		return []Edge{}, len(edges) > 0
	}
	n := min(len(edges), limit)
	return edges[:n:n], len(edges) > n
}

func filterExplicitEdges(edges []Edge, include map[string]bool) []Edge {
	result := make([]Edge, 0, min(len(edges), len(include)))
	for _, edge := range edges {
		if !include[edge.Source] {
			continue
		}
		if edge.Target != nil && !include[*edge.Target] {
			continue
		}
		result = append(result, edge)
	}
	return result
}

func (s *SnapshotService) Overview(ctx context.Context, policy *access.EffectivePolicy, options OverviewOptions) (Overview, error) {
	empty := Overview{}
	revisions, err := s.Revisions(ctx)
	if err != nil {
		return empty, err
	}
	maximum := options.RefreshMaxPaths
	if maximum <= 0 {
		maximum = 2000
	}
	// If the direct limit is exceeded we need the aggregate scope instead.
	// Read one sorted prefix, with one extra row to detect truncation.
	nodes, err := s.Nodes(ctx, nil, max(maximum, options.DirectNodeLimit)+1, policy, options.IncludeTrash)
	if err != nil {
		return empty, err
	}
	aggregate := len(nodes) > options.DirectNodeLimit
	truncated := aggregate
	if aggregate && len(nodes) > maximum {
		nodes = nodes[:maximum]
	}
	ids := nodeIDs(nodes)
	explicit, err := s.completeExplicitEdges(ctx, ids, nil, nil, policy)
	if err != nil {
		return empty, err
	}
	nodes = ScopedNodes(nodes, explicit)
	if !aggregate && sparseOverview(nodes, explicit) {
		aggregate = true
		// A smaller refresh cap only applies once sparsity has been decided in
		// the full direct view. Recompute degrees within that smaller universe.
		if len(nodes) > maximum {
			truncated = true
			ids = ids[:maximum]
			include := make(map[string]bool, maximum)
			for _, id := range ids {
				include[id] = true
			}
			explicit = filterExplicitEdges(explicit, include)
			nodes = ScopedNodes(nodes[:maximum], explicit)
		}
	}
	hashes, err := s.ContentHashes(ctx, ids)
	if err != nil {
		return empty, err
	}
	diagnostics := DiagnoseGraph(nodes, explicit, revisions, hashes)
	display, edgeTruncated := truncateExplicitEdges(explicit, options.EdgeLimit)
	truncated = truncated || edgeTruncated
	budget := options.EdgeLimit - len(display)
	semantic, err := s.SemanticEdges(ctx, nodes, revisions, options.Semantic, budget)
	if err != nil {
		return empty, err
	}
	overlays := OverlayEdges(nodes, revisions.Repository, budget-len(semantic))
	if aggregate {
		// Clustering and metrics use all links, not just the display budget.
		display = explicit
	} else {
		nodes = ApplyDiagnosticIDs(nodes, diagnostics)
	}
	allEdges := make([]Edge, 0, len(display)+len(semantic)+len(overlays))
	allEdges = append(allEdges, display...)
	allEdges = append(allEdges, semantic...)
	allEdges = append(allEdges, overlays...)
	metrics := Metrics{MemoryCount: len(nodes), ExplicitEdges: len(explicit)}
	for _, node := range nodes {
		metrics.MarkdownBytes += node.MarkdownBytes
		metrics.AssetBytes += node.AssetBytes
		if node.Orphan {
			metrics.OrphanCount++
		}
	}
	for _, edge := range explicit {
		if edge.Kind != "explicit" || externalLink(edge.RawTarget) || edge.Resolution == "asset" {
			continue
		}
		if edge.Target == nil || edge.Resolution != "resolved" {
			metrics.BrokenEdges++
		}
	}
	result := Overview{SchemaVersion: 1, Mode: "direct", Revisions: revisions, Metrics: metrics, Nodes: nodes, Edges: allEdges, Clusters: []AggregateNode{}, ClusterEdges: []AggregateEdge{}, Memberships: []CountPair{}, LayoutSeed: revisions.Repository, LayoutVersion: "v1", Diagnostics: diagnostics, Truncated: truncated}
	result.SemanticLimits = options.Semantic.limits(len(nodes), budget)
	if aggregate {
		clusterLimit := options.ClusterLimit
		if clusterLimit <= 0 {
			clusterLimit = 500
		}
		layout := AggregateLayout(nodes, allEdges, revisions.Repository, clusterLimit)
		result.Mode = "aggregated"
		result.Nodes = []Node{}
		result.Edges = []Edge{}
		result.Clusters = layout.Clusters
		result.ClusterEdges = layout.Edges
		result.Memberships = layout.Memberships
		result.LayoutVersion = layout.Version
	}
	return result, nil
}
