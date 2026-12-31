// Coverage and geometry checks for the checksum-pinned United Female v1.10 set.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { surfaceTag } from "../web/static/cut-surface.js";
import { decodeShardGlb } from "../web/static/glb-meshopt.js";
const base = process.env.AV_FEMALE_DIR || "assets/female";
const read = file => JSON.parse(readFileSync(base + "/" + file));
const m = read("manifest.json"), b = read("build_report.json");
assert.equal(m.provenance.dataset_name, "HRA United Female");
assert.equal(m.provenance.dataset_revision, "united-female/v1.10");
assert.equal(b.input_objects, 956);
assert.equal(m.structures.length + b.omitted.length + Object.keys(b.surface_inputs).length, b.input_objects);
assert.equal(b.surface_inputs.VH_F_skin.surface_channel, 9);
assert.ok(m.surface.triangle_count > 0 && m.surface.triangle_count < 150000);
assert.ok(!m.structures.some(s=>s.za_name === "VH_F_skin"));
assert.equal(m.structures.length, new Set(m.structures.map(s=>s.za_name)).size);
const disputed = m.structures.filter(s => s.identity_conflict);
assert.equal(disputed.length, 3);
for (const [node, label, ontology_id, source_organ] of [
  ["left_marginal_branch", "Left marginal artery", "FMA:3902", "VH_F_Heart&lf;"],
  ["inferior_mesenteric_vein", "superior mesenteric artery", "UBERON:0001182", "3d-vh-f-blood-vasculature&lf;"],
  ["superior_rectal_vein", "superior rectal artery", "UBERON:0035040", "3d-vh-f-blood-vasculature&lf;"],
]) {
  const s = disputed.find(s => s.za_name === "VH_F_" + node);
  assert.deepEqual(s?.identity_conflict, {label, ontology_id, source_organ}, node);
  assert.equal(s.ta2_code, null);
  assert.equal(s.name_en, "Unverified · " + node.replaceAll("_", " "));
  assert.match(s.name_pl, /^Niezweryfikowane · /);
  assert.ok(b.orphans.some(o => o.za_name === s.za_name && o.reason.includes("withheld")));
}
assert.deepEqual(m.structures.filter(s => s.ta2_code === "4252").map(s => s.za_name),
  ["VH_F_superior_mesenteric_artery"]);
// Check every indexed corner after compression. Include both sides of
// the arch and pulmonary seams plus chamber walls and valves as controls.
const cardiacTissues = {
  ascending_aorta:11, aortic_arch:11, descending_aorta_a:11, descending_aorta_b:11,
  celiac_trunk:11, left_marginal_branch:11, posterior_left_ventricular_branch:11,
  coronary_sinus:12, inferior_mesenteric_vein:12, superior_rectal_vein:12,
  pulmonary_trunk:13, pulmonary_artery_L:13, pulmonary_artery_R:13,
  pulmonary_vein_R_inf:14, pulmonary_vein_L_sup:14,
  aortic_valve:20, pulmonary_valve:20, mitral_valve:20, tricuspid_valve:20,
  left_ventricle:20, right_ventricle:20, left_cardiac_atrium:20, right_cardiac_atrium:20,
};
for (const dir of [base, process.env.AV_FITTED_DIR].filter(Boolean)) {
  const atlas = dir === base ? m : JSON.parse(readFileSync(dir + "/manifest.json"));
  const { shards } = atlas.systems.find(s => s.id === "vascular");
  for (const lod of ["lod0", "lod1"]) {
    const bytes = readFileSync(dir + "/" + shards[lod].file);
    const { parts } = await decodeShardGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    for (const [node, tissue] of Object.entries(cardiacTissues)) {
      const name = "VH_F_" + node, context = dir + " " + lod + " " + name;
      assert.equal(atlas.structures.find(s => s.za_name === name)?.primary_tissue, tissue, context);
      const part = parts.find(p => p.zaName === name);
      assert.ok(part?.hasTissueAttribute && part.indices.length, context);
      assert.ok(part.indices.every(i => part.tissue[4 * i] === tissue), context);
      assert.equal(surfaceTag(name, tissue), 0, context);
    }
  }
}
assert.deepEqual([20,21,22].map(t => m.structures.filter(s =>
  s.primary_tissue === t && surfaceTag(s.za_name,t) > 0).length), [17,20,16]);
for (const [part,tissue,tag] of [
  ["dura_mater_left",4,0], ["dura_mater_right",4,0], ["optic_chiasm",18,0],
  ["optic_disc_L",24,0], ["intervertebral_disk_of_axis",8,0], ["meniscus_R",8,0],
  ["tendon_of_quadriceps_femoris_L",2,0], ["pulmonary_artery_L",13,0],
  ["pulmonary_vein_R_inf",14,0], ["jejenum",22,96], ["ucinate_process1",20,64],
  ["body_of_pancreas",20,64], ["dorsal_pancreatic_duct",20,0],
  ["duodenal_impression_of_liver",20,0], ["left_main_bronchus",21,0],
  ["right_lateral_bronchopulmonary_segmennt",21,64],
  ["epiploic_appendage_of_transverse_colon",23,0],
  ["transverse_colon",22,96], ["ileum",22,96], ["rectum",22,96],
]) {
  const s = m.structures.find(s=>s.za_name === "VH_F_" + part);
  assert.equal(s?.primary_tissue,tissue,part);
  assert.equal(surfaceTag(s.za_name,s.primary_tissue),tag,part);
}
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
assert.ok(m.structures.every(s => s.license_tag === "CC-BY-4.0" &&
  s.attribution_id === "hra-united-female-v1.10" && s.primary_tissue !== 0 &&
  s.pin_anchors.lod0.length && s.pin_anchors.lod1.length));
assert.ok(b.total_lod1_triangles > 0 && b.total_lod1_triangles < 800000);
for (const [part, code, side] of [
  ["left_ovary", "3470", "left"], ["right_ovary", "3470", "right"],
  ["body_of_uterus", "3502", "midline"], ["vagina", "3523", "midline"],
  ["mammary_lobes_R", "7101", "right"], ["ampulla_of_uterine_tube_L", "3491", "left"],
  ["left_optic_nerve", "6183", "left"], ["medial_rectus_extraocular_muscle_R", "2044", "right"],
  ["renal_papilla_L_a", "3381", "left"], ["renal_pyramid_R_b", "3379", "right"],
  ["pulmonary_vein_L_sup", "4119", "left"], ["pulmonary_vein_L_inf", "4125", "left"],
  ["pulmonary_vein_R_sup", "4108", "right"], ["pulmonary_vein_R_inf", "4115", "right"],
]) {
  const s = m.structures.find(s=>s.za_name === "VH_F_" + part);
  assert.equal(s?.ta2_code, code, part);
  assert.equal(s.laterality, side);
  if (part.startsWith("pulmonary_vein_")) {
    assert.ok(side === "left" ? s.bbox_min[0] > 0 : s.bbox_max[0] < 0);
    assert.ok(s.name_en.toLowerCase().startsWith(side + " "));
  }
}
assert.ok(b.laterality_mismatches.includes("VH_F_left_round_ligament_of_uterus"));
assert.ok(b.laterality_mismatches.includes("VH_F_right_round_ligament_of_uterus"));
const fallback = m.structures.filter(s => s.name_en.toLowerCase() === s.name_pl.toLowerCase());
assert.ok(fallback.every(s=>s.za_name.includes("_perichondular_surface_")));
assert.equal(m.structures.find(s=>s.za_name==="VH_F_omentum").name_pl, "Sieć");
assert.equal(m.structures.find(s=>s.za_name==="VH_F_omentum").ta2_code, null);
assert.equal(m.structures.find(s=>s.za_name==="VH_F_head_of_pancreas").name_pl, "Głowa trzustki");
assert.equal(m.structures.find(s=>s.za_name==="VH_F_renal_papilla_L_a").name_pl, "Brodawka nerkowa");
console.log("Verified HRA provenance, coverage, LOD budget and anatomy links");
