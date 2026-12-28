import { validClip } from "./narration.js";

export const PRESENTATION_MODES = ["text-only", "text-voice", "voice-only"];
const actions = ["accent", "trace", "lift", "pin", "brush", "split", "ghost", "study", "spread", "explode", "close"];
const string = value => typeof value === "string" && value.trim().length > 0;
const unique = list => Array.isArray(list) && list.length > 0 && new Set(list).size === list.length;
const validId = id => string(id) && /^[a-z][a-z0-9-]*$/.test(id);

function check(ok, field) {
  if (!ok) throw new Error("Invalid scenario field: " + field);
}

function checkPhases(p) {
  for (const key of ["transitionSec", "settleSec", "minHoldSec", "watchdogSec", "outroSec"]) {
    check(Number.isFinite(p[key]) && p[key] > 0 && p[key] <= 120, key);
  }
  check(Number.isInteger(p.settleFrames) && p.settleFrames >= 2 && p.settleFrames <= 120, "settleFrames");
  check(p.minHoldSec >= 0.5 && p.watchdogSec >= p.minHoldSec, "hold");
  check(typeof p.capture === "boolean", "capture");
}

export function validatePack(pack, structures) {
  check(pack?.schemaVersion === 1 && validId(pack.pack) && Number.isInteger(pack.revision), "header");
  const names = new Map();
  for (const part of structures) {
    names.set(part.za_name, names.has(part.za_name) ? null : part.id);
  }
  const resolve = name => {
    check(string(name) && names.get(name) != null, "structure " + name);
    return names.get(name);
  };
  const targets = new Map(Object.entries(pack.targets).map(([name, value]) => [name, resolve(value)]));
  const groups = new Map(Object.entries(pack.groups).map(([name, items]) => {
    check(validId(name) && unique(items), name);
    return [name, items.map(resolve)];
  }));
  const views = new Map(Object.entries(pack.views));
  for (const [key, v] of views) {
    check(validId(key) && Array.isArray(v.center) && v.center.length === 3 && v.center.every(Number.isFinite), key);
    check(Array.isArray(v.size) && v.size.length === 2 && v.size.every(n => Number.isFinite(n) && n > 0), key);
    check([v.yawDeg, v.pitchDeg, v.arcDeg].every(Number.isFinite) && Math.abs(v.pitchDeg) < 90, key);
  }
  const scenes = new Map();
  for (const s of pack.scenes) {
    check(validId(s.id) && !scenes.has(s.id), "id " + s.id);
    check(views.has(s.view) && ["studio","theatrum","lab"].includes(s.room), s.id + ".view");
    check(actions.includes(s.action) && typeof s.dip === "boolean", s.id + ".action");
    if ("carousel" in s) check(s.action === "spread" && typeof s.carousel === "boolean", s.id + ".carousel");
    if ("turnDeg" in s) check(s.action === "explode" && Number.isFinite(s.turnDeg) &&
      Math.abs(s.turnDeg) <= 180, s.id + ".turnDeg");
    check(Array.isArray(s.groups) && s.groups.every(g => groups.has(g)), s.id + ".groups");
    if (s.action === "brush") check(groups.has("muscles") && groups.has("ribs"), "brush groups");
    if (s.action === "trace") check(unique(s.target), s.id + ".target");
    else if (["pin","lift","accent","close"].includes(s.action)) check(string(s.target), s.id + ".target");
    for (const key of [s.target ?? []].flat()) check(targets.has(key), "target " + key);
    for (const lang of ["en", "pl"]) {
      const c = s[lang], field = s.id + "." + lang;
      check(string(c?.title) && string(c.caption) && string(c.narration), field);
      const words = c.title.trim().split(/\s+/).length;
      check(words >= 2 && words <= 4 && !/[\r\n]/.test(c.title), field + ".title");
      if ("compactCaption" in c) check(string(c.compactCaption) && c.compactCaption.length <= 45 &&
        !/[\r\n]/.test(c.compactCaption), field + ".compactCaption");
      if ("speechOverride" in c) check(string(c.speechOverride), field + ".speechOverride");
      if ("audioClip" in c) check(validClip(c.audioClip), field + ".audioClip");
    }
    scenes.set(s.id, s);
  }
  const editions = {};
  for (const key of ["quick","full"]) {
    const { order, phases, phaseOverrides = {} } = pack.editions[key];
    check(unique(order) && order.every(id => scenes.has(id)), key);
    check(phaseOverrides && typeof phaseOverrides === "object" && !Array.isArray(phaseOverrides) &&
      Object.entries(phaseOverrides).every(([id, values]) => order.includes(id) && values &&
        typeof values === "object" && Object.keys(values).every(field => Object.hasOwn(phases, field))),
      key + ".phaseOverrides");
    editions[key] = order.map((id, i) => {
      const scene = scenes.get(id);
      const previous = scenes.get(order[i - 1]);
      const dip = scene.dip || previous?.room !== scene.room || previous?.action === "split";
      const timing = { ...phases, ...scene.phases, ...phaseOverrides[id] };
      checkPhases(timing);
      return { ...scene, dip, phases: timing, camera: views.get(scene.view) };
    });
  }
  if (pack.lesson) {
    const { order, checkpoints, transferDeg, tasks } = pack.lesson;
    check(pack.lesson.id === "find-the-arch" && transferDeg === 20 &&
      checkpoints?.join() === "wrist,peel,question", "lesson checkpoints");
    for (const id of [...checkpoints, "transfer"]) {
      const task = tasks?.[id];
      check(["pl","en"].every(lang => Array.isArray(task?.[lang]) &&
        task[lang].length === 3 && task[lang].every(string)), "task " + id);
      if (id !== "peel") check(task.target === (id === "wrist" ? "radial" : "arch") &&
        targets.has(task.target), "task target");
    }
    check(unique(order) && order.every(id => editions.full.some(s => s.id === id)) && unique(checkpoints) &&
      checkpoints.every(id => order.includes(id)), "lesson");
    editions.practice = order.map(id => {
      const scene = editions.full.find(s => s.id === id);
      return { ...scene, action: checkpoints.includes(id) ? "study" : scene.action,
        phases: { ...scene.phases, capture: false } };
    });
  }
  return { lesson: pack.lesson, pack: pack.pack, revision: pack.revision, editions, targets, groups };
}

export function visibleCaption(cue, mode) {
  if (mode === "voice-only") return null;
  return { title: cue.title, body: mode === "text-only" ? cue.caption : cue.compactCaption || "" };
}

function timestamp(ms) {
  return new Date(Math.round(ms)).toISOString().slice(11, 23);
}

export function webVtt(run) {
  return "WEBVTT\n\n" + run.shots.map(shot =>
    shot.id + "\n" + timestamp(shot.startMs) + " --> " + timestamp(shot.endMs) + "\n" +
    shot.subtitle.replace(/-->/g, "→").replace(/\s+/g, " ") + "\n\n").join("");
}
