//! Sidecar resolution + spawning.
//!
//! Lookup order for every engine binary (yt-dlp, ffmpeg, deno):
//!   1. per-user updated copy — `<app_data>/offtube/bin/<name>` (written by
//!      the engine updater, always preferred so updates take effect without
//!      touching the read-only install dir),
//!   2. bundled Tauri sidecar — `resource_dir/binaries/<tool>[-<triple>].exe`,
//!      plus the dev layout `src-tauri/binaries/...`,
//!   3. system PATH fallback — plain `yt-dlp` / `ffmpeg` / `deno`
//!      (lets `cargo tauri dev` work on a fresh clone before binaries exist).
//!
//! Spawning goes through `tokio::process` directly so the backend owns streaming stdout,
//! progress parsing and killing outright. The updater only ever writes to
//! (1), so Program Files stays untouched.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub const TOOL_YTDLP: &str = "yt-dlp";
pub const TOOL_FFMPEG: &str = "ffmpeg";
pub const TOOL_DENO: &str = "deno";

pub fn exe_name(tool: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{tool}.exe")
    } else {
        tool.to_string()
    }
}

/// Writable per-user bin dir: `<app_data>/offtube/bin`.
pub fn user_bin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir unavailable: {e}"))?;
    Ok(dir.join("offtube").join("bin"))
}

pub fn user_tool_path(app: &AppHandle, tool: &str) -> Result<PathBuf, String> {
    Ok(user_bin_dir(app)?.join(exe_name(tool)))
}

fn is_matching_bundled_binary(name: &str, tool: &str) -> bool {
    let lower = name.to_lowercase();
    if cfg!(target_os = "windows") && !lower.ends_with(".exe") {
        return false;
    }
    let exe = exe_name(tool).to_lowercase();
    lower == exe
        || lower.starts_with(&format!("{tool}-"))
        || lower.starts_with(&format!("{tool}_"))
}

/// Directory that holds the bundled (read-only) sidecars, if resolvable.
pub fn bundled_tool_path(app: &AppHandle, tool: &str) -> Option<PathBuf> {
    let exe = exe_name(tool);

    // Release layout: <resource_dir>/binaries/...
    if let Ok(resource_dir) = app.path().resource_dir() {
        let direct = resource_dir.join("binaries").join(&exe);
        if direct.is_file() {
            return Some(direct);
        }
        if let Ok(entries) = std::fs::read_dir(resource_dir.join("binaries")) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(name) = entry.file_name().to_str() {
                        if is_matching_bundled_binary(name, tool) {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }

    // Dev layout: src-tauri/binaries/<tool>[-<triple>].exe
    #[cfg(debug_assertions)]
    {
        let dev_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        if let Ok(entries) = std::fs::read_dir(&dev_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(name) = entry.file_name().to_str() {
                        if is_matching_bundled_binary(name, tool) {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
pub struct ResolvedTool {
    /// Absolute path, or bare tool name for PATH fallback.
    pub path: PathBuf,
    /// "updated" | "bundled" | "system"
    pub source: &'static str,
}

pub fn resolve_tool(app: &AppHandle, tool: &str) -> ResolvedTool {
    if let Ok(p) = user_tool_path(app, tool) {
        if p.is_file() {
            return ResolvedTool {
                path: p,
                source: "updated",
            };
        }
    }
    if let Some(p) = bundled_tool_path(app, tool) {
        ensure_executable(&p);
        return ResolvedTool {
            path: p,
            source: "bundled",
        };
    }
    ResolvedTool {
        path: PathBuf::from(exe_name(tool)),
        source: "system",
    }
}

#[cfg(unix)]
fn ensure_executable(p: &PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(p) {
        let mut perm = meta.permissions();
        if perm.mode() & 0o111 == 0 {
            perm.set_mode(0o755);
            let _ = std::fs::set_permissions(p, perm);
        }
    }
}

#[cfg(not(unix))]
fn ensure_executable(_p: &PathBuf) {}

/// PATH with user-bin + bundled dirs prepended, so yt-dlp finds the deno
/// sidecar (signature challenges) and ffmpeg sidecar (merging) on its own.
pub fn augmented_path(app: &AppHandle) -> String {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(d) = user_bin_dir(app) {
        dirs.push(d);
    }
    if let Ok(res) = app.path().resource_dir() {
        dirs.push(res.join("binaries"));
    }
    #[cfg(debug_assertions)]
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));

    let sep = if cfg!(target_os = "windows") {
        ";"
    } else {
        ":"
    };
    let extra = dirs
        .iter()
        .map(|d| d.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(sep);
    let current = std::env::var("PATH").unwrap_or_default();
    format!("{extra}{sep}{current}")
}

/// Kill a process tree by PID (without needing to hold a Child lock).
pub async fn kill_pid(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let mut cmd = base_command(&PathBuf::from("taskkill"));
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        if let Ok(status) = cmd.status().await {
            return status.success();
        }
    }
    #[cfg(unix)]
    {
        let status = tokio::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await;
        if status.map(|s| s.success()).unwrap_or(false) {
            return true;
        }
    }
    false
}

/// Kill a spawned tool with its whole process tree. On Windows a plain
/// Child::kill leaves ffmpeg orphans behind once a merge has started, so the
/// tree is torn down via taskkill and Child::kill is only the fallback.
/// Never errors — callers treat cancel as fire-and-forget.
pub async fn kill_child(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        if kill_pid(pid).await {
            return;
        }
    }
    let _ = child.kill().await;
}

fn base_command(program: &PathBuf) -> tokio::process::Command {
    let mut cmd = std::process::Command::new(program);
    // Don't flash a console window per spawn on Windows release builds.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    tokio::process::Command::from(cmd)
}

/// Spawn `tool` with piped stdio, PATH augmented for sidecar discovery.
pub fn spawn_tool(
    app: &AppHandle,
    tool: &str,
    args: &[String],
) -> Result<tokio::process::Child, String> {
    let resolved = resolve_tool(app, tool);
    let mut cmd = base_command(&resolved.path);
    cmd.args(args)
        .env("PATH", augmented_path(app))
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null())
        .kill_on_drop(false);
    cmd.spawn()
        .map_err(|e| format!("spawn {} ({}): {e}", tool, resolved.path.display()))
}

/// Run to completion and capture output.
pub async fn run_tool_capture(
    app: &AppHandle,
    tool: &str,
    args: &[String],
) -> Result<std::process::Output, String> {
    let resolved = resolve_tool(app, tool);
    let mut cmd = base_command(&resolved.path);
    cmd.args(args).env("PATH", augmented_path(app));
    let child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("spawn {} ({}): {e}", tool, resolved.path.display()))?;
    child
        .wait_with_output()
        .await
        .map_err(|e| format!("wait {tool}: {e}"))
}

/// Run `<tool> --version` (or `-version` for ffmpeg), returning trimmed first line on success.
pub async fn tool_version(app: &AppHandle, tool: &str) -> Option<String> {
    let flag = if tool == TOOL_FFMPEG { "-version" } else { "--version" };
    let out = run_tool_capture(app, tool, &[flag.to_string()]).await.ok()?;
    if !out.status.success() {
        return None;
    }
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let first = v.lines().next().unwrap_or("").trim().to_string();
    if first.is_empty() {
        None
    } else {
        Some(first)
    }
}

/// Full path to a usable ffmpeg binary, for yt-dlp `--ffmpeg-location`
/// (which accepts the path to the binary itself — important because the
/// bundled sidecar carries a target-triple suffix, not the plain
/// `ffmpeg.exe` name yt-dlp would look up in a directory).
/// `None` means "let yt-dlp resolve ffmpeg from PATH itself".
pub fn ffmpeg_location(app: &AppHandle) -> Option<String> {
    let r = resolve_tool(app, TOOL_FFMPEG);
    if r.source == "system" {
        return None;
    }
    Some(r.path.to_string_lossy().to_string())
}

/// Full path to the deno sidecar for `--js-runtimes deno:<path>`
/// (same triple-suffix reasoning as ffmpeg). `None` → yt-dlp uses PATH.
pub fn deno_sidecar_path(app: &AppHandle) -> Option<String> {
    let r = resolve_tool(app, TOOL_DENO);
    if r.source == "system" {
        return None;
    }
    Some(r.path.to_string_lossy().to_string())
}

/// Extra argv that wires sidecar ffmpeg/deno into any yt-dlp invocation.
/// Must precede the URL; safe to include for metadata fetches too.
pub fn engine_wiring_args(app: &AppHandle) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(loc) = ffmpeg_location(app) {
        out.push("--ffmpeg-location".to_string());
        out.push(loc);
    }
    if let Some(deno) = deno_sidecar_path(app) {
        out.push("--js-runtimes".to_string());
        out.push(format!("deno:{deno}"));
    }
    out
}

/// yt-dlp flags that must never reach the engine from the free-form
/// extra-args passthrough: they execute commands (`--exec*`,
/// `--use-postprocessor`), load code/config from arbitrary files
/// (`--config-location`, `--plugin-dirs`, `--batch-file`,
/// `--load-info-json`), redirect output outside the download folder
/// (`-o`/`--output`, `-P`/`--paths`), hand fetching to external programs
/// (`--downloader*`), or write sidecar files (`--write-*`,
/// `--print-to-file`, `--postprocessor-args`). Matched on the flag name
/// before any `=`, plus attached short forms (`-oFILE`).
const BLOCKED_EXTRA_ARGS: &[&str] = &[
    "--config-location",
    "--config-locations",
    "--output",
    "--paths",
    "--batch-file",
    "--load-info-json",
    "--downloader",
    "--downloader-args",
    "--external-downloader",
    "--external-downloader-args",
    "--plugin-dirs",
    "--use-postprocessor",
    "--postprocessor-args",
    "--print-to-file",
    "--cookies-from-browser",
];

fn blocked_extra_arg(token: &str) -> bool {
    // A bare `--` here would make yt-dlp treat the following extra tokens
    // as URLs instead of flags.
    if token == "--" {
        return true;
    }
    let name = token.split('=').next().unwrap_or(token);
    if name.starts_with("--exec") || name.starts_with("--write-") {
        return true;
    }
    if BLOCKED_EXTRA_ARGS.contains(&name) || matches!(name, "-o" | "-P" | "-a") {
        return true;
    }
    // Attached short forms: -oFILE, -PFILE, -aFILE (but not combined
    // boolean shorts like -x, -f22 — those start with other letters).
    !name.starts_with("--")
        && name.len() > 2
        && (name.starts_with("-o") || name.starts_with("-P") || name.starts_with("-a"))
}

/// Split free-form extra args (config-driven passthrough) on whitespace and
/// reject dangerous flags (see `BLOCKED_EXTRA_ARGS`). Quoting is
/// intentionally not supported — keep flags simple.
pub fn sanitize_extra_args(raw: &str) -> Result<Vec<String>, String> {
    let tokens: Vec<String> = raw.split_whitespace().map(|s| s.to_string()).collect();
    for t in &tokens {
        if blocked_extra_arg(t) {
            let name = if t == "--" {
                "--".to_string()
            } else {
                t.split('=').next().unwrap_or(t).to_string()
            };
            return Err(format!(
                "blocked yt-dlp flag in extra args: {name} — remove it in Preferences"
            ));
        }
    }
    Ok(tokens)
}

/// Quick PATH probe used for status reporting.
pub async fn on_path(program: &str) -> bool {
    let probe = if cfg!(target_os = "windows") {
        "where"
    } else {
        "which"
    };
    let mut cmd = base_command(&PathBuf::from(probe));
    cmd.arg(program)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.status().await.map(|s| s.success()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_allows_benign_flags() {
        let got = sanitize_extra_args("--socket-timeout 30 --retries 10 -N 4 --remux-video mkv")
            .unwrap();
        assert_eq!(got, vec!["--socket-timeout", "30", "--retries", "10", "-N", "4", "--remux-video", "mkv"]);
        assert!(sanitize_extra_args("").unwrap().is_empty());
    }

    #[test]
    fn sanitize_blocks_dangerous_flags() {
        for raw in [
            "--exec calc",
            "--exec=c calc",
            "--exec-before-download=c",
            "-o /tmp/x",
            "-o/tmp/x",
            "--output=/tmp/x",
            "-P /tmp",
            "--config-location /tmp/cfg",
            "--batch-file urls.txt",
            "--plugin-dirs /tmp/p",
            "--use-postprocessor ExecPP:when=after_move,cmd=calc",
            "--write-info-json",
            "--downloader aria2c",
            "--cookies-from-browser chrome",
            "--",
        ] {
            assert!(sanitize_extra_args(raw).is_err(), "should block: {raw}");
        }
    }
}
