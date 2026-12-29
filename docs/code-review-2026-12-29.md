# Anatomia Virtualis code review · 29 December 2026

## Implementation and verification

The findings below describe the original snapshot. The fixes were committed locally by finding. [Rebuilt atlas metrics](benchmarks.md#rebuilt-atlas-verification-2026-12-29) and [cut rendering controls](benchmarks.md#cut-rendering-controls-2026-12-29) record the new measurements.

| Finding | Local commits | Implemented change |
| --- | --- | --- |
| G1 | `5ea14f3`, `061ec0e`, `7e7acfc` | Correct reflected winding and normals and the two audited inward labra. Both femur picks now match the exterior reference. |
| G2 | `9a1b454` | Bound skipped plane motion, invalidate cached visibility and flip frozen cuts. |
| G3 | `378aa4d` | Convert finite ray reach through inverse part scaling in both pickers. |
| G4 | `65db10b` | Preserve both halves on hover. Rejoin before detachment and reject Split with detached parts. |
| G5 | `839999e`, `1a572a0` | Restore the full body pose and complete gestures on disconnect and exit. |
| G6 | `2694f7c` | Flag both lateral temporomandibular ligaments in the build report. Their side labels remain subject to source review. |
| X1 | `90c242c` | Reduce index rewrites by 16.9% in the fixed sweep. Record build, mounted shard hashes and workload counters. Provide independent index and cut shader controls. |
| X2 | `929eb33` | Use one MR depth pass, reject partial stereo data and count draws per eye. |
| X3 | `42cc50d` | Add hand-only cancellation and stop on right-controller loss. |
| X4 | `5ce66e3` | Remove the redundant Auto step. Watch and Practice keep their existing quality overrides pending device measurements. |
| R1 | `e565d53`, `7f8b35e` | Stage and validate complete outputs, restrict HTTP serving and lock active Linux catalogs. The two stale Ultra URLs returned 404. |
| R2 | `f25a0c0` | Lock default input checksums, stabilize extraction and GLB serialization and record extraction and terminology hashes. |
| R3 | `dca9640` | Reject duplicate keys and fully collapsed quantized geometry with source names. |
| U1 | `38bab92` | Deduplicate multilingual choices and initialize region options once per language. |
| U2 | `de094b7` | Invalidate stale caps and pending jobs on disable or plane changes. |
| U3 | `020f104` | Require rejoining before capturing a preparation. |
| U4 | `037e7a8`, `3b5a57b` | Unify reset and check live SSE delivery against a second viewer joining after Reset. |

Rust formatting, strict Clippy, 28 workspace tests and locked release builds passed. Node M2–M9, Hands, Watch, WebGL, the review regressions and simulated XR passed. The committed XR plan and the pre-existing local XR edits were tested separately. The four mobile layout profiles, desktop and mobile Practice and 16 in-memory Watch captures also passed during implementation. No published image was tested.

**Outstanding verification.** The [physical checklist](quest3-acceptance-checklist.md) still requires Quest 3 stereo pacing, visual inspection, hand and controller behavior, MR depth, and sustained High, Watch and Practice measurements. The device results below predate these changes. The two G6 labels require anatomical review.

## Original review

**Recommendation — resolve G1 and R1 before the next asset release.** Reflected meshes can put the first selectable surface on the back of a bone. A reused output directory can still serve geometry excluded by the current publishable profile. Both failures reproduced with the local Z-Anatomy data.

For Quest 3, prioritize cutting and picking together. In the last complete recorded VR benchmark, every measured Freehand and Split interval exceeded 15 ms. The current benchmark changes the motion and UI. A new on-device run is needed to evaluate this revision.

## Scope and evidence

Reviewed the working tree on `main` at `67a6996`, including the ten local changes in the XR benchmark, controls, hands, panels, lighting, application, verification script and documentation. The SHA-256 prefix of `git diff --binary` was `089f705d1d04`. Line numbers refer to that snapshot. Client paths below are relative to `web/static/` unless specified.

The review follows raw extraction, Rust baking and provenance, server delivery, WebGL and XR rendering, geometry queries, dissection, classroom and study workflows, and release checks. It combines source inspection, two fresh extractions, independent geometry checks, temporary browser probes and existing telemetry. Probes that call scene methods directly demonstrate state transitions. They do not establish how often a user encounters them.

| Priority | Findings | Decision |
|---|---|---|
| P0 | G1 mirrored surfaces, R1 stale excluded assets | Block distribution of affected output |
| P1 | G2–G4 clipping and selection, X1 frame pacing, X2 MR depth, X3 cancellation, U1 quiz | Fix or verify before accepting the corresponding workflow |
| P2 | G5 pose and input state, G6 laterality, R2 reproducibility, X4 quality policy, U2–U4 study and session state | Add focused regression cases and schedule corrections |
| P3 | R3 input and quantization edge cases | Harden the contract with synthetic fixtures |

## Geometry, rendering and selection

### G1 · P0 · Mirrored objects retain reversed triangle winding

**Reproduced end to end.** In Studio at LOD1 and height 1.75 m, isolate each femur separately. Cast along world −Z from pivot-local `(±0.09, 0.46, 1)` transformed by `pivotGroup.matrixWorld`. Use positive X for `Femur.l`. Intersect the decoded geometry with its structure world matrix and a double-sided test material, then call `scene.pickWithRay` on the same ray.

| Object | Transform determinant sign | First and second surface (m) | Application pick (m) |
|---|---|---:|---:|
| Femur.l | − | 1.025226, 1.078360 | 1.078360 |
| Femur.r | + | 1.025226, 1.078360 | 1.025226 |

The left ray skips **53.13 mm** on this sample. Four tested mirrored ray pairs showed the same near/far asymmetry. This affects the spatial interpretation of picks and may affect shading, pin directions and the appearance of cut interiors. The distance error was measured directly. The visual impact still needs inspection.

**Extent.** The audit decoded the real Meshopt shards with `glb-meshopt.js`, checked IDs, names, systems and batch indices against the manifest, then welded equal positions on the 0.1 mm grid to ignore duplicated material seams. A structure qualified as closed for this test only if every undirected edge occurred twice in opposite directions. Compute signed volume as `Σ dot(a, cross(b, c)) / 6`. Pair exact base names ending in `.l` and `.r` only when both qualify.

| Level | Structures | Edge-closed | Negative volume | Of these, reflected in Blender | Opposite signs / closed pairs |
|---|---:|---:|---:|---:|---:|
| LOD1 | 2,799 | 1,053 | 447 | 447 | 421 / 422 |
| LOD0 | 2,799 | 1,225 | 531 | 529 | 512 / 513 |
| Ultra | 2,799 | 1,405 | 614 | 612 | 604 / 606 |

LOD1 and LOD0 counts agreed between the existing experimental atlas and a fresh publishable bake. Ultra came from the existing atlas. Of 2,799 source matrices reconstructed with the extractor's hierarchy logic, 1,182 had a negative determinant. Of the 447 negative LOD1 objects, 399 are outside the double-sided connective system. Edge closure alone cannot prove a valid solid. At LOD1, 1,113 structures had at least one boundary edge. Sheets and open tubes can have legitimate boundaries. Avoid automatically flipping surfaces based only on signed volume.

**Cause.** [The extractor](../scripts/extract_z_anatomy.py#L168) bakes the object matrix into positions, recalculates normals and copies triangle order. The Z-up to Y-up rotation preserves handedness. A reflection in the object hierarchy reverses it. [Raw mesh ingestion](../crates/av-bake/src/lib.rs#L44) carries that order forward. Surface directions also depend on face cross products in `crates/av-bake/src/shard.rs:780–850`. `materials.js:175–189,407` normally uses front faces for bone. `picking.js:358–360` copies that side, so a parity test comparing two pickers with the same side can pass.

**Correction and regression.** Export transform parity as versioned raw metadata. In Rust, correct winding once before deriving geometry, reconcile normals with corrected faces and rebake all levels. Test an asymmetric closed mesh, its reflected hierarchy and a mirrored open sheet. Check exterior hits against independent two-sided intersections, face and vertex normals, pin orientation and clipping. Investigate the two unreflected negative LOD0 cases separately. Globally enabling double-sided rendering would leave the underlying orientation error.

### G2 · P1 · Freehand can hide exposed tissue and skip selectable parts

Three independent failures reproduced in Studio at LOD1.

1. With all systems and fascia shown, set a +X Freehand plane at pivot-local X = 0 and force a cull. Move it to −0.020 m. The culled set stayed at 780. Of those, 112 had decoded maximum X above −0.01999 m, on the newly retained side. A forced update reduced the set to 549. Those 112 structures had geometry on the retained side. Other organs may still occlude them. `anatomy-scene.js:2721–2810,2882–2898` skips a culling update when the plane constant changes by less than 25 mm and the normal dot product exceeds 0.999. The shader plane keeps moving. The sphere test lacks a margin for that skipped motion.
2. Isolate `Liver` and move the plane from +0.4 to −0.4 m with a pick between moves. Cast along −Z through the centroid from pivot-local Z = 1. After exposure the batch flag was visible, but the same ray missed until `picker.markDirty()`. It then hit at **0.929512 m**. The batch visibility change bypasses the cached flags in `picking.js:146–170,298`. The persistent single-plane path in `anatomy-scene.js:2672–2693` also skips invalidation.
3. Freeze a Freehand plane and activate Flip via the VR panel model. `clipFlip` changed while the plane stayed at normal `(0,1,0)` and constant `−1.12607`. `app.js:1295–1317` relies on a pose update that returns early while frozen.

Use a conservative swept margin for translation and rotation, or retest potential newly exposed parts before skipping a rebuild. Invalidate changed picker buckets and cached laser results whenever visibility changes. Negate the frozen plane immediately on Flip. Use identical clipping planes for reference comparisons and disable caching and coarse culling on the reference path. Test small translations, rotations and flips.

### G3 · P1 · A finite ray can miss a scaled organ within reach

Scale an isolated liver to 0.5 about its centroid in body space. Use the centroid ray from G2 with `maxDistance = 1.3` m. The unbounded picker and bounded reference both hit at **0.966584 m**. The bounded fast picker returned `null` and the all-hits path returned an empty list.

`picking.js:349–389,523–555` normalizes the inverse-transformed ray but uses a pivot-space limit in part space for the block bounds and scratch raycaster. `anatomy-scene.js:1853–1865` permits shrinking. Convert the limit by the length of the inverse part linear transform applied to the unit pivot direction. Keep the final world-distance check. Test both pickers just inside and outside the reach limit, with rotated, shrunk and enlarged parts and two overlapping candidates.

### G4 · P1 · Split loses a whole system's second half on fallback

Through the scene API, cut at X = 0 with a 0.44 m gap. The visceral fast meshes render at ±0.22 m. Hovering the liver or calling `pullOutOrgan(liver.id)` hid both halves and enabled the unshifted visceral batch at X = 0 with only plane A. Clearing hover restored the two meshes. Split picking still accounts for the two sides.

`anatomy-scene.js:3597,3718–3733,3796–3855,3904–3925,4011–4045` has two transforms and planes only on the fast path. Preserve both on fallback, keep the unaffected parts on the fast path, or explicitly rejoin before an incompatible action. Verify hover, detach, return and LOD swap with one ray per half and an image check. This probe exercised scene methods directly.

### G5 · P2 · Pose and batched transforms can diverge from state

- **Supine drill-down.** In Lab, set Supine, call `enterDrilldown(liver.id, {inVr:true})` and exit with the same flag. The pose label stayed supine and position stayed `(1.7,0.99,0.36)`, but the X rotation changed from −π/2 to 0. `anatomy-scene.js:2929–2935,2969,2982–2999,3422–3450` keeps yaw only. Save and restore the full transform and verify landmark world coordinates in both poses.
- **Controller loss.** Set radial dissection to 0.8 with `fastOnly:true`, simulate an active two-trigger gesture and emit `controllerdisconnected`. The liver instance translation stayed near zero while the expected offset was `(−0.0192,0.76389,0.43985)` m. A full apply synchronized it. `vr-controls.js:336–350,834–849` and `anatomy-scene.js:3283–3342` need one shared finalization path for release, disconnect and cancellation. Compare rendered, picked and pinned positions after each.

### G6 · P2 · One laterality pair needs source review

Of the side-labelled structures checked against the atlas convention of positive X on the left, two bounding boxes lay entirely on the opposite side. `Lateral temporomandibular ligament.l` spans −60.192 to −46.240 mm and `.r` spans +46.240 to +60.192 mm. Both map to TA2 1624. The discrepancy was present in the raw data and catalog. Review the objects and surrounding landmarks in Blender before relabelling. Preserve the source names and flag exceptions in the mismatch report. See `crates/av-core/src/terminology.rs:102` and `crates/av-bake/src/lib.rs:392–429`.

## VR and mixed reality

### X1 · P1 · Cutting and full LOD0 missed the Quest frame budget

**Historical device evidence.** The local `logs/telemetry.jsonl` contained 1,235 snapshots from five sessions. The table uses the completed 15-stage VR run `1b19911b-118` from [27 December](benchmarks.md#quest-3-vr-benchmark-v1-2026-12-27), Quest 3, Adreno 740, 72 Hz, 3360 × 1760, panels visible. It used benchmark **v1**. The client did not report the atlas hash. No physical headset run was performed for this review.

FPS, p95 and counts come from whole-stage `testStats` in `test-result`. The 72 Hz budget is 13.89 ms. The logger counts intervals above 108% of that period, or **15 ms**. Draw calls and submitted triangles are end snapshots for the scene across views. They can vary during a stage.

| Selected stage | Profile | FPS | p95 ms | >15 ms / total | Draw calls | Triangles |
|---|---|---:|---:|---:|---:|---:|
| Body | Balanced | 71.88 | 14.5 | 2 / 576 | 24 | 1,265,126 |
| Studio head | Balanced | 71.98 | 14.4 | 6 / 576 | 34 | 1,274,062 |
| Radial | Balanced | 72.01 | 14.4 | 3 / 721 | 18 | 1,265,122 |
| Spread | Balanced | 71.91 | 14.4 | 2 / 720 | 18 | 1,265,122 |
| Freehand | Balanced | **35.42** | **35.0** | **426 / 426** | 24 | 1,143,524 |
| Split | Balanced | **37.52** | **31.0** | **301 / 301** | 32 | 1,422,678 |
| Studio head | Perf | 72.02 | 14.3 | 3 / 721 | 22 | 1,265,122 |
| Studio head | High | **49.14** | **23.7** | **492 / 492** | 22 | 4,792,718 |
| Studio head | Auto | 71.73 | 14.4 | 8 / 718 | 20 | 1,265,118 |

The VR Split stage is named `split-depth` in the log. It supplies no MR depth comparison. All listed samples are below the 150-call target. High had all seven systems mounted at LOD0. Stage intervals alone cannot separate vertex work, fragment cost, CPU work or compositor behavior. Head direction varied across v1 stages.

**Current code probe.** In a paused Chromium scene, enable immersive rendering, Studio LOD1, all systems, fascia hidden, height 1.75 m, root `(0,0,−1.65)`, scale 1, yaw 0. Set benchmark forward to −Z, up to +Y, target to 0.72, warm `_sweep(0)` and call `_sweep(i / 864)` for i = 1…864 to sample the 12 s v2 path at 72 Hz. Count `count × geometry.index.array.BYTES_PER_ELEMENT` at `_updateIndexRange`. There were **372 nonempty updates on 56 steps**, totalling **324,917,928 bytes (309.9 MiB)** with a peak of 6,584,274 bytes on one step. These are logical dirty index ranges. GPU upload volume and elapsed rendering time were not measured.

`anatomy-scene.js:2803,3937–3989` rebuilds system indices as the cut changes. `materials.js:181–189,404–425` also changes side handling and fragment work. The separate slow Split result makes it important to isolate the costs before choosing an optimization.

**Next measurements, in order**

1. Fix G1 and G2 and retain an image and picking reference. Run the [v2 plan](vr-quest3.md#on-device-performance-test) on one pinned build and atlas. Record commit, shard hashes, browser, refresh rate, framebuffer, active LODs, foveation and actual occlusion path. `app.js:1774–1839` lacks build and dataset identifiers in the samples. Keep v1 and v2 results separate.
2. Repeat a fixed Balanced view with clipping off, a stationary cut, the moving sweep and Split held open. Log per-frame CPU rebuild time and changed bytes, submitted geometry and frame intervals. Compare reduced index updates and a simplified cut material independently. Preserve the same clipping semantics and check both eyes for missing tissue.
3. Run Auto in VR (18 stages) and MR (22 stages), then repeat slow stages at fixed quality. Separate settle and load spikes from sustained performance. Report p50/p95/p99, misses and maximum alongside draw calls. Verify stereo pacing, head tracking, comfort and thermal stability with the [physical checklist](quest3-acceptance-checklist.md).

### X2 · P1 · MR Off lacks a reliable baseline and depth can be stale in one eye

**Renderer integration, conditional on available depth.** In the bundled Three.js r184 renderer, look for `getDepthInformation(e[0])` and `getDepthSensingMesh()` in `web/vendor/aframe.min.js`. When GPU depth is active the XR manager can create its own depth mesh. `mr-occlusion.js:384–425,440–481` switches the application quad. With simulated XR presenting, `hasDepthSensing()` true, a spy mesh returned by `getDepthSensingMesh()` and an empty scene, the actual renderer drew that mesh once with mode Off and the application quad hidden. The probe verifies the renderer path. Whether a Quest session supplies that mesh and the resulting pixel cost still require device verification.

**Per-eye data.** Two synthetic CPU depth frames used 1 × 1 Float32 textures at one metre per unit. After left/right samples `[1,2]` followed by `[3,null]` the cached samples were `[3,2]` and `depthLive` remained true. `mr-occlusion.js:257–282,428–534` retains texture state, treats either eye as sufficient and can fall back to the left eye.

Choose a single owner for each depth path. Tag eye data by frame, disable missing views, and report actual depth draws per eye. Include a session without the depth feature as a control. Check Off, Hands, Mesh and Depth with partial or missing data before attributing an MR timing difference to occlusion.

### X3 · P1 · Hands-only users lose the in-app stop action in benchmark v2

**Static finding in the local changes.** The Start widget accepts a hand click (`vr-panels.js:1066`, `vr-hands.js:919–941`). Start hides the UI. During the run `vr-hands.js:810,873` suppresses interaction, the previous Stop widget is gone and `vr-controls.js:229–239` reserves cancellation for controller B. `app.js:1541–1558` does not require that controller. Session hide or exit still stops the test. A hands-only user can therefore start a scripted run lasting up to 4 min 48 s plus loading without an equivalent in-app cancel action.

Provide a discoverable hand-only cancel gesture active during countdown, loading and motion, or require an available cancellation input before Start. Verify restoration on hand cancellation and controller loss as well as B and session end.

### X4 · P2 · The lowest Auto step leaves the XR workload unchanged

`vr-logic.js:24–28` gives `perf` and `perf-min` the same LOD1, foveation 1 and shader quality 0. Only DPR differs. `app.js:640–665` applies pixel ratio only on desktop. Consolidate the redundant step or make it change a measured XR workload. Test effective renderer state for each transition.

Separately, `app.js:1959–1976` deliberately locks demo playback to the highest available geometry, shader quality 1 and XR foveation 0. Evaluate Watch and Practice separately from ordinary Auto sessions. Consider a comfort preset if device measurements show misses. The v1 High row does not measure demo playback.

## Asset pipeline, provenance and serving

### R1 · P0 · A publishable rebuild leaves excluded geometry directly accessible

**Reproduced locally.** In an isolated output directory, bake with `--all --emit-ultra --retain-unmatched`. Bake again into that directory with `--publishable --retain-unmatched`, omitting Ultra. Use the same raw metadata, geometry, translations and TA2 inputs both times.

| Manifest | Structures | Matched | Retained unmatched | Excluded |
|---|---:|---:|---:|---:|
| All | 2,824 | 2,694 | 130 | 0 |
| Publishable | 2,799 | 2,669 | 130 | 25 |

The new manifest correctly excluded 25 structures. Seven old `*_ultra.glb` files remained unlisted on disk. Cross-checking GLB node names against the manifest difference found **all 25** in those files, including 17 nervous, four vascular and four visceral nodes. With `av-server --baked-dir` pointing at this directory, HTTP HEAD returned **200** for both `/assets/baked/shards/nervous_ultra.glb` and `/assets/baked/shards/visceral_ultra.glb`.

[The baker](../crates/av-bake/src/lib.rs#L651) writes selected levels into an existing directory. [The server](../crates/av-server/src/lib.rs#L141) serves that directory. The version check at lines 259–301 checks known paths when a version is supplied. [The image recipe](../Containerfile#L20) copies the directory and checks for required entries. The release workflow starts from a fresh checkout. The reproduction concerns reused output directories and establishes no finding about images already published.

**Correction and regression.** Build into a fresh staging directory, validate the exact file set, profile and shard digests, then switch the complete directory together with the in-memory catalog. Serve only declared shards and approved metadata. Reject unexpected files in image preflight. Test profile changes, removal of optional LODs, interrupted builds and metadata-only runs. After the two-bake sequence, require the same files as a clean publishable build and 404 for stale URLs.

### R2 · P2 · Two extractions of the same source produced different raw and baked bytes

Two independent Blender processes used factory startup, the project extractor, the same `Startup.blend` and separate empty output directories. Both yielded 2,827 objects and 5,942,341 triangles. Metadata, translation CSV, GLB JSON, position streams and index streams agreed. **664 object normal streams differed** and **156 per-triangle material assignments** differed on `Ethmoid bone`.

| Publishable bake | Raw GLB SHA-256 prefix | LOD1 triangles | LOD0 triangles | Unknown material triangles |
|---|---|---:|---:|---:|
| Extraction A | `af94a31c76ac` | 662,398 | 2,491,740 | 1,180 |
| Extraction B | `38a7df251815` | 662,410 | 2,491,736 | 1,336 |

Three of fourteen shards differed bytewise (skeletal LOD0 and LOD1, muscular LOD0). Repeating the Rust bake on extraction A produced a byte-identical directory. Blender logged an `Oesophagus-profile` dependency cycle. Its relationship to the differences is unknown.

`crates/av-bake/src/lib.rs:537–539` defaults the source identifier to the raw GLB digest when absent. `reference.js:93–96` requires that identifier to match exactly. A second extraction can therefore invalidate a reference pack even with identical source files. `scripts/fetch-assets.sh:12` also defaults to a mutable upstream branch.

Pin and record the input revision and checksums, preserve a distinct extraction digest and keep artifact hashes for exact compatibility checks. Compare material slots and normal deltas across repeated single-threaded and default Blender runs. Investigate evaluation order before relaxing compatibility checks.

### R3 · P3 · Two fallback paths can mask bad input

**Static edge cases.** `crates/av-bake/src/lib.rs:525–533` inserts meshes keyed by source name without checking for a previous value. Reject duplicate keys or explicitly merge supported primitives. `crates/av-bake/src/shard.rs:634–646` returns the original simplified mesh with zero removals if both candidates collapse completely after quantization. Emit a deterministic per-structure error or use a validated higher-precision fallback. Add a duplicate-name fixture and a triangle entirely inside one quantization cell. The real LOD0 and LOD1 checks found zero degenerate triangles.

## Learning tools and shared sessions

### U1 · P1 · Different quiz answers have the same Polish label

Send this JSON to `POST /api/v1/quiz/generate` on the reviewed atlas.

```json
{"system":"muscular","region":"head","mode":"identify_pin","lang":"pl","count":5,"seed":7}
```

In question three, options one and three both display **Tarczka**. The first is ID 978, TA2 6829, inferior tarsus. The third is the target ID 2477, TA2 6827, superior tarsus. Only the third scores. [Choice generation](../crates/av-core/src/quiz.rs#L180) deduplicates English names. `ui.js:354–358,733` and `vr-panels.js:1160` render the selected language. `quiz.js:79–91` scores by ID or matching TA2. The normal request in `app.js:179` omits the language and the user may change it mid-quiz.

Require distinct displayed answers for all supported language fallbacks or append a short disambiguating label on collision. Test the seed above in PL, LA and EN, including language changes after a question appears.

The region selector also starts with only “All regions”. Switching anatomical language to PL, EN and LA changed the option count from **1 → 8 → 15 → 22**, ending with eight unique values. `app.js:457–464,1939–1947` appends options only when the language changes. Populate on initial load and replace the localized options while preserving the selected region.

### U2 · P2 · Turning off Slice leaves the last cap in the scene

In Chromium, enable Slice, wait for the output and uncheck Slice, then disable clipping. The canvas and one visible 3D cap remained through both actions with the stale status “252 parts · 176 open paths (amber)”. `study.js:137–157` clears the flag before `anatomy-scene.js:2672–2675` tests it. Cleanup in `sections.js:51–68` never runs on that transition. Always invalidate on disable and on plane changes, discard obsolete worker results and test toggling during a pending job.

### U3 · P2 · A captured Split preparation fails its own decoder

After a scene-level Split, `capture` returned `clipAxis = "split"` and `decodePreparation` immediately threw `Invalid preparation`. `preparations.js:12–22,56–60,97–100` rejects Freehand on capture but allows Split through to an incompatible schema. Reject the unsupported state before saving with a rejoin prompt, or version and serialize the split plane and gap. Round-trip every accepted state. This was an API-level reproduction.

### U4 · P2 · Instructor Reset can leave existing viewers clipped

At LOD1 with fascia visible, call `setClipping("x", 0.5, false)` followed by `__AV__.remoteSse.onCommand({type:"reset"})`. One X plane and 780 culled structures remained. `crates/av-server/src/session.rs:148–178` removes prior clip commands from replay. `app.js:294–305` resets visibility and dissection without removing that plane. A fresh viewer consequently receives a different scene. Share an explicit reset operation between local and remote controls. Compare two clients after Clip → Reset → reconnect, including selection, pins, visibility and clipping.

## Verification record

**Environment.** Linux x86-64 reporting AMD Ryzen 9 7950X3D, Blender 3.6.23 build `e467db79ca8c`, Rust 1.101.0, Node 22.22.1, Chromium 141.0.7390.0 with ANGLE SwiftShader. The mobile layout script used Chrome for Testing 161.0.8219.4 with SwiftShader. Z-Anatomy revision label `z-anatomy-master`, SHA-256 prefixes `e02968854562` for the ZIP and `0f9092a328b2` for TA2.csv. Existing `assets/baked` and `assets/experimental` both reported source `4065df6d3cf7`. Fresh outputs used separate temporary directories.

| Executed checks | Result |
|---|---|
| `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` | Passed |
| `cargo test --workspace` | 24 passed, 0 failed across av-bake (3), av-core (11), av-server (10) |
| `cargo build --release --locked -p av-server -p av-bake` | Passed |
| `node --check` for `web/static/*.js`, `scripts/verify_m2.mjs` through `verify_m9.mjs`, `verify_hands.mjs` and `verify_watch.mjs` | Passed, including live search, quiz, SSE, cache mismatch and LOD checks |
| `verify_m7.mjs` on existing and freshly baked publishable data | Passed on both |
| `verify_browser.mjs` | Passed WebGL, ray comparisons, rotated pin, quiz isolation, saved preparation and sections |
| `verify_xr_benchmark.mjs` | Passed plan and statistics checks plus simulated VR/MR timelines, real shard swaps, cancellation and restoration |
| `verify_practice_browser.mjs` and `verify_watch_browser.mjs` | Passed desktop and mobile Practice, Watch input and simulated VR checks, and 16 in-memory Watch captures. Disk receipt integration was disabled |
| `verify_mobile.mjs` | The first combined process reached its 360 s timeout after passing 412 × 915. The remaining profiles passed in separate runs using the same assertions for 360 × 800, 915 × 412 and 1440 × 900 |

**Positive controls.** The existing atlas passed M7 with 662,410 triangles / 8.64 MiB at LOD1 and 2,491,736 / 18.02 MiB at LOD0. Both levels had zero reported zero-area triangles, mixed-tissue triangles or missing pin anchors and a maximum anchor-to-surface distance of 0.058 mm. Pin proximity does not determine face orientation. The live M2 check decoded seven LOD1 shards in 72.3 ms of aggregate WASM decode time in one local run.

The standard WebGL run reported 9 draw calls in Studio, 9 in Lab, 24 in Theatrum and 15 for the tested Z split. Refinement reduced submitted anatomy triangles from 1,206,183 to 757,798 with identical pixels at the sampled pose. All 100 measured standard rays agreed with the reference. These checks cover an important baseline. G1–G4 exercise different face assumptions and state transitions.

**Coverage gaps.** [CI](../.github/workflows/ci.yml#L28) runs the Rust and selected Node checks. [M7](../scripts/verify_m7.mjs#L102) exits successfully without a baked manifest on a clean checkout, and the later image job does not repeat the audit after baking. Add a required full audit after extraction and baking in the release job, including G1 and R1. Run the benchmark plan checks in ordinary CI. Use small reflected, clipped, scaled and duplicate-label fixtures for pull requests, then run browser integration with real assets where available.

**Limits.** This review did not build or inspect a published OCI image, run a physical Quest session, measure GPU time or certify anatomical accuracy. The temporary probes were diagnostic and are described above. This baseline predates the implementation and verification recorded above.
