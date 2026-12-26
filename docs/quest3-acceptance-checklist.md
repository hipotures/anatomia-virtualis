# Meta Quest 3 — Consolidated Physical Acceptance Checklist

Automated browser tests and simulated WebXR checks verify logic, API contracts, layout, and rendering pipelines, **never** physical stereoscopic comfort, optical legibility, or real Meta Quest 3 compositor frame pacing. Track all pending on-device checks here.

**Target Device:** Meta Quest 3 (Meta Quest Browser, WebXR `immersive-vr` & `immersive-ar`)
**HTTPS Endpoint:** `https://<lan-ip>:8443/` (or local trusted HTTPS reverse proxy)

---

## 1. P0 — Head Tracking Stability & 72 Hz Frame Pacing (M3)

- [ ] **Full body assembled (`LOD1`, panels hidden):** Walk around and move head side-to-side near the thorax and skull. Confirm rock-solid head tracking with zero translation/rotation jitter.
- [ ] **Frame budget telemetry:** Inspect the `72 Hz (13.9 ms)` budget bar on the right panel with all systems visible, during continuous radial explosion, and during System Spread. Confirm `Auto 72Hz` maintains comfortable stereoscopic pacing.
- [ ] **Non-blocking Web Worker loading:** Toggle heavy systems (muscular, vascular, nervous) OFF/ON and trigger `LOD0` drill-down while moving head continuously. Confirm zero tracking freezes or drops to 15 FPS during Meshopt decoding.

## 2. P0 — Spatial Panels, Rays & Occlusion (M3)

- [ ] **Exact ray termination:** Point both Touch Plus controllers at all three spatial panels (idle and while dragging sliders). Confirm laser beams terminate exactly at the hit reticle and never pass through panels.
- [ ] **3D label / pin occlusion:** Select a structure or quiz pin physically behind a spatial panel. Confirm the nearer panel cleanly occludes the world-space label/pin.
- [ ] **On-panel A–Z VR search:** Search structures in Latin (e.g., `sternum`, `femur`) and Polish (e.g., `mostek`, `serce`) using only the VR keyboard. Confirm instant results and highlight/focus behavior.

## 3. P1 — Touch Plus Ergonomics & Dissection Controls (M3)

- [ ] **Locomotion & comfort:** Verify Left Stick smooth movement, Right Stick `±30°` snap-turn, and Right Stick vertical elevator feel natural without unintended drift.
- [ ] **Grab & two-hand scaling:** Test Left Grip 1-hand repositioning and Both Grips continuous scaling from `1:1` full-body scale up to zoomed-in cranial/cardiac inspection.
- [ ] **Two-hand explosion sculpting:** Hold Both Triggers in open space and spread/pinch hands. Confirm smooth, conflict-free `0% ↔ 100%` explosion without triggering accidental UI clicks.
- [ ] **Shortcuts:** Verify `A` (recenter panels), `B` (toggle/reset explode), `X` (visual mode cycle), and `Y` (UI visibility cycle `Panels → Beams → Clean`).
- [ ] **Collision-free radial explosion:** Confirm thoracic organs, ribs, sternum, and spine separate cleanly without passing awkwardly through each other.

## 4. P1 — Mixed Reality Passthrough, Clipping Plane & Drill-down (M4)

- [ ] **VR ↔ MR switch:** Switch between `immersive-vr` (dark studio) and `immersive-ar` (color passthrough). Confirm transparent clear color, hidden studio floor/backdrop, accurate `1:1` life-scale grounding in the room, and legible spatial panels against room lighting.
- [ ] **Freehand clipping plane:** Enable `Clip Plane` and sweep the left Touch Plus controller through the skull and thorax at oblique angles. Confirm clean real-time cross-sections with zero z-fighting and working freeze/unfreeze toggle.
- [ ] **Focus Drill-down:** Select the skull or heart and activate `Drill-down`. Confirm smooth isolation/ghosting, comfortable front-of-viewer framing, `LOD0` detail swap, and local sub-structure explosion.

## 5. P2 — Pin Quizzes & Remote Instructor SSE (M5)

- [ ] **Identify the Pin:** Start a 5-question quiz on the skeletal or muscular system. Confirm the 3D pin is clearly visible (even on deep structures via automatic ghosting/layer reveal) and answers select cleanly with Trigger.
- [ ] **Find the Structure:** Run a 5-question locate-in-3D quiz. Confirm accurate laser picking on small bones/vessels and helpful progressive hints.
- [ ] **Remote Desktop → Quest 3 SSE:** Connect a desktop browser to the same session code, highlight a structure, adjust explosion, and push a quiz pin. Confirm near-instant sync in the headset without frame hitches.
