//! Client debug telemetry sink (`POST /api/v1/telemetry`, `GET /api/v1/telemetry/recent`).
//!
//! The WebXR client periodically posts compact JSON snapshots (FPS, frame-time percentiles,
//! draw calls, CPU timings, XR session features, occlusion mode, gaze-to-model angle) so
//! physical Meta Quest 3 sessions can be analysed afterwards. Snapshots are kept in a bounded
//! in-memory ring buffer and, when `AV_TELEMETRY_LOG` points to a writable path, appended to
//! a JSON Lines file with simple size-based rotation (`<file>.1`).

use serde_json::{Map, Value};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Maximum accepted snapshot body size in bytes.
pub const MAX_SNAPSHOT_BYTES: usize = 16 * 1024;
/// Number of snapshots retained in memory.
pub const RING_CAPACITY: usize = 2000;
/// Rotate the JSONL file once it grows beyond this size.
pub const ROTATE_BYTES: u64 = 20 * 1024 * 1024;

/// Bounded telemetry store with optional JSONL persistence.
pub struct TelemetrySink {
    ring: Mutex<VecDeque<Value>>,
    file: Option<PathBuf>,
    file_lock: Mutex<()>,
}

impl TelemetrySink {
    /// Create a sink persisting to `file` (if any).
    pub fn new(file: Option<PathBuf>) -> Self {
        Self {
            ring: Mutex::new(VecDeque::with_capacity(RING_CAPACITY)),
            file,
            file_lock: Mutex::new(()),
        }
    }

    /// Build from `AV_TELEMETRY_LOG` (empty or `off` disables file persistence).
    pub fn from_env() -> Self {
        let file = std::env::var("AV_TELEMETRY_LOG")
            .ok()
            .filter(|v| !v.is_empty() && v != "off")
            .map(PathBuf::from);
        Self::new(file)
    }

    /// Configured JSONL path, if any.
    pub fn file_path(&self) -> Option<&PathBuf> {
        self.file.as_ref()
    }

    /// Stamp a client snapshot with server receive time and store it.
    /// Returns the stored record.
    pub fn record(&self, snapshot: Map<String, Value>) -> Value {
        let mut obj = snapshot;
        let server_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or_default();
        obj.insert("server_ts_ms".into(), Value::from(server_ms));
        let record = Value::Object(obj);

        if let Ok(mut ring) = self.ring.lock() {
            if ring.len() >= RING_CAPACITY {
                ring.pop_front();
            }
            ring.push_back(record.clone());
        }
        if let Some(path) = &self.file
            && let Err(err) = self.append_line(path, &record)
        {
            tracing::warn!(path = %path.display(), error = %err, "telemetry log append failed");
        }
        record
    }

    fn append_line(&self, path: &PathBuf, record: &Value) -> std::io::Result<()> {
        let _guard = self.file_lock.lock().ok();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)?;
        }
        if fs::metadata(path)
            .map(|m| m.len() > ROTATE_BYTES)
            .unwrap_or(false)
        {
            let mut rotated = path.clone().into_os_string();
            rotated.push(".1");
            fs::rename(path, rotated)?;
        }
        let mut f = OpenOptions::new().create(true).append(true).open(path)?;
        let mut line = serde_json::to_vec(record).map_err(std::io::Error::other)?;
        line.push(b'\n');
        f.write_all(&line)
    }

    /// Most recent `n` snapshots (oldest first), optionally filtered by client session id.
    pub fn recent(&self, n: usize, session: Option<&str>) -> Vec<Value> {
        let Ok(ring) = self.ring.lock() else {
            return Vec::new();
        };
        let mut out: Vec<Value> = ring
            .iter()
            .rev()
            .filter(|v| match session {
                Some(s) => v.get("sid").and_then(Value::as_str) == Some(s),
                None => true,
            })
            .take(n)
            .cloned()
            .collect();
        out.reverse();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snap(sid: &str, fps: u64) -> Map<String, Value> {
        json!({ "sid": sid, "fps": fps })
            .as_object()
            .unwrap()
            .clone()
    }

    #[test]
    fn ring_is_bounded_and_filterable() {
        let sink = TelemetrySink::new(None);
        for i in 0..(RING_CAPACITY + 5) {
            sink.record(snap(if i % 2 == 0 { "a" } else { "b" }, i as u64));
        }
        let all = sink.recent(usize::MAX, None);
        assert_eq!(all.len(), RING_CAPACITY);
        let last = sink.recent(3, Some("a"));
        assert_eq!(last.len(), 3);
        assert!(last.iter().all(|v| v["sid"] == "a"));
        assert!(last[0]["fps"].as_u64() < last[2]["fps"].as_u64());
        assert!(last[2].get("server_ts_ms").is_some());
    }

    #[test]
    fn appends_jsonl_file() {
        let dir = std::env::temp_dir().join(format!("av-telemetry-test-{}", std::process::id()));
        let path = dir.join("telemetry.jsonl");
        let _ = fs::remove_dir_all(&dir);
        let sink = TelemetrySink::new(Some(path.clone()));
        sink.record(snap("x", 72));
        sink.record(snap("x", 40));
        let text = fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        let v: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(v["fps"], 40);
        let _ = fs::remove_dir_all(&dir);
    }
}
