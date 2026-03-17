use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub llm: LLMConfig,
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default = "default_command_prefix")]
    pub command_prefix: String,
}

fn default_hotkey() -> String {
    "Ctrl+Space".into()
}

fn default_command_prefix() -> String {
    ">".into()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            llm: LLMConfig::default(),
            hotkey: default_hotkey(),
            command_prefix: default_command_prefix(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LLMConfig {
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_base_url")]
    pub base_url: String,
}

fn default_provider() -> String { "ollama".into() }
fn default_model() -> String { "llama3".into() }
fn default_base_url() -> String { "http://localhost:11434".into() }

impl Default for LLMConfig {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            model: default_model(),
            api_key: String::new(),
            base_url: default_base_url(),
        }
    }
}

pub struct ConfigState {
    config: Mutex<AppConfig>,
    path: Mutex<PathBuf>,
}

impl ConfigState {
    pub fn new() -> Self {
        Self {
            config: Mutex::new(AppConfig::default()),
            path: Mutex::new(PathBuf::new()),
        }
    }
}

pub fn init(handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = handle.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
    std::fs::create_dir_all(&data_dir)?;
    let config_path = data_dir.join("config.json");

    let config = if config_path.exists() {
        let contents = std::fs::read_to_string(&config_path)?;
        serde_json::from_str(&contents).unwrap_or_default()
    } else {
        AppConfig::default()
    };

    log::info!("Config loaded from {:?}", config_path);

    let state = handle.state::<ConfigState>();
    *state.config.lock().unwrap() = config;
    *state.path.lock().unwrap() = config_path;

    Ok(())
}

fn persist(state: &ConfigState) -> Result<(), String> {
    let config = state.config.lock().map_err(|e| e.to_string())?;
    let path = state.path.lock().map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&*config).map_err(|e| e.to_string())?;
    std::fs::write(&*path, json).map_err(|e| format!("Failed to write config to {:?}: {}", *path, e))?;
    log::info!("Config saved to {:?}", *path);
    Ok(())
}

#[tauri::command]
pub async fn get_app_config(
    state: tauri::State<'_, ConfigState>,
) -> Result<AppConfig, String> {
    state.config.lock().map(|c| c.clone()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_app_config(
    state: tauri::State<'_, ConfigState>,
    config: AppConfig,
) -> Result<(), String> {
    {
        let mut current = state.config.lock().map_err(|e| e.to_string())?;
        *current = config;
    }
    persist(&state)?;
    Ok(())
}

#[tauri::command]
pub async fn save_llm_config(
    state: tauri::State<'_, ConfigState>,
    llm: LLMConfig,
) -> Result<(), String> {
    {
        let mut config = state.config.lock().map_err(|e| e.to_string())?;
        config.llm = llm;
    }
    persist(&state)?;
    Ok(())
}
