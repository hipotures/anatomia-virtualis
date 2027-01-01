# Anatomy geometry and picking review · 31 December 2026

Follow-up on 1 January 2027 · [Repairs, before and after measurements, and remaining gaps](geometry-fixes-2027-01-01.md). The findings below describe the earlier build.

**Fix the gaps and collapsed geometry before adjusting lighting.** In the female reconstruction both legs form separate islands in the vascular layer, even at high detail. The mobile reduction also flattens thin nerves in both the reconstruction and Z-Anatomy. I would suspend quiz questions involving the disputed HRA records below until the identities are verified.

This review covers the working tree at `cf3379a`, including the existing XR edits (tracked diff SHA-256 prefix `11c2bb6fafbf`). It records observations and proposed fixes. The application and catalogs are unchanged. Coordinates and distances refer to the meshes in their assembled rest pose. These measurements establish geometry and software behavior only.

## 1. P0 · A quiz can ask for a colonic artery on a heart mesh

[HRA import](../crates/av-bake/src/hra.rs#L205) removes side words from the source label. [TA2 lookup](../crates/av-bake/src/lib.rs#L445) can then resolve an unrelated generic name. [Quiz selection](../crates/av-core/src/quiz.rs#L104) rejects conflicting sides but accepts these identities. The same issue affects both female catalogs.

| Source node | Observed conflict |
|---|---|
| `VH_F_left_marginal_branch` (406) | The HRA file identifies the heart and FMA 3902. Removing “Left” turns the label into “marginal artery”. The result has TA2 4266, Latin `Arteria marginalis coli`, region thorax and Polish `Tętnica brzeżna okrężnicy`. |
| `VH_F_inferior_mesenteric_vein` (357) | The source node name and tissue 12 indicate a vein. Its source label and ontology ID duplicate those of `VH_F_superior_mesenteric_artery` (364). Both become TA2 4252. |
| `VH_F_superior_rectal_vein` (337) | Its source label and ontology ID duplicate those of the corresponding artery (363). The viewer shows an artery name on a vein material. This record has no TA2 code. |

**Reproduce.** Search for `4252` via `/fitted/api/v1/structures/search?q=4252`. Both 357 and 364 are returned. POST the following to `/fitted/api/v1/quiz/generate` in the reviewed build.

```json
{"mode":"find_structure","system":"vascular","region":"thorax","lang":"pl","seed":12,"count":5}
```

Question index 1 targets 406. The independent `/female` route reproduces it with seed 1 at index 2. Changing the region to `abdomen` and seed to 3 targets 357 at index 0 on both routes. Both quiz modes reproduced these results.

**Fix first.** Retain raw node ID, label, ontology and source organ separately. Require a reviewed mapping for contradictory or ambiguous records. Suppress unverified TA2 links and exclude disputed records from targets, distractors and fallback choices. Keep the meshes accessible with an explicit warning. Test by source name because numeric IDs and seeds can change after a rebuild.

## 2. P1 · Missing bridges leave the legs detached from the vascular tree

[Donor selection](../crates/av-bake/src/registration.rs#L339) accepts limb, head, neck and selected named vessels. A [second filter](../crates/av-bake/src/registration.rs#L418) excludes pelvic records. The fitted build lists the common, internal and external iliac arteries, external iliac veins and both brachiocephalic veins among its omissions. The independent HRA catalog lacks their replacements. For example, the donor common iliac artery belongs to the Trunk collection and the external iliac artery has region Pelvis. [The current test](../scripts/verify_fit.mjs#L78) checks that four vessels per leg exist and avoid selected bones. It never follows the path to the trunk.

In the fitted vascular layer, group meshes whenever any two triangles come within 3 mm. Even allowing arteries and veins to touch, each leg forms a separate group of **55 structures** at both levels. The nearest surface outside each group is 23.84 mm away on the left and 23.07 mm on the right at LOD0. LOD1 gives 24.05 and 23.17 mm. This deliberately permissive test can find a separation. Proximity alone cannot establish vessel continuity.

| Selected mesh pair | Left LOD0 | Right LOD0 |
|---|---:|---:|
| Descending aorta segment B to femoral artery | 113.17 mm | 121.49 mm |
| Common iliac vein to femoral vein | 64.80 mm | 59.51 mm |
| Superior vena cava to subclavian vein | 47.58 mm | 11.92 mm |

These are shortest distances between the named surfaces. Intervening segments are missing. In the Z-Anatomy control the abdominal aorta, common iliac, external iliac and femoral artery meshes touch or intersect in sequence on both sides and levels.

**Fix.** Define the expected sequence of named segments per side. Inspect the omitted donor segments against the fixed HRA endpoints, local axes and surrounding geometry. Preserve provenance and explicitly mark unreconstructed spans. Never connect the closest tubes automatically. Validate each seam on the final two levels, including the calibre and direction at both ends.

## 3. P1 · LOD1 turns thin tubes into coincident faces

[Mesh reduction](../crates/av-bake/src/shard.rs#L204) uses a 24-triangle target floor per single-tissue object and an absolute error parameter of at least 3 mm. The tolerance grows with the whole bounding box. [Border locking](../crates/av-bake/src/shard.rs#L293) applies only to multi-tissue objects. The [fitted ratio](../crates/av-bake/src/shard.rs#L346) is 8.7% for these curves, compared with 11% on the base catalog. Neither the local diameter nor the number of branches constrains the target.

I grouped triangles **within one part by the same three vertex indices** and checked winding parity. An affected part has at least one triple present in both orientations. This strict test needs no distance tolerance. It avoids counting ordinary shared edges or distinct nearby surfaces. The counts apply to Blender CURVE objects only.

| Layer | Affected before reduction in the donor dump | Z-Anatomy LOD1 | Z-Anatomy LOD0 | Reconstruction LOD1 | Reconstruction LOD0 |
|---|---:|---:|---:|---:|---:|
| Nervous | 0 / 247 | 93 / 247 | 2 / 247 | **151 / 240** | 2 / 240 |
| Vascular | 0 / 647 | 129 / 647 | 2 / 647 | **132 / 402** | 1 / 402 |

- In fitted `Genitofemoral nerve.l`, the raw donor has 288 triangles. Replaying reduction on registered positions gives 16 triangles, all in eight opposite pairs, before quantization. The decoded LOD1 has the same result. LOD0 has 130 triangles and zero opposite pairs.
- In `Lateral femoral cutaneous nerve.l`, 58 of 122 fitted LOD1 triangles and 38 of 168 Z-Anatomy LOD1 triangles belong to such pairs. The defect therefore also affects the base atlas.
- The [cleanup pass](../crates/av-bake/src/shard.rs#L718) and [M7 checks](../scripts/verify_m7.mjs#L233) accept these faces because each has nonzero area. A target floor does not guarantee a final triangle count. Removing both faces would leave a hole.

### The Slice overlay loses usable contours

I ran [the production contour function](../web/static/section-worker.js#L1) on horizontal planes at 1 mm spacing, offset 0.037 mm from the quantization grid. The table counts planes with at least one closed loop. [The overlay](../web/static/sections.js#L156) correctly leaves ambiguous paths unfilled.

| Left structure | Y interval in mm, end excluded | Fitted LOD1 | Fitted LOD0 |
|---|---|---:|---:|
| Genitofemoral nerve | 985–1070 | **0 / 85** | 85 / 85 |
| Lateral femoral cutaneous nerve | 560–1040 | 238 / 480 | 480 / 480 |
| Anterior cutaneous branches of femoral nerve | 510–800 | 176 / 290 | 290 / 290 |
| Tibial nerve | 200–395 | 61 / 195 | 195 / 195 |
| Femoral artery, control | 560–845 | 285 / 285 | 285 / 285 |

Of the 85 genitofemoral planes on LOD1, 77 yielded only open paths and eight yielded no segments. The optional overlay and [back-face cut shading](../web/static/cut-surface.js#L73) are separate paths. Neither can recover missing walls. The donor export already has boundary edges on all 647 vascular curves. Some open ends represent intentional segmentation. Capping every opening would obstruct hollow sections.

**Fix.** Preserve branch endpoints and cross sections during baking. For verified tubular runs, reduce the longitudinal sampling while retaining loops around the centreline. Use a protected mesh fallback at irregular junctions. Reject new opposite pairs, lost components and lost reference section loops per part after packing. Include a thin bent tube, a branched nerve and two adjoining open tubes in fixtures.

### Budget trade-off

The reconstructed LOD1 uses 778,397 of its [800,000 internal triangle limit](../crates/av-bake/src/lib.rs#L1092), leaving 21,603. Replacing the 283 affected curve parts with their actual LOD0 versions would add 248,148 triangles. The [mobile focus upgrade](../web/static/app.js#L1146) requires selection and excludes cuts. [Immersive mode](../web/static/vr-logic.js#L347) also skips this automatic upgrade.

I replayed single-tissue reduction on the 642 retained donor curves, with registration, before quantization. I tried maximum error parameters of 600, 400, 300, 200, 150, 100, 75 and 50 µm on affected parts. Keeping the first result free of opposite pairs, or the final attempt, cost 85,760 extra triangles and left 24 opposed faces on six parts. A fixed 400 µm cap cost 16,056 and still left 2,236 opposed faces. These are isolated estimates. The initial replay had 3,518 opposed faces vs 3,514 in the packed meshes. Count both final triangles and section quality when comparing alternatives.

## 4. P1 · The fit test passes while bones and nerves penetrate other meshes

[The fit audit](../crates/av-bake/src/fit_audit.rs#L14) uses the nearest sampled vertex pair on nine joints before reduction. [The test](../scripts/verify_fit.mjs#L76) accepts values below 5 mm. An intersection can easily pass this condition. The separate crossing report samples every fourth triangle, records a yes/no result per pair and lacks depth. The acceptance check covers only selected crossings. Its 1,191 flagged pairs are candidates for review.

For each row below, I tested all distinct vertex positions of the first surface against the second on decoded LOD0. A vertex counts as inside only when **three** oblique rays all give odd parity. The listed fitted HRA reference shells had zero boundary edges and zero edges shared by more than two faces after exact position welding. Treat the Z-Anatomy control as approximate, particularly its open sacrum and one non-manifold left tibial edge. No rays disagreed for these fitted pairs. Depth is the largest nearest-triangle distance among the inside vertices, in mm. It can underestimate the worst overlap.

| First mesh inside second | Fitted left | Fitted right | Z-Anatomy left / right |
|---|---:|---:|---:|
| Talus in tibia | 4.43 | 4.46 | 0.15 / 0.00 |
| Clavicle in manubrium | 5.09 | 3.67 | 0.17 / 0.21 |
| Sciatic nerve in sacrum | 3.50 | 4.32 | 0.00 / 0.00 |
| Femoral nerve in L2 | 5.98 | 2.87 | 0.00 / 0.00 |

For example, the build report gives a left clavicle joint gap of **0.380 mm**. In the actual LOD0 meshes 18 of 350 distinct clavicle vertices lie inside the manubrium, 12 deeper than 2 mm. The deepest sample is at (4.8, 1349.0, −35.7) mm. In the ankle, the talus also sits 10.44 mm from the left fibula and 15.26 mm from the right one on their respective sides.

**Fix.** Add separate clearance and penetration checks to both decoded levels. Track the mesh names, positions, depth and extent of an overlap. Flag open shells as uncertain. Refit the shoulder girdle, ankle and lumbar nerve routes against the retained HRA geometry. Distinguish an intended insertion from a crossing before moving tissue. The shared [deformation field](../crates/av-bake/src/registration.rs#L219) has no constraint for these contacts.

## 5. P1 · Matching source frames leaves muscle and tendon gaps

[The Denver importer](../crates/av-bake/src/fit.rs#L131) verifies a global translation against HRA bounds. It adjusts the medial calf and assigns one muscle material per part. [Donor selection](../crates/av-bake/src/registration.rs#L325) admits some distal Z-Anatomy parts separately. Matching coordinate frames cannot restore a missing transition or a tendon outside the source segmentation.

| Fitted surfaces compared | Left LOD0 / LOD1 in mm | Right LOD0 / LOD1 in mm |
|---|---:|---:|
| Denver medial gastrocnemius to donor calcaneal tendon | 44.61 / 44.81 | 37.42 / 37.67 |
| Denver lateral gastrocnemius to donor calcaneal tendon | 36.01 / 37.27 | 35.42 / 35.67 |
| Denver vastus lateralis to HRA quadriceps tendon | 16.32 / 17.64 | 16.55 / 16.90 |
| Denver vastus medialis to HRA quadriceps tendon | 18.95 / 18.84 | 14.35 / 14.97 |

Both heads touch or intersect the calcaneal tendon in the Z-Anatomy control. In the reconstruction the soleus still intersects that tendon and the HRA rectus femoris intersects the HRA quadriceps tendon on both sides. The table measures the named mesh pairs only. The numbers are neither tendon lengths nor proof that the intervening space is empty.

**Fix.** Review the included muscle bellies, aponeuroses and tendons together at the knee and calf. Identify which source covers each transition. Preserve unsupported connections as documented omissions. Do not stretch a muscle to span the measured distance. Check left and right independently.

## 6. P1 · Closely related neck segments survive duplicate filtering

The [duplicate filter](../crates/av-bake/src/registration.rs#L412) compares TA2 strings. The HRA left common carotid segments A and B have no code and overlap the height range of the donor left common carotid (4183). Their closest surface distances to that donor are 2.52 and 2.40 mm at LOD0. The HRA left subclavian segments use a generic 4537 after side stripping. The donor uses 4184. Both HRA segments intersect the donor left subclavian surface. [The code uniqueness assertion](../scripts/verify_fit.mjs#L58) passes.

**Fix.** Check segment coverage and endpoint alignment, with side and source metadata, before resolving a match. Keep the donor portion needed beyond the HRA segment. Blindly dropping a whole donor vessel could open a new gap. Include a test where an uncoded short segment competes with a longer coded one.

## 7. P1 · Some visible thin structures cannot be picked at the displayed width

[The vertex shader](../web/static/materials.js#L308) offsets nerves and vessels along their normals in view space. At 2.4 m the offset is about 1.39 mm for a nerve. [CPU selection](../web/static/picking.js#L360) and the Three.js reference use the original triangles. Both can agree while missing the displayed surface.

I rendered one structure at a time into a single-sample 1024 × 1024 target with a 42° perspective camera facing the centroid from +Z. I cast a ray through each pixel centre where any RGB channel changed by at least three levels against the empty view. Only the test browser disabled the vertex offset for the control run.

| Fitted mesh at 2.4 m | Standard misses / changed pixels | Control misses / changed pixels |
|---|---:|---:|
| Left lateral femoral cutaneous nerve, LOD1 | **268 / 403** | 7 / 169 |
| Same nerve, LOD0 | 630 / 922 | 4 / 289 |
| Left femoral artery, LOD1 | 125 / 1,201 | 2 / 1,077 |

At 0.44 m both LOD1 nerve runs gave 25 misses out of 2,691. These isolated pixel counts do not measure user error. Disabling the offset reduces visibility.

**Fix.** Compare coverage with the rendered image, including a foreground occluder. Use matching displacement for a small candidate set after conservative bounds expansion, or verify against a depth-tested ID pass on interaction. Account for scale, clipping and each XR view. Avoid a full-scene readback every frame.

## 8. P2 · The aortic arch changes material at the seam

[HRA classification](../crates/av-bake/src/hra.rs#L116) recognizes `arter` and `aorta` but misses `aortic_arch`. The two adjacent aorta segments use artery class 11. The arch uses organ class 20. The pulmonary trunk, coeliac trunk and coronary sinus also fall back to 20. This changes [colour, roughness and surface relief](../web/static/materials.js#L485) along a continuous silhouette. The fixed mobile view shows the colour step even at LOD0.

**Fix.** Map verified HRA nodes explicitly, including the pulmonary circulation, and check the class on decoded faces. Keep valves and chamber walls separate. Test the same camera in Realistic, Atlas and a clipped view before changing general gloss settings.

## Verification and limits

- Verified shard hashes and decoded both levels with the client decoder. Sources were `assets/study` (2,885 parts), `assets/fitted` (2,613, `united-female/v1.10+fit.3+za.7`), `assets/raw/female-surface` (634, HRA 1.10) and the older `assets/baked` (2,799). The latter matched the internal GLB shard hashes of `assets/experimental` and reproduced the Z-Anatomy curve counts. Blender 3.6.23 was recorded in the existing donor metadata. No fresh extraction was performed.
- Measured minimum surface distances with triangle intersection, vertex-to-face and edge-to-edge tests in millimetres. Used decoded mesh coordinates before shader displacement. Replayed geometry checks twice with identical output files.
- Passed formatting, strict workspace Clippy, 42 Rust tests, `verify_fit`, `verify_female`, M7 on study and fitted, `verify_study_browser`, `verify_review` and `verify_cut_surface`. The first cut test launch preceded the local server and failed to connect. The rerun passed on both viewports. Browser probes used Chromium 161.0.8219.4 and SwiftShader.
- No physical phone, Quest stereo timing, thermal or clinical validation was performed. Resolving disputed source identities still requires review. The [Quest checklist](quest3-acceptance-checklist.md) still applies. The [reconstruction limitations](female-reconstruction.md) explain why source uncertainty must remain visible.
