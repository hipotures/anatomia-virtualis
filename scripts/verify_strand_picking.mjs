// Single-sample coverage of thin structures, with a real foreground occluder.
// Run against the Z-Anatomy study atlas or pass an AV_TEST_URL with ?atlas=fitted.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.AV_PLAYWRIGHT || "playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.AV_CHROME,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(process.env.AV_TEST_URL || "http://127.0.0.1:8080");
  await page.waitForFunction(() => window.__AV__?.scene.systems.size === 7 &&
    [...__AV__.scene.systems.values()].every(s => s.batchedMesh), null, { timeout: 90000 });

  console.log(await page.evaluate(() => {
    const { scene: s, manifest } = __AV__;
    const T = s.THREE, el = s.sceneEl, r = el.renderer;
    const check = (v, msg) => { if (!v) throw Error(msg); };
    const part = name => manifest.structures.find(x => x.za_name === name);
    const nerve = part("Lateral femoral cutaneous nerve.l"), artery = part("Femoral artery.l");
    const liver = part("Liver") ?? part("VH_F_capsule_of_the_liver");
    const n = 1024, target = new T.WebGLRenderTarget(n, n, { samples: 0 });
    const cam = new T.PerspectiveCamera(42, 1, .005, 20), ray = new T.Raycaster();
    el.pause();
    el.object3D.updateMatrixWorld(true);
    function frame(...ids) {
      s.state.compareIds = new Set(ids);
      s.applyVisibilityAndHighlights();
      s.studio.update();
      r.setRenderTarget(target);
      r.render(el.object3D, cam);
      const bytes = new Uint8Array(4 * n * n);
      r.readRenderTargetPixels(target, 0, 0, n, n, bytes);
      r.setRenderTarget(null);
      return bytes;
    }
    function measure(structure, distance, split = false) {
      const centre = new T.Vector3(...structure.centroid).applyMatrix4(s.pivotGroup.matrixWorld);
      cam.position.copy(centre);
      cam.position.z += distance;
      cam.lookAt(centre);
      cam.updateMatrixWorld();
      const empty = frame(), image = frame(structure.id);
      const halos = [], halves = new Set();
      let pixels = 0, misses = 0;
      for (let k = 0; k < n * n; k++) {
        const i = 4 * k;
        if (Math.max(Math.abs(image[i] - empty[i]), Math.abs(image[i+1] - empty[i+1]),
          Math.abs(image[i+2] - empty[i+2])) < 3) continue;
        pixels++;
        const point = { x: 2 * (k % n + .5) / n - 1, y: 2 * (Math.floor(k / n) + .5) / n - 1 };
        ray.setFromCamera(point, cam);
        const hit = s.pickWithRay(ray);
        if (!hit) {
          misses++;
          continue;
        }
        check(hit.structureId === structure.id && s.pickAllWithRay(ray)[0]?.structureId === structure.id,
          "Single and depth picks disagree");
        if (split) {
          halves.add(hit.splitHalf);
          const plane = hit.splitHalf === "A" ? s.splitState.planeA : s.splitState.planeB;
          check(plane.distanceToPoint(hit.point) >= -1e-6, "Hit an excised triangle");
        } else if (!s.pickWithRayReference(ray)) halos.push({ point, k, hit });
      }
      // Subpixel edge rounding in rasterization can change a few pixels.
      check(pixels > 80 && misses < pixels * .06, structure.za_name + " missed " + misses + "/" + pixels);
      if (split) check(halves.size === 2, "A split half was unselectable");
      return { pixels, misses, halos };
    }
    const a = measure(artery, 2.4);
    const b = measure(nerve, 2.4);
    check(a.halos.length > 10 && b.halos.length > 50, "Missing shader-only coverage");
    const { point, hit } = b.halos[0];
    ray.setFromCamera(point, cam);
    check(!s.pickWithRay(ray, { maxDistance: hit.distance - .0001 }) &&
      s.pickWithRay(ray, { maxDistance: hit.distance + .0001 }), "Incorrect panel reach");
    s.setVisualMode("xray");
    check(!s.pickWithRay(ray), "Ghost expanded without a shader offset");
    s.setVisualMode("normal");

    // A laser ray has no camera. Use distinct eye depths to make a one-eye
    // assumption fail, in both orders. The near view has no displacement.
    const near = cam.clone();
    near.position.z -= 2;
    near.updateMatrixWorld();
    ray.camera = near;
    check(!s.pickWithRay(ray), "Unexpected offset at reading distance");
    ray.camera = null;
    const { getCamera, isPresenting } = r.xr;
    r.xr.isPresenting = true;
    for (const eyes of [[near, cam], [cam, near]]) {
      const stereo = new T.ArrayCamera(eyes);
      r.xr.getCamera = () => stereo;
      check(s.pickWithRay(ray)?.structureId === nerve.id, "Stereo missed strand");
    }
    Object.assign(r.xr, { getCamera, isPresenting });

    const shift = new T.Vector3(...nerve.centroid).sub(new T.Vector3(...liver.centroid));
    shift.z += .3;
    s.setDetachedOrganMatrix(liver.id, new T.Matrix4().makeTranslation(...shift.toArray()), { space: "body" });
    const foreground = frame(liver.id), composite = frame(liver.id, nerve.id);
    let blocked = 0;
    for (const { point, k } of b.halos) {
      ray.setFromCamera(point, cam);
      if (s.pickWithRayReference(ray)?.structureId !== liver.id) continue;
      const i = k * 4;
      if ([0, 1, 2].some(j => Math.abs(composite[i + j] - foreground[i + j]) > 2)) continue;
      const stack = s.pickAllWithRay(ray);
      check(s.pickWithRay(ray)?.structureId === liver.id && stack[0]?.structureId === liver.id &&
        stack[1]?.structureId === nerve.id, "Picked through foreground");
      blocked++;
    }
    check(blocked > 10, "Insufficient foreground overlap");
    s.returnAllOrgans({ animate: false });
    const centre = new T.Vector3(...nerve.centroid);
    const scaled = new T.Matrix4().makeTranslation(...centre.toArray())
      .multiply(new T.Matrix4().makeRotationZ(.5)).multiply(new T.Matrix4().makeScale(.55, .55, .55))
      .multiply(new T.Matrix4().makeTranslation(...centre.clone().negate().toArray()));
    s.setDetachedOrganMatrix(nerve.id, scaled, { space: "body" });
    const detached = measure(nerve, 2.4);
    s.returnAllOrgans({ animate: false });
    check(s.setSplitCut([0, 1, 1], centre.applyMatrix4(s.pivotGroup.matrixWorld).toArray()), "Split failed");
    s.splitState.currentGap = .44;
    s._syncSplitHalves();
    const cut = measure(nerve, 1.65, true);
    target.dispose();
    const summary = ({ pixels, misses }) => ({ pixels, misses });
    return { artery: summary(a), nerve: summary(b), blocked, scaled: summary(detached), split: summary(cut) };
  }));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
