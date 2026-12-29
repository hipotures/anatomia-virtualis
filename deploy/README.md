# OCI & HomeStack Runtime Contract (`anatomia-virtualis`)

`Anatomia Virtualis` can be run either directly on a host (with `./scripts/run-https-proxy.sh` for LAN Meta Quest 3 WebXR) or deployed as a stateless unprivileged Proxmox LXC container via HomeStack (`.homestack/services/anatomia-virtualis/`), where Pangolin terminates public HTTPS and handles remote SSO authentication.

## Runtime Contract

The image build needs both `assets/baked` (Z-Anatomy with selective Macro)
and `assets/female` (HRA United Female). Use the two bake commands in the
[release workflow](../.github/workflows/ci.yml). The image validates both
directories and sets `AV_FEMALE_DIR`. The secondary catalog uses the
`/female` route prefix and a separate session namespace. No Ultra copies
are shipped. API and static responses support gzip to limit concurrent
compression memory. The preflight measurements below describe the older
single-catalog image.

- **Containerfile:** [`../Containerfile`](../Containerfile) (`linux/amd64`, multi-stage build).
- **Base image & why:** `docker.io/library/alpine:3.24.2` pinned by digest. `av-server` + `av-core` are pure Rust and link statically against musl (`x86_64-unknown-linux-musl`, `+crt-static`, stripped, verified zero `INTERP`). Alpine keeps unpacked rootfs tiny (`52.9 MB` including the full `2,799`-structure `LOD0`+`LOD1` publishable atlas) and is recognized natively by Proxmox OCI LXC import for `/etc/hosts` and `/etc/resolv.conf`.
- **Runtime user:** fixed nonroot user `app` (`10001:10001`).
- **Listening port:** `8080/tcp` plain HTTP (`AV_BIND=0.0.0.0:8080`). No bundled TLS certificates or application login; Pangolin terminates public HTTPS and SSO externally, while LAN clients connect directly.
- **State & persistence:** strictly **stateless** (`persistence: {}`). All baked shards (`--publishable`, `CC BY-SA 4.0` with `ATTRIBUTIONS.md`) and static frontend files are read-only under `/opt/anatomia-virtualis/`. Nothing is written to disk at runtime; logs go to stdout/stderr.
- **Optional Watch storage** is disabled in the image (`AV_DEMO_DIR=off`). To opt in on a trusted deployment, mount a separate persistent directory writable by UID 10001, for example `--mount type=bind,src=/srv/av-demo,dst=/var/lib/av/demo -e AV_DEMO_DIR=/var/lib/av/demo`. Keep it outside served assets. Limit access to the application, apply disk quotas and plan retention. Each run can store up to 512 MiB of PNGs. See [capture and review](../docs/demo-scenarios.md#5-server-capture-and-review).
- **Health & telemetry endpoints:**
  - `GET /health/live` (`application/health+json`): liveness + loopback HTTP heartbeat (`heartbeat:age`, `heartbeat:count`), `503` if age exceeds `3 × HOMESTACK_HEARTBEAT_SECONDS`.
  - `GET /health/ready` (`application/health+json`): readiness (`heartbeat` + `catalog:loaded`), used by HomeStack and Pangolin health checks.
  - `GET /.well-known/homestack/status` (`application/json`, `Cache-Control: no-store`): HomeStack telemetry schema 3 (`schema`, `status`, on-demand `VmRSS` in `process_rss_bytes`).
  - `GET /health`: retained for backward compatibility with local scripts.
- **Deployment inputs:** none (`inputs: []`). HomeStack optionally injects `HOMESTACK_HEARTBEAT_SECONDS` (default `60`).

## Preflight Measurement Record

```text
Image / commit: localhost/anatomia-virtualis:preflight (built on HEAD 381bd16 + M5 HomeStack endpoints)
Base image and why: docker.io/library/alpine:3.24.2 (static Rust musl binary, ~52.9 MB unpacked with full LOD0+LOD1 publishable atlas, native Proxmox Alpine LXC detection)
Runtime used: OCI runtime (Podman 5.7.0 rootless/unprivileged with --cpus=1 --memory=128m --memory-swap=128m)
Workload and duration: Cold start, /health/live, /health/ready, /.well-known/homestack/status (VmRSS check), full M2/M3/M4/M5 live suites (all 7 LOD1 + skeletal LOD0 Meshopt shards, search, quiz, live SSE), 32-request concurrent burst (Brotli manifest, PL search, 5 MB muscular_lod0.glb, quiz, 404), 10s heartbeat progression wait, and container restart (~16 s total)
CPU declared / observed: 1 core / 478.7 ms total CPU usage across suite + burst, 0 throttled periods (nr_throttled=0)
Memory declared / observed peak / OOM events: 128M / 17.07 MiB peak (17,895,424 bytes; steady 6.48 MiB) / oom=0, oom_kill=0
Swap declared: 0M (--memory-swap=128m)
Rootfs declared / used: 128M / 52.9 MB unpacked image (25.0 MB /opt/anatomia-virtualis + 17.3 MB stripped static av-server + Alpine base; zero runtime writes)
Home declared / used (or: no persistence): no persistence (stateless)
Health, readiness and telemetry: /health/live 200 (heartbeat:count 1 -> 2 over 10 s interval), /health/ready 200 (catalog:loaded pass), /.well-known/homestack/status 200 (schema=3, status=pass, process_rss_bytes=15,257,600 matching /proc/1/status VmRSS 14,872 kB); stalled-heartbeat 503/fail transition verified in unit test homestack_health_heartbeat_and_status_telemetry_work
Restart / fresh-root result: Clean restart in 13.44 ms (cold boot 14.97 ms), /health/ready 200 immediately
Not tested: Incus/Proxmox LXC system container deployment and Pangolin public resource routing (tested in unprivileged Podman OCI runtime)
```

### Optional instructor access

Supply `AV_INSTRUCTOR_TOKEN` as a runtime secret to enable session writes. See [instructor sessions](../docs/study-tools.md#instructor-sessions) for the token format and viewer access.
