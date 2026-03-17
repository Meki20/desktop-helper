use arboard::Clipboard;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::module_host::ModuleRegistry;

const POLL_INTERVAL_MS: u64 = 500;
const MAX_HISTORY: usize = 50;
const CLIPBOARD_ROUTER_ID: &str = "clipboard-router";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardEntry {
    pub content: String,
    pub content_type: String,
    pub matched_patterns: Vec<String>,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardPattern {
    pub name: String,
    pub regex: String,
    pub event: String,
}

pub struct ClipboardState {
    history: Mutex<Vec<ClipboardEntry>>,
    patterns: Mutex<Vec<ClipboardPattern>>,
}

impl ClipboardState {
    pub fn new() -> Self {
        Self {
            history: Mutex::new(Vec::new()),
            patterns: Mutex::new(default_patterns()),
        }
    }

    pub fn register_pattern(&self, pattern: ClipboardPattern) {
        if let Ok(mut patterns) = self.patterns.lock() {
            patterns.push(pattern);
        }
    }

    /// Reset patterns to built-in defaults (used before re-loading modules on refresh).
    pub fn reset_patterns_to_default(&self) {
        if let Ok(mut patterns) = self.patterns.lock() {
            *patterns = default_patterns();
        }
    }
}

fn default_patterns() -> Vec<ClipboardPattern> {
    vec![
        ClipboardPattern {
            name: "Spotify URL".into(),
            regex: r"open\.spotify\.com".into(),
            event: "clipboard:spotify-link".into(),
        },
        ClipboardPattern {
            name: "YouTube URL".into(),
            regex: r"(youtube\.com/watch|youtu\.be/)".into(),
            event: "clipboard:youtube-link".into(),
        },
        ClipboardPattern {
            name: "URL".into(),
            regex: r"https?://[^\s]+".into(),
            event: "clipboard:url".into(),
        },
        ClipboardPattern {
            name: "IP Address".into(),
            regex: r"\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b".into(),
            event: "clipboard:ip-address".into(),
        },
        ClipboardPattern {
            name: "JSON".into(),
            regex: r"^\s*[\{\[]".into(),
            event: "clipboard:json".into(),
        },
        ClipboardPattern {
            name: "Email".into(),
            regex: r"[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}".into(),
            event: "clipboard:email".into(),
        },
    ]
}

pub fn start_watcher(handle: AppHandle) {
    std::thread::spawn(move || {
        let mut clipboard = match Clipboard::new() {
            Ok(c) => c,
            Err(e) => {
                log::error!("Failed to initialize clipboard: {}", e);
                return;
            }
        };

        let mut last_content = String::new();

        loop {
            std::thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));

            // Privacy + module dependency enforcement:
            // if clipboard-router is disabled, do not read/monitor the clipboard at all.
            let clipboard_router_enabled = handle
                .state::<ModuleRegistry>()
                .modules
                .lock()
                .ok()
                .and_then(|m| m.get(CLIPBOARD_ROUTER_ID).map(|modu| modu.enabled))
                .unwrap_or(false);
            if !clipboard_router_enabled {
                continue;
            }

            let text = match clipboard.get_text() {
                Ok(t) => t,
                Err(_) => continue,
            };

            if text == last_content || text.is_empty() {
                continue;
            }

            log::info!("[clipboard] content changed, len={}, preview={:?}", text.len(), text.chars().take(60).collect::<String>());
            last_content = text.clone();

            let state = handle.state::<ClipboardState>();
            let patterns = match state.patterns.lock() {
                Ok(p) => p.clone(),
                Err(_) => continue,
            };

            let mut matched: Vec<String> = Vec::new();
            let mut content_type = "text".to_string();

            for pattern in &patterns {
                if let Ok(re) = Regex::new(&pattern.regex) {
                    if re.is_match(&text) {
                        matched.push(pattern.event.clone());
                        content_type = pattern.name.clone();

                        let payload = serde_json::json!({
                            "content": text,
                            "pattern": pattern.name,
                            "event": pattern.event,
                        });
                        let _ = handle.emit(&pattern.event, payload.clone());
                        let _ = handle.emit("clipboard:change", payload);
                    }
                }
            }

            let entry = ClipboardEntry {
                content: text.chars().take(500).collect(),
                content_type,
                matched_patterns: matched,
                timestamp: chrono::Utc::now().to_rfc3339(),
            };

            if let Ok(mut history) = state.history.lock() {
                history.insert(0, entry);
                history.truncate(MAX_HISTORY);
            };

            // Deliver clipboard content to module processes with clipboard triggers.
            crate::module_process::broadcast_clipboard_to_modules(&handle, &text);
        }
    });
}

#[tauri::command]
pub async fn get_clipboard_history(
    state: tauri::State<'_, ClipboardState>,
) -> Result<Vec<ClipboardEntry>, String> {
    state
        .history
        .lock()
        .map(|h| h.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_clipboard() -> Result<String, String> {
    let mut clipboard = Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.get_text().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn write_clipboard(text: String) -> Result<(), String> {
    let mut clipboard = Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}
