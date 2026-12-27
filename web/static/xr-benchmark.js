// One run stays inside the user's current immersive session. Only the atlas
// moves. All poses are relative to a single horizontal heading after countdown.
const COUNTDOWN = 4;
const SETTLE = 3;
const LOAD_TIMEOUT = 30;
const OCCLUSION = ["depth", "off", "hands", "mesh"];
const PEEL = [
  "Clavicular head of pectoralis major muscle.l",
  "Clavicular head of pectoralis major muscle.r",
  "Sternocostal head of pectoralis major muscle.l",
  "Sternocostal head of pectoralis major muscle.r",
  "External intercostal muscles.l",
  "External intercostal muscles.r",
  "Body of sternum",
];

export function benchmarkPlan(mr) {
  const stages = [];
  function add(id, label, options = {}) {
    stages.push({
      id, label, seconds: 8, distance: 0.48, target: 0.93, visual: "normal",
      profile: "balanced", room: "studio", occlusion: "depth", ...options,
    });
  }
  add("body", "Full body", { distance: 1.65, target: null });
  add("orbit", "Full rotation", { distance: 1.15, target: 0.7, seconds: 14 });
  if (mr) {
    for (const occlusion of OCCLUSION) {
      add("head-" + occlusion, "Head / " + occlusion, { occlusion });
    }
  } else {
    add("head", "Studio close-up");
    add("lab", "Lab close-up", { room: "lab" });
    add("theatrum", "Theatrum close-up", { room: "theatrum" });
  }
  add("ghost", "Ghost skeleton", { visual: "ghost_skeleton" });
  add("xray", "X-Ray", { visual: "xray" });
  add("peel", "Peel chest layers", { distance: 0.68, target: 0.72, seconds: 10 });
  add("radial", "Radial explode", { distance: 1.8, target: 0.62, seconds: 10 });
  add("spread", "System spread", { distance: 2.1, target: 0.6, seconds: 10 });
  add("freehand", "Freehand sweep", { distance: 0.68, target: 0.72, seconds: 12 });
  for (const occlusion of mr ? OCCLUSION : ["depth"]) {
    add("split-" + occlusion, mr ? "Split / " + occlusion : "Split body",
      { split: true, distance: 0.68, target: 0.72, occlusion });
  }
  for (const profile of ["perf", "high", "auto"]) {
    add("head-" + profile, "Head / " + profile, { profile, seconds: 10 });
  }
  return stages;
}

export function benchmarkDuration(plan) {
  return COUNTDOWN + plan.reduce((seconds, step) => seconds + SETTLE + step.seconds, 0);
}

export function frameSummary(intervals, hz) {
  if (!intervals.length) return null;
  const sorted = [...intervals].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const round = (n) => Math.round(n * 100) / 100;
  const percentile = (p) => round(sorted[Math.ceil(sorted.length * p) - 1]);
  return {
    frames: sorted.length, durationMs: round(sum), fps: round(1000 * sorted.length / sum),
    p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), maxMs: percentile(1),
    overBudget: sorted.filter((t) => t > 1.08 * 1000 / hz).length,
  };
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

export class XrBenchmark {
  constructor({ scene, camera, quality, occlusion, queue, applyQuality, log, notify, refresh }) {
    Object.assign(this, { scene, camera, quality, occlusion, queue, applyQuality, log, notify, refresh });
    this.running = false;
    this.results = [];
    this.message = "";
    this.onVisibility = () => {
      if (this.session?.visibilityState === "hidden") this.stop("hidden");
    };
    this.onEnd = () => this.stop("exit");
  }

  status() {
    const plan = this.running ? this.plan : benchmarkPlan(this.scene.state.passthroughActive);
    return {
      running: this.running, message: this.message, results: this.results, run: this.run,
      logError: this.log.failedPosts > this.initialFailures,
      seconds: benchmarkDuration(plan), count: plan.length, index: this.index,
      phase: this.phase, label: this.step?.label, remaining: this.remaining,
    };
  }

  tags() {
    if (!this.running) return {};
    return {
      testRun: this.run, testVersion: 1, testStep: this.step?.id ?? "countdown",
      testIndex: this.index, testPhase: this.phase, testPeeled: this.peeled,
    };
  }

  start(session, now = performance.now()) {
    if (this.running || !session) return;
    this.session = session;
    this.plan = benchmarkPlan(this.scene.state.passthroughActive);
    this.run = this.log.sid + "-" + this.log.seq;
    this.initialFailures = this.log.failedPosts;
    this.log.failures = 0;
    this.index = -1;
    this.step = null;
    this.results = [];
    this.peeled = 0;
    this.message = "";
    this.phase = "countdown";
    this.remaining = COUNTDOWN;
    this.since = now;
    this.running = true;
    session.addEventListener("end", this.onEnd);
    session.addEventListener("visibilitychange", this.onVisibility);
    this.log.flush("test-start");
    this.notify("Face forward · starting in 4 s");
    this.refresh();
  }

  _prepare() {
    const s = this.scene, T = s.THREE;
    this.eye = this.camera.getWorldPosition(new T.Vector3());
    const dir = new T.Vector3(0, 0, -1).applyQuaternion(this.camera.getWorldQuaternion(new T.Quaternion()));
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.forward = new T.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.up = new T.Vector3(0, 1, 0);
    this.normal = new T.Vector3();
    this.rotation = new T.Quaternion();
    const names = new Map([...s.structuresById.values()].map((part) => [part.za_name, part.id]));
    this.peelIds = PEEL.map((name) => names.get(name)).filter((id) => id !== undefined);

    // Keep the user's maps, selection, pose, clip and undo stack independent of this run.
    s.rootGroup.updateMatrixWorld(true);
    s.clipHelper?.updateMatrix();
    this.saved = {
      state: s.state, detached: s.detachedTransforms, matrix: s.rootGroup.matrix.clone(),
      plane: s.clipPlane.clone(), helper: s.clipHelper?.matrix.clone(), pin: s.pinnedStructureId,
      profile: this.quality.profile, autoTier: this.quality.autoTierIndex,
      occlusion: this.occlusion.getMode(), orbit: s.orbit,
    };
    s.orbit = { ...s.orbit, target: s.orbit.target.clone(), goalTarget: s.orbit.goalTarget.clone() };
    s.state = structuredClone(s.state);
    s.detachedTransforms = new Map();
    s.clearPin();
    Object.assign(s.state, {
      selectedId: null, hoveredId: null, bodyPose: "standing", showFascia: false,
      clipFrozen: false, sectionView: false, spreadLayout: "gallery",
    });
    s.setClipping("off", 0.5, false);
    s.setDissection("assembled", 0);
    s.resetVisibility();
    s.setHeightPreset("1.75");
    s.setPaletteMode("realistic");
    this.pose = { distance: 1.65, y: s.getFloorYOffset() };
  }

  _enter(now) {
    const s = this.scene;
    const previous = this.step;
    this.step = this.plan[++this.index];
    const step = this.step;
    this.phase = "settle";
    this.since = now;
    this.readySince = null;
    this.remaining = step.seconds;
    this.peeled = 0;
    this.from = this.pose;
    this.to = {
      distance: step.distance,
      y: step.target === null ? s.getFloorYOffset() : this.eye.y - step.target * s.getBaseStandingHeightMeters(),
    };
    if (previous?.id === "peel") {
      s.state.hiddenIds.clear();
      s.applyVisibilityAndHighlights();
    }
    if (s.state.mode !== "assembled") s.setDissection("assembled", 0);
    if (!step.split && s.state.clipAxis !== "off") s.setClipping("off", 0.5, false);
    if (this.quality.profile !== step.profile) this.applyQuality(this.quality.setProfile(step.profile));
    if (s.state.passthroughActive) this.occlusion.setMode(step.occlusion);
    else if (s.state.environment !== step.room) s.setEnvironment(step.room);
    if (s.state.visualMode !== step.visual) s.setVisualMode(step.visual);
    this._move(0);
    if (step.id === "freehand") {
      s.setClipping("freehand", 0.5, false);
      this._sweep(0);
    }
    if (step.split && !previous?.split) {
      // Separate the halves sideways so the near half cannot hide the entire
      // cut. Reuse this oblique plane throughout the MR occlusion comparison.
      this.normal.copy(this.forward).applyAxisAngle(this.up, Math.PI / 3);
      s.setSplitCut(this.normal.toArray(), s.rootGroup.position.toArray());
    }
    this.notify(`${this.index + 1}/${this.plan.length} · ${step.label}`);
    this.log.flush("test-settle");
    this.refresh();
  }

  _move(t) {
    const u = smooth(t);
    this.pose = t === 1 ? this.to : {
      distance: this.from.distance + (this.to.distance - this.from.distance) * u,
      y: this.from.y + (this.to.y - this.from.y) * u,
    };
    this._place(0);
  }

  _place(angle) {
    const d = this.pose.distance;
    this.scene.setWorldPose(
      [this.eye.x + this.forward.x * d, this.pose.y, this.eye.z + this.forward.z * d],
      1, { yaw: this.yaw + angle, floorClamp: false }
    );
  }

  _sweep(t) {
    const s = this.scene;
    const wave = Math.sin(t * Math.PI * 2);
    this.normal.copy(this.forward).applyAxisAngle(this.up, wave * 0.65);
    this.rotation.setFromUnitVectors(this.up, this.normal);
    const point = s.rootGroup.position.clone().addScaledVector(this.forward, 0.075 * wave);
    point.y = this.eye.y;
    s.updateFreehandClipPose(point, this.rotation);
  }

  _animate(t) {
    const id = this.step.id, s = this.scene;
    if (id === "orbit") this._place(2 * Math.PI * smooth(t));
    if (id === "freehand") this._sweep(t);
    if (id === "peel") {
      const count = Math.min(this.peelIds.length, Math.floor(t * (this.peelIds.length + 1)));
      while (this.peeled < count) s.peelStructure(this.peelIds[this.peeled++], { recordHistory: false });
    }
    if (id === "radial" || id === "spread") {
      const amount = smooth(Math.min(1, t * 3, (1 - t) * 3));
      s.setDissection(id, amount, { fastOnly: t < 1 });
    }
  }

  tick(now = performance.now()) {
    if (!this.running) return;
    try {
      const elapsed = (now - this.since) / 1000;
      if (this.phase === "countdown") {
        this.remaining = Math.ceil(COUNTDOWN - elapsed);
        if (elapsed < COUNTDOWN) return;
        this._prepare();
        this._enter(now);
        return;
      }
      if (this.phase === "settle") {
        if (this.pose !== this.to) {
          this._move(Math.min(1, elapsed / SETTLE));
          if (this.step.id === "freehand") this._sweep(0);
        }
        const ready = [...this.queue.systems.values()].every((rec) =>
          !rec.loading && rec.loadedLod === rec.desiredLod);
        if (!ready) {
          this.readySince = null;
          if (elapsed > LOAD_TIMEOUT) this.stop("load-timeout");
          return;
        }
        this.readySince ??= now;
        if (elapsed < SETTLE || now - this.readySince < 1500) return;
        this.phase = "measure";
        this.since = this.lastFrame = now;
        this.intervals = [];
        this.log.flush("test-measure");
        this.refresh();
        return;
      }
      if (now > this.lastFrame) this.intervals.push(now - this.lastFrame);
      this.lastFrame = now;
      this.remaining = Math.max(0, Math.ceil(this.step.seconds - elapsed));
      this._animate(Math.min(1, elapsed / this.step.seconds));
      if (elapsed < this.step.seconds) return;
      const stats = frameSummary(this.intervals, this.quality.targetRefreshHz);
      this.results.push({ label: this.step.label, ...stats });
      this.log.flush("test-result", { testStats: stats });
      if (this.index === this.plan.length - 1) this.stop("complete");
      else this._enter(now);
    } catch (error) {
      console.error("XR test failed", error);
      this.stop("error");
    }
  }

  stop(reason = "cancelled") {
    if (!this.running) return;
    this.session.removeEventListener("end", this.onEnd);
    this.session.removeEventListener("visibilitychange", this.onVisibility);
    this.log.flush("test-end", { testReason: reason, testCompleted: this.results.length });
    this.running = false;
    this.session = null;
    const saved = this.saved, s = this.scene;
    this.saved = null;
    if (saved) {
      s.setClipping("off", 0.5, false);
      s.state = saved.state;
      s.detachedTransforms = saved.detached;
      s.setPaletteMode(s.state.palette);
      s.setEnvironment(s.state.environment);
      s.orbit = saved.orbit;
      saved.matrix.decompose(s.rootGroup.position, s.rootGroup.quaternion, s.rootGroup.scale);
      s.setHeightPreset(s.state.heightPreset);
      s.clipPlane.copy(saved.plane);
      s.setClipping(s.state.clipAxis, s.state.clipPos, s.state.clipFlip);
      if (s.state.clipAxis === "freehand" && saved.helper) {
        saved.helper.decompose(s.clipHelper.position, s.clipHelper.quaternion, s.clipHelper.scale);
      }
      s.applyDissectionState();
      s.applyVisibilityAndHighlights();
      s.setPinTarget(saved.pin);
      this.occlusion.setMode(saved.occlusion);
      this.quality.setProfile(saved.profile);
      this.quality.autoTierIndex = saved.autoTier;
      this.applyQuality(this.quality.currentSettings());
    }
    this.message = reason === "complete" ? "Test complete" : "Test stopped · " + reason;
    this.notify(this.message);
    this.refresh();
  }
}
