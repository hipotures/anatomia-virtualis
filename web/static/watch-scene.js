import { DissectionHistory } from "./dissection-history.js";
import { WatchOverlay } from "./watch-overlay.js";

const DEG = Math.PI / 180;
const smooth = value => {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
};

// Temporary scene ownership is independent of the XR performance benchmark.
export class WatchScene {
  constructor({ scene, controls, pack, lockQuality, onFinish }) {
    Object.assign(this, { scene, controls, pack, lockQuality, onFinish });
    this.rig = controls.rigEl.object3D;
  }

  prepare(run) {
    const s = this.scene, T = s.THREE;
    this.vr = this.controls.inVr;
    this.run = run;
    this.frames = new Map();
    this.pending = [];
    run.platform = this.vr ? "vr" : document.documentElement.dataset.avLayout === "mobile" ? "mobile" : "desktop";
    s.rootGroup.updateMatrixWorld(true);
    s.clipHelper?.updateMatrix();
    this.saved = {
      state: s.state, orbit: s.orbit, history: s.history, detached: s.detachedTransforms,
      matrix: s.rootGroup.matrix.clone(), plane: s.clipPlane.clone(), helper: s.clipHelper?.matrix.clone(),
      pin: s.pinnedStructureId, pinScale: s.pinMarker.scale.clone(), ui: this.controls.uiVisibility,
      rigPos: this.rig.position.clone(), rigRot: this.rig.quaternion.clone(),
    };
    this.overlay = new WatchOverlay(s, this.vr);
    s.showMeasurement?.(false);
    s.showReference?.(false);
    if (this.vr) {
      this.controls.uiVisibility = "clean";
      this.controls._applyUiVisibility();
      this.controls.toastSprite.visible = false;
    }
    s.state = structuredClone(s.state);
    s.history = new DissectionHistory();
    s.orbit = { ...s.orbit, dragging: false, target: s.orbit.target.clone(), goalTarget: s.orbit.goalTarget.clone() };
    s.detachedTransforms = new Map();
    s.clearPin();
    s._keys.clear();
    Object.assign(s.state, { selectedId: null, hoveredId: null, bodyPose: "standing",
      box: false, secondAxis: "off", sliceMm: 0, sectionView: false, showFascia: false,
      clipFrozen: false, spreadLayout: "gallery", visualMode: "normal" });
    s.setClipping("off", 0.5, false);
    s.setDissection("assembled", 0);
    s.resetVisibility();
    s.setHeightPreset("1.75");
    this.ray = new T.Raycaster();
    this.previous = null;
    this.current = null;
    this.restoreQuality = this.lockQuality(run);
    this.startTime = performance.now();
  }

  ready() {
    const s = this.scene;
    if (this.vr && performance.now() - this.startTime < 2500) return false;
    if (s.splitState?.pendingSystems.size || s.splitState?.currentGap < s.splitState?.targetGap) return false;
    if (this.current?.action === "pin" && !s.pinMarker.visible) {
      s._syncPinPosition();
      if (!s.pinMarker.visible) return false;
    }
    return [...s.systems].every(([id, system]) => system.loadedLod === this.run.mountedLods[id]);
  }

  begin(scene, caption) {
    const s = this.scene, T = s.THREE;
    if (!this.current && this.vr) {
      const cam = s.sceneEl.camera;
      this.eye = cam.getWorldPosition(new T.Vector3());
      const forward = cam.getWorldDirection(new T.Vector3());
      this.inverseHeading = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0),
        -Math.atan2(-forward.x, -forward.z));
    }
    this.previous = this.current;
    this.current = scene;
    this.caption = caption;
    this.actionIndex = -1;
    this.brushed = 0;
    this.fallback = false;
    this.scale = this.vr && scene.room !== "lab" ? Math.max(1, Math.min(7, 0.58 / Math.max(...scene.camera.size))) : 1;
    this.overlay.update(this.captionText(), scene.view);
    this.viewport = [innerWidth, innerHeight];
    // Keep the gallery open until its reverse animation reaches zero.
    if (scene.action === "explode" && this.previous?.action === "spread") return;
    if (scene.action === "close" && this.previous?.action === "explode") return;
    this.configure();
  }

  captionText() {
    if (!this.caption || this.scale === 1) return this.caption;
    return { ...this.caption, title: this.caption.title + " · " + this.scale.toFixed(1) + "×" };
  }

  configure() {
    const s = this.scene, c = this.current;
    s.clearPin();
    s.setClipping("off", 0.5, false);
    s.detachedTransforms.clear();
    s.state.bodyPose = "standing";
    s.state.selectedId = null;
    s.state.hiddenIds.clear();
    s.state.compareIds = c.groups.length ? new Set(c.groups.flatMap(key => this.pack.groups.get(key))) : null;
    s.setDissection("assembled", 0);
    s.setEnvironment(c.room);
    if (c.room === "lab") s.setBodyPose("supine", { frameDesktop: false, recordHistory: false });
    else s.setWorldPose([0, 0, this.vr ? -1.5 : 0], this.scale, { yaw: 0, floorClamp: false });
    if (this.vr && c.view === "eyes") {
      // Tilt the isolated specimen toward the viewer while keeping the horizon level.
      s.rootGroup.rotateX(c.camera.pitchDeg * DEG);
      s.rootGroup.updateMatrixWorld(true);
    }
    s.setPaletteMode(c.action === "spread" ? "system" : "realistic");
    s.setVisualMode(c.action === "ghost" || c.view === "table" ? "ghost_skeleton" : "normal");
    s.applyVisibilityAndHighlights();
    if (c.action === "lift") this.base = s.getStructureWorldMatrix(this.pack.targets.get(c.target));
  }

  frame(camera, progress) {
    const s = this.scene, T = s.THREE;
    const target = new T.Vector3(...camera.center).applyMatrix4(s.pivotGroup.matrixWorld);
    const pitch = this.vr ? 0 : camera.pitchDeg * DEG;
    const yaw = (camera.yawDeg + camera.arcDeg * (1 - progress)) * DEG;
    const rotation = new T.Quaternion().setFromEuler(new T.Euler(-pitch, yaw, 0, "YXZ"));
    const [w, h] = camera.size;
    if (this.vr) {
      const d = Math.max(0.9, this.scale * Math.max(w * 0.88, h * 1.03));
      const elevation = this.current.room === "lab" ? 0.32 : -0.07 * d;
      const dest = new T.Vector3(0, elevation, d).applyQuaternion(rotation).add(target);
      rotation.multiply(this.inverseHeading);
      this.rig.quaternion.multiplyQuaternions(rotation, this.saved.rigRot);
      this.rig.position.copy(this.saved.rigPos).sub(this.eye).applyQuaternion(rotation).add(dest);
      this.rig.updateMatrixWorld(true);
      return;
    }
    const cam = s.sceneEl.camera;
    const tangent = Math.tan(cam.fov * DEG / 2);
    const card = this.overlay.canvas;
    const right = this.overlay.side ? (card.offsetWidth + 32) / innerWidth : 0;
    const bottom = this.caption && !right ? Math.min(0.4, (card.offsetHeight + 32) / innerHeight) : 0;
    const distance = Math.max(w / (cam.aspect * (0.88 - right)), h / (0.90 - bottom)) / (2 * tangent);
    target.add(new T.Vector3(right * cam.aspect, -bottom, 0).multiplyScalar(tangent * distance).applyQuaternion(rotation));
    const orbit = s.orbit;
    orbit.target.copy(target);
    orbit.goalTarget.copy(target);
    Object.assign(orbit, { yaw, goalYaw: yaw, pitch, goalPitch: pitch, distance, goalDistance: distance });
    s._applyDesktopCamera();
  }

  brush(t) {
    const s = this.scene;
    const end = Math.min(63, Math.floor(64 * t));
    while (this.actionIndex < end) {
      const sample = ++this.actionIndex;
      const i = sample % 32;
      if (i === 0) s.beginPeelStroke();
      const ray = this.ray.ray;
      ray.origin.set(0.025 + 0.115 * i / 31, sample < 32 ? 1.33 : 1.28, 0.38)
        .applyMatrix4(s.pivotGroup.matrixWorld);
      ray.direction.set(0, -1, 0);
      const hit = s.pickWithRay(this.ray);
      if (hit && s.stepPeelStroke(hit.structureId)) this.brushed++;
      if (i === 31) s.endPeelStroke();
    }
    if (t === 1 && this.actionIndex === 63) {
      this.actionIndex++;
      const ribs = this.pack.groups.get("ribs");
      const exposed = ribs.some(id => {
        const part = s.structuresById.get(id);
        this.ray.ray.origin.set(0.085, part.centroid[1], 0.38).applyMatrix4(s.pivotGroup.matrixWorld);
        return ribs.includes(s.pickWithRay(this.ray)?.structureId);
      });
      if (!exposed) {
        this.fallback = true;
        s.peelBatch(this.pack.groups.get("muscles"));
      }
    }
  }

  move(t) {
    const s = this.scene, c = this.current;
    const p = smooth((t - 0.1) / 0.86);
    this.overlay.show(0, c.dip || !this.previous ? 1 - smooth(t / 0.23) : 0);
    if (c.action === "close" && this.previous?.action === "explode" && t < 0.45) {
      this.overlay.show(0, smooth((t - 0.28) / 0.17));
      s.setDissection("radial", 0.5 * (1 - smooth(t / 0.45)), { fastOnly: true });
      return;
    }
    if (c.action === "close" && this.previous?.action === "explode") {
      if (this.actionIndex < 0) {
        this.configure();
        this.actionIndex = 0;
      }
      this.overlay.show(0, 1 - smooth((t - 0.45) / 0.22));
    }
    let camera = c.camera;
    if (!c.dip && c.action !== "close" && this.previous) {
      const a = this.previous.camera, b = camera;
      const mix = (x, y) => x + (y - x) * p;
      camera = { center: b.center.map((v, i) => mix(a.center[i], v)),
        size: b.size.map((v, i) => mix(a.size[i], v)),
        yawDeg: mix(a.yawDeg, b.yawDeg), pitchDeg: mix(a.pitchDeg, b.pitchDeg), arcDeg: 0 };
    }
    this.frame(camera, t);
    if (c.action === "brush") this.brush(p);
    if (c.action === "split" && this.actionIndex < 0 && t >= 0.18) {
      this.actionIndex = 0;
      const point = new s.THREE.Vector3(...c.camera.center).applyMatrix4(s.pivotGroup.matrixWorld);
      s.setSplitCut([0.94, 0.06, 0.33], point.toArray(), { gapMeters: 0.22, durationMs: 1250 });
    }
    if (c.action === "lift") {
      const delta = new s.THREE.Matrix4().makeTranslation(0, 0.07 * p * this.scale, 0.055 * p * this.scale);
      s.setDetachedOrganMatrix(this.pack.targets.get(c.target), delta.multiply(this.base));
    }
    if (c.action === "pin" && t === 1) {
      s.pinMarker.scale.setScalar(0.48);
      s.setPinTarget(this.pack.targets.get(c.target));
      // Keep the tip on the picked surface and the pinhead clear of the arch.
      const T = s.THREE;
      const normal = new T.Vector3(0, 1, 0).applyQuaternion(s.pinMarker.quaternion);
      const left = new T.Vector3(-1, 0.6, 0)
        .applyQuaternion(s.sceneEl.camera.getWorldQuaternion(new T.Quaternion()))
        .applyQuaternion(s.pivotGroup.getWorldQuaternion(new T.Quaternion()).invert());
      s.pinMarker.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), normal.add(left).normalize());
    }
    if (["trace","accent","close"].includes(c.action)) {
      const list = [c.target].flat();
      const id = this.pack.targets.get(list[Math.min(list.length - 1, Math.floor(p * list.length))]);
      if (id !== s.state.selectedId) {
        s.state.selectedId = id;
        s.applyVisibilityAndHighlights();
      }
    }
    if (c.action === "spread") s.setDissection("spread", p, { fastOnly: t < 1 });
    if (c.action === "explode") {
      if (t < 0.45) s.setDissection("spread", 1 - smooth(t / 0.45), { fastOnly: true });
      else {
        s.setPaletteMode("atlas");
        s.setDissection("radial", 0.5 * smooth((t - 0.45) / 0.55), { fastOnly: t < 1 });
      }
    }
  }

  resize() {
    if (!this.current || this.vr || (this.viewport[0] === innerWidth && this.viewport[1] === innerHeight)) return;
    this.viewport = [innerWidth, innerHeight];
    this.overlay.update(this.captionText(), this.current.view);
    this.frame(this.current.camera, 1);
  }

  show(alpha, fade) {
    this.overlay.show(alpha, fade);
  }

  paused(value) {
    const split = this.scene.splitState;
    if (!split) return;
    if (value) split.pausedAt = performance.now();
    else if (split.pausedAt != null) {
      split.startMs += performance.now() - split.pausedAt;
      delete split.pausedAt;
    }
  }

  capture(shot) {
    const frames = this.frames;
    shot.brushed = this.brushed;
    shot.peelFallback = this.fallback;
    try {
      this.pending.push(this.overlay.capture(shot).then(pair => frames.set(shot.id, pair))
        .catch(error => { shot.captureError = error.message; }));
    } catch (error) {
      shot.captureError = error.message;
    }
  }

  restore(run) {
    const s = this.scene, saved = this.saved;
    if (!saved) return;
    this.overlay?.dispose();
    s.showMeasurement?.(true);
    s.showReference?.(true);
    this.rig.position.copy(saved.rigPos);
    this.rig.quaternion.copy(saved.rigRot);
    this.rig.updateMatrixWorld(true);
    if (this.vr) {
      this.controls.uiVisibility = saved.ui;
      this.controls._applyUiVisibility();
    }
    this.restoreQuality?.();
    s._activePeelStroke = null;
    s.setClipping("off", 0.5, false);
    s.state = saved.state;
    s.history = saved.history;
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
    s.pinMarker.scale.copy(saved.pinScale);
    s.setPinTarget(saved.pin);
    s._applyDesktopCamera();
    this.saved = null;
    this.onFinish(run);
  }
}
