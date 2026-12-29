// Pure dissection, explosion, Local Explode, dynamic Gallery/Carousel Spread,
// Focus Drill-down, anatomical table pose, layer visibility, and clipping-plane math.
// Kept framework-free so it can be unit-tested directly in Node.js.

export const BODY_BOUNDS = {
  min: [-0.36, 0.0, -0.16],
  max: [0.36, 1.72, 0.16],
};

export const DISSECTION_LAYERS = Object.freeze([
  { id: 0, en: "Skeleton", pl: "Kościec" },
  { id: 1, en: "Joints & Ligaments", pl: "Stawy i więzadła" },
  { id: 2, en: "Viscera & CNS", pl: "Narządy i OUN" },
  { id: 3, en: "Vessels & Nerves", pl: "Naczynia i nerwy" },
  { id: 4, en: "Deep Muscles", pl: "Mięśnie głębokie" },
  { id: 5, en: "Superficial Muscles", pl: "Mięśnie powierzchowne" },
  { id: 6, en: "Fascia & Adipose", pl: "Powięzie i tłuszcz" },
]);

/**
 * Legacy arc offset kept for compatibility with existing callers/tests.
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
 * Dynamic bounding-box-aware Spread layout (`gallery` or `carousel`) eliminating
 * system overlap across 0, 1, or N visible anatomical systems.
 *
 * `visibleSystems`: array of `{ id, width }` (width in meters from live system AABB).
 * Returns `Map<systemId, [dx, dy, dz]>`.
 */
export function computeDynamicSpreadOffsets(
  visibleSystems,
  factor,
  { layout = "gallery", activeSystemId = null, gapMeters = 0.24, wrapCarousel = false, focus = null } = {}
) {
  const out = new Map();
  const t = clamp01(factor);
  const n = visibleSystems.length;
  if (n === 0) return out;
  if (n === 1 || t <= 0) {
    for (const s of visibleSystems) out.set(s.id, [0, 0, 0]);
    return out;
  }

  // In a room, wrap the row around the active system instead of pushing its far end through a wall.
  if (layout === "carousel" && wrapCarousel) {
    const active = visibleSystems.findIndex(s => s.id === activeSystemId);
    if (active >= 0) {
      const start = (active - Math.floor(n / 2) + n) % n;
      visibleSystems = visibleSystems.slice(start).concat(visibleSystems.slice(0, start));
    }
  }

  // Compute cumulative non-overlapping horizontal centers from real system widths.
  const widths = visibleSystems.map((s) => Math.max(0.42, Number.isFinite(s.width) ? s.width : 0.68));
  const positions = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    positions[i] = positions[i - 1] + 0.5 * widths[i - 1] + gapMeters + 0.5 * widths[i];
  }

  const totalSpan = positions[n - 1];
  let centerShift = totalSpan * 0.5;
  // Traverse the whole row at a steady speed, including across unequal widths.
  if (focus) {
    const x = totalSpan * clamp01(focus.progress);
    centerShift += (x - centerShift) * focus.amount;
  }
  if (layout === "carousel" && activeSystemId) {
    const activeIdx = visibleSystems.findIndex((s) => s.id === activeSystemId);
    if (activeIdx >= 0) {
      centerShift = positions[activeIdx];
    }
  }

  for (let i = 0; i < n; i++) {
    const xRaw = positions[i] - centerShift;
    const dx = xRaw * t;
    // Gentle concave bow toward viewer in gallery; in carousel push non-active systems slightly back.
    const distNorm = totalSpan > 0.01 ? Math.abs(xRaw) / Math.max(1.0, totalSpan * 0.5) : 0;
    let dz =
      layout === "carousel"
        ? -Math.min(1.4, distNorm * 0.85) * t
        : -Math.min(0.65, distNorm * distNorm * 0.42) * t;
    if (focus) {
      const depth = focus.advance - 1.2 * (1 - Math.exp(-xRaw * xRaw));
      dz += (depth * t - dz) * focus.amount;
    }
    out.set(visibleSystems[i].id, [dx, 0, dz]);
  }
  return out;
}

/**
 * Exact squared distance from a 3D point to an axis-aligned bounding box.
 * Returns 0 when the point lies inside the box.
 */
export function pointToAabbDistSq(point, min, max) {
  const dx = point[0] < min[0] ? min[0] - point[0] : point[0] > max[0] ? point[0] - max[0] : 0;
  const dy = point[1] < min[1] ? min[1] - point[1] : point[1] > max[1] ? point[1] - max[1] : 0;
  const dz = point[2] < min[2] ? min[2] - point[2] : point[2] > max[2] ? point[2] - max[2] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Collect visible, unlocked structures in the same `dissection_layer` as `anchorId`
 * whose bounding box lies within `radiusMeters` of `hitPointLocal`.
 * Uses AABB distance (not centroid) so long muscles, fasciae, and ribs near the
 * click are peeled consistently without a centroid trap.
 */
export function collectWindowPeelSet(
  anchorId,
  hitPointLocal,
  structuresById,
  isVisibleFn,
  isLockedFn = () => false,
  radiusMeters = 0.06
) {
  const anchor = structuresById.get(anchorId);
  const ids = [];
  if (!anchor || isLockedFn(anchorId)) return ids;
  ids.push(anchorId);
  if (!hitPointLocal) return ids;

  const targetLayer =
    typeof anchor.dissection_layer === "number"
      ? anchor.dissection_layer
      : anchor.layer_depth ?? 3;
  const rSq = radiusMeters * radiusMeters;

  for (const s of structuresById.values()) {
    if (s.id === anchorId) continue;
    if (isLockedFn(s.id)) continue;
    const layer = typeof s.dissection_layer === "number" ? s.dissection_layer : s.layer_depth ?? 3;
    if (layer !== targetLayer) continue;
    if (!isVisibleFn(s)) continue;
    if (!s.bbox_min || !s.bbox_max) continue;
    if (pointToAabbDistSq(hitPointLocal, s.bbox_min, s.bbox_max) <= rSq) {
      ids.push(s.id);
    }
  }
  return ids;
}

/**
 * Collect the logical `parent_id` subtree for a structure (verified against Z-Anatomy:
 * 107 trees, max 67 nodes — primarily arterial/venous and nerve trees).
 * - If the structure has descendants, returns itself + all descendants.
 * - Else if it belongs to a parent tree, returns that parent's subtree.
 * - Else returns `[structureId]`.
 */
export function collectParentBranchSet(structureId, structuresById) {
  const start = structuresById.get(structureId);
  if (!start) return [];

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

  let rootId = structureId;
  if (!childrenMap.has(structureId) && start.parent_id !== null && start.parent_id !== undefined && structuresById.has(start.parent_id)) {
    rootId = start.parent_id;
  }

  const out = [];
  const visited = new Set([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    out.push(cur);
    const ch = childrenMap.get(cur);
    if (!ch) continue;
    for (const cid of ch) {
      if (!visited.has(cid)) {
        visited.add(cid);
        queue.push(cid);
      }
    }
  }
  return out;
}

/**
 * Collect all visible, unlocked structures sharing `(region_id, system_id, dissection_layer)`
 * with `anchorId`. Ideal for flat Z-Anatomy systems like muscles/bursae/fasciae.
 */
export function collectRegionLayerSet(anchorId, structuresById, isVisibleFn, isLockedFn = () => false) {
  const anchor = structuresById.get(anchorId);
  if (!anchor) return [];
  const targetLayer =
    typeof anchor.dissection_layer === "number"
      ? anchor.dissection_layer
      : anchor.layer_depth ?? 3;
  const ids = [];
  for (const s of structuresById.values()) {
    if (s.region_id !== anchor.region_id || s.system_id !== anchor.system_id) continue;
    const layer = typeof s.dissection_layer === "number" ? s.dissection_layer : s.layer_depth ?? 3;
    if (layer !== targetLayer) continue;
    if (isLockedFn(s.id)) continue;
    if (!isVisibleFn(s)) continue;
    ids.push(s.id);
  }
  return ids;
}

/**
 * Collect structures belonging to a Local Explode neighborhood around `anchorId`
 * (within `radiusMeters` of the anchor centroid, capped so the rest of the body stays still).
 */
export function collectLocalExplodeSet(anchorId, structuresById, radiusMeters = 0.24) {
  const anchor = structuresById.get(anchorId);
  const ids = new Set();
  if (!anchor) return { ids, center: [0, 0.9, 0] };

  const ax = anchor.centroid[0];
  const ay = anchor.centroid[1];
  const az = anchor.centroid[2];
  const rSq = radiusMeters * radiusMeters;

  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const s of structuresById.values()) {
    const dx = s.centroid[0] - ax;
    const dy = s.centroid[1] - ay;
    const dz = s.centroid[2] - az;
    if (dx * dx + dy * dy + dz * dz <= rSq || s.id === anchorId) {
      ids.add(s.id);
      sx += s.centroid[0];
      sy += s.centroid[1];
      sz += s.centroid[2];
    }
  }
  const count = Math.max(1, ids.size);
  return { ids, center: [sx / count, sy / count, sz / count] };
}

/**
 * Compute Local Explode translation offset [dx, dy, dz] away from local cluster center.
 */
export function computeLocalExplodeOffset(structure, localCenter, factor, amplitude = 0.26) {
  const t = clamp01(factor);
  if (t <= 0) return [0, 0, 0];
  const dx = structure.centroid[0] - localCenter[0];
  const dy = structure.centroid[1] - localCenter[1];
  const dz = structure.centroid[2] - localCenter[2];
  const len = Math.hypot(dx, dy, dz);
  const layerBoost = 0.55 + (structure.dissection_layer ?? structure.layer_depth ?? 2) * 0.14;
  if (len < 1e-4) {
    return [0, 0, amplitude * 0.45 * layerBoost * t];
  }
  const scale = (amplitude * layerBoost * t) / len;
  return [dx * scale, dy * scale, dz * scale];
}

/**
 * Compute world pose (`position`, `rotation` Euler XYZ, `cameraTarget`, `cameraDistance`)
 * for anatomical table stances: `standing`, `supine` (on back), or `prone` (face down).
 *
 * When `useTableAnchor` is true (Theatrum), aligns the recumbent body cleanly onto the
 * real dissection table slab (`position: [2.58, 0.85, -0.58], yaw: -0.32`).
 */
export function computeBodyPoseTransform(pose, tableTopAnchor = null, useTableAnchor = false) {
  const midY = 0.5 * (BODY_BOUNDS.min[1] + BODY_BOUNDS.max[1]); // 0.86 m
  const halfDepth = 0.14; // half anterior-posterior torso depth

  if (pose !== "supine" && pose !== "prone") {
    return {
      pose: "standing",
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      cameraTarget: [0, 0.88, 0],
      cameraDistance: 2.45,
      cameraYaw: 0,
      cameraPitch: 0.08,
    };
  }

  // Body standing has head at +Y (1.72), feet at Y=0, face toward +Z.
  // Supine (face up, +Y): rotate X by -PI/2 -> local +Y maps to -Z, local +Z maps to +Y.
  // Prone  (face down, -Y): rotate X by +PI/2 -> local +Y maps to +Z, local +Z maps to -Y.
  const rx = pose === "supine" ? -Math.PI / 2 : Math.PI / 2;

  if (useTableAnchor && tableTopAnchor) {
    const [tx, ty, tz] = tableTopAnchor.position;
    const yaw = tableTopAnchor.yaw || 0;
    // Shift along rotated table long axis so body midpoint (local y = 0.86) sits at table center (tx, tz).
    // Local (0, midY, 0) rotated by rx then yaw:
    // After rx = -PI/2: (0, 0, -midY). After ry = yaw: (-midY * sin(yaw), 0, -midY * cos(yaw)).
    // After rx = +PI/2: (0, 0, +midY). After ry = yaw: (+midY * sin(yaw), 0, +midY * cos(yaw)).
    const signZ = pose === "supine" ? -1 : 1;
    const offX = signZ * midY * Math.sin(yaw);
    const offZ = signZ * midY * Math.cos(yaw);
    return {
      pose,
      position: [tx - offX, ty + halfDepth, tz - offZ],
      rotation: [rx, yaw, 0],
      order: "YXZ",
      cameraTarget: [tx, ty + halfDepth, tz],
      cameraDistance: 2.1,
      cameraYaw: yaw - Math.PI * 0.48,
      cameraPitch: 0.58,
    };
  }

  // Studio centered horizontal exam height (0.85 m table plane)
  const signZ = pose === "supine" ? 1 : -1;
  return {
    pose,
    position: [0, 0.85 + halfDepth, signZ * midY],
    rotation: [rx, 0, 0],
    order: "YXZ",
    cameraTarget: [0, 0.85 + halfDepth, 0],
    cameraDistance: 2.25,
    cameraYaw: 0.75,
    cameraPitch: 0.55,
  };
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
  drilldownIds = null,
  localExplode = null
) {
  const t = clamp01(factor);
  if (mode === "local_explode" && t > 0 && localExplode?.ids?.has(structure.id)) {
    return computeLocalExplodeOffset(structure, localExplode.center, t);
  }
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
 *   `(region_id, system_id)` so local explosion meaningfully separates the sub-assembly.
 */
export function collectDrilldownSet(rootId, structuresById) {
  const root = structuresById.get(rootId);
  const ids = new Set();
  if (!root) return ids;
  ids.add(rootId);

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
 * Compute comfortable front-of-viewer framing (`scale` and `rootPos`) for Focus Drill-down.
 */
export function computeDrilldownFraming(
  targetStructures,
  viewerPos = [0, 1.45, 0],
  forwardDir = [0, 0, -1],
  desiredSpan = 0.55,
  distance = 0.95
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
    return { centroid: [0, 1.0, 0], diag: 0.5, scale: 1.25, rootPos: [0, 0, -1.2] };
  }

  const centroid = [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)];
  const diag = Math.max(0.12, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  // Cap inspection scale to a sane range (~0.45-0.65 m target organ span, max 3.0x)
  const scale = Math.max(1.0, Math.min(3.0, desiredSpan / diag));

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

// Use the original structure label. A musculocutaneous trunk is not a
// cutaneous branch, and translated display names can change with language.
export function isCutaneousNerve(structure) {
  return structure?.system_id === "nervous" && structure.primary_tissue === 16 &&
    /\bcutaneous\b/i.test(structure.za_name);
}

/**
 * Evaluate visibility for a single anatomical structure using explicit filter precedence:
 * 1. Focus Drill-down set
 * 2. Single-structure Isolate
 * 3. System visibility toggle
 * 4. Explicit hidden set (peeled/hidden structures)
 * 5. Anatomical dissection layer slider (`maxDissectionLayer`, protecting locked/selected structures)
 * 6. Fascia and cutaneous nerve switches, with selection and lock overrides
 */
export function isStructureVisible(structure, state) {
  if (state.compareIds) return state.compareIds.has(structure.id);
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
  const isLocked = state.lockedIds?.has(structure.id) || false;
  const isSelected = state.selectedId === structure.id;

  if (
    typeof state.maxDissectionLayer === "number" &&
    state.maxDissectionLayer < 6 &&
    !isLocked &&
    !isSelected
  ) {
    const layer =
      typeof structure.dissection_layer === "number"
        ? structure.dissection_layer
        : structure.layer_depth ?? 3;
    if (layer > state.maxDissectionLayer) {
      return false;
    }
  }

  if (state.hideCutaneous && !isSelected && !isLocked && isCutaneousNerve(structure)) return false;
  if (state.showFascia === false && structure.primary_tissue === 4 && !isSelected && !isLocked) {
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

// Allow for the tissue shader's 1.9 mm strand expansion at 0.25x hand scale
// with the shortest height preset. Split planes use body-local metres.
export const SPLIT_MARGIN = 0.008;
export const STATIC_CUT_MARGIN = 0.00025;

// Only called for structures whose bounds overlap the split. Mark vertices
// once, then preserve winding and source order in each half. Crossing triangles
// stay in both index buffers for exact GPU clipping as the halves move apart.
export function appendSplitTriangles(indices, positions, range, plane, sides, a, b, offsets) {
  const { x, y, z } = plane.normal;
  const margin = range.cutMargin ?? SPLIT_MARGIN;
  const end = range.vertexStart + range.vertexCount;
  for (let i = range.vertexStart; i < end; i++) {
    const p = i * 3;
    const d = x * positions[p] + y * positions[p + 1] + z * positions[p + 2] + plane.constant;
    sides[i] = d > margin ? 1 : d < -margin ? 2 : 3;
  }
  let ia = offsets.a, ib = offsets.b;
  for (let i = 0; i < indices.length; i += 3) {
    const u = indices[i], v = indices[i + 1], w = indices[i + 2];
    const mask = sides[u] | sides[v] | sides[w];
    if (mask & 1) {
      a[ia++] = u;
      a[ia++] = v;
      a[ia++] = w;
    }
    if (mask & 2) {
      b[ib++] = u;
      b[ib++] = v;
      b[ib++] = w;
    }
  }
  offsets.a = ia;
  offsets.b = ib;
}
