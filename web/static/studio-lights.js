// One explicit rig for the three rooms and passthrough. A-Frame's automatic
// ambient and directional pair would otherwise illuminate the model twice.
export function createStudioLights(scene, parent) {
  const T = scene.THREE;
  const rig = new T.Group();
  parent.add(rig);
  const hemisphere = new T.HemisphereLight(0xfff5ef, 0x9b8583);
  const key = new T.DirectionalLight(0xfff2e8);
  const fill = new T.DirectionalLight(0xd9e1ff);
  const rim = new T.DirectionalLight(0xffe6d9);
  key.position.set(3.2, 2.1, 2.8).setLength(3);
  fill.position.set(-2.8, 0.7, 1.6);
  rim.position.set(-1.5, 2, -2.4);
  rig.add(hemisphere, key, fill, rim, key.target, fill.target, rim.target);

  const renderer = scene.sceneEl.renderer;
  const desktop = matchMedia("(pointer: fine) and (min-width: 901px)");
  const shadow = key.shadow;
  shadow.mapSize.set(2048, 2048);
  shadow.autoUpdate = false;
  shadow.bias = -0.00012;
  shadow.normalBias = 0.00085;
  shadow.radius = 1.65;
  shadow.intensity = 0.78;
  const lastPose = new T.Matrix4();
  let lastYaw, dirty = true;

  // Three resets its frame counters immediately after the shadow pass.
  // Include its actual draw submissions, including multi-draw on hover.
  let calls, triangles;
  function caster(mesh) {
    mesh.castShadow = mesh.receiveShadow = true;
    const before = mesh.onBeforeShadow;
    mesh.onBeforeShadow = function (...args) {
      before.apply(this, args);
      calls = renderer.info.render.calls;
      triangles = renderer.info.render.triangles;
    };
    const after = mesh.onAfterShadow;
    mesh.onAfterShadow = function (...args) {
      after.apply(this, args);
      scene.extraCalls += renderer.info.render.calls - calls;
      scene.extraTriangles += renderer.info.render.triangles - triangles;
    };
  }

  function release() {
    if (!key.castShadow) return;
    key.castShadow = renderer.shadowMap.enabled = false;
    shadow.dispose();
    shadow.map = null;
    dirty = true;
  }

  function setMode(mode) {
    const bright = mode === "bright";
    scene.state.lighting = bright ? "bright" : "realistic";
    hemisphere.color.set(bright ? 0xffffff : 0xfff5ef);
    hemisphere.groundColor.set(bright ? 0xfffaf5 : 0x9b8583);
    hemisphere.intensity = bright ? 3.2 : 1.36;
    key.intensity = bright ? 0.85 : 1.85;
    fill.intensity = bright ? 0.9 : 0.66;
    rim.intensity = bright ? 0.85 : 1.15;
    update();
  }

  function update() {
    // Orbit emulates turning the specimen under a stationary studio rig.
    // In a headset the rig stays anchored in the room as the viewer moves.
    const xr = scene._immersiveRendering || renderer.xr.isPresenting;
    const yaw = xr ? 0 : scene.orbit.yaw;
    rig.rotation.y = yaw;
    const state = scene.state;
    if (xr || !desktop.matches || state.lighting === "bright" ||
        state.visualMode !== "normal" || state.ghostOthers ||
        scene.clipPlanes.length || scene.splitState || state.explodeFactor > 0.0005 ||
        scene.detachedTransforms.size || !scene.systems.size) {
      release();
      return;
    }

    // Only the light azimuth, pose and visible anatomy affect this map.
    // Zoom, camera pan, hover, and idle antialiasing can reuse it.
    const pivot = scene.pivotGroup;
    pivot.updateWorldMatrix(true, false);
    if (!dirty && lastPose.equals(pivot.matrixWorld) && Math.abs(yaw - lastYaw) < 0.0001) return;
    dirty = false;
    lastYaw = yaw;
    lastPose.copy(pivot.matrixWorld);
    rig.position.set(0, 0.85, 0).applyMatrix4(lastPose);
    parent.worldToLocal(rig.position);
    const radius = lastPose.getMaxScaleOnAxis() * 1.02;
    Object.assign(shadow.camera, {
      left: -radius, right: radius, bottom: -radius, top: radius,
      near: 3 - radius, far: 3 + radius,
    });
    shadow.camera.updateProjectionMatrix();
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.shadowMap.enabled = key.castShadow = true;
    shadow.needsUpdate = true;
  }

  setMode("realistic");
  renderer.domElement.addEventListener("webglcontextlost", release);
  scene.sceneEl.addEventListener("enter-vr", release);
  return { setMode, update, caster, invalidate() { dirty = true; } };
}
