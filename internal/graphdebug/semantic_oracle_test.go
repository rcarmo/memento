package graphdebug

import (
	"math"
	"reflect"
	"slices"
	"sort"
	"testing"
)

type scoredTarget struct {
	score  float64
	target string
}

func selectSemanticScores(scores []semanticScore, revisions Revisions, config SemanticConfig, limit int) []Edge {
	ranking := semanticRanking{}
	for _, pair := range scores {
		ranking.add(pair, config)
	}
	return ranking.edges(revisions, min(config.EdgeLimit, limit))
}

// Pure in-memory reference verifies persisted-score ranking matches vector ranking.
type semanticVector struct {
	values                         []float64
	norm                           float64
	model, revision, modelRevision string
	policy                         string
}

func selectSemantic(vectors map[string]semanticVector, revisions Revisions, config SemanticConfig, limit int) []Edge {
	if limit <= 0 || len(vectors) < 2 || len(vectors) > config.NodeLimit {
		return []Edge{}
	}
	ids := make([]string, 0, len(vectors))
	for id := range vectors {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	directed := map[string][]scoredTarget{}
	sets := map[string]map[string]bool{}
	for _, source := range ids {
		a := vectors[source]
		candidates := []scoredTarget{}
		for _, target := range ids {
			if target == source {
				continue
			}
			b := vectors[target]
			if a.model != b.model || a.modelRevision != b.modelRevision || a.policy != b.policy || len(a.values) != len(b.values) {
				continue
			}
			dot := 0.0
			for i := range a.values {
				dot += a.values[i] * b.values[i]
			}
			score := dot / (a.norm * b.norm)
			if score >= config.MinSimilarity {
				candidates = append(candidates, scoredTarget{score, target})
			}
		}
		sort.Slice(candidates, func(i, j int) bool {
			if candidates[i].score != candidates[j].score {
				return candidates[i].score > candidates[j].score
			}
			return candidates[i].target < candidates[j].target
		})
		if len(candidates) > config.Neighbours {
			candidates = candidates[:config.Neighbours]
		}
		directed[source] = candidates
		sets[source] = map[string]bool{}
		for _, item := range candidates {
			sets[source][item.target] = true
		}
	}
	type pair struct {
		source, target string
		score          float64
		mutual         bool
	}
	pairs := map[string]pair{}
	for source, targets := range directed {
		for _, item := range targets {
			left, right := source, item.target
			if left > right {
				left, right = right, left
			}
			key := left + "\x00" + right
			candidate := pair{left, right, item.score, sets[item.target][source]}
			previous, ok := pairs[key]
			if !ok || candidate.score > previous.score || candidate.mutual && !previous.mutual {
				pairs[key] = candidate
			}
		}
	}
	ordered := make([]pair, 0, len(pairs))
	for _, item := range pairs {
		ordered = append(ordered, item)
	}
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].mutual != ordered[j].mutual {
			return ordered[i].mutual
		}
		if ordered[i].score != ordered[j].score {
			return ordered[i].score > ordered[j].score
		}
		if ordered[i].source != ordered[j].source {
			return ordered[i].source < ordered[j].source
		}
		return ordered[i].target < ordered[j].target
	})
	maximum := min(limit, config.EdgeLimit)
	if len(ordered) > maximum {
		ordered = ordered[:maximum]
	}
	out := make([]Edge, 0, len(ordered))
	for _, item := range ordered {
		v := vectors[item.source]
		target := item.target
		score := math.Round(item.score*1e6) / 1e6
		out = append(out, Edge{ID: "semantic:" + item.source + ":" + item.target, Source: item.source, Target: &target, RawTarget: "cosine:" + float4(item.score), Kind: "semantic_similarity", Canonical: false, Resolution: "derived", FirstSeenRevision: revisions.Repository, LastCheckedRevision: revisions.Repository, Similarity: &score, ModelID: &v.model, EmbeddingRevision: &v.revision})
	}
	return out
}

// Unit vectors drawn from a small alphabet deliberately produce many ties.
// Compare the streaming top-k with the exhaustive, per-source vector sort.
func FuzzSemanticRanking(f *testing.F) {
	f.Add([]byte{0, 1, 1, 2, 3, 4, 0, 2}, uint8(1), uint8(0), uint8(10))
	f.Add([]byte{2, 2, 2, 2, 2}, uint8(2), uint8(1), uint8(7))
	f.Fuzz(func(t *testing.T, data []byte, k, threshold, limit uint8) {
		if len(data) < 2 || len(data) > 24 {
			t.Skip()
		}
		alphabet := [][2]float64{{1, 0}, {.8, .6}, {0, 1}, {-1, 0}, {0, -1}, {.6, .8}}
		vectors := map[string]semanticVector{}
		var scores []semanticScore
		for i, v := range data {
			id := string(rune('a' + i))
			xy := alphabet[int(v)%len(alphabet)]
			for other, a := range vectors {
				scores = append(scores, semanticScore{other, id, a.values[0]*xy[0] + a.values[1]*xy[1], a.model, a.revision})
			}
			vectors[id] = semanticVector{xy[:], 1, "m", id, "v1", "p"}
		}
		cfg := SemanticConfig{NodeLimit: 24, Neighbours: int(k % 9), MinSimilarity: []float64{-1, 0, .6, .8, 1}[threshold%5], EdgeLimit: 60}
		want := selectSemantic(vectors, Revisions{}, cfg, int(limit))
		for range 2 {
			got := selectSemanticScores(scores, Revisions{}, cfg, int(limit))
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("k=%d threshold=%g limit=%d got %v want %v", cfg.Neighbours, cfg.MinSimilarity, limit, got, want)
			}
			slices.Reverse(scores)
		}
	})
}
