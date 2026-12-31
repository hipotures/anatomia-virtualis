#!/usr/bin/env node
// Automated M7 verification script (Node.js >= 22, zero npm dependencies).
// Verifies:
//  1. ES module syntax checks across all M7 frontend modules
//  2. Tissue palette table (`materials.js`) & saved palette preference (`i18n.js`)
//  3. Full MeshoptDecoder WASM decode of ALL baked LOD0 & LOD1 shards:
//     - Zero post-quantization degenerate (zero-area) triangles across all 2,799 structures
//     - 100% uniform `tissue_id` across every triangle's 3 vertices (zero material seam bleed)
//     - Reference audit structures preserve expected tissues (Femur Bone+Cartilage,
//       Biceps Muscle+Tendon, Pectoralis Muscle+Tendon, Liver Organ+Ligament,
//       Superficial transverse metacarpal ligament -> Ligament, Radial artery vs veins)
//     - Exact surface `pin_anchors` distance to decoded triangles (`p50 / p95 / max <= 0.5 mm`)
//     - Unique curve faces, retained branches and closed reference sections
//     - Optional signed flow, tendon weights and on-demand exterior channel boundaries
//     - Total LOD1 triangle budget (`<= 800,000`) and shard byte footprint

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeShardGlb } from "../web/static/glb-meshopt.js";
import { contours } from "../web/static/section-worker.js";
import { sanitizePrefs } from "../web/static/i18n.js";
import { PALETTE_MODES, TISSUE_TABLE, cyclePaletteMode, paletteModeIndex } from "../web/static/materials.js";

const BAKED_DIR = process.env.AV_BAKED_DIR || "./assets/baked";

// 1. ES module syntax checks
for (const f of [
  "materials.js",
  "glb-meshopt.js",
  "shard-worker.js",
  "anatomy-scene.js",
  "i18n.js",
  "ui.js",
  "vr-panels.js",
  "app.js",
]) {
  execFileSync(process.execPath, ["--check", path.resolve("web/static", f)]);
}
console.log("[PASS] M7 ES module syntax checks");

// 2. Materials & preference contract checks
assert.equal(TISSUE_TABLE.length, 25);
assert.deepEqual(PALETTE_MODES, ["realistic", "atlas", "system"]);
assert.equal(paletteModeIndex("realistic"), 0);
assert.equal(paletteModeIndex("atlas"), 1);
assert.equal(paletteModeIndex("system"), 2);
assert.equal(cyclePaletteMode("realistic"), "atlas");
assert.equal(cyclePaletteMode("atlas"), "system");
assert.equal(cyclePaletteMode("system"), "realistic");
assert.equal(sanitizePrefs({ palette: "atlas" }).palette, "atlas");
assert.equal(sanitizePrefs({ palette: "invalid" }).palette, "realistic");
console.log("[PASS] M7 tissue palette table (25 classes) & prefs sanitization");

// Helper: exact point-to-triangle Euclidean distance in meters
function pointToTriDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

// 3. Full baked atlas verification (if baked manifest exists)
const manifestPath = path.join(BAKED_DIR, "manifest.json");
const reportPath = path.join(BAKED_DIR, "build_report.json");
if (!fs.existsSync(manifestPath)) {
  console.log(`[INFO] Skipping full shard audit (${manifestPath} not found)`);
  process.exit(0);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, "utf8")) : null;
assert.equal(manifest.schema_version, 2, "Expected manifest schema_version == 2");
const fitted = manifest.provenance.dataset_name === "Female reconstruction";
const byId = new Map(manifest.structures.map((s) => [s.id, s]));

if (manifest.surface) {
  const meta = manifest.surface;
  const bytes = fs.readFileSync(path.join(BAKED_DIR, meta.file));
  const decoded = await decodeShardGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(bytes.length, meta.byte_size);
  assert.equal(decoded.parts.length, 1);
  assert.equal(decoded.totalVertices, meta.vertex_count);
  assert.equal(decoded.totalIndices, 3 * meta.triangle_count);
  const { indices, tissue } = decoded.parts[0];
  const channels = new Set();
  for (let i = 0; i < indices.length; i += 3) {
    const channel = tissue[4 * indices[i]];
    assert.equal(tissue[4 * indices[i+1]], channel);
    assert.equal(tissue[4 * indices[i+2]], channel);
    channels.add(channel);
  }
  if (fitted) assert.deepEqual([...channels], [9]);
  else assert.ok(channels.has(0) && channels.has(1), "Exterior needs skin and clothing");
  for (const input of Object.values(report?.surface_inputs ?? {})) {
    if (input.surface_channel != null) assert.ok(channels.has(input.surface_channel));
  }
  console.log(`[PASS] Exterior: ${channels.size} channels, ${meta.triangle_count} triangles, ${bytes.length} bytes`);
}

const back = Array(4).fill(Infinity), renal = Array(4).fill(Infinity);

// Two posterior bands per side where the renal capsules previously
// protruded through the donor wall in the fitted atlas.
function sampleFlanks(part) {
  const target = /^VH_F_kidney_capsule_/.test(part.zaName) ? renal : back;
  if (target === back && !/^Latissimus dorsi muscle\./.test(part.zaName)) return;
  for (let k=0; k<part.positions.length; k+=3) {
    const x = part.positions[k] * 1000 + 8, y = part.positions[k+1] * 1000;
    if (Math.abs(Math.abs(x)-107) > 13 || y < 995 || y >= 1055) continue;
    const i = Math.floor((y-995)/30) + (x < 0 ? 0 : 2);
    target[i] = Math.min(target[i], part.positions[k+2]);
  }
}

// Compare the nearest front-facing triangles on the same 2 mm grid.
// Independent extrema miss narrow openings at the linea alba.
function sampleAbdomen(part, wall, omentum) {
  const target = part.zaName === "VH_F_omentum" ? omentum : wall;
  if (target === wall && !/^(Rectus abdominis|Linea alba|External abdominal oblique|Internal abdominal oblique|Transversus abdominis)/.test(part.zaName)) return;
  const { positions: p, indices } = part;
  for (let k=0; k<indices.length; k+=3) {
    const a=indices[k]*3, b=indices[k+1]*3, c=indices[k+2]*3;
    const ax=p[a]*1000, bx=p[b]*1000, cx=p[c]*1000;
    const ay=p[a+1]*1000, by=p[b+1]*1000, cy=p[c+1]*1000;
    const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
    if (det<=0) continue;
    const xmin=Math.max(-108, 2*Math.ceil(Math.min(ax,bx,cx)/2));
    const ymin=Math.max(870, 2*Math.ceil(Math.min(ay,by,cy)/2));
    for (let x=xmin; x<=Math.min(92,Math.max(ax,bx,cx)); x+=2) {
      for (let y=ymin; y<=Math.min(1020,Math.max(ay,by,cy)); y+=2) {
        const u=((x-ax)*(cy-ay)-(y-ay)*(cx-ax))/det;
        const v=((bx-ax)*(y-ay)-(by-ay)*(x-ax))/det;
        if (u<0 || v<0 || u+v>1) continue;
        const key=x*2000+y;
        const z=(1-u-v)*p[a+2]+u*p[b+2]+v*p[c+2];
        target.set(key, Math.max(target.get(key) ?? -Infinity, z));
      }
    }
  }
}

// The manifest doesn't carry the Blender object type. Test all donor curves
// when the extraction is available and the bilateral controls on every bake.
const donorPath = process.env.AV_RAW_META || "./assets/raw/raw_scene_meta.json";
const donorCurves = new Set(fs.existsSync(donorPath)
  ? JSON.parse(fs.readFileSync(donorPath, "utf8")).objects
    .filter((obj) => obj.object_type === "CURVE").map((obj) => obj.za_name)
  : []);

// [first horizontal plane in mm, exclusive end, disconnected source splines].
// The lower edge of the usable interval moves with the registration.
const controls = new Map([
  ["Genitofemoral nerve", [fitted ? 985 : 1016, 1070, 2]],
  ["Lateral femoral cutaneous nerve", [560, 1040, 3]],
  ["Anterior cutaneous branches of femoral nerve", [510, 800, 1]],
  ["Tibial nerve", [200, 395, 1]],
  ["Femoral artery", [fitted ? 560 : 566, 845, 1]],
  ["Great saphenous vein", [200, 810, 2]],
  ["Sciatic nerve", [575, 800, 3]],
]);

function checkTube(part, lod, control) {
  const { indices, positions, zaName } = part;
  const seen = new Set();
  const parent = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  function root(v) {
    while (parent[v] !== v) v = parent[v] = parent[parent[v]];
    return v;
  }
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].sort((x, y) => x - y);
    // An unordered triple also catches two coincident walls of opposite winding.
    const face = [a, b, c].join(",");
    assert.ok(!seen.has(face), `${zaName} (${lod}) repeated face ${face}`);
    seen.add(face);
    parent[root(b)] = root(a);
    parent[root(c)] = root(a);
  }
  if (!control) return;
  const [start, end, branches] = control;
  assert.equal(new Set(parent.map(root)).size, branches, `${zaName} (${lod}) disconnected runs`);
  // Avoid the 0.1 mm packing grid. At least one closed loop is expected.
  // Open contours from cut ends of shorter branches are legitimate.
  for (let y = start + 0.037; y < end; y++) {
    const lines = contours(positions, indices, [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,-y/1000,1]);
    assert.ok(lines.some((line) => line.closed), `${zaName} (${lod}) no closed section at ${y} mm`);
  }
}

const tissuesByZa = new Map(); // za_name -> Set<tissueId> on LOD0
for (const lod of ["lod1", "lod0"]) {
  const wall = new Map(), omentum = new Map();
  const testedControls = new Set();
  let tubeCount = 0;
  let totalTris = 0;
  let totalBytes = 0;
  let degenerateTris = 0;
  let seamBleedTris = 0;
  let flowParts = 0, flowVertices = 0, blendedVertices = 0;
  const missingFlow = [];
  let missingAnchors = 0;
  const anchorDistsMm = [];

  for (const sys of manifest.systems) {
    const shardMeta = sys.shards?.[lod];
    assert.ok(shardMeta, `Missing ${lod} shard metadata for ${sys.id}`);
    const fullPath = path.join(BAKED_DIR, shardMeta.file);
    const bytes = fs.readFileSync(fullPath);
    totalBytes += bytes.byteLength;
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const decoded = await decodeShardGlb(ab);

    for (const part of decoded.parts) {
      assert.equal(part.hasTissueAttribute, true, `${sys.id} (${lod}) missing _AV_TISSUE`);
      if (sys.id === "vascular" || sys.id === "nervous") {
        const control = controls.get(part.zaName.replace(/\.[lr]$/, ""));
        if (control || donorCurves.has(part.zaName)) {
          checkTube(part, lod, control);
          tubeCount++;
          if (control) testedControls.add(part.zaName);
        }
      }
      if (fitted) {
        sampleAbdomen(part, wall, omentum);
        if (lod === "lod0") sampleFlanks(part);
      }
      const pos = part.positions;
      const idx = part.indices;
      const tis = part.tissue;
      const triCount = idx.length / 3;
      totalTris += triCount;

      // Legacy bakes use the manifest PCA axis. Workers must preserve signed
      // directions and unsigned tendon fractions on every new flow stream.
      if (part.flow) {
        const flow = part.flow;
        assert.ok(flow instanceof Int8Array);
        assert.equal(flow.length, (pos.length / 3) * 4, `Invalid flow length for ${part.zaName}`);
        flowParts++;
        flowVertices += flow.length / 4;
        for (let i = 0; i < flow.length; i += 4) {
          const weight = flow[i+3];
          if (weight < 0 || !(flow[i] || flow[i+1] || flow[i+2])) {
            assert.fail(`Invalid direction or tendon weight on ${part.zaName} (${lod}, vertex ${i / 4})`);
          }
          if (weight > 0 && weight < 127) blendedVertices++;
        }
      }

      // Check mirrored closed shells independently of the face policy shared by both pickers.
      const checkOrientation = /^Femur\.[lr]$/.test(part.zaName) ||
        (lod === "lod0" && /^(Acetabular|Glenoid) labrum\.[lr]$/.test(part.zaName));
      let sixVolume = 0, normalAgreement = 0;
      const partTissues = new Set();
      for (let t = 0; t < triCount; t++) {
        const i0 = idx[t * 3];
        const i1 = idx[t * 3 + 1];
        const i2 = idx[t * 3 + 2];
        if (i0 === i1 || i1 === i2 || i2 === i0) {
          degenerateTris += 1;
          continue;
        }
        const t0 = tis[i0 * 4];
        const t1 = tis[i1 * 4];
        const t2 = tis[i2 * 4];
        if (t0 !== t1 || t1 !== t2) {
          seamBleedTris += 1;
        }
        partTissues.add(t0);

        const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
        const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
        const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        const crx = e1y * e2z - e1z * e2y;
        const cry = e1z * e2x - e1x * e2z;
        const crz = e1x * e2y - e1y * e2x;
        if (checkOrientation) {
          sixVolume += ax * crx + ay * cry + az * crz;
          normalAgreement += crx * part.normals[3*i0] + cry * part.normals[3*i0+1] + crz * part.normals[3*i0+2];
        }
        if (crx * crx + cry * cry + crz * crz < 1e-18) {
          degenerateTris += 1;
        }
      }

      if (checkOrientation) {
        assert.ok(sixVolume > 0 && normalAgreement > 0, `${part.zaName} ${lod} needs outward winding and normals`);
      }
      if (!part.flow && (partTissues.has(1) || partTissues.has(2))) {
        missingFlow.push(part.zaName);
      }
      if (lod === "lod0") {
        tissuesByZa.set(part.zaName, partTissues);
      }

      // Verify exact surface pin anchors on this LOD
      const s = byId.get(part.structureId);
      const anchors = s?.pin_anchors?.[lod] || [];
      if (anchors.length === 0) {
        missingAnchors += 1;
      } else {
        for (const a of anchors) {
          let bestSq = Infinity;
          for (let t = 0; t < triCount; t++) {
            const i0 = idx[t * 3] * 3;
            const i1 = idx[t * 3 + 1] * 3;
            const i2 = idx[t * 3 + 2] * 3;
            const dSq = pointToTriDistSq(
              a.position[0], a.position[1], a.position[2],
              pos[i0], pos[i0 + 1], pos[i0 + 2],
              pos[i1], pos[i1 + 1], pos[i1 + 2],
              pos[i2], pos[i2 + 1], pos[i2 + 2]
            );
            if (dSq < bestSq) bestSq = dSq;
          }
          anchorDistsMm.push(Math.sqrt(bestSq) * 1000.0);
        }
      }
    }
  }

  assert.equal(testedControls.size, controls.size * 2, `${lod} missing bilateral tube controls`);
  console.log(`[PASS] ${lod} unique faces on ${tubeCount} curves, branches and sections on ${testedControls.size} controls`);
  anchorDistsMm.sort((a, b) => a - b);
  const p50 = anchorDistsMm[Math.floor(anchorDistsMm.length * 0.5)] ?? 0;
  const p95 = anchorDistsMm[Math.floor(anchorDistsMm.length * 0.95)] ?? 0;
  const maxMm = anchorDistsMm[anchorDistsMm.length - 1] ?? 0;

  console.log(
    `[METRIC] ${lod.toUpperCase()}: tris=${totalTris.toLocaleString()} bytes=${(totalBytes / 1048576).toFixed(2)} MiB ` +
      `degen=${degenerateTris} seamBleed=${seamBleedTris} missingPins=${missingAnchors} ` +
      `pinDist(mm) p50=${p50.toFixed(3)} p95=${p95.toFixed(3)} max=${maxMm.toFixed(3)}`
  );

  if (flowParts) {
    console.log(`[METRIC] ${lod.toUpperCase()} flow: parts=${flowParts} vertices=${flowVertices} blended=${blendedVertices}`);
    assert.deepEqual(missingFlow, [], `Missing _AV_FLOW on muscle or tendon parts (${lod})`);
    assert.ok(blendedVertices > 0, "Missing smoothed tendon weights");
  }
  if (fitted) {
    assert.ok(omentum.size > 6500, "Missing omentum coverage");
    const exposed = [...omentum].filter(([key,z]) => !(wall.get(key) > z));
    assert.equal(exposed.length, 0, lod + " exposed omentum rays: " + exposed.length);
  }
  assert.equal(degenerateTris, 0, `${lod} still contains ${degenerateTris} degenerate triangles`);
  assert.equal(seamBleedTris, 0, `${lod} contains ${seamBleedTris} material seam-bleed triangles`);
  assert.equal(missingAnchors, 0, `${lod} has ${missingAnchors} structures without pin_anchors`);
  assert.ok(maxMm <= 0.5, `${lod} max pin anchor distance ${maxMm.toFixed(3)} mm exceeds 0.5 mm`);
  if (lod === "lod1") {
    assert.ok(totalTris <= 800000, `LOD1 triangle count ${totalTris} exceeds 800k Quest budget`);
  }
}

if (fitted) {
  assert.ok(back.every((z,i) => Number.isFinite(renal[i]) && z < renal[i]),
    "Inspect posterior wall and kidney extents " + JSON.stringify({back, renal}));
}

// 4. Verify all 6 reference anatomical objects from the audit
const checkTissues = (zaName, expectedIds) => {
  const actual = tissuesByZa.get(zaName);
  assert.ok(actual, `Reference object missing from LOD0 shards: ${zaName}`);
  for (const id of expectedIds) {
    assert.ok(
      actual.has(id),
      `Expected tissue ID ${id} on ${zaName}, got [${[...actual].join(", ")}]`
    );
  }
};

if (fitted) checkTissues("VH_F_femur_L", [7]);
else checkTissues("Femur.l", [7, 8]); // Bone + Cartilage
checkTissues("Long head of biceps brachii.l", [1, 2]); // Muscle + Tendon
checkTissues("Sternocostal head of pectoralis major muscle.l", [1, 2]); // Muscle + Tendon
if (fitted) checkTissues("VH_F_capsule_of_the_liver", [20]);
else checkTissues("Liver", [20, 3]); // OrganParenchyma + Ligament
checkTissues("Superficial transverse metacarpal ligament.l", [3]); // Ligament (NOT Muscle!)
assert.equal(
  tissuesByZa.get("Superficial transverse metacarpal ligament.l").has(1),
  false,
  "Superficial transverse metacarpal ligament.l must NOT be classified as Muscle"
);
checkTissues("Radial artery.l", [11]); // Artery
checkTissues("Radial veins.l", [12]); // Vein
console.log("[PASS] All 6 audit reference structures carry exact expected tissue classes");

if (report?.tissue_report) {
  const tr = report.tissue_report;
  console.log(
    `[METRIC] TissueReport: withSlots=${tr.objects_with_material_slots} multiSlot=${tr.multi_slot_objects} ` +
      `multiTissue=${tr.multi_tissue_objects} unknownTris=${tr.unknown_material_triangles}/${tr.total_classified_triangles} ` +
      `degenRemoved(LOD0=${tr.degenerate_removed_lod0}, LOD1=${tr.degenerate_removed_lod1})`
  );
  const unknownKeys = Object.keys(tr.unknown_material_samples || {});
  if (unknownKeys.length > 0) {
    console.log(`[INFO] Unclassified material names (${unknownKeys.length}): ${unknownKeys.join(", ")}`);
  }
}
