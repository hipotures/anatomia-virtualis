import { collectLocalExplodeSet } from "./dissection.js";
const flags = [
  "ghostOthers",
  "showFascia",
  "hideCutaneous",
  "clipFlip",
  "secondFlip",
  "box",
  "sectionView",
  "sectionFill",
  "peelingMode",
];
const choices = {
  mode: ["assembled", "spread", "radial", "local_explode", "drilldown"],
  spreadLayout: ["gallery", "carousel"],
  bodyPose: ["standing", "supine", "prone"],
  palette: ["realistic", "atlas", "system"],
  visualMode: ["normal", "ghost_skeleton", "xray"],
  clipAxis: ["off", "x", "y", "z"],
  secondAxis: ["off", "x", "y", "z"],
  environment: ["studio", "theatrum", "lab"],
};
const limits = {
  explodeFactor: [0, 1],
  maxDissectionLayer: [0, 6],
  clipPos: [0, 1],
  secondPos: [0, 1],
  sliceMm: [0, 1700],
  boxSize: [0.01, 1],
  localRadius: [0.01, 1],
};
const sets = ["hiddenIds", "lockedIds", "compareIds", "drilldownIds"];
const singles = ["selectedId", "isolatedId", "drilldownRootId"];
function check(ok, msg = "Invalid preparation") {
  if (!ok) throw new Error(msg);
}
function number(n, min, max) {
  check(Number.isFinite(n) && n >= min && n <= max);
  return n;
}
function vector(v, len, min = -100, max = 100) {
  check(Array.isArray(v) && v.length === len);
  return v.map((n) => number(n, min, max));
}

export function capture(scene, manifest, notes) {
  const s = scene.state,
    o = scene.orbit;
  const name = (id) => (id == null ? null : scene.structuresById.get(id).za_name);
  const state = {
    boxCenter: s.boxCenter ?? [0.5, 0.5, 0.5],
    carouselSystemId: s.carouselSystemId,
    localAnchor: name(s.localExplode?.anchorId),
  };
  for (const field of flags) state[field] = Boolean(s[field]);
  for (const field of Object.keys(choices)) state[field] = s[field] ?? choices[field][0];
  if (scene.splitState || state.clipAxis === "split")
    throw new Error("Rejoin the body before saving a preparation");
  if (!choices.clipAxis.includes(state.clipAxis))
    throw new Error("Switch to an anatomical plane before saving");
  for (const [field, [min]] of Object.entries(limits)) state[field] = s[field] ?? min;
  for (const field of sets) state[field] = s[field] ? [...s[field]].map(name) : null;
  for (const field of singles) state[field] = name(s[field]);
  return {
    version: 1,
    dataset: manifest.provenance.dataset_name,
    revision: manifest.provenance.dataset_revision,
    source: manifest.provenance.source_sha256,
    notes,
    state,
    systems: [...s.systemVisible],
    camera: { target: o.goalTarget.toArray(), yaw: o.goalYaw, pitch: o.goalPitch, distance: o.goalDistance },
    detached: [...scene.detachedTransforms].map(([id, e]) => ({
      name: name(id),
      matrix: scene._entryToBodyMatrix(e).toArray(),
    })),
  };
}

export function decodePreparation(doc, scene, manifest) {
  check(
    doc?.version === 1 && doc.dataset === manifest.provenance.dataset_name,
    "Incompatible dataset or version",
  );
  const names = new Map(manifest.structures.map((s) => [s.za_name, s.id]));
  const missing = new Set();
  const id = (name) => {
    if (name === null) return null;
    check(typeof name === "string");
    if (!names.has(name)) missing.add(name);
    return names.get(name);
  };
  const s = doc.state,
    state = {};
  check(s && typeof doc.notes === "string" && doc.notes.length <= 8192);
  for (const field of flags) {
    if (field === "hideCutaneous" && s[field] === undefined) {
      state[field] = false;
      continue;
    }
    check(typeof s[field] === "boolean");
    state[field] = s[field];
  }
  for (const [field, values] of Object.entries(choices)) {
    check(values.includes(s[field]));
    state[field] = s[field];
  }
  for (const [field, [min, max]] of Object.entries(limits)) state[field] = number(s[field], min, max);
  state.boxCenter = vector(s.boxCenter, 3, 0, 1);
  check(Array.isArray(doc.systems));
  state.systemVisible = new Map(doc.systems);
  check(
    state.systemVisible.size === scene.systemOrder.length &&
      scene.systemOrder.every((k) => typeof state.systemVisible.get(k) === "boolean"),
  );
  check(!s.carouselSystemId || scene.systemOrder.includes(s.carouselSystemId));
  state.carouselSystemId = s.carouselSystemId;
  for (const field of sets) {
    if (s[field] === null && ["compareIds", "drilldownIds"].includes(field)) {
      state[field] = null;
      continue;
    }
    check(Array.isArray(s[field]) && !s[field].includes(null));
    state[field] = new Set(s[field].map(id));
  }
  for (const field of singles) state[field] = id(s[field]);
  const anchor = id(s.localAnchor);
  const c = doc.camera;
  const camera = {
    target: vector(c.target, 3),
    yaw: number(c.yaw, -1e5, 1e5),
    pitch: number(c.pitch, -1.58, 1.58),
    distance: number(c.distance, 0.01, 100),
  };
  const detached = new Map();
  check(Array.isArray(doc.detached) && doc.detached.length <= names.size);
  for (const part of doc.detached) {
    const e = vector(part.matrix, 16);
    const matrix = new scene.THREE.Matrix4().fromArray(e);
    check(e[3] === 0 && e[7] === 0 && e[11] === 0 && e[15] === 1 && matrix.determinant() > 1e-8);
    const v = new scene.THREE.Vector3(),
      q = new scene.THREE.Quaternion(),
      k = v.clone();
    matrix.decompose(v, q, k);
    check(k.x > 0.001 && k.x < 50 && Math.abs(k.x - k.y) + Math.abs(k.y - k.z) < 0.001);
    check(new scene.THREE.Matrix4().compose(v, q, k).elements.every((n, i) => Math.abs(n - e[i]) < 0.001));
    const key = id(part.name);
    check(key !== null);
    detached.set(key, { matrix, space: "body" });
  }
  check(!missing.size, "Unknown structures (" + missing.size + ") · " + [...missing].slice(0, 6).join(", "));
  state.localExplode =
    anchor == null
      ? null
      : { anchorId: anchor, ...collectLocalExplodeSet(anchor, scene.structuresById, state.localRadius) };
  return {
    state,
    detached,
    camera,
    notes: doc.notes,
    changed:
      doc.source !== manifest.provenance.source_sha256 ||
      doc.revision !== manifest.provenance.dataset_revision,
  };
}

export function installPreparations(scene, manifest, restore) {
  const dataset = manifest.provenance.dataset_name;
  const storageKey = "av.preparations.v1" + (dataset === "HRA United Female" ? ".female" :
    dataset === "Female reconstruction" ? ".fitted" : "");
  const el = (id) => document.getElementById("prep-" + id);
  const notes = document.getElementById("notes");
  const read = () => new Map(JSON.parse(localStorage.getItem(storageKey) || "[]"));
  const populate = () => {
    el("list").replaceChildren(...[...read().keys()].map((n) => new Option(n, n)));
  };
  const act = (id, fn, event = "click") =>
    el(id).addEventListener(event, async () => {
      try {
        if (!scene.state.examMode) await fn();
      } catch (err) {
        el("status").textContent = err.message;
      }
    });
  const load = (doc) => {
    const data = decodePreparation(doc, scene, manifest);
    restore(data);
    notes.value = data.notes;
    el("status").textContent = data.changed ? "Revision changed · matched by source name" : "Loaded";
  };
  act("save", () => {
    const name = el("name").value.trim();
    check(name, "Enter a name");
    const saved = read();
    if (saved.has(name) && !confirm("Replace " + name + "?")) return;
    saved.set(name, capture(scene, manifest, notes.value));
    localStorage.setItem(storageKey, JSON.stringify([...saved]));
    populate();
    el("list").value = name;
    el("status").textContent = "Saved locally";
  });
  act("load", () => {
    const name = el("list").value;
    load(read().get(name));
    el("name").value = name;
  });
  act("export", () => {
    const link = document.createElement("a");
    link.download = (el("name").value.trim() || "preparation") + ".json";
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(capture(scene, manifest, notes.value), null, 2)], {
        type: "application/json",
      }),
    );
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  act("import", () => el("file").click());
  act(
    "file",
    async () => {
      const file = el("file").files[0];
      el("file").value = "";
      check(file && file.size <= 4000000, "File limit 4 MB");
      load(JSON.parse(await file.text()));
    },
    "change",
  );
  try {
    populate();
  } catch {
    el("status").textContent = "Local storage unavailable";
  }
}
