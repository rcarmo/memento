# Visual memory debugger implementation plan

**Status:** current-state debugger implemented and deployed on the trusted-LAN DiskStation; revision playback deferred
**Decision:** [ADR 0011](decisions/0011-embed-a-gated-visual-memory-debugger.md)
**Current deployment:** [Go v1.0.8 on the trusted-LAN DiskStation](evidence/release-1.0.8.md); legacy embedding conversion in progress
**Latest graph-specific acceptance:** [Item-relative embeddings and persisted similarities](evidence/item-relative-embeddings-2026-09-22.md), repeated Chromium/WebKit CI and live API/Chromium validation

The visual debugger is a built-in `/graph` view for understanding how Memento creates, links and maintains shared memory. This document records the implemented API, rendering, validation and release details, then collects the deferred history features at the end.

## Scope And Invariants

The global setting is `observability.graph_explorer.enabled`, default `false`. Every graph route returns `404` while it is off. When enabled, the view is unauthenticated and intended for a trusted development network. MCP remains on the same port with its existing authentication.

The graph may read Git knowledge, operation/proposal records and derived indexes. Its only write-like action is rebuilding embeddings through the existing short-lived worker. It does not create, patch, rename, review or apply concepts.

Explicit Markdown links are relationship data. Semantic similarity is a derived overlay. Item aggregates and pair scores are persisted in SQLite and incrementally updated on embedding publication; web reads filter and rank those scores without recomputing vectors. APIs and exports omit bearer tokens, token environment names, raw embedding vectors and asset bodies. Overview responses contain no Markdown body; detail previews are sanitised and bounded.

The browser application uses committed Three.js and Preact ES modules. Their manifest records pinned source URLs and digests; Go tests verify every embedded asset and licence file. Release assets remain native modules rather than a generated bundle.

## Boundary And Configuration

`GraphExplorerConfig` contains these bounded settings:

```text
route_prefix                /graph
direct_node_limit           2000
overview_cluster_limit       500
expansion_node_limit        2000
edge_limit                 12000
preview_chars               4000
semantic_neighbours           12
semantic_edge_node_limit    2000
semantic_edge_limit         1500
semantic_min_similarity     0.75
export_node_limit           2000
refresh_max_paths           2000
```

The prefix is an absolute non-root path, has no trailing slash and cannot overlap the MCP endpoint. Enabling the feature emits a startup warning.

The pinned uMCP server exposes a small auxiliary HTTP hook after request framing, header and Origin checks. Memento uses it for graph routes and leaves MCP requests on the established authentication path.

Enabled routes:

```text
GET  /graph
GET  /graph/assets/<file>
GET  /graph/api/v1/status
GET  /graph/api/v1/overview
GET  /graph/api/v1/clusters/<cluster-id>
GET  /graph/api/v1/memories/<concept-id>
GET  /graph/api/v1/neighbourhood/<concept-id>
GET  /graph/api/v1/embeddings/status
POST /graph/api/v1/embeddings/refresh
POST /graph/api/v1/export/json
POST /graph/api/v1/export/svg
```

Static paths are contained below the packaged graph directory. Unsupported methods return `405`; malformed and oversized bodies return bounded errors.

## Backend Graph API

Snapshots combine set-based reads from:

* `derived.sqlite` for concepts, explicit links, graph metrics, embeddings and revision state;
* `control.sqlite` for proposal and operation provenance;
* Markdown files for byte size, updater and the selected concept's preview;
* `.assets` metadata for retained versions and byte totals.

The overview declares repository, index and embedding revisions. Up to 2,000 concepts it returns direct nodes. Larger repositories return namespace/community aggregates, counts, byte totals, anomaly summaries and inter-cluster explicit edges. Cluster and neighbourhood requests return bounded working sets.

A memory node contains its stable ID, bundle path, title, type, status, tags, namespace, timestamps, updater, sizes, explicit degrees, broken-link count, proposal counts, embedding state, cluster ID, coarse coordinates and diagnostic IDs.

Edges carry a type, weight, explanation and a `canonical` flag. Explicit edges include resolution and revision information. Semantic edges include model and embedding revisions but no vector.

The detail endpoint adds a short Markdown preview, inbound and outbound explicit links, semantic neighbours, asset manifests, proposal summaries and layout explanations. Ordering is stable, responses have node/edge caps, and snapshots report revision lag instead of mixing state silently.

### Layout

In aggregate views the server groups resolved, explicitly linked components within each namespace and collects isolated files in a separate group. Neither a common tag nor a similar embedding merges two components. Trash stays together, and the configured cluster limit can still combine smaller groups into overflow. The server supplies hash-seeded coarse `x`, `y` and `z` coordinates. The same revision and settings produce the same result regardless of SQL/input ordering. Expansion ranks semantic links within the returned page.

In the direct view each distinct linked pair contributes one layout spring, even with reciprocal or repeated Markdown references. The inspector retains the directions. Namespace labels frame groups of files and do not assert a relationship. Metadata starts with zero attraction. To use it for layout, show **Shared metadata** and raise the relevant slider in **Forces**. Hiding the overlay stops that attraction.

Explicit links pull more strongly than semantic similarity. Semantic similarity is default-off; its toggle controls both global and selected-node edges above the cosine threshold. Short dashes encode background semantic links. Selected semantic links are solid green without arrowheads; only explicit links have direction cues. Semantic opacity defaults to 60% and changes only their materials, not explicit links or force strength. Shared namespace, type, tag and source-reference relationships supply bounded, interleaved link chains; provenance equality uses hashed source references rather than exposing their text. Controls with no matching visible relationships are disabled. Aggregate edges retain mean similarity when bounded embeddings are available. Missing embeddings remove only the semantic layer.

Cluster names are projected over the graph. Force controls expose strength, repulsion and preferred distance, reheating a cancellable worker from current positions. The worker yields between batches and stops after sustained low movement rather than a fixed iteration count. Details deduplicate neighbouring references. External URLs are classified separately from broken repository links. Show Trash adds the permission-scoped Trash group; deletion itself stays on authenticated MCP tools.

### Diagnostics

Each diagnostic has a stable ID, severity, rule, concept IDs, explanation, measured values and thresholds. The sidebar names its scope: selected node, selected cluster or current filtered view. Entries are deduplicated by ID and contain node-navigation buttons. Findings spanning a larger snapshot label their clipped target list. Detail, cluster and neighbourhood responses supply fresh scoped diagnostics.

The canvas defaults to errors and warnings, with orphan warnings hidden until enabled. The marker filter can show errors only, all severities or no diagnostic markers without hiding the diagnostic list. Error nodes have a red outline; warnings use small rule-aware glyphs (a square for size outliers, a triangle for embedding failures, and an amber diamond for other warnings). Informational findings use a muted dot when enabled. A white dot denotes multiple visible findings. Selection adds an independent teal outline. Hover and the selected-node inspector give the full rule, severity and explanation. The sidebar shows severity counts and a marker key; clusters do not receive concept markers.

Explicit orphan/degree and broken-link calculations use the permitted explicit link set before display edge limits. Accepted asset links and external URLs are excluded from broken/orphan connectivity; semantic overlays do not establish explicit connectivity. Truncated displays are marked. Failed relationship requests show unavailable data with retry, not empty counts. Successful node detail remains available when only neighbourhood loading fails. Asset versions are grouped by kind and newest semantic version first, before applying the summary limit. Sidebar controls and inspector content are left aligned.

The initial rules cover:

* orphan and broken-link state;
* high degree and isolated namespace/community groups;
* repository/index lag and embedding failure or staleness; missing/stale embedding diagnostics remain visible in filters/status, and stale embeddings use a warning marker when enabled;
* pending proposal state;
* exact duplicates and compatible-embedding near-duplicates;
* Markdown/asset size outliers;
* tag drift and namespace outliers.

### Embedding Refresh

Selected and visible refreshes accept bounded concept IDs. Full refresh requires `confirm_full=true`. The coordinator places these paths at the front of the same progressive worker used for automatic generation; manual requests do not bypass startup, interactive-idle, sampled-CPU or pacing gates. The DiskStation profile processes one path per low-priority single-threaded subprocess. Status reports queued scope, running/pending state, pause reason, current path, completed count, repository revision and the last error.

## Browser Application

Files under `internal/service/graph_static/` are embedded browser-native modules. `vendor/manifest.json` records versions, sources, licences and SHA-256 digests; Go embedding tests verify that every required asset is present and non-empty.

The Three.js scene renders the layout in 3D. Orbit, zoom, Shift-drag to pan, and use **Fit view** to frame the visible nodes. The layout worker sends transferable positions; the scene coalesces updates into the next frame and stops drawing when idle.

Typing in **Find** highlights local matches without changing the layout. **Fit matches** frames them and **Filter** restricts the visible graph. **Back** restores the previous graph, camera and selection after local navigation. Changing principal scope clears that history.

Explicit links, semantic similarity and shared metadata have separate visibility controls. Semantic links retain dashed lines in the background. Selecting a node highlights its semantic neighbours in green without arrowheads; only explicit links have direction cues. Shared metadata is optional and appears separately in the inspector. Colour, size and visibility changes reuse the current physics layout unless they change the spring set.

Chromium and WebKit are required browser-test targets. The audit also covers narrow phone layouts, restores the canvas after WebGL context loss and checks for a visible fallback when WebGL2 is absent.

## Exports And Validation

PNG comes from the current WebGL canvas. SVG contains a bounded selected neighbourhood with curved typed edges, labels and legend. JSON contains the filtered graph, positions, settings, revisions and diagnostics. Export tests scan for secrets, raw vectors, executable SVG/HTML and oversized output.

Generated fixtures cover 500, 2,000 and 10,000 concepts, including chains, stars, dense groups, isolates, broken links, proposals, assets, stale embeddings, duplicates and size outliers.

The [Playwright audit](../tools/browser/README.md) runs against an isolated Go fixture. It covers overview, selection, camera input, touch, filtering, expansion, diagnostics, refresh and exports. It also checks the shared navigation and authenticated editor, proposals and access manager.

Measured fields include response bytes, server query time, first useful paint, layout start/stability, selection feedback, expansion start, p50/p05 frame rate, dropped frames and browser heap. The target is:

```text
overview over LAN       <= 5 s
2,000 visible nodes     >= 30 fps
selection feedback      < 100 ms
expansion begins        < 250 ms
```

Ten expansion/collapse cycles must not show unbounded heap growth. See the [paired renderer and query measurements](evidence/graph-ui-performance-2026-12-16.md).

## Packaging And Release

The static Go binary embeds the application modules, vendor files, manifest and licences; runtime needs no network access for the debugger. Go tests load every embedded asset and verify the checked-in manifest.

Before release:

```text
make quality
make performance
make model-test
make corpus-test
make release-check MEMENTO_VERSION=1.0.0 SOURCE_DATE_EPOCH=0
make go-container-contract MEMENTO_VERSION=1.0.0
```

The release pipeline runs the complete Go audit, Needle's 360-case parity set on ARM64, GTE/Needle real-model and allocation gates, native amd64/arm64 image builds and the Westmere no-AVX smoke. Historical Playwright screenshots and interaction results remain under `docs/evidence/graph/`; current static serving and API contracts are exercised through Go tests, while a target browser pass remains an operator release check.

A tagged release is pulled through Portainer without moving the previous tag. Operator validation checks unauthenticated `/graph`, authenticated MCP, response/render timings, RSS, restart behaviour and selected/visible embedding refresh. The graph stays enabled only on the agreed trusted LAN.

## Deferred

Revision playback and animated diffs will derive bounded snapshots from Git history and operation records. Split comparison between two layer/force configurations and standalone interactive export follow later.

## Relationship to access management

The graph debugger remains a separate trusted-network diagnostic surface. It reads dynamic principal policies for simulation, but simulation is not authorisation. Real principal changes happen only through authenticated `/admin` or admin-only `access_*` calls.
