# Meta Quest 3 Immersive VR, MR, Quizzes & Remote SSE (M3–M5)

Automated checks verify VR state machines, keyboard search, Touch Plus gesture math, and `Auto 72Hz` quality stepping. All physical stereoscopic comfort, optical legibility, and real Quest 3 compositor frame pacing checks are tracked separately in [quest3-acceptance-checklist.md](quest3-acceptance-checklist.md).

## 1. Seamless Desktop ↔ VR Lifecycle

- Entering VR (`enter-vr` event on `#av-scene`):
  - Hides the desktop HTML overlay (`#ui-layer`).
  - Resets `#rig` to `(0, 0, 0)` and anchors the `1:1` life-scale human body (`1.704 m` standing height, feet at `y = 0`) at `1.55 m` directly ahead (`z = -1.55`).
  - Reveals the 3-panel curved spatial cockpit (`nav`, `ctrl`, `info`) and dual interaction lasers (`left` amber `#fbbf24`, `right` cyan `#38bdf8`).
- Exiting VR (`exit-vr`):
  - Hides all spatial panels, laser beams, reticles, and toasts; restores desktop `#ui-layer` and origin pose cleanly.

## 2. Three-Panel Spatial Cockpit (`web/static/vr-panels.js`)

Modeled on FlightShadow's Quest 3 panel discipline:
- **100% opaque `THREE.CanvasTexture` materials** (`transparent: false, depthTest: true, depthWrite: true`) prevent Quest 3 stereo premultiplied-alpha shimmer and guarantee hardware depth occlusion of world-space selection labels behind nearer panels.
- **Exact ray termination:** controller rays intersect panel meshes before anatomy batches and stop cleanly at the hit reticle without passing through panels.
- **Draggable panel headers:** grabbing any panel header moves it freely in 3D while keeping a roll-free observer-facing orientation (`computeObserverFacingLocalQuat`).
- **Panels:**
  - **`nav` (left `-38°`):** Language switcher (`LA`/`PL`/`EN`), on-panel A–Z VR search keyboard, live clickable search results, 7 anatomical system toggles, regional focus presets.
  - **`ctrl` (lower center console `0°`, tilted gently up):** Dissection modes (`Assembled`, `Radial Explode`, `System Spread`), draggable `Explode` slider (`0–100%`), `Clip Plane` (`Off`/`X`/`Y`/`Z`), `Visual` mode toggle, `VR / MR` hook (M4), quality profile (`Auto 72Hz`, `High`, `Balanced`, `Perf`), `Recenter (A)`, `Reset Body`, `Exit VR`.
  - **`info` (right `+38°`):** Live `72 Hz (13.9 ms)` frame-budget bar, `DC` / `TRIS` / `SCALE` / `LOD` / `DPR` / `WEBGL_multi_draw` telemetry, and Selected Structure Inspector (`Isolate`, `Hide`, `Ghost Others`, `Drill-down`, provenance/license).

## 3. Touch Plus Controller Bindings (`web/static/vr-controls.js`)

| Input | Action |
| --- | --- |
| Left Stick | Smooth locomotion relative to head yaw (`0.20` deadzone) |
| Right Stick Left/Right | `±30°` discrete snap-turn (with hysteresis latch) |
| Right Stick Up/Down | Vertical elevator (`-0.4 m` to `+2.2 m`) |
| Trigger (on panel) | Click button, type on A–Z keyboard, drag slider, or grab panel header |
| Trigger (on anatomy) | Laser-pick structure via `THREE.BatchedMesh` `intersection.batchId` |
| Left Grip (open space) | 1-hand grab & reposition body |
| Both Grips (open space) | Continuous 2-hand scaling (`0.35×` ↔ `5.0×`) around midpoint |
| Both Triggers (open space) | Continuous 2-hand radial explosion sculpting (`0% ↔ 100%`) |
| `A` button | Recenter 3 spatial panels in front of viewer |
| `B` button | Toggle / reset radial explosion (`0% ↔ 55%`) |
| `X` button | Cycle visual mode (`Normal` → `Ghost Skeleton` → `X-Ray`) |
| `Y` button | Cycle UI visibility (`Panels` → `Beams Only` → `Clean`) |

## 4. `Auto 72Hz` Adaptive Quality Controller (`web/static/vr-logic.js`)

The client requests 72 Hz when supported and uses the reported session rate to set the frame budget. Auto tracks up to 60 frame intervals, starting at Balanced (LOD1, foveation 0.9). Sustained pressure increases foveation to 1.0. After 3.5–4.5 seconds of stable pacing, Auto can probe the next tier, up to High (LOD0, foveation 0.85). A failed probe triggers a 15-second cooldown. The desktop pixel ratio setting does not resize the active XR framebuffer.

Successive shard mounts yield to the active XR session's animation frame. A session ending during a wait releases the loader to recheck the requested generation. In telemetry, `lod` is the requested base level, `mountedLods` reports the actual level per system, and `pendingLods` lists systems still loading. Check all three before comparing profiles, especially when inspecting a drill-down.

Procedural tissue micro-detail stays disabled in XR, including High. X-Ray, Ghost Skeleton and Ghost Others use single-pass Lambert shading for transparent layers in XR and restore the desktop PBR materials on exit. Both paths use the same Fresnel opacity. Opaque Lab and Theatrum meshes draw after opaque anatomy and panels to allow depth rejection of covered room surfaces.

For a controlled cutting comparison, use the same pose, browser, refresh rate and Balanced quality. Compare the default incremental index updates and PBR cut surface against `?cutIndex=full` and `?cutShader=simple` in separate runs. The first rewrites the full active index range on rebuild. The second uses a single diffuse light on cut front faces with the same palette, clipping and interior policy. Use the same Split and Freehand views in each run.

Telemetry records `cutIndex`, `cutShader`, `buildCommit`, `atlasSource` and the manifest SHA-256 for each mounted LOD in `shardHashes`. Use a clean checkout and restart the server after changing the build. Index rebuild count, logical changed bytes and CPU milliseconds accumulate in `indexRebuilds`, `indexBytes` and `indexCpuMs`. The `indexBytesAvg/Max` and `indexCpuAvg/Max` fields summarize changes per render submission in each logging interval. GPU transfer and GPU time require separate instrumentation.

Use `?mrDepth=off` to request a control session without depth sensing. With the normal request, the application prepass owns depth writes and suppresses the bundled renderer’s automatic depth mesh until session exit. Incomplete stereo frames fall back for both eyes. Compare changes in the cumulative per-eye `depthDraws` counters during a stage and check `depthLive` and enabled features.

To cancel a benchmark with hand tracking, release the Start pinch and hold a new index pinch with either hand for one second. This works during countdown, loading and movement. Disconnecting the right controller also stops the benchmark.

XR Auto starts at Balanced (LOD1, foveation 0.9). Its lower step is Perf (LOD1, 1.0) and its upper probe is High (LOD0, 0.85). Active XR sessions do not change desktop pixel ratio.

### On-device performance test

Enter VR or MR on the headset. On the right **Telemetry & Inspector** panel, choose **Debug → Start VR test** or **Start MR test**. Finish any quiz, drill-down, grab or open split first. Look straight ahead during the four-second countdown and stay seated or standing in place. The test locks its reference position and heading once. It moves the atlas relative to that point, including vertical adjustment for seated close-ups. The browser continues to track the real headset, controllers and hands. Turning away changes the measured workload.

Run each mode separately. The center control panel hides during the test to keep the lower body visible. The right panel remains available for progress and cancellation. The times below exclude extra waits for assets.

| Session | Stages | Approximate duration | Matched views |
|---|---:|---:|---|
| VR | 15 | 3 min 11 s | Head close-up in Studio, Lab and Theatrum |
| MR | 19 | 3 min 55 s | Head close-up and the same split cut with Depth, Off, Hands and Mesh |

Both runs include a full-body view, a 360° turn, Ghost Skeleton, X-Ray, progressive chest peeling, radial explosion, System Spread, freehand clipping and a split. The test uses Balanced with a 1.75 m standing model, all systems visible and fascia hidden. It finishes with Perf, High and Auto close-ups. Auto may change tiers during measurement. MR uses the session's available features. Check `depthLive`, `hands`, `roomMeshes` and `roomPlanes` before interpreting a requested occlusion mode.

Press **B**, squeeze either trigger or select **Stop test** to cancel. Hiding or ending the session also stops the run. The test restores the previous scene, clipping, quality profile and occlusion setting. It ignores remote commands during the run. The panel shows the five slowest completed stages and warns about telemetry upload failures.

The normal telemetry endpoint receives each run. Set `AV_TELEMETRY_LOG=logs/telemetry.jsonl` when starting the server for file persistence. Recent samples are also available at `GET /api/v1/telemetry/recent?sid=<session-id>&n=300`. Group records by `testRun`, then order by `seq`. Each stage has a `testStep` and separate `test-settle`, `test-measure` and `test-result` events. Allow at least three seconds for transitions and 1.5 seconds of ready geometry before measurement. A load still pending after 30 seconds stops the run. Check `test-end` for `testReason` and `testCompleted`. Interrupted stages have no result.

Use `testStats` on each `test-result` for whole-stage FPS, frame count, duration and frame interval percentiles in milliseconds. `overBudget` counts intervals longer than 108% of the target frame period. These are application frame intervals. Physical checks still cover compositor pacing, tracking jitter and comfort. The regular top-level telemetry fields retain their shorter sampling windows.

`node scripts/verify_xr_benchmark.mjs` checks the plans and statistics. With `AV_TEST_URL`, `AV_CHROME` and `AV_PLAYWRIGHT` configured it also runs both accelerated timelines in Chromium with a simulated session, real atlas shards and intercepted telemetry.

## 5. Automated M3 Verification Results

Executed via `scripts/verify_m3.mjs` against live `./target/release/av-server`:
- ES module syntax across `vr-logic.js`, `vr-panels.js`, `vr-controls.js`, `anatomy-scene.js`, `app.js`: **PASS**
- `Auto 72Hz` step-down under load (`17.5 ms`) and hysteresis recovery (`8.5 ms`): **PASS**
- Touch Plus locomotion deadzone, `±30°` snap-turn latch, elevator, 2-hand scaling clamps, 2-hand explosion sculpting, `X`/`Y` cycles, curved 3-panel layout symmetry: **PASS**
- On-panel A–Z VR keyboard search against live `/api/v1/structures/search` (`kosc udowa` → `Kość udowa`, `sternum` → `Sternum`): **PASS**
- Live HTTP `200 OK` delivery for all VR modules: **PASS**

## 6. Mixed Reality Passthrough, Real-World Depth Occlusion, Central Pivot & Floor Calibration (M4)

- **WebXR Session Feature Request & Live `XR CAPABILITIES` Diagnostics:**
  - Both `<a-scene webxr="...">` and the tiered AR entry wrapper (`buildMrSessionInitTiers()` in `web/static/mr-occlusion.js`) request `requiredFeatures: ["local-floor"]` and `optionalFeatures: ["local-floor", "unbounded", "hand-tracking", "depth-sensing", "mesh-detection", "plane-detection", "hit-test"]` (explicitly omitting `"bounded-floor"` in `immersive-ar` so Meta Quest 3 enables boundaryless MR walking instead of looping the Guardian boundary dialog, while keeping `"bounded-floor"` for `immersive-vr`) with `depthSensing: { usagePreference: ["gpu-optimized", "cpu-optimized"], dataFormatPreference: ["luminance-alpha", "float32", "unsigned-short"] }`, falling back gracefully if a browser rejects GPU depth or optional features.
  - The right VR/MR telemetry panel (`info`) displays a live **`XR CAPABILITIES`** readout from the active `XRSession` / `XRFrame`:
    - `Hands: ACTIVE (N) / IDLE (0) / UNSUPPORTED`
    - `Depth Occl: GPU / CPU / WAIT / OFF / UNSUPPORTED`
    - `Room Mesh: N meshes / UNSUPPORTED`
    - `Ref Space` (`local-floor`), active standing height in meters, and calibrated floor trim offset (`±cm`).
- **Real Physical Occlusion in MR (`web/static/mr-occlusion.js`, `web/static/vr-hands.js`):**
  - **WebXR Depth Sensing (primary):** runs a lightweight 2-triangle per-eye hardware depth pre-pass (`renderOrder = -12`, `colorWrite: false, depthWrite: true, depthFunc: AlwaysDepth`) supporting both `gpu-optimized` (`XRWebGLBinding.getDepthInformation`, linear & hyperbolic finite/infinite far) and `cpu-optimized` (`XRFrame.getDepthInformation`) depth buffers with a `+2.5 cm` anti-shimmer bias. Real furniture (piano, desk, walls) AND real hands (even while holding Touch Plus controllers) occlude farther virtual anatomy with zero `discard` penalty inside PBR anatomy shaders.
  - **WebXR Room Mesh / Plane Occlusion (`mesh-detection` / `plane-detection`):** builds depth-only room occluders (`renderOrder = -10`) updated strictly on `lastChangedTime` changes, with a 3-second **`Room Wire`** verification toggle on `ctrl`.
  - **`XRHand` Depth Occluders (fallback / `HandsOnly` mode):** 3 lightweight `InstancedMesh` depth-only occluders (joints, phalanges, palm hulls) at `renderOrder = -10` whenever `Env Occlusion` is set to `HandsOnly` or depth sensing is unavailable.
  - Toggleable directly on the MR control panel: **`Occl:Depth` → `Occl:RoomMesh` → `Occl:HandsOnly` → `Occl:Off`**.
- **Canonical Central-Axis Rotation Pivot & `1.75 m` Standing Height Normalization:**
  - `computeCanonicalAnatomyPivot()` computes `(pivotX, pivotZ)` from the **skeletal system** bounding box midpoint and `pivotY` from the full-body lowest foot vertex (`bbox_min.y = 0.0034 m`, raw baked height `1.7041 m`).
  - All inner anatomy meshes live inside `pivotGroup` offset by `(-pivotX, -pivotY, -pivotZ)` and scaled uniformly to **`1.75 m`** by default (selectable in Settings and VR/MR `ctrl` panel: `1.65 m` / `1.75 m` / `1.85 m` / `Raw`). All user rotation, grabbing, scaling, and floor placement operate exclusively on `#anatomy-root`, ensuring `180°` yaw rotation spins cleanly through the central vertical spine/pelvis axis (`< 1 cm` drift, `minY === 0`).
  - In MR, Right Stick X spins `#anatomy-root` in place around its central vertical axis so the body stays planted on the physical floor instead of rotating the room frame.
- **Non-Scaling Organ Selection & Safe Drill-down:**
  - Clicking/picking any anatomical structure with mouse, controller Trigger, or hand pinch **never** mutates `#anatomy-root.scale`, `.position`, or `.rotation`; it only highlights the organ and populates the Inspector.
  - Region preset buttons in VR/MR keep `1:1` scale on the floor rather than inflating the assembled body. Explicit `Drill-down` hides unrelated structures, caps inspection span to ~`0.55 m` (`max 3.0×`), and restores the exact prior `position`, `scale`, and `yaw` on `Exit Drill`.
- **Fast MR Floor Calibration:**
  - Baseline `local-floor` (`y = 0`) plus MR `ctrl` panel tools: **`Touch Floor`** (touch controller to real floor + pull Trigger to sample `floorYOffset`), **`Floor -2cm`** / **`Floor +2cm`** trim buttons, and **`Place Floor`** (`1.5 m` ahead, facing user, clamped to `y >= floorYOffset` with `12 cm` magnetic floor snap on release).
  - **Wall-aware initial placement:** on MR entry the body is placed only after WebXR room mesh/planes arrive (max `1.5 s` wait). Horizontal probes at `0.4 / 0.9 / 1.4 m` above the floor measure clearance toward the real walls and furniture (`chooseClearMrPlacement()` in `web/static/vr-logic.js`). The body moves closer (min `0.8 m`) or turns to the nearest open direction (`±30°`, `±60°`, `±90°`, `180°`) so it never spawns inside a wall. The same check runs for `Place Floor` / `Reset Body`. This needs Quest Space Setup (room scan) and the spatial-data permission; without them, placement falls back to `1.5 m` along gaze.
  - **Platform caveat (Meta Horizon OS Stationary Guardian):** Meta Quest OS's own blue/red Stationary Boundary circle is enforced by the OS and cannot be disabled by WebXR; switch to *Roomscale Boundary* in Quest Quick Settings for unrestricted walking.
- **WebXR Hand Tracking Gestures (`web/static/vr-hands.js`, `web/static/hand-logic.js`):**
  - Auto-switches per hand the instant `inputSource.hand` appears; combines native `targetRaySpace`, `selectstart`/`selectend`, and `22 mm / 35 mm` hysteresis pinch with visible hand rays + pinch rings.
  - 1-hand pinch clicks/drags panels, taps to select/peel, or holds & drags to move/rotate the body (`y >= floorYOffset`); 2-hand index pinch scales; 2-hand middle pinch sculpts zero-CPU `Explode`.
- **Clipping Plane & 2-Halves Split Optimization (`web/static/anatomy-scene.js`, `web/static/materials.js`):**
  - Split starts by projecting each structure’s bounding box onto the cut normal. XR refines one system per frame during opening. A body-local plane classifies vertices of overlapping structures, and each half keeps triangles on its side plus those touching or crossing the cut. An 8 mm margin covers shader-expanded nerves and vessels at small scale. The GPU clips both halves using centroid interpolation for MSAA edge samples. Moving the halves or switching X-Ray reuses the indices. See [measured split counts](benchmarks.md#split-rendering-and-room-draw-order-2026-12-27).
  - Freehand reuses the plane and expands each projected box to cover skipped translations and rotations. Changed visibility invalidates picking. The fast path retains unchanged index spans and merges pending updates before rendering. Tubular systems keep front faces and the remaining systems shade back faces with an early return.
- **Automated M4 & MR/Hand checks (`scripts/verify_m4.mjs`, `scripts/verify_hands.mjs`):**
  - Freehand oblique plane, Focus Drill-down, central-axis `180°` pivot (`< 1 cm` drift, `minY === 0`), `1.75 m` height normalization, non-scaling organ selection, WebXR AR session feature tiers, depth-to-NDC math, and mocked `XRHand` occlusion/gestures: **PASS**

## 7. 3D Pin Quizzes ("Egzamin szpilkowy") & Remote Instructor SSE (M5)

- **3D Pin Quiz API (`POST /api/v1/quiz/generate`) & Client (`web/static/quiz.js`):**
  - **`identify_pin`:** places a depth-tested 3D exam pin (`quiz-pin-marker`) on a visible surface anchor when available, falling back to the centroid (ghosting surrounding layers for deeper structures) and presents 4 deduplicated LA/PL/EN choices.
  - **`find_structure`:** prompts the user with a structure name and evaluates direct 3D mouse clicks or VR Touch Plus laser picks, accepting bilateral twins that share the same TA2 code (e.g. `Femur.l` / `Femur.r`), with 3 progressive hints in study mode (`System` → `Region` → `Ghost Reveal`).
  - **VR-native loop:** selectable from the right spatial panel (`info` → `Pin Quiz` tab) with zero desktop keyboard required.
- **Remote Instructor SSE (`GET /api/v1/session/{code}/events`, `POST /api/v1/session/{code}/command`):**
  - In-memory `tokio::sync::broadcast` rooms keyed by short room codes (e.g. `MED1`), with 15 s SSE keep-alive and optional `?session=MED1` auto-join URL parameter for Quest 3 Browser.
  - Writes require the server instructor token. See [session setup](study-tools.md#instructor-sessions). Exam mode ignores remote commands.
  - Supported live commands: `highlight`, `explode`, `toggle_system`, `clip`, `push_pin`, `clear_pin`, and `reset`.
- **Automated M5 checks (`scripts/verify_m5.mjs`):**
  - ES module syntax across `quiz.js`, `remote-sse.js`, `api.js`, `anatomy-scene.js`, `ui.js`, `vr-panels.js`, `app.js`: **PASS**
  - `PinQuizController` state machine, 3-level hints, and bilateral TA2 twin scoring: **PASS**
  - Live `POST /api/v1/quiz/generate` (deterministic `seed`, `identify_pin` skeletal filter, `find_structure`): **PASS**
  - Live HTTP SSE stream (`GET /api/v1/session/MED1/events` + `POST /api/v1/session/MED1/command`) delivering `push_pin` and `explode` commands in real time: **PASS**
