//! Shared settings load/save (JSON in the app-data dir).
//!
//! Persisted shape:
//! ```json
//! {
//!   "download_dir": "D:/Videos/Offtube",
//!   "prefer_nightly": false,
//!   "extra_args": "",
//!   "last_engine_check": 1728000000
//! }
//! ```

use serde::{Deserialize, Deserializer, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "offtube-settings.json";

/// Serializes all read-modify-write cycles on `offtube-settings.json` so
/// concurrent background probes, engine checks, and UI saves cannot race.
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub download_dir: Option<String>,
    #[serde(default)]
    pub prefer_nightly: bool,
    #[serde(default)]
    pub extra_args: String,
    #[serde(default)]
    pub last_engine_check: Option<i64>,
    /// DASH/HLS fragments downloaded at once. None = Auto (speed-probed).
    #[serde(default)]
    pub concurrent_fragments: Option<u32>,
    /// Fetch metadata as soon as a link is pasted. None = true.
    #[serde(default)]
    pub autofetch: Option<bool>,
    /// Cached bandwidth probe (see net.rs): measured Mbps + unix time.
    #[serde(default)]
    pub last_speed_mbps: Option<f64>,
    #[serde(default)]
    pub last_speed_check: Option<i64>,
    /// UI theme mode: "auto" | "light" | "dark". None = "auto".
    #[serde(default)]
    pub theme: Option<String>,
    /// Auto theme rule: "smart" | "system" | "time". None = "smart".
    #[serde(default)]
    pub theme_auto_rule: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SettingsPatch {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub download_dir: Option<Option<String>>,
    #[serde(default)]
    pub prefer_nightly: Option<bool>,
    #[serde(default)]
    pub extra_args: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_engine_check: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub concurrent_fragments: Option<Option<u32>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub autofetch: Option<Option<bool>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_speed_mbps: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub last_speed_check: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub theme: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub theme_auto_rule: Option<Option<String>>,
}

pub fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir unavailable: {e}"))?;
    Ok(dir.join(SETTINGS_FILE))
}

fn load_settings_unlocked(app: &AppHandle) -> Settings {
    let path = match settings_path(app) {
        Ok(p) => p,
        Err(_) => return Settings::default(),
    };
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(_) => return Settings::default(),
    };
    match serde_json::from_slice(&bytes) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("offtube: corrupt settings file {}: {e}", path.display());
            Settings::default()
        }
    }
}

fn save_settings_unlocked(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir settings: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let bak = path.with_extension("json.bak");
    let data = serde_json::to_string_pretty(settings).map_err(|e| format!("encode: {e}"))?;
    std::fs::write(&tmp, data).map_err(|e| format!("write tmp: {e}"))?;

    if std::fs::rename(&tmp, &path).is_ok() {
        return Ok(());
    }

    // Fallback for platforms/filesystems where rename fails over an existing file:
    // keep a backup until the new file is in place so settings are never lost.
    let backed_up = if path.exists() {
        let _ = std::fs::remove_file(&bak);
        std::fs::rename(&path, &bak).is_ok()
    } else {
        false
    };
    match std::fs::rename(&tmp, &path) {
        Ok(()) => {
            if backed_up {
                let _ = std::fs::remove_file(&bak);
            }
            Ok(())
        }
        Err(e) => {
            if backed_up {
                let _ = std::fs::rename(&bak, &path);
            }
            let _ = std::fs::remove_file(&tmp);
            Err(format!("swap settings: {e}"))
        }
    }
}

pub fn load_settings(app: &AppHandle) -> Settings {
    let _guard = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_settings_unlocked(app)
}

/// Atomically load, mutate, and persist settings under `SETTINGS_LOCK`.
pub fn update_settings<F>(app: &AppHandle, mutate: F) -> Result<Settings, String>
where
    F: FnOnce(&mut Settings),
{
    let _guard = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = load_settings_unlocked(app);
    mutate(&mut s);
    save_settings_unlocked(app, &s)?;
    Ok(s)
}

pub fn effective_fragments_from(s: &Settings) -> u32 {
    if let Some(n) = s.concurrent_fragments {
        return n.clamp(1, 16);
    }
    if let Some(mbps) = s.last_speed_mbps {
        if mbps.is_finite() && mbps > 0.0 {
            return crate::net::fragments_for_mbps(mbps);
        }
    }
    4
}

/// Effective fragment parallelism: explicit user value clamped to 1..=16,
/// else the cached Auto probe, else 4.
pub fn effective_fragments(app: &AppHandle) -> u32 {
    effective_fragments_from(&load_settings(app))
}

/// Default download location: ~/Videos/Offtube, falling back to ~/Downloads/Offtube.
pub fn default_download_dir() -> String {
    let base = dirs::video_dir()
        .or_else(dirs::download_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("Offtube").to_string_lossy().to_string()
}

/// Resolve the effective download dir (setting override, else default),
/// creating it if missing.
pub fn effective_download_dir(app: &AppHandle) -> Result<String, String> {
    let settings = load_settings(app);
    let dir = settings
        .download_dir
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(default_download_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir download dir: {e}"))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_patch_distinguishes_absent_null_and_value() {
        let p_absent: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert_eq!(p_absent.concurrent_fragments, None);
        assert_eq!(p_absent.download_dir, None);
        assert_eq!(p_absent.theme, None);
        assert_eq!(p_absent.theme_auto_rule, None);

        let p_null: SettingsPatch = serde_json::from_str(
            r#"{"concurrent_fragments": null, "download_dir": null, "theme": null, "theme_auto_rule": null}"#,
        )
        .unwrap();
        assert_eq!(p_null.concurrent_fragments, Some(None));
        assert_eq!(p_null.download_dir, Some(None));
        assert_eq!(p_null.theme, Some(None));
        assert_eq!(p_null.theme_auto_rule, Some(None));

        let p_val: SettingsPatch = serde_json::from_str(
            r#"{"concurrent_fragments": 8, "download_dir": "D:/Vids", "theme": "auto", "theme_auto_rule": "smart"}"#,
        )
        .unwrap();
        assert_eq!(p_val.concurrent_fragments, Some(Some(8)));
        assert_eq!(p_val.download_dir, Some(Some("D:/Vids".to_string())));
        assert_eq!(p_val.theme, Some(Some("auto".to_string())));
        assert_eq!(p_val.theme_auto_rule, Some(Some("smart".to_string())));
    }
}
