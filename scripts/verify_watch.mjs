import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WatchPlayer } from "../web/static/watch-player.js";
import { DemoRun } from "../web/static/demo-runs.js";
import { BrowserSpeechProvider, PrebakedAudioProvider, TimedStubNarrationProvider } from "../web/static/narration.js";
import { validatePack, visibleCaption, webVtt } from "../web/static/scenario.js";

const raw = JSON.parse(await readFile(new URL("../web/assets/scenarios/red-thread.json", import.meta.url)));
const names = new Set([...Object.values(raw.groups).flat(), ...Object.values(raw.targets)]);
const parts = [...names].map((za_name, id) => ({ id, za_name }));
const pack = validatePack(raw, parts);
assert.ok(pack.editions.quick.find(s => s.id === "peel").dip);
assert.ok(pack.editions.quick.find(s => s.id === "reveal").dip);
assert.ok(!pack.editions.full.find(s => s.id === "reveal").dip);
for (const edit of [
  p => p.lesson.transferDeg = 0,
  p => p.lesson.tasks.question.target = "radial",
  p => p.lesson.tasks.peel.pl = [],
  p => p.lesson.order.shift(),
  p => p.scenes.push(p.scenes[0]),
  p => p.scenes[0].pl.title = "",
  p => p.scenes[0].en.audioClip = "../file.ogg",
  p => p.scenes[0].en.compactCaption = "two\nlines",
  p => p.editions.quick.phases.settleFrames = 1,
  p => p.editions.quick.phaseOverrides.gallery.minHoldSec = -1,
  p => p.editions.full.phaseOverrides.unknown = { transitionSec: 1 },
  p => p.scenes[0].carousel = true,
  p => p.scenes.find(s => s.action === "explode").turnDeg = 360,
  p => p.editions.full.order[0] = "unknown",
  p => p.scenes[0].phases = { minHoldSec: -1 },
  p => p.targets.arch = "missing",
  p => p.scenes[0].action = "eval",
]) {
  const invalid = structuredClone(raw);
  edit(invalid);
  assert.throws(() => validatePack(invalid, parts));
}
const cue = { ...raw.scenes[0].en, speechOverride: "private pronunciation" };
assert.equal(visibleCaption(cue, "voice-only"), null);
assert.deepEqual(visibleCaption(cue, "text-only"), { title: cue.title, body: cue.caption });
assert.deepEqual(visibleCaption(cue, "text-voice"), { title: cue.title, body: cue.compactCaption });

function fixture() {
  let now = 0;
  const calls = [], shots = [];
  const narrator = {
    unlockFromUserGesture() { this.unlocked = true; },
    speak(cue, { signal }) {
      return new Promise(resolve => calls.push({ cue, signal, resolve }));
    },
    stop() { this.stops = (this.stops || 0) + 1; },
  };
  const host = {
    prepare() {}, ready() { return this.stable !== false; }, begin() {}, move() {},
    show(alpha) { this.alpha = alpha; },
    presentMotion(progress) { this.progress = progress; },
    capture(shot) { assert.equal(this.alpha, 1); shots.push(shot.id); },
    restore() { this.restored = true; },
  };
  const player = new WatchPlayer(pack, host, narrator, () => now);
  const frame = async ms => { now += ms; player.afterFrame(); await Promise.resolve(); };
  const present = async () => {
    player.start("quick", "pl", "text-voice");
    assert.ok(narrator.unlocked);
    await frame(0);
    await frame(4000);
    await frame(500);
    assert.equal(player.phase, "settle");
    host.stable = false;
    await frame(10);
    host.stable = true;
    await frame(10);
    assert.equal(player.phase, "settle");
    await frame(10);
    assert.equal(player.phase, "present");
  };
  return { player, host, frame, present, calls, shots, narrator };
}

{
  const { player, host, frame, calls, shots } = fixture();
  const scene = {
    state: { hiddenIds: new Set() }, history: { clear() {}, canUndo: () => false },
    applyVisibilityAndHighlights() {},
  };
  Object.assign(host, {
    scene, overlay: { update() {} }, frame(camera) { this.camera = camera; },
    connectPractice() {}, practiceInput: { buttons() {} },
    begin(current) { this.current = current; }, captionText() { return this.caption; },
  });
  player.start("practice", "pl", "text-voice");
  const lesson = player.practice;
  async function advance() {
    for (let i = 0; i < 80; i++) {
      await frame(5000);
      if (["checkpoint","summary"].includes(player.phase) && !lesson.motion) return;
    }
    assert.fail(player.phase);
  }
  await advance();
  assert.equal(lesson.id, "wrist");
  await frame(600000);
  assert.equal(player.phase, "checkpoint");
  player.togglePause();
  lesson.pick({ structureId: pack.targets.get("radial") }, true);
  assert.equal(lesson.solved, false);
  player.togglePause();
  lesson.pick({ structureId: pack.targets.get("arch") }, true);
  await advance();
  assert.equal(scene.state.selectedId, null);
  lesson.action("skip");
  await advance();
  assert.equal(lesson.id, "peel");
  lesson.action("skip");
  await advance();
  assert.equal(lesson.id, "question");
  lesson.pick({ structureId: pack.targets.get("arch") }, true);
  lesson.action("next");
  await frame(1000);
  assert.equal(host.camera.yawDeg, player.scene.camera.yawDeg + 10);
  await advance();
  assert.equal(lesson.id, "transfer");
  lesson.pick({ structureId: pack.targets.get("arch") }, false);
  assert.ok(!lesson.solved);
  lesson.action("hint");
  lesson.action("retry");
  lesson.pick({ structureId: pack.targets.get("arch") }, true);
  lesson.action("next");
  await advance();
  assert.deepEqual(player.run.results, {
    wrist: "skipped", peel: "skipped", question: "independent", transfer: "assisted",
  });
  assert.equal(player.phase, "summary");
  lesson.action("done");
  assert.ok(host.restored);
  assert.deepEqual([calls.length, shots.length], [0,0]);
  console.log("PASS Practice, no deadline, pause, wrong hit, transfer, retry, privacy");
}

for (const [edition, seconds, count] of [["quick", 90, 9], ["full", 240, 16]]) {
  const { player, frame, calls, shots, narrator, host } = fixture();
  player.start(edition, "en", "text-only");
  await frame(0);
  let ms = 0;
  for (const { phases: p } of pack.editions[edition]) {
    for (const dt of [p.transitionSec * 1000, 100, p.settleSec * 1000 - 100, p.minHoldSec * 1000, 0, p.outroSec * 1000]) {
      await frame(dt);
      ms += dt;
    }
  }
  assert.equal(ms, seconds * 1000);
  assert.equal(host.progress, 1);
  assert.equal(player.run.status, "complete");
  assert.equal(shots.length, count);
  assert.deepEqual(shots, raw.editions[edition].order);
  assert.equal(calls.length, 0);
  assert.ok(!narrator.unlocked);
}
{
  const { player, frame, calls, host } = fixture();
  player.start("quick", "pl", "text-voice");
  player.enter(player.plan.findIndex(s => s.id === "gallery"), 0);
  player.origin = 0;
  player.run.status = "playing";
  const { transitionSec, minHoldSec } = player.scene.phases;
  await frame(transitionSec * 1000);
  await frame(250);
  await frame(250);
  await frame(minHoldSec * 500);
  assert.equal(host.progress, 0.5);
  player.togglePause();
  await frame(20000);
  player.togglePause();
  await frame(0);
  assert.equal(host.progress, 0.5);
  calls[1].resolve({ status: "ended", durationMs: 1000 });
  await frame(0);
  await frame(minHoldSec * 500);
  assert.equal(host.progress, 1);
  assert.equal(player.phase, "capture");
  player.stop();
}
{
  const { player, present, frame, calls, shots } = fixture();
  await present();
  await frame(5000);
  assert.equal(player.phase, "present");
  calls[0].resolve({ status: "ended", durationMs: 5300 });
  await Promise.resolve();
  await frame(300);
  await frame(20);
  assert.deepEqual(shots, ["hall"]);
  assert.match(webVtt(player.run), /00:00:04.530 --> 00:00:09.850/);
  assert.ok(calls[0].signal.aborted);
  player.stop();
}
{
  const { player, present, calls, frame, host } = fixture();
  await present();
  await frame(900);
  player.togglePause();
  assert.ok(calls[0].signal.aborted);
  await frame(60000);
  player.togglePause();
  calls[0].resolve({ status: "ended" });
  await frame(6000);
  assert.equal(player.phase, "present");
  player.stop();
  assert.ok(host.restored && calls[1].signal.aborted);
  calls[1].resolve({ status: "ended" });
  await frame(30000);
  assert.equal(player.run.shots.length, 0);
}
{
  const { player, present, calls, frame } = fixture();
  await present();
  await frame(25000);
  assert.ok(calls[0].signal.aborted);
  await frame(16);
  assert.equal(player.run.shots[0].narration.status, "timeout");
  await frame(1000);
  assert.equal(player.scene.id, "wrist");
  player.stop();
}
{
  const { player, present, calls, frame } = fixture();
  await present();
  calls[0].resolve({ status: "ended", durationMs: 5 });
  await frame(200);
  assert.equal(player.phase, "present");
  await frame(4300);
  assert.equal(player.phase, "capture");
  player.stop();
}
{
  // A real-time alarm must stop a stuck utterance even if rendering is suspended.
  const { player, present, calls, frame } = fixture();
  const original = globalThis.setTimeout;
  let alarm;
  try {
    globalThis.setTimeout = (cb, ms) => { assert.equal(ms, 25000); alarm = cb; };
    await present();
    alarm();
    assert.ok(calls[0].signal.aborted);
    await frame(25010);
    assert.equal(player.phase, "capture");
    player.stop();
  } finally {
    globalThis.setTimeout = original;
  }
}
{
  // A missing recording should route only the pronunciation text to speech.
  const original = globalThis.fetch;
  const controller = new AbortController();
  const audio = new PrebakedAudioProvider(new BrowserSpeechProvider());
  audio.context = {};
  const spoken = [];
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; }
  };
  globalThis.speechSynthesis = {
    getVoices: () => [{ lang: "pl-PL" }, { lang: "en-US", localService: true }],
    speak(utterance) {
      spoken.push(utterance);
      queueMicrotask(() => utterance.onend());
    },
  };
  const requested = [];
  globalThis.fetch = async path => {
    requested.push(path);
    return { ok: false };
  };
  try {
    const result = await audio.speak({ ...cue, lang: "en", audioClip: "en/hall.ogg" }, controller);
    assert.deepEqual(requested, ["/assets/scenarios/en/hall.ogg"]);
    assert.equal(result.status, "ended");
    assert.equal(spoken[0].text, cue.speechOverride);
    assert.equal(spoken[0].voice.lang, "en-US");
    const polish = { ...raw.scenes[0].pl, lang: "pl" };
    assert.equal((await audio.speak(polish, controller)).status, "ended");
    assert.equal(spoken[1].voice.lang, "pl-PL");
    assert.equal(spoken[1].text, polish.narration);
    globalThis.speechSynthesis.getVoices = () => [{ lang: "en-US", localService: true }];
    assert.equal((await audio.speak(polish, controller)).status, "unavailable");
    assert.equal(spoken.length, 2);
  } finally {
    globalThis.fetch = original;
    delete globalThis.speechSynthesis;
    delete globalThis.SpeechSynthesisUtterance;
  }
}
const provider = new PrebakedAudioProvider(new TimedStubNarrationProvider());
const controller = new AbortController();
const pending = provider.speak(cue, { signal: controller.signal });
controller.abort();
assert.equal((await pending).status, "cancelled");
console.log("PASS Watch pack, 90/240 s, language, modes, settle, hold, watchdog, cancellation, stale events, VTT");

{
  const original = globalThis.fetch;
  const shot = { id: "hall", startMs: 1200, endMs: 6000, subtitle: "First cue" };
  const run = { status: "cancelled", presentationMode: "voice-only", shots: [shot] };
  const image = new Blob(["png"], { type: "image/png" });
  const frames = new Map([["hall", { clean: image, captioned: image }]]);
  const attempts = [], outcomes = [];
  globalThis.fetch = async (path, { headers, body }) => {
    if (path === "/api/v1/demo-runs") {
      assert.equal(JSON.parse(body).presentationMode, run.presentationMode);
      return Response.json({ id: "one", token: "secret" });
    }
    assert.equal(headers.Authorization, "Bearer secret");
    if (path.endsWith("/finish")) {
      outcomes.push(JSON.parse(body));
      return Response.json({ missing: attempts.length < 2 ? ["hall"] : [] });
    }
    assert.equal(path, "/api/v1/demo-runs/one/shots/hall");
    assert.deepEqual(JSON.parse(await body.get("shot").text()), shot);
    attempts.push(await body.get("clean").text());
    return attempts.length === 1 ? new Response("", { status: 413 }) : Response.json({});
  };
  try {
    const storage = new DemoRun(run, { telemetry: {} }, frames);
    const pending = Promise.resolve().then(() => storage.enqueue(shot));
    await storage.finish([pending]);
    assert.ok(storage.retryable);
    assert.equal(outcomes[0].status, "cancelled");
    assert.equal(outcomes[0].missingCues.hall.subtitle, shot.subtitle);
    assert.equal(outcomes[0].errors.hall, "HTTP 413");
    await storage.retry();
    assert.deepEqual(attempts, ["png", "png"]);
    assert.deepEqual(outcomes[1].errors, {});
    assert.deepEqual(outcomes[1].missingCues, {});
    assert.ok(!storage.retryable);
    assert.ok(!JSON.stringify(run).includes("secret"));
    globalThis.fetch = async () => new Response("", { status: 501 });
    const disabled = new DemoRun({ shots: [] }, { telemetry: {} }, frames);
    await disabled.finish([]);
    assert.ok(disabled.disabled && !disabled.retryable);
  } finally {
    globalThis.fetch = original;
  }
}
console.log("PASS Watch upload, interrupted run, missing cues, manual retry and disabled storage");
