# Meta Quest 3 Immersive VR Architecture & Verification (M3)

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

## 6. Mixed Reality Passthrough, Freehand Clipping & Focus Drill-down (M4)

- **VR ↔ MR Passthrough (`immersive-vr` ↔ `immersive-ar`):**
  - Triggered from the desktop `MR` button or the VR `ctrl` panel (`Switch -> MR` / `Switch -> VR`).
  - Sets transparent clear color (`renderer.setClearColor(0x000000, 0.0)`), clears scene background, and hides the studio floor grid so the `1:1` body stands cleanly in room space; cleanly restores `#060910` backdrop and floor grid on exit or return to VR.
- **Freehand Oblique Clipping Plane:**
  - Selecting `Freehand` on the `ctrl` panel binds the shared `THREE.Plane` and wireframe/translucent cut-frame indicator directly to the left Touch Plus controller pose.
  - `Freeze` / `Unfreeze` locks the oblique cut plane in world space so the user can inspect the cross-section hands-free; `polygonOffset` on anatomical materials prevents coplanar z-fighting.
- **Focus Drill-down:**
  - Triggered from Desktop Inspector or VR `info` panel (`Drill-down` / `Exit Drill`).
  - Collects the selected structure + logical descendants (or regional/system sub-assembly for leaf structures), frames it ~`1.05 m` ahead at ~`0.85 m` span (`1.2×–4.5×`), switches explosion vectors solely for the target group to `explode_local`, and triggers a non-blocking Web Worker `LOD0` upgrade for the target system(s).
- **Automated M4 checks (`scripts/verify_m4.mjs`):**
  - Freehand oblique plane normalization, origin distance `= 0`, and flip inversion: **PASS**
  - Focus Drill-down grouping, front-of-viewer framing, `explode_local` isolation, and visibility filtering: **PASS**
  - Live `Frontal bone` cranial drill-down + skeletal `LOD0` WASM decode over HTTP: **PASS**
