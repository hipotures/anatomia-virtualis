// One temporary batch follows the selected structure's attachment sites.
// Colour is deliberately visible through the muscle in this study view.
function studyBatch(scene, patches) {
  const T = scene.THREE;
  const mat = new T.MeshBasicMaterial({
    side: T.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
    opacity: .84, toneMapped: false, forceSinglePass: true,
  });
  const mesh = new T.BatchedMesh(patches.length,
    patches.reduce((n, p) => n + p.positions.length / 3, 0),
    patches.reduce((n, p) => n + p.indices.length, 0), mat);
  mesh.name = "study-overlay";
  mesh.frustumCulled = mesh.perObjectFrustumCulled = false;
  mesh.renderOrder = 8;
  const instances = patches.map(p => {
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(p.nerve ? p.positions :
      Float32Array.from(p.positions, x => x / 10000), 3));
    geo.setIndex(p.nerve ? new T.BufferAttribute(p.indices, 1) : p.indices);
    const id = mesh.addInstance(mesh.addGeometry(geo));
    mesh.setColorAt(id, new T.Color(p.nerve ? 0xffdf53 : p.origin ? 0xffac45 : 0x34e6c6));
    return { id, owner: p.nerve ?? p.bone };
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

function nerveOverlay(scene, ids) {
  let batch, previous;
  return {
    update() {
      const rec = scene.systems.get("nervous");
      if (previous !== rec?.batchedMesh) {
        previous = rec?.batchedMesh;
        batch?.dispose();
        const patches = [];
        for (const id of ids) {
          const g = rec?.partGeometries.get(id);
          if (g) patches.push({ nerve: id, positions: g.attributes.position.array, indices: g.index.array });
        }
        batch = patches.length ? studyBatch(scene, patches) : null;
      }
      batch?.update();
    },
    dispose() { batch?.dispose(); },
  };
}

export function installOverlay(scene) {
  let active;
  let marker;
  const T = scene.THREE;
  function removeMarker() {
    if (!marker) return;
    marker.sprite.removeFromParent();
    marker.sprite.material.map.dispose();
    marker.sprite.material.dispose();
    marker = null;
  }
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
    get landmark() { return marker?.index ?? -1; },
    clear() { clear(); removeMarker(); },
    mark(part, study, index, lang) {
      removeMarker();
      const location = study?.landmarks?.[index];
      if (!location || scene.state.examMode || part.id !== scene.state.selectedId) return;
      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 256;
      const ctx = canvas.getContext("2d");
      const title = lang === "pl" && location.name_pl || location.name_en;
      ctx.font = "600 48px sans-serif";
      ctx.textAlign = "center";
      const width = Math.min(1016, ctx.measureText(title).width + 54);
      ctx.fillStyle = "#07151bf5";
      ctx.fillRect(512 - width / 2, 4, width, 87);
      ctx.fillStyle = "#f4fcff";
      ctx.fillText(title, 512, 64, 970);
      ctx.fillStyle = "#48ecd9";
      ctx.fillRect(508, 91, 8, 118);
      ctx.beginPath();
      ctx.arc(512, 215, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#07151b";
      ctx.lineWidth = 6;
      ctx.stroke();
      const map = new T.CanvasTexture(canvas);
      map.colorSpace = T.SRGBColorSpace;
      const sprite = new T.Sprite(new T.SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false }));
      sprite.name = "study-landmark";
      sprite.center.set(.5, 1 - 215 / 256);
      sprite.renderOrder = 9;
      scene.sceneEl.object3D.add(sprite);
      marker = { sprite, id: part.id, index, point: location.point, matrix: new T.Matrix4(), eye: new T.Vector3() };
      this.update();
    },
    toggle(part, study, mode) {
      if (scene.state.selectedId !== part.id || scene.state.examMode || !study) return;
      const closing = active?.mode === mode;
      clear();
      if (!closing) {
        const ids = new Set([part.id]);
        let visual;
        if (mode === "attachments" && study.attachments?.length) {
          for (const p of study.attachments) ids.add(p.bone);
          visual = studyBatch(scene, study.attachments);
        } else if (mode === "nerves" && study.nerves?.length) {
          for (const id of study.nerves) ids.add(id);
          visual = nerveOverlay(scene, study.nerves);
        } else return;
        active = { part, mode, ids, visual, previous: scene.state.compareIds };
        scene.state.compareIds = ids;
        scene.applyVisibilityAndHighlights();
        visual?.update();
      }
      scene.callbacks.onSelect(part.id);
    },
    update() {
      const s = scene.state;
      if (marker && (s.examMode || s.selectedId !== marker.id)) removeMarker();
      if (marker) {
        const { sprite, id, point, matrix, eye } = marker;
        sprite.position.fromArray(point).applyMatrix4(scene.getStructureWorldMatrix(id, matrix));
        sprite.visible = !scene.splitState && !scene.surface?.visible &&
          !scene.clipPlanes.some(plane => plane.distanceToPoint(sprite.position) < 0);
        const cam = scene.sceneEl.camera;
        cam.getWorldPosition(eye);
        const xr = scene.sceneEl.renderer.xr.isPresenting;
        const width = eye.distanceTo(sprite.position) * (xr ? .37 : Math.min(.38, cam.aspect * .59));
        sprite.scale.set(width, width / 4, 1);
      }
      if (!active) return;
      if (s.examMode || active.ids !== s.compareIds || s.selectedId !== active.part.id) return clear();
      active.visual?.update();
    },
  };
}
