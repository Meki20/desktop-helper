use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const MAX_EVENTS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppEvent {
    pub id: String,
    pub event_type: String,
    pub source: String,
    pub payload: serde_json::Value,
    pub timestamp: String,
}

pub struct EventBus {
    recent: Mutex<Vec<AppEvent>>,
}

impl EventBus {
    pub fn new() -> Self {
        Self {
            recent: Mutex::new(Vec::new()),
        }
    }

    pub fn dispatch(&self, handle: &AppHandle, event: AppEvent) {
        let event_type = event.event_type.clone();
        let payload = event.payload.clone();

        if let Ok(mut recent) = self.recent.lock() {
            recent.insert(0, event);
            recent.truncate(MAX_EVENTS);
        }

        let _ = handle.emit(&event_type, &payload);
        let _ = handle.emit("event-bus:any", &serde_json::json!({
            "type": event_type,
            "payload": payload,
        }));
    }
}

#[tauri::command]
pub async fn emit_event(
    handle: AppHandle,
    state: tauri::State<'_, EventBus>,
    event_type: String,
    source: String,
    payload: serde_json::Value,
) -> Result<(), String> {
    let event = AppEvent {
        id: uuid::Uuid::new_v4().to_string(),
        event_type,
        source,
        payload,
        timestamp: chrono::Utc::now().to_rfc3339(),
    };

    state.dispatch(&handle, event);
    Ok(())
}

#[tauri::command]
pub async fn get_recent_events(
    state: tauri::State<'_, EventBus>,
) -> Result<Vec<AppEvent>, String> {
    state
        .recent
        .lock()
        .map(|r| r.clone())
        .map_err(|e| e.to_string())
}
