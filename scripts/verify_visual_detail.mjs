// Run against a full raw-v4 bake. Test actual GPU paths in software WebGL,
// including history content (a sample counter alone cannot prove blending).
import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  for (const mobile of [true, false]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1024, height: 650 },
      hasTouch: mobile, isMobile: mobile,
    });
    let requests = 0;
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    page.on("request", r => { if (r.url().includes("/surface.glb?")) requests++; });
    await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
    await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
      [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, {timeout: 90000});
    assert.equal(requests, 0);
    await page.evaluate(() => __AV__.scene.sceneEl.renderer.setAnimationLoop(null));
    if (mobile) {
      await page.tap("#av-m-controls-btn");
      await page.tap('[data-m-tab="view"]');
      await page.tap('[data-lighting="bright"]');
    } else await page.click('[data-lighting="bright"]');
    await page.evaluate(() => {
      const { scene, vr } = __AV__;
      const lights = [];
      scene.sceneEl.object3D.traverseVisible(o => { if (o.isLight) lights.push(o); });
      if (lights.length !== 4 || lights.some(o => o.isAmbientLight)) throw Error("Duplicate lights");
      if (scene.state.lighting !== "bright" || JSON.parse(localStorage.getItem("av.prefs.v1")).lighting !== "bright")
        throw Error("Lighting preference");
      vr.panelRig.model.cycleLighting();
      if (scene.state.lighting !== "realistic" || document.querySelector('[data-lighting="realistic"]').getAttribute("aria-pressed") !== "true")
        throw Error("XR lighting toggle out of sync");
    });
    if (mobile) {
      await page.tap('[data-m-tab="systems"]');
      await page.tap("#toggle-surface");
    } else await page.click("#toggle-surface");
    await page.waitForFunction(() => __AV__.scene.surface.visible);
    const result = await page.evaluate(async (mobile) => {
      const s = __AV__.scene, el = s.sceneEl, r = el.renderer, gl = r.getContext();
      const c = el.camera, world = el.object3D;
      const check = (v, msg) => { if (!v) throw Error(msg); };
      const toggle = document.querySelector("#temporal");
      check(toggle.parentElement.hidden === mobile, "Desktop-only accumulation control");
      const mode = s._tissueUniforms.detail;
      check(mode.value === (mobile ? 1 : 2), "Wrong detail tier");
      check(!s.pivotGroup.visible && s.pickWithRay(null) === null, "Picking through skin");
      const exterior = s.rootGroup.getObjectByName("atlas-exterior");
      check(exterior?.isBatchedMesh && exterior.visible, "Missing exterior batch");
      const attr = exterior.geometry.attributes.surfaceData;
      const channels = new Set();
      for (let i=0; i<attr.count; i++) channels.add(attr.array[i*4]);
      check(channels.size === 8, "Missing surface material");
      r.setPixelRatio(1);
      r.setSize(400, 340, false);
      const draw = () => {
        s.extraCalls = s.extraTriangles = 0;
        s.studio.update();
        r.render(world, c);
      };
      draw();
      check(s.extraCalls === (mobile ? 0 : 1), "Unexpected exterior shadow count");
      s.setMaxDissectionLayer(5);
      check(!s.surface.visible && s.pivotGroup.visible, "Layer change must resume dissection");
      draw();
      const shadowCalls = s.extraCalls, shadowTriangles = s.extraTriangles;
      if (mobile) {
        check(!r.shadowMap.enabled && shadowCalls === 0, "Mobile must skip shadow rendering");
      } else {
        check(r.shadowMap.enabled && shadowCalls > 0 && shadowTriangles > 0, "No desktop shadow draw");
        draw();
        check(s.extraCalls === 0, "Static camera must reuse the shadow map");
        s.orbit.yaw += .5;
        draw();
        check(s.extraCalls === shadowCalls, "Orbit did not refresh the map");
        s.setSystemVisible("skeletal", false);
        draw();
        check(s.extraCalls > 0 && s.extraTriangles < shadowTriangles, "Stale shadow after hiding the skeleton");
        s.setSystemVisible("skeletal", true);
        s.orbit.yaw -= .5;
        draw();
        const key = world.getObjectByName("studio-lights").getObjectByProperty("castShadow", true);
        check(key?.shadow.map, "Shadow map missing");
        const pixels = () => {
          const image = new Uint8Array(4 * gl.drawingBufferWidth * gl.drawingBufferHeight);
          gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, image);
          return image;
        };
        const shaded = pixels();
        const strength = key.shadow.intensity;
        key.shadow.intensity = 0;
        draw();
        check(pixels().some((v, i) => v > shaded[i] + 8), "No visible cast shadows");
        key.shadow.intensity = strength;
        s.setImmersiveRendering(true);
        check(!key.shadow.map && !r.shadowMap.enabled, "XR retained desktop shadows");
        s.setImmersiveRendering(false);
        draw();
        document.querySelector('[data-lighting="bright"]').click();
        check(!key.shadow.map && !r.shadowMap.enabled, "Bright mode retained desktop shadows");
        document.querySelector('[data-lighting="realistic"]').click();
      }
      const muscle = s.systems.get("muscular");
      const axis = muscle.fastMesh.geometry.attributes.avAxis;
      check(axis === muscle.batchedMesh.geometry.attributes.avAxis && axis.itemSize === 4 &&
        axis.normalized && axis.array.some((v,i) => i%4 === 3 && v>0 && v<127),
        "Missing shared flow/tendon data");
      await s.surface.set(true);
      const originalRender = r.render;
      toggle.click();
      if (mobile) {
        draw();
        check(r.render === originalRender && !s.temporal.allocated, "Mobile accumulation");
      } else {
        const projection = c.projectionMatrix.clone(), inverse = c.projectionMatrixInverse.clone();
        let k = 0;
        // Controlled alternating input isolates the running average at a corner.
        const bg = world.background;
        world.onBeforeRender = () => { world.background = new s.THREE.Color(k++%2 ? 0xff0000 : 0x0000ff); };
        world.onAfterRender = () => { world.background = bg; };
        draw();
        await new Promise(resolve => setTimeout(resolve, 200));
        for (let i=0;i<9;i++) draw();
        const pixel = new Uint8Array(4);
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        check(s.temporal.samples === 8 && pixel[0]>80 && pixel[2]>80 && Math.abs(pixel[0]-pixel[2])<30,
          "History did not average both colors: " + pixel);
        check(projection.equals(c.projectionMatrix) && inverse.equals(c.projectionMatrixInverse),
          "Jitter changed picking projection");
        c.position.x += .1;
        draw();
        check(s.temporal.samples === 0, "Motion must discard history");
      }
      s.setImmersiveRendering(true);
      draw();
      check(!s.temporal.allocated && mode.value === 0, "XR must release temporal resources");
      s.setImmersiveRendering(false);
      toggle.click();
      check(r.render === originalRender && mode.value === (mobile ? 1 : 2), "Renderer restoration");
      check(gl.getError() === gl.NO_ERROR, "WebGL error");
      return { mobile, shadowCalls, shadowTriangles, channels: channels.size, triangles: __AV__.manifest.surface.triangle_count };
    }, mobile);
    assert.deepEqual(errors, []);
    assert.equal(requests, 1);
    console.log("PASS visual detail", result);
    await page.close();
  }
} finally { await browser.close(); }
