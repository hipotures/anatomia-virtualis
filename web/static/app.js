// Main desktop + Meta Quest 3 WebXR bootstrap wiring av-server API,
// Meshopt Web Worker loader, THREE.BatchedMesh anatomy scene, The Mechanics UI,
// 3-panel spatial VR cockpit, Touch Plus controllers, and Auto 72Hz quality controller.

import {
  atlasPrefix,
  fetchCatalog,
  fetchStructureDetail,
  fetchSystems,
  generateQuiz,
  searchStructures,
  sendSessionCommand,
} from "./api.js";
import { installTemporal } from "./temporal.js";
import { installSurface } from "./surface.js";
import { AnatomyScene } from "./anatomy-scene.js";
import { loadPrefs, nextAnatLang, resetPrefs, savePrefs } from "./i18n.js";
import { cyclePaletteMode } from "./materials.js";
import { DissectionHistory } from "./dissection-history.js";
import { PinQuizController } from "./quiz.js";
import { RemoteSessionClient } from "./remote-sse.js";
import { renderStudyCard } from "./knowledge.js";
import { installStudy } from "./study.js";
import { TelemetryLogger, gazeAngleDeg } from "./telemetry-log.js";
import { XrBenchmark } from "./xr-benchmark.js";
import { installWatch } from "./watch.js";
import { AtlasUI } from "./ui.js";
import {
  MrOcclusionManager,
  buildMrSessionInitTiers,
  cycleEnvOcclusionMode,
  envOcclusionModeLabel,
} from "./mr-occlusion.js";
import { VrControllerManager } from "./vr-controls.js";
import { VrHandManager } from "./vr-hands.js";
import {
  LodQueueCoordinator,
  QualityController,
  VrKeyboardState,
  cycleHeightPreset,
  cycleVisualMode,
  waitForLodFrame,
} from "./vr-logic.js";
import { VrPanelRig } from "./vr-panels.js";
import { ShardWorkerLoader } from "./worker-loader.js";

function showAtlasRetry() {
  const retry = document.getElementById("atlas-retry");
  retry.textContent = document.documentElement.lang === "pl"
    ? "Nie udało się załadować atlasu. Spróbuj ponownie"
    : "Atlas failed to load. Retry";
  retry.hidden = false;
  retry.onclick = () => location.reload();
}

async function boot() {
  const sceneEl = document.getElementById("av-scene");
  if (!sceneEl.hasLoaded) {
    await new Promise((resolve) => sceneEl.addEventListener("loaded", resolve, { once: true }));
  }

  let prefs = loadPrefs();
  const workerLoader = new ShardWorkerLoader();
  const quality = new QualityController("auto", {
    sessionMode: "desktop",
    desktopProfile: "native",
    desktopUserLod: prefs.lod,
    devicePixelRatio: window.devicePixelRatio || 1,
  });
  const lodQueue = new LodQueueCoordinator([]);
  const detailSelect = document.getElementById("inspection-lod");
  const detailStatus = document.getElementById("inspection-status");
  let macroObjects = [];
  const vrKeyboard = new VrKeyboardState();
  const quiz = new PinQuizController();

  let systemsMeta = [];
  let regionsMeta = [];
  let activeLod = prefs.lod;
  let telemetryLog = null;
  let benchmark = null;
  let watch = null;
  let currentDetail = null;
  let vrSearchResults = [];
  let countsBySystem = new Map();
  let panelRig = null;
  let vrControls = null;
  let vrHands = null;
  let mrOcclusion = null;
  let activeArSession = null;
  let vrInfoTab = "inspector";
  let sseStatus = "disconnected";
  let preQuizSnapshot = null;
  let detailReqId = 0;

  const uiLayer = document.getElementById("ui-layer");

  function renderCurrentInspector() {
    const id = currentDetail?.structure?.id;
    const isDetached = id !== undefined && id !== null && scene.isOrganDetached(id);
    const branch = id != null ? scene.getBranchGroupInfo(id) : { count: 0, totalCount: 0 };
    const regionLayer = id != null ? scene.getRegionLayerGroupInfo(id) : { count: 0 };
    ui.renderInspector(currentDetail, scene.state, {
      isDetached,
      branchCount: branch.count,
      branchTotal: branch.totalCount,
      regionLayerCount: regionLayer.count,
    });
    if(currentDetail?.structure&&!scene.state.examMode)
      renderStudyCard(scene,ui,currentDetail.structure,ui.els.inspectorBody,currentDetail.study);
  }

  function setCutaneousVisible(show) {
    if (!quiz.isActive()) scene.setCutaneousVisible(show);
    ui.els.toggleCutaneous.checked = !scene.state.hideCutaneous;
    panelRig?.markDirty("nav");
  }

  function syncDissectionControls() {
    ui.setSpreadLayoutState(scene.state.mode, scene.state.spreadLayout);
    ui.setLayerState(scene.state.maxDissectionLayer);
    ui.setPeelingState(scene.state.peelingMode);
    ui.setPeelModeState(scene.state.peelMode);
    ui.setPoseState(scene.state.bodyPose);
    ui.setFasciaState(scene.state.showFascia);
    ui.els.toggleCutaneous.checked = !scene.state.hideCutaneous;
    ui.syncSystemCheckboxes(scene.state.systemVisible);
    ui.setHistoryState(scene.history.summary(), scene.detachedTransforms.size);
    renderCurrentInspector();
    panelRig?.markDirty();
    vrHands?.markWristDirty();
  }

  function syncQuizViews() {
    ui.renderQuizHud(quiz.summary());
    renderCurrentInspector();
    syncVrSelectionLabel();
    panelRig?.markDirty("info");
  }

  let quizRequest = 0;
  function restoreQuizScene() {
    scene.clearPin();
    scene.setExamMode(false);
    ui.setExamMode(false);
    if (!preQuizSnapshot) return;
    const saved = preQuizSnapshot;
    preQuizSnapshot = null;
    Object.assign(scene.state,saved.state);
    scene.detachedTransforms = saved.detached;
    scene.history = saved.history;
    scene._pinChoice=null;
    scene.syncStudy?.();
    scene.refreshHidden?.();
    scene.orbit = saved.orbit;
    scene._dissectionAnim = null;
    scene._returnAnims.clear();
    scene.rootGroup.matrix.copy(saved.matrix).decompose(scene.rootGroup.position, scene.rootGroup.quaternion, scene.rootGroup.scale);
    scene.rootGroup.updateMatrixWorld(true);
    scene.clipPlane.copy(saved.plane);
    scene.setClipping(scene.state.clipAxis,scene.state.clipPos,scene.state.clipFlip);
    scene.setPaletteMode(scene.state.palette);
    scene.setDissection(scene.state.mode,scene.state.explodeFactor);
    scene.applyVisibilityAndHighlights();
    if (saved.pin != null) scene.setPinTarget(saved.pin);
    ui.setDissectionReadout(scene.state.mode,scene.state.explodeFactor);
    syncDissectionControls();
  }

  function presentCurrentQuizQuestion() {
    const {mode,question:q} = quiz.summary();
    if (!q) {
      restoreQuizScene();
      syncQuizViews();
      return;
    }
    scene.clearPin();
    scene.setClipping("off",0.5,false);
    scene._dissectionAnim=null;
    scene.resetVisibility();
    Object.assign(scene.state,{selectedId:null,showFascia:true,visualMode:"normal",peelingMode:false,compareIds:null});
    for (const id of scene.systemOrder) scene.state.systemVisible.set(id, id === q.system_id);
    scene.setDissection("assembled",0);
    scene.applyVisibilityAndHighlights();
    if (mode === "identify_pin") {
      scene.setPinTarget(q.target_id,{ghostOthers:true});
      if (!vrControls?.inVr) scene.focusStructure(q.target_id);
    } else if (!vrControls?.inVr) scene.focusRegion(null);
    syncDissectionControls();
    syncQuizViews();
  }

  async function startQuiz(mode, systemId = "") {
    if (quiz.isActive()) return;
    const request = ++quizRequest;
    try {
      const session = await generateQuiz({mode,count:5,lang:ui.lang,system:systemId || null,
        region:document.getElementById("quiz-region").value || null});
      if (request !== quizRequest) return;
      if (!session.questions?.length) throw new Error("No matching structures");
      if (session.questions.some(q => !scene.systems.get(q.system_id)?.batchedMesh))
        throw new Error("Wait for the atlas to load");
      scene.rootGroup.updateMatrixWorld(true);
      scene.clearReference?.();
      scene.studyOverlay?.clear();
      preQuizSnapshot = {
        state:structuredClone(scene.state), detached:new Map(scene.detachedTransforms), history:scene.history,
        orbit:{...scene.orbit,dragging:false,target:scene.orbit.target.clone(),goalTarget:scene.orbit.goalTarget.clone()},
        plane:scene.clipPlane.clone(), matrix:scene.rootGroup.matrix.clone(),pin:scene.pinnedStructureId,
      };
      scene.clearMeasure?.();
      scene.history = new DissectionHistory();
      detailReqId++;
      vrSearchResults = [];
      scene.setExamMode(true);
      ui.setExamMode(true);
      quiz.exam = document.getElementById("quiz-exam").checked;
      quiz.start(session);
      vrInfoTab = "quiz";
      presentCurrentQuizQuestion();
    } catch (err) {
      stopQuiz();
      ui.setLoadingStatus("Quiz · " + err.message);
      vrControls?.showToast(err.message);
    }
  }

  function stopQuiz() {
    quizRequest++;
    quiz.stop();
    restoreQuizScene();
    vrInfoTab = "inspector";
    syncQuizViews();
  }

  function onPick(id, hit) {
    if (!quiz.isActive()) return scene.studyPick?.(hit) || false;
    if (id != null && quiz.summary().mode === "find_structure") handleQuizAnswer(id,quiz.index);
    return true;
  }

  function handleQuizAnswer(pickedId, expectedIndex = null) {
    const res = quiz.submitAnswer(pickedId, scene.structuresById, { expectedIndex });
    if (!res) return;
    vrControls?.showToast(
      res.outcome.correct
        ? `Correct! (${res.score}/${res.total})`
        : `Missed (${res.outcome.expectedNameEn})`
    );
    presentCurrentQuizQuestion();
  }

  function triggerQuizHint() {
    if (quiz.exam) return;
    const hint = quiz.nextHint();
    const q = quiz.currentQuestion();
    if (hint.ghostOthers && q) {
      scene.state.selectedId = q.target_id;
      scene.state.ghostOthers = true;
      scene.applyVisibilityAndHighlights();
    }
    if (hint.text) {
      vrControls?.showToast(`Hint ${hint.level}: ${hint.text}`);
    }
    syncQuizViews();
  }

  function resetSharedScene() {
    scene.clearPin();
    scene.selectStructure(null);
    scene.setHovered(null, null);
    Object.assign(scene.state, {
      secondAxis: "off", secondPos: 0.5, secondFlip: false, sliceMm: 0,
      sectionView: false, box: false,
    });
    scene.setClipping("off", 0.5, false);
    scene.setDissection("assembled", 0);
    scene.resetVisibility();
    scene.setVisualMode("normal");
    runLodTasks(lodQueue.exitDrilldown());
    scene.syncStudy?.();
    syncDissectionControls();
    syncVrSelectionLabel();
  }

  function applyRemoteCommand(cmd) {
    if (!cmd || !cmd.type || quiz.isActive() || benchmark?.running || watch?.running) return;
    switch (cmd.type) {
      case "highlight":
        scene.selectStructure(cmd.structure_id, { focusCamera: Boolean(cmd.focus) });
        vrControls?.showToast(`Instructor highlighted #${cmd.structure_id}`);
        break;
      case "explode":
        scene.animateDissection(cmd.mode || "radial", Number(cmd.factor ?? 0), {
          durationMs: 2800,
          frameDesktop: true,
        });
        vrControls?.showToast(`Instructor explode: ${Math.round((cmd.factor ?? 0) * 100)}%`);
        break;
      case "toggle_system":
        scene.setSystemVisible(cmd.system_id, Boolean(cmd.visible));
        panelRig?.markDirty("nav");
        vrControls?.showToast(`System ${cmd.system_id}: ${cmd.visible ? "ON" : "OFF"}`);
        break;
      case "clip":
        scene.setClipping(cmd.axis || "off", Number(cmd.pos ?? 0.5), Boolean(cmd.flip));
        panelRig?.markDirty("ctrl");
        break;
      case "pointer":
        scene.selectStructure(cmd.structure_id);
        scene.setPinTarget(cmd.structure_id);
        vrControls?.showToast("Instructor pointer");
        break;
      case "push_pin":
        scene.setPinTarget(cmd.structure_id, { ghostOthers: Boolean(cmd.ghost_others) });
        if (!vrControls?.inVr) {
          scene.focusStructure(cmd.structure_id);
        }
        vrControls?.showToast(cmd.prompt || "Instructor placed a 3D Pin");
        panelRig?.markDirty("info");
        break;
      case "clear_pin":
        scene.clearPin();
        if (scene.state.ghostOthers) {
          scene.state.ghostOthers = false;
          scene.applyVisibilityAndHighlights();
        }
        vrControls?.showToast("Instructor cleared Pin");
        panelRig?.markDirty("info");
        break;
      case "reset":
        resetSharedScene();
        vrControls?.showToast("Instructor reset scene");
        break;
      default:
        break;
    }
  }

  const remoteSse = new RemoteSessionClient(
    (cmd) => applyRemoteCommand(cmd),
    (status, code) => {
      sseStatus = status;
      ui.setSseStatus(status, code);
      panelRig?.markDirty("info");
    }
  );

  async function runLodTasks(tasks, { showProgress = false } = {}) {
    renderInspectionStatus();
    if (!tasks || tasks.length === 0) return;
    const ordered = [...tasks].sort((a, b) => {
      // When changing focus, release the old high-detail system first.
      if (a.lod !== b.lod && (a.lod === "lod1" || b.lod === "lod1")) return a.lod === "lod1" ? -1 : 1;
      if (a.systemId === "skeletal") return -1;
      if (b.systemId === "skeletal") return 1;
      return a.systemId.localeCompare(b.systemId);
    });
    const t0 = performance.now();
    let loaded = 0;
    const total = ordered.length;
    if (showProgress) {
      ui.setLoadingStatus(`Decoding ${ordered[0].lod.toUpperCase()} shards in Web Worker (0/${total})…`);
    }

    for (const [i, task] of ordered.entries()) {
      const { systemId, lod, gen } = task;
      if (lodQueue.systems.get(systemId)?.gen !== gen) continue;
      const sysMeta = systemsMeta.find((m) => m.id === systemId);
      const shard = sysMeta?.shards?.[lod];
      if (!shard) {
        lodQueue.markFailed(systemId, gen);
        continue;
      }
      ui.setSystemLoadState(systemId, countsBySystem.get(systemId) ?? 0, `${lod.toUpperCase()}…`);
      try {
        let res;
        try {
          const next = ordered[i + 1];
          const ahead = showProgress && lod === "lod1" && next?.lod === "lod1" &&
            !lodQueue.immersive && lodQueue.systems.get(next.systemId)?.gen === next.gen
            ? systemsMeta.find(m => m.id === next.systemId)?.shards?.lod1?.url : null;
          res = await workerLoader.loadShard(systemId, lod, shard.url, ahead);
        } catch (firstErr) {
          // If server re-baked shards while tab stayed open, refresh /api/v1/systems once on 409.
          if (String(firstErr?.message || "").includes("HTTP 409")) {
            const fresh = await fetchSystems();
            // A new manifest can change every dense ID. Never mount into the old catalog.
            if (JSON.stringify(fresh.systems) !== JSON.stringify(systemsMeta)) {
              if (!sessionStorage.getItem("av.catalog-refresh")) {
                sessionStorage.setItem("av.catalog-refresh","1");
                location.reload();
              }
              throw new Error("Atlas changed. Reload the page.");
            }
            const freshShard = systemsMeta.find((m) => m.id === systemId)?.shards?.[lod];
            if (!freshShard) throw firstErr;
            res = await workerLoader.loadShard(systemId, lod, freshShard.url);
          } else {
            throw firstErr;
          }
        }
        if (res.parts.some(p=>scene.structuresById.get(p.structureId)?.za_name!==p.zaName))
          throw new Error("Shard and manifest mismatch");
        if (lodQueue.systems.get(systemId)?.gen !== gen) continue;
        if (loaded > 0) {
          await waitForLodFrame(sceneEl.renderer.xr.getSession());
          if (lodQueue.systems.get(systemId)?.gen !== gen) continue;
        }
        const tMount = performance.now();
        scene.mountSystemShard(systemId, lod, res);
        lodQueue.commitLoaded(systemId, lod, gen);
        const mountMs = performance.now() - tMount;
        loaded += 1;
        ui.setSystemLoadState(
          systemId,
          countsBySystem.get(systemId) ?? 0,
          `${lod.toUpperCase()} ${res.decodeMs.toFixed(0)}+${mountMs.toFixed(0)}ms`
        );
        if (showProgress) {
          ui.setLoadingStatus(
            loaded < total
              ? `Decoding ${lod.toUpperCase()} shards in Web Worker (${loaded}/${total})…`
              : ""
          );
        }
        panelRig?.markDirty("info");
      } catch (err) {
        if (lodQueue.systems.get(systemId)?.gen !== gen) continue;
        lodQueue.markFailed(systemId, gen);
        console.warn(`Shard load failed for ${systemId} (${lod}):`, err);
        ui.setSystemLoadState(systemId, countsBySystem.get(systemId) ?? 0, "ERR");
      }
      renderInspectionStatus();
    }
    renderInspectionStatus();
    if (showProgress) ui.setLoadingStatus("");
    const failed = [...lodQueue.systems.values()].some(rec =>
      !rec.loading && rec.loadedLod !== rec.desiredLod);
    if (failed) showAtlasRetry();
    else document.getElementById("atlas-retry").hidden = true;

    if (showProgress && loaded > 0) {
      const totalMs = (performance.now() - t0).toFixed(0);
      console.info(
        `[Anatomia Virtualis] Loaded ${loaded}/${total} shards in ${totalMs} ms`
      );
    }
  }

  function renderInspectionStatus() {
    const labels = { lod1: "Quest", lod0: "High", ultra: "Ultra", macro: "Macro" };
    const levels = new Set();
    let triangles = 0, pending = 0, failed = 0;
    for (const sys of systemsMeta) {
      const rec = lodQueue.systems.get(sys.id);
      if (rec?.loading) pending++;
      else if (rec?.loadedLod !== rec?.desiredLod) failed++;
      const mounted = scene.systems.get(sys.id)?.loadedLod;
      if (!mounted) continue;
      levels.add(labels[mounted]);
      triangles += sys.shards[mounted].triangle_count;
    }
    const parts = [];
    if (pending) parts.push(`Loading ${pending} systems…`);
    if (failed) parts.push(`${failed} failed`);
    if (levels.size) parts.push([...levels].join(" + "), `${triangles.toLocaleString()} triangles loaded`);
    const selected = scene.structuresById.get(scene.state.selectedId);
    if (selected && !quiz.isActive()) {
      const geo = scene.systems.get(selected.system_id)?.partGeometries.get(selected.id);
      if (geo) parts.push(`${ui.formatName(selected)} · ${(geo.index.count / 3).toLocaleString()} triangles`);
    }
    if (detailSelect.value === "macro" && macroObjects.length) {
      parts.push(`Macro only on ${macroObjects.join(", ")}`);
    }
    detailStatus.textContent = parts.join(" · ");
  }

  async function syncBaseLod(lod, { showProgress = false } = {}) {
    activeLod = lod;
    const inspection = new Map();
    const requested = detailSelect.value;
    if (requested !== "auto") {
      for (const { id, shards } of systemsMeta) {
        const fallback = requested === "macro" && shards.ultra ? "ultra" : "lod0";
        inspection.set(id, shards[requested] ? requested : fallback);
      }
    }
    const tasks = lodQueue.setBaseLod(lod, inspection, quality.sessionMode !== "desktop");
    await runLodTasks(tasks, { showProgress });
  }

  function setLighting(mode) {
    scene.studio.setMode(mode);
    for (const button of document.querySelectorAll("[data-lighting]")) {
      button.setAttribute("aria-pressed", String(button.dataset.lighting === mode));
    }
    if (prefs.lighting !== mode) persistPrefs({ lighting: mode });
    panelRig?.markDirty("ctrl");
  }

  function persistPrefs(patch) {
    prefs = savePrefs({ ...prefs, ...patch });
  }

  function renderQuizRegions() {
    const select = document.getElementById("quiz-region");
    const previous = select.value;
    select.replaceChildren(select.options[0], ...regionsMeta.map(r => new Option(ui.formatName(r), r.id)));
    select.value = previous;
  }

  function applyAnatLang(lang) {
    ui.setAnatLang(lang);
    renderInspectionStatus();
    persistPrefs({ anatLang: lang });
    ui.refreshSystemLabels();
    ui.renderRegions(regionsMeta);
    renderQuizRegions();
    renderCurrentInspector();
    ui.renderQuizHud(quiz.summary());
    syncVrSelectionLabel();
    panelRig?.markDirty();
    vrHands?.markWristDirty();
  }

  function cycleAnatLang() {
    const next = nextAnatLang(ui.lang);
    applyAnatLang(next);
    return next;
  }

  function cycleEnvironment() {
    const order = ["studio", "theatrum", "lab"];
    const idx = order.indexOf(scene.state.environment);
    const next = order[(idx + 1) % order.length];
    scene.setEnvironment(next);
    ui.setEnvironmentState(next);
    persistPrefs({ environment: next });
    panelRig?.markDirty("ctrl");
    ui.setLoadingStatus("");
    const labels = {
      studio: "Environment: Studio",
      theatrum: "Environment: Theatrum (1869)",
      lab: "Environment: Lab",
    };
    vrControls?.showToast(labels[next] || `Environment: ${next}`);
    return next;
  }

  function toggleTheatrum({ fromMrFallback = false } = {}) {
    const next = scene.state.environment === "theatrum" ? "studio" : "theatrum";
    scene.setEnvironment(next);
    ui.setEnvironmentState(next);
    persistPrefs({ environment: next });
    panelRig?.markDirty("ctrl");
    if (next === "theatrum") {
      const msg = fromMrFallback
        ? "MR unavailable — Theatrum Anatomicum (1869) active"
        : "Theatrum Anatomicum · MDCCCLXIX";
      ui.setLoadingStatus(fromMrFallback ? msg : "");
      vrControls?.showToast("Theatrum Anatomicum · 1869");
    } else {
      ui.setLoadingStatus("");
      vrControls?.showToast("Studio Environment");
    }
  }

  // Ensure A-Frame's own AR/VR entry buttons request the full WebXR feature set
  // (including `depthSensing` dict for MR, and clean VR-only features without `depthSensing`).
  const VR_SESSION_CONFIG = {
    requiredFeatures: ["local-floor"],
    optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking"],
  };
  const origEnterVR = typeof sceneEl.enterVR === "function" ? sceneEl.enterVR.bind(sceneEl) : null;
  if (origEnterVR) {
    sceneEl.enterVR = (fromAr = false, ...rest) => {
      if (!fromAr && sceneEl.systems?.webxr) {
        sceneEl.systems.webxr.sessionConfiguration = VR_SESSION_CONFIG;
      }
      return origEnterVR(fromAr, ...rest);
    };
  }
  const requestArWithTiers = async () => {
    const tiers = buildMrSessionInitTiers({ depth: new URLSearchParams(location.search).get("mrDepth") !== "off" });
    let lastErr = null;
    for (const tier of tiers) {
      try {
        if (origEnterVR && sceneEl.systems?.webxr) {
          sceneEl.systems.webxr.sessionConfiguration = tier.init;
          await origEnterVR(true);
          console.info(`[Anatomia Virtualis] AR session granted via tier: ${tier.label}`);
          return;
        }
        const session = await navigator.xr.requestSession("immersive-ar", tier.init);
        activeArSession = session;
        await sceneEl.renderer.xr.setSession(session);
        onXrSessionEntered("mr", session);
        session.addEventListener("end", () => {
          activeArSession = null;
          onXrSessionExited();
        });
        console.info(`[Anatomia Virtualis] AR session granted via direct tier: ${tier.label}`);
        return;
      } catch (err) {
        lastErr = err;
        console.warn(`[Anatomia Virtualis] AR tier '${tier.label}' rejected:`, err?.message || err);
      }
    }
    throw lastErr || new Error("Unable to start immersive-ar session");
  };
  sceneEl.enterAR = () => enterMixedReality();

  async function enterMixedReality() {
    if (!navigator.xr) {
      toggleTheatrum({ fromMrFallback: true });
      return;
    }
    try {
      const supported = await navigator.xr.isSessionSupported("immersive-ar");
      if (!supported) {
        toggleTheatrum({ fromMrFallback: true });
        return;
      }
      scene.setPassthroughVisuals(true);
      await requestArWithTiers();
      vrControls?.showToast("MR Passthrough · 1:1 Scale");
    } catch (err) {
      console.warn("MR passthrough entry failed:", err);
      scene.setPassthroughVisuals(false);
      ui.setLoadingStatus(`MR entry failed: ${err.message}`);
    }
  }

  async function toggleXrPassthrough() {
    const wantMr = !scene.state.passthroughActive;
    // Cleanly end active session and re-enter target XR mode.
    if (activeArSession) {
      await activeArSession.end().catch(() => {});
    } else if (sceneEl.is("vr-mode") || sceneEl.is("ar-mode")) {
      await sceneEl.exitVR?.();
    }
    if (wantMr) {
      try {
        await enterMixedReality();
      } catch (_err) {
        ui.setLoadingStatus("Tap the AR / MR button to enter Mixed Reality Passthrough.");
      }
    } else {
      scene.setPassthroughVisuals(false);
      await sceneEl.enterVR?.();
    }
  }

  function toggleDrilldown() {
    if (scene.state.drilldownRootId !== null) {
      scene.exitDrilldown({ inVr: Boolean(vrControls?.inVr) });
      // Restore base LOD for any system temporarily boosted to LOD0 during drill-down.
      const restoreTasks = lodQueue.exitDrilldown();
      runLodTasks(restoreTasks, { showProgress: false });
      renderCurrentInspector();
      syncVrSelectionLabel();
      panelRig?.markDirty();
      vrControls?.showToast("Exited Drill-down (1:1)");
      return;
    }
    if (!currentDetail) return;
    const inVr = Boolean(vrControls?.inVr);
    let viewerPos = [0, 1.45, 0];
    let forwardDir = [0, 0, -1];
    if (inVr && camEl) {
      const camObj = camEl.getObject3D("camera") || camEl.object3D;
      const p = new window.AFRAME.THREE.Vector3();
      const d = new window.AFRAME.THREE.Vector3(0, 0, -1);
      const q = new window.AFRAME.THREE.Quaternion();
      camObj.getWorldPosition(p);
      camObj.getWorldQuaternion(q);
      d.applyQuaternion(q).normalize();
      viewerPos = [p.x, p.y, p.z];
      forwardDir = [d.x, d.y, d.z];
    }
    const res = scene.enterDrilldown(currentDetail.structure.id, {
      inVr,
      viewerPos,
      forwardDir,
    });
    renderCurrentInspector();
    syncVrSelectionLabel();
    panelRig?.markDirty();
    if (res.systemIds.length > 0) {
      vrControls?.showToast(`Drill-down (${res.targetCount} parts)`);
      runLodTasks(lodQueue.enterDrilldown(res.systemIds));
    }
  }

  function applyQualitySettings(settings) {
    const renderer = sceneEl.renderer;
    const isXr = settings.sessionMode === "vr" || settings.sessionMode === "mr";

    // Disable dual-3D-value-noise micro-detail (`avNoise3`) in WebXR: Quest 3 telemetry showed
    // close-up views (d < 0.5 m) dropping from 77 FPS (sq=0) to 19-31 FPS (sq=1) at 3360x1760
    // once `avPxSize < 0.0065` activated procedural noise across overlapping anatomical layers.
    scene.setShaderQuality(isXr ? 0 : (settings.shaderQuality ?? 1));
    scene.setImmersiveRendering(isXr);

    if (renderer) {
      if (!isXr) {
        // Desktop honors native DPR (capped at 2.0) and never degrades on 60 Hz monitors.
        const desktopDpr = Math.min(2.0, Math.max(0.5, window.devicePixelRatio || 1));
        renderer.setPixelRatio(desktopDpr);
      } else if (typeof renderer.xr?.setFoveation === "function" && Number.isFinite(settings.foveation)) {
        // Active XR sessions adapt via WebXR foveation + shader detail + LOD (never runtime setPixelRatio).
        try {
          renderer.xr.setFoveation(settings.foveation);
        } catch (_err) {
          // Ignore unsupported foveation on desktop WebXR emulators.
        }
      }
    }

    if (settings.lod && (settings.lod !== activeLod || lodQueue.immersive !== isXr)) {
      syncBaseLod(settings.lod, { showProgress: false });
    }
    panelRig?.markDirty();
  }

  function onXrSessionEntered(mode, session = null) {
    watch?.stop();
    if (uiLayer) uiLayer.hidden = true;
    const xrSession = session || sceneEl.renderer?.xr?.getSession?.() || null;
    // Prefer locked 72 Hz (13.9 ms budget) over 90 Hz (11.1 ms) on Quest 3 so ~12-13 ms
    // MR stereo frames hit native refresh without falling into 45 Hz reprojection jitter/blur.
    if (
      xrSession &&
      typeof xrSession.updateTargetFrameRate === "function" &&
      xrSession.supportedFrameRates
    ) {
      const rates = [...xrSession.supportedFrameRates];
      if (rates.some((r) => Math.abs(r - 72) < 1) && Math.abs((xrSession.frameRate || 0) - 72) >= 1) {
        xrSession.updateTargetFrameRate(72).catch(() => {});
      }
    }
    const isArBlend =
      xrSession?.environmentBlendMode === "alpha-blend" ||
      xrSession?.environmentBlendMode === "additive";
    const resolvedMode =
      mode === "mr" || sceneEl.is("ar-mode") || isArBlend ? "mr" : "vr";
    if (resolvedMode === "mr" && !scene.state.passthroughActive) {
      scene.setPassthroughVisuals(true);
    }
    const refreshHz = Number.isFinite(xrSession?.frameRate) ? xrSession.frameRate : null;
    const nextSettings = quality.setSessionMode(resolvedMode, {
      refreshHz,
      userLod: prefs.lod,
      devicePixelRatio: window.devicePixelRatio || 1,
    });
    scene.resetTelemetryWindow();
    const refSpaceType = sceneEl.systems?.webxr?.sessionReferenceSpaceType || "local-floor";
    mrOcclusion?.onEnterXr(resolvedMode === "mr", xrSession, refSpaceType);
    vrControls?.onEnterVr();
    if (vrControls) {
      const seated=document.getElementById("seated").checked;
      vrControls.locomotionEnabled=!seated;
      if (seated) scene.setWorldPose([0,.18,-1.05],.7);
    }
    vrHands?.onEnterVr();
    applyQualitySettings(nextSettings);
    syncVrSelectionLabel();
  }

  function onXrSessionExited() {
    watch?.stop();
    benchmark?.stop("exit");
    if (quiz.isActive()) stopQuiz();
    scene.setPassthroughVisuals(false);
    mrOcclusion?.onExitXr();
    vrControls?.onExitVr();
    vrHands?.onExitVr();
    if (uiLayer) uiLayer.hidden = false;
    scene.realTable=null;
    if(scene.state.clipAxis==="freehand" || scene.state.clipAxis==="split")scene.setClipping("off",.5,false);
    scene.syncStudy?.();
    if (scene.state.drilldownRootId !== null) scene.exitDrilldown();
    runLodTasks(lodQueue.exitDrilldown());
    const nextSettings = quality.setSessionMode("desktop", {
      userLod: prefs.lod,
      devicePixelRatio: window.devicePixelRatio || 1,
    });
    scene.resetTelemetryWindow();
    applyQualitySettings(nextSettings);
    ui.setLodState(prefs.lod);
    scene.setEnvironment(prefs.environment);
  }

  const ui = new AtlasUI({
    onToggleTheatrum: () => {
      toggleTheatrum();
    },
    onSelectEnvironment: (env) => {
      scene.setEnvironment(env);
      ui.setEnvironmentState(env);
      ui.setLoadingStatus("");
      persistPrefs({ environment: env });
      panelRig?.markDirty("ctrl");
    },
    onEnterMr: () => {
      enterMixedReality();
    },
    onUiLangChange: (uiLang) => {
      persistPrefs({ uiLang });
      renderCurrentInspector();
      ui.renderQuizHud(quiz.summary());
      panelRig?.markDirty();
    },
    onLanguageChange: (anatLang) => {
      applyAnatLang(anatLang);
    },
    onCycleAnatLang: () => {
      cycleAnatLang();
    },
    onResetPrefs: () => {
      prefs = resetPrefs();
      setLighting(prefs.lighting);
      ui.setUiLang(prefs.uiLang);
      applyAnatLang(prefs.anatLang);
      scene.setEnvironment(prefs.environment);
      ui.setEnvironmentState(prefs.environment);
      ui.setLodState(prefs.lod);
      scene.setPaletteMode(prefs.palette);
      ui.setPaletteState(prefs.palette);
      quality.setDesktopProfile("native", {
        userLod: prefs.lod,
        devicePixelRatio: window.devicePixelRatio || 1,
      });
      detailSelect.value = "auto";
      syncBaseLod(prefs.lod, { showProgress: true });
      scene.setHeightPreset(prefs.heightPreset);
      ui.setHeightPresetState(prefs.heightPreset);
      panelRig?.setLabelsEnabled(prefs.showLabels);
      vrHands?.setHandOcclusionEnabled(prefs.handOcclusion);
      mrOcclusion?.setMode(prefs.envOcclusionMode);
      panelRig?.markDirty();
    },
    onHeightPresetChange: (preset) => {
      const h = scene.setHeightPreset(preset);
      ui.setHeightPresetState(scene.state.heightPreset);
      persistPrefs({ heightPreset: scene.state.heightPreset });
      syncVrSelectionLabel();
      panelRig?.markDirty();
      vrControls?.showToast(`Standing Height: ${h.toFixed(2)} m`);
    },
    onSearch: async (q) => {
      if (quiz.isActive()) return;
      try {
        const data = await searchStructures({ q, limit: 25 });
        ui.renderSearchResults(data.results || [], scene.structuresById);
      } catch (err) {
        console.error("Search failed:", err);
      }
    },
    onSelectResult: (id) => {
      if (quiz.isActive()) return;
      ui.renderSearchResults([]);
      scene.selectStructure(id, { focusCamera: true });
    },
    onDissectionModeClick: (mode) => {
      if (mode === "assembled") {
        scene.animateDissection("assembled", 0, { durationMs: 3000, frameDesktop: true });
      } else if (mode === "spread") {
        scene.animateDissection("spread", 1.0, { durationMs: 4200, frameDesktop: true });
      } else {
        scene.animateDissection("radial", 0.85, { durationMs: 4200, frameDesktop: true });
      }
      ui.setSpreadLayoutState(mode, scene.state.spreadLayout);
    },
    onDissectionChange: (mode, factor) => {
      scene.setDissection(mode, factor, { frameDesktop: true });
      ui.setSpreadLayoutState(mode, scene.state.spreadLayout);
      syncVrSelectionLabel();
      panelRig?.markDirty("ctrl");
    },
    onSpreadLayoutChange: (layout) => {
      scene.setSpreadLayout(layout);
      ui.setSpreadLayoutState(scene.state.mode, scene.state.spreadLayout);
      syncVrSelectionLabel();
      panelRig?.markDirty("ctrl");
    },
    onCarouselStep: (dir) => {
      scene.cycleCarousel(dir);
      ui.setSpreadLayoutState(scene.state.mode, scene.state.spreadLayout);
      syncVrSelectionLabel();
      panelRig?.markDirty("ctrl");
    },
    onLayerChange: (layerIdx) => {
      scene.setMaxDissectionLayer(layerIdx);
      panelRig?.markDirty();
    },
    onPeelingToggle: (explicitVal) => {
      const next = typeof explicitVal === "boolean" ? explicitVal : !scene.state.peelingMode;
      scene.setPeelingMode(next);
      ui.setPeelingState(next);
      panelRig?.markDirty("ctrl");
    },
    onPeelModeChange: (mode) => {
      scene.setPeelMode(mode);
      ui.setPeelModeState(scene.state.peelMode);
      panelRig?.markDirty("ctrl");
    },
    onUndo: () => {
      const entry = scene.undo();
      if (entry) {
        syncDissectionControls();
        vrControls?.showToast(`Undo: ${entry.label}`);
      }
    },
    onRedo: () => {
      const entry = scene.redo();
      if (entry) {
        syncDissectionControls();
        vrControls?.showToast(`Redo: ${entry.label}`);
      }
    },
    onBodyPoseChange: (pose) => {
      scene.setBodyPose(pose, { frameDesktop: true });
      ui.setPoseState(scene.state.bodyPose);
      panelRig?.markDirty("ctrl");
    },
    onPullOutOrgan: (id) => {
      if (scene.pullOutOrgan(id)) {
        syncDissectionControls();
        syncVrSelectionLabel();
      }
    },
    onReturnOrgan: (id) => {
      if (scene.returnOrgan(id)) {
        syncDissectionControls();
        syncVrSelectionLabel();
      }
    },
    onReturnAllOrgans: () => {
      if (scene.returnAllOrgans()) {
        syncDissectionControls();
        syncVrSelectionLabel();
      }
    },
    onLocalExplode: (id) => {
      if (scene.startLocalExplode(id)) {
        ui.setDissectionReadout("local_explode", 0.85);
        ui.setSpreadLayoutState("local_explode", scene.state.spreadLayout);
        renderCurrentInspector();
        panelRig?.markDirty();
      }
    },
    onToggleLock: () => {
      scene.toggleLockSelected();
      renderCurrentInspector();
      panelRig?.markDirty("info");
    },
    onLodChange: (lod) => {
      ui.setLodState(lod);
      persistPrefs({ lod });
      quality.setDesktopProfile("native", {
        userLod: lod,
        devicePixelRatio: window.devicePixelRatio || 1,
      });
      detailSelect.value = "auto";
      syncBaseLod(lod, { showProgress: true });
    },
    onPaletteChange: (palette) => {
      scene.setPaletteMode(palette);
      ui.setPaletteState(palette);
      persistPrefs({ palette });
      panelRig?.markDirty("ctrl");
    },
    onToggleCutaneous: setCutaneousVisible,
    onToggleFascia: (explicitVal) => {
      const next = typeof explicitVal === "boolean" ? explicitVal : !scene.state.showFascia;
      scene.setShowFascia(next);
      ui.setFasciaState(next);
      panelRig?.markDirty("nav");
    },
    onSystemToggle: (systemId, visible) => {
      scene.setSystemVisible(systemId, visible);
      panelRig?.markDirty("nav");
    },
    onRegionSelect: (preset) => {
      scene.focusRegion(preset);
    },
    onClipChange: (axis, pos, flip) => {
      scene.setClipping(axis, pos, flip);
      panelRig?.markDirty("ctrl");
    },
    onIsolate: () => {
      scene.isolateSelected();
      renderCurrentInspector();
      panelRig?.markDirty("info");
    },
    onHide: () => {
      scene.hideSelected();
      panelRig?.markDirty("info");
    },
    onHideBranch: () => {
      const n = scene.hideBranch();
      if (n > 0) syncDissectionControls();
    },
    onHideRegionLayer: () => {
      const n = scene.hideRegionLayer();
      if (n > 0) syncDissectionControls();
    },
    onHideGroup: () => {
      const n = scene.hideGroupSelected();
      if (n > 0) syncDissectionControls();
    },
    onNextBehind: () => {
      const info = scene.selectNextBehind();
      if (info) {
        const s = scene.structuresById.get(info.structureId);
        if (s) ui.showDepthPickPill(s, info.index, info.total, null);
        renderCurrentInspector();
        panelRig?.markDirty("info");
      }
    },
    onGhostOthers: () => {
      scene.toggleGhostOthers();
      renderCurrentInspector();
      panelRig?.markDirty("info");
    },
    onDrilldown: () => {
      toggleDrilldown();
    },
    onFocus: (id) => {
      scene.focusStructure(id);
    },
    onResetAll: () => {
      scene.clearReference?.();
      scene.clearMeasure?.();
      scene.history.clear();
      resetSharedScene();
      scene.focusRegion(null);
    },
    onStartQuiz: (mode, systemId) => {
      startQuiz(mode, systemId);
    },
    onQuizChoice: (structureId, expectedIndex) => {
      handleQuizAnswer(structureId, expectedIndex);
    },
    onQuizHint: () => {
      triggerQuizHint();
    },
    onStopQuiz: () => {
      stopQuiz();
    },
    onSseToggle: (code) => {
      if (remoteSse.code) {
        remoteSse.disconnect();
      } else {
        remoteSse.connect(code);
      }
    },
    onSsePushPin: async () => {
      const code = remoteSse.code || ui.els.sseCodeInput?.value.trim() || "MED1";
      const targetId = currentDetail?.structure?.id;
      if (targetId === undefined || targetId === null) {
        ui.setLoadingStatus("Select a structure first to Push Pin to the SSE room.");
        return;
      }
      try {
        await sendSessionCommand(code, {
          type: "push_pin",
          structure_id: targetId,
          prompt: `Identify: ${ui.formatName(currentDetail.structure)}`,
          ghost_others: scene.state.ghostOthers,
        });
      } catch (err) {
        ui.setLoadingStatus(err.message);
      }
    },
    onSseSyncExplode: async () => {
      const code = remoteSse.code || ui.els.sseCodeInput?.value.trim() || "MED1";
      try {
        await sendSessionCommand(code, {
          type: "explode",
          mode: scene.state.mode,
          factor: scene.state.explodeFactor,
        });
      } catch (err) {
        ui.setLoadingStatus(err.message);
      }
    },
    onSseClearPin: async () => {
      const code = remoteSse.code || ui.els.sseCodeInput?.value.trim() || "MED1";
      try {
        await sendSessionCommand(code, { type: "clear_pin" });
      } catch (err) {
        ui.setLoadingStatus(err.message);
      }
    },
  });

  const scene = new AnatomyScene(sceneEl, {
    onDissectionProgress: (mode, factor) => {
      ui.setDissectionReadout(mode, factor);
      ui.setSpreadLayoutState(mode, scene.state.spreadLayout);
      syncVrSelectionLabel();
      panelRig?.markDirty("ctrl");
    },
    onHistoryChange: (summary) => {
      scene.refreshHidden?.();
      ui.setHistoryState(summary, scene.detachedTransforms.size);
      panelRig?.markDirty("ctrl");
      vrHands?.markWristDirty();
    },
    onPeelBatch: (count, mode) => {
      if (watch?.running) return;
      syncDissectionControls();
      vrControls?.showToast(
        count > 1 ? `Peeled ${count} parts (${mode}, Undo)` : "Peeled part (Undo)"
      );
    },
    onDepthPick: (info) => {
      const s = scene.structuresById.get(info.structureId);
      if (s) {
        ui.showDepthPickPill(
          s,
          info.index,
          info.total,
          info.clientX != null ? { x: info.clientX, y: info.clientY } : null
        );
      }
      renderCurrentInspector();
      panelRig?.markDirty("info");
    },
    onFrameTick: (dtMs, dtSec, xrFrame) => {
      const tickT0 = performance.now();
      try {
        scene.callbacks.onFrameTickInner(dtMs, dtSec, xrFrame);
      } finally {
        telemetryLog?.tickTiming.add(performance.now() - tickT0);
      }
    },
    afterFrame: () => watch?.afterFrame(),
    onFrameTickInner: (dtMs, dtSec, xrFrame) => {
      if (benchmark?.running) benchmark.tick();
      scene.updateStudyView?.();
      const inVr = Boolean(vrControls?.inVr);
      if (!inVr && (scene.state.selectedId !== null || lodQueue.focusCandidate || lodQueue.focusSystem)) {
        const mobile = window.__AV_MOBILE_UI__?.layout === "mobile";
        const allow = mobile && !navigator.connection?.saveData && !watch?.running &&
          !benchmark?.running && !quiz.isActive() && !scene.surface?.visible && !scene.clipPlanes.length &&
          scene.state.mode === "assembled" && !scene.detachedTransforms.size;
        const selected = allow && scene.structuresById.get(scene.state.selectedId);
        const rec = selected && scene.systems.get(selected.system_id);
        const visible = rec?.batchedMesh?.getVisibleAt(rec.batchIndexByStructureId.get(selected.id));
        const tasks = lodQueue.updateFocus(visible ? selected.system_id : null, scene.orbit.distance, performance.now());
        if (tasks?.length) runLodTasks(tasks);
      }
      const step = quality.recordFrame(dtMs, { inVr });
      if (step.changed) {
        applyQualitySettings(step.settings);
        telemetryLog?.flush("quality-step");
      }
      if (
        inVr &&
        currentDetail &&
        (vrControls?.oneHandGrab ||
          vrControls?.twoGripScale ||
          vrControls?.organGrab ||
          vrHands?.bodyGrab ||
          vrHands?.twoPinchScale ||
          vrHands?.organGrab ||
          scene._dissectionAnim ||
          scene.splitState ||
          Math.abs(vrControls?.rightStick?.x || 0) >= 0.22 ||
          Math.hypot(vrControls?.leftStick?.x || 0, vrControls?.leftStick?.y || 0) >= 0.2)
      ) {
        syncVrSelectionLabel();
      }
      const refreshHz = inVr && sceneEl.renderer.xr.getSession()?.frameRate;
      if (!watch?.running && refreshHz >= 45 && refreshHz <= 144 && refreshHz !== quality.targetRefreshHz) {
        const settings = quality.setSessionMode(quality.sessionMode, { refreshHz });
        scene.resetTelemetryWindow();
        applyQualitySettings(settings);
      }
      const tOccl = performance.now();
      mrOcclusion?.update(xrFrame);
      const tHands = performance.now();
      vrHands?.update(dtSec, xrFrame);
      if (benchmark?.running) vrHands.updateBenchmarkStop();
      const tCtrl = performance.now();
      vrControls?.update(dtSec, vrHands?.activeHands || null);
      const tEnd = performance.now();
      if (telemetryLog) {
        telemetryLog.occlTiming.add(tHands - tOccl);
        telemetryLog.handsTiming.add(tCtrl - tHands);
        telemetryLog.ctrlTiming.add(tEnd - tCtrl);
      }
    },
    onTelemetry: (tel) => {
      ui.updateTelemetry(tel);
      const now = performance.now();
      if (now - lastVrInfoTelMs >= 1000) {
        lastVrInfoTelMs = now;
        panelRig?.markDirty("info");
      }
    },
    onHover: (id, pos) => {
      if (scene.state.examMode) {
        ui.renderHover(null, null);
        return;
      }
      const rec = id !== null ? scene.structuresById.get(id) : null;
      ui.renderHover(rec, pos);
    },
    onHoverMove: (id, pos) => {
      if (scene.state.examMode) {
        ui.renderHover(null, null);
        return;
      }
      const rec = id !== null ? scene.structuresById.get(id) : null;
      ui.renderHover(rec, pos);
    },
    onPick,
    onSelect: async (id) => {
      renderInspectionStatus();
      const reqId = ++detailReqId;
      if (id === null) {
        currentDetail = null;
        renderCurrentInspector();
        syncVrSelectionLabel();
        panelRig?.markDirty("info");
        return;
      }
      if (scene.state.examMode) {
        renderCurrentInspector();
        syncVrSelectionLabel();
        panelRig?.markDirty("info");
        return;
      }
      try {
        const detail = await fetchStructureDetail(id);
        if (reqId !== detailReqId || scene.state.selectedId !== id) {
          return;
        }
        currentDetail = detail;
        renderCurrentInspector();
        syncVrSelectionLabel();
        panelRig?.markDirty("info");
      } catch (err) {
        console.error("Detail fetch failed:", err);
      }
    },
  });

  let lastVrInfoTelMs = 0;
  const vrLabelMat = new window.AFRAME.THREE.Matrix4();
  const vrLabelHeadPos = new window.AFRAME.THREE.Vector3();
  const vrLabelBodyCenter = new window.AFRAME.THREE.Vector3();
  function syncVrSelectionLabel() {
    if (!panelRig || !vrControls?.inVr) return;
    const s = benchmark?.running || watch?.running ? null : currentDetail?.structure || null;
    if (!s) {
      panelRig.updateSelectionLabel(null);
      return;
    }
    const camObj = camEl?.getObject3D?.("camera") || camEl?.object3D;
    if (camObj) camObj.getWorldPosition(vrLabelHeadPos);
    else vrLabelHeadPos.set(0, 1.55, 0);
    scene.rootGroup.updateMatrixWorld(true);
    vrLabelBodyCenter.set(0, 0.86, 0).applyMatrix4(scene.rootGroup.matrixWorld);
    panelRig.updateSelectionLabel(s, scene.getStructureWorldMatrix(s.id, vrLabelMat), {
      headPos: vrLabelHeadPos,
      bodyCenter: vrLabelBodyCenter,
      worldScale: scene.getWorldScale(),
      exploded: scene.state.explodeFactor > 0.05 && scene.state.mode !== "assembled",
    });
  }

  scene.init();
  document.getElementById("point").onclick=async()=>{
    if(scene.state.selectedId===null)return ui.setLoadingStatus("Select a structure first.");
    try{await sendSessionCommand(remoteSse.code||ui.els.sseCodeInput.value.trim()||"MED1",{type:"pointer",structure_id:scene.state.selectedId})}
    catch(e){ui.setLoadingStatus(e.message)}
  };

  // Setup 3-panel spatial VR cockpit & Touch Plus controller manager
  const panelsEl = document.getElementById("panels");
  const rigEl = document.getElementById("rig");
  const camEl = document.getElementById("cam");

  panelRig = new VrPanelRig(window.AFRAME.THREE, panelsEl.object3D, {
    formatName: (rec) => ui.formatName(rec),
    t: (key) => ui.t(key),
    getUiLang: () => ui.uiLang,
    setUiLang: (lang) => ui.chooseUiLang(lang),
    getLang: () => ui.lang,
    setLang: (lang) => {
      applyAnatLang(lang);
    },
    getSearchQuery: () => vrKeyboard.query,
    getSearchResults: () => quiz.isActive() ? [] : vrSearchResults,
    pressVrKey: async (key) => {
      if (quiz.isActive()) return;
      const q = vrKeyboard.press(key);
      panelRig.markDirty("nav");
      if (!q.trim()) {
        vrSearchResults = [];
        panelRig.markDirty("nav");
        return;
      }
      try {
        const res = await searchStructures({ q: q.trim(), limit: 8 });
        vrSearchResults = res.results || [];
        panelRig.markDirty("nav");
      } catch (err) {
        console.error("VR search failed:", err);
      }
    },
    hasCutaneousNerves: () => scene.hasCutaneousNerves,
    toggleCutaneous: () => setCutaneousVisible(scene.state.hideCutaneous),
    getSurface: () => scene.surface,
    getSystems: () => systemsMeta,
    isSystemVisible: (id) => Boolean(scene.state.systemVisible.get(id)),
    toggleSystem: (id) => {
      const next = !scene.state.systemVisible.get(id);
      scene.setSystemVisible(id, next);
      panelRig.markDirty("nav");
    },
    getRegions: () => regionsMeta,
    focusRegion: (preset) => {
      // Never blow up the full assembled body to 2.5-3 m when tapping a region preset;
      // keep 1:1 standing scale and bring the model cleanly in front of the user on the floor.
      if (!preset) {
        if (vrControls?.inVr) vrControls.placeBodyOnFloor({ distanceM: 1.5, scale: 1.0 });
        else scene.setWorldPose([0, scene.getFloorYOffset(), -1.5], 1.0, { floorClamp: true });
      } else if (vrControls?.inVr) {
        vrControls.placeBodyOnFloor({ distanceM: 1.35, scale: 1.0 });
      }
      syncVrSelectionLabel();
      panelRig.markDirty("info");
    },
    getSceneState: () => scene.state,
    setDissectionMode: (mode) => {
      if (mode === "assembled") {
        scene.animateDissection("assembled", 0, { durationMs: 2800, frameDesktop: false });
      } else if (mode === "spread") {
        scene.animateDissection("spread", 1.0, { durationMs: 3800, frameDesktop: false });
      } else {
        scene.animateDissection("radial", 0.85, { durationMs: 3800, frameDesktop: false });
      }
    },
    setExplodeFactor: (val) => {
      const mode = val > 0 && scene.state.mode === "assembled" ? "radial" : scene.state.mode;
      scene.setDissection(mode, val, {
        fastOnly: Boolean(vrControls?.draggingSlider || vrHands?.draggingSlider),
      });
      syncVrSelectionLabel();
      panelRig.markDirty("ctrl");
    },
    setClipAxis: (axis) => {
      if (axis === "off" && scene.isSplitActive?.()) {
        scene.clearSplitCut({ animate: true });
        vrControls?.showToast("Body rejoined");
      } else if (axis === "freehand" && scene.state.clipAxis === "freehand") {
        scene.setClipping("freehand", scene.state.clipPos, !scene.state.clipFlip);
        vrControls.showToast("Clip Side Flipped");
      } else {
        scene.setClipping(axis, scene.state.clipPos, scene.state.clipFlip);
        if (axis === "freehand") {
          vrControls.showToast("Section Slice: Left Hand (tap again = Flip)");
        }
      }
      panelRig.markDirty("ctrl");
    },
    toggleFreezeClip: () => {
      if (scene.state.clipAxis !== "freehand") {
        scene.setClipping("freehand", scene.state.clipPos, scene.state.clipFlip);
      }
      const next = !scene.state.clipFrozen;
      scene.setFreehandClipFrozen(next);
      vrControls.showToast(next ? "Clip Plane Frozen" : "Clip Plane Live");
      panelRig.markDirty("ctrl");
    },
    getVisualMode: () => scene.state.visualMode,
    cycleVisualMode: () => {
      const next = cycleVisualMode(scene.state.visualMode);
      scene.setVisualMode(next);
      panelRig.markDirty("ctrl");
    },
    cycleLighting: () => setLighting(scene.state.lighting === "bright" ? "realistic" : "bright"),
    cyclePaletteMode: () => {
      const next = cyclePaletteMode(scene.state.palette);
      scene.setPaletteMode(next);
      ui.setPaletteState(next);
      persistPrefs({ palette: next });
      panelRig.markDirty("ctrl");
      vrControls?.showToast(`Palette: ${next}`);
    },
    toggleTheatrum: () => {
      toggleTheatrum();
    },
    cycleEnvironment: () => {
      cycleEnvironment();
    },
    toggleLabels: () => {
      const next = !panelRig.areLabelsEnabled();
      panelRig.setLabelsEnabled(next);
      persistPrefs({ showLabels: next });
      vrControls?.showToast(next ? "3D Labels: ON" : "3D Labels: OFF");
    },
    isHandOcclusionEnabled: () => Boolean(vrHands?.isHandOcclusionEnabled?.()),
    toggleHandOcclusion: () => {
      const next = !(vrHands?.isHandOcclusionEnabled?.() ?? true);
      vrHands?.setHandOcclusionEnabled(next);
      persistPrefs({ handOcclusion: next });
      panelRig.markDirty("ctrl");
      vrControls?.showToast(next ? "MR Hand Occlusion: ON" : "MR Hand Occlusion: OFF");
    },
    getEnvOcclusionMode: () => mrOcclusion?.getMode() || prefs.envOcclusionMode,
    getEnvOcclusionLabel: () => envOcclusionModeLabel(mrOcclusion?.getMode() || prefs.envOcclusionMode),
    cycleEnvOcclusionMode: () => {
      const next = cycleEnvOcclusionMode(mrOcclusion?.getMode() || "depth");
      mrOcclusion?.setMode(next);
      telemetryLog?.flush(`occl:${next}`);
      persistPrefs({ envOcclusionMode: next });
      panelRig.markDirty();
      vrControls?.showToast(`Env Occlusion: ${envOcclusionModeLabel(next)}`);
    },
    showRoomMeshWireframe: () => {
      mrOcclusion?.triggerRoomMeshWireframe(3000);
      const count = (mrOcclusion?.capabilities?.roomMeshCount || 0) + (mrOcclusion?.capabilities?.roomPlaneCount || 0);
      vrControls?.showToast(
        count > 0 ? `Room Mesh Wireframe (${count}, 3s)` : "No Room Meshes Detected"
      );
    },
    startFloorCalibration: () => {
      vrControls?.startFloorTouchCalibration();
    },
    trimFloor: (deltaM) => {
      const nextY = scene.trimFloorYOffset(deltaM);
      syncVrSelectionLabel();
      panelRig.markDirty("info");
      vrControls?.showToast(`Floor Offset: ${nextY >= 0 ? "+" : ""}${Math.round(nextY * 100)} cm`);
    },
    cycleHeightPreset: () => {
      const next = cycleHeightPreset(scene.state.heightPreset);
      const h = scene.setHeightPreset(next);
      ui.setHeightPresetState(next);
      persistPrefs({ heightPreset: next });
      syncVrSelectionLabel();
      panelRig.markDirty();
      vrControls?.showToast(`Height: ${h.toFixed(2)} m (${next === "raw" ? "Raw" : next + "m"})`);
    },
    getXrDiagnostics: () => mrOcclusion?.getDiagnostics(vrHands, scene),
    snapToFloor: () => {
      vrControls?.placeBodyOnFloor({ distanceM: 1.5, scale: 1.0 });
      syncVrSelectionLabel();
      panelRig.markDirty("info");
      vrControls?.showToast("Model grounded on floor (1:1)");
    },
    toggleXrPassthrough: () => {
      toggleXrPassthrough();
    },
    isExamMode: () => Boolean(scene.state.examMode),
    getDetachedCount: () => scene.detachedTransforms.size,
    setTable:()=>{
      const hand=document.getElementById("lc").object3D;
      if(!hand.visible)return;
      const center=hand.getWorldPosition(new scene.THREE.Vector3());
      const axis=hand.getWorldDirection(new scene.THREE.Vector3());
      scene.realTable={position:center.toArray(),yaw:Math.atan2(axis.x,axis.z)};
      scene.setBodyPose("supine",{frameDesktop:false});
      vrControls.showToast("Table centered on left controller");
    },
    canUndo: () => scene.history.canUndo(),
    redo: () => { if (!quiz.isActive() && scene.redo()) syncDissectionControls(); },
    toggleExam: () => {const e=document.getElementById("quiz-exam");e.checked=!e.checked;panelRig.markDirty("info");},
    examSelected: () => document.getElementById("quiz-exam").checked,
    togglePeelingMode: () => {
      const next = !scene.state.peelingMode;
      scene.setPeelingMode(next);
      ui.setPeelingState(next);
      vrControls?.showToast(next ? "Peeling Mode: ON" : "Peeling Mode: OFF");
      panelRig?.markDirty("ctrl");
    },
    toggleOrganGrabMode: () => {
      const next = !scene.state.organGrabMode;
      scene.setOrganGrabMode(next);
      vrControls?.showToast(next ? "Organ Grab (R-Grip): ON" : "Organ Grab: Proximity");
      panelRig?.markDirty("ctrl");
    },
    undo: () => {
      if (quiz.isActive()) return;
      const entry = scene.undo();
      if (entry) {
        syncDissectionControls();
        vrControls?.showToast(`Undo: ${entry.label}`);
      }
    },
    cycleBodyPose: () => {
      const order = ["standing", "supine", "prone"];
      const next = order[(order.indexOf(scene.state.bodyPose) + 1) % order.length];
      scene.setBodyPose(next, { frameDesktop: false });
      ui.setPoseState(next);
      vrControls?.showToast(`Pose: ${next}`);
      panelRig?.markDirty("ctrl");
    },
    returnAllOrgans: () => {
      if (scene.returnAllOrgans()) {
        syncDissectionControls();
        vrControls?.showToast("Returned all organs");
      }
    },
    getQualityProfile: () => quality.profile,
    setQualityProfile: (profileId) => {
      const settings = quality.setProfile(profileId);
      applyQualitySettings(settings);
    },
    recenterPanels: () => vrControls.recenterPanels(),
    resetAll: () => {
      resetSharedScene();
      if (vrControls?.inVr) {
        vrControls.placeBodyOnFloor({ distanceM: 1.5, scale: 1.0 });
      } else {
        scene.setWorldPose([0, 0, -1.5], 1.0);
      }
      syncVrSelectionLabel();
      panelRig.markDirty();
    },
    exitVr: () => {
      sceneEl.exitVR?.();
    },
    getTelemetry: () => scene.telemetry,
    getQualityState: () => ({
      avgFrameMs: quality.avgFrameMs,
      p90FrameMs: quality.p90FrameMs,
      p95FrameMs: quality.p95FrameMs,
      settings: quality.currentSettings(),
    }),
    getWorldScale: () => scene.getWorldScale(),
    getSelectedDetail: () => currentDetail,
    get studyOverlay() { return scene.studyOverlay; },
    nextLandmark: delta => {
      const count = currentDetail?.study?.landmarks?.length;
      if (!count || quiz.isActive()) return;
      const index = (scene.studyOverlay.landmark + delta + 1 + count + 1) % (count + 1) - 1;
      scene.studyOverlay.mark(currentDetail.structure, currentDetail.study, index, ui.lang);
      panelRig?.markDirty("info");
      renderCurrentInspector();
    },
    toggleStudy: mode => {
      if (currentDetail && !quiz.isActive())
        scene.studyOverlay?.toggle(currentDetail.structure, currentDetail.study, mode);
    },
    selectStructure: (id) => {
      scene.selectStructure(id, { focusCamera: false });
    },
    isolateSelected: () => {
      scene.isolateSelected();
      panelRig.markDirty("info");
    },
    hideSelected: () => {
      scene.hideSelected();
      panelRig.markDirty("info");
    },
    getGroupCounts: (id) => {
      const branch = scene.getBranchGroupInfo(id);
      const regionLayer = scene.getRegionLayerGroupInfo(id);
      return { branchCount: branch.count, branchTotal: branch.totalCount, regionLayerCount: regionLayer.count };
    },
    hideGroupSelected: () => {
      const n = scene.hideGroupSelected();
      if (n > 0) {
        syncDissectionControls();
        vrControls?.showToast(`Hid ${n} parts (Undo)`);
      }
    },
    hideRegionLayerSelected: () => {
      const n = scene.hideRegionLayer();
      if (n > 0) {
        syncDissectionControls();
        vrControls?.showToast(`Hid ${n} parts (Undo)`);
      }
    },
    selectNextBehind: () => {
      const info = scene.selectNextBehind();
      if (info) {
        const s = scene.structuresById.get(info.structureId);
        vrControls?.showToast(`${info.index + 1}/${info.total}: ${s ? ui.formatName(s) : info.structureId}`);
        panelRig.markDirty("info");
      } else {
        vrControls?.showToast("No deeper structure on ray");
      }
    },
    cyclePeelMode: () => {
      const order = ["window", "brush", "single"];
      const next = order[(order.indexOf(scene.state.peelMode) + 1) % order.length];
      scene.setPeelMode(next);
      ui.setPeelModeState(next);
      panelRig.markDirty("ctrl");
      vrControls?.showToast(`Peel mode: ${next}`);
    },
    toggleGhostOthers: () => {
      scene.toggleGhostOthers();
      panelRig.markDirty("info");
    },
    toggleDrilldown: () => {
      toggleDrilldown();
    },
    getInfoTab: () => vrInfoTab,
    isBenchmarkRunning: () => Boolean(benchmark?.running || watch?.running),
    isWatching: () => watch?.running,
    supportsWatch: !atlasPrefix,
    watchMenu: () => watch?.menu(),
    stopWatch: () => watch?.stop(),
    pauseWatch: () => watch?.toggle(),
    getBenchmark: () => benchmark.status(),
    stopBenchmark: () => benchmark.stop(),
    startBenchmark: () => {
      const session = sceneEl.renderer.xr.getSession();
      const warn = (message) => vrControls.showToast(message);
      if (!session || !vrControls.inVr || benchmark.running || watch?.running) return;
      if (quiz.isActive() || preQuizSnapshot) return warn("Finish the quiz first");
      if (scene.state.drilldownRootId !== null) return warn("Exit drill-down first");
      if (scene.splitState) return warn("Rejoin the body first");
      if (!scene.systems.size || [...scene.systems.values()].some((rec) => !rec.batchedMesh))
        return warn("Wait for the atlas to load");
      if (vrControls._pendingMrFloorPlace || scene._dissectionAnim || scene._returnAnims.size ||
          vrControls.organGrab || vrControls.leftGrip || vrControls.rightGrip ||
          vrControls.draggingSlider || vrControls.draggingPanel || vrControls.swipeCut || vrControls.twoTrigExplode ||
          vrHands.organGrab || vrHands.bodyGrab || vrHands.twoPinchScale || vrHands.twoPinchExplode ||
          vrHands.draggingSlider || vrHands.draggingPanel) return warn("Wait for motion to finish");
      quizRequest++;
      vrHands.armBenchmarkStop();
      benchmark.start(session);
      vrControls.showToast("Stop with B or hold a pinch for 1 s");
    },
    setInfoTab: (tab) => {
      vrInfoTab = tab;
      panelRig.markDirty("info");
    },
    getSseCode: () => (sseStatus === "connected" ? remoteSse.code : null),
    getQuizSummary: () => quiz.summary(),
    startQuiz: (mode, systemId) => {
      startQuiz(mode, systemId);
    },
    stopQuiz: () => {
      stopQuiz();
    },
    submitQuizChoice: (structureId, expectedIndex) => {
      handleQuizAnswer(structureId, expectedIndex);
    },
    triggerQuizHint: () => {
      triggerQuizHint();
    },
  });

  function cycleDissectionModeVr() {
    if (scene.isSplitActive?.()) {
      scene.clearSplitCut({ animate: false });
    }
    const mode = scene.state.mode;
    const factor = scene.state.explodeFactor;
    if (mode === "assembled" || factor <= 0.05) {
      scene.animateDissection("radial", 0.85, { durationMs: 2800, frameDesktop: false });
      return "Explode";
    }
    if (mode === "spread") {
      scene.animateDissection("assembled", 0, { durationMs: 2600, frameDesktop: false });
      return "Body";
    }
    scene.animateDissection("spread", 1.0, { durationMs: 2800, frameDesktop: false });
    return "Spread";
  }

  vrControls = new VrControllerManager(
    window.AFRAME.THREE,
    sceneEl,
    rigEl,
    camEl,
    scene,
    panelRig,
    {
      onSelectStructure: (id) => {
        if (onPick(id)) return;
        scene.selectStructure(id, { focusCamera: false });
      },
      onPeelStructure: (id) => {
        if (scene.peelStructure(id)) {
          syncDissectionControls();
          vrControls?.showToast("Peeled layer (Undo available)");
        }
      },
      onPeelAtHit: (id, point) => {
        const count = scene.peelAtHit(id, point);
        if (count > 0) {
          syncDissectionControls();
          vrControls?.showToast(count > 1 ? `Peeled ${count} parts (Undo)` : "Peeled part (Undo)");
        }
      },
      onPeelBatch: (count) => {
        syncDissectionControls();
        vrControls?.showToast(count > 1 ? `Brush peeled ${count} parts (Undo)` : "Peeled part (Undo)");
      },
      onApplySplitCut: (normal, point) => {
        if (!scene.setSplitCut(normal, point, { gapMeters: 0.44, durationMs: 420 })) {
          vrControls.showToast("Return detached organs before splitting");
          return;
        }
        syncVrSelectionLabel();
        panelRig.markDirty("ctrl");
      },
      onCloseCut: () => {
        if (scene.isSplitActive?.()) {
          scene.clearSplitCut({ animate: true });
        } else if (scene.state.clipAxis !== "off") {
          scene.setClipping("off", scene.state.clipPos, scene.state.clipFlip);
        }
        syncVrSelectionLabel();
        panelRig.markDirty("ctrl");
      },
      onToggleLabels: () => {
        const next = !panelRig.areLabelsEnabled();
        panelRig.setLabelsEnabled(next);
        persistPrefs({ showLabels: next });
        return next;
      },
      onUndo: () => {
        if (quiz.isActive()) return null;
        const entry = scene.undo();
        if (entry) {
          syncDissectionControls();
          return entry.label;
        }
        return null;
      },
      onToggleFreehandClip: () => {
        scene.setClipping("freehand", scene.state.clipPos, scene.state.clipFlip);
        panelRig.markDirty("ctrl");
        vrControls?.showToast("Freehand Clip: ON (L-Trig+Y = Freeze)");
      },
      onToggleFreezeClip: () => {
        const next = !scene.state.clipFrozen;
        scene.setFreehandClipFrozen(next);
        panelRig.markDirty("ctrl");
        vrControls?.showToast(next ? "Clip Plane Frozen" : "Clip Plane Live");
      },
      onToggleExplode: () => cycleDissectionModeVr(),
      onSetExplodeFactor: (val) => {
        scene.setDissection(val > 0 ? "radial" : "assembled", val, {
          fastOnly: Boolean(vrControls?.twoTrigExplode),
        });
        syncVrSelectionLabel();
        panelRig.markDirty("ctrl");
      },
      onCycleVisualMode: () => {
        const next = cycleVisualMode(scene.state.visualMode);
        scene.setVisualMode(next);
        panelRig.markDirty("ctrl");
        return next;
      },
      onCycleAnatLang: () => cycleAnatLang(),
      onUiVisibilityChange: (mode) => vrHands?.setUiVisibility(mode),
    }
  );

  vrHands = new VrHandManager(
    window.AFRAME.THREE,
    sceneEl,
    rigEl,
    camEl,
    scene,
    panelRig,
    {
      getAnatLang: () => ui.lang,
      onToast: (msg) => vrControls?.showToast(msg),
      onSelectStructure: (id) => {
        if (onPick(id)) return;
        scene.selectStructure(id, { focusCamera: false });
      },
      onPeelStructure: (id) => {
        if (scene.peelStructure(id)) {
          syncDissectionControls();
          vrControls?.showToast("Peeled layer (Undo available)");
        }
      },
      onPeelAtHit: (id, point) => {
        const count = scene.peelAtHit(id, point);
        if (count > 0) {
          syncDissectionControls();
          vrControls?.showToast(count > 1 ? `Peeled ${count} parts (Undo)` : "Peeled part (Undo)");
        }
      },
      onPeelBatch: (count) => {
        syncDissectionControls();
        vrControls?.showToast(count > 1 ? `Brush peeled ${count} parts (Undo)` : "Peeled part (Undo)");
      },
      onTogglePeeling: () => {
        const next = !scene.state.peelingMode;
        scene.setPeelingMode(next);
        ui.setPeelingState(next);
        vrControls?.showToast(next ? "Peeling Mode: ON" : "Peeling Mode: OFF");
        panelRig?.markDirty("ctrl");
      },
      onTogglePalmClip: () => {
        const nextAxis = scene.state.clipAxis === "freehand" ? "off" : "freehand";
        scene.setClipping(nextAxis, scene.state.clipPos, scene.state.clipFlip);
        vrControls?.showToast(
          nextAxis === "freehand" ? "Palm Clip: ON (Fist = Freeze)" : "Palm Clip: OFF"
        );
        panelRig?.markDirty("ctrl");
      },
      onToggleFreezeClip: () => {
        const next = !scene.state.clipFrozen;
        scene.setFreehandClipFrozen(next);
        vrControls?.showToast(next ? "Clip Frozen (Fist)" : "Clip Live");
        panelRig?.markDirty("ctrl");
      },
      onToggleExplode: () => {
        const nextLabel = cycleDissectionModeVr();
        vrControls?.showToast(`Mode: ${nextLabel}`);
      },
      onSetExplodeFactor: (val) => {
        scene.setDissection(val > 0 ? "radial" : "assembled", val, {
          fastOnly: Boolean(vrHands?.twoPinchExplode),
        });
        syncVrSelectionLabel();
        panelRig?.markDirty("ctrl");
      },
      onUndo: () => {
        const entry = scene.undo();
        if (entry) {
          syncDissectionControls();
          vrControls?.showToast(`Undo: ${entry.label}`);
        }
      },
      onReturnAllOrgans: () => {
        if (scene.returnAllOrgans()) {
          syncDissectionControls();
          vrControls?.showToast("Returned all organs");
        }
      },
      onCycleAnatLang: () => {
        const next = cycleAnatLang();
        vrControls?.showToast(`Nomenclature: ${next.toUpperCase()}`);
        return next;
      },
    }
  );

  mrOcclusion = new MrOcclusionManager(window.AFRAME.THREE, sceneEl, rigEl);
  vrHands.setMrOcclusion(mrOcclusion);
  vrControls.mrOcclusion = mrOcclusion;

  // Periodic debug telemetry (VR/MR always; desktop with `?debuglog=1`) for Quest 3 analysis.
  const debugLogDesktop = new URLSearchParams(location.search).get("debuglog") === "1";
  const telHead = new window.AFRAME.THREE.Vector3();
  const telFwd = new window.AFRAME.THREE.Vector3();
  const telQuat = new window.AFRAME.THREE.Quaternion();
  const telModel = new window.AFRAME.THREE.Vector3();
  const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
  let atlasIdentity = null;
  telemetryLog = new TelemetryLogger({
    isActive: () => Boolean(vrControls?.inVr) || debugLogDesktop,
    collect: () => {
      const tel = scene.telemetry;
      const session = sceneEl.renderer?.xr?.getSession?.() || null;
      const caps = mrOcclusion?.capabilities || {};
      const camObj = camEl.getObject3D("camera") || camEl.object3D;
      camObj.getWorldPosition(telHead);
      camObj.getWorldQuaternion(telQuat);
      telFwd.set(0, 0, -1).applyQuaternion(telQuat);
      scene.rootGroup.getWorldPosition(telModel);
      const heightM = scene.getStandingHeightMeters?.() ?? 1.75;
      const modelCenter = [telModel.x, telModel.y + heightM * 0.5, telModel.z];
      const head = [telHead.x, telHead.y, telHead.z];
      const st = scene.state;
      return {
        ...benchmark?.tags(),
        xr: vrControls?.inVr ? (st.passthroughActive ? "mr" : "vr") : "desktop",
        fps: tel.fps,
        frameMs: tel.frameMs,
        p50: tel.p50FrameMs,
        p95: tel.p95FrameMs,
        p99: tel.p99FrameMs,
        longFrames: tel.longFrameCount,
        dc: tel.drawCalls,
        tris: tel.triangles,
        dpr: tel.pixelRatio,
        buf: tel.bufferWidth ? `${tel.bufferWidth}x${tel.bufferHeight}` : null,
        foveation: tel.foveation,
        refreshHz: session?.frameRate ?? null,
        targetHz: quality.targetRefreshHz,
        quality: quality.profile,
        lod: activeLod,
        mountedLods: Object.fromEntries([...scene.systems].map(([id, rec]) => [id, rec.loadedLod])),
        pendingLods: [...lodQueue.systems].filter(([, rec]) => rec.loading).map(([id]) => id),
        shaderQuality: tel.shaderQuality,
        clipCulled: tel.clipCulledCount,
        cutShader: tel.cutShader,
        cutIndex: tel.cutIndex,
        ...atlasIdentity,
        shardHashes: Object.fromEntries([...scene.systems].map(([id, rec]) =>
          [id, rec.def.shards[rec.loadedLod]?.sha256 ?? null])),
        indexRebuilds: tel.indexRebuilds,
        indexBytes: tel.indexBytes,
        indexCpuMs: r2(tel.indexCpuMs),
        occl: mrOcclusion?.getMode?.() ?? null,
        depthUsage: caps.depthUsage ?? null,
        depthFormat: caps.depthFormat ?? null,
        depthLive: Boolean(caps.depthLive),
        depthDraws: caps.depthDraws?.slice(),
        roomMeshes: caps.roomMeshCount ?? 0,
        roomPlanes: caps.roomPlaneCount ?? 0,
        features: caps.enabledFeatures?.join(",") || null,
        hands:
          (vrHands?.activeHands?.left ? 1 : 0) + (vrHands?.activeHands?.right ? 1 : 0),
        env: st.environment,
        dissection: st.mode,
        explode: r2(st.explodeFactor),
        clip: st.clipAxis,
        visual: st.visualMode,
        ui: vrControls?.uiVisibility ?? null,
        head: head.map(r2),
        gazeToModelDeg: r2(gazeAngleDeg(head, [telFwd.x, telFwd.y, telFwd.z], modelCenter)),
        modelDistM: r2(Math.hypot(modelCenter[0] - head[0], modelCenter[2] - head[2])),
        modelScale: r2(scene.getWorldScale?.()),
        heightM: r2(heightM),
        gpu: tel.gpuRenderer,
      };
    },
  });
  benchmark = new XrBenchmark({
    scene, camera: camEl.getObject3D("camera") || camEl.object3D,
    quality, occlusion: mrOcclusion, queue: lodQueue, log: telemetryLog,
    applyQuality: applyQualitySettings,
    notify: (message) => vrControls.showToast(message),
    refresh: () => {
      // The center deck would obscure the lower body in the wide shots.
      panelRig.panels.ctrl.mesh.visible = !benchmark.running;
      panelRig.markDirty();
      syncVrSelectionLabel();
      if (!benchmark.running) {
        scene.syncStudy?.();
        syncDissectionControls();
      }
    },
  });
  telemetryLog.instrumentRenderer(sceneEl.renderer, scene.telemetry);
  telemetryLog.start();
  sceneEl.addEventListener("enter-vr", () => setTimeout(() => telemetryLog.flush("enter-xr"), 1500));
  sceneEl.addEventListener("exit-vr", () => telemetryLog.flush("exit-xr"));

  // Seamless Desktop <-> VR lifecycle
  sceneEl.addEventListener("enter-vr", () => {
    const mode = scene.state.passthroughActive || sceneEl.is("ar-mode") ? "mr" : "vr";
    onXrSessionEntered(mode);
  });

  sceneEl.addEventListener("exit-vr", () => {
    onXrSessionExited();
  });

  for (const button of document.querySelectorAll("[data-lighting]")) {
    button.addEventListener("click", () => setLighting(button.dataset.lighting));
  }
  setLighting(prefs.lighting);

  // Apply persisted browser preferences (`localStorage`) immediately on startup.
  ui.setUiLang(prefs.uiLang);
  ui.setAnatLang(prefs.anatLang);
  ui.setLodState(prefs.lod);
  scene.setPaletteMode(prefs.palette);
  ui.setPaletteState(prefs.palette);
  ui.setFasciaState(scene.state.showFascia);
  scene.setEnvironment(prefs.environment);
  ui.setEnvironmentState(prefs.environment);
  scene.setHeightPreset(prefs.heightPreset);
  ui.setHeightPresetState(prefs.heightPreset);
  panelRig.setLabelsEnabled(prefs.showLabels);
  vrHands.setHandOcclusionEnabled(prefs.handOcclusion);
  mrOcclusion.setMode(prefs.envOcclusionMode);
  applyQualitySettings(quality.currentSettings());

  ui.setLoadingStatus("Loading catalog manifest…");

  const [build, systemsResp, manifest] = await fetchCatalog();

  atlasIdentity = {
    buildCommit: build.source_commit ?? null,
    atlasSource: manifest.provenance.source_sha256,
  };
  ui.setBuildHeader(build);
  if (build.female_available || build.fitted_available) {
    const picker = document.getElementById("atlas-picker");
    picker.hidden = false;
    document.getElementById("fit-notice").hidden = atlasPrefix !== "/fitted";
    for (const link of picker.querySelectorAll("a")) {
      const target = new URL(location.href);
      const key = link.dataset.atlas;
      link.hidden = key !== "male" && !build[key + "_available"];
      if (link.hidden) continue;
      if (key !== "male") target.searchParams.set("atlas", key);
      else target.searchParams.delete("atlas");
      link.href = target.href;
      if (key === (atlasPrefix.slice(1) || "male")) link.setAttribute("aria-current", "page");
    }
  }
  workerLoader.schemaVersion=manifest.schema_version;
  scene.setManifest(manifest);
  document.getElementById("cutaneous-row").hidden = !scene.hasCutaneousNerves;
  installTemporal(scene, () => watch?.running || benchmark?.running);
  installSurface(scene, manifest.surface, workerLoader, {
    busy: () => quiz.isActive() || watch?.running || benchmark?.running,
    changed: () => panelRig?.markDirty("nav"),
    error: (msg) => ui.setLoadingStatus(msg),
  });
  installStudy(scene,manifest,ui,({state,detached,camera})=>{
    scene.clearPin();
    scene.clearReference();
    scene.clearMeasure();
    scene.resetVisibility();
    scene.history.clear();
    Object.assign(scene.state,state,{hoveredId:null});
    scene.detachedTransforms=detached;
    scene.setEnvironment(state.environment);
    scene.setBodyPose(state.bodyPose,{frameDesktop:false,recordHistory:false});
    scene.setPaletteMode(state.palette);
    scene.setClipping(state.clipAxis,state.clipPos,state.clipFlip);
    scene.setDissection(state.mode,state.explodeFactor);
    scene.applyVisibilityAndHighlights();
    scene.orbit.goalTarget.fromArray(camera.target);
    Object.assign(scene.orbit,{goalYaw:camera.yaw,goalPitch:camera.pitch,goalDistance:camera.distance});
    if (state.drilldownIds) runLodTasks(lodQueue.enterDrilldown([...state.drilldownIds].map(id => scene.structuresById.get(id).system_id)));
    else runLodTasks(lodQueue.exitDrilldown());
    currentDetail=null;
    scene.selectStructure(state.selectedId);
    scene.syncStudy();
    scene.refreshHidden();
    syncDissectionControls();
  });
  systemsMeta = systemsResp.systems || [];
  regionsMeta = systemsResp.regions || [];
  lodQueue.setSystems(systemsMeta.map((s) => s.id));
  for (const opt of detailSelect.options) {
    opt.disabled = opt.value !== "auto" && !systemsMeta.some(sys => sys.shards[opt.value]);
  }
  detailSelect.onchange = () => syncBaseLod(activeLod);
  if (systemsMeta.some(sys => sys.shards.macro)) {
    fetch("/assets/baked/macro_source.json", { cache: "no-store" })
      .then(resp => resp.ok ? resp.json() : null)
      .then(meta => {
        if (!Array.isArray(meta?.objects)) return;
        macroObjects = meta.objects;
        renderInspectionStatus();
      })
      .catch(err => console.warn("Macro metadata unavailable", err));
  }

  countsBySystem = new Map();
  for (const s of manifest.structures) {
    countsBySystem.set(s.system_id, (countsBySystem.get(s.system_id) || 0) + 1);
  }

  ui.renderSystems(systemsMeta, countsBySystem);
  ui.renderRegions(regionsMeta);
  renderQuizRegions();
  syncDissectionControls();
  panelRig.markDirty();

  document.getElementById("watch-menu").hidden = Boolean(atlasPrefix);
  if (!atlasPrefix) watch = installWatch({
    scene, controls: vrControls, ui, panelRig, manifest,
    busy: () => benchmark.running || quiz.isActive() || preQuizSnapshot || scene.state.passthroughActive ||
      scene.state.drilldownRootId !== null || scene.splitState || scene._dissectionAnim ||
      scene._activePeelStroke || scene._returnAnims.size || scene.orbit.dragging ||
      vrControls.leftGrip || vrControls.rightGrip || vrControls.twoTrigExplode || vrControls.swipeCut ||
      vrControls.draggingSlider || vrControls.draggingPanel || vrHands.organGrab || vrHands.bodyGrab ||
      vrHands.twoPinchScale || vrHands.twoPinchExplode || vrHands.draggingSlider || vrHands.draggingPanel ||
      [...scene.systems.values()].some(system => !system.batchedMesh),
    lockQuality: run => {
      quizRequest++;
      const saved = { profile: quality.profile, tier: quality.autoTierIndex,
        desktop: quality.desktopProfile, lod: activeLod, inspection: lodQueue.inspection };
      // The demo overrides inspection for every system, including immersive
      // playback. Keep ordinary XR adaptation independent of this override.
      const levels = new Map(systemsMeta.map(({ id, shards }) =>
        [id, shards.macro ? "macro" : shards.ultra ? "ultra" : "lod0"]));
      run.mountedLods = Object.fromEntries(levels);
      quality.setProfile("high");
      quality.setDesktopProfile("high");
      activeLod = "lod0";
      scene.setShaderQuality(1);
      if (vrControls.inVr) {
        try { sceneEl.renderer.xr.setFoveation?.(0); } catch { /* Optional XR feature. */ }
      }
      runLodTasks(lodQueue.setBaseLod(activeLod, levels, false));
      syncVrSelectionLabel();
      return () => {
        quality.setProfile(saved.profile);
        quality.autoTierIndex = saved.tier;
        quality.setDesktopProfile(saved.desktop);
        activeLod = saved.lod;
        runLodTasks(lodQueue.setBaseLod(activeLod, saved.inspection, quality.sessionMode !== "desktop"));
        applyQualitySettings(quality.currentSettings());
      };
    },
    refresh: () => {
      scene.syncStudy?.();
      scene.refreshHidden?.();
      syncDissectionControls();
      syncVrSelectionLabel();
    },
  });

  window.__AV__ = {
    watch,
    scene,
    ui,
    manifest,
    build,
    quiz,
    remoteSse,
    lodQueue,
    vr: { panelRig, vrControls, vrHands, mrOcclusion, quality, vrKeyboard, benchmark },
  };

  // Optional `?session=CODE` query param auto-connects Quest 3 to a live instructor SSE room.
  const urlSession = new URLSearchParams(window.location.search).get("session");
  if (urlSession) {
    if (ui.els.sseCodeInput) ui.els.sseCodeInput.value = urlSession.toUpperCase();
    remoteSse.connect(urlSession);
  }

  await syncBaseLod(activeLod, { showProgress: true });
  if ([...scene.systems.values()].every(s=>s.batchedMesh)) sessionStorage.removeItem("av.catalog-refresh");
}

boot().catch((err) => {
  console.error("Bootstrap error:", err);
  showAtlasRetry();
  const el = document.getElementById("loading-status");
  if (el) {
    el.hidden = false;
    el.textContent = `Load error: ${err.message}`;
  }
});
