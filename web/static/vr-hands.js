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
  computeTwoHandPinchPose,
  detectFist,
  detectPalmFacingHead,
} from "./hand-logic.js";
import { computeTwoHandExplode } from "./vr-logic.js";
import { computeObserverFacingLocalQuat } from "./vr-panels.js";

const DEFAULT_HAND_RAY_LEN = 3.6;
const DIRECT_ORGAN_GRAB_REACH_M = 0.52;
const POKE_COOLDOWN_MS = 380;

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
    this.activeHands = { left: false, right: false };

    this.hands = {
      left: this._createHandState("left"),
      right: this._createHandState("right"),
    };

    this.organGrab = null; // { hand, structureId, handToPart, prevEntry }
    this.draggingPanel = null; // { hand, panel, dist, offsetWorld }
    this.draggingSlider = null; // { hand, widget, panel }
    this.twoPinchScale = null; // { startLeft, startRight, startScale, startRootPos }
    this.twoPinchExplode = null; // { startDist, startFactor }
    this.pendingTap = { left: null, right: null }; // { kind, hit, startPinchPos, startMs, isOrganCandidate }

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

  setUiVisibility(mode) {
    this.uiVisibility = mode;
    if (mode === "clean") {
      this.beams.left.line.visible = false;
      this.beams.left.reticle.visible = false;
      this.beams.right.line.visible = false;
      this.beams.right.reticle.visible = false;
      this.wristMesh.visible = false;
    }
  }

  onEnterVr() {
    this.inVr = true;
    this._resetInteractions();
    this._wristDirty = true;
  }

  onExitVr() {
    this.inVr = false;
    this._resetInteractions();
    this.activeHands.left = false;
    this.activeHands.right = false;
    this.jointMesh.visible = false;
    this.boneMesh.visible = false;
    this.wristMesh.visible = false;
    this.beams.left.line.visible = false;
    this.beams.left.reticle.visible = false;
    this.beams.right.line.visible = false;
    this.beams.right.reticle.visible = false;
  }

  _resetInteractions() {
    this.organGrab = null;
    this.draggingPanel = null;
    this.draggingSlider = null;
    this.twoPinchScale = null;
    this.twoPinchExplode = null;
    this.pendingTap.left = null;
    this.pendingTap.right = null;
    this.wristVisible = false;
    for (const h of Object.values(this.hands)) {
      h.tracked = false;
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

  update(dtSec, xrFrame = null) {
    if (!this.inVr) return;

    const renderer = this.sceneEl.renderer;
    const session = renderer?.xr?.getSession?.();
    const frame = xrFrame || renderer?.xr?.getFrame?.();
    const refSpace = renderer?.xr?.getReferenceSpace?.();

    if (!session || !frame || !refSpace || typeof frame.getJointPose !== "function") {
      if (this.activeHands.left || this.activeHands.right) {
        this.activeHands.left = false;
        this.activeHands.right = false;
        this.jointMesh.visible = false;
        this.boneMesh.visible = false;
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

        const rawRay = computeHandRay(
          [wrist.x, wrist.y, wrist.z],
          [indexProx.x, indexProx.y, indexProx.z],
          headPosArr
        );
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
        const mRes = h.midPinch.update(
          [thumbTip.x, thumbTip.y, thumbTip.z],
          midTip ? [midTip.x, midTip.y, midTip.z] : null
        );

        if (pRes.justStarted) this._onPinchStart(side, h);
        if (pRes.justEnded) this._onPinchEnd(side, h);
        if (mRes.justStarted && this.hands.left.midPinch.active && this.hands.right.midPinch.active) {
          const d = Math.hypot(
            this.hands.right.pinchPos[0] - this.hands.left.pinchPos[0],
            this.hands.right.pinchPos[1] - this.hands.left.pinchPos[1],
            this.hands.right.pinchPos[2] - this.hands.left.pinchPos[2]
          );
          this.twoPinchExplode = {
            startDist: d,
            startFactor: this.anatomyScene.state.explodeFactor,
          };
          this.actions.onToast?.("2-Hand Pinch Explode");
        }
        if (mRes.justEnded && (!this.hands.left.midPinch.active || !this.hands.right.midPinch.active)) {
          this.twoPinchExplode = null;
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
    this.jointMesh.visible = anyHand;
    this.boneMesh.visible = anyHand;
    if (!anyHand) {
      this.wristMesh.visible = false;
      this.beams.left.line.visible = false;
      this.beams.left.reticle.visible = false;
      this.beams.right.line.visible = false;
      this.beams.right.reticle.visible = false;
      return;
    }

    this._updateHandMeshes();
    this._updateWristDock(headPosArr);
    this._updateActiveManipulations();
    this._updateHandBeams();
  }

  _onHandLost(side) {
    const h = this.hands[side];
    h.tracked = false;
    h.pinch.reset();
    h.midPinch.reset();
    h.palmFacing = false;
    h.fistActive = false;
    this.pendingTap[side] = null;
    if (this.organGrab?.hand === side) {
      this.anatomyScene.commitDetachedOrganHistory(
        this.organGrab.structureId,
        this.organGrab.prevEntry
      );
      this.organGrab = null;
      this.markWristDirty();
    }
    if (this.draggingPanel?.hand === side) {
      this.draggingPanel.panel.isGrabbed = false;
      this.draggingPanel.panel.dirty = true;
      this.draggingPanel = null;
    }
    if (this.draggingSlider?.hand === side) {
      this.draggingSlider = null;
    }
    this.twoPinchScale = null;
    this.twoPinchExplode = null;
  }

  _onPinchStart(side, h) {
    // 1. Check 2-hand pinch first (both hands pinching simultaneously, not holding panel/organ)
    const otherSide = side === "left" ? "right" : "left";
    if (
      this.hands[otherSide].tracked &&
      this.hands[otherSide].pinch.active &&
      !this.draggingPanel &&
      !this.draggingSlider &&
      !this.organGrab
    ) {
      this.pendingTap.left = null;
      this.pendingTap.right = null;
      const rootPos = this.anatomyScene.rootGroup.position;
      this.twoPinchScale = {
        startLeft: [...this.hands.left.pinchPos],
        startRight: [...this.hands.right.pinchPos],
        startScale: this.anatomyScene.getWorldScale(),
        startRootPos: [rootPos.x, rootPos.y, rootPos.z],
      };
      this.actions.onToast?.("2-Hand Scale & Move");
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
        startMs: performance.now(),
        canDirectGrab,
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
    }
    if (this.twoPinchScale) {
      this.twoPinchScale = null;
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

    const tap = this.pendingTap[side];
    this.pendingTap[side] = null;
    if (tap) {
      if (this.anatomyScene.state.peelingMode && !this.anatomyScene.state.examMode) {
        this.actions.onPeelStructure?.(tap.structureId);
        this.markWristDirty();
      } else {
        this.actions.onSelectStructure?.(tap.structureId);
      }
    }
  }

  _updateActiveManipulations() {
    // Promote pending pinch-on-organ to live 6-DoF Organ Grab once hand moves > 2.2 cm
    for (const side of ["left", "right"]) {
      const tap = this.pendingTap[side];
      const h = this.hands[side];
      if (!tap || !tap.canDirectGrab || !h.tracked || !h.pinch.active || this.organGrab) continue;
      const moved = Math.hypot(
        h.pinchPos[0] - tap.startPinchPos[0],
        h.pinchPos[1] - tap.startPinchPos[1],
        h.pinchPos[2] - tap.startPinchPos[2]
      );
      if (moved >= 0.022) {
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
      }
    }

    // Active 6-DoF direct hand organ manipulation
    if (this.organGrab) {
      const h = this.hands[this.organGrab.hand];
      if (h.tracked) {
        this._makeHandWorldMatrix(h, this._tmpM1);
        this._tmpM2.multiplyMatrices(this._tmpM1, this.organGrab.handToPart);
        this.anatomyScene.setDetachedOrganMatrix(this.organGrab.structureId, this._tmpM2, {
          space: "world",
        });
      }
    }

    // Active 2-hand pinch scaling + translation
    if (this.twoPinchScale && this.hands.left.tracked && this.hands.right.tracked) {
      const next = computeTwoHandPinchPose(
        this.twoPinchScale.startLeft,
        this.twoPinchScale.startRight,
        this.hands.left.pinchPos,
        this.hands.right.pinchPos,
        this.twoPinchScale.startScale,
        this.twoPinchScale.startRootPos
      );
      this.anatomyScene.setWorldPose(next.pos, next.scale);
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

  _updateHandMeshes() {
    const zeroMat = this._tmpM3.makeScale(0, 0, 0);
    let jointIdx = 0;
    let boneIdx = 0;

    for (const side of ["left", "right"]) {
      const h = this.hands[side];
      const pinching = h.pinch.active;
      const baseColor = side === "left" ? 0xfde68a : 0xbae6fd;
      const pinchColor = 0x22d3ee;

      for (let i = 0; i < XR_HAND_JOINTS.length; i++, jointIdx++) {
        const p = h.tracked ? h.joints[i] : null;
        if (!p) {
          this.jointMesh.setMatrixAt(jointIdx, zeroMat);
          continue;
        }
        const r = Math.max(0.0055, Math.min(0.016, h.radii[i] * 0.92));
        this._tmpScale.set(r, r, r);
        this._tmpQ1.identity();
        this._tmpM1.compose(p, this._tmpQ1, this._tmpScale);
        this.jointMesh.setMatrixAt(jointIdx, this._tmpM1);
        const highlightTip = pinching && (i === 4 || i === 9);
        this._tmpColor.setHex(highlightTip ? pinchColor : baseColor);
        this.jointMesh.setColorAt(jointIdx, this._tmpColor);
      }

      for (let b = 0; b < XR_HAND_BONES.length; b++, boneIdx++) {
        const [a, c] = XR_HAND_BONES[b];
        const pa = h.tracked ? h.joints[a] : null;
        const pc = h.tracked ? h.joints[c] : null;
        if (!pa || !pc) {
          this.boneMesh.setMatrixAt(boneIdx, zeroMat);
          continue;
        }
        this._tmpV1.addVectors(pa, pc).multiplyScalar(0.5);
        this._tmpV2.subVectors(pc, pa);
        const len = this._tmpV2.length();
        if (len < 1e-4) {
          this.boneMesh.setMatrixAt(boneIdx, zeroMat);
          continue;
        }
        this._tmpV2.divideScalar(len);
        this._tmpQ1.setFromUnitVectors(this._upAxis, this._tmpV2);
        this._tmpScale.set(1, len, 1);
        this._tmpM1.compose(this._tmpV1, this._tmpQ1, this._tmpScale);
        this.boneMesh.setMatrixAt(boneIdx, this._tmpM1);
      }
    }

    this.jointMesh.instanceMatrix.needsUpdate = true;
    if (this.jointMesh.instanceColor) this.jointMesh.instanceColor.needsUpdate = true;
    this.boneMesh.instanceMatrix.needsUpdate = true;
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
        this.organGrab?.hand === side ||
        Boolean(this.twoPinchScale);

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
