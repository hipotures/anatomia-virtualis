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
    rig.rotation.y = scene._immersiveRendering ? 0 : scene.orbit.yaw;
  }

  setMode("realistic");
  return { setMode, update };
}
