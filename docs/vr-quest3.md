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

Tracks a rolling 45-frame window against the `13.9 ms` (`72 Hz`) budget:
- Starts at `Balanced` (`DPR 1.0`, `LOD1` = `636,178` triangles, `6.32 MiB`).
- Steps down (`DPR 1.0 → 0.85 → 0.72`, forcing `LOD1`) if rolling average exceeds `14.5 ms` or p90 exceeds `16.5 ms` for `> 1.2 s`.
- Steps up conservatively (`DPR 1.15`, `LOD0`) only after `> 3.5 s` with rolling average `< 10.5 ms` and p90 `< 12.0 ms`.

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
  - Persistent `THREE.Plane` arrays (zero per-frame material mutations or `picker.markDirty()`), `FrontSide` preserved on fine tubular systems (`vascular`, `nervous`, `lymphatic` = `44.1%` of `LOD1` tris), `!gl_FrontFacing` fast interior exit on solid systems, and debounced coarse CPU sphere culling (`26–82%` structures culled).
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
