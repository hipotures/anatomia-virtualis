// Exercise inconsistent API responses without touching the live atlas.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({ executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const base = process.env.AV_TEST_URL || "http://127.0.0.1:8080";
  // Hold the first request while its compressed successor arrives. No
  // third fetch is allowed until the first shard is available to decode.
  const downloads = [];
  await page.route("**/*.glb*", async route => {
    downloads.push(route.request().url());
    if (downloads.length === 1) {
      await new Promise(resolve => setTimeout(resolve, 400));
      firstWindow = downloads.length;
    }
    await route.continue();
  });
  let firstWindow;
  await page.goto(base);
  await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 90000 });
  assert.equal(firstWindow, 2);
  assert.equal(downloads.length, 7);
  assert.equal(new Set(downloads).size, 7);
  await page.unroute("**/*.glb*");
  console.log("PASS single-shard lookahead");
  await page.evaluate(() => {
    const { scene, manifest } = __AV__;
    scene.selectStructure(manifest.structures.find(s=>s.za_name === "Liver").id);
    scene.orbit.distance = scene.orbit.goalDistance = .54;
  });
  await page.waitForFunction(()=>__AV__.scene.systems.get("visceral").loadedLod === "lod0");
  assert.equal(await page.evaluate(()=>[...__AV__.scene.systems.values()]
    .filter(s=>s.loadedLod === "lod0").length),1);
  await page.evaluate(()=>{__AV__.scene.orbit.goalDistance = 1.6});
  await page.waitForFunction(()=>__AV__.scene.systems.get("visceral").loadedLod === "lod1");
  console.log("PASS mobile focus upgrade and restore");
  for (const mode of ["manifest", "systems", "persistent"]) {
    let calls = 0, downloads = 0;
    const endpoint = "**/api/v1/" + (mode === "systems" ? mode : "manifest");
    const count = req => { if (req.url().includes(".glb")) downloads++; };
    page.on("request", count);
    await page.route(endpoint, async route => {
      calls++;
      if (calls > 1 && mode !== "persistent") return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      if (mode === "systems") json.systems[0].shards.lod1.sha256 = "stale";
      else json.provenance.source_sha256 = "stale";
      await route.fulfill({ response, json });
    });
    await page.goto(base);
    if (mode === "persistent") {
      await page.locator("#atlas-retry").waitFor({ state: "visible" });
      assert.equal(downloads, 0);
    } else {
      await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
        [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 90000 });
      assert.equal(await page.locator("#atlas-retry").isHidden(), true);
    }
    assert.equal(calls, 2);
    await page.unroute(endpoint);
    page.off("request", count);
    console.log("PASS catalog", mode);
  }
  await page.locator("#atlas-retry").click();
  await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 90000 });
} finally { await browser.close(); }
