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
  computeOneHandBodyGrabPose,
  computePalmHullTransform,
  computePinchRingState,
  computeTwoHandPinchPose,
  detectFist,
  detectPalmFacingHead,
} from "../web/static/hand-logic.js";
import {
  clampModelPoseToFloor,
  computeCanonicalAnatomyPivot,
  computeFloorStandingPose,
  computeHeightNormalizationScale,
  chooseClearMrPlacement,
  cycleHeightPreset,
} from "../web/static/vr-logic.js";
import {
  buildMrSessionInitTiers,
  cycleEnvOcclusionMode,
  linearMetersToFragDepth,
} from "../web/static/mr-occlusion.js";
import {
  clipTissueSide,
  defaultTissueSide,
} from "../web/static/materials.js";
import { sanitizePrefs } from "../web/static/i18n.js";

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
for (const f of ["hand-logic.js", "mr-occlusion.js", "vr-hands.js", "vr-controls.js", "vr-panels.js", "anatomy-scene.js", "ui.js", "app.js"]) {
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

// 7. MR floor grounding, y >= 0 floor clamp, magnetic snap, and 1-hand body grab
{
  const footY = 0.003446;
  // Facing +X (headYaw = -PI/2 -> fwd = (+1, 0))
  const placed = computeFloorStandingPose([1.0, 1.62, 0.5], -Math.PI / 2, 1.5, footY, 1.0);
  assert.ok(Math.abs(placed.pos[0] - 2.5) < 1e-5, "Model should stand 1.5 m ahead along +X");
  assert.ok(Math.abs(placed.pos[1] - -footY) < 1e-6, "Lowest foot vertex must sit at world y = 0");
  assert.ok(Math.abs(placed.pos[2] - 0.5) < 1e-5);

  // Pushing below floor clamps cleanly to floorY
  const below = clampModelPoseToFloor([0, -0.65, -1.5], 1.5, { minFootLocalY: footY });
  assert.equal(below.clamped, true);
  assert.ok(Math.abs(below.pos[1] - -footY * 1.5) < 1e-6);

  // Lifting well above floor stays lifted; releasing within 12 cm magnetically snaps to floor
  const lifted = clampModelPoseToFloor([0, 0.45, -1.5], 1.0, {
    minFootLocalY: footY,
    snapOnRelease: true,
  });
  assert.equal(lifted.clamped, false);
  assert.equal(lifted.snapped, false);
  assert.ok(Math.abs(lifted.pos[1] - 0.45) < 1e-6);

  const nearFloor = clampModelPoseToFloor([0, 0.08, -1.5], 1.0, {
    minFootLocalY: footY,
    snapOnRelease: true,
  });
  assert.equal(nearFloor.snapped, true);
  assert.ok(Math.abs(nearFloor.pos[1] - -footY) < 1e-6);

  // 1-hand pinch body grab respects floor clamp & rotates yaw
  const grab = computeOneHandBodyGrabPose(
    [0.2, 1.2, -0.4],
    [0.5, 0.5, -0.6],
    0.0,
    0.3,
    [0, 0, -1.5],
    0.0,
    { minFootLocalY: footY, scale: 1.0 }
  );
  assert.equal(grab.clampedToFloor, true);
  assert.ok(Math.abs(grab.pos[1] - -footY) < 1e-6);
  assert.ok(Math.abs(grab.pos[0] - 0.3) < 1e-6);
  assert.ok(grab.yaw > 0.3);
}
console.log("[PASS] MR floor grounding, y >= 0 clamp, magnetic snap & 1-hand body grab");

// 8. Pinch feedback ring, palm depth-occluder hull, handOcclusion pref & clipTissueSide policy
{
  const far = computePinchRingState([0, 0, 0], [0.12, 0, 0], false);
  assert.equal(far.visible, false);
  const close = computePinchRingState([0, 0, 0], [0.04, 0, 0], false);
  assert.equal(close.visible, true);
  assert.ok(close.progress > 0 && close.progress < 1);
  const active = computePinchRingState([0, 0, 0], [0.015, 0, 0], true);
  assert.equal(active.visible, true);
  assert.equal(active.progress, 1);

  const hull = computePalmHullTransform(
    [0, 1.2, -0.3],
    [0.035, 1.2, -0.39],
    [0.005, 1.2, -0.40],
    [-0.02, 1.2, -0.395],
    [-0.04, 1.2, -0.38]
  );
  assert.ok(hull !== null);
  assert.ok(hull.scale[0] >= 0.065 && hull.scale[2] >= 0.065);

  assert.equal(sanitizePrefs({}).handOcclusion, true);
  assert.equal(sanitizePrefs({ handOcclusion: false }).handOcclusion, false);

  const mockThree = { FrontSide: 0, DoubleSide: 2 };
  assert.equal(clipTissueSide(mockThree, "vascular", 0), 0, "XR retains front-face vessel culling");
  for (const detail of [1, 2])
    assert.equal(clipTissueSide(mockThree, "vascular", detail), 2, "Flat screens expose vessel lining");
  assert.equal(clipTissueSide(mockThree, "nervous"), 0, "nervous must remain FrontSide under clip");
  assert.equal(clipTissueSide(mockThree, "lymphatic"), 0, "lymphatic must remain FrontSide under clip");
  assert.equal(clipTissueSide(mockThree, "skeletal"), 2, "skeletal uses DoubleSide + fast interior exit");
  assert.equal(clipTissueSide(mockThree, "muscular"), 2, "muscular uses DoubleSide + fast interior exit");
  assert.equal(clipTissueSide(mockThree, "visceral"), 2, "visceral uses DoubleSide + fast interior exit");
  assert.equal(defaultTissueSide(mockThree, "muscular"), 0);
}
console.log("[PASS] Pinch ring, palm hull, handOcclusion pref & clipTissueSide FrontSide policy");

// 9. Canonical central-axis pivot (180° yaw keeps skull/spine/pelvis center < 1 cm, minY === 0) & 1.75 m height
{
  // Synthetic asymmetric limbs + centered spine/skull + shifted feet minY = 0.0034 m
  const mockStructs = [
    { id: 1, system_id: "skeletal", bbox_min: [-0.06, 1.59, 0.01], bbox_max: [0.06, 1.7076, 0.09] }, // skull
    { id: 2, system_id: "skeletal", bbox_min: [-0.3346, 0.0092, -0.1128], bbox_max: [0.3346, 1.7055, 0.1373] }, // skeleton
    { id: 3, system_id: "vascular", bbox_min: [-0.335, 0.0034, -0.131], bbox_max: [0.335, 1.701, 0.137] }, // plantar vein minY
    { id: 4, system_id: "skeletal", bbox_min: [-0.06, 0.87, -0.09], bbox_max: [0.06, 0.98, 0.01] }, // sacrum
  ];
  const pv = computeCanonicalAnatomyPivot(mockStructs);
  assert.ok(Math.abs(pv.pivotX - 0.0) < 1e-4, "Skeletal pivotX should be centered");
  assert.ok(Math.abs(pv.pivotY - 0.0034) < 1e-6, "pivotY must equal full-body foot minY");
  assert.ok(Math.abs(pv.pivotZ - 0.01225) < 1e-4, "Skeletal pivotZ must match skeletal midpoint");
  assert.ok(Math.abs(pv.rawHeight - (1.7076 - 0.0034)) < 1e-5);

  const norm175 = computeHeightNormalizationScale(pv.rawHeight, "1.75");
  assert.ok(Math.abs(norm175.heightMeters - 1.75) < 1e-6);
  const minYAfter = (pv.fullMinY - pv.pivotY) * norm175.scale;
  const maxYAfter = (pv.fullMaxY - pv.pivotY) * norm175.scale;
  assert.ok(Math.abs(minYAfter) < 1e-9, `Expected exact minY === 0, got ${minYAfter}`);
  assert.ok(Math.abs(maxYAfter - 1.75) < 1e-6, `Expected normalized height 1.75 m, got ${maxYAfter}`);

  // Rotating rootGroup by 180° around Y keeps skeletal axis center within < 1 cm
  const skelCenterLocal = [
    (0.0 - pv.pivotX) * norm175.scale,
    (0.92 - pv.pivotY) * norm175.scale,
    (0.01225 - pv.pivotZ) * norm175.scale,
  ];
  const rot180 = [-skelCenterLocal[0], skelCenterLocal[1], -skelCenterLocal[2]];
  const driftXZ = Math.hypot(rot180[0] - skelCenterLocal[0], rot180[2] - skelCenterLocal[2]);
  assert.ok(driftXZ < 0.01, `Expected < 1 cm central axis drift after 180 deg yaw, got ${driftXZ}`);

  assert.equal(cycleHeightPreset("1.75"), "1.85");
  assert.equal(cycleHeightPreset("1.85"), "raw");
  assert.equal(cycleHeightPreset("raw"), "1.65");
  assert.equal(cycleHeightPreset("1.65"), "1.75");
}
console.log("[PASS] Canonical central-axis pivot (180 deg < 1 cm drift, minY === 0) & 1.75 m normalization");

// 10. WebXR AR session tiers, depth-to-fragDepth math & envOcclusion mode cycling
{
  const tiers = buildMrSessionInitTiers();
  assert.equal(tiers.length, 3);
  assert.deepEqual(buildMrSessionInitTiers({ depth: false }), [tiers[2]]);
  const opt = tiers[0].init.optionalFeatures;
  for (const feat of ["local-floor", "unbounded", "hand-tracking", "depth-sensing", "mesh-detection", "plane-detection", "hit-test"]) {
    assert.ok(opt.includes(feat), `Tier 0 optionalFeatures missing '${feat}'`);
  }
  for (const tier of tiers) {
    assert.ok(tier.init.optionalFeatures.includes("unbounded"), `Tier '${tier.label}' must request 'unbounded' for boundaryless MR`);
    assert.ok(!tier.init.optionalFeatures.includes("bounded-floor"), `Tier '${tier.label}' must NOT request 'bounded-floor' in immersive-ar (triggers Quest Guardian loop)`);
  }
  assert.deepEqual(tiers[0].init.depthSensing.usagePreference, ["gpu-optimized", "cpu-optimized"]);
  assert.equal(tiers[2].init.depthSensing, undefined, "Final fallback tier must omit depthSensing");

  // Standard Three.js perspective projection (near=0.05, far=60):
  // proj22 = -(far+near)/(far-near), proj32 = -2*far*near/(far-near)
  const near = 0.05, far = 60;
  const proj22 = -(far + near) / (far - near);
  const proj32 = (-2 * far * near) / (far - near);
  const dClose = linearMetersToFragDepth(0.5, proj22, proj32, 0.025);
  const dMid = linearMetersToFragDepth(2.0, proj22, proj32, 0.025);
  const dFar = linearMetersToFragDepth(4.0, proj22, proj32, 0.025);
  assert.ok(dClose < dMid && dMid < dFar && dFar < 1.0, "Monotonic depth ordering expected (0.5m < 2m < 4m < 1.0)");
  assert.equal(linearMetersToFragDepth(0, proj22, proj32), 1.0, "Invalid zero depth must not occlude");

  assert.equal(cycleEnvOcclusionMode("depth"), "mesh");
  assert.equal(cycleEnvOcclusionMode("mesh"), "hands");
  assert.equal(cycleEnvOcclusionMode("hands"), "off");
  assert.equal(cycleEnvOcclusionMode("off"), "depth");
  assert.equal(sanitizePrefs({}).envOcclusionMode, "depth");
  assert.equal(sanitizePrefs({}).heightPreset, "1.75");
}
console.log("[PASS] WebXR MR session feature tiers, depth-to-NDC math & envOcclusion prefs");

// 11. Wall-aware MR initial placement (never spawn the body inside a real wall)
{
  // No room geometry -> unchanged 1.5 m along gaze
  let c = chooseClearMrPlacement(0.3, () => Infinity);
  assert.equal(c.yaw, 0.3);
  assert.equal(c.distanceM, 1.5);
  assert.equal(c.adjusted, false);
  // Wall 1.2 m ahead -> pulled closer to 0.75? (1.2 - 0.45 = 0.75 < 0.8) -> rotate to open side
  const wallAhead = (yaw) => (Math.abs(yaw) < 1e-6 ? 1.2 : 4.0);
  c = chooseClearMrPlacement(0, wallAhead);
  assert.ok(Math.abs(c.yaw) > 0.1, "Expected alternate yaw when gaze direction is blocked");
  assert.equal(c.distanceM, 1.5);
  // Wall 1.6 m ahead -> stay on gaze, pull in to 1.15 m
  c = chooseClearMrPlacement(0, () => 1.6);
  assert.equal(c.yaw, 0);
  assert.ok(Math.abs(c.distanceM - 1.15) < 1e-9);
  assert.equal(c.adjusted, true);
  // Corner: everything cramped -> most open direction, >= 0.6 m
  c = chooseClearMrPlacement(0, (yaw) => (Math.abs(yaw - Math.PI) < 1e-6 ? 1.1 : 0.7));
  assert.ok(Math.abs(c.yaw - Math.PI) < 1e-6);
  assert.ok(c.distanceM >= 0.6);
}
console.log("[PASS] Wall-aware MR placement (pull-in, alternate yaw, corner fallback)");
