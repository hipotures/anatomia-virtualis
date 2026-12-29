#!/usr/bin/env node
// Automated M4 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. Oblique freehand clipping plane math (normal normalization, dot(n, origin) + c = 0, flip)
//  2. Focus Drill-down target set collection (descendant tree + leaf region/system fallback)
//  3. Drill-down front-of-viewer framing (scale bounds & centroid alignment)
//  4. Local explosion (`explode_local`) isolated solely to drill-down targets
//  5. Real manifest drill-down + non-blocking LOD0 shard verification against live av-server

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  appendSplitTriangles,
  STATIC_CUT_MARGIN,
  collectDrilldownSet,
  computeDrilldownFraming,
  computeFreehandClippingPlane,
  computeStructureOffset,
  isStructureVisible,
} from "../web/static/dissection.js";
import { decodeShardGlb } from "../web/static/glb-meshopt.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// 1. ES module syntax checks
for (const f of ["dissection.js", "anatomy-scene.js", "vr-panels.js", "vr-controls.js", "ui.js", "app.js"]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] M4 ES module syntax checks");

// 2. Oblique freehand clipping plane math
{
  const origin = [0.1, 1.25, -1.4];
  const rawNormal = [1, 1, 1];
  const plane = computeFreehandClippingPlane(origin, rawNormal, false);
  assert.equal(plane.enabled, true);
  const nLen = Math.hypot(...plane.normal);
  assert.ok(Math.abs(nLen - 1.0) < 1e-6, "Freehand normal must be unit length");
  // Origin lies exactly on plane: dot(n, origin) + c == 0
  const distAtOrigin =
    plane.normal[0] * origin[0] +
    plane.normal[1] * origin[1] +
    plane.normal[2] * origin[2] +
    plane.constant;
  assert.ok(Math.abs(distAtOrigin) < 1e-6, `Origin distance to plane should be 0, got ${distAtOrigin}`);

  const flipped = computeFreehandClippingPlane(origin, rawNormal, true);
  assert.ok(Math.abs(flipped.normal[0] + plane.normal[0]) < 1e-6);
  assert.ok(Math.abs(flipped.constant + plane.constant) < 1e-6);
}
console.log("[PASS] Freehand oblique clipping plane & flip math");

// Batch indices are global. Preserve preceding geometry, winding, crossings
// and the near-plane margin used for thin strands expanded in the shader.
for (const Index of [Uint16Array, Uint32Array]) {
  const positions = new Float32Array([
    0, 0, 0,
    2, 0, 0,  3, 0, 0,  2, 0, 1,
    0, 0, 0,  0, 1, 0,  0, 0, 1,
    1, 0, 0,  1.007, 0, 0,
  ]);
  const indices = new Index([1, 2, 3, 4, 5, 6, 2, 4, 6, 7, 1, 3, 8, 2, 3]);
  const a = new Index(18), b = new Index(18);
  const offsets = { a: 3, b: 0 };
  const scale = Math.SQRT1_2;
  appendSplitTriangles(indices, positions, { vertexStart: 1, vertexCount: 8 },
    { normal: { x: scale, y: -scale, z: 0 }, constant: -scale },
    new Uint8Array(9), a, b, offsets);
  assert.deepEqual([...a.slice(0, offsets.a)], [0, 0, 0, 1, 2, 3, 2, 4, 6, 7, 1, 3, 8, 2, 3]);
  assert.deepEqual([...b.slice(0, offsets.b)], [4, 5, 6, 2, 4, 6, 7, 1, 3, 8, 2, 3]);
  // The final triangle lies just outside the static margin. Only an
  // expanded strand needs to keep it in both halves.
  const tight = { a: 0, b: 0 };
  appendSplitTriangles(indices, positions, { vertexStart: 1, vertexCount: 8, cutMargin: STATIC_CUT_MARGIN },
    { normal: { x: scale, y: -scale, z: 0 }, constant: -scale },
    new Uint8Array(9), a, b, tight);
  assert.deepEqual([...b.slice(0, tight.b)], [4, 5, 6, 2, 4, 6, 7, 1, 3]);
}
console.log("[PASS] Split triangle partition, winding and margin for both index widths");

// 3. Focus Drill-down set, framing, visibility, and local explosion
{
  const map = new Map([
    [
      10,
      {
        id: 10,
        parent_id: null,
        system_id: "visceral",
        region_id: "thorax",
        bbox_min: [-0.04, 1.15, -0.02],
        bbox_max: [0.07, 1.28, 0.07],
        explode_global: [0.0, 0.04, 0.5],
        explode_local: [0.0, 0.0, 0.14],
      },
    ],
    [
      11,
      {
        id: 11,
        parent_id: 10,
        system_id: "visceral",
        region_id: "thorax",
        bbox_min: [-0.02, 1.18, 0.0],
        bbox_max: [0.04, 1.24, 0.05],
        explode_global: [0.0, 0.04, 0.5],
        explode_local: [0.12, 0.05, 0.08],
      },
    ],
    [
      20,
      {
        id: 20,
        parent_id: null,
        system_id: "skeletal",
        region_id: "lower_limb",
        bbox_min: [0.03, 0.43, -0.05],
        bbox_max: [0.15, 0.88, 0.02],
        explode_global: [0.3, -0.1, 0.05],
        explode_local: [0.15, 0.0, 0.0],
      },
    ],
  ]);

  const set = collectDrilldownSet(10, map);
  assert.deepEqual([...set].sort((a, b) => a - b), [10, 11]);

  // Framing brings target centroid to ~1.05 m ahead of viewer with clamped scale
  const targets = [...set].map((id) => map.get(id));
  const framing = computeDrilldownFraming(targets, [0, 1.5, 0], [0, 0, -1], 0.85, 1.05);
  assert.ok(framing.scale >= 1.2 && framing.scale <= 4.5);
  const worldZ = framing.rootPos[2] + framing.centroid[2] * framing.scale;
  assert.ok(Math.abs(worldZ - -1.05) < 1e-4, `Expected target centered at z=-1.05, got ${worldZ}`);

  // Local explosion applies explode_local ONLY to drilldown targets
  const offChild = computeStructureOffset(map.get(11), "drilldown", 1.0, [0, 0, 0], set);
  assert.deepEqual(offChild, [0.12, 0.05, 0.08]);
  const offOutside = computeStructureOffset(map.get(20), "drilldown", 1.0, [0, 0, 0], set);
  assert.deepEqual(offOutside, [0, 0, 0]);

  // Visibility hides non-targets during drill-down
  const visState = {
    systemVisible: new Map([
      ["visceral", true],
      ["skeletal", true],
    ]),
    hiddenIds: new Set(),
    isolatedId: null,
    drilldownIds: set,
    drilldownHideOthers: true,
  };
  assert.equal(isStructureVisible(map.get(11), visState), true);
  assert.equal(isStructureVisible(map.get(20), visState), false);
}
console.log("[PASS] Focus Drill-down grouping, framing, local explosion, and visibility");

// 4. Live non-blocking LOD0 upgrade verification against av-server
if (BASE_URL) {
  const [systemsData, manifest] = await Promise.all([
    fetch(`${BASE_URL}/api/v1/systems`).then((r) => r.json()),
    fetch(`${BASE_URL}/api/v1/manifest`).then((r) => r.json()),
  ]);
  const byId = new Map(manifest.structures.map((s) => [s.id, s]));
  const frontal = manifest.structures.find((s) => s.name_en === "Frontal bone");
  assert.ok(frontal, "Expected Frontal bone in manifest");
  const frontalSet = collectDrilldownSet(frontal.id, byId);
  assert.ok(frontalSet.size >= 2, `Expected Frontal bone descendant subtree, got ${frontalSet.size}`);

  const femur = manifest.structures.find((s) => s.name_en === "Femur");
  assert.ok(femur, "Expected Femur in manifest");
  const lowerLimbSet = collectDrilldownSet(femur.id, byId);
  assert.ok(lowerLimbSet.size > 5, `Expected lower-limb skeletal drilldown cluster, got ${lowerLimbSet.size}`);

  const skelSys = systemsData.systems.find((s) => s.id === "skeletal");
  const lod0Url = skelSys?.shards?.lod0?.url;
  assert.ok(lod0Url, "Expected skeletal LOD0 shard URL");
  const resp = await fetch(`${BASE_URL}${lod0Url}`);
  assert.equal(resp.status, 200);
  const decoded = await decodeShardGlb(await resp.arrayBuffer());
  assert.equal(decoded.totalIndices / 3, skelSys.shards.lod0.triangle_count);
  console.log(
    `[PASS] Live Drill-down (Frontal bone -> ${frontalSet.size} subtree, Femur -> ${lowerLimbSet.size} cluster) + ` +
      `skeletal LOD0 WASM decode (${decoded.totalIndices / 3} tris in ${decoded.decodeMs.toFixed(1)} ms)`
  );
}
