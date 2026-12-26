// Pure dissection, explosion, System Spread, Focus Drill-down, and clipping-plane math.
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
export function computeStructureOffset(
  structure,
  mode,
  factor,
  systemOffset = [0, 0, 0],
  drilldownIds = null
) {
  const t = clamp01(factor);
  if (mode === "drilldown" && t > 0) {
    if (drilldownIds && !drilldownIds.has(structure.id)) {
      return [0, 0, 0];
    }
    const el = structure.explode_local || structure.explode_global || [0, 0, 0];
    return [el[0] * t, el[1] * t, el[2] * t];
  }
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
  const z = lerp(BODY_BOUNDS.min[2], BODY_BOUNDS.max[2], t);
  return {
    enabled: true,
    normal: [0, 0, -sign],
    constant: sign * z,
    center: [midX, midY, z],
  };
}

/**
 * Compute an arbitrary oblique clipping plane passing through `origin` with given unit `normal`.
 * Used for M4 freehand Touch Plus controller sectioning.
 */
export function computeFreehandClippingPlane(origin, normal, flip = false) {
  const len = Math.hypot(normal[0], normal[1], normal[2]) || 1.0;
  const sign = flip ? -1 : 1;
  const nx = (normal[0] / len) * sign;
  const ny = (normal[1] / len) * sign;
  const nz = (normal[2] / len) * sign;
  const constant = -(nx * origin[0] + ny * origin[1] + nz * origin[2]);
  return {
    enabled: true,
    normal: [nx, ny, nz],
    constant,
    center: [origin[0], origin[1], origin[2]],
  };
}

/**
 * Collect the set of structure IDs belonging to a Focus Drill-down target:
 * - Includes the target structure and all recursive logical descendants (`parent_id`).
 * - If the target has no logical children, groups all structures sharing its
 *   `(region_id, system_id)` (capped around the target if large) so local explosion
 *   meaningfully separates the surrounding anatomical sub-assembly.
 */
export function collectDrilldownSet(rootId, structuresById) {
  const root = structuresById.get(rootId);
  const ids = new Set();
  if (!root) return ids;
  ids.add(rootId);

  // Build parent -> children adjacency once
  const childrenMap = new Map();
  for (const s of structuresById.values()) {
    if (s.parent_id !== null && s.parent_id !== undefined) {
      let list = childrenMap.get(s.parent_id);
      if (!list) {
        list = [];
        childrenMap.set(s.parent_id, list);
      }
      list.push(s.id);
    }
  }

  // BFS descendants
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    const children = childrenMap.get(cur);
    if (!children) continue;
    for (const cid of children) {
      if (!ids.has(cid)) {
        ids.add(cid);
        queue.push(cid);
      }
    }
  }

  // Fallback for leaf structures: drill down into their local region+system cluster
  if (ids.size === 1) {
    for (const s of structuresById.values()) {
      if (s.region_id === root.region_id && s.system_id === root.system_id) {
        ids.add(s.id);
      }
    }
  }

  return ids;
}

/**
 * Compute comfortable front-of-viewer framing (`scale` and `rootPos`) for Focus Drill-down
 * so the target group spans ~0.85 m at ~1.05 m directly in front of the viewer.
 */
export function computeDrilldownFraming(
  targetStructures,
  viewerPos = [0, 1.45, 0],
  forwardDir = [0, 0, -1],
  desiredSpan = 0.85,
  distance = 1.05
) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of targetStructures) {
    minX = Math.min(minX, s.bbox_min[0]);
    minY = Math.min(minY, s.bbox_min[1]);
    minZ = Math.min(minZ, s.bbox_min[2]);
    maxX = Math.max(maxX, s.bbox_max[0]);
    maxY = Math.max(maxY, s.bbox_max[1]);
    maxZ = Math.max(maxZ, s.bbox_max[2]);
  }
  if (!Number.isFinite(minX)) {
    return { centroid: [0, 1.0, 0], diag: 0.5, scale: 1.5, rootPos: [0, 0, -1.2] };
  }

  const centroid = [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)];
  const diag = Math.max(0.08, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  const scale = Math.max(1.2, Math.min(4.5, desiredSpan / diag));

  const flen = Math.hypot(forwardDir[0], forwardDir[1], forwardDir[2]) || 1.0;
  const anchor = [
    viewerPos[0] + (forwardDir[0] / flen) * distance,
    viewerPos[1] + (forwardDir[1] / flen) * distance - 0.06,
    viewerPos[2] + (forwardDir[2] / flen) * distance,
  ];
  const rootPos = [
    anchor[0] - centroid[0] * scale,
    anchor[1] - centroid[1] * scale,
    anchor[2] - centroid[2] * scale,
  ];

  return { centroid, diag, scale, rootPos };
}

/**
 * Evaluate visibility for a single anatomical structure given system toggles,
 * hidden set, isolation, and Focus Drill-down state.
 */
export function isStructureVisible(structure, state) {
  if (state.drilldownIds && state.drilldownIds.size > 0) {
    if (state.drilldownHideOthers) {
      return state.drilldownIds.has(structure.id);
    }
    if (state.hiddenIds.has(structure.id)) return false;
    return state.drilldownIds.has(structure.id);
  }
  if (state.isolatedId !== null && state.isolatedId !== undefined) {
    return structure.id === state.isolatedId;
  }
  if (!state.systemVisible.get(structure.system_id)) {
    return false;
  }
  if (state.hiddenIds.has(structure.id)) {
    return false;
  }
  // Hide superficial/deep fascia body envelopes (TissueKind::Fascia == 4) by default
  // so muscles and tendons remain clearly visible unless the user enables Fascia or selects one.
  if (
    state.showFascia === false &&
    structure.primary_tissue === 4 &&
    state.selectedId !== structure.id
  ) {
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
