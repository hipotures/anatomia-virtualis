# WebXR Client (`web/`)

Native HTML, CSS, and ES modules served directly by `av-server` with no frontend bundler.

Vendored third-party libraries (`web/vendor/`):
- `web/vendor/aframe.min.js` — A-Frame `1.7.0` / Three.js `r173` (MIT).
- `web/vendor/meshopt_decoder.module.js` + `MESHOPT_LICENSE` — `meshoptimizer 0.22` WASM decoder (MIT), executed inside `web/static/shard-worker.js`.
- `web/vendor/the-mechanics/` — portable distribution `v0.1.12` of [The Mechanics](https://github.com/hipotures/the-mechanics) (`fonts.css`, `the-mechanics.css`, `the-mechanics.js`, `fonts/`, `LICENSE`).

Runtime baked assets (gitignored, served at `/assets/baked/*`):
- `./assets/baked/manifest.json` and `./assets/baked/shards/*.glb`.
