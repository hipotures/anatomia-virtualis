#!/usr/bin/env node
// Automated M6 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. Syntax of all M6 ES modules (`picking.js`, `vr-logic.js`, `anatomy-scene.js`,
//     `vr-controls.js`, `vr-panels.js`, `theatrum.js`, `ui.js`, `app.js`)
//  2. Desktop 60 Hz stability (10 s at 16.67 ms never degrades DPR or LOD)
//  3. XR 72 Hz & 90 Hz vsync-aware hysteresis + anti-oscillation backoff
//  4. Generational LodQueueCoordinator stale-load rejection & post-drilldown LOD restore
//  5. Pure ray-AABB slab tests (origin inside -> 0, miss -> -1, maxDist clamp)
//  6. Live av-server SHA-256 versioned shard URLs (`?v=...` immutable, unversioned 60s, stale 409)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { intersectRayAabb } from "../web/static/picking.js";
import {
  LodQueueCoordinator,
  QualityController,
  waitForLodFrame,
} from "../web/static/vr-logic.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// No window frame callbacks are available in this simulated XR session.
{
  const session = new EventTarget();
  let next;
  session.requestAnimationFrame = (cb) => { next = cb; };
  let resumed = false;
  const frame = waitForLodFrame(session).then(() => { resumed = true; });
  await Promise.resolve();
  assert.equal(resumed, false);
  next();
  await frame;
  assert.equal(resumed, true);

  const exiting = waitForLodFrame(session);
  session.dispatchEvent(new Event("end"));
  await exiting;
  session.requestAnimationFrame = () => { throw new DOMException("Ended", "InvalidStateError"); };
  await waitForLodFrame(session);
  console.log("[PASS] LOD waits follow XR frames and release on session end");
}

// 1. ES module syntax checks
for (const f of [
  "picking.js",
  "vr-logic.js",
  "anatomy-scene.js",
  "vr-controls.js",
  "vr-panels.js",
  "theatrum.js",
  "ui.js",
  "app.js",
]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] M6 ES module syntax checks");

// 2. Desktop 60 Hz stability (10 s @ 16.67 ms must NEVER downgrade DPR or user LOD)
{
  const qc = new QualityController("auto", {
    sessionMode: "desktop",
    desktopProfile: "native",
    desktopUserLod: "lod0",
    devicePixelRatio: 1.5,
  });
  for (let i = 0; i < 600; i++) {
    const res = qc.recordFrame(16.67, { inVr: false });
    assert.equal(res.changed, false, `Desktop 60Hz unexpectedly changed quality at frame ${i}`);
    assert.equal(res.settings.dpr, 1.5);
    assert.equal(res.settings.lod, "lod0");
  }
  assert.ok(qc.p50FrameMs > 16.0 && qc.p95FrameMs < 17.5);
}
console.log("[PASS] Desktop 60 Hz 10s stability (zero DPR/LOD degradation)");

// 3. XR 72 Hz & 90 Hz vsync-aware hysteresis + anti-oscillation backoff
{
  const qc = new QualityController("auto", { sessionMode: "vr" });
  qc.setSessionMode("vr", { refreshHz: 72, userLod: "lod0", devicePixelRatio: 2.0 });
  assert.equal(qc.currentSettings().lod, "lod1", "XR must start safely at LOD1");
  assert.equal(qc.currentSettings().refreshSource, "xr-session");

  // Sustained 72 Hz vsync lock (13.89 ms, 0% late frames) must probe upward without requiring 9 ms!
  let probedUp = false;
  for (let i = 0; i < 450; i++) {
    const res = qc.recordFrame(13.89, { inVr: true });
    if (res.changed) {
      probedUp = true;
      assert.equal(res.settings.tier, "high");
      assert.equal(res.settings.lod, "lod0");
      break;
    }
  }
  assert.ok(probedUp, "XR 72 Hz steady vsync failed to probe upward");

  // If upward probe causes frame drops (18.5 ms), must step back down promptly and arm cooldown
  let backedOff = false;
  for (let i = 0; i < 80; i++) {
    const res = qc.recordFrame(18.5, { inVr: true });
    if (res.changed) {
      backedOff = true;
      assert.equal(res.settings.tier, "balanced");
      assert.ok(qc.probeCooldownMs >= 10000, "Expected anti-oscillation cooldown after failed probe");
      break;
    }
  }
  assert.ok(backedOff, "XR auto controller failed to back off after bad upward probe");

  // 90 Hz session tracks 11.11 ms budget
  qc.setSessionMode("vr", { refreshHz: 90 });
  assert.ok(Math.abs(qc.targetBudgetMs - 1000 / 90) < 0.01);
  let steppedDown90 = false;
  for (let i = 0; i < 160; i++) {
    const res = qc.recordFrame(13.8, { inVr: true }); // > 11.11 ms 90Hz budget!
    if (res.changed) {
      steppedDown90 = true;
      break;
    }
  }
  assert.ok(steppedDown90, "XR 90 Hz controller failed to step down when running at 13.8 ms");
  assert.equal(qc.currentSettings().tier, "perf");
  assert.equal(qc.currentSettings().foveation, 1);
  assert.equal(qc.currentSettings().lod, "lod1");
  for (let i = 0; i < 300; i++) {
    assert.equal(qc.recordFrame(22, { inVr: true }).changed, false, "Ineffective extra XR tier");
  }
}
console.log("[PASS] XR 72 Hz & 90 Hz vsync-aware hysteresis + backoff");

// 4. Generational LodQueueCoordinator tests
{
  const lq = new LodQueueCoordinator(["skeletal", "muscular"]);
  const initTasks = lq.setBaseLod("lod1");
  assert.equal(initTasks.length, 2);
  for (const t of initTasks) {
    assert.equal(lq.commitLoaded(t.systemId, t.lod, t.gen), true);
  }

  // Enter drilldown on muscular -> requests lod0 (gen G1)
  const drillTasks = lq.enterDrilldown(["muscular"]);
  assert.equal(drillTasks.length, 1);
  assert.equal(drillTasks[0].systemId, "muscular");
  assert.equal(drillTasks[0].lod, "lod0");

  // Exit drilldown BEFORE lod0 finishes -> muscular reverts desiredLod to lod1
  const exitTasks = lq.exitDrilldown();
  assert.equal(exitTasks.length, 0); // already loaded lod1!
  // Late lod0 completion from drilldown MUST be discarded
  assert.equal(lq.commitLoaded("muscular", "lod0", drillTasks[0].gen), false);
  assert.equal(lq.snapshot().muscular.loadedLod, "lod1");

  // Complete drilldown normally, then exit -> must queue downgrade back to lod1
  const drill2 = lq.enterDrilldown(["muscular"]);
  assert.equal(lq.commitLoaded("muscular", "lod0", drill2[0].gen), true);
  assert.equal(lq.snapshot().muscular.loadedLod, "lod0");
  const downgrade = lq.exitDrilldown();
  assert.equal(downgrade.length, 1);
  assert.equal(downgrade[0].lod, "lod1");
  assert.equal(lq.commitLoaded("muscular", "lod1", downgrade[0].gen), true);
  assert.equal(lq.snapshot().muscular.loadedLod, "lod1");
}
console.log("[PASS] Generational LodQueueCoordinator stale rejection & post-drilldown restore");

{
  const q = new LodQueueCoordinator(["skeletal","muscular"]);
  const finish = tasks => tasks.forEach(t=>q.commitLoaded(t.systemId,t.lod,t.gen));
  finish(q.setBaseLod("lod1"));
  const focus = (id, t, distance=.5) => q.updateFocus(id, distance, t);
  assert.equal(focus("muscular",0),undefined);
  assert.equal(focus("muscular",450),undefined);
  const boost = focus("muscular",501);
  assert.deepEqual(boost.map(t=>t.lod),["lod0"]);
  finish(boost);
  assert.equal(focus("muscular",1300,.9),undefined);
  focus("skeletal",1400);
  const change = focus("skeletal",2000);
  assert.equal(change.length,2);
  finish(change);
  assert.equal(q.systems.get("muscular").loadedLod,"lod1");
  focus("skeletal",2100,1.2);
  finish(focus("skeletal",2700,1.2));
  assert.equal(q.systems.get("skeletal").loadedLod,"lod1");
  q.setBaseLod("lod1",new Map(),true);
  assert.equal(focus("muscular",3300),undefined);
  assert.equal(focus("muscular",4100),undefined);
  assert.equal(q.focusSystem,null);
}

// 5. Pure ray-AABB slab tests
{
  // Ray along -Z hitting unit box centered at origin from z = 2
  const tHit = intersectRayAabb(0, 0, 2, 1e12, 1e12, -1, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 10);
  assert.ok(Math.abs(tHit - 1.5) < 1e-6, `Expected t=1.5, got ${tHit}`);
  // Origin inside box -> entry distance 0
  const tInside = intersectRayAabb(0, 0, 0, 1e12, 1e12, -1, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 10);
  assert.equal(tInside, 0);
  // Clamped by maxDist
  const tClamped = intersectRayAabb(0, 0, 2, 1e12, 1e12, -1, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 1.0);
  assert.equal(tClamped, -1);
  // Miss
  const tMiss = intersectRayAabb(2, 0, 2, 1e12, 1e12, -1, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 10);
  assert.equal(tMiss, -1);
}
console.log("[PASS] Pure ray-AABB slab intersection tests");

// 6. Live av-server versioned cache-busting contract checks
if (BASE_URL) {
  const sysRes = await fetch(`${BASE_URL}/api/v1/systems`);
  assert.equal(sysRes.status, 200);
  const sysJson = await sysRes.json();
  const skel = sysJson.systems.find((s) => s.id === "skeletal") || sysJson.systems[0];
  assert.ok(skel?.shards?.lod1?.url, "Missing lod1 shard URL");
  const verUrl = skel.shards.lod1.url;
  assert.match(verUrl, /\.glb\?v=[0-9a-f]{12}$/, `Expected ?v=<12-hex> on shard URL, got ${verUrl}`);

  const okRes = await fetch(`${BASE_URL}${verUrl}`);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  await okRes.arrayBuffer();

  const rawPath = verUrl.split("?")[0];
  const unvRes = await fetch(`${BASE_URL}${rawPath}`);
  assert.equal(unvRes.status, 200);
  assert.equal(unvRes.headers.get("cache-control"), "public, max-age=60");
  await unvRes.arrayBuffer();

  const staleRes = await fetch(`${BASE_URL}${rawPath}?v=deadbeef0000`);
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.headers.get("cache-control"), "no-store");
  console.log(`[PASS] Live av-server SHA-256 cache-busting & 409 mismatch guard (${verUrl})`);
} else {
  console.log("[INFO] Set AV_TEST_URL=http://127.0.0.1:18083 to run live HTTP cache-busting checks");
}
