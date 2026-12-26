// Lightweight REST API client for av-server.

async function fetchJson(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`API ${resp.status} for ${url}`);
  }
  return resp.json();
}

export function fetchBuildInfo() {
  return fetchJson("/api/v1/build");
}

export function fetchSystems() {
  return fetchJson("/api/v1/systems");
}

export function fetchManifest() {
  return fetchJson("/api/v1/manifest");
}

export function searchStructures({ q = "", lang = "all", system = "", region = "", limit = 25 } = {}) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (lang && lang !== "all") params.set("lang", lang);
  if (system) params.set("system", system);
  if (region) params.set("region", region);
  params.set("limit", String(limit));
  return fetchJson(`/api/v1/structures/search?${params.toString()}`);
}

export function fetchStructureDetail(id) {
  return fetchJson(`/api/v1/structures/${encodeURIComponent(id)}`);
}
