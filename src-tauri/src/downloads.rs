//! Download orchestration: metadata preview (`-J`), quality-selected downloads
//! with progress events, and cancellation.
//!
//! The Rust side never implements fetching itself — it spawns the yt-dlp
//! sidecar, parses its machine-readable output, and relays typed events:
//! `download-progress`, `download-complete`, `download-error`,
//! `download-cancelled`. The queue lives in the frontend (zustand).

use crate::settings::{effective_download_dir, load_settings};
use crate::sidecar::{self, TOOL_YTDLP};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatInfo {
    pub format_id: String,
    pub ext: String,
    pub resolution: Option<String>,
    pub height: Option<u64>,
    pub width: Option<u64>,
    pub fps: Option<f64>,
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    /// Best-known size in bytes: exact `filesize` when present, else
    /// `filesize_approx`, else estimated from `tbr * duration`.
    pub filesize: Option<u64>,
    /// True when `filesize` is approximated (yt-dlp estimate or ours),
    /// so the UI can render `~12.4 MiB` instead of faking precision.
    pub filesize_approx: bool,
    pub tbr: Option<f64>,
    pub vbr: Option<f64>,
    pub abr: Option<f64>,
    pub asr: Option<f64>,
    pub audio_channels: Option<u64>,
    pub dynamic_range: Option<String>,
    pub language: Option<String>,
    pub format_note: Option<String>,
    pub protocol: Option<String>,
    pub is_video: bool,
    pub is_audio: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMetadata {
    pub id: String,
    pub title: String,
    pub uploader: Option<String>,
    pub channel: Option<String>,
    pub duration: Option<u64>,
    pub view_count: Option<u64>,
    pub upload_date: Option<String>,
    pub description: Option<String>,
    pub thumbnail: Option<String>,
    pub webpage_url: String,
    pub formats: Vec<FormatInfo>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub id: String,
    pub url: String,
    pub format_selector: String,
    pub audio_only: bool,
    pub extra_args: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub id: String,
    pub percent: Option<f64>,
    pub total: Option<String>,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub status: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoneEvent {
    pub id: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailEvent {
    pub id: String,
    pub error: String,
}

/// Live download handles for cancellation.
pub struct ActiveDownload {
    pub run_id: u64,
    pub pid: Arc<Mutex<Option<u32>>>,
    pub cancelled: Arc<AtomicBool>,
}

pub type ActiveMap = Mutex<HashMap<String, ActiveDownload>>;

static NEXT_RUN_ID: AtomicU64 = AtomicU64::new(1);

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

fn str_field(v: &serde_json::Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

fn u64_field(v: &serde_json::Value, key: &str) -> Option<u64> {
    v.get(key).and_then(|x| {
        x.as_u64().or_else(|| {
            x.as_f64()
                .filter(|f| f.is_finite() && *f >= 0.0)
                .map(|f| f as u64)
        })
    })
}

fn f64_field(v: &serde_json::Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| {
        x.as_f64().or_else(|| x.as_u64().map(|n| n as f64))
    })
}

fn pick_thumbnail(v: &serde_json::Value) -> Option<String> {
    let mut best: Option<(u64, String)> = None;
    if let Some(arr) = v.get("thumbnails").and_then(|t| t.as_array()) {
        for t in arr {
            let url = match t.get("url").and_then(|u| u.as_str()) {
                // Remote metadata chooses this URL and the UI loads it as an
                // <img>; only ever hand https: URLs to the webview.
                Some(u) if u.to_ascii_lowercase().starts_with("https://") => u.to_string(),
                _ => continue,
            };
            let w = t.get("width").and_then(|x| x.as_u64()).unwrap_or(0);
            let h = t.get("height").and_then(|x| x.as_u64()).unwrap_or(0);
            let score = w.saturating_mul(h);
            let better = match &best {
                None => true,
                Some((s, _)) => score > *s,
            };
            if better {
                best = Some((score, url));
            }
        }
    }
    best.map(|(_, u)| u).or_else(|| {
        str_field(v, "thumbnail").filter(|u| u.to_ascii_lowercase().starts_with("https://"))
    })
}

/// Storyboard / image-sprite pseudo-formats are not downloadable videos.
/// They ride along in `-J` (ext/protocol `mhtml`, ids `sb0..sbN`) and must be
/// dropped explicitly — codec flags alone are too fragile to key on.
fn is_junk_format(format_id: &str, ext: &str, protocol: Option<&str>, note: Option<&str>) -> bool {
    if ext == "mhtml" || ext == "jpg" || ext == "png" || ext == "webp" {
        return true;
    }
    if matches!(protocol, Some("mhtml")) {
        return true;
    }
    if matches!(note, Some("storyboard")) {
        return true;
    }
    // sb0, sb1, ... storyboard sprites
    if format_id.len() > 2 && format_id.starts_with("sb") && format_id[2..].chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    false
}

fn map_format(f: &serde_json::Value, duration: Option<u64>) -> Option<FormatInfo> {
    let format_id = f
        .get("format_id")
        .and_then(|x| x.as_str())?
        .to_string();
    let ext = f
        .get("ext")
        .and_then(|x| x.as_str())
        .unwrap_or("?")
        .to_string();
    let protocol = f.get("protocol").and_then(|x| x.as_str());
    let format_note = str_field(f, "format_note");
    if is_junk_format(&format_id, &ext, protocol, format_note.as_deref()) {
        return None;
    }
    let vcodec = f
        .get("vcodec")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let acodec = f
        .get("acodec")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let is_video = matches!(&vcodec, Some(c) if c != "none");
    let is_audio = matches!(&acodec, Some(c) if c != "none");

    // Size: exact first, yt-dlp's approx second, tbr*duration estimate last.
    // tbr/vbr/abr are kbps = 1000 bits/s, so bytes = tbr * duration * 125.
    let tbr = f64_field(f, "tbr");
    let (filesize, filesize_approx) = match (
        u64_field(f, "filesize"),
        u64_field(f, "filesize_approx"),
    ) {
        (Some(b), _) => (Some(b), false),
        (None, Some(b)) => (Some(b), true),
        (None, None) => match (tbr, duration) {
            (Some(t), Some(d)) if t.is_finite() && t > 0.0 && d > 0 => {
                let est = (t * d as f64 * 125.0) as u64;
                (Some(est), true)
            }
            _ => (None, false),
        },
    };

    Some(FormatInfo {
        format_id,
        ext,
        resolution: str_field(f, "resolution"),
        height: u64_field(f, "height"),
        width: u64_field(f, "width"),
        fps: f64_field(f, "fps"),
        vcodec,
        acodec,
        filesize,
        filesize_approx,
        tbr,
        vbr: f64_field(f, "vbr"),
        abr: f64_field(f, "abr"),
        asr: f64_field(f, "asr"),
        audio_channels: u64_field(f, "audio_channels"),
        dynamic_range: str_field(f, "dynamic_range"),
        language: str_field(f, "language"),
        format_note,
        protocol: protocol.map(|s| s.to_string()),
        is_video,
        is_audio,
    })
}

/// Human stage text for yt-dlp status lines, so the UI stays alive during
/// the extraction phase when no percent exists yet (webpage + player API
/// reads can take 5–15s of apparent "0%").
fn friendly_stage(line: &str) -> Option<String> {
    let t = line.trim();
    let body = t
        .strip_prefix("[youtube]")
        .map(str::trim)
        .or_else(|| t.strip_prefix("[info]").map(str::trim))
        .or_else(|| t.strip_prefix("[generic]").map(str::trim))?;
    if body.contains("Downloading webpage") {
        Some("Contacting YouTube…".to_string())
    } else if body.contains("player API JSON") {
        Some("Reading player…".to_string())
    } else if body.contains("m3u8") {
        Some("Reading streams…".to_string())
    } else if body.contains("format(s)") {
        Some("Starting download…".to_string())
    } else if body.contains("Downloading") && body.len() < 160 {
        Some(body.to_string())
    } else {
        None
    }
}

/// Selection flags (`-f`, `--match-filter`, …) must never leak into the
/// metadata fetch: they would silently filter the dumped format list, so the
/// picker would show a subset as if it were everything. Strip them (and their
/// values) from user passthrough args on the `-J` path only.
fn strip_selection_args(args: &[String]) -> Vec<String> {
    const WITH_VALUE: &[&str] = &[
        "-f", "--format",
        "--match-filter", "--match-filter-range",
        "-I", "--playlist-items",
        "--min-filesize", "--max-filesize",
        "--min-views", "--max-views",
    ];
    let mut out = Vec::with_capacity(args.len());
    let mut skip_next = false;
    for a in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        // --flag=value form
        if a.starts_with("--") && a.contains('=') {
            let key = a.split('=').next().unwrap_or("");
            if WITH_VALUE.contains(&key) {
                continue;
            }
            out.push(a.clone());
            continue;
        }
        // Attached short forms like -f22 or -I1
        if (a.starts_with("-f") && a.len() > 2) || (a.starts_with("-I") && a.len() > 2) {
            continue;
        }
        if WITH_VALUE.contains(&a.as_str()) {
            skip_next = true;
            continue;
        }
        out.push(a.clone());
    }
    out
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchProgress {
    pub id: String,
    pub stage: String,
}

/// Boundary validation for user-pasted URLs: http(s) only, a real host,
/// no embedded credentials, and no loopback / link-local / private-IP
/// literal hosts (the generic extractor would otherwise fetch from the
/// user's own LAN). DNS names that *resolve* to private addresses are a
/// documented residual — yt-dlp follows them itself.
fn validate_url(raw: &str) -> Result<(), String> {
    let url = raw.trim();
    if url.is_empty() {
        return Err("missing url".to_string());
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("url contains whitespace".to_string());
    }
    let Some((scheme, rest)) = url.split_once("://") else {
        return Err("url must start with http:// or https://".to_string());
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return Err("only http:// and https:// urls are supported".to_string());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Err("urls with embedded credentials are not supported".to_string());
    }
    if let Some(v6) = authority.strip_prefix('[') {
        let host = v6.split(']').next().unwrap_or("");
        let h = host.to_ascii_lowercase();
        let first = h.split(':').next().unwrap_or("");
        let first_val = u32::from_str_radix(first, 16).ok();
        let link_local_or_ula = match first_val {
            Some(v) => (0xfe80..=0xfebf).contains(&v) || (0xfc00..=0xfdff).contains(&v),
            None => false,
        };
        if h == "::1" || h == "::" || link_local_or_ula {
            return Err("internal/loopback urls are not supported".to_string());
        }
        return Ok(());
    }
    let host = authority.split(':').next().unwrap_or("").to_ascii_lowercase();
    if host.is_empty() {
        return Err("url has no host".to_string());
    }
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err("internal/loopback urls are not supported".to_string());
    }
    let octets: Vec<&str> = host.split('.').collect();
    if octets.len() == 4 {
        if let Ok([a, b, _, _]) = <[u8; 4]>::try_from(
            octets
                .iter()
                .map(|o| o.parse::<u8>())
                .collect::<Result<Vec<u8>, _>>()
                .unwrap_or_default()
                .as_slice(),
        ) {
            let (a, b) = (a, b);
            if a == 0
                || a == 10
                || a == 127
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
                || (a == 169 && b == 254)
            {
                return Err("internal/loopback urls are not supported".to_string());
            }
            return Ok(());
        }
        // Four numeric-ish labels that don't parse as IPv4: reject rather
        // than guess (also stops 0x7f.1 style tricks reaching yt-dlp).
        // Pure hostnames have 4 labels too, so only reject all-numeric.
        if octets.iter().all(|o| !o.is_empty() && o.chars().all(|c| c.is_ascii_digit())) {
            return Err("invalid ip address in url".to_string());
        }
    }
    Ok(())
}

pub async fn fetch_metadata_impl(
    app: &AppHandle,
    active: &ActiveMap,
    url: &str,
    extra_args: Option<String>,
    fetch_id: Option<String>,
) -> Result<VideoMetadata, String> {
    validate_url(url)?;
    let mut args = vec![
        "--no-playlist".to_string(),
        "--dump-single-json".to_string(),
        "--no-warnings".to_string(),
        "--no-progress".to_string(),
        "--socket-timeout".to_string(),
        "20".to_string(),
        // Verbose keeps stdout pure JSON (verified) while stderr carries the
        // extraction chatter we stream as live stages.
        "--verbose".to_string(),
    ];
    let extra = extra_args.unwrap_or_else(|| load_settings(app).extra_args);
    args.extend(strip_selection_args(&sidecar::sanitize_extra_args(&extra)?));
    args.extend(sidecar::engine_wiring_args(app));
    args.push("--".to_string());
    args.push(url.to_string());

    // Register the fetch in the shared active map so the UI can cancel it
    // (remove() on a fetching row) exactly like a download.
    let fetch_run_id = NEXT_RUN_ID.fetch_add(1, Ordering::Relaxed);
    let fetch_pid_slot: Option<Arc<Mutex<Option<u32>>>> = fetch_id.as_ref().map(|fid| {
        let slot = Arc::new(Mutex::new(None));
        if let Ok(mut map) = active.lock() {
            map.insert(
                fid.clone(),
                ActiveDownload {
                    run_id: fetch_run_id,
                    pid: slot.clone(),
                    cancelled: Arc::new(AtomicBool::new(false)),
                },
            );
        }
        slot
    });
    let mut child = match sidecar::spawn_tool(app, TOOL_YTDLP, &args) {
        Ok(c) => c,
        Err(e) => {
            if let Some(fid) = &fetch_id {
                let _ = cleanup_active(active, fid, fetch_run_id);
            }
            return Err(e);
        }
    };
    let pid = child.id();
    if let Some(slot) = &fetch_pid_slot {
        if let Ok(mut guard) = slot.lock() {
            *guard = pid;
        }
    }
    let stdout = child.stdout.take().map(BufReader::new);
    let stderr = child.stderr.take();

    // Drain stderr: stream extraction stages, keep a tail for error reports.
    let app_err = app.clone();
    let fid_err = fetch_id.clone();
    let mut err_task = tokio::spawn(async move {
        let mut tail: Vec<String> = Vec::new();
        if let Some(s) = stderr {
            let mut r = BufReader::new(s).lines();
            while let Ok(Some(line)) = r.next_line().await {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                if let (Some(fid), Some(stage)) =
                    (fid_err.as_ref(), friendly_stage(t))
                {
                    let _ = app_err.emit(
                        "fetch-progress",
                        FetchProgress {
                            id: fid.clone(),
                            stage,
                        },
                    );
                }
                tail.push(t.to_string());
                if tail.len() > 30 {
                    tail.remove(0);
                }
            }
        }
        tail
    });

    // Accumulate stdout (the JSON document).
    let mut out_task = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        if let Some(s) = stdout {
            let mut r = BufReader::new(s);
            let _ = r.read_to_end(&mut buf).await;
        }
        buf
    });

    let joined = tokio::time::timeout(
        std::time::Duration::from_secs(90),
        async {
            let (buf_res, tail_res, status_res) = tokio::join!(
                &mut out_task,
                &mut err_task,
                child.wait(),
            );
            let buf = buf_res.unwrap_or_default();
            let tail = tail_res.unwrap_or_default();
            let status = status_res.map_err(|e| format!("wait: {e}"))?;
            Ok::<_, String>((buf, tail, status))
        },
    )
    .await;
    let (buf, tail, status) = match joined {
        Ok(Ok(t)) => t,
        Ok(Err(e)) => {
            if let Some(fid) = &fetch_id {
                let _ = cleanup_active(active, fid, fetch_run_id);
            }
            return Err(e);
        }
        Err(_) => {
            out_task.abort();
            err_task.abort();
            if let Some(pid) = pid {
                let _ = sidecar::kill_pid(pid).await;
            }
            let _ = child.kill().await;
            if let Some(fid) = &fetch_id {
                let _ = cleanup_active(active, fid, fetch_run_id);
            }
            return Err("metadata fetch timed out (network slow?)".to_string());
        }
    };

    if !status.success() {
        let msg = tail
            .iter()
            .rev()
            .find(|l| !l.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| format!("yt-dlp exited with {status}"));
        // Surface the last meaningful line (yt-dlp prefixes with ERROR:).
        if let Some(fid) = &fetch_id {
            let _ = cleanup_active(active, fid, fetch_run_id);
        }
        return Err(msg);
    }

    let text = String::from_utf8_lossy(&buf);
    let doc = text.trim();
    let json = &doc[doc.find('{').unwrap_or(0)..];
    let v: serde_json::Value = match serde_json::from_str(json) {
        Ok(v) => v,
        Err(e) => {
            if let Some(fid) = &fetch_id {
                let _ = cleanup_active(active, fid, fetch_run_id);
            }
            return Err(format!("metadata parse: {e}"));
        }
    };

    if v.get("_type").and_then(|t| t.as_str()) == Some("playlist") {
        if let Some(fid) = &fetch_id {
            let _ = cleanup_active(active, fid, fetch_run_id);
        }
        return Err("playlists land in v0.2 — paste a single video URL for now".to_string());
    }

    let duration = u64_field(&v, "duration");
    let formats = v
        .get("formats")
        .and_then(|f| f.as_array())
        .map(|arr| arr.iter().filter_map(|f| map_format(f, duration)).collect())
        .unwrap_or_default();

    let description = str_field(&v, "description").map(|d| {
        const MAX: usize = 2000;
        match d.char_indices().nth(MAX) {
            Some((idx, _)) => format!("{}…", &d[..idx]),
            None => d,
        }
    });

    let meta = VideoMetadata {
        id: str_field(&v, "id").unwrap_or_else(|| "unknown".to_string()),
        title: str_field(&v, "title").unwrap_or_else(|| url.to_string()),
        uploader: str_field(&v, "uploader"),
        channel: str_field(&v, "channel"),
        duration,
        view_count: u64_field(&v, "view_count"),
        upload_date: str_field(&v, "upload_date"),
        description,
        thumbnail: pick_thumbnail(&v),
        webpage_url: str_field(&v, "webpage_url").unwrap_or_else(|| url.to_string()),
        formats,
    };
    if let Some(fid) = &fetch_id {
        let _ = cleanup_active(active, fid, fetch_run_id);
    }
    Ok(meta)
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

fn emit_progress(app: &AppHandle, ev: &ProgressEvent) {
    let _ = app.emit("download-progress", ev);
}

type ParsedProgress = (f64, Option<String>, Option<String>, Option<String>);

fn parse_progress_line(re: &Regex, line: &str) -> Option<ParsedProgress> {
    let caps = re.captures(line)?;
    let pct: f64 = caps.get(1)?.as_str().parse().ok()?;
    let total = caps.get(2).map(|m| m.as_str().trim().to_string());
    let speed = caps
        .get(3)
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown b/s"));
    let eta = caps
        .get(4)
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"));
    Some((pct, total, speed, eta))
}

fn strip_quotes(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn has_fragment_override(extra: &[String]) -> bool {
    extra.iter().any(|a| {
        a == "-N"
            || (a.starts_with("-N") && a[2..].chars().all(|c| c.is_ascii_digit()))
            || a == "--concurrent-fragments"
            || a.starts_with("--concurrent-fragments=")
    })
}

/// yt-dlp downloads DASH/HLS fragments sequentially unless told otherwise
/// (`-N` defaults to 1). For an offline-first downloader pulling GB-scale
/// merges, fragment parallelism is the main bandwidth lever — single-file
/// progressive streams are the only case it can't help (those need an
/// external downloader like aria2c; future work, not a new sidecar today).
/// Returns the default flags unless the user already tuned `-N` themselves.
fn default_fragment_args(extra: &[String], fragments: u32) -> Vec<String> {
    if has_fragment_override(extra) {
        Vec::new()
    } else {
        vec![
            "--concurrent-fragments".to_string(),
            fragments.to_string(),
        ]
    }
}

pub async fn start_download_impl(
    app: AppHandle,
    active: Arc<ActiveMap>,
    req: StartRequest,
) -> Result<(), String> {
    if req.id.trim().is_empty() {
        return Err("missing queue id".to_string());
    }
    validate_url(&req.url)?;

    // Downloads always land in the configured download dir — there is no
    // per-request output path on the IPC surface.
    let output_dir = effective_download_dir(&app)?;

    // Validate extra args up front so a blocked flag errors synchronously
    // (frontend marks the row failed) instead of dying inside the task.
    let extra_raw = req
        .extra_args
        .clone()
        .unwrap_or_else(|| load_settings(&app).extra_args);
    let extra_list = sidecar::sanitize_extra_args(&extra_raw)?;

    let run_id = NEXT_RUN_ID.fetch_add(1, Ordering::Relaxed);
    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot = Arc::new(Mutex::new(None));

    // Register immediately under the lock before any async work (probe/spawn)
    // so concurrent start requests for the same id are rejected and cancel
    // always finds the entry even during the Auto bandwidth probe.
    {
        let mut map = active.lock().map_err(|e| format!("lock: {e}"))?;
        if map.contains_key(&req.id) {
            return Err("download already running for this item".to_string());
        }
        map.insert(
            req.id.clone(),
            ActiveDownload {
                run_id,
                pid: pid_slot.clone(),
                cancelled: cancelled.clone(),
            },
        );
    }

    let app_task = app.clone();
    let id = req.id.clone();
    let active_task = active.clone();
    let url = req.url.clone();
    let format_selector = req.format_selector.clone();
    let audio_only = req.audio_only;

    tokio::spawn(async move {

        // Fragment count: explicit user value (or -N in extra_args) wins;
        // otherwise Auto measures the line fresh (1 MB + confirm if fast) so
        // the count tracks the network you're actually on.
        let fragments = if has_fragment_override(&extra_list) {
            1
        } else {
            match load_settings(&app_task).concurrent_fragments {
                Some(n) => n.clamp(1, 16),
                None => {
                    emit_progress(
                        &app_task,
                        &ProgressEvent {
                            id: id.clone(),
                            percent: None,
                            total: None,
                            speed: None,
                            eta: None,
                            status: "downloading".to_string(),
                            detail: Some("Checking network speed…".to_string()),
                        },
                    );
                    if cancelled.load(Ordering::SeqCst) {
                        finish_cancelled(&app_task, &active_task, &id, run_id);
                        return;
                    }
                    match crate::net::probe_now(&app_task).await {
                        Some(mbps) if mbps.is_finite() && mbps > 0.0 => {
                            crate::net::fragments_for_mbps(mbps)
                        }
                        _ => crate::settings::effective_fragments(&app_task),
                    }
                }
            }
        };

        if cancelled.load(Ordering::SeqCst) {
            finish_cancelled(&app_task, &active_task, &id, run_id);
            return;
        }

        let mut args = vec![
            "--no-playlist".to_string(),
            "--newline".to_string(),
            "--progress".to_string(),
            "--no-color".to_string(),
            "--no-warnings".to_string(),
            // Explicit even though it's yt-dlp's default: interrupted downloads
            // (cancel, crash, restart) continue from `.part` files instead of
            // starting over. Same output template => same resume point.
            "--continue".to_string(),
            "-f".to_string(),
            format_selector,
            "-o".to_string(),
            format!("{}/%(title)s [%(id)s].%(ext)s", output_dir.replace('\\', "/")),
        ];
        if audio_only {
            args.push("-x".to_string());
            args.push("--audio-format".to_string());
            args.push("mp3".to_string());
            args.push("--audio-quality".to_string());
            args.push("0".to_string());
        } else {
            args.push("--merge-output-format".to_string());
            args.push("mp4".to_string());
        }
        args.extend(sidecar::engine_wiring_args(&app_task));
        args.extend(extra_list.clone());
        args.extend(default_fragment_args(&extra_list, fragments));
        args.push("--".to_string());
        args.push(url);

        let mut child = match sidecar::spawn_tool(&app_task, TOOL_YTDLP, &args) {
            Ok(c) => c,
            Err(e) => {
                let superseded = cleanup_active(&active_task, &id, run_id);
                if cancelled.load(Ordering::SeqCst) {
                    if !superseded {
                        let _ = app_task.emit("download-cancelled", DoneEvent { id, path: None });
                    }
                } else {
                    let _ = app_task.emit("download-error", FailEvent { id, error: e });
                }
                return;
            }
        };

        if let Ok(mut guard) = pid_slot.lock() {
            *guard = child.id();
        }
        // Handle cancel arriving right between spawn and storing pid.
        if cancelled.load(Ordering::SeqCst) {
            sidecar::kill_child(&mut child).await;
            let _ = child.wait().await;
            finish_cancelled(&app_task, &active_task, &id, run_id);
            return;
        }

        let prog_re = Regex::new(
            r"^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(?:~\s*)?(\S+)(?:\s+at\s+(.+?)(?:\s+ETA\s+(\S+))?)?$",
        )
        .expect("progress regex");
        let dest_re = Regex::new(
            r"^\[download\]\s+(?:Destination:\s+(.+)|(.+?)\s+has already been downloaded)$",
        )
        .expect("dest regex");
        let merge_re = Regex::new(
            r#"^\[(?:Merger|ExtractAudio|VideoConvertor)\]\s+(?:Merging formats into\s+"([^"]+)"|Destination:\s+(.+))$"#,
        )
        .expect("merge regex");

        let mut final_path: Option<String> = None;
        let mut last_error_lines: Vec<String> = Vec::new();
        let is_merging = Arc::new(AtomicBool::new(false));

        // Take stdout for the progress loop; drain stderr separately so a
        // chatty yt-dlp can never block on a full pipe.
        let stdout = child.stdout.take().map(BufReader::new);
        let stderr = child.stderr.take();
        let app_err = app_task.clone();
        let id_err = id.clone();
        let merging_err = is_merging.clone();
        let stderr_handle = tokio::spawn(async move {
            let mut errors: Vec<String> = Vec::new();
            let mut tail: Vec<String> = Vec::new();
            if let Some(s) = stderr {
                let mut r = BufReader::new(s).lines();
                while let Ok(Some(line)) = r.next_line().await {
                    let t = line.trim().to_string();
                    if t.is_empty() {
                        continue;
                    }
                    if t.contains("ERROR") {
                        errors.push(t.clone());
                        if errors.len() > 20 {
                            errors.remove(0);
                        }
                    }
                    if t.contains("ERROR") || t.contains("WARNING: ") {
                        let status = if merging_err.load(Ordering::Relaxed) {
                            "merging"
                        } else {
                            "downloading"
                        };
                        emit_progress(
                            &app_err,
                            &ProgressEvent {
                                id: id_err.clone(),
                                percent: None,
                                total: None,
                                speed: None,
                                eta: None,
                                status: status.to_string(),
                                detail: Some(t.clone()),
                            },
                        );
                    }
                    tail.push(t);
                    if tail.len() > 20 {
                        tail.remove(0);
                    }
                }
            }
            (errors, tail)
        });

        if let Some(stdout_reader) = stdout {
            let mut lines = stdout_reader.lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                if let Some(caps) = dest_re.captures(t) {
                    if let Some(m) = caps.get(1).or_else(|| caps.get(2)) {
                        final_path = Some(strip_quotes(m.as_str()));
                    }
                    continue;
                }
                if let Some(caps) = merge_re.captures(t) {
                    if let Some(m) = caps.get(1).or_else(|| caps.get(2)) {
                        final_path = Some(strip_quotes(m.as_str()));
                    }
                    is_merging.store(true, Ordering::Relaxed);
                    emit_progress(
                        &app_task,
                        &ProgressEvent {
                            id: id.clone(),
                            percent: Some(100.0),
                            total: None,
                            speed: None,
                            eta: None,
                            status: "merging".to_string(),
                            detail: Some(t.to_string()),
                        },
                    );
                    continue;
                }
                if let Some((pct, total, speed, eta)) = parse_progress_line(&prog_re, t) {
                    emit_progress(
                        &app_task,
                        &ProgressEvent {
                            id: id.clone(),
                            percent: Some((pct * 10.0).round() / 10.0),
                            total,
                            speed,
                            eta,
                            status: "downloading".to_string(),
                            detail: None,
                        },
                    );
                    continue;
                }
                // Extraction chatter ([youtube]/[info]) → live stage text.
                if let Some(stage) = friendly_stage(t) {
                    emit_progress(
                        &app_task,
                        &ProgressEvent {
                            id: id.clone(),
                            percent: None,
                            total: None,
                            speed: None,
                            eta: None,
                            status: "downloading".to_string(),
                            detail: Some(stage),
                        },
                    );
                    continue;
                }
                if t.starts_with("ERROR") {
                    last_error_lines.push(t.to_string());
                }
            }
        }

        let (stderr_errors, stderr_tail) = stderr_handle.await.unwrap_or_default();
        if last_error_lines.is_empty() {
            last_error_lines = if !stderr_errors.is_empty() {
                stderr_errors
            } else {
                stderr_tail
            };
        }

        // Wait on the child directly (no lock held — cancel_download_impl kills by pid).
        let status = child.wait().await.ok();
        let success = status.map(|s| s.success()).unwrap_or(false);

        // Read `cancelled` AFTER cleaning up under `active` lock so
        // `cancel_download_impl` cannot race terminal event emission.
        let (was_cancelled, superseded) = {
            let mut superseded = false;
            if let Ok(mut map) = active_task.lock() {
                match map.get(&id) {
                    Some(a) if a.run_id == run_id => {
                        map.remove(&id);
                    }
                    Some(_) => {
                        superseded = true;
                    }
                    None => {}
                }
            }
            (cancelled.load(Ordering::SeqCst), superseded)
        };

        if was_cancelled {
            if !superseded {
                let _ = app_task.emit("download-cancelled", DoneEvent { id, path: None });
            }
        } else if success {
            let _ = app_task.emit(
                "download-complete",
                DoneEvent {
                    id,
                    path: final_path,
                },
            );
        } else {
            let error = last_error_lines
                .last()
                .cloned()
                .unwrap_or_else(|| {
                    status
                        .map(|s| format!("yt-dlp exited with {s}"))
                        .unwrap_or_else(|| "download failed".to_string())
                });
            let _ = app_task.emit("download-error", FailEvent { id, error });
        }
    });

    Ok(())
}

fn cleanup_active(active: &ActiveMap, id: &str, run_id: u64) -> bool {
    let mut superseded = false;
    if let Ok(mut map) = active.lock() {
        match map.get(id) {
            Some(a) if a.run_id == run_id => {
                map.remove(id);
            }
            Some(_) => {
                superseded = true;
            }
            None => {}
        }
    }
    superseded
}

fn finish_cancelled(app: &AppHandle, active: &ActiveMap, id: &str, run_id: u64) {
    let superseded = cleanup_active(active, id, run_id);
    if !superseded {
        let _ = app.emit(
            "download-cancelled",
            DoneEvent {
                id: id.to_string(),
                path: None,
            },
        );
    }
}

pub async fn cancel_download_impl(active: &ActiveMap, id: &str) -> Result<bool, String> {
    // Remove and mark cancelled atomically under `active` lock so a newly
    // spawned retry can start immediately and cannot race terminal events.
    let pid = {
        let mut map = active.lock().map_err(|e| format!("lock: {e}"))?;
        let Some(entry) = map.remove(id) else {
            return Ok(false);
        };
        entry.cancelled.store(true, Ordering::SeqCst);
        entry.pid.lock().ok().and_then(|g| *g)
    };
    if let Some(pid) = pid {
        let _ = sidecar::kill_pid(pid).await;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fmt(id: &str) -> serde_json::Value {
        json!({"format_id": id, "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"})
    }

    #[test]
    fn junk_storyboards_dropped() {
        assert!(map_format(&json!({"format_id": "sb3", "ext": "mhtml", "protocol": "mhtml",
            "format_note": "storyboard", "vcodec": "none", "acodec": "none"}), Some(60)).is_none());
        assert!(map_format(&json!({"format_id": "sb0", "ext": "mhtml", "vcodec": "none",
            "acodec": "none"}), Some(60)).is_none());
        assert!(map_format(&fmt("22"), Some(60)).is_some());
    }

    #[test]
    fn size_prefers_exact_then_approx_then_tbr_estimate() {
        // Exact.
        let f = map_format(&json!({"format_id": "22", "ext": "mp4", "vcodec": "avc1",
            "acodec": "mp4a", "filesize": 1000, "filesize_approx": 2000, "tbr": 500}), Some(60)).unwrap();
        assert_eq!((f.filesize, f.filesize_approx), (Some(1000), false));
        // yt-dlp approx.
        let f = map_format(&json!({"format_id": "248", "ext": "webm", "vcodec": "vp9",
            "acodec": "none", "filesize_approx": 2000, "tbr": 500}), Some(60)).unwrap();
        assert_eq!((f.filesize, f.filesize_approx), (Some(2000), true));
        // tbr * duration * 125 (tbr is kbps = 1000 bits/s).
        let f = map_format(&json!({"format_id": "313", "ext": "webm", "vcodec": "vp9",
            "acodec": "none", "tbr": 1000.0}), Some(60)).unwrap();
        assert_eq!((f.filesize, f.filesize_approx), (Some(1000 * 60 * 125), true));
        // Nothing known.
        let f = map_format(&json!({"format_id": "x", "ext": "mp4", "vcodec": "avc1",
            "acodec": "none"}), None).unwrap();
        assert_eq!((f.filesize, f.filesize_approx), (None, false));
    }

    #[test]
    fn keeps_height_and_separate_bitrates() {
        let f = map_format(&json!({"format_id": "137", "ext": "mp4", "vcodec": "avc1",
            "acodec": "none", "height": 1080, "width": 1920, "fps": 30,
            "vbr": 4500.5, "abr": null, "dynamic_range": "HDR10",
            "protocol": "https"}), Some(60)).unwrap();
        assert_eq!(f.height, Some(1080));
        assert_eq!(f.width, Some(1920));
        assert_eq!(f.vbr, Some(4500.5));
        assert_eq!(f.abr, None);
        assert_eq!(f.dynamic_range.as_deref(), Some("HDR10"));
        assert!(f.is_video && !f.is_audio);
    }

    #[test]
    fn fragment_parallelism_default_and_override() {
        let empty: Vec<String> = vec![];
        assert_eq!(
            default_fragment_args(&empty, 4),
            vec!["--concurrent-fragments".to_string(), "4".to_string()]
        );
        assert_eq!(
            default_fragment_args(&empty, 8),
            vec!["--concurrent-fragments".to_string(), "8".to_string()]
        );
        for tuned in [
            vec!["-N", "8"],
            vec!["-N8"],
            vec!["--concurrent-fragments", "8"],
            vec!["--concurrent-fragments=8"],
        ] {
            let args: Vec<String> = tuned.iter().map(|s| s.to_string()).collect();
            assert!(default_fragment_args(&args, 4).is_empty(), "{tuned:?}");
        }
    }

    #[test]
    fn strips_selection_args_from_metadata_fetch() {
        let args: Vec<String> = ["--socket-timeout", "30", "-f", "bv[height<=720]",
            "-f22", "-I1", "--format=best",
            "--extractor-args", "youtube:player-client=default",
            "--match-filter", "duration>60", "--format-sort", "res",
            "--min-views", "1000", "--remux-video", "mkv"]
            .iter().map(|s| s.to_string()).collect();
        let got = strip_selection_args(&args);
        let want: Vec<String> = ["--socket-timeout", "30", "--extractor-args",
            "youtube:player-client=default", "--format-sort", "res", "--remux-video", "mkv"]
            .iter().map(|s| s.to_string()).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn parses_progress_approx_and_unknown_speed() {
        let prog_re = Regex::new(
            r"^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(?:~\s*)?(\S+)(?:\s+at\s+(.+?)(?:\s+ETA\s+(\S+))?)?$",
        )
        .unwrap();
        let (pct, total, speed, eta) = parse_progress_line(
            &prog_re,
            "[download]  42.3% of ~  123.45MiB at  4.50MiB/s ETA 00:12",
        )
        .unwrap();
        assert_eq!(pct, 42.3);
        assert_eq!(total.as_deref(), Some("123.45MiB"));
        assert_eq!(speed.as_deref(), Some("4.50MiB/s"));
        assert_eq!(eta.as_deref(), Some("00:12"));

        let (pct2, total2, speed2, eta2) = parse_progress_line(
            &prog_re,
            "[download]  10.0% of 50.00MiB at Unknown B/s ETA Unknown",
        )
        .unwrap();
        assert_eq!(pct2, 10.0);
        assert_eq!(total2.as_deref(), Some("50.00MiB"));
        assert_eq!(speed2, None);
        assert_eq!(eta2, None);
    }

    #[test]
    fn validates_urls() {
        for ok in [
            "https://www.youtube.com/watch?v=abc",
            "http://example.com:8443/v?x=1",
            "https://youtu.be/abc#t=3",
            "https://8.8.8.8/video",
        ] {
            assert!(validate_url(ok).is_ok(), "should accept: {ok}");
        }
        for bad in [
            "",
            "   ",
            "www.youtube.com/watch?v=abc",
            "file:///etc/passwd",
            "ftp://example.com/x",
            "-oProxyCommand=calc",
            "https://user:pass@example.com/",
            "http://127.0.0.1:8080/admin",
            "http://192.168.1.1/cgi-bin/x",
            "http://10.0.0.5/",
            "http://172.16.0.9/",
            "http://169.254.169.254/latest/meta-data/",
            "http://localhost:3000/",
            "http://nas.local/share",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://0.0.0.0/",
            "https://exa mple.com/",
        ] {
            assert!(validate_url(bad).is_err(), "should reject: {bad}");
        }
    }

    #[test]
    fn matches_quoted_and_unquoted_postprocess_destinations() {
        let merge_re = Regex::new(
            r#"^\[(?:Merger|ExtractAudio|VideoConvertor)\]\s+(?:Merging formats into\s+"([^"]+)"|Destination:\s+(.+))$"#,
        )
        .unwrap();
        let m1 = merge_re
            .captures(r#"[Merger] Merging formats into "D:/Videos/test.mp4""#)
            .unwrap();
        assert_eq!(m1.get(1).unwrap().as_str(), "D:/Videos/test.mp4");

        let m2 = merge_re
            .captures("[ExtractAudio] Destination: D:/Videos/test.mp3")
            .unwrap();
        assert_eq!(m2.get(2).unwrap().as_str(), "D:/Videos/test.mp3");
    }
}
