import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  p.on("console", (m) => {
    if (m.type() === "error") {
      errors.push(m.text());
      console.error(m.text().slice(-800));
    }
  });
  await p.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  const wait = async (fn) => p.waitForFunction(fn, null, { polling: 100, timeout: 60000 });
  await wait(
    () =>
      window.__AV__ &&
      __AV__.scene.systems.size === 7 &&
      [...__AV__.scene.systems.values()].every((s) => s.batchedMesh),
  );
  console.log("Atlas loaded");
  if (process.env.AV_SCREEN) await p.screenshot({ path: process.env.AV_SCREEN });
  const stats = await p.evaluate(() => {
    const s = __AV__.scene,
      T = s.THREE,
      r = s.sceneEl.renderer;
    s.sceneEl.pause();
    const render = (camera = s.sceneEl.camera) => {
      r.info.reset();
      r.render(s.sceneEl.object3D, camera);
      return [r.info.render.calls, r.info.render.triangles];
    };
    s.setShowFascia(true);
    const results = { studio: render(), multi: s.telemetry.multiDrawSupported };
    s.setEnvironment("theatrum");
    results.hall = render();
    s.setEnvironment("lab");
    results.lab = render();
    s.setEnvironment("studio");
    s.setVisualMode("xray");
    results.xray = render();
    const systems = [...s.systems.values()];
    const anatomyTriangles = () => systems.reduce((total, rec) => total +
      (rec.fastMesh.visible ? rec.fastMesh.geometry.drawRange.count / 3 : 0) +
      (rec.splitMeshB?.visible ? rec.splitMeshB.geometry.drawRange.count / 3 : 0), 0);
    results.assembled = anatomyTriangles();
    s.setImmersiveRendering(true);
    results.xrGhost = systems.every((rec) =>
      rec.fastMesh.material.isMeshLambertMaterial && rec.batchedMesh.material.isMeshLambertMaterial);
    results.xrXray = render();
    s.setVisualMode("normal");
    // Hold the view and cut still while the XR index refinement runs.
    const camera = new T.PerspectiveCamera(50, 1366 / 768, 0.01, 20);
    camera.position.set(0, 0.85, 2.6);
    const pixels = () => {
      const gl = r.getContext();
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    const point = new T.Vector3(0, 0.85, 0).applyMatrix4(s.pivotGroup.matrixWorld);
    s.setSplitCut([0, 0, 1], point.toArray());
    s.splitState.currentGap = s.splitState.targetGap;
    s.splitState.startMs -= s.splitState.durationMs;
    s._syncSplitHalves();
    results.coarse = anatomyTriangles();
    render(camera);
    const before = pixels();
    for (let i = 0; i < systems.length; i++) s._stepFrame(1000 / 72);
    results.refined = anatomyTriangles();
    results.split = render(camera);
    results.sameSplitImage = pixels().every((value, i) => value === before[i]);
    const versions = systems.map((rec) => rec.fastMesh.geometry.index.version);
    s.setVisualMode("xray");
    results.splitXray = render();
    results.keptIndices = systems.every((rec, i) =>
      rec.fastMesh.geometry.index.version === versions[i] &&
      rec.splitMeshB.material.isMeshLambertMaterial &&
      rec.splitMeshB.material.clippingPlanes[0] === s.splitState.planeB);
    s.clearSplitCut({ animate: false });
    results.rejoined = anatomyTriangles();
    s.setImmersiveRendering(false);
    results.desktopRestored = systems.every((rec) => rec.fastMesh.material.isMeshStandardMaterial);
    s.setVisualMode("normal");
    let times = [],
      different = 0;
    for (let i = -20; i < 100; i++) {
      const rc = new T.Raycaster(
        new T.Vector3(0, 1.1, 2.4),
        new T.Vector3(Math.sin(i) * 0.08, -0.05 + Math.cos(i) * 0.25, -2.4).normalize(),
      );
      const t = performance.now(),
        a = s.pickWithRay(rc);
      if (i >= 0) times.push(performance.now() - t);
      const b = s.pickWithRayReference(rc);
      if (i >= 0 && (a?.structureId !== b?.structureId || (a && a.point.distanceTo(b.point) > 1e-5)))
        different++;
    }
    results.p95 = times.sort((a, b) => a - b)[95];
    results.different = different;
    const probe = new T.Mesh(undefined, new T.MeshBasicMaterial({ side: T.DoubleSide }));
    probe.matrixAutoUpdate = false;
    for (const [name, x] of [["Femur.l", 0.09], ["Femur.r", -0.09]]) {
      const part = __AV__.manifest.structures.find(a => a.za_name === name);
      s.selectStructure(part.id);
      s.isolateSelected();
      probe.geometry = s.systems.get(part.system_id).partGeometries.get(part.id);
      probe.matrixWorld.copy(s.getStructureWorldMatrix(part.id));
      const ray = new T.Raycaster(new T.Vector3(x, 0.46, 1).applyMatrix4(s.pivotGroup.matrixWorld),
        new T.Vector3(0, 0, -1));
      const near = ray.intersectObject(probe, false)[0];
      const pick = s.pickWithRay(ray);
      if (!near || pick?.structureId !== part.id || Math.abs(near.distance - pick.distance) > 1e-5)
        throw Error(name + " exterior pick mismatch");
      s.resetVisibility();
    }
    probe.material.dispose();
    s.selectStructure(null);
    const liver = __AV__.manifest.structures.find((x) => x.za_name === "Liver");
    const c = new T.Vector3(...liver.centroid);
    s.setPinTarget(liver.id);
    const m = new T.Matrix4()
      .makeTranslation(...c.toArray())
      .multiply(new T.Matrix4().makeRotationZ(Math.PI / 2))
      .multiply(new T.Matrix4().makeTranslation(...c.negate().toArray()));
    s.setDetachedOrganMatrix(liver.id, m, { space: "body" });
    results.error = Math.min(
      ...liver.pin_anchors.lod1.map((a) =>
        new T.Vector3(...a.position).applyMatrix4(m).distanceTo(s.pinMarker.position),
      ),
    );
    s.clearPin();
    s.returnAllOrgans({ animate: false });
    s.selectStructure(liver.id);
    s.isolateSelected();
    return results;
  });
  console.log(stats);
  assert.equal(stats.different, 0);
  assert.ok(stats.xrGhost && stats.keptIndices && stats.desktopRestored);
  assert.deepEqual(stats.xrXray, stats.xray);
  assert.ok(stats.refined >= stats.assembled && stats.refined < stats.coarse);
  assert.ok(stats.sameSplitImage);
  assert.equal(stats.rejoined, stats.assembled);
  assert.ok(stats.error < 0.00001);
  if (stats.multi) assert.ok(stats.hall[0] <= 25);
  const click = (id) => p.evaluate((id) => document.querySelector(id).click(), id);
  await p.evaluate(() => {
    document.querySelector("#quiz-system-select").value = "skeletal";
    document.querySelector("#quiz-exam").checked = true;
  });
  await click("#btn-quiz-find");
  await wait(() => __AV__.quiz.isActive());
  assert.ok(
    await p.evaluate(() => {
      const s = __AV__.scene,
        q = __AV__.quiz.currentQuestion(),
        rec = s.systems.get(q.system_id);
      __AV__.ui.handlers.onSelectResult(q.target_id);
      s.selectStructure(q.target_id);
      return (
        !document.querySelector("#btn-quiz-hint") &&
        __AV__.quiz.score === 0 &&
        __AV__.quiz.index === 0 &&
        rec.batchedMesh.getVisibleAt(rec.batchIndexByStructureId.get(q.target_id))
      );
    }),
  );
  await click("#btn-quiz-stop");
  assert.ok(
    await p.evaluate(
      () => __AV__.scene.structuresById.get(__AV__.scene.state.isolatedId).za_name === "Liver",
    ),
  );
  await p.evaluate(() => {
    const s = __AV__.scene;
    s.pullOutOrgan(s.state.selectedId);
    document.querySelector("#prep-name").value = "Test";
  });
  await click("#prep-save");
  await p.evaluate(() => __AV__.scene.resetVisibility());
  await click("#prep-load");
  assert.equal(await p.evaluate(() => __AV__.scene.detachedTransforms.size), 1);
  await p.evaluate(() => {
    const s = __AV__.scene;
    s.resetVisibility();
    s.setDissection("assembled", 0);
  });
  await click('[data-clip="y"]');
  await click("#slice");
  await wait(() => !document.getElementById("slice-map").hidden);
  console.log(await p.locator("#slice-status").textContent());
  await p.evaluate(() => {
    const s = __AV__.scene;
    s.sceneEl.renderer.render(s.sceneEl.object3D, s.sceneEl.camera);
  });
  assert.deepEqual(errors, []);
  console.log("PASS WebGL, picking, rotated pin, quiz isolation, saved preparation and sections");
} finally {
  await browser.close();
}
