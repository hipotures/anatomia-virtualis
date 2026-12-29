// One temporary batch follows the selected structure's attachment sites.
// Colour is deliberately visible through the muscle in this study view.
function attachmentBatch(scene, patches) {
  const T = scene.THREE;
  const mat = new T.MeshBasicMaterial({
    side: T.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
    opacity: .84, toneMapped: false, forceSinglePass: true,
  });
  const mesh = new T.BatchedMesh(patches.length,
    patches.reduce((n, p) => n + p.positions.length / 3, 0),
    patches.reduce((n, p) => n + p.indices.length, 0), mat);
  mesh.name = "study-attachments";
  mesh.frustumCulled = mesh.perObjectFrustumCulled = false;
  mesh.renderOrder = 8;
  const instances = patches.map(p => {
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(Float32Array.from(p.positions, x => x / 10000), 3));
    geo.setIndex(p.indices);
    const id = mesh.addInstance(mesh.addGeometry(geo));
    mesh.setColorAt(id, new T.Color(p.origin ? 0xffac45 : 0x34e6c6));
    return { id, owner: p.bone };
  });
  scene.sceneEl.object3D.add(mesh);
  const matrix = new T.Matrix4(), old = new T.Matrix4();
  return {
    update() {
      mat.clippingPlanes = scene.clipPlanes;
      mesh.visible = !scene.splitState && !scene.surface?.visible;
      for (const { id, owner } of instances) {
        scene.getStructureWorldMatrix(owner, matrix);
        mesh.getMatrixAt(id, old);
        if (!old.equals(matrix)) mesh.setMatrixAt(id, matrix);
      }
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      mat.dispose();
    },
  };
}

export function installOverlay(scene) {
  let active;
  function clear() {
    if (!active) return;
    active.visual?.dispose();
    if (scene.state.compareIds === active.ids) {
      scene.state.compareIds = active.previous;
      scene.applyVisibilityAndHighlights();
    }
    active = null;
  }
  scene.studyOverlay = {
    get mode() { return active?.mode; },
    clear,
    toggle(part, study, mode) {
      if (scene.state.selectedId !== part.id || scene.state.examMode || !study) return;
      const closing = active?.mode === mode;
      clear();
      if (!closing) {
        const ids = new Set([part.id]);
        let visual;
        if (mode === "attachments" && study.attachments?.length) {
          for (const p of study.attachments) ids.add(p.bone);
          visual = attachmentBatch(scene, study.attachments);
        } else return;
        active = { part, mode, ids, visual, previous: scene.state.compareIds };
        scene.state.compareIds = ids;
        scene.applyVisibilityAndHighlights();
        visual?.update();
      }
      scene.callbacks.onSelect(part.id);
    },
    update() {
      if (!active) return;
      const s = scene.state;
      if (s.examMode || active.ids !== s.compareIds || s.selectedId !== active.part.id) return clear();
      active.visual?.update();
    },
  };
}
