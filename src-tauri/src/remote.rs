use crate::db::{CreateThreadInput, Database, InsertMessageInput};
use crate::engine::EngineSupervisor;
use axum::extract::{ConnectInfo, Path as AxumPath, State as AxumState};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::net::{SocketAddr, UdpSocket};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const DEFAULT_REMOTE_PORT: u16 = 11435;
const MAX_PAIR_ATTEMPTS_PER_WINDOW: u32 = 5;
const PAIR_RATE_WINDOW: Duration = Duration::from_secs(60);
const REMOTE_PREFERENCES_SETTING_KEY: &str = "remote_access_preferences";
const DEFAULT_PHONE_TAB_NAME: &str = "Kiln Remote";
const ALLOWED_PHONE_CAPABILITIES: [&str; 5] = ["chat", "webTools", "files", "terminal", "create"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemotePermissionsConfig {
    pub filesystem_access: bool,
    pub downloads_and_installs: bool,
    pub process_control: bool,
    pub shell_and_code_execution: bool,
    pub create_media: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct RemotePreferences {
    pub phone_tab_name: String,
    pub share_new_chats_with_phones: bool,
    pub permissions: RemotePermissionsConfig,
    pub default_phone_capabilities: Vec<String>,
}

impl Default for RemotePreferences {
    fn default() -> Self {
        Self {
            phone_tab_name: DEFAULT_PHONE_TAB_NAME.to_string(),
            share_new_chats_with_phones: false,
            permissions: RemotePermissionsConfig::default(),
            default_phone_capabilities: vec!["chat".to_string()],
        }
    }
}

pub fn sanitize_remote_preferences(mut prefs: RemotePreferences) -> RemotePreferences {
    let trimmed = prefs.phone_tab_name.trim();
    prefs.phone_tab_name = if trimmed.is_empty() {
        DEFAULT_PHONE_TAB_NAME.to_string()
    } else {
        trimmed.chars().take(64).collect()
    };

    let mut clean_caps: Vec<String> = Vec::new();
    for cap in prefs.default_phone_capabilities {
        let normalized = cap.trim();
        if ALLOWED_PHONE_CAPABILITIES.contains(&normalized)
            && !clean_caps.iter().any(|existing| existing == normalized)
        {
            clean_caps.push(normalized.to_string());
        }
    }
    prefs.default_phone_capabilities = clean_caps;
    prefs
}

pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn render_remote_mobile_html(phone_tab_name: &str) -> String {
    let clean_name = phone_tab_name.trim();
    let label = if clean_name.is_empty() {
        DEFAULT_PHONE_TAB_NAME
    } else {
        clean_name
    };
    let escaped = escape_html(label);
    REMOTE_MOBILE_HTML.replace("{{PHONE_TAB_NAME}}", &escaped)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedDevice {
    pub id: String,
    pub device_name: String,
    pub paired_at: i64,
    pub last_seen_at: i64,
    pub remote_ip: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessStatus {
    pub running: bool,
    pub port: u16,
    pub lan_url: String,
    pub tunnel_url: Option<String>,
    pub tunnel_running: bool,
    pub cloudflared_available: bool,
    pub passcode: String,
    pub connected_devices: Vec<ConnectedDevice>,
}

#[derive(Clone)]
pub enum RemoteBackend {
    Tauri(AppHandle),
    Direct {
        db: Arc<Database>,
        active_model: Option<String>,
        upstream_base_url: Option<String>,
    },
}

impl RemoteBackend {
    fn with_db<T, F>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Database) -> Result<T, String>,
    {
        match self {
            RemoteBackend::Tauri(app) => {
                let db = app.state::<Database>();
                f(&db)
            }
            RemoteBackend::Direct { db, .. } => f(db),
        }
    }

    fn active_model(&self) -> Option<String> {
        match self {
            RemoteBackend::Tauri(app) => app
                .try_state::<EngineSupervisor>()
                .and_then(|s| s.loaded_model_id()),
            RemoteBackend::Direct { active_model, .. } => active_model.clone(),
        }
    }

    fn active_upstream_base_url(&self) -> Option<String> {
        match self {
            RemoteBackend::Tauri(app) => app
                .try_state::<EngineSupervisor>()
                .and_then(|s| s.active_base_url()),
            RemoteBackend::Direct {
                upstream_base_url, ..
            } => upstream_base_url.clone(),
        }
    }
}

struct SessionEntry {
    device: ConnectedDevice,
}

#[derive(Default)]
struct SharedAuthState {
    passcode: String,
    sessions: HashMap<String, SessionEntry>,
    failed_attempts: HashMap<String, (u32, Instant)>,
}

#[derive(Clone)]
pub struct RemoteRouterState {
    auth: Arc<Mutex<SharedAuthState>>,
    preferences: Arc<Mutex<RemotePreferences>>,
    backend: RemoteBackend,
}

struct RemoteInner {
    running: bool,
    port: u16,
    lan_url: String,
    tunnel_url: Option<String>,
    tunnel_child: Option<Child>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: Option<JoinHandle<()>>,
}

pub struct RemoteAccessServer {
    inner: Mutex<RemoteInner>,
    auth: Arc<Mutex<SharedAuthState>>,
    preferences: Arc<Mutex<RemotePreferences>>,
}

impl RemoteAccessServer {
    pub fn new() -> Self {
        let lan_ip = detect_lan_ip();
        Self {
            inner: Mutex::new(RemoteInner {
                running: false,
                port: DEFAULT_REMOTE_PORT,
                lan_url: format!("http://{lan_ip}:{DEFAULT_REMOTE_PORT}"),
                tunnel_url: None,
                tunnel_child: None,
                shutdown_tx: None,
                join_handle: None,
            }),
            auth: Arc::new(Mutex::new(SharedAuthState::default())),
            preferences: Arc::new(Mutex::new(RemotePreferences::default())),
        }
    }

    pub fn preferences(&self) -> RemotePreferences {
        self.preferences
            .lock()
            .map(|p| p.clone())
            .unwrap_or_default()
    }

    pub fn set_preferences_in_memory(&self, prefs: RemotePreferences) -> RemotePreferences {
        let clean = sanitize_remote_preferences(prefs);
        if let Ok(mut guard) = self.preferences.lock() {
            *guard = clean.clone();
        }
        clean
    }

    pub fn load_preferences_from_db(&self, db: &Database) -> RemotePreferences {
        let loaded = db
            .get_setting(REMOTE_PREFERENCES_SETTING_KEY)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<RemotePreferences>(&raw).ok())
            .map(sanitize_remote_preferences)
            .unwrap_or_default();
        self.set_preferences_in_memory(loaded)
    }

    pub fn save_preferences(
        &self,
        db: &Database,
        prefs: RemotePreferences,
    ) -> Result<RemotePreferences, String> {
        let clean = sanitize_remote_preferences(prefs);
        let json_str = serde_json::to_string(&clean)
            .map_err(|e| format!("Failed to serialize remote preferences: {e}"))?;
        db.set_setting(REMOTE_PREFERENCES_SETTING_KEY, &json_str)?;
        Ok(self.set_preferences_in_memory(clean))
    }

    pub fn build_router(state: RemoteRouterState) -> Router {
        Router::new()
            .route("/", get(handle_remote_index))
            .route("/api/pair", post(handle_pair))
            .route("/api/status", get(handle_status))
            .route("/api/threads", get(handle_list_threads))
            .route("/api/threads/:id/messages", get(handle_list_messages))
            .route("/api/chat", post(handle_chat))
            .with_state(state)
    }

    pub async fn start_with_backend(
        &self,
        port: u16,
        backend: RemoteBackend,
    ) -> Result<RemoteAccessStatus, String> {
        if port == 0 {
            return Err("Remote Access port must be between 1 and 65535.".to_string());
        }

        let _ = self.stop().await;

        let bind_addr = format!("0.0.0.0:{port}");
        let listener = tokio::net::TcpListener::bind(&bind_addr)
            .await
            .map_err(|e| format!("Failed to bind Remote Access server on {bind_addr}: {e}"))?;
        let bound_port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(port);

        let passcode = generate_passcode();
        if let Ok(mut auth) = self.auth.lock() {
            auth.passcode = passcode;
            auth.sessions.clear();
            auth.failed_attempts.clear();
        }

        let router = Self::build_router(RemoteRouterState {
            auth: Arc::clone(&self.auth),
            preferences: Arc::clone(&self.preferences),
            backend,
        });

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let join_handle = tokio::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let server = axum::serve(listener, service).with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            });
            let _ = server.await;
        });

        let lan_ip = detect_lan_ip();
        let lan_url = format!("http://{lan_ip}:{bound_port}");

        if let Ok(mut guard) = self.inner.lock() {
            guard.running = true;
            guard.port = bound_port;
            guard.lan_url = lan_url;
            guard.shutdown_tx = Some(shutdown_tx);
            guard.join_handle = Some(join_handle);
        }

        Ok(self.status())
    }

    pub async fn stop(&self) -> RemoteAccessStatus {
        let (tx, handle, mut tunnel_child) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.status();
            };
            guard.running = false;
            guard.tunnel_url = None;
            (
                guard.shutdown_tx.take(),
                guard.join_handle.take(),
                guard.tunnel_child.take(),
            )
        };

        if let Some(ref mut child) = tunnel_child {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(sender) = tx {
            let _ = sender.send(());
        }
        if let Some(join) = handle {
            let _ = join.await;
        }
        if let Ok(mut auth) = self.auth.lock() {
            auth.passcode.clear();
            auth.sessions.clear();
            auth.failed_attempts.clear();
        }

        self.status()
    }

    pub fn stop_sync(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut child) = guard.tunnel_child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            if let Some(tx) = guard.shutdown_tx.take() {
                let _ = tx.send(());
            }
            if let Some(handle) = guard.join_handle.take() {
                handle.abort();
            }
            guard.running = false;
            guard.tunnel_url = None;
        }
        if let Ok(mut auth) = self.auth.lock() {
            auth.passcode.clear();
            auth.sessions.clear();
            auth.failed_attempts.clear();
        }
    }

    pub fn rotate_passcode(&self, revoke_existing: bool) -> Result<RemoteAccessStatus, String> {
        let running = self.inner.lock().map(|g| g.running).unwrap_or(false);
        if !running {
            return Err("Start Remote Access before generating a new passcode.".to_string());
        }
        let next = generate_passcode();
        if let Ok(mut auth) = self.auth.lock() {
            auth.passcode = next;
            auth.failed_attempts.clear();
            if revoke_existing {
                auth.sessions.clear();
            }
        }
        Ok(self.status())
    }

    pub fn revoke_device(&self, device_id: &str) -> RemoteAccessStatus {
        if let Ok(mut auth) = self.auth.lock() {
            auth.sessions.retain(|_, entry| entry.device.id != device_id);
        }
        self.status()
    }

    pub async fn start_tunnel(&self) -> Result<RemoteAccessStatus, String> {
        let (running, port, already_running) = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "Remote Access state lock poisoned".to_string())?;
            (guard.running, guard.port, guard.tunnel_child.is_some())
        };

        if !running {
            return Err("Start Remote Access before enabling Cloudflare Tunnel.".to_string());
        }
        if already_running {
            return Ok(self.status());
        }
        if !is_cloudflared_available() {
            return Err(
                "cloudflared is not installed. Install Cloudflare Tunnel (cloudflared) to enable remote access outside home Wi-Fi."
                    .to_string(),
            );
        }

        let target_url = format!("http://127.0.0.1:{port}");
        let mut cmd = Command::new("cloudflared");
        cmd.args(["tunnel", "--url", &target_url, "--no-autoupdate"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Failed to launch cloudflared: {e}. Install Cloudflare Tunnel (cloudflared) to enable remote access outside home Wi-Fi."
            )
        })?;

        let stderr = child.stderr.take().ok_or_else(|| {
            let _ = child.kill();
            "Failed to capture cloudflared output.".to_string()
        })?;

        let (url_tx, url_rx) = oneshot::channel::<Option<String>>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            let mut sender = Some(url_tx);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(found) = extract_trycloudflare_url(&line) {
                    if let Some(tx) = sender.take() {
                        let _ = tx.send(Some(found));
                    }
                }
            }
            if let Some(tx) = sender.take() {
                let _ = tx.send(None);
            }
        });

        let parsed_url = match tokio::time::timeout(Duration::from_secs(20), url_rx).await {
            Ok(Ok(Some(url))) => url,
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(
                    "Cloudflare Tunnel started but did not return a trycloudflare.com URL in time."
                        .to_string(),
                );
            }
        };

        if let Ok(mut guard) = self.inner.lock() {
            if !guard.running {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Remote Access was stopped while starting the tunnel.".to_string());
            }
            guard.tunnel_url = Some(parsed_url);
            guard.tunnel_child = Some(child);
        }

        Ok(self.status())
    }

    pub fn stop_tunnel(&self) -> RemoteAccessStatus {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut child) = guard.tunnel_child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.tunnel_url = None;
        }
        self.status()
    }

    pub fn status(&self) -> RemoteAccessStatus {
        let (running, port, lan_url, tunnel_url, tunnel_running) = self
            .inner
            .lock()
            .map(|mut g| {
                if let Some(ref mut child) = g.tunnel_child {
                    if let Ok(Some(_)) = child.try_wait() {
                        g.tunnel_child = None;
                        g.tunnel_url = None;
                    }
                }
                (
                    g.running,
                    g.port,
                    g.lan_url.clone(),
                    g.tunnel_url.clone(),
                    g.tunnel_child.is_some(),
                )
            })
            .unwrap_or_else(|_| {
                (
                    false,
                    DEFAULT_REMOTE_PORT,
                    format!("http://127.0.0.1:{DEFAULT_REMOTE_PORT}"),
                    None,
                    false,
                )
            });

        let (passcode, mut connected_devices) = self
            .auth
            .lock()
            .map(|a| {
                let devices: Vec<ConnectedDevice> =
                    a.sessions.values().map(|s| s.device.clone()).collect();
                (a.passcode.clone(), devices)
            })
            .unwrap_or_default();

        connected_devices.sort_by(|a, b| b.paired_at.cmp(&a.paired_at));

        RemoteAccessStatus {
            running,
            port,
            lan_url,
            tunnel_url,
            tunnel_running,
            cloudflared_available: is_cloudflared_available(),
            passcode,
            connected_devices,
        }
    }

    #[cfg(test)]
    fn shared_auth(&self) -> Arc<Mutex<SharedAuthState>> {
        Arc::clone(&self.auth)
    }

    #[cfg(test)]
    fn shared_preferences(&self) -> Arc<Mutex<RemotePreferences>> {
        Arc::clone(&self.preferences)
    }
}

impl Default for RemoteAccessServer {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for RemoteAccessServer {
    fn drop(&mut self) {
        self.stop_sync();
    }
}

pub fn generate_passcode() -> String {
    let bytes = *Uuid::new_v4().as_bytes();
    let raw = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let code = 100_000 + (raw % 900_000);
    format!("{code:06}")
}

pub fn detect_lan_ip() -> String {
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
        return "127.0.0.1".to_string();
    };
    let _ = socket.set_nonblocking(true);
    if socket.connect("8.8.8.8:80").is_err() {
        return "127.0.0.1".to_string();
    }
    match socket.local_addr() {
        Ok(SocketAddr::V4(v4)) if !v4.ip().is_unspecified() => v4.ip().to_string(),
        _ => "127.0.0.1".to_string(),
    }
}

pub fn is_cloudflared_available() -> bool {
    let mut cmd = Command::new("cloudflared");
    cmd.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

pub fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let rest = &line[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '|' || c == '"' || c == '\'' || c == ')')
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches('/');
    if candidate.contains(".trycloudflare.com") {
        Some(candidate.to_string())
    } else {
        None
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn extract_remote_ip(headers: &HeaderMap, connect_info: Option<ConnectInfo<SocketAddr>>) -> String {
    if let Some(cf_ip) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return cf_ip.to_string();
    }
    if let Some(fwd) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return fwd.to_string();
    }
    if let Some(ConnectInfo(addr)) = connect_info {
        return addr.ip().to_string();
    }
    "local".to_string()
}

fn verify_session_token(
    state: &RemoteRouterState,
    headers: &HeaderMap,
) -> Result<ConnectedDevice, Response> {
    let auth_header = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = auth_header.strip_prefix("Bearer ").unwrap_or("").trim();
    if token.is_empty() {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing bearer session token." })),
        )
            .into_response());
    }

    let mut guard = state.auth.lock().map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Authentication state unavailable." })),
        )
            .into_response()
    })?;

    if let Some(entry) = guard.sessions.get_mut(token) {
        entry.device.last_seen_at = now_ms();
        return Ok(entry.device.clone());
    }

    Err((
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "Invalid or revoked session token." })),
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    passcode: String,
    #[serde(default)]
    device_name: Option<String>,
}

async fn handle_pair(
    AxumState(state): AxumState<RemoteRouterState>,
    headers: HeaderMap,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<PairRequest>,
) -> Response {
    let remote_ip = extract_remote_ip(&headers, connect_info);
    let now = Instant::now();

    let mut guard = match state.auth.lock() {
        Ok(g) => g,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Authentication state unavailable." })),
            )
                .into_response();
        }
    };

    if let Some((count, window_start)) = guard.failed_attempts.get(&remote_ip).copied() {
        if now.duration_since(window_start) < PAIR_RATE_WINDOW
            && count >= MAX_PAIR_ATTEMPTS_PER_WINDOW
        {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": "Too many failed passcode attempts. Wait 60 seconds and try again."
                })),
            )
                .into_response();
        }
    }

    let provided = payload.passcode.trim();
    if guard.passcode.is_empty() || provided != guard.passcode {
        let entry = guard
            .failed_attempts
            .entry(remote_ip)
            .or_insert((0, now));
        if now.duration_since(entry.1) >= PAIR_RATE_WINDOW {
            *entry = (1, now);
        } else {
            entry.0 += 1;
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Invalid 6-digit passcode." })),
        )
            .into_response();
    }

    guard.failed_attempts.remove(&remote_ip);

    let device_name = payload
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>())
        .unwrap_or_else(|| "Phone Browser".to_string());

    let device_id = Uuid::new_v4().to_string();
    let token = format!("kiln-remote-{}", Uuid::new_v4().simple());
    let ts = now_ms();

    guard.sessions.insert(
        token.clone(),
        SessionEntry {
            device: ConnectedDevice {
                id: device_id.clone(),
                device_name,
                paired_at: ts,
                last_seen_at: ts,
                remote_ip,
            },
        },
    );

    (
        StatusCode::OK,
        Json(json!({
            "token": token,
            "deviceId": device_id
        })),
    )
        .into_response()
}

async fn handle_status(
    AxumState(state): AxumState<RemoteRouterState>,
    headers: HeaderMap,
) -> Response {
    if let Err(unauth) = verify_session_token(&state, &headers) {
        return unauth;
    }

    let active_model = state.backend.active_model();
    let engines_count = usize::from(state.backend.active_upstream_base_url().is_some());

    let (threads_count, studio_jobs_count, recent_generations, watchers_count) = state
        .backend
        .with_db(|db| {
            let threads = db.list_threads().unwrap_or_default().len();
            let generations = db.list_studio_generations(None).unwrap_or_default();
            let studio_count = generations.len();
            let recent: Vec<Value> = generations
                .into_iter()
                .take(8)
                .map(|g| {
                    json!({
                        "id": g.id,
                        "lane": g.lane,
                        "prompt": g.prompt,
                        "modelName": g.model_name,
                        "createdAt": g.created_at
                    })
                })
                .collect();
            let watchers = db.list_watchers().unwrap_or_default().len();
            Ok((threads, studio_count, recent, watchers))
        })
        .unwrap_or_else(|_| (0, 0, Vec::new(), 0));

    let prefs = state
        .preferences
        .lock()
        .map(|p| p.clone())
        .unwrap_or_default();

    (
        StatusCode::OK,
        Json(json!({
            "app": "Kiln",
            "phoneTabName": prefs.phone_tab_name,
            "shareNewChatsWithPhones": prefs.share_new_chats_with_phones,
            "permissions": prefs.permissions,
            "defaultPhoneCapabilities": prefs.default_phone_capabilities,
            "activeModel": active_model,
            "enginesCount": engines_count,
            "threadsCount": threads_count,
            "studioJobsCount": studio_jobs_count,
            "watchersCount": watchers_count,
            "recentGenerations": recent_generations
        })),
    )
        .into_response()
}

async fn handle_list_threads(
    AxumState(state): AxumState<RemoteRouterState>,
    headers: HeaderMap,
) -> Response {
    if let Err(unauth) = verify_session_token(&state, &headers) {
        return unauth;
    }

    match state.backend.with_db(|db| db.list_threads()) {
        Ok(threads) => (StatusCode::OK, Json(threads)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

async fn handle_list_messages(
    AxumState(state): AxumState<RemoteRouterState>,
    headers: HeaderMap,
    AxumPath(thread_id): AxumPath<String>,
) -> Response {
    if let Err(unauth) = verify_session_token(&state, &headers) {
        return unauth;
    }

    match state.backend.with_db(|db| db.list_messages(&thread_id)) {
        Ok(messages) => (StatusCode::OK, Json(messages)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteChatRequest {
    thread_id: Option<String>,
    message: String,
    model: Option<String>,
}

struct ResolvedEngine {
    base_url: String,
    model: String,
    is_ollama: bool,
}

async fn resolve_local_engine(
    state: &RemoteRouterState,
    requested_model: Option<&str>,
) -> Option<ResolvedEngine> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?;

    if let Some(base_url) = state.backend.active_upstream_base_url() {
        let model = requested_model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| state.backend.active_model())
            .unwrap_or_else(|| "local-model".to_string());
        return Some(ResolvedEngine {
            base_url,
            model,
            is_ollama: false,
        });
    }

    // Probe Ollama on default port
    if let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await {
        if resp.status().is_success() {
            let parsed = resp.json::<Value>().await.ok();
            let first_model = parsed
                .as_ref()
                .and_then(|v| v.get("models"))
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|m| m.get("name"))
                .and_then(|n| n.as_str())
                .map(ToString::to_string);
            let model = requested_model
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or(first_model);
            if let Some(model) = model {
                return Some(ResolvedEngine {
                    base_url: "http://127.0.0.1:11434".to_string(),
                    model,
                    is_ollama: true,
                });
            }
        }
    }

    // Probe OpenAI-compatible local engines (LM Studio, llama.cpp)
    for base_url in ["http://127.0.0.1:1234", "http://127.0.0.1:8080"] {
        let models_url = format!("{base_url}/v1/models");
        if let Ok(resp) = client.get(&models_url).send().await {
            if resp.status().is_success() {
                let parsed = resp.json::<Value>().await.ok();
                let first_model = parsed
                    .as_ref()
                    .and_then(|v| v.get("data"))
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|m| m.get("id"))
                    .and_then(|n| n.as_str())
                    .map(ToString::to_string);
                let model = requested_model
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .or(first_model)
                    .unwrap_or_else(|| "local-model".to_string());
                return Some(ResolvedEngine {
                    base_url: base_url.to_string(),
                    model,
                    is_ollama: false,
                });
            }
        }
    }

    None
}

async fn handle_chat(
    AxumState(state): AxumState<RemoteRouterState>,
    headers: HeaderMap,
    Json(payload): Json<RemoteChatRequest>,
) -> Response {
    if let Err(unauth) = verify_session_token(&state, &headers) {
        return unauth;
    }

    let chat_allowed = state
        .preferences
        .lock()
        .map(|p| p.default_phone_capabilities.iter().any(|c| c == "chat"))
        .unwrap_or(true);
    if !chat_allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Remote chat is disabled in Kiln Remote Access settings." })),
        )
            .into_response();
    }

    let message_text = payload.message.trim().to_string();
    if message_text.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Message cannot be empty." })),
        )
            .into_response();
    }

    let requested_model = payload
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(engine) = resolve_local_engine(&state, requested_model).await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": "No local inference engine is currently running. Start Kiln Engine, Ollama, or LM Studio on your computer."
            })),
        )
            .into_response();
    };

    let thread_id = match payload
        .thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(existing) => existing.to_string(),
        None => {
            let title: String = message_text.chars().take(48).collect();
            match state.backend.with_db(|db| {
                db.create_thread(CreateThreadInput {
                    title: if title.is_empty() {
                        "Remote Chat".to_string()
                    } else {
                        title
                    },
                    mode: "chat".to_string(),
                    workspace_id: None,
                    model_id: Some(engine.model.clone()),
                    persona_id: None,
                })
            }) {
                Ok(t) => t.id,
                Err(err) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": err })),
                    )
                        .into_response();
                }
            }
        }
    };

    if let Err(err) = state.backend.with_db(|db| {
        db.insert_message(InsertMessageInput {
            thread_id: thread_id.clone(),
            role: "user".to_string(),
            content: message_text.clone(),
            thinking: None,
            attachments_json: None,
            tool_calls_json: None,
            tokens_per_sec: None,
        })
    }) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err })),
        )
            .into_response();
    }

    let history = state
        .backend
        .with_db(|db| db.list_messages(&thread_id))
        .unwrap_or_default();
    let messages_json: Vec<Value> = history
        .iter()
        .map(|m| {
            json!({
                "role": m.role,
                "content": m.content
            })
        })
        .collect();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let reply_result: Result<String, String> = if engine.is_ollama {
        let url = format!("{}/api/chat", engine.base_url.trim_end_matches('/'));
        let body = json!({
            "model": engine.model,
            "messages": messages_json,
            "stream": false
        });
        match client.post(&url).json(&body).send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(val) => Ok(val
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_str())
                    .unwrap_or("")
                    .to_string()),
                Err(e) => Err(format!("Failed to parse Ollama response: {e}")),
            },
            Ok(resp) => Err(format!("Ollama returned HTTP {}", resp.status())),
            Err(e) => Err(format!("Failed to reach Ollama at {url}: {e}")),
        }
    } else {
        let trimmed = engine.base_url.trim_end_matches('/');
        let url = if trimmed.ends_with("/v1") {
            format!("{trimmed}/chat/completions")
        } else {
            format!("{trimmed}/v1/chat/completions")
        };
        let body = json!({
            "model": engine.model,
            "messages": messages_json,
            "stream": false
        });
        match client.post(&url).json(&body).send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(val) => Ok(val
                    .get("choices")
                    .and_then(|c| c.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|first| first.get("message"))
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_str())
                    .unwrap_or("")
                    .to_string()),
                Err(e) => Err(format!("Failed to parse local engine response: {e}")),
            },
            Ok(resp) => Err(format!("Local engine returned HTTP {}", resp.status())),
            Err(e) => Err(format!("Failed to reach local engine at {url}: {e}")),
        }
    };

    let reply = match reply_result {
        Ok(text) => text,
        Err(err) => {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": err }))).into_response();
        }
    };

    let _ = state.backend.with_db(|db| {
        db.insert_message(InsertMessageInput {
            thread_id: thread_id.clone(),
            role: "assistant".to_string(),
            content: reply.clone(),
            thinking: None,
            attachments_json: None,
            tool_calls_json: None,
            tokens_per_sec: None,
        })
    });

    (
        StatusCode::OK,
        Json(json!({
            "threadId": thread_id,
            "reply": reply
        })),
    )
        .into_response()
}

async fn handle_remote_index(AxumState(state): AxumState<RemoteRouterState>) -> Html<String> {
    let tab_name = state
        .preferences
        .lock()
        .map(|p| p.phone_tab_name.clone())
        .unwrap_or_else(|_| DEFAULT_PHONE_TAB_NAME.to_string());
    Html(render_remote_mobile_html(&tab_name))
}

#[tauri::command]
pub fn remote_get_preferences(
    db: State<'_, Database>,
    server: State<'_, RemoteAccessServer>,
) -> Result<RemotePreferences, String> {
    Ok(server.load_preferences_from_db(&db))
}

#[tauri::command]
pub fn remote_save_preferences(
    db: State<'_, Database>,
    server: State<'_, RemoteAccessServer>,
    prefs: RemotePreferences,
) -> Result<RemotePreferences, String> {
    server.save_preferences(&db, prefs)
}

#[tauri::command]
pub fn remote_get_status(server: State<'_, RemoteAccessServer>) -> RemoteAccessStatus {
    server.status()
}

#[tauri::command]
pub async fn remote_start(
    port: Option<u16>,
    app: AppHandle,
    db: State<'_, Database>,
    server: State<'_, RemoteAccessServer>,
) -> Result<RemoteAccessStatus, String> {
    let _ = server.load_preferences_from_db(&db);
    let target_port = port.unwrap_or(DEFAULT_REMOTE_PORT);
    server
        .start_with_backend(target_port, RemoteBackend::Tauri(app))
        .await
}

#[tauri::command]
pub async fn remote_stop(server: State<'_, RemoteAccessServer>) -> Result<RemoteAccessStatus, String> {
    Ok(server.stop().await)
}

#[tauri::command]
pub fn remote_rotate_passcode(
    revoke_existing: Option<bool>,
    server: State<'_, RemoteAccessServer>,
) -> Result<RemoteAccessStatus, String> {
    server.rotate_passcode(revoke_existing.unwrap_or(false))
}

#[tauri::command]
pub fn remote_revoke_device(
    device_id: String,
    server: State<'_, RemoteAccessServer>,
) -> RemoteAccessStatus {
    server.revoke_device(&device_id)
}

#[tauri::command]
pub async fn remote_start_tunnel(
    server: State<'_, RemoteAccessServer>,
) -> Result<RemoteAccessStatus, String> {
    server.start_tunnel().await
}

#[tauri::command]
pub fn remote_stop_tunnel(server: State<'_, RemoteAccessServer>) -> RemoteAccessStatus {
    server.stop_tunnel()
}

const REMOTE_MOBILE_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>{{PHONE_TAB_NAME}}</title>
  <style>
    :root {
      --bg: #181715;
      --surface: #211F1C;
      --surface-2: #2A2723;
      --border: #33302B;
      --text: #F2EFE9;
      --muted: #ABA498;
      --accent: #D9653B;
      --accent-fg: #181715;
      --ok: #3FB950;
      --err: #F85149;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      display: flex;
      flex-direction: column;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 16px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); display: inline-block; }
    .tabs { display: flex; gap: 6px; }
    .tab-btn {
      background: transparent;
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .tab-btn.active { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
    main {
      flex: 1;
      width: 100%;
      max-width: 720px;
      margin: 0 auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    h1, h2 { margin: 0; font-size: 16px; }
    p { margin: 0; font-size: 13px; color: var(--muted); line-height: 1.5; }
    label { font-size: 12px; color: var(--muted); display: block; margin-bottom: 4px; }
    input, textarea, select {
      width: 100%;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 10px 12px;
      font-size: 15px;
      font-family: inherit;
    }
    input.passcode {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      letter-spacing: 0.25em;
      text-align: center;
      font-size: 22px;
      font-weight: 700;
    }
    button.primary {
      background: var(--accent);
      color: var(--accent-fg);
      border: 0;
      border-radius: 6px;
      padding: 10px 14px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    button.secondary {
      background: var(--surface-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .error { color: var(--err); font-size: 13px; }
    .messages {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 220px;
      max-height: 52vh;
      overflow-y: auto;
      padding: 4px 0;
    }
    .msg {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 14px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg.user { background: var(--accent); color: var(--accent-fg); align-self: flex-end; max-width: 85%; }
    .msg.assistant { background: var(--surface-2); border: 1px solid var(--border); align-self: flex-start; max-width: 92%; }
    .row { display: flex; gap: 8px; align-items: center; }
    .stat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .stat { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
    .stat-label { font-size: 11px; color: var(--muted); text-transform: uppercase; }
    .stat-value { font-size: 16px; font-weight: 700; margin-top: 4px; font-family: ui-monospace, Consolas, monospace; }
    .list-item {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      font-size: 13px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <header>
    <div class="brand"><span class="dot"></span>{{PHONE_TAB_NAME}}</div>
    <div id="navTabs" class="tabs hidden">
      <button type="button" id="tabChat" class="tab-btn active">Chat</button>
      <button type="button" id="tabStatus" class="tab-btn">Status</button>
      <button type="button" id="btnSignOut" class="tab-btn">Lock</button>
    </div>
  </header>

  <main>
    <section id="pairView" class="card">
      <h1>Pair with Kiln</h1>
      <p>Enter the 6-digit passcode shown in Kiln Settings under Remote Access.</p>
      <div>
        <label for="passcodeInput">6-Digit Passcode</label>
        <input id="passcodeInput" class="passcode" type="text" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" />
      </div>
      <div>
        <label for="deviceNameInput">Device Name</label>
        <input id="deviceNameInput" type="text" placeholder="My Phone" />
      </div>
      <div id="pairError" class="error hidden" role="alert"></div>
      <button type="button" id="btnPair" class="primary">Pair Device</button>
    </section>

    <section id="chatView" class="card hidden">
      <div class="row">
        <select id="threadSelect" aria-label="Select thread"></select>
        <button type="button" id="btnNewThread" class="secondary">New</button>
      </div>
      <div id="messagesList" class="messages"></div>
      <div id="chatError" class="error hidden" role="alert"></div>
      <div class="row">
        <textarea id="promptInput" rows="2" placeholder="Message your local model..."></textarea>
        <button type="button" id="btnSend" class="primary">Send</button>
      </div>
    </section>

    <section id="statusView" class="card hidden">
      <div class="row" style="justify-content: space-between;">
        <h2>Desktop Status</h2>
        <button type="button" id="btnRefreshStatus" class="secondary">Refresh</button>
      </div>
      <div class="stat-grid">
        <div class="stat"><div class="stat-label">Active Model</div><div id="statModel" class="stat-value">None</div></div>
        <div class="stat"><div class="stat-label">Local Engines</div><div id="statEngines" class="stat-value">0</div></div>
        <div class="stat"><div class="stat-label">Threads</div><div id="statThreads" class="stat-value">0</div></div>
        <div class="stat"><div class="stat-label">Studio Outputs</div><div id="statStudio" class="stat-value">0</div></div>
      </div>
      <h2>Recent Studio Gallery</h2>
      <div id="studioList" style="display:flex;flex-direction:column;gap:8px;"></div>
    </section>
  </main>

  <script>
    (function () {
      const TOKEN_KEY = 'kiln.remote.token';
      let token = localStorage.getItem(TOKEN_KEY) || '';
      let activeThreadId = '';

      const pairView = document.getElementById('pairView');
      const chatView = document.getElementById('chatView');
      const statusView = document.getElementById('statusView');
      const navTabs = document.getElementById('navTabs');
      const tabChat = document.getElementById('tabChat');
      const tabStatus = document.getElementById('tabStatus');
      const btnSignOut = document.getElementById('btnSignOut');
      const passcodeInput = document.getElementById('passcodeInput');
      const deviceNameInput = document.getElementById('deviceNameInput');
      const pairError = document.getElementById('pairError');
      const btnPair = document.getElementById('btnPair');
      const threadSelect = document.getElementById('threadSelect');
      const btnNewThread = document.getElementById('btnNewThread');
      const messagesList = document.getElementById('messagesList');
      const chatError = document.getElementById('chatError');
      const promptInput = document.getElementById('promptInput');
      const btnSend = document.getElementById('btnSend');
      const btnRefreshStatus = document.getElementById('btnRefreshStatus');

      const params = new URLSearchParams(window.location.search);
      const urlCode = params.get('code');
      if (urlCode && /^\d{6}$/.test(urlCode)) {
        passcodeInput.value = urlCode;
      }
      if (!deviceNameInput.value) {
        const ua = navigator.userAgent || '';
        deviceNameInput.value = /iPhone|iPad/i.test(ua) ? 'iPhone' : /Android/i.test(ua) ? 'Android Phone' : 'Mobile Browser';
      }

      function showError(el, msg) {
        if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
        el.textContent = msg;
        el.classList.remove('hidden');
      }

      async function api(path, options) {
        const opts = Object.assign({ headers: {} }, options || {});
        if (token) opts.headers['Authorization'] = 'Bearer ' + token;
        if (opts.body && !opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/json';
        const res = await fetch(path, opts);
        const data = await res.json().catch(function () { return {}; });
        if (res.status === 401 && path !== '/api/pair') {
          signOut();
          throw new Error(data.error || 'Session expired. Please pair again.');
        }
        if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
        return data;
      }

      function setTab(which) {
        tabChat.classList.toggle('active', which === 'chat');
        tabStatus.classList.toggle('active', which === 'status');
        chatView.classList.toggle('hidden', which !== 'chat');
        statusView.classList.toggle('hidden', which !== 'status');
        if (which === 'status') loadStatus();
      }

      function signOut() {
        token = '';
        localStorage.removeItem(TOKEN_KEY);
        navTabs.classList.add('hidden');
        chatView.classList.add('hidden');
        statusView.classList.add('hidden');
        pairView.classList.remove('hidden');
      }

      function renderMessages(list) {
        messagesList.innerHTML = '';
        if (!list.length) {
          const empty = document.createElement('p');
          empty.textContent = 'No messages yet. Send a prompt below.';
          messagesList.appendChild(empty);
          return;
        }
        list.forEach(function (m) {
          const div = document.createElement('div');
          div.className = 'msg ' + (m.role === 'user' ? 'user' : 'assistant');
          div.textContent = m.content || '';
          messagesList.appendChild(div);
        });
        messagesList.scrollTop = messagesList.scrollHeight;
      }

      async function loadThreads() {
        const threads = await api('/api/threads');
        threadSelect.innerHTML = '';
        const newOpt = document.createElement('option');
        newOpt.value = '';
        newOpt.textContent = 'New Chat';
        threadSelect.appendChild(newOpt);
        threads.forEach(function (t) {
          const opt = document.createElement('option');
          opt.value = t.id;
          opt.textContent = t.title || 'Untitled Thread';
          threadSelect.appendChild(opt);
        });
        if (!activeThreadId && threads.length > 0) {
          activeThreadId = threads[0].id;
        }
        threadSelect.value = activeThreadId;
        if (activeThreadId) {
          const msgs = await api('/api/threads/' + encodeURIComponent(activeThreadId) + '/messages');
          renderMessages(msgs);
        } else {
          renderMessages([]);
        }
      }

      async function loadStatus() {
        const st = await api('/api/status');
        document.getElementById('statModel').textContent = st.activeModel || 'None';
        document.getElementById('statEngines').textContent = String(st.enginesCount || 0);
        document.getElementById('statThreads').textContent = String(st.threadsCount || 0);
        document.getElementById('statStudio').textContent = String(st.studioJobsCount || 0);
        const listEl = document.getElementById('studioList');
        listEl.innerHTML = '';
        const items = Array.isArray(st.recentGenerations) ? st.recentGenerations : [];
        if (!items.length) {
          const p = document.createElement('p');
          p.textContent = 'No Studio generations yet.';
          listEl.appendChild(p);
          return;
        }
        items.forEach(function (g) {
          const row = document.createElement('div');
          row.className = 'list-item';
          const title = document.createElement('strong');
          title.textContent = (g.lane || 'media').toUpperCase() + ' - ' + (g.modelName || 'Local Model');
          const prompt = document.createElement('span');
          prompt.style.color = 'var(--muted)';
          prompt.textContent = g.prompt || '';
          row.appendChild(title);
          row.appendChild(prompt);
          listEl.appendChild(row);
        });
      }

      async function enterApp() {
        pairView.classList.add('hidden');
        navTabs.classList.remove('hidden');
        setTab('chat');
        try {
          await loadThreads();
        } catch (err) {
          showError(chatError, err.message);
        }
      }

      btnPair.addEventListener('click', async function () {
        showError(pairError, '');
        btnPair.disabled = true;
        try {
          const res = await api('/api/pair', {
            method: 'POST',
            body: JSON.stringify({
              passcode: passcodeInput.value.trim(),
              deviceName: deviceNameInput.value.trim()
            })
          });
          token = res.token;
          localStorage.setItem(TOKEN_KEY, token);
          await enterApp();
        } catch (err) {
          showError(pairError, err.message);
        } finally {
          btnPair.disabled = false;
        }
      });

      tabChat.addEventListener('click', function () { setTab('chat'); });
      tabStatus.addEventListener('click', function () { setTab('status'); });
      btnSignOut.addEventListener('click', signOut);
      btnRefreshStatus.addEventListener('click', function () { loadStatus().catch(function () {}); });

      threadSelect.addEventListener('change', async function () {
        activeThreadId = threadSelect.value;
        showError(chatError, '');
        if (!activeThreadId) { renderMessages([]); return; }
        try {
          const msgs = await api('/api/threads/' + encodeURIComponent(activeThreadId) + '/messages');
          renderMessages(msgs);
        } catch (err) {
          showError(chatError, err.message);
        }
      });

      btnNewThread.addEventListener('click', function () {
        activeThreadId = '';
        threadSelect.value = '';
        renderMessages([]);
      });

      btnSend.addEventListener('click', async function () {
        const text = promptInput.value.trim();
        if (!text) return;
        showError(chatError, '');
        btnSend.disabled = true;
        try {
          const res = await api('/api/chat', {
            method: 'POST',
            body: JSON.stringify({
              threadId: activeThreadId || null,
              message: text
            })
          });
          promptInput.value = '';
          activeThreadId = res.threadId || activeThreadId;
          await loadThreads();
        } catch (err) {
          showError(chatError, err.message);
        } finally {
          btnSend.disabled = false;
        }
      });

      if (token) {
        enterApp();
      }
    })();
  </script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use tower::ServiceExt;

    fn test_router_and_server() -> (RemoteAccessServer, Router) {
        let server = RemoteAccessServer::new();
        let passcode = generate_passcode();
        {
            let auth = server.shared_auth();
            let mut guard = auth.lock().unwrap();
            guard.passcode = passcode;
        }
        let db = Arc::new(Database::open_in_memory().expect("in-memory db"));
        let router = RemoteAccessServer::build_router(RemoteRouterState {
            auth: server.shared_auth(),
            preferences: server.shared_preferences(),
            backend: RemoteBackend::Direct {
                db,
                active_model: Some("qwen2.5-coder:7b".to_string()),
                upstream_base_url: None,
            },
        });
        (server, router)
    }

    #[test]
    fn test_passcode_generation_is_always_six_numeric_digits() {
        for _ in 0..200 {
            let code = generate_passcode();
            assert_eq!(code.len(), 6);
            assert!(code.chars().all(|c| c.is_ascii_digit()));
            let parsed: u32 = code.parse().expect("numeric passcode");
            assert!((100_000..=999_999).contains(&parsed));
        }
    }

    #[tokio::test]
    async fn test_pair_rejects_wrong_passcode_and_issues_token_on_valid_passcode() {
        let (server, app) = test_router_and_server();
        let valid_code = server.shared_auth().lock().unwrap().passcode.clone();

        // Wrong passcode -> 401
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/pair")
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({ "passcode": "000000", "deviceName": "Test Phone" }).to_string(),
            ))
            .unwrap();
        let bad_res = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_res.status(), StatusCode::UNAUTHORIZED);

        // Valid passcode -> 200 + token
        let ok_req = Request::builder()
            .method("POST")
            .uri("/api/pair")
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({ "passcode": valid_code, "deviceName": "Pixel 9" }).to_string(),
            ))
            .unwrap();
        let ok_res = app.oneshot(ok_req).await.unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);

        let body = to_bytes(ok_res.into_body(), usize::MAX).await.unwrap();
        let val: Value = serde_json::from_slice(&body).unwrap();
        let token = val["token"].as_str().expect("token string");
        let device_id = val["deviceId"].as_str().expect("deviceId string");
        assert!(token.starts_with("kiln-remote-"));
        assert!(!device_id.is_empty());
    }

    #[tokio::test]
    async fn test_protected_status_requires_valid_token_and_honors_revoke() {
        let (server, app) = test_router_and_server();
        let valid_code = server.shared_auth().lock().unwrap().passcode.clone();

        // Without token -> 401
        let unauth = Request::builder()
            .method("GET")
            .uri("/api/status")
            .body(Body::empty())
            .unwrap();
        let unauth_res = app.clone().oneshot(unauth).await.unwrap();
        assert_eq!(unauth_res.status(), StatusCode::UNAUTHORIZED);

        // Pair to obtain token + deviceId
        let pair_req = Request::builder()
            .method("POST")
            .uri("/api/pair")
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({ "passcode": valid_code, "deviceName": "iPhone 16" }).to_string(),
            ))
            .unwrap();
        let pair_res = app.clone().oneshot(pair_req).await.unwrap();
        assert_eq!(pair_res.status(), StatusCode::OK);
        let pair_json: Value =
            serde_json::from_slice(&to_bytes(pair_res.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let token = pair_json["token"].as_str().unwrap().to_string();
        let device_id = pair_json["deviceId"].as_str().unwrap().to_string();

        // With valid token -> 200
        let ok_req = Request::builder()
            .method("GET")
            .uri("/api/status")
            .header("Authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        let ok_res = app.clone().oneshot(ok_req).await.unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);
        let status_json: Value =
            serde_json::from_slice(&to_bytes(ok_res.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(status_json["app"], "Kiln");
        assert_eq!(status_json["activeModel"], "qwen2.5-coder:7b");

        // Revoke device -> 401
        let after_revoke = server.revoke_device(&device_id);
        assert!(after_revoke.connected_devices.is_empty());

        let revoked_req = Request::builder()
            .method("GET")
            .uri("/api/status")
            .header("Authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        let revoked_res = app.oneshot(revoked_req).await.unwrap();
        assert_eq!(revoked_res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn test_stop_shuts_down_server_and_clears_sessions() {
        let server = RemoteAccessServer::new();
        let db = Arc::new(Database::open_in_memory().expect("in-memory db"));

        // Bind to an ephemeral port via a temporary probe
        let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe port");
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let started = server
            .start_with_backend(
                port,
                RemoteBackend::Direct {
                    db,
                    active_model: None,
                    upstream_base_url: None,
                },
            )
            .await
            .expect("start remote server");
        assert!(started.running);
        assert_eq!(started.passcode.len(), 6);

        // Pair via real HTTP over loopback
        let client = reqwest::Client::new();
        let pair_resp = client
            .post(format!("http://127.0.0.1:{port}/api/pair"))
            .json(&json!({ "passcode": started.passcode, "deviceName": "Test Device" }))
            .send()
            .await
            .expect("pair request");
        assert_eq!(pair_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(server.status().connected_devices.len(), 1);

        let stopped = server.stop().await;
        assert!(!stopped.running);
        assert!(stopped.passcode.is_empty());
        assert!(stopped.connected_devices.is_empty());
    }

    #[test]
    fn test_default_remote_preferences_are_secure() {
        let prefs = RemotePreferences::default();
        assert_eq!(prefs.phone_tab_name, "Kiln Remote");
        assert!(!prefs.share_new_chats_with_phones);
        assert!(!prefs.permissions.filesystem_access);
        assert!(!prefs.permissions.downloads_and_installs);
        assert!(!prefs.permissions.process_control);
        assert!(!prefs.permissions.shell_and_code_execution);
        assert!(!prefs.permissions.create_media);
        assert_eq!(prefs.default_phone_capabilities, vec!["chat".to_string()]);
    }

    #[tokio::test]
    async fn test_remote_html_escapes_phone_tab_name_against_xss() {
        let (server, app) = test_router_and_server();
        let malicious = "<script>alert(\"xss\")</script>";
        server.set_preferences_in_memory(RemotePreferences {
            phone_tab_name: malicious.to_string(),
            ..RemotePreferences::default()
        });

        let req = Request::builder()
            .method("GET")
            .uri("/")
            .body(Body::empty())
            .unwrap();
        let res = app.oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        let body_bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let html = String::from_utf8(body_bytes.to_vec()).expect("utf8 html");
        assert!(!html.contains(malicious));
        assert!(html.contains("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
    }

    #[tokio::test]
    async fn test_remote_preferences_persist_and_expose_in_status() {
        let server = RemoteAccessServer::new();
        let db = Arc::new(Database::open_in_memory().expect("in-memory db"));
        let saved = server
            .save_preferences(
                &db,
                RemotePreferences {
                    phone_tab_name: "My Workshop".to_string(),
                    share_new_chats_with_phones: true,
                    permissions: RemotePermissionsConfig {
                        create_media: true,
                        ..RemotePermissionsConfig::default()
                    },
                    default_phone_capabilities: vec!["chat".to_string(), "create".to_string()],
                },
            )
            .expect("save prefs");
        assert_eq!(saved.phone_tab_name, "My Workshop");
        assert!(saved.permissions.create_media);
        assert!(!saved.permissions.shell_and_code_execution);

        let reloaded = server.load_preferences_from_db(&db);
        assert_eq!(reloaded, saved);

        let passcode = generate_passcode();
        {
            let auth = server.shared_auth();
            auth.lock().unwrap().passcode = passcode.clone();
        }
        let app = RemoteAccessServer::build_router(RemoteRouterState {
            auth: server.shared_auth(),
            preferences: server.shared_preferences(),
            backend: RemoteBackend::Direct {
                db,
                active_model: None,
                upstream_base_url: None,
            },
        });

        let pair_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/pair")
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({ "passcode": passcode, "deviceName": "Phone" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let pair_json: Value =
            serde_json::from_slice(&to_bytes(pair_res.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let token = pair_json["token"].as_str().unwrap();

        let status_res = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/status")
                    .header("Authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status_json: Value =
            serde_json::from_slice(&to_bytes(status_res.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(status_json["phoneTabName"], "My Workshop");
        assert_eq!(status_json["permissions"]["createMedia"], true);
        assert_eq!(status_json["permissions"]["shellAndCodeExecution"], false);
    }
}
