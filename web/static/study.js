import { installOverlay } from "./study-overlay.js";
import { installPreparations } from "./preparations.js";
import { installReference } from "./reference.js";
import { installSections } from "./sections.js";

const el = (id) => document.getElementById(id);
const value = (id, min, max) => Math.min(max, Math.max(min, Number(el(id).value) || 0));

function installViews(scene) {
  const T = scene.THREE,
    canvas = el("view-cube"),
    ctx = canvas.getContext("2d");
  const views = {
    Front: [0, 0],
    Back: [Math.PI, 0],
    Left: [Math.PI / 2, 0],
    Right: [-Math.PI / 2, 0],
    Top: [0, Math.PI / 2 - 0.001],
    Bottom: [0, -Math.PI / 2 + 0.001],
  };
  function face(name) {
    if (name === "Fit") {
      scene.focusRegion(null);
      return;
    }
    [scene.orbit.goalYaw, scene.orbit.goalPitch] = views[name];
  }
  for (const btn of document.querySelectorAll("[data-view]")) btn.onclick = () => face(btn.dataset.view);
  let faces = [],
    previous = "";
  canvas.onclick = (e) => {
    const rect = canvas.getBoundingClientRect();
    for (const [path, name] of faces)
      if (
        ctx.isPointInPath(
          path,
          ((e.clientX - rect.left) * 120) / rect.width,
          ((e.clientY - rect.top) * 120) / rect.height,
        )
      )
        return face(name);
  };
  const labels = new Map();
  const projected = [];
  scene.updateStudyView = () => {
    scene.studyOverlay.update();
    if (scene.sceneEl.renderer.xr.isPresenting) return;
    projected.length = 0;
    for (const [sys, rec] of scene.systems) {
      const offset = scene._liveSpreadOffsets.get(sys);
      if (
        scene.state.mode !== "spread" ||
        scene.state.explodeFactor < 0.7 ||
        !offset ||
        !(rec.batchedMesh?.visible || rec.fastMesh?.visible)
      ) {
        if (labels.has(sys)) labels.get(sys).hidden = true;
        continue;
      }
      if (!labels.has(sys)) {
        const node = document.createElement("span");
        node.className = "av-spread-tag";
        el("ui-layer").append(node);
        labels.set(sys, node);
        node.textContent = (rec.def.name_en || sys).replace("Cardiovascular", "Cardio\u00advascular");
        node.style.borderColor = rec.def.default_color;
      }
      const node = labels.get(sys);
      const p = new T.Vector3(offset[0], 1.78 + offset[1], offset[2])
        .applyMatrix4((scene.pivotGroup || scene.rootGroup).matrixWorld)
        .project(scene.sceneEl.camera);
      node.hidden = Math.abs(p.z) > 1 || Math.abs(p.x) > 1;
      if (!node.hidden) projected.push({ node, x: (p.x + 1) * innerWidth / 2, y: (1 - p.y) * innerHeight / 2 });
    }
    // Fit each label between its projected neighbours, including across the carousel seam.
    projected.sort((a, b) => a.x - b.x);
    for (const [i, { node, x, y }] of projected.entries()) {
      const left = i ? x - projected[i - 1].x : 2 * x;
      const right = i + 1 < projected.length ? projected[i + 1].x - x : 2 * (innerWidth - x);
      const width = Math.floor(Math.min(left, right) - 6);
      node.hidden = width < 54;
      node.style.maxWidth = Math.max(0, width) + "px";
      node.style.left = x + "px";
      node.style.top = y + "px";
    }
    const key = [scene.orbit.yaw.toFixed(3), scene.orbit.pitch.toFixed(3)].join();
    if (key === previous) return;
    previous = key;
    const q = scene.sceneEl.camera.getWorldQuaternion(new T.Quaternion()).invert();
    faces = [];
    ctx.clearRect(0, 0, 120, 120);
    for (const [name, [yaw, pitch]] of Object.entries(views)) {
      const rot = new T.Quaternion().setFromEuler(new T.Euler(-pitch, yaw, 0, "YXZ")).premultiply(q);
      const n = new T.Vector3(0, 0, 1).applyQuaternion(rot);
      if (n.z < 0.01) continue;
      const path = new Path2D();
      for (const [x, y] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        const p = new T.Vector3(x, y, 1).applyQuaternion(rot);
        path.lineTo(60 + p.x * 32, 60 - p.y * 32);
      }
      path.closePath();
      ctx.fillStyle = n.z > 0.75 ? "#135162" : "#162837";
      ctx.fill(path);
      ctx.strokeStyle = "#66ced6";
      ctx.lineWidth = 2;
      ctx.stroke(path);
      faces.push([path, name]);
      if (n.z > 0.42) {
        ctx.fillStyle = "white";
        ctx.font = "bold 18px monospace";
        ctx.textAlign = "center";
        ctx.fillText(name[0], 60 + n.x * 32, 66 - n.y * 32);
      }
    }
  };
}

export function installStudy(scene, manifest, ui, restore) {
  const T = scene.THREE;
  installViews(scene);
  installOverlay(scene);
  installReference(scene, manifest);
  installSections(scene);
  installPreparations(scene, manifest, restore);
  const fields = [
    "plane2",
    "plane2-pos",
    "plane2-flip",
    "slab",
    "crop",
    "crop-x",
    "crop-y",
    "crop-z",
    "crop-size",
    "slice",
    "fill",
  ];
  for (const field of fields)
    el(field).oninput = () => {
      const s = scene.state;
      Object.assign(s, {
        secondAxis: el("plane2").value,
        secondPos: value("plane2-pos", 0, 100) / 100,
        secondFlip: el("plane2-flip").checked,
        sliceMm: value("slab", 0, 1700),
        box: el("crop").checked,
        boxCenter: ["x", "y", "z"].map((k) => value("crop-" + k, 0, 100) / 100),
        boxSize: value("crop-size", 1, 100) / 100,
        sectionView: el("slice").checked,
        sectionFill: el("fill").checked,
      });
      if (s.clipAxis === "off" && (s.box || s.sliceMm || s.sectionView || s.secondAxis !== "off"))
        document.querySelector('[data-clip="y"]').click();
      else scene.setClipping(s.clipAxis, s.clipPos, s.clipFlip);
    };
  scene.syncStudy = () => {
    const s = scene.state;
    const values = [
      s.secondAxis ?? "off",
      (s.secondPos ?? 0.5) * 100,
      !!s.secondFlip,
      s.sliceMm ?? 0,
      !!s.box,
      ...(s.boxCenter ?? [0.5, 0.5, 0.5]).map((v) => v * 100),
      (s.boxSize ?? 0.5) * 100,
      !!s.sectionView,
      s.sectionFill ?? true,
    ];
    fields.forEach((f, i) => {
      const input = el(f);
      input[input.type === "checkbox" ? "checked" : "value"] = values[i];
    });
    el("radius").value = (s.localRadius ?? 0.24) * 100;
    ui.syncClip(s);
    ui.setPaletteState(s.palette);
    ui.setEnvironmentState(s.environment);
    ui.setDissectionReadout(s.mode, s.explodeFactor);
  };
  el("radius").oninput = () => {
    scene.state.localRadius = value("radius", 1, 100) / 100;
    if (scene.state.mode === "local_explode")
      scene.startLocalExplode(scene.state.localExplode?.anchorId, scene.state.explodeFactor);
  };
  scene.refreshHidden = () => {
    const box = el("hidden-parts");
    box.replaceChildren(
      ...[...scene.state.hiddenIds].map((id) => new Option(ui.formatName(scene.structuresById.get(id)), id)),
    );
    el("reveal").disabled = !box.options.length;
  };
  scene.refreshHidden();
  el("reveal").onclick = () => {
    const id = Number(el("hidden-parts").value);
    if (!scene.state.hiddenIds.delete(id)) return;
    scene.history.push({
      type: "hide",
      label: "Restore",
      before: { structureId: id, hidden: true },
      after: { structureId: id, hidden: false },
    });
    scene.applyVisibilityAndHighlights();
    scene.callbacks.onHistoryChange(scene.history.summary());
  };
  let line = null,
    points = [],
    version = -1;
  scene.showMeasurement = visible => { if (line) line.visible = visible; };
  scene.clearMeasure = () => {
    if (line) {
      line.removeFromParent();
      line.geometry.dispose();
      line.material.dispose();
      line = null;
    }
    points = [];
    el("measurement").textContent = "";
  };
  el("measure").onchange = scene.clearMeasure;
  scene.studyPick = (hit) => {
    const limit = Number(el("measure").value);
    if (!limit || !hit) return false;
    if (points.length >= limit || scene.picker.version !== version) scene.clearMeasure();
    version = scene.picker.version;
    const container = scene.pivotGroup || scene.rootGroup;
    points.push(container.worldToLocal(hit.point.clone()));
    if (line) {
      line.geometry.dispose();
      line.geometry = new T.BufferGeometry().setFromPoints(points);
    } else {
      line = new T.Line(
        new T.BufferGeometry().setFromPoints(points),
        new T.LineBasicMaterial({ color: 0x50ebdc, depthTest: false }),
      );
      line.renderOrder = 100;
      container.add(line);
    }
    let text = points.length + " / " + limit;
    if (points.length === limit) {
      const [a, b, c] = points;
      text = c
        ? ((a.clone().sub(b).angleTo(c.clone().sub(b)) * 180) / Math.PI).toFixed(1) + "°"
        : (a.distanceTo(b) * 1000).toFixed(1) + " mm";
    }
    el("measurement").textContent = text;
    return true;
  };
}
