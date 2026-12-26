//! HomeStack HTTP health checks (`draft-inadarei-api-health-check`), real
//! loopback HTTP heartbeat, and telemetry v3 (`/.well-known/homestack/status`).

use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tracing::warn;

pub const DEFAULT_HEARTBEAT_SECONDS: u64 = 60;

/// Monotonic heartbeat tracker backed by real HTTP probes through the server's
/// own listener and Axum worker path.
pub struct HeartbeatTracker {
    interval_secs: u64,
    last_beat: Mutex<Instant>,
    count: AtomicU64,
}

impl HeartbeatTracker {
    pub fn new(interval_secs: u64) -> Self {
        Self {
            interval_secs: interval_secs.clamp(1, 3600),
            last_beat: Mutex::new(Instant::now()),
            count: AtomicU64::new(0),
        }
    }

    pub fn from_env() -> Self {
        let secs = std::env::var("HOMESTACK_HEARTBEAT_SECONDS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_HEARTBEAT_SECONDS);
        Self::new(secs)
    }

    pub fn interval_secs(&self) -> u64 {
        self.interval_secs
    }

    pub fn count(&self) -> u64 {
        self.count.load(Ordering::Relaxed)
    }

    pub fn age(&self) -> Duration {
        self.last_beat
            .lock()
            .map(|t| t.elapsed())
            .unwrap_or(Duration::MAX)
    }

    pub fn age_secs(&self) -> u64 {
        self.age().as_secs()
    }

    /// Fresh when age is at most three heartbeat intervals (<= 3 missed beats).
    pub fn is_fresh(&self) -> bool {
        self.age() <= Duration::from_secs(self.interval_secs.saturating_mul(3))
    }

    pub fn record_success(&self) {
        if let Ok(mut guard) = self.last_beat.lock() {
            *guard = Instant::now();
        }
        self.count.fetch_add(1, Ordering::Relaxed);
    }

    #[cfg(test)]
    pub fn force_stale_for_test(&self, age: Duration) {
        if let Ok(mut guard) = self.last_beat.lock() {
            *guard = Instant::now().checked_sub(age).unwrap_or_else(Instant::now);
        }
    }

    /// Compute the loopback probe target for a bound server socket address.
    pub fn loopback_target(bound: SocketAddr) -> SocketAddr {
        let ip = match bound.ip() {
            IpAddr::V4(v4) if v4.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V6(v6) if v6.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
            other => other,
        };
        SocketAddr::new(ip, bound.port())
    }

    /// Spawn the background heartbeat task that probes `GET /api/v1/build`
    /// through the real bound HTTP listener every `interval_secs`.
    pub fn spawn_loop(
        self: Arc<Self>,
        bound_addr: SocketAddr,
        mut shutdown: watch::Receiver<bool>,
    ) {
        let target = Self::loopback_target(bound_addr);
        let interval = Duration::from_secs(self.interval_secs);

        tokio::spawn(async move {
            // Execute an initial beat immediately so startup liveness is confirmed.
            if probe_self_http(target).await {
                self.record_success();
            } else {
                warn!(%target, "initial self-heartbeat HTTP probe failed");
            }

            let mut ticker = tokio::time::interval(interval);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            // Consume the immediate tick since we already probed on startup.
            ticker.tick().await;

            loop {
                tokio::select! {
                    _ = ticker.tick() => {
                        if probe_self_http(target).await {
                            self.record_success();
                        } else {
                            warn!(%target, "self-heartbeat HTTP probe failed");
                        }
                    }
                    changed = shutdown.changed() => {
                        if changed.is_err() || *shutdown.borrow() {
                            break;
                        }
                    }
                }
            }
        });
    }

    pub fn live_payload(&self) -> (bool, Value) {
        let fresh = self.is_fresh();
        let status = if fresh { "pass" } else { "fail" };
        let body = json!({
            "status": status,
            "checks": {
                "heartbeat:age": [{
                    "status": status,
                    "observedValue": self.age_secs(),
                    "observedUnit": "s"
                }],
                "heartbeat:count": [{
                    "status": status,
                    "observedValue": self.count()
                }]
            }
        });
        (fresh, body)
    }

    pub fn ready_payload(&self, catalog_loaded: bool) -> (bool, Value) {
        let fresh = self.is_fresh();
        let hb_status = if fresh { "pass" } else { "fail" };
        let cat_status = if catalog_loaded { "pass" } else { "fail" };
        let ok = fresh && catalog_loaded;
        let overall = if ok { "pass" } else { "fail" };
        let body = json!({
            "status": overall,
            "checks": {
                "heartbeat:age": [{
                    "status": hb_status,
                    "observedValue": self.age_secs(),
                    "observedUnit": "s"
                }],
                "heartbeat:count": [{
                    "status": hb_status,
                    "observedValue": self.count()
                }],
                "catalog:loaded": [{
                    "status": cat_status
                }]
            }
        });
        (ok, body)
    }

    pub fn homestack_status_payload(&self) -> Value {
        let status = if self.is_fresh() { "pass" } else { "fail" };
        let rss = read_process_rss_bytes();
        json!({
            "schema": 3,
            "status": status,
            "process_rss_bytes": rss
        })
    }
}

/// Perform one lightweight HTTP/1.1 GET against our own listener on `/api/v1/build`.
async fn probe_self_http(target: SocketAddr) -> bool {
    let probe = async {
        let mut stream = TcpStream::connect(target).await.ok()?;
        let req = b"GET /api/v1/build HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
        stream.write_all(req).await.ok()?;
        let mut buf = [0u8; 256];
        let n = stream.read(&mut buf).await.ok()?;
        let head = std::str::from_utf8(&buf[..n]).ok()?;
        let first_line = head.lines().next()?;
        Some(first_line.starts_with("HTTP/1.1 200") || first_line.starts_with("HTTP/1.0 200"))
    };

    tokio::time::timeout(Duration::from_secs(5), probe)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

/// Read the current process's `VmRSS` directly from `/proc/self/status` on demand.
/// Returns bytes, or `None` if unavailable/zero (per HomeStack telemetry schema 3).
pub fn read_process_rss_bytes() -> Option<u64> {
    let raw = std::fs::read_to_string("/proc/self/status").ok()?;
    parse_vm_rss_bytes(&raw)
}

pub fn parse_vm_rss_bytes(proc_status: &str) -> Option<u64> {
    for line in proc_status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            return (kb > 0).then(|| kb.saturating_mul(1024));
        }
    }
    None
}
