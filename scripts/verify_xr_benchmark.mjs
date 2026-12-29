// Exercise the headset test controls and timeline without posting synthetic
// measurements to the server. Physical pacing still requires a headset.
import assert from "node:assert/strict";
import { benchmarkPlan, benchmarkDuration, frameSummary } from "../web/static/xr-benchmark.js";

for (const mr of [false, true]) {
  const plan = benchmarkPlan(mr);
  assert.equal(new Set(plan.map((s) => s.id)).size, plan.length);
  assert.ok(benchmarkDuration(plan) > 180);
  assert.equal(plan.filter((s) => s.split).length, mr ? 4 : 1);
}
assert.deepEqual(frameSummary([10, 10, 10, 20], 72), {
  frames: 4, durationMs: 50, fps: 80, p50: 10, p95: 20, p99: 20, maxMs: 20, overBudget: 1,
});
console.log("PASS benchmark plans and frame statistics");
if (!process.env.AV_TEST_URL) process.exit(0);

const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  await p.route("**/api/v1/telemetry", (route) => route.fulfill({ json: { ok: true } }));
  await p.goto(process.env.AV_TEST_URL);
  await p.waitForFunction(() => window.__AV__ && __AV__.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every((rec) => rec.batchedMesh), null, { timeout: 60000 });
  const result = await p.evaluate(async () => {
    const { scene: s, vr, lodQueue } = __AV__;
    const { benchmark: test, panelRig, vrControls, mrOcclusion, quality } = vr;
    s.sceneEl.pause();
    const packets = [];
    const originalFetch = window.fetch;
    window.fetch = (url, opts) => {
      if (url === "/api/v1/telemetry") {
        packets.push(JSON.parse(opts.body));
        return Promise.resolve(new Response());
      }
      return originalFetch(url, opts);
    };
    const session = new EventTarget();
    session.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    session.frameRate = 72;
    const info = panelRig.panels.info;
    function click(id) {
      info.redraw(null);
      const button = info.widgets.find((w) => w.id === id);
      if (!button) throw new Error("Missing " + id);
      button.onClick();
    }
    function check(ok, what) {
      if (!ok) throw new Error(what);
    }
    click("info:tab:debug");
    click("info:test:start");
    check(!test.running, "Test must require a live session");
    s.sceneEl.renderer.xr.getSession = () => session;
    const is = s.sceneEl.is.bind(s.sceneEl);
    s.sceneEl.is = (mode) => mode === "vr-mode" || is(mode);
    vrControls.inVr = true;
    panelRig.setVisible(true);
    s.setWorldPose([0.25, 0.12, -1.32], 0.83, { yaw: 0.22, floorClamp: false });
    s.setEnvironment("lab");
    s.peelStructure(295);
    s.setDissection("radial", 0.2);
    s.setClipping("y", 0.62, true);
    mrOcclusion.setMode("hands");
    const matrix = s.rootGroup.matrix.clone();
    const state = s.state;
    const history = s.history.undoStack.length;
    const orbit = s.orbit;
    const checkRestore = () => {
      check(!test.running && state === s.state, "Scene state not restored");
      check(panelRig.getMeshes().includes(panelRig.panels.ctrl.mesh), "Center deck missing");
      check(s.state.hiddenIds.has(295) && s.state.hiddenIds.size === 1, "Peel state changed");
      check(s.history.undoStack.length === history, "History changed");
      check(s.orbit === orbit && s.state.environment === "lab", "View changed");
      check(s.state.mode === "radial" && s.state.clipAxis === "y" && !s.splitState, "Cuts not restored");
      check(s.rootGroup.matrix.elements.every((n, i) => Math.abs(n - matrix.elements[i]) < 1e-6), "Pose changed");
      check(quality.profile === "auto" && mrOcclusion.getMode() === "hands", "Settings changed");
    };
    quality.setSessionMode("vr");
    click("info:test:start");
    check(test.running, "Start failed");
    check(!panelRig.getMeshes().includes(panelRig.panels.ctrl.mesh), "Center deck covers body");
    click("info:test:stop");
    checkRestore();
    click("info:test:start");
    test.tick(test.since + 4100);
    vrControls.rcEl.emit("bbuttondown");
    checkRestore();
    click("info:test:start");
    test.tick(test.since + 4100);
    session.dispatchEvent(new Event("end"));
    checkRestore();
    const hands = vr.vrHands;
    for (const advance of [0, 4100, 8200]) {
      click("info:test:start");
      const begin = test.since;
      if (advance) test.tick(begin + 4100);
      if (advance > 4100) test.tick(begin + advance);
      hands.activeHands.left = hands.hands.left.combinedPinchActive = true;
      hands.updateBenchmarkStop(0);
      hands.updateBenchmarkStop(1100);
      check(test.running, "Initial Start pinch stopped the test");
      hands.hands.left.combinedPinchActive = false;
      hands.updateBenchmarkStop(1200);
      hands.hands.left.combinedPinchActive = true;
      hands.updateBenchmarkStop(1300);
      hands.updateBenchmarkStop(2300);
      hands.activeHands.left = hands.hands.left.combinedPinchActive = false;
      checkRestore();
    }
    click("info:test:start");
    vrControls.rcEl.emit("controllerdisconnected", { name: "tracked-controls" });
    checkRestore();
    click("info:test:start");
    test.tick(test.since + 4100);
    session.visibilityState = "hidden";
    session.dispatchEvent(new Event("visibilitychange"));
    checkRestore();
    check(packets.at(-1).testReason === "hidden", "Missing hidden marker");
    session.visibilityState = "visible";
    const summaries = [];
    for (const scenario of ["cancel", "vr", "mr"]) {
      const mr = scenario === "mr";
      quality.setSessionMode(mr ? "mr" : "vr");
      quality.autoTierIndex = 1;
      s.setPassthroughVisuals(mr);
      click("info:test:start");
      const run = test.run;
      let now = test.since + 4010;
      test.tick(now);
      let cut = null;
      const seen = new Set();
      for (let i = 0; test.running && i < 250; i++) {
        const step = test.step;
        if (test.phase === "settle") {
          for (let j = 0; [...lodQueue.systems.values()].some((rec) => rec.loading) && j < 500; j++) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          now += 1600;
        } else {
          seen.add(step.id);
          if (step.split) {
            cut ??= s.splitState;
            check(cut && cut === s.splitState, "Split changed during comparison");
            if (scenario === "cancel") {
              vrControls.rcEl.emit("triggerdown");
              break;
            }
          }
          if (mr) check(mrOcclusion.getMode() === step.occlusion, "Wrong occlusion");
          else check(s.state.environment === step.room, "Wrong environment");
          if (step.target === 0.93) {
            const pos = s.rootGroup.position;
            check(Math.abs(Math.hypot(pos.x - test.eye.x, pos.z - test.eye.z) - 0.48) < 1e-5,
              "Incorrect close-up distance");
            check(Math.abs(pos.y + 0.93 * s.getStandingHeightMeters() - test.eye.y) < 1e-5,
              "Close-up missed eye level");
          }
          if (step.profile === "high") check([...s.systems.values()].every((r) =>
            r.loadedLod === "lod0"), "Partial High");
          now += step.seconds * 250;
        }
        test.tick(now);
        info.redraw(null);
      }
      checkRestore();
      check(quality.autoTierIndex === 1, "Auto tier changed");
      const records = packets.filter((r) => r.testRun === run);
      const stats = records.filter((r) => r.event === "test-result");
      if (scenario === "cancel") {
        check(records.at(-1).testReason === "cancelled" && records.at(-1).testStep === "split-depth",
          "Failed to cancel during split");
        check(!stats.some((r) => r.testStep === "split-depth"), "Partial result published");
        continue;
      }
      check(stats.length === seen.size && stats.length === test.plan.length, "Missing stages");
      check(stats.every((r) => r.testStats.frames > 0 && r.testStats.p95 > 0), "Missing frame stats");
      check(stats.find((r) => r.testStep === "peel").testPeeled === 7, "Peel did not run");
      check(records.at(-1).testReason === "complete", "Missing completion");
      summaries.push(stats.length);
    }
    return summaries;
  });
  assert.deepEqual(result, [15, 19]);
  assert.deepEqual(errors, []);
  console.log("PASS simulated VR/MR timelines, panel controls, real LOD swaps, cancellation and restoration");
} finally {
  await browser.close();
}
