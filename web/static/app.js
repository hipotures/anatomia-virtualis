// Main desktop bootstrap wiring av-server API, Meshopt Web Worker loader,
// THREE.BatchedMesh anatomy scene, and The Mechanics UI.

import {
  fetchBuildInfo,
  fetchManifest,
  fetchStructureDetail,
  fetchSystems,
  searchStructures,
} from "./api.js";
import { AnatomyScene } from "./anatomy-scene.js";
import { AtlasUI } from "./ui.js";
import { ShardWorkerLoader } from "./worker-loader.js";

async function boot() {
  const sceneEl = document.getElementById("av-scene");
  if (!sceneEl.hasLoaded) {
    await new Promise((resolve) => sceneEl.addEventListener("loaded", resolve, { once: true }));
  }

  const workerLoader = new ShardWorkerLoader();
  let systemsMeta = [];
  let regionsMeta = [];
  let activeLod = "lod1";
  let currentDetail = null;
  let countsBySystem = new Map();

  const ui = new AtlasUI({
    onLanguageChange: () => {
      ui.refreshSystemLabels();
      ui.renderRegions(regionsMeta);
      ui.renderInspector(currentDetail, scene.state);
    },
    onSearch: async (q) => {
      try {
        const data = await searchStructures({ q, limit: 25 });
        ui.renderSearchResults(data.results || []);
      } catch (err) {
        console.error("Search failed:", err);
      }
    },
    onSelectResult: (id) => {
      scene.selectStructure(id, { focusCamera: true });
    },
    onDissectionChange: (mode, factor) => {
      scene.setDissection(mode, factor);
    },
    onLodChange: (lod) => {
      if (lod === activeLod) return;
      activeLod = lod;
      loadAllShards(lod);
    },
    onSystemToggle: (systemId, visible) => {
      scene.setSystemVisible(systemId, visible);
    },
    onRegionSelect: (preset) => {
      scene.focusRegion(preset);
    },
    onClipChange: (axis, pos, flip) => {
      scene.setClipping(axis, pos, flip);
    },
    onIsolate: () => {
      scene.isolateSelected();
      ui.renderInspector(currentDetail, scene.state);
    },
    onHide: () => {
      scene.hideSelected();
    },
    onGhostOthers: () => {
      scene.toggleGhostOthers();
      ui.renderInspector(currentDetail, scene.state);
    },
    onFocus: (id) => {
      scene.focusStructure(id);
    },
    onResetAll: () => {
      scene.resetVisibility();
      scene.focusRegion(null);
      ui.setAllSystemCheckboxes(true);
      ui.renderInspector(currentDetail, scene.state);
    },
  });

  const scene = new AnatomyScene(sceneEl, {
    onTelemetry: (tel) => ui.updateTelemetry(tel),
    onHover: (id, pos) => {
      const rec = id !== null ? scene.structuresById.get(id) : null;
      ui.renderHover(rec, pos);
    },
    onHoverMove: (id, pos) => {
      const rec = id !== null ? scene.structuresById.get(id) : null;
      ui.renderHover(rec, pos);
    },
    onSelect: async (id) => {
      if (id === null) {
        currentDetail = null;
        ui.renderInspector(null, scene.state);
        return;
      }
      try {
        currentDetail = await fetchStructureDetail(id);
        ui.renderInspector(currentDetail, scene.state);
      } catch (err) {
        console.error("Detail fetch failed:", err);
      }
    },
  });

  scene.init();
  ui.setLoadingStatus("Loading catalog manifest…");

  const [build, systemsResp, manifest] = await Promise.all([
    fetchBuildInfo(),
    fetchSystems(),
    fetchManifest(),
  ]);

  ui.setBuildHeader(build);
  scene.setManifest(manifest);

  systemsMeta = systemsResp.systems || [];
  regionsMeta = systemsResp.regions || [];

  countsBySystem = new Map();
  for (const s of manifest.structures) {
    countsBySystem.set(s.system_id, (countsBySystem.get(s.system_id) || 0) + 1);
  }

  ui.renderSystems(systemsMeta, countsBySystem);
  ui.renderRegions(regionsMeta);
  ui.renderInspector(null, scene.state);

  // Expose debug handle for automated browser validation scripts (M2/M3).
  window.__AV__ = { scene, ui, manifest, build };

  async function loadAllShards(lod) {
    const t0 = performance.now();
    let loaded = 0;
    const total = systemsMeta.length;
    ui.setLoadingStatus(`Decoding ${lod.toUpperCase()} shards in Web Worker (0/${total})…`);

    // Load skeletal first for immediate visual silhouette, then stream remaining systems.
    const ordered = [...systemsMeta].sort((a, b) => {
      if (a.id === "skeletal") return -1;
      if (b.id === "skeletal") return 1;
      return a.id.localeCompare(b.id);
    });

    for (const sys of ordered) {
      const shard = sys.shards?.[lod];
      if (!shard) continue;
      if (lod !== activeLod) return; // Cancelled by newer LOD switch.

      ui.setSystemLoadState(sys.id, countsBySystem.get(sys.id) ?? 0, "loading…");
      try {
        const res = await workerLoader.loadShard(sys.id, lod, shard.url);
        if (lod !== activeLod) return;
        scene.mountSystemShard(sys.id, lod, res);
        loaded += 1;
        ui.setSystemLoadState(
          sys.id,
          countsBySystem.get(sys.id) ?? 0,
          `${res.decodeMs.toFixed(0)}ms`
        );
        ui.setLoadingStatus(
          loaded < total
            ? `Decoding ${lod.toUpperCase()} shards in Web Worker (${loaded}/${total})…`
            : ""
        );
      } catch (err) {
        console.error(`Failed loading shard ${sys.id} (${lod}):`, err);
        ui.setSystemLoadState(sys.id, countsBySystem.get(sys.id) ?? 0, "ERR");
      }
    }

    const totalMs = (performance.now() - t0).toFixed(0);
    console.info(
      `[Anatomia Virtualis] Loaded ${loaded}/${total} ${lod.toUpperCase()} shards in ${totalMs} ms`
    );
  }

  await loadAllShards(activeLod);
}

boot().catch((err) => {
  console.error("Bootstrap error:", err);
  const el = document.getElementById("loading-status");
  if (el) {
    el.hidden = false;
    el.textContent = `Load error: ${err.message}`;
  }
});
