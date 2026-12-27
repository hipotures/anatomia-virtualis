#!/usr/bin/env node
// Automated M5 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. ES module syntax checks across all M5 client modules
//  2. PinQuizController state machine (Identify Pin, Find Structure, bilateral TA2 twin scoring,
//     progressive hints 1 -> 2 -> 3 ghost reveal, completion summary)
//  3. Live av-server POST /api/v1/quiz/generate (deterministic seed, modes, system filter, 4 distinct choices)
//  4. Live HTTP SSE stream: GET /api/v1/session/MED1/events receives `event: connected`,
//     then POST /api/v1/session/MED1/command delivers `push_pin` and `explode` commands in real time

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PinQuizController } from "../web/static/quiz.js";

const BASE_URL = process.env.AV_TEST_URL || "";

// 1. ES module syntax checks
for (const f of [
  "quiz.js",
  "remote-sse.js",
  "api.js",
  "anatomy-scene.js",
  "ui.js",
  "vr-panels.js",
  "app.js",
]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] M5 ES module syntax checks");

// 2. PinQuizController unit verification
{
  const ctrl = new PinQuizController();
  const structs = new Map([
    [10, { id: 10, ta2_code: "1360", name_en: "Femur" }],
    [11, { id: 11, ta2_code: "1360", name_en: "Femur" }], // bilateral twin
    [20, { id: 20, ta2_code: "1387", name_en: "Tibia" }],
  ]);

  const session = {
    mode: "find_structure",
    questions: [
      {
        target_id: 10,
        ta2_code: "1360",
        name_en: "Femur",
        name_la: "Femur",
        name_pl: "Kość udowa",
        system_id: "skeletal",
        region_id: "lower_limb",
        layer_depth: 1,
        hints: ["System: skeletal", "Region: lower_limb", "Surrounding structures ghosted"],
        choices: [],
      },
      {
        target_id: 20,
        ta2_code: "1387",
        name_en: "Tibia",
        name_la: "Tibia",
        name_pl: "Kość piszczelowa",
        system_id: "skeletal",
        region_id: "lower_limb",
        layer_depth: 1,
        hints: ["System: skeletal", "Region: lower_limb", "Surrounding structures ghosted"],
        choices: [],
      },
    ],
  };

  ctrl.start(session);
  assert.equal(ctrl.isActive(), true);

  // Progressive hints 1 -> 2 -> 3
  const h1 = ctrl.nextHint();
  assert.equal(h1.level, 1);
  assert.equal(h1.ghostOthers, false);
  const h2 = ctrl.nextHint();
  assert.equal(h2.level, 2);
  assert.equal(h2.ghostOthers, false);
  const h3 = ctrl.nextHint();
  assert.equal(h3.level, 3);
  assert.equal(h3.ghostOthers, true);

  // Bilateral TA2 twin (id 11 shares TA2 1360 with target 10) counts as correct
  const r1 = ctrl.submitAnswer(11, structs);
  assert.equal(r1.outcome.correct, true);
  assert.equal(r1.score, 1);
  assert.equal(r1.finished, false);
  assert.equal(ctrl.hintLevel, 0, "Hint level must reset on next question");

  // Wrong answer on second question finishes quiz
  const r2 = ctrl.submitAnswer(10, structs);
  assert.equal(r2.outcome.correct, false);
  assert.equal(r2.finished, true);
  assert.equal(r2.score, 1);
  assert.equal(ctrl.isActive(), false);
  assert.equal(ctrl.summary().finished, true);
}
console.log("[PASS] PinQuizController state machine, hints, and bilateral TA2 twin scoring");

// 3. Live av-server quiz & SSE delivery tests
if (BASE_URL) {
  // 3a. Deterministic Quiz Generation (identify_pin + system filter)
  const payload = { mode: "identify_pin", count: 5, system: "skeletal", seed: 2026 };
  const [q1, q2] = await Promise.all([
    fetch(`${BASE_URL}/api/v1/quiz/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => {
      assert.equal(r.status, 200);
      return r.json();
    }),
    fetch(`${BASE_URL}/api/v1/quiz/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => {
      assert.equal(r.status, 200);
      return r.json();
    }),
  ]);

  assert.equal(q1.mode, "identify_pin");
  assert.equal(q1.questions.length, 5);
  assert.deepEqual(
    q1.questions.map((q) => q.target_id),
    q2.questions.map((q) => q.target_id),
    "Seeded quiz generation must be deterministic"
  );
  for (const q of q1.questions) {
    assert.equal(q.system_id, "skeletal");
    assert.equal(q.choices.length, 4);
    assert.ok(q.choices.some((c) => c.structure_id === q.target_id), "Correct choice must be present");
    const uniqueIds = new Set(q.choices.map((c) => c.structure_id));
    assert.equal(uniqueIds.size, 4, "All 4 choices must be distinct structures");
    assert.equal(q.hints.length, 3);
  }

  // 3b. Find Structure mode across all systems
  const qFind = await fetch(`${BASE_URL}/api/v1/quiz/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "find_structure", count: 5, seed: 7 }),
  }).then((r) => {
    assert.equal(r.status, 200);
    return r.json();
  });
  assert.equal(qFind.mode, "find_structure");
  assert.equal(qFind.questions.length, 5);
  console.log(
    `[PASS] Live POST /api/v1/quiz/generate (identify_pin skeletal + find_structure, deterministic seed)`
  );

  // 3c. Live HTTP SSE stream + Remote Instructor Command push
  const controller = new AbortController();
  const sseResp = await fetch(`${BASE_URL}/api/v1/session/MED1/events`, {
    signal: controller.signal,
    headers: { Accept: "text/event-stream" },
  });
  assert.equal(sseResp.status, 200);
  assert.ok((sseResp.headers.get("content-type") || "").includes("text/event-stream"));

  const reader = sseResp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];

  async function readUntil(predicate, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(events)) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for SSE event. Received so far: ${JSON.stringify(events)}`);
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const rawBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let eventName = "message";
        const dataLines = [];
        for (const line of rawBlock.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          events.push({ event: eventName, data: JSON.parse(dataLines.join("\n")) });
        }
      }
    }
  }

  await readUntil((evts) => evts.some((e) => e.event === "connected"));

  const token=process.env.AV_INSTRUCTOR_TOKEN;
  if (!token) {
    const denied=await fetch(BASE_URL+"/api/v1/session/MED1/command",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"reset"})});
    assert.ok([401,403].includes(denied.status));
    controller.abort();
    console.log("[PASS] Read-only room. Authorized delivery requires AV_INSTRUCTOR_TOKEN");
    process.exit(0);
  }
  const targetId = q1.questions[0].target_id;
  const pushResp = await fetch(`${BASE_URL}/api/v1/session/MED1/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization:"Bearer "+token },
    body: JSON.stringify({
      type: "push_pin",
      structure_id: targetId,
      prompt: "Identify skeletal landmark",
      ghost_others: true,
    }),
  }).then((r) => {
    assert.equal(r.status, 200);
    return r.json();
  });
  assert.ok(pushResp.delivered_to >= 1, "Expected push_pin delivered to active SSE subscriber");

  const explodeResp = await fetch(`${BASE_URL}/api/v1/session/MED1/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization:"Bearer "+token },
    body: JSON.stringify({ type: "explode", mode: "radial", factor: 0.55 }),
  }).then((r) => {
    assert.equal(r.status, 200);
    return r.json();
  });
  assert.ok(explodeResp.delivered_to >= 1, "Expected explode delivered to active SSE subscriber");

  await readUntil(
    (evts) => evts.filter((e) => e.event === "command").length >= 2
  );

  controller.abort();
  const cmdEvents = events.filter((e) => e.event === "command").map((e) => e.data);
  assert.equal(cmdEvents[0].session_code, "MED1");
  assert.equal(cmdEvents[0].command.type, "push_pin");
  assert.equal(cmdEvents[0].command.structure_id, targetId);
  assert.equal(cmdEvents[1].command.type, "explode");
  assert.ok(Math.abs(cmdEvents[1].command.factor - 0.55) < 1e-5);
  console.log(
    `[PASS] Live SSE stream (/api/v1/session/MED1/events) delivered push_pin (#${targetId}) & explode (0.55)`
  );
}
