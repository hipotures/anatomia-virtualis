# Meta Quest 3 — Consolidated Physical Acceptance Checklist

Automated browser tests and simulated WebXR checks verify logic, API contracts, layout, and rendering pipelines, **never** physical stereoscopic comfort, optical legibility, or real Meta Quest 3 compositor frame pacing. Track all pending on-device checks here.

**Target Device:** Meta Quest 3 (Meta Quest Browser, WebXR `immersive-vr` & `immersive-ar`)
**HTTPS Endpoint:** `https://<lan-ip>:8443/` (or local trusted HTTPS reverse proxy)

---

## 1. P0 — Head Tracking Stability & 72 Hz Frame Pacing (M3)

- [ ] **[On-device performance test](vr-quest3.md#on-device-performance-test)** — Start from Debug in VR and MR separately. Face forward through the countdown. Check seated close-ups, real head tracking, progress and the slowest-stage summary. Confirm 15 VR and 19 MR results, each run ending with `testReason=complete`. Compare active depth and room data across the MR stages.
- [ ] **Stop and recover** — Interrupt a split with B, repeat with a trigger and with a hand pinch on Stop test. Verify the original pose, visibility, cut, quality, occlusion and undo history. Check session exit and headset removal during a run.
- [ ] **Full body assembled (`LOD1`, panels hidden):** Walk around and move head side-to-side near the thorax and skull. Confirm rock-solid head tracking with zero translation/rotation jitter.
- [ ] **Frame budget telemetry:** Inspect the `72 Hz (13.9 ms)` budget bar on the right panel with all systems visible, during continuous radial explosion, and during System Spread. Confirm `Auto 72Hz` maintains comfortable stereoscopic pacing.
- [ ] **Room and transparency comparison** — At a fixed head distance and gaze, compare Studio, Theatrum and Lab with the same LOD, foveation and panel visibility. Log normal, Ghost Skeleton and X-Ray separately. Check silhouette contrast and look for shimmer at the feet.
- [ ] **Non-blocking Web Worker loading:** Toggle heavy systems (muscular, vascular, nervous) OFF/ON and trigger `LOD0` drill-down while moving head continuously. Confirm zero tracking freezes or drops to 15 FPS during Meshopt decoding.
- [ ] **Complete quality transitions** — With all systems visible and no drill-down, switch Balanced → High → Balanced. Check that `pendingLods` empties and all seven `mountedLods` entries reach the requested level each time. Check pacing after the last mount and exit XR mid-transition to verify desktop recovery.
- [ ] **Cut workload** — Pin the build and shard hashes. Compare Balanced with clipping off, a stationary plane, moving Freehand and Split. Repeat once with `?cutIndex=full` and once with `?cutShader=simple`. Compare index bytes, CPU time, triangles, frame intervals, missed frames and stereo visibility at the same pose. Repeat slow stages at fixed quality and check sustained High separately.

## 2. P0 — Spatial Panels, Rays & Occlusion (M3)

- [ ] **Hands-only cancellation** — Start by hand, release and hold a new index pinch for one second during countdown, loading and motion. Check that the previous pose, quality and panels return. Repeat with right-controller loss.
- [ ] **Exact ray termination:** Point both Touch Plus controllers at all three spatial panels (idle and while dragging sliders). Confirm laser beams terminate exactly at the hit reticle and never pass through panels.
- [ ] **3D label / pin occlusion:** Select a structure or quiz pin physically behind a spatial panel. Confirm the nearer panel cleanly occludes the world-space label/pin.
- [ ] **On-panel A–Z VR search:** Search structures in Latin (e.g., `sternum`, `femur`) and Polish (e.g., `mostek`, `serce`) using only the VR keyboard. Confirm instant results and highlight/focus behavior.

## 3. P1 — Touch Plus Ergonomics & Dissection Controls (M3)

- [ ] **Locomotion & comfort:** Verify Left Stick smooth movement, Right Stick `±30°` snap-turn, and Right Stick vertical elevator feel natural without unintended drift.
- [ ] **Grab & two-hand scaling:** Test Left Grip 1-hand repositioning and Both Grips continuous scaling from `1:1` full-body scale up to zoomed-in cranial/cardiac inspection.
- [ ] **Two-hand explosion sculpting:** Hold Both Triggers in open space and spread/pinch hands. Confirm smooth, conflict-free `0% ↔ 100%` explosion without triggering accidental UI clicks.
- [ ] **Shortcuts:** Verify `A` (recenter panels), `B` (toggle/reset explode), `X` (visual mode cycle), and `Y` (UI visibility cycle `Panels → Beams → Clean`).
- [ ] **Collision-free radial explosion:** Confirm thoracic organs, ribs, sternum, and spine separate cleanly without passing awkwardly through each other.

## 4. P1 — Mixed Reality Passthrough, Depth Occlusion, Central Pivot, Hand Tracking & Clipping (M4)

- [ ] **`XR CAPABILITIES` diagnostic readout:** Enter `immersive-ar` passthrough and inspect the `XR CAPABILITIES` box on the right `info` panel. Verify live status for `Hands` (`ACTIVE` when controllers are put down), `Depth Occl` (`GPU` or `CPU`), `Room Mesh` (`N meshes`), `Ref Space` (`local-floor`), and `H: 1.75m`.
- [ ] **Real-world furniture & controller-hand depth occlusion:** Place the model or exploded parts behind a real object (e.g., piano/desk 2 m away) and hold your real hands (bare or holding Touch Plus controllers) in front of the anatomy. Confirm real furniture and hands visibly occlude farther virtual anatomy with `Occl:Depth` (and test `Room Wire` 3 s preview + `Occl:RoomMesh` / `Occl:HandsOnly` / `Occl:Off` cycling while verifying smooth ~72 Hz frame pacing).
- [ ] **Stereo depth ownership** — Compare a session with `?mrDepth=off` to a depth-enabled session. In Off, Hands and Mesh check that neither eye accumulates depth draws. With full depth data, check both `depthDraws` counters in Depth. Check fallback on tracking loss and re-entry.
- [ ] **Central-axis rotation & non-scaling organ click:** Spin the body `180°` with Right Stick X in MR and VR. Confirm it rotates cleanly around its central vertical axis (head → spine → pelvis → between feet, NOT around one leg). Click 5 organs (abdomen, thorax, femur, skull, heart) and confirm model scale & position NEVER jump; test `Drill-down` → `Exit Drill` restores exact prior pose.
- [ ] **Standing height (`1.75 m`) & MR floor touch calibration:** Verify default `1.75 m` height (and test `1.65 m` / `1.85 m` / `Raw` toggle), tap **`Touch Floor`** → touch controller to physical floor + pull Trigger, test **`Floor -2cm` / `+2cm`**, **`Place Floor`**, and downward grab clamp (`y >= floorYOffset` with `12 cm` snap).
- [ ] **Boundaryless MR walking & wall-aware placement:** In MR, walk around the room without the Guardian "leaving boundary / set up boundary" loop (`XR CAPABILITIES` → `Ref Space: local-floor+unb`). Enter MR facing a nearby wall/corner and confirm the body spawns in open space (closer or rotated, with a `Placed in clear space` toast), never inside a wall.
- [ ] **WebXR hand tracking gestures:** Set down Touch Plus controllers and confirm `Hands: ACTIVE` + visible hand rays & pinch rings; test 1-hand pinch panel click/slider drag, quick tap select, hold-and-drag body move/rotate (floor-clamped), 2-hand index pinch scale, and 2-hand middle pinch `Explode`.
- [ ] **Freehand clipping plane & Split-Body frame pacing:** Sweep `Freehand` clip plane with left controller/hand and trigger Right-Trigger sword-swipe `Split-Body`. Confirm smooth `72–90 Hz` frame pacing (no drop to `20 FPS`), dark matte interior cut backfaces without z-fighting, and working `Freeze` / `Flip` / `Rejoin`.
- [ ] **Split refinement in VR and MR** — Compare opening and steady-state pacing for sagittal and coronal cuts. Check both eyes for missing fragments while scaling and switching Auto/High mid-cut. Repeat in MR with Depth and Off at a fixed pose and record `depthLive`, `tris`, `fps` and `p95` for each interval.

## 5. P2 — Pin Quizzes & Remote Instructor SSE (M5)

- [ ] **Identify the Pin:** Start a 5-question quiz on the skeletal or muscular system. Confirm the 3D pin is clearly visible (even on deep structures via automatic ghosting/layer reveal) and answers select cleanly with Trigger.
- [ ] **Find the Structure:** Run a 5-question locate-in-3D quiz. Confirm accurate laser picking on small bones/vessels and helpful progressive hints.
- [ ] **Remote Desktop → Quest 3 SSE:** Connect a desktop browser to the same session code, highlight a structure, adjust explosion, and push a quiz pin. Confirm near-instant sync in the headset without frame hitches.

## Atlas surface detail

- [ ] Start with a vessel cut on desktop, enter XR, check front-face vessel culling and matte solid interiors in both eyes, then verify the desktop lining returns on exit.
- [ ] Switch **Light** between All sides and Realistic. Walk around the atlas, check that shading stays anchored to the room, confirm zero key-light shadow draws in XR and check the desktop preference on return.

- [ ] In both VR and MR, toggle **Skin view** from the systems panel while moving. Check stereo alignment at eyes, hands and ankles, first-load latency, visibility of the original dissection after toggling back and absence of picks through the exterior.
- [ ] Record the atlas hash, quality, draw calls, frame intervals and tracking stability at the skull and chest. Confirm that desktop history targets are released on entry, the immersive shader omits fine procedural detail and the previous flat-screen quality returns after exit.

## Experimental study tools

- [ ] Check seated reach, manual table placement and tracking recovery in passthrough.
- [ ] Check two-hand scaling, release, redo and pin alignment after rotation.
- [ ] Inspect section contours in both eyes and verify freehand clipping.
- [ ] Check study hints, exam isolation and scene restoration after leaving XR.
- [ ] Measure frame pacing and memory during optional Ultra and Macro loading.

## Experimental female reconstruction (optional)

- [ ] Select the reconstruction before entering VR and MR. Verify that the inspector distinguishes HRA, Denver and fitted donor parts in both eyes and languages.
- [ ] Inspect the abdominal wall, fingers, knees and ankles from both sides. Check for gaps, crossings and unstable occlusion during sectioning and LOD changes.
- [ ] Verify first contour load, return to internal systems, nerve highlighting and attachment overlays. Record memory peaks, draw calls and stereo frame times at 72 Hz for the exact atlas revision.

## Watch scenarios

- [ ] Follow the seven-system carousel through its return to the wide view. Check the stationary viewer during the pass, the 60° Radial turn, and the closing theatre inscription. Pause and resume during motion.
- [ ] In an immersive VR session, open Demo. Test the voice in English and Polish. Check that unavailable audio is reported and never stalls playback.
- [ ] Run both editions, inspect wrist, table, arch, eye and gallery framing, and check both eyes for caption overlap. Check that voice-only hides the caption while retaining the pin.
- [ ] Confirm that tracking and the horizon remain comfortable throughout the moves. Check peak memory, frame intervals and the left-eye readback at maximum quality.
- [ ] Press A during narration and resume. Stop with B during loading, brush, split and speech. End the XR session mid-cue. Verify audio cancellation, panel recovery, quality, visibility, undo history and pose restoration.
- [ ] Verify that Debug can start the benchmark after Watch ends and that only one player can own the scene at a time.
