// Local, procedural high-dynamic-range studio lighting. Radiance is in linear space.
export function studioEnvironment(T, renderer) {
  const width = 256,
    height = 128;
  const pixels = new Uint16Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const u = (i % width) / width,
      v = Math.floor(i / width) / height;
    const box = (x, y, w, h) => Math.abs(u - x) < w && Math.abs(v - y) < h;
    const light = box(0.22, 0.69, 0.07, 0.09) ? 3.6 : box(0.7, 0.57, 0.03, 0.13) ? 2.4 : 0;
    for (let k = 0; k < 3; k++)
      pixels[i * 4 + k] = T.DataUtils.toHalfFloat(0.035 + v * 0.11 + light * (0.9 + 0.08 * k));
    pixels[i * 4 + 3] = T.DataUtils.toHalfFloat(1);
  }
  const map = new T.DataTexture(pixels, width, height, T.RGBAFormat, T.HalfFloatType);
  map.mapping = T.EquirectangularReflectionMapping;
  map.needsUpdate = true;
  const generator = new T.PMREMGenerator(renderer);
  const target = generator.fromEquirectangular(map);
  map.dispose();
  generator.dispose();
  return target;
}

// Use a separate depth pass only when desktop screen-space shading is enabled.
export function installLighting(scene) {
  const T = scene.THREE,
    renderer = scene.sceneEl.renderer,
    u = scene._tissueUniforms;
  const byId = (id) => document.getElementById(id);
  let environment, rt;
  byId("ibl").onchange = () => {
    if (byId("ibl").checked) environment ??= studioEnvironment(T, renderer);
    scene.sceneEl.object3D.environment = byId("ibl").checked ? environment.texture : null;
  };
  byId("pca").onchange = () => (u.pca.value = Number(byId("pca").checked));
  byId("cavity").onchange = () => {
    u.aoStrength.value = byId("cavity").checked ? 0.72 : 0;
    u.curvStrength.value = byId("cavity").checked ? 0.65 : 0;
  };
  byId("translucency").onchange = () => (u.transmission.value = Number(byId("translucency").checked));
  const depthMaterial = new T.MeshDepthMaterial({ side: T.DoubleSide });
  const size = new T.Vector2();
  scene.renderDepth = () => {
    u.depth.value = null;
    u.viewport.value.x = 0;
    scene.extraCalls = 0;
    scene.extraTriangles = 0;
    if (
      !byId("ssao").checked ||
      renderer.xr.isPresenting ||
      scene.state.visualMode === "xray" ||
      scene.state.ghostOthers ||
      (scene.state.mode === "radial" && scene.state.explodeFactor > 0.0005)
    ) {
      if (rt) {
        rt.dispose();
        rt = null;
      }
      return;
    }
    const cam = scene.sceneEl.camera;
    renderer.getDrawingBufferSize(size);
    const w = Math.ceil(size.x / 2),
      h = Math.ceil(size.y / 2);
    if (!rt) {
      rt = new T.WebGLRenderTarget(w, h);
      rt.depthTexture = new T.DepthTexture(w, h);
    }
    rt.setSize(w, h);
    const prev = renderer.getRenderTarget();
    const saved = [];
    try {
      depthMaterial.clippingPlanes = scene.clipPlanes;
      const container = scene.pivotGroup || scene.rootGroup;
      for (const obj of container.children) {
        saved.push([obj, obj.material, obj.visible]);
        if (obj.isBatchedMesh || obj.userData?.isAnatomyFastMesh) obj.material = depthMaterial;
        else obj.visible = false;
      }
      renderer.setRenderTarget(rt);
      cam.updateWorldMatrix(true, false);
      renderer.render(scene.rootGroup, cam);
      scene.extraCalls = renderer.info.render.calls;
      scene.extraTriangles = renderer.info.render.triangles;
    } finally {
      renderer.setRenderTarget(prev);
      for (const [obj, mat, visible] of saved) {
        obj.material = mat;
        obj.visible = visible;
      }
    }
    u.depth.value = rt.depthTexture;
    u.viewport.value.set(size.x, size.y, cam.near, cam.far);
  };
}

// Instanced lab fittings with a clear working aisle and a separate table anchor.
export function buildLab(T) {
  const group = new T.Group();
  const panels = [];
  function box(x, y, z, w, h, d, color) {
    panels.push({ x, y, z, w, h, d, color });
  }
  box(0, -0.061, 0, 10, 0.12, 10, 0x718c94);
  box(0, 2, -4, 10, 4, 0.1, 0xb7c9d1);
  box(0, 4, 0, 10, 0.1, 10, 0xeaf7ff);
  for (const sign of [-1, 1]) {
    box(sign * 4.5, 2, 0, 0.1, 4, 10, 0x94aeb9);
    for (let j = -3; j <= 3; j++) {
      box(sign * 4.42, 2.1, j, 0.05, 1.8, 0.93, 0x527684);
      box(sign * 3.94, 0.5, j, 1, 1, 0.95, 0xd3e0e5);
      box(sign * 3.94, 1.03, j, 1.17, 0.06, 1, 0x193742);
      box(sign * 3.43, 0.79, j, 0.035, 0.035, 0.42, 0x365564);
    }
    for (let j = -2; j <= 2; j++) box(sign * 1.35, 3.91, j * 1.6, 0.6, 0.03, 1.2, 0xffffff);
  }
  for (let j = -4; j <= 4; j++) {
    box(0, 0.001, j, 9, 0.001, 0.012, 0x617983);
    box(j, 0.001, 0, 0.012, 0.001, 9, 0x617983);
  }
  // Keep the monitor and table at the end of the batch for a clear Spread view.
  const roomCount = panels.length;
  box(0, 1.55, -3.9, 3.1, 1.35, 0.08, 0x14313b);
  for (let i = 0; i < 48; i++)
    box((i - 24) * 0.055, 1.55, -3.84, 0.045, 0.02 + 0.45 * Math.pow(Math.sin(i * 0.27), 18), 0.01, 0x5af6da);
  box(1.7, 0.825, -0.5, 0.82, 0.05, 2.02, 0xc9dce2);
  box(1.7, 0.42, -0.5, 0.39, 0.81, 0.78, 0x457582);
  box(1.7, 0.06, -0.5, 0.68, 0.12, 1.6, 0x173b4a);
  const mesh = new T.InstancedMesh(
    new T.BoxGeometry(),
    new T.MeshStandardMaterial({ roughness: 0.65 }),
    panels.length,
  );
  panels.forEach(({ x, y, z, w, h, d, color }, i) => {
    mesh.setMatrixAt(i, new T.Matrix4().makeScale(w, h, d).setPosition(x, y, z));
    mesh.setColorAt(i, new T.Color(color));
  });
  group.add(mesh);
  group.setSpread = (active) => {
    mesh.count = active ? roomCount : panels.length;
    mesh.material.color.setHex(active ? 0x2a4353 : 0xffffff);
  };
  return group;
}
