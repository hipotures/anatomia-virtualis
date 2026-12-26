# AGENTS.md

## Project intent

Anatomia Virtualis is an open-source 3D, VR, and Mixed Reality human anatomy atlas and interactive dissection tool built for desktop browsers and Meta Quest 3 (WebXR). Read `README.md` and all documents under `docs/` before making architectural decisions or scaffolding code.

## Initial repository bootstrap

If specification files (`vision.md`, `architecture.md`, `technology.md`, `roadmap.md`, `quest3-acceptance-checklist.md`) are placed in the repository root in an uncommitted state:

1. Organize them cleanly into `docs/` and ensure all cross-links in `README.md`, `AGENTS.md`, and `docs/*.md` are valid.
2. Inspect the reference repositories listed in `docs/technology.md` before designing the Cargo workspace and `web/` layout.
3. Establish the initial Rust Cargo workspace, `.gitignore`, and milestone M0 implementation plan before writing feature code.

Do not mistake planned features for implemented functionality. Do not invent benchmark results, mesh counts, draw calls, available commands, endpoints, or test outcomes.

## Technology and reference projects

- **Rust first (edition 2024):** Use Rust for asset baking (`av-bake`), domain/math logic (`av-core`), and the HTTP/SSE backend (`av-server`). Follow the Laravel Rust (`0.3`), Axum (`0.8`), and Tokio integration pattern established in [Machina Visualis](https://github.com/hipotures/machina-visualis) and [FlightShadow](https://github.com/hipotures/flight-shadow).
- **Minimal Python exception:** `.blend` is Blender's internal memory dump. A small, self-contained headless Blender CLI script (`scripts/extract_z_anatomy.py`, invoked via `blender --background --python ...`) is permitted **solely** to dump raw meshes, hierarchy metadata, and custom properties out of `Z-Anatomy.zip`. Do not grow Python into a general processing, server, or pipeline layer; all geometry optimization, TA2 linking, vector computation, and serving must be written in Rust.
- **No unnecessary database:** Do not introduce ClickHouse, PostgreSQL, or an external database server for the atlas catalog. Load the baked static manifest into memory at server startup. SQLite may be evaluated only later (M5+) if persistent multi-session quiz records justify it.
- **Browser-based WebXR:** Use locally vendored A-Frame / Three.js and native ES modules with no mandatory frontend bundler, native OpenXR engine, Unity/Unreal, or Rust/WASM renderer.
- **Reference priority order for VR, rendering, and UX:**
  1. [FlightShadow](https://github.com/hipotures/flight-shadow) — spatial cockpit architecture, Meta Quest 3 Touch Plus bindings, 72 Hz adaptive quality controls, `immersive-vr` / `immersive-ar` passthrough lifecycle, local Caddy HTTPS proxy script, and Quest 3 physical acceptance discipline.
  2. [VRiemann](https://github.com/hipotures/vriemann) — primary low-level WebXR rendering reference (vendored A-Frame 1.7.0 / Three.js r173, left/right laser controllers, GPU batched geometry, canvas-backed spatial panels).
  3. [Profunda Immersio](https://github.com/hipotures/ProfundaImmersio) — secondary A-Frame/WebXR interaction reference (verify actual code vs planned docs).
  4. [Quaternion Julia Fractal Explorer](https://github.com/hipotures/quaternion-julia-fractal-explorer) — tertiary shader, quality control, and telemetry reference.
- **UI design system:** Use [The Mechanics](https://github.com/hipotures/the-mechanics) (Sharp Retro-Tech / Structured Technical Minimalism). Use its portable CSS/fonts/tokens distribution rather than reimplementing the design system. Adapt the visual grammar to spatial canvas panels in VR/MR for crisp readability.

## Working rules

- Use **English** for all code, comments, identifiers, documentation, and commit messages.
- Keep changes small, reproducible, and focused on the active milestone in `docs/roadmap.md`. Avoid speculative abstractions.
- Inspect real source files (`Z-Anatomy.zip`, `Startup.blend`, `TA2.csv`) before finalizing data schemas, parser rules, LOD ratios, or shader details.
- Keep the extractor, Rust baker, server, and WebXR client cleanly decoupled via versioned manifest contracts.
- Prefer measured metrics (triangle counts, `.glb` sizes, Meshopt decode times, draw calls, GPU memory, frame times) over assumptions. Record hardware, Blender version, and dataset revision in `docs/benchmarks.md`.
- Never commit raw `Z-Anatomy` archives, `.blend` files, bulk generated `.glb` shards, local TLS certificates/keys, or credentials. Keep third-party asset provenance and licensing strictly separate from this repository's CC0-1.0 license.
- Do not modify `LICENSE`, rewrite Git history, or force-push without explicit authorization.
- Update affected documentation whenever behavior, data contracts, or architectural decisions change.

## Anatomical data integrity and licensing hygiene

- Preserve exact provenance for every baked mesh (source dataset, original Blender object name, `TA2` code, and license tag).
- Never silently drop unmatched structures during baking; emit a deterministic orphan/mismatch report.
- Support a `--publishable` build mode in `av-bake` that excludes third-party sub-models with Non-Commercial restrictions (such as inner ear and kidney attributions in Z-Anatomy) and any component lacking an explicit open license (such as the University of Washington white matter model).
- Keep the asset manifest schema extensible for future open datasets (e.g., female anatomy from Healthy-Total-Body-CTs / HuBMAP HRA, dynamic cardiac phases from biv-me, high-res temporal bone from OpenEar).

## Rendering and WebXR performance discipline

- Target **72+ Hz** (`13.9 ms` stereo frame budget) and **< 150 draw calls** on Meta Quest 3 (Meta Quest Browser).
- Never spawn one `<a-entity>` or `THREE.Mesh` per anatomical structure. Render anatomical systems through batched GPU geometry (`THREE.BatchedMesh` per system/material group) with per-instance transforms, visibility, and highlight color updates.
- Decode Meshopt-compressed `.glb` shards off the main thread (Web Worker) to prevent head-tracking freezes during system loading or drill-down transitions.
- Automated headless Chromium tests verify logic, API contracts, layout, and rendering pipelines, **never** physical Quest 3 stereo ergonomics or compositor frame pacing. Track all on-device checks in `docs/quest3-acceptance-checklist.md`.

## Testing and completion

- Build small deterministic synthetic fixtures (miniature multi-part `.glb` + sample `TA2.csv` rows including `.l`/`.r` sides, nested children, `.j`/`.g` labels, and NC-tagged items) for CI and unit tests so `cargo test` runs cleanly without downloading gigabytes of upstream assets.
- Run `cargo fmt --check`, `cargo clippy`, `cargo test`, and browser verification scripts whenever applicable.
- Report exact changes, verification results, measured metrics, assumptions, and unresolved issues honestly. Never claim tests or benchmarks passed if they were not executed.

## HomeStack OCI image releases

- This repository ships a Schema 3 HomeStack service manifest under `.homestack/services/anatomia-virtualis/` and publishes immutable `linux/amd64` images to `ghcr.io/hipotures/anatomia-virtualis:MAJOR.MINOR.PATCH` on annotated Git tags `anatomia-virtualis-MAJOR.MINOR.PATCH`.
- After committing and pushing a completed change, decide whether the OCI image contents changed (`crates/`, `web/`, `Containerfile`, `Cargo.toml`, `Cargo.lock`, or asset baking behavior). If so, run `python3 scripts/tag-image.py` on clean, pushed `HEAD` (never pick version numbers by hand or move/overwrite existing release tags).
- Changes limited to `.homestack/` manifests, documentation, tests, CI workflows, or developer tooling do **not** require a new image release.

## Documentation map

- `README.md`: public project overview.
- `docs/vision.md`: product goals, interaction model, and visual behavior.
- `docs/architecture.md`: source data handling, baking pipeline, contracts, and system design.
- `docs/technology.md`: selected stack, reference projects, and delegated decisions.
- `docs/roadmap.md`: milestones M0–M5, acceptance criteria, and benchmarking plan.
- `docs/quest3-acceptance-checklist.md`: consolidated physical Meta Quest 3 verification checklist.
- `deploy/README.md`: OCI / HomeStack runtime contract and measured container preflight record.
