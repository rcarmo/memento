# Memento 2.0 qualification

## Scoped semantic retrieval

Four paired samples on Go 1.26.12, Linux amd64 (i7-12700, `GOMAXPROCS=2`), used `BenchmarkSearchSemanticScoped`: 800 concepts, six 384-component chunks each, 400 concepts excluded by a protected prefix, one page of 20 results. A deterministic local encoder isolates SQLite retrieval from model inference. The returned paths, score and next cursor are checked on each iteration.

| Median per operation | Before | After | Change |
| --- | ---: | ---: | ---: |
| Time | 62.16 ms | 25.49 ms | -59.0% |
| Bytes allocated | 17,160,379 | 10,684,537 | -37.7% |
| Allocations | 89,059 | 65,835 | -26.1% |

Before the change, SQLite sorted and returned full chunk rows, Go retained every blob, `database/sql` copied each vector and the reader decoded the same tags per chunk. The revised query orders by concept and ordinal. The reader scores each vector before advancing, retains one winner per concept, and decodes tags and creates the snippet once per concept. Ties still use the earliest ordinal, and an invalid vector in a losing chunk is still an error. Case-sensitive read grants and protected prefixes apply in SQLite before ranking. On the scoped fixture the remaining cost was predominantly SQLite traversal and driver conversion; work still scales with the number of readable chunks. The allocation gate covers this workload alongside the search and real-model budgets. The local GTE regression ranked the passage with the answer in its last chunk at 0.9319 versus 0.8022 for the distractor.

The [graph performance report](graph-ui-performance-2026-12-16.md) records the equivalent renderer and scoped-query comparisons. Browser timings use software rendering. No hardware graphics or NAS acceptance was performed in this qualification.
