import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
async function open(mobile) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 800, height: 450 },
    deviceScaleFactor: mobile ? 1 : Number(process.env.AV_WATCH_DPR || 1),
    isMobile: mobile, hasTouch: mobile,
  });
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("console", msg => {
    if (msg.type() === "error") { console.error(msg.text()); errors.push(msg.text()); }
    if (msg.text().startsWith("Watch:")) console.log(msg.text());
  });
  await page.route("**/api/v1/telemetry", route => route.fulfill({ json: { ok: true } }));
  if (!process.env.AV_DEMO_TEST_DIR || mobile) {
    await page.route(/\/api\/v1\/demo-runs(?:\/|$)/, route => route.fulfill({
      json: { id: "fixture", token: "test", missing: [] },
    }));
  }
  await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  await page.waitForFunction(() => window.__AV__?.watch.player && __AV__.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 60000 });
  await page.evaluate(() => {
    const { watch, scene } = __AV__;
    const player = watch.player;
    let now = 0;
    player.clock = () => now;
    const frame = scene.callbacks.afterFrame;
    scene.callbacks.afterFrame = () => {
      if (player.running) {
        const previous = player.phase;
        now += { preparing: 16, transition: 3000, settle: 300, present: 4000, capture: 16, outro: 1000 }[previous];
        frame();
        if (previous !== player.phase) console.log("Watch:", player.scene?.id, player.phase);
      }
    };
  });
  return page;
}
async function checkInputs() {
  const page = await open(true);
  await page.evaluate(() => {
    const { scene } = __AV__;
    scene.sceneEl.renderer.setAnimationLoop(null);
    window.spoken = [];
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [], cancel() { window.cancelled = true; },
      speak(u) { if (u.volume) window.spoken.push(u); },
    } });
  });
  await page.tap("#av-m-controls-btn");
  await page.tap('[data-m-tab="view"]');
  await page.tap('[data-lang="la"]');
  await page.tap('[data-mobile-section="env-lang"] [data-ui-lang="pl"]');
  assert.equal(await page.textContent('[data-m-tab="more"]'), "Więcej");
  await page.tap('[data-m-tab="more"]');
  await page.tap("#av-m-tab-more #watch-menu summary");
  await page.tap('#watch-menu [data-ui-lang="en"]');
  assert.equal(await page.textContent("#watch-preview"), "Test voice");
  await page.tap('#watch-menu [data-ui-lang="pl"]');
  assert.equal(await page.textContent("#watch-preview"), "Sprawdź głos");
  assert.equal(await page.getAttribute('#settings-modal [data-ui-lang="pl"]', "aria-pressed"), "true");
  assert.deepEqual(await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("av.prefs.v1"));
    return [prefs.uiLang, prefs.anatLang, document.documentElement.dataset.avSheet];
  }), ["pl", "la", "controls"]);
  await page.tap("#watch-preview");
  assert.equal(await page.evaluate(() => spoken[0].lang), "pl-PL");
  assert.match(await page.evaluate(() => spoken[0].text), /Gdzie wyczuwasz/);
  await page.selectOption("#watch-mode", "text-voice");
  await page.tap('[data-watch="quick"]');
  assert.equal(await page.evaluate(() => __AV__.watch.player.run.platform), "mobile");
  assert.equal(await page.getAttribute("#watch-pause", "aria-label"), "Pauza");
  assert.equal(await page.getAttribute("#watch-stop", "aria-label"), "Zatrzymaj");
  assert.equal((await page.locator("#watch-controls").innerText()).trim(), "");
  assert.ok(await page.evaluate(() => cancelled && !document.getElementById("ui-layer").offsetHeight));
  await page.waitForFunction(() => __AV__.watch.player.host.ready(), null, { timeout: 60000 });
  await page.evaluate(() => {
    const { scene, watch } = __AV__;
    for (let i = 0; i < 6; i++) scene.callbacks.afterFrame();
    if (watch.player.phase !== "present") throw Error(watch.player.phase);
    if (spoken[1].lang !== "pl-PL" || spoken[1].text !== spoken[0].text) throw Error("Speech language");
    const card = watch.player.host.overlay;
    if (card.text.body !== watch.player.cue.compactCaption || card.canvas.offsetWidth > innerWidth) {
      throw Error("Unexpected compact caption");
    }
    window.cancelled = false;
  });
  await page.tap("#watch-pause");
  assert.equal(await page.getAttribute("#watch-pause", "aria-label"), "Wznów");
  assert.ok(await page.isVisible("#watch-pause .play-icon"));
  assert.ok(await page.evaluate(() => cancelled && __AV__.watch.player.paused));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.tap("#watch-pause");
  await page.evaluate(() => __AV__.watch.afterFrame());
  assert.equal(await page.evaluate(() => spoken.length), 3);
  await page.tap("#watch-stop");
  assert.ok(await page.evaluate(() => !__AV__.watch.running && !document.body.classList.contains("watch-active")));
  console.log("PASS mobile Start, voice preview, PL, pause, rotation, resume, stop");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    const { watch, scene } = __AV__;
    const p = watch.player;
    const camera = scene.sceneEl.camera;
    const originalAspect = camera.aspect;
    camera.aspect = 844 / 390; // Even when the previous landscape frame is still in flight.
    watch.start("quick");
    const gallery = p.plan.findIndex(s => s.action === "spread");
    p.enter(gallery, performance.now());
    p.host.move(1);
    const wide = scene.orbit.distance;
    const initial = JSON.stringify([...scene._liveSpreadOffsets]);
    const visited = new Set();
    for (let i = 0; i <= 100; ++i) {
      p.host.presentMotion(i / 100);
      if (p.host.carouselZoom < 1) continue;
      if (scene.orbit.distance > wide / 3) throw Error("Portrait gallery zoom");
      for (const [id, [x]] of scene._liveSpreadOffsets) {
        if (Math.abs(x) > 0.1) continue;
        if (!scene.systems.get(id).fastMesh.visible) throw Error("Hidden specimen " + id);
        visited.add(id);
      }
    }
    if ([...visited].join() !== scene.systemOrder.join()) throw Error("Carousel order");
    if (JSON.stringify([...scene._liveSpreadOffsets]) !== initial || scene.orbit.distance !== wide) {
      throw Error("Gallery framing changed after tour");
    }
    camera.aspect = originalAspect;
    p.enter(gallery + 1, performance.now());
    p.host.move(1);
    p.host.presentMotion(0.5);
    const middle = scene.rootGroup.rotation.y;
    p.host.presentMotion(1);
    if (!(middle > 0 && middle < scene.rootGroup.rotation.y)) throw Error("Radial turn");
    watch.stop();
  });
  console.log("PASS portrait carousel order, framing, visibility and radial turn");

  await page.evaluate(() => {
    const { watch, scene: s, vr: { vrControls, panelRig, benchmark } } = __AV__;
    const session = new EventTarget();
    s.sceneEl.renderer.xr.getSession = () => session;
    const is = s.sceneEl.is.bind(s.sceneEl);
    s.sceneEl.is = mode => mode === "vr-mode" || is(mode);
    vrControls.inVr = true;
    panelRig.setVisible(true);
    function click(id) {
      const info = panelRig.panels.info;
      info.redraw(null);
      const button = info.widgets.find(w => w.id === id);
      if (!button) throw Error("Missing " + id);
      button.onClick();
    }
    window.beforeRig = vrControls.rigEl.object3D.position.clone();
    click("info:tab:watch");
    click("info:watch:ui:en");
    if (__AV__.ui.uiLang !== "en" || __AV__.ui.lang !== "la") throw Error("VR language");
    click("info:watch:ui:pl");
    click("info:watch:voice-only");
    click("info:watch:quick");
    if (watch.player.run.platform !== "vr" || !watch.running || panelRig.group.visible) throw Error("VR start");
    if (watch.player.run.presentationMode !== "voice-only" || watch.player.run.lang !== "pl") throw Error("VR mode");
    click("info:tab:debug");
    click("info:test:start");
    if (benchmark.running) throw Error("Concurrent benchmark");
    vrControls.rcEl.emit("abuttondown");
    if (!watch.player.paused) throw Error("A");
    vrControls.rcEl.emit("abuttondown");
    watch.player.host.startTime -= 3000;
  });
  await page.waitForFunction(() => __AV__.watch.player.host.ready(), null, { timeout: 60000 });
  await page.evaluate(async () => {
    const { scene, watch, vr: { vrControls, panelRig } } = __AV__;
    for (let i = 0; i < 6; i++) scene.callbacks.afterFrame();
    if (watch.player.phase !== "present" || watch.player.host.overlay.card.visible) throw Error("Voice-only");
    // Exercise the real GPU readback against a synthetic single-eye camera.
    const { camera, renderer } = scene.sceneEl;
    camera.updateWorldMatrix(true, true);
    const eye = camera.clone(false);
    eye.matrixWorld.copy(camera.matrixWorld);
    eye.matrixWorldInverse.copy(camera.matrixWorld).invert();
    eye.viewport = new scene.THREE.Vector4(0, 0, 320, 320);
    eye.fov = 90;
    eye.aspect = 1;
    eye.updateProjectionMatrix();
    renderer.xr.getCamera = () => ({ cameras: [eye] });
    const shot = {};
    const pair = await watch.player.host.overlay.capture(shot);
    if (shot.source !== "left-eye" || pair.clean !== pair.captioned || pair.clean.size < 1000) throw Error("Eye capture");
    window.cancelled = false;
    vrControls.rcEl.emit("bbuttondown");
    if (watch.running || !cancelled || !panelRig.group.visible ||
        !beforeRig.equals(vrControls.rigEl.object3D.position)) throw Error("B");
    watch.start("full");
    scene.sceneEl.renderer.xr.getSession().dispatchEvent(new Event("end"));
    if (watch.running || watch.player.run.status !== "exit") throw Error("XR end");
  });
  console.log("PASS simulated VR panel, exclusivity, voice-only, A/B and session exit");
  await page.close();
}

async function checkFull() {
  const desktop = await open(false);
  await desktop.click("#watch-menu summary");
  await desktop.click('[data-watch="full"]');
  assert.ok(await desktop.evaluate(() => __AV__.watch.running));
  await desktop.waitForFunction(() => !__AV__.watch.running, null, { timeout: 720000 });
  const result = await desktop.evaluate(async () => {
    const { player } = __AV__.watch;
    __AV__.scene.sceneEl.renderer.setAnimationLoop(null);
    await Promise.all(player.host.pending);
    for (const shot of player.run.shots) {
      const { clean, captioned } = player.host.frames.get(shot.id) || {};
      if (!clean || clean.type !== "image/png" || clean.size < 5000 || clean.size === captioned.size) {
        throw Error(shot.id + ": " + (shot.captureError || "missing image content"));
      }
    }
    return { ...player.run, count: player.host.frames.size };
  });
  console.log(result.status, result.count, result.shots.map(s => s.captureError || s.id));
  assert.equal(result.status, "complete");
  assert.equal(result.count, 16);
  assert.ok(await desktop.isVisible("#watch-vtt"));
  if (process.env.AV_DEMO_TEST_DIR) {
    await desktop.waitForFunction(() => __AV__.watch.player.host.storage.receipt ||
      __AV__.watch.player.host.storage.error, null, { timeout: 90000, polling: 100 });
    const receipt = await desktop.evaluate(() => {
      const { storage } = __AV__.watch.player.host;
      if (storage.error) throw Error(storage.error);
      return storage.receipt;
    });
    assert.equal(receipt.status, "complete");
    assert.equal(receipt.saved, 16);
    assert.deepEqual(receipt.missing, []);
    assert.ok((await desktop.textContent("#watch-receipt")).includes(receipt.id));
    console.log("PASS Watch server receipt", receipt.id);
    const dir = join(process.env.AV_DEMO_TEST_DIR, receipt.id);
    const run = JSON.parse(await readFile(join(dir, "run.json")));
    assert.equal(run.presentationMode, result.presentationMode);
    assert.deepEqual(run.order, result.shots.map(s => s.id));
    const vtt = await desktop.evaluate(async () => (await fetch(document.querySelector("#watch-vtt").href)).text());
    assert.equal(await readFile(join(dir, "captions." + run.lang + ".vtt"), "utf8"), vtt);
    const sheet = await browser.newPage();
    sheet.on("pageerror", e => errors.push(e.message));
    await sheet.goto(pathToFileURL(join(dir, "contact-sheet.html")).href);
    assert.equal(await sheet.locator("article").count(), 16);
    await sheet.locator(".frame img").first().evaluate(img => img.decode());
    await sheet.setInputFiles("#folder", dir);
    await sheet.waitForSelector(".frame.pair");
    assert.equal(await sheet.locator(".pair").count(), 16);
    await sheet.selectOption("#layer", "clean");
    await sheet.selectOption("#style", "diff");
    await sheet.locator(".diff .other").first().evaluate(img => img.decode());
    await sheet.close();
    console.log("PASS saved WebVTT and offline image comparison");
  }
  if (process.env.AV_WATCH_REPORT) {
    await mkdir(process.env.AV_WATCH_REPORT, { recursive: true });
    for (const { id } of result.shots) {
      const bytes = await desktop.evaluate(async id => {
        const blob = __AV__.watch.player.host.frames.get(id).captioned;
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      }, id);
      await writeFile(process.env.AV_WATCH_REPORT + "/" + id + ".png", new Uint8Array(bytes));
    }
  }
  await desktop.click('[data-watch="quick"]');
  await desktop.keyboard.press("Escape");
  assert.equal(await desktop.evaluate(() => __AV__.watch.player.run.status), "cancelled");
  await desktop.close();
}
try {
  await checkInputs();
  await checkFull();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
