// Native WebXR Hand Tracking (`XRHand`) manager for Meta Quest 3.
// Runs seamlessly alongside `VrControllerManager` (auto-switches per hand when
// the user sets down or picks up Touch Plus controllers):
// - Renders both 25-joint articulated hands in just 2 InstancedMesh draw calls
// - One Euro jitter filtering + hysteresis pinch / fist / palm-up detection
// - Direct 6-DoF organ pinch-grab (`handToPart` -> `setDetachedOrganMatrix`)
// - Pinch-tap anatomy select, peeling mode, and VR panel / slider / A-Z clicks
// - 2-hand pinch continuous scaling + repositioning (and 2-hand Explode with middle pinch)
// - Left-palm Freehand Clipping Plane ("scalpel") with closed-fist Freeze toggle
// - Left-wrist 3D Wrist Dock (`Peel`, `Clip`, `Explode`, `Undo`, `Return`, `LA/PL/EN`)
//   with direct right-index fingertip poke interaction

import {
  OneEuroFilter3D,
  PinchDetector,
  XR_HAND_BONES,
  XR_HAND_JOINTS,
  computeHandRay,
  computeOneHandBodyGrabPose,
  computePalmHullTransform,
  computePinchRingState,
  computeTwoHandPinchPose,
  detectFist,
  detectPalmFacingHead,
} from "./hand-logic.js";
import { computeTwoHandExplode } from "./vr-logic.js";
import { computeObserverFacingLocalQuat } from "./vr-panels.js";

const DEFAULT_HAND_RAY_LEN = 3.6;
const DIRECT_ORGAN_GRAB_REACH_M = 0.35;
const QUICK_TAP_MAX_MS = 250;
const POKE_COOLDOWN_MS = 380;
const HAND_OCCLUDER_RENDER_ORDER = -10;

const WRIST_W_M = 0.22;
const WRIST_H_M = 0.135;
const WRIST_PW = 440;
const WRIST_PH = 270;

export class VrHandManager {
  constructor(THREE, sceneEl, rigEl, camEl, anatomyScene, panelRig, actions) {
    this.THREE = THREE;
    this.sceneEl = sceneEl;
    this.rigEl = rigEl;
    this.camEl = camEl;
    this.anatomyScene = anatomyScene;
    this.panelRig = panelRig;
    this.actions = actions;

    this.inVr = false;
    this.uiVisibility = "panels";
    this.handOcclusionEnabled = true; // Depth-only real hand occlusion in MR passthrough
    this.mrOcclusion = null; // Optional MrOcclusionManager coordinator
    this.twoHandPinchMode = "scale"; // "scale" | "explode"
    this.activeHands = { left: false, right: false };
    this._wasAnyHandTracked = false;
    this._boundXrSession = null;

    this.hands = {
      left: this._createHandState("left"),
      right: this._createHandState("right"),
    };

    this.organGrab = null; // { hand, structureId, handToPart, prevEntry }
    this.bodyGrab = null; // { hand, startHandPos, startHandYaw, startRootPos, startRootYaw }
    this.draggingPanel = null; // { hand, panel, dist, offsetWorld }
    this.draggingSlider = null; // { hand, widget, panel }
    this.twoPinchScale = null; // { startLeft, startRight, startScale, startRootPos }
    this.twoPinchExplode = null; // { startDist, startFactor, source: "index"|"middle" }
    this.peelStroke = null; // { hand, initialId, initialPoint, startPinchPos, dragging, lastMs }
    this.pendingTap = { left: null, right: null }; // { structureId, startPinchPos, startHandYaw, startMs, canDirectGrab }

    this._onXrSelectStart = (ev) => this._handleXrSelect(ev, true);
    this._onXrSelectEnd = (ev) => this._handleXrSelect(ev, false);

    this.wristVisible = false;
    this._wristButtons = [];
    this._wristHoverId = null;
    this._lastPokeMs = 0;
    this._wristDirty = true;

    this.raycaster = new THREE.Raycaster();
    this._tmpV1 = new THREE.Vector3();
    this._tmpV2 = new THREE.Vector3();
    this._tmpV3 = new THREE.Vector3();
    this._tmpOrigin = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpHeadPos = new THREE.Vector3();
    this._tmpQ1 = new THREE.Quaternion();
    this._tmpQ2 = new THREE.Quaternion();
    this._tmpM1 = new THREE.Matrix4();
    this._tmpM2 = new THREE.Matrix4();
    this._tmpM3 = new THREE.Matrix4();
    this._tmpScale = new THREE.Vector3();
    this._tmpColor = new THREE.Color();
    this._tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._tmpBasisX = new THREE.Vector3();
    this._tmpBasisY = new THREE.Vector3();
    this._tmpBasisZ = new THREE.Vector3();
    this._upAxis = new THREE.Vector3(0, 1, 0);

    this._initHandMeshes();
    this._initWristDock();
  }

  _createHandState(side) {
    return {
      side,
      tracked: false,
      joints: new Array(XR_HAND_JOINTS.length).fill(null), // world Vector3 or null
      radii: new Float32Array(XR_HAND_JOINTS.length),
      wristQuat: new this.THREE.Quaternion(),
      pinch: new PinchDetector(),
      midPinch: new PinchDetector(0.024, 0.038),
      xrSelectActive: false,
      combinedPinchActive: false,
      pinchPosFilter: new OneEuroFilter3D({ minCutoff: 2.0, beta: 0.06 }),
      rayOriginFilter: new OneEuroFilter3D({ minCutoff: 1.5, beta: 0.04 }),
      rayDirFilter: new OneEuroFilter3D({ minCutoff: 1.5, beta: 0.04 }),
      pinchPos: [0, 0, 0],
      rayOrigin: [0, 0, 0],
      rayDir: [0, 0, -1],
      palmFacing: false,
      fistActive: false,
    };
  }

  _initHandMeshes() {
    const THREE = this.THREE;
    const totalJoints = XR_HAND_JOINTS.length * 2;
    const totalBones = XR_HAND_BONES.length * 2;

    const jointGeo = new THREE.SphereGeometry(1.0, 10, 8);
    const jointMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.12,
      transparent: true,
      opacity: 0.88,
    });
    this.jointMesh = new THREE.InstancedMesh(jointGeo, jointMat, totalJoints);
    this.jointMesh.frustumCulled = false;
    this.jointMesh.visible = false;
    this.jointMesh.renderOrder = 95;

    const boneGeo = new THREE.CylinderGeometry(0.0052, 0.0052, 1.0, 6);
    const boneMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.45,
      metalness: 0.15,
      transparent: true,
      opacity: 0.78,
    });
    this.boneMesh = new THREE.InstancedMesh(boneGeo, boneMat, totalBones);
    this.boneMesh.frustumCulled = false;
    this.boneMesh.visible = false;
    this.boneMesh.renderOrder = 94;

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const baseCol = new THREE.Color(0xcbd5e1);
    for (let i = 0; i < totalJoints; i++) {
      this.jointMesh.setMatrixAt(i, zeroMat);
      this.jointMesh.setColorAt(i, baseCol);
    }
    for (let i = 0; i < totalBones; i++) {
      this.boneMesh.setMatrixAt(i, zeroMat);
    }

    this.sceneEl.object3D.add(this.jointMesh);
    this.sceneEl.object3D.add(this.boneMesh);

    // Depth-only WebXR Hand Occluders for Mixed Reality (`immersive-ar`):
    // Rendered BEFORE anatomy (`renderOrder = -10`) with `colorWrite: false, depthWrite: true`
    // so pixels covered by real hands reject background 3D anatomy and reveal passthrough hands.
    const occluderMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
    });
    this.occluderJointMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1.0, 10, 8),
      occluderMat,
      totalJoints
    );
    this.occluderJointMesh.name = "mr-hand-occluder-joints";
    this.occluderJointMesh.frustumCulled = false;
    this.occluderJointMesh.visible = false;
    this.occluderJointMesh.renderOrder = HAND_OCCLUDER_RENDER_ORDER;

    this.occluderBoneMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1.0, 1.0, 1.0, 8),
      occluderMat,
      totalBones
    );
    this.occluderBoneMesh.name = "mr-hand-occluder-bones";
    this.occluderBoneMesh.frustumCulled = false;
    this.occluderBoneMesh.visible = false;
    this.occluderBoneMesh.renderOrder = HAND_OCCLUDER_RENDER_ORDER;

    this.occluderPalmMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.0, 1.0, 1.0),
      occluderMat,
      2
    );
    this.occluderPalmMesh.name = "mr-hand-occluder-palms";
    this.occluderPalmMesh.frustumCulled = false;
    this.occluderPalmMesh.visible = false;
    this.occluderPalmMesh.renderOrder = HAND_OCCLUDER_RENDER_ORDER;

    for (let i = 0; i < totalJoints; i++) this.occluderJointMesh.setMatrixAt(i, zeroMat);
    for (let i = 0; i < totalBones; i++) this.occluderBoneMesh.setMatrixAt(i, zeroMat);
    for (let i = 0; i < 2; i++) this.occluderPalmMesh.setMatrixAt(i, zeroMat);

    this.sceneEl.object3D.add(this.occluderJointMesh);
    this.sceneEl.object3D.add(this.occluderBoneMesh);
    this.sceneEl.object3D.add(this.occluderPalmMesh);

    const makePinchRing = (hex) => {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.72, 1.0, 20),
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        })
      );
      ring.frustumCulled = false;
      ring.renderOrder = 105;
      ring.visible = false;
      this.sceneEl.object3D.add(ring);
      return ring;
    };

    this.pinchRings = {
      left: makePinchRing(0xfbbf24),
      right: makePinchRing(0x38bdf8),
    };

    const makeBeam = (hex) => {
      const positions = new Float32Array(6);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.72,
          depthTest: true,
          depthWrite: false,
        })
      );
      line.frustumCulled = false;
      line.renderOrder = 104;
      line.visible = false;

      const reticle = new THREE.Mesh(
        new THREE.RingGeometry(0.0055, 0.0095, 16),
        new THREE.MeshBasicMaterial({
          color: hex,
          side: THREE.DoubleSide,
          depthTest: true,
          depthWrite: false,
          toneMapped: false,
        })
      );
      reticle.renderOrder = 105;
      reticle.visible = false;

      this.sceneEl.object3D.add(line);
      this.sceneEl.object3D.add(reticle);
      return { line, reticle, positions };
    };

    this.beams = {
      left: makeBeam(0xfbbf24),
      right: makeBeam(0x22d3ee),
    };
  }

  _initWristDock() {
    const THREE = this.THREE;
    this.wristCanvas = document.createElement("canvas");
    this.wristCanvas.width = WRIST_PW;
    this.wristCanvas.height = WRIST_PH;
    this.wristCtx = this.wristCanvas.getContext("2d");
    this.wristTex = new THREE.CanvasTexture(this.wristCanvas);
    this.wristTex.colorSpace = THREE.SRGBColorSpace;
    this.wristTex.anisotropy = 4;

    const mat = new THREE.MeshBasicMaterial({
      map: this.wristTex,
      transparent: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthTest: true,
      depthWrite: true,
    });
    this.wristMesh = new THREE.Mesh(new THREE.PlaneGeometry(WRIST_W_M, WRIST_H_M), mat);
    this.wristMesh.name = "vr-wrist-dock";
    this.wristMesh.visible = false;
    this.wristMesh.renderOrder = 102;
    this.sceneEl.object3D.add(this.wristMesh);
  }

  markWristDirty() {
    this._wristDirty = true;
  }

  setHandOcclusionEnabled(enabled) {
    this.handOcclusionEnabled = Boolean(enabled);
  }

  setMrOcclusion(mrOcclusion) {
    this.mrOcclusion = mrOcclusion;
  }

  isHandOcclusionEnabled() {
    return this.handOcclusionEnabled;
  }

  _bindSessionEvents(session) {
    if (this._boundXrSession === session) return;
    this._unbindSessionEvents();
    if (!session || typeof session.addEventListener !== "function") return;
    this._boundXrSession = session;
    session.addEventListener("selectstart", this._onXrSelectStart);
    session.addEventListener("selectend", this._onXrSelectEnd);
  }

  _unbindSessionEvents() {
    if (!this._boundXrSession) return;
    try {
      this._boundXrSession.removeEventListener("selectstart", this._onXrSelectStart);
      this._boundXrSession.removeEventListener("selectend", this._onXrSelectEnd);
    } catch (_) {}
    this._boundXrSession = null;
  }

  _handleXrSelect(ev, active) {
    const src = ev?.inputSource;
    if (!src || !src.hand) return;
    const side = src.handedness === "left" ? "left" : src.handedness === "right" ? "right" : null;
    if (!side) return;
    this.hands[side].xrSelectActive = Boolean(active);
  }

  setUiVisibility(mode) {
    this.uiVisibility = mode;
    if (mode === "clean") {
      this.beams.left.line.visible = false;
      this.beams.left.reticle.visible = false;
      this.beams.right.line.visible = false;
      this.beams.right.reticle.visible = false;
      this.pinchRings.left.visible = false;
      this.pinchRings.right.visible = false;
      this.wristMesh.visible = false;
    }
  }

  onEnterVr() {
    this.inVr = true;
    this._resetInteractions();
    const session = this.sceneEl.renderer?.xr?.getSession?.();
    if (session) this._bindSessionEvents(session);
    this._wristDirty = true;
  }

  onExitVr() {
    this.inVr = false;
    this._unbindSessionEvents();
    this._resetInteractions();
    this.activeHands.left = false;
    this.activeHands.right = false;
    this.jointMesh.visible = false;
    this.boneMesh.visible = false;
    this.occluderJointMesh.visible = false;
    this.occluderBoneMesh.visible = false;
    this.occluderPalmMesh.visible = false;
    this.pinchRings.left.visible = false;
    this.pinchRings.right.visible = false;
    this.wristMesh.visible = false;
    this.beams.left.line.visible = false;
    this.beams.left.reticle.visible = false;
    this.beams.right.line.visible = false;
    this.beams.right.reticle.visible = false;
  }

  _resetInteractions() {
    this.organGrab = null;
    this.bodyGrab = null;
    this.draggingPanel = null;
    this.draggingSlider = null;
    this.twoPinchScale = null;
    this.twoPinchExplode = null;
    this.pendingTap.left = null;
    this.pendingTap.right = null;
    this.wristVisible = false;
    for (const h of Object.values(this.hands)) {
      h.tracked = false;
      h.xrSelectActive = false;
      h.combinedPinchActive = false;
      h.pinch.reset();
      h.midPinch.reset();
      h.pinchPosFilter.reset();
      h.rayOriginFilter.reset();
      h.rayDirFilter.reset();
      h.palmFacing = false;
      h.fistActive = false;
    }
  }

  _redrawWristDock() {
    this._wristDirty = false;
    const c = this.wristCtx;
    const s = this.anatomyScene.state;
    const detachedCount = this.anatomyScene.detachedTransforms.size;
    const canUndo = this.anatomyScene.history.canUndo();
    const lang = (this.actions.getAnatLang?.() || "en").toUpperCase();

    c.fillStyle = "#070b13";
    c.fillRect(0, 0, WRIST_PW, WRIST_PH);
    c.strokeStyle = "#38bdf8";
    c.lineWidth = 4;
    c.strokeRect(2, 2, WRIST_PW - 4, WRIST_PH - 4);

    c.fillStyle = "#0f172a";
    c.fillRect(4, 4, WRIST_PW - 8, 40);
    c.font = '700 17px "IBM Plex Mono", monospace';
    c.fillStyle = "#38bdf8";
    c.textAlign = "left";
    c.textBaseline = "middle";
    c.fillText("WRIST DOCK · POKE", 16, 24);
    c.textAlign = "right";
    c.fillStyle = "#94a3b8";
    c.fillText("HANDS", WRIST_PW - 16, 24);

    this._wristButtons = [
      {
        id: "wrist:peel",
        label: s.peelingMode ? "PEEL: ON" : "PEEL",
        active: Boolean(s.peelingMode),
        onClick: () => this.actions.onTogglePeeling?.(),
      },
      {
        id: "wrist:clip",
        label: s.clipAxis === "freehand" ? "CLIP: ON" : "PALM CLIP",
        active: s.clipAxis === "freehand",
        onClick: () => this.actions.onTogglePalmClip?.(),
      },
      {
        id: "wrist:explode",
        label: s.explodeFactor > 0.05 ? "ASSEMBLE" : "EXPLODE",
        active: s.explodeFactor > 0.05,
        onClick: () => this.actions.onToggleExplode?.(),
      },
      {
        id: "wrist:undo",
        label: "UNDO",
        active: canUndo,
        onClick: () => this.actions.onUndo?.(),
      },
      {
        id: "wrist:return",
        label: detachedCount > 0 ? `RETURN (${detachedCount})` : "RETURN",
        active: detachedCount > 0,
        onClick: () => this.actions.onReturnAllOrgans?.(),
      },
      {
        id: "wrist:lang",
        label: `LANG: ${lang}`,
        active: false,
        onClick: () => this.actions.onCycleAnatLang?.(),
      },
    ];

    const pad = 12;
    const gap = 10;
    const cols = 3;
    const rows = 2;
    const bw = Math.floor((WRIST_PW - pad * 2 - gap * (cols - 1)) / cols);
    const bh = Math.floor((WRIST_PH - 56 - pad - gap * (rows - 1)) / rows);

    this._wristButtons.forEach((b, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      b.x = pad + col * (bw + gap);
      b.y = 54 + row * (bh + gap);
      b.w = bw;
      b.h = bh;

      const hovered = this._wristHoverId === b.id;
      c.fillStyle = b.active ? "#0c3554" : hovered ? "#17253a" : "#0d1422";
      c.fillRect(b.x, b.y, b.w, b.h);
      c.strokeStyle = b.active ? "#38bdf8" : hovered ? "#5eead4" : "#334155";
      c.lineWidth = b.active || hovered ? 3 : 2;
      c.strokeRect(b.x, b.y, b.w, b.h);

      c.font = '600 17px "IBM Plex Sans", system-ui, sans-serif';
      c.fillStyle = b.active ? "#f0f9ff" : "#e2e8f0";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2);
    });

    this.wristTex.needsUpdate = true;
  }

  _hitTestWristUv(uv) {
    const px = uv.x * WRIST_PW;
    const py = (1 - uv.y) * WRIST_PH;
    for (const b of this._wristButtons) {
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
        return b;
      }
    }
    return null;
  }

  _raycastPanelsAndWrist(originArr, dirArr) {
    const meshes = [];
    if (this.panelRig.group.visible) {
      meshes.push(...this.panelRig.getMeshes());
    }
    if (this.wristMesh.visible) {
      meshes.push(this.wristMesh);
    }
    if (meshes.length === 0) return null;

    this._tmpOrigin.set(originArr[0], originArr[1], originArr[2]);
    this._tmpDir.set(dirArr[0], dirArr[1], dirArr[2]);
    this.raycaster.set(this._tmpOrigin, this._tmpDir);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    if (hit.object === this.wristMesh) {
      const btn = hit.uv ? this._hitTestWristUv(hit.uv) : null;
      return { kind: "wrist", point: hit.point.clone(), distance: hit.distance, button: btn };
    }
    const panel = hit.object.userData.avPanel;
    const widgetHit = hit.uv ? panel.hitTestUv(hit.uv) : null;
    return {
      kind: "panel",
      point: hit.point.clone(),
      distance: hit.distance,
      panel,
      widget: widgetHit?.widget || null,
      px: widgetHit?.px ?? 0,
    };
  }

  _raycastClosest(originArr, dirArr) {
    const panelHit = this._raycastPanelsAndWrist(originArr, dirArr);
    const maxDist = panelHit ? panelHit.distance : Infinity;
    this._tmpOrigin.set(originArr[0], originArr[1], originArr[2]);
    this._tmpDir.set(dirArr[0], dirArr[1], dirArr[2]);
    this.raycaster.set(this._tmpOrigin, this._tmpDir);
    const anatHit = this.anatomyScene.pickWithRay(this.raycaster, { maxDistance: maxDist });
    if (anatHit && (!panelHit || anatHit.distance < panelHit.distance)) {
      return { kind: "anatomy", hit: anatHit };
    }
    if (panelHit) {
      return { kind: panelHit.kind, hit: panelHit };
    }
    return null;
  }

  _makeHandWorldMatrix(handState, outMat) {
    const p = handState.pinchPos;
    this._tmpV1.set(p[0], p[1], p[2]);
    this._tmpScale.set(1, 1, 1);
    outMat.compose(this._tmpV1, handState.wristQuat, this._tmpScale);
    return outMat;
  }

  armBenchmarkStop() {
    // Ignore the pinch that activated Start until the user lets go.
    this._stopPinchArmed = false;
    this._stopPinchSide = null;
  }

  updateBenchmarkStop(now = performance.now()) {
    const side = this.activeHands.left && this.hands.left.combinedPinchActive ? "left"
      : this.activeHands.right && this.hands.right.combinedPinchActive ? "right" : null;
    if (!side) {
      this._stopPinchArmed = true;
      this._stopPinchSide = null;
    } else if (this._stopPinchArmed) {
      if (side !== this._stopPinchSide) {
        this._stopPinchSide = side;
        this._stopPinchSince = now;
      } else if (now - this._stopPinchSince >= 1000) {
        this.armBenchmarkStop();
        this.panelRig.model.stopBenchmark();
      }
    }
  }

  update(dtSec, xrFrame = null) {
    if (!this.inVr) return;

    const renderer = this.sceneEl.renderer;
    const session = renderer?.xr?.getSession?.();
    const frame = xrFrame || this.sceneEl.frame || renderer?.xr?.getFrame?.();
    const refSpace = renderer?.xr?.getReferenceSpace?.();

    if (session) this._bindSessionEvents(session);

    if (!session || !frame || !refSpace || typeof frame.getJointPose !== "function") {
      if (this.activeHands.left || this.activeHands.right) {
        this.activeHands.left = false;
        this.activeHands.right = false;
        this.jointMesh.visible = false;
        this.boneMesh.visible = false;
        this.occluderJointMesh.visible = false;
        this.occluderBoneMesh.visible = false;
        this.occluderPalmMesh.visible = false;
        this.pinchRings.left.visible = false;
        this.pinchRings.right.visible = false;
        this.wristMesh.visible = false;
      }
      return;
    }

    const rigObj = this.rigEl.object3D;
    rigObj.updateMatrixWorld(true);
    const rigWorldMat = rigObj.matrixWorld;
    rigObj.getWorldQuaternion(this._tmpQ2);

    const camObj = this.camEl.getObject3D("camera") || this.camEl.object3D;
    camObj.getWorldPosition(this._tmpHeadPos);
    const headPosArr = [this._tmpHeadPos.x, this._tmpHeadPos.y, this._tmpHeadPos.z];

    const seen = { left: false, right: false };

    for (const source of session.inputSources) {
      if (!source.hand) continue;
      const side = source.handedness === "left" ? "left" : source.handedness === "right" ? "right" : null;
      if (!side) continue;
      const h = this.hands[side];

      let validCount = 0;
      for (let i = 0; i < XR_HAND_JOINTS.length; i++) {
        const joint = source.hand.get(XR_HAND_JOINTS[i]);
        const pose = joint ? frame.getJointPose(joint, refSpace) : null;
        if (pose) {
          const p = pose.transform.position;
          let v = h.joints[i];
          if (!v) {
            v = new this.THREE.Vector3();
            h.joints[i] = v;
          }
          v.set(p.x, p.y, p.z).applyMatrix4(rigWorldMat);
          h.radii[i] = pose.radius || 0.008;
          if (i === 0) {
            const o = pose.transform.orientation;
            h.wristQuat.set(o.x, o.y, o.z, o.w).premultiply(this._tmpQ2);
          }
          validCount++;
        } else {
          h.joints[i] = null;
          h.radii[i] = 0;
        }
      }

      if (validCount >= 10 && h.joints[0] && h.joints[4] && h.joints[9]) {
        seen[side] = true;
        h.tracked = true;

        const thumbTip = h.joints[4];
        const indexTip = h.joints[9];
        const midTip = h.joints[14];
        const wrist = h.joints[0];
        const indexProx = h.joints[6] || h.joints[5] || indexTip;

        const rawPinchPos = [
          0.5 * (thumbTip.x + indexTip.x),
          0.5 * (thumbTip.y + indexTip.y),
          0.5 * (thumbTip.z + indexTip.z),
        ];
        h.pinchPos = h.pinchPosFilter.filter(rawPinchPos, dtSec);

        // Prefer Quest OS native targetRaySpace pose for hand pointer alignment, falling back to
        // wrist->index knuckle ray synthesis when targetRaySpace is absent.
        let rawRay = null;
        if (source.targetRaySpace && typeof frame.getPose === "function") {
          const rayPose = frame.getPose(source.targetRaySpace, refSpace);
          if (rayPose) {
            const rp = rayPose.transform.position;
            const ro = rayPose.transform.orientation;
            this._tmpOrigin.set(rp.x, rp.y, rp.z).applyMatrix4(rigWorldMat);
            this._tmpQ1.set(ro.x, ro.y, ro.z, ro.w);
            this._tmpDir.set(0, 0, -1).applyQuaternion(this._tmpQ1).transformDirection(rigWorldMat).normalize();
            rawRay = {
              origin: [this._tmpOrigin.x, this._tmpOrigin.y, this._tmpOrigin.z],
              dir: [this._tmpDir.x, this._tmpDir.y, this._tmpDir.z],
            };
          }
        }
        if (!rawRay) {
          rawRay = computeHandRay(
            [wrist.x, wrist.y, wrist.z],
            [indexProx.x, indexProx.y, indexProx.z],
            headPosArr
          );
        }
        if (rawRay) {
          h.rayOrigin = h.rayOriginFilter.filter(rawRay.origin, dtSec);
          const fDir = h.rayDirFilter.filter(rawRay.dir, dtSec);
          const len = Math.hypot(fDir[0], fDir[1], fDir[2]) || 1;
          h.rayDir = [fDir[0] / len, fDir[1] / len, fDir[2] / len];
        }

        // Palm normal: in WebXR hand space, wrist local -Y points out from the palm interior.
        this._tmpV1.set(0, -1, 0).applyQuaternion(h.wristQuat).normalize();
        h.palmFacing = detectPalmFacingHead(
          [wrist.x, wrist.y, wrist.z],
          [this._tmpV1.x, this._tmpV1.y, this._tmpV1.z],
          headPosArr,
          h.palmFacing
        );

        const tips = [h.joints[9], h.joints[14], h.joints[19], h.joints[24]]
          .filter(Boolean)
          .map((t) => [t.x, t.y, t.z]);
        const wasFist = h.fistActive;
        h.fistActive = detectFist([wrist.x, wrist.y, wrist.z], tips, wasFist);

        // Left-hand closed fist toggles Freeze when palm Freehand Clip is active
        if (
          !this.panelRig.model.isBenchmarkRunning?.() &&
          side === "left" &&
          h.fistActive &&
          !wasFist &&
          this.anatomyScene.state.clipAxis === "freehand"
        ) {
          this.actions.onToggleFreezeClip?.();
        }

        const pRes = h.pinch.update(
          [thumbTip.x, thumbTip.y, thumbTip.z],
          [indexTip.x, indexTip.y, indexTip.z]
        );
        // Combine geometric hysteresis pinch (22 mm / 35 mm) with native WebXR selectstart/selectend
        // so pinches stay rock-solid even when the thumb briefly self-occludes in optical tracking.
        const prevCombined = h.combinedPinchActive;
        const nextCombined = Boolean(pRes.active || h.xrSelectActive);
        h.combinedPinchActive = nextCombined;

        const mRes = h.midPinch.update(
          [thumbTip.x, thumbTip.y, thumbTip.z],
          midTip ? [midTip.x, midTip.y, midTip.z] : null
        );

        if (nextCombined && !prevCombined) this._onPinchStart(side, h);
        if (!nextCombined && prevCombined) this._onPinchEnd(side, h);
        if (!this.panelRig.model.isBenchmarkRunning?.() &&
            mRes.justStarted && this.hands.left.midPinch.active && this.hands.right.midPinch.active) {
          const d = Math.hypot(
            this.hands.right.pinchPos[0] - this.hands.left.pinchPos[0],
            this.hands.right.pinchPos[1] - this.hands.left.pinchPos[1],
            this.hands.right.pinchPos[2] - this.hands.left.pinchPos[2]
          );
          this.twoPinchExplode = {
            startDist: d,
            startFactor: this.anatomyScene.state.explodeFactor,
            source: "middle",
          };
          this.actions.onToast?.("2-Hand Pinch Explode");
        }
        if (
          mRes.justEnded &&
          this.twoPinchExplode?.source === "middle" &&
          (!this.hands.left.midPinch.active || !this.hands.right.midPinch.active)
        ) {
          this.twoPinchExplode = null;
          this.anatomyScene.applyDissectionState();
        }
      }
    }

    for (const side of ["left", "right"]) {
      if (!seen[side] && this.hands[side].tracked) {
        this._onHandLost(side);
      }
      this.activeHands[side] = seen[side];
    }

    const anyHand = this.activeHands.left || this.activeHands.right;
    if (anyHand !== this._wasAnyHandTracked) {
      this._wasAnyHandTracked = anyHand;
      this.panelRig?.markDirty("info");
      if (anyHand) {
        this.actions.onToast?.("Hand Tracking Active");
      }
    }

    const mrMode = this.mrOcclusion ? this.mrOcclusion.getMode() : null;
    const isMr = Boolean(this.anatomyScene.state.passthroughActive);
    const useMrOcclusion =
      anyHand &&
      isMr &&
      (this.mrOcclusion
        ? this.mrOcclusion.isHandOccluderWanted()
        : this.handOcclusionEnabled);
    // In MR with live WebXR Depth Sensing, real hands are already occluded by depth sensor,
    // so keep CGI skeleton hidden and show only crisp pinch rings + aim rays.
    const hideCgiInMr =
      isMr && (useMrOcclusion || (mrMode === "depth" && Boolean(this.mrOcclusion?.capabilities?.depthLive)));

    this.jointMesh.visible = anyHand && !hideCgiInMr;
    this.boneMesh.visible = anyHand && !hideCgiInMr;
    this.occluderJointMesh.visible = useMrOcclusion;
    this.occluderBoneMesh.visible = useMrOcclusion;
    this.occluderPalmMesh.visible = useMrOcclusion;

    if (!anyHand) {
      this.wristMesh.visible = false;
      this.beams.left.line.visible = false;
      this.beams.left.reticle.visible = false;
      this.beams.right.line.visible = false;
      this.beams.right.reticle.visible = false;
      this.pinchRings.left.visible = false;
      this.pinchRings.right.visible = false;
      return;
    }

    this._updateHandMeshes(useMrOcclusion);
    if (this.panelRig.model.isBenchmarkRunning?.()) {
      this.wristVisible = this.wristMesh.visible = false;
    } else {
      this._updateWristDock(headPosArr);
      this._updateActiveManipulations();
    }
    this._updateHandBeams();
  }

  _onHandLost(side) {
    const h = this.hands[side];
    h.tracked = false;
    h.xrSelectActive = false;
    h.combinedPinchActive = false;
    h.pinch.reset();
    h.midPinch.reset();
    h.pinchPosFilter.reset();
    h.rayOriginFilter.reset();
    h.rayDirFilter.reset();
    h.palmFacing = false;
    h.fistActive = false;
    this.pendingTap[side] = null;
    if (this.peelStroke?.hand === side) {
      this.peelStroke = null;
      this.anatomyScene.endPeelStroke?.();
    }
    if (this.organGrab?.hand === side) {
      this.anatomyScene.commitDetachedOrganHistory(
        this.organGrab.structureId,
        this.organGrab.prevEntry
      );
      this.organGrab = null;
      this.markWristDirty();
    }
    if (this.bodyGrab?.hand === side) {
      this.bodyGrab = null;
      this.anatomyScene.snapToFloorIfNear?.();
    }
    if (this.draggingPanel?.hand === side) {
      this.draggingPanel.panel.isGrabbed = false;
      this.draggingPanel.panel.dirty = true;
      this.draggingPanel = null;
    }
    if (this.draggingSlider?.hand === side) {
      this.draggingSlider = null;
      this.anatomyScene.applyDissectionState();
    }
    if (this.twoPinchScale) {
      this.twoPinchScale = null;
      this.anatomyScene.snapToFloorIfNear?.();
    }
    if (this.twoPinchExplode) {
      this.twoPinchExplode = null;
      this.anatomyScene.applyDissectionState();
    }
  }

  _getHandYaw(h) {
    this._tmpEuler.setFromQuaternion(h.wristQuat, "YXZ");
    return this._tmpEuler.y;
  }

  _onPinchStart(side, h) {
    if (this.panelRig.model.isBenchmarkRunning?.()) {
      const closest = this._raycastClosest(h.rayOrigin, h.rayDir);
      if (closest?.hit?.widget?.id === "info:test:stop") this.panelRig.model.stopBenchmark();
      return;
    }
    if (this.organGrab) return;
    // 1. Check 2-hand pinch first (both hands pinching simultaneously, not holding panel/organ)
    const otherSide = side === "left" ? "right" : "left";
    if (
      this.hands[otherSide].tracked &&
      this.hands[otherSide].combinedPinchActive &&
      !this.draggingPanel &&
      !this.draggingSlider &&
      !this.organGrab
    ) {
      this.pendingTap.left = null;
      this.pendingTap.right = null;
      if (this.peelStroke) {
        this.peelStroke = null;
        this.anatomyScene.endPeelStroke?.();
      }
      this.bodyGrab = null;
      if (this.twoHandPinchMode === "explode") {
        const d = Math.hypot(
          this.hands.right.pinchPos[0] - this.hands.left.pinchPos[0],
          this.hands.right.pinchPos[1] - this.hands.left.pinchPos[1],
          this.hands.right.pinchPos[2] - this.hands.left.pinchPos[2]
        );
        this.twoPinchExplode = {
          startDist: d,
          startFactor: this.anatomyScene.state.explodeFactor,
          source: "index",
        };
        this.actions.onToast?.("2-Hand Pinch Explode");
      } else {
        const rootPos = this.anatomyScene.rootGroup.position;
        this.twoPinchScale = {
          startLeft: [...this.hands.left.pinchPos],
          startRight: [...this.hands.right.pinchPos],
          startScale: this.anatomyScene.getWorldScale(),
          startRootPos: [rootPos.x, rootPos.y, rootPos.z],
        };
        this.actions.onToast?.("2-Hand Scale & Move");
      }
      return;
    }

    // 2. Raycast panels, wrist dock, and anatomy
    const closest = this._raycastClosest(h.rayOrigin, h.rayDir);
    if (closest?.kind === "wrist") {
      closest.hit.button?.onClick?.();
      this.markWristDirty();
      return;
    }
    if (closest?.kind === "panel") {
      const panelHit = closest.hit;
      const w = panelHit.widget;
      if (w?.type === "drag_handle") {
        const offsetWorld = panelHit.panel.mesh.position.clone().sub(panelHit.point);
        this.draggingPanel = {
          hand: side,
          panel: panelHit.panel,
          dist: panelHit.distance,
          offsetWorld,
        };
        panelHit.panel.isGrabbed = true;
        panelHit.panel.dirty = true;
      } else if (w?.type === "slider") {
        this.draggingSlider = { hand: side, widget: w, panel: panelHit.panel };
        const norm = Math.max(0, Math.min(1, (panelHit.px - w.x) / w.w));
        w.onChange?.(norm);
      } else if (w?.type === "button") {
        w.onClick?.();
      }
      return;
    }

    if (closest?.kind === "anatomy") {
      const hit = closest.hit;
      const structureId = hit.structureId;
      // Save ray for VR Inspector "Next Behind" action.
      this.anatomyScene._lastPickRay = {
        origin: new this.THREE.Vector3(...h.rayOrigin),
        direction: new this.THREE.Vector3(...h.rayDir),
      };

      // In active Peel mode, pinch on anatomy runs Click-Window/Single or
      // layer-locked Drag-Peel (never body/organ grab).
      if (this.anatomyScene.state.peelingMode && !this.anatomyScene.state.examMode) {
        const immediateBrush = this.anatomyScene.state.peelMode === "brush";
        this.anatomyScene.beginPeelStroke?.();
        this.peelStroke = {
          hand: side,
          initialId: structureId,
          initialPoint: hit.point?.clone?.() || null,
          startPinchPos: [...h.pinchPos],
          dragging: immediateBrush,
          lastMs: performance.now(),
        };
        if (immediateBrush) {
          this.anatomyScene.stepPeelStroke?.(structureId);
        }
        return;
      }

      const pinchToHit = Math.hypot(
        hit.point.x - h.pinchPos[0],
        hit.point.y - h.pinchPos[1],
        hit.point.z - h.pinchPos[2]
      );
      const canDirectGrab =
        !this.anatomyScene.state.examMode &&
        !this.anatomyScene.state.peelingMode &&
        !this.anatomyScene.state.lockedIds.has(structureId) &&
        (this.anatomyScene.state.organGrabMode || pinchToHit <= DIRECT_ORGAN_GRAB_REACH_M);

      this.pendingTap[side] = {
        structureId,
        startPinchPos: [...h.pinchPos],
        startHandYaw: this._getHandYaw(h),
        startMs: performance.now(),
        canDirectGrab,
      };
      return;
    }

    // 3. Open-space 1-hand pinch -> Grab & move/rotate the whole anatomy body (with y >= 0 floor clamp)
    if (!this.bodyGrab) {
      const rp = this.anatomyScene.rootGroup.position;
      this.bodyGrab = {
        hand: side,
        startHandPos: [...h.pinchPos],
        startHandYaw: this._getHandYaw(h),
        startRootPos: [rp.x, rp.y, rp.z],
        startRootYaw: this.anatomyScene.rootGroup.rotation.y || 0,
      };
    }
  }

  _onPinchEnd(side) {
    if (this.draggingPanel?.hand === side) {
      this.draggingPanel.panel.isGrabbed = false;
      this.draggingPanel.panel.dirty = true;
      this.draggingPanel = null;
    }
    if (this.draggingSlider?.hand === side) {
      this.draggingSlider = null;
      this.anatomyScene.applyDissectionState();
    }
    if (this.twoPinchExplode?.source === "index") {
      this.twoPinchExplode = null;
      this.anatomyScene.applyDissectionState();
      this.pendingTap[side] = null;
      return;
    }
    if (this.twoPinchScale) {
      this.twoPinchScale = null;
      this.anatomyScene.snapToFloorIfNear?.();
      this.pendingTap[side] = null;
      return;
    }
    if (this.bodyGrab?.hand === side) {
      this.bodyGrab = null;
      this.anatomyScene.snapToFloorIfNear?.();
      this.pendingTap[side] = null;
      return;
    }
    if (this.organGrab?.hand === side) {
      const { structureId, prevEntry } = this.organGrab;
      this.organGrab = null;
      this.anatomyScene.commitDetachedOrganHistory(structureId, prevEntry);
      this.markWristDirty();
      this.panelRig.markDirty("ctrl");
      this.panelRig.markDirty("info");
      this.pendingTap[side] = null;
      return;
    }

    if (this.peelStroke?.hand === side) {
      const ps = this.peelStroke;
      this.peelStroke = null;
      if (ps.dragging) {
        const count = this.anatomyScene.endPeelStroke?.() || 0;
        if (count > 0) this.actions.onPeelBatch?.(count, "brush");
      } else {
        this.anatomyScene._activePeelStroke = null;
        this.actions.onPeelAtHit?.(ps.initialId, ps.initialPoint);
      }
      this.markWristDirty();
      this.pendingTap[side] = null;
      return;
    }

    const tap = this.pendingTap[side];
    this.pendingTap[side] = null;
    if (tap) {
      if (this.anatomyScene.state.peelingMode && !this.anatomyScene.state.examMode) {
        this.actions.onPeelAtHit?.(tap.structureId, null);
        this.markWristDirty();
      } else {
        this.actions.onSelectStructure?.(tap.structureId);
      }
    }
  }

  _updateActiveManipulations() {
    const now = performance.now();
    // Active hand-tracking Drag-Peel (throttled to 25 Hz / 40 ms to preserve 72 Hz pacing)
    if (this.peelStroke) {
      const ps = this.peelStroke;
      const h = this.hands[ps.hand];
      if (h?.tracked && h.combinedPinchActive) {
        const moved = Math.hypot(
          h.pinchPos[0] - ps.startPinchPos[0],
          h.pinchPos[1] - ps.startPinchPos[1],
          h.pinchPos[2] - ps.startPinchPos[2]
        );
        if (!ps.dragging && moved >= 0.015) {
          ps.dragging = true;
          this.anatomyScene.stepPeelStroke?.(ps.initialId);
        }
        if (ps.dragging && now - ps.lastMs >= 40) {
          ps.lastMs = now;
          this.raycaster.set(
            this._tmpOrigin.set(...h.rayOrigin),
            this._tmpDir.set(...h.rayDir)
          );
          const hit = this.anatomyScene.pickWithRay(this.raycaster);
          if (hit) this.anatomyScene.stepPeelStroke?.(hit.structureId);
        }
      }
    }

    // Promote pending pinch-on-anatomy once hand moves >= 2.2 cm or holds >= 250 ms:
    // direct proximity / Organ Grab mode -> 6-DoF single organ grab; otherwise -> 1-hand body grab!
    for (const side of ["left", "right"]) {
      const tap = this.pendingTap[side];
      const h = this.hands[side];
      if (!tap || !h.tracked || !h.combinedPinchActive || this.organGrab || this.bodyGrab) continue;
      const moved = Math.hypot(
        h.pinchPos[0] - tap.startPinchPos[0],
        h.pinchPos[1] - tap.startPinchPos[1],
        h.pinchPos[2] - tap.startPinchPos[2]
      );
      const heldLong = now - tap.startMs >= QUICK_TAP_MAX_MS;
      if (moved >= 0.022 || (heldLong && moved >= 0.008)) {
        if (tap.canDirectGrab) {
          const structureId = tap.structureId;
          const existing = this.anatomyScene.detachedTransforms.get(structureId);
          const prevEntry = existing
            ? { matrix: existing.matrix.clone(), space: existing.space }
            : null;
          this._makeHandWorldMatrix(h, this._tmpM1);
          this.anatomyScene.getStructureWorldMatrix(structureId, this._tmpM2);
          this._tmpM3.copy(this._tmpM1).invert();
          const handToPart = new this.THREE.Matrix4().multiplyMatrices(this._tmpM3, this._tmpM2);
          this.organGrab = { hand: side, structureId, handToPart, prevEntry };
          this.pendingTap[side] = null;
          this.actions.onToast?.("Hand Organ Grab");
        } else {
          const rp = this.anatomyScene.rootGroup.position;
          this.bodyGrab = {
            hand: side,
            startHandPos: [...tap.startPinchPos],
            startHandYaw: tap.startHandYaw,
            startRootPos: [rp.x, rp.y, rp.z],
            startRootYaw: this.anatomyScene.rootGroup.rotation.y || 0,
          };
          this.pendingTap[side] = null;
          this.actions.onToast?.("Hand Body Move");
        }
      }
    }

    // Active 1-hand pinch body grab + yaw rotation (strict y >= 0 floor clamp)
    if (this.bodyGrab) {
      const h = this.hands[this.bodyGrab.hand];
      if (h.tracked) {
        const curScale = this.anatomyScene.getWorldScale();
        const next = computeOneHandBodyGrabPose(
          this.bodyGrab.startHandPos,
          h.pinchPos,
          this.bodyGrab.startHandYaw,
          this._getHandYaw(h),
          this.bodyGrab.startRootPos,
          this.bodyGrab.startRootYaw,
          {
            minFootLocalY: this.anatomyScene.getModelFootLocalY?.() || 0,
            floorYOffset: this.anatomyScene.getFloorYOffset?.() || 0,
            scale: curScale,
          }
        );
        this.anatomyScene.setWorldPose(next.pos, curScale, {
          yaw: next.yaw,
          floorClamp: true,
        });
        this.panelRig.markDirty("info");
      }
    }

    // Active 6-DoF direct hand organ manipulation
    if (this.organGrab) {
      const h = this.hands[this.organGrab.hand];
      if (h.tracked) {
        this._makeHandWorldMatrix(h, this._tmpM1);
        const other = this.hands[this.organGrab.hand === "left" ? "right" : "left"];
        this.anatomyScene.scaleGrab(this.organGrab,other.tracked && other.combinedPinchActive ?
          Math.hypot(...other.pinchPos.map((v,i)=>v-h.pinchPos[i])) : 0);
        this._tmpM2.multiplyMatrices(this._tmpM1, this.organGrab.handToPart);
        this.anatomyScene.setDetachedOrganMatrix(this.organGrab.structureId, this._tmpM2, {
          space: "world",
        });
      }
    }

    // Active 2-hand pinch scaling + translation (with y >= 0 floor clamp)
    if (this.twoPinchScale && this.hands.left.tracked && this.hands.right.tracked) {
      const next = computeTwoHandPinchPose(
        this.twoPinchScale.startLeft,
        this.twoPinchScale.startRight,
        this.hands.left.pinchPos,
        this.hands.right.pinchPos,
        this.twoPinchScale.startScale,
        this.twoPinchScale.startRootPos
      );
      this.anatomyScene.setWorldPose(next.pos, next.scale, { floorClamp: true });
      this.panelRig.markDirty("info");
    }

    // Active 2-hand middle-pinch Explode
    if (this.twoPinchExplode && this.hands.left.tracked && this.hands.right.tracked) {
      const curDist = Math.hypot(
        this.hands.right.pinchPos[0] - this.hands.left.pinchPos[0],
        this.hands.right.pinchPos[1] - this.hands.left.pinchPos[1],
        this.hands.right.pinchPos[2] - this.hands.left.pinchPos[2]
      );
      const nextFactor = computeTwoHandExplode(
        this.twoPinchExplode.startFactor,
        this.twoPinchExplode.startDist,
        curDist
      );
      this.actions.onSetExplodeFactor?.(nextFactor);
    }

    // Panel drag / slider drag with hand pinch
    if (this.draggingPanel) {
      const h = this.hands[this.draggingPanel.hand];
      if (h.tracked) {
        const targetPos = new this.THREE.Vector3(h.rayOrigin[0], h.rayOrigin[1], h.rayOrigin[2])
          .addScaledVector(
            new this.THREE.Vector3(h.rayDir[0], h.rayDir[1], h.rayDir[2]),
            this.draggingPanel.dist
          )
          .add(this.draggingPanel.offsetWorld);
        this.draggingPanel.panel.mesh.position.copy(targetPos);
        const q = computeObserverFacingLocalQuat(
          this.THREE,
          targetPos,
          this._tmpHeadPos,
          this.panelRig.group.quaternion
        );
        this.draggingPanel.panel.mesh.quaternion.copy(q);
      }
    }

    if (this.draggingSlider) {
      const h = this.hands[this.draggingSlider.hand];
      if (h.tracked) {
        const hit = this._raycastPanelsAndWrist(h.rayOrigin, h.rayDir);
        if (hit?.kind === "panel" && hit.panel === this.draggingSlider.panel) {
          const w = this.draggingSlider.widget;
          const norm = Math.max(0, Math.min(1, (hit.px - w.x) / w.w));
          w.onChange?.(norm);
        }
      }
    }

    // Left-palm Freehand Clipping Plane ("scalpel") when left hand is active & not frozen
    if (
      this.anatomyScene.state.clipAxis === "freehand" &&
      !this.anatomyScene.state.clipFrozen &&
      this.hands.left.tracked &&
      !this.wristVisible &&
      this.hands.left.joints[0]
    ) {
      this.anatomyScene.updateFreehandClipPose(this.hands.left.joints[0], this.hands.left.wristQuat);
    }
  }

  _updateWristDock(headPosArr) {
    const left = this.hands.left;
    const shouldShow =
      this.uiVisibility !== "clean" &&
      left.tracked &&
      left.palmFacing &&
      !this.twoPinchScale &&
      !this.organGrab &&
      Boolean(left.joints[0]);

    this.wristVisible = shouldShow;
    this.wristMesh.visible = shouldShow;
    if (!shouldShow) return;

    // Anchor wrist dock 9 cm above left wrist, facing observer cleanly without roll
    const wrist = left.joints[0];
    this._tmpV1.set(wrist.x, wrist.y + 0.095, wrist.z);
    this.wristMesh.position.copy(this._tmpV1);
    const q = computeObserverFacingLocalQuat(this.THREE, this._tmpV1, this._tmpHeadPos, null, 0.72);
    this.wristMesh.quaternion.copy(q);
    this.wristMesh.updateMatrixWorld(true);

    // Direct right-index fingertip poke detection against Wrist Dock plane
    const rightTip = this.hands.right.tracked ? this.hands.right.joints[9] : null;
    let hoveredBtnId = null;
    if (rightTip) {
      this._tmpM1.copy(this.wristMesh.matrixWorld).invert();
      this._tmpV2.copy(rightTip).applyMatrix4(this._tmpM1);
      const halfW = WRIST_W_M * 0.5;
      const halfH = WRIST_H_M * 0.5;
      if (
        Math.abs(this._tmpV2.x) <= halfW &&
        Math.abs(this._tmpV2.y) <= halfH &&
        Math.abs(this._tmpV2.z) <= 0.045
      ) {
        const uv = {
          x: (this._tmpV2.x + halfW) / WRIST_W_M,
          y: (this._tmpV2.y + halfH) / WRIST_H_M,
        };
        const btn = this._hitTestWristUv(uv);
        if (btn) {
          hoveredBtnId = btn.id;
          const now = performance.now();
          if (Math.abs(this._tmpV2.z) <= 0.018 && now - this._lastPokeMs >= POKE_COOLDOWN_MS) {
            this._lastPokeMs = now;
            btn.onClick?.();
            this._wristDirty = true;
          }
        }
      }
    }

    if (hoveredBtnId !== this._wristHoverId) {
      this._wristHoverId = hoveredBtnId;
      this._wristDirty = true;
    }
    if (this._wristDirty) {
      this._redrawWristDock();
    }
  }

  _updateHandMeshes(useMrOcclusion = false) {
    const zeroMat = this._tmpM3.makeScale(0, 0, 0);
    let jointIdx = 0;
    let boneIdx = 0;
    let palmIdx = 0;

    for (const side of ["left", "right"]) {
      const h = this.hands[side];
      const pinching = h.combinedPinchActive;
      const baseColor = side === "left" ? 0xfde68a : 0xbae6fd;
      const pinchColor = 0x22d3ee;

      // Visual pinch progress / active ring between thumb-tip and index-finger-tip
      const ring = this.pinchRings[side];
      const thumbTip = h.tracked ? h.joints[4] : null;
      const indexTip = h.tracked ? h.joints[9] : null;
      const ringState =
        this.uiVisibility !== "clean" && thumbTip && indexTip
          ? computePinchRingState(
              [thumbTip.x, thumbTip.y, thumbTip.z],
              [indexTip.x, indexTip.y, indexTip.z],
              pinching
            )
          : { visible: false };
      ring.visible = ringState.visible;
      if (ringState.visible) {
        ring.position.set(ringState.pos[0], ringState.pos[1], ringState.pos[2]);
        ring.scale.setScalar(ringState.radius);
        ring.lookAt(this._tmpHeadPos);
        ring.material.color.setHex(pinching ? 0x22d3ee : side === "left" ? 0xfbbf24 : 0x38bdf8);
        ring.material.opacity = pinching ? 0.95 : 0.35 + ringState.progress * 0.5;
      }

      for (let i = 0; i < XR_HAND_JOINTS.length; i++, jointIdx++) {
        const p = h.tracked ? h.joints[i] : null;
        if (!p) {
          if (useMrOcclusion) this.occluderJointMesh.setMatrixAt(jointIdx, zeroMat);
          else this.jointMesh.setMatrixAt(jointIdx, zeroMat);
          continue;
        }
        const rawR = Math.max(0.006, Math.min(0.022, h.radii[i] || 0.009));
        const r = useMrOcclusion ? rawR * 1.24 : Math.max(0.0055, Math.min(0.016, rawR * 0.92));
        this._tmpScale.set(r, r, r);
        this._tmpQ1.identity();
        this._tmpM1.compose(p, this._tmpQ1, this._tmpScale);
        if (useMrOcclusion) {
          this.occluderJointMesh.setMatrixAt(jointIdx, this._tmpM1);
        } else {
          this.jointMesh.setMatrixAt(jointIdx, this._tmpM1);
          const highlightTip = pinching && (i === 4 || i === 9);
          this._tmpColor.setHex(highlightTip ? pinchColor : baseColor);
          this.jointMesh.setColorAt(jointIdx, this._tmpColor);
        }
      }

      for (let b = 0; b < XR_HAND_BONES.length; b++, boneIdx++) {
        const [a, c] = XR_HAND_BONES[b];
        const pa = h.tracked ? h.joints[a] : null;
        const pc = h.tracked ? h.joints[c] : null;
        if (!pa || !pc) {
          if (useMrOcclusion) this.occluderBoneMesh.setMatrixAt(boneIdx, zeroMat);
          else this.boneMesh.setMatrixAt(boneIdx, zeroMat);
          continue;
        }
        this._tmpV1.addVectors(pa, pc).multiplyScalar(0.5);
        this._tmpV2.subVectors(pc, pa);
        const len = this._tmpV2.length();
        if (len < 1e-4) {
          if (useMrOcclusion) this.occluderBoneMesh.setMatrixAt(boneIdx, zeroMat);
          else this.boneMesh.setMatrixAt(boneIdx, zeroMat);
          continue;
        }
        this._tmpV2.divideScalar(len);
        this._tmpQ1.setFromUnitVectors(this._upAxis, this._tmpV2);
        if (useMrOcclusion) {
          // Pad phalanges & metacarpals cleanly for natural skin-silhouette occlusion
          const isMetacarpal = a === 0 || a === 1 || a === 5 || a === 10 || a === 15 || a === 20;
          const rBone = Math.max(
            isMetacarpal ? 0.0115 : 0.0092,
            0.5 * ((h.radii[a] || 0.009) + (h.radii[c] || 0.009)) * 1.15
          );
          this._tmpScale.set(rBone, len, rBone);
          this._tmpM1.compose(this._tmpV1, this._tmpQ1, this._tmpScale);
          this.occluderBoneMesh.setMatrixAt(boneIdx, this._tmpM1);
        } else {
          this._tmpScale.set(1, len, 1);
          this._tmpM1.compose(this._tmpV1, this._tmpQ1, this._tmpScale);
          this.boneMesh.setMatrixAt(boneIdx, this._tmpM1);
        }
      }

      // Depth-only palm hull fills the flat palm surface between wrist and MCP knuckles
      if (useMrOcclusion) {
        const j0 = h.tracked ? h.joints[0] : null;
        const j5 = h.tracked ? h.joints[5] : null;
        const j10 = h.tracked ? h.joints[10] : null;
        const j15 = h.tracked ? h.joints[15] : null;
        const j20 = h.tracked ? h.joints[20] : null;
        const hull =
          j0 && j5 && j20
            ? computePalmHullTransform(
                [j0.x, j0.y, j0.z],
                [j5.x, j5.y, j5.z],
                j10 ? [j10.x, j10.y, j10.z] : null,
                j15 ? [j15.x, j15.y, j15.z] : null,
                [j20.x, j20.y, j20.z]
              )
            : null;
        if (hull) {
          this._tmpBasisX.set(hull.xAxis[0], hull.xAxis[1], hull.xAxis[2]);
          this._tmpBasisY.set(hull.yAxis[0], hull.yAxis[1], hull.yAxis[2]);
          this._tmpBasisZ.set(hull.zAxis[0], hull.zAxis[1], hull.zAxis[2]);
          this._tmpM2.makeBasis(this._tmpBasisX, this._tmpBasisY, this._tmpBasisZ);
          this._tmpQ1.setFromRotationMatrix(this._tmpM2);
          this._tmpV1.set(hull.center[0], hull.center[1], hull.center[2]);
          this._tmpScale.set(hull.scale[0], hull.scale[1], hull.scale[2]);
          this._tmpM1.compose(this._tmpV1, this._tmpQ1, this._tmpScale);
          this.occluderPalmMesh.setMatrixAt(palmIdx, this._tmpM1);
        } else {
          this.occluderPalmMesh.setMatrixAt(palmIdx, zeroMat);
        }
      }
      palmIdx++;
    }

    if (useMrOcclusion) {
      this.occluderJointMesh.instanceMatrix.needsUpdate = true;
      this.occluderBoneMesh.instanceMatrix.needsUpdate = true;
      this.occluderPalmMesh.instanceMatrix.needsUpdate = true;
    } else {
      this.jointMesh.instanceMatrix.needsUpdate = true;
      if (this.jointMesh.instanceColor) this.jointMesh.instanceColor.needsUpdate = true;
      this.boneMesh.instanceMatrix.needsUpdate = true;
    }
  }

  _updateHandBeams() {
    const showBeams = this.uiVisibility !== "clean";
    let hoverWidgetId = null;

    for (const side of ["left", "right"]) {
      const h = this.hands[side];
      const beam = this.beams[side];
      const suppressBeam =
        !showBeams ||
        !h.tracked ||
        (side === "left" && this.wristVisible) ||
        (side === "left" &&
          this.anatomyScene.state.clipAxis === "freehand" &&
          !this.anatomyScene.state.clipFrozen) ||
        this.organGrab?.hand === side ||
        this.bodyGrab?.hand === side ||
        Boolean(this.twoPinchScale) ||
        Boolean(this.twoPinchExplode);

      if (suppressBeam) {
        beam.line.visible = false;
        beam.reticle.visible = false;
        continue;
      }

      const closest = this._raycastClosest(h.rayOrigin, h.rayDir);
      let endPoint;
      let hitActive = false;
      if (closest?.kind === "panel") {
        endPoint = closest.hit.point;
        hitActive = true;
        if (closest.hit.widget) hoverWidgetId = closest.hit.widget.id;
      } else if (closest?.kind === "wrist") {
        endPoint = closest.hit.point;
        hitActive = true;
      } else if (closest?.kind === "anatomy") {
        endPoint = closest.hit.point;
        hitActive = true;
      } else {
        endPoint = new this.THREE.Vector3(
          h.rayOrigin[0] + h.rayDir[0] * DEFAULT_HAND_RAY_LEN,
          h.rayOrigin[1] + h.rayDir[1] * DEFAULT_HAND_RAY_LEN,
          h.rayOrigin[2] + h.rayDir[2] * DEFAULT_HAND_RAY_LEN
        );
      }

      beam.positions[0] = h.rayOrigin[0];
      beam.positions[1] = h.rayOrigin[1];
      beam.positions[2] = h.rayOrigin[2];
      beam.positions[3] = endPoint.x;
      beam.positions[4] = endPoint.y;
      beam.positions[5] = endPoint.z;
      beam.line.geometry.attributes.position.needsUpdate = true;
      beam.line.visible = true;

      beam.reticle.position.copy(endPoint);
      beam.reticle.lookAt(this._tmpHeadPos);
      beam.reticle.visible = hitActive;
    }

    if (hoverWidgetId !== null) {
      this.panelRig.setHoverWidget(hoverWidgetId);
    }
    this.panelRig.redrawIfDirty();
  }
}
