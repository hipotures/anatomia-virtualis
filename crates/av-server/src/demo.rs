//! Private, resumable Watch captures. A scene is visible only after a directory rename.
#[cfg(test)]
mod tests;

use crate::{ApiError, AppState};
use av_core::schema::LodLevel;
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::{HeaderMap, StatusCode, header},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Write},
    path::{Path as FsPath, PathBuf},
    sync::{Arc, Mutex},
};
use subtle::ConstantTimeEq;
use time::{OffsetDateTime, macros::format_description};
use tokio::sync::Semaphore;

const MAX_IMAGE: usize = 24 * 1024 * 1024;
const MAX_JSON: usize = 64 * 1024;
const MAX_RUN: u64 = 512 * 1024 * 1024;
type Result<T> = std::result::Result<T, ApiError>;

pub struct Store {
    dir: PathBuf,
    commit: Option<String>,
    uploads: Arc<Semaphore>,
    publish: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let commit = std::env::var("AV_SOURCE_COMMIT")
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
        Self {
            dir,
            commit,
            uploads: Arc::new(Semaphore::new(2)),
            publish: Mutex::new(()),
        }
    }
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/demo-runs", post(create))
        .route("/api/v1/demo-runs/{id}/finish", post(finish))
        .layer(DefaultBodyLimit::max(MAX_JSON))
        .route(
            "/api/v1/demo-runs/{id}/shots/{scene}",
            post(upload).layer(DefaultBodyLimit::max(2 * MAX_IMAGE + MAX_JSON + 4096)),
        )
}

fn invalid(message: &str) -> ApiError {
    ApiError(StatusCode::UNPROCESSABLE_ENTITY, message.into())
}
fn conflict() -> ApiError {
    ApiError(
        StatusCode::CONFLICT,
        "Capture conflicts with saved data".into(),
    )
}
fn internal(error: impl std::fmt::Display) -> ApiError {
    tracing::error!(%error, "Watch storage failed");
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Capture storage failed".into(),
    )
}
impl From<std::io::Error> for ApiError {
    fn from(error: std::io::Error) -> Self {
        internal(error)
    }
}
fn store(state: &AppState, headers: &HeaderMap) -> Result<Arc<Store>> {
    if headers
        .get("sec-fetch-site")
        .is_some_and(|v| v != "same-origin" && v != "none")
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Same origin required".into(),
        ));
    }
    state.demo.clone().ok_or_else(|| {
        ApiError(
            StatusCode::NOT_IMPLEMENTED,
            "Capture storage disabled".into(),
        )
    })
}

fn now() -> String {
    OffsetDateTime::now_utc()
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .expect("UTC timestamp")
}
fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

// Bind the capability to the timestamp without persisting the bearer secret.
fn run_id(stamp: &str, token: &str) -> String {
    let suffix = digest(format!("{stamp}/{token}").as_bytes());
    format!("{stamp}_{}", &suffix[..32])
}
fn authorize(headers: &HeaderMap, id: &str) -> Result<()> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    let stamp = id.split('_').next().unwrap_or_default();
    if stamp.len() != 24
        || !stamp
            .bytes()
            .all(|c| c.is_ascii_digit() || b"-TZ.".contains(&c))
        || token.len() != 64
        || !bool::from(run_id(stamp, token).as_bytes().ct_eq(id.as_bytes()))
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Invalid run capability".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    pack: String,
    revision: u32,
    edition: String,
    lang: String,
    presentation_mode: String,
    platform: String,
    mounted_lods: BTreeMap<String, LodLevel>,
    renderer: String,
    browser: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    #[serde(flatten)]
    selection: Selection,
    source_commit: Option<String>,
    provenance: Value,
    shard_hashes: BTreeMap<String, String>,
    requested_quality: String,
    started_at: String,
    finished_at: Option<String>,
    status: String,
    playback_status: Option<String>,
    order: Vec<String>,
    missing: Vec<String>,
    shots: Vec<Value>,
    errors: BTreeMap<String, String>,
    #[serde(default)]
    missing_cues: BTreeMap<String, Cue>,
}

fn valid_scene(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

async fn create(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(selection): Json<Selection>,
) -> Result<impl axum::response::IntoResponse> {
    let store = store(&state, &headers)?;
    if selection.pack != "red-thread"
        || !matches!(selection.edition.as_str(), "quick" | "full")
        || !matches!(selection.lang.as_str(), "pl" | "en")
        || !matches!(
            selection.presentation_mode.as_str(),
            "text-only" | "voice-only" | "text-voice"
        )
        || !matches!(selection.platform.as_str(), "desktop" | "mobile" | "vr")
        || selection.browser.len() > 160
        || selection.renderer.len() > 256
    {
        return Err(invalid("Invalid Watch selection"));
    }
    tokio::task::spawn_blocking(move || {
        let pack: Value = serde_json::from_slice(&fs::read(
            state.web_dir.join("assets/scenarios/red-thread.json"),
        )?)
        .map_err(internal)?;
        if pack["revision"] != selection.revision || pack["pack"] != selection.pack {
            return Err(conflict());
        }
        let order: Vec<String> =
            serde_json::from_value(pack["editions"][&selection.edition]["order"].clone())
                .map_err(internal)?;
        if order.is_empty() || order.len() > 64 || !order.iter().all(|id| valid_scene(id)) {
            return Err(invalid("Invalid capture playlist"));
        }
        let manifest = state
            .catalog
            .as_ref()
            .ok_or_else(|| invalid("Atlas unavailable"))?
            .manifest();
        let mut shard_hashes = BTreeMap::new();
        for system in &manifest.systems {
            let shard = selection
                .mounted_lods
                .get(&system.id)
                .and_then(|level| system.shards.get(level))
                .ok_or_else(|| invalid("Unknown atlas detail level"))?;
            shard_hashes.insert(system.id.clone(), shard.sha256.clone());
        }
        if shard_hashes.len() != selection.mounted_lods.len() {
            return Err(invalid("Unknown anatomical system"));
        }
        let started_at = now();
        let token = digest(&rand::random::<[u8; 32]>());
        let id = run_id(&started_at.replace(':', "-"), &token);
        let mut run = Run {
            id: id.clone(),
            selection,
            started_at,
            finished_at: None,
            order,
            missing: vec![],
            source_commit: store.commit.clone(),
            provenance: json!(manifest.provenance),
            shard_hashes,
            requested_quality: "maximum".into(),
            status: "incomplete".into(),
            playback_status: None,
            shots: vec![],
            errors: BTreeMap::new(),
            missing_cues: BTreeMap::new(),
        };
        fs::create_dir_all(&store.dir)?;
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let dir = builder.tempdir_in(&store.dir)?;
        run.publish(dir.path())?;
        fs::rename(dir.path(), store.dir.join(&id))?;
        Ok((
            StatusCode::CREATED,
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({"id": id, "token": token})),
        ))
    })
    .await
    .map_err(internal)?
}

fn atomic_file(dir: &FsPath, name: &str, bytes: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(bytes)?;
    file.persist(dir.join(name)).map_err(internal)?;
    Ok(())
}

fn timestamp(ms: f64) -> String {
    let n = ms.round() as u64;
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        n / 3600000,
        n / 60000 % 60,
        n / 1000 % 60,
        n % 1000
    )
}

impl Run {
    // Reconcile any committed scene whose receipt was interrupted by a restart.
    fn read(dir: &FsPath) -> Result<Self> {
        let mut run: Run =
            serde_json::from_slice(&fs::read(dir.join("run.json"))?).map_err(internal)?;
        run.shots.clear();
        for (i, id) in run.order.iter().enumerate() {
            let path = dir.join(format!("{:02}-{id}/shot.json", i + 1));
            if path.try_exists()? {
                run.shots
                    .push(serde_json::from_slice(&fs::read(path)?).map_err(internal)?);
            }
        }
        Ok(run)
    }

    fn publish(&mut self, dir: &FsPath) -> Result<Value> {
        self.missing = self
            .order
            .iter()
            .filter(|id| !self.shots.iter().any(|shot| shot["id"] == **id))
            .cloned()
            .collect();
        self.errors.retain(|id, _| self.missing.contains(id));
        self.missing_cues.retain(|id, _| self.missing.contains(id));
        if self.playback_status.as_deref() == Some("complete") && self.missing.is_empty() {
            self.status = "complete".into();
        }
        let mut vtt = String::from("WEBVTT\n\n");
        for id in &self.order {
            let cue = if let Some(shot) = self.shots.iter().find(|shot| shot["id"] == *id) {
                Cue::deserialize(shot).map_err(internal)?
            } else if let Some(cue) = self.missing_cues.get(id) {
                cue.clone()
            } else {
                continue;
            };
            let start = timestamp(cue.start_ms);
            let end = timestamp(cue.end_ms);
            let text = cue
                .subtitle
                .replace("-->", "→")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            vtt.push_str(&format!("{id}\n{start} --> {end}\n{text}\n\n"));
        }
        let manifest = serde_json::to_string_pretty(self).map_err(internal)?;
        let sheet = include_str!("contact-sheet.html")
            .replace("__RUN_JSON__", &manifest.replace('<', "\\u003c"));
        atomic_file(
            dir,
            &format!("captions.{}.vtt", self.selection.lang),
            vtt.as_bytes(),
        )?;
        atomic_file(dir, "contact-sheet.html", sheet.as_bytes())?;
        atomic_file(dir, "run.json", manifest.as_bytes())?;
        Ok(
            json!({"id": self.id, "status": self.status, "saved": self.shots.len(), "expected": self.order.len(), "missing": self.missing}),
        )
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cue {
    start_ms: f64,
    end_ms: f64,
    subtitle: String,
}

impl Cue {
    fn valid(&self) -> bool {
        self.start_ms >= 0.
            && self.end_ms > self.start_ms
            && self.end_ms < 86400000.
            && !self.subtitle.trim().is_empty()
            && self.subtitle.len() <= 4096
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Finish {
    status: String,
    #[serde(default)]
    errors: BTreeMap<String, String>,
    #[serde(default)]
    missing_cues: BTreeMap<String, Cue>,
}

async fn finish(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Finish>,
) -> Result<Json<Value>> {
    let store = store(&state, &headers)?;
    authorize(&headers, &id)?;
    if !matches!(
        body.status.as_str(),
        "complete" | "cancelled" | "exit" | "failed" | "load-timeout" | "settle-timeout"
    ) {
        return Err(invalid("Unknown playback outcome"));
    }
    tokio::task::spawn_blocking(move || {
        let _guard = store.publish.lock().map_err(internal)?;
        let dir = store.dir.join(id);
        let mut run = Run::read(&dir)?;
        if run
            .playback_status
            .as_ref()
            .is_some_and(|s| s != &body.status)
        {
            return Err(conflict());
        }
        if body.errors.keys().any(|key| !run.order.contains(key))
            || body
                .missing_cues
                .iter()
                .any(|(key, cue)| !run.order.contains(key) || !cue.valid())
        {
            return Err(invalid("Unexpected scene"));
        }
        run.playback_status = Some(body.status);
        run.errors = body.errors;
        run.missing_cues = body.missing_cues;
        run.finished_at.get_or_insert_with(now);
        run.publish(&dir).map(Json)
    })
    .await
    .map_err(internal)?
}

struct Upload {
    shot: Value,
    clean: Bytes,
    captioned: Bytes,
}

impl Upload {
    async fn parse(mut form: Multipart) -> Result<Self> {
        let (mut shot, mut clean, mut captioned) = (None, None, None);
        let malformed = |_| invalid("Malformed capture form");
        while let Some(field) = form.next_field().await.map_err(malformed)? {
            let slot = match (field.name(), field.content_type()) {
                (Some("shot"), Some("application/json")) => &mut shot,
                (Some("clean"), Some("image/png")) => &mut clean,
                (Some("captioned"), Some("image/png")) => &mut captioned,
                _ => return Err(invalid("Unexpected field or content type")),
            };
            let limit = if field.name() == Some("shot") {
                MAX_JSON
            } else {
                MAX_IMAGE
            };
            if slot.is_some() {
                return Err(invalid("Duplicate upload field"));
            }
            let bytes = field.bytes().await.map_err(malformed)?;
            if bytes.len() > limit {
                return Err(ApiError(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Capture exceeds size limit".into(),
                ));
            }
            *slot = Some(bytes);
        }
        let (Some(shot), Some(clean), Some(captioned)) = (shot, clean, captioned) else {
            return Err(invalid("Missing capture field"));
        };
        Ok(Self {
            shot: serde_json::from_slice(&shot).map_err(|_| invalid("Invalid shot JSON"))?,
            clean,
            captioned,
        })
    }

    fn validate(&self, scene: &str) -> Result<()> {
        let shot = &self.shot;
        if shot["id"] != scene
            || !Cue::deserialize(shot).is_ok_and(|cue| cue.valid())
            || !shot["framing"].is_object()
            || !shot["quality"].is_object()
        {
            return Err(invalid("Invalid shot metadata"));
        }
        let size = verify_png(&self.clean)?;
        if shot["size"] != json!(size)
            || (self.clean != self.captioned && verify_png(&self.captioned)? != size)
        {
            return Err(invalid("Inconsistent image dimensions"));
        }
        Ok(())
    }

    fn save(mut self, store: &Store, id: &str, scene: &str) -> Result<Value> {
        let dir = store.dir.join(id);
        let _guard = store.publish.lock().map_err(internal)?;
        let mut run = Run::read(&dir)?;
        let index = run
            .order
            .iter()
            .position(|v| v == scene)
            .ok_or_else(|| invalid("Unexpected scene"))?;
        let source = if run.selection.platform == "vr" {
            "left-eye"
        } else {
            "canvas"
        };
        if self.shot["source"] != source {
            return Err(invalid("Unexpected camera source"));
        }
        let voice_only = run.selection.presentation_mode == "voice-only";
        if voice_only != self.shot["captionRect"].is_null()
            || voice_only != (self.clean == self.captioned)
        {
            return Err(invalid("Unexpected caption layer"));
        }
        let name = format!("{:02}-{scene}", index + 1);
        let bytes = (self.clean.len() + self.captioned.len()) as u64;
        self.shot["sequence"] = json!(index + 1);
        self.shot["directory"] = json!(name);
        self.shot["bytes"] = json!(bytes);
        self.shot["sha256"] =
            json!({"clean": digest(&self.clean), "captioned": digest(&self.captioned)});
        if let Some(saved) = run.shots.iter().find(|shot| shot["id"] == scene) {
            if saved != &self.shot {
                return Err(conflict());
            }
            return run.publish(&dir);
        }
        let used: u64 = run.shots.iter().filter_map(|s| s["bytes"].as_u64()).sum();
        if used + bytes > MAX_RUN {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Run quota exceeded".into(),
            ));
        }
        let stage = tempfile::tempdir_in(&dir)?;
        fs::write(stage.path().join("clean.png"), self.clean)?;
        fs::write(stage.path().join("captioned.png"), self.captioned)?;
        fs::write(
            stage.path().join("shot.json"),
            serde_json::to_vec_pretty(&self.shot).map_err(internal)?,
        )?;
        fs::rename(stage.path(), dir.join(name))?;
        run.shots.push(self.shot);
        run.shots.sort_by_key(|s| s["sequence"].as_u64());
        run.publish(&dir)
    }
}

fn verify_png(bytes: &[u8]) -> Result<[u32; 2]> {
    let bad_png = |_| invalid("Invalid PNG");
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let mut reader = decoder.read_info().map_err(bad_png)?;
    let info = reader.info();
    let (w, h) = (info.width, info.height);
    if w > 8192
        || h > 8192
        || w * h > 16_777_216
        || info.animation_control.is_some()
        || info.bit_depth != png::BitDepth::Eight
        || !matches!(info.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
    {
        return Err(invalid("Unsupported PNG format or dimensions"));
    }
    let stride = info.color_type.samples();
    let mut pixels = vec![0; w as usize * h as usize * stride];
    reader.next_frame(&mut pixels).map_err(bad_png)?;
    reader.finish().map_err(bad_png)?;
    let mut visible = pixels
        .chunks_exact(stride)
        .filter(|pixel| stride == 3 || pixel[3] != 0);
    if let Some(first) = visible.next()
        && visible.any(|pixel| pixel != first)
    {
        return Ok([w, h]);
    }
    Err(invalid("Empty or uniform screenshot"))
}

async fn upload(
    State(state): State<AppState>,
    Path((id, scene)): Path<(String, String)>,
    headers: HeaderMap,
    form: Multipart,
) -> Result<Json<Value>> {
    let store = store(&state, &headers)?;
    authorize(&headers, &id)?;
    if !valid_scene(&scene) {
        return Err(invalid("Invalid scene"));
    }
    let permit = store
        .uploads
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError(StatusCode::TOO_MANY_REQUESTS, "Upload slots busy".into()))?;
    let payload = Upload::parse(form).await?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        payload.validate(&scene)?;
        payload.save(&store, &id, &scene).map(Json)
    })
    .await
    .map_err(internal)?
}
