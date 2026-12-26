# Technology direction and reference projects

Status: selected project direction; exact crate versions, LOD thresholds, and shader parameters will be validated and pinned during M0–M2 implementation.

## Selected stack

| Layer | Direction |
| --- | --- |
| Headless `.blend` extractor | Minimal Python CLI script under Blender (`blender --background --python`), strictly limited to raw geometry & metadata dump |
| Asset baker & domain logic | Rust, edition 2024 (`av-core`, `av-bake`: glTF/Meshopt processing, TA2 parsing, vector precomputation) |
| Backend HTTP + SSE server | Rust, edition 2024 — Laravel Rust (`0.3`), Axum (`0.8`), Tokio (`1`), `tower-http` |
| Data storage | In-memory baked manifest + static `.glb` shards (no ClickHouse / external DB; optional SQLite only in M5+ if needed) |
| Desktop, VR & MR client | Browser-based A-Frame (`1.8.0`), Three.js (`r184`), WebGL2, WebXR (`immersive-vr`, `immersive-ar`, `hand-tracking`) |
| Mesh compression | `EXT_meshopt_compression` + `KHR_mesh_quantization` (Meshopt `1.3.0` SIMD WASM decoder in Web Worker; preferred over Draco for faster decode and lower GC pressure on Quest 3) |
| UI design system | [The Mechanics](https://github.com/hipotures/the-mechanics) (Sharp Retro-Tech / Structured Technical Minimalism) |
| Frontend delivery | Native HTML, CSS, and ES modules; locally vendored assets preferred; no mandatory frontend bundler |
| Local headset TLS | Caddy reverse proxy + `mkcert` / local CA (`scripts/run-https-proxy.sh`) |

## Reference projects — priority order

Inspect these repositories before creating the Cargo workspace and `web/` client architecture:

1. **[FlightShadow](https://github.com/hipotures/flight-shadow)** — primary architecture & Meta Quest 3 cockpit precedent. Study its Cargo workspace (`Cargo.toml`, `laravel-rust` 0.3 + `axum` 0.8 + `tokio`), `web/static/{vr-panels,vr-controls,scene,app}.js`, 3-panel spatial cockpit, on-panel A–Z keyboard, Touch Plus controller bindings, 72 Hz adaptive quality presets, `immersive-ar` passthrough lifecycle, `scripts/run-https-proxy.sh`, and `docs/quest3-acceptance-checklist.md`. Do **not** import ClickHouse, ADS-B, or geospatial code.
2. **[Machina Visualis](https://github.com/hipotures/machina-visualis)** — Rust runtime precedent for Laravel Rust + Axum + Tokio bootstrap and embedded static frontend serving.
3. **[VRiemann](https://github.com/hipotures/vriemann)** — primary low-level WebXR rendering reference (`static/index.html`, `static/app.js`, `static/lib.js`, locally vendored A-Frame 1.7.0 / Three.js r173, left/right laser controllers, GPU buffer geometry, instanced/batched rendering, canvas-backed spatial panels). Where VRiemann and FlightShadow differ on spatial UI polish or Quest 3 ergonomics, prefer FlightShadow's verified Quest 3 refinements.
4. **[Profunda Immersio](https://github.com/hipotures/ProfundaImmersio)** — secondary A-Frame/WebXR interaction reference. Verify actual implementation before reusing any pattern; its TypeScript/Vite tooling is not required.
5. **[Quaternion Julia Fractal Explorer](https://github.com/hipotures/quaternion-julia-fractal-explorer)** — tertiary reference for Three.js/WebGL shader design, quality controls, and frame-time telemetry.

## UI design system

Use **[The Mechanics](https://github.com/hipotures/the-mechanics)** portable distribution (`v0.1.12` or current release) rather than rebuilding the design system or importing a playground bundler. Keep desktop UI controls crisp and technical (structure search, system tree, dissection sliders, clipping controls, quiz HUD), and adapt the exact same visual grammar (typography, high-contrast dark surfaces, sharp geometry, semantic highlights) onto curved `THREE.CanvasTexture` spatial panels in VR/MR.

Keep UI chrome visually distinct from anatomical materials: anatomical colors and shading should prioritize tissue differentiation and depth legibility.

## Explicit non-goals for initial milestones

- No native OpenXR / C++ / Unity / Unreal / Godot client.
- No mandatory Node.js / Vite / Webpack build step for `web/`.
- No external analytical or relational database server.
- No procedural soft-tissue physics or surgical deformation simulation in M0–M5.

## Decisions delegated to implementation

- Exact Cargo workspace crate layout (proposed: `crates/av-core`, `crates/av-bake`, `crates/av-server`) and compatible Rust crate versions (`gltf`, `meshopt`, etc.).
- Verification of Three.js `BatchedMesh` support and raycasting behavior in the vendored Three.js r173 build (and fallback strategy if any WebGL2 extension behaves differently in Meta Quest Browser).
- Exact bounding-box-aware simplification error thresholds for `LOD0` and `LOD1` based on measured Z-Anatomy triangle counts and visual inspection.
- Exact `av-server` manifest serialization (JSON vs compact binary) if manifest parse time warrants optimization.

Inspect external dependencies and reference repositories before reuse; third-party code and anatomical datasets retain their own licenses and are not relicensed under this repository's CC0-1.0.
