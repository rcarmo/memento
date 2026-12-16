package graphdebug

import (
	"context"
	"github.com/rcarmo/memento/internal/access"
)

type ClusterExpansion struct {
	SemanticLimits
	SchemaVersion  int          `json:"schema_version"`
	Revisions      Revisions    `json:"revisions"`
	ClusterID      string       `json:"cluster_id"`
	ParentPosition Position     `json:"parent_position"`
	Nodes          []Node       `json:"nodes"`
	Edges          []Edge       `json:"edges"`
	NextCursor     *string      `json:"next_cursor"`
	Truncated      bool         `json:"truncated,omitempty"`
	Diagnostics    []Diagnostic `json:"diagnostics"`
}
type ClusterOptions struct {
	Cursor, RefreshMaxPaths, EdgeLimit, ExpansionNodeLimit, ClusterLimit int
	Semantic                                                             SemanticConfig
	IncludeTrash                                                         bool
}

func (s *SnapshotService) ExpandCluster(ctx context.Context, clusterID string, policy *access.EffectivePolicy, o ClusterOptions) (ClusterExpansion, error) {
	empty := ClusterExpansion{}
	if o.Cursor < 0 {
		return empty, &SnapshotError{"cluster cursor must be non-negative"}
	}
	revisions, err := s.Revisions(ctx)
	if err != nil {
		return empty, err
	}
	nodes, err := s.Nodes(ctx, nil, o.RefreshMaxPaths+1, policy, o.IncludeTrash)
	if err != nil {
		return empty, err
	}
	nodeTruncated := len(nodes) > o.RefreshMaxPaths
	if nodeTruncated {
		nodes = nodes[:o.RefreshMaxPaths]
	}
	explicit, err := s.completeExplicitEdges(ctx, nodeIDs(nodes), nil, nil, policy)
	if err != nil {
		return empty, err
	}
	nodes = ScopedNodes(nodes, explicit)
	// Cluster membership depends only on explicit links. Page-local ranking
	// keeps other groups from consuming the display budget of this expansion.
	layout := AggregateLayout(nodes, explicit, revisions.Repository, o.ClusterLimit)
	members := map[string]bool{}
	for _, pair := range layout.Memberships {
		if pair[1] == clusterID {
			members[pair[0].(string)] = true
		}
	}
	var cluster *AggregateNode
	for i := range layout.Clusters {
		if layout.Clusters[i].ID == clusterID {
			cluster = &layout.Clusters[i]
			break
		}
	}
	if cluster == nil {
		return empty, &SnapshotError{"unknown cluster"}
	}
	ordered := []Node{}
	for _, node := range nodes {
		if members[node.ID] {
			ordered = append(ordered, node)
		}
	}
	start := min(o.Cursor, len(ordered))
	end := min(start+o.ExpansionNodeLimit, len(ordered))
	page := ordered[start:end]
	var next *string
	if end < len(ordered) {
		value := integerText(int64(end))
		next = &value
	}
	visible := map[string]bool{}
	for _, node := range page {
		visible[node.ID] = true
	}
	pageEdges := []Edge{}
	for _, edge := range explicit {
		if edge.Target != nil && visible[edge.Source] && visible[*edge.Target] {
			pageEdges = append(pageEdges, edge)
		}
	}
	pageEdges, edgeTruncated := truncateExplicitEdges(pageEdges, o.EdgeLimit)
	budget := o.EdgeLimit - len(pageEdges)
	semantic, err := s.SemanticEdges(ctx, page, revisions, o.Semantic, budget)
	if err != nil {
		return empty, err
	}
	pageEdges = append(pageEdges, semantic...)
	diagnostics, err := s.scopedDiagnostics(ctx, nodes, explicit, revisions, page)
	if err != nil {
		return empty, err
	}
	return ClusterExpansion{o.Semantic.limits(len(page), budget), 1, revisions, clusterID, cluster.CoarsePosition, page, pageEdges, next, next != nil || edgeTruncated || nodeTruncated, diagnostics}, nil
}
