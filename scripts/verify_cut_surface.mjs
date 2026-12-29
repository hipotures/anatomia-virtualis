// Fixed-camera readback on the published LOD1 model. Simulated XR checks
// exercise material transitions only. A headset is required for pacing.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1024, height: 650 },
      hasTouch: mobile, isMobile: mobile,
    });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
    await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
      [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 90000 });
    const result = await page.evaluate(() => {
      const { scene: s, manifest } = __AV__;
      const T = s.THREE, el = s.sceneEl, r = el.renderer, gl = r.getContext();
      const check = (v, msg) => { if (!v) throw Error(msg); };
      r.setAnimationLoop(null);
      r.setPixelRatio(1);
      const size = 240;
      r.setSize(size, size, false);
      const cam = new T.PerspectiveCamera(42, 1, .005, 20);
      s.pivotGroup.updateWorldMatrix(true, false);
      const point = (x, y, z) => new T.Vector3(x, y, z).applyMatrix4(s.pivotGroup.matrixWorld);
      // Look down the shaft with the whole centre of the frame inside the cut.
      cam.position.copy(point(-.098, .671, -.002));
      cam.up.set(0, 0, -1);
      cam.lookAt(point(-.098, .65, -.002));
      const part = name => manifest.structures.find(x => x.za_name === name).id;
      const femur = part("Femur.r");
      s.state.isolatedId = femur;
      s.applyVisibilityAndHighlights();
      s.setClipping("y", .65 / 1.72, false);
      s.clipHelper.visible = false;
      s.studio.update();
      check(!r.shadowMap.enabled, "Shadow from excised anatomy");
      const vessels = s.systems.get("vascular");
      const pixels = () => {
        r.render(el.object3D, cam);
        const data = new Uint8Array(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const a = pixels();
      const calls = r.info.render.calls;
      const diff = (b, limit = 0) => {
        let count = 0;
        for (let i=0; i<a.length; i+=4) {
          if (Math.abs(a[i]-b[i])>limit || Math.abs(a[i+1]-b[i+1])>limit || Math.abs(a[i+2]-b[i+2])>limit) count++;
        }
        return count;
      };
      s.setHovered(femur, {x: 120, y: 120});
      const hovered = diff(pixels());
      check(s.state.hoveredId === femur && s.systems.get("skeletal").fastMesh.visible, "Cut hover switched meshes");
      s.setHovered(null, null);
      const restored = diff(pixels());
      s.selectStructure(femur);
      const selectedPixels = pixels(), selected = diff(selectedPixels, 12);
      check(selected > 500, "Explicit selection missing on cut");
      // The same pose on the per-instance path must keep the selection.
      s.setDetachedOrganMatrix(femur, new T.Matrix4(), { space: "body" });
      check(s.systems.get("skeletal").batchedMesh.visible, "Missing per-instance path");
      const detached = pixels();
      check(!detached.some((value, i) => Math.abs(value - selectedPixels[i]) > 2),
        "Cut tint changed on the per-instance path");
      s.returnAllOrgans({ animate: false });
      s.selectStructure(null);
      check(diff(pixels()) === 0, "Selection left a tint on the cut");
      s.setImmersiveRendering(true);
      check(vessels.fastSolidMaterial.side === T.FrontSide, "XR vessel culling");
      const simplified = diff(pixels(), 12);
      check(r.info.render.calls === calls, "Cut detail needs another draw");
      s.setImmersiveRendering(false);
      check(vessels.fastSolidMaterial.side === T.DoubleSide, "Vessel lining lost on exit");
      const returned = diff(pixels());
      s.studio.setMode("bright");
      const bright = diff(pixels(), 10);
      s.setHovered(femur, {x: 120, y: 120});
      s.setClipping("off", .5, false);
      check(s.systems.get("skeletal").batchedMesh.visible, "Exterior hover not restored");
      check(vessels.fastSolidMaterial.side === T.FrontSide, "Intact vessel backfaces");
      check(gl.getError() === gl.NO_ERROR, "WebGL error");
      return { hovered, restored, selected, simplified, returned, bright, calls };
    });
    console.log({ mobile, ...result });
    assert.deepEqual(errors, []);
    assert.equal(result.hovered, 0, "Hover changed the light inside the cut");
    assert.equal(result.restored, 0);
    assert.equal(result.returned, 0);
    assert.ok(result.simplified > 500 && result.bright > 500);
    await page.close();
  }
} finally { await browser.close(); }
