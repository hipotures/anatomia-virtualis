// Integration regressions for the atlas review. Run against a full, freshly baked atlas.
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
  page.on("console", m => { if (m.text().startsWith("PASS")) console.log(m.text()); });
  await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(r => r.batchedMesh), null, { timeout: 60000 });
  await page.evaluate(async () => {
    const { scene: s, manifest } = __AV__;
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const T = s.THREE, V = T.Vector3, M = T.Matrix4;
    s.sceneEl.pause();
    s.setEnvironment("studio");
    s.setShowFascia(true);
    const liver = manifest.structures.find(x => x.za_name === "Liver");
    const id = liver.id, c = new V(...liver.centroid);
    const world = (x, y, z) => new V(x, y, z).applyMatrix4(s.pivotGroup.matrixWorld);
    const ray = new T.Raycaster(world(c.x, c.y, 1), new V(0, 0, -1));
    s.selectStructure(id);
    s.isolateSelected();
    for (const scale of [0.5, 1.5]) {
      const transform = new M().makeTranslation(c.x, c.y, c.z)
        .multiply(new M().makeRotationY(0.25)).multiply(new M().makeScale(scale, scale, scale))
        .multiply(new M().makeTranslation(-c.x, -c.y, -c.z));
      s.setDetachedOrganMatrix(id, transform, { space: "body" });
      const hit = s.pickWithRayReference(ray);
      check(hit?.structureId === id, "Missing reference liver hit");
      for (const delta of [-0.001, 0.001]) {
        const opts = { maxDistance: hit.distance + delta };
        check(Boolean(s.pickWithRay(ray, opts)) === (delta > 0), "Scaled pick range");
        check(s.pickAllWithRay(ray, opts).length === Number(delta > 0), "Scaled stack range");
      }
    }
    s.returnAllOrgans({ animate: false });
    s.resetVisibility();
    s.selectStructure(null);
    console.log("PASS scaled part reach limits");
  });
} finally {
  await browser.close();
}
