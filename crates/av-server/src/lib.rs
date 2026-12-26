//! HTTP and SSE backend library for Anatomia Virtualis (`av-server`).
//!
//! Uses Laravel Rust (`0.3`), Axum (`0.8`), Tokio (`1`), and `tower-http` (`0.6`),
//! serving an in-memory baked manifest and static `web/` frontend without an external DB.

use anyhow::Result;
use av_core::schema::{AtlasManifest, SCHEMA_VERSION};
use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::http::header;
use axum::response::Response;
use axum::routing::get;
use laravel::http::middleware::TrustHosts;
use laravel::prelude::{Application, Router as LaravelRouter};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

/// Shared immutable server state loaded at startup.
#[derive(Clone)]
pub struct AppState {
    pub web_dir: PathBuf,
    pub baked_dir: PathBuf,
    pub manifest: Option<Arc<AtlasManifest>>,
}

/// Build the Laravel Rust + Axum application router.
pub async fn build_router(state: AppState) -> Result<Router> {
    let application = Application::configure()
        .with_routing(|routing, _| {
            routing.routes(|_r: &mut LaravelRouter| {});
        })
        .with_middleware(|middleware, _| {
            middleware.remove::<TrustHosts>();
        })
        .try_create()
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    application
        .boot()
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?;

    let web_dir = state.web_dir.clone();
    let baked_dir = state.baked_dir.clone();

    let cors = CorsLayer::new().allow_origin(Any).allow_methods(Any);

    let api = Router::new()
        .route_service("/", ServeFile::new(web_dir.join("index.html")))
        .nest_service("/static", ServeDir::new(web_dir.join("static")))
        .nest_service("/vendor", ServeDir::new(web_dir.join("vendor")))
        .nest_service("/assets/baked", ServeDir::new(baked_dir))
        .route("/health", get(health))
        .route("/api/v1/build", get(build_info))
        .layer(cors)
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                response.headers_mut().insert(
                    header::X_CONTENT_TYPE_OPTIONS,
                    header::HeaderValue::from_static("nosniff"),
                );
                response
            },
        ))
        .with_state(state);

    Ok(application.into_router().merge(api))
}

async fn health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "av-server",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn build_info(State(state): State<AppState>) -> Json<Value> {
    match &state.manifest {
        Some(manifest) => Json(json!({
            "schema_version": manifest.schema_version,
            "loaded": true,
            "provenance": manifest.provenance,
            "system_count": manifest.systems.len(),
            "structure_count": manifest.structures.len(),
        })),
        None => Json(json!({
            "schema_version": SCHEMA_VERSION,
            "loaded": false,
            "system_count": 0,
            "structure_count": 0,
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    #[tokio::test]
    async fn health_and_build_endpoints_respond_ok() {
        let app = build_router(AppState {
            web_dir: PathBuf::from("./web"),
            baked_dir: PathBuf::from("./assets/baked"),
            manifest: None,
        })
        .await
        .expect("build router");

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("health response");
        assert_eq!(resp.status(), StatusCode::OK);

        let resp_build = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/build")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .expect("build info response");
        assert_eq!(resp_build.status(), StatusCode::OK);
    }
}
