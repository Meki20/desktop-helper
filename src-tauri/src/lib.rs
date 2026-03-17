mod clipboard;
mod config;
mod event_bus;
mod module_host;
mod module_process;

use tauri::{Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const MAIN_WIN_W: f64 = 520.0;
const MAIN_WIN_H: f64 = 310.0;
const MAIN_WIN_Y_SHIFT: f64 = 155.0;

// Holds the notification window readiness state and a queue for toasts
// that arrive before the webview has set up its event listener.
pub struct NotifState {
    ready: std::sync::Mutex<bool>,
    queue: std::sync::Mutex<Vec<String>>,
}

impl NotifState {
    pub fn new() -> Self {
        Self {
            ready: std::sync::Mutex::new(false),
            queue: std::sync::Mutex::new(Vec::new()),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(if std::env::var("DESKTOP_HELPER_DEBUG").is_ok() || cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(event_bus::EventBus::new())
        .manage(module_host::ModuleRegistry::new())
        .manage(module_process::ModuleProcessRegistry::new())
        .manage(clipboard::ClipboardState::new())
        .manage(config::ConfigState::new())
        .manage(NotifState::new())
        .setup(|app| {
            let handle = app.handle().clone();

            config::init(&handle)?;
            clipboard::start_watcher(handle.clone());
            module_host::load_modules(&handle)?;
            setup_global_hotkey(app)?;
            register_module_hotkeys(app)?;
            module_process::start_all_module_processes(&handle)?;
            create_notification_window(app)?;
            center_main_window(app)?;

            log::info!("Desktop Helper initialized");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            event_bus::emit_event,
            event_bus::get_recent_events,
            module_host::list_modules,
            module_host::is_module_enabled,
            module_process::module_llm_response,
            module_process::module_confirm_response,
            module_process::module_ui_action,
            module_host::get_module_settings,
            module_host::save_module_settings,
            module_host::run_module_action,
            module_host::set_module_enabled,
            module_host::delete_module,
            module_host::install_module_from_zip,
            module_host::list_commands,
            module_host::invoke_command,
            clipboard::get_clipboard_history,
            clipboard::read_clipboard,
            clipboard::write_clipboard,
            config::get_app_config,
            config::save_app_config,
            config::save_llm_config,
            toggle_window,
            show_notification,
            notif_ready,
            notif_hide,
            quit_app,
            refresh_modules,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn setup_global_hotkey(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    let handle = app.handle().clone();

    app.global_shortcut().on_shortcut(shortcut, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Some(window) = handle.get_webview_window("main") {
                let visible = window.is_visible().unwrap_or(false);
                if visible {
                    let _ = window.hide();
                } else {
                    let _ = window.show();
                    let _ = window.set_focus();
                    let _ = window.emit("popup-opened", ());
                }
            }
        }
    })?;

    log::info!("Global hotkey registered: Ctrl+Space");
    Ok(())
}

/// Place the main window in the center of the primary monitor's work area, nudged up by MAIN_WIN_Y_SHIFT.
fn center_main_window(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let Some(win) = app.get_webview_window("main") else {
        return Ok(());
    };
    let mon = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("no monitor")?;

    let sf = mon.scale_factor();
    let win_w_phys = MAIN_WIN_W * sf;
    let win_h_phys = MAIN_WIN_H * sf;
    let y_shift_phys = MAIN_WIN_Y_SHIFT * sf;

    let area = mon.work_area();
    let area_x = area.position.x as f64;
    let area_y = area.position.y as f64;
    let area_w = area.size.width as f64;
    let area_h = area.size.height as f64;

    let top_left_x = area_x + (area_w - win_w_phys) / 2.0;
    let top_left_y = area_y + (area_h - win_h_phys) / 2.0 - y_shift_phys;

    win.set_position(PhysicalPosition::new(top_left_x as i32, top_left_y as i32))?;
    log::debug!(
        "Main window centered: ({}, {}), work area {}x{}",
        top_left_x,
        top_left_y,
        area_w,
        area_h
    );
    Ok(())
}

fn register_module_hotkeys(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let registry = app.state::<module_host::ModuleRegistry>();
    let triggers = registry.get_hotkey_triggers();

    if triggers.is_empty() {
        log::info!("No module hotkeys to register");
        return Ok(());
    }

    for (hotkey_str, event_name) in &triggers {
        let shortcut = match parse_shortcut(hotkey_str) {
            Some(s) => s,
            None => {
                log::warn!("Failed to parse module hotkey '{}' for event '{}'", hotkey_str, event_name);
                continue;
            }
        };

        let handle = app.handle().clone();
        let evt = event_name.clone();
        let hk = hotkey_str.clone();

        match app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                // Only emit if the module that owns this event is still enabled
                let registry = app.state::<module_host::ModuleRegistry>();
                if !registry.is_event_from_enabled_module(&evt) {
                    log::info!("Module for event '{}' is disabled, not emitting", evt);
                    return;
                }
                let handle2 = handle.clone();
                let evt2 = evt.clone();
                let hk2 = hk.clone();

                // Spawn so we can sleep without blocking the hotkey thread.
                std::thread::spawn(move || {
                    // Save whatever was already in the clipboard so we can
                    // detect whether the Ctrl+C below actually changed it.
                    let old_clipboard = arboard::Clipboard::new()
                        .ok()
                        .and_then(|mut cb| cb.get_text().ok())
                        .unwrap_or_default();

                    // Programmatically release modifier keys (Shift, Alt) that
                    // are still physically held from the hotkey press. Without
                    // this, our simulated Ctrl+C becomes Ctrl+Shift+C which in
                    // VS Code/Cursor opens an external terminal instead of copying.
                    {
                        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
                        if let Ok(mut eg) = Enigo::new(&Settings::default()) {
                            let _ = eg.key(Key::Shift, Direction::Release);
                            let _ = eg.key(Key::Alt, Direction::Release);
                        } else {
                            log::warn!("simulate_copy: enigo init failed for modifier release");
                        }
                    }

                    // Short pause after releasing modifiers so the target app
                    // sees the clean key state before Ctrl+C arrives.
                    std::thread::sleep(std::time::Duration::from_millis(50));

                    // Simulate a clean Ctrl+C to copy the currently selected text.
                    {
                        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
                        match Enigo::new(&Settings::default()) {
                            Ok(mut eg) => {
                                let _ = eg.key(Key::Control, Direction::Press);
                                let _ = eg.key(Key::Unicode('c'), Direction::Click);
                                let _ = eg.key(Key::Control, Direction::Release);
                                log::debug!("simulate_copy: Ctrl+C sent");
                            }
                            Err(e) => log::warn!("simulate_copy: enigo init failed: {:?}", e),
                        }
                    }

                    // Give the target application time to update the clipboard.
                    std::thread::sleep(std::time::Duration::from_millis(200));

                    // Read the (potentially new) clipboard content.
                    // Fall back to the old content if nothing changed or if
                    // there was no selection (so the last copied item is used).
                    let clipboard_text = arboard::Clipboard::new()
                        .ok()
                        .and_then(|mut cb| cb.get_text().ok())
                        .unwrap_or_else(|| old_clipboard.clone());

                    log::debug!(
                        "Hotkey {}: clipboard before={:?} after={:?}",
                        hk2,
                        &old_clipboard.chars().take(40).collect::<String>(),
                        &clipboard_text.chars().take(40).collect::<String>()
                    );

                    // Route the event to the module's process stdin.
                    module_process::send_event_to_module(&handle2, &evt2, &clipboard_text);
                    log::info!("Module hotkey fired: {} -> {}", hk2, evt2);
                });
            }
        }) {
            Ok(_) => log::info!("Registered module hotkey: {} -> {}", hotkey_str, event_name),
            Err(e) => log::warn!("Failed to register hotkey '{}': {}", hotkey_str, e),
        }
    }

    Ok(())
}

fn parse_shortcut(s: &str) -> Option<Shortcut> {
    let parts: Vec<&str> = s.split('+').map(|p| p.trim()).collect();
    if parts.is_empty() {
        return None;
    }

    let mut modifiers = Modifiers::empty();
    for &part in &parts[..parts.len() - 1] {
        match part.to_lowercase().as_str() {
            "ctrl" | "control" => modifiers |= Modifiers::CONTROL,
            "shift" => modifiers |= Modifiers::SHIFT,
            "alt" => modifiers |= Modifiers::ALT,
            "super" | "meta" | "cmd" | "command" | "win" => modifiers |= Modifiers::SUPER,
            _ => {
                log::warn!("Unknown modifier '{}' in shortcut '{}'", part, s);
                return None;
            }
        }
    }

    let key = parts.last()?.to_uppercase();
    let code = match key.as_str() {
        "A" => Code::KeyA, "B" => Code::KeyB, "C" => Code::KeyC, "D" => Code::KeyD,
        "E" => Code::KeyE, "F" => Code::KeyF, "G" => Code::KeyG, "H" => Code::KeyH,
        "I" => Code::KeyI, "J" => Code::KeyJ, "K" => Code::KeyK, "L" => Code::KeyL,
        "M" => Code::KeyM, "N" => Code::KeyN, "O" => Code::KeyO, "P" => Code::KeyP,
        "Q" => Code::KeyQ, "R" => Code::KeyR, "S" => Code::KeyS, "T" => Code::KeyT,
        "U" => Code::KeyU, "V" => Code::KeyV, "W" => Code::KeyW, "X" => Code::KeyX,
        "Y" => Code::KeyY, "Z" => Code::KeyZ,
        "0" => Code::Digit0, "1" => Code::Digit1, "2" => Code::Digit2,
        "3" => Code::Digit3, "4" => Code::Digit4, "5" => Code::Digit5,
        "6" => Code::Digit6, "7" => Code::Digit7, "8" => Code::Digit8,
        "9" => Code::Digit9,
        "SPACE" => Code::Space,
        "ENTER" | "RETURN" => Code::Enter,
        "TAB" => Code::Tab,
        "ESCAPE" | "ESC" => Code::Escape,
        "BACKSPACE" => Code::Backspace,
        "DELETE" | "DEL" => Code::Delete,
        "INSERT" | "INS" => Code::Insert,
        "HOME" => Code::Home,
        "END" => Code::End,
        "PAGEUP" => Code::PageUp,
        "PAGEDOWN" => Code::PageDown,
        "UP" | "ARROWUP" => Code::ArrowUp,
        "DOWN" | "ARROWDOWN" => Code::ArrowDown,
        "LEFT" | "ARROWLEFT" => Code::ArrowLeft,
        "RIGHT" | "ARROWRIGHT" => Code::ArrowRight,
        "F1" => Code::F1, "F2" => Code::F2, "F3" => Code::F3, "F4" => Code::F4,
        "F5" => Code::F5, "F6" => Code::F6, "F7" => Code::F7, "F8" => Code::F8,
        "F9" => Code::F9, "F10" => Code::F10, "F11" => Code::F11, "F12" => Code::F12,
        _ => {
            log::warn!("Unknown key '{}' in shortcut '{}'", key, s);
            return None;
        }
    };

    let mods = if modifiers.is_empty() { None } else { Some(modifiers) };
    Some(Shortcut::new(mods, code))
}

fn create_notification_window(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let registry = app.state::<module_host::ModuleRegistry>();
    let position: String = registry
        .get_setting("notifications", "position")
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| "bottom-right".into());
    let width: f64 = registry
        .get_setting("notifications", "width")
        .and_then(|v| v.as_f64())
        .unwrap_or(350.0);

    let height = 500.0f64;
    let margin = 16.0f64;

    let (x, y) = if let Ok(Some(monitor)) = app.primary_monitor() {
        let screen = monitor.size();
        let scale = monitor.scale_factor();
        let sw = screen.width as f64 / scale;
        let sh = screen.height as f64 / scale;
        match position.as_str() {
            "bottom-left" => (margin, sh - height - margin),
            "top-right"   => (sw - width - margin, margin),
            "top-left"    => (margin, margin),
            _             => (sw - width - margin, sh - height - margin),
        }
    } else {
        (1200.0, 500.0)
    };

    WebviewWindowBuilder::new(
        app,
        "notifications",
        WebviewUrl::App("index.html?window=notifications".into()),
    )
    .title("Notifications")
    .inner_size(width, height)
    .position(x, y)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .transparent(true)
    .resizable(false)
    .focused(false)
    .build()?;

    log::info!("Notification window created at ({}, {}), size={}x{}, position={}", x, y, width, height, position);
    Ok(())
}

// Called by show_notification from the main window.
// If the notification webview is ready, emits immediately.
// Otherwise, queues the toast — notif_ready will flush it.
#[tauri::command]
async fn show_notification(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotifState>,
    toast: String,
) -> Result<(), String> {
    let is_ready = *state.ready.lock().unwrap();

    if let Some(win) = app.get_webview_window("notifications") {
        log::debug!("[notif] show_notification ready={} toast={}", is_ready, &toast);
        win.show().map_err(|e| e.to_string())?;
        if is_ready {
            win.emit("notify:show", &toast).map_err(|e| e.to_string())?;
            log::debug!("[notif] emitted notify:show");
        } else {
            state.queue.lock().unwrap().push(toast);
            log::debug!("[notif] queued (webview not ready yet)");
        }
    } else {
        log::warn!("[notif] notifications window not found");
    }
    Ok(())
}

// Called by NotificationWindow once its event listener is live.
// Marks the window as ready and flushes any queued toasts.
#[tauri::command]
async fn notif_ready(
    app: tauri::AppHandle,
    state: tauri::State<'_, NotifState>,
) -> Result<(), String> {
    {
        let mut ready = state.ready.lock().unwrap();
        *ready = true;
    }

    let queued: Vec<String> = {
        let mut queue = state.queue.lock().unwrap();
        queue.drain(..).collect()
    };

    log::debug!("[notif] notif_ready called, flushing {} queued", queued.len());
    if !queued.is_empty() {
        if let Some(win) = app.get_webview_window("notifications") {
            for toast in queued {
                log::debug!("[notif] flushing queued toast: {}", &toast);
                let _ = win.emit("notify:show", &toast);
            }
        }
    }
    Ok(())
}

// Called by the notification webview when all toasts are dismissed.
#[tauri::command]
async fn notif_hide(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("notifications") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn toggle_window(window: tauri::WebviewWindow) -> Result<(), String> {
    let visible = window.is_visible().map_err(|e| e.to_string())?;
    if visible {
        window.hide().map_err(|e| e.to_string())?;
    } else {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
async fn refresh_modules(app: tauri::AppHandle) -> Result<(), String> {
    // Stop all running module processes before wiping the registry.
    module_process::stop_all_module_processes(&app);

    let registry = app.state::<module_host::ModuleRegistry>();
    let clipboard_state = app.state::<clipboard::ClipboardState>();
    registry.clear_modules();
    clipboard_state.reset_patterns_to_default();
    module_host::load_modules(&app).map_err(|e| e.to_string())?;

    // Re-spawn processes for the freshly loaded modules.
    module_process::start_all_module_processes(&app)
        .map_err(|e| e.to_string())?;

    log::info!("Modules refreshed");
    Ok(())
}
