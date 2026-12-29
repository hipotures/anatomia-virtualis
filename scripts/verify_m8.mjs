#!/usr/bin/env node
// Automated M8 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. ES module syntax checks across all M8 interactive dissection & exam hygiene modules
//  2. DissectionHistory (Undo/Redo, branch pruning, 600 ms coalesce, 100-step capacity cap)
//  3. isStructureVisible precedence (maxDissectionLayer, lockedIds, selectedId, showFascia, isolatedId)
//  4. computeDynamicSpreadOffsets (0/1/7 systems non-overlapping gallery + carousel centering)
//  5. Local Explode neighborhood isolation (nearby parts displace; distant parts stay fixed)
//  6. computeBodyPoseTransform (Standing, Supine, Prone exact Theatrum table-top alignment)
//  7. PinQuizController double-submit guard (expectedIndex + rapid duplicate-pick debounce)
//  8. Live av-server asset availability & manifest dissection_layer coverage (when AV_TEST_URL is set)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  DISSECTION_LAYERS,
  collectLocalExplodeSet,
  computeBodyPoseTransform,
  computeDynamicSpreadOffsets,
  computeStructureOffset,
  isStructureVisible,
} from "../web/static/dissection.js";
import { DissectionHistory, MAX_HISTORY_STEPS } from "../web/static/dissection-history.js";
import { PinQuizController } from "../web/static/quiz.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// 1. ES module syntax checks
for (const f of [
  "dissection-history.js",
  "dissection.js",
  "anatomy-scene.js",
  "vr-controls.js",
  "vr-panels.js",
  "ui.js",
  "i18n.js",
  "quiz.js",
  "app.js",
]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] M8 ES module syntax checks");

// 2. DissectionHistory unit checks
{
  const h = new DissectionHistory();
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);

  h.push({ type: "peel", label: "Peel Deltoid", before: { structureId: 10, hidden: false }, after: { structureId: 10, hidden: true }, timestamp: 1000 });
  h.push({ type: "layer", label: "Layer 5", coalesceKey: "layer", before: 6, after: 5, timestamp: 1100 });
  h.push({ type: "layer", label: "Layer 4", coalesceKey: "layer", before: 5, after: 4, timestamp: 1350 }); // within 600 ms -> coalesces
  assert.equal(h.undoStack.length, 2, "Coalesced drag must collapse into a single undo step");
  assert.equal(h.undoStack[1].before, 6);
  assert.equal(h.undoStack[1].after, 4);

  h.push({ type: "layer", label: "Layer 3", coalesceKey: "layer", before: 4, after: 3, timestamp: 2200 }); // > 600 ms -> new step
  assert.equal(h.undoStack.length, 3);

  const u1 = h.undo();
  assert.equal(u1.after, 3);
  assert.equal(h.canRedo(), true);
  const r1 = h.redo();
  assert.equal(r1.after, 3);
  assert.equal(h.canRedo(), false);

  // Branch pruning after undo + new push
  h.undo();
  h.push({ type: "pose", label: "Supine", before: "standing", after: "supine", timestamp: 3000 });
  assert.equal(h.canRedo(), false, "New push after undo must clear redo branch");

  // 100-step cap
  const hCap = new DissectionHistory();
  for (let i = 0; i < MAX_HISTORY_STEPS + 25; i++) {
    hCap.push({ type: "peel", label: `Step ${i}`, before: i, after: i + 1, timestamp: i * 1000 });
  }
  assert.equal(hCap.undoStack.length, MAX_HISTORY_STEPS);
  assert.equal(hCap.undoStack[0].before, 25);
}
console.log("[PASS] DissectionHistory (Undo/Redo, coalesce, branch prune, 100-step cap)");

// 3. Visibility filter precedence
{
  assert.equal(DISSECTION_LAYERS.length, 7);
  const baseState = {
    drilldownIds: null,
    drilldownHideOthers: true,
    isolatedId: null,
    systemVisible: new Map([["muscular", true], ["skeletal", true]]),
    hiddenIds: new Set([99]),
    lockedIds: new Set([5]),
    selectedId: 6,
    maxDissectionLayer: 2,
    showFascia: false,
  };

  const bone = { id: 1, system_id: "skeletal", dissection_layer: 0, primary_tissue: 1 };
  const deepMuscle = { id: 2, system_id: "muscular", dissection_layer: 4, primary_tissue: 2 };
  const lockedFascia = { id: 5, system_id: "muscular", dissection_layer: 6, primary_tissue: 4 };
  const selectedMuscle = { id: 6, system_id: "muscular", dissection_layer: 5, primary_tissue: 2 };
  const peeledBone = { id: 99, system_id: "skeletal", dissection_layer: 0, primary_tissue: 1 };

  assert.equal(isStructureVisible(bone, baseState), true);
  assert.equal(isStructureVisible(deepMuscle, baseState), false, "Outer layer > maxDissectionLayer must hide");
  assert.equal(isStructureVisible(lockedFascia, baseState), true, "Locked structure must survive layer slider & fascia filter");
  assert.equal(isStructureVisible(selectedMuscle, baseState), true, "Selected structure must remain visible");
  assert.equal(isStructureVisible(peeledBone, baseState), false, "Peeled structure must hide");

  const nerve = { id: 41, system_id: "nervous", primary_tissue: 16, za_name: "Lateral femoral cutaneous nerve.l" };
  const nerves = { ...baseState, systemVisible: new Map([["nervous", true]]), maxDissectionLayer: 6 };
  assert.equal(isStructureVisible(nerve, nerves), true);
  nerves.hideCutaneous = true;
  assert.equal(isStructureVisible(nerve, nerves), false);
  assert.equal(isStructureVisible({ ...nerve, za_name: "Musculocutaneous nerve.l" }, nerves), true);
  assert.equal(isStructureVisible(nerve, { ...nerves, selectedId: 41 }), true);
  assert.equal(isStructureVisible(nerve, { ...nerves, lockedIds: new Set([41]) }), true);
  assert.equal(isStructureVisible(nerve, { ...nerves, selectedId: 41, hiddenIds: new Set([41]) }), false);

  const isoState = { ...baseState, isolatedId: 2 };
  assert.equal(isStructureVisible(deepMuscle, isoState), true, "Isolate overrides layer slider");
  assert.equal(isStructureVisible(bone, isoState), false);
}
console.log("[PASS] Anatomical layer & locked/selected/fascia visibility precedence");

// 4. Dynamic Gallery & Carousel Spread
{
  assert.equal(computeDynamicSpreadOffsets([], 1.0).size, 0);
  const one = computeDynamicSpreadOffsets([{ id: "skeletal", width: 0.7 }], 1.0);
  assert.deepEqual(one.get("skeletal"), [0, 0, 0]);

  const seven = [
    { id: "connective", width: 0.62 },
    { id: "lymphatic", width: 0.56 },
    { id: "muscular", width: 0.76 },
    { id: "nervous", width: 0.64 },
    { id: "skeletal", width: 0.72 },
    { id: "vascular", width: 0.66 },
    { id: "visceral", width: 0.44 },
  ];
  const gap = 0.24;
  const gallery = computeDynamicSpreadOffsets(seven, 1.0, { layout: "gallery", gapMeters: gap });
  for (let i = 1; i < seven.length; i++) {
    const prev = seven[i - 1];
    const cur = seven[i];
    const prevRight = gallery.get(prev.id)[0] + prev.width * 0.5;
    const curLeft = gallery.get(cur.id)[0] - cur.width * 0.5;
    assert.ok(
      curLeft - prevRight >= gap - 1e-6,
      `Gallery systems ${prev.id} and ${cur.id} must not overlap (gap=${curLeft - prevRight})`
    );
  }

  const carousel = computeDynamicSpreadOffsets(seven, 1.0, {
    layout: "carousel",
    activeSystemId: "skeletal",
    gapMeters: gap,
  });
  assert.ok(Math.abs(carousel.get("skeletal")[0]) < 1e-6, "Active carousel system must sit at x = 0");
  assert.ok(Math.abs(carousel.get("skeletal")[2]) < 1e-6, "Active carousel system must sit at z = 0");
  assert.ok(carousel.get("connective")[2] < -0.1, "Non-active carousel systems step back in Z");
}
console.log("[PASS] Dynamic Gallery & Carousel Spread non-overlapping math");

// 5. Local Explode neighborhood isolation
{
  const structs = new Map([
    [1, { id: 1, centroid: [0.1, 0.5, 0.0], dissection_layer: 0 }],
    [2, { id: 2, centroid: [0.16, 0.52, 0.04], dissection_layer: 4 }],
    [3, { id: 3, centroid: [-0.2, 1.55, 0.0], dissection_layer: 4 }], // far away (head)
  ]);
  const cluster = collectLocalExplodeSet(1, structs, 0.24);
  assert.equal(cluster.ids.has(1), true);
  assert.equal(cluster.ids.has(2), true);
  assert.equal(cluster.ids.has(3), false, "Distant structure must stay outside Local Explode cluster");

  const nearOff = computeStructureOffset(structs.get(2), "local_explode", 1.0, [0, 0, 0], null, cluster);
  const farOff = computeStructureOffset(structs.get(3), "local_explode", 1.0, [0, 0, 0], null, cluster);
  assert.ok(Math.hypot(nearOff[0], nearOff[1], nearOff[2]) > 0.05, "Nearby part must displace outward");
  assert.deepEqual(farOff, [0, 0, 0], "Distant part must remain stationary");
}
console.log("[PASS] Local Explode neighborhood isolation");

// 6. Anatomical Table Pose alignment (Standing, Supine, Prone on Theatrum slab)
{
  const anchor = { position: [2.58, 0.85, -0.58], yaw: -0.32, width: 0.74, length: 1.96 };
  const stand = computeBodyPoseTransform("standing", anchor, true);
  assert.deepEqual(stand.position, [0, 0, 0]);
  assert.deepEqual(stand.rotation, [0, 0, 0]);

  for (const pose of ["supine", "prone"]) {
    const xf = computeBodyPoseTransform(pose, anchor, true);
    const [rx, ry] = xf.rotation;
    // Apply Euler YXZ rotation (R_y * R_x) to body local midpoint (0, 0.86, 0) + position
    const midY = 0.86;
    const y1 = midY * Math.cos(rx);
    const z1 = midY * Math.sin(rx);
    const x2 = z1 * Math.sin(ry) + xf.position[0];
    const y2 = y1 + xf.position[1];
    const z2 = z1 * Math.cos(ry) + xf.position[2];
    assert.ok(Math.abs(x2 - anchor.position[0]) < 1e-5, `${pose} X must align to Theatrum table`);
    assert.ok(Math.abs(y2 - (anchor.position[1] + 0.14)) < 1e-5, `${pose} Y must rest on Theatrum table top`);
    assert.ok(Math.abs(z2 - anchor.position[2]) < 1e-5, `${pose} Z must align to Theatrum table`);
  }
}
console.log("[PASS] Standing / Supine / Prone Theatrum table-top pose math");

// 7. PinQuizController double-submit guard
{
  const quiz = new PinQuizController();
  quiz.start({
    mode: "identify_pin",
    questions: [
      { target_id: 100, ta2_code: "100", name_en: "A", name_la: "A", name_pl: "A", choices: [] },
      { target_id: 200, ta2_code: "200", name_en: "B", name_la: "B", name_pl: "B", choices: [] },
    ],
  });
  const first = quiz.submitAnswer(100, null, { expectedIndex: 0, nowMs: 1000 });
  assert.equal(first.outcome.correct, true);
  assert.equal(quiz.index, 1);

  // Stale double-click on Q0 button must be ignored
  const stale = quiz.submitAnswer(100, null, { expectedIndex: 0, nowMs: 1020 });
  assert.equal(stale, null, "Stale double-click for old question index must be ignored");
  assert.equal(quiz.index, 1);
  assert.equal(quiz.score, 1);

  // Rapid identical 3D pick within < 180 ms must be debounced
  const rapidDup = quiz.submitAnswer(100, null, { expectedIndex: 1, nowMs: 1050 });
  assert.equal(rapidDup, null, "Rapid identical pick within 180 ms must be debounced");
  assert.equal(quiz.index, 1);

  // Valid answer on Q1 finishes cleanly
  const second = quiz.submitAnswer(200, null, { expectedIndex: 1, nowMs: 1250 });
  assert.equal(second.outcome.correct, true);
  assert.equal(second.finished, true);
  assert.equal(second.score, 2);
}
console.log("[PASS] PinQuizController double-submit & stale-index exam guard");

// 8. Live server checks (when AV_TEST_URL is provided)
if (BASE_URL) {
  for (const urlPath of [
    "/",
    "/static/dissection-history.js",
    "/static/dissection.js",
    "/static/vr-controls.js",
  ]) {
    const resp = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(resp.status, 200, `Expected HTTP 200 for ${urlPath}`);
  }
  const manifest = await fetch(`${BASE_URL}/api/v1/manifest`).then((r) => {
    assert.equal(r.status, 200);
    return r.json();
  });
  const badLayers = manifest.structures.filter(
    (s) => typeof s.dissection_layer !== "number" || s.dissection_layer < 0 || s.dissection_layer > 6
  );
  assert.equal(badLayers.length, 0, "All manifest structures must have dissection_layer in 0..=6");
  console.log(`[PASS] Live server M8 assets & manifest dissection_layer coverage (${manifest.structures.length} structures)`);
}
