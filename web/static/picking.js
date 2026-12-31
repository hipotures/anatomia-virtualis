// Two-level spatial AABB raycast accelerator (`AnatomyPicker`) for GPU-batched
// `THREE.BatchedMesh` anatomy scenes.
//
// Design:
// - Transforms incoming world ray into `rootGroup` local space once, so whole-body
//   grab/scale/rotation requires zero AABB rebuilds.
// - Level 1 tests per-system AABBs; Level 2 tests per-structure AABBs and sorts
//   candidates ascending by entry distance (`tMin`, clamped to 0 when ray starts inside).
// - Level 3 runs Three.js triangle tests on surviving face blocks, including the
//   displayed strand offsets. Clipped faces never hide a deeper valid hit.

import { MAX_STRAND_OFFSET, strandOffset } from "./materials.js";

// Each inverse transform row maps a world-space displacement onto one local
// axis. The longest row conservatively covers all axes, including nonuniform scale.
function strandPadding(inverseLinear) {
  const m = inverseLinear.elements;
  return MAX_STRAND_OFFSET * Math.sqrt(Math.max(
    m[0] ** 2 + m[3] ** 2 + m[6] ** 2,
    m[1] ** 2 + m[4] ** 2 + m[7] ** 2,
    m[2] ** 2 + m[5] ** 2 + m[8] ** 2
  ));
}

/**
 * Pure ray-AABB slab intersection returning entry distance `tMin >= 0` or `-1` on miss.
 * Returns `0` when the ray origin lies inside the box.
 */
export function intersectRayAabb(ox, oy, oz, invDx, invDy, invDz, minX, minY, minZ, maxX, maxY, maxZ, maxDist, pad = 0) {
  let enter = 0;
  let exit = maxDist;
  for (let axis = 0; axis < 3; axis++) {
    const o = axis === 0 ? ox : axis === 1 ? oy : oz;
    const inv = axis === 0 ? invDx : axis === 1 ? invDy : invDz;
    const min = (axis === 0 ? minX : axis === 1 ? minY : minZ) - pad;
    const max = (axis === 0 ? maxX : axis === 1 ? maxY : maxZ) + pad;
    if (!Number.isFinite(inv)) {
      if (o < min || o > max) return -1;
      continue;
    }
    const a = (min - o) * inv, b = (max - o) * inv;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (enter > exit) return -1;
  }
  return enter;
}

export class AnatomyPicker {
  constructor(THREE) {
    this.THREE = THREE;
    this._systemBuckets = new Map(); // systemId -> bucket
    this._triangle = new THREE.Triangle();
    this._viewMat = new THREE.Matrix4();
    this._invLinear = new THREE.Matrix3();
    this._invRootMat = new THREE.Matrix4();
    this._localRay = new THREE.Ray();
    this._partRay = new THREE.Ray();
    this._invPartMat = new THREE.Matrix4();
    this._partMat = new THREE.Matrix4();
    this._tmpBox = new THREE.Box3();
    this._tmpPoint = new THREE.Vector3();
    this._tmpNormal = new THREE.Vector3();
    this._normalMat = new THREE.Matrix3();
    this._worldMat = new THREE.Matrix4();
    this._candidates = [];
    this._pickSamples = [];
    this.pickMsP95 = 0;
    this.version = 0;
  }

  /**
   * Register/rebuild a system's base per-structure geometry bounds when its shard mounts.
   */
  registerSystem(systemId, rec) {
    const count = rec.partsByBatchIndex.size;
    const structureIds = new Uint32Array(count);
    const instanceIds = new Uint32Array(count);
    const baseBounds = new Float32Array(count * 6);
    const liveBounds = new Float32Array(count * 6);
    const visibleFlags = new Uint8Array(count);
    const geometries = new Array(count);

    let idx = 0;
    for (const [instanceId, structId] of rec.partsByBatchIndex.entries()) {
      const geo = rec.partGeometries.get(structId);
      if (!geo) continue;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      structureIds[idx] = structId;
      instanceIds[idx] = instanceId;
      geometries[idx] = geo;
      visibleFlags[idx] = 1;
      const o = idx * 6;
      baseBounds[o] = bb.min.x;
      baseBounds[o + 1] = bb.min.y;
      baseBounds[o + 2] = bb.min.z;
      baseBounds[o + 3] = bb.max.x;
      baseBounds[o + 4] = bb.max.y;
      baseBounds[o + 5] = bb.max.z;
      liveBounds[o] = bb.min.x;
      liveBounds[o + 1] = bb.min.y;
      liveBounds[o + 2] = bb.min.z;
      liveBounds[o + 3] = bb.max.x;
      liveBounds[o + 4] = bb.max.y;
      liveBounds[o + 5] = bb.max.z;
      idx += 1;
    }

    const bucket = {
      systemId,
      count: idx,
      structureIds,
      instanceIds,
      baseBounds,
      liveBounds,
      visibleFlags,
      geometries,
      sysMinX: Infinity,
      sysMinY: Infinity,
      sysMinZ: Infinity,
      sysMaxX: -Infinity,
      sysMaxY: -Infinity,
      sysMaxZ: -Infinity,
      systemVisible: true,
      dirty: true,
    };
    this._systemBuckets.set(systemId, bucket);
    this.version += 1;
  }

  removeSystem(systemId) {
    this._systemBuckets.delete(systemId);
    this.version += 1;
  }

  // Invalidate cached rays and depth stacks without rebuilding unchanged bounds.
  clipChanged() {
    this.version++;
  }

  markDirty(systemId = null) {
    this.version += 1;
    if (systemId) {
      const b = this._systemBuckets.get(systemId);
      if (b) b.dirty = true;
      return;
    }
    for (const b of this._systemBuckets.values()) {
      b.dirty = true;
    }
  }

  /**
   * Synchronize live AABBs in `rootGroup` local space for any dirty system bucket.
   * Pure translation instance matrices use a fast O(1) shift; rotated/scaled instance
   * matrices fall back to exact Box3.applyMatrix4.
   */
  _syncBucket(bucket, rec) {
    if (!bucket.dirty) return;
    bucket.dirty = false;

    const batched = rec?.batchedMesh;
    bucket.systemVisible = Boolean(batched && (rec.systemShown ?? batched.visible));
    if (!bucket.systemVisible) {
      bucket.sysMinX = Infinity;
      return;
    }

    let sMinX = Infinity;
    let sMinY = Infinity;
    let sMinZ = Infinity;
    let sMaxX = -Infinity;
    let sMaxY = -Infinity;
    let sMaxZ = -Infinity;

    const { count, instanceIds, baseBounds, liveBounds, visibleFlags } = bucket;
    const mat = this._partMat;

    for (let i = 0; i < count; i++) {
      const instId = instanceIds[i];
      const vis = batched.getVisibleAt(instId) ? 1 : 0;
      visibleFlags[i] = vis;
      if (!vis) continue;

      batched.getMatrixAt(instId, mat);
      const e = mat.elements;
      const o = i * 6;
      let minX;
      let minY;
      let minZ;
      let maxX;
      let maxY;
      let maxZ;

      // Fast path for pure translation matrices (assembled, radial, spread, drilldown)
      const isPureTranslation =
        e[0] === 1 &&
        e[5] === 1 &&
        e[10] === 1 &&
        e[1] === 0 &&
        e[2] === 0 &&
        e[4] === 0 &&
        e[6] === 0 &&
        e[8] === 0 &&
        e[9] === 0;

      if (isPureTranslation) {
        const tx = e[12];
        const ty = e[13];
        const tz = e[14];
        minX = baseBounds[o] + tx;
        minY = baseBounds[o + 1] + ty;
        minZ = baseBounds[o + 2] + tz;
        maxX = baseBounds[o + 3] + tx;
        maxY = baseBounds[o + 4] + ty;
        maxZ = baseBounds[o + 5] + tz;
      } else {
        this._tmpBox.min.set(baseBounds[o], baseBounds[o + 1], baseBounds[o + 2]);
        this._tmpBox.max.set(baseBounds[o + 3], baseBounds[o + 4], baseBounds[o + 5]);
        this._tmpBox.applyMatrix4(mat);
        minX = this._tmpBox.min.x;
        minY = this._tmpBox.min.y;
        minZ = this._tmpBox.min.z;
        maxX = this._tmpBox.max.x;
        maxY = this._tmpBox.max.y;
        maxZ = this._tmpBox.max.z;
      }

      liveBounds[o] = minX;
      liveBounds[o + 1] = minY;
      liveBounds[o + 2] = minZ;
      liveBounds[o + 3] = maxX;
      liveBounds[o + 4] = maxY;
      liveBounds[o + 5] = maxZ;

      if (minX < sMinX) sMinX = minX;
      if (minY < sMinY) sMinY = minY;
      if (minZ < sMinZ) sMinZ = minZ;
      if (maxX > sMaxX) sMaxX = maxX;
      if (maxY > sMaxY) sMaxY = maxY;
      if (maxZ > sMaxZ) sMaxZ = maxZ;
    }

    bucket.sysMinX = sMinX;
    bucket.sysMinY = sMinY;
    bucket.sysMinZ = sMinZ;
    bucket.sysMaxX = sMaxX;
    bucket.sysMaxY = sMaxY;
    bucket.sysMaxZ = sMaxZ;
  }

  // Ray.applyMatrix4 normalizes the direction. Preserve its length separately
  // when converting a distance limit into the scaled part's coordinate frame.
  _partDistance(limit) {
    if (!Number.isFinite(limit)) return Infinity;
    const linear = this._normalMat.setFromMatrix4(this._invPartMat);
    return limit * this._tmpPoint.copy(this._localRay.direction).applyMatrix3(linear).length();
  }

  // Apply the PBR shader's displacement only to vertices in candidate blocks.
  // Normalizing in world space is equivalent to normalizing in rigid eye space.
  _offsetVertex(v, i, attributes, mv) {
    const depth = -(mv[2] * v.x + mv[6] * v.y + mv[10] * v.z + mv[14]);
    const offset = strandOffset(attributes.avTissue.array[4 * i], depth);
    if (!offset) return;
    this._tmpNormal.fromBufferAttribute(attributes.normal, i)
      .applyNormalMatrix(this._normalMat).applyMatrix3(this._invLinear);
    v.addScaledVector(this._tmpNormal, offset);
  }

  _castPart(geo, side, eye, viewShift, clipPlane, limit) {
    const ray = this._partRay;
    const { origin: o, direction: d } = ray;
    const ix = 1 / d.x, iy = 1 / d.y, iz = 1 / d.z;
    const { a, b, c } = this._triangle;
    const { position } = geo.attributes;
    const indices = geo.index.array;
    const blocks = geo.userData.faceBounds;
    const pad = eye ? strandPadding(this._invLinear) : 0;
    let mv;
    if (eye) {
      // Split uses an unshifted ray/plane pair. Restore the actual translation
      // for view depth alone, before applying the eye's inverse pose.
      this._viewMat.copy(this._worldMat);
      if (viewShift) {
        this._viewMat.elements[12] += viewShift.x;
        this._viewMat.elements[13] += viewShift.y;
        this._viewMat.elements[14] += viewShift.z;
      }
      mv = this._viewMat.premultiply(eye.matrixWorldInverse).elements;
    }

    let best = null;
    // The worker packs one bounding box per 64 contiguous triangles.
    const stride = blocks ? 192 : indices.length;
    for (let start = 0, k = 0; start < indices.length; start += stride, k += 6) {
      if (blocks && intersectRayAabb(o.x, o.y, o.z, ix, iy, iz,
        blocks[k], blocks[k + 1], blocks[k + 2], blocks[k + 3], blocks[k + 4], blocks[k + 5],
        limit, pad) < 0) continue;
      const end = Math.min(start + stride, indices.length);
      for (let i = start; i < end; i += 3) {
        a.fromBufferAttribute(position, indices[i]);
        b.fromBufferAttribute(position, indices[i + 1]);
        c.fromBufferAttribute(position, indices[i + 2]);
        if (eye) {
          this._offsetVertex(a, indices[i], geo.attributes, mv);
          this._offsetVertex(b, indices[i + 1], geo.attributes, mv);
          this._offsetVertex(c, indices[i + 2], geo.attributes, mv);
        }
        const point = side === this.THREE.BackSide
          ? ray.intersectTriangle(c, b, a, true, this._tmpPoint)
          : ray.intersectTriangle(a, b, c, side === this.THREE.FrontSide, this._tmpPoint);
        if (!point) continue;
        const distance = point.distanceTo(o);
        if (distance > limit) continue;
        point.applyMatrix4(this._worldMat);
        if (clipPlane?.some(p => p.distanceToPoint(point) < 0)) continue;
        limit = distance;
        best ??= { point: new this.THREE.Vector3(), normal: new this.THREE.Vector3() };
        best.point.copy(point);
        this._triangle.getNormal(best.normal).applyNormalMatrix(this._normalMat);
      }
    }
    return best;
  }

  /** Nearest visible hit, with its point, face normal and distance in world space. */
  pick(worldRay, rootGroup, systemsMap, options = {}) {
    const start = performance.now();
    const [hit] = this._query(worldRay, rootGroup, systemsMap, options, 1);
    this._recordPickDuration(performance.now() - start);
    return hit ?? null;
  }

  /** Depth stack for Alt+Scroll / Next Behind. One nearest hit per structure. */
  pickAll(worldRay, rootGroup, systemsMap, options = {}) {
    return this._query(worldRay, rootGroup, systemsMap, options, options.maxHits ?? 24);
  }

  _query(worldRay, rootGroup, systemsMap, { clipPlane, camera, viewShift, maxDistance = Infinity }, maxHits) {
    if (maxHits < 1) return [];
    rootGroup.updateMatrixWorld(true);
    this._invRootMat.copy(rootGroup.matrixWorld).invert();
    this._localRay.copy(worldRay).applyMatrix4(this._invRootMat);
    const { origin: o, direction: d } = this._localRay;
    const ix = 1 / d.x, iy = 1 / d.y, iz = 1 / d.z;
    const worldUnitLen = this._tmpPoint.copy(o).add(d).applyMatrix4(rootGroup.matrixWorld)
      .distanceTo(worldRay.origin) || 1;
    let limit = maxDistance / worldUnitLen;
    const pad = camera ? strandPadding(this._invLinear.setFromMatrix4(this._invRootMat)) : 0;
    const candidates = this._candidates;
    candidates.length = 0;

    for (const [systemId, bucket] of this._systemBuckets) {
      const rec = systemsMap.get(systemId);
      if (!rec?.batchedMesh) continue;
      this._syncBucket(bucket, rec);
      if (!bucket.systemVisible || !Number.isFinite(bucket.sysMinX)) continue;
      if (intersectRayAabb(o.x, o.y, o.z, ix, iy, iz,
        bucket.sysMinX, bucket.sysMinY, bucket.sysMinZ,
        bucket.sysMaxX, bucket.sysMaxY, bucket.sysMaxZ, limit, pad) < 0) continue;

      const { count, liveBounds: box, visibleFlags, geometries, structureIds } = bucket;
      for (let i = 0; i < count; i++) {
        if (!visibleFlags[i]) continue;
        // Ghost shaders keep the original width. A separately drawn selection
        // still uses the solid tissue shader when its system is in X-Ray.
        const material = rec.fastMesh?.visible && rec.fastSkipId === structureIds[i]
          ? rec.fastSolidMaterial : rec.batchedMesh.material;
        const expand = camera && geometries[i].userData.expands && material !== rec.ghostMaterial;
        const k = i * 6;
        const tMin = intersectRayAabb(o.x, o.y, o.z, ix, iy, iz,
          box[k], box[k + 1], box[k + 2], box[k + 3], box[k + 4], box[k + 5],
          limit, expand ? pad : 0);
        if (tMin >= 0) candidates.push({ bucket, rec, i, tMin, expand, side: material.side });
      }
    }
    candidates.sort((a, b) => a.tMin - b.tMin || a.bucket.structureIds[a.i] - b.bucket.structureIds[b.i]);

    const results = [];
    for (const { bucket, rec, i, tMin, expand, side } of candidates) {
      if (tMin > limit + 1e-5) break;
      rec.batchedMesh.getMatrixAt(bucket.instanceIds[i], this._partMat);
      this._invPartMat.copy(this._partMat).invert();
      this._partRay.copy(this._localRay).applyMatrix4(this._invPartMat);
      const partLimit = this._partDistance(limit);
      this._worldMat.multiplyMatrices(rootGroup.matrixWorld, this._partMat);
      this._normalMat.getNormalMatrix(this._worldMat);
      if (expand) this._invLinear.copy(this._normalMat).transpose();

      // A laser can touch a strand visible to either eye. Keep the nearest
      // surface across both views and test non-expanding parts only once.
      const eyes = expand && camera.cameras?.length ? camera.cameras : null;
      let best = null;
      for (let j = 0; j < (eyes?.length ?? 1); j++) {
        const eye = expand ? (eyes?.[j] ?? camera) : null;
        const hit = this._castPart(bucket.geometries[i], side, eye, viewShift, clipPlane, partLimit);
        if (!hit) continue;
        hit.distance = hit.point.distanceTo(worldRay.origin);
        if (!best || hit.distance < best.distance) best = hit;
      }
      if (!best || best.distance > maxDistance) continue;
      best.structureId = bucket.structureIds[i];
      results.push(best);
      results.sort((a, b) => a.distance - b.distance || a.structureId - b.structureId);
      if (results.length >= maxHits) {
        results.length = maxHits;
        limit = results[maxHits - 1].distance / worldUnitLen;
      }
    }
    return results;
  }

  _recordPickDuration(ms) {
    this._pickSamples.push(ms);
    if (this._pickSamples.length > 60) this._pickSamples.shift();
    if (this._pickSamples.length >= 5) {
      const sorted = [...this._pickSamples].sort((a, b) => a - b);
      this.pickMsP95 = sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.95))];
    } else {
      this.pickMsP95 = ms;
    }
  }
}
