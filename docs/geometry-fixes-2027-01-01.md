# Geometry repairs and validation · 1 January 2027

The [December review](code-review-2026-12-31.md) found detached leg vessels, collapsed nerve walls and selections that missed visible tissue. The rebuilt reconstruction joins both legs to the trunk and preserves more cross sections on mobile. **Four knee transitions still lack source geometry.** The measurements below apply to these meshes in the assembled rest pose.

## What changed

| Review item | Change | Evidence and scope |
|---|---|---|
| 1 · HRA identities | Preserve the three conflicting source records, withhold TA2 and flag them in search and inspection. | Both female catalogs exclude them from quiz targets and choices. TA2 4252 resolves only to the superior mesenteric artery. The source conflicts still need review. |
| 2 · Missing vessels | Restore eight named donor segments, match outer perimeters and share normals while retaining separate selections. | Both legs now belong to the same 527-part proximity group at a 3 mm threshold on both levels. Previously each leg formed its own group of 55. See the stricter boundary test below. |
| 3 · Thin walls | Reduce recognized Blender bevel curves along the path. Preserve end rings, branches, cap rims, tight bends and winding. | The repeated index triples disappeared in the tested neural and vascular curves. Very small branches can still share packed positions. |
| 4 · Bone overlaps | Adjust the hindfoot, clavicles, lumbar and sacral nerve routes locally. Reduce the correction near fixed malleoli. | No detected penetration in the tested joint, nerve and vessel pairs on either level. The L3 shell at LOD0 has three irregular edges, so its inside test remains uncertain. |
| 5 · Calf and knee | Fit the existing calcaneal tendon sheets to the distal gastrocnemius contours. Preserve both muscle bellies and the heel insertion during this step. | Both heads on each side meet the tendon at both levels. Previous separations ranged from 35.42 to 44.81 mm. Four separate vastus gaps remain. |
| 6 · Neck coverage | Keep proximal HRA coverage, trim overlapping arterial segments and retain the donor continuations. Register the jugular junctions clear of the adjacent arteries. | On LOD0 the left donor common carotid is 45.29 mm from native segment A and touches B. Corresponding subclavian distances are 23.18 mm and zero. Distal continuations still meet. |
| 7 · Picking | Use the shader's depth-dependent offset on candidate triangles for single and stacked hits, including Split and stereo views. | At 2.4 m the LOD1 test missed 13 of 2,457 visible pixels. The unexpanded Three.js reference missed 979 on the same images. |
| 8 · Vessel material | Classify the arch and verified neighbouring vascular structures by source node. | Decoded faces have the expected tissue classes in both female catalogs, including the pulmonary circulation. Valve and chamber controls remain distinct. |

## Checks on packed geometry

The [integration test](../crates/av-bake/tests/fitted_geometry.rs) verifies shard hashes and decodes Meshopt positions, indices and normals. It examines 70 distinct pairs per level, including the four reported knee gaps. For the 14 repaired vessel junctions the test requires **197 matching outer edges per level**, with opposite boundary traversal and matching packed normals at both ends. Two HRA parts supply the left iliac venous outlet. The two subclavian veins enter from the side and are checked for contact only.

The proximity test allows different vessel types to touch. It cannot establish flow, wall thickness or a sealed lumen. The joint checks use triangle distances and three-ray parity at each unique vertex. Review open shells independently. The sampled bake audit flags 1,166 potential bone or joint crossings on 350 structures, down from 1,191 on 370. Some are contacts at insertions. There were 3,095 exterior samples out of 241,365, down from 3,205 out of 241,279.

| Catalog | LOD | Curves with opposite faces, before → after | Planes with a closed contour, before → after |
|---|---|---|---|
| Study and base Z-Anatomy | 1 | 222/894 → 0/894 | 3,953 → 4,266 of 4,266 |
| Study and base Z-Anatomy | 0 | 4/894 → 0/894 | 4,265 → 4,266 of 4,266 |
| Reconstruction | 1 | 283/642 → 0/650 | 3,169 → 4,340 of 4,340 |
| Reconstruction | 0 | 3/642 → 0/650 | 4,340 → 4,340 of 4,340 |

An opposite pair here has the same three indices in reverse winding within one part. A second check welding identical positions after 0.1 mm packing found residual pairs at LOD1 on the two central retinal arteries in Study (58 pairs) and the inferior alveolar nerves in the reconstruction (4 pairs). At LOD0 this check found 248 and 15 pairs respectively. Removing both faces indiscriminately can open a branch. The contour test uses 14 controls, horizontal planes 1 mm apart and an offset of 0.037 mm. A closed contour can coexist with open branches.

The four unsupported knee transitions span 14.35–18.95 mm across both levels. The [reconstruction guide](female-reconstruction.md) describes the source limitations. The bake report records separately sampled vertex distances in micrometres. These differ from the minimum triangle distances measured here.

## Browser and rendering checks

The isolated pixel probe used a 42° camera, a 1,024 × 1,024 single-sample target, and the left femoral artery, lateral femoral cutaneous nerve and genitofemoral nerve. At 2.4 m the LOD0 picker missed 16 of 2,526 pixels versus 1,026 for the reference. At 0.44 m both pickers gave identical counts. The foreground occlusion test put the foreground part first at all 242 sampled overlaps on fitted LOD1. Pixel misses do not measure user accuracy.

| Internal catalog | Parts | LOD1 triangles | LOD0 triangles |
|---|---:|---:|---:|
| Study | 2,885 | 676,528 | 2,500,036 |
| Independent HRA | 634 | 515,590 | 2,053,690 |
| Reconstruction | 2,621 | 789,545 | 3,782,502 |

The reconstruction previously used 778,397 LOD1 triangles. The additional 11,148 triangles leave 10,455 below the 800,000 internal geometry limit. Compressed internal shards total 9.41 MiB at LOD1 and 25.11 MiB at LOD0. The optional exterior loads separately.

## Reproduction

Measurements used the existing Blender 3.6.23 extraction, Study source hash prefix `08b8de92e2b0`, HRA United Female 1.10 and reconstruction `united-female/v1.10+fit.3+za.10` (source hash prefix `dadf4e7483f8`). The earlier reconstruction was `+za.7`. Tests ran on a Linux host reporting AMD Ryzen 9 7950X3D, with Chromium 161.0.8219.4 and SwiftShader. The workspace included the pre-existing XR edits noted in the review.

Formatting, strict workspace Clippy and 57 Rust tests passed. The separate full reconstruction test passed on both levels. The browser checks covered the catalog switch, quiz and inspection, selection through occlusion, section fills, hand controls and simulated XR transitions. The Study layout checks passed at 412 × 915, 360 × 800, 915 × 412 and 1440 × 900. The profiles ran in separate batches after interruptions to the test environment.

An HTTPS check compared the three served manifests with their local catalogs, accounting for study data served separately. All 42 internal LOD0 and LOD1 shard hashes matched. Across the two female catalogs, 40 generated quiz sessions contained 640 targets and 1,280 choices. None used the three disputed identities.

After a [full bake](female-reconstruction.md#local-preview), set `AV_RAW_META` to the matching Blender metadata. Start the server with Study as the main catalog and the two female catalogs enabled. With Playwright and Chromium available, run these checks from the workspace.

```bash
export AV_FITTED_DIR=assets/fitted AV_FEMALE_DIR=assets/female
export AV_RAW_META=assets/raw/anchor/raw_scene_meta.json
export AV_TEST_URL=http://127.0.0.1:18664
cargo test --release -p av-bake --test fitted_geometry -- --ignored --nocapture
node scripts/verify_fit.mjs
node scripts/verify_female.mjs
AV_BAKED_DIR=assets/study node scripts/verify_m7.mjs
AV_BAKED_DIR=assets/fitted node scripts/verify_m7.mjs
node scripts/verify_study_browser.mjs
node scripts/verify_strand_picking.mjs
AV_TEST_URL="$AV_TEST_URL/?atlas=fitted" node scripts/verify_strand_picking.mjs
```

The scripts exercise regression cases. Historical proximity, position-weld and isolated pixel counts above came from separate diagnostic probes. Browser emulation does not establish physical phone performance, Quest stereo pacing or clinical accuracy. The [on-device acceptance checklist](quest3-acceptance-checklist.md) still applies.
