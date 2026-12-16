package graphdebug

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestNeighbourhoodFailureStages(t *testing.T) {
	for _, failure := range []int{1, 2, 3, 4, 5, 6, 7, 8} {
		s, policy := freshFixtureService(t)
		base := s.open
		calls := 0
		s.open = func(ctx context.Context, path string) (*sql.DB, error) {
			calls++
			if calls == failure {
				return nil, context.Canceled
			}
			return base(ctx, path)
		}
		o := NeighbourhoodOptions{Depth: 1, EdgeLimit: 10, SemanticNodeLimit: 10, SemanticEdgeLimit: 10, ExpansionNodeLimit: 10, Semantic: SemanticConfig{Neighbours: 2, MinSimilarity: .5, NodeLimit: 10, EdgeLimit: 10}}
		if _, err := s.Neighbourhood(context.Background(), "5c8fd31c-35f4-4fb2-a9b7-dd2e5935443d", policy, o); !errors.Is(err, context.Canceled) {
			t.Fatal(failure, calls)
		}
	}
}
