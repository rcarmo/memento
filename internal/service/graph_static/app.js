import { h, render } from "./vendor/preact.module.js";
import { useEffect, useMemo, useRef, useState } from "./vendor/preact-hooks.module.js";
import { graphApi } from "./api.js";
import { GraphScene } from "./graph-scene.js";
import { scopedDiagnostics, diagnosticTargets, relationshipSummary, diagnosticMarkers, diagnosticSummary } from "./diagnostics.js";

const forceDefaults = {
  explicit: 0.06,
  semantic_similarity: 0.027,
  shared_tag: 0,
  shared_namespace: 0,
  shared_type: 0,
  shared_provenance: 0,
  repulsion: 0.12,
  distance: 3,
};
const simulatedWarning = "Simulated visibility — not an authorization boundary";
const emptyNodes = [];
const directSizeMetrics = [
  "combined_bytes",
  "markdown_bytes",
  "asset_bytes",
  "explicit_in_degree",
  "explicit_out_degree",
];

function availableSizeMetrics(payload) {
  return payload?.mode === "aggregated" ? [...directSizeMetrics, "member_count"] : directSizeMetrics;
}

function effectiveSizeMetric(payload, metric) {
  return availableSizeMetrics(payload).includes(metric) ? metric : "combined_bytes";
}

export function semanticDisplayEdges(edges, selectedId, enabled, threshold, neighbours) {
  if (!enabled) return edges.filter(edge => edge.kind !== "semantic_similarity");
  const semantic = edges
    .filter((edge) => edge.kind === "semantic_similarity" && (edge.similarity || 0) >= threshold)
    .sort((left, right) => (right.similarity || 0) - (left.similarity || 0) || left.id.localeCompare(right.id));
  const keep = new Set();
  const perNode = new Map();
  for (const edge of semantic) {
    const sourceCount = perNode.get(edge.source) || 0;
    const targetCount = perNode.get(edge.target) || 0;
    if (sourceCount < neighbours && targetCount < neighbours) {
      keep.add(edge.id);
      perNode.set(edge.source, sourceCount + 1);
      perNode.set(edge.target, targetCount + 1);
    }
  }
  if (selectedId) {
    let count = 0;
    for (const edge of semantic) {
      if ((edge.source === selectedId || edge.target === selectedId) && count < neighbours) {
        keep.add(edge.id);
        count += 1;
      }
    }
  }
  return edges.filter((edge) => edge.kind !== "semantic_similarity" || keep.has(edge.id));
}
// Render all references and directions. The solver needs just one spring
// for a document pair, however often the authors linked to one another.
export function layoutSprings(edges, forces, shared) {
  const seen = new Map();
  return edges.filter(edge => {
    const { source, target, kind } = edge;
    if (source === target || !forces[kind]) return false;
    if (kind !== "explicit") return kind === "semantic_similarity" || shared;
    if (edge.resolution && edge.resolution !== "resolved") return false;
    const a = source < target ? source : target, b = a === source ? target : source;
    if (!seen.has(a)) seen.set(a, new Set());
    const neighbours = seen.get(a);
    if (neighbours.has(b)) return false;
    neighbours.add(b);
    return true;
  });
}

export function semanticLayerStatus(graph, threshold, enabled) {
  if (!graph) return "Loading semantic layer…";
  if (graph.semantic_node_limit) return `The server skipped semantic links: this snapshot exceeds its ${graph.semantic_node_limit}-node limit. Choose a smaller scope or increase semantic_edge_node_limit.`;
  if (graph.semantic_budget_exhausted) return "Explicit links used the server's entire edge budget. Increase edge_limit or choose a smaller scope.";
  const edges = (graph.mode === "aggregated" ? graph.cluster_edges : graph.edges) || [];
  const count = edges.filter(edge => edge.kind === "semantic_similarity" && (edge.similarity || 0) >= threshold).length;
  const partial = graph.revisions?.embedding === "partial" ? " Embeddings are incomplete; current ready vectors are used." : "";
  if (!enabled) return `Semantic layer hidden · ${count} links above the selected threshold.${partial}`;
  if (!count) return `No semantic links above the selected threshold in this view. Lower the threshold or check embedding status and view limits.${partial}`;
  return `${count} semantic links available above the selected threshold.${partial}`;
}
const simulatedRefreshWarning = "Embedding refresh is disabled while simulating visibility.";

function normalizePrincipals(payload) {
  const items = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.principals)
      ? payload.principals
      : [];
  return items
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      name: typeof item.name === "string" ? item.name : "",
      roles: Array.isArray(item.roles) ? item.roles.filter((value) => typeof value === "string") : [],
      read_prefixes: Array.isArray(item.read_prefixes)
        ? item.read_prefixes.filter((value) => typeof value === "string")
        : Array.isArray(item.readPrefixes)
          ? item.readPrefixes.filter((value) => typeof value === "string")
          : [],
      write_prefixes: Array.isArray(item.write_prefixes)
        ? item.write_prefixes.filter((value) => typeof value === "string")
        : Array.isArray(item.writePrefixes)
          ? item.writePrefixes.filter((value) => typeof value === "string")
          : [],
      protected_read_prefixes: Array.isArray(item.protected_read_prefixes)
        ? item.protected_read_prefixes.filter((value) => typeof value === "string")
        : [],
    }))
    .filter((item) => item.name);
}

function principalRoles(principal) {
  return principal.roles.length ? principal.roles.join(", ") : "none";
}

function principalPrefixes(prefixes) {
  return prefixes.length ? prefixes.join(", ") : "none";
}

function principalOptionLabel(principal) {
  return `${principal.name} — roles: ${principalRoles(principal)}`;
}

function principalDetail(principal) {
  const protectedDetail = principal.roles.includes("admin")
    ? `bypassed (${principalPrefixes(principal.protected_read_prefixes)})`
    : principalPrefixes(principal.protected_read_prefixes);
  return `Roles: ${principalRoles(principal)} · Read: ${principalPrefixes(principal.read_prefixes)} · Protected: ${protectedDetail} · Write: ${principalPrefixes(principal.write_prefixes)}`;
}

function App() {
  const canvas = useRef(null);
  const selectNodeRef = useRef(null);
  const backRef = useRef(null);
  const trail = useRef([]);
  const restoreCamera = useRef(null);
  const selectionRequest = useRef(0);
  const selectionAbort = useRef(null);
  const overviewRequest = useRef(0);
  const overviewAbort = useRef(null);
  const viewEpoch = useRef(0);
  const searchAbort = useRef(null);
  const refreshLoader = useRef(null);
  const [includeTrash, setIncludeTrash] = useState(false);
  const scene = useRef(null);
  const exportDialog = useRef(null);
  const [graph, setGraph] = useState(null);
  const [collapsed, setCollapsed] = useState(false);
  const graphRef = useRef(null);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [showShared, setShowShared] = useState(false);
  const [showExplicit, setShowExplicit] = useState(true);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [type, setType] = useState("all");
  const [sizeMetric, setSizeMetric] = useState("combined_bytes");
  const [markerLevel, setMarkerLevel] = useState("warnings");
  const [showOrphans, setShowOrphans] = useState(false);
  const [forces, setForces] = useState(forceDefaults);
  const [semanticEnabled, setSemanticEnabled] = useState(false);
  const [semanticAlpha, setSemanticAlpha] = useState(0.6);
  const [semanticThreshold, setSemanticThreshold] = useState(0.85);
  const [semanticNeighbours, setSemanticNeighbours] = useState(5);
  const [perf, setPerf] = useState({});
  const [contextLost, setContextLost] = useState(false);
  const [timing, setTiming] = useState({});
  const [loading, setLoading] = useState(null);
  const [loadingTick, setLoadingTick] = useState(0);
  const [refresh, setRefresh] = useState(null);
  const refreshRef = useRef(null);
  const [principals, setPrincipals] = useState([]);
  const [simulatedPrincipal, setSimulatedPrincipal] = useState(graphApi.initialPrincipal || "");
  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => setLoadingTick(performance.now()), 250);
    return () => clearInterval(timer);
  }, [Boolean(loading)]);

  useEffect(() => {
    const link = document.querySelector('.memento-nav [data-section="admin"][href]');
    if (link) link.href = simulatedPrincipal ? "/admin?principal=" + encodeURIComponent(simulatedPrincipal) : "/admin";
  }, [simulatedPrincipal]);

  useEffect(() => {
    try {
      if (!canvas.current.getContext("webgl2")) {
        throw new Error("WebGL2 is unavailable in this browser or graphics environment.");
      }
      scene.current = new GraphScene(canvas.current, { select: (node) => selectNodeRef.current?.(node), back: () => backRef.current?.(), performance: setPerf, contextLost: setContextLost });
      window.__mementoGraphScene = scene.current;
      graphApi.setSimulatedPrincipal(simulatedPrincipal);
      loadPrincipals();
      load();
      loadRefreshStatus();
    } catch (e) {
      setError(`Visual debugger unavailable: ${e.message}`);
    }
    return () => {
      delete window.__mementoGraphScene;
      selectionAbort.current?.abort();
      overviewAbort.current?.abort();
      searchAbort.current?.abort();
      scene.current?.dispose();
    };
  }, []);

  async function loadPrincipals() {
    try {
      const { payload } = await graphApi.principals();
      setPrincipals(normalizePrincipals(payload));
    } catch (e) {
      setPrincipals([]);
      setError(e.message);
    }
  }

  async function load(refreshing = false) {
    const request = ++overviewRequest.current;
    overviewAbort.current?.abort();
    const controller = new AbortController();
    overviewAbort.current = controller;
    const started = performance.now();
    setLoading({ request, stage: refreshing ? "Refreshing graph snapshot" : "Requesting graph snapshot", detail: "Waiting for the server to build the permitted node and edge view…", percent: 15, started });
    try {
      const { payload, elapsed, bytes } = await graphApi.overview({ signal: controller.signal });
      if (request !== overviewRequest.current) return;
      const count = (payload.mode === "aggregated" ? payload.clusters : payload.nodes)?.length || 0;
      setLoading({ request, stage: "Preparing graph", detail: `${count} visible items received. Preparing geometry and relationships…`, percent: 70, started });
      setTiming({ fetch: elapsed, bytes });
      if (refreshing && scene.current) {
        // Refresh updates evidence; preserve the current orbit and live coordinates.
        for (const n of payload.mode === "aggregated" ? payload.clusters : payload.nodes) {
          const live = scene.current.byId?.get(n.id);
          if (live) n.coarse_position = {...live.coarse_position};
        }
        restoreCamera.current = scene.current.cameraState();
      }
      graphRef.current = payload;
      setGraph(payload);
      setError(null);
      return payload;
    } catch (e) {
      if (e.name !== "AbortError" && request === overviewRequest.current) {
        setError(e.message);
        setLoading(null);
      }
    }
  }

  function clearSelection() {
    selectionRequest.current += 1;
    selectionAbort.current?.abort();
    selectionAbort.current = null;
    setSelected(null);
    setDetail(null);
    scene.current?.cancelFocus();
    scene.current?.select(null);
  }

  // Local navigation belongs to this visibility scope, never to browser storage.
  function rememberView() {
    if (!graph || !scene.current) return;
    trail.current.push({graph, type, query, filter, camera:scene.current.cameraState(),
      selected:detail?.loading || detail?.error ? null : selected, cluster:detail?.cluster ? detail : null});
    if (trail.current.length > 12) trail.current.shift();
  }
  function goBack() {
    const prior = trail.current.pop();
    if (!prior) { clearSelection(); scene.current?.fit(); return; }
    viewEpoch.current++;
    overviewRequest.current++;
    overviewAbort.current?.abort();
    searchAbort.current?.abort();
    clearSelection();
    setError(null);
    setSearchResults([]);
    setSearching(false);
    setQuery(prior.query);
    setFilter(prior.filter);
    setType(prior.type);
    if (graph !== prior.graph || filter !== prior.filter || type !== prior.type) restoreCamera.current = prior.camera;
    else scene.current?.restoreCamera(prior.camera);
    graphRef.current = prior.graph;
    setGraph(prior.graph);
    if (prior.cluster) {
      setSelected(prior.selected);
      setDetail(prior.cluster);
    } else if (prior.selected) selectNode(prior.selected, false);
  }
  backRef.current = goBack;

  function resetView() {
    trail.current = [];
    restoreCamera.current = null;
    setFilter("");
    viewEpoch.current += 1;
    clearSelection();
    searchAbort.current?.abort();
    setQuery("");
    setSearchResults([]);
    setSearching(false);
    setType("all");
    setError(null);
  }

  async function showOverview() {
    resetView();
    graphRef.current = null;
    setGraph(null);
    if (scene.current) {
      scene.current.setGraph([],[]);
      scene.current.yaw = 0;
      scene.current.pitch = .12;
      scene.current.fit();
    }
    await load();
  }

  useEffect(() => {
    let inFlight = false;
    const timer = setInterval(async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try { await refreshLoader.current?.(); } finally { inFlight = false; }
    }, 15000);
    return () => clearInterval(timer);
  }, []);

  refreshLoader.current = loadRefreshStatus;
  async function loadRefreshStatus() {
    const epoch = viewEpoch.current;
    const selection = selectionRequest.current;
    try {
      const { payload } = await graphApi.refreshStatus();
      if (epoch !== viewEpoch.current) return;
      const previous = refreshRef.current;
      refreshRef.current = payload;
      setRefresh(payload);
      if (selection !== selectionRequest.current) return;
      if (previous && (previous.completed !== payload.completed || previous.embedding_revision !== payload.embedding_revision)) {
        if (selected?.member_count) await selectNode(selected, false);
        else if (selected && graphRef.current?.neighbourhoodUnavailable === selected.id) await openMemory(selected.id, false);
        else {
          const updated = await load(true);
          if (updated && epoch === viewEpoch.current && selection === selectionRequest.current && selected) {
            const live = updated.nodes?.find(n => n.id === selected.id);
            if (live && matchesType(live) && (!filter || matchesText(live,filter))) await selectNode(live,false);
            else clearSelection();
          }
        }
      }
    } catch (e) {
      if (epoch === viewEpoch.current) setRefresh({ available: false, last_error: e.message });
    }
  }

  selectNodeRef.current = selectNode;
  async function selectNode(node, navigate = true) {
    if (node && graphRef.current?.neighbourhoodUnavailable === node.id) return openMemory(node.id, false);
    const request = ++selectionRequest.current;
    selectionAbort.current?.abort();
    selectionAbort.current = null;
    if (!node) {
      scene.current?.select(null);
      scene.current?.cancelFocus();
      setSelected(null);
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    selectionAbort.current = controller;
    overviewRequest.current += 1;
    overviewAbort.current?.abort();
    setSelected(node);
    setError(null);
    setDetail({ node, loading: true });
    if (navigate) {
      rememberView();
      scene.current?.focus(node);
    } else scene.current?.select(node.id);
    try {
      if (node.member_count) {
        const { payload } = await graphApi.cluster(node.id, { signal: controller.signal });
        if (request !== selectionRequest.current) return;
        const expanded = {
          ...graphRef.current,
          mode: "direct",
          nodes: payload.nodes,
          edges: payload.edges,
          semantic_node_limit: payload.semantic_node_limit,
          semantic_budget_exhausted: payload.semantic_budget_exhausted,
          revisions: payload.revisions,
          truncated: Boolean(payload.truncated || payload.next_cursor),
          diagnostics: payload.diagnostics || [],
        };
        if (navigate) { setFilter(""); setQuery(""); setType("all"); }
        graphRef.current = expanded;
        setGraph(expanded);

        setDetail({ cluster: true, ...payload });
      } else {
        const { payload } = await graphApi.detail(node.id, { signal: controller.signal });
        if (request !== selectionRequest.current) return;
        setSelected(payload.node);
        setDetail(payload);
      }
    } catch (e) {
      if (e.name !== "AbortError" && request === selectionRequest.current) {
        setError(e.message);
        setDetail({ node, error: e.message });
      }
    } finally {
      if (request === selectionRequest.current) selectionAbort.current = null;
    }
  }

  async function openMemory(id, resetFilters = true) {
    if (!id) return;
    const request = ++selectionRequest.current;
    selectionAbort.current?.abort();
    const controller = new AbortController();
    selectionAbort.current = controller;
    overviewRequest.current += 1;
    overviewAbort.current?.abort();
    const node = graphRef.current?.nodes?.find(item => item.id === id) || { id, title: "Loading node…" };
    setSelected(node);
    setDetail({ node, loading: true });
    setError(null);
    if (resetFilters) {
      rememberView();
      setFilter("");
      setQuery("");
      setSearchResults([]);
      setType("all");
    }
    scene.current?.select(id);
    let loadedDetail;
    try {
      const { payload } = await graphApi.detail(id, { signal: controller.signal });
      loadedDetail = payload;
      if (request !== selectionRequest.current) return;
      const present = graphRef.current?.mode === "direct" && graphRef.current.neighbourhoodUnavailable !== id && graphRef.current.nodes?.some((node) => node.id === id);
      if (!present) {
        const { payload: hood } = await graphApi.neighbourhood(id, { signal: controller.signal });
        if (request !== selectionRequest.current) return;
        const revealed = {
          ...graphRef.current,
          neighbourhoodUnavailable: null,
          mode: "direct",
          nodes: hood.nodes,
          edges: hood.edges,
          semantic_node_limit: hood.semantic_node_limit,
          semantic_budget_exhausted: hood.semantic_budget_exhausted,
          clusters: [],
          cluster_edges: [],
          revisions: hood.revisions,
          truncated: Boolean(hood.truncated),
          diagnostics: hood.diagnostics || [],
        };
        graphRef.current = revealed;
        setGraph(revealed);

      }
      // Filters were cleared when navigation began. Do not erase text the
      // user entered while the detail/neighbourhood request was in flight.
      setSelected(payload.node);
      setDetail(payload);
      if (present && scene.current?.byId?.has(id)) scene.current.focus(payload.node);
      else scene.current?.select(id);
    } catch (e) {
      if (e.name !== "AbortError" && request === selectionRequest.current) {
        setError(e.message);
        if (loadedDetail) {
          setSelected(loadedDetail.node);
          setDetail({ ...loadedDetail, navigationError: e.message });
          const fallback = { ...graphRef.current, neighbourhoodUnavailable: id, mode: "direct", nodes: [loadedDetail.node], edges: [], clusters: [], cluster_edges: [], memberships: [], diagnostics: loadedDetail.diagnostics || [], revisions: loadedDetail.revisions, truncated: true };
          graphRef.current = fallback;
          setGraph(fallback);
        } else setDetail({ node, error: e.message });
      }
    } finally {
      if (request === selectionRequest.current) selectionAbort.current = null;
    }
  }

  useEffect(() => {
    const value = query.trim();
    if (value.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const epoch = viewEpoch.current;
    const controller = new AbortController();
    searchAbort.current?.abort();
    searchAbort.current = controller;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const { payload } = await graphApi.search(value, { signal: controller.signal });
        if (!cancelled && epoch === viewEpoch.current) setSearchResults(payload.results || []);
      } catch (e) {
        if (!cancelled && epoch === viewEpoch.current && e.name !== "AbortError") setError(e.message);
      } finally {
        if (!cancelled && epoch === viewEpoch.current) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [query]);

  const nodes = graph?.mode === "aggregated" ? graph.clusters : graph?.nodes || emptyNodes;
  const aggregateType = (node) =>
    node.namespace === "/skills/" ? "skill" : (node.type_counts?.[0]?.[0] || node.type);
  const matchesType = (node) => type === "all" || node.type === type || aggregateType(node) === type;
  const matchesText = (node, text) =>
    `${node.title || ""} ${node.label || ""} ${node.path || ""} ${node.namespace || ""} ${(node.tags || []).join(" ")}`.toLowerCase().includes(text);
  const filtered = useMemo(() => nodes.filter(n => matchesType(n) && (!filter || matchesText(n, filter))), [nodes, type, filter]);
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => term ? filtered.filter(n => matchesText(n,term)) : [], [filtered,term]);
  const visible = useMemo(() => new Map(filtered.map(n => [n.id,n])), [filtered]);
  const scopedEdges = useMemo(() => {
    const source = graph?.mode === "aggregated" ? graph.cluster_edges : graph?.edges;
    return (source || []).filter(edge => visible.has(edge.source) && visible.has(edge.target))
      .map(edge => edge.kind ? edge : {...edge, kind:"explicit"});
  }, [graph,visible]);
  const forceEdgeCounts = useMemo(() => {
    const counts = {};
    for (const edge of scopedEdges) counts[edge.kind] = (counts[edge.kind] || 0)+1;
    return counts;
  }, [scopedEdges]);
  const inactiveForce = key => !["repulsion", "distance"].includes(key) && (!forceEdgeCounts[key] || (key === "semantic_similarity" && !semanticEnabled));
  // Showing metadata alone must not reheat the layout. Metadata attraction
  // requires both a visible overlay and an explicitly chosen non-zero force.
  const sharedForces = showShared && Object.keys(forces).some(k => k.startsWith("shared_") && forces[k] > 0);
  const layerEdges = useMemo(() => semanticDisplayEdges(scopedEdges, null, semanticEnabled, semanticThreshold, semanticNeighbours),
    [scopedEdges,semanticEnabled,semanticEnabled && semanticThreshold,semanticEnabled && semanticNeighbours]);
  const layoutEdges = useMemo(() => layoutSprings(layerEdges, forces, sharedForces), [layerEdges,forces,sharedForces]);
  const displayEdges = useMemo(() => {
    const edges = semanticEnabled && selected?.id
      ? semanticDisplayEdges(scopedEdges, selected.id, true, semanticThreshold, semanticNeighbours) : layerEdges;
    return edges.filter(e => e.kind === "explicit" ? showExplicit : e.kind === "semantic_similarity" || showShared);
  }, [layerEdges,semanticEnabled && selected?.id,showShared,showExplicit]);
  useEffect(() => {
    const s = scene.current;
    if (!graph || !s || s.disposed) return;
    if (s.nodes !== filtered) {
      const saved = restoreCamera.current;
      restoreCamera.current = null;
      s.setGraph(filtered, displayEdges, {sizeMetric:effectiveSizeMetric(graph,sizeMetric), forces, semanticAlpha,
        clusters:graph.clusters, layoutEdges, fit:!saved});
      if (saved) s.restoreCamera(saved);
      if (loading?.request) {
        const request = loading.request;
        setLoading({ ...loading, stage: "Drawing graph", detail: "The snapshot is ready. Drawing the first frame…", percent: 95 });
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (request === overviewRequest.current) setLoading(current => current?.request === request ? null : current);
        }));
      }
    } else {
      const restart = s.settings.layoutEdges !== layoutEdges || s.settings.forces !== forces;
      Object.assign(s.settings,{layoutEdges,forces});
      if (s.edges !== displayEdges) s.setEdges(displayEdges,false);
      if (restart) s.restartLayout();
    }
  }, [filtered,displayEdges,layoutEdges,forces]);
  useEffect(() => { scene.current?.setSizeMetric(effectiveSizeMetric(graph,sizeMetric)); }, [sizeMetric]);
  useEffect(() => { scene.current?.setSemanticAlpha(semanticAlpha); }, [semanticAlpha]);
  useEffect(() => { scene.current?.setMatches(new Set(matches.map(n=>n.id))); }, [matches]);
  function changeFilter(nextType,nextText) {
    if (type === nextType && filter === nextText) return;
    rememberView();
    clearSelection();
    setType(nextType);
    setFilter(nextText);
  }
  useEffect(() => {
    const findings = new Map((graph?.diagnostics || []).map(d => [d.id, d]));
    for (const d of detail?.diagnostics || []) if (d.concept_ids?.includes(selected?.id)) findings.set(d.id, d);
    scene.current?.setDiagnosticMarkers(diagnosticMarkers(filtered, [...findings.values()], markerLevel, showOrphans));
  }, [filtered, graph, selected?.id, detail?.diagnostics, markerLevel, showOrphans]);

  useEffect(() => {
    if (graph && !availableSizeMetrics(graph).includes(sizeMetric)) setSizeMetric("combined_bytes");
  }, [graph?.mode, sizeMetric]);

  async function changeView(name) {
    const next = typeof name === "string" ? name.trim() : "";
    resetView();
    graphRef.current = null;
    setGraph(null);
    scene.current?.setGraph([], []);
    const url = new URL(location.href);
    if (next) url.searchParams.set("as",next);
    else url.searchParams.delete("as");
    history.replaceState(null,"",url);
    setSimulatedPrincipal(next);
    graphApi.setSimulatedPrincipal(next);
    await Promise.all([load(), loadRefreshStatus()]);
  }

  async function refreshEmbedding(scope) {
    if (simulatedPrincipal) {
      setError(simulatedRefreshWarning);
      return;
    }
    try {
      if (refresh && refresh.available === false) {
        throw new Error(refresh.last_error || "Semantic embedding refresh is unavailable on this Memento instance.");
      }
      const ids = scope === "selected" && selected
        ? [selected.id]
        : filtered.filter((node) => !node.member_count).map((node) => node.id);
      const { payload } = await graphApi.refresh(scope, ids, scope === "full");
      setRefresh(payload);
    } catch (e) {
      setError(e.message);
      await loadRefreshStatus();
    }
  }

  function download(name, href) {
    const anchor = document.createElement("a");
    anchor.download = name;
    anchor.href = href;
    anchor.click();
  }

  const exportIds = () => filtered.filter((node) => !node.member_count).map((node) => node.id);

  async function exportFormat(format) {
    try {
      const settings = {
        query: filter,
        type,
        sizeMetric: effectiveSizeMetric(graph, sizeMetric),
        forces,
        semantic_enabled: semanticEnabled,
        semantic_alpha: semanticAlpha,
        semantic_threshold: semanticThreshold,
        semantic_neighbours: semanticNeighbours,
      };
      if (format === "png") {
        download("memento-graph.png", scene.current.exportPng());
      } else {
        const blob = format === "svg"
          ? await graphApi.exportSvg(exportIds(), settings)
          : await graphApi.exportJson(exportIds(), settings);
        const url = URL.createObjectURL(blob);
        download(`memento-graph.${format}`, url);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      exportDialog.current?.close();
    } catch (e) {
      setError(e.message);
    }
  }

  const icon = (kind) =>
    kind === "camera"
      ? h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
          h("path", { d: "M4 7h3l2-3h6l2 3h3v13H4z" }),
          h("circle", { cx: 12, cy: 13, r: 4 }),
        ])
      : kind === "image"
        ? h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
            h("rect", { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
            h("circle", { cx: 8, cy: 9, r: 2 }),
            h("path", { d: "m5 18 5-5 3 3 2-2 4 4" }),
          ])
        : kind === "vector"
          ? h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
              h("circle", { cx: 5, cy: 12, r: 2 }),
              h("circle", { cx: 19, cy: 6, r: 2 }),
              h("circle", { cx: 19, cy: 18, r: 2 }),
              h("path", { d: "m7 12 10-6M7 12l10 6" }),
            ])
          : h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
              h("path", { d: "M5 3h10l4 4v14H5zM15 3v5h5" }),
              h("path", { d: "M8 12h8M8 16h8" }),
            ]);

  const selectedSemanticEdges = useMemo(() => semanticEnabled && selected && graph?.mode === "direct"
    ? scopedEdges
        .filter(
          (edge) =>
            edge.kind === "semantic_similarity"
            && (edge.similarity || 0) >= semanticThreshold
            && (edge.source === selected.id || edge.target === selected.id),
        )
        .sort((left, right) => (right.similarity || 0) - (left.similarity || 0) || left.id.localeCompare(right.id))
        .slice(0, semanticNeighbours)
        .map((edge) => {
          const otherId = edge.source === selected.id ? edge.target : edge.source;
          return { ...edge, other: visible.get(otherId) };
        })
    : [], [scopedEdges,selected?.id,semanticEnabled,semanticThreshold,semanticNeighbours]);
  const selectedShared = useMemo(() => showShared && selected && graph?.mode === "direct"
    ? displayEdges.filter(e => e.kind.startsWith("shared_") && (e.source === selected.id || e.target === selected.id))
        .map(e => ({...e,other:visible.get(e.source === selected.id ? e.target : e.source)}))
    : [], [displayEdges,selected?.id,showShared]);
  const diagnosticGraph = selected && detail?.diagnostics ? { ...graph, diagnostics: detail.diagnostics } : graph;
  const diagnostics = scopedDiagnostics(diagnosticGraph, selected, selected?.member_count && detail?.nodes ? detail.nodes : filtered);
  const diagnosticsScope = selected ? (selected.member_count ? "Selected cluster" : "Selected node") : "Current view";
  const diagnosticCounts = { error: 0, warning: 0, info: 0 };
  for (const finding of diagnostics) if (finding.severity in diagnosticCounts) diagnosticCounts[finding.severity]++;
  const activePrincipal = principals.find((principal) => principal.name === simulatedPrincipal) || null;
  const refreshUnavailable = refresh?.available === false
    ? refresh.last_error || "Semantic embedding refresh is unavailable on this Memento instance."
    : "";
  const refreshDisabledTitle = simulatedPrincipal
    ? simulatedRefreshWarning
    : refresh?.available === false
      ? "Semantic embedding refresh is unavailable on this instance"
      : "";

  return h("div", { class: "app" }, [
    h("header", { class: "graph-actions", "aria-label": "Graph controls" }, [
      h("strong", {}, "Visual debugger"),
      h("span", { class: `warning${simulatedPrincipal ? " simulated" : ""}` },
        simulatedPrincipal ? simulatedWarning : "Unauthenticated -- trusted networks only"),
      h("button", { onClick: showOverview }, "Overview"),
      h("label", { class: "check" }, [h("input", { type: "checkbox", checked: includeTrash, onChange: (event) => { const value=event.currentTarget.checked; setIncludeTrash(value); graphApi.setIncludeTrash(value); showOverview(); } }), "Show Trash"]),
    ]),
    h("aside", { class: "controls" + (collapsed ? " collapsed" : "") }, [
      h("button", {class:"panel-toggle", "aria-expanded":!collapsed, onClick:()=>setCollapsed(!collapsed)}, collapsed ? "Show controls" : "Hide controls"),
      h("label", { class: "search-control" }, [
        "Search",
        h("input", {
          value: query,
          onInput: (event) => { setSearchResults([]); setQuery(event.currentTarget.value); },
          onKeyDown: event => { if (event.key === "Enter") changeFilter(type,term); },
          placeholder: "title, tags, full text",
          "aria-label":"Search",
        }),
        term && h("small", {class:"selection-detail", role:"status"}, `${matches.length} local matches · ${filtered.length} in view`),
      ]),
      h("div", {class:"view-tools"}, [
        h("button", {onClick:goBack,disabled:!trail.current.length}, "Back"),
        h("button", {onClick:()=>scene.current?.fit(),disabled:!filtered.length,title:"F on canvas"}, "Fit view"),
        term && h("button", {onClick:()=>scene.current?.fit(matches),disabled:!matches.length}, "Fit matches"),
        term && term !== filter && h("button", {onClick:()=>changeFilter(type,term)}, "Filter"),
        filter && h("button", {onClick:()=>{changeFilter(type,"");setQuery("");}}, `Clear filter: ${filter}`),
      ]),
      searching && h("small", {}, "Searching full text…"),
      searchResults.length > 0 && h("small", {class:"selection-detail"}, "Full-text results"),
      searchResults.length
        ? h(
            "ul",
            { class: "search-results" },
            searchResults.map((result) =>
              h("li", {},
                h("button", { onClick: () => openMemory(result.id) }, [
                  h("strong", {}, result.title),
                  h("code", {}, result.path),
                  ...(result.tags || []).map((tag) => h("span", { class: "tag" }, tag)),
                  result.snippet && h("small", {}, result.snippet),
                ]),
              ),
            ),
          )
        : null,
      h("label", {}, [
        "View as",
        h(
          "select",
          { value: simulatedPrincipal, onChange: (event) => changeView(event.currentTarget.value) },
          [
            h("option", { value: "" }, "Full diagnostic"),
            simulatedPrincipal && !activePrincipal && h("option", { value:simulatedPrincipal }, "Access unavailable"),
            ...principals.map((principal) =>
              h("option", { value: principal.name }, principalOptionLabel(principal)),
            ),
          ],
        ),
        h(
          "small",
          { class: "selection-detail" },
          activePrincipal
            ? principalDetail(activePrincipal)
            : simulatedPrincipal ? "No access data available for this principal." : "Full diagnostic scope. Layer and display limits still apply.",
        ),
      ]),
      h("label", {}, [
        "Type",
        h(
          "select",
          { value: type, onChange: (event) => changeFilter(event.currentTarget.value,filter) },
          ["all", "project", "instance", "person", "service", "system", "skill"].map((value) =>
            h("option", { value }, value),
          ),
        ),
      ]),
      h("label", {}, [
        "Size",
        h(
          "select",
          {
            value: effectiveSizeMetric(graph, sizeMetric),
            onChange: (event) => setSizeMetric(event.currentTarget.value),
          },
          availableSizeMetrics(graph).map((value) => h("option", { value }, value)),
        ),
        h("small", { class: "selection-detail" }, "Relative logarithmic scale within the current view."),
      ]),
      h("label", {class:"check"}, [h("input", {type:"checkbox",checked:showExplicit,onChange:e=>setShowExplicit(e.currentTarget.checked)}), "Explicit links"]),
      h("label", {class:"check"}, [h("input", {type:"checkbox",checked:showShared,onChange:e=>setShowShared(e.currentTarget.checked)}), "Shared metadata"]),
      showShared && h("small", {class:"selection-detail"}, "Tags, namespace, type or provenance in common. Use Forces to opt into metadata attraction."),
      h("details", { open: true }, [
        h("summary", {}, "Semantic similarity"),
        h("label", { class: "check" }, [
          h("input", {
            type: "checkbox",
            checked: semanticEnabled,
            onChange: (event) => setSemanticEnabled(event.currentTarget.checked),
          }),
          "Show semantic layer",
        ]),
        h("label", { class: "slider" }, [
          `Semantic opacity ${Math.round(semanticAlpha * 100)}%`,
          h("input", { type: "range", min: 0, max: 1, step: 0.05, value: semanticAlpha,
            onInput: event => setSemanticAlpha(Number(event.currentTarget.value)) }),
        ]),
        h("label", { class: "slider" }, [
          `Minimum cosine ${semanticThreshold.toFixed(2)}`,
          h("input", {
            type: "range",
            min: 0.75,
            max: 0.98,
            step: 0.01,
            value: semanticThreshold,
            onInput: (event) => setSemanticThreshold(Number(event.currentTarget.value)),
          }),
        ]),
        h("label", { class: "slider" }, [
          `Neighbours per node ${semanticNeighbours}`,
          h("input", {
            type: "range",
            min: 1,
            max: 12,
            step: 1,
            value: semanticNeighbours,
            onInput: (event) => setSemanticNeighbours(Number(event.currentTarget.value)),
          }),
        ]),
        h("small", {}, "Semantic edges participate in layout only while this layer is enabled."),
        h("small", { class: "selection-detail", "data-testid": "semantic-layer-status" }, semanticLayerStatus(graph && {...graph, mode:"direct",edges:scopedEdges}, semanticThreshold, semanticEnabled)),
        refresh && h("small", { class: "selection-detail", "data-testid": "embedding-worker-status" },
          refresh.alive === false
            ? `Embedding worker unavailable: ${refresh.last_error || "stopped or not configured"}`
            : `Embedding worker: ${refresh.running ? "computing" : refresh.pause_reason || (refresh.pending ? "pending" : "idle")} · ${refresh.completed || 0} completed jobs since restart${refresh.last_error ? ` · ${refresh.last_error}` : ""}`),
      ]),
      h("details", {}, [
        h("summary", {}, "Forces"),
        h("small", {class:"selection-detail"}, "Each linked pair pulls once, even with repeated references. Metadata forces start at zero and only apply while Shared metadata is visible."),
        h("button", { onClick: () => setForces({ ...forceDefaults }) }, "Reset forces"),
        ...Object.entries(forces).map(([key, value]) =>
          h("label", { class: "slider" }, [
            `${key.replaceAll("_", " ")} ${value.toFixed(key === "distance" ? 1 : 3)}${key.startsWith("shared_") ? ` (${forceEdgeCounts[key] || 0} links)` : ""}`,
            h("input", {
              type: "range",
              disabled: inactiveForce(key),
              title: key === "semantic_similarity" && inactiveForce(key)
                ? !semanticEnabled ? "Enable Show semantic layer first"
                  : refresh?.alive === false ? "Embedding worker stopped or unavailable; inspect its status above"
                  : graph?.revisions?.embedding !== graph?.revisions?.repository ? "Embeddings are not current; wait for the worker and reload the graph"
                  : "No semantic relationships in the current view"
                : inactiveForce(key) ? "No active relationships of this kind in the current view" : "Adjust layout attraction",
              min: key === "distance" ? 0.5 : 0,
              max: key === "distance" ? 12 : key === "repulsion" ? 1 : 0.5,
              step: key === "distance" ? 0.1 : 0.005,
              value,
              onInput: (event) => setForces({ ...forces, [key]: Number(event.currentTarget.value) }),
            }),
          ]),
        ),
      ]),
      h("details", { open: true }, [
        h("summary", {}, `Diagnostics (${diagnostics.length})`),
        h("small", { class: "selection-detail" }, `${diagnosticsScope}: ${diagnosticCounts.error} errors · ${diagnosticCounts.warning} warnings · ${diagnosticCounts.info} info`),
        h("label", { class: "marker-control" }, ["Canvas markers", h("select", { value: markerLevel, onChange: event => setMarkerLevel(event.currentTarget.value), "aria-label": "Canvas diagnostic markers" }, [
          h("option", { value: "none" }, "None"), h("option", { value: "errors" }, "Errors only"),
          h("option", { value: "warnings" }, "Errors + warnings"), h("option", { value: "all" }, "Errors + warnings + info"),
        ])]),
        h("label", { class: "check" }, [h("input", { type: "checkbox", checked: showOrphans, onChange: event => setShowOrphans(event.currentTarget.checked) }), "Mark unlinked (orphan) nodes"]),
        h("div", { class: "marker-key", "aria-label": "Diagnostic marker key" }, [
          h("span", {}, [h("i", { class: "marker error" }), "error outline"]),
          h("span", {}, [h("i", { class: "marker warning" }), "warning"]),
          h("span", {}, [h("i", { class: "marker size" }), "size"]),
          h("span", {}, [h("i", { class: "marker info" }), "info (optional)"]),
          h("span", {}, [h("i", { class: "marker selected" }), "selected"]),
          h("small", {}, "A white dot means multiple findings; hover or select for details."),
        ]),
        diagnostics.length > 50 && h("small", {}, `Showing 50 of ${diagnostics.length} diagnostics; narrow the view or select a node.`),
        h("small", { class: "selection-detail" }, "Orphan means no resolved concept links; semantic, external and asset links do not count."),
        graph?.truncated && h("p", {}, "Graph display is truncated; diagnostics use the available scoped snapshot."),
        selected && h("button", { onClick: clearSelection }, "Show current view diagnostics"),
        selected && h("button", { onClick: showOverview }, "Return to overview diagnostics"),
        h(
          "ul",
          { class: "diagnostics" },
          diagnostics.slice(0, 50).map((diagnostic) =>
            h("li", { key: diagnostic.id, class: diagnostic.severity, "data-diagnostic-id": diagnostic.id, title: JSON.stringify(diagnostic.measured) }, [
              h("span", {}, `${diagnostic.rule}: ${diagnostic.message}`),
              diagnostic.scope_limited && h("small", {}, " Full-snapshot finding; showing only targets in this view."),
              ...diagnosticTargets(diagnostic, graph?.nodes || []).map(target =>
                h("button", { class: "link-button diagnostic-target", onClick: () => openMemory(target.id) }, target.label)),
            ]),
          ),
        ),
      ]),
      h("div", { class: "actions" }, [
        h(
          "button",
          {
            disabled: Boolean(simulatedPrincipal || refresh?.available === false || !selected || selected.member_count),
            onClick: () => refreshEmbedding("selected"),
            title: refreshDisabledTitle,
          },
          "Refresh selected embedding",
        ),
        h(
          "button",
          {
            disabled: Boolean(simulatedPrincipal || refresh?.available === false || graph?.mode === "aggregated" || !filtered.length),
            onClick: () => refreshEmbedding("visible"),
            title: refreshDisabledTitle,
          },
          "Refresh visible",
        ),
        h(
          "button",
          {
            disabled: Boolean(simulatedPrincipal || refresh?.available === false),
            onClick: () => confirm("Refresh all derived embeddings?") && refreshEmbedding("full"),
            title: refreshDisabledTitle,
          },
          "Refresh all",
        ),
        simulatedPrincipal && h("p", { class: "warning" }, simulatedRefreshWarning),
        !simulatedPrincipal && refreshUnavailable && h("p", { class: "warning" }, refreshUnavailable),
      ]),
      h(
        "button",
        {
          class: "icon-button",
          onClick: () => exportDialog.current?.showModal(),
          title: "Export current graph",
          "aria-label": "Export current graph",
        },
        [icon("camera"), h("span", {}, "Export")],
      ),
      h(
        "dialog",
        {
          ref: exportDialog,
          class: "export-dialog",
          onClick: (event) => {
            if (event.target === event.currentTarget) event.currentTarget.close();
          },
        },
        h("form", { method: "dialog" }, [
          h("header", {}, [
            h("h2", {}, "Export graph"),
            h("button", { value: "cancel", "aria-label": "Close export dialog" }, "×"),
          ]),
          h("p", {}, "Choose a format for the current filtered view."),
          h("div", { class: "format-grid" }, [
            h("button", { type: "button", onClick: () => exportFormat("png") }, [
              icon("image"),
              h("strong", {}, "PNG"),
              h("small", {}, "Current camera and colours"),
            ]),
            h("button", { type: "button", disabled: !exportIds().length, onClick: () => exportFormat("svg") }, [
              icon("vector"),
              h("strong", {}, "SVG"),
              h("small", {}, "Bounded memory neighbourhood"),
            ]),
            h("button", { type: "button", disabled: !exportIds().length, onClick: () => exportFormat("json") }, [
              icon("data"),
              h("strong", {}, "JSON"),
              h("small", {}, "Nodes, edges, settings and revisions"),
            ]),
          ]),
          h("p", {}, "SVG/JSON exports contain explicit concept links and metadata, not previews or semantic vectors."),
        ]),
      ),
      h("dl", { class: "perf" }, [
        h("dt", {}, "Nodes"),
        h("dd", {}, perf.nodes || 0),
        h("dt", {}, "Edges"),
        h("dd", {}, perf.edges || 0),
        h("dt", {}, "Culled"),
        h("dd", {}, perf.culledEdges || 0),
        h("dt", {}, "LOD"),
        h("dd", {}, perf.lod || "near"),
        h("dt", {}, "FPS"),
        h("dd", {}, perf.idle ? "idle" : (perf.fps || 0).toFixed(1)),
        h("dt", {}, "Fetch"),
        h("dd", {}, `${(timing.fetch || 0).toFixed(0)} ms`),
        h("dt", {}, "Bytes"),
        h("dd", {}, timing.bytes || 0),
      ]),
    ]),
    h("main", { class: "viewport" }, [
      h("canvas", { ref: canvas, tabIndex: 0, "aria-label": "3D memory graph. Drag to orbit, Shift-drag to pan, scroll to zoom, F to fit, Escape to go back." }),
      graph && !filtered.length && h("div", { class:"empty-view",role:"status" }, nodes.length ? "No nodes match these filters." : "No nodes in this view."),
      h("div", { class: "legend", "aria-label": "Graph legend" }, [
        h("span", {}, [h("i", { class: "shape sphere" }), "memory"]),
        h("span", {}, [h("i", { class: "shape box" }), "system / service"]),
        h("span", {}, [h("i", { class: "shape diamond" }), "high degree"]),
        h("span", {}, [h("i", { class: "shape ring" }), "cluster"]),
        h("span", {}, [h("i", { class: "line explicit" }), "explicit link"]),
        showShared && h("span", {}, [h("i", {class:"line shared"}),"shared metadata"]),
        h("span", {}, [h("i", { class: "line semantic" }), "semantic overlay"]),
        h("span", {}, [h("i", { class: "line selected-incoming" }), "selected incoming"]),
        h("span", {}, [h("i", { class: "line selected-outgoing" }), "selected outgoing"]),
      ]),
      contextLost && h("div", { class: "toast-error", role: "status" }, "Graphics context lost. Waiting for WebGL to recover…"),
      loading && h("div", { class: "graph-loading", role: "status", "aria-live": "polite", "data-stage": loading.stage }, [
        h("div", { class: "graph-loading-heading" }, [h("span", {}, loading.stage), h("span", {}, `${Math.max(0, (loadingTick || performance.now()) - loading.started).toFixed(0)} ms`)]),
        h("div", { class: "graph-loading-track", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": loading.percent }, h("i", { style: `width:${loading.percent}%` })),
        h("p", {}, loading.detail),
      ]),
      !contextLost && error && h("div", { class: "toast-error", onClick: () => setError(null) }, error),
    ]),
    h(
      "section",
      { class: "inspector" + (detail ? "" : " empty") },
      detail
        ? h(Inspector, {
            detail,
            selected,
            semanticEnabled,
            semanticEdges: selectedSemanticEdges,
            sharedEdges: showShared ? selectedShared : null,
            diagnostics: diagnostics,
            referenceNodes: graph?.nodes || [],
            onTag: (tag) => {
              changeFilter("all",tag.toLowerCase());
              setQuery(tag);
            },
            onMemory: openMemory,
          })
        : h("p", {}, "Select a memory or cluster to inspect provenance and relationships."),
    ),
  ]);
}

export function uniqueReferences(edges = [], direction) {
  const seen = new Set();
  return edges.filter(edge => {
    const key = edge[direction] || (edge.raw_target || "").split("#")[0];
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function Inspector({ detail, selected, semanticEnabled, semanticEdges, sharedEdges, diagnostics = [], referenceNodes = [], onTag, onMemory }) {
  const node = detail.node || selected;
  const explicit = edges => (edges || []).filter(edge => edge.kind === "explicit");
  const inbound = uniqueReferences(explicit(detail.inbound), "source");
  const outbound = uniqueReferences(explicit(detail.outbound), "target");
  const linked = new Set([...inbound.map(e=>e.source),...outbound.map(e=>e.target)]);
  const tags = node.tags || [];
  const edgeLine = (edge, id) =>
    h("li", {}, [
      h("button", { class: "link-button", disabled: !id, onClick: () => id && onMemory(id) }, edge.source === node.id ? edge.raw_target || id || "missing" : referenceNodes.find(item => item.id === id)?.path || id || "missing"),
      " ",
      h("small", {}, edge.resolution || edge.kind || ""),
    ]);
  const proposalLine = (proposal) =>
    h("li", {}, [
      h("code", {}, proposal.status),
      " ",
      h("a", { class: "editor-link", href: "/editor/proposals#id=" + encodeURIComponent(proposal.proposal_id) }, proposal.intent || proposal.proposal_id),
      " ",
      h("small", {}, proposal.author || ""),
    ]);
  const assetLine = (asset) =>
    h("li", {}, [h("code", {}, `${asset.asset_kind}:${asset.version}`), ` ${asset.payload_bytes || 0} bytes`]);
  const tagButton = (tag) => h("button", { class: "tag", onClick: () => onTag(tag) }, tag);
  const members = detail.nodes
    ? h("details", { open: true }, [
        h("summary", {}, `Cluster members (${detail.nodes.length})`),
        h(
          "ul",
          {},
          detail.nodes.slice(0, 80).map((member) =>
            h("li", {}, [
              h("button", { class: "link-button", onClick: () => onMemory(member.id) }, member.path),
              " ",
              member.title,
              " ",
              (member.tags || []).map(tagButton),
            ]),
          ),
        ),
      ])
    : null;

  return h("div", {}, [
    h("h2", {}, node.title || node.label),
    h("code", {}, node.path || node.namespace),
    node.path?.endsWith(".md") && h("a", { class: "editor-link", href: "/editor#path=" + encodeURIComponent(node.path) }, "Open in editor"),
    tags.length ? h("p", { class: "tags" }, tags.map(tagButton)) : null,
    !node.member_count && diagnostics.length ? h("section", { class: "node-findings", "aria-label": "Node diagnostics" }, [
      h("h3", {}, `Diagnostics (${diagnostics.length})`),
      h("ul", {}, diagnostics.map(d => h("li", { class: d.severity, title: diagnosticSummary([d]) }, `${d.severity}: ${d.rule.replaceAll("_", " ")} — ${d.message}`))),
    ]) : null,
    h(
      "dl",
      {},
      Object.entries({
        type: node.type,
        status: node.status,
        namespace: node.namespace,
        members: node.member_count,
        updated: node.updated_at,
        updated_by: node.updated_by,
        markdown_bytes: node.markdown_bytes,
        asset_bytes: node.asset_bytes,
        proposals: node.proposal_count,
        embedding: node.embedding?.status,
      })
        .filter(([, value]) => value != null)
        .flatMap(([key, value]) => [h("dt", {}, key), h("dd", {}, String(value))]),
    ),
    detail.preview && h("pre", { class: "preview" }, detail.preview),
    node.path?.startsWith("/trash/") && h("p", {}, "Trashed. Restore or permanently delete through authenticated memory tools. Git history is retained."),
    detail.error && h("p", { role: "alert", "data-testid": "inspector-error" }, detail.error),
    detail.navigationError && h("p", { role: "alert", "data-testid": "neighbourhood-error" }, `Node details loaded; graph neighbourhood unavailable: ${detail.navigationError}`),
    detail.loading && h("p", { class: "selection-detail", "data-testid": "inspector-loading" }, "Loading relationships, assets and proposals…"),
    members,
    detail.truncated && h("p", {}, "Relationship display is truncated; degree and orphan status use the complete permitted link set."),
    !detail.cluster && h("div", {}, [
      h("h3", {}, "Explicit links"),
      h("p", { "data-testid": "relationship-summary" }, relationshipSummary(detail)),
      (detail.error || detail.navigationError) && h("button", { onClick: () => onMemory(node.id), "data-testid": "retry-node-detail" }, "Retry node details"),
      h("div", { class: "link-lists" }, [
        inbound?.length
          ? h("div", {}, [
              h("h4", {}, "Inbound"),
              h("ul", {}, inbound.slice(0, 30).map((edge) => edgeLine(edge, edge.source))),
            ])
          : null,
        outbound?.length
          ? h("div", {}, [
              h("h4", {}, "Outbound"),
              h("ul", {}, outbound.slice(0, 30).map((edge) => edgeLine(edge, edge.target))),
            ])
          : null,
      ]),
      h("h3", {}, "Semantic neighbours"),
      semanticEdges?.length
        ? h(
            "ul",
            {},
            semanticEdges.map((edge) => {
              const other = edge.other || { id: edge.source === node.id ? edge.target : edge.source };
              return h("li", {}, [
                h("button", { class: "link-button", onClick: () => onMemory(other.id) }, other.title || other.path || other.id),
                ` cosine ${(edge.similarity || 0).toFixed(3)}`,
                linked.has(other.id) && h("small", {class:"also-linked"}, " · also explicitly linked"),
                h("small", {}, ` ${edge.model_id || "embedding"} · ${edge.embedding_revision || ""}`),
              ]);
            }),
          )
        : h("p", {}, semanticEnabled ? "No semantic neighbours above the current threshold in this view." : "Semantic layer hidden."),
      sharedEdges && h("div", {class:"metadata-links"}, [
        h("h3", {}, "Shared metadata"),
        h("small", {}, "Sampled associations in this view, not document links."),
        h("ul", {}, sharedEdges.slice(0,30).map(edge => h("li", {}, [
          h("button", { class:"link-button", onClick:()=>onMemory(edge.other.id) }, edge.other.title || edge.other.path || edge.other.id),
          h("small", {}, ` · ${edge.kind.slice(7)}${edge.kind !== "shared_provenance" && edge.raw_target ? ": "+edge.raw_target : ""}`),
        ]))),
      ]),
      h("h3", {}, ["Assets / ", h("a", { class: "editor-link", href: "/editor/proposals" }, "Proposals")]),
      detail.loading
        ? h("p", {}, "Loading…")
        : detail.error ? h("p", {}, "Assets unavailable.") : detail.assets?.length ? h("ul", {}, detail.assets.map(assetLine)) : h("p", {}, "No assets."),
      detail.loading
        ? null
        : detail.error ? h("p", {}, "Proposals unavailable.") : detail.proposals?.length ? h("ul", {}, detail.proposals.map(proposalLine)) : h("p", {}, "No proposals."),
    ]),
  ]);
}

render(h(App), document.getElementById("app"));
