use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::clipboard::{ClipboardPattern, ClipboardState};
use crate::module_process::send_to_module;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub homepage: String,
    #[serde(default)]
    pub triggers: Vec<TriggerDef>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub settings: HashMap<String, SettingDef>,
    #[serde(default)]
    pub commands: Vec<CommandDef>,
    #[serde(default)]
    pub widget: Option<WidgetDef>,
    #[serde(default = "default_trust_tier")]
    #[serde(rename = "trustTier")]
    pub trust_tier: String,
}

fn default_trust_tier() -> String {
    "local".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TriggerDef {
    #[serde(rename = "type")]
    pub trigger_type: String,
    #[serde(default)]
    pub pattern: String,
    #[serde(default)]
    #[serde(rename = "contentType")]
    pub content_type: String,
    #[serde(default)]
    pub event: String,
    #[serde(default)]
    pub hotkey: String,
    #[serde(default)]
    pub cron: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingDef {
    #[serde(rename = "type")]
    pub setting_type: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: Option<serde_json::Value>,
    #[serde(default)]
    pub options: Option<Vec<SettingOption>>,
    #[serde(default)]
    #[serde(rename = "keychainKey")]
    pub keychain_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingOption {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(rename = "defaultAlias")]
    pub default_alias: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WidgetDef {
    #[serde(default = "default_widget_size")]
    pub size: String,
    #[serde(default)]
    #[serde(rename = "refreshInterval")]
    pub refresh_interval: Option<u64>,
}

fn default_widget_size() -> String {
    "1x1".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledModule {
    pub manifest: ModuleManifest,
    pub path: PathBuf,
    pub enabled: bool,
    pub settings_values: HashMap<String, serde_json::Value>,
}

pub struct ModuleRegistry {
    pub(crate) modules: Mutex<HashMap<String, InstalledModule>>,
}

impl ModuleRegistry {
    pub fn new() -> Self {
        Self {
            modules: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_setting(&self, module_id: &str, key: &str) -> Option<serde_json::Value> {
        let modules = self.modules.lock().ok()?;
        modules
            .get(module_id)
            .and_then(|m| m.settings_values.get(key).cloned())
    }

    pub fn get_hotkey_triggers(&self) -> Vec<(String, String)> {
        let modules = self.modules.lock().unwrap();
        let mut triggers = Vec::new();
        for module in modules.values() {
            if !module.enabled {
                continue;
            }
            for trigger in &module.manifest.triggers {
                if trigger.trigger_type == "hotkey" {
                    let hotkey = module
                        .settings_values
                        .get("hotkey")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&trigger.hotkey)
                        .to_string();
                    if !hotkey.is_empty() && !trigger.event.is_empty() {
                        triggers.push((hotkey, trigger.event.clone()));
                    }
                }
            }
        }
        triggers
    }

    /// Returns true if the given event name is provided by any currently enabled module.
    pub fn is_event_from_enabled_module(&self, event: &str) -> bool {
        let modules = self.modules.lock().unwrap();
        for module in modules.values() {
            if !module.enabled {
                continue;
            }
            for trigger in &module.manifest.triggers {
                if trigger.event == event {
                    return true;
                }
            }
        }
        false
    }

    /// Clear all loaded modules (used before re-scanning on refresh).
    pub fn clear_modules(&self) {
        if let Ok(mut modules) = self.modules.lock() {
            modules.clear();
        }
    }
}

fn modules_dir(handle: &AppHandle) -> PathBuf {
    let base = handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("modules")
}

fn disabled_modules_path(handle: &AppHandle) -> PathBuf {
    let base = handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("disabled_modules.json")
}

/// Rebuild clipboard patterns: defaults plus patterns from enabled modules only.
/// Call this when a module is enabled/disabled so clipboard matching respects the new state.
pub fn reregister_module_clipboard_patterns(handle: &AppHandle) -> Result<(), String> {
    let clipboard_state = handle.state::<ClipboardState>();
    clipboard_state.reset_patterns_to_default();
    let registry = handle.state::<ModuleRegistry>();
    let modules = registry.modules.lock().map_err(|e| e.to_string())?;
    for module in modules.values() {
        if !module.enabled {
            continue;
        }
        for trigger in &module.manifest.triggers {
            if trigger.trigger_type == "clipboard" && !trigger.pattern.is_empty() {
                clipboard_state.register_pattern(ClipboardPattern {
                    name: format!("{}: {}", module.manifest.name, trigger.event),
                    regex: trigger.pattern.clone(),
                    event: trigger.event.clone(),
                });
            }
        }
    }
    Ok(())
}

fn load_disabled_set(handle: &AppHandle) -> HashSet<String> {
    let path = disabled_modules_path(handle);
    if !path.exists() {
        return HashSet::new();
    }
    let Ok(data) = fs::read_to_string(&path) else {
        return HashSet::new();
    };
    let Ok(list) = serde_json::from_str::<Vec<String>>(&data) else {
        return HashSet::new();
    };
    list.into_iter().collect()
}

fn save_disabled_list(handle: &AppHandle, disabled: &HashSet<String>) -> Result<(), String> {
    let path = disabled_modules_path(handle);
    let list: Vec<&String> = disabled.iter().collect();
    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("{}", e))?;
    Ok(())
}

pub fn load_modules(handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = modules_dir(handle);
    if !dir.exists() {
        std::fs::create_dir_all(&dir)?;
    }

    let disabled = load_disabled_set(handle);

    // Also scan in-tree modules/ for development
    let dev_dir = std::env::current_dir()
        .unwrap_or_default()
        .parent()
        .map(|p| p.join("modules"))
        .unwrap_or_default();

    let registry = handle.state::<ModuleRegistry>();
    let clipboard_state = handle.state::<ClipboardState>();

    for search_dir in [&dir, &dev_dir] {
        if !search_dir.exists() {
            continue;
        }
        let entries = match std::fs::read_dir(search_dir) {
            Ok(e) => e,
            Err(_) => continue,
        };

        for entry in entries.flatten() {
            let manifest_path = entry.path().join("manifest.json");
            if !manifest_path.exists() {
                continue;
            }

            let contents = match std::fs::read_to_string(&manifest_path) {
                Ok(c) => c,
                Err(e) => {
                    log::warn!("Failed to read manifest at {:?}: {}", manifest_path, e);
                    continue;
                }
            };

            let manifest: ModuleManifest = match serde_json::from_str(&contents) {
                Ok(m) => m,
                Err(e) => {
                    log::warn!("Failed to parse manifest at {:?}: {}", manifest_path, e);
                    continue;
                }
            };

            let enabled = !disabled.contains(&manifest.id);

            // Auto-add configurable command alias settings for module commands.
            // Effective alias can be overridden in settings.json via these keys.
            let mut manifest = manifest.clone();
            for cmd in &manifest.commands {
                if cmd.id.is_empty() || cmd.default_alias.is_empty() {
                    continue;
                }
                let key = format!("commandAlias.{}", cmd.id);
                manifest.settings.entry(key).or_insert(SettingDef {
                    setting_type: "string".into(),
                    label: format!("Command alias: {}", cmd.name),
                    required: false,
                    default: Some(serde_json::Value::String(cmd.default_alias.clone())),
                    options: None,
                    keychain_key: None,
                });
            }

            // Register clipboard triggers only for enabled modules
            if enabled {
                for trigger in &manifest.triggers {
                    if trigger.trigger_type == "clipboard" && !trigger.pattern.is_empty() {
                        clipboard_state.register_pattern(ClipboardPattern {
                            name: format!("{}: {}", manifest.name, trigger.event),
                            regex: trigger.pattern.clone(),
                            event: trigger.event.clone(),
                        });
                    }
                }
            }

            let settings_path = entry.path().join("settings.json");
            let settings_values: HashMap<String, serde_json::Value> =
                if settings_path.exists() {
                    std::fs::read_to_string(&settings_path)
                        .ok()
                        .and_then(|s| serde_json::from_str(&s).ok())
                        .unwrap_or_default()
                } else {
                    HashMap::new()
                };

            let module = InstalledModule {
                manifest: manifest.clone(),
                path: entry.path(),
                enabled,
                settings_values,
            };

            log::info!("Loaded module: {} v{}", manifest.name, manifest.version);

            if let Ok(mut modules) = registry.modules.lock() {
                modules.insert(manifest.id.clone(), module);
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn list_modules(
    state: tauri::State<'_, ModuleRegistry>,
) -> Result<Vec<InstalledModule>, String> {
    state
        .modules
        .lock()
        .map(|m| m.values().cloned().collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn is_module_enabled(
    state: tauri::State<'_, ModuleRegistry>,
    module_id: String,
) -> Result<bool, String> {
    state
        .modules
        .lock()
        .map_err(|e| e.to_string())
        .map(|m| m.get(&module_id).map(|modu| modu.enabled).unwrap_or(false))
}

#[tauri::command]
pub async fn get_module_settings(
    state: tauri::State<'_, ModuleRegistry>,
    module_id: String,
) -> Result<HashMap<String, serde_json::Value>, String> {
    state
        .modules
        .lock()
        .map_err(|e| e.to_string())
        .and_then(|m| {
            m.get(&module_id)
                .map(|module| module.settings_values.clone())
                .ok_or_else(|| format!("Module not found: {}", module_id))
        })
}

#[tauri::command]
pub async fn save_module_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, ModuleRegistry>,
    module_id: String,
    settings: HashMap<String, serde_json::Value>,
) -> Result<(), String> {
    let settings_path = {
        let mut modules = state.modules.lock().map_err(|e| e.to_string())?;
        let module = modules
            .get_mut(&module_id)
            .ok_or_else(|| format!("Module not found: {}", module_id))?;

        module.settings_values = settings.clone();
        module.path.join("settings.json")
        // `modules` lock is dropped here at end of this block
    };

    log::info!("Saving settings for {} to {:?}", module_id, settings_path);
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(&settings_path, &json)
        .map_err(|e| format!("Failed to write {:?}: {}", settings_path, e))?;
    log::info!("Settings saved successfully for {}", module_id);

    // Do NOT send settings synchronously here: writing to a module stdin can block
    // if the module is busy, which would hang the frontend "Saving..." state.
    // Fire-and-forget reconfigure on a background thread.
    let handle = app.app_handle().clone();
    let mid = module_id.clone();
    std::thread::spawn(move || {
        crate::module_process::send_settings_to_module(&handle, &mid);
    });

    Ok(())
}

#[tauri::command]
pub async fn run_module_action(
    state: tauri::State<'_, ModuleRegistry>,
    module_id: String,
    action: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let modules = state.modules.lock().map_err(|e| e.to_string())?;
    let module = modules
        .get(&module_id)
        .ok_or_else(|| format!("Module not found: {}", module_id))?;
    if !module.enabled {
        return Err(format!("Module '{}' is disabled", module_id));
    }

    // For now return a placeholder — subprocess execution will be implemented
    // when the Node.js module runtime is wired up
    Ok(serde_json::json!({
        "status": "ok",
        "module": module_id,
        "action": action,
        "payload": payload,
    }))
}

#[tauri::command]
pub async fn set_module_enabled(
    app: AppHandle,
    state: tauri::State<'_, ModuleRegistry>,
    module_id: String,
    enabled: bool,
) -> Result<(), String> {
    {
        let mut modules = state.modules.lock().map_err(|e| e.to_string())?;
        let module = modules
            .get_mut(&module_id)
            .ok_or_else(|| format!("Module not found: {}", module_id))?;
        module.enabled = enabled;
    }

    let mut disabled = load_disabled_set(&app);
    if enabled {
        disabled.remove(&module_id);
    } else {
        disabled.insert(module_id.clone());
    }
    save_disabled_list(&app, &disabled)?;

    // Rebuild clipboard patterns so disabled modules' patterns are no longer matched.
    reregister_module_clipboard_patterns(&app)?;

    // Start or stop the module's Node process.
    if enabled {
        let path = {
            let modules = state.modules.lock().map_err(|e| e.to_string())?;
            modules.get(&module_id).map(|m| m.path.clone())
        };
        if let Some(path) = path {
            if let Err(e) = crate::module_process::start_module_process(&app, &module_id, &path) {
                log::warn!("Could not start module process '{}': {}", module_id, e);
            }
        }
    } else {
        crate::module_process::stop_module_process(&app, &module_id);
    }

    Ok(())
}

/// Allowed to delete only community or local modules (not official/verified).
fn can_delete_module(manifest: &ModuleManifest) -> bool {
    matches!(
        manifest.trust_tier.as_str(),
        "community" | "local"
    )
}

#[tauri::command]
pub async fn delete_module(app: AppHandle, state: tauri::State<'_, ModuleRegistry>, module_id: String) -> Result<(), String> {
    let path_to_remove = {
        let modules = state.modules.lock().map_err(|e| e.to_string())?;
        let module = modules
            .get(&module_id)
            .ok_or_else(|| format!("Module not found: {}", module_id))?;
        if !can_delete_module(&module.manifest) {
            return Err(format!(
                "Cannot delete {} modules (only community or local can be removed).",
                module.manifest.trust_tier
            ));
        }
        module.path.clone()
    };

    state.clear_modules();
    let clipboard_state = app.state::<ClipboardState>();
    clipboard_state.reset_patterns_to_default();

    if path_to_remove.exists() {
        fs::remove_dir_all(&path_to_remove).map_err(|e| format!("Failed to delete module folder: {}", e))?;
        log::info!("Deleted module at {:?}", path_to_remove);
    }

    load_modules(&app).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn install_module_from_zip(app: AppHandle, zip_path: String) -> Result<String, String> {
    use zip::ZipArchive;

    let path = Path::new(&zip_path);
    if !path.exists() {
        return Err("File not found".into());
    }
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;

    let modules_dir_path = modules_dir(&app);
    std::fs::create_dir_all(&modules_dir_path).map_err(|e| e.to_string())?;

    let mut root_prefix: Option<String> = None;
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name();
            if name.ends_with('/') {
                continue;
            }
            let parts: Vec<&str> = name.split('/').filter(|p| !p.is_empty()).collect();
            if parts.is_empty() {
                continue;
            }
            if root_prefix.is_none() {
                root_prefix = Some(parts[0].to_string());
            }
        }
    }

    let target_dir_name = root_prefix.unwrap_or_else(|| {
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("module")
            .to_string()
    });
    let target_dir = modules_dir_path.join(&target_dir_name);
    if target_dir.exists() {
        return Err(format!("Module folder already exists: {}", target_dir_name));
    }
    fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;

    let prefix_to_strip = format!("{}/", target_dir_name);
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        if name.ends_with('/') {
            continue;
        }
        let relative: &str = if name.starts_with(&prefix_to_strip) {
            name.strip_prefix(&prefix_to_strip).unwrap_or(&name)
        } else {
            &name
        };
        let relative = relative.replace('/', std::path::MAIN_SEPARATOR_STR);
        if relative.contains("..") {
            continue;
        }
        let out_path = target_dir.join(&relative);
        if let Some(p) = out_path.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        if entry.is_file() {
            let mut out = Vec::new();
            entry.read_to_end(&mut out).map_err(|e| e.to_string())?;
            fs::write(&out_path, out).map_err(|e| e.to_string())?;
        }
    }

    let manifest_path = target_dir.join("manifest.json");
    if !manifest_path.exists() {
        let _ = fs::remove_dir_all(&target_dir);
        return Err("Zip does not contain manifest.json".into());
    }

    log::info!("Installed module from zip to {:?}", target_dir);
    Ok(target_dir_name)
}

// ── Module commands (">" command bar) ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisteredCommand {
    pub module_id: String,
    pub module_name: String,
    pub enabled: bool,
    pub command_id: String,
    pub name: String,
    pub description: String,
    pub alias: String,
    pub default_alias: String,
    pub conflict: bool,
}

fn normalized_alias(s: &str) -> String {
    s.trim().to_lowercase()
}

fn effective_alias(module: &InstalledModule, cmd: &CommandDef) -> String {
    let key = format!("commandAlias.{}", cmd.id);
    module
        .settings_values
        .get(&key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cmd.default_alias.trim().to_string())
}

#[tauri::command]
pub async fn list_commands(state: tauri::State<'_, ModuleRegistry>) -> Result<Vec<RegisteredCommand>, String> {
    let modules = state.modules.lock().map_err(|e| e.to_string())?;

    let mut cmds: Vec<RegisteredCommand> = Vec::new();
    for m in modules.values() {
        for cmd in &m.manifest.commands {
            let alias = effective_alias(m, cmd);
            cmds.push(RegisteredCommand {
                module_id: m.manifest.id.clone(),
                module_name: m.manifest.name.clone(),
                enabled: m.enabled,
                command_id: cmd.id.clone(),
                name: cmd.name.clone(),
                description: cmd.description.clone(),
                alias,
                default_alias: cmd.default_alias.clone(),
                conflict: false,
            });
        }
    }

    // Mark alias conflicts (case-insensitive).
    let mut alias_to_idxs: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, c) in cmds.iter().enumerate() {
        let a = normalized_alias(&c.alias);
        if a.is_empty() {
            continue;
        }
        alias_to_idxs.entry(a).or_default().push(i);
    }
    for idxs in alias_to_idxs.values() {
        if idxs.len() > 1 {
            for i in idxs {
                if let Some(c) = cmds.get_mut(*i) {
                    c.conflict = true;
                }
            }
        }
    }

    Ok(cmds)
}

#[tauri::command]
pub async fn invoke_command(
    app: AppHandle,
    state: tauri::State<'_, ModuleRegistry>,
    alias: String,
    args: String,
) -> Result<(), String> {
    let alias_n = normalized_alias(&alias);
    if alias_n.is_empty() {
        log::warn!("[commands] invoke missing alias");
        return Err("Missing command alias".into());
    }

    log::info!("[commands] invoke alias='{}' args='{}'", alias, args);

    // Resolve alias → (module_id, command_id, enabled) while holding the lock,
    // then release the lock BEFORE calling send_to_module (which also needs the lock).
    let resolved: Result<(String, String), String> = {
        let modules = state.modules.lock().map_err(|e| e.to_string())?;

        // Collect matches as owned strings so the lock can be released.
        let mut matches: Vec<(String, String, bool)> = Vec::new(); // (module_id, cmd_id, enabled)
        let mut known: Vec<String> = Vec::new();

        for m in modules.values() {
            for cmd in &m.manifest.commands {
                let a = normalized_alias(&effective_alias(m, cmd));
                if !a.is_empty() {
                    known.push(format!("{}:{}=>{}", m.manifest.id, cmd.id, a));
                }
                if a == alias_n {
                    matches.push((m.manifest.id.clone(), cmd.id.clone(), m.enabled));
                }
            }
        }
        // lock is dropped at end of this block

        if matches.is_empty() {
            known.sort();
            log::warn!("[commands] unknown alias='{}' known={:?}", alias_n, known);
            Err(format!("Unknown command: {}", alias))
        } else if matches.len() > 1 {
            let owners: Vec<String> = matches
                .iter()
                .map(|(mid, cid, _)| format!("{} ({})", mid, cid))
                .collect();
            log::warn!("[commands] alias conflict alias='{}' owners={}", alias_n, owners.join(", "));
            Err(format!("Command alias conflict for '{}': {}", alias, owners.join(", ")))
        } else {
            let (module_id, cmd_id, enabled) = matches.remove(0);
            if !enabled {
                log::warn!("[commands] module disabled alias='{}' module='{}'", alias_n, module_id);
                Err(format!("Module '{}' is disabled", module_id))
            } else {
                Ok((module_id, cmd_id))
            }
        }
    }; // ← modules MutexGuard fully dropped here

    let (module_id, cmd_id) = resolved?;

    send_to_module(
        &app,
        &module_id,
        &serde_json::json!({
            "type": "command:invoke",
            "payload": {
                "commandId": cmd_id,
                "args": args,
                "alias": alias,
            }
        }),
    );

    log::info!("[commands] routed '{}' to module='{}' commandId='{}'", alias_n, module_id, cmd_id);

    Ok(())
}
