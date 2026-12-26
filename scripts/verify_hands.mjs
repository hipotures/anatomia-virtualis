#!/usr/bin/env node
// Automated WebXR Hand Tracking & A-Frame 1.8.0 verification script (Node.js >= 22).
// Verifies:
//  1. Vendored A-Frame 1.8.0 (Three.js r184) & MeshoptDecoder 1.3.0 capabilities
//  2. ES module syntax checks across hand-tracking and VR integration modules
//  3. OneEuroFilter3D optical jitter damping vs fast-motion tracking
//  4. PinchDetector hysteresis (22 mm engage / 36 mm release)
//  5. Palm-facing-head (Wrist Dock) & closed-fist (Clip Freeze) hysteresis detectors
//  6. Stable hand aim ray & 2-hand pinch scaling/translation math

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  OneEuroFilter3D,
  PinchDetector,
  XR_HAND_BONES,
  XR_HAND_JOINTS,
  computeHandRay,
  computeTwoHandPinchPose,
  detectFist,
  detectPalmFacingHead,
} from "../web/static/hand-logic.js";

// 1. Vendored A-Frame 1.8.0 & Three.js r184 check
{
  const af = fs.readFileSync(path.resolve("web/vendor/aframe.min.js"), "utf8");
  assert.ok(af.includes("1.8.0"), "Expected vendored A-Frame 1.8.0");
  assert.ok(af.includes('"184"') || af.includes("'184'"), "Expected Three.js r184 inside A-Frame 1.8.0");
  assert.ok(af.includes("isBatchedMesh"), "Expected THREE.BatchedMesh");
  assert.ok(af.includes("XRHand"), "Expected WebXR XRHand support");
}
console.log("[PASS] Vendored A-Frame 1.8.0 (Three.js r184) & BatchedMesh/XRHand presence");

// 2. ES module syntax checks
for (const f of ["hand-logic.js", "vr-hands.js", "vr-controls.js", "anatomy-scene.js", "app.js"]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
assert.equal(XR_HAND_JOINTS.length, 25);
assert.equal(XR_HAND_BONES.length, 24);
console.log("[PASS] Hand-tracking ES module syntax & 25-joint / 24-bone table");

// 3. OneEuroFilter3D jitter damping & fast step response
{
  const f = new OneEuroFilter3D({ minCutoff: 1.8, beta: 0.055 });
  const dt = 1 / 72;
  let maxErr = 0;
  f.filter([0, 0, 0], dt);
  // Alternate ±3 mm optical jitter at rest
  for (let i = 0; i < 40; i++) {
    const jitter = i % 2 === 0 ? 0.003 : -0.003;
    const out = f.filter([jitter, 0, 0], dt);
    if (i > 10) maxErr = Math.max(maxErr, Math.abs(out[0]));
  }
  assert.ok(maxErr < 0.0015, `Expected jitter damped < 1.5 mm, got ${(maxErr * 1000).toFixed(2)} mm`);

  // Fast intentional movement (30 cm jump) should converge rapidly
  let cur = [0, 0, 0];
  for (let i = 0; i < 18; i++) {
    cur = f.filter([0.3, 0, 0], dt);
  }
  assert.ok(cur[0] > 0.25, `Expected fast catch-up > 0.25 m, got ${cur[0].toFixed(3)} m`);
}
console.log("[PASS] OneEuroFilter3D optical jitter damping & responsive tracking");

// 4. PinchDetector hysteresis
{
  const p = new PinchDetector();
  const r1 = p.update([0, 0, 0], [0.05, 0, 0]);
  assert.equal(r1.active, false);
  assert.equal(r1.justStarted, false);

  // Deadband (28 mm) does not engage yet
  const r2 = p.update([0, 0, 0], [0.028, 0, 0]);
  assert.equal(r2.active, false);

  // Engage at 19 mm
  const r3 = p.update([0, 0, 0], [0.019, 0, 0]);
  assert.equal(r3.active, true);
  assert.equal(r3.justStarted, true);

  // Stays engaged in hysteresis zone (30 mm)
  const r4 = p.update([0, 0, 0], [0.030, 0, 0]);
  assert.equal(r4.active, true);
  assert.equal(r4.justStarted, false);
  assert.equal(r4.justEnded, false);

  // Releases at 38 mm
  const r5 = p.update([0, 0, 0], [0.038, 0, 0]);
  assert.equal(r5.active, false);
  assert.equal(r5.justEnded, true);
}
console.log("[PASS] PinchDetector 22 mm / 36 mm hysteresis");

// 5. Palm-facing-head (Wrist Dock) & Fist (Clip Freeze)
{
  // Head at (0, 1.6, 0), wrist in front at (0, 1.35, -0.35), palm facing up+back toward head
  const wrist = [0, 1.35, -0.35];
  const head = [0, 1.6, 0];
  const facingNorm = [0, 0.58, 0.81];
  const awayNorm = [0, -0.8, -0.6];
  assert.equal(detectPalmFacingHead(wrist, facingNorm, head, false), true);
  assert.equal(detectPalmFacingHead(wrist, awayNorm, head, false), false);

  // Closed fist: tips ~7.5 cm from wrist
  const closedTips = [
    [0, 1.42, -0.35],
    [0.02, 1.42, -0.35],
    [-0.02, 1.42, -0.35],
    [0, 1.43, -0.35],
  ];
  const openTips = [
    [0, 1.52, -0.35],
    [0.02, 1.54, -0.35],
    [-0.02, 1.52, -0.35],
    [0, 1.49, -0.35],
  ];
  assert.equal(detectFist(wrist, closedTips, false), true);
  assert.equal(detectFist(wrist, openTips, true), false);
}
console.log("[PASS] Palm-facing Wrist Dock & closed-fist Clip Freeze detectors");

// 6. Stable hand ray & 2-hand pinch scaling
{
  const ray = computeHandRay([0.2, 1.2, -0.3], [0.2, 1.22, -0.4], [0, 1.6, 0]);
  assert.ok(ray !== null);
  const len = Math.hypot(ray.dir[0], ray.dir[1], ray.dir[2]);
  assert.ok(Math.abs(len - 1.0) < 1e-6, "Hand ray direction must be normalized");
  assert.ok(ray.dir[2] < -0.5, "Forward pointing hand ray should aim toward -Z");

  // Double hand separation -> 2x scale centered around midpoint
  const pose = computeTwoHandPinchPose(
    [-0.15, 1.2, -0.4],
    [0.15, 1.2, -0.4],
    [-0.30, 1.2, -0.4],
    [0.30, 1.2, -0.4],
    1.0,
    [0, 0, -1.5]
  );
  assert.ok(Math.abs(pose.scale - 2.0) < 1e-5, "Doubling pinch distance should double scale");
  assert.ok(Math.abs(pose.pos[0]) < 1e-5);
}
console.log("[PASS] Hand aim ray & 2-hand pinch scaling math");
