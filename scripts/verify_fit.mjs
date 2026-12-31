// Pinned HRA and registered supplements. See docs/female-reconstruction.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const base = process.env.AV_FITTED_DIR || "assets/fitted";
const read = file => JSON.parse(readFileSync(base + "/" + file));
const m = read("manifest.json"), b = read("build_report.json");
assert.equal(m.provenance.dataset_name, "Female reconstruction");
const byName = new Map(m.structures.map(s => [s.za_name, s]));
assert.equal(m.structures.length, byName.size);
for (const side of ["L", "R"]) {
  const fat = m.structures.find(s=>s.za_name === "VH_F_fat_" + side);
  const lobes = m.structures.find(s=>s.za_name === "VH_F_mammary_lobes_" + side);
  assert.equal(fat?.primary_tissue, 23);
  assert.equal(fat.dissection_layer, 6);
  assert.equal(fat.laterality, lobes.laterality);
  assert.equal(fat.region_id, "thorax");
  assert.equal(fat.system_id, lobes.system_id);
  assert.ok(fat.bbox_min[2] < lobes.bbox_min[2] && fat.bbox_max[2] > lobes.bbox_max[2]);
}
assert.equal(m.structures.length + b.omitted.length + b.excluded.length + Object.keys(b.surface_inputs).length, b.input_objects);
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
if (m.provenance.dataset_revision.includes("+za.")) {
  assert.ok(b.excluded.length >= 25);
  for (const x of b.excluded) assert.ok(!byName.has(x.za_name));
  for (const name of ["Femur.l","Tibia.r","Sacrum","Vertebra T1","Body of sternum"]) {
    assert.ok(!byName.has(name),name);
  }
  for (const name of ["Frontal bone","Clavicle.l","Third rib.r","Scapula.l","Humerus.r","Calcaneus.l"]) {
    assert.equal(byName.get(name)?.attribution_id,"z-anatomy-bodyparts3d",name);
  }
  for (const [name,system] of [["Radial artery.l","vascular"],["Median nerve.l","nervous"],
    ["Acromial part of deltoid muscle.l","muscular"]]) {
    assert.equal(byName.get(name)?.system_id,system,name);
  }
  const shoulder = m.study[byName.get("Acromial part of deltoid muscle.l").id];
  assert.ok(shoulder.attachments.length && shoulder.nerves.length);
  assert.ok(shoulder.attachments.every(a=>m.structures[a.bone].system_id==="skeletal"));
  assert.ok(!m.structures.some(s=>/penis|testicular|scrotal|prostate|genital branch/i.test(s.za_name)));
  const nativeCodes = new Set(m.structures.filter(s=>/^VH/.test(s.za_name)).map(s=>s.ta2_code).filter(Boolean));
  assert.ok(!m.structures.some(s=>!/^VH/.test(s.za_name)&&nativeCodes.has(s.ta2_code)));
  const audit = b.registration;
  for (const [side, suffix] of [["left","L"],["right","R"]]) {
    for (const part of ["VastusMedialis", "VastusLateralis"]) {
      const pair = `VHF:${side}-${part} / VH_F_tendon_of_quadriceps_femoris_${suffix}`;
      assert.ok(Number.isInteger(audit.unsupported_transition_gap_um[pair]), pair);
    }
  }
  const outside = Object.values(audit.outside_samples).reduce((a,b)=>a+b,0);
  assert.ok(audit.envelope_samples > 200000);
  assert.ok(outside / audit.envelope_samples < 0.015, "Envelope fit regressed");
  for (const [side, suffix] of [["left","l"],["right","r"]]) {
    const calf = "VHF:" + side + "-GastrocnemiusMedial";
    assert.ok((audit.outside_samples[calf] ?? 0) <= 35);
    assert.ok(!(audit.bone_crossings[calf] ?? []).some(n=>/tibia|meniscus/.test(n)));
    assert.ok((audit.outside_samples["Proper palmar digital arteries." + suffix] ?? 0) <= 185);
    assert.ok((audit.outside_samples["Palmar digital veins." + suffix] ?? 0) <= 115);
  }
  assert.ok(Object.keys(audit.pair_height_delta_um).length > 700);
  assert.ok(audit.pair_height_delta_um.AdductorBrevis != null);
  assert.ok(audit.reversed_pairs.every(name=>name === "Vagus nerve (X)"));
  assert.equal(Object.keys(audit.joint_vertex_gap_um).length,9);
  for (const [pair, um] of Object.entries(audit.joint_vertex_gap_um)) {
    assert.ok(um < 5000, pair);
  }
  for (const side of [".l", ".r"]) {
    for (const name of ["Femoral artery", "Deep femoral artery", "Femoral vein", "Great saphenous vein"]) {
      assert.ok(byName.has(name + side));
      assert.equal(audit.bone_crossings[name + side], undefined, name + side);
    }
  }
  const crossings = Object.entries(audit.bone_crossings);
  assert.ok(crossings.length > 0);
  const surfaces = new Set(crossings.flatMap(([, bones]) => bones));
  for (const prefix of ["VH_F_meniscus_", "VH_F_intervertebral_disk_"]) {
    assert.ok([...surfaces].some(n => n.startsWith(prefix)), "Missing reference surface " + prefix);
  }
  for (const [name, bones] of crossings) {
    assert.ok(byName.has(name));
    for (const bone of bones) {
      const joint = /^VH_F_(meniscus|intervertebral_disk)_/.test(bone);
      assert.equal(byName.get(bone)?.system_id, joint ? "connective" : "skeletal", bone);
    }
  }
  console.log("Review outside samples",outside,"of",audit.envelope_samples,"and skeletal crossings on",crossings.length,"structures");
}
