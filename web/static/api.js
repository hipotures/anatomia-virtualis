// Lightweight REST API client for av-server.
const atlas = new URLSearchParams(globalThis.location?.search).get("atlas");
export const atlasPrefix = ["female", "fitted"].includes(atlas) ? "/" + atlas : "";

export function sourceSideConflict(part) {
  return (part.laterality === "left" && part.bbox_max[0] < 0) ||
    (part.laterality === "right" && part.bbox_min[0] > 0);
}

export function registrationLabel(s) {
  if (atlasPrefix !== "/fitted") return "";
  if (s.attribution_id === "denver-vhf-human-atlas") return "fitDenver";
  if (["z-anatomy-bodyparts3d", "dundee-cranial-nerves"].includes(s.attribution_id)) return "fitDonor";
  return "fitReference";
}

async function fetchJson(url, cache = "default") {
  const resp = await fetch(atlasPrefix + url, { cache });
  if (!resp.ok) {
    throw new Error(`API ${resp.status} for ${url}`);
  }
  return resp.json();
}

export function fetchSystems() {
  return fetchJson("/api/v1/systems", "no-store");
}

export async function fetchCatalog() {
  // Only the first attempt can reuse a cached manifest. Source digests
  // alone cannot distinguish two different LOD bakes of the same input.
  for (const cache of ["default", "reload"]) {
    const [build, systems, manifest] = await Promise.all([
      fetchJson("/api/v1/build", "no-store"),
      fetchSystems(),
      fetchJson("/api/v1/manifest", cache),
    ]);
    const source = build.provenance?.source_sha256;
    if (!source || ![systems, manifest].every(m =>
      m.schema_version === build.schema_version && m.provenance?.source_sha256 === source)) continue;
    if (build.structure_count !== manifest.structures.length ||
        systems.systems.length !== manifest.systems.length) continue;
    const aligned = systems.systems.every(sys => {
      const meta = manifest.systems.find(s => s.id === sys.id);
      return meta && Object.keys(meta.shards).length === Object.keys(sys.shards).length &&
        Object.entries(sys.shards).every(([lod, shard]) =>
          meta.shards[lod]?.sha256 === shard.sha256 && meta.shards[lod]?.file === shard.file);
    });
    if (aligned) return [build, systems, manifest];
  }
  throw new Error("Atlas metadata changed during loading");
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
