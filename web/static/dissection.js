// Pure dissection, explosion, System Spread, and clipping-plane math.
// Kept framework-free so it can be unit-tested directly in Node.js.

export const BODY_BOUNDS = {
  min: [-0.36, 0.0, -0.16],
  max: [0.36, 1.72, 0.16],
};

/**
 * Compute System Spread world offset [dx, dy, dz] for an anatomical system
 * along a curved horizontal arc around the observer at 1:1 scale.
 */
export function computeSystemSpreadOffset(spreadSlot, totalSystems, factor) {
  const t = clamp01(factor);
  if (t <= 0 || totalSystems <= 1) {
    return [0, 0, 0];
  }
  const centered = spreadSlot - (totalSystems - 1) / 2;
  const maxHalfArcRad = (62 * Math.PI) / 180;
  const angle = (centered / Math.max(1, (totalSystems - 1) / 2)) * maxHalfArcRad * t;
  const arcRadius = 1.65;
  const dx = Math.sin(angle) * arcRadius;
  const dz = (Math.cos(angle) - 1.0) * arcRadius * 0.55;
  return [dx, 0, dz];
}

/**
 * Compute per-structure translation offset [dx, dy, dz] for the active dissection mode.
 * Zero geometry rebuilds — fed directly into `BatchedMesh.setMatrixAt`.
 */
export function computeStructureOffset(structure, mode, factor, systemOffset = [0, 0, 0]) {
  const t = clamp01(factor);
  if (mode === "radial" && t > 0) {
    const eg = structure.explode_global || [0, 0, 0];
    return [eg[0] * t, eg[1] * t, eg[2] * t];
  }
  if (mode === "spread" && t > 0) {
    return [systemOffset[0], systemOffset[1], systemOffset[2]];
  }
  return [0, 0, 0];
}

/**
 * Compute clipping plane parameters `{ enabled, normal: [nx, ny, nz], constant, center }`
 * for axis-aligned desktop sectioning.
 */
export function computeClippingPlane(axis, normalizedPos, flip = false) {
  if (!axis || axis === "off") {
    return { enabled: false, normal: [0, 0, 1], constant: 100, center: [0, 0.86, 0] };
  }
  const t = clamp01(normalizedPos);
  const sign = flip ? -1 : 1;
  const midX = 0.5 * (BODY_BOUNDS.min[0] + BODY_BOUNDS.max[0]);
  const midY = 0.5 * (BODY_BOUNDS.min[1] + BODY_BOUNDS.max[1]);
  const midZ = 0.5 * (BODY_BOUNDS.min[2] + BODY_BOUNDS.max[2]);

  if (axis === "x") {
    const x = lerp(BODY_BOUNDS.min[0], BODY_BOUNDS.max[0], t);
    // Keep region where dot(normal, p) + constant >= 0
    return {
      enabled: true,
      normal: [sign, 0, 0],
      constant: -sign * x,
      center: [x, midY, midZ],
    };
  }
  if (axis === "y") {
    const y = lerp(BODY_BOUNDS.min[1], BODY_BOUNDS.max[1], t);
    return {
      enabled: true,
      normal: [0, -sign, 0],
      constant: sign * y,
      center: [midX, y, midZ],
    };
  }
  // axis === "z" (coronal slice)
  const z = lerp(BODY_BOUNDS.min[2], BODY_BOUNDS.max[2], t);
  return {
    enabled: true,
    normal: [0, 0, -sign],
    constant: sign * z,
    center: [midX, midY, z],
  };
}

/**
 * Evaluate visibility for a single anatomical structure given system toggles,
 * hidden set, isolation, and ghosting state.
 */
export function isStructureVisible(structure, state) {
  if (state.isolatedId !== null && state.isolatedId !== undefined) {
    return structure.id === state.isolatedId;
  }
  if (!state.systemVisible.get(structure.system_id)) {
    return false;
  }
  if (state.hiddenIds.has(structure.id)) {
    return false;
  }
  return true;
}

export function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}
