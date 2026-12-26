# Product vision

## Purpose

Anatomia Virtualis makes 3D human anatomy accessible as an open-source, browser-delivered spatial instrument for desktop, VR, and Mixed Reality. Commercial medical VR suites routinely require paid subscriptions, closed headset stores, or high-end Windows PCVR workstations. Anatomia Virtualis removes those barriers: anyone with a browser or standalone Meta Quest 3 can explore, dissect, and study full human anatomy at life scale (`1:1`) using standard **Terminologia Anatomica 2 (TA2)** nomenclature in Latin, Polish, and English.

## Core interaction

1. Open the viewer in a desktop browser or Meta Quest Browser over HTTPS and choose **Desktop**, **VR (`immersive-vr`)**, or **MR Passthrough (`immersive-ar`)**.
2. Inspect the assembled human body at life scale (~1.75 m standing height), walking around it physically in MR/VR or orbiting smoothly on desktop.
3. Toggle anatomical systems (skeletal, muscular, vascular, nervous, visceral, connective) or jump to regional presets (full body, skull, thorax, heart, limbs).
4. Search any structure by **Latin, Polish, or English** TA2 name (including via an on-panel A–Z keyboard in VR).
5. Select a structure with mouse or Touch Plus laser to inspect its TA2 code, multilingual names, anatomical hierarchy, and reference description.
6. Dissect continuously: pull structures apart radially, fan whole systems out in an arc, isolate a single organ for scaled-up drill-down, or slice live with a handheld clipping plane.
7. Switch into **Pin Quiz** mode to test anatomical recall directly on the 3D model, either solo or guided remotely from a desktop instructor session.

## Independent controls

| Control | Purpose |
| --- | --- |
| Presentation Mode | Desktop, Immersive VR (dark studio backdrop), or Mixed Reality Passthrough (`1:1` in room) |
| System & Layer Visibility | Independent toggles for major anatomical systems and individual structures |
| Dissection Mode | Assembled, Radial Explode, System Spread, Focus Drill-down |
| Explosion Factor (`0.0–1.0`) | Continuous separation distance along precomputed collision-aware vectors |
| Sectioning Plane | Toggleable 3D clipping plane (axis-aligned on desktop; freehand on left controller in VR/MR) |
| Visibility Focus | `Isolate`, `Hide`, `Ghost Others` (translucent context shell), `Reset` |
| Spatial Scale & Placement | Grab/reposition model (`1:1` default) and continuous two-hand scaling for micro-structures |
| Language & Nomenclature | Primary/secondary display across Latin (TA2), Polish, and English |
| Quality Profile | `Auto 72Hz`, `High`, `Balanced`, `Performance` (LOD and DPR control) |

## Dissection and visual modes

### 1. Assembled & Layered View

Default anatomical pose with clean per-system color coding and subtle PBR/MatCap shading optimized for stereoscopic legibility. Users can peel away systems or hide individual structures while keeping the skeleton or surrounding organs as a translucent ghost reference.

### 2. Radial Exploded View

Structures separate smoothly from regional and axial centers (`pos(t) = base + dir * t`). Separation vectors are precomputed in two stages (axial/regional directional bias plus local radial offset) so anterior structures (sternum, ribs, viscera) move forward/outward instead of colliding through the vertebral column.

### 3. System Spread

Whole anatomical systems (skeletal, muscular, circulatory, nervous, visceral) slide apart laterally along a curved arc around the observer at `1:1` scale, allowing side-by-side comparison of spatial relationships without losing vertical alignment.

### 4. Focus Drill-down

Selecting a complex region or organ (such as the skull, heart, or hand) dims or hides the rest of the body, brings the target to a comfortable inspection distance (~0.9–1.2 m in front of the viewer) scaled up to ~0.8–1.0 m, and applies local explosion solely to its descendant structures in the TA2 hierarchy.

### 5. Freehand Clipping Plane

In VR/MR, a live cross-section plane attaches to the left Touch Plus controller (or an interactive gizmo on desktop), allowing the user to slice through skin, muscle, bone, and cavities at any oblique angle in real time.

### 6. Pin Quiz Mode

Supports two study loops modeled after medical school practical exams ("egzamin szpilkowy"):
- **Identify the pin:** A 3D pin highlights a structure; the user selects or names it from multiple-choice options (LA/PL/EN) filtered by system or region.
- **Find the structure:** The prompt names a TA2 structure; the user laser-picks the matching mesh in 3D, with optional progressive hints (system, region, ghosting).

## Visual constraints

- Use [The Mechanics](https://github.com/hipotures/the-mechanics) for the desktop UI and adapt its Sharp Retro-Tech / Structured Technical Minimalism grammar to curved spatial canvas panels in VR/MR.
- Prioritize anatomical clarity, silhouette contrast, and crisp typography over heavy photorealistic shaders, dynamic shadow maps, or decorative environments.
- Never distort anatomical proportions silently; display current scale (e.g., `1.0×` life scale vs `4.5×` zoomed drill-down) clearly in the HUD/inspector.
- Explicitly disclose dataset scope (initial male model from Z-Anatomy), excluded structures (when built in `--publishable` mode), and attribution sources.
- Never present the application as a clinical or diagnostic medical device.

## Success criterion

A user puts on a Meta Quest 3, opens the local HTTPS URL in Meta Quest Browser, enters VR or MR Passthrough at `1:1` scale, searches a structure in Latin or Polish without touching a desktop keyboard, smoothly explodes the thorax or slices through it with the left controller at a steady 72+ Hz, isolates a structure to inspect its TA2 details, and completes a 5-question pin quiz with zero browser freezes or crashes.
