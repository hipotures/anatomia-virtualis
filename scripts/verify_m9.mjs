import assert from "node:assert/strict";
import {
  clampPointToBounds,
  constrainOrbitPose,
  getEnvironmentCameraBounds,
} from "../web/static/camera-bounds.js";
import { intersectRayAabb } from "../web/static/picking.js";
import { surfaceTag } from "../web/static/cut-surface.js";
import { contours } from "../web/static/section-worker.js";
import { decodePreparation } from "../web/static/preparations.js";
import { computeOrbitYawDelta } from "../web/static/vr-logic.js";

for (const inv of [Infinity, -Infinity]) {
  for (const x of [-1, 0, 1])
    assert.equal(intersectRayAabb(x, 0, 3, inv, Infinity, -1, -1, -1, -1, 1, 1, 1, 10), 2);
  for (const x of [-2, 2])
    assert.equal(intersectRayAabb(x, 0, 3, inv, Infinity, -1, -1, -1, -1, 1, 1, 1, 10), -1);
}
for (const name of ["Liver", "Left medial segment of liver (IV)", "Thyroid gland"])
  assert.equal(surfaceTag(name, 20), 64, name);
for (const name of ["Bile duct", "Pancreatic duct", "Urinary bladder", "Gallbladder"])
  assert.equal(surfaceTag(name, 20), 0, name);
assert.equal(surfaceTag("Apical bronchus of left lung", 21), 0);
assert.equal(surfaceTag("Superior lobe of left lung", 21), 64);
assert.equal(surfaceTag("Ascending colon", 22), 96);
assert.equal(surfaceTag("Mucosa of stomach", 22), 127);
assert.equal(surfaceTag("Stomach", 22), 96);
assert.equal(surfaceTag("Ileum", 22), 96);
assert.equal(surfaceTag("Tongue", 22), 0);
assert.equal(surfaceTag("Femur.r", 7), 32);
assert.equal(surfaceTag("Cornea.l", 24), -127);
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const vertices = [0, 0, 1, -1, 0, -1, 1, 0, -1, 0, 1, -1];
const triangles = [0, 1, 2, 0, 2, 3, 0, 3, 1];
assert.equal(contours(vertices, triangles, identity)[0].closed, true);
assert.equal(contours(vertices, triangles.slice(0, 6), identity)[0].closed, false);
assert.throws(() => decodePreparation({ version: 99 }, {}, {}), /Incompatible/);

// Room camera bounds: open modes (studio, MR passthrough) stay unbounded; theatrum & lab clamp floor/ceiling/walls.
assert.equal(getEnvironmentCameraBounds("studio"), null);
assert.equal(getEnvironmentCameraBounds("theatrum", { passthroughActive: true }), null);
assert.equal(getEnvironmentCameraBounds("lab", { passthroughActive: true }), null);

const studioUnder = constrainOrbitPose([0, 0.88, 0], 0, -Math.PI / 2 + 0.001, 2.72, null);
assert.ok(studioUnder.eye[1] < -1.5, "Studio camera must remain free to orbit below the floor");

const theatrumBounds = getEnvironmentCameraBounds("theatrum");
const theatrumUnder = constrainOrbitPose([0, 0.88, 0], 0, -Math.PI / 2 + 0.001, 2.72, theatrumBounds);
assert.ok(theatrumUnder.eye[1] >= theatrumBounds.minY - 1e-9, "Theatrum camera must stay above floor");
const theatrumFar = constrainOrbitPose([15, -4, 15], Math.PI / 4, -0.5, 10, theatrumBounds);
assert.ok(Math.hypot(theatrumFar.eye[0], theatrumFar.eye[2]) <= theatrumBounds.maxRadius + 1e-9);
assert.ok(theatrumFar.eye[1] >= theatrumBounds.minY - 1e-9 && theatrumFar.eye[1] <= theatrumBounds.maxY + 1e-9);

const vrTheatrumBounds = getEnvironmentCameraBounds("theatrum", { center: [0, 0, -1.55] });
const vrHead = clampPointToBounds([12, -0.5, -1.55], vrTheatrumBounds);
assert.ok(vrHead[1] >= vrTheatrumBounds.minY - 1e-9);
assert.ok(Math.hypot(vrHead[0], vrHead[2] + 1.55) <= vrTheatrumBounds.maxRadius + 1e-9);

const labBounds = getEnvironmentCameraBounds("lab");
const labUnder = constrainOrbitPose([0, 0.88, 0], 0, -Math.PI / 2 + 0.001, 2.72, labBounds);
assert.ok(labUnder.eye[1] >= labBounds.minY - 1e-9, "Lab camera must stay above floor");
const labTop = constrainOrbitPose([0, 0.88, 0], 0, Math.PI / 2 - 0.001, 5.5, labBounds);
assert.ok(labTop.eye[1] <= labBounds.maxY + 1e-9, "Lab camera must stay below ceiling");
for (let deg = 0; deg < 360; deg += 15) {
  const rad = (deg * Math.PI) / 180;
  const pose = constrainOrbitPose([0, 0.88, 0], rad, -0.6, 6.5, labBounds);
  assert.ok(pose.eye[0] >= labBounds.minX - 1e-9 && pose.eye[0] <= labBounds.maxX + 1e-9);
  assert.ok(pose.eye[1] >= labBounds.minY - 1e-9 && pose.eye[1] <= labBounds.maxY + 1e-9);
  assert.ok(pose.eye[2] >= labBounds.minZ - 1e-9 && pose.eye[2] <= labBounds.maxZ + 1e-9);
}

assert.equal(computeOrbitYawDelta(0.1, 1.0), 0, "Orbit stick inside deadzone must be 0");
assert.ok(computeOrbitYawDelta(1.0, 0.5) > 0.5, "Right stick right must orbit positively (+Y CCW around model)");
assert.ok(computeOrbitYawDelta(-1.0, 0.5) < -0.5, "Right stick left must orbit negatively around model");

console.log("[PASS] Parallel slab boundaries, closed and open cuts, preparation version, room camera bounds, VR model orbit");
