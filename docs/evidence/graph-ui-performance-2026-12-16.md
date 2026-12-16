# Graph rendering and query measurements

The revised renderer drew 51–53 fps with 2,000 nodes and 2,600 links in Chromium with ANGLE SwiftShader. The original drew 21–24 fps on the same scene. Two runs in each order compared the original and revised Three.js implementations. These figures measure software rendering on the development host; hardware GPU and NAS measurements are outstanding.

| Workload | Original | Revised |
| --- | ---: | ---: |
| Median worker position update | 1.5 ms | 0.1–0.2 ms |
| Draw calls with 100 warning markers | 202 | 3 |
| Draw calls with 106 selected links | 310 | 6 |
| Selection feedback | 103–105 ms | 33–34 ms |
| Idle redraws over ten sampling intervals | 10 | 0 |

Persistent dynamic buffers removed the per-frame disposal and recreation of link geometry. Instancing and batched geometry reduced draw calls. Demand-driven drawing eliminated continuous idle rendering. Ten scene rebuilds levelled off at two geometries and about 4.8–5.0 MiB of post-GC JavaScript heap. The screen-space picker identified 2,000 of 2,000 projected centres; its synthetic sweep cost 115–127 ms, compared with 49–55 ms for the original picker. The actual hover handler runs at most once per frame. The layout worker's typed messages reproduced all 228,000 coordinate values in the deterministic fixture.

## SQLite snapshots

Go 1.26.11, two scheduler threads, persisted synthetic fixtures. CPU and sampled allocation profiles were analysed for both implementations. The main sources of avoidable work were repeated scoped snapshots, materialised semantic scores and per-row processing of scores below the threshold. The revised queries reuse permitted nodes and explicit links, filter within SQLite and bound semantic candidates by each endpoint's neighbour limit.

| Fixture | Median latency, original | Revised | Allocations per operation, original -> revised |
| --- | ---: | ---: | ---: |
| Sparse overview | 116 ms | 26 ms (−78%) | — |
| Dense semantic query, 120 nodes | 50.2 ms | 22.3 ms (−56%) | 10.31 MB -> 3.05 MB |
| Scoped aggregate, 300 nodes / 1,800 links | 25.78 ms | 16.73 ms (−35%) | 16.7 MB -> 6.31 MB |
| Scoped neighbourhood, same repository | 18.34 ms | 14.61 ms (−20%) | 8.79 MB -> 3.56 MB |

The streaming ranking passed comparison with the exhaustive oracle, including tied scores, mutual neighbours and both input orders. Scope checks precede selection; hidden endpoints cannot use up a visible node's budget. Raw profiles and matching binaries were removed after analysis.
