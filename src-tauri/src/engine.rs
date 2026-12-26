pub mod hugging_face;
use crate::db::{Database, LocalModelInput, LocalModelRecord};
use crate::hardware::{compute_vram_fit, probe_hardware, FitStatus, HardwareTelemetry};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const CATALOG_JSON: &str = include_str!("../resources/catalog.json");
const OLLAMA_DEFAULT_URL: &str = "http://127.0.0.1:11434";
const LM_STUDIO_DEFAULT_URL: &str = "http://127.0.0.1:1234/v1";
const LLAMA_CPP_DEFAULT_URL: &str = "http://127.0.0.1:8080/v1";
const PROBE_TIMEOUT_MS: u64 = 1500;
const CUSTOM_AI_PROVIDERS_KEY: &str = "custom_ai_providers";
const STORAGE_MODELS_DIR_KEY: &str = "storage_models_dir";
const HUGGINGFACE_TOKEN_KEY: &str = "huggingface_token";

fn default_provider_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CustomAiProvider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default = "default_provider_enabled")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAiProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnusedModelEntry {
    pub id: String,
    pub name: String,
    pub file_path: String,
    pub size_bytes: u64,
    pub is_external: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub models_dir: String,
    pub media_dir: String,
    pub total_models_bytes: u64,
    pub custom_models_dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LlamaServerExpertConfig {
    pub gpu_layers: i32,
    pub threads: u32,
    pub flash_attn: bool,
    pub ctx_size: u32,
}

impl Default for LlamaServerExpertConfig {
    fn default() -> Self {
        Self {
            gpu_layers: -1,
            threads: 0,
            flash_attn: true,
            ctx_size: 32768,
        }
    }
}

impl LlamaServerExpertConfig {
    pub fn from_db(db: &Database) -> Self {
        let gpu_layers = db
            .get_setting("kiln_engine_gpu_layers")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<i32>().ok())
            .map(|v| v.clamp(-1, 999))
            .unwrap_or(-1);
        let threads = db
            .get_setting("kiln_engine_threads")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .map(|v| v.min(256))
            .unwrap_or(0);
        let flash_attn = db
            .get_setting("kiln_engine_flash_attn")
            .ok()
            .flatten()
            .map(|v| {
                !matches!(
                    v.trim().to_ascii_lowercase().as_str(),
                    "false" | "0" | "off" | "no"
                )
            })
            .unwrap_or(true);
        let ctx_size = db
            .get_setting("kiln_engine_ctx_size")
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .map(|v| v.clamp(2048, 262144))
            .unwrap_or(32768);
        Self {
            gpu_layers,
            threads,
            flash_attn,
            ctx_size,
        }
    }
}

pub fn build_llama_server_expert_args(
    config: &LlamaServerExpertConfig,
    has_gpu: bool,
) -> Vec<String> {
    let mut args = Vec::new();
    let ctx = config.ctx_size.clamp(2048, 262144);
    args.push("-c".to_string());
    args.push(ctx.to_string());
    // Use 1 slot to avoid 4x KV-cache VRAM bloat on 6 GB laptop GPUs.
    args.push("-np".to_string());
    args.push("1".to_string());

    if config.gpu_layers < 0 {
        if has_gpu {
            args.push("-ngl".to_string());
            args.push("auto".to_string());
        }
    } else {
        args.push("-ngl".to_string());
        args.push(config.gpu_layers.to_string());
    }

    if config.threads > 0 {
        args.push("-t".to_string());
        args.push(config.threads.to_string());
    }

    if config.flash_attn {
        args.push("-fa".to_string());
        args.push("on".to_string());
        // Quantize KV cache to q8_0 so 32K context fits in 6 GB VRAM without spilling to CPU RAM.
        args.push("-ctk".to_string());
        args.push("q8_0".to_string());
        args.push("-ctv".to_string());
        args.push("q8_0".to_string());
    }

    args
}

pub fn validate_custom_provider(name: &str, base_url: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Provider name cannot be empty.".to_string());
    }
    let trimmed_url = base_url.trim();
    let lower = trimmed_url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("Provider base URL must start with http:// or https://.".to_string());
    }
    let after_scheme = if lower.starts_with("https://") {
        &trimmed_url["https://".len()..]
    } else {
        &trimmed_url["http://".len()..]
    };
    if after_scheme.trim().is_empty() || after_scheme.starts_with('/') {
        return Err("Provider base URL must include a valid host.".to_string());
    }
    Ok(())
}

fn read_custom_providers(db: &Database) -> Vec<CustomAiProvider> {
    db.get_setting(CUSTOM_AI_PROVIDERS_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<CustomAiProvider>>(&raw).ok())
        .unwrap_or_default()
}

fn write_custom_providers(db: &Database, providers: &[CustomAiProvider]) -> Result<(), String> {
    let serialized = serde_json::to_string(providers)
        .map_err(|e| format!("failed to serialize custom providers: {e}"))?;
    db.set_setting(CUSTOM_AI_PROVIDERS_KEY, &serialized)
}

fn is_hf_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("https://huggingface.co/")
        || lower.starts_with("https://www.huggingface.co/")
        || lower.starts_with("https://hf.co/")
}

fn read_hf_token(db: &Database) -> Option<String> {
    db.get_setting(HUGGINGFACE_TOKEN_KEY)
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EngineKind {
    KilnEngine,
    Ollama,
    LmStudio,
    LlamaCpp,
    Custom,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EngineStatus {
    Running,
    Stopped,
    NotInstalled,
    Offline,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEngine {
    pub kind: EngineKind,
    pub name: String,
    pub base_url: String,
    pub status: EngineStatus,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCatalogModel {
    id: String,
    name: String,
    family: String,
    description: String,
    size_mb: u64,
    hf_url: String,
    mmproj_url: Option<String>,
    ollama_tag: String,
    is_uncensored: bool,
    supports_vision: bool,
    supports_native_tools: bool,
    tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub family: String,
    pub description: String,
    pub size_mb: u64,
    pub hf_url: String,
    pub mmproj_url: Option<String>,
    pub ollama_tag: String,
    pub is_uncensored: bool,
    pub supports_vision: bool,
    pub supports_native_tools: bool,
    pub tags: Vec<String>,
    pub fit_status: FitStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HfGgufFile {
    pub model_id: String,
    #[serde(skip)]
    pub sha256: Option<String>,
    pub repo_id: String,
    pub filename: String,
    pub quant: String,
    pub size_bytes: u64,
    pub download_url: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadCustomHfGgufRequest {
    pub repo_id: String,
    pub filename: String,
    pub download_url: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub is_uncensored: bool,
}

#[derive(Default)]
struct ManagedServerState {
    child: Option<Child>,
    port: Option<u16>,
    base_url: Option<String>,
    loaded_model_id: Option<String>,
    loaded_model_name: Option<String>,
    loaded_ctx_size: Option<u32>,
    context_limit: Option<u32>,
}

#[derive(Default)]
pub struct EngineSupervisor {
    server: Mutex<ManagedServerState>,
    downloads: Mutex<HashMap<String, Arc<AtomicBool>>>,
    evicted_model_id: Mutex<Option<String>>,
}

impl EngineSupervisor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Stops only the managed `llama-server` child process without cancelling active downloads.
    pub fn stop_server(&self) {
        if let Ok(mut guard) = self.server.lock() {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.port = None;
            guard.base_url = None;
            guard.loaded_model_id = None;
            guard.loaded_model_name = None;
            guard.loaded_ctx_size = None;
            guard.context_limit = None;
        }
    }

    /// Stops the managed server and cancels all active downloads (used on app exit / Drop).
    pub fn shutdown_all(&self) {
        self.stop_server();

        if let Ok(downloads) = self.downloads.lock() {
            for flag in downloads.values() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn has_active_child(&self) -> bool {
        self.server
            .lock()
            .map(|guard| guard.child.is_some())
            .unwrap_or(false)
    }

    pub fn loaded_model_id(&self) -> Option<String> {
        self.server
            .lock()
            .ok()
            .and_then(|guard| guard.loaded_model_id.clone())
    }

    /// Stops any running managed `llama-server` to yield VRAM to Studio,
    /// remembering the evicted model ID so Chat/Code can auto-reload it later.
    pub fn evict_for_studio(&self) -> Option<String> {
        let model_id = self.loaded_model_id();
        self.stop_server();
        if let Some(ref id) = model_id {
            if let Ok(mut evicted) = self.evicted_model_id.lock() {
                *evicted = Some(id.clone());
            }
        }
        model_id
    }

    pub fn take_evicted_model_id(&self) -> Option<String> {
        self.evicted_model_id
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    pub fn loaded_ctx_size(&self) -> Option<u32> {
        self.server
            .lock()
            .ok()
            .and_then(|guard| guard.loaded_ctx_size)
    }

    pub fn active_base_url(&self) -> Option<String> {
        self.server
            .lock()
            .ok()
            .and_then(|guard| guard.base_url.clone())
    }

    fn register_download(&self, id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut guard = self.downloads.lock().map_err(|_| "Daftar unduhan terkunci.")?;
        if guard.contains_key(id) {
            return Err("Model ini sedang diunduh.".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        guard.insert(id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    fn clear_download(&self, id: &str) {
        if let Ok(mut guard) = self.downloads.lock() {
            guard.remove(id);
        }
    }

    pub fn cancel_download(&self, id: &str) {
        if let Ok(guard) = self.downloads.lock() {
            if let Some(flag) = guard.get(id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    fn status_with_binary(&self, binary_exists: bool) -> DetectedEngine {
        if let Ok(mut guard) = self.server.lock() {
            if let Some(child) = guard.child.as_mut() {
                match child.try_wait() {
                    Ok(None) => {
                        let base_url = guard
                            .base_url
                            .clone()
                            .unwrap_or_else(|| "http://127.0.0.1:0/v1".to_string());
                        let mut models = Vec::new();
                        if let Some(name) = guard
                            .loaded_model_name
                            .clone()
                            .or_else(|| guard.loaded_model_id.clone())
                        {
                            models.push(name);
                        }
                        return DetectedEngine {
                            kind: EngineKind::KilnEngine,
                            name: "Kiln Engine (llama-server)".to_string(),
                            base_url,
                            status: EngineStatus::Running,
                            models,
                        };
                    }
                    Ok(Some(_)) | Err(_) => {
                        guard.child = None;
                        guard.port = None;
                        guard.base_url = None;
                        guard.loaded_model_id = None;
                        guard.loaded_model_name = None;
                    }
                }
            }
        }

        DetectedEngine {
            kind: EngineKind::KilnEngine,
            name: "Kiln Engine (llama-server)".to_string(),
            base_url: "http://127.0.0.1:0/v1".to_string(),
            status: if binary_exists {
                EngineStatus::Stopped
            } else {
                EngineStatus::NotInstalled
            },
            models: Vec::new(),
        }
    }

    #[cfg(test)]
    pub fn store_child_for_test(&self, child: Child) {
        if let Ok(mut guard) = self.server.lock() {
            guard.child = Some(child);
        }
    }
}

impl Drop for EngineSupervisor {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

pub fn load_catalog_with_fit(hw: &HardwareTelemetry) -> Result<Vec<CatalogModel>, String> {
    let raw_models: Vec<RawCatalogModel> = serde_json::from_str(CATALOG_JSON)
        .map_err(|e| format!("failed to parse catalog.json: {e}"))?;

    Ok(raw_models
        .into_iter()
        .map(|raw| {
            let fit_status = compute_vram_fit(raw.size_mb, hw.vram_total_mb, hw.ram_total_mb);
            CatalogModel {
                id: raw.id,
                name: raw.name,
                family: raw.family,
                description: raw.description,
                size_mb: raw.size_mb,
                hf_url: raw.hf_url,
                mmproj_url: raw.mmproj_url,
                ollama_tag: raw.ollama_tag,
                is_uncensored: raw.is_uncensored,
                supports_vision: raw.supports_vision,
                supports_native_tools: raw.supports_native_tools,
                tags: raw.tags,
                fit_status,
            }
        })
        .collect())
}

#[derive(Deserialize)]
struct OllamaTagsResponse {
    #[serde(default)]
    models: Vec<OllamaTagEntry>,
}

#[derive(Deserialize)]
struct OllamaTagEntry {
    name: String,
}

#[derive(Deserialize)]
struct OpenAiModelsResponse {
    #[serde(default)]
    data: Vec<OpenAiModelEntry>,
}

#[derive(Deserialize)]
struct OpenAiModelEntry {
    id: String,
}

#[derive(Deserialize)]
struct OllamaPsResponse {
    #[serde(default)]
    models: Vec<OllamaTagEntry>,
}

/// Sends `keep_alive: 0` to every model currently loaded in Ollama so VRAM is released.
/// All network or HTTP errors are ignored when Ollama is offline.
pub async fn unload_ollama_models(base_url: &str) {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return;
    }

    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .build()
    else {
        return;
    };

    let Ok(resp) = client.get(format!("{trimmed}/api/ps")).send().await else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(parsed) = resp.json::<OllamaPsResponse>().await else {
        return;
    };

    for model in parsed.models {
        let _ = client
            .post(format!("{trimmed}/api/generate"))
            .json(&serde_json::json!({
                "model": model.name,
                "keep_alive": 0
            }))
            .send()
            .await;
    }
}

pub async fn probe_engine_url(kind: EngineKind, name: &str, base_url: &str) -> DetectedEngine {
    let trimmed = base_url.trim().trim_end_matches('/');
    let offline = DetectedEngine {
        kind,
        name: name.to_string(),
        base_url: trimmed.to_string(),
        status: EngineStatus::Offline,
        models: Vec::new(),
    };

    if trimmed.is_empty() {
        return offline;
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .build()
    {
        Ok(c) => c,
        Err(_) => return offline,
    };

    let endpoint = match kind {
        EngineKind::Ollama => format!("{trimmed}/api/tags"),
        _ => {
            if trimmed.ends_with("/v1") {
                format!("{trimmed}/models")
            } else {
                format!("{trimmed}/v1/models")
            }
        }
    };

    let response = match client.get(&endpoint).send().await {
        Ok(resp) if resp.status().is_success() => resp,
        _ => return offline,
    };

    let models = match kind {
        EngineKind::Ollama => response
            .json::<OllamaTagsResponse>()
            .await
            .map(|r| r.models.into_iter().map(|m| m.name).collect())
            .unwrap_or_default(),
        _ => response
            .json::<OpenAiModelsResponse>()
            .await
            .map(|r| r.data.into_iter().map(|m| m.id).collect())
            .unwrap_or_default(),
    };

    DetectedEngine {
        kind,
        name: name.to_string(),
        base_url: trimmed.to_string(),
        status: EngineStatus::Running,
        models,
    }
}

fn kiln_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = app.path().app_data_dir() {
        return Ok(dir);
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        return Ok(PathBuf::from(appdata).join("Kiln"));
    }
    Err("unable to resolve Kiln application data directory".to_string())
}

fn engines_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = kiln_data_root(app)?.join("engines");
    fs::create_dir_all(&dir).map_err(|e| format!("failed to create engines directory: {e}"))?;
    Ok(dir)
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = kiln_data_root(app)?.join("models");
    fs::create_dir_all(&dir).map_err(|e| format!("failed to create models directory: {e}"))?;
    Ok(dir)
}

fn resolved_models_dir(app: &AppHandle, db: &Database) -> Result<PathBuf, String> {
    if let Ok(Some(custom)) = db.get_setting(STORAGE_MODELS_DIR_KEY) {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed);
            fs::create_dir_all(&dir)
                .map_err(|e| format!("failed to create custom models directory '{trimmed}': {e}"))?;
            return Ok(dir);
        }
    }
    models_dir(app)
}

fn llama_server_binary_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "llama-server.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "llama-server"
    }
}

fn find_llama_server_binary(root: &Path) -> Option<PathBuf> {
    let target = llama_server_binary_name();
    let direct = root.join(target);
    if direct.is_file() {
        return Some(direct);
    }
    let entries = fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let nested = path.join(target);
            if nested.is_file() {
                return Some(nested);
            }
        }
    }
    None
}

fn pick_available_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to bind ephemeral port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to read bound port: {e}"))?
        .port();
    Ok(port)
}

#[derive(Deserialize)]
struct GithubRelease {
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

fn select_llama_release_assets(assets: &[GithubAsset], has_nvidia: bool) -> Vec<&GithubAsset> {
    let zips: Vec<&GithubAsset> = assets
        .iter()
        .filter(|a| {
            let lower = a.name.to_lowercase();
            lower.ends_with(".zip") && lower.contains("win") && lower.contains("x64")
        })
        .collect();

    if has_nvidia {
        // Prefer CUDA 12.x first for broadest NVIDIA driver compatibility, then any CUDA build.
        let cuda = zips
            .iter()
            .find(|a| {
                let lower = a.name.to_lowercase();
                lower.contains("cuda") && !lower.contains("cudart") && (lower.contains("12.") || lower.contains("cu12"))
            })
            .or_else(|| {
                zips.iter().find(|a| {
                    let lower = a.name.to_lowercase();
                    lower.contains("cuda") && !lower.contains("cudart")
                })
            });

        if let Some(cuda) = cuda {
            let cuda_lower = cuda.name.to_lowercase();
            let cudart = zips
                .iter()
                .find(|a| {
                    let lower = a.name.to_lowercase();
                    lower.contains("cudart")
                        && (((cuda_lower.contains("12.") || cuda_lower.contains("cu12"))
                            && (lower.contains("12.") || lower.contains("cu12")))
                            || ((cuda_lower.contains("13.") || cuda_lower.contains("cu13"))
                                && (lower.contains("13.") || lower.contains("cu13")))
                            || ((cuda_lower.contains("11.") || cuda_lower.contains("cu11"))
                                && (lower.contains("11.") || lower.contains("cu11"))))
                })
                .or_else(|| {
                    zips.iter()
                        .find(|a| a.name.to_lowercase().contains("cudart"))
                });

            if let Some(rt) = cudart {
                return vec![*rt, *cuda];
            }
        }
    }

    if let Some(vulkan) = zips
        .iter()
        .find(|a| a.name.to_lowercase().contains("vulkan"))
    {
        return vec![*vulkan];
    }

    if let Some(cpu) = zips.iter().find(|a| {
        let lower = a.name.to_lowercase();
        lower.contains("cpu") || lower.contains("avx2")
    }) {
        return vec![*cpu];
    }

    zips.first().copied().into_iter().collect()
}

fn parse_latest_llama_b_tag(releases_html: &str) -> Option<String> {
    let marker = "/ggml-org/llama.cpp/releases/tag/b";
    let start = releases_html.find(marker)?;
    let rest = &releases_html[start + marker.len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        Some(format!("b{digits}"))
    }
}

fn parse_github_expanded_zip_assets(html: &str) -> Vec<GithubAsset> {
    let prefix = "/ggml-org/llama.cpp/releases/download/";
    let mut assets = Vec::new();
    let mut search = html;
    while let Some(pos) = search.find(prefix) {
        let rest = &search[pos..];
        let end = rest
            .find(['"', '\'', '<', '>', ' ', '\n', '\r'])
            .unwrap_or(rest.len());
        let rel_path = &rest[..end];
        if rel_path.to_ascii_lowercase().ends_with(".zip") {
            if let Some(name) = rel_path.rsplit('/').next() {
                let url = format!("https://github.com{rel_path}");
                if !assets.iter().any(|a: &GithubAsset| a.name == name) {
                    assets.push(GithubAsset {
                        name: name.to_string(),
                        browser_download_url: url,
                    });
                }
            }
        }
        search = &rest[end..];
    }
    assets
}

fn fallback_llama_release_assets() -> Vec<GithubAsset> {
    const PINNED_TAG: &str = "b13403";
    let names = [
        "cudart-llama-bin-win-cuda-12.4-x64.zip".to_string(),
        format!("llama-{PINNED_TAG}-bin-win-cuda-12.4-x64.zip"),
        format!("llama-{PINNED_TAG}-bin-win-vulkan-x64.zip"),
        format!("llama-{PINNED_TAG}-bin-win-cpu-x64.zip"),
    ];
    names
        .into_iter()
        .map(|name| GithubAsset {
            browser_download_url: format!(
                "https://github.com/ggml-org/llama.cpp/releases/download/{PINNED_TAG}/{name}"
            ),
            name,
        })
        .collect()
}

async fn resolve_llama_release_assets(client: &reqwest::Client) -> Vec<GithubAsset> {
    // Resolve via github.com HTML first to avoid api.github.com's 60 req/hr unauthenticated rate limit.
    if let Ok(resp) = client
        .get("https://github.com/ggml-org/llama.cpp/releases")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                if let Some(tag) = parse_latest_llama_b_tag(&html) {
                    let expanded_url =
                        format!("https://github.com/ggml-org/llama.cpp/releases/expanded_assets/{tag}");
                    if let Ok(asset_resp) = client.get(&expanded_url).send().await {
                        if asset_resp.status().is_success() {
                            if let Ok(asset_html) = asset_resp.text().await {
                                let parsed = parse_github_expanded_zip_assets(&asset_html);
                                if !parsed.is_empty() {
                                    return parsed;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback to GitHub REST API if available and not rate-limited.
    if let Ok(resp) = client
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases/latest")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(release) = resp.json::<GithubRelease>().await {
                if !release.assets.is_empty() {
                    return release.assets;
                }
            }
        }
    }

    fallback_llama_release_assets()
}

fn replace_file(src: &Path, dst: &Path) -> Result<(), String> {
    // Windows fs::rename fails with AlreadyExists if the destination already exists.
    if dst.exists() {
        fs::remove_file(dst)
            .map_err(|e| format!("failed to remove existing destination file: {e}"))?;
    }
    fs::rename(src, dst).map_err(|e| format!("failed to move completed download into place: {e}"))
}

fn extract_zip_archive(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        // Prefer built-in Windows tar.exe (much faster and avoids PowerShell Expand-Archive file-lock failures).
        if let Ok(status) = Command::new("tar.exe")
            .args([
                "-xf",
                &zip_path.to_string_lossy(),
                "-C",
                &dest_dir.to_string_lossy(),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
        {
            if status.success() {
                return Ok(());
            }
        }

        let zip_escaped = zip_path.to_string_lossy().replace('\'', "''");
        let dest_escaped = dest_dir.to_string_lossy().replace('\'', "''");
        let script = format!(
            "Expand-Archive -LiteralPath '{zip_escaped}' -DestinationPath '{dest_escaped}' -Force"
        );
        let status = Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("failed to run PowerShell Expand-Archive: {e}"))?;
        if !status.success() {
            return Err("Expand-Archive failed while extracting llama-server".to_string());
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let status = Command::new("unzip")
            .args(["-o", &zip_path.to_string_lossy(), "-d", &dest_dir.to_string_lossy()])
            .status()
            .map_err(|e| format!("failed to run unzip: {e}"))?;
        if !status.success() {
            return Err("unzip failed while extracting llama-server".to_string());
        }
        Ok(())
    }
}

async fn download_resumable_file(
    app: &AppHandle,
    event_id: &str,
    url: &str,
    dest_path: &Path,
    cancel_flag: &Arc<AtomicBool>,
    bearer_token: Option<&str>,
    hf_file: Option<&HfGgufFile>,
) -> Result<u64, String> {
    let part_path = PathBuf::from(format!("{}.part", dest_path.to_string_lossy()));
    let mut existing_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            id: event_id.to_string(),
            downloaded_bytes: existing_len,
            total_bytes: 0,
            percent: 0.0,
            status: "connecting".to_string(),
        },
    );

    let client = reqwest::Client::builder()
        .user_agent("Kiln-Studio/0.1")
        .connect_timeout(Duration::from_secs(25))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let auth_header = bearer_token
        .map(str::trim)
        .filter(|t| !t.is_empty() && is_hf_url(url))
        .map(|t| format!("Bearer {t}"));

    let mut req = client.get(url);
    if let Some(ref auth) = auth_header {
        req = req.header(reqwest::header::AUTHORIZATION, auth);
    }
    if existing_len > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
    }

    let mut response = req
        .send()
        .await
        .map_err(|e| format!("download request failed: {e}"))?;

    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing_len > 0 {
        // Stale or mismatched partial file: remove it and restart cleanly from byte 0.
        let _ = fs::remove_file(&part_path);
        existing_len = 0;
        let mut retry = client.get(url);
        if let Some(ref auth) = auth_header {
            retry = retry.header(reqwest::header::AUTHORIZATION, auth);
        }
        response = retry
            .send()
            .await
            .map_err(|e| format!("download retry request failed: {e}"))?;
    }

    let status = response.status();
    if !status.is_success() {
        if hf_file.is_some() {return Err(hugging_face::status_error(status));}
        return Err(format!("download failed with HTTP {status}"));
    }

    let is_partial = status == reqwest::StatusCode::PARTIAL_CONTENT;
    let content_len = response.content_length().unwrap_or(0);
    let total_bytes = if is_partial {
        existing_len.saturating_add(content_len)
    } else {
        content_len
    };
    let mut downloaded = if is_partial { existing_len } else { 0 };

    let mut file = if is_partial {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&part_path)
            .map_err(|e| format!("failed to open partial file for resume: {e}"))?
    } else {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&part_path)
            .map_err(|e| format!("failed to create partial file: {e}"))?
    };

    let mut stream = response.bytes_stream();
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = app.emit(
                "download-progress",
                DownloadProgressEvent {
                    id: event_id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent: if total_bytes > 0 {
                        (downloaded as f64 / total_bytes as f64) * 100.0
                    } else {
                        0.0
                    },
                    status: "cancelled".to_string(),
                },
            );
            return Err("Download cancelled".to_string());
        }

        let chunk = chunk_res.map_err(|e| format!("stream error while downloading: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("failed writing downloaded chunk: {e}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        if last_emit.elapsed() >= Duration::from_millis(150) {
            let percent = if total_bytes > 0 {
                ((downloaded as f64 / total_bytes as f64) * 100.0).min(100.0)
            } else {
                0.0
            };
            let _ = app.emit(
                "download-progress",
                DownloadProgressEvent {
                    id: event_id.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent,
                    status: "downloading".to_string(),
                },
            );
            last_emit = Instant::now();
        }
    }

    file.flush()
        .map_err(|e| format!("failed to flush downloaded file: {e}"))?;
    drop(file);

    if cancel_flag.load(Ordering::SeqCst) { return Err("Download cancelled".into()); }
    if let Some(expected) = hf_file {
        let _ = app.emit("download-progress", DownloadProgressEvent {
            id:event_id.to_owned(), downloaded_bytes:downloaded, total_bytes:downloaded,
            percent:100.0, status:"verifying".into(),
        });
        let path = part_path.clone();
        let expected = expected.clone();
        let flag = Arc::clone(cancel_flag);
        let verified = tokio::task::spawn_blocking(move || hugging_face::verify(&path, &expected, &flag))
            .await.map_err(|e| e.to_string())?;
        if let Err(err) = verified {
            let _ = fs::remove_file(&part_path);
            return Err(err);
        }
        if cancel_flag.load(Ordering::SeqCst) { return Err("Download cancelled".into()); }
    }
    replace_file(&part_path, dest_path)?;
    Ok(downloaded)
}

#[tauri::command]
pub async fn local_chat_engine() -> DetectedEngine {
    probe_engine_url(EngineKind::Ollama, "Ollama", OLLAMA_DEFAULT_URL).await
}

#[tauri::command]
pub async fn detect_engines(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
) -> Result<Vec<DetectedEngine>, String> {
    let binary_exists = engines_dir(&app)
        .ok()
        .and_then(|dir| find_llama_server_binary(&dir))
        .is_some();
    let kiln_status = supervisor.status_with_binary(binary_exists);

    let custom_url = db
        .get_setting("custom_engine_url")
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (ollama, lm_studio, llama_cpp) = tokio::join!(
        probe_engine_url(EngineKind::Ollama, "Ollama", OLLAMA_DEFAULT_URL),
        probe_engine_url(EngineKind::LmStudio, "LM Studio", LM_STUDIO_DEFAULT_URL),
        probe_engine_url(EngineKind::LlamaCpp, "llama.cpp Server", LLAMA_CPP_DEFAULT_URL),
    );

    let mut engines = vec![kiln_status, ollama, lm_studio, llama_cpp];
    if let Some(url) = custom_url {
        engines.push(probe_engine_url(EngineKind::Custom, "Custom OpenAI API", &url).await);
    }
    for provider in read_custom_providers(&db) {
        if provider.enabled {
            engines.push(
                probe_engine_url(EngineKind::Custom, &provider.name, &provider.base_url).await,
            );
        }
    }

    Ok(engines)
}

#[tauri::command]
pub async fn get_model_catalog() -> Result<Vec<CatalogModel>, String> {
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());
    load_catalog_with_fit(&hw)
}

#[tauri::command]
pub fn get_kiln_engine_status(
    app: AppHandle,
    supervisor: State<'_, EngineSupervisor>,
) -> DetectedEngine {
    let binary_exists = engines_dir(&app)
        .ok()
        .and_then(|dir| find_llama_server_binary(&dir))
        .is_some();
    supervisor.status_with_binary(binary_exists)
}

#[tauri::command]
pub async fn studio_translate_prompt(
    supervisor: State<'_, EngineSupervisor>,
    prompt: String,
) -> Result<String, String> {
    let engine = supervisor.status_with_binary(true);
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(90))
        .build().map_err(|e| e.to_string())?;
    let mut messages = serde_json::json!([
        {"role":"system","content":"Translate this visual prompt into concise English. Preserve subject count, colors, motion direction, camera, style and exclusions. Keep quoted lettering in the original language. Do not add details. Output only the translation. /no_think"},
        {"role":"user","content":prompt}
    ]);
    let (request, ollama) = if let Some(model) = engine.models.first() {
        if !engine.base_url.starts_with("http://127.0.0.1:") {
            return Err("A local Kiln engine is required.".into());
        }
        (client.post(format!("{}/chat/completions", engine.base_url.trim_end_matches('/')))
            .json(&serde_json::json!({
                "model": model, "temperature": 0, "max_tokens": 768, "stream": false,
                "chat_template_kwargs": {"enable_thinking": false}, "messages": messages
            })), false)
    } else {
        messages[0]["content"] = serde_json::json!("Translate this visual prompt into concise English. Preserve subject count, colors, motion direction, camera, style and exclusions. Keep quoted lettering in the original language. Do not add details. Return only JSON with the English translation in the translation field. /no_think");
        // Use only the local Ollama model. Do not pull missing models.
        (client.post(format!("{OLLAMA_DEFAULT_URL}/api/chat"))
            .json(&serde_json::json!({
                "model": "qwen3:4b", "stream": false, "think": false,
                "keep_alive": 0, "messages": messages,
                "format": {"type":"object", "properties":{"translation":{"type":"string"}}, "required":["translation"]},
                "options": {"temperature": 0, "num_predict": 768, "num_ctx": 2048}
            })), true)
    };
    let data: serde_json::Value = request.send().await
        .and_then(|r| r.error_for_status())
        .map_err(|e| if ollama {
            format!("Load a local chat model in Kiln or start Ollama with qwen3:4b. {e}")
        } else { e.to_string() })?
        .json().await.map_err(|e| e.to_string())?;
    let choice = if ollama { &data } else { &data["choices"][0] };
    let text = choice["message"]["content"].as_str().unwrap_or_default()
        .rsplit("</think>").next().unwrap_or_default().trim();
    if text.is_empty() || text.contains("<think>") ||
        choice["finish_reason"] == "length" || choice["done_reason"] == "length" {
        return Err("Incomplete translation. Try a shorter prompt.".into());
    }
    if ollama {
        let parsed: serde_json::Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        return parsed["translation"].as_str().map(str::trim).filter(|s| !s.is_empty())
            .map(str::to_owned).ok_or_else(|| "Missing translation".to_owned());
    }
    Ok(text.to_owned())
}

static ENGINE_INSTALL_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> =
    std::sync::OnceLock::new();

#[tauri::command]
pub async fn install_kiln_engine(app: AppHandle) -> Result<String, String> {
    let lock = ENGINE_INSTALL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
    let _guard = lock.lock().await;

    let dir = engines_dir(&app)?;
    if let Some(existing) = find_llama_server_binary(&dir) {
        return Ok(existing.to_string_lossy().to_string());
    }
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());
    let has_nvidia = hw
        .gpu_name
        .as_deref()
        .map(|g| g.to_lowercase().contains("nvidia"))
        .unwrap_or(false);

    let _ = app.emit(
        "engine-install-progress",
        EngineInstallProgressEvent {
            stage: "fetching-release".to_string(),
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 0.0,
            status: "Resolving latest llama.cpp release...".to_string(),
        },
    );

    let client = reqwest::Client::builder()
        .user_agent("Kiln-Studio/0.1")
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let release_assets = resolve_llama_release_assets(&client).await;
    let selected_assets = select_llama_release_assets(&release_assets, has_nvidia);
    if selected_assets.is_empty() {
        return Err("no compatible Windows llama.cpp zip asset found in latest release".to_string());
    }

    let mut total_downloaded_all = 0u64;
    let mut total_bytes_all = 0u64;

    for (idx, asset) in selected_assets.iter().enumerate() {
        let zip_path = dir.join(&asset.name);
        let response = client
            .get(&asset.browser_download_url)
            .send()
            .await
            .map_err(|e| format!("failed to download llama-server archive: {e}"))?
            .error_for_status()
            .map_err(|e| format!("llama-server archive download failed: {e}"))?;

        let total_bytes = response.content_length().unwrap_or(0);
        total_bytes_all = total_bytes_all.saturating_add(total_bytes);
        let mut downloaded = 0u64;
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&zip_path)
            .map_err(|e| format!("failed to create archive file: {e}"))?;

        let mut stream = response.bytes_stream();
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("error downloading llama-server: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("error writing archive: {e}"))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);

            if last_emit.elapsed() >= Duration::from_millis(150) {
                let percent = if total_bytes > 0 {
                    ((downloaded as f64 / total_bytes as f64) * 100.0).min(100.0)
                } else {
                    0.0
                };
                let _ = app.emit(
                    "engine-install-progress",
                    EngineInstallProgressEvent {
                        stage: "downloading".to_string(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent,
                        status: format!(
                            "Downloading {} ({}/{})",
                            asset.name,
                            idx + 1,
                            selected_assets.len()
                        ),
                    },
                );
                last_emit = Instant::now();
            }
        }
        file.flush()
            .map_err(|e| format!("failed to flush archive: {e}"))?;
        drop(file);
        total_downloaded_all = total_downloaded_all.saturating_add(downloaded);

        let _ = app.emit(
            "engine-install-progress",
            EngineInstallProgressEvent {
                stage: "extracting".to_string(),
                downloaded_bytes: downloaded,
                total_bytes,
                percent: 100.0,
                status: format!("Extracting {}...", asset.name),
            },
        );

        let zip_clone = zip_path.clone();
        let dir_clone = dir.clone();
        tauri::async_runtime::spawn_blocking(move || extract_zip_archive(&zip_clone, &dir_clone))
            .await
            .map_err(|e| format!("extraction task failed: {e}"))??;

        let _ = fs::remove_file(&zip_path);
    }

    let binary = find_llama_server_binary(&dir)
        .ok_or_else(|| "llama-server binary not found after archive extraction".to_string())?;

    let _ = app.emit(
        "engine-install-progress",
        EngineInstallProgressEvent {
            stage: "completed".to_string(),
            downloaded_bytes: total_downloaded_all,
            total_bytes: total_bytes_all,
            percent: 100.0,
            status: "Kiln Engine installed".to_string(),
        },
    );

    Ok(binary.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn load_local_gguf(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    model_id: String,
) -> Result<DetectedEngine, String> {
    load_local_gguf_internal(&app, &db, &supervisor, &model_id).await
}

pub async fn ensure_kiln_engine_running(
    app: &AppHandle,
    db: &Database,
    supervisor: &EngineSupervisor,
    requested_model_id: Option<&str>,
    requested_ctx: Option<u32>,
) -> Result<String, String> {
    let desired_ctx = requested_ctx.map(|c| c.clamp(2048, 262144));
    if supervisor.has_active_child() {
        let current_ctx = supervisor.loaded_ctx_size().unwrap_or(32768);
        let (limit,same_model) = {
            let state = supervisor.server.lock().map_err(|_| "engine lock poisoned")?;
            let same = requested_model_id.filter(|id| !id.trim().is_empty()).map_or(true, |id|
                state.loaded_model_id.as_deref()==Some(id) || state.loaded_model_name.as_deref()==Some(id));
            (state.context_limit.unwrap_or(262144),same)
        };
        let needs_larger_ctx = desired_ctx.map(|c| c.min(limit) > current_ctx).unwrap_or(false);
        if same_model && !needs_larger_ctx {
            if let Some(url) = supervisor.active_base_url() {
                return Ok(url);
            }
        }
    }

    let candidate_id = requested_model_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| supervisor.loaded_model_id())
        .or_else(|| supervisor.take_evicted_model_id());

    if let Some(id) = candidate_id {
        match load_local_gguf_with_ctx(app, db, supervisor, &id, desired_ctx).await {
            Ok(engine) => return Ok(engine.base_url),
            Err(err) if desired_ctx.map(|c| c > 32768).unwrap_or(false) => {
                // If huge KV cache (e.g. 256K on 6 GB VRAM) fails to spawn, fall back to 32K.
                if let Ok(engine) =
                    load_local_gguf_with_ctx(app, db, supervisor, &id, Some(32768)).await
                {
                    return Ok(engine.base_url);
                }
                return Err(err);
            }
            Err(err) => return Err(err),
        }
    }

    Err("Kiln Engine is not running. Select a model in the top bar to reload it.".to_string())
}

pub async fn load_local_gguf_internal(
    app: &AppHandle,
    db: &Database,
    supervisor: &EngineSupervisor,
    model_id: &str,
) -> Result<DetectedEngine, String> {
    load_local_gguf_with_ctx(app, db, supervisor, model_id, None).await
}

async fn load_local_gguf_with_ctx(
    app: &AppHandle,
    db: &Database,
    supervisor: &EngineSupervisor,
    model_id: &str,
    ctx_override: Option<u32>,
) -> Result<DetectedEngine, String> {
    let models = installed_with_imports(&app,db)?;
    let model = models
        .into_iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("local model '{model_id}' is not installed"))?;

    let file_path = model
        .file_path
        .as_deref()
        .filter(|p| Path::new(p).is_file())
        .ok_or_else(|| format!("GGUF file missing on disk for model '{}'", model.name))?;

    let dir = engines_dir(&app)?;
    let binary = match find_llama_server_binary(&dir) {
        Some(existing) => existing,
        None => {
            let installed_path = install_kiln_engine(app.clone()).await?;
            PathBuf::from(installed_path)
        }
    };

    // Free VRAM from any previously running local model without cancelling active downloads.
    supervisor.stop_server();

    let port = pick_available_port()?;
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());

    let mut cmd = Command::new(&binary);
    cmd.args([
        "-m",
        file_path,
        "--host",
        "127.0.0.1",
        "--port",
        &port.to_string(),
    ]);

    let mut expert_cfg = LlamaServerExpertConfig::from_db(&db);
    if let Some(ctx) = ctx_override {
        expert_cfg.ctx_size = ctx.clamp(2048, 262144);
    }
    let limit = bounded_context(262144, model.size_bytes, hw.ram_total_mb as u64,
        hw.vram_total_mb.map(|v| v as u64));
    expert_cfg.ctx_size = expert_cfg.ctx_size.min(limit);
    let resolved_ctx = expert_cfg.ctx_size;
    let expert_args = build_llama_server_expert_args(&expert_cfg, hw.vram_total_mb.is_some());
    cmd.args(&expert_args);

    if let Some(mmproj) = model.mmproj_path.as_deref() {
        if Path::new(mmproj).is_file() {
            cmd.args(["--mmproj", mmproj]);
        }
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to start llama-server: {e}"))?;

    let base_url = format!("http://127.0.0.1:{port}/v1");
    {
        let mut guard = supervisor
            .server
            .lock()
            .map_err(|_| "engine supervisor lock poisoned".to_string())?;
        guard.child = Some(child);
        guard.port = Some(port);
        guard.base_url = Some(base_url.clone());
        guard.loaded_model_id = Some(model.id.clone());
        guard.loaded_model_name = Some(model.name.clone());
        guard.loaded_ctx_size = Some(resolved_ctx);
        guard.context_limit = Some(limit);
    }

    let health_url = format!("http://127.0.0.1:{port}/health");
    let client = reqwest::Client::builder().no_proxy()
        .timeout(Duration::from_millis(1000))
        .build()
        .map_err(|e| format!("failed to build health check client: {e}"))?;

    let wait_secs = (45+model.size_bytes.max(0) as u64/100_000_000).min(300);
    let deadline=Instant::now()+Duration::from_secs(wait_secs);
    while Instant::now() < deadline {
        if let Ok(mut guard) = supervisor.server.lock() {
            if guard.port!=Some(port){return Err("Pemuatan model dibatalkan.".into())}
            if let Some(child) = guard.child.as_mut() {
                if let Ok(Some(exit_status)) = child.try_wait() {
                    drop(guard);
                    supervisor.stop_server();
                    return Err(format!(
                        "llama-server exited prematurely with status {exit_status}"
                    ));
                }
            }
        }

        if let Ok(resp) = client.get(&health_url).send().await {
            if resp.status().is_success() {
                return Ok(DetectedEngine {
                    kind: EngineKind::KilnEngine,
                    name: "Kiln Engine (llama-server)".to_string(),
                    base_url,
                    status: EngineStatus::Running,
                    models: vec![model.name],
                });
            }
        }

        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    if supervisor.server.lock().map(|g|g.port==Some(port)).unwrap_or(false){supervisor.stop_server();}
    Err(format!("{} belum siap setelah {wait_secs} detik (konteks {resolved_ctx}). Periksa RAM dan VRAM yang tersedia.",model.name))
}

#[tauri::command]
pub fn unload_kiln_engine(supervisor: State<'_, EngineSupervisor>) -> Result<(), String> {
    supervisor.stop_server();
    Ok(())
}

#[tauri::command]
pub async fn download_gguf_model(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    catalog_id: String,
) -> Result<LocalModelRecord, String> {
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());
    let catalog = load_catalog_with_fit(&hw)?;
    let entry = catalog
        .into_iter()
        .find(|m| m.id == catalog_id)
        .ok_or_else(|| format!("catalog model '{catalog_id}' not found"))?;

    let dir = resolved_models_dir(&app, &db)?;
    let gguf_path = dir.join(format!("{}.gguf", entry.id));
    let cancel_flag = supervisor.register_download(&entry.id)?;
    let hf_token = read_hf_token(&db);

    let download_result = download_resumable_file(
        &app,
        &entry.id,
        &entry.hf_url,
        &gguf_path,
        &cancel_flag,
        hf_token.as_deref(),
        None,
    )
    .await;

    let mut total_bytes = match download_result {
        Ok(bytes) => bytes,
        Err(err) => {
            supervisor.clear_download(&entry.id);
            return Err(err);
        }
    };

    let mut mmproj_path_str: Option<String> = None;
    if let Some(mmproj_url) = entry.mmproj_url.as_deref() {
        let mmproj_file = dir.join(format!("{}.mmproj.gguf", entry.id));
        match download_resumable_file(
            &app,
            &entry.id,
            mmproj_url,
            &mmproj_file,
            &cancel_flag,
            hf_token.as_deref(),
            None,
        )
        .await
        {
            Ok(mmproj_bytes) => {
                total_bytes = total_bytes.saturating_add(mmproj_bytes);
                mmproj_path_str = Some(mmproj_file.to_string_lossy().to_string());
            }
            Err(err) => {
                supervisor.clear_download(&entry.id);
                return Err(err);
            }
        }
    }

    supervisor.clear_download(&entry.id);

    let record = db.upsert_local_model(LocalModelInput {
        id: Some(entry.id.clone()),
        name: entry.name.clone(),
        engine: "kilnEngine".to_string(),
        file_path: Some(gguf_path.to_string_lossy().to_string()),
        mmproj_path: mmproj_path_str,
        size_bytes: total_bytes as i64,
        supports_vision: entry.supports_vision,
        supports_native_tools: entry.supports_native_tools,
        is_uncensored: entry.is_uncensored,
    })?;

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            id: entry.id,
            downloaded_bytes: total_bytes,
            total_bytes,
            percent: 100.0,
            status: "completed".to_string(),
        },
    );

    Ok(record)
}

#[tauri::command]
pub fn cancel_model_download(
    supervisor: State<'_, EngineSupervisor>,
    catalog_id: String,
) -> Result<(), String> {
    supervisor.cancel_download(&catalog_id);
    Ok(())
}

#[derive(Deserialize)]
struct OllamaPullChunk {
    #[serde(default)]
    status: String,
    #[serde(default)]
    completed: u64,
    #[serde(default)]
    total: u64,
    #[serde(default)]
    error: Option<String>,
}

#[tauri::command]
pub async fn pull_ollama_model(
    app: AppHandle,
    supervisor: State<'_, EngineSupervisor>,
    tag: String,
) -> Result<(), String> {
    let cancel_flag = supervisor.register_download(&tag)?;
    let client = reqwest::Client::new();
    let url = format!("{OLLAMA_DEFAULT_URL}/api/pull");

    let response = match client
        .post(&url)
        .json(&serde_json::json!({ "name": tag, "stream": true }))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp,
        Ok(resp) => {
            supervisor.clear_download(&tag);
            return Err(format!("Ollama pull failed with HTTP {}", resp.status()));
        }
        Err(e) => {
            supervisor.clear_download(&tag);
            return Err(format!("Failed to reach Ollama at {OLLAMA_DEFAULT_URL}: {e}"));
        }
    };

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();

    while let Some(chunk_res) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            supervisor.clear_download(&tag);
            let _ = app.emit(
                "download-progress",
                DownloadProgressEvent {
                    id: tag.clone(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0.0,
                    status: "cancelled".to_string(),
                },
            );
            return Err("Ollama pull cancelled".to_string());
        }

        let chunk = match chunk_res {
            Ok(bytes) => bytes,
            Err(e) => {
                supervisor.clear_download(&tag);
                return Err(format!("Ollama pull stream error: {e}"));
            }
        };

        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(newline_idx) = buffer.find('\n') {
            let line = buffer[..newline_idx].trim().to_string();
            buffer.drain(..=newline_idx);
            if line.is_empty() {
                continue;
            }
            if let Ok(parsed) = serde_json::from_str::<OllamaPullChunk>(&line) {
                if let Some(err_msg) = parsed.error.filter(|e| !e.trim().is_empty()) {
                    supervisor.clear_download(&tag);
                    let _ = app.emit(
                        "download-progress",
                        DownloadProgressEvent {
                            id: tag.clone(),
                            downloaded_bytes: parsed.completed,
                            total_bytes: parsed.total,
                            percent: 0.0,
                            status: "failed".to_string(),
                        },
                    );
                    return Err(format!("Ollama pull error: {err_msg}"));
                }
                let percent = if parsed.total > 0 {
                    ((parsed.completed as f64 / parsed.total as f64) * 100.0).min(100.0)
                } else if parsed.status == "success" {
                    100.0
                } else {
                    0.0
                };
                let _ = app.emit(
                    "download-progress",
                    DownloadProgressEvent {
                        id: tag.clone(),
                        downloaded_bytes: parsed.completed,
                        total_bytes: parsed.total,
                        percent,
                        status: if parsed.status == "success" {
                            "completed".to_string()
                        } else {
                            parsed.status
                        },
                    },
                );
            }
        }
    }

    supervisor.clear_download(&tag);
    Ok(())
}

fn is_path_inside_dir(path: &Path, dir: &Path) -> bool {
    let Ok(canon_dir) = dir.canonicalize() else {
        return false;
    };
    let Ok(canon_path) = path.canonicalize() else {
        return false;
    };
    canon_path.starts_with(&canon_dir)
}

fn delete_local_model_record(
    db: &Database,
    supervisor: &EngineSupervisor,
    managed_models_dir: Option<&Path>,
    model_id: &str,
) -> Result<bool, String> {
    let models = db.list_local_models()?;
    let Some(model) = models.into_iter().find(|m| m.id == model_id) else {
        return Ok(false);
    };

    if supervisor.loaded_model_id().as_deref() == Some(model_id) {
        supervisor.stop_server();
    }

    // Never delete user-owned external GGUFs imported via `local-` or files outside managed models/.
    let allow_file_delete = !model.id.starts_with("local-");
    if allow_file_delete {
        if let Some(dir) = managed_models_dir {
            if let Some(path) = model.file_path {
                let p = Path::new(&path);
                if p.is_file() && is_path_inside_dir(p, dir) {
                    let _ = fs::remove_file(p);
                }
            }
            if let Some(mmproj) = model.mmproj_path {
                let p = Path::new(&mmproj);
                if p.is_file() && is_path_inside_dir(p, dir) {
                    let _ = fs::remove_file(p);
                }
            }
        }
    }

    db.delete_local_model(model_id)?;
    Ok(true)
}

#[tauri::command]
pub async fn delete_installed_model(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    model_id: String,
) -> Result<(), String> {
    let managed_dir = resolved_models_dir(&app, &db).ok();
    if delete_local_model_record(&db, &supervisor, managed_dir.as_deref(), &model_id)? {
        return Ok(());
    }

    // Fallback: attempt deletion on local Ollama if the ID is an Ollama tag.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;
    let resp = client
        .delete(format!("{OLLAMA_DEFAULT_URL}/api/delete"))
        .json(&serde_json::json!({ "name": model_id }))
        .send()
        .await
        .map_err(|e| format!("failed to delete model '{model_id}': {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "failed to delete model '{model_id}' (HTTP {})",
            resp.status()
        ));
    }

    Ok(())
}

pub fn parse_hf_repo_id(input: &str) -> Result<String, String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Hugging Face repository URL or ID cannot be empty".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    let without_host = if lower.starts_with("https://") || lower.starts_with("http://") {
        let after_scheme = if lower.starts_with("https://") {
            &trimmed["https://".len()..]
        } else {
            &trimmed["http://".len()..]
        };
        let (host, rest) = after_scheme.split_once('/').ok_or_else(|| {
            format!("Invalid Hugging Face URL '{input}'. Expected https://huggingface.co/owner/repo.")
        })?;
        let host_lower = host.to_ascii_lowercase();
        if !matches!(
            host_lower.as_str(),
            "huggingface.co" | "www.huggingface.co" | "hf.co"
        ) {
            return Err(format!(
                "Unsupported host '{host}'. Only huggingface.co and hf.co URLs are allowed."
            ));
        }
        rest
    } else if trimmed.contains("://") {
        return Err(format!(
            "Unsupported URL scheme in '{input}'. Only huggingface.co HTTPS URLs or 'owner/repo' are allowed."
        ));
    } else if lower.starts_with("huggingface.co/") {
        &trimmed["huggingface.co/".len()..]
    } else if lower.starts_with("www.huggingface.co/") {
        &trimmed["www.huggingface.co/".len()..]
    } else if lower.starts_with("hf.co/") {
        &trimmed["hf.co/".len()..]
    } else {
        trimmed
    };

    let without_query = without_host.split(['?', '#']).next().unwrap_or(without_host);
    let segments: Vec<&str> = without_query
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();

    let (owner, repo) = if segments.first() == Some(&"models") && segments.len() >= 3 {
        (segments[1], segments[2])
    } else if segments.len() >= 2 {
        (segments[0], segments[1])
    } else {
        return Err(format!(
            "Invalid Hugging Face repo '{input}'. Expected 'owner/repo' or a huggingface.co URL."
        ));
    };

    let valid_part = |s: &str| {
        !s.is_empty()
            && !s.starts_with('.')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };

    if !valid_part(owner) || !valid_part(repo) {
        return Err(format!("Invalid Hugging Face repository identifier: '{owner}/{repo}'"));
    }

    Ok(format!("{owner}/{repo}"))
}

pub fn validate_hf_download_url(url: &str) -> Result<(), String> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("https://huggingface.co/") || lower.starts_with("https://hf.co/") {
        Ok(())
    } else {
        Err("Custom GGUF download URL must start with https://huggingface.co/ or https://hf.co/"
            .to_string())
    }
}

fn extract_gguf_quant(filename: &str) -> String {
    let upper = filename.to_ascii_uppercase();
    let known = [
        "IQ1_S", "IQ1_M", "IQ2_XXS", "IQ2_XS", "IQ2_S", "IQ2_M", "IQ3_XXS", "IQ3_XS", "IQ3_S", "IQ3_M",
        "IQ3_M", "IQ4_XS", "IQ4_NL", "Q2_K_S", "Q2_K_L", "Q2_K", "Q3_K_S", "Q3_K_M", "Q3_K_L", "Q4_0",
        "Q4_1", "Q4_K_S", "Q4_K_M", "Q4_K_L", "Q5_0", "Q5_1", "Q5_K_S", "Q5_K_M", "Q6_K", "Q8_0", "BF16",
        "F16", "F32",
    ];
    for q in known {
        if upper.contains(q) {
            return q.to_string();
        }
    }
    "GGUF".to_string()
}

pub fn validate_gguf_header(path: &Path) -> Result<u64, String> {
    if !path.is_file() {
        return Err(format!("GGUF file not found: {}", path.display()));
    }
    let metadata = fs::metadata(path)
        .map_err(|e| format!("Failed to read metadata for {}: {e}", path.display()))?;
    let size = metadata.len();
    if size < 4 {
        return Err(format!("File is too small to be a valid GGUF model: {}", path.display()));
    }
    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open GGUF file {}: {e}", path.display()))?;
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic)
        .map_err(|e| format!("Failed to read GGUF header: {e}"))?;
    if &magic != b"GGUF" {
        return Err(format!(
            "Invalid GGUF header in {}: expected 'GGUF' magic bytes",
            path.display()
        ));
    }
    Ok(size)
}

#[tauri::command]
pub async fn resolve_hf_gguf_files(
    db: State<'_, Database>,
    url_or_repo: String,
) -> Result<Vec<HfGgufFile>, String> {
    hugging_face::resolve(&url_or_repo, read_hf_token(&db).as_deref()).await
}

fn sanitize_model_slug(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

#[tauri::command]
pub async fn download_custom_hf_gguf(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    req: DownloadCustomHfGgufRequest,
) -> Result<LocalModelRecord, String> {
    validate_hf_download_url(&req.download_url)?;
    let token = read_hf_token(&db);
    // Only download the exact repository file that the Hub reports at this revision.
    let file = hugging_face::resolve(&req.download_url, token.as_deref()).await?
        .into_iter().find(|f| f.repo_id == req.repo_id && f.filename == req.filename && f.download_url == req.download_url)
        .ok_or("Pilihan model berubah. Muat ulang daftar berkas.")?;
    let model_id = file.model_id.clone();
    let dir = resolved_models_dir(&app, &db)?;
    let gguf_path = dir.join(format!("{model_id}.gguf"));
    if let Some(existing) = db.list_local_models()?.into_iter().find(|m| m.id == model_id) {
        if existing.file_path.as_deref().is_some_and(|p| Path::new(p).is_file()) {
            return Ok(existing);
        }
    }
    let cancel_flag = supervisor.register_download(&model_id)?;
    let result = download_resumable_file(
        &app, &model_id, &file.download_url, &gguf_path, &cancel_flag, token.as_deref(), Some(&file)
    ).await;
    supervisor.clear_download(&model_id);
    let total_bytes = result?;
    let filename = file.filename.rsplit('/').next().unwrap_or(&file.filename);

    let display_name = req
        .name
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| filename.trim_end_matches(".gguf").to_string());

    let record = db.upsert_local_model(LocalModelInput {
        id: Some(model_id.clone()),
        name: display_name,
        engine: "kilnEngine".to_string(),
        file_path: Some(gguf_path.to_string_lossy().to_string()),
        mmproj_path: None,
        size_bytes: total_bytes as i64,
        supports_vision: false,
        supports_native_tools: true,
        is_uncensored: req.is_uncensored,
    })?;

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            id: model_id,
            downloaded_bytes: total_bytes,
            total_bytes,
            percent: 100.0,
            status: "completed".to_string(),
        },
    );

    Ok(record)
}

#[tauri::command]
pub fn import_local_gguf_file(
    db: State<'_, Database>,
    file_path: String,
    name: Option<String>,
    is_uncensored: bool,
) -> Result<LocalModelRecord, String> {
    let trimmed = file_path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("GGUF file path cannot be empty".to_string());
    }
    let path = Path::new(trimmed);
    let size_bytes = validate_gguf_header(path)?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("local-gguf");
    let display_name = name
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| stem.to_string());
    let model_id = format!("local-{}", sanitize_model_slug(stem));

    db.upsert_local_model(LocalModelInput {
        id: Some(model_id),
        name: display_name,
        engine: "kilnEngine".to_string(),
        file_path: Some(path.to_string_lossy().to_string()),
        mmproj_path: None,
        size_bytes: size_bytes as i64,
        supports_vision: false,
        supports_native_tools: true,
        is_uncensored,
    })
}

fn list_unused_models_impl(
    db: &Database,
    managed_dir: Option<&Path>,
) -> Result<Vec<UnusedModelEntry>, String> {
    let models = db.list_local_models()?;
    let mut entries = Vec::new();
    for model in models {
        // Exclude externally imported user files so cleanup never touches user-owned GGUFs.
        if model.id.starts_with("local-") {
            continue;
        }
        let Some(file_path) = model.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty())
        else {
            continue;
        };
        let path_ref = Path::new(file_path);
        if let Some(dir) = managed_dir {
            if path_ref.exists() && !is_path_inside_dir(path_ref, dir) {
                continue;
            }
        }
        let disk_size = fs::metadata(path_ref).map(|m| m.len()).ok();
        let size_bytes = disk_size.unwrap_or_else(|| model.size_bytes.max(0) as u64);
        entries.push(UnusedModelEntry {
            id: model.id,
            name: model.name,
            file_path: file_path.to_string(),
            size_bytes,
            is_external: false,
        });
    }
    Ok(entries)
}

#[tauri::command]
pub fn list_custom_providers(db: State<'_, Database>) -> Result<Vec<CustomAiProvider>, String> {
    Ok(read_custom_providers(&db))
}

#[tauri::command]
pub fn save_custom_provider(
    db: State<'_, Database>,
    provider: CustomAiProviderInput,
) -> Result<CustomAiProvider, String> {
    validate_custom_provider(&provider.name, &provider.base_url)?;
    let mut providers = read_custom_providers(&db);

    let id = provider
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("provider-{}", uuid::Uuid::new_v4()));

    let record = CustomAiProvider {
        id: id.clone(),
        name: provider.name.trim().to_string(),
        base_url: provider.base_url.trim().trim_end_matches('/').to_string(),
        api_key: provider
            .api_key
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty()),
        enabled: provider.enabled.unwrap_or(true),
    };

    if let Some(existing) = providers.iter_mut().find(|p| p.id == id) {
        *existing = record.clone();
    } else {
        providers.push(record.clone());
    }

    write_custom_providers(&db, &providers)?;
    Ok(record)
}

#[tauri::command]
pub fn delete_custom_provider(db: State<'_, Database>, id: String) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("Provider ID cannot be empty.".to_string());
    }
    let mut providers = read_custom_providers(&db);
    providers.retain(|p| p.id != trimmed);
    write_custom_providers(&db, &providers)
}

#[tauri::command]
pub fn list_unused_models(
    app: AppHandle,
    db: State<'_, Database>,
) -> Result<Vec<UnusedModelEntry>, String> {
    let managed_dir = resolved_models_dir(&app, &db).ok();
    list_unused_models_impl(&db, managed_dir.as_deref())
}

#[tauri::command]
pub fn get_storage_info(
    app: AppHandle,
    db: State<'_, Database>,
    comfy: State<'_, crate::media::ComfyUiSupervisor>,
) -> Result<StorageInfo, String> {
    let active_models_dir = resolved_models_dir(&app, &db)?;
    let unused = list_unused_models_impl(&db, Some(&active_models_dir))?;
    let total_models_bytes = unused.iter().map(|m| m.size_bytes).sum();
    let custom_models_dir = db
        .get_setting(STORAGE_MODELS_DIR_KEY)?
        .unwrap_or_default()
        .trim()
        .to_string();
    let media_dir = comfy.storage_dir(&db);

    Ok(StorageInfo {
        models_dir: active_models_dir.to_string_lossy().to_string(),
        media_dir: media_dir.to_string_lossy().to_string(),
        total_models_bytes,
        custom_models_dir,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::process::Command;

    #[test]
    fn test_catalog_parses_and_marks_uncensored_models() {
        let hw = HardwareTelemetry {
            cpu_name: "Test CPU".to_string(),
            ram_total_mb: 16384,
            ram_used_mb: 4096,
            gpu_name: Some("NVIDIA GeForce RTX 4050".to_string()),
            vram_total_mb: Some(6144),
            vram_used_mb: Some(512),
        };
        let catalog = load_catalog_with_fit(&hw).expect("catalog should parse");
        assert!(catalog.len() >= 6, "expected at least 6 catalog models");
        assert!(catalog.iter().all(|m| m.size_mb > 0));
        let uncensored_count = catalog.iter().filter(|m| m.is_uncensored).count();
        assert!(
            uncensored_count >= 2,
            "expected at least 2 uncensored models, found {uncensored_count}"
        );
    }

    #[tokio::test]
    async fn test_probe_unreachable_engine_returns_offline_gracefully() {
        // Bind and immediately drop a local port so nothing is listening on it.
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let port = listener.local_addr().expect("local addr").port();
        drop(listener);

        let url = format!("http://127.0.0.1:{port}");
        let result = probe_engine_url(EngineKind::Ollama, "Ollama", &url).await;
        assert_eq!(result.status, EngineStatus::Offline);
        assert!(result.models.is_empty());
    }

    #[test]
    fn test_supervisor_shutdown_clears_child_handle() {
        let supervisor = EngineSupervisor::new();

        #[cfg(target_os = "windows")]
        let child = {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            Command::new("powershell")
                .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .expect("spawn sleep child")
        };

        #[cfg(not(target_os = "windows"))]
        let child = Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn sleep child");

        supervisor.store_child_for_test(child);
        assert!(supervisor.has_active_child());

        supervisor.shutdown_all();
        assert!(!supervisor.has_active_child());
    }

    #[test]
    fn test_stop_server_preserves_active_download_flags() {
        let supervisor = EngineSupervisor::new();

        #[cfg(target_os = "windows")]
        let child = {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            Command::new("powershell")
                .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .expect("spawn sleep child")
        };

        #[cfg(not(target_os = "windows"))]
        let child = Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn sleep child");

        supervisor.store_child_for_test(child);
        let dl_flag = supervisor.register_download("qwen3-coder-8b").unwrap();

        supervisor.stop_server();
        assert!(!supervisor.has_active_child());
        assert!(
            !dl_flag.load(Ordering::SeqCst),
            "stop_server must not cancel active downloads"
        );

        supervisor.shutdown_all();
        assert!(
            dl_flag.load(Ordering::SeqCst),
            "shutdown_all must cancel active downloads"
        );
    }

    #[test]
    fn test_parse_hf_repo_id_and_validate_gguf_header() {
        assert_eq!(
            parse_hf_repo_id("https://huggingface.co/bartowski/Llama-3.1-8B-GGUF/tree/main")
                .expect("tree url"),
            "bartowski/Llama-3.1-8B-GGUF"
        );
        assert_eq!(
            parse_hf_repo_id(
                "https://huggingface.co/Qwen/Qwen3-8B-GGUF/blob/main/Qwen3-8B-Q4_K_M.gguf"
            )
            .expect("blob url"),
            "Qwen/Qwen3-8B-GGUF"
        );
        assert_eq!(
            parse_hf_repo_id("bartowski/Llama-3.1-8B-GGUF").expect("raw repo id"),
            "bartowski/Llama-3.1-8B-GGUF"
        );
        assert_eq!(
            parse_hf_repo_id("HTTPS://HUGGINGFACE.CO/bartowski/Llama-3.1-8B-GGUF/tree/main")
                .expect("uppercase scheme and host"),
            "bartowski/Llama-3.1-8B-GGUF"
        );
        assert_eq!(
            parse_hf_repo_id("https://hf.co/Qwen/Qwen3-8B-GGUF").expect("hf.co url"),
            "Qwen/Qwen3-8B-GGUF"
        );
        assert!(parse_hf_repo_id("not-a-valid-repo").is_err());
        assert!(parse_hf_repo_id("https://github.com/owner/repo").is_err());
        assert!(parse_hf_repo_id("https://evil.com/foo/bar").is_err());
        assert!(parse_hf_repo_id("HTTP://example.com/a/b").is_err());

        assert!(validate_hf_download_url(
            "https://huggingface.co/bartowski/Llama-3.1-8B-GGUF/resolve/main/model.gguf"
        )
        .is_ok());
        assert!(validate_hf_download_url("https://hf.co/owner/repo/resolve/main/a.gguf").is_ok());
        assert!(validate_hf_download_url("https://evil.com/model.gguf").is_err());
        assert!(validate_hf_download_url("http://huggingface.co/a/b/resolve/main/a.gguf").is_err());

        let dir = std::env::temp_dir().join(format!("kiln-gguf-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");
        let valid_path = dir.join("valid.gguf");
        let invalid_path = dir.join("invalid.gguf");
        fs::write(&valid_path, b"GGUF\x03\x00\x00\x00extra-bytes").expect("write valid gguf");
        fs::write(&invalid_path, b"NOPE\x00\x00\x00\x00").expect("write invalid gguf");

        let size = validate_gguf_header(&valid_path).expect("valid gguf header");
        assert_eq!(size, 19);
        assert!(validate_gguf_header(&invalid_path).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_delete_local_imported_model_preserves_external_file() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let supervisor = EngineSupervisor::new();
        let root = std::env::temp_dir().join(format!("kiln-del-test-{}", uuid::Uuid::new_v4()));
        let managed_dir = root.join("models");
        let external_dir = root.join("user-models");
        fs::create_dir_all(&managed_dir).expect("create managed dir");
        fs::create_dir_all(&external_dir).expect("create external dir");

        let external_file = external_dir.join("my-custom.gguf");
        fs::write(&external_file, b"GGUF\x03\x00\x00\x00user-owned").expect("write external gguf");
        let imported = db
            .upsert_local_model(LocalModelInput {
                id: Some("local-my-custom".to_string()),
                name: "My Custom".to_string(),
                engine: "kilnEngine".to_string(),
                file_path: Some(external_file.to_string_lossy().to_string()),
                mmproj_path: None,
                size_bytes: 18,
                supports_vision: false,
                supports_native_tools: true,
                is_uncensored: false,
            })
            .expect("upsert imported model");

        let managed_file = managed_dir.join("hf-managed.gguf");
        fs::write(&managed_file, b"GGUF\x03\x00\x00\x00managed").expect("write managed gguf");
        let managed = db
            .upsert_local_model(LocalModelInput {
                id: Some("hf-managed".to_string()),
                name: "Managed HF".to_string(),
                engine: "kilnEngine".to_string(),
                file_path: Some(managed_file.to_string_lossy().to_string()),
                mmproj_path: None,
                size_bytes: 15,
                supports_vision: false,
                supports_native_tools: true,
                is_uncensored: false,
            })
            .expect("upsert managed model");

        let removed_ext =
            delete_local_model_record(&db, &supervisor, Some(&managed_dir), &imported.id)
                .expect("remove imported model");
        assert!(removed_ext);
        assert!(
            external_file.is_file(),
            "external user-owned .gguf must NOT be deleted from disk"
        );

        let removed_managed =
            delete_local_model_record(&db, &supervisor, Some(&managed_dir), &managed.id)
                .expect("delete managed model");
        assert!(removed_managed);
        assert!(
            !managed_file.exists(),
            "managed .gguf inside models_dir should be deleted from disk"
        );
        assert!(db.list_local_models().expect("list models").is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_validate_custom_provider() {
        assert!(validate_custom_provider("vLLM Local", "http://localhost:8000/v1").is_ok());
        assert!(validate_custom_provider("Remote Gateway", "https://api.example.com/v1").is_ok());
        assert!(validate_custom_provider("", "http://localhost:8000/v1").is_err());
        assert!(validate_custom_provider("   ", "http://localhost:8000/v1").is_err());
        assert!(validate_custom_provider("Bad Scheme", "ftp://localhost:8000/v1").is_err());
        assert!(validate_custom_provider("Missing Host", "http://").is_err());
    }

    #[test]
    fn test_build_llama_server_expert_args() {
        let default_cfg = LlamaServerExpertConfig::default();
        let gpu_args = build_llama_server_expert_args(&default_cfg, true);
        assert_eq!(
            gpu_args,
            vec![
                "-c",
                "32768",
                "-np",
                "1",
                "-ngl",
                "auto",
                "-fa",
                "on",
                "-ctk",
                "q8_0",
                "-ctv",
                "q8_0"
            ]
        );

        let cpu_args = build_llama_server_expert_args(&default_cfg, false);
        assert_eq!(
            cpu_args,
            vec!["-c", "32768", "-np", "1", "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0"]
        );

        let custom_cfg = LlamaServerExpertConfig {
            gpu_layers: 24,
            threads: 8,
            flash_attn: false,
            ctx_size: 65536,
        };
        let custom_args = build_llama_server_expert_args(&custom_cfg, true);
        assert_eq!(
            custom_args,
            vec!["-c", "65536", "-np", "1", "-ngl", "24", "-t", "8"]
        );
    }

    #[test]
    fn test_list_unused_models_excludes_external_files() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let root = std::env::temp_dir().join(format!("kiln-unused-test-{}", std::process::id()));
        let managed_dir = root.join("models");
        let external_dir = root.join("external");
        fs::create_dir_all(&managed_dir).expect("create managed dir");
        fs::create_dir_all(&external_dir).expect("create external dir");

        let ext_path = external_dir.join("user-owned.gguf");
        fs::write(&ext_path, b"GGUF123456").expect("write external file");
        db.upsert_local_model(LocalModelInput {
            id: Some("local-user-owned".to_string()),
            name: "User Owned".to_string(),
            engine: "kilnEngine".to_string(),
            file_path: Some(ext_path.to_string_lossy().to_string()),
            mmproj_path: None,
            size_bytes: 10,
            supports_vision: false,
            supports_native_tools: true,
            is_uncensored: false,
        })
        .expect("insert external");

        let managed_path = managed_dir.join("qwen-3b.gguf");
        fs::write(&managed_path, b"GGUF1234567890").expect("write managed file");
        db.upsert_local_model(LocalModelInput {
            id: Some("qwen-3b".to_string()),
            name: "Qwen 3B".to_string(),
            engine: "kilnEngine".to_string(),
            file_path: Some(managed_path.to_string_lossy().to_string()),
            mmproj_path: None,
            size_bytes: 14,
            supports_vision: false,
            supports_native_tools: true,
            is_uncensored: false,
        })
        .expect("insert managed");

        let unused = list_unused_models_impl(&db, Some(&managed_dir)).expect("list unused");
        assert_eq!(unused.len(), 1);
        assert_eq!(unused[0].id, "qwen-3b");
        assert!(!unused[0].is_external);
        assert_eq!(unused[0].size_bytes, 14);

        let _ = fs::remove_dir_all(&root);
    }
}

fn bounded_context(request:u32,bytes:i64,ram:u64,vram:Option<u64>)->u32{
    let mib=bytes.max(0) as u64/1048576;
    let gpu=vram.unwrap_or(0);
    if ram>0 && mib*4>=ram*3 && gpu<mib {request.min(4096)}
    else if gpu<=8192 && ram<=24576 {request.min(32768)}
    else {request}
}

#[cfg(all(test,windows))]
mod installed_probe;

/// Recover a stopped local service even when the tray app is still running.
pub(crate) async fn ensure_local_ollama()->Result<(),String>{
 static START:tokio::sync::Mutex<()>=tokio::sync::Mutex::const_new(());
 let _guard=START.lock().await;
 let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(2)).build().map_err(|e|e.to_string())?;
 let ready=||async{client.get("http://127.0.0.1:11434/api/version").send().await.is_ok_and(|r|r.status().is_success())};
 if ready().await{return Ok(())}
 #[cfg(windows)]
 {
 use std::os::windows::process::CommandExt;
 let exe=PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Lokasi Ollama tidak ditemukan.")?).join("Programs/Ollama/ollama.exe");
 let mut child=Command::new(exe).arg("serve").env("OLLAMA_HOST","127.0.0.1:11434").creation_flags(0x08000000)
 .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e|format!("Gagal menjalankan Ollama lokal. {e}"))?;
 for _ in 0..40{
 tokio::time::sleep(Duration::from_millis(300)).await;
 if ready().await{return Ok(())}
 if matches!(child.try_wait(),Ok(Some(_))){break}
 }
 }
 Err("Ollama lokal belum siap di port 11434.".into())
}

pub(crate) fn installed_with_imports(app:&AppHandle,db:&Database)->Result<Vec<crate::db::LocalModelRecord>,String>{
    let mut models=db.list_local_models()?;
    let dir=app.path().app_data_dir().map_err(|e|e.to_string())?.join("models");
    for (id,name) in [("qwen3-vl-8b","Qwen3-VL 8B"),("qwen-3-5-4b-abliterated","Qwen 3.5 4B Abliterated")]{
        let file=dir.join(format!("{id}.gguf"));
        let proj=file.with_extension("mmproj.gguf");
        if !file.is_file() || !proj.is_file() || models.iter().any(|m|m.id==id || m.file_path.as_deref().is_some_and(|p|Path::new(p)==file)){continue}
        models.push(crate::db::LocalModelRecord{
            id:id.into(),name:name.into(),engine:"kilnEngine".into(),
            size_bytes:[&file,&proj].iter().filter_map(|p|p.metadata().ok()).map(|m|m.len() as i64).sum(),
            file_path:Some(file.to_string_lossy().into_owned()),mmproj_path:Some(proj.to_string_lossy().into_owned()),
            supports_vision:true,supports_native_tools:true,is_uncensored:id.ends_with("abliterated"),created_at:0
        });
    }
    Ok(models)
}
