//! Bandwidth probe for Auto fragment parallelism.
//!
//! yt-dlp downloads DASH/HLS fragments sequentially unless `-N` is raised.
//! Rather than a fixed default, Auto mode measures the line with a small CDN
//! fetch and maps the result to a fragment count. A light 1 MB probe runs on
//! every download press (fast on any line); if the line looks fast the result
//! is confirmed with a 10 MB fetch, since 1 MB alone under-reads gigabit
//! links (TCP slow-start dominates sub-second transfers). A daily background
//! probe keeps the Settings display fresh between downloads.

use crate::settings::{effective_fragments_from, load_settings, update_settings, Settings};
use futures_util::StreamExt;
use serde::Serialize;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

const QUICK_BYTES: u64 = 1_000_000;
const QUICK_URL: &str = "https://speed.cloudflare.com/__down?bytes=1000000";
const CONFIRM_BYTES: u64 = 10_000_000;
const CONFIRM_URL: &str = "https://speed.cloudflare.com/__down?bytes=10000000";
/// Above this, the 1 MB result is slow-start noise — confirm before trusting.
const CONFIRM_ABOVE_MBPS: f64 = 80.0;
const PROBE_INTERVAL_SECS: i64 = 24 * 60 * 60;

static PROBE_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
static PROBE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BandwidthStatus {
    /// True when the user picked an explicit count (Auto off).
    pub manual: bool,
    /// Fragments the next download will use.
    pub fragments: u32,
    pub mbps: Option<f64>,
    pub last_checked: Option<i64>,
}

/// Mbps → fragment count. Conservative at the low end (weak lines and
/// busy servers fragment-thrash), generous once headroom is proven.
pub fn fragments_for_mbps(mbps: f64) -> u32 {
    if !mbps.is_finite() || mbps <= 0.0 {
        4
    } else if mbps < 10.0 {
        2
    } else if mbps < 50.0 {
        4
    } else if mbps < 150.0 {
        8
    } else {
        16
    }
}

async fn fetch_mbps(client: &reqwest::Client, url: &str, expect: u64, timeout: Duration) -> Option<f64> {
    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    // Time only the payload transfer (after response headers arrive) and stream
    // chunks rather than buffering up to 10 MB in memory.
    let start = Instant::now();
    let mut stream = resp.bytes_stream();
    let mut bytes: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.ok()?;
        bytes += chunk.len() as u64;
        if bytes > expect.saturating_mul(2) {
            return None; // server sent far more than asked — don't trust it
        }
    }
    if bytes < (expect * 9) / 10 {
        return None; // truncated — don't trust it
    }
    let secs = start.elapsed().as_secs_f64();
    if !secs.is_finite() || secs <= 0.0001 {
        return None;
    }
    Some(bytes as f64 * 8.0 / secs / 1_000_000.0)
}

fn probe_client() -> Option<&'static reqwest::Client> {
    PROBE_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent("Offtube/0.1 (bandwidth-probe)")
                .connect_timeout(Duration::from_secs(8))
                .build()
                .ok()
        })
        .as_ref()
}

/// One measurement round: 1 MB always, 10 MB confirm on fast lines.
async fn run_probe() -> Option<f64> {
    let client = probe_client()?;
    let quick = fetch_mbps(client, QUICK_URL, QUICK_BYTES, Duration::from_secs(10)).await?;
    if quick < CONFIRM_ABOVE_MBPS {
        return Some(quick);
    }
    // Fast line — the sub-second result is mostly slow-start. Confirm.
    fetch_mbps(client, CONFIRM_URL, CONFIRM_BYTES, Duration::from_secs(20))
        .await
        .or(Some(quick))
}

pub fn status_from_settings(s: &Settings) -> BandwidthStatus {
    BandwidthStatus {
        manual: s.concurrent_fragments.is_some(),
        fragments: effective_fragments_from(s),
        mbps: s.last_speed_mbps,
        last_checked: s.last_speed_check,
    }
}

pub fn emit_bandwidth_status(app: &AppHandle, s: &Settings) {
    let _ = app.emit("bandwidth-status", status_from_settings(s));
}

fn stamp(app: &AppHandle, mbps: f64) -> Option<f64> {
    let rounded = ((mbps * 100.0).round() / 100.0).max(0.01);
    let now = chrono::Utc::now().timestamp();
    if let Ok(updated) = update_settings(app, |next| {
        next.last_speed_mbps = Some(rounded);
        next.last_speed_check = Some(now);
    }) {
        emit_bandwidth_status(app, &updated);
        updated.last_speed_mbps
    } else {
        Some(rounded)
    }
}

/// Fresh measurement for the download hot path & manual "Check speed now".
/// Single-flighted so concurrent callers don't contend for bandwidth.
/// Returns `None` on probe failure so callers fall back to cache/default.
pub async fn probe_now(app: &AppHandle) -> Option<f64> {
    let lock = PROBE_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().await;
    let mbps = run_probe().await?;
    stamp(app, mbps)
}

/// Refresh the cached measurement when older than 24h (or absent).
/// Silent on failure — the caller keeps serving the previous value.
pub async fn ensure_probed(app: &AppHandle) {
    let settings = load_settings(app);
    if settings.concurrent_fragments.is_some() {
        return; // manual fragments: no reason to beacon a speed probe
    }
    let now = chrono::Utc::now().timestamp();
    if let Some(last) = settings.last_speed_check {
        if now >= last && now - last < PROBE_INTERVAL_SECS {
            return;
        }
    }
    let _ = probe_now(app).await;
}

pub fn bandwidth_status(app: &AppHandle) -> BandwidthStatus {
    status_from_settings(&load_settings(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_mbps_to_fragment_tiers() {
        assert_eq!(fragments_for_mbps(0.02), 2);
        assert_eq!(fragments_for_mbps(5.0), 2);
        assert_eq!(fragments_for_mbps(25.0), 4);
        assert_eq!(fragments_for_mbps(100.0), 8);
        assert_eq!(fragments_for_mbps(250.0), 16);
        assert_eq!(fragments_for_mbps(0.0), 4);
        assert_eq!(fragments_for_mbps(f64::NAN), 4);
    }

    #[test]
    fn status_prefers_manual_fragments_over_probed() {
        let s = Settings {
            concurrent_fragments: Some(2),
            last_speed_mbps: Some(300.0),
            last_speed_check: Some(123),
            ..Default::default()
        };
        let st = status_from_settings(&s);
        assert!(st.manual);
        assert_eq!(st.fragments, 2);

        let auto_s = Settings {
            concurrent_fragments: None,
            last_speed_mbps: Some(300.0),
            last_speed_check: Some(123),
            ..Default::default()
        };
        let auto_st = status_from_settings(&auto_s);
        assert!(!auto_st.manual);
        assert_eq!(auto_st.fragments, 16);
    }
}
