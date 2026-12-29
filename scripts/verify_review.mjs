// Integration regressions for the atlas review. Run against a full, freshly baked atlas.
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error));
  page.on("console", m => { if (m.text().startsWith("PASS")) console.log(m.text()); });
  await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(r => r.batchedMesh), null, { timeout: 60000 });
  await page.evaluate(async () => {
    const { scene: s, manifest } = __AV__;
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const T = s.THREE, V = T.Vector3, M = T.Matrix4;
    let smallParts = 0;
    for (const rec of s.systems.values()) {
      const attr = rec.fastMesh.geometry.attributes.avExplode;
      for (const [id, range] of rec.partIndexRanges) {
        const index = rec.partGeometries.get(id).index;
        if (range.vertexCount <= 255) {
          check(index.array instanceof Uint8Array, "Expected compact picking indices");
          smallParts++;
        }
        const offset = s.structuresById.get(id).explode_global;
        const v = new V().fromBufferAttribute(attr, range.vertexStart);
        check(v.distanceTo(new V(...offset)) < .000027, "Radial offset quantization");
      }
    }
    check(smallParts > 0, "Missing small parts");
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

    s.setClipping("freehand", 0.5, false);
    const sweep = x => s.updateFreehandClipPose(world(x, 1, 0),
      new T.Quaternion().setFromUnitVectors(new V(0, 1, 0), new V(1, 0, 0)));
    sweep(0);
    s._applyClipBoundsCulling({ force: true });
    sweep(-0.02);
    for (const hidden of s._clipCulledIds) {
      const part = s.structuresById.get(hidden);
      const geo = s.systems.get(part.system_id).partGeometries.get(hidden);
      check(geo.boundingBox.max.x <= -0.01999, "Overculled " + part.za_name);
    }
    s.selectStructure(id);
    s.isolateSelected();
    sweep(0.4);
    check(!s.pickWithRay(ray), "Clipped liver was selectable");
    sweep(-0.4);
    check(s.pickWithRay(ray)?.structureId === id, "Exposed liver was unselectable");
    s.setFreehandClipFrozen(true);
    const flipped = s.clipPlane.clone().negate();
    __AV__.vr.panelRig.model.setClipAxis("freehand");
    check(s.clipPlane.equals(flipped), "Frozen flip left the plane unchanged");
    s.setClipping("off", 0.5, false);
    s.resetVisibility();
    s.selectStructure(null);
    console.log("PASS conservative culling, visibility invalidation and frozen flip");

    const visceral = s.systems.get(liver.system_id);
    const split = () => s.setSplitCut([1, 0, 0], world(0, 0.85, 0).toArray());
    check(split(), "Split failed");
    let splitBytes = 0, fullBytes = 0;
    for (const rec of s.systems.values()) {
      splitBytes += rec.splitIndexArrayB.byteLength;
      fullBytes += rec.fastIndexArray.byteLength;
      check(rec.splitMeshB.geometry.drawRange.count <= rec.splitIndexArrayB.length, "Split index overflow");
    }
    check(splitBytes < fullBytes, "Split allocated full B buffers");
    console.log("PASS split index bytes", splitBytes, "of", fullBytes);
    s.splitState.currentGap = 0.44;
    s._syncSplitHalves();
    s.setHovered(id, { x: 300, y: 200 });
    check(visceral.fastMesh.visible && visceral.splitMeshB.visible && !visceral.batchedMesh.visible &&
      visceral.fastMesh.position.x > 0 && visceral.splitMeshB.position.x < 0, "Split hover fallback");
    s.setHovered(null, null);
    s.pullOutOrgan(id);
    check(!s.splitState && !split(), "Detached split was allowed");
    check([...s.systems.values()].every(r=>!r.splitMeshB && !r.splitIndexArrayB && !r.splitVertexSides),
      "Retained secondary cut buffers");
    s.returnAllOrgans({ animate: false });
    check(split(), "Split failed after return");
    s.clearSplitCut({ animate: false });
    console.log("PASS split hover, detach and return");

    s.setEnvironment("lab");
    for (const pose of ["supine", "prone"]) {
      s.setBodyPose(pose);
      const before = s.getStructureWorldMatrix(id).clone();
      s.enterDrilldown(id, { inVr: true });
      s.exitDrilldown({ inVr: true });
      const after = s.getStructureWorldMatrix(id);
      check(s.state.bodyPose === pose && before.elements.every((v, i) =>
        Math.abs(v - after.elements[i]) < 1e-6), "Drill-down lost " + pose);
    }
    s.setBodyPose("standing");
    s.setEnvironment("studio");
    const ctrl = __AV__.vr.vrControls;
    ctrl.twoTrigExplode = {};
    s.setDissection("radial", 0.8, { fastOnly: true });
    ctrl.lcEl.emit("controllerdisconnected", { name: "tracked-controls" });
    const observed = new V().setFromMatrixPosition(s.pivotGroup.matrixWorld.clone().invert()
      .multiply(s.getStructureWorldMatrix(id)));
    check(!ctrl.twoTrigExplode && observed.distanceTo(new V(...s.getStructureWorldOffset(id))) < 1e-6,
      "Disconnect left stale instance transforms");
    s.setDissection("assembled", 0);
    console.log("PASS drill-down pose and controller disconnect");

    const regions = document.getElementById("quiz-region");
    const count = regions.length;
    check(count > 1, "Missing quiz regions at boot");
    regions.value = "head";
    for (const lang of ["pl", "la", "en"]) {
      document.querySelector('[data-lang="' + lang + '"]').click();
      check(regions.value === "head" && regions.length === count, "Quiz regions changed on language switch");
    }
    const response = await fetch("/api/v1/quiz/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ system: "muscular", region: "head", mode: "identify_pin", lang: "pl", count: 5, seed: 7 }),
    });
    const { questions } = await response.json();
    check(questions.length === 5, "Missing seeded questions");
    for (const q of questions) {
      const labels = q.choices.map(ch => ch.name_pl || ch.name_la || ch.name_en);
      check(new Set(labels).size === 4, "Duplicate Polish answers");
    }
    console.log("PASS localized quiz choices and region changes");

    const slice = document.getElementById("slice"), map = document.getElementById("slice-map");
    const cap = s.sceneEl.object3D.children.find(m => m.material?.map?.image === map);
    slice.checked = true;
    slice.oninput();
    for (let i = 0; i < 100 && map.hidden; i++) await new Promise(resolve => setTimeout(resolve, 50));
    check(!map.hidden && cap?.visible, "Missing section cap");
    slice.checked = false;
    slice.oninput();
    check(map.hidden && !cap.visible, "Stale slice after disabling");
    slice.checked = true;
    slice.oninput();
    await new Promise(resolve => setTimeout(resolve, 185));
    s.setClipping("off", 0.5, false);
    await new Promise(resolve => setTimeout(resolve, 375));
    check(map.hidden && !cap.visible, "Stale worker revived slice");
    slice.checked = false;
    slice.oninput();
    console.log("PASS section disable and worker cancellation");

    const { capture, decodePreparation } = await import("/static/preparations.js");
    split();
    let message = "";
    try { capture(s, manifest, ""); } catch (error) { message = error.message; }
    check(message.includes("Rejoin"), "Split capture should require a rejoin");
    s.clearSplitCut({ animate: false });
    for (const axis of ["x", "y", "z", "off"]) {
      s.setClipping(axis, 0.5, false);
      const doc = capture(s, manifest, "");
      check(decodePreparation(doc, s, manifest).state.clipAxis === axis, "Clip round trip " + axis);
    }
    console.log("PASS preparation clip round trips");
    s.setCutaneousVisible(false);
    const saved = capture(s, manifest, "");
    check(decodePreparation(saved, s, manifest).state.hideCutaneous === true, "Missing nerve filter");
    delete saved.state.hideCutaneous;
    check(decodePreparation(saved, s, manifest).state.hideCutaneous === false, "Legacy nerve filter");
    s.setCutaneousVisible(true);

    const command = cmd => __AV__.remoteSse.onCommand(cmd);
    command({ type: "clip", axis: "x", pos: 0.5 });
    command({ type: "pointer", structure_id: id });
    check(s.clipPlanes.length && s._clipCulledIds.size && s.pinnedStructureId === id, "Remote setup");
    for (let i = 0; i < 2; i++) {
      command({ type: "reset" });
      check(!s.clipPlanes.length && !s._clipCulledIds.size && s.state.clipAxis === "off" &&
        s.state.selectedId === null && s.pinnedStructureId === null, "Reset replay divergence");
    }
    console.log("PASS instructor reset and replay");

    // Repeat the report's 12 s trajectory without relying on RAF or a headset.
    s.setShowFascia(false);
    s.setWorldPose([0, 0, -1.65], 1, { yaw: 0 });
    s.setImmersiveRendering(true);
    s.setClipping("freehand", 0.5, false);
    const forward = new V(0, 0, -1), up = new V(0, 1, 0);
    const move = t => {
      const wave = Math.sin(t * Math.PI * 2);
      const n = forward.clone().applyAxisAngle(up, wave * 0.65);
      const point = s.rootGroup.position.clone().addScaledVector(forward, 0.075 * wave);
      point.y += s.getStandingHeightMeters() * 0.72;
      s.updateFreehandClipPose(point, new T.Quaternion().setFromUnitVectors(up, n));
    };
    const checkPacked = () => {
      for (const rec of s.systems.values()) {
        const src = rec.batchedMesh.geometry.index.array;
        let dest = 0;
        for (const [inst, part] of rec.partsByBatchIndex) {
          if (!rec.batchedMesh.getVisibleAt(inst) || part === rec.fastSkipId) continue;
          const range = rec.partIndexRanges.get(part);
          for (let j = 0; j < range.indexCount; j++) {
            if (src[range.indexStart + j] !== rec.fastIndexArray[dest++]) throw Error("Stale packed indices");
          }
        }
        check(dest === rec.fastMesh.geometry.drawRange.count, "Incorrect packed range");
      }
    };
    move(0);
    const update = s._updateIndexRange;
    let full = 0, peak = 0, steps = 0, triangles = 0;
    s._updateIndexRange = function(geo, n, ...rest) {
      full += n * geo.index.array.BYTES_PER_ELEMENT;
      update.call(this, geo, n, ...rest);
    };
    const initial = s.telemetry.indexBytes;
    for (let i = 1; i <= 864; i++) {
      const before = s.telemetry.indexBytes;
      move(i / 864);
      const bytes = s.telemetry.indexBytes - before;
      if (bytes > 0) steps++;
      peak = Math.max(peak, bytes);
      for (const rec of s.systems.values()) triangles += rec.fastMesh.geometry.drawRange.count / 3;
      if (i % 108 === 0) checkPacked();
      if (i % 9 === 0) {
        const plane = s.clipPlane.clone().applyMatrix4(s.pivotGroup.matrixWorld.clone().invert());
        for (const hidden of s._clipCulledIds) {
          const part = s.structuresById.get(hidden);
          const box = s.systems.get(part.system_id).partGeometries.get(hidden).boundingBox;
          const n = plane.normal;
          const far = new V(n.x < 0 ? box.min.x : box.max.x, n.y < 0 ? box.min.y : box.max.y,
            n.z < 0 ? box.min.z : box.max.z);
          check(plane.distanceToPoint(far) <= 0, "Swept plane hid " + part.za_name);
        }
      }
    }
    s._updateIndexRange = update;
    const dirty = s.telemetry.indexBytes - initial;
    const forceFull = new URLSearchParams(location.search).get("cutIndex") === "full";
    check(dirty > 0 && (forceFull ? dirty === full : dirty < full), "Unexpected index traffic");
    const sampleLog = __AV__.vr.benchmark.log.collect();
    const simple = new URLSearchParams(location.search).get("cutShader") === "simple";
    check(sampleLog.cutShader === (simple ? "simple" : "pbr") &&
      Boolean(visceral.fastSolidMaterial.defines.AV_SIMPLE_CUT) === simple, "Incorrect cut shader");
    const build = await (await fetch("/api/v1/build")).json();
    check(sampleLog.buildCommit === build.source_commit && sampleLog.cutIndex === (forceFull ? "full" : "incremental") &&
      sampleLog.indexBytes === s.telemetry.indexBytes && sampleLog.indexCpuMs >= 0 &&
      sampleLog.atlasSource === manifest.provenance.source_sha256 &&
      manifest.systems.every(sys => sampleLog.shardHashes[sys.id] === sys.shards.lod1.sha256),
      "Missing build or geometry telemetry");
    s.setClipping("off", 0.5, false);
    checkPacked();
    s.setImmersiveRendering(false);
    console.log("PASS Freehand sweep " + JSON.stringify({ steps, dirty, full, peak, triangles }));

    const mr = __AV__.vr.mrOcclusion, renderer = s.sceneEl.renderer, xr = renderer.xr;
    const spy = new T.Mesh(new T.PlaneGeometry(0.1, 0.1), new T.MeshBasicMaterial({ colorWrite: false }));
    let draws = 0;
    spy.frustumCulled = false;
    spy.onBeforeRender = () => { draws++; };
    const camera = s.sceneEl.camera, builtIn = () => spy;
    const session = { enabledFeatures: ["depth-sensing"], depthUsage: "cpu-optimized", depthDataFormat: "float32" };
    const xrState = Object.fromEntries(["getDepthSensingMesh", "hasDepthSensing", "getCamera",
      "cameraAutoUpdate", "enabled", "isPresenting"].map(key => [key, xr[key]]));
    Object.assign(xr, { getDepthSensingMesh: builtIn, hasDepthSensing: () => true,
      getCamera: () => camera, cameraAutoUpdate: false, enabled: true, isPresenting: true });
    const empty = new T.Scene();
    renderer.render(empty, camera);
    check(draws === 1, "Missing renderer depth control");
    mr.onEnterXr(true, session);
    for (const mode of ["off", "hands", "mesh", "depth"]) {
      mr.setMode(mode);
      renderer.render(empty, camera);
      check(draws === 1, "Automatic depth submitted in " + mode);
    }
    const sample = values => {
      mr._updateDepthSensing(renderer, session, {
        getViewerPose: () => ({ views: [0, 1] }),
        getDepthInformation: i => values[i] === null ? null : {
          width: 1, height: 1, data: new Float32Array([values[i]]).buffer, rawValueToMeters: 1,
        },
      }, {});
      mr._syncVisibility();
    };
    sample([1, 2]);
    check(mr.capabilities.depthLive && mr._depthQuad.visible, "Valid pair rejected");
    const eyes = [camera, camera.clone()];
    xr.getCamera = () => ({ cameras: eyes });
    for (const [i, eye] of eyes.entries()) {
      mr._depthQuad.onBeforeRender(renderer, empty, eye);
      check(mr._depthQuad.material.uniforms.uDepthTex.value.image.data[0] === i+1, "Cross-eye lookup");
    }
    sample([3, null]);
    check(!mr.capabilities.depthLive && !mr._depthQuad.visible && mr._eyeDepth.every(x => !x),
      "Missing depth retained from previous frame");
    mr.onExitXr();
    check(xr.getDepthSensingMesh === builtIn && xr.hasDepthSensing(), "Renderer hooks not restored");
    Object.assign(xr, xrState);
    spy.geometry.dispose();
    spy.material.dispose();
    console.log("PASS exclusive MR depth and per-frame eye validation");
  });
  // Use an isolated room and send the instructor credential only from Node.
  if (process.env.AV_INSTRUCTOR_TOKEN) {
    const room = "R" + Date.now().toString(36);
    const base = new URL(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
    const send = async command => {
      const result = await fetch(new URL("/api/v1/session/" + room + "/command", base), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.AV_INSTRUCTOR_TOKEN },
        body: JSON.stringify(command),
      });
      if (!result.ok) throw Error("Session command failed " + result.status);
    };
    const subscribe = async client => {
      await client.evaluate(room => {
        const remote = __AV__.remoteSse;
        const apply = remote.onCommand;
        window.lastCommand = null;
        remote.onCommand = (cmd, event) => {
          apply(cmd, event);
          window.lastCommand = cmd.type;
        };
        remote.connect(room);
      }, room);
      await client.waitForFunction(() => __AV__.remoteSse._source.readyState === EventSource.OPEN);
    };
    const checkReset = async client => {
      await client.waitForFunction(() => window.lastCommand === "reset");
      await client.evaluate(() => {
        const s = __AV__.scene;
        if (s.clipPlanes.length || s._clipCulledIds.size || s.state.clipAxis !== "off" ||
            s.state.selectedId !== null || s.pinnedStructureId !== null ||
            [...s.state.systemVisible.values()].some(v => !v)) throw Error("Viewer did not reset");
      });
    };
    await subscribe(page);
    const liverId = await page.evaluate(() => __AV__.manifest.structures.find(x => x.za_name === "Liver").id);
    await send({ type: "toggle_system", system_id: "skeletal", visible: false });
    await send({ type: "clip", axis: "x", pos: 0.5 });
    await send({ type: "pointer", structure_id: liverId });
    await page.waitForFunction(id => __AV__.scene.pinnedStructureId === id &&
      !__AV__.scene.state.systemVisible.get("skeletal") && __AV__.scene.clipPlanes.length > 0, liverId);
    await send({ type: "reset" });
    await checkReset(page);
    const late = await browser.newPage({ viewport: { width: 540, height: 420 } });
    late.on("pageerror", error => errors.push(error));
    await late.goto(base.href);
    await late.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
      [...__AV__.scene.systems.values()].every(r => r.batchedMesh));
    await subscribe(late);
    await checkReset(late);
    console.log("PASS live SSE reset and second viewer snapshot");
  }
  if (errors.length) throw errors[0];
} finally {
  await browser.close();
}
