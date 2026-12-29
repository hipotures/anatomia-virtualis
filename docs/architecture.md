# Proposed architecture

Status: initial design; schemas, crate boundaries, and wire contracts below are proposals to be verified against real `Z-Anatomy` source files during M0. The selected stack and reference project hierarchy are defined in [technology.md](technology.md).

## 1. Source data and provenance

Primary initial source:
- **Z-Anatomy (`Z-Anatomy/Models-of-human-anatomy`)**:
  - `Z-Anatomy.zip` (Blender application template containing `Startup.blend` with human male anatomical models derived from BodyParts3D and reference sub-models).
  - `TA2.csv` (Terminologia Anatomica 2 multilingual terminology table, including Latin, English, and Polish mappings).
  - `License.txt` and attribution metadata.

Future extensible open datasets (design manifest schema to support multiple body profiles/packs without architectural rewrite):
- **Healthy-Total-Body-CTs** (TCIA, CC BY 4.0) — female full-body anatomical coverage.
- **HuBMAP HRA** (CC BY 4.0) — male and female organ reference models.
- **biv-me** (University of Auckland, Apache-2.0) — dynamic cardiac phases.
- **OpenEar** (CC BY 4.0) — high-resolution temporal bone / inner ear replacement.

Track source repository URL, commit/release identifier, SHA-256 checksum, Blender extraction version, and baker version in the generated build manifest. Never commit source archives or baked bulk artifacts to Git.

## 2. Known Z-Anatomy extraction pitfalls

Before writing the parser, inspect `Startup.blend` and `TA2.csv` directly. Account for these verified structural quirks of Z-Anatomy:

1. **Blender version compatibility:** `Z-Anatomy.zip` targets Blender 3.x (3.1/3.2). Verify extraction behavior under the installed Blender version (3.6 LTS vs 4.x), especially Principled BSDF material sockets during glTF export.
2. **Name mangling and shared mesh data:** glTF export can strip dots in object names and merge shared mesh blocks across bilateral structures (`.l` / `.r`). Store the exact original Blender object name and collection path in node custom properties (`extras.za_name`, `extras.za_collections`) before export.
3. **Nested hierarchy pollution:** Roughly 868 anatomical objects in `Startup.blend` are parented under other anatomical meshes. If kept nested in the runtime scene graph, hiding or transforming a parent breaks unrelated structures. Flatten all anatomical meshes to world-space coordinates at the scene root during extraction/baking and store anatomical parent-child relationships exclusively in the logical TA2 manifest.
4. **Non-geometry clutter:** Filter out Blender text label objects (commonly suffixed `.j` and `.g`) and degenerate muscle-attachment marker meshes (<= 1 polygon), recording filtered counts in the bake report.
5. **License hygiene (`--publishable`):** Z-Anatomy is CC BY-SA 4.0 overall, but bundles third-party components with Non-Commercial clauses (inner ear `CC-BY-NC-SA 4.0`, kidney `CC-BY-NC 4.0`) and a University of Washington white matter brain model lacking an explicit open license declaration. Maintain an explicit rule table in `av-bake` so `--publishable` deterministically excludes non-distributable/NC meshes and documents them in the manifest and `ATTRIBUTIONS.md`.

## 3. Offline extraction and baking pipeline

Keep Python strictly bounded to a minimal headless Blender dumper; perform all validation, optimization, and packaging in Rust:

```text
Z-Anatomy.zip
   |
   v
scripts/extract_z_anatomy.py   (blender --background --python, ~80-120 LOC)
   -> raw intermediate .glb + raw_scene_meta.json (world transforms baked, extras preserved)
   |
   v
av-bake (Rust CLI)
   1. Parse TA2.csv + raw_scene_meta.json
   2. Normalize names (.l/.r laterality, Blender .001 suffixes) & join to TA2 records
   3. Emit orphan/unmatched report & apply license policy (--all vs --publishable)
   4. Clean geometry & generate bounding-box-aware LODs via meshopt simplification
      (avoid uniform percentage decimation so thin nerves/vessels do not collapse)
   5. Partition into anatomical system shards (.glb) with EXT_meshopt_compression + KHR_mesh_quantization
   6. Compute per-structure bounding boxes, centroids, and 2-stage explosion vectors
   7. Write versioned manifest.json (or compact binary manifest) + build_report.json + ATTRIBUTIONS.md
```

### Versioned inter-stage contracts

To keep the minimal Blender dumper, offline Rust baker, HTTP/SSE server, and browser WebXR client cleanly decoupled, each boundary has its own versioned contract (mirrored in `crates/av-core/src/schema.rs`):

1. **`scripts/extract_z_anatomy.py` → `av-bake`**
   - `raw_geometry.glb`: Binary glTF 2.0 containing world-space flattened anatomical mesh nodes (parents unparented with world transforms baked, `.j`/`.g` labels and `<= 1` polygon markers excluded). Every exported node carries `extras.za_name` (exact original Blender object name) and `extras.za_collections` (array of Blender collection names).
   - Raw v3 and v4 require a boolean `extras.av_reflected` per GLB node, derived from the determinant of the complete Blender world transform. Rust reverses faces and recalculated normals once before tissue analysis, simplification and anchor generation. Re-extract older Blender dumps, including Macro, before baking. The baked wire format stays at v2.
   - The pinned Blender source also has inward acetabular and glenoid labra before mirroring. Each raw shell has paired, opposite edges and the normals point inward at all six axis extremes after parity correction. Rust reverses only those named Blender meshes with the reviewed triangle counts (352 and 214 respectively) and inward extrema. M7 checks outward winding and normal agreement at LOD0. Signed volume alone never drives a correction.
   - Raw v4 adds base meshes from the attachment and body region collections. The baker records their provenance and patch links in `build_report.json.surface_inputs` separately from the study catalog. See [Atlas surface detail](visual-detail.md).
   - `raw_scene_meta.json`:
     ```json
     {
       "schema_version": 4,
       "blender_version": "3.6.x",
       "source_blend": "Startup.blend",
       "filtered_counts": { "labels_jg": 0, "degenerate_markers": 0, "non_mesh": 0 },
       "objects": [
         {
           "node_name": "Sternum",
           "za_name": "Sternum",
           "za_collections": ["Skeletal system", "Thorax"],
           "parent_za_name": null,
           "polygon_count": 1200,
           "bbox_min": [-0.04, 1.15, 0.05],
           "bbox_max": [0.04, 1.35, 0.11]
         }
       ]
     }
     ```
2. **`av-bake` → `av-server` & `web/`**
   - `manifest.json` (`schema_version = 2`, backwards-compatible with reading `v1`): build provenance (`dataset_revision`, `source_sha256`, `blender_version`, `baker_version`, `license_profile`: `"publishable" | "all"`), `systems[]`, `structures[]` (including `primary_tissue`, `dissection_layer`, `fiber_axis`, and per-LOD surface `pin_anchors`), and `attributions[]`.
   - Optional Ultra and Macro system shards extend the detail choices. See [study tools](study-tools.md) for the bake flags and independent version 1 local file formats.
   - `shards/<system_id>_<lod>.glb`: Per-system compressed binary glTF shards (`lod0`, `lod1`) using `EXT_meshopt_compression` + `KHR_mesh_quantization`. All primitives in a shard share a base vertex attribute layout (`POSITION`, `NORMAL`, `_AV_TISSUE` `u8x4` normalized `[tissueId, ao, curvature, longCoord]`), zero post-quantization degenerate triangles, split material seams, and deterministic node order matching `StructureRecord.batch_index` (`0..N-1`).
   - Muscle and tendon primitives can additionally carry `_AV_FLOW`, a normalized signed `i8x4` tangent and tendon fraction. The client fills the same batch attribute from the manifest axis on legacy shards.
   - Optional `manifest.surface` provides the shard metadata for a single exterior batch. The worker fetches and decodes it on first use. Its first tissue byte identifies an exterior channel and has no catalog meaning.
   - During non-immersive LOD1 startup the worker can download one additional compressed GLB while decoding the current one. The complete versioned URL must match before reuse. Decode, frame pacing and generation checks remain sequential.
   - In memory, small parts with up to 255 vertices use byte indices for picking and overlays. System indices retain their original width. The fast path stores radial offsets as normalized signed 16-bit components when each component fits in ±1 m, otherwise as floats.
   - Split allocates the second index buffer only for parts that can reach the second half, including hidden parts. Rejoining releases these buffers and per-vertex scratch space. XR skips refinement for systems entirely clear of the plane.
   - The worker scans all vertex tissue bytes for potentially expanded nerves or vessels. They retain an 8 mm safety margin during triangle partitioning and clipping. Other parts use 0.25 mm. Freehand caches the rotational sweep distance of each box in assembled mode, allowing up to 3 degrees and 25 mm between CPU checks while the GPU clips continuously.
   - A raw GLB must have one geometry primitive per unique source key. Duplicate keys and structures that collapse entirely after quantization of both simplified and original geometry abort the bake with the structure name.
   - `build_report.json`: Deterministic summary of matched structures, unmatched/orphan objects (never silently dropped), filtered counts, excluded NC/unlicensed entries, tissue classification metrics (`tissue_report`), degenerate triangle removals, triangle counts, and shard byte sizes.
   - `laterality_mismatches` lists retained source names whose whole bounding box contradicts the atlas side convention (+X left). The two lateral temporomandibular ligaments oppose the side of their matching disc and capsule in the reviewed source. Keep their source names and side metadata pending anatomical review.
   - `ATTRIBUTIONS.md`: Generated third-party provenance and license attribution file reflecting the active build profile.
3. **`av-server` → `web/`**
   - JSON API under `/api/v1/*` + SSE under `/api/v1/session/{code}/events` + content-addressed immutable static shards under `/assets/baked/shards/*.glb?v=<sha256_prefix>` (with `409 Conflict` + `no-store` protection against stale version tags).

### Two-stage explosion vector computation

Naive `(centroid - body_center)` pushes thoracic organs backward through the spine or causes concentric layers to overlap. Compute explosion vectors deterministically in `av-bake`:
- **Axial / regional bias vector:** based on anatomical system and body region (e.g., vertebral column slightly posterior, sternum/anterior ribs anterior-outward, superficial muscles outward from limb/trunk axis, viscera anterior/inferior-outward).
- **Local radial offset:** normalized vector from the local region centroid (e.g., skull center, thorax center, limb bone axis) scaled by layer depth.
- **Drill-down local vectors:** for major composite organs/regions (skull, heart, hand, foot), also precompute local-frame explosion vectors relative to the parent region's centroid.

## 4. Logical data model (in-memory manifest)

No database server is required. `av-server` loads the baked manifest (~3,000–5,000 structures, a few MB) into memory at startup and builds lightweight search indices (normalized Latin, Polish with diacritic folding, English, TA2 code).

Candidate manifest entities:

### `systems`
| Field | Candidate representation |
| --- | --- |
| `id` | Stable slug (`skeletal`, `muscular`, `vascular`, `nervous`, `visceral`, `connective`, ...) |
| `name_la`, `name_pl`, `name_en` | Localized system labels |
| `default_color` | Base linear/sRGB hex for uncolored or stylized shading |
| `spread_slot` | Precomputed arc angle / offset for System Spread mode |
| `shards` | Map of LOD level (`lod0`, `lod1`) to `.glb` filename, byte size, sha256, triangle count |

### `structures`
| Field | Candidate representation |
| --- | --- |
| `id` | Dense `u32` internal ID (aligned with `BatchedMesh` instance index within its shard) |
| `ta2_code` | Optional canonical Terminologia Anatomica 2 identifier |
| `za_name` | Original Z-Anatomy object identifier |
| `laterality` | `left`, `right`, `midline`, `bilateral` |
| `system_id` | Owning anatomical system slug |
| `region_id` | Anatomical region (`head`, `neck`, `thorax`, `abdomen`, `pelvis`, `upper_limb`, `lower_limb`) |
| `parent_id` | Optional logical parent structure ID (TA2 tree, decoupled from render graph) |
| `name_la`, `name_pl`, `name_en` | Display names |
| `description` | Optional short reference text + source URL |
| `shard_id`, `batch_index` | Shard assignment and deterministic slot in `THREE.BatchedMesh` |
| `bbox_min`, `bbox_max`, `centroid` | World-space `[f32; 3]` in meters (standing height ~1.75 m, feet at `y = 0`) |
| `explode_global` | `[f32; 3]` displacement vector at `t = 1.0` |
| `explode_local` | `[f32; 3]` displacement vector for Focus Drill-down |
| `layer_depth` | Legacy integer layer rank (deep → superficial) used by explosion amplitude |
| `dissection_layer` | Independent dissection layer (`0..=6`: skeleton, joints, viscera/CNS, vessels/nerves, deep muscle, superficial muscle, fascia/fat) |
| `primary_tissue` | Dominant visual `TissueKind` ID (`0..=24`) computed by pre-simplification surface area |
| `fiber_axis` | Unit PCA principal axis `[f32; 3]` for elongated structure / muscle fiber approximation |
| `pin_anchors` | Per-LOD (`lod0`, `lod1`) surface pin anchor candidates (`position`, `normal`, `view_dir`, `clearance`) lying directly on final triangles |
| `license_tag`, `attribution_id` | Provenance and license tracking |

## 5. Backend API contracts (`av-server`)

Built with Rust (edition 2024), Laravel Rust, Axum, and Tokio, serving both the API and the static `web/` frontend from a single binary:

| Operation | Candidate endpoint | Behavior |
| --- | --- | --- |
| Health & build info | `GET /health`, `GET /api/v1/build` | Dataset revision, license profile (`publishable`/`full`), structure and shard counts, optional `source_commit` from `AV_SOURCE_COMMIT` or local Git HEAD at startup |
| Full manifest / systems | `GET /api/v1/manifest`, `GET /api/v1/systems` | System catalog, shard URLs, LOD metadata, region presets |
| Structure search | `GET /api/v1/structures/search?q=&lang=&system=&limit=` | Diacritic-insensitive prefix/substring/TA2-code search across LA/PL/EN |
| Structure detail | `GET /api/v1/structures/{id}` | Full metadata, hierarchy ancestors/descendants, reference description, attribution |
| Baked shard delivery | `GET /assets/baked/{file}?v={sha256_12}` | Static `.glb` shards with `Cache-Control: public, max-age=31536000, immutable` when `?v=` matches current manifest hash (`max-age=60` unversioned, `409 Conflict` + `no-store` on stale version) |
| Pin Quiz generator | `POST /api/v1/quiz/generate` | Generates deterministic or random question sets filtered by system, region, and language |
| Watch captures | `POST /api/v1/demo-runs`, `POST /api/v1/demo-runs/{id}/shots/{scene}`, `POST /api/v1/demo-runs/{id}/finish` | [Private scene uploads and local review](demo-scenarios.md#5-server-capture-and-review) with a per-run bearer token and no download routes |
| Remote session SSE | `GET /api/v1/session/{code}/events`, `POST /api/v1/session/{code}/command` | Optional desktop-to-headset live control (highlight structure, trigger explode/preset, push quiz pin) |

The browser validates the build, systems and manifest source digests, schema versions and shard metadata before mounting. A disagreement triggers one fresh catalog request. Persistent failures expose a retry button, including on mobile. Exercise stale manifest, stale shard metadata and persistent mismatch with `node scripts/verify_catalog.mjs` against a running server using `AV_TEST_URL`.

## 6. WebXR client and GPU rendering architecture (`web/`)

Target performance budget on Meta Quest 3 (Meta Quest Browser, stereo):
- **Frame rate:** `72+ Hz` (`<= 13.9 ms` frame time).
- **Draw calls:** `< 150` total (target `10–30` for the full body plus spatial UI panels).
- **Visible triangles:** `500k–800k` at `LOD1` default for full-body VR; `LOD0` loaded dynamically on desktop or during Focus Drill-down.
- **Browser memory ceiling:** stay safely under `1 GB` total GPU + JS + WASM footprint.

### Batched rendering pipeline (`THREE.BatchedMesh` verification & fallback)

Verified directly against the locally vendored **A-Frame `1.7.0` / Three.js `r173`** bundle (`flight-shadow/web/vendor/aframe.min.js`):
- `THREE.BatchedMesh` is present with `addGeometry`, `addInstance`, `setMatrixAt`, `getMatrixAt`, `setVisibleAt`, `getVisibleAt`, `setColorAt`, `getColorAt`, `computeBoundingBox`, `computeBoundingSphere`, and `raycast`.
- `BatchedMesh.raycast()` iterates active visible instances, sets `drawRange` per geometry, transforms by `getMatrixAt(s).premultiply(this.matrixWorld)`, tests per-geometry bounds, and populates **`intersection.batchId = s`** (instance index) so hits map in O(1) to `structure_id`.

Verified Three.js `r173` caveats and required mitigations:
1. **`WEBGL_multi_draw` extension dependency (critical for Quest 3 draw calls):** In Three.js `r173`, `WebGLRenderer` calls `gl.multiDrawElementsWEBGL` only when `WEBGL_multi_draw` is available; otherwise it falls back to a CPU loop issuing one draw call per visible instance (breaking the `< 150` draw-call budget).
   - **Runtime check:** Probe `gl.getExtension('WEBGL_multi_draw')` on startup and log it in HUD telemetry and `docs/quest3-acceptance-checklist.md`.
   - **Fallback plan (if `WEBGL_multi_draw` is unavailable on a target browser):** Merge each system's static geometry into a single `THREE.BufferGeometry` with a per-vertex `aPartId` attribute and sample a small per-part transform/color/visibility `DataTexture` in the vertex shader (`onBeforeCompile`), preserving **1 draw call per system** with CPU AABB-broadphase raycasting against manifest bounds.
2. **Lazy `_colorsTexture` shader recompilation hitch:** The first call to `setColorAt()` lazily allocates `_colorsTexture` and triggers a WebGL program recompile (`batchingColor: false -> true`). Always initialize every instance color via `setColorAt()` during initial shard setup before entering XR.
3. **CPU sorting & explosion frustum culling:** Disable per-frame opaque sorting (`batchedMesh.sortObjects = false`) and expand `boundingBox` / `boundingSphere` to cover the full explosion envelope (`t ∈ [0, 1]`) so exploded structures are never prematurely frustum-culled.
4. **Uniform vertex layout:** `addGeometry()` requires identical vertex attribute sets across all geometries inside a `BatchedMesh`; `av-bake` must emit uniform `POSITION` + `NORMAL` indexed buffers per shard.

Runtime pipeline rules:
- Never instantiate one `<a-entity>` or `THREE.Mesh` per anatomical structure.
- Load each anatomical system shard in a **Web Worker** using `MeshoptDecoder` (WASM) so parsing and buffer decompression never stall XR head tracking.
- Populate one **`THREE.BatchedMesh`** per anatomical system (or material class):
  - **Dissection / Explosion:** update per-structure transforms via `setMatrixAt(batchIndex, mat4)` using precomputed `explode_global` / `explode_local` vectors — zero geometry rebuilds.
  - **Visibility / Isolation:** toggle individual organs instantaneously via `setVisibleAt(batchIndex, bool)` without rebuilding index buffers.
  - **Hover / Selection / Pinning:** tint structures via `setColorAt(batchIndex, color)` and resolve raycast hits directly via Three.js `intersection.batchId` → `structure_id` (using a manifest AABB broadphase on Quest 3 to keep per-frame laser raycasts well inside the `13.9 ms` budget).
  - **Ghosting:** toggle translucent/wireframe ghost material layer for non-focused systems.
  - **Sectioning:** bind a shared `THREE.Plane` to system materials (`renderer.localClippingEnabled = true`) driven by the left controller pose in VR/MR or an axis slider/gizmo on desktop.

### VR and Mixed Reality switching

- Support both **`immersive-vr`** (high-contrast dark studio environment following The Mechanics dark tokens) and **`immersive-ar`** (color passthrough with transparent canvas clear color and opaque floor/backdrop disabled) from a single toggle on the control deck.
- Reuse the proven 3-panel curved spatial cockpit (`nav`, `ctrl`, `info`), exact ray termination on panels, label occlusion behind nearer panels, on-panel A–Z VR keyboard, and Touch Plus ergonomics from `flight-shadow`.

## 7. Deployment and security

- Bind `av-server` to `127.0.0.1:<port>` by default during LAN development.
- Terminate TLS in front of `av-server` using Caddy with `mkcert` or a local CA (`scripts/run-https-proxy.sh`), providing the trusted HTTPS origin required by Meta Quest Browser for WebXR.
- Keep all credentials, local TLS keys, raw archives, and baked asset directories outside Git.
