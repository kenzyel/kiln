use crate::db::Database;
use crate::engine::EngineSupervisor;
use axum::body::{Body, Bytes};
use axum::extract::State as AxumState;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_LOCAL_API_PORT: u16 = 11435;
const SETTING_LOCAL_API_PORT: &str = "local_api_port";
const SETTING_LOCAL_API_TOKEN: &str = "local_api_token";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalApiStatus {
    pub running: bool,
    pub port: u16,
    pub token: String,
    pub base_url: String,
}

#[derive(Debug, Clone)]
pub struct LocalApiState {
    pub token: String,
    pub upstream_base_url: Option<String>,
    pub models: Vec<String>,
}

struct RunningServer {
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: Option<JoinHandle<()>>,
    status: LocalApiStatus,
}

pub struct LocalApiServer {
    inner: Mutex<RunningServer>,
}

impl LocalApiServer {
    pub fn new() -> Self {
        let token = format!("kiln-{}", Uuid::new_v4().simple());
        let port = DEFAULT_LOCAL_API_PORT;
        Self {
            inner: Mutex::new(RunningServer {
                shutdown_tx: None,
                join_handle: None,
                status: LocalApiStatus {
                    running: false,
                    port,
                    token,
                    base_url: format!("http://127.0.0.1:{port}/v1"),
                },
            }),
        }
    }

    pub fn build_router(state: LocalApiState) -> Router {
        Router::new()
            .route("/v1/models", get(handle_list_models))
            .route("/v1/chat/completions", post(handle_chat_completions))
            .with_state(state)
    }

    pub async fn start(
        &self,
        port: u16,
        token: String,
        upstream_base_url: Option<String>,
        models: Vec<String>,
    ) -> Result<LocalApiStatus, String> {
        if port == 0 {
            return Err("Local API port must be between 1 and 65535".to_string());
        }
        let clean_token = token.trim().to_string();
        if clean_token.is_empty() {
            return Err("Local API bearer token cannot be empty".to_string());
        }

        let _ = self.stop().await;

        let bind_addr = format!("127.0.0.1:{port}");
        let listener = tokio::net::TcpListener::bind(&bind_addr)
            .await
            .map_err(|e| format!("failed to bind Local API on {bind_addr}: {e}"))?;

        let router = Self::build_router(LocalApiState {
            token: clean_token.clone(),
            upstream_base_url,
            models,
        });

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let join_handle = tokio::spawn(async move {
            let server = axum::serve(listener, router).with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            });
            let _ = server.await;
        });

        let status = LocalApiStatus {
            running: true,
            port,
            token: clean_token,
            base_url: format!("http://127.0.0.1:{port}/v1"),
        };

        if let Ok(mut guard) = self.inner.lock() {
            guard.shutdown_tx = Some(shutdown_tx);
            guard.join_handle = Some(join_handle);
            guard.status = status.clone();
        }

        Ok(status)
    }

    pub async fn stop(&self) -> LocalApiStatus {
        let (tx, handle, status) = {
            let Ok(mut guard) = self.inner.lock() else {
                return LocalApiStatus {
                    running: false,
                    port: DEFAULT_LOCAL_API_PORT,
                    token: String::new(),
                    base_url: format!("http://127.0.0.1:{DEFAULT_LOCAL_API_PORT}/v1"),
                };
            };
            let tx = guard.shutdown_tx.take();
            let handle = guard.join_handle.take();
            guard.status.running = false;
            (tx, handle, guard.status.clone())
        };

        if let Some(sender) = tx {
            let _ = sender.send(());
        }
        if let Some(join) = handle {
            let _ = join.await;
        }

        status
    }

    pub fn stop_sync(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(tx) = guard.shutdown_tx.take() {
                let _ = tx.send(());
            }
            if let Some(handle) = guard.join_handle.take() {
                handle.abort();
            }
            guard.status.running = false;
        }
    }

    pub fn status(&self) -> LocalApiStatus {
        self.inner
            .lock()
            .map(|g| g.status.clone())
            .unwrap_or_else(|_| LocalApiStatus {
                running: false,
                port: DEFAULT_LOCAL_API_PORT,
                token: String::new(),
                base_url: format!("http://127.0.0.1:{DEFAULT_LOCAL_API_PORT}/v1"),
            })
    }

    pub fn sync_defaults_from_db(&self, db: &Database) {
        let saved_port = db
            .get_setting(SETTING_LOCAL_API_PORT)
            .ok()
            .flatten()
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|&p| p > 0);
        let saved_token = db
            .get_setting(SETTING_LOCAL_API_TOKEN)
            .ok()
            .flatten()
            .filter(|v| !v.trim().is_empty());

        if let Ok(mut guard) = self.inner.lock() {
            if !guard.status.running {
                if let Some(port) = saved_port {
                    guard.status.port = port;
                    guard.status.base_url = format!("http://127.0.0.1:{port}/v1");
                }
                if let Some(token) = saved_token {
                    guard.status.token = token;
                }
            }
        }
    }
}

impl Default for LocalApiServer {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for LocalApiServer {
    fn drop(&mut self) {
        self.stop_sync();
    }
}

pub fn build_router(state: LocalApiState) -> Router {
    LocalApiServer::build_router(state)
}

fn verify_bearer_token(headers: &HeaderMap, expected: &str) -> Result<(), Response> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let provided = auth.strip_prefix("Bearer ").unwrap_or("");
    if provided.is_empty() || provided != expected {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "error": {
                    "message": "Invalid or missing bearer token",
                    "type": "authentication_error"
                }
            })),
        )
            .into_response());
    }
    Ok(())
}

async fn handle_list_models(
    AxumState(state): AxumState<LocalApiState>,
    headers: HeaderMap,
) -> Response {
    if let Err(unauth) = verify_bearer_token(&headers, &state.token) {
        return unauth;
    }

    let data: Vec<Value> = state
        .models
        .iter()
        .map(|model_id| {
            json!({
                "id": model_id,
                "object": "model",
                "created": 0,
                "owned_by": "kiln-local"
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "object": "list",
            "data": data
        })),
    )
        .into_response()
}

async fn handle_chat_completions(
    AxumState(state): AxumState<LocalApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(unauth) = verify_bearer_token(&headers, &state.token) {
        return unauth;
    }

    let payload: Value = match serde_json::from_slice(&body) {
        Ok(val) => val,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": {
                        "message": format!("Invalid JSON request body: {err}"),
                        "type": "invalid_request_error"
                    }
                })),
            )
                .into_response();
        }
    };

    let Some(upstream) = state.upstream_base_url.as_deref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": {
                    "message": "No local inference engine is currently active",
                    "type": "service_unavailable"
                }
            })),
        )
            .into_response();
    };

    let trimmed = upstream.trim_end_matches('/');
    let endpoint = if trimmed.ends_with("/v1") {
        format!("{trimmed}/chat/completions")
    } else {
        format!("{trimmed}/v1/chat/completions")
    };

    let client = reqwest::Client::new();
    match client.post(&endpoint).json(&payload).send().await {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/json")
                .to_string();

            let stream_body = Body::from_stream(resp.bytes_stream());
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, content_type)
                .body(stream_body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "error": {
                    "message": format!("Failed to reach local engine at {endpoint}: {err}"),
                    "type": "upstream_error"
                }
            })),
        )
            .into_response(),
    }
}

#[tauri::command]
pub fn local_api_status(
    server: State<'_, LocalApiServer>,
    db: State<'_, Database>,
) -> LocalApiStatus {
    server.sync_defaults_from_db(&db);
    server.status()
}

#[tauri::command]
pub async fn local_api_start(
    port: u16,
    token: String,
    server: State<'_, LocalApiServer>,
    supervisor: State<'_, EngineSupervisor>,
    db: State<'_, Database>,
) -> Result<LocalApiStatus, String> {
    let upstream = supervisor.active_base_url();
    let mut models: Vec<String> = Vec::new();
    if let Some(loaded) = supervisor.loaded_model_id() {
        models.push(loaded);
    }
    if let Ok(local_models) = db.list_local_models() {
        for m in local_models {
            if !models.contains(&m.name) {
                models.push(m.name);
            }
        }
    }

    let status = server.start(port, token, upstream, models).await?;
    let _ = db.set_setting(SETTING_LOCAL_API_PORT, &status.port.to_string());
    let _ = db.set_setting(SETTING_LOCAL_API_TOKEN, &status.token);
    Ok(status)
}

#[tauri::command]
pub async fn local_api_stop(server: State<'_, LocalApiServer>) -> Result<LocalApiStatus, String> {
    Ok(server.stop().await)
}

#[tauri::command]
pub fn export_all_chats_json(path: String, db: State<'_, Database>) -> Result<usize, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Export file path cannot be empty".to_string());
    }
    let out_path = PathBuf::from(trimmed);
    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create export directory: {e}"))?;
        }
    }

    let threads = db.list_threads()?;
    let mut exported = Vec::with_capacity(threads.len());
    for thread in &threads {
        let messages = db.list_messages(&thread.id)?;
        exported.push(json!({
            "thread": thread,
            "messages": messages,
        }));
    }

    let payload = json!({
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "threadCount": exported.len(),
        "threads": exported,
    });
    let serialized = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("failed to serialize chat export: {e}"))?;
    fs::write(&out_path, serialized)
        .map_err(|e| format!("failed to write export file '{}': {e}", out_path.display()))?;

    Ok(threads.len())
}

#[tauri::command]
pub fn open_data_folder(app: AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data directory: {e}"))?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("failed to create app data directory: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        cmd.arg(&dir).creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map_err(|e| format!("failed to open data folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("failed to open data folder: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("failed to open data folder: {e}"))?;
    }

    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn clear_all_history(db: State<'_, Database>) -> Result<(), String> {
    db.clear_all_history()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use serde_json::Value;
    use tower::ServiceExt;

    #[tokio::test]
    async fn test_local_api_rejects_missing_token_and_serves_models() {
        let state = LocalApiState {
            token: "secret-kiln-token".to_string(),
            upstream_base_url: None,
            models: vec!["qwen2.5-coder:7b".to_string(), "llama3.2:3b".to_string()],
        };
        let app = build_router(state);

        // Missing Authorization header -> 401
        let unauth_req = Request::builder()
            .method("GET")
            .uri("/v1/models")
            .body(Body::empty())
            .unwrap();
        let unauth_res = app.clone().oneshot(unauth_req).await.unwrap();
        assert_eq!(unauth_res.status(), StatusCode::UNAUTHORIZED);

        // Invalid bearer token -> 401
        let wrong_req = Request::builder()
            .method("GET")
            .uri("/v1/models")
            .header("Authorization", "Bearer wrong-token")
            .body(Body::empty())
            .unwrap();
        let wrong_res = app.clone().oneshot(wrong_req).await.unwrap();
        assert_eq!(wrong_res.status(), StatusCode::UNAUTHORIZED);

        // Valid bearer token -> 200 OK with OpenAI model list
        let ok_req = Request::builder()
            .method("GET")
            .uri("/v1/models")
            .header("Authorization", "Bearer secret-kiln-token")
            .body(Body::empty())
            .unwrap();
        let ok_res = app.oneshot(ok_req).await.unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);

        let body_bytes = to_bytes(ok_res.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&body_bytes).expect("valid JSON");
        assert_eq!(json["object"], "list");
        let data = json["data"].as_array().expect("data array");
        assert_eq!(data.len(), 2);
        assert_eq!(data[0]["id"], "qwen2.5-coder:7b");
        assert_eq!(data[0]["object"], "model");
        assert_eq!(data[1]["id"], "llama3.2:3b");
    }

    #[tokio::test]
    async fn test_chat_completions_rejects_unauthenticated_before_json_parse() {
        let state = LocalApiState {
            token: "secret-kiln-token".to_string(),
            upstream_base_url: None,
            models: vec!["qwen2.5-coder:7b".to_string()],
        };
        let app = build_router(state);

        // No Content-Type and empty body -> must return 401, not 415/400.
        let unauth_post = Request::builder()
            .method("POST")
            .uri("/v1/chat/completions")
            .body(Body::empty())
            .unwrap();
        let res = app.oneshot(unauth_post).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }
}
