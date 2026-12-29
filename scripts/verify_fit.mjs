// Pinned HRA and registered supplements. See docs/female-reconstruction.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const base = process.env.AV_FITTED_DIR || "assets/fitted";
const read = file => JSON.parse(readFileSync(base + "/" + file));
const m = read("manifest.json"), b = read("build_report.json");
assert.equal(m.provenance.dataset_name, "Female reconstruction");
const byName = new Map(m.structures.map(s => [s.za_name, s]));
assert.equal(m.structures.length, byName.size);
assert.equal(m.structures.length + b.omitted.length + Object.keys(b.surface_inputs).length, b.input_objects);
const donor = m.structures.filter(s=>s.attribution_id === "denver-vhf-human-atlas");
assert.equal(donor.length, 74);
assert.equal(new Set(donor.map(s=>s.ta2_code)).size, 37);
for (const s of donor) {
  assert.ok(s.ta2_code && s.primary_tissue === 1 && s.system_id === "muscular",s.za_name);
  assert.equal(s.laterality,s.centroid[0] < 0 ? "right" : "left");
}
for (const side of ["L","R"]) {
  assert.equal(byName.get("VH_F_rectus_femoris_" + side).ta2_code,"2614");
  for (const bone of ["pubis","ischium"]) for (const type of ["compact","spongy"]) {
    const s = byName.get("VH_F_" + bone + "_" + type + "_bone_" + side);
    assert.equal(s.attribution_id, "hra-united-female-v1.5");
    assert.equal(s.system_id, "skeletal");
  }
}
assert.equal(b.omitted.filter(s=>s.startsWith("VHF:")).length,2);
assert.equal(b.total_lod1_triangles <= 800000, true);
assert.ok(m.structures.every(s=>s.pin_anchors.lod0.length && s.pin_anchors.lod1.length &&
  m.attributions.some(a=>a.id===s.attribution_id && a.license_tag===s.license_tag)));
console.log("Verified fitted reference layers and provenance",m.structures.length,b.total_lod1_triangles);
