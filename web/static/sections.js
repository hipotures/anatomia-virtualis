import { computeClippingPlane } from "./dissection.js";
import { TISSUE_TABLE, paletteModeIndex } from "./materials.js";

export function sectionPlanes(scene) {
  const { THREE: T, state: s, clipPlane } = scene;
  const host = scene.pivotGroup || scene.rootGroup;
  const planes = [clipPlane];
  if (s.clipAxis === "freehand") return planes;
  const add = (axis, t, flip) => {
    const cfg = computeClippingPlane(axis, t, flip);
    planes.push(new T.Plane(new T.Vector3(...cfg.normal), cfg.constant).applyMatrix4(host.matrixWorld));
  };
  if (s.sliceMm > 0) {
    const opposite = clipPlane.clone().negate();
    opposite.constant += (s.sliceMm * scene.getWorldScale()) / 1000;
    planes.push(opposite);
  }
  if (s.secondAxis && s.secondAxis !== "off") add(s.secondAxis, s.secondPos ?? 0.5, s.secondFlip);
  if (s.box) {
    for (const [i, axis] of ["x", "y", "z"].entries()) {
      const t = s.boxCenter?.[i] ?? 0.5;
      const span = (s.boxSize ?? 0.25) / 2;
      add(axis, t - span, axis !== "x");
      add(axis, t + span, axis === "x");
    }
  }
  return planes;
}

// A transparent, depth-tested cut surface and a matching 2D canvas share the same pixels.
export function installSections(scene) {
  const T = scene.THREE,
    canvas = document.getElementById("slice-map");
  const ctx = canvas.getContext("2d");
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  const material = new T.MeshBasicMaterial({
    map: tex,
    side: T.DoubleSide,
    alphaTest: 0.1,
    toneMapped: false,
  });
  const cap = new T.Mesh(new T.PlaneGeometry(1, 1), material);
  scene.sceneEl.object3D.add(cap);
  cap.visible = false;
  const worker = new Worker("/static/section-worker.js", { type: "module" });
  let generation = 0,
    timer,
    pending = false,
    queued = false,
    extent;
  const label = document.getElementById("slice-status");
  scene.invalidateSection = () => {
    generation++;
    cap.visible = false;
    canvas.hidden = true;
    clearTimeout(timer);
    const active = scene.clipPlanes.length && scene.state.sectionView && !scene.state.examMode;
    label.textContent = active ? "…" : "";
    if (active) timer = setTimeout(build, 180);
  };
  function build() {
    if (pending) {
      queued = true;
      return;
    }
    pending = true;
    const plane = scene.clipPlane;
    const quat = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), plane.normal);
    const origin = plane.coplanarPoint(new T.Vector3());
    const inv = new T.Matrix4().compose(origin, quat, new T.Vector3(1, 1, 1)).invert();
    const parts = [],
      transfer = [];
    for (const rec of scene.systems.values()) {
      if (!rec.batchedMesh || !(rec.systemShown ?? rec.batchedMesh.visible)) continue;
      for (const [index, id] of rec.partsByBatchIndex) {
        if (!rec.batchedMesh.getVisibleAt(index)) continue;
        const geo = rec.partGeometries.get(id);
        const matrix = inv.clone().multiply(scene.getStructureWorldMatrix(id));
        const bounds = geo.boundingBox.clone().applyMatrix4(matrix);
        if (bounds.min.z > 0 || bounds.max.z < 0) continue;
        const tissue = scene.structuresById.get(id).primary_tissue;
        const color = TISSUE_TABLE[tissue]?.[paletteModeIndex(scene.state.palette)];
        const positions = geo.attributes.position.array.slice(),
          indices = geo.index.array.slice();
        parts.push({
          positions,
          indices,
          matrix: matrix.toArray(),
          color: scene.state.palette === "system" || !tissue ? rec.def.default_color : color,
        });
        transfer.push(positions.buffer, indices.buffer);
      }
    }
    extent = { origin, quat, inv };
    worker.postMessage({ id: generation, parts }, transfer);
  }
  worker.onmessage = ({ data }) => {
    pending = false;
    if (queued) {
      queued = false;
      scene.invalidateSection();
      return;
    }
    if (data.id !== generation) return;
    const { origin, quat, inv } = extent;
    const bounds = new T.Box2();
    let open = 0;
    for (const part of data.result)
      for (const l of part.lines) {
        if (!l.closed) open++;
        for (const p of l.path) bounds.expandByPoint(new T.Vector2(...p));
      }
    if (bounds.isEmpty()) {
      label.textContent = "No intersection";
      return;
    }
    const size = bounds.getSize(new T.Vector2()),
      center = bounds.getCenter(new T.Vector2());
    const span = Math.max(size.x, size.y, 0.001) * 1.04,
      scale = canvas.width / span;
    ctx.resetTransform();
    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale(scale, -scale);
    ctx.translate(-center.x, -center.y);
    // Clip the preview to the same secondary half-spaces as the 3D view.
    for (const p of scene.clipPlanes.slice(1)) {
      const plane = p.clone().applyMatrix4(inv),
        n = plane.normal;
      const length = Math.hypot(n.x, n.y);
      if (length < 1e-8) {
        if (plane.constant < 0) {
          label.textContent = "Outside cut";
          ctx.restore();
          return;
        }
        continue;
      }
      ctx.beginPath();
      for (const [u, v] of [
        [0, -100],
        [100, -100],
        [100, 100],
        [0, 100],
      ]) {
        const d = u - plane.constant / length;
        ctx.lineTo((d * n.x - v * n.y) / length, (d * n.y + v * n.x) / length);
      }
      ctx.closePath();
      ctx.clip();
    }
    for (const { color, lines } of data.result) {
      ctx.beginPath();
      for (const line of lines.filter((l) => l.closed)) {
        line.path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
      }
      if (scene.state.sectionFill) {
        ctx.fillStyle = color;
        ctx.fill("evenodd");
      }
      ctx.strokeStyle = scene.state.sectionFill ? "#e4edf5" : color;
      ctx.lineWidth = 1.6 / scale;
      ctx.stroke();
      ctx.strokeStyle = "#ffbd60";
      for (const line of lines.filter((l) => !l.closed)) {
        ctx.beginPath();
        line.path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
      }
    }
    ctx.restore();
    tex.needsUpdate = true;
    cap.quaternion.copy(quat);
    cap.position.set(center.x, center.y, 0).applyQuaternion(quat).add(origin);
    cap.scale.set(span, span, 1);
    canvas.hidden = false;
    cap.visible = true;
    label.textContent = data.result.length + " parts · " + open + " open paths (amber)";
  };
}
