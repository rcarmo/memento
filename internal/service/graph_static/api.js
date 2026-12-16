const prefix = document.documentElement.dataset.graphPrefix || "/graph";

// Apply the requested simulation before any snapshot request. The server
// resolves the name on each request; an unknown name must never mean "all".
let simulatedPrincipal = new URLSearchParams(location.search).get("as")?.trim() || "";
let includeTrash = false;

function buildHeaders(headers = {}) {
  const merged = new Headers(headers || {});
  if (!merged.has("Content-Type")) merged.set("Content-Type", "application/json");
  if (simulatedPrincipal) merged.set("X-Memento-Simulated-Principal", simulatedPrincipal);
  if (includeTrash) merged.set("X-Memento-Include-Trash", "true");
  return merged;
}

async function request(path, options = {}) {
  const started = performance.now();
  const response = await fetch(`${prefix}/api/v1${path}`, {
    cache: "no-store",
    ...options,
    headers: buildHeaders(options.headers),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Invalid graph response (${response.status})`);
  }
  if (!response.ok) throw new Error(payload.error || `Graph request failed (${response.status})`);
  return { payload, elapsed: performance.now() - started, bytes: text.length };
}

async function download(path, payload) {
  const response = await fetch(`${prefix}/api/v1${path}`, {
    method: "POST",
    cache: "no-store",
    headers: buildHeaders(),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    let message = `Graph export failed (${response.status})`;
    try {
      message = (await response.json()).error || message;
    } catch {}
    throw new Error(message);
  }
  return response.blob();
}

export const graphApi = {
  initialPrincipal: simulatedPrincipal,
  setIncludeTrash(value) { includeTrash = Boolean(value); },
  status: () => request("/status"),
  principals: () => request("/principals"),
  setSimulatedPrincipal: (name) => {
    simulatedPrincipal = typeof name === "string" ? name.trim() : "";
  },
  overview: (options = {}) => request("/overview", options),
  detail: (id, options = {}) => request(`/memories/${encodeURIComponent(id)}`, options),
  neighbourhood: (id, options = {}) => request(`/neighbourhood/${encodeURIComponent(id)}`, options),
  search: (query, options = {}) => request("/search", { ...options, method: "POST", body: JSON.stringify({ query }) }),
  cluster: (id, options = {}) => request(`/clusters/${encodeURIComponent(id)}`, options),
  refreshStatus: () => request("/embeddings/status"),
  refresh: (scope, conceptIds = [], confirmFull = false) =>
    request("/embeddings/refresh", {
      method: "POST",
      body: JSON.stringify({ scope, concept_ids: conceptIds, confirm_full: confirmFull }),
    }),
  exportSvg: (conceptIds, settings = {}) =>
    download("/export/svg", { concept_ids: conceptIds, settings }),
  exportJson: (conceptIds, settings = {}) =>
    download("/export/json", { concept_ids: conceptIds, settings }),
};
