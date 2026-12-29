//! Binary entry point for `av-server` (Anatomia Virtualis HTTP/SSE server).

use anyhow::Result;
use av_core::schema::AtlasManifest;
use av_server::{AppState, build_router, demo};
use clap::Parser;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Instant;
use tracing::{info, warn};

#[derive(Parser, Debug)]
#[command(
    name = "av-server",
    about = "Anatomia Virtualis catalog API and WebXR static server"
)]
struct Settings {
    /// Local bind address (keep on 127.0.0.1 behind a local HTTPS proxy for Quest 3).
    #[arg(long, env = "AV_BIND", default_value = "127.0.0.1:8080")]
    bind: SocketAddr,

    /// Directory containing the static `web/` frontend.
    #[arg(long, env = "AV_WEB_DIR", default_value = "./web")]
    web_dir: PathBuf,

    /// Directory containing baked `manifest.json` and compressed `.glb` shards.
    #[arg(long, env = "AV_BAKED_DIR", default_value = "./assets/baked")]
    baked_dir: PathBuf,

    /// Optional independent HRA catalog. Never overlay its IDs on Z-Anatomy.
    #[arg(long, env = "AV_FEMALE_DIR")]
    female_dir: Option<PathBuf>,

    /// Optional experimental composite with separate structure IDs and sessions.
    #[arg(long, env = "AV_FITTED_DIR")]
    fitted_dir: Option<PathBuf>,

    /// Private Watch output directory. Set to "off" to disable capture storage.
    #[arg(long, env = "AV_DEMO_DIR", default_value = "logs/demo")]
    demo_dir: PathBuf,

    /// Validate the complete publishable image input, then exit without listening.
    #[arg(long)]
    check_publishable: bool,
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        if let Ok(mut term) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = term.recv() => {},
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let boot_start = Instant::now();
    let settings = Settings::parse();
    let manifest_path = settings.baked_dir.join("manifest.json");
    // Serve files and catalog from one generation for the lifetime of the router.
    #[cfg(target_os = "linux")]
    let _atlas_lock = if settings.baked_dir.try_exists()? {
        Some(av_core::output::lock_directory(&settings.baked_dir, false)?)
    } else {
        None
    };
    let manifest = if manifest_path.try_exists()? {
        let raw = fs::read_to_string(&manifest_path)?;
        let parsed = AtlasManifest::from_json_str(&raw)?;
        Some(parsed)
    } else {
        warn!(
            path = %manifest_path.display(),
            "no baked manifest found; running in bootstrap mode"
        );
        None
    };

    let optional = [
        ("/female", settings.female_dir.as_ref(), "HRA United Female"),
        (
            "/fitted",
            settings.fitted_dir.as_ref(),
            "Female reconstruction",
        ),
    ];
    #[cfg(target_os = "linux")]
    let mut _locks = Vec::new();
    let mut catalogs = Vec::new();
    for (prefix, dir, expected) in optional {
        let Some(dir) = dir else { continue };
        #[cfg(target_os = "linux")]
        _locks.push(av_core::output::lock_directory(dir, false)?);
        let m = AtlasManifest::from_json_str(&fs::read_to_string(dir.join("manifest.json"))?)?;
        anyhow::ensure!(
            m.provenance.dataset_name == expected,
            "Expected {expected} for {prefix}"
        );
        if settings.check_publishable {
            av_core::output::verify(dir, &m, true)?;
        }
        let mut catalog = AppState::from_manifest(settings.web_dir.clone(), dir.clone(), Some(m))?;
        catalog.catalog_prefix = prefix;
        catalogs.push(catalog);
    }
    if settings.check_publishable {
        let atlas = manifest
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Missing manifest"))?;
        return av_core::output::verify(&settings.baked_dir, atlas, true);
    }
    let mut state = AppState::from_manifest(settings.web_dir, settings.baked_dir, manifest)?;
    for catalog in catalogs.iter_mut().chain(std::iter::once(&mut state)) {
        catalog.female_available = settings.female_dir.is_some();
        catalog.fitted_available = settings.fitted_dir.is_some();
    }
    if settings.demo_dir != std::path::Path::new("off") {
        info!(path = %settings.demo_dir.display(), "Watch capture directory");
        state.demo = Some(demo::Store::new(settings.demo_dir).into());
    }
    if let Some(catalog) = &state.catalog {
        let m = catalog.manifest();
        info!(
            structures = m.structures.len(),
            systems = m.systems.len(),
            index_ms = format!("{:.2}", state.load_time_ms),
            boot_ms = format!("{:.2}", boot_start.elapsed().as_secs_f64() * 1000.0),
            path = %manifest_path.display(),
            "loaded baked atlas manifest into memory"
        );
    }

    match state.telemetry.file_path() {
        Some(path) => info!(path = %path.display(), "client telemetry JSONL logging enabled"),
        None => info!("client telemetry kept in memory only (set AV_TELEMETRY_LOG to persist)"),
    }

    let heartbeat = state.heartbeat.clone();
    let sessions: Vec<_> = catalogs
        .iter()
        .chain(std::iter::once(&state))
        .map(|catalog| catalog.sessions.clone())
        .collect();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            for sessions in &sessions {
                sessions.expire().await;
            }
        }
    });
    let mut router = build_router(state).await?;
    for catalog in catalogs {
        let prefix = catalog.catalog_prefix;
        let routes = av_server::catalog_routes(&catalog)
            .layer(tower_http::compression::CompressionLayer::new().no_br())
            .with_state(catalog);
        router = router.nest_service(prefix, routes);
    }
    let listener = tokio::net::TcpListener::bind(settings.bind).await?;
    let addr = listener.local_addr()?;

    let (hb_stop_tx, hb_stop_rx) = tokio::sync::watch::channel(false);
    heartbeat.clone().spawn_loop(addr, hb_stop_rx);

    info!(
        heartbeat_seconds = heartbeat.interval_secs(),
        total_startup_ms = format!("{:.2}", boot_start.elapsed().as_secs_f64() * 1000.0),
        "av-server listening on http://{addr}"
    );

    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = hb_stop_tx.send(true);
        })
        .await?;
    Ok(())
}
