// Two-level spatial AABB raycast accelerator (`AnatomyPicker`) for GPU-batched
// `THREE.BatchedMesh` anatomy scenes.
//
// Design:
// - Transforms incoming world ray into `rootGroup` local space once, so whole-body
//   grab/scale/rotation requires zero AABB rebuilds.
// - Level 1 tests per-system AABBs; Level 2 tests per-structure AABBs and sorts
//   candidates ascending by entry distance (`tMin`, clamped to 0 when ray starts inside).
// - Level 3 runs exact triangle intersection only on surviving candidates via a single
//   reused scratch `THREE.Mesh`, early-terminating as soon as `candidate.tMin > bestDist`
//   and rejecting clipped faces while continuing to search interior triangles.



/**
 * Pure ray-AABB slab intersection returning entry distance `tMin >= 0` or `-1` on miss.
 * Returns `0` when the ray origin lies inside the box.
 */
export function intersectRayAabb(ox, oy, oz, invDx, invDy, invDz, minX, minY, minZ, maxX, maxY, maxZ, maxDist) {
  let enter = 0;
  let exit = maxDist;
  for (let axis = 0; axis < 3; axis++) {
    const o = axis === 0 ? ox : axis === 1 ? oy : oz;
    const inv = axis === 0 ? invDx : axis === 1 ? invDy : invDz;
    const min = axis === 0 ? minX : axis === 1 ? minY : minZ;
    const max = axis === 0 ? maxX : axis === 1 ? maxY : maxZ;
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
    this._scratchMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    );
    this._scratchRaycaster = new THREE.Raycaster();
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

  /**
   * Intersect a world-space ray against all visible anatomical structures.
   * Returns `{ structureId, point, normal, distance }` in world space, or `null`.
   */
  pick(worldRay, rootGroup, systemsMap, { clipPlane = null, maxDistance = Infinity } = {}) {
    const t0 = performance.now();
    rootGroup.updateMatrixWorld(true);
    this._invRootMat.copy(rootGroup.matrixWorld).invert();

    // Transform world ray into `rootGroup` local space; track world/local distance ratio
    // so `maxDistance` (e.g. a nearer VR panel distance) works accurately at any scale.
    this._localRay.copy(worldRay).applyMatrix4(this._invRootMat);
    const localOrigin = this._localRay.origin;
    const localDir = this._localRay.direction;

    // World distance per unit of normalized localRay direction
    this._tmpPoint
      .copy(localOrigin)
      .add(localDir)
      .applyMatrix4(rootGroup.matrixWorld);
    const worldUnitLen = this._tmpPoint.distanceTo(worldRay.origin) || 1.0;
    const maxLocalDist = Number.isFinite(maxDistance) ? maxDistance / worldUnitLen : Infinity;

    const ox = localOrigin.x;
    const oy = localOrigin.y;
    const oz = localOrigin.z;
    const invDx = 1 / localDir.x;
    const invDy = 1 / localDir.y;
    const invDz = 1 / localDir.z;

    const candidates = this._candidates;
    candidates.length = 0;

    for (const [systemId, bucket] of this._systemBuckets.entries()) {
      const rec = systemsMap.get(systemId);
      if (!rec?.batchedMesh) continue;
      this._syncBucket(bucket, rec);
      if (!bucket.systemVisible || !Number.isFinite(bucket.sysMinX)) continue;

      const sysT = intersectRayAabb(
        ox,
        oy,
        oz,
        invDx,
        invDy,
        invDz,
        bucket.sysMinX,
        bucket.sysMinY,
        bucket.sysMinZ,
        bucket.sysMaxX,
        bucket.sysMaxY,
        bucket.sysMaxZ,
        maxLocalDist
      );
      if (sysT < 0) continue;

      const { count, liveBounds, visibleFlags } = bucket;
      for (let i = 0; i < count; i++) {
        if (!visibleFlags[i]) continue;
        const o = i * 6;
        const t = intersectRayAabb(
          ox,
          oy,
          oz,
          invDx,
          invDy,
          invDz,
          liveBounds[o],
          liveBounds[o + 1],
          liveBounds[o + 2],
          liveBounds[o + 3],
          liveBounds[o + 4],
          liveBounds[o + 5],
          maxLocalDist
        );
        if (t >= 0) {
          candidates.push({ bucket, rec, index: i, tMin: t });
        }
      }
    }

    if (candidates.length === 0) {
      this._recordPickDuration(performance.now() - t0);
      return null;
    }

    if (candidates.length > 1) {
      candidates.sort((a, b) => a.tMin - b.tMin || a.bucket.structureIds[a.index] - b.bucket.structureIds[b.index]);
    }

    let bestWorldDist = maxDistance;
    let bestLocalDist = maxLocalDist;
    let bestResult = null;
    const scratchMesh = this._scratchMesh;
    const scratchRc = this._scratchRaycaster;
    scratchMesh.matrixWorld.identity();

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      // Early out: no remaining AABB can possibly beat our closest valid triangle hit.
      if (cand.tMin > bestLocalDist + 1e-5) {
        break;
      }

      const { bucket, rec, index } = cand;
      const instId = bucket.instanceIds[index];
      const structId = bucket.structureIds[index];
      const geo = bucket.geometries[index];
      if (!geo) continue;

      rec.batchedMesh.getMatrixAt(instId, this._partMat);
      this._invPartMat.copy(this._partMat).invert();
      this._partRay.copy(this._localRay).applyMatrix4(this._invPartMat);

      scratchRc.ray.copy(this._partRay);
      scratchRc.near = 0;
      scratchRc.far = this._partDistance(bestLocalDist);
      scratchMesh.geometry = geo;
      // Match the visible faces in normal, split and transparent modes. An
      // invisible backface must not intercept a ray aimed at a deeper organ.
      scratchMesh.material.side = rec.batchedMesh.material.side;

      const blocks = geo.userData.faceBounds;
      const hits = [];
      if (!blocks) {
        scratchMesh.raycast(scratchRc, hits);
      } else {
        const { origin: o, direction: d } = scratchRc.ray;
        const bInvDx = 1 / d.x;
        const bInvDy = 1 / d.y;
        const bInvDz = 1 / d.z;
        const { start, count } = geo.drawRange;
        try {
          for (let offset = 0; offset < blocks.length; offset += 6) {
            if (
              intersectRayAabb(
                o.x,
                o.y,
                o.z,
                bInvDx,
                bInvDy,
                bInvDz,
                blocks[offset],
                blocks[offset + 1],
                blocks[offset + 2],
                blocks[offset + 3],
                blocks[offset + 4],
                blocks[offset + 5],
                scratchRc.far
              ) < 0
            ) {
              continue;
            }
            geo.setDrawRange(offset * 32, 192);
            scratchMesh.raycast(scratchRc, hits);
          }
        } finally {
          geo.setDrawRange(start, count);
        }
      }
      hits.sort((a,b)=>a.distance-b.distance);
      if (hits.length === 0) continue;

      this._worldMat.multiplyMatrices(rootGroup.matrixWorld, this._partMat);
      this._normalMat.getNormalMatrix(this._worldMat);

      for (let h = 0; h < hits.length; h++) {
        const hit = hits[h];
        this._tmpPoint.copy(hit.point).applyMatrix4(this._worldMat);
        if (clipPlane && clipPlane.some(p => p.distanceToPoint(this._tmpPoint) < 0)) {
          continue;
        }
        const worldDist = this._tmpPoint.distanceTo(worldRay.origin);
        const isCloser =
          worldDist < bestWorldDist - 1e-6 ||
          (Math.abs(worldDist - bestWorldDist) <= 1e-6 &&
            bestResult !== null &&
            structId < bestResult.structureId);
        if (isCloser) {
          bestWorldDist = worldDist;
          bestLocalDist = worldDist / worldUnitLen;
          if (hit.face?.normal) {
            this._tmpNormal.copy(hit.face.normal).applyMatrix3(this._normalMat).normalize();
          } else {
            this._tmpNormal.set(0, 1, 0);
          }
          bestResult = {
            structureId: structId,
            point: this._tmpPoint.clone(),
            normal: this._tmpNormal.clone(),
            distance: worldDist,
          };
          break; // hits within a single mesh are sorted nearest-first
        }
      }
    }

    this._recordPickDuration(performance.now() - t0);
    return bestResult;
  }

  /**
   * On-demand depth stack pick: returns up to `maxHits` unique visible structures
   * intersected by `worldRay`, sorted ascending by world distance (nearest first).
   * Never call this in per-frame hover loops; reserve for Alt+Scroll / "Next Behind".
   */
  pickAll(worldRay, rootGroup, systemsMap, { clipPlane = null, maxDistance = Infinity, maxHits = 24 } = {}) {
    rootGroup.updateMatrixWorld(true);
    this._invRootMat.copy(rootGroup.matrixWorld).invert();
    this._localRay.copy(worldRay).applyMatrix4(this._invRootMat);
    const localOrigin = this._localRay.origin;
    const localDir = this._localRay.direction;

    this._tmpPoint
      .copy(localOrigin)
      .add(localDir)
      .applyMatrix4(rootGroup.matrixWorld);
    const worldUnitLen = this._tmpPoint.distanceTo(worldRay.origin) || 1.0;
    const maxLocalDist = Number.isFinite(maxDistance) ? maxDistance / worldUnitLen : Infinity;

    const ox = localOrigin.x;
    const oy = localOrigin.y;
    const oz = localOrigin.z;
    const invDx = 1 / localDir.x;
    const invDy = 1 / localDir.y;
    const invDz = 1 / localDir.z;

    const candidates = this._candidates;
    candidates.length = 0;

    for (const [systemId, bucket] of this._systemBuckets.entries()) {
      const rec = systemsMap.get(systemId);
      if (!rec?.batchedMesh) continue;
      this._syncBucket(bucket, rec);
      if (!bucket.systemVisible || !Number.isFinite(bucket.sysMinX)) continue;
      if (
        intersectRayAabb(
          ox, oy, oz, invDx, invDy, invDz,
          bucket.sysMinX, bucket.sysMinY, bucket.sysMinZ,
          bucket.sysMaxX, bucket.sysMaxY, bucket.sysMaxZ,
          maxLocalDist
        ) < 0
      ) continue;

      const { count, liveBounds, visibleFlags } = bucket;
      for (let i = 0; i < count; i++) {
        if (!visibleFlags[i]) continue;
        const o = i * 6;
        const t = intersectRayAabb(
          ox, oy, oz, invDx, invDy, invDz,
          liveBounds[o], liveBounds[o + 1], liveBounds[o + 2],
          liveBounds[o + 3], liveBounds[o + 4], liveBounds[o + 5],
          maxLocalDist
        );
        if (t >= 0) {
          candidates.push({ bucket, rec, index: i, tMin: t });
        }
      }
    }

    if (candidates.length === 0) return [];
    candidates.sort((a, b) => a.tMin - b.tMin || a.bucket.structureIds[a.index] - b.bucket.structureIds[b.index]);

    const results = [];
    const scratchMesh = this._scratchMesh;
    const scratchRc = this._scratchRaycaster;
    scratchMesh.matrixWorld.identity();

    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      // Once we already have maxHits sorted results, stop as soon as no later AABB can beat the farthest.
      if (results.length >= maxHits && cand.tMin > results[maxHits - 1].distance / worldUnitLen + 1e-5) {
        break;
      }

      const { bucket, rec, index } = cand;
      const instId = bucket.instanceIds[index];
      const structId = bucket.structureIds[index];
      const geo = bucket.geometries[index];
      if (!geo) continue;

      rec.batchedMesh.getMatrixAt(instId, this._partMat);
      this._invPartMat.copy(this._partMat).invert();
      this._partRay.copy(this._localRay).applyMatrix4(this._invPartMat);

      scratchRc.ray.copy(this._partRay);
      scratchRc.near = 0;
      scratchRc.far = this._partDistance(maxLocalDist);
      scratchMesh.geometry = geo;
      scratchMesh.material.side = rec.batchedMesh.material.side;

      const blocks = geo.userData.faceBounds;
      const hits = [];
      if (!blocks) {
        scratchMesh.raycast(scratchRc, hits);
      } else {
        const { origin: o, direction: d } = scratchRc.ray;
        const bInvDx = 1 / d.x;
        const bInvDy = 1 / d.y;
        const bInvDz = 1 / d.z;
        const { start, count } = geo.drawRange;
        try {
          for (let offset = 0; offset < blocks.length; offset += 6) {
            if (
              intersectRayAabb(
                o.x, o.y, o.z, bInvDx, bInvDy, bInvDz,
                blocks[offset], blocks[offset + 1], blocks[offset + 2],
                blocks[offset + 3], blocks[offset + 4], blocks[offset + 5],
                scratchRc.far
              ) < 0
            ) continue;
            geo.setDrawRange(offset * 32, 192);
            scratchMesh.raycast(scratchRc, hits);
          }
        } finally {
          geo.setDrawRange(start, count);
        }
      }
      if (hits.length === 0) continue;
      hits.sort((a, b) => a.distance - b.distance);

      this._worldMat.multiplyMatrices(rootGroup.matrixWorld, this._partMat);
      this._normalMat.getNormalMatrix(this._worldMat);

      for (let h = 0; h < hits.length; h++) {
        const hit = hits[h];
        this._tmpPoint.copy(hit.point).applyMatrix4(this._worldMat);
        if (clipPlane && clipPlane.some(p => p.distanceToPoint(this._tmpPoint) < 0)) {
          continue;
        }
        const worldDist = this._tmpPoint.distanceTo(worldRay.origin);
        if (worldDist > maxDistance) break;
        if (hit.face?.normal) {
          this._tmpNormal.copy(hit.face.normal).applyMatrix3(this._normalMat).normalize();
        } else {
          this._tmpNormal.set(0, 1, 0);
        }
        results.push({
          structureId: structId,
          point: this._tmpPoint.clone(),
          normal: this._tmpNormal.clone(),
          distance: worldDist,
        });
        break; // Nearest unclipped hit per structure.
      }
    }

    results.sort((a, b) => a.distance - b.distance || a.structureId - b.structureId);
    if (results.length > maxHits) results.length = maxHits;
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
