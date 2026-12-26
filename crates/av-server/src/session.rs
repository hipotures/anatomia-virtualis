//! In-memory Remote Instructor SSE session hub for desktop-to-headset live control.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{RwLock, broadcast};

const CHANNEL_CAPACITY: usize = 64;

/// Live command broadcast from a desktop instructor to connected VR/MR headsets.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RemoteCommand {
    Highlight {
        structure_id: u32,
        #[serde(default)]
        focus: bool,
    },
    Explode {
        mode: String,
        factor: f32,
    },
    ToggleSystem {
        system_id: String,
        visible: bool,
    },
    Clip {
        axis: String,
        pos: f32,
        #[serde(default)]
        flip: bool,
    },
    PushPin {
        structure_id: u32,
        #[serde(default)]
        prompt: Option<String>,
        #[serde(default)]
        ghost_others: bool,
    },
    ClearPin,
    Reset,
}

/// Enveloped SSE event delivered to subscribers of `/api/v1/session/{code}/events`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionEvent {
    pub seq: u64,
    pub session_code: String,
    pub command: RemoteCommand,
}

/// Sanitize and normalize a session room code (`1..=16` uppercase ASCII alphanumerics).
pub fn normalize_session_code(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 16 {
        return None;
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(trimmed.to_ascii_uppercase())
}

/// Lightweight in-memory broadcast hub keyed by normalized session code.
pub struct SessionHub {
    rooms: RwLock<HashMap<String, broadcast::Sender<SessionEvent>>>,
    seq: AtomicU64,
}

impl Default for SessionHub {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionHub {
    pub fn new() -> Self {
        Self {
            rooms: RwLock::new(HashMap::new()),
            seq: AtomicU64::new(1),
        }
    }

    /// Subscribe to live events for `code`, creating the room channel if absent.
    pub async fn subscribe(&self, code: &str) -> broadcast::Receiver<SessionEvent> {
        {
            let guard = self.rooms.read().await;
            if let Some(tx) = guard.get(code) {
                return tx.subscribe();
            }
        }
        let mut guard = self.rooms.write().await;
        let tx = guard
            .entry(code.to_string())
            .or_insert_with(|| broadcast::channel(CHANNEL_CAPACITY).0);
        tx.subscribe()
    }

    /// Broadcast a command into `code`. Returns `(event, active_receivers)`.
    pub async fn publish(&self, code: &str, command: RemoteCommand) -> (SessionEvent, usize) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let event = SessionEvent {
            seq,
            session_code: code.to_string(),
            command,
        };
        let guard = self.rooms.read().await;
        if let Some(tx) = guard.get(code) {
            let delivered = tx.send(event.clone()).unwrap_or(0);
            (event, delivered)
        } else {
            (event, 0)
        }
    }
}
