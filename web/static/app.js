// Main desktop + Meta Quest 3 WebXR bootstrap wiring av-server API,
// Meshopt Web Worker loader, THREE.BatchedMesh anatomy scene, The Mechanics UI,
// 3-panel spatial VR cockpit, Touch Plus controllers, and Auto 72Hz quality controller.

import {
  fetchBuildInfo,
  fetchManifest,
  fetchStructureDetail,
  fetchSystems,
  generateQuiz,
  searchStructures,
  sendSessionCommand,
} from "./api.js";
import { AnatomyScene } from "./anatomy-scene.js";
import { loadPrefs, nextAnatLang, resetPrefs, savePrefs } from "./i18n.js";
import { cyclePaletteMode } from "./materials.js";
import { PinQuizController } from "./quiz.js";
import { RemoteSessionClient } from "./remote-sse.js";
import { AtlasUI } from "./ui.js";
import { VrControllerManager } from "./vr-controls.js";
import { VrHandManager } from "./vr-hands.js";
import {
  LodQueueCoordinator,
  QualityController,
  VrKeyboardState,
  cycleVisualMode,
} from "./vr-logic.js";
import { VrPanelRig } from "./vr-panels.js";
import { ShardWorkerLoader } from "./worker-loader.js";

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
  const vrKeyboard = new VrKeyboardState();
  const quiz = new PinQuizController();

  let systemsMeta = [];
  let regionsMeta = [];
  let activeLod = prefs.lod;
  let currentDetail = null;
  let vrSearchResults = [];
  let countsBySystem = new Map();
  let panelRig = null;
  let vrControls = null;
  let vrHands = null;
  let activeArSession = null;
  let vrInfoTab = "inspector";
  let sseStatus = "disconnected";
  let preQuizSnapshot = null;
  let detailReqId = 0;

  const uiLayer = document.getElementById("ui-layer");

  function renderCurrentInspector() {
    const id = currentDetail?.structure?.id;
    const isDetached = id !== undefined && id !== null && scene.isOrganDetached(id);
    ui.renderInspector(currentDetail, scene.state, { isDetached });
  }

  function syncDissectionControls() {
    ui.setSpreadLayoutState(scene.state.mode, scene.state.spreadLayout);
    ui.setLayerState(scene.state.maxDissectionLayer);
    ui.setPeelingState(scene.state.peelingMode);
    ui.setPoseState(scene.state.bodyPose);
    ui.setFasciaState(scene.state.showFascia);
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

  function presentCurrentQuizQuestion() {
    const summary = quiz.summary();
    const q = summary.question;
    if (!q) {
      scene.clearPin();
      scene.setExamMode(false);
      ui.setExamMode(false);
      if (scene.state.ghostOthers) {
        scene.state.ghostOthers = false;
        scene.applyVisibilityAndHighlights();
      }
      syncQuizViews();
      return;
    }

    // Ensure the target system is visible so the pin/structure can be seen.
    if (!scene.state.systemVisible.get(q.system_id)) {
      scene.setSystemVisible(q.system_id, true);
    }

    if (summary.mode === "identify_pin") {
      scene.state.ghostOthers = false;
      scene.setPinTarget(q.target_id, { ghostOthers: q.layer_depth <= 1 });
      if (!vrControls?.inVr) {
        scene.focusStructure(q.target_id);
      }
    } else {
      scene.clearPin();
      if (scene.state.ghostOthers) {
        scene.state.ghostOthers = false;
        scene.applyVisibilityAndHighlights();
      }
    }
    syncQuizViews();
  }

  async function startQuiz(mode, systemId = "") {
    try {
      const session = await generateQuiz({
        mode,
        count: 5,
        system: systemId || null,
      });
      if (!preQuizSnapshot) {
        preQuizSnapshot = {
          hiddenIds: new Set(scene.state.hiddenIds),
          isolatedId: scene.state.isolatedId,
          ghostOthers: scene.state.ghostOthers,
          selectedId: scene.state.selectedId,
          peelingMode: scene.state.peelingMode,
          maxDissectionLayer: scene.state.maxDissectionLayer,
          systemVisible: new Map(scene.state.systemVisible),
        };
      }
      scene.setExamMode(true);
      ui.setExamMode(true);
      scene.setPeelingMode(false);
      ui.setPeelingState(false);
      quiz.start(session);
      vrInfoTab = "quiz";
      presentCurrentQuizQuestion();
      vrControls?.showToast(
        mode === "identify_pin" ? "Quiz: Identify the Pin" : "Quiz: Find Structure 3D"
      );
    } catch (err) {
      console.error("Failed to start quiz:", err);
      ui.setLoadingStatus(`Quiz error: ${err.message}`);
    }
  }

  function stopQuiz() {
    quiz.stop();
    scene.clearPin();
    scene.setExamMode(false);
    ui.setExamMode(false);
    if (preQuizSnapshot) {
      scene.state.hiddenIds = new Set(preQuizSnapshot.hiddenIds);
      scene.state.isolatedId = preQuizSnapshot.isolatedId;
      scene.state.ghostOthers = preQuizSnapshot.ghostOthers;
      scene.state.selectedId = preQuizSnapshot.selectedId;
      scene.state.peelingMode = preQuizSnapshot.peelingMode;
      scene.state.maxDissectionLayer = preQuizSnapshot.maxDissectionLayer;
      scene.state.systemVisible = new Map(preQuizSnapshot.systemVisible);
      preQuizSnapshot = null;
      scene.applyVisibilityAndHighlights();
      syncDissectionControls();
    } else if (scene.state.ghostOthers) {
      scene.state.ghostOthers = false;
      scene.applyVisibilityAndHighlights();
    }
    vrInfoTab = "inspector";
    syncQuizViews();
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

  function applyRemoteCommand(cmd) {
    if (!cmd || !cmd.type) return;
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
        scene.clearPin();
        scene.resetVisibility();
        scene.setVisualMode("normal");
        scene.setDissection("assembled", 0);
        ui.setAllSystemCheckboxes(true);
        syncDissectionControls();
        syncVrSelectionLabel();
        panelRig?.markDirty();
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
    if (!tasks || tasks.length === 0) return;
    const ordered = [...tasks].sort((a, b) => {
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

    for (const task of ordered) {
      const { systemId, lod, gen } = task;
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
          res = await workerLoader.loadShard(systemId, lod, shard.url);
        } catch (firstErr) {
          // If server re-baked shards while tab stayed open, refresh /api/v1/systems once on 409.
          if (String(firstErr?.message || "").includes("HTTP 409")) {
            const fresh = await fetchSystems();
            systemsMeta = fresh.systems || systemsMeta;
            const freshShard = systemsMeta.find((m) => m.id === systemId)?.shards?.[lod];
            if (!freshShard) throw firstErr;
            res = await workerLoader.loadShard(systemId, lod, freshShard.url);
          } else {
            throw firstErr;
          }
        }
        if (!lodQueue.commitLoaded(systemId, lod, gen)) {
          // Newer LOD request superseded this async load; discard cleanly.
          continue;
        }
        const tMount = performance.now();
        scene.mountSystemShard(systemId, lod, res);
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
        lodQueue.markFailed(systemId, gen);
        console.warn(`Shard load failed for ${systemId} (${lod}):`, err);
        ui.setSystemLoadState(systemId, countsBySystem.get(systemId) ?? 0, "ERR");
      }
    }

    if (showProgress && loaded > 0) {
      const totalMs = (performance.now() - t0).toFixed(0);
      console.info(
        `[Anatomia Virtualis] Loaded ${loaded}/${total} shards in ${totalMs} ms`
      );
    }
  }

  async function syncBaseLod(lod, { showProgress = false } = {}) {
    activeLod = lod;
    const tasks = lodQueue.setBaseLod(lod);
    await runLodTasks(tasks, { showProgress });
  }

  async function upgradeSystemsToLod0(systemIds) {
    const tasks = lodQueue.enterDrilldown(systemIds);
    await runLodTasks(tasks, { showProgress: false });
  }

  function persistPrefs(patch) {
    prefs = savePrefs({ ...prefs, ...patch });
  }

  function applyAnatLang(lang) {
    ui.setAnatLang(lang);
    persistPrefs({ anatLang: lang });
    ui.refreshSystemLabels();
    ui.renderRegions(regionsMeta);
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
      if (typeof sceneEl.enterAR === "function") {
        await sceneEl.enterAR();
      } else {
        const session = await navigator.xr.requestSession("immersive-ar", {
          optionalFeatures: ["local-floor", "bounded-floor", "hand-tracking"],
        });
        activeArSession = session;
        await sceneEl.renderer.xr.setSession(session);
        onXrSessionEntered("mr", session);
        session.addEventListener("end", () => {
          activeArSession = null;
          onXrSessionExited();
        });
      }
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
      await enterMixedReality();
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
      ui.renderInspector(currentDetail, scene.state);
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
    ui.renderInspector(currentDetail, scene.state);
    syncVrSelectionLabel();
    panelRig?.markDirty();
    if (res.systemIds.length > 0) {
      vrControls?.showToast(`Drill-down (${res.targetCount} parts · LOD0)`);
      // Non-blocking Web Worker LOD0 detail upgrade for drilled-down system(s)
      upgradeSystemsToLod0(res.systemIds);
    }
  }

  function applyQualitySettings(settings) {
    const renderer = sceneEl.renderer;
    const isXr = settings.sessionMode === "vr" || settings.sessionMode === "mr";

    scene.setShaderQuality(settings.shaderQuality ?? 1);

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

    if (settings.lod && settings.lod !== activeLod) {
      syncBaseLod(settings.lod, { showProgress: false });
    }
    panelRig?.markDirty();
  }

  function onXrSessionEntered(mode, session = null) {
    if (uiLayer) uiLayer.hidden = true;
    const xrSession = session || sceneEl.renderer?.xr?.getSession?.() || null;
    const refreshHz = Number.isFinite(xrSession?.frameRate) ? xrSession.frameRate : null;
    const nextSettings = quality.setSessionMode(mode, {
      refreshHz,
      userLod: prefs.lod,
      devicePixelRatio: window.devicePixelRatio || 1,
    });
    scene.resetTelemetryWindow();
    vrControls?.onEnterVr();
    vrHands?.onEnterVr();
    applyQualitySettings(nextSettings);
    syncVrSelectionLabel();
  }

  function onXrSessionExited() {
    scene.setPassthroughVisuals(false);
    vrControls?.onExitVr();
    vrHands?.onExitVr();
    if (uiLayer) uiLayer.hidden = false;
    lodQueue.exitDrilldown();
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
    },
    onLanguageChange: (anatLang) => {
      applyAnatLang(anatLang);
    },
    onCycleAnatLang: () => {
      cycleAnatLang();
    },
    onResetPrefs: () => {
      prefs = resetPrefs();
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
      if (prefs.lod !== activeLod) {
        syncBaseLod(prefs.lod, { showProgress: true });
      }
      panelRig?.markDirty();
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
      if (lod === activeLod) return;
      syncBaseLod(lod, { showProgress: true });
    },
    onPaletteChange: (palette) => {
      scene.setPaletteMode(palette);
      ui.setPaletteState(palette);
      persistPrefs({ palette });
      panelRig?.markDirty("ctrl");
    },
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
      scene.clearPin();
      scene.resetVisibility();
      scene.focusRegion(null);
      scene.setVisualMode("normal");
      ui.setAllSystemCheckboxes(true);
      syncDissectionControls();
      panelRig?.markDirty();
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
        console.error("SSE Push Pin failed:", err);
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
        console.error("SSE Sync Explode failed:", err);
      }
    },
    onSseClearPin: async () => {
      const code = remoteSse.code || ui.els.sseCodeInput?.value.trim() || "MED1";
      try {
        await sendSessionCommand(code, { type: "clear_pin" });
      } catch (err) {
        console.error("SSE Clear Pin failed:", err);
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
      ui.setHistoryState(summary, scene.detachedTransforms.size);
      panelRig?.markDirty("ctrl");
      vrHands?.markWristDirty();
    },
    onFrameTick: (dtMs, dtSec, xrFrame) => {
      const inVr = Boolean(vrControls?.inVr);
      const step = quality.recordFrame(dtMs, { inVr });
      if (step.changed) {
        applyQualitySettings(step.settings);
      }
      vrHands?.update(dtSec, xrFrame);
      vrControls?.update(dtSec, vrHands?.activeHands || null);
    },
    onTelemetry: (tel) => {
      ui.updateTelemetry(tel);
      panelRig?.markDirty("info");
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
    onSelect: async (id) => {
      if (id !== null && quiz.isActive() && quiz.summary().mode === "find_structure") {
        handleQuizAnswer(id, quiz.index);
        return;
      }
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

  function syncVrSelectionLabel() {
    if (!panelRig || !vrControls?.inVr) return;
    const s = currentDetail?.structure || null;
    if (!s) {
      panelRig.updateSelectionLabel(null);
      return;
    }
    const off = scene.getStructureWorldOffset(s.id);
    const rp = scene.rootGroup.position;
    panelRig.updateSelectionLabel(s, off, scene.getWorldScale(), [rp.x, rp.y, rp.z]);
  }

  scene.init();

  // Setup 3-panel spatial VR cockpit & Touch Plus controller manager
  const panelsEl = document.getElementById("panels");
  const rigEl = document.getElementById("rig");
  const camEl = document.getElementById("cam");

  panelRig = new VrPanelRig(window.AFRAME.THREE, panelsEl.object3D, {
    formatName: (rec) => ui.formatName(rec),
    getLang: () => ui.lang,
    setLang: (lang) => {
      applyAnatLang(lang);
    },
    getSearchQuery: () => vrKeyboard.query,
    getSearchResults: () => vrSearchResults,
    pressVrKey: async (key) => {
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
    getSystems: () => systemsMeta,
    isSystemVisible: (id) => Boolean(scene.state.systemVisible.get(id)),
    toggleSystem: (id) => {
      const next = !scene.state.systemVisible.get(id);
      scene.setSystemVisible(id, next);
      panelRig.markDirty("nav");
    },
    getRegions: () => regionsMeta,
    focusRegion: (preset) => {
      if (!preset) {
        scene.setWorldPose([0, 0, -1.55], 1.0);
      } else {
        // Bring region centroid (including active Spread offset if a system is selected)
        // cleanly to comfortable ~1.15 m in front of eye height.
        const s = 1.35;
        const off = scene.getActiveSpreadOffset();
        const cx = preset.centroid[0] + off[0];
        const cy = preset.centroid[1] + off[1];
        const cz = preset.centroid[2] + off[2];
        scene.setWorldPose([-cx * s, 1.38 - cy * s, -1.25 - cz * s], s);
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
      scene.setDissection(mode, val);
      syncVrSelectionLabel();
      panelRig.markDirty("ctrl");
    },
    setClipAxis: (axis) => {
      scene.setClipping(axis, scene.state.clipPos, scene.state.clipFlip);
      if (axis === "freehand") {
        vrControls.showToast("Freehand Clip: Left Controller");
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
    toggleXrPassthrough: () => {
      toggleXrPassthrough();
    },
    isExamMode: () => Boolean(scene.state.examMode),
    getDetachedCount: () => scene.detachedTransforms.size,
    canUndo: () => scene.history.canUndo(),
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
      scene.resetVisibility();
      scene.setVisualMode("normal");
      scene.setDissection("assembled", 0);
      scene.setWorldPose([0, 0, -1.55], 1.0);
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
    toggleGhostOthers: () => {
      scene.toggleGhostOthers();
      panelRig.markDirty("info");
    },
    toggleDrilldown: () => {
      toggleDrilldown();
    },
    getInfoTab: () => vrInfoTab,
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

  vrControls = new VrControllerManager(
    window.AFRAME.THREE,
    sceneEl,
    rigEl,
    camEl,
    scene,
    panelRig,
    {
      onSelectStructure: (id) => {
        if (quiz.isActive() && quiz.summary().mode === "find_structure") {
          handleQuizAnswer(id, quiz.index);
          return;
        }
        scene.selectStructure(id, { focusCamera: false });
      },
      onPeelStructure: (id) => {
        if (scene.peelStructure(id)) {
          syncDissectionControls();
          vrControls?.showToast("Peeled layer (Undo available)");
        }
      },
      onToggleExplode: () => {
        const closing = scene.state.explodeFactor > 0.05;
        scene.animateDissection(closing ? "assembled" : "radial", closing ? 0 : 0.75, {
          durationMs: 3200,
          frameDesktop: false,
        });
      },
      onSetExplodeFactor: (val) => {
        scene.setDissection(val > 0 ? "radial" : "assembled", val);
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
        if (quiz.isActive() && quiz.summary().mode === "find_structure") {
          handleQuizAnswer(id, quiz.index);
          return;
        }
        scene.selectStructure(id, { focusCamera: false });
      },
      onPeelStructure: (id) => {
        if (scene.peelStructure(id)) {
          syncDissectionControls();
          vrControls?.showToast("Peeled layer (Undo available)");
        }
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
        const closing = scene.state.explodeFactor > 0.05;
        scene.animateDissection(closing ? "assembled" : "radial", closing ? 0 : 0.75, {
          durationMs: 3200,
          frameDesktop: false,
        });
      },
      onSetExplodeFactor: (val) => {
        scene.setDissection(val > 0 ? "radial" : "assembled", val);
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

  // Seamless Desktop <-> VR lifecycle
  sceneEl.addEventListener("enter-vr", () => {
    const mode = scene.state.passthroughActive || sceneEl.is("ar-mode") ? "mr" : "vr";
    onXrSessionEntered(mode);
  });

  sceneEl.addEventListener("exit-vr", () => {
    onXrSessionExited();
  });

  // Apply persisted browser preferences (`localStorage`) immediately on startup.
  ui.setUiLang(prefs.uiLang);
  ui.setAnatLang(prefs.anatLang);
  ui.setLodState(prefs.lod);
  scene.setPaletteMode(prefs.palette);
  ui.setPaletteState(prefs.palette);
  ui.setFasciaState(scene.state.showFascia);
  scene.setEnvironment(prefs.environment);
  ui.setEnvironmentState(prefs.environment);
  applyQualitySettings(quality.currentSettings());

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
  lodQueue.setSystems(systemsMeta.map((s) => s.id));

  countsBySystem = new Map();
  for (const s of manifest.structures) {
    countsBySystem.set(s.system_id, (countsBySystem.get(s.system_id) || 0) + 1);
  }

  ui.renderSystems(systemsMeta, countsBySystem);
  ui.renderRegions(regionsMeta);
  syncDissectionControls();
  panelRig.markDirty();

  window.__AV__ = {
    scene,
    ui,
    manifest,
    build,
    quiz,
    remoteSse,
    lodQueue,
    vr: { panelRig, vrControls, vrHands, quality, vrKeyboard },
  };

  // Optional `?session=CODE` query param auto-connects Quest 3 to a live instructor SSE room.
  const urlSession = new URLSearchParams(window.location.search).get("session");
  if (urlSession) {
    if (ui.els.sseCodeInput) ui.els.sseCodeInput.value = urlSession.toUpperCase();
    remoteSse.connect(urlSession);
  }

  await syncBaseLod(activeLod, { showProgress: true });
}

boot().catch((err) => {
  console.error("Bootstrap error:", err);
  const el = document.getElementById("loading-status");
  if (el) {
    el.hidden = false;
    el.textContent = `Load error: ${err.message}`;
  }
});
