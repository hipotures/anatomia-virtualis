# WebXR Client (`web/`)

Native HTML, CSS, and ES modules served directly by `av-server` with no mandatory frontend bundler.

Planned vendoring layout (M2):
- `web/vendor/aframe.min.js` — locally vendored A-Frame `1.7.0` / Three.js `r173` (aligned with `flight-shadow` and `vriemann`).
- `web/vendor/meshopt_decoder.module.js` + WASM — Web Worker Meshopt decoder.
- `web/vendor/the-mechanics/` — portable distribution (`v0.1.12`+) of [The Mechanics](https://github.com/hipotures/the-mechanics) (`fonts.css`, `the-mechanics.css`, `the-mechanics.js`, `fonts/`, `LICENSE`).
- `web/assets/baked/` — gitignored runtime mount/output for baked `.glb` shards and `manifest.json`.
