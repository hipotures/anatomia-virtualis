# Anatomia Virtualis

**Open-source 3D human anatomy atlas for Desktop, VR, and Mixed Reality.**

Anatomia Virtualis is a browser-based, self-hosted anatomical exploration and dissection instrument built for desktop browsers and standalone headsets such as Meta Quest 3 (both `immersive-vr` and `immersive-ar` color passthrough). It pairs an offline Rust asset-baking pipeline with a batched WebXR renderer so users can inspect, isolate, explode, cross-section, and quiz thousands of anatomical structures at 72+ Hz without proprietary apps, subscriptions, or PCVR lock-in.

Anatomia Virtualis is an educational and visual exploration tool, not a certified clinical, diagnostic, or surgical navigation system.

See [experimental study tools](docs/study-tools.md) for higher-detail baking, preparations, reference packs and instructor access.

The release image includes a [separate female internal anatomy reference](docs/study-tools.md#hra-united-female)
from HuBMAP HRA. Choose **Systems → Female · HRA** before entering XR.
An optional [experimental female reconstruction](docs/female-reconstruction.md) combines HRA, Denver lower-limb muscles and fitted Z-Anatomy structures in a separate catalog.
Select a muscle in Z-Anatomy for attachment sites and related nerve groups.
Selected bones and organs also provide a landmark menu.

## Planned experience

- Explore the full human body at room scale (`1:1`) in VR or Mixed Reality passthrough, or inspect it on a standard desktop browser.
- Search structures across **Terminologia Anatomica 2 (TA2)** in **Latin, Polish, and English**.
- Toggle anatomical systems independently (skeletal, muscular, vascular, nervous, visceral, connective, and regional groupings).
- Dissect interactively using four core modes:
  - **Radial Exploded View** (smooth continuous separation with controller gestures or slider).
  - **System Spread** (fan out whole anatomical systems in an arc around the observer).
  - **Focus Drill-down** (isolate and scale a chosen organ or region, then explode its sub-components).
  - **Freehand Clipping Plane** (attach a real-time sectioning plane to a VR controller to slice at any angle).
- Practice and run **3D Pin Quizzes** (identify pinned structures or locate named structures in 3D space), with optional live remote control from a desktop browser over SSE.

## Target architecture

```text
Z-Anatomy (.blend) + TA2.csv (LA/PL/EN)
                 |
                 v
   Minimal headless Blender dump (raw geometry + extras.za_name)
                 |
                 v
   Rust offline baker (av-bake: TA2 join, license filter,
   LOD simplification, Meshopt compression, explosion vectors)
                 |
                 v
   Baked .glb shards + static manifest (outside Git)
                 |
                 v
   Rust HTTP + SSE server (av-server: Laravel Rust / Axum / Tokio)
                 |
                 v
   Browser WebXR client (A-Frame / Three.js BatchedMesh / The Mechanics)
```

No external database (such as ClickHouse or PostgreSQL) is required for the core atlas. The structured TA2 catalog and precomputed layout metadata fit comfortably in server memory.

## Getting started (M0–M5)

External anatomical assets and headless Blender are kept outside Git. A single helper script downloads Z-Anatomy (`Z-Anatomy.zip`, `TA2.csv`, `License.txt`, ~84 MB) into the gitignored `data/z-anatomy/` directory and installs standalone Blender 3.6 LTS into `~/.local/opt/` (no `sudo` required on Linux `x86_64`):

```bash
./scripts/fetch-assets.sh          # downloads Z-Anatomy + standalone Blender 3.6 LTS
cargo test --workspace             # runs unit & API integration tests on synthetic fixtures
```

The default download checks the archive, terminology and license against `scripts/z-anatomy.sha256`. For another revision use a separate data directory and an explicit `AV_Z_ANATOMY_REF`. Record it with `--dataset-revision` when baking. Use one Blender thread for repeatable normal accumulation. The build report records exact raw GLB and TA2 digests independently of the optional upstream `--source-sha256`.

Extract raw geometry from `Startup.blend` and bake publishable Meshopt-compressed `.glb` shards (`LOD0` + `LOD1`):

```bash
~/.local/bin/blender --background --factory-startup --threads 1 --python-exit-code 1 --python scripts/extract_z_anatomy.py -- \
  --blend ./data/z-anatomy/unpacked/Z-Anatomy/Startup.blend --out-dir ./assets/raw
cargo run --release -p av-bake -- \
  --raw-meta ./assets/raw/raw_scene_meta.json \
  --raw-glb ./assets/raw/raw_geometry.glb \
  --ta2-csv ./data/z-anatomy/TA2.csv \
  --translations-csv ./assets/raw/translations.csv \
  --out-dir ./assets/baked --publishable --retain-unmatched
```

Use a dedicated bake directory. A successful bake replaces its entire generated output, including optional levels and metadata-only builds. Stop the server before replacing its atlas and restart it to load the new catalog. On Linux the server holds a shared directory lock so a concurrent bake cannot replace the files under a live catalog. To build during a session, use another output directory. Run `cargo run --release -p av-server -- --check-publishable --baked-dir assets/baked` to verify the distribution profile, file list and shard digests.

Start the local server (bound to `127.0.0.1:8080`) and optional Caddy HTTPS proxy for Meta Quest 3 WebXR (`immersive-vr` / `immersive-ar`):

```bash
cargo run --release -p av-server -- --baked-dir ./assets/baked
./scripts/run-https-proxy.sh       # terminates TLS on :8443 -> 127.0.0.1:8080
```

Open `http://127.0.0.1:8080` on desktop, or `https://<LAN-IP>:8443` (optionally `?session=MED1` for live Remote Instructor SSE) in Meta Quest Browser.

For the [surface detail features](docs/visual-detail.md), re-extract and bake as above, then restart the server. On a phone choose **Controls → Systems → Skin view** to load the exterior on demand. On desktop use **Skin view** under Anatomical Systems. In XR use the eighth slot in the systems panel. **Idle anti-aliasing** in Technical settings is optional and available on desktop only.

Choose **Demo** for the [Red Thread guided tour](docs/demo-scenarios.md). On phones use **Controls → More → Demo**. Select **Practice · Find the arch** for an untimed, text-guided lesson with local results. The local server saves each Watch run under `logs/demo/<run-id>/`. Wait for the save receipt, then open that folder's `contact-sheet.html` in a browser to review the images or compare two runs. Keep this directory private. Set `AV_DEMO_DIR=off` to disable storage, as in the default container.

Run `./scripts/fetch-assets.sh --help` for options (`--skip-blender`, `--skip-dataset`, `--data-dir`, `--force`).

## Documentation

- [Product vision and interaction model](docs/vision.md)
- [Data pipeline and system architecture](docs/architecture.md)
- [Technology stack and reference projects](docs/technology.md)
- [Development roadmap and milestones (M0–M5)](docs/roadmap.md)
- [M0–M1 extraction, baking, and server benchmarks](docs/benchmarks.md)
- [M2 desktop 3D atlas validation](docs/m2-validation.md)
- [M3–M5 Meta Quest 3 VR, MR, Pin Quizzes & Remote SSE](docs/vr-quest3.md)
- [Meta Quest 3 physical acceptance checklist](docs/quest3-acceptance-checklist.md)
- [Agent contribution instructions](AGENTS.md)

## Data sources and attribution

The initial anatomical dataset is built from [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy) (derived from BodyParts3D and Wikipedia definitions, licensed under CC BY-SA 4.0) and its `TA2.csv` terminology export.

Raw archives and generated 3D assets are kept external to Git. The baking pipeline tracks provenance and provides a `--publishable` filter to exclude third-party sub-models carrying Non-Commercial (NC) terms or missing explicit license statements.

The separate HRA catalog adapts [United Female v1.10](https://doi.org/10.48539/HBM637.DWBM.744)
by Kristen Browne and Heidi Schlehlein (2026), HuBMAP, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The importer selects internal structures, adjusts the origin, welds vertices,
assigns tissue classes and creates compressed levels of detail.

## License

The source code and documentation in this repository are released under [CC0 1.0 Universal](LICENSE). Third-party anatomical models, terminology tables, and external dependencies retain their respective licenses and attribution requirements.
