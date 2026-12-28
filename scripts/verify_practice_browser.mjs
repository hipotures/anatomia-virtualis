import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({ executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const mobile = !!process.env.AV_PRACTICE_MOBILE;
  const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 900, height: 650 },
    isMobile: mobile, hasTouch: mobile });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.text().startsWith("Practice")) console.log(m.text()); });
  await page.route(/\/api\/v1\/(demo-runs|telemetry)/, route => {
    if (route.request().url().includes("demo-runs")) errors.push("Practice uploaded data");
    return route.fulfill({ json: {} });
  });
  await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  await page.waitForFunction(() => window.__AV__?.watch.player && __AV__.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(s => s.batchedMesh));
  await page.evaluate(() => __AV__.scene.sceneEl.renderer.setAnimationLoop(null));
  if (mobile) {
    await page.tap("#av-m-controls-btn");
    await page.tap('[data-m-tab="more"]');
  }
  await page.click("#watch-menu summary");
  if (mobile) await page.tap('#watch-menu [data-ui-lang="pl"]');
  await page.click('[data-watch="practice"]');
  await page.waitForFunction(() => __AV__.watch.player.host.ready(), null, { timeout: 90000 });
  await page.evaluate(() => {
    const { watch, scene } = __AV__;
    scene.sceneEl.renderer.setAnimationLoop(null);
    const p = watch.player;
    window.lesson = p.practice;
    let now = p.clock();
    p.clock = () => now;
    window.advance = async () => {
      for (let i = 0; i < 80; i++) {
        now += 3000;
        watch.afterFrame();
        await Promise.resolve();
        if (p.phase === "summary" || (p.phase === "checkpoint" && !lesson.motion)) {
          console.log("Practice", p.phase, lesson.id, lesson.solved);
          scene.sceneEl.camera.updateWorldMatrix(true, true);
          return;
        }
        if (scene.splitState) {
          scene.splitState.startMs -= 3000;
          scene._stepFrame(16);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
      throw Error(p.phase + " " + p.run.status);
    };
    return advance();
  });
  const action = key => page.evaluate(key => {
    const button = document.querySelector('[data-action="' + key + '"]');
    if (!button?.offsetHeight) throw Error("Missing " + key + " at " + lesson.id);
    button.click();
  }, key);
  const advance = () => page.evaluate(() => advance());
  async function pick() {
    const pt = await page.evaluate(() => {
      const s = lesson.scene, peel = lesson.id === "peel";
      const ids = peel ? lesson.player.pack.groups.get("muscles") : [lesson.target()];
      if (peel) {
        for (const y of [1.33,1.31,1.29,1.27]) for (const x of [0.085,0.06,0.11]) {
          const v = new s.THREE.Vector3(x,y,0.1).applyMatrix4(s.pivotGroup.matrixWorld).project(s.sceneEl.camera);
          const u = Math.round((v.x+1)*innerWidth/2), w = Math.round((1-v.y)*innerHeight/2);
          if (ids.includes(s._pickAtClientPos(u,w))) return [u,w];
        }
      }
      for (let y = 110; y < innerHeight - 80; y += 5) {
        for (let x = Math.round(innerWidth * 0.21); x < innerWidth * 0.79; x += 4) {
          if (document.elementFromPoint(x,y)?.closest("button") || !ids.includes(s._pickAtClientPos(x,y))) continue;
          const v = s.pivotGroup.worldToLocal(s.lastHit.point.clone());
          if (!peel || (v.x > 0.045 && v.x < 0.13 && v.y > 1.26 && v.y < 1.35)) return [x,y];
        }
      }
    });
    assert.ok(pt, "Target visible");
    if (mobile) await page.touchscreen.tap(...pt);
    else await page.mouse.click(...pt);
  }
  if (mobile) await page.tap('[data-action="hint"]');
  else await page.click('[data-action="hint"]');
  assert.equal(await page.evaluate(() => lesson.help), "assisted");
  await pick();
  await action("next");
  await advance();
  for (let i = 0; i < 3 && !await page.evaluate(() => lesson.solved); i++) await pick();
  assert.ok(await page.evaluate(() => lesson.solved));
  await action("retry");
  await action("show");
  await advance();
  await action("next");
  await advance();
  await pick();
  await action("next");
  await advance();
  assert.ok(await page.evaluate(() => !lesson.solved && lesson.id === "transfer" &&
    lesson.host.current.camera.yawDeg === lesson.player.scene.camera.yawDeg + 20));
  await pick();
  await action("next");
  await advance();
  assert.deepEqual(await page.evaluate(() => lesson.results), {
    wrist: "assisted", peel: "shown", question: "independent", transfer: "independent",
  });
  await action("transfer");
  await advance();
  assert.ok(await page.evaluate(() => lesson.host.current.camera.yawDeg ===
    lesson.player.plan[lesson.player.index].camera.yawDeg + 20));
  await action("skip");
  await advance();
  await action("done");
  assert.ok(await page.evaluate(() => !__AV__.watch.running && !lesson.host.storage &&
    lesson.results.transfer === "skipped" && lesson.player.run.shots.every(s => !s.sha256)));
  await page.evaluate(() => {
    const { watch, scene, vr: { vrControls } } = __AV__;
    const session = new EventTarget();
    session.inputSources = [];
    scene.sceneEl.renderer.xr.getSession = () => session;
    vrControls.inVr = true;
    watch.start("practice");
    watch.player.host.startTime -= 3000;
    window.lesson = watch.player.practice;
  });
  await page.waitForFunction(() => __AV__.watch.player.host.ready(), null, { timeout: 60000 });
  await advance();
  await page.evaluate(() => {
    const { watch, scene, vr: { vrControls } } = __AV__;
    const input = lesson.host.practiceInput;
    const source = { targetRaySpace: {} };
    input.session.inputSources.push(source);
    const T = scene.THREE;
    const cam = scene.sceneEl.camera;
    cam.updateWorldMatrix(true, true);
    const pose = new T.Object3D();
    cam.getWorldPosition(pose.position);
    const target = input.panel.localToWorld(new T.Vector3(-0.375, 0, 0));
    pose.quaternion.setFromUnitVectors(new T.Vector3(0,0,-1), target.sub(pose.position).normalize());
    pose.updateMatrix();
    const matrix = lesson.host.rig.matrixWorld.clone().invert().multiply(pose.matrix).elements;
    const frame = { getPose: () => ({ transform: { matrix } }) };
    const press = () => input.session.dispatchEvent(Object.assign(new Event("selectstart"), { frame, inputSource: source }));
    press();
    if (lesson.help !== "assisted") throw Error("XR ray missed hint");
    lesson.help = null;
    press();
    if (lesson.help) throw Error("Held select reused");
    input.session.dispatchEvent(Object.assign(new Event("selectend"), { inputSource: source }));
    press();
    if (!lesson.help) throw Error("Fresh select ignored");
    vrControls.rcEl.emit("bbuttondown");
    if (watch.running || input.panel.parent || !input.events.signal.aborted) throw Error("XR cleanup");
  });
  assert.deepEqual(errors, []);
  console.log("PASS Practice surface picks, peel, transfer, replay, local results");
} finally {
  await browser.close();
}
