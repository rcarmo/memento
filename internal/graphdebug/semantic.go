package graphdebug

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strings"
)

type SemanticConfig struct {
	Neighbours           int
	MinSimilarity        float64
	NodeLimit, EdgeLimit int
}

// SemanticLimits describes why the server omitted a whole layer. The client
// cannot recover those pairs by lowering its display threshold.
type SemanticLimits struct {
	SemanticNodeLimit       int  `json:"semantic_node_limit,omitempty"`
	SemanticBudgetExhausted bool `json:"semantic_budget_exhausted,omitempty"`
}

func (config SemanticConfig) limits(nodes, budget int) SemanticLimits {
	var result SemanticLimits
	if config.NodeLimit > 0 && nodes > config.NodeLimit {
		result.SemanticNodeLimit = config.NodeLimit
	}
	result.SemanticBudgetExhausted = budget <= 0 && config.EdgeLimit > 0 && nodes > 1
	return result
}

type semanticScore struct {
	source, target  string
	score           float64
	model, revision string
}

// The cache stores one row per unordered pair, with source < target. For
// pairs sharing an endpoint this tie-break also sorts by the *other* ID.
func compareSemantic(a, b semanticScore) int {
	if a.score != b.score {
		return cmp.Compare(b.score, a.score)
	}
	if a.source != b.source {
		return cmp.Compare(a.source, b.source)
	}
	return cmp.Compare(a.target, b.target)
}

// Keep only the best k candidates at each endpoint, not the whole matrix.
type semanticRanking map[string][]semanticScore

func (r semanticRanking) add(pair semanticScore, cfg SemanticConfig) {
	k := cfg.Neighbours
	if k <= 0 || pair.score < cfg.MinSimilarity || math.IsNaN(pair.score) || math.IsInf(pair.score, 0) {
		return
	}
	for _, id := range [...]string{pair.source, pair.target} {
		best := r[id]
		if len(best) == k {
			if compareSemantic(pair, best[k-1]) >= 0 {
				continue
			}
			best = best[:k-1]
		}
		if best == nil {
			best = make([]semanticScore, 0, k)
		}
		at, _ := slices.BinarySearchFunc(best, pair, compareSemantic)
		r[id] = slices.Insert(best, at, pair)
	}
}

func (r semanticRanking) edges(revisions Revisions, limit int) []Edge {
	if limit <= 0 {
		return []Edge{}
	}
	// A pair surviving both local rankings is mutual. Sort once and give
	// adjacent duplicates priority before filling the remaining display slots.
	size := 0
	for _, list := range r {
		size += len(list)
	}
	ordered := make([]semanticScore, 0, size)
	for _, list := range r {
		ordered = append(ordered, list...)
	}
	slices.SortFunc(ordered, compareSemantic)
	out := make([]Edge, 0, min(limit, size))
	for _, mutualFirst := range [...]bool{true, false} {
		for i := 0; i < len(ordered); i++ {
			item := ordered[i]
			mutual := i+1 < len(ordered) && item.source == ordered[i+1].source && item.target == ordered[i+1].target
			if mutual {
				i++
			}
			if mutual != mutualFirst {
				continue
			}
			score := math.Round(item.score*1e6) / 1e6
			out = append(out, Edge{ID: "semantic:" + item.source + ":" + item.target, Source: item.source, Target: &item.target,
				RawTarget: "cosine:" + float4(item.score), Kind: "semantic_similarity", Resolution: "derived",
				FirstSeenRevision: revisions.Repository, LastCheckedRevision: revisions.Repository,
				Similarity: &score, ModelID: &item.model, EmbeddingRevision: &item.revision})
			if len(out) == limit {
				return out
			}
		}
	}
	return out
}

func float4(value float64) string {
	value = math.Round(value*1e4) / 1e4
	text := fmtFloat(value, 4)
	return text
}
func fmtFloat(value float64, places int) string {
	whole := int64(value)
	fraction := int64(math.Round(math.Abs(value-float64(whole)) * math.Pow10(places)))
	sign := ""
	if value < 0 && whole == 0 {
		sign = "-"
	}
	return sign + integerText(whole) + "." + strings.Repeat("0", places-len(integerText(fraction))) + integerText(fraction)
}

// SemanticEdges reads immutable item-relative scores. No vector blobs or dot
// products are loaded/computed on the HTTP path; permissions are applied before
// neighbour selection so hidden nodes cannot influence visible ranking.
func (s *SnapshotService) SemanticEdges(ctx context.Context, nodes []Node, revisions Revisions, config SemanticConfig, limit int) ([]Edge, error) {
	limit = min(limit, config.EdgeLimit)
	if limit <= 0 || config.Neighbours <= 0 || len(nodes) < 2 || len(nodes) > config.NodeLimit {
		return []Edge{}, nil
	}
	db, err := s.open(ctx, s.DerivedDBPath)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	var tables int
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('semantic_graph_items','semantic_graph_pairs')").Scan(&tables); err != nil {
		return nil, err
	}
	if tables != 2 {
		return []Edge{}, nil
	}
	ids := nodeIDs(nodes)
	config.Neighbours = min(config.Neighbours, len(ids)-1)
	marks := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := make([]any, 0, len(ids)+3)
	args = append(args, s.EmbeddingPolicy, s.EmbeddingPolicy)
	for _, id := range ids {
		args = append(args, id)
	}
	args = append(args, config.MinSimilarity)
	// Verify each visible embedding once in the same SQLite snapshot, before
	// joining pairs. Keep malformed NULL scores visible to Scan as errors.
	rows, err := db.QueryContext(ctx, `WITH eligible AS MATERIALIZED (
 SELECT i.concept_id,i.model_id,i.model_revision,i.dimensions,i.policy,e.embedding_revision
 FROM semantic_graph_items i
 JOIN concept_embeddings e ON e.concept_id=i.concept_id
 JOIN concept_embedding_policy p ON p.concept_id=i.concept_id
 WHERE e.status='ready' AND i.algorithm='mean-normalized-chunks-v1'
 AND i.document_hash=e.embedding_text_hash AND i.model_id=e.model_id
 AND i.model_revision=e.model_revision AND i.dimensions=e.dimensions
 AND i.policy=p.policy AND (?='' OR i.policy=?) AND i.concept_id IN (`+marks+`)
 )
 SELECT pair.source_id,pair.target_id,pair.similarity,a.model_id,a.embedding_revision
 FROM semantic_graph_pairs pair CROSS JOIN eligible a ON pair.source_id=a.concept_id
 CROSS JOIN eligible b ON b.concept_id=pair.target_id
 AND b.model_id=a.model_id AND b.model_revision=a.model_revision
 AND b.dimensions=a.dimensions AND b.policy=a.policy
 WHERE pair.similarity>=? OR pair.similarity IS NULL
 ORDER BY pair.similarity DESC NULLS FIRST,pair.source_id,pair.target_id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ranking := make(semanticRanking, len(ids))
	// The covering index streams pairs in compareSemantic order. Later pairs
	// cannot evict earlier ones, even on ties. Stop only when the entire output
	// is mutual or every endpoint is full. NULLs must fail before either exit.
	mutual, slots := 0, len(ids)*config.Neighbours
	var row semanticScore
	for rows.Next() {
		if err = rows.Scan(&row.source, &row.target, &row.score, &row.model, &row.revision); err != nil {
			return nil, err
		}
		before := len(ranking[row.source]) + len(ranking[row.target])
		ranking.add(row, config)
		added := len(ranking[row.source]) + len(ranking[row.target]) - before
		slots -= added
		if added == 2 {
			mutual++
		}
		if mutual == limit || slots == 0 {
			break
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return ranking.edges(revisions, limit), nil
}
