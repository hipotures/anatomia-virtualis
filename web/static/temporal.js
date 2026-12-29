// Idle desktop supersampling. Preserve the renderer's tone mapping and MSAA
// by blending the resolved canvas on the GPU, with no CPU pixel readbacks.
const OFFSETS = [
  [-3, 1], [3, -1], [1, 5], [-1, -5],
  [-7, -3], [7, 3], [5, -7], [-5, 7],
];

function fingerprint(scene, world, camera) {
  world.updateMatrixWorld();
  camera.updateWorldMatrix(true, false);
  const u = scene._tissueUniforms;
  const key = [
    ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements,
    world.environment?.id, world.background?.getHex?.(), scene.state.environment,
    scene.state.selectedId, scene.clipPlanes.length ? null : scene.state.hoveredId, scene.state.visualMode,
    u.shaderQuality.value, u.paletteMode.value, u.aoStrength.value, u.curvStrength.value,
    u.transmission.value, u.pca.value, u.viewport.value.x, u.explodeFactor.value, u.radialLiftY.value,
  ];
  for (const plane of scene.clipPlanes) key.push(...plane.normal.toArray(), plane.constant);
  world.traverseVisible((obj) => {
    if (!obj.geometry && !obj.isLight) return;
    const g = obj.geometry, mat = obj.material;
    key.push(obj.id, ...obj.matrixWorld.elements, g?.id, g?.index?.version,
      g?.attributes?.position?.version, g?.drawRange?.start, g?.drawRange?.count,
      obj._matricesTexture?.version, obj._colorsTexture?.version,
      mat?.id, mat?.version, mat?.opacity, mat?.color?.getHex(), mat?.map?.version, obj.intensity);
  });
  return key.join(",");
}

export function installTemporal(scene, busy) {
  const { THREE: T, sceneEl: el } = scene;
  const renderer = el.renderer;
  const toggle = document.getElementById("temporal");
  const desktop = matchMedia("(pointer: fine) and (min-width: 901px)");
  const state = scene.temporal = { samples: 0, allocated: false };
  const size = new T.Vector2();
  const projection = new T.Matrix4(), inverse = new T.Matrix4();
  let history, current, quad, quadCamera, key, since = 0;
  let previousRender;

  function reset() {
    state.samples = 0;
    key = null;
    since = performance.now();
  }
  function release() {
    reset();
    history?.dispose();
    current?.dispose();
    quad?.geometry.dispose();
    quad?.material.dispose();
    history = current = quad = quadCamera = null;
    state.allocated = false;
  }
  function allocate() {
    history = new T.WebGLRenderTarget(size.x, size.y, { depthBuffer: false });
    current = new T.FramebufferTexture(size.x, size.y);
    quadCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const material = new T.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { frame: { value: null }, weight: { value: 1 } },
      vertexShader: `varying vec2 vUv;
        void main(){vUv=uv; gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader: `varying vec2 vUv;
        uniform sampler2D frame;
        uniform float weight;
        void main(){gl_FragColor=vec4(texture2D(frame,vUv).rgb,weight);}`,
    });
    quad = new T.Mesh(new T.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    state.allocated = true;
  }
  function draw(world, camera) {
    const render = previousRender;
    if (world !== el.object3D || camera !== el.camera || renderer.getRenderTarget()) {
      return render.call(renderer, world, camera);
    }
    if (renderer.xr.isPresenting || scene._immersiveRendering || busy() || !camera.isPerspectiveCamera) {
      if (history) release();
      return render.call(renderer, world, camera);
    }
    renderer.getDrawingBufferSize(size);
    if (history && (size.x !== history.width || size.y !== history.height)) release();
    const next = fingerprint(scene, world, camera);
    if (next !== key) {
      reset();
      key = next;
    }
    if (performance.now() - since < 150 || !size.x || !size.y) return render.call(renderer, world, camera);
    if (!history) allocate();
    const n = state.samples;
    if (n < OFFSETS.length) {
      projection.copy(camera.projectionMatrix);
      inverse.copy(camera.projectionMatrixInverse);
      try {
        camera.projectionMatrix.elements[8] += OFFSETS[n][0] / (8 * size.x);
        camera.projectionMatrix.elements[9] += OFFSETS[n][1] / (8 * size.y);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        render.call(renderer, world, camera);
      } finally {
        camera.projectionMatrix.copy(projection);
        camera.projectionMatrixInverse.copy(inverse);
      }
      state.samples++;
      renderer.copyFramebufferToTexture(current);
      scene.extraCalls += renderer.info.render.calls;
      scene.extraTriangles += renderer.info.render.triangles;
      const clear = renderer.autoClear;
      try {
        // Source-over with alpha 1/N updates the running average directly
        // in a dedicated history buffer, without sampling the active target.
        renderer.autoClear = false;
        renderer.setRenderTarget(history);
        quad.material.transparent = true;
        quad.material.uniforms.frame.value = current;
        quad.material.uniforms.weight.value = 1 / (n + 1);
        render.call(renderer, quad, quadCamera);
        scene.extraCalls += renderer.info.render.calls;
        scene.extraTriangles += renderer.info.render.triangles;
      } finally {
        renderer.setRenderTarget(null);
        renderer.autoClear = clear;
      }
    }
    quad.material.transparent = false;
    quad.material.uniforms.frame.value = history.texture;
    quad.material.uniforms.weight.value = 1;
    render.call(renderer, quad, quadCamera);
  }
  function configure() {
    toggle.parentElement.hidden = !desktop.matches;
    if (desktop.matches && toggle.checked) {
      if (!previousRender) {
        previousRender = renderer.render;
        renderer.render = draw;
      }
    } else {
      if (renderer.render === draw) renderer.render = previousRender;
      previousRender = null;
      release();
    }
  }
  toggle.addEventListener("change", configure);
  desktop.addEventListener("change", configure);
  el.addEventListener("enter-vr", release);
  renderer.domElement.addEventListener("webglcontextlost", release);
  for (const event of ["pointerdown", "wheel", "keydown", "change"]) {
    window.addEventListener(event, reset, { passive: true });
  }
  configure();
}
