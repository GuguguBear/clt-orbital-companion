//! Small native UI preference file (mini HUD visibility and behavior).
//!
//! Stored under `%LOCALAPPDATA%\CLT-ORBITAL\ui.json` (or the path supplied by
//! `CLT_UI_CONFIG`, used by tests). Unknown/invalid fields fall back to safe
//! defaults so a damaged file can never stop the companion from starting.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct UiPrefs {
    /// Show the native always-on-top mini telemetry HUD.
    pub mini_hud: bool,
    /// Mouse clicks pass through to the window below.
    pub mini_hud_click_through: bool,
    /// Keep the mini HUD above normal windows.
    pub mini_hud_always_on_top: bool,
    /// Hide the mini HUD while a foreground window covers the full monitor.
    pub mini_hud_hide_fullscreen: bool,
    /// Last dragged position, if the user moved the mini HUD.
    pub mini_hud_x: Option<i32>,
    pub mini_hud_y: Option<i32>,
}

impl Default for UiPrefs {
    fn default() -> Self {
        Self {
            mini_hud: false,
            mini_hud_click_through: true,
            mini_hud_always_on_top: true,
            mini_hud_hide_fullscreen: true,
            mini_hud_x: None,
            mini_hud_y: None,
        }
    }
}

pub fn default_path() -> PathBuf {
    if let Some(path) = std::env::var_os("CLT_UI_CONFIG") {
        if !path.is_empty() {
            return PathBuf::from(path);
        }
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join("AppData").join("Local")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("CLT-ORBITAL").join("ui.json")
}

pub fn load(path: &Path) -> UiPrefs {
    let Ok(text) = std::fs::read_to_string(path) else {
        return UiPrefs::default();
    };
    serde_json::from_str::<UiPrefs>(&text).unwrap_or_default()
}

pub fn save(path: &Path, prefs: &UiPrefs) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("create UI settings directory: {error}"))?;
    }
    let text = serde_json::to_string_pretty(prefs).map_err(|error| format!("serialize UI settings: {error}"))?;
    std::fs::write(path, format!("{text}\n")).map_err(|error| format!("write UI settings: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("clt-ui-prefs-test-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn defaults_are_safe_and_round_trip() {
        let root = root();
        let path = root.join("ui.json");
        assert_eq!(load(&path), UiPrefs::default());
        assert!(!load(&path).mini_hud);
        assert!(load(&path).mini_hud_click_through);
        let prefs = UiPrefs {
            mini_hud: true,
            mini_hud_click_through: false,
            mini_hud_always_on_top: false,
            mini_hud_hide_fullscreen: false,
            mini_hud_x: Some(123),
            mini_hud_y: Some(-45),
        };
        save(&path, &prefs).unwrap();
        assert_eq!(load(&path), prefs);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn corrupt_or_partial_files_fall_back_to_defaults() {
        let root = root();
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("ui.json");
        std::fs::write(&path, "{broken").unwrap();
        assert_eq!(load(&path), UiPrefs::default());
        std::fs::write(&path, r#"{"miniHud":true,"miniHudX":10}"#).unwrap();
        let loaded = load(&path);
        assert!(loaded.mini_hud);
        assert_eq!(loaded.mini_hud_x, Some(10));
        assert!(loaded.mini_hud_click_through);
        assert!(loaded.mini_hud_always_on_top);
        assert!(loaded.mini_hud_hide_fullscreen);
        let _ = std::fs::remove_dir_all(root);
    }
}
