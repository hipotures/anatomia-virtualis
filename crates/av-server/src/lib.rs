//! HTTP and SSE backend library for Anatomia Virtualis (`av-server`).
//!
//! Uses Laravel Rust (`0.3`), Axum (`0.8`), Tokio (`1`), and `tower-http` (`0.6`),
//! serving an in-memory baked manifest, diacritic-insensitive TA2 search API,
//! immutable compressed `.glb` shards, and static `web/` frontend without an external DB.

pub mod demo;
pub mod health;
pub mod session;
pub mod telemetry;

use anyhow::Result;
use av_core::quiz::{QuizGenerateRequest, generate_quiz};
use av_core::schema::{AtlasManifest, SCHEMA_VERSION};
use av_core::search::{AtlasCatalog, SearchLang, SearchQuery, parse_region_slug};
use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures_core::Stream;
use health::HeartbeatTracker;
use laravel::http::middleware::TrustHosts;
use laravel::prelude::{Application, Router as LaravelRouter};
use serde::Deserialize;
use serde_json::{Value, json};
use session::{RemoteCommand, SessionHub, normalize_session_code};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

const HEADER_SERVER_TIMING: HeaderName = HeaderName::from_static("server-timing");

/// Shared immutable server state loaded once at startup.
#[derive(Clone)]
pub struct AppState {
    pub female_available: bool,
    pub fitted_available: bool,
    pub catalog_prefix: &'static str,
    pub web_dir: PathBuf,
    pub baked_dir: PathBuf,
    pub catalog: Option<Arc<AtlasCatalog>>,
    pub manifest_json: Option<Bytes>,
    pub shard_versions: Arc<HashMap<String, String>>,
    source_commit: Option<String>,
    pub load_time_ms: f64,
    pub sessions: Arc<SessionHub>,
    instructor_token: Option<String>,
    pub heartbeat: Arc<HeartbeatTracker>,
    pub telemetry: Arc<telemetry::TelemetrySink>,
    pub demo: Option<Arc<demo::Store>>,
}

fn short_shard_version(sha256: &str) -> String {
    sha256.chars().take(12).collect()
}

impl AppState {
    /// Construct `AppState` from an optional loaded `AtlasManifest`, indexing the
    /// catalog and pre-serializing the manifest bytes for fast `/api/v1/manifest` delivery.
    pub fn from_manifest(
        web_dir: PathBuf,
        baked_dir: PathBuf,
        manifest: Option<AtlasManifest>,
    ) -> Result<Self> {
        let source_commit = std::env::var("AV_SOURCE_COMMIT")
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| {
                let out = std::process::Command::new("git")
                    .args(["rev-parse", "HEAD"])
                    .output()
                    .ok()?;
                out.status
                    .success()
                    .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
            });
        let started = Instant::now();
        let mut versions = HashMap::new();
        let (catalog, manifest_json) = if let Some(mut m) = manifest {
            for meta in m.all_shards() {
                if !meta.sha256.is_empty() {
                    versions.insert(
                        meta.file.trim_start_matches('/').to_string(),
                        short_shard_version(&meta.sha256),
                    );
                }
            }
            // Only deliver the selected structure's study data via the detail route.
            let study = std::mem::take(&mut m.study);
            let bytes = Bytes::from(serde_json::to_vec(&m)?);
            m.study = study;
            let cat = Arc::new(AtlasCatalog::new(m));
            (Some(cat), Some(bytes))
        } else {
            (None, None)
        };
        Ok(Self {
            female_available: false,
            fitted_available: false,
            catalog_prefix: "",
            web_dir,
            baked_dir,
            catalog,
            manifest_json,
            shard_versions: Arc::new(versions),
            source_commit,
            load_time_ms: started.elapsed().as_secs_f64() * 1000.0,
            sessions: Arc::new(SessionHub::new()),
            instructor_token: std::env::var("AV_INSTRUCTOR_TOKEN")
                .ok()
                .filter(|v| v.len() >= 24 && v.bytes().all(|c| c.is_ascii_graphic())),
            heartbeat: Arc::new(HeartbeatTracker::from_env()),
            telemetry: Arc::new(telemetry::TelemetrySink::from_env()),
            demo: None,
        })
    }
}

struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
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

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .expose_headers([HEADER_SERVER_TIMING]);

    let api = Router::new()
        .route_service("/", ServeFile::new(web_dir.join("index.html")))
        .nest_service("/static", ServeDir::new(web_dir.join("static")))
        .nest_service("/vendor", ServeDir::new(web_dir.join("vendor")))
        .nest_service(
            "/assets/scenarios",
            ServeDir::new(web_dir.join("assets/scenarios")),
        )
        .merge(catalog_routes(&state))
        .route("/health", get(health))
        .route("/health/live", get(health_live))
        .route("/health/ready", get(health_ready))
        .route("/.well-known/homestack/status", get(homestack_status))
        .route(
            "/api/v1/telemetry",
            post(post_telemetry).layer(axum::extract::DefaultBodyLimit::max(
                telemetry::MAX_SNAPSHOT_BYTES,
            )),
        )
        .route("/api/v1/telemetry/recent", get(get_telemetry_recent))
        .layer(CompressionLayer::new().no_br())
        .layer(cors)
        // Demo writes are same-origin only. Never serve the output directory.
        .merge(demo::routes())
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                response.headers_mut().insert(
                    header::X_CONTENT_TYPE_OPTIONS,
                    HeaderValue::from_static("nosniff"),
                );
                response
            },
        ))
        .with_state(state);

    Ok(application.into_router().merge(api))
}

/// Keep IDs, quizzes, sessions and shard digests local to one dataset.
pub fn catalog_routes(state: &AppState) -> Router<AppState> {
    let baked = Router::new()
        .fallback_service(ServeDir::new(state.baked_dir.clone()))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            baked_asset_cache_headers,
        ));
    Router::new()
        .nest("/assets/baked", baked)
        .route("/api/v1/build", get(build_info))
        .route("/api/v1/manifest", get(get_manifest))
        .route("/api/v1/systems", get(get_systems))
        .route("/api/v1/structures/search", get(search_structures))
        .route("/api/v1/structures/{id}", get(get_structure_detail))
        .route("/api/v1/quiz/generate", post(post_quiz_generate))
        .route("/api/v1/session/{code}/events", get(get_session_events))
        .route("/api/v1/session/{code}/command", post(post_session_command))
}

/// Accept one client debug telemetry snapshot (JSON object) and store it.
async fn post_telemetry(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Result<StatusCode, ApiError> {
    let Value::Object(obj) = body else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "telemetry snapshot must be a JSON object".into(),
        ));
    };
    let rec = state.telemetry.record(obj);
    let text = |k: &str| {
        rec.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("-")
            .to_string()
    };
    let num = |k: &str| rec.get(k).and_then(|v| v.as_f64()).unwrap_or(-1.0);
    let (sid, mode, occl) = (text("sid"), text("xr"), text("occl"));
    let (fps, p95_ms, dc) = (num("fps"), num("p95"), num("dc"));
    tracing::info!(
        target: "av_telemetry",
        %sid,
        %mode,
        fps,
        p95_ms,
        dc,
        %occl,
        "client telemetry"
    );
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct TelemetryRecentParams {
    n: Option<usize>,
    sid: Option<String>,
}

/// Return the most recent telemetry snapshots (oldest first).
async fn get_telemetry_recent(
    State(state): State<AppState>,
    Query(params): Query<TelemetryRecentParams>,
) -> Json<Value> {
    let n = params.n.unwrap_or(200).clamp(1, telemetry::RING_CAPACITY);
    let items = state.telemetry.recent(n, params.sid.as_deref());
    Json(json!({ "count": items.len(), "items": items }))
}

fn extract_query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
            && !v.is_empty()
        {
            return Some(v);
        }
    }
    None
}

async fn baked_asset_cache_headers(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let rel_path = req.uri().path().trim_start_matches('/').to_string();
    let is_glb = rel_path.ends_with(".glb");
    let allowed = match rel_path.as_str() {
        "manifest.json" | "build_report.json" | "ATTRIBUTIONS.md" => state.catalog.is_some(),
        "macro_source.json" => state.catalog.as_ref().is_some_and(|c| {
            c.manifest()
                .systems
                .iter()
                .any(|sys| sys.shards.contains_key(&av_core::schema::LodLevel::Macro))
        }),
        _ => state.shard_versions.contains_key(&rel_path),
    };
    if !allowed {
        return StatusCode::NOT_FOUND.into_response();
    }
    let requested_v = extract_query_param(req.uri().query(), "v").map(ToOwned::to_owned);

    if is_glb
        && let Some(req_v) = requested_v.as_deref()
        && let Some(expected_v) = state.shard_versions.get(&rel_path)
        && req_v != expected_v
    {
        let mut mismatch = (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "shard version mismatch; refresh /api/v1/systems",
                "expected_version": expected_v,
            })),
        )
            .into_response();
        mismatch
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return mismatch;
    }

    let mut resp = next.run(req).await;
    if resp.status().is_success() {
        let value = if is_glb
            && let Some(req_v) = requested_v.as_deref()
            && state
                .shard_versions
                .get(&rel_path)
                .is_some_and(|exp| exp == req_v)
        {
            HeaderValue::from_static("public, max-age=31536000, immutable")
        } else {
            HeaderValue::from_static("public, max-age=60")
        };
        resp.headers_mut().insert(header::CACHE_CONTROL, value);
    }
    resp
}

async fn health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "av-server",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

fn health_json_response(ok: bool, body: Value) -> Response {
    let status = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    let bytes = serde_json::to_vec(&body).unwrap_or_else(|_| b"{\"status\":\"fail\"}".to_vec());
    let mut resp = (status, bytes).into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/health+json"),
    );
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

async fn health_live(State(state): State<AppState>) -> Response {
    let (ok, body) = state.heartbeat.live_payload();
    health_json_response(ok, body)
}

async fn health_ready(State(state): State<AppState>) -> Response {
    let (ok, body) = state.heartbeat.ready_payload(state.catalog.is_some());
    health_json_response(ok, body)
}

async fn homestack_status(State(state): State<AppState>) -> Response {
    let body = state.heartbeat.homestack_status_payload();
    let mut resp = Json(body).into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

async fn build_info(State(state): State<AppState>) -> Json<Value> {
    match &state.catalog {
        Some(catalog) => {
            let m = catalog.manifest();
            let shard_count: usize = m.all_shards().count();
            Json(json!({
                "schema_version": m.schema_version,
                "loaded": true,
                "source_commit": state.source_commit,
                "load_time_ms": (state.load_time_ms * 100.0).round() / 100.0,
                "provenance": m.provenance,
                "system_count": m.systems.len(),
                "structure_count": m.structures.len(),
                "shard_count": shard_count,
                "female_available": state.female_available,
                "fitted_available": state.fitted_available,
            }))
        }
        None => Json(json!({
            "schema_version": SCHEMA_VERSION,
            "loaded": false,
            "load_time_ms": (state.load_time_ms * 100.0).round() / 100.0,
            "system_count": 0,
            "structure_count": 0,
            "shard_count": 0,
        })),
    }
}

async fn get_manifest(State(state): State<AppState>) -> Result<Response, ApiError> {
    let Some(bytes) = &state.manifest_json else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "no baked manifest loaded".to_string(),
        ));
    };

    let mut resp = bytes.clone().into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60"),
    );
    Ok(resp)
}

async fn get_systems(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let Some(catalog) = &state.catalog else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "no baked manifest loaded".to_string(),
        ));
    };

    let systems: Vec<Value> = catalog
        .systems()
        .iter()
        .map(|s| {
            let mut shards_with_urls = serde_json::Map::new();
            for (lod, meta) in &s.shards {
                let lod_key = serde_json::to_value(lod)
                    .ok()
                    .and_then(|v| v.as_str().map(ToOwned::to_owned))
                    .unwrap_or_else(|| format!("{lod:?}").to_ascii_lowercase());
                let rel = meta.file.trim_start_matches('/');
                let url = if meta.sha256.is_empty() {
                    format!("/assets/baked/{rel}")
                } else {
                    format!(
                        "/assets/baked/{rel}?v={}",
                        short_shard_version(&meta.sha256)
                    )
                };
                shards_with_urls.insert(
                    lod_key,
                    json!({
                        "file": meta.file,
                        "url": format!("{}{url}", state.catalog_prefix),
                        "byte_size": meta.byte_size,
                        "sha256": meta.sha256,
                        "triangle_count": meta.triangle_count,
                        "vertex_count": meta.vertex_count,
                    }),
                );
            }
            json!({
                "id": s.id,
                "name_la": s.name_la,
                "name_pl": s.name_pl,
                "name_en": s.name_en,
                "default_color": s.default_color,
                "spread_slot": s.spread_slot,
                "shards": shards_with_urls,
            })
        })
        .collect();

    Ok(Json(json!({
        "schema_version": catalog.manifest().schema_version,
        "provenance": catalog.manifest().provenance,
        "systems": systems,
        "regions": catalog.region_presets(),
    })))
}

#[derive(Debug, Deserialize)]
struct SearchParams {
    #[serde(default)]
    q: String,
    lang: Option<String>,
    system: Option<String>,
    region: Option<String>,
    limit: Option<usize>,
}

async fn search_structures(
    State(state): State<AppState>,
    Query(params): Query<SearchParams>,
) -> Result<Response, ApiError> {
    let Some(catalog) = &state.catalog else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "no baked manifest loaded".to_string(),
        ));
    };

    let started = Instant::now();
    let lang = SearchLang::parse(params.lang.as_deref());
    let region = parse_region_slug(params.region.as_deref());
    let limit = params.limit.unwrap_or(25).clamp(1, 200);

    let hits = catalog.search(&SearchQuery {
        q: &params.q,
        lang,
        system: params.system.as_deref(),
        region,
        limit,
    });
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

    let mut resp = Json(json!({
        "query": params.q,
        "lang": lang,
        "count": hits.len(),
        "results": hits,
    }))
    .into_response();

    if let Ok(timing) = HeaderValue::from_str(&format!("search;dur={elapsed_ms:.3}")) {
        resp.headers_mut().insert(HEADER_SERVER_TIMING, timing);
    }
    Ok(resp)
}

async fn get_structure_detail(
    State(state): State<AppState>,
    Path(id): Path<u32>,
) -> Result<Json<Value>, ApiError> {
    let Some(catalog) = &state.catalog else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "no baked manifest loaded".to_string(),
        ));
    };

    let Some(detail) = catalog.structure_detail(id) else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            format!("structure {id} not found"),
        ));
    };

    Ok(Json(serde_json::to_value(detail).map_err(|e| {
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
    })?))
}

async fn post_quiz_generate(
    State(state): State<AppState>,
    Json(req): Json<QuizGenerateRequest>,
) -> Result<Json<Value>, ApiError> {
    let Some(catalog) = &state.catalog else {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "no baked manifest loaded".to_string(),
        ));
    };
    let quiz = generate_quiz(catalog, &req);
    Ok(Json(serde_json::to_value(quiz).map_err(|e| {
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
    })?))
}

struct MpscSseStream {
    rx: mpsc::Receiver<Result<SseEvent, Infallible>>,
}

impl Stream for MpscSseStream {
    type Item = Result<SseEvent, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

async fn get_session_events(
    State(state): State<AppState>,
    Path(raw_code): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<SseEvent, Infallible>>>, ApiError> {
    let Some(code) = normalize_session_code(&raw_code) else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "session code must be 1-16 alphanumeric characters".to_string(),
        ));
    };

    let (mut rx, snapshot) = state
        .sessions
        .subscribe(&code)
        .await
        .map_err(|s| ApiError(s, "Room capacity reached".into()))?;
    let (tx, out_rx) = mpsc::channel::<Result<SseEvent, Infallible>>(32);

    let init_payload = json!({
        "session_code": code,
        "status": "connected",
        "snapshot":snapshot,
    })
    .to_string();
    let _ = tx
        .send(Ok(SseEvent::default()
            .event("connected")
            .data(init_payload)))
        .await;

    tokio::spawn(async move {
        loop {
            match tokio::select! { _=tx.closed()=>break, result=rx.recv()=>result } {
                Ok(evt) => {
                    if let Ok(data) = serde_json::to_string(&evt)
                        && tx
                            .send(Ok(SseEvent::default().event("command").data(data)))
                            .await
                            .is_err()
                    {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => break,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    Ok(Sse::new(MpscSseStream { rx: out_rx }).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    ))
}

async fn post_session_command(
    State(state): State<AppState>,
    Path(raw_code): Path<String>,
    headers: axum::http::HeaderMap,
    Json(command): Json<RemoteCommand>,
) -> Result<Json<Value>, ApiError> {
    let Some(code) = normalize_session_code(&raw_code) else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "session code must be 1-16 alphanumeric characters".to_string(),
        ));
    };
    use subtle::ConstantTimeEq;
    let token = state
        .instructor_token
        .as_ref()
        .ok_or_else(|| ApiError(StatusCode::FORBIDDEN, "Instructor disabled".into()))?;
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !bool::from(token.as_bytes().ct_eq(supplied.as_bytes())) {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Instructor token required".into(),
        ));
    }
    let catalog = state
        .catalog
        .as_ref()
        .ok_or_else(|| ApiError(StatusCode::SERVICE_UNAVAILABLE, "No catalog".into()))?;
    let valid = match &command {
        RemoteCommand::ToggleSystem { system_id, .. } => catalog
            .manifest()
            .systems
            .iter()
            .any(|s| s.id == *system_id),
        RemoteCommand::Highlight { structure_id, .. }
        | RemoteCommand::Pointer { structure_id }
        | RemoteCommand::PushPin { structure_id, .. } => catalog
            .manifest()
            .structures
            .iter()
            .any(|s| s.id == *structure_id),
        RemoteCommand::Explode { mode, factor } => {
            matches!(mode.as_str(), "radial" | "assembled" | "spread")
                && (0.0..=1.0).contains(factor)
        }
        RemoteCommand::Clip { axis, pos, .. } => {
            matches!(axis.as_str(), "off" | "x" | "y" | "z") && (0.0..=1.0).contains(pos)
        }
        _ => true,
    };
    if !valid || matches!(&command,RemoteCommand::PushPin{prompt:Some(p),..} if p.len()>1024) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Invalid command".into()));
    }
    let (event, delivered) = state
        .sessions
        .publish(&code, command)
        .await
        .map_err(|s| ApiError(s, "Room command limit".into()))?;
    Ok(Json(json!({
        "delivered_to": delivered,
        "event": event,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use av_core::schema::{
        AttributionRecord, BuildProvenance, Laterality, LicenseProfile, LodLevel, RegionId,
        ShardMeta, StructureRecord, SystemDef,
    };
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use std::collections::BTreeMap;
    use tower::ServiceExt;

    pub(super) fn synthetic_manifest() -> AtlasManifest {
        let mut shards = BTreeMap::new();
        shards.insert(
            LodLevel::Lod1,
            ShardMeta {
                file: "shards/skeletal_lod1.glb".to_string(),
                byte_size: 16,
                sha256: "0".repeat(64),
                triangle_count: 1,
                vertex_count: 3,
            },
        );
        AtlasManifest {
            schema_version: SCHEMA_VERSION,
            provenance: BuildProvenance {
                dataset_name: "synthetic".to_string(),
                dataset_revision: "m1-test".to_string(),
                source_url: "https://example.invalid".to_string(),
                source_sha256: "a".repeat(64),
                blender_version: "3.6.23".to_string(),
                baker_version: "0.1.0".to_string(),
                license_profile: LicenseProfile::Publishable,
            },
            systems: vec![SystemDef {
                id: "skeletal".to_string(),
                name_la: "Systema skeletale".to_string(),
                name_pl: "Układ kostny".to_string(),
                name_en: "Skeletal system".to_string(),
                default_color: "#d8d1be".to_string(),
                spread_slot: 0,
                shards,
            }],
            structures: vec![
                StructureRecord {
                    id: 0,
                    ta2_code: Some("1129".to_string()),
                    za_name: "Sternum".to_string(),
                    identity_conflict: None,
                    laterality: Laterality::Midline,
                    system_id: "skeletal".to_string(),
                    region_id: RegionId::Thorax,
                    parent_id: None,
                    name_la: "Sternum".to_string(),
                    name_pl: "Mostek".to_string(),
                    name_en: "Sternum".to_string(),
                    description: None,
                    shard_id: "skeletal".to_string(),
                    batch_index: 0,
                    bbox_min: [-0.03, 1.18, 0.08],
                    bbox_max: [0.03, 1.34, 0.11],
                    centroid: [0.0, 1.26, 0.095],
                    explode_global: [0.0, 0.04, 0.4],
                    explode_local: [0.0, 0.0, 0.15],
                    layer_depth: 0,
                    dissection_layer: 0,
                    primary_tissue: 7,
                    fiber_axis: [0.0, 1.0, 0.0],
                    pin_anchors: Default::default(),
                    license_tag: "CC-BY-SA-4.0".to_string(),
                    attribution_id: "z-anatomy-bodyparts3d".to_string(),
                },
                StructureRecord {
                    id: 1,
                    ta2_code: Some("1360".to_string()),
                    za_name: "Femur.l".to_string(),
                    identity_conflict: None,
                    laterality: Laterality::Left,
                    system_id: "skeletal".to_string(),
                    region_id: RegionId::LowerLimb,
                    parent_id: Some(0),
                    name_la: "Os femoris".to_string(),
                    name_pl: "Kość udowa".to_string(),
                    name_en: "Femur".to_string(),
                    description: None,
                    shard_id: "skeletal".to_string(),
                    batch_index: 1,
                    bbox_min: [0.03, 0.43, -0.05],
                    bbox_max: [0.15, 0.88, 0.02],
                    centroid: [0.09, 0.65, -0.015],
                    explode_global: [0.22, -0.08, 0.03],
                    explode_local: [0.1, 0.0, 0.0],
                    layer_depth: 0,
                    dissection_layer: 0,
                    primary_tissue: 7,
                    fiber_axis: [0.0, 1.0, 0.0],
                    pin_anchors: Default::default(),
                    license_tag: "CC-BY-SA-4.0".to_string(),
                    attribution_id: "z-anatomy-bodyparts3d".to_string(),
                },
            ],
            surface: None,
            study: Default::default(),
            attributions: vec![AttributionRecord {
                id: "z-anatomy-bodyparts3d".to_string(),
                title: "Z-Anatomy".to_string(),
                license_tag: "CC-BY-SA-4.0".to_string(),
                source_url: "https://example.invalid".to_string(),
                notes: "test".to_string(),
            }],
        }
    }

    async fn read_json(resp: Response) -> Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).expect("valid json body")
    }

    #[tokio::test]
    async fn health_and_build_endpoints_respond_ok() {
        let state = AppState::from_manifest(
            PathBuf::from("./web"),
            PathBuf::from("./assets/baked"),
            None,
        )
        .expect("empty state");
        let app = build_router(state).await.expect("build router");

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

    #[tokio::test]
    async fn catalog_search_detail_and_immutable_shard_headers_work() {
        let tmp = std::env::temp_dir().join(format!("av_server_m1_test_{}", std::process::id()));
        let shards_dir = tmp.join("shards");
        std::fs::create_dir_all(&shards_dir).expect("create temp shards dir");
        std::fs::write(shards_dir.join("skeletal_lod1.glb"), b"glTF_dummy_shard")
            .expect("write dummy shard");

        let state = AppState::from_manifest(
            PathBuf::from("./web"),
            tmp.clone(),
            Some(synthetic_manifest()),
        )
        .expect("state with manifest");
        let app = build_router(state).await.expect("build router");

        std::fs::write(shards_dir.join("skeletal_ultra.glb"), b"stale").unwrap();
        for path in [
            "shards/skeletal_ultra.glb",
            "shards/skeletal_ultra.glb?v=old",
            "macro_source.json",
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/assets/baked/{path}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }

        // 1. Systems + shard URLs + region presets
        let sys_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/systems")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sys_resp.status(), StatusCode::OK);
        let sys_json = read_json(sys_resp).await;
        assert_eq!(
            sys_json["systems"][0]["shards"]["lod1"]["url"],
            "/assets/baked/shards/skeletal_lod1.glb?v=000000000000"
        );
        assert_eq!(sys_json["regions"].as_array().unwrap().len(), 2);

        // 2. Polish diacritic-insensitive search
        let search_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/structures/search?q=kosc%20udowa&lang=pl&limit=5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(search_resp.status(), StatusCode::OK);
        assert!(search_resp.headers().contains_key(&HEADER_SERVER_TIMING));
        let search_json = read_json(search_resp).await;
        assert_eq!(search_json["count"], 1);
        assert_eq!(search_json["results"][0]["id"], 1);
        assert_eq!(search_json["results"][0]["name_pl"], "Kość udowa");

        // 3. Structure detail with hierarchy + 404 check
        let detail_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/structures/1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(detail_resp.status(), StatusCode::OK);
        let detail_json = read_json(detail_resp).await;
        assert_eq!(detail_json["structure"]["ta2_code"], "1360");
        assert_eq!(detail_json["ancestors"][0]["id"], 0);
        assert_eq!(detail_json["attribution"]["license_tag"], "CC-BY-SA-4.0");

        let not_found_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/structures/9999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(not_found_resp.status(), StatusCode::NOT_FOUND);

        // 4. Versioned .glb gets immutable Cache-Control; unversioned revalidates; stale version gets 409
        let shard_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/baked/shards/skeletal_lod1.glb?v=000000000000")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(shard_resp.status(), StatusCode::OK);
        assert_eq!(
            shard_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            shard_resp
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap(),
            "nosniff"
        );

        let unversioned_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/baked/shards/skeletal_lod1.glb")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unversioned_resp.status(), StatusCode::OK);
        assert_eq!(
            unversioned_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .unwrap(),
            "public, max-age=60"
        );

        let stale_resp = app
            .oneshot(
                Request::builder()
                    .uri("/assets/baked/shards/skeletal_lod1.glb?v=deadbeef0000")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stale_resp.status(), StatusCode::CONFLICT);
        assert_eq!(
            stale_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn quiz_generate_and_sse_command_delivery_work() {
        let state = AppState::from_manifest(
            PathBuf::from("./web"),
            PathBuf::from("./assets/baked"),
            Some(synthetic_manifest()),
        )
        .expect("state");
        let mut state = state;
        state.instructor_token = Some("test-only-instructor-credential".into());
        let sessions = state.sessions.clone();
        let app = build_router(state).await.expect("build router");

        // 1. POST /api/v1/quiz/generate
        let quiz_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/quiz/generate")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"mode":"identify_pin","system":"skeletal","count":2,"seed":7}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(quiz_resp.status(), StatusCode::OK);
        let quiz_json = read_json(quiz_resp).await;
        assert_eq!(quiz_json["questions"].as_array().unwrap().len(), 2);

        // 2. Subscribe to room MED1 and POST /api/v1/session/med1/command
        let (mut rx, _) = sessions.subscribe("MED1").await.unwrap();
        let denied = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/session/med1/command")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"type":"reset"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        let cmd_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/session/med1/command")
                    .header(header::AUTHORIZATION,"Bearer test-only-instructor-credential")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"type":"push_pin","structure_id":1,"prompt":"Locate bone","ghost_others":true}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cmd_resp.status(), StatusCode::OK);
        let cmd_json = read_json(cmd_resp).await;
        assert_eq!(cmd_json["delivered_to"], 1);

        let evt = rx.recv().await.expect("received sse event");
        assert_eq!(evt.session_code, "MED1");
        assert!(matches!(
            evt.command,
            RemoteCommand::PushPin {
                structure_id: 1,
                ghost_others: true,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn homestack_health_heartbeat_and_status_telemetry_work() {
        let mut state = AppState::from_manifest(
            PathBuf::from("./web"),
            PathBuf::from("./assets/baked"),
            Some(synthetic_manifest()),
        )
        .expect("state");
        state.heartbeat = Arc::new(HeartbeatTracker::new(1));
        let heartbeat = state.heartbeat.clone();
        let app = build_router(state).await.expect("build router");

        // 1. Fresh live, ready, and telemetry v3 endpoints
        let live = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/live")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(live.status(), StatusCode::OK);
        assert_eq!(
            live.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/health+json"
        );
        let live_json = read_json(live).await;
        assert_eq!(live_json["status"], "pass");
        assert_eq!(live_json["checks"]["heartbeat:age"][0]["observedUnit"], "s");

        let ready = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ready.status(), StatusCode::OK);
        let ready_json = read_json(ready).await;
        assert_eq!(ready_json["status"], "pass");
        assert_eq!(ready_json["checks"]["catalog:loaded"][0]["status"], "pass");

        let status = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/.well-known/homestack/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status.status(), StatusCode::OK);
        assert_eq!(
            status.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let status_json = read_json(status).await;
        assert_eq!(status_json["schema"], 3);
        assert_eq!(status_json["status"], "pass");
        #[cfg(target_os = "linux")]
        assert!(status_json["process_rss_bytes"].as_u64().unwrap() > 0);

        // 2. Stalled heartbeat (> 3 intervals) turns /health/live, /health/ready to 503 and status to fail
        heartbeat.force_stale_for_test(Duration::from_secs(5));

        let live_fail = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/live")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(live_fail.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(read_json(live_fail).await["status"], "fail");

        let ready_fail = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ready_fail.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(read_json(ready_fail).await["status"], "fail");

        let status_fail = app
            .oneshot(
                Request::builder()
                    .uri("/.well-known/homestack/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_fail.status(), StatusCode::OK);
        assert_eq!(read_json(status_fail).await["status"], "fail");
    }

    #[tokio::test]
    async fn telemetry_endpoints_store_and_filter_snapshots() {
        let state = AppState::from_manifest(
            PathBuf::from("./web"),
            PathBuf::from("./assets/baked"),
            None,
        )
        .unwrap();
        let app = build_router(state).await.unwrap();

        let bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/telemetry")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1,2,3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        for (sid, fps) in [("q3", 41), ("other", 90), ("q3", 72)] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/telemetry")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({ "sid": sid, "fps": fps, "xr": "mr" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::NO_CONTENT);
        }

        let recent = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/telemetry/recent?n=5&sid=q3")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(recent.status(), StatusCode::OK);
        let body = read_json(recent).await;
        assert_eq!(body["count"], 2);
        assert_eq!(body["items"][0]["fps"], 41);
        assert_eq!(body["items"][1]["fps"], 72);
        assert!(body["items"][1].get("server_ts_ms").is_some());
    }
}
