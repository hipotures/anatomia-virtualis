// Regression checks specific to the pinned Z-Anatomy archive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const base = process.env.AV_BAKED_DIR || "assets/baked";
const read = file => JSON.parse(readFileSync(base + "/" + file));
const manifest = read("manifest.json");
const parts = new Map(manifest.structures.map(x => [x.za_name, x]));
for (const [name, code] of [
  ["Mucosa of stomach", "2914"],
  ["Ulnopisiform ligament", "1799"],
  ["Anterior talofibular ligament.l", "1919"],
  ["(Intermediate lacunar node).r", "5330"],
  ["(Medial lacunar node).l", "5329"],
  ["Tendon sheath of extensor digiti minimi manus.r", "2579"],
  ["Nucleus of solitary tract.l", "6008"],
]) {
  const part = parts.get(name);
  assert.equal(part?.ta2_code, code, name);
  assert.ok(part.bbox_min.every((v, i) => v < part.bbox_max[i]));
}
assert.equal(parts.get("Ulnopisiform ligament").laterality, "right");
assert.equal(parts.get("Ulnopisiform ligament.l").laterality, "left");
assert.equal(parts.get("Mucosa of stomach").parent_id, parts.get("Stomach").id);
assert.ok(![...parts.keys()].some(k => /\.[ij]$/.test(k)));
console.log("Verified generated Z-Anatomy objects and TA2 matches");
const quad = manifest.study[parts.get("Vastus lateralis muscle.l").id];
const site = quad.attachments.find(p => p.source === "Vastus lateralis muscle.ol");
assert.equal(site.bone, parts.get("Femur.l").id);
assert.equal(site.origin, true);
assert.ok(site.indices.length && site.indices.every(i => i * 3 < site.positions.length));
assert.deepEqual(quad.nerves, [parts.get("Femoral nerve.l").id]);
assert.equal(quad.action, "Extension");
for (const part of parts.values()) {
  for (const id of manifest.study[part.id]?.nerves || []) {
    const linked = manifest.structures.find(x => x.id === id);
    assert.equal(linked.system_id, "nervous");
    assert.equal(linked.laterality, part.laterality);
  }
}
for (const side of ["l", "r"]) {
  const part = parts.get("Femur." + side);
  const mark = manifest.study[part.id].landmarks.find(l => l.name_en === "Greater trochanter");
  assert.ok(mark.point.every((p,i) => part.bbox_min[i] <= p && p <= part.bbox_max[i]));
}
assert.equal(quad.wikipedia, "https://en.wikipedia.org/wiki/Quadriceps_femoris_muscle");
assert.equal(manifest.texts, undefined);
assert.ok(manifest.study[parts.get("Liver").id].landmarks.length >= 40);
