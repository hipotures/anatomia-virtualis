// Meta Quest 3 Touch Plus WebXR controller integration for Anatomia Virtualis.
// Supports:
// - Dual world-space interaction rays with exact termination at panel or anatomy hits
// - Panel button clicks, A-Z keyboard typing, draggable Explode slider, and panel header grab
// - Left Stick smooth locomotion; Right Stick ±30° snap-turn + vertical elevator
// - Left Grip 1-hand grab & reposition; Both Grips continuous 2-hand scaling
// - Both Triggers (open space) continuous 2-hand radial explosion sculpting
// - A (recenter panels), B (toggle/reset explode), X (visual mode cycle), Y (UI visibility cycle)

import { clampPointToBounds } from "./camera-bounds.js";
import {
  computeElevatorDelta,
  computeLocomotionDelta,
  computeOrbitYawDelta,
  computeSwipeCutPlane,
  computeTwoHandExplode,
  computeTwoHandScale,
  chooseClearMrPlacement,
  cycleUiVisibility,
} from "./vr-logic.js";
import { computeObserverFacingLocalQuat } from "./vr-panels.js";

const DEFAULT_RAY_LEN = 4.2;

export class VrControllerManager {
  constructor(THREE, sceneEl, rigEl, camEl, anatomyScene, panelRig, actions) {
    this.THREE = THREE;
    this.sceneEl = sceneEl;
    this.rigEl = rigEl;
    this.camEl = camEl;
    this.anatomyScene = anatomyScene;
    this.panelRig = panelRig;
    this.actions = actions;

    this.lcEl = document.getElementById("lc");
    this.rcEl = document.getElementById("rc");

    this.inVr = false;
    this.uiVisibility = "panels"; // "panels" | "beams" | "clean"

    this.leftStick = { x: 0, y: 0 };
    this.rightStick = { x: 0, y: 0 };
    this.snapLatched = false;

    this.leftGrip = false;
    this.rightGrip = false;
    this.leftTrigger = false;
    this.rightTrigger = false;

    this.draggingSlider = null; // { hand, widget, panel }
    this.draggingPanel = null; // { hand, panel, dist, offsetWorld }
    this.oneHandGrab = null; // { hand, startHandPos, startRootPos }
    this.organGrab = null; // { hand, structureId, handToPart, prevEntry }
    this.twoGripScale = null; // { startDist, startScale, pivotWorld, startRootPos }
    this.twoTrigExplode = null; // { startDist, startFactor }
    this.pendingPick = null; // { hand, structureId, startDir }
    this.peelStroke = null; // { hand, initialId, initialPoint, startDir, dragging, lastMs }
    this.swipeCut = null; // { hand, startPoint, startDir, curPoint, curDir, active }
    this._rightChordUsed = false;
    this._leftChordUsed = false;
    this._pendingMrFloorPlace = false;
    this._mrPlaceDeadlineMs = 0;
    this.mrOcclusion = null;
    this._calibratingFloor = false;
    this.activeHand = "right";
    this.locomotionEnabled = true;

    this.raycaster = new THREE.Raycaster();
    this._tmpOrigin = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpRayLocalOrigin = new THREE.Vector3();
    this._tmpRayLocalDir = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpHandMat = new THREE.Matrix4();
    this._tmpInvHandMat = new THREE.Matrix4();
    this._tmpPartMat = new THREE.Matrix4();
    this._tmpHeadPos = new THREE.Vector3();
    this._tmpHeadBefore = new THREE.Vector3();
    this._tmpHeadAfter = new THREE.Vector3();
    this._tmpBodyCenter = new THREE.Vector3();
    this._tmpUpVec = new THREE.Vector3(0, 1, 0);
    this._tmpOrbitQuat = new THREE.Quaternion();
    this._tmpHeadEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._tmpHandL = new THREE.Vector3();
    this._tmpHandR = new THREE.Vector3();
    this._tmpMid = new THREE.Vector3();
    this._tmpCutVecA = new THREE.Vector3();
    this._tmpCutVecB = new THREE.Vector3();
    this._tmpCutVecC = new THREE.Vector3();
    this._tmpCutMat = new THREE.Matrix4();
    this._lastHoverHit = { left: null, right: null };
    this._rayCache = {
      left: { lastTime: 0, frameCount: 0, lastOrigin: new THREE.Vector3(), lastDir: new THREE.Vector3(0, 0, -1), pickerVersion: -1, anatHit: null },
      right: { lastTime: 0, frameCount: 0, lastOrigin: new THREE.Vector3(), lastDir: new THREE.Vector3(0, 0, -1), pickerVersion: -1, anatHit: null },
    };

    this._toastUntil = 0;
    this._initBeamsAndToast();
    this._bindEvents();
  }

  _initBeamsAndToast() {
    const THREE = this.THREE;
    const makeBeam = (hex) => {
      const positions = new Float32Array(6);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.9,
          depthTest: true,
          depthWrite: false,
        })
      );
      line.frustumCulled = false;
      line.renderOrder = 105;
      line.visible = false;

      const reticle = new THREE.Mesh(
        new THREE.SphereGeometry(0.011, 12, 12),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          depthTest: true,
          depthWrite: false,
          toneMapped: false,
        })
      );
      reticle.renderOrder = 106;
      reticle.visible = false;

      this.sceneEl.object3D.add(line);
      this.sceneEl.object3D.add(reticle);
      return { line, reticle, positions };
    };

    this.beams = {
      left: makeBeam(0xfbbf24),
      right: makeBeam(0x38bdf8),
    };

    // Right-Trigger sword-cut preview line + translucent cut-plane ribbon
    this._cutLinePositions = new Float32Array(6);
    const cutLineGeo = new THREE.BufferGeometry();
    cutLineGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(this._cutLinePositions, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.cutLine = new THREE.Line(
      cutLineGeo,
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.cutLine.frustumCulled = false;
    this.cutLine.renderOrder = 108;
    this.cutLine.visible = false;
    this.sceneEl.object3D.add(this.cutLine);

    this.cutRibbon = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 0.44),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.cutRibbon.frustumCulled = false;
    this.cutRibbon.renderOrder = 107;
    this.cutRibbon.visible = false;
    this.sceneEl.object3D.add(this.cutRibbon);

    // Compact head-locked toast sprite for Touch Plus button confirmations
    this.toastCanvas = document.createElement("canvas");
    this.toastCanvas.width = 512;
    this.toastCanvas.height = 72;
    this.toastTex = new THREE.CanvasTexture(this.toastCanvas);
    this.toastTex.colorSpace = THREE.SRGBColorSpace;
    this.toastSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.toastTex,
        transparent: false,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.toastSprite.scale.set(0.46, 0.065, 1);
    this.toastSprite.position.set(0, -0.22, -0.95);
    this.toastSprite.visible = false;
    this.toastSprite.renderOrder = 120;
    this.camEl.object3D.add(this.toastSprite);
  }

  showToast(message) {
    // VR head-locked 3D toast sprite is strictly for active XR sessions;
    // desktop uses its HTML HUD and never ticks VR expiry timers.
    if (!this.inVr) return;
    const c = this.toastCanvas.getContext("2d");
    c.fillStyle = "#070b13";
    c.fillRect(0, 0, 512, 72);
    c.strokeStyle = "#38bdf8";
    c.lineWidth = 4;
    c.strokeRect(2, 2, 508, 68);
    c.font = '600 22px "IBM Plex Mono", monospace';
    c.fillStyle = "#f8fafc";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(String(message), 256, 37);
    this.toastTex.needsUpdate = true;
    this.toastSprite.visible = true;
    this._toastUntil = performance.now() + 1800;
  }

  _bindEvents() {
    const bindHand = (el, hand) => {
      if (!el) return;
      // Keep tracking and aiming active during a test. Any trigger or B can
      // stop the run even when the model obscures the debug panel.
      for (const type of ["triggerdown", "gripdown", "thumbstickdown", "abuttondown",
                          "bbuttondown", "xbuttondown", "ybuttondown"]) {
        el.addEventListener(type, (event) => {
          if (this.panelRig.model.isWatching?.()) {
            event.stopImmediatePropagation();
            if (type === "bbuttondown") this.panelRig.model.stopWatch();
            if (type === "abuttondown") this.panelRig.model.pauseWatch();
            return;
          }
          if (!this.panelRig.model.isBenchmarkRunning?.()) return;
          event.stopImmediatePropagation();
          if (type === "triggerdown" || type === "bbuttondown") this.panelRig.model.stopBenchmark();
        }, true);
      }
      el.addEventListener("thumbstickmoved", (e) => {
        const d = e.detail || {};
        if (hand === "left") {
          this.leftStick.x = d.x || 0;
          this.leftStick.y = d.y || 0;
        } else {
          this.rightStick.x = d.x || 0;
          this.rightStick.y = d.y || 0;
        }
      });

      el.addEventListener("triggerdown", () => this._onTriggerDown(hand));
      el.addEventListener("triggerup", () => this._onTriggerUp(hand));
      el.addEventListener("gripdown", () => this._onGripDown(hand));
      el.addEventListener("gripup", () => this._onGripUp(hand));
      // Clicking either Touch Plus thumbstick rapidly cycles anatomical nomenclature LA -> PL -> EN
      el.addEventListener("thumbstickdown", () => {
        const nextLang = this.actions.onCycleAnatLang?.();
        if (nextLang) {
          this.showToast(`Nomenclature: ${nextLang.toUpperCase()}`);
        }
      });

      if (hand === "right") {
        el.addEventListener("abuttondown", () => {
          if (this.rightTrigger) {
            this._rightChordUsed = true;
            this.pendingPick = null;
            this._cancelSwipeCut();
            const on = this.actions.onToggleLabels?.();
            if (on !== undefined) {
              this.showToast(on ? "3D Labels: ON (R-Trig+A)" : "3D Labels: OFF (R-Trig+A)");
            }
            return;
          }
          this.recenterPanels();
          this.showToast("Panels recentered (A)");
        });
        el.addEventListener("bbuttondown", () => {
          if (this.rightTrigger) {
            this._rightChordUsed = true;
            this.pendingPick = null;
            this._cancelSwipeCut();
            if (this.anatomyScene.isSplitActive?.() || this.anatomyScene.state.clipAxis !== "off") {
              this.actions.onCloseCut?.();
              this.showToast("Body rejoined (R-Trig+B)");
            } else {
              const label = this.actions.onUndo?.();
              this.showToast(label ? `Undo: ${label}` : "Nothing to undo");
            }
            return;
          }
          const nextLabel = this.actions.onToggleExplode?.();
          this.showToast(nextLabel ? `Mode: ${nextLabel} (B)` : "Mode cycled (B)");
        });
      } else {
        el.addEventListener("xbuttondown", () => {
          if (this.leftTrigger) {
            this._leftChordUsed = true;
            this.pendingPick = null;
            if (this.anatomyScene.isSplitActive?.() || this.anatomyScene.state.clipAxis !== "off") {
              this.actions.onCloseCut?.();
              this.showToast("Cut closed (L-Trig+X)");
            } else {
              this.actions.onToggleFreehandClip?.();
            }
            return;
          }
          const mode = this.actions.onCycleVisualMode?.();
          this.showToast(`Visual: ${mode} (X)`);
        });
        el.addEventListener("ybuttondown", () => {
          if (this.leftTrigger) {
            this._leftChordUsed = true;
            this.pendingPick = null;
            if (this.anatomyScene.state.clipAxis === "freehand") {
              this.actions.onToggleFreezeClip?.();
            } else {
              const label = this.actions.onUndo?.();
              this.showToast(label ? `Undo: ${label}` : "Nothing to undo");
            }
            return;
          }
          this.uiVisibility = cycleUiVisibility(this.uiVisibility);
          this._applyUiVisibility();
          this.showToast(`UI: ${this.uiVisibility.toUpperCase()} (Y)`);
        });
      }
    };

    for (const [el,hand] of [[this.lcEl,"left"],[this.rcEl,"right"]]) {
      if (!el) continue;
      this._suppressBuiltinLine(el);
      el.addEventListener("controllerconnected", () => this._suppressBuiltinLine(el));
      el.addEventListener("controllermodelready", () => this._suppressBuiltinLine(el));
      el.addEventListener("controllerdisconnected", () => {
        if (hand === "right" && this.panelRig.model.isBenchmarkRunning?.() && !this.panelRig.model.isWatching?.()) {
          this.panelRig.model.stopBenchmark();
        }
        this._suppressBuiltinLine(el);
        this.pendingPick=null;
        if (this.peelStroke?.hand === hand) {
          this.peelStroke = null;
          this.anatomyScene.endPeelStroke?.();
        }
        this._cancelSwipeCut();
        this._finishDissectionGesture(hand);
        this._onGripUp(hand);
        if (hand==="left") { this.leftTrigger=false; this._leftChordUsed=false; }
        else { this.rightTrigger=false; this._rightChordUsed=false; }
        if (this.draggingPanel?.hand===hand) {this.draggingPanel.panel.isGrabbed=false; this.draggingPanel=null;}
      });
    }
    bindHand(this.lcEl, "left");
    bindHand(this.rcEl, "right");
  }

  _suppressBuiltinLine(el) {
    if (!el) return;
    try {
      const rc = el.components?.raycaster?.data;
      if (!rc || rc.showLine !== false) {
        el.setAttribute("raycaster", "showLine", false);
      }
      if (!rc || rc.enabled !== false) {
        el.setAttribute("raycaster", "enabled", false);
      }
      if (el.hasAttribute?.("line")) {
        el.removeAttribute("line");
      }
      const lineObj = el.getObject3D?.("line");
      if (lineObj) lineObj.visible = false;
    } catch (_) {}
  }

  onEnterVr() {
    this.inVr = true;
    this.uiVisibility = "panels";
    this._suppressBuiltinLine(this.lcEl);
    this._suppressBuiltinLine(this.rcEl);

    // Reset rig and camera group to identity: WebXR local-floor supplies real eye height directly.
    this.rigEl.object3D.position.set(0, 0, 0);
    this.rigEl.object3D.rotation.set(0, 0, 0);
    this.camEl.object3D.position.set(0, 0, 0);
    this.camEl.object3D.quaternion.identity();
    const isMr = Boolean(this.anatomyScene.state.passthroughActive);
    const floorY = this.anatomyScene.getFloorYOffset?.() || 0;
    this.anatomyScene.setWorldPose([0, floorY, -1.5], 1.0, { yaw: 0, floorClamp: true });
    this.anatomyScene.setTheatrumCenter(0, 0, -1.5);
    this._pendingMrFloorPlace = isMr;
    // Give WebXR room mesh/planes up to 1.5 s to arrive so the body is not placed inside a wall.
    this._mrPlaceDeadlineMs = performance.now() + 1500;
    this._calibratingFloor = false;

    this._applyUiVisibility();
    // Recenter panels after first XR camera pose settles
    setTimeout(() => this.recenterPanels(), 140);
    this.showToast(isMr ? "MR Ready · Standing on Floor" : "VR Ready · 1:1 Scale");
  }

  _finishDissectionGesture(hand = null) {
    const slider = this.draggingSlider && (!hand || this.draggingSlider.hand === hand);
    const explode = Boolean(this.twoTrigExplode);
    if (slider) this.draggingSlider = null;
    this.twoTrigExplode = null;
    if (slider || explode) this.anatomyScene.applyDissectionState();
    return explode;
  }

  onExitVr() {
    this.inVr = false;
    this._finishDissectionGesture();
    this.draggingPanel = null;
    this.oneHandGrab = null;
    this.organGrab = null;
    this.twoGripScale = null;
    this.pendingPick = null;
    if (this.peelStroke) {
      this.peelStroke = null;
      this.anatomyScene.endPeelStroke?.();
    }
    this._cancelSwipeCut();
    this._rightChordUsed = false;
    this._leftChordUsed = false;
    this._calibratingFloor = false;
    this._rayCache.left.anatHit = null;
    this._rayCache.right.anatHit = null;
    this.leftStick.x = 0;
    this.leftStick.y = 0;
    this.rightStick.x = 0;
    this.rightStick.y = 0;
    this.snapLatched = false;
    this.leftGrip = false;
    this.rightGrip = false;
    this.leftTrigger = false;
    this.rightTrigger = false;
    this._toastUntil = 0;

    // Reset XR locomotion/snap-turn rig so desktop camera is never offset after exiting VR.
    this.rigEl.object3D.position.set(0, 0, 0);
    this.rigEl.object3D.rotation.set(0, 0, 0);

    this.panelRig.setLabelAllowed(false);
    this.panelRig.setVisible(false);
    this.beams.left.line.visible = false;
    this.beams.left.reticle.visible = false;
    this.beams.right.line.visible = false;
    this.beams.right.reticle.visible = false;
    this.toastSprite.visible = false;

    // Restore desktop origin pose & desktop orbit camera
    this.anatomyScene.setWorldPose([0, 0, 0], 1.0, { yaw: 0, floorClamp: false });
    this.anatomyScene.setTheatrumCenter(0, 0, 0);
    this.anatomyScene._applyDesktopCamera();
  }

  placeBodyOnFloor({ distanceM = 1.5, scale = 1.0 } = {}) {
    if (!this.inVr) return null;
    const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
    this.rigEl.object3D.updateMatrixWorld(true);
    camObj.getWorldPosition(this._tmpHeadPos);
    camObj.getWorldQuaternion(this._tmpQuat);
    this._tmpHeadEuler.setFromQuaternion(this._tmpQuat, "YXZ");
    let yaw = this._tmpHeadEuler.y;
    let dist = distanceM;
    let adjusted = false;
    if (this.anatomyScene.state.passthroughActive && this.mrOcclusion?.hasRoomGeometry?.()) {
      const head = [this._tmpHeadPos.x, this._tmpHeadPos.y, this._tmpHeadPos.z];
      const floorY = this.anatomyScene.getFloorYOffset?.() || 0;
      const choice = chooseClearMrPlacement(
        yaw,
        (y) => this.mrOcclusion.horizontalClearance(head, y, floorY),
        { preferredM: distanceM, bodyRadiusM: 0.35 * Math.max(1, scale) }
      );
      yaw = choice.yaw;
      dist = choice.distanceM;
      adjusted = choice.adjusted;
    }
    const pose = this.anatomyScene.placeOnFloorInFrontOfViewer(
      [this._tmpHeadPos.x, this._tmpHeadPos.y, this._tmpHeadPos.z],
      yaw,
      { distanceM: dist, scale }
    );
    if (adjusted) this.showToast(`Placed in clear space (${dist.toFixed(1)} m)`);
    if (!this.anatomyScene.state.passthroughActive) {
      this.anatomyScene.setTheatrumCenter(pose.pos[0], 0, pose.pos[2]);
    }
    this.panelRig?.markDirty("info");
    return pose;
  }

  _applyUiVisibility() {
    const showPanels = this.inVr && this.uiVisibility === "panels";
    const showBeams = this.inVr && this.uiVisibility !== "clean";
    this.panelRig.setLabelAllowed(showBeams);
    this.panelRig.setVisible(showPanels);
    this.actions.onUiVisibilityChange?.(this.uiVisibility);
    if (!showBeams) {
      this.beams.left.line.visible = false;
      this.beams.left.reticle.visible = false;
      this.beams.right.line.visible = false;
      this.beams.right.reticle.visible = false;
    }
  }

  recenterPanels() {
    if (!this.inVr) return;
    const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
    camObj.getWorldPosition(this._tmpHeadPos);
    camObj.getWorldQuaternion(this._tmpQuat);
    this._tmpHeadEuler.setFromQuaternion(this._tmpQuat, "YXZ");
    if (this._tmpHeadPos.y < 0.4) this._tmpHeadPos.y = 1.55;
    this.panelRig.recenter(this._tmpHeadPos, this._tmpHeadEuler.y);
  }

  /**
   * Extract the controller's world-space pointing ray aligned to WebXR `targetRaySpace`.
   * Prefers the live WebXR `targetRaySpace` pose (exact Quest 3 Touch Plus ergonomic aim
   * from frame 0, even offline before async glTF model load), falling back to A-Frame
   * `laser-controls`' `raycaster.data.{origin, direction}` transformed by `el.object3D.matrixWorld`.
   */
  _getHandRay(hand, outOrigin, outDir) {
    const el = hand === "left" ? this.lcEl : this.rcEl;
    if (!el?.object3D) return false;

    const renderer = this.sceneEl.renderer;
    const session = renderer?.xr?.getSession?.();
    const frame = this.sceneEl.frame || renderer?.xr?.getFrame?.();
    const tc = el.components?.["tracked-controls"];
    const refSpace = tc?.system?.referenceSpace || renderer?.xr?.getReferenceSpace?.();

    if (session && frame && refSpace) {
      let inputSource = tc?.controller && !tc.controller.hand ? tc.controller : null;
      if (!inputSource && session.inputSources) {
        for (const src of session.inputSources) {
          if (!src.hand && src.handedness === hand && src.targetRaySpace) {
            inputSource = src;
            break;
          }
        }
      }
      if (!inputSource || !inputSource.targetRaySpace) {
        return false;
      }
      const pose = frame.getPose(inputSource.targetRaySpace, refSpace);
      if (pose) {
        const p = pose.transform.position;
        const o = pose.transform.orientation;
        this.rigEl.object3D.updateMatrixWorld(true);
        outOrigin.set(p.x, p.y, p.z).applyMatrix4(this.rigEl.object3D.matrixWorld);
        this._tmpQuat.set(o.x, o.y, o.z, o.w);
        outDir.set(0, 0, -1).applyQuaternion(this._tmpQuat);
        outDir.transformDirection(this.rigEl.object3D.matrixWorld).normalize();
        return true;
      }
    }

    el.object3D.updateWorldMatrix(true, false);
    const rc = el.components?.raycaster?.data;
    if (rc?.origin) {
      this._tmpRayLocalOrigin.set(rc.origin.x, rc.origin.y, rc.origin.z);
    } else {
      this._tmpRayLocalOrigin.set(0, 0, 0);
    }
    if (rc?.direction) {
      this._tmpRayLocalDir.set(rc.direction.x, rc.direction.y, rc.direction.z);
    } else {
      this._tmpRayLocalDir.set(0, 0, -1);
    }
    outOrigin.copy(this._tmpRayLocalOrigin).applyMatrix4(el.object3D.matrixWorld);
    outDir.copy(this._tmpRayLocalDir).transformDirection(el.object3D.matrixWorld).normalize();
    return true;
  }

  _getHandPos(hand, outPos) {
    const el = hand === "left" ? this.lcEl : this.rcEl;
    if (!el?.object3D) return false;
    el.object3D.getWorldPosition(outPos);
    return true;
  }

  _getHandWorldMatrix(hand, outMat) {
    const el = hand === "left" ? this.lcEl : this.rcEl;
    if (!el?.object3D) return false;
    el.object3D.updateMatrixWorld(true);
    outMat.copy(el.object3D.matrixWorld);
    return true;
  }

  _raycastPanel(hand) {
    if (!this.panelRig.group.visible) return null;
    if (!this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) return null;
    this.raycaster.set(this._tmpOrigin, this._tmpDir);
    const hits = this.raycaster.intersectObjects(this.panelRig.getMeshes(), false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    const panel = hit.object.userData.avPanel;
    const widgetHit = hit.uv ? panel.hitTestUv(hit.uv) : null;
    return {
      point: hit.point.clone(),
      distance: hit.distance,
      panel,
      widget: widgetHit?.widget || null,
      px: widgetHit?.px ?? 0,
    };
  }

  _raycastAnatomy(hand, maxDistance = Infinity) {
    if (!this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) return null;
    this.raycaster.set(this._tmpOrigin, this._tmpDir);
    return this.anatomyScene.pickWithRay(this.raycaster, { maxDistance });
  }

  /**
   * Depth-compared raycast: checks both spatial panels and anatomy and returns
   * whichever surface is physically closer to the controller. A panel positioned
   * behind the body can never steal clicks aimed at foreground anatomy.
   */
  _raycastClosest(hand, { allowCache = false, nowMs = 0 } = {}) {
    if (!this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) return null;
    const panelHit = this._raycastPanel(hand);
    const maxAnatDist = panelHit ? panelHit.distance : Infinity;

    let anatHit = null;
    if (allowCache) {
      const cache = this._rayCache[hand];
      const movedPos = cache.lastOrigin.distanceToSquared(this._tmpOrigin) > 6.25e-6; // ~2.5 mm tremor deadzone
      const movedAng = cache.lastDir.dot(this._tmpDir) < 0.99985; // ~1.0 deg tremor deadzone
      const moved = movedPos || movedAng;
      if (moved && !this._anatRayBudgetUsed) {
        this.activeHand = hand;
      }
      const isPrimary = hand === this.activeHand;
      const versionChanged = cache.pickerVersion !== this.anatomyScene.picker.version;
      const elapsed = nowMs - cache.lastTime;
      const minInterval = isPrimary ? (moved ? 40 : 120) : 140;
      // Strict 1-hand-per-frame CPU anatomy raycast budget to prevent stereo frame drops on Quest 3.
      const shouldRefresh =
        !this._anatRayBudgetUsed && (versionChanged || elapsed >= minInterval);

      if (shouldRefresh) {
        this._anatRayBudgetUsed = true;
        this.raycaster.set(this._tmpOrigin, this._tmpDir);
        anatHit = this.anatomyScene.pickWithRay(this.raycaster, { maxDistance: maxAnatDist });
        cache.lastTime = nowMs;
        cache.lastOrigin.copy(this._tmpOrigin);
        cache.lastDir.copy(this._tmpDir);
        cache.pickerVersion = this.anatomyScene.picker.version;
        cache.anatHit = anatHit;
      } else {
        anatHit = cache.anatHit && cache.anatHit.distance <= maxAnatDist ? cache.anatHit : null;
      }
    } else {
      this.raycaster.set(this._tmpOrigin, this._tmpDir);
      anatHit = this.anatomyScene.pickWithRay(this.raycaster, { maxDistance: maxAnatDist });
    }

    if (anatHit && (!panelHit || anatHit.distance < panelHit.distance)) {
      return { kind: "anatomy", hit: anatHit };
    }
    if (panelHit) {
      return { kind: "panel", hit: panelHit };
    }
    return null;
  }

  _cancelSwipeCut() {
    this.swipeCut = null;
    if (this.cutLine) this.cutLine.visible = false;
    if (this.cutRibbon) this.cutRibbon.visible = false;
  }

  _projectRayToBodyPlane(origin, dir, outPoint) {
    this.anatomyScene.rootGroup.updateMatrixWorld(true);
    this._tmpBodyCenter.set(0, 0.86, 0).applyMatrix4(this.anatomyScene.rootGroup.matrixWorld);
    const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
    camObj.getWorldPosition(this._tmpHeadPos);
    const viewN = this._tmpCutVecA.copy(this._tmpHeadPos).sub(this._tmpBodyCenter);
    if (viewN.lengthSq() < 1e-4) viewN.set(0, 0, 1);
    else viewN.normalize();
    const denom = dir.dot(viewN);
    let t;
    if (Math.abs(denom) > 0.08) {
      t = this._tmpCutVecB.copy(this._tmpBodyCenter).sub(origin).dot(viewN) / denom;
    } else {
      t = origin.distanceTo(this._tmpBodyCenter);
    }
    t = Math.max(0.35, Math.min(4.5, t));
    outPoint.copy(origin).addScaledVector(dir, t);
    return this._tmpBodyCenter;
  }

  startFloorTouchCalibration() {
    if (!this.inVr) return;
    this._calibratingFloor = true;
    this.showToast("Touch real floor with controller & pull Trigger");
  }

  _onTriggerDown(hand) {
    if (!this.inVr) return;
    this.activeHand = hand;
    if (hand === "left") {
      this.leftTrigger = true;
      this._leftChordUsed = false;
    } else {
      this.rightTrigger = true;
      this._rightChordUsed = false;
    }

    // 1-shot MR physical floor touch calibration: sample controller contact height
    if (this._calibratingFloor) {
      this._calibratingFloor = false;
      this.pendingPick = null;
      this._cancelSwipeCut();
      const handPos = hand === "left" ? this._tmpHandL : this._tmpHandR;
      if (this._getHandPos(hand, handPos)) {
        // Subtract ~3.2 cm for Touch Plus grip bottom contact point below tracked controller origin
        const calibratedY = handPos.y - 0.032;
        const applied = this.anatomyScene.setFloorYOffset(calibratedY, { reposition: true });
        this.placeBodyOnFloor({ distanceM: 1.5, scale: this.anatomyScene.getWorldScale() });
        this.panelRig?.markDirty();
        this.showToast(`Floor calibrated (${(applied * 100).toFixed(0)} cm)`);
      } else {
        this.showToast("Floor calibration cancelled");
      }
      return;
    }

    const closest = this._raycastClosest(hand, { allowCache: false });
    if (closest?.kind === "panel") {
      this.pendingPick = null;
      if (hand === "right") this._cancelSwipeCut();
      const panelHit = closest.hit;
      const w = panelHit.widget;
      if (w?.type === "drag_handle") {
        const offsetWorld = panelHit.panel.mesh.position.clone().sub(panelHit.point);
        this.draggingPanel = {
          hand,
          panel: panelHit.panel,
          dist: panelHit.distance,
          offsetWorld,
        };
        panelHit.panel.isGrabbed = true;
        panelHit.panel.dirty = true;
      } else if (w?.type === "slider") {
        this.draggingSlider = { hand, widget: w, panel: panelHit.panel };
        const norm = Math.max(0, Math.min(1, (panelHit.px - w.x) / w.w));
        w.onChange?.(norm);
      } else if (w?.type === "button") {
        w.onClick?.();
      }
      return;
    }

    // Both triggers held in open space (neither hand aiming at a panel) -> 2-hand explosion sculpting!
    // Cancel any pending single-hand pick, peel stroke, or right-hand sword cut cleanly.
    if (this.leftTrigger && this.rightTrigger && !this.draggingPanel && !this.draggingSlider) {
      this.pendingPick = null;
      if (this.peelStroke) {
        this.peelStroke = null;
        this.anatomyScene.endPeelStroke?.();
      }
      this._cancelSwipeCut();
      if (this._getHandPos("left", this._tmpHandL) && this._getHandPos("right", this._tmpHandR)) {
        this.twoTrigExplode = {
          startDist: this._tmpHandL.distanceTo(this._tmpHandR),
          startFactor: this.anatomyScene.state.explodeFactor,
        };
        this.showToast("2-Hand Explode");
        return;
      }
    }

    const hasRay = this._getHandRay(hand, this._tmpOrigin, this._tmpDir);

    // In active Peel mode, single-trigger on anatomy runs Click-Window/Single or
    // layer-locked Drag-Peel (never sword-swipe Split-Body cut).
    if (
      this.anatomyScene.state.peelingMode &&
      !this.anatomyScene.state.examMode &&
      closest?.kind === "anatomy" &&
      hasRay
    ) {
      this._cancelSwipeCut();
      this.pendingPick = null;
      const immediateBrush = this.anatomyScene.state.peelMode === "brush";
      this.anatomyScene.beginPeelStroke?.();
      this.peelStroke = {
        hand,
        initialId: closest.hit.structureId,
        initialPoint: closest.hit.point?.clone?.() || null,
        startDir: this._tmpDir.clone(),
        dragging: immediateBrush,
        lastMs: performance.now(),
      };
      if (immediateBrush) {
        this.anatomyScene.stepPeelStroke?.(closest.hit.structureId);
      }
      return;
    }

    // Right Trigger in open space: arm sword-swipe Split-Body cut (activates only if dragged >= 12 cm).
    if (hand === "right" && hasRay && !this.anatomyScene.state.examMode) {
      const startPoint = new this.THREE.Vector3();
      this._projectRayToBodyPlane(this._tmpOrigin, this._tmpDir, startPoint);
      this.swipeCut = {
        hand: "right",
        startPoint,
        startDir: this._tmpDir.clone(),
        curPoint: startPoint.clone(),
        curDir: this._tmpDir.clone(),
        active: false,
      };
    }

    // Defer single-hand anatomy selection to triggerup so 2-hand Explode & sword cut cancel cleanly.
    if (closest?.kind === "anatomy" && hasRay) {
      this.pendingPick = {
        hand,
        structureId: closest.hit.structureId,
        startDir: this._tmpDir.clone(),
      };
    } else {
      this.pendingPick = null;
    }
  }

  _onTriggerUp(hand) {
    const chordUsed = hand === "right" ? this._rightChordUsed : this._leftChordUsed;
    if (hand === "left") {
      this.leftTrigger = false;
      this._leftChordUsed = false;
    } else {
      this.rightTrigger = false;
      this._rightChordUsed = false;
    }

    const wasTwoHandExplode = this._finishDissectionGesture(hand);
    if (this.draggingPanel?.hand === hand) {
      this.draggingPanel.panel.isGrabbed = false;
      this.draggingPanel.panel.dirty = true;
      this.draggingPanel = null;
    }

    // Commit right-hand sword-swipe Split-Body cut if active
    if (hand === "right" && this.swipeCut) {
      const sc = this.swipeCut;
      this._cancelSwipeCut();
      if (sc.active && !chordUsed && !wasTwoHandExplode) {
        this.pendingPick = null;
        this.anatomyScene.rootGroup.updateMatrixWorld(true);
        this._tmpBodyCenter.set(0, 0.86, 0).applyMatrix4(this.anatomyScene.rootGroup.matrixWorld);
        const rayMid = this._tmpCutVecA.copy(sc.startDir).add(sc.curDir);
        if (rayMid.lengthSq() < 1e-4) rayMid.copy(sc.curDir);
        else rayMid.normalize();
        const scale = this.anatomyScene.getWorldScale();
        const cut = computeSwipeCutPlane(
          [sc.startPoint.x, sc.startPoint.y, sc.startPoint.z],
          [sc.curPoint.x, sc.curPoint.y, sc.curPoint.z],
          [rayMid.x, rayMid.y, rayMid.z],
          [this._tmpBodyCenter.x, this._tmpBodyCenter.y, this._tmpBodyCenter.z],
          scale
        );
        if (cut) {
          this.actions.onApplySplitCut?.(cut.normal, cut.point);
          this.showToast("Body Split · R-Trig+B to rejoin");
        } else if (sc.curPoint.distanceTo(sc.startPoint) > 0.25 * Math.max(0.5, scale)) {
          this.showToast("Swipe across the body to split");
        }
        return;
      }
    }

    // Commit active VR Peel stroke or single-click Window/Single peel as one Undo step.
    if (this.peelStroke?.hand === hand) {
      const ps = this.peelStroke;
      this.peelStroke = null;
      if (chordUsed || wasTwoHandExplode) {
        this.anatomyScene.endPeelStroke?.();
      } else if (ps.dragging) {
        const count = this.anatomyScene.endPeelStroke?.() || 0;
        if (count > 0) this.actions.onPeelBatch?.(count, "brush");
      } else {
        this.anatomyScene._activePeelStroke = null;
        this.actions.onPeelAtHit?.(ps.initialId, ps.initialPoint);
      }
      return;
    }

    // Commit deferred anatomy pick only if single-hand release stayed within 4° angular tolerance.
    if (this.pendingPick?.hand === hand) {
      const pending = this.pendingPick;
      this.pendingPick = null;
      if (!chordUsed && !wasTwoHandExplode && this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) {
        const cos4Deg = Math.cos((4 * Math.PI) / 180);
        if (this._tmpDir.dot(pending.startDir) >= cos4Deg) {
          this.anatomyScene._lastPickRay = {
            origin: this._tmpOrigin.clone(),
            direction: this._tmpDir.clone(),
          };
          const confirm = this._raycastClosest(hand, { allowCache: false });
          const targetId =
            confirm?.kind === "anatomy" ? confirm.hit.structureId : pending.structureId;
          if (this.anatomyScene.state.peelingMode && !this.anatomyScene.state.examMode) {
            this.actions.onPeelAtHit?.(
              targetId,
              confirm?.kind === "anatomy" ? confirm.hit.point?.clone?.() || null : null
            );
          } else {
            this.actions.onSelectStructure?.(targetId);
          }
        }
      }
    }
  }

  _onGripDown(hand) {
    if (!this.inVr) return;
    if (hand === "left") this.leftGrip = true;
    else this.rightGrip = true;

    // Right Grip alone: direct 6-DoF single-organ grab when aimed at an unlocked structure
    // (either within 1.25 m natural reach or whenever Organ Grab mode is active).
    if (
      hand === "right" &&
      !this.leftGrip &&
      !this.anatomyScene.state.examMode &&
      this._getHandWorldMatrix("right", this._tmpHandMat)
    ) {
      const closest = this._raycastClosest("right", { allowCache: false });
      const canGrab =
        closest?.kind === "anatomy" &&
        (this.anatomyScene.state.organGrabMode || closest.hit.distance <= 1.25) &&
        !this.anatomyScene.state.lockedIds.has(closest.hit.structureId);
      if (canGrab) {
        const structureId = closest.hit.structureId;
        const existing = this.anatomyScene.detachedTransforms.get(structureId);
        const prevEntry = existing
          ? { matrix: existing.matrix.clone(), space: existing.space }
          : null;
        this.anatomyScene.getStructureWorldMatrix(structureId, this._tmpPartMat);
        this._tmpInvHandMat.copy(this._tmpHandMat).invert();
        const handToPart = new this.THREE.Matrix4().multiplyMatrices(
          this._tmpInvHandMat,
          this._tmpPartMat
        );
        this.organGrab = {
          hand: "right",
          structureId,
          handToPart,
          prevEntry,
        };
        this.showToast("Organ Grab · Release to place");
        return;
      }
    }

    if (this.leftGrip && this.rightGrip && !this.organGrab) {
      // Transition to continuous 2-hand scaling
      this.oneHandGrab = null;
      if (this._getHandPos("left", this._tmpHandL) && this._getHandPos("right", this._tmpHandR)) {
        this._tmpMid.addVectors(this._tmpHandL, this._tmpHandR).multiplyScalar(0.5);
        this.twoGripScale = {
          startDist: this._tmpHandL.distanceTo(this._tmpHandR),
          startScale: this.anatomyScene.getWorldScale(),
          pivotWorld: this._tmpMid.clone(),
          startRootPos: this.anatomyScene.rootGroup.position.clone(),
        };
      }
      return;
    }

    if (hand === "left" && !this.organGrab && this._getHandPos("left", this._tmpHandL)) {
      this.oneHandGrab = {
        hand: "left",
        startHandPos: this._tmpHandL.clone(),
        startRootPos: this.anatomyScene.rootGroup.position.clone(),
      };
    }
  }

  _onGripUp(hand) {
    if (hand === "left") this.leftGrip = false;
    else this.rightGrip = false;

    if (this.organGrab?.hand === hand) {
      const { structureId, prevEntry } = this.organGrab;
      this.organGrab = null;
      this.anatomyScene.commitDetachedOrganHistory(structureId, prevEntry);
      this.panelRig.markDirty("ctrl");
      this.panelRig.markDirty("info");
    }

    const wasBodyManip = Boolean(this.twoGripScale || this.oneHandGrab);
    if (!this.leftGrip || !this.rightGrip) {
      this.twoGripScale = null;
    }
    if (!this.leftGrip) {
      this.oneHandGrab = null;
    }
    if (wasBodyManip && !this.twoGripScale && !this.oneHandGrab) {
      this.anatomyScene.snapToFloorIfNear?.();
    }
  }

  update(dtSec, activeHands = null) {
    if (!this.inVr) return;

    // Guard against A-Frame laser-controls re-enabling its built-in line after async model load.
    if (this.lcEl?.components?.raycaster?.data?.showLine || this.lcEl?.getObject3D?.("line")?.visible) {
      this._suppressBuiltinLine(this.lcEl);
    }
    if (this.rcEl?.components?.raycaster?.data?.showLine || this.rcEl?.getObject3D?.("line")?.visible) {
      this._suppressBuiltinLine(this.rcEl);
    }

    if (this.toastSprite.visible && performance.now() > this._toastUntil) {
      this.toastSprite.visible = false;
    }

    // Upon entering Mixed Reality (immersive-ar), automatically ground the 1:1 model on the
    // physical floor (y = 0) 1.5 m directly in front of the user's real head gaze once valid.
    if (this._pendingMrFloorPlace) {
      const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
      this.rigEl.object3D.updateMatrixWorld(true);
      camObj.getWorldPosition(this._tmpHeadPos);
      const roomReady =
        !this.mrOcclusion?.capabilities?.hasMeshDetection && !this.mrOcclusion?.capabilities?.hasPlaneDetection
          ? true
          : this.mrOcclusion.hasRoomGeometry() || performance.now() > this._mrPlaceDeadlineMs;
      if (this._tmpHeadPos.y > 0.35 && roomReady) {
        this._pendingMrFloorPlace = false;
        this.placeBodyOnFloor({ distanceM: 1.5, scale: 1.0 });
        this.recenterPanels();
      }
    }

    // 1. Locomotion (Left Stick), Smooth Model Orbit & Elevator (Right Stick)
    this.camEl.object3D.getWorldQuaternion(this._tmpQuat);
    this._tmpHeadEuler.setFromQuaternion(this._tmpQuat, "YXZ");
    const testing = this.panelRig.model.isBenchmarkRunning?.();
    if (this.locomotionEnabled && !testing) {
      const [dx, dz] = computeLocomotionDelta(
        this.leftStick.x,
        this.leftStick.y,
        this._tmpHeadEuler.y,
        dtSec
      );
      if (dx !== 0 || dz !== 0) {
        this.rigEl.object3D.position.x += dx;
        this.rigEl.object3D.position.z += dz;
      }

      const orbitRad = computeOrbitYawDelta(this.rightStick.x, dtSec);
      if (orbitRad !== 0) {
        if (this.anatomyScene.state.passthroughActive) {
          // In Mixed Reality, spin the body in place around its canonical central vertical axis
          // (`#anatomy-root` local origin = skeletal spine/pelvis midpoint) so it stays planted
          // on the user's real floor rather than orbiting the whole room coordinate frame.
          const p = this.anatomyScene.rootGroup.position;
          const nextYaw = (this.anatomyScene.rootGroup.rotation.y || 0) - orbitRad;
          this.anatomyScene.setWorldPose([p.x, p.y, p.z], this.anatomyScene.getWorldScale(), {
            yaw: nextYaw,
            floorClamp: true,
          });
        } else {
          // In VR, orbit viewer & cockpit panels smoothly around the body's canonical central vertical axis.
          this.anatomyScene.rootGroup.updateMatrixWorld(true);
          this._tmpBodyCenter.set(0, 0.88, 0).applyMatrix4(this.anatomyScene.rootGroup.matrixWorld);
          const bx = this._tmpBodyCenter.x;
          const bz = this._tmpBodyCenter.z;

          const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
          this.rigEl.object3D.updateMatrixWorld(true);
          camObj.getWorldPosition(this._tmpHeadBefore);

          const vx = this._tmpHeadBefore.x - bx;
          const vz = this._tmpHeadBefore.z - bz;
          const cosA = Math.cos(orbitRad);
          const sinA = Math.sin(orbitRad);
          const targetHeadX = bx + vx * cosA + vz * sinA;
          const targetHeadZ = bz - vx * sinA + vz * cosA;

          this.rigEl.object3D.rotation.y += orbitRad;
          this.rigEl.object3D.updateMatrixWorld(true);
          camObj.getWorldPosition(this._tmpHeadAfter);
          this.rigEl.object3D.position.x += targetHeadX - this._tmpHeadAfter.x;
          this.rigEl.object3D.position.z += targetHeadZ - this._tmpHeadAfter.z;
          this.rigEl.object3D.updateMatrixWorld(true);

          if (this.panelRig?.panels) {
            this._tmpOrbitQuat.setFromAxisAngle(this._tmpUpVec, orbitRad);
            for (const panel of Object.values(this.panelRig.panels)) {
              const pm = panel.mesh;
              const px = pm.position.x - bx;
              const pz = pm.position.z - bz;
              pm.position.x = bx + px * cosA + pz * sinA;
              pm.position.z = bz - px * sinA + pz * cosA;
              pm.quaternion.premultiply(this._tmpOrbitQuat);
            }
          }
        }
      }

      const dy = computeElevatorDelta(this.rightStick.y, dtSec);
      if (this.anatomyScene.state.passthroughActive) {
        // In Mixed Reality, keep rig Y locked at 0 so virtual floor stays calibrated 1:1 with real floor.
        this.rigEl.object3D.position.y = 0;
      } else if (dy !== 0) {
        this.rigEl.object3D.position.y = Math.max(
          -0.4,
          Math.min(2.2, this.rigEl.object3D.position.y + dy)
        );
      }
    }

    // Keep VR viewer inside room floor/ceiling/walls for enclosed environments ("theatrum", "lab").
    const bounds = !testing && this.anatomyScene.getCameraBounds?.();
    if (bounds) {
      const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
      this.rigEl.object3D.updateMatrixWorld(true);
      camObj.getWorldPosition(this._tmpHeadPos);
      const clamped = clampPointToBounds(
        [this._tmpHeadPos.x, this._tmpHeadPos.y, this._tmpHeadPos.z],
        bounds
      );
      const ox = clamped[0] - this._tmpHeadPos.x;
      const oy = clamped[1] - this._tmpHeadPos.y;
      const oz = clamped[2] - this._tmpHeadPos.z;
      if (ox !== 0 || oy !== 0 || oz !== 0) {
        this.rigEl.object3D.position.x += ox;
        this.rigEl.object3D.position.y += oy;
        this.rigEl.object3D.position.z += oz;
        this.rigEl.object3D.updateMatrixWorld(true);
      }
    }

    // 2. Direct single-organ grab, 1-hand body grab, 2-hand scaling, 2-hand explosion sculpting
    if (this.organGrab && this._getHandWorldMatrix(this.organGrab.hand, this._tmpHandMat)) {
      const both=this.leftGrip && this.rightGrip && this._getHandPos("left",this._tmpHandL) && this._getHandPos("right",this._tmpHandR);
      this.anatomyScene.scaleGrab(this.organGrab,both ? this._tmpHandL.distanceTo(this._tmpHandR) : 0);
      this._tmpPartMat.multiplyMatrices(this._tmpHandMat, this.organGrab.handToPart);
      this.anatomyScene.setDetachedOrganMatrix(this.organGrab.structureId, this._tmpPartMat, {
        space: "world",
      });
    }

    if (this.oneHandGrab && this._getHandPos("left", this._tmpHandL)) {
      const delta = this._tmpHandL.clone().sub(this.oneHandGrab.startHandPos);
      this.anatomyScene.setWorldPose(delta.add(this.oneHandGrab.startRootPos).toArray(),this.anatomyScene.getWorldScale());
    }

    if (
      this.twoGripScale &&
      this._getHandPos("left", this._tmpHandL) &&
      this._getHandPos("right", this._tmpHandR)
    ) {
      const curDist = this._tmpHandL.distanceTo(this._tmpHandR);
      const nextScale = computeTwoHandScale(
        this.twoGripScale.startScale,
        this.twoGripScale.startDist,
        curDist
      );
      const ratio = nextScale / this.twoGripScale.startScale;
      const pivot = this.twoGripScale.pivotWorld;
      const nextPos = this.twoGripScale.startRootPos
        .clone()
        .sub(pivot)
        .multiplyScalar(ratio)
        .add(pivot);
      this.anatomyScene.setWorldPose([nextPos.x, nextPos.y, nextPos.z], nextScale);
      this.panelRig.markDirty("info");
    }

    if (
      this.twoTrigExplode &&
      this._getHandPos("left", this._tmpHandL) &&
      this._getHandPos("right", this._tmpHandR)
    ) {
      const curDist = this._tmpHandL.distanceTo(this._tmpHandR);
      const nextFactor = computeTwoHandExplode(
        this.twoTrigExplode.startFactor,
        this.twoTrigExplode.startDist,
        curDist
      );
      this.actions.onSetExplodeFactor?.(nextFactor);
    }

    // 3. Active panel drag or slider drag
    if (this.draggingPanel && this._getHandRay(this.draggingPanel.hand, this._tmpOrigin, this._tmpDir)) {
      const targetPos = this._tmpOrigin
        .clone()
        .addScaledVector(this._tmpDir, this.draggingPanel.dist)
        .add(this.draggingPanel.offsetWorld);
      this.draggingPanel.panel.mesh.position.copy(targetPos);
      this.camEl.object3D.getWorldPosition(this._tmpHeadPos);
      const q = computeObserverFacingLocalQuat(
        this.THREE,
        targetPos,
        this._tmpHeadPos,
        this.panelRig.group.quaternion
      );
      this.draggingPanel.panel.mesh.quaternion.copy(q);
    }

    if (this.draggingSlider) {
      const hit = this._raycastPanel(this.draggingSlider.hand);
      if (hit && hit.panel === this.draggingSlider.panel) {
        const w = this.draggingSlider.widget;
        const norm = Math.max(0, Math.min(1, (hit.px - w.x) / w.w));
        w.onChange?.(norm);
      }
    }

    // 3a. Active VR Touch Plus Drag-Peel (throttled to 25 Hz / 40 ms to protect 72 Hz pacing)
    if (
      this.peelStroke &&
      !this.twoTrigExplode &&
      !this._rightChordUsed &&
      !this._leftChordUsed &&
      this._getHandRay(this.peelStroke.hand, this._tmpOrigin, this._tmpDir)
    ) {
      const ps = this.peelStroke;
      const cos25Deg = Math.cos((2.5 * Math.PI) / 180);
      if (!ps.dragging && this._tmpDir.dot(ps.startDir) < cos25Deg) {
        ps.dragging = true;
        this.anatomyScene.stepPeelStroke?.(ps.initialId);
      }
      if (ps.dragging) {
        const now = performance.now();
        if (now - ps.lastMs >= 40) {
          ps.lastMs = now;
          const hit = this._raycastAnatomy(ps.hand);
          if (hit) this.anatomyScene.stepPeelStroke?.(hit.structureId);
        }
      }
    }

    // 3b. Right-Trigger sword-swipe Split-Body live preview line & plane ribbon
    if (
      this.swipeCut &&
      this.rightTrigger &&
      !this.twoTrigExplode &&
      !this._rightChordUsed &&
      this._getHandRay("right", this._tmpOrigin, this._tmpDir)
    ) {
      const sc = this.swipeCut;
      this._projectRayToBodyPlane(this._tmpOrigin, this._tmpDir, sc.curPoint);
      sc.curDir.copy(this._tmpDir);
      const swipeVec = this._tmpCutVecA.copy(sc.curPoint).sub(sc.startPoint);
      const swipeLen = swipeVec.length();
      const scale = Math.max(0.5, this.anatomyScene.getWorldScale());
      if (swipeLen >= 0.12 * scale) {
        sc.active = true;
        this.pendingPick = null;

        const lp = this._cutLinePositions;
        lp[0] = sc.startPoint.x;
        lp[1] = sc.startPoint.y;
        lp[2] = sc.startPoint.z;
        lp[3] = sc.curPoint.x;
        lp[4] = sc.curPoint.y;
        lp[5] = sc.curPoint.z;
        this.cutLine.geometry.attributes.position.needsUpdate = true;
        this.cutLine.visible = true;

        // Orient translucent cut plane ribbon along (swipeAxis, rayDepthAxis, cutNormal)
        const xAxis = swipeVec.clone().divideScalar(swipeLen);
        const rayMid = this._tmpCutVecB.copy(sc.startDir).add(sc.curDir);
        if (rayMid.lengthSq() < 1e-4) rayMid.copy(sc.curDir);
        else rayMid.normalize();
        const zAxis = this._tmpCutVecC.crossVectors(xAxis, rayMid);
        if (zAxis.lengthSq() > 1e-4) {
          zAxis.normalize();
          const yAxis = this._tmpCutVecB.crossVectors(zAxis, xAxis).normalize();
          this._tmpCutMat.makeBasis(xAxis, yAxis, zAxis);
          this.cutRibbon.position.copy(sc.startPoint).add(sc.curPoint).multiplyScalar(0.5);
          this.cutRibbon.quaternion.setFromRotationMatrix(this._tmpCutMat);
          this.cutRibbon.scale.set(swipeLen, Math.max(0.35, 0.55 * scale), 1);
          this.cutRibbon.visible = true;
        }
      }
    } else if (this.cutLine?.visible || this.cutRibbon?.visible) {
      this.cutLine.visible = false;
      this.cutRibbon.visible = false;
    }

    // 3c. Freehand oblique clipping plane bound to left Touch Plus controller pose
    // (yields automatically when WebXR Hand Tracking owns the left hand)
    if (
      !testing &&
      this.anatomyScene.state.clipAxis === "freehand" &&
      !this.anatomyScene.state.clipFrozen &&
      !activeHands?.left &&
      this.lcEl?.object3D
    ) {
      this.lcEl.object3D.getWorldPosition(this._tmpHandL);
      this.lcEl.object3D.getWorldQuaternion(this._tmpQuat);
      this.anatomyScene.updateFreehandClipPose(this._tmpHandL, this._tmpQuat);
    }

    // 4. Update both laser beams with depth-compared termination & smart throttling
    const showBeams = this.uiVisibility !== "clean";
    const nowMs = performance.now();
    // Skip expensive CPU anatomy raycasts while actively animating/scrubbing Explode or slicing.
    const skipAnatRaycast = Boolean(
      this.twoTrigExplode ||
        this.draggingSlider ||
        this.swipeCut?.active ||
        this.anatomyScene._dissectionAnim
    );
    this._anatRayBudgetUsed = skipAnatRaycast;
    let hoverWidgetId = null;
    // Test activeHand first so it gets priority for the per-frame CPU anatomy raycast budget.
    const handOrder = this.activeHand === "left" ? ["left", "right"] : ["right", "left"];
    const leftFreehandLive =
      this.anatomyScene.state.clipAxis === "freehand" &&
      !this.anatomyScene.state.clipFrozen &&
      !activeHands?.left;
    for (const hand of handOrder) {
      const beam = this.beams[hand];
      if (!showBeams || activeHands?.[hand] || !this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) {
        beam.line.visible = false;
        beam.reticle.visible = false;
        continue;
      }
      if (hand === "left" && leftFreehandLive) {
        beam.line.visible = false;
        beam.reticle.visible = false;
        this._lastHoverHit.left = null;
        continue;
      }

      const closest = this._raycastClosest(hand, { allowCache: true, nowMs });
      let endPoint;
      let hitActive = false;

      if (closest?.kind === "panel") {
        endPoint = closest.hit.point.clone().addScaledVector(this._tmpDir, -0.003);
        hitActive = true;
        if (closest.hit.widget) hoverWidgetId = closest.hit.widget.id;
        this._lastHoverHit[hand] = null;
      } else if (closest?.kind === "anatomy") {
        endPoint = closest.hit.point.clone().addScaledVector(this._tmpDir, -0.003);
        hitActive = true;
        this._lastHoverHit[hand] = closest.hit.structureId;
      } else {
        endPoint = this._tmpOrigin.clone().addScaledVector(this._tmpDir, DEFAULT_RAY_LEN);
        this._lastHoverHit[hand] = null;
      }

      beam.positions[0] = this._tmpOrigin.x;
      beam.positions[1] = this._tmpOrigin.y;
      beam.positions[2] = this._tmpOrigin.z;
      beam.positions[3] = endPoint.x;
      beam.positions[4] = endPoint.y;
      beam.positions[5] = endPoint.z;
      beam.line.geometry.attributes.position.needsUpdate = true;
      beam.line.visible = true;

      beam.reticle.position.copy(endPoint);
      beam.reticle.visible = hitActive;
    }

    this.panelRig.setHoverWidget(hoverWidgetId);
    this.panelRig.redrawIfDirty();
  }
}
