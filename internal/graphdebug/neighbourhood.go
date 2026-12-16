package graphdebug

import (
	"context"
	"sort"

	"github.com/rcarmo/memento/internal/access"
)

type Neighbourhood struct {
	SemanticLimits
	SchemaVersion int          `json:"schema_version"`
	Revisions     Revisions    `json:"revisions"`
	CenterID      string       `json:"center_id"`
	Nodes         []Node       `json:"nodes"`
	Edges         []Edge       `json:"edges"`
	Depth         int          `json:"depth"`
	Truncated     bool         `json:"truncated,omitempty"`
	Diagnostics   []Diagnostic `json:"diagnostics"`
}
type NeighbourhoodOptions struct {
	Depth, EdgeLimit, SemanticNodeLimit, SemanticEdgeLimit, ExpansionNodeLimit int
	IncludeTrash                                                               bool
	Semantic                                                                   SemanticConfig
}

func (s *SnapshotService) Neighbourhood(ctx context.Context, conceptID string, policy *access.EffectivePolicy, o NeighbourhoodOptions) (Neighbourhood, error) {
	empty := Neighbourhood{}
	if o.Depth != 1 {
		return empty, &SnapshotError{"MVP neighbourhood depth must be 1"}
	}
	center, err := s.Nodes(ctx, []string{conceptID}, 1, policy, o.IncludeTrash)
	if err != nil {
		return empty, err
	}
	if len(center) == 0 {
		return empty, &SnapshotError{"unknown memory"}
	}
	revisions, err := s.Revisions(ctx)
	if err != nil {
		return empty, err
	}
	visible, err := s.Nodes(ctx, nil, o.SemanticNodeLimit+1, policy, o.IncludeTrash)
	if err != nil {
		return empty, err
	}
	scopeTruncated := len(visible) > o.SemanticNodeLimit
	if scopeTruncated {
		visible = visible[:o.SemanticNodeLimit]
	}
	visible, _ = includeCenter(visible, center[0])
	explicit, err := s.completeExplicitEdges(ctx, nodeIDs(visible), nil, nil, policy)
	if err != nil {
		return empty, err
	}
	semantic, err := s.SemanticEdges(ctx, visible, revisions, o.Semantic, o.SemanticEdgeLimit)
	if err != nil {
		return empty, err
	}
	neighbors := map[string]bool{conceptID: true}
	for _, layer := range [][]Edge{explicit, semantic} {
		for _, edge := range layer {
			if edge.Target == nil {
				continue
			}
			if edge.Source == conceptID {
				neighbors[*edge.Target] = true
			}
			if *edge.Target == conceptID {
				neighbors[edge.Source] = true
			}
		}
	}
	// The expansion is a subset of the authorised snapshot. Never reload its
	// files and proposals or recompute degrees on the smaller display page.
	visible = ScopedNodes(visible, explicit)
	nodeTruncated := len(neighbors) > o.ExpansionNodeLimit
	nodes := make([]Node, 0, len(neighbors))
	for i := range visible {
		if neighbors[visible[i].ID] {
			nodes = append(nodes, visible[i])
		}
	}
	sort.Slice(nodes, func(i, j int) bool { return nodes[i].ID < nodes[j].ID })
	if nodeTruncated {
		// Reserve one slot for the centre, then return the page in ID order.
		for i, node := range nodes {
			if node.ID == conceptID && i >= o.ExpansionNodeLimit && o.ExpansionNodeLimit > 0 {
				nodes[o.ExpansionNodeLimit-1] = node
			}
		}
		nodes = nodes[:o.ExpansionNodeLimit]
	}
	include := make(map[string]bool, len(nodes))
	for _, node := range nodes {
		include[node.ID] = true
	}
	scopedExplicit := filterExplicitEdges(explicit, include)
	displayExplicit, edgeTruncated := truncateExplicitEdges(scopedExplicit, o.EdgeLimit)
	budget := o.EdgeLimit - len(displayExplicit)
	edges := displayExplicit
	for _, edge := range semantic {
		if edge.Target != nil && include[edge.Source] && include[*edge.Target] {
			if len(edges) >= o.EdgeLimit {
				edgeTruncated = true
				break
			}
			edges = append(edges, edge)
		}
	}
	diagnostics, err := s.scopedDiagnostics(ctx, visible, explicit, revisions, nodes)
	if err != nil {
		return empty, err
	}
	return Neighbourhood{o.Semantic.limits(len(visible), budget), 1, revisions, conceptID, nodes, edges, 1, nodeTruncated || edgeTruncated || scopeTruncated, diagnostics}, nil
}
