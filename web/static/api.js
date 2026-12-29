// Lightweight REST API client for av-server.
const atlas = new URLSearchParams(globalThis.location?.search).get("atlas");
export const atlasPrefix = ["female", "fitted"].includes(atlas) ? "/" + atlas : "";

export function registrationLabel(s) {
  if (atlasPrefix !== "/fitted") return "";
  if (s.attribution_id === "denver-vhf-human-atlas") return "fitDenver";
  if (["z-anatomy-bodyparts3d", "dundee-cranial-nerves"].includes(s.attribution_id)) return "fitDonor";
  return "fitReference";
}

async function fetchJson(url) {
  const resp = await fetch(atlasPrefix + url);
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

export async function generateQuiz(payload) {
  const resp = await fetch(atlasPrefix + "/api/v1/quiz/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw new Error(`Quiz API ${resp.status}`);
  }
  return resp.json();
}

export async function sendSessionCommand(code, command) {
  const token=document.getElementById("instructor-key").value;
  const resp = await fetch(`${atlasPrefix}/api/v1/session/${encodeURIComponent(code)}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization:"Bearer "+token },
    body: JSON.stringify(command),
  });
  if (!resp.ok) {
    throw new Error(`Session command API ${resp.status}`);
  }
  return resp.json();
}
