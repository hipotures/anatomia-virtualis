# M2 Desktop 3D Atlas & Dissection Engine — Validation Report

## Automated Verification Scope

Executed via `scripts/verify_m2.mjs` against a live `./target/release/av-server` serving the baked `--publishable` Z-Anatomy dataset (`2,799` structures, `7` anatomical systems, `14` compressed `.glb` shards):

1. **ES Module Syntax & Static Delivery (`15/15` assets `200 OK`):**
   - Verified `/`, `/vendor/aframe.min.js` (A-Frame `1.7.0` / Three.js `r173`), `/vendor/meshopt_decoder.module.js` (`meshoptimizer 0.22`), `/vendor/the-mechanics/{fonts.css,the-mechanics.css,the-mechanics.js}` (`v0.1.12`), and all 9 native ES modules under `/static/`.
2. **Dissection, System Spread, Clipping Plane & Visibility Math:**
   - Verified zero-rebuild radial explosion vector scaling (`0–100%`), symmetric curved-arc System Spread preserving vertical Y alignment, X/Y/Z/Flip clipping plane equations, and `Isolate` / `Hide` / system-visibility state transitions.
3. **End-to-End Live HTTP + Web Worker MeshoptDecoder WASM Validation (`7/7` `LOD1` shards, `2,799` structures):**
   - Every shard served with `Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`.
   - Verified strict Khronos `EXT_meshopt_compression` v0 vertex header (`0xa0`) compatibility between Rust `meshopt 0.7.0` and browser WASM `MeshoptDecoder 0.22`.
   - Verified exact `1:1` alignment between decoded node `structureId` / `batchIndex` and `/api/v1/manifest` across all `2,799` structures, with zero empty meshes or non-finite vertices.
   - Measured total WASM decode time across all 7 systems: **`74.0 ms`** for full-body `LOD1` (`636,178` triangles, `6.32 MiB`) and **`103.9 ms`** for `LOD0` (`2,514,027` triangles, `13.97 MiB`).

## Rendering Architecture Budget

- **Draw calls (with `WEBGL_multi_draw`):** `7` `THREE.BatchedMesh` instances (1 per system) + `1` floor grid + `0–2` optional overlays (clipping frame / Ghost Others focus mesh) = **`8–10` draw calls** for the full `2,799`-structure body (target `< 50` on desktop, `< 150` on Quest 3).
- **Pre-initialized instance colors:** All `BatchedMesh` instance colors are initialized via `setColorAt` during mount so first hover/selection triggers zero shader recompilation hitches.
- **Raycast picking:** Resolves `intersection.batchId` → `structureId` in O(1) while ignoring fragments sliced away by the active clipping plane.

## Pending Visual Browser Check

Headless Chromium / Playwright is not installed on this Linux server VM, so automated live WebGL2 canvas screenshots and browser console checks have **not** been executed in this environment yet. Visual verification can be run directly by opening `http://127.0.0.1:8080/` in a desktop browser (or running a Playwright WebGL2 pass once Chromium is installed).
