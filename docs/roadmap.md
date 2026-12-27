# Development roadmap

Follow a milestone-driven, measurement-first execution strategy. Every milestone must end with reproducible verification and updated documentation. Automated browser checks validate logic, APIs, and WebGL pipelines; physical Meta Quest 3 comfort and stereo frame pacing are tracked separately in [quest3-acceptance-checklist.md](quest3-acceptance-checklist.md).

The [experimental study tools](study-tools.md) implementation is available for evaluation. Final regression and on-device acceptance remain pending.

---

## M0 — Workspace Bootstrap, Z-Anatomy Extraction & Rust Baker

**Goal:** Establish the repository layout, inspect real `Z-Anatomy.zip` and `TA2.csv` inputs, and produce deterministic, license-filtered, Meshopt-compressed anatomical shards with precomputed explosion vectors.

### Deliverables
- Organize docs under `docs/` and initialize the Rust 2024 Cargo workspace (`crates/av-core`, `crates/av-bake`, `crates/av-server` skeleton).
- Implement `scripts/extract_z_anatomy.py` (minimal headless Blender CLI exporter preserving `extras.za_name`, collection paths, world-space flattened geometry, and filtering `.j`/`.g` labels and degenerate markers).
- Implement `av-core` data types (TA2 tree, multilingual search normalization, laterality parsing, 2-stage explosion math).
- Implement `av-bake` CLI:
  - Join extracted meshes to `TA2.csv` (LA/PL/EN) and emit an orphan/mismatch report.
  - Enforce `--publishable` license filtering (excluding NC components and unlicensed white matter) and generate `ATTRIBUTIONS.md`.
  - Generate bounding-box-aware `LOD0` (high detail) and `LOD1` (Quest 3 full-body target) shards per anatomical system with `EXT_meshopt_compression` + `KHR_mesh_quantization`.
  - Compute global and local drill-down explosion vectors and write `manifest.json` + `build_report.json`.
- Deterministic synthetic unit test fixtures (no large upstream files required for `cargo test`).
- Benchmark report in `docs/benchmarks.md` (raw vs baked byte sizes, triangle counts per system, LOD0/LOD1 ratios, unmatched count, bake wall time).

### Acceptance criteria
- `cargo test` passes on synthetic fixtures without external downloads.
- Full Z-Anatomy bake completes cleanly in both `--publishable` and `--all` modes with zero silent drops.
- Total `LOD1` full-body triangle budget fits comfortably within Quest 3 stereo target (`<= 800k` visible triangles, compressed shard payload well under `100 MB`).

---

## M1 — Backend Catalog, Asset Server & Local HTTPS

**Goal:** Serve the baked manifest, multilingual TA2 search API, immutable compressed `.glb` shards, and static frontend from a single Rust binary behind trusted local HTTPS.

### Deliverables
- `av-server` built on Laravel Rust + Axum + Tokio.
- In-memory manifest loader and diacritic-insensitive search index (Latin, Polish, English, TA2 codes).
- Endpoints: `/health`, `/api/v1/build`, `/api/v1/manifest`, `/api/v1/systems`, `/api/v1/structures/search`, `/api/v1/structures/{id}`, and immutable cached `/assets/baked/*` serving.
- `scripts/run-https-proxy.sh` (Caddy + `mkcert` / local CA) modeled on `flight-shadow`.
- API integration tests verifying search accuracy (including Polish diacritics), hierarchy queries, and cache headers.

### Acceptance criteria
- `av-server` starts in `< 200 ms`, serves search queries in `< 5 ms`, and delivers static `web/` + `.glb` shards cleanly over HTTPS.

---

## M2 — Desktop 3D Atlas & Dissection Engine (`web/`)

**Goal:** Deliver a complete desktop browser viewer using locally vendored A-Frame `1.7.0` / Three.js `r173` and `The Mechanics` UI, validating the batched GPU pipeline and all dissection mechanics before VR integration.

### Deliverables
- Native ES module client (`web/index.html`, `web/static/{api,worker-loader,anatomy-scene,dissection,ui,app}.js`) styled with `The Mechanics`.
- Web Worker shard loader with `MeshoptDecoder` WASM (non-blocking incremental system loading).
- `THREE.BatchedMesh` renderer per anatomical system with verified draw-call count (`< 50` for full body).
- Interactive features:
  - System visibility toggles and regional presets.
  - Multilingual search (LA/PL/EN) and structure inspector panel (TA2 code, names, hierarchy breadcrumbs, description, attribution).
  - Raycast picking with hover highlight, selection, `Isolate`, `Hide`, and `Ghost Others`.
  - Continuous `Radial Explode` slider (`0–100%`) and `System Spread` mode.
  - Interactive axis-aligned clipping plane.
- Headless Chromium automated verification script (zero console errors, draw calls, GPU memory, search/pick/explode checks) + validation screenshots in `docs/m2-validation.md`.

### Acceptance criteria
- Full body loads cleanly in desktop browser with `< 50` draw calls, zero console errors, smooth `Explode`/`System Spread` matrix updates without geometry rebuilds, and verified picking accuracy against `TA2` records.

---

## M3 — Meta Quest 3 Immersive VR (`immersive-vr`)

**Goal:** Bring the full atlas into stereoscopic WebXR on Meta Quest 3 with the 3-panel spatial cockpit, Touch Plus controller ergonomics, and adaptive 72 Hz quality controls.

### Deliverables
- Seamless Desktop ↔ VR transition (`onEnterVr` hides desktop DOM, anchors `1:1` body at comfortable inspection distance, reveals 3 curved canvas spatial panels and dual laser beams).
- Three curved spatial panels (`nav`, `ctrl`, `info`) with exact ray termination and label occlusion behind nearer panels:
  - `nav`: on-panel A–Z VR search keyboard (LA/PL/EN), system toggles, region presets.
  - `ctrl`: dissection mode switcher, draggable `Explode` slider, `Clip Plane` toggle, `VR/MR` mode switch, quality presets (`Auto 72Hz`, `High`, `Balanced`, `Perf`), `Recenter`, `Exit`.
  - `info`: live `72 Hz (13.9 ms)` frame budget bar + telemetry + Selected Structure Inspector (`Isolate`, `Hide`, `Ghost Others`, `Drill-down`).
- Full Touch Plus controller bindings:
  - Left Stick smooth locomotion; Right Stick `±30°` snap-turn + vertical elevator.
  - Left Grip 1-hand grab & reposition; Both Grips continuous 2-hand scaling.
  - Both Triggers in open space for continuous 2-hand explosion sculpting.
  - `A` recenter panels, `B` toggle/reset explode, `X` cycle visual mode (`Normal` / `Ghost Skeleton` / `X-Ray`), `Y` cycle UI visibility.
- `Auto 72Hz` rolling frame-time controller switching DPR and `LOD0`/`LOD1` smoothly.
- Simulated WebXR automated checks documented in `docs/vr-quest3.md`; physical headset items logged in `docs/quest3-acceptance-checklist.md`.

### Acceptance criteria
- Automated WebXR lifecycle, VR keyboard search, Touch Plus gesture math, and quality-step checks pass with zero console errors.
- Ready for first physical Meta Quest 3 acceptance run.

---

## M4 — Mixed Reality Passthrough (`immersive-ar`), Freehand Clipping & Focus Drill-down

**Goal:** Enable room-scale `1:1` anatomy in Mixed Reality passthrough, freehand controller cross-sectioning, and scaled-up organ drill-down.

### Deliverables
- One-tap `VR` ↔ `MR (Passthrough)` switching (`immersive-vr` vs `immersive-ar` with transparent clear color and hidden studio floor/backdrop).
- Freehand 3D clipping plane bound directly to the left Touch Plus controller pose (with freeze/unfreeze toggle and visual cut-frame indicator).
- **Focus Drill-down:** selecting a composite structure/region hides or ghosts the rest of the body, scales the target cleanly in front of the user, swaps in `LOD0` detail if available, and switches explosion vectors to `explode_local`.

### Acceptance criteria
- Clean passthrough entry/exit, non-blocking `LOD0` upgrade on drill-down, and accurate oblique cross-sectioning without z-fighting or framerate collapse.

---

## M5 — 3D Pin Quizzes ("Egzamin szpilkowy") & Remote Instructor SSE

**Goal:** Deliver interactive anatomical self-testing directly in Desktop/VR/MR plus live desktop-to-headset session control.

### Deliverables
- Quiz engine (`av-core` + `av-server` `/api/v1/quiz/*`):
  - **Identify the Pin** (3D pin marker on target structure + multiple-choice LA/PL/EN answers).
  - **Find the Structure** (prompted TA2 name → laser-pick target in 3D with progressive hint system).
  - System/region/language filters and session score summary.
- Spatial VR quiz panel integration (zero desktop keyboard needed).
- Optional SSE remote control channel (`/api/v1/session/{code}/events` & `/command`) allowing a desktop browser to highlight structures, adjust explosion/layers, or push quiz pins live into a connected headset.

### Acceptance criteria
- End-to-end automated tests for quiz generation/scoring and SSE command delivery; full physical Quest 3 acceptance pass completed across M3–M5.

---

## M6 — Rendering & WebXR Stabilization

**Goal:** Synchronize the runtime frame loop with WebXR, decouple Desktop vs VR/MR quality policies, accelerate raycast picking, consolidate Theatrum draw calls, halve X-Ray geometry cost, and guarantee cache-safe shard URLs.

### Deliverables
- Single A-Frame `av-frame-driver` (`tick`/`tock`) replacing standalone `requestAnimationFrame`, with raw cadence telemetry (`p50`/`p95`/`p99`, long frames) and clean window resets on XR transitions.
- Decoupled Desktop (`native` / `high` / `balanced`, zero 60 Hz auto-degrade) vs VR/MR (`auto` / `high` / `balanced` / `perf`, session refresh rate, foveation, `uShaderQuality`, vsync-aware upward probing with anti-oscillation backoff) + generational `LodQueueCoordinator`.
- Two-level AABB `AnatomyPicker` (`web/static/picking.js`) + depth-compared VR panel vs anatomy raycasting, deferred `pendingPick` on `triggerup`, laser throttling, head-pivot snap-turn, full XR exit reset, and full-matrix axial clipping plane sync.
- Static geometry merge by material in `theatrum.js` (`~92 -> ~15 DC`), radial contact shadow, single-pass FrontSide Fresnel X-Ray, and SHA-256 content-addressed shard URLs (`?v=<hash>`) with server-side `409 Conflict` mismatch protection.

---

## M7 — Tissue Material Pipeline, Clean Geometry & Surface Pin Anchors

**Goal:** Recover all per-face Blender material assignments from `Startup.blend` into a zero-extra-draw-call GPU tissue pipeline with clean post-quantization geometry, 3 instant palettes, surface-hugging quiz pin anchors, and offline AO/curvature/PCA surface detail.

### Deliverables
- Raw contract v2 in `scripts/extract_z_anatomy.py` emitting per-triangle `u16` material slot indices in a binary `bufferView` + per-object slot names (keeping Python strictly a raw dumper).
- Rust `av-core::tissue` (`TissueKind` 24 visual tissue classes), per-seam vertex splitting, boundary-preserving Meshopt simplification, `i64` post-quantization degenerate triangle removal, `_AV_TISSUE` (`u8x4`) Meshopt-compressed GPU attribute, and per-LOD surface `pin_anchors`.
- `web/static/materials.js` shared `DataTexture` tissue shader supporting `Realistic`, `Educational Atlas`, and `System Colors` palettes at 8 anatomy draw calls plus high-contrast cyan Fresnel selection highlight.
- Offline vertex AO, discrete mean curvature, and PCA longitudinal fiber basis staged cleanly with A/B switches.

---

## M8 — Interactive Dissection & Quiz Exam Hygiene

**Goal:** Enable direct organ grabbing/inspection, layered peeling with Undo/Redo, regional local explosion, dynamic non-overlapping Spread, anatomical table poses, and spoiler-free exam mode.

### Deliverables
- Shared structure-ID dissection state (`dissection-history.js`) surviving LOD transitions with 100-step Undo/Redo, Peeling, and structure Locking.
- Direct Organ Grab (`handToPart` world-space attachment onto `BatchedMesh` per-instance `Matrix4` overrides) with `Return Organ` / `Return All`.
- Separate `dissection_layer` (preserving legacy `layer_depth` compatibility), Local Explode with guide lines, Gallery/Carousel dynamic Spread, and Standing / Supine / Prone poses anchored to the Theatrum dissection table.
- Spoiler-free Quiz Exam Mode blocking hover tooltips, inspector names, and floating labels during active questions.

---

## M9 — Educational Atlas & Desktop Ergonomics

**Goal:** Expand Polish TA2 coverage and structured educational cards (function, attachments, innervation, vascularization, verified citations), streamline desktop layout, add user preset export/import, section-anatomy prototyping, and L/R comparative views.

---

## M10 — Immersive Environments, Hand Tracking & Multi-User Sessions

**Goal:** Deliver light-baked Theatrum / modern lab environments, wrist-docked VR controls and optional hand tracking, role-authorized / rate-limited Remote Instructor sessions, and separate dataset tracks (female anatomy, cardiac phases, CT/MRI registration).
