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
    Pointer {
        structure_id: u32,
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

use axum::http::StatusCode;
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(30 * 60);
struct Room {
    tx: broadcast::Sender<SessionEvent>,
    latest: HashMap<String, SessionEvent>,
    window: Instant,
    sent: u32,
    last: Instant,
}
impl Room {
    fn new(now: Instant) -> Self {
        Self {
            tx: broadcast::channel(CHANNEL_CAPACITY).0,
            latest: HashMap::new(),
            window: now,
            sent: 0,
            last: now,
        }
    }
}
pub struct SessionHub {
    rooms: RwLock<HashMap<String, Room>>,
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

    fn room<'a>(
        rooms: &'a mut HashMap<String, Room>,
        code: &str,
        now: Instant,
    ) -> Result<&'a mut Room, StatusCode> {
        rooms.retain(|_, r| now.duration_since(r.last) < TTL);
        if rooms.len() >= 128 && !rooms.contains_key(code) {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        Ok(rooms
            .entry(code.to_owned())
            .or_insert_with(|| Room::new(now)))
    }

    pub async fn expire(&self) {
        self.rooms
            .write()
            .await
            .retain(|_, r| r.last.elapsed() < TTL);
    }

    // Snapshot and subscription share a lock so reconnect cannot lose a concurrent command.
    pub async fn subscribe(
        &self,
        code: &str,
    ) -> Result<(broadcast::Receiver<SessionEvent>, Vec<SessionEvent>), StatusCode> {
        let mut rooms = self.rooms.write().await;
        let room = Self::room(&mut rooms, code, Instant::now())?;
        if room.tx.receiver_count() >= 64 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let mut latest: Vec<_> = room.latest.values().cloned().collect();
        latest.sort_by_key(|e| e.seq);
        Ok((room.tx.subscribe(), latest))
    }

    pub async fn publish(
        &self,
        code: &str,
        command: RemoteCommand,
    ) -> Result<(SessionEvent, usize), StatusCode> {
        let mut rooms = self.rooms.write().await;
        let now = Instant::now();
        let room = Self::room(&mut rooms, code, now)?;
        if now.duration_since(room.window) >= Duration::from_secs(1) {
            room.window = now;
            room.sent = 0;
        }
        if room.sent >= 20 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        room.sent += 1;
        room.last = now;
        let key = match &command {
            RemoteCommand::ToggleSystem { system_id, .. } => format!("system/{system_id}"),
            RemoteCommand::Reset => {
                room.latest.clear();
                "reset".into()
            }
            RemoteCommand::Highlight { .. } => "selection".into(),
            RemoteCommand::Clip { .. } => "clip".into(),
            RemoteCommand::Explode { .. } => "explode".into(),
            RemoteCommand::PushPin { .. }
            | RemoteCommand::ClearPin
            | RemoteCommand::Pointer { .. } => "marker".into(),
        };
        let event = SessionEvent {
            seq: self.seq.fetch_add(1, Ordering::Relaxed),
            session_code: code.to_owned(),
            command,
        };
        room.latest.insert(key, event.clone());
        let count = room.tx.send(event.clone()).unwrap_or_default();
        Ok((event, count))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn replay_coalesces_and_limits_room() {
        let hub = SessionHub::new();
        for id in 0..20 {
            hub.publish("A", RemoteCommand::Pointer { structure_id: id })
                .await
                .unwrap();
        }
        assert_eq!(
            hub.publish("A", RemoteCommand::Reset).await.unwrap_err(),
            StatusCode::TOO_MANY_REQUESTS
        );
        let (_, snapshot) = hub.subscribe("A").await.unwrap();
        assert_eq!(snapshot.len(), 1);
        assert!(matches!(
            snapshot[0].command,
            RemoteCommand::Pointer { structure_id: 19 }
        ));
        assert!(hub.subscribe("B").await.unwrap().1.is_empty());
        hub.rooms.write().await.get_mut("A").unwrap().last -= TTL;
        hub.expire().await;
        assert!(hub.subscribe("A").await.unwrap().1.is_empty());
    }
}
