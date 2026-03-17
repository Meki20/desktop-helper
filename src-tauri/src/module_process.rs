use std::collections::HashMap;
use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::module_host::ModuleRegistry;

// ── Per-module process ────────────────────────────────────────────────────────

pub struct ModuleProcess {
    /// Wrapped in Option so we can close stdin explicitly (signals EOF to node).
    pub stdin: Mutex<Option<ChildStdin>>,
    pub child: Mutex<Child>,
}

// ── Registry ──────────────────────────────────────────────────────────────────

pub struct ModuleProcessRegistry {
    /// Live processes keyed by module_id.
    pub processes: Mutex<HashMap<String, ModuleProcess>>,
    /// Pending LLM requests: request_id → module_id.
    pub pending_llm: Mutex<HashMap<String, String>>,
    /// Pending confirm dialogs: request_id → module_id.
    pub pending_confirm: Mutex<HashMap<String, String>>,
}

impl ModuleProcessRegistry {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            pending_llm: Mutex::new(HashMap::new()),
            pending_confirm: Mutex::new(HashMap::new()),
        }
    }
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

/// Spawn processes for every enabled module that has an `index.js`.
pub fn start_all_module_processes(handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let to_start: Vec<(String, std::path::PathBuf)> = {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = module_registry
            .modules
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        modules
            .values()
            .filter(|m| {
                m.enabled
                    && (m.path.join("index.py").exists() || m.path.join("index.js").exists())
            })
            .map(|m| (m.manifest.id.clone(), m.path.clone()))
            .collect()
    };

    for (module_id, path) in to_start {
        if let Err(e) = start_module_process(handle, &module_id, &path) {
            log::warn!("Failed to start module '{}': {}", module_id, e);
        }
    }
    Ok(())
}

/// Spawn a single module process (no-op if already running).
/// Supports Python (index.py) or Node (index.js); Python is preferred when both exist.
pub fn start_module_process(
    handle: &AppHandle,
    module_id: &str,
    path: &std::path::Path,
) -> Result<(), String> {
    let index_py = path.join("index.py");
    let index_js = path.join("index.js");
    let (exe, entry): (String, std::path::PathBuf) = if index_py.exists() {
        ("python".into(), index_py)
    } else if index_js.exists() {
        ("node".into(), index_js)
    } else {
        return Ok(());
    };
    // On Windows, "python" might not be in PATH; try "py" (launcher) as fallback for Python modules.
    let python_alt = if exe == "python" && cfg!(target_os = "windows") {
        Some("py")
    } else {
        None
    };

    // Don't double-spawn.
    {
        let process_registry = handle.state::<ModuleProcessRegistry>();
        let procs = process_registry
            .processes
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        if procs.contains_key(module_id) {
            return Ok(());
        }
    }

    // Snapshot settings to send on startup.
    let settings: Value = {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = module_registry
            .modules
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        match modules.get(module_id) {
            Some(m) if !m.settings_values.is_empty() => {
                serde_json::to_value(&m.settings_values).unwrap_or(Value::Null)
            }
            _ => Value::Null,
        }
    };

    let mut child = match Command::new(&exe)
        .arg(&entry)
        .current_dir(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) if python_alt.is_some() => {
            let alt = python_alt.unwrap();
            Command::new(alt)
                .args(["-3", entry.to_str().unwrap_or("index.py")])
                .current_dir(path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e2| format!("spawn python for '{}': {} (tried '{}' and '{})", module_id, e2, exe, alt))?
        }
        Err(e) => return Err(format!("spawn {} for '{}': {}", exe, module_id, e)),
    };

    let stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
    let stderr = child.stderr.take();

    // Stderr reader: log module debug output so it appears in app logs.
    if let Some(stderr) = stderr {
        let mid = module_id.to_string();
        std::thread::spawn(move || {
            use std::io::{BufRead, BufReader};
            for line in BufReader::new(stderr).lines() {
                if let Ok(l) = line {
                    log::info!("[module {}] {}", mid, l);
                }
            }
        });
    }

    // Reader thread: forward stdout lines to the engine.
    let mid = module_id.to_string();
    let h = handle.clone();
    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader};
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(l) if !l.trim().is_empty() => handle_module_stdout(&h, &mid, &l),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        log::info!("Module '{}' stdout closed", mid);
    });

    {
        let process_registry = handle.state::<ModuleProcessRegistry>();
        let mut procs = process_registry
            .processes
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        procs.insert(
            module_id.to_string(),
            ModuleProcess {
                stdin: Mutex::new(Some(stdin)),
                child: Mutex::new(child),
            },
        );
    }

    // Send initial settings to the module.
    if !settings.is_null() {
        send_to_module(handle, module_id, &serde_json::json!({
            "type": "configure",
            "payload": settings,
        }));
    }

    log::info!("Started module process: {}", module_id);
    Ok(())
}

/// Stop a single module process.
pub fn stop_module_process(handle: &AppHandle, module_id: &str) {
    let process_registry = handle.state::<ModuleProcessRegistry>();
    let removed = process_registry
        .processes
        .lock()
        .ok()
        .and_then(|mut p| p.remove(module_id));

    if let Some(proc) = removed {
        if let Ok(mut guard) = proc.stdin.lock() {
            *guard = None;
        }
        if let Ok(mut child) = proc.child.lock() {
            let _ = child.kill();
        }
        log::info!("Stopped module process: {}", module_id);
    };
}

/// Stop all running module processes.
pub fn stop_all_module_processes(handle: &AppHandle) {
    let process_registry = handle.state::<ModuleProcessRegistry>();
    let all: Vec<(String, ModuleProcess)> = process_registry
        .processes
        .lock()
        .ok()
        .map(|mut p| p.drain().collect())
        .unwrap_or_default();

    for (id, proc) in all {
        if let Ok(mut guard) = proc.stdin.lock() {
            *guard = None;
        }
        if let Ok(mut child) = proc.child.lock() {
            let _ = child.kill();
        }
        log::info!("Stopped module process: {}", id);
    }
}

// ── Messaging ─────────────────────────────────────────────────────────────────

/// Write a JSON line to a specific module's stdin.
pub fn send_to_module(handle: &AppHandle, module_id: &str, msg: &Value) {
    // Global enforcement: never deliver anything to disabled modules.
    // Disabled modules must be fully inert (no inbound events/config/clipboard/LLM responses).
    let enabled = handle
        .state::<ModuleRegistry>()
        .modules
        .lock()
        .ok()
        .and_then(|m| m.get(module_id).map(|modu| modu.enabled))
        .unwrap_or(false);
    if !enabled {
        log::debug!("[module {}] drop inbound message (module disabled)", module_id);
        return;
    }

    let process_registry = handle.state::<ModuleProcessRegistry>();
    let procs = match process_registry.processes.lock() {
        Ok(p) => p,
        Err(_) => return,
    };
    match procs.get(module_id) {
        Some(proc) => {
            if let Ok(mut guard) = proc.stdin.lock() {
                if let Some(stdin) = guard.as_mut() {
                    let line = serde_json::to_string(msg).unwrap_or_default();
                    if let Err(e) = stdin.write_all(line.as_bytes()) {
                        log::warn!("[module {}] stdin write error: {}", module_id, e);
                    } else {
                        let _ = stdin.write_all(b"\n");
                        let _ = stdin.flush();
                    }
                } else {
                    log::warn!("[module {}] stdin is None (process exiting?)", module_id);
                }
            }
        }
        None => {
            log::warn!("[clipboard] no process for module '{}', clipboard not delivered", module_id);
        }
    }
}

/// Find the enabled module that owns the given event and deliver it via stdin.
pub fn send_event_to_module(handle: &AppHandle, event_name: &str, clipboard: &str) {
    let owner: Option<String> = {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = match module_registry.modules.lock() {
            Ok(m) => m,
            Err(_) => return,
        };
        modules
            .values()
            .find(|m| {
                m.enabled && m.manifest.triggers.iter().any(|t| t.event == event_name)
            })
            .map(|m| m.manifest.id.clone())
    };

    if let Some(module_id) = owner {
        send_to_module(
            handle,
            &module_id,
            &serde_json::json!({
                "type": event_name,
                "payload": { "clipboard": clipboard },
            }),
        );
    } else {
        log::debug!("No enabled module owns event '{}', dropping", event_name);
    }
}

/// Deliver a clipboard:update message to every enabled module with a clipboard trigger.
pub fn broadcast_clipboard_to_modules(handle: &AppHandle, text: &str) {
    let module_ids: Vec<String> = {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = match module_registry.modules.lock() {
            Ok(m) => m,
            Err(_) => return,
        };
        modules
            .values()
            .filter(|m| {
                m.enabled
                    && m.manifest
                        .triggers
                        .iter()
                        .any(|t| t.trigger_type == "clipboard")
            })
            .map(|m| m.manifest.id.clone())
            .collect()
    };

    log::info!("[clipboard] broadcast to {} module(s) with clipboard trigger: {:?}", module_ids.len(), module_ids);

    let msg = serde_json::json!({
        "type": "clipboard:update",
        "payload": { "content": text },
    });

    for module_id in module_ids {
        send_to_module(handle, &module_id, &msg);
    }
}

/// Send updated settings to a running module (called after the user saves settings).
pub fn send_settings_to_module(handle: &AppHandle, module_id: &str) {
    let settings: Value = {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = match module_registry.modules.lock() {
            Ok(m) => m,
            Err(_) => return,
        };
        match modules.get(module_id) {
            Some(m) => serde_json::to_value(&m.settings_values).unwrap_or(Value::Null),
            None => return,
        }
    };

    if !settings.is_null() {
        send_to_module(
            handle,
            module_id,
            &serde_json::json!({
                "type": "configure",
                "payload": settings,
            }),
        );
    }
}

// ── Stdout handler ────────────────────────────────────────────────────────────

fn handle_module_stdout(handle: &AppHandle, module_id: &str, line: &str) {
    let msg: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            log::warn!(
                "Module '{}' non-JSON stdout: {} ({})",
                module_id,
                &line[..line.len().min(120)],
                e
            );
            return;
        }
    };

    let msg_type = match msg.get("type").and_then(|v| v.as_str()) {
        Some(t) => t.to_string(),
        None => return,
    };

    log::debug!("Module '{}' → engine: {}", module_id, msg_type);

    match msg_type.as_str() {
        // ── LLM relay ────────────────────────────────────────────────────────
        "llm-request" => {
            let request_id = Uuid::new_v4().to_string();
            {
                let process_registry = handle.state::<ModuleProcessRegistry>();
                if let Ok(mut pending) = process_registry.pending_llm.lock() {
                    pending.insert(request_id.clone(), module_id.to_string());
                };
            }
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            let _ = handle.emit(
                "module:llm-request",
                serde_json::json!({
                    "moduleId": module_id,
                    "requestId": request_id,
                    "data": data,
                }),
            );
        }

        // ── Confirm dialog (Yes/No) ───────────────────────────────────────────
        "confirm-request" => {
            let request_id = Uuid::new_v4().to_string();
            {
                let process_registry = handle.state::<ModuleProcessRegistry>();
                if let Ok(mut pending) = process_registry.pending_confirm.lock() {
                    pending.insert(request_id.clone(), module_id.to_string());
                };
            }
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            if let Some(win) = handle.get_webview_window("notifications") {
                let _ = win.show();
            }
            let _ = handle.emit(
                "module:confirm-request",
                serde_json::json!({
                    "moduleId": module_id,
                    "requestId": request_id,
                    "title": data.get("title").and_then(|v| v.as_str()).unwrap_or("Confirm"),
                    "message": data.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                }),
            );
        }

        // ── Notification ──────────────────────────────────────────────────────
        "notify" => {
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            emit_notification(handle, module_id, &data);
        }

        // ── Rich notification (custom UI blocks + buttons) ───────────────────
        // Expected shape from module:
        // { type: "notify-rich", data: { id?, title, type?, message?, sticky?, blocks?, actions? } }
        "notify-rich" => {
            let data = msg.get("data").cloned().unwrap_or(Value::Null);
            emit_rich_notification(handle, module_id, &data);
        }

        // ── Clipboard write ───────────────────────────────────────────────────
        "clipboard:write" => {
            if let Some(text) = msg
                .get("data")
                .and_then(|d| d.get("text"))
                .and_then(|v| v.as_str())
            {
                if let Ok(mut cb) = arboard::Clipboard::new() {
                    let _ = cb.set_text(text.to_string());
                }
            }
        }

        // ── Dynamic hotkey registration ───────────────────────────────────────
        // Hotkeys are registered from the manifest at startup.
        // We acknowledge but don't re-register to avoid duplicates.
        "hotkey:register" | "hotkey:registered" => {
            log::debug!(
                "Module '{}' requested hotkey (handled via manifest): {:?}",
                module_id,
                msg.get("payload")
            );
        }

        // ── Generic event forward ─────────────────────────────────────────────
        "emit" => {
            if let Some(event) = msg.get("event").and_then(|v| v.as_str()) {
                let data = msg.get("data").cloned().unwrap_or(Value::Null);
                let _ = handle.emit(event, data);
            }
        }

        // ── Anything else ─────────────────────────────────────────────────────
        _ => {
            let _ = handle.emit(
                &format!("module:{}:{}", module_id, msg_type),
                serde_json::json!({ "type": msg_type, "payload": msg }),
            );
        }
    }
}

fn emit_notification(handle: &AppHandle, module_id: &str, data: &Value) {
    fn is_blank(s: &str) -> bool {
        s.trim().is_empty()
    }

    let toast_type = data
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("info");
    let title = data.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let message_opt = data.get("message").and_then(|v| v.as_str());

    // Drop empty/no-result notifications coming from modules.
    // - Always drop if both title and message are blank.
    // - For "result-style" toasts (success/error), require a non-blank message to avoid
    //   misleading "Translated to X" type titles with no payload.
    let message_blank = message_opt.map(is_blank).unwrap_or(true);
    if is_blank(title) && message_blank {
        log::debug!("[module {}] drop notify (empty title/message)", module_id);
        return;
    }
    if (toast_type == "success" || toast_type == "error") && message_blank {
        log::debug!(
            "[module {}] drop notify (type={} but empty message)",
            module_id,
            toast_type
        );
        return;
    }

    let toast_id = format!(
        "mod-{}-{}",
        module_id,
        chrono::Utc::now().timestamp_millis()
    );
    let toast = serde_json::json!({
        "id": toast_id,
        "type": toast_type,
        "title": title,
        "message": message_opt,
        "duration": 0,
    });

    let toast_str = serde_json::to_string(&toast).unwrap_or_default();
    let notif_state = handle.state::<crate::NotifState>();
    let is_ready = *notif_state.ready.lock().unwrap();

    if let Some(win) = handle.get_webview_window("notifications") {
        let _ = win.show();
        if is_ready {
            let _ = win.emit("notify:show", &toast_str);
        } else {
            notif_state.queue.lock().unwrap().push(toast_str);
        }
    };
}

fn emit_rich_notification(handle: &AppHandle, module_id: &str, data: &Value) {
    fn is_blank(s: &str) -> bool {
        s.trim().is_empty()
    }

    fn rich_blocks_have_content(blocks: &Value) -> bool {
        match blocks {
            Value::Null => false,
            Value::Array(arr) => arr.iter().any(|b| {
                // Common shapes supported by NotificationWindow renderer:
                // - { kind: "text", text: "..." }
                // - { kind: "list", items: [...] }
                // - { kind: "table", ... rows: [...] }
                // - { kind: "rows", rows: [ { left: "...", right: "...", actions?: [...] } ] }
                let kind = b.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                match kind {
                    "text" => b
                        .get("text")
                        .and_then(|v| v.as_str())
                        .map(|s| !is_blank(s))
                        .unwrap_or(false),
                    "list" => b
                        .get("items")
                        .and_then(|v| v.as_array())
                        .map(|items| !items.is_empty())
                        .unwrap_or(false),
                    "table" => b
                        .get("rows")
                        .and_then(|v| v.as_array())
                        .map(|rows| !rows.is_empty())
                        .unwrap_or(false),
                    "rows" => b
                        .get("rows")
                        .and_then(|v| v.as_array())
                        .map(|rows| {
                            rows.iter().any(|r| {
                                let l = r.get("left").and_then(|v| v.as_str()).unwrap_or("");
                                let rgt = r.get("right").and_then(|v| v.as_str()).unwrap_or("");
                                !is_blank(l) || !is_blank(rgt)
                            })
                        })
                        .unwrap_or(false),
                    _ => {
                        // If we don't recognize the shape, be conservative and treat it as content
                        // only if it has some non-empty string fields.
                        b.as_object().map(|obj| {
                            obj.values().any(|v| v.as_str().map(|s| !is_blank(s)).unwrap_or(false))
                        }).unwrap_or(false)
                    }
                }
            }),
            _ => true,
        }
    }

    let title = data.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let message_opt = data.get("message").and_then(|v| v.as_str());
    let blocks = data.get("blocks").cloned().unwrap_or(Value::Null);
    let message_blank = message_opt.map(is_blank).unwrap_or(true);

    // Drop rich notifications that contain no meaningful content.
    if is_blank(title) && message_blank && !rich_blocks_have_content(&blocks) {
        log::debug!("[module {}] drop notify-rich (empty)", module_id);
        return;
    }

    // Use caller-provided id if present; otherwise generate one.
    let id = data
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            format!(
                "mod-{}-{}",
                module_id,
                chrono::Utc::now().timestamp_millis()
            )
        });

    let toast = serde_json::json!({
        "id": id,
        "kind": "rich",
        "moduleId": module_id,
        "type": data.get("type").and_then(|v| v.as_str()).unwrap_or("info"),
        "title": title,
        "message": message_opt,
        "duration": data.get("duration").and_then(|v| v.as_i64()).unwrap_or(0),
        "sticky": data.get("sticky").and_then(|v| v.as_bool()).unwrap_or(true),
        "blocks": blocks,
        "actions": data.get("actions").cloned().unwrap_or(Value::Null),
    });

    let toast_str = serde_json::to_string(&toast).unwrap_or_default();
    let notif_state = handle.state::<crate::NotifState>();
    let is_ready = *notif_state.ready.lock().unwrap();

    if let Some(win) = handle.get_webview_window("notifications") {
        let _ = win.show();
        if is_ready {
            let _ = win.emit("notify:show", &toast_str);
        } else {
            notif_state.queue.lock().unwrap().push(toast_str);
        }
    };
}

// ── LLM response command ──────────────────────────────────────────────────────

/// Called by the frontend after it completes an LLM request on behalf of a module.
#[tauri::command]
pub async fn module_llm_response(
    handle: AppHandle,
    request_id: String,
    text: String,
    error: Option<String>,
) -> Result<(), String> {
    let module_id: Option<String> = {
        let process_registry = handle.state::<ModuleProcessRegistry>();
        let mut pending = process_registry
            .pending_llm
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        pending.remove(&request_id)
    };

    if let Some(module_id) = module_id {
        // If module was disabled after requesting, do not deliver the response.
        let enabled = handle
            .state::<ModuleRegistry>()
            .modules
            .lock()
            .ok()
            .and_then(|m| m.get(&module_id).map(|modu| modu.enabled))
            .unwrap_or(false);
        if !enabled {
            log::info!(
                "module_llm_response: dropping response for disabled module '{}'",
                module_id
            );
            return Ok(());
        }
        send_to_module(
            &handle,
            &module_id,
            &serde_json::json!({
                "type": "llm-response",
                "payload": {
                    "requestId": request_id,
                    "text": text,
                    "error": error,
                },
            }),
        );
    } else {
        log::warn!("module_llm_response: unknown requestId '{}'", request_id);
    }

    Ok(())
}

// ── Confirm response command ──────────────────────────────────────────────────

/// Called by the frontend after the user responds to a module's confirm-request.
#[tauri::command]
pub async fn module_confirm_response(
    handle: AppHandle,
    request_id: String,
    confirmed: bool,
) -> Result<(), String> {
    let module_id: Option<String> = {
        let process_registry = handle.state::<ModuleProcessRegistry>();
        let mut pending = process_registry
            .pending_confirm
            .lock()
            .map_err(|e: std::sync::PoisonError<_>| e.to_string())?;
        pending.remove(&request_id)
    };

    if let Some(module_id) = module_id {
        // If module was disabled after requesting, do not deliver the response.
        let enabled = handle
            .state::<ModuleRegistry>()
            .modules
            .lock()
            .ok()
            .and_then(|m| m.get(&module_id).map(|modu| modu.enabled))
            .unwrap_or(false);
        if !enabled {
            log::info!(
                "module_confirm_response: dropping response for disabled module '{}'",
                module_id
            );
            return Ok(());
        }
        send_to_module(
            &handle,
            &module_id,
            &serde_json::json!({
                "type": "confirm-response",
                "payload": { "requestId": request_id, "confirmed": confirmed },
            }),
        );
    } else {
        log::warn!("module_confirm_response: unknown requestId '{}'", request_id);
    }

    Ok(())
}

// ── Rich notification actions ────────────────────────────────────────────────

/// Called by the frontend notification window when a rich notification button is clicked.
#[tauri::command]
pub async fn module_ui_action(
    handle: AppHandle,
    module_id: String,
    toast_id: String,
    action_id: String,
    payload: Option<Value>,
) -> Result<(), String> {
    // Enforce enabled state.
    {
        let module_registry = handle.state::<ModuleRegistry>();
        let modules = module_registry.modules.lock().map_err(|e| e.to_string())?;
        let modu = modules
            .get(&module_id)
            .ok_or_else(|| format!("Module not found: {}", module_id))?;
        if !modu.enabled {
            return Err(format!("Module '{}' is disabled", module_id));
        }
    }

    send_to_module(
        &handle,
        &module_id,
        &serde_json::json!({
            "type": "ui-action",
            "payload": {
                "toastId": toast_id,
                "actionId": action_id,
                "payload": payload.unwrap_or(Value::Null),
            }
        }),
    );

    Ok(())
}
