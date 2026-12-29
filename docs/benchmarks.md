# M0 Extraction & Baking Benchmarks

Measured metrics recorded from real upstream Z-Anatomy source inputs (no estimates or synthetic extrapolations).

## Environment & Input Provenance

| Property | Measured Value |
| --- | --- |
| CPU | 4 vCPUs on AMD Ryzen 9 7950X3D |
| RAM / Swap | `7.7 GiB` RAM, `0 B` swap |
| OS | Ubuntu 26.04.1 LTS (Linux `x86_64`) |
| Rust toolchain | `rustc 1.101.0` (`4fe83d837`), `cargo 1.101.0`, edition `2024` |
| Blender | `3.6.23 LTS` (`e467db79ca8c`, headless `--background --factory-startup`) |
| Upstream dataset | `Z-Anatomy/Models-of-human-anatomy` (`master` branch, fetched 2026-12-26) |
| `Z-Anatomy.zip` SHA-256 | `e029688545627bd0214b269e1063143abb580aad72b2c2445d6d8a9a0d9da736` (`86,734,957` bytes) |
| `TA2.csv` SHA-256 | `0f9092a328b27dcd15d696d9f9a4087deb229a1aad21b75876657622de835974` (`1,510,396` bytes, `7,314` rows) |
| `License.txt` SHA-256 | `5f69a4cd7087f9f254eea2ba65240f21b2d99d1abf46939608f16980ef1a1fe` (`463` bytes) |
| `Startup.blend` (unpacked) | `293 MB` (Blender `3.05` 64-bit) |

## Experimental female reconstruction (2026-12-29)

Rust release bake on Linux x86-64, AMD Ryzen 9 7950X3D, four available
logical CPUs, Z-Anatomy raw v4 from Blender 3.6.23. Source revision
`united-female/v1.10+fit.3+za.7`, combined digest
`20c83e0392e79d3261ec4a36764a15d625fa92d6e5a1a4edc284852b3639a0d6`.
The 3,874-object donor used GLB SHA-256
`08b8de92e2b0120d4c5f1ab72a2cddf3755057d693f4cd7a5a19c93b3892c831`
and metadata SHA-256
`112094b53c1d229d143d9f7321e89e396dcdb5904c30cb32d8c1286ca812f112`.
The [registration report](female-reconstruction.md#registration-diagnostics)
covers source alignment independently of compression.

| Internal systems | Triangles | Compressed bytes |
|---|---:|---:|
| LOD1 | 778,397 | 9,779,284 |
| LOD0 | 3,779,387 | 26,289,448 |

Node 22 Meshopt decode on both levels found zero degenerate triangles,
zero mixed-tissue triangles and no missing pin anchors across 2,613
structures. The greatest measured anchor distance was 0.058 mm.
The separate contour used 119,980 triangles and 509,664 bytes.
Headless Chromium exercised the catalog switch, source labels, attachment
overlay and contour at 390 × 844 and 1024 × 750 using SwiftShader.
In the assembled standing view with fascia off, a 2 mm frontal ray grid
covered X −108 through +92 mm and Y 870 through 1020 mm. The omentum
was the first selectable surface on 359 of 7,676 rays at LOD1 and 207 at
LOD0 in fit.2+za.5. Both counts were zero after refitting the linea alba.
This only checks the sampled window.

Chromium 161.0.8219.4 with SwiftShader at 390 × 844, touch enabled and DPR 1,
loaded the same fit.3+za.7 files with the client at `607ecf6` and after
the buffer changes. After all seven systems reached each level, the probe
counted each unique CPU ArrayBuffer once across fast and batched geometry
attributes and indices, local picking indices and face bounds.

| Level | Before (bytes) | After (bytes) |
|---|---:|---:|
| LOD1 | 39,640,014 | 36,265,620 |
| LOD0 | 203,853,678 | 191,048,691 |

These are retained geometry buffers. GPU allocations, textures, JavaScript
objects and transient loading peaks are excluded. Physical phone and Quest
GPU timings remain unmeasured for these changes.

## Split and Freehand checks (2026-12-29)

The same browser ran the default 2,885-structure Z-Anatomy study atlas
(`z-anatomy-master`, Blender 3.6.23, donor GLB digest above) at LOD1.
In `scripts/verify_browser.mjs` at 1366 × 768 the refined split submitted
709,136 triangles, down from 761,851 at 15 calls. Each run compared the
refined view against its own 1,039,060-triangle coarse frame with equal
pixels. In `scripts/verify_review.mjs` at 720 × 540 the second half of an
X split allocated 5,054,976 index bytes versus 7,146,804 at full capacity.

During the 864-pose Freehand sweep, steps with index updates fell from
56 to 44. The sum of dirty index ranges fell from 247,998,846 to
213,451,056 bytes. Peak dirty bytes per step fell from 6,631,188 to
6,439,734. The more conservative bounds raised the sum of triangle
counts across poses from 513,337,556 to 513,778,172 (+0.086%). These
are logical update ranges and draw counts. Driver uploads and stereo
frame times require hardware measurements.

## Atlas surface detail (2026-12-29)

On the environment and inputs above, three independent Blender 3.6.23 processes with `--factory-startup --threads 1` produced identical raw v4 geometry, metadata and translations. The GLB SHA-256 was `9a511410ee66b105daedb9e4c8a008dfcf887f8022faa524ed3ce7139475ebfa` for 3,788 objects and 6,072,148 triangles. The Oesophagus-profile dependency cycle warning remains. Before the empty-slot fix, one extraction had 312 unassigned triangles on the ethmoid. Of all mesh streams compared, only that material index stream differed.

Two release builds of the atlas with `--publishable --retain-unmatched` took 20.62 and 20.80 seconds and produced byte-identical directories. Both the standard and the optional Ultra plus Macro outputs passed `av-server --check-publishable`. The latter used the existing raw v3 selective Macro input. Both retained 2,799 catalog structures. Of 705 attachment patches, 660 linked to at least one muscle and 45 remained in the report without links. Paired ends were available for 160 muscle parts. The report also includes 256 region inputs, of which 236 contribute skin faces.

| Decoded shard set | Triangles | GLB bytes | Flow parts | Flow vertices |
|---|---:|---:|---:|---:|
| LOD1 | 662,636 | 9,759,744 | 484 | 137,712 |
| LOD0 | 2,491,753 | 20,731,044 | 484 | 470,177 |
| Exterior, on demand | 65,418 | 301,484 | 0 | 0 |

Compared with the preceding local publishable atlas, the seven LOD1 shards grew by 777,584 bytes and 347 triangles. The exterior has 33,248 vertices and eight material channels. M7 decoded both internal levels with zero degenerate triangles, zero mixed-tissue triangles and no missing pins. Pin distances had p95 0.046 mm and maximum 0.058 mm at each level. The tissue report still records 1,024 unknown material triangles among 5,568,377 input triangles.

Headless Chrome for Testing 161.0.8219.4 with SwiftShader reported 9 draw calls and 662,638 triangles in the single-camera Studio scene, and 15 calls for the tested split. The phone layout run on the pre-fix ethmoid export measured 97.7% unobstructed area at 412 × 915, 97.0% at 360 × 800 and 97.7% at 915 × 412. On the final atlas `verify_visual_detail.mjs` checked a touch viewport at 390 × 844 and a desktop viewport at 1024 × 650. It observed one exterior request across two activations, no mobile history allocation, eight desktop samples with pixel blending and release on simulated XR entry. Device GPU cost, phone thermals and physical headset pacing remain unmeasured.

The Realistic lighting check in `verify_visual_detail.mjs` measured seven additional draws and 632,734 triangles for a key-light shadow refresh at LOD1 and dissection layer 5 on desktop SwiftShader. A subsequent stationary draw reused the map. The touch profile submitted zero shadow draws. The test also compared pixels with and without shadow attenuation and checked target release on simulated XR entry.

On the same atlas and browser, the fixed 240 × 240 LOD1 shaft view in `verify_cut_surface.mjs` showed no RGB changes in 57,600 pixels during hover, after clearing hover or after simulated XR exit on either viewport. Switching from Realistic to All sides changed all 57,600 pixels by more than ten channel levels. The isolated test recorded nine calls with both the detailed and simplified cut shaders.

## Rebuilt atlas verification (2026-12-29)

The Ryzen 9 7950X3D, Blender 3.6.23 build `e467db79ca8c` and Z-Anatomy inputs listed above were used with `--factory-startup --threads 1`. Three independent processes produced byte-identical metadata, translations and geometry. Each export had 2,827 objects and 5,942,341 triangles. The raw v3 GLB SHA-256 was `21c8a73cf1acf4f312adc2ff5644418fea4bdd94b31f09c52d7d67bed9ac3204`. Blender still logged the Oesophagus-profile dependency cycle.

A publishable rebuild after a full bake with Ultra matched a fresh publishable directory byte for byte. The result retained 2,799 structures including 130 unmatched names and excluded 25. M7 checked 14 shards. There were no zero-area or mixed-tissue triangles and no missing anchors. Maximum anchor error was 0.058 mm at both levels. The tissue report still records 1,336 unclassified material triangles.

| Level | Triangles | Shard bytes | Edge-closed structures | Negative signed volume among closed | Opposite signs / closed pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| LOD1 | 662,289 | 8,982,160 | 1,056 | 0 | 0 / 413 |
| LOD0 | 2,491,725 | 18,694,656 | 1,228 | 0 | 0 / 514 |
| Ultra (separate inspection bake) | 5,459,760 | 33,281,564 | 1,405 | 0 | 0 / 606 |

The independent [orientation audit](code-review-2026-12-29.md) welded equal grid positions and required two opposite traversals of every edge. Before the source correction both acetabular and glenoid labra had negative volume after transform correction. In the raw geometry every triangle agreed with the vertex normal at its first corner. Both shells had inward normals at all six axial extrema after correcting reflection. These checks cover surface orientation, with no anatomical certification or inference about the open structures.

## Cut rendering controls (2026-12-29)

Chromium 161.0.8219.4 with ANGLE SwiftShader on the Ryzen 9 7950X3D above. The review probe used the corrected Blender 3.6.23 atlas with raw hash prefix `21c8a73cf1ac`, Studio LOD1, 1.75 m standing height and fascia hidden. Run `scripts/verify_review.mjs` as described in [study tools](study-tools.md#developer-checks). Repeat with each query parameter appended to `AV_TEST_URL`. Each pass samples the same 864 Freehand poses without a live headset.

| Configuration | Steps changing indices | Logical dirty bytes | Peak bytes per step | Sum of triangle counts over 864 poses |
| --- | ---: | ---: | ---: | ---: |
| `?cutIndex=full` | 56 | 297,551,700 | 6,711,048 | 510,573,728 |
| Default incremental updates | 56 | 247,159,668 | 6,606,186 | 510,573,728 |
| `?cutShader=simple` | 56 | 247,159,668 | 6,606,186 | 510,573,728 |

Incremental packing reduced logical update bytes by 16.9% relative to full rewrites on the same atlas with the same conservative box culling. The projected boxes reduced cumulative triangle counts from 523,488,204 with swept spheres to 510,573,728. Tighter bounds also caused two more steps to update indices. The probe checks packed index order against the original batches and tests hidden bounds during rotation.

At 1366 × 768 the Z Split test used 15 draw calls. Refinement reduced 1,033,517 coarse anatomy triangles to 757,646. Pixels before and after refinement agreed within each shader variant. The shader comparison still needs physical timing and visual review. These measurements establish CPU buffer changes and submission counts only. See the [Quest checklist](quest3-acceptance-checklist.md).

## Stage 1 — Headless Blender Extraction (`scripts/extract_z_anatomy.py`)

Opening `Startup.blend` directly in headless Blender evaluates `1,241` `SUBSURF` modifiers simultaneously and exceeds `7.4 GiB` RSS (triggering OOM on `8 GiB` VMs). Using `bpy.data.libraries.load()` under `--factory-startup`, stripping `SUBSURF`, and evaluating `946` beveled `CURVE` objects (vascular arteries/veins, peripheral nerves, bronchi) one at a time cuts peak RSS by ~10x:

| Metric | Measured Value |
| --- | --- |
| Wall time | `69 s` (`1m 09s`) |
| Peak RSS | `751.2 MB` |
| Extracted primary anatomical objects | `2,827` (`MESH` + beveled `CURVE` across 7 primary system collections) |
| Extracted raw triangles | `5,942,341` |
| `raw_geometry.glb` size | `108 MB` (`104.4 MiB` binary payload) |
| `raw_scene_meta.json` size | `1.8 MB` |
| `translations.csv` size | `959 KB` (`7,285` lines) |
| World-space Y-up bounds (meters) | `min = [-0.3354, 0.0034, -0.1311]`, `max = [0.3354, 1.7076, 0.1374]` (`height = 1.7041 m`) |
| Filtered counts | `labels_jg = 1,239`, `degenerate_markers = 436`, `non_mesh = 1,677`, `auxiliary_overlays = 1,008` |

### Verified Source Data Findings
- **Cardiovascular & peripheral nervous geometry:** `654` cardiovascular structures, `249` nervous structures, and `44` visceral structures (bronchi/ducts) are stored as beveled Blender `CURVE` objects rather than `MESH` objects and must be tessellated during extraction.
- **Polish nomenclature gap in upstream `TA2.csv` / `Translations`:** Upstream `TA2.csv` (`TA2ID;English;Latin;Français;Español;Portugues;Italiano;Parsi`) and embedded `Translations` (`English;Latin;Français;Español;Portugues`) do not currently include a Polish column despite the contributor credit in `Readme.md`. `av-bake` provides Polish system labels and core landmark fallbacks (falling back to Latin TA2 otherwise) and accepts an external Polish glossary overlay when available.

## Stage 2 — Rust Offline Baker (`av-bake --release`)

Compression format: `EXT_meshopt_compression` (`meshopt 0.7.0`) + `KHR_mesh_quantization` (`0.1 mm` `i16` positions, `i8` normalized normals, vertex-cache + vertex-fetch optimization).

### Build Summary (`--publishable` vs `--all`)

| Metric | `--publishable` | `--all` | M0 Target |
| --- | ---: | ---: | --- |
| Bake wall time (release) | `2.53 s` | `2.69 s` | — |
| Input extracted objects | `2,827` | `2,827` | — |
| Matched `TA2.csv` structures | `2,669` | `2,694` | — |
| Unmatched retained (logged in `orphans`) | `130` | `130` | Zero silent drops |
| Placeholder noise skipped (logged in `orphans`) | `3` | `3` | Zero silent drops |
| Excluded by license policy | `25` | `0` | Excludes NC + UW white matter |
| Total included structures | `2,799` | `2,824` | — |
| Raw triangles (included structures) | `5,568,377` | `5,932,933` | — |
| `LOD0` triangles (high detail) | `2,514,027` | `2,678,028` | — |
| `LOD1` triangles (Quest 3 full body) | **`636,178`** | **`676,259`** | **`<= 800,000`** (PASS) |
| `LOD0` compressed shard total | `13.97 MiB` (`EXT_meshopt` v0) | — | — |
| `LOD1` compressed shard total | **`6.32 MiB`** (`EXT_meshopt` v0) | — | **`<< 100 MB`** (PASS) |
| Full-body WASM decode time (`MeshoptDecoder 0.22`, `LOD1` / `LOD0`) | **`74.0 ms`** / **`103.9 ms`** | — | Off main thread (Web Worker) |
| `manifest.json` size | `2.7 MiB` | `2.7 MiB` | Fits in server RAM |

### Per-System Breakdown (`--publishable`)

| System (`id`) | Structures | Raw Tris | `LOD0` Tris | `LOD0` Size | `LOD1` Tris | `LOD1` Size |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `skeletal` | 277 | 603,216 | 271,298 | `1.42 MiB` | 66,333 | `0.61 MiB` |
| `connective` | 349 | 189,053 | 89,963 | `0.79 MiB` | 27,535 | `0.55 MiB` |
| `muscular` | 669 | 2,147,351 | 967,075 | `4.78 MiB` | 241,981 | `1.86 MiB` |
| `vascular` | 669 | 1,233,402 | 555,372 | `3.00 MiB` | 137,500 | `1.39 MiB` |
| `lymphatic` | 158 | 126,338 | 56,796 | `0.41 MiB` | 13,926 | `0.25 MiB` |
| `nervous` | 563 | 1,081,766 | 487,935 | `2.61 MiB` | 127,984 | `1.22 MiB` |
| `visceral` | 114 | 187,251 | 85,588 | `0.49 MiB` | 20,919 | `0.23 MiB` |
| **Total** | **2,799** | **5,568,377** | **2,514,027** | **`13.50 MiB`** | **636,178** | **`6.11 MiB`** |

### Excluded Sub-models in `--publishable` (`25` objects)
- **Inner Ear (`CC-BY-NC-SA-4.0`, University of Dundee):** `Cochlea.l`, `Cochlea.r`, `Vestibule.l`, `Vestibule.r` (`4` objects).
- **Kidney (`CC-BY-NC-4.0`, Lissie Cowley):** `Kidney.l`, `Kidney.r`, `Renal pelvis.l`, `Renal pelvis.r`, `Intrarenal arteries/veins of left/right kidney` (`8` objects).
- **White Matter (`UNSPECIFIED-THIRD-PARTY`, University of Washington):** `Corpus callosum`, `Anterior/Posterior/Hippocampal commissure`, `Anterior/Lateral corticospinal tract`, `Stria medullaris thalami.l/.r`, `Stria terminalis.l/.r`, `White matter of spinal cord`, `White matter of telencephalon.l/.r` (`13` objects).

## Stage 3 — Backend Catalog & Asset Server (`av-server --release`, M1)

Measured against the baked `--publishable` dataset (`2,799` structures, `7` systems, `14` compressed `.glb` shards):

| Metric | Measured Value | M1 Target |
| --- | ---: | --- |
| Manifest parse + index build | `3.86 ms` | — |
| Total startup to listening socket | **`10.39 ms`** | **`< 200 ms`** (PASS) |
| `/api/v1/structures/search` latency (`Server-Timing`) | **`0.50–0.78 ms`** | **`< 5 ms`** (PASS) |
| `/api/v1/manifest` payload (raw / gzip / brotli) | `1.74 MiB` / `244 KiB` / `230 KiB` | — |
| `/assets/baked/shards/*.glb` cache headers | `public, max-age=31536000, immutable` + `nosniff` | Immutable caching (PASS) |

## Experimental inspection bake (2026-12-26)

A local release bake on AMD Ryzen 9 7950X3D with Blender 3.6.23 and the Z-Anatomy master export took 5.18 s for the baker stage. The [inspection configuration](study-tools.md#optional-detail-levels) retained 2,799 structures (2,669 matched, 130 unmatched) and excluded 25. Base LOD0 contained 2,491,736 triangles at 18.02 MiB and LOD1 contained 662,410 triangles at 8.64 MiB. These totals exclude the extra Ultra and Macro shards. This measurement predates final client integration.

## Stage 4 — Clipping Plane CPU/GPU Optimization Profile (2026-12-26)

Measured on the live `2,799`-structure `--publishable` dataset (`662,410` `LOD1` triangles across 7 systems) before vs after eliminating per-frame material/picker mutations, restricting `DoubleSide` off fine vessels/nerves/lymphatics, injecting a `!gl_FrontFacing` early-exit interior shader, and adding debounced coarse CPU bounding-sphere culling:

| Metric | Before | After |
| --- | ---: | ---: |
| Material `.clippingPlanes` / `.side` mutations per 120-frame freehand sweep | `120 × 14` (`1,680`) | **`1 × 14`** (on enable only; `0` during sweep) |
| `picker.markDirty()` invalidations per 120-frame freehand sweep | `120` (forced full CPU raycast every frame) | **`0`** during sweep |
| Fine micro-fragment systems (`vascular`, `nervous`, `lymphatic`) under clip | `DoubleSide` (`292,090` tris = `44.1%` doubled) | **`FrontSide`** (`0%` backface overdraw) |
| Solid interior cut backfaces (`skeletal`, `muscular`, `visceral`, `connective`) | Full PBR + 4 lights + Fresnel + noise | **`!gl_FrontFacing` early-exit** (1 palette fetch, `0` PBR lighting) |
| Coarse CPU sphere culling time (`2,799` structures) | `n/a` (`0%` culled) | **`0.005–0.129 ms`** (`2.5 cm` / `2.5°` debounced) |
| Culled structures — Axial mid-cut (`y = 0.5`) / lower (`y = 0.3`) / upper (`y = 0.7`) | `0` (`0%`) | **`1,793` (`64.1%`)** / **`2,307` (`82.4%`)** / **`1,282` (`45.8%`)** |
| Culled structures — Sagittal (`x = 0.5`) / Coronal (`z = 0.5`) | `0` (`0%`) | **`780` (`27.9%`)** / **`723` (`25.8%`)** |
| MR depth-only hand occluder geometry (`XRHand`) | Not implemented (`renderOrder = 94` CGI overlay) | **`3` `InstancedMesh` draws** (`renderOrder = -10`, `colorWrite: false, depthWrite: true`) |

## Split rendering and room draw order (2026-12-27)

Tested on AMD Ryzen 9 7950X3D, headless Chromium 141.0.7390.0 with ANGLE SwiftShader, Three.js r184, Z-Anatomy `z-anatomy-master` (`publishable`, Blender 3.6.23, source SHA-256 `4065df6d3cf78aea7fbc4d3f8eb2004a2ada94ae3519c14edae56419d1755f78`). Counts below are submitted anatomy triangles for one camera in Studio with all seven systems and fascia visible, no selection, and 662,410 assembled LOD1 triangles. They exclude the grid and shadow. Compare commit `a711a69` with the completed split refinement. The first three cuts pass through body-local (0, 0.85, 0) m. The oblique cut passes through (0, 1.25, 0) m.

| Plane normal | Previous split | Refined split | Reduction |
| --- | ---: | ---: | ---: |
| (1, 0, 0) | 1,130,613 | 779,041 | 31.1% |
| (0, 1, 0) | 770,142 | 674,786 | 12.4% |
| (0, 0, 1) | 1,171,726 | 757,798 | 35.3% |
| (1, 1, -1) | 898,665 | 686,697 | 23.6% |

In a separate 720 × 540 WebGL check with XR material settings, each of the four cuts at LOD1 and LOD0 produced identical RGBA bytes before and after triangle refinement at a fixed 0.44 m local gap. This compares the two stages of the new renderer. The initial sphere pass now includes an 8 mm margin, so its counts can exceed the old baseline. For example, the new initial Z cut at LOD1 submits 1,206,183 triangles. The subsequent refinement retains 757,798. A mid-cut swap to LOD0 on the oblique plane and a fresh cut at that LOD both submitted 2,571,796 triangles.

Run `scripts/verify_browser.mjs` as described in [study tools](study-tools.md#developer-checks) for the Z cut, pixel comparison, X-Ray switch, rejoin and picking regression. The 1366 × 768 browser run submitted 15 calls for the split in normal and X-Ray, and 9 calls for the assembled Studio scene. The Lab and Theatrum opaque room draws followed the anatomy in a separate render-order trace. These tests do not measure Quest GPU time or stereo frame pacing.

## Android Watch playback (2026-12-27)

Samsung SM-S918B, Android Chrome, portrait fullscreen, 411 × 882 CSS pixels and an 822 × 1764 drawing buffer. The mounted experimental atlas uses Z-Anatomy `z-anatomy-master`, Blender 3.6.23 and the publishable source revision listed above. The Full closing sequence ran in Polish with `text-voice`, six Ultra systems and Macro viscera. A temporary browser probe sampled `performance.now()` in animation frame callbacks during presentation. FPS is the number of intervals divided by elapsed time. These measurements cover a single preview.

| Segment | Elapsed (s) | Frame intervals | FPS | p95 (ms) |
|---|---:|---:|---:|---:|
| Gallery including both zooms | 19.00 | 939 | 49.4 | 35 |
| Gallery at maximum zoom | 12.51 | 662 | 52.9 | 34 |
| Radial turn | 12.00 | 282 | 23.5 | 52 |

During the close pass, system frustum culling reduced the submitted triangle count to between 314,663 and 3,625,625. Radial submitted all 5,274,820 triangles throughout the turn.

A separate Quick run on the same phone kept the viewport, drawing buffer and visual viewport scale constant across 3,935 callbacks. Presentation averaged 55.8 FPS for Gallery, 23.7 FPS for Radial and 14.7 FPS for Split. The probe recorded a 118 ms p95 interval for Split. This run used in-app PNG capture and numerical sampling only. Scaled remote screen previews may affect the observed display.

## Quest 3 follow-up (2026-12-27)

Session `6b883141` contained 448 snapshots on Adreno 740. The following comparisons use periodic snapshots at 72 Hz, 3360 × 1760, assembled LOD1, shader quality 0, scale 1, horizontal model distance below 0.60 m and gaze angle below 50°. FPS and frame time are separate arithmetic means of the reported windows. Snapshots do not measure compositor timing or GPU execution time.

| Mode | Samples | Mean FPS | Mean frame time (ms) |
| --- | ---: | ---: | ---: |
| VR Lab Perf normal | 13 | 69.9 | 14.33 |
| VR Lab Perf Ghost Skeleton | 9 | 69.8 | 14.38 |
| VR Lab Perf X-Ray | 5 | 69.2 | 14.50 |
| VR Lab Perf Freehand | 25 | 53.1 | 19.69 |
| MR Auto Split Depth | 3 | 30.0 | 33.33 |
| MR Auto Split Off | 2 | 40.5 | 24.55 |
| MR Auto Split HandsOnly | 2 | 38.5 | 26.05 |
| MR Auto Split RoomMesh | 1 | 30.0 | 33.00 |

The previous session `83100856` averaged 41.4 FPS in VR Studio Auto X-Ray (5 samples) under the same distance and gaze limits. Room and profile differed. The new MR session only exercised Off during Split. Small samples and head motion prevent isolating depth cost. Outside the table filters, the first MR split snapshot recorded a 666.2 ms maximum CPU-side render call. The log does not identify which part of the call stalled.

The High readings predate the XR loader fix. With fascia hidden, a Chromium test on the above atlas counted 1,265,118 submitted anatomy triangles across two views at LOD1, 1,655,288 with only the skeleton upgraded and 4,792,714 at full LOD0 (twice the visible index counts divided by three). The change in Quest snapshots 106–107 was 390,170 triangles, exactly the skeletal delta. Suspending window animation callbacks in Chromium reproduced a stall after the first mount. With simulated XR callbacks, all seven upgrades completed while window callbacks remained suspended. Full LOD0 pacing still requires physical verification.
