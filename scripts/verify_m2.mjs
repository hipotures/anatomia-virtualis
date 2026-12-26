#!/usr/bin/env node
// Automated M2 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. Pure dissection / explosion / System Spread / clipping math (`web/static/dissection.js`)
//  2. All static web assets & ES modules served by live `av-server`
//  3. End-to-end HTTP fetch + MeshoptDecoder WASM decode of baked `.glb` shards
//     and 1:1 batchIndex/structureId alignment with `/api/v1/manifest`

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  computeClippingPlane,
  computeStructureOffset,
  computeSystemSpreadOffset,
  isStructureVisible,
} from "../web/static/dissection.js";
import { decodeShardGlb } from "../web/static/glb-meshopt.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// 1. Verify syntax of all ES modules in web/static/
const staticDir = path.resolve("web/static");
for (const file of fs.readdirSync(staticDir).filter((f) => f.endsWith(".js")).sort()) {
  execFileSync(process.execPath, ["--check", path.join(staticDir, file)]);
}
console.log("[PASS] ES module syntax check across web/static/*.js");

// 2. Unit tests for dissection.js
{
  const s = {
    id: 42,
    system_id: "skeletal",
    explode_global: [0.1, 0.2, 0.5],
  };

  assert.deepEqual(computeStructureOffset(s, "assembled", 1.0), [0, 0, 0]);
  const half = computeStructureOffset(s, "radial", 0.5);
  assert.ok(Math.abs(half[0] - 0.05) < 1e-6);
  assert.ok(Math.abs(half[1] - 0.1) < 1e-6);
  assert.ok(Math.abs(half[2] - 0.25) < 1e-6);

  // System spread is symmetric left/right and keeps vertical Y = 0
  const left = computeSystemSpreadOffset(0, 7, 1.0);
  const mid = computeSystemSpreadOffset(3, 7, 1.0);
  const right = computeSystemSpreadOffset(6, 7, 1.0);
  assert.ok(Math.abs(left[0] + right[0]) < 1e-6);
  assert.ok(Math.abs(mid[0]) < 1e-6 && Math.abs(mid[1]) < 1e-6 && Math.abs(mid[2]) < 1e-6);
  assert.equal(left[1], 0);
  assert.equal(right[1], 0);

  // Clipping plane X/Y/Z and flip
  const clipOff = computeClippingPlane("off", 0.5, false);
  assert.equal(clipOff.enabled, false);
  const clipY = computeClippingPlane("y", 0.5, false);
  assert.equal(clipY.enabled, true);
  assert.deepEqual(clipY.normal, [0, -1, 0]);
  const clipYFlip = computeClippingPlane("y", 0.5, true);
  assert.deepEqual(clipYFlip.normal, [0, 1, 0]);

  // Visibility state machine
  const state = {
    systemVisible: new Map([["skeletal", true]]),
    hiddenIds: new Set(),
    isolatedId: null,
  };
  assert.equal(isStructureVisible(s, state), true);
  state.hiddenIds.add(42);
  assert.equal(isStructureVisible(s, state), false);
  state.isolatedId = 42;
  assert.equal(isStructureVisible(s, state), true);
  state.isolatedId = 99;
  assert.equal(isStructureVisible(s, state), false);
}
console.log("[PASS] Dissection, System Spread, clipping plane, and visibility math");

// 3. Live server + real shard HTTP/WASM verification (when AV_TEST_URL is provided)
if (BASE_URL) {
  const staticAssets = [
    "/",
    "/vendor/aframe.min.js",
    "/vendor/meshopt_decoder.module.js",
    "/vendor/the-mechanics/fonts.css",
    "/vendor/the-mechanics/the-mechanics.css",
    "/vendor/the-mechanics/the-mechanics.js",
    "/static/styles.css",
    "/static/api.js",
    "/static/app.js",
    "/static/ui.js",
    "/static/dissection.js",
    "/static/anatomy-scene.js",
    "/static/worker-loader.js",
    "/static/shard-worker.js",
    "/static/glb-meshopt.js",
  ];

  for (const asset of staticAssets) {
    const resp = await fetch(`${BASE_URL}${asset}`);
    assert.equal(resp.status, 200, `Expected 200 for ${asset}, got ${resp.status}`);
    await resp.arrayBuffer();
  }
  console.log(`[PASS] All ${staticAssets.length} web/static/vendor assets served 200 OK`);

  const [systemsData, manifest] = await Promise.all([
    fetch(`${BASE_URL}/api/v1/systems`).then((r) => r.json()),
    fetch(`${BASE_URL}/api/v1/manifest`).then((r) => r.json()),
  ]);

  const structById = new Map(manifest.structures.map((s) => [s.id, s]));
  let lod1Parts = 0;
  let lod1Tris = 0;
  let lod1DecodeMs = 0;

  for (const sys of systemsData.systems) {
    const shard = sys.shards?.lod1;
    assert.ok(shard?.url, `Missing LOD1 shard for system ${sys.id}`);
    const resp = await fetch(`${BASE_URL}${shard.url}`);
    assert.equal(resp.status, 200);
    assert.equal(
      resp.headers.get("cache-control"),
      "public, max-age=31536000, immutable",
      `Expected immutable cache header on ${shard.url}`
    );
    const ab = await resp.arrayBuffer();
    const decoded = await decodeShardGlb(ab);
    assert.equal(decoded.totalIndices / 3, shard.triangle_count, `Triangle mismatch in ${sys.id}`);

    for (const part of decoded.parts) {
      const meta = structById.get(part.structureId);
      assert.ok(meta, `Unknown structureId ${part.structureId} in ${sys.id}`);
      assert.equal(meta.system_id, sys.id);
      assert.equal(meta.batch_index, part.batchIndex);
      assert.ok(part.positions.length >= 9 && part.indices.length >= 3);
    }

    lod1Parts += decoded.parts.length;
    lod1Tris += decoded.totalIndices / 3;
    lod1DecodeMs += decoded.decodeMs;
  }

  assert.equal(lod1Parts, manifest.structures.length);
  console.log(
    `[PASS] Live HTTP + MeshoptDecoder WASM verified ${systemsData.systems.length} LOD1 shards ` +
      `(${lod1Parts} structures, ${lod1Tris.toLocaleString()} tris, total WASM decode ${lod1DecodeMs.toFixed(1)} ms)`
  );
}
