# Memento 2.0.1 graph checks

The 2.0.0 debugger returned no semantic links for a 497-node snapshot, even though all 497 nodes had ready embeddings. Its default cut-off was 300 nodes. A smaller 112-node scope returned 1,112 semantic links. The new default covers the 2,000-node direct view. Explicit operator limits still apply.

## Cost of ranking the same pairs

`BenchmarkSemanticEdges/nodes497` used Go 1.26.12, Linux amd64, i7-12700, `GOMAXPROCS=3`, three samples per case and a 900 ms benchmark interval. Both implementations used the same 497-node fixture, 12 neighbours per node, a 0.75 cosine floor and a 1,500-edge limit. The 2.0.0 reference used the higher node cap for this comparison; otherwise it would have skipped the query.

| Median per query | 2.0.0 with raised cap | 2.0.1 | Change |
| --- | ---: | ---: | ---: |
| Mixed scores | 287.6 ms | 8.29 ms | -97.1% |
| Bytes allocated | 10,928,008 | 1,802,797 | -83.5% |
| Allocations | 473,805 | 34,105 | -92.8% |
| All scores tied | 403.0 ms | 20.85 ms | -94.8% |
| Bytes allocated | 39,485,826 | 3,804,416 | -90.4% |
| Allocations | 1,863,289 | 102,736 | -94.5% |

Cumulative CPU and allocation profiles identified SQLite row iteration and string conversion as the main costs. A covering index now streams cached scores in descending order with stable ID ties. The reader stops once mutual neighbours fill the result budget or every endpoint is full. It still checks both endpoints against the permitted snapshot and the current model and chunk policy. The new index takes disk space and adds work during pair insertion; the figures above measure queries, excluding fixture creation. They do not estimate NAS response time. Tests compare the bounded scan with exhaustive ranking and include partial embeddings and a 2,000-node boundary case.

## Layout and rendering

With the same 497 starting positions and 180 solver steps, explicit neighbours appeared 252 times among each node's five nearest neighbours, up from 123. Counting each linked pair once and removing default metadata attraction preserved 40 explicit components instead of joining them all. This measures the layout's agreement with document links, not semantic model quality.

A separate 497-node Go fixture supplied 1,500 semantic links. Chromium and WebKit both rendered dashed background geometry, green undirected selection and removal on toggle. Both produced a visible green-channel increase on the matched frame with the layer enabled. These checks used synthetic embeddings and software rendering.
