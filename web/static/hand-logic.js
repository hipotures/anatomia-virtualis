// Pure framework-free WebXR Hand Tracking math, One Euro jitter filter,
// hysteresis pinch / fist / palm-up detectors, stable aim-ray, and 2-hand pinch math.
// Fully unit-testable in Node.js without WebXR hardware.

export const XR_HAND_JOINTS = Object.freeze([
  "wrist",
  "thumb-metacarpal",
  "thumb-phalanx-proximal",
  "thumb-phalanx-distal",
  "thumb-tip",
  "index-finger-metacarpal",
  "index-finger-phalanx-proximal",
  "index-finger-phalanx-intermediate",
  "index-finger-phalanx-distal",
  "index-finger-tip",
  "middle-finger-metacarpal",
  "middle-finger-phalanx-proximal",
  "middle-finger-phalanx-intermediate",
  "middle-finger-phalanx-distal",
  "middle-finger-tip",
  "ring-finger-metacarpal",
  "ring-finger-phalanx-proximal",
  "ring-finger-phalanx-intermediate",
  "ring-finger-phalanx-distal",
  "ring-finger-tip",
  "pinky-finger-metacarpal",
  "pinky-finger-phalanx-proximal",
  "pinky-finger-phalanx-intermediate",
  "pinky-finger-phalanx-distal",
  "pinky-finger-tip",
]);

// Bone segment index pairs into XR_HAND_JOINTS for compact 1-draw-call InstancedMesh rendering.
export const XR_HAND_BONES = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 4], // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8], [8, 9], // Index
  [0, 10], [10, 11], [11, 12], [12, 13], [13, 14], // Middle
  [0, 15], [15, 16], [16, 17], [17, 18], [18, 19], // Ring
  [0, 20], [20, 21], [21, 22], [22, 23], [23, 24], // Pinky
]);

export const PINCH_ENGAGE_M = 0.022; // 22 mm engage threshold
export const PINCH_RELEASE_M = 0.035; // 35 mm release threshold (hysteresis)

export const FIST_ENGAGE_M = 0.095;
export const FIST_RELEASE_M = 0.118;

export const PALM_UP_ENGAGE_DOT = 0.56;
export const PALM_UP_RELEASE_DOT = 0.38;

function smoothingAlpha(cutoffHz, dtSec) {
  const tau = 1.0 / (2.0 * Math.PI * Math.max(1e-3, cutoffHz));
  return 1.0 / (1.0 + tau / Math.max(1e-4, dtSec));
}

/**
 * 3D One Euro Filter (Casiez et al., 2012) for optical hand-tracking stability:
 * strongly damps 2-4 mm optical jitter at rest while preserving crisp responsiveness
 * during fast organ-manipulation or pinch movements.
 */
export class OneEuroFilter3D {
  constructor({ minCutoff = 1.8, beta = 0.055, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this._x = null;
    this._dx = [0, 0, 0];
  }

  reset() {
    this._x = null;
    this._dx = [0, 0, 0];
  }

  filter(pos, dtSec) {
    if (!this._x || !Number.isFinite(dtSec) || dtSec <= 0) {
      this._x = [pos[0], pos[1], pos[2]];
      this._dx = [0, 0, 0];
      return [pos[0], pos[1], pos[2]];
    }
    const clampedDt = Math.max(1 / 240, Math.min(0.2, dtSec));
    const aD = smoothingAlpha(this.dCutoff, clampedDt);
    let speedSq = 0;
    for (let i = 0; i < 3; i++) {
      const rawDeriv = (pos[i] - this._x[i]) / clampedDt;
      this._dx[i] = this._dx[i] + aD * (rawDeriv - this._dx[i]);
      speedSq += this._dx[i] * this._dx[i];
    }
    const speed = Math.sqrt(speedSq);
    const cutoff = this.minCutoff + this.beta * speed;
    const aX = smoothingAlpha(cutoff, clampedDt);
    for (let i = 0; i < 3; i++) {
      this._x[i] = this._x[i] + aX * (pos[i] - this._x[i]);
    }
    return [this._x[0], this._x[1], this._x[2]];
  }
}

/**
 * Hysteresis pinch detector eliminating chatter during thumb-to-finger pinches.
 */
export class PinchDetector {
  constructor(engageM = PINCH_ENGAGE_M, releaseM = PINCH_RELEASE_M) {
    this.engageM = engageM;
    this.releaseM = releaseM;
    this.active = false;
  }

  reset() {
    this.active = false;
  }

  update(thumbPos, fingerPos) {
    if (!thumbPos || !fingerPos) {
      const ended = this.active;
      this.active = false;
      return { active: false, justStarted: false, justEnded: ended, distance: Infinity, strength: 0 };
    }
    const dist = Math.hypot(
      thumbPos[0] - fingerPos[0],
      thumbPos[1] - fingerPos[1],
      thumbPos[2] - fingerPos[2]
    );
    const prev = this.active;
    if (!prev && dist <= this.engageM) {
      this.active = true;
    } else if (prev && dist >= this.releaseM) {
      this.active = false;
    }
    const strength = Math.max(
      0,
      Math.min(1, 1 - (dist - this.engageM) / Math.max(0.01, this.releaseM * 1.8 - this.engageM))
    );
    return {
      active: this.active,
      justStarted: !prev && this.active,
      justEnded: prev && !this.active,
      distance: dist,
      strength,
    };
  }
}

/**
 * Detect whether the palm interior faces the user's head (triggers Wrist Dock).
 */
export function detectPalmFacingHead(wristPos, palmNormal, headPos, wasFacing = false) {
  if (!wristPos || !palmNormal || !headPos) return false;
  const vx = headPos[0] - wristPos[0];
  const vy = headPos[1] - wristPos[1];
  const vz = headPos[2] - wristPos[2];
  const len = Math.hypot(vx, vy, vz);
  if (len < 0.08 || len > 1.1) return false;
  const dot = (palmNormal[0] * vx + palmNormal[1] * vy + palmNormal[2] * vz) / len;
  return wasFacing ? dot >= PALM_UP_RELEASE_DOT : dot >= PALM_UP_ENGAGE_DOT;
}

/**
 * Detect closed fist from average fingertip-to-wrist distance (with hysteresis).
 * Used to toggle Freeze on the palm-guided Freehand Clipping Plane.
 */
export function detectFist(wristPos, fingerTips, wasFist = false) {
  if (!wristPos || !fingerTips || fingerTips.length < 4) return false;
  let sum = 0;
  for (const tip of fingerTips) {
    sum += Math.hypot(tip[0] - wristPos[0], tip[1] - wristPos[1], tip[2] - wristPos[2]);
  }
  const avg = sum / fingerTips.length;
  return wasFist ? avg <= FIST_RELEASE_M : avg <= FIST_ENGAGE_M;
}

/**
 * Compute a stable hand aim ray rooted between wrist and index knuckle so pinching
 * thumb + index finger does not deflect the cursor off small UI targets.
 */
export function computeHandRay(wristPos, indexProxPos, headPos = null) {
  if (!wristPos || !indexProxPos) return null;
  let ox = indexProxPos[0];
  let oy = indexProxPos[1];
  let oz = indexProxPos[2];
  let dx = indexProxPos[0] - wristPos[0];
  let dy = indexProxPos[1] - wristPos[1];
  let dz = indexProxPos[2] - wristPos[2];

  // Blend slightly with shoulder-to-hand vector (Quest OS style aim stabilization)
  if (headPos) {
    const shX = headPos[0];
    const shY = headPos[1] - 0.24;
    const shZ = headPos[2];
    const hx = ox - shX;
    const hy = oy - shY;
    const hz = oz - shZ;
    const hLen = Math.hypot(hx, hy, hz) || 1;
    const wLen = Math.hypot(dx, dy, dz) || 1;
    dx = (dx / wLen) * 0.55 + (hx / hLen) * 0.45;
    dy = (dy / wLen) * 0.55 + (hy / hLen) * 0.45;
    dz = (dz / wLen) * 0.55 + (hz / hLen) * 0.45;
  }

  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return null;
  return {
    origin: [ox, oy, oz],
    dir: [dx / len, dy / len, dz / len],
  };
}

/**
 * Compute continuous 2-hand pinch scaling + translation around midpoint pivot.
 */
export function computeTwoHandPinchPose(
  startLeft,
  startRight,
  curLeft,
  curRight,
  startScale,
  startRootPos,
  minScale = 0.25,
  maxScale = 3.5
) {
  const startDist = Math.max(
    0.06,
    Math.hypot(
      startRight[0] - startLeft[0],
      startRight[1] - startLeft[1],
      startRight[2] - startLeft[2]
    )
  );
  const curDist = Math.max(
    0.04,
    Math.hypot(curRight[0] - curLeft[0], curRight[1] - curLeft[1], curRight[2] - curLeft[2])
  );
  const nextScale = Math.max(minScale, Math.min(maxScale, startScale * (curDist / startDist)));
  const ratio = nextScale / Math.max(1e-4, startScale);

  const startMid = [
    0.5 * (startLeft[0] + startRight[0]),
    0.5 * (startLeft[1] + startRight[1]),
    0.5 * (startLeft[2] + startRight[2]),
  ];
  const curMid = [
    0.5 * (curLeft[0] + curRight[0]),
    0.5 * (curLeft[1] + curRight[1]),
    0.5 * (curLeft[2] + curRight[2]),
  ];

  const pos = [
    (startRootPos[0] - startMid[0]) * ratio + curMid[0],
    (startRootPos[1] - startMid[1]) * ratio + curMid[1],
    (startRootPos[2] - startMid[2]) * ratio + curMid[2],
  ];

  return { scale: nextScale, pos };
}

/**
 * Compute 1-hand pinch body grab translation + horizontal yaw rotation with strict
 * `y >= 0` physical floor clamp (allowing upward lift above the floor).
 */
export function computeOneHandBodyGrabPose(
  startHandPos,
  curHandPos,
  startHandYaw,
  curHandYaw,
  startRootPos,
  startRootYaw,
  { minFootLocalY = 0, floorYOffset = 0, scale = 1.0, yawGain = 1.15 } = {}
) {
  const dx = curHandPos[0] - startHandPos[0];
  const dy = curHandPos[1] - startHandPos[1];
  const dz = curHandPos[2] - startHandPos[2];
  let dYaw = (curHandYaw || 0) - (startHandYaw || 0);
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  const floorY = (Number(floorYOffset) || 0) - (Number(minFootLocalY) || 0) * Math.max(0.1, Number(scale) || 1.0);
  const rawY = startRootPos[1] + dy;
  return {
    pos: [startRootPos[0] + dx, Math.max(floorY, rawY), startRootPos[2] + dz],
    yaw: (startRootYaw || 0) + dYaw * yawGain,
    clampedToFloor: rawY < floorY,
  };
}

/**
 * Compute pinch indicator ring geometry state between thumb-tip and index-finger-tip
 * so the user always sees crisp visual feedback in both VR and MR passthrough.
 */
export function computePinchRingState(thumbTip, indexTip, pinchActive = false) {
  if (!thumbTip || !indexTip) {
    return { visible: false, pos: [0, 0, 0], progress: 0, radius: 0.022 };
  }
  const dx = thumbTip[0] - indexTip[0];
  const dy = thumbTip[1] - indexTip[1];
  const dz = thumbTip[2] - indexTip[2];
  const dist = Math.hypot(dx, dy, dz);
  const showDist = 0.068;
  const visible = pinchActive || dist <= showDist;
  const progress = pinchActive
    ? 1.0
    : Math.max(0, Math.min(1, 1 - (dist - PINCH_ENGAGE_M) / (showDist - PINCH_ENGAGE_M)));
  const radius = pinchActive ? 0.0085 : 0.022 - progress * 0.012;
  return {
    visible,
    pos: [
      0.5 * (thumbTip[0] + indexTip[0]),
      0.5 * (thumbTip[1] + indexTip[1]),
      0.5 * (thumbTip[2] + indexTip[2]),
    ],
    distance: dist,
    progress,
    radius,
  };
}

/**
 * Compute center, orthonormal axes `[xAxis, yAxis, zAxis]`, and dimensions `[width, thickness, length]`
 * for a lightweight palm hull depth-occluder spanning wrist -> MCP knuckles (index..pinky).
 */
export function computePalmHullTransform(wrist, indexMcp, middleMcp, ringMcp, pinkyMcp) {
  if (!wrist || !indexMcp || !pinkyMcp) return null;
  const midMcp = middleMcp || [
    0.5 * (indexMcp[0] + pinkyMcp[0]),
    0.5 * (indexMcp[1] + pinkyMcp[1]),
    0.5 * (indexMcp[2] + pinkyMcp[2]),
  ];
  const center = [
    0.5 * (wrist[0] + midMcp[0]),
    0.5 * (wrist[1] + midMcp[1]),
    0.5 * (wrist[2] + midMcp[2]),
  ];
  // Z axis: wrist -> middle MCP (palm length)
  let zx = midMcp[0] - wrist[0];
  let zy = midMcp[1] - wrist[1];
  let zz = midMcp[2] - wrist[2];
  const zLen = Math.hypot(zx, zy, zz);
  if (zLen < 0.02) return null;
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;

  // X axis: pinky MCP -> index MCP (palm width), orthogonalized against Z
  let xx = indexMcp[0] - pinkyMcp[0];
  let xy = indexMcp[1] - pinkyMcp[1];
  let xz = indexMcp[2] - pinkyMcp[2];
  const rawWidth = Math.hypot(xx, xy, xz);
  if (rawWidth < 0.02) return null;
  const dotXZ = xx * zx + xy * zy + xz * zz;
  xx -= dotXZ * zx;
  xy -= dotXZ * zy;
  xz -= dotXZ * zz;
  const xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-4) return null;
  xx /= xLen;
  xy /= xLen;
  xz /= xLen;

  // Y axis: Z x X (palm thickness normal)
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  // Slight padding (1.18x width, 1.12x length, 2.8 cm thickness) fills inter-metacarpal gaps cleanly
  const width = Math.max(0.065, Math.min(0.13, rawWidth * 1.24));
  const length = Math.max(0.065, Math.min(0.14, zLen * 1.15));
  const thickness = 0.028;

  return {
    center,
    xAxis: [xx, xy, xz],
    yAxis: [yx, yy, yz],
    zAxis: [zx, zy, zz],
    scale: [width, thickness, length],
  };
}
