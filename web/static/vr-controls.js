// Meta Quest 3 Touch Plus WebXR controller integration for Anatomia Virtualis.
// Supports:
// - Dual world-space interaction rays with exact termination at panel or anatomy hits
// - Panel button clicks, A-Z keyboard typing, draggable Explode slider, and panel header grab
// - Left Stick smooth locomotion; Right Stick ±30° snap-turn + vertical elevator
// - Left Grip 1-hand grab & reposition; Both Grips continuous 2-hand scaling
// - Both Triggers (open space) continuous 2-hand radial explosion sculpting
// - A (recenter panels), B (toggle/reset explode), X (visual mode cycle), Y (UI visibility cycle)

import {
  computeElevatorDelta,
  computeLocomotionDelta,
  computeSnapTurn,
  computeTwoHandExplode,
  computeTwoHandScale,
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
    this.activeHand = "right";
    this.locomotionEnabled = true;

    this.raycaster = new THREE.Raycaster();
    this._tmpOrigin = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpHandMat = new THREE.Matrix4();
    this._tmpInvHandMat = new THREE.Matrix4();
    this._tmpPartMat = new THREE.Matrix4();
    this._tmpHeadPos = new THREE.Vector3();
    this._tmpHeadBefore = new THREE.Vector3();
    this._tmpHeadAfter = new THREE.Vector3();
    this._tmpHeadEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._tmpHandL = new THREE.Vector3();
    this._tmpHandR = new THREE.Vector3();
    this._tmpMid = new THREE.Vector3();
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
          this.recenterPanels();
          this.showToast("Panels recentered (A)");
        });
        el.addEventListener("bbuttondown", () => {
          this.actions.onToggleExplode?.();
          const pct = Math.round(this.anatomyScene.state.explodeFactor * 100);
          this.showToast(`Explode: ${pct}% (B)`);
        });
      } else {
        el.addEventListener("xbuttondown", () => {
          const mode = this.actions.onCycleVisualMode?.();
          this.showToast(`Visual: ${mode} (X)`);
        });
        el.addEventListener("ybuttondown", () => {
          this.uiVisibility = cycleUiVisibility(this.uiVisibility);
          this._applyUiVisibility();
          this.showToast(`UI: ${this.uiVisibility.toUpperCase()} (Y)`);
        });
      }
    };

    bindHand(this.lcEl, "left");
    bindHand(this.rcEl, "right");
  }

  onEnterVr() {
    this.inVr = true;
    this.uiVisibility = "panels";

    // Reset rig and camera group to identity: WebXR local-floor supplies real eye height directly.
    this.rigEl.object3D.position.set(0, 0, 0);
    this.rigEl.object3D.rotation.set(0, 0, 0);
    this.camEl.object3D.position.set(0, 0, 0);
    this.camEl.object3D.quaternion.identity();
    this.anatomyScene.setWorldPose([0, 0, -1.55], 1.0);
    this.anatomyScene.setTheatrumCenter(0, 0, -1.55);

    this._applyUiVisibility();
    // Recenter panels after first XR camera pose settles
    setTimeout(() => this.recenterPanels(), 120);
    this.showToast("VR Ready · 1:1 Scale");
  }

  onExitVr() {
    this.inVr = false;
    this.draggingSlider = null;
    this.draggingPanel = null;
    this.oneHandGrab = null;
    this.organGrab = null;
    this.twoGripScale = null;
    this.twoTrigExplode = null;
    this.pendingPick = null;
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
    this.anatomyScene.setWorldPose([0, 0, 0], 1.0);
    this.anatomyScene.setTheatrumCenter(0, 0, 0);
    this.anatomyScene._applyDesktopCamera();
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

  _getHandRay(hand, outOrigin, outDir) {
    const el = hand === "left" ? this.lcEl : this.rcEl;
    if (!el?.object3D) return false;
    el.object3D.getWorldPosition(outOrigin);
    el.object3D.getWorldQuaternion(this._tmpQuat);
    outDir.set(0, 0, -1).applyQuaternion(this._tmpQuat).normalize();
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
      const movedPos = cache.lastOrigin.distanceToSquared(this._tmpOrigin) > 1e-6;
      const movedAng = cache.lastDir.dot(this._tmpDir) < 0.99996; // ~0.5 deg
      const moved = movedPos || movedAng;
      if (moved) {
        this.activeHand = hand;
      }
      const isPrimary = hand === this.activeHand;
      const versionChanged = cache.pickerVersion !== this.anatomyScene.picker.version;
      cache.frameCount += 1;
      const shouldRefresh =
        versionChanged ||
        (isPrimary ? moved || cache.frameCount % 2 === 0 : nowMs - cache.lastTime >= 66);

      if (shouldRefresh) {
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

  _onTriggerDown(hand) {
    if (!this.inVr) return;
    this.activeHand = hand;
    if (hand === "left") this.leftTrigger = true;
    else this.rightTrigger = true;

    const closest = this._raycastClosest(hand, { allowCache: false });
    if (closest?.kind === "panel") {
      this.pendingPick = null;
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
    // Cancel any pending single-hand pick so starting 2-hand Explode never selects a structure.
    if (this.leftTrigger && this.rightTrigger && !this.draggingPanel && !this.draggingSlider) {
      this.pendingPick = null;
      if (this._getHandPos("left", this._tmpHandL) && this._getHandPos("right", this._tmpHandR)) {
        this.twoTrigExplode = {
          startDist: this._tmpHandL.distanceTo(this._tmpHandR),
          startFactor: this.anatomyScene.state.explodeFactor,
        };
        this.showToast("2-Hand Explode");
        return;
      }
    }

    // Defer single-hand anatomy selection to triggerup so 2-hand Explode can cancel cleanly.
    if (closest?.kind === "anatomy" && this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) {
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
    if (hand === "left") this.leftTrigger = false;
    else this.rightTrigger = false;

    if (this.draggingSlider?.hand === hand) {
      this.draggingSlider = null;
    }
    if (this.draggingPanel?.hand === hand) {
      this.draggingPanel.panel.isGrabbed = false;
      this.draggingPanel.panel.dirty = true;
      this.draggingPanel = null;
    }

    const wasTwoHandExplode = Boolean(this.twoTrigExplode);
    if (!this.leftTrigger || !this.rightTrigger) {
      this.twoTrigExplode = null;
    }

    // Commit deferred anatomy pick only if single-hand release stayed within 4° angular tolerance.
    if (this.pendingPick?.hand === hand) {
      const pending = this.pendingPick;
      this.pendingPick = null;
      if (!wasTwoHandExplode && this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) {
        const cos4Deg = Math.cos((4 * Math.PI) / 180);
        if (this._tmpDir.dot(pending.startDir) >= cos4Deg) {
          const confirm = this._raycastClosest(hand, { allowCache: false });
          const targetId =
            confirm?.kind === "anatomy" ? confirm.hit.structureId : pending.structureId;
          if (this.anatomyScene.state.peelingMode && !this.anatomyScene.state.examMode) {
            this.actions.onPeelStructure?.(targetId);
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

    if (!this.leftGrip || !this.rightGrip) {
      this.twoGripScale = null;
    }
    if (!this.leftGrip) {
      this.oneHandGrab = null;
    }
  }

  update(dtSec, activeHands = null) {
    if (!this.inVr) return;

    if (this.toastSprite.visible && performance.now() > this._toastUntil) {
      this.toastSprite.visible = false;
    }

    // 1. Locomotion (Left Stick), Snap-Turn around head position & Elevator (Right Stick)
    this.camEl.object3D.getWorldQuaternion(this._tmpQuat);
    this._tmpHeadEuler.setFromQuaternion(this._tmpQuat, "YXZ");
    if (this.locomotionEnabled) {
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

      const snap = computeSnapTurn(this.rightStick.x, this.snapLatched, 30);
      this.snapLatched = snap.latched;
      if (snap.deltaRad !== 0) {
        // Preserve head world XZ during snap-turn (pivot around viewer instead of rig origin).
        const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
        camObj.getWorldPosition(this._tmpHeadBefore);
        this.rigEl.object3D.rotation.y += snap.deltaRad;
        this.rigEl.object3D.updateMatrixWorld(true);
        camObj.getWorldPosition(this._tmpHeadAfter);
        this.rigEl.object3D.position.x += this._tmpHeadBefore.x - this._tmpHeadAfter.x;
        this.rigEl.object3D.position.z += this._tmpHeadBefore.z - this._tmpHeadAfter.z;
      }

      const dy = computeElevatorDelta(this.rightStick.y, dtSec);
      if (dy !== 0) {
        this.rigEl.object3D.position.y = Math.max(
          -0.4,
          Math.min(2.2, this.rigEl.object3D.position.y + dy)
        );
      }
    }

    // 2. Direct single-organ grab, 1-hand body grab, 2-hand scaling, 2-hand explosion sculpting
    if (this.organGrab && this._getHandWorldMatrix(this.organGrab.hand, this._tmpHandMat)) {
      this._tmpPartMat.multiplyMatrices(this._tmpHandMat, this.organGrab.handToPart);
      this.anatomyScene.setDetachedOrganMatrix(this.organGrab.structureId, this._tmpPartMat, {
        space: "world",
      });
    }

    if (this.oneHandGrab && this._getHandPos("left", this._tmpHandL)) {
      const delta = this._tmpHandL.clone().sub(this.oneHandGrab.startHandPos);
      this.anatomyScene.rootGroup.position.copy(this.oneHandGrab.startRootPos).add(delta);
      this.anatomyScene.rootGroup.updateMatrixWorld(true);
      this.anatomyScene.refreshAxialClipPlane();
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

    // 3b. Freehand oblique clipping plane bound to left Touch Plus controller pose
    // (yields automatically when WebXR Hand Tracking owns the left hand)
    if (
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
    let hoverWidgetId = null;
    for (const hand of ["left", "right"]) {
      const beam = this.beams[hand];
      if (!showBeams || activeHands?.[hand] || !this._getHandRay(hand, this._tmpOrigin, this._tmpDir)) {
        beam.line.visible = false;
        beam.reticle.visible = false;
        continue;
      }

      const closest = this._raycastClosest(hand, { allowCache: true, nowMs });
      let endPoint;
      let hitActive = false;

      if (closest?.kind === "panel") {
        endPoint = closest.hit.point;
        hitActive = true;
        if (closest.hit.widget) hoverWidgetId = closest.hit.widget.id;
        this._lastHoverHit[hand] = null;
      } else if (closest?.kind === "anatomy") {
        endPoint = closest.hit.point;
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
