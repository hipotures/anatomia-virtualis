//! Binary entry point for `av-server` (Anatomia Virtualis HTTP/SSE server).

use anyhow::Result;
use av_core::schema::AtlasManifest;
use av_server::{AppState, build_router};
use clap::Parser;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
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

    let settings = Settings::parse();
    let manifest_path = settings.baked_dir.join("manifest.json");
    let manifest = if manifest_path.exists() {
        let raw = fs::read_to_string(&manifest_path)?;
        let parsed: AtlasManifest = serde_json::from_str(&raw)?;
        info!(
            structures = parsed.structures.len(),
            systems = parsed.systems.len(),
            path = %manifest_path.display(),
            "loaded baked atlas manifest into memory"
        );
        Some(Arc::new(parsed))
    } else {
        warn!(
            path = %manifest_path.display(),
            "no baked manifest found; running in bootstrap mode"
        );
        None
    };

    let router = build_router(AppState {
        web_dir: settings.web_dir,
        baked_dir: settings.baked_dir,
        manifest,
    })
    .await?;

    let listener = tokio::net::TcpListener::bind(settings.bind).await?;
    let addr = listener.local_addr()?;
    info!("av-server listening on http://{addr}");

    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}
