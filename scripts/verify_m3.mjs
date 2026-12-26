#!/usr/bin/env node
// Automated M3 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. Syntax of all VR ES modules (`vr-logic.js`, `vr-panels.js`, `vr-controls.js`)
//  2. Auto 72Hz (13.9 ms) adaptive quality controller step-down & step-up hysteresis
//  3. On-panel A-Z VR keyboard typing + live LA/PL/EN search against av-server
//  4. Touch Plus gesture math (locomotion, ±30° snap-turn latch, elevator, 2-hand scale,
//     2-hand explosion sculpting, X visual cycle, Y UI visibility cycle)
//  5. Curved 3-panel cockpit arc layout & live HTTP serving of all VR assets

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  FRAME_BUDGET_72HZ_MS,
  QualityController,
  VrKeyboardState,
  computeElevatorDelta,
  computeLocomotionDelta,
  computePanelArcLayout,
  computeSnapTurn,
  computeTwoHandExplode,
  computeTwoHandScale,
  cycleUiVisibility,
  cycleVisualMode,
} from "../web/static/vr-logic.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// 1. ES module syntax checks
for (const f of ["vr-logic.js", "vr-panels.js", "vr-controls.js", "anatomy-scene.js", "app.js"]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] VR ES module syntax checks");

// 2. Auto 72Hz QualityController hysteresis tests
{
  const qc = new QualityController("auto");
  assert.equal(qc.currentSettings().tier, "balanced");
  assert.equal(qc.currentSettings().lod, "lod1");

  // Simulate sustained >16 ms frames (over 13.9 ms 72Hz budget) -> must step down to perf
  let steppedDown = false;
  for (let i = 0; i < 120; i++) {
    const res = qc.recordFrame(17.5);
    if (res.changed) {
      steppedDown = true;
      assert.ok(res.settings.dpr < 1.0, `Expected DPR step-down, got ${res.settings.dpr}`);
      break;
    }
  }
  assert.ok(steppedDown, "Auto 72Hz controller failed to step down under heavy load");

  // Simulate sustained fast 8.5 ms frames -> must conservatively step back up after hysteresis
  let steppedUp = false;
  for (let i = 0; i < 600; i++) {
    const res = qc.recordFrame(8.5);
    if (res.changed) {
      steppedUp = true;
      assert.ok(res.settings.dpr >= 1.0, `Expected DPR step-up, got ${res.settings.dpr}`);
      break;
    }
  }
  assert.ok(steppedUp, "Auto 72Hz controller failed to recover when headroom returned");

  // Explicit profiles lock DPR and LOD
  const hi = qc.setProfile("high");
  assert.equal(hi.lod, "lod0");
  assert.equal(hi.dpr, 1.25);
  const perf = qc.setProfile("perf");
  assert.equal(perf.lod, "lod1");
  assert.ok(perf.dpr < 0.85);
  assert.ok(Math.abs(FRAME_BUDGET_72HZ_MS - 13.8889) < 0.01);
}
console.log("[PASS] Auto 72Hz (13.9 ms) adaptive quality step-down & step-up hysteresis");

// 3. Touch Plus locomotion, snap-turn, elevator, 2-hand scale, 2-hand explode, shortcuts
{
  // Deadzone suppresses stick drift
  assert.deepEqual(computeLocomotionDelta(0.12, -0.1, 0, 0.016), [0, 0]);
  // Pushing Left Stick forward (sy = -1) at yaw = 0 moves along -Z
  const [dx, dz] = computeLocomotionDelta(0, -1, 0, 1.0, 0.2, 1.6);
  assert.ok(Math.abs(dx) < 1e-6 && Math.abs(dz + 1.6) < 1e-6);

  // Snap-turn ±30° latches until released below 0.28
  const s1 = computeSnapTurn(0.85, false, 30);
  assert.equal(s1.latched, true);
  assert.ok(Math.abs(s1.deltaRad + Math.PI / 6) < 1e-6);
  const s2 = computeSnapTurn(0.85, s1.latched, 30);
  assert.equal(s2.deltaRad, 0);
  assert.equal(s2.latched, true);
  const s3 = computeSnapTurn(0.1, s2.latched, 30);
  assert.equal(s3.latched, false);

  // Elevator up (ry = -1) raises Y
  assert.ok(computeElevatorDelta(-1, 1.0) > 1.0);
  assert.equal(computeElevatorDelta(0.1, 1.0), 0);

  // Two-hand scaling clamped safely in [0.35, 5.0]
  assert.ok(Math.abs(computeTwoHandScale(1.0, 0.4, 0.8) - 2.0) < 1e-6);
  assert.equal(computeTwoHandScale(1.0, 0.1, 2.0), 5.0);
  assert.equal(computeTwoHandScale(1.0, 1.0, 0.05), 0.35);

  // Two-hand explosion sculpting clamped in [0, 1]
  assert.ok(Math.abs(computeTwoHandExplode(0.0, 0.2, 0.475, 0.55) - 0.5) < 1e-6);
  assert.equal(computeTwoHandExplode(0.8, 0.2, 1.0, 0.55), 1.0);
  assert.equal(computeTwoHandExplode(0.1, 0.6, 0.1, 0.55), 0.0);

  // Button cycles
  assert.equal(cycleUiVisibility("panels"), "beams");
  assert.equal(cycleUiVisibility("beams"), "clean");
  assert.equal(cycleUiVisibility("clean"), "panels");
  assert.equal(cycleVisualMode("normal"), "ghost_skeleton");
  assert.equal(cycleVisualMode("ghost_skeleton"), "xray");
  assert.equal(cycleVisualMode("xray"), "normal");

  // Curved 3-panel cockpit symmetry
  const layout = computePanelArcLayout([0, 1.6, 0], 0);
  assert.ok(layout.nav.pos[0] < 0 && layout.info.pos[0] > 0);
  assert.ok(Math.abs(layout.nav.pos[0] + layout.info.pos[0]) < 1e-6);
  assert.ok(layout.ctrl.pos[1] < layout.nav.pos[1], "ctrl console must sit below eye line");
}
console.log("[PASS] Touch Plus gesture math, shortcuts, and 3-panel curved cockpit layout");

// 4. On-panel A-Z VR keyboard + live LA/PL/EN search against av-server
{
  const kb = new VrKeyboardState();
  for (const ch of ["K", "O", "S", "C", "SPACE", "U", "D", "O", "W", "A"]) {
    kb.press(ch);
  }
  assert.equal(kb.query, "kosc udowa");
  kb.press("⌫");
  assert.equal(kb.query, "kosc udow");
  kb.press("A");
  assert.equal(kb.query, "kosc udowa");

  if (BASE_URL) {
    for (const asset of ["/static/vr-logic.js", "/static/vr-panels.js", "/static/vr-controls.js"]) {
      const r = await fetch(`${BASE_URL}${asset}`);
      assert.equal(r.status, 200, `Expected 200 for ${asset}`);
    }
    const plResp = await fetch(
      `${BASE_URL}/api/v1/structures/search?q=${encodeURIComponent(kb.query)}&limit=5`
    ).then((r) => r.json());
    assert.ok(plResp.count >= 2, "Expected Polish VR keyboard search 'kosc udowa' to match Femur");
    assert.equal(plResp.results[0].name_pl, "Kość udowa");

    kb.press("CLEAR");
    for (const ch of ["S", "T", "E", "R", "N", "U", "M"]) kb.press(ch);
    const laResp = await fetch(
      `${BASE_URL}/api/v1/structures/search?q=${encodeURIComponent(kb.query)}&limit=5`
    ).then((r) => r.json());
    assert.ok(laResp.count >= 1, "Expected Latin VR keyboard search 'sternum' to match");
    console.log(
      `[PASS] On-panel VR A-Z keyboard search verified live (PL 'kosc udowa' -> ${plResp.count} hits, LA 'sternum' -> ${laResp.count} hits)`
    );
  } else {
    console.log("[PASS] On-panel VR A-Z keyboard state machine");
  }
}
