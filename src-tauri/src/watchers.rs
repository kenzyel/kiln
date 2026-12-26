use crate::db::{Database, WatcherRecord};
use crate::engine::EngineSupervisor;
use chrono::Utc;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

const WATCHER_TICK_INTERVAL_SECS: u64 = 30;
const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_LM_STUDIO_URL: &str = "http://127.0.0.1:1234/v1";
const DEFAULT_LLAMA_CPP_URL: &str = "http://127.0.0.1:8080/v1";

pub struct WatcherScheduler {
    stop_tx: Arc<watch::Sender<bool>>,
}

impl WatcherScheduler {
    pub fn new() -> Self {
        let (stop_tx, _stop_rx) = watch::channel(false);
        Self {
            stop_tx: Arc::new(stop_tx),
        }
    }

    pub fn is_stopped(&self) -> bool {
        *self.stop_tx.borrow()
    }

    pub fn shutdown(&self) {
        let _ = self.stop_tx.send(true);
    }

    /// Starts the background Tokio interval loop that checks due enabled watchers.
    pub fn start(&self, app: AppHandle) {
        let mut stop_rx = self.stop_tx.subscribe();
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(WATCHER_TICK_INTERVAL_SECS));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Skip immediate startup tick so the app finishes bootstrapping first.
            ticker.tick().await;

            loop {
                tokio::select! {
                    biased;
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() {
                            break;
                        }
                    }
                    _ = ticker.tick() => {
                        if *stop_rx.borrow() {
                            break;
                        }
                        run_due_watchers(&app).await;
                    }
                }
            }
        });
    }

    #[cfg(test)]
    pub fn spawn_test_ticker(&self) -> tokio::task::JoinHandle<()> {
        let mut stop_rx = self.stop_tx.subscribe();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(20));
            loop {
                tokio::select! {
                    biased;
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() {
                            break;
                        }
                    }
                    _ = ticker.tick() => {
                        if *stop_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        })
    }
}

impl Default for WatcherScheduler {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for WatcherScheduler {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn is_watcher_due(watcher: &WatcherRecord, now_ms: i64) -> bool {
    if !watcher.enabled {
        return false;
    }
    let interval_ms = watcher.interval_minutes.max(1).saturating_mul(60_000);
    match watcher.last_run_at {
        None => true,
        Some(last) => now_ms.saturating_sub(last) >= interval_ms,
    }
}

async fn run_due_watchers(app: &AppHandle) {
    let Some(db) = app.try_state::<Database>() else {
        return;
    };
    let Some(engine) = app.try_state::<EngineSupervisor>() else {
        return;
    };

    let Ok(watchers) = db.list_watchers() else {
        return;
    };
    let now_ms = Utc::now().timestamp_millis();

    for watcher in watchers {
        if !is_watcher_due(&watcher, now_ms) {
            continue;
        }
        let output = match execute_watcher_prompt(&db, &engine, &watcher).await {
            Ok(text) => text,
            Err(err) => format!("[Watcher error] {err}"),
        };
        if db.update_watcher_run(&watcher.id, &output).is_ok() {
            if let Ok(all) = db.list_watchers() {
                if let Some(updated) = all.into_iter().find(|w| w.id == watcher.id) {
                    let _ = app.emit("watcher-ran", &updated);
                }
            }
        }
    }
}

fn resolve_active_engine_target(
    db: &Database,
    engine: &EngineSupervisor,
) -> Result<(String, String, String), String> {
    if let Some(base_url) = engine.active_base_url() {
        let model_id = engine
            .loaded_model_id()
            .unwrap_or_else(|| "local-model".to_string());
        let trimmed = base_url.trim_end_matches('/');
        let endpoint = if trimmed.ends_with("/chat/completions") {
            trimmed.to_string()
        } else if trimmed.ends_with("/v1") {
            format!("{trimmed}/chat/completions")
        } else {
            format!("{trimmed}/v1/chat/completions")
        };
        return Ok(("kilnEngine".to_string(), endpoint, model_id));
    }

    let configured_engine = db
        .get_setting("active_engine")
        .ok()
        .flatten()
        .unwrap_or_default();
    let configured_model = db
        .get_setting("active_model_id")
        .ok()
        .flatten()
        .unwrap_or_default();
    let configured_base = db.get_setting("active_base_url").ok().flatten();

    if configured_model.trim().is_empty() {
        return Err("No active local model is loaded. Start Kiln Engine or select a model first.".to_string());
    }

    let engine_name = if configured_engine.trim().is_empty() {
        "ollama".to_string()
    } else {
        configured_engine
    };

    let endpoint = if engine_name == "ollama" {
        let base = configured_base
            .as_deref()
            .unwrap_or(DEFAULT_OLLAMA_URL)
            .trim_end_matches('/');
        format!("{base}/api/chat")
    } else {
        let raw_base = match engine_name.as_str() {
            "lmStudio" => configured_base.unwrap_or_else(|| DEFAULT_LM_STUDIO_URL.to_string()),
            "llamacpp" | "llamaCpp" => {
                configured_base.unwrap_or_else(|| DEFAULT_LLAMA_CPP_URL.to_string())
            }
            _ => configured_base
                .ok_or_else(|| format!("Missing base URL for engine '{engine_name}'"))?,
        };
        let trimmed = raw_base.trim_end_matches('/');
        if trimmed.ends_with("/chat/completions") {
            trimmed.to_string()
        } else if trimmed.ends_with("/v1") {
            format!("{trimmed}/chat/completions")
        } else {
            format!("{trimmed}/v1/chat/completions")
        }
    };

    Ok((engine_name, endpoint, configured_model))
}

async fn execute_watcher_prompt(
    db: &Database,
    engine: &EngineSupervisor,
    watcher: &WatcherRecord,
) -> Result<String, String> {
    let (engine_name, endpoint, model_id) = resolve_active_engine_target(db, engine)?;
    let mut system_prompt = format!(
        "You are a Kiln background watcher named '{}'. Provide a concise, actionable status update.",
        watcher.name
    );
    if let Some(ws) = watcher
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        system_prompt.push_str(&format!("\nWorkspace: {ws}"));
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let payload = json!({
        "model": model_id,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": watcher.prompt }
        ],
        "stream": false
    });

    let response = client
        .post(&endpoint)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Failed to reach local engine at {endpoint}: {e}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Local engine returned HTTP {status}: {body}"));
    }

    let val: Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse watcher response JSON: {e}"))?;

    let text = if engine_name == "ollama" {
        val.get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        val.get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    };

    if text.is_empty() {
        Ok("(empty response)".to_string())
    } else {
        Ok(text)
    }
}

#[tauri::command]
pub async fn run_watcher_now(
    app: AppHandle,
    db: State<'_, Database>,
    engine: State<'_, EngineSupervisor>,
    watcher_id: String,
) -> Result<WatcherRecord, String> {
    let watcher = db
        .list_watchers()?
        .into_iter()
        .find(|w| w.id == watcher_id)
        .ok_or_else(|| format!("Watcher '{watcher_id}' not found"))?;

    let output = execute_watcher_prompt(&db, &engine, &watcher).await?;
    db.update_watcher_run(&watcher.id, &output)?;

    let updated = db
        .list_watchers()?
        .into_iter()
        .find(|w| w.id == watcher.id)
        .ok_or_else(|| format!("Watcher '{watcher_id}' missing after update"))?;

    let _ = app.emit("watcher-ran", &updated);
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_watcher_scheduler_shutdown_stops_cleanly() {
        let scheduler = WatcherScheduler::new();
        let handle = scheduler.spawn_test_ticker();
        assert!(!scheduler.is_stopped());

        scheduler.shutdown();
        assert!(scheduler.is_stopped());

        tokio::time::timeout(Duration::from_secs(2), handle)
            .await
            .expect("ticker should stop before timeout")
            .expect("ticker task should exit cleanly");
    }
}
