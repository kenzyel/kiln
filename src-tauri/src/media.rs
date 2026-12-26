use crate::db::{
    Database, InsertStudioGenerationInput, StudioCharacterRecord, StudioGenerationRecord,
};
use crate::engine::{unload_ollama_models, EngineSupervisor};
use crate::hardware::{compute_vram_fit, probe_hardware, FitStatus, HardwareTelemetry};
use crate::workflow::{
    build_workflow, find_missing_nodes, required_nodes_for_request, WorkflowRequest,
};
use crate::MediaEngine;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use tokio_tungstenite::tungstenite::Message as WsMessage;
use uuid::Uuid;

const MEDIA_CATALOG_JSON: &str = include_str!("../resources/media_catalog.json");
const COMFY_DEFAULT_URL: &str = "http://127.0.0.1:8188";
const OLLAMA_DEFAULT_URL: &str = "http://127.0.0.1:11434";
const PROBE_TIMEOUT_MS: u64 = 3000;
const FREE_VRAM_TIMEOUT_MS: u64 = 2000;
const STUDIO_STORAGE_DIR_KEY: &str = "studio_storage_dir";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ComfyStatusKind {
    ExternalRunning,
    ManagedRunning,
    InstalledStopped,
    NotInstalled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ComfyUiStatus {
    pub status: ComfyStatusKind,
    pub base_url: String,
    pub is_managed: bool,
    pub install_dir: String,
    pub vram_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaArtifact {
    pub url: String,
    pub target_subdir: String,
    pub filename: String,
    pub size_mb: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMediaCatalogEntry {
    id: String,
    name: String,
    lane: String,
    description: String,
    total_size_mb: u64,
    is_uncensored: bool,
    required_nodes: Vec<String>,
    artifacts: Vec<MediaArtifact>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaCatalogEntry {
    pub id: String,
    pub name: String,
    pub lane: String,
    pub description: String,
    pub total_size_mb: u64,
    pub is_uncensored: bool,
    pub required_nodes: Vec<String>,
    pub artifacts: Vec<MediaArtifact>,
    pub fit_status: FitStatus,
    #[serde(default)]
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfyInstallProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub status: String,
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

#[derive(Default)]
struct ManagedComfyState {
    child: Option<Child>,
    vram_mode: String,
}

pub struct ComfyUiSupervisor {
    default_base_dir: PathBuf,
    state: Mutex<ManagedComfyState>,
    downloads: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl MediaEngine for ComfyUiSupervisor {}

impl Drop for ComfyUiSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct PortableLayout {
    work_dir: PathBuf,
    python_exe: PathBuf,
    main_py: PathBuf,
}

fn migrate_legacy_comfy_models(legacy_dir: &Path, active_dir: &Path) {
    let Ok(subdirs) = fs::read_dir(legacy_dir) else {
        return;
    };
    for subdir_entry in subdirs.flatten() {
        let src_sub = subdir_entry.path();
        if !src_sub.is_dir() {
            continue;
        }
        let dst_sub = active_dir.join(subdir_entry.file_name());
        let Ok(files) = fs::read_dir(&src_sub) else {
            continue;
        };
        for file_entry in files.flatten() {
            let src_file = file_entry.path();
            if !src_file.is_file() {
                continue;
            }
            let file_name = file_entry.file_name();
            if file_name.to_string_lossy().ends_with(".part") {
                continue;
            }
            if fs::create_dir_all(&dst_sub).is_err() {
                continue;
            }
            let dst_file = dst_sub.join(&file_name);
            let stale_part = dst_sub.join(format!("{}.part", file_name.to_string_lossy()));
            if stale_part.is_file() {
                let _ = fs::remove_file(&stale_part);
            }
            if !dst_file.is_file() {
                let _ = fs::rename(&src_file, &dst_file);
            }
        }
        let _ = fs::remove_dir(&src_sub);
    }
    let _ = fs::remove_dir(legacy_dir);
}

fn find_portable_layout(comfy_dir: &Path) -> Option<PortableLayout> {
    let candidates = [
        comfy_dir.to_path_buf(),
        comfy_dir.join("ComfyUI_windows_portable"),
    ];
    for base in candidates {
        let python_exe = base.join("python_embeded").join("python.exe");
        let main_py = base.join("ComfyUI").join("main.py");
        if python_exe.is_file() && main_py.is_file() {
            return Some(PortableLayout {
                work_dir: base,
                python_exe,
                main_py,
            });
        }
    }
    None
}

fn select_vram_flag(hw: &HardwareTelemetry) -> (&'static str, &'static str) {
    match hw.vram_total_mb {
        None => ("--cpu", "cpu"),
        Some(vram) if vram <= 6144 => ("--lowvram", "lowvram"),
        Some(_) => ("--normalvram", "normalvram"),
    }
}

fn select_comfy_portable_asset(assets: &[GithubAsset], has_nvidia: bool) -> Option<&GithubAsset> {
    let archives: Vec<&GithubAsset> = assets
        .iter()
        .filter(|a| {
            let lower = a.name.to_lowercase();
            lower.ends_with(".7z") && lower.contains("windows_portable")
        })
        .collect();

    if has_nvidia {
        if let Some(nvidia_cu12) = archives.iter().find(|a| {
            let lower = a.name.to_lowercase();
            lower.contains("nvidia") && (lower.contains("cu12") || lower.contains("12."))
        }) {
            return Some(*nvidia_cu12);
        }
        if let Some(nvidia) = archives
            .iter()
            .find(|a| a.name.to_lowercase().contains("nvidia"))
        {
            return Some(*nvidia);
        }
    }

    archives
        .iter()
        .find(|a| a.name.to_lowercase().contains("nvidia"))
        .or_else(|| archives.first())
        .copied()
}

fn parse_comfy_expanded_7z_assets(html: &str) -> Vec<GithubAsset> {
    let mut assets = Vec::new();
    let mut search = html;
    while let Some(pos) = search.find("/releases/download/") {
        let before = &search[..pos];
        let start = before
            .rfind(['"', '\'', '<', '>', ' ', '\n', '\r'])
            .map(|i| i + 1)
            .unwrap_or(0);
        let candidate_start = &search[start..];
        let end = candidate_start
            .find(['"', '\'', '<', '>', ' ', '\n', '\r'])
            .unwrap_or(candidate_start.len());
        let rel_path = &candidate_start[..end];
        if rel_path.starts_with('/')
            && rel_path.to_ascii_lowercase().ends_with(".7z")
            && rel_path.to_ascii_lowercase().contains("comfyui")
        {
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
        search = &search[pos + "/releases/download/".len()..];
    }
    assets
}

fn fallback_comfy_release_assets() -> Vec<GithubAsset> {
    const PINNED_TAG: &str = "v0.49.0";
    let names = [
        "ComfyUI_windows_portable_nvidia_cu126.7z",
        "ComfyUI_windows_portable_nvidia.7z",
        "ComfyUI_windows_portable_amd.7z",
    ];
    names
        .into_iter()
        .map(|name| GithubAsset {
            name: name.to_string(),
            browser_download_url: format!(
                "https://github.com/Comfy-Org/ComfyUI/releases/download/{PINNED_TAG}/{name}"
            ),
        })
        .collect()
}

async fn resolve_comfy_release_assets(client: &reqwest::Client) -> Result<Vec<GithubAsset>, String> {
    // Resolve via github.com redirect + expanded_assets first to avoid api.github.com 403 rate limits.
    if let Ok(resp) = client
        .get("https://github.com/Comfy-Org/ComfyUI/releases/latest")
        .send()
        .await
    {
        if resp.status().is_success() {
            let final_url = resp.url().as_str().to_string();
            if let Some(tag) = final_url.rsplit('/').next().filter(|t| !t.is_empty()) {
                let expanded_url = format!(
                    "https://github.com/Comfy-Org/ComfyUI/releases/expanded_assets/{tag}"
                );
                if let Ok(asset_resp) = client.get(&expanded_url).send().await {
                    if asset_resp.status().is_success() {
                        if let Ok(asset_html) = asset_resp.text().await {
                            let parsed = parse_comfy_expanded_7z_assets(&asset_html);
                            if !parsed.is_empty() {
                                return Ok(parsed);
                            }
                        }
                    }
                }
            }
        }
    }

    if let Ok(resp) = client
        .get("https://api.github.com/repos/Comfy-Org/ComfyUI/releases/latest")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(release) = resp.json::<GithubRelease>().await {
                if !release.assets.is_empty() {
                    return Ok(release.assets);
                }
            }
        }
    }

    Ok(fallback_comfy_release_assets())
}

fn extract_7z_archive(archive_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let archive_str = archive_path.to_string_lossy().to_string();
    let dest_str = dest_dir.to_string_lossy().to_string();

    let seven_zip_candidates = [
        "7z",
        r"C:\Program Files\7-Zip\7z.exe",
        r"C:\Program Files (x86)\7-Zip\7z.exe",
    ];

    for bin in seven_zip_candidates {
        let mut cmd = Command::new(bin);
        cmd.args(["x", &archive_str, &format!("-o{dest_str}"), "-y"]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(status) = cmd.status() {
            if status.success() {
                return Ok(());
            }
        }
    }

    // Windows 10/11 bsdtar supports .7z archives via libarchive as a zero-dependency fallback.
    let mut tar_cmd = Command::new("tar");
    tar_cmd.args(["-xf", &archive_str, "-C", &dest_str]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        tar_cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(status) = tar_cmd.status() {
        if status.success() {
            return Ok(());
        }
    }

    Err(format!(
        "Unable to extract '{}'. Install 7-Zip (https://www.7-zip.org/) or extract the archive manually into '{}'.",
        archive_path.display(),
        dest_dir.display()
    ))
}

async fn probe_comfy_http(base_url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .build()
    else {
        return false;
    };
    let url = format!("{}/system_stats", base_url.trim_end_matches('/'));
    matches!(client.get(&url).send().await, Ok(resp) if resp.status().is_success())
}

impl ComfyUiSupervisor {
    pub fn new(default_base_dir: PathBuf) -> Self {
        Self {
            default_base_dir,
            state: Mutex::new(ManagedComfyState::default()),
            downloads: Mutex::new(HashMap::new()),
        }
    }

    pub fn storage_dir(&self, db: &Database) -> PathBuf {
        if let Ok(Some(custom)) = db.get_setting(STUDIO_STORAGE_DIR_KEY) {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        self.default_base_dir.clone()
    }

    pub fn comfy_dir(&self, db: &Database) -> PathBuf {
        self.storage_dir(db).join("comfyui")
    }

    pub fn outputs_dir(&self, db: &Database) -> PathBuf {
        self.storage_dir(db).join("outputs")
    }

    pub fn comfy_models_dir(&self, db: &Database) -> PathBuf {
        let install_dir = self.comfy_dir(db);
        if let Some(layout) = find_portable_layout(&install_dir) {
            let active_dir = layout.work_dir.join("ComfyUI").join("models");
            let legacy_dir = install_dir.join("ComfyUI").join("models");
            if legacy_dir != active_dir && legacy_dir.is_dir() {
                migrate_legacy_comfy_models(&legacy_dir, &active_dir);
            }
            active_dir
        } else {
            install_dir.join("ComfyUI").join("models")
        }
    }

    pub fn loras_dir(&self, db: &Database) -> PathBuf {
        self.comfy_models_dir(db).join("loras")
    }

    pub fn comfy_custom_nodes_dir(&self, db: &Database) -> PathBuf {
        let install_dir = self.comfy_dir(db);
        if let Some(layout) = find_portable_layout(&install_dir) {
            layout.work_dir.join("ComfyUI").join("custom_nodes")
        } else {
            install_dir.join("ComfyUI").join("custom_nodes")
        }
    }

    fn register_download(&self, catalog_id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut guard = self
            .downloads
            .lock()
            .map_err(|_| "media download registry lock poisoned".to_string())?;
        if guard.contains_key(catalog_id) {
            return Err(format!("Download already in progress for {catalog_id}"));
        }
        let flag = Arc::new(AtomicBool::new(false));
        guard.insert(catalog_id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    fn clear_download(&self, catalog_id: &str) {
        if let Ok(mut guard) = self.downloads.lock() {
            guard.remove(catalog_id);
        }
    }

    pub fn cancel_media_download(&self, catalog_id: &str) {
        if let Ok(guard) = self.downloads.lock() {
            if let Some(flag) = guard.get(catalog_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn base_url(&self) -> String {
        COMFY_DEFAULT_URL.to_string()
    }

    pub fn has_active_child(&self) -> bool {
        self.state
            .lock()
            .map(|guard| guard.child.is_some())
            .unwrap_or(false)
    }

    pub async fn probe_status(&self, db: &Database) -> ComfyUiStatus {
        let install_dir = self.comfy_dir(db);
        let install_dir_str = install_dir.to_string_lossy().to_string();

        if let Ok(mut guard) = self.state.lock() {
            if let Some(child) = guard.child.as_mut() {
                match child.try_wait() {
                    Ok(None) => {
                        let vram_mode = if guard.vram_mode.is_empty() {
                            "lowvram".to_string()
                        } else {
                            guard.vram_mode.clone()
                        };
                        return ComfyUiStatus {
                            status: ComfyStatusKind::ManagedRunning,
                            base_url: COMFY_DEFAULT_URL.to_string(),
                            is_managed: true,
                            install_dir: install_dir_str,
                            vram_mode,
                        };
                    }
                    Ok(Some(_)) | Err(_) => {
                        guard.child = None;
                        guard.vram_mode.clear();
                    }
                }
            }
        }

        if probe_comfy_http(COMFY_DEFAULT_URL).await {
            return ComfyUiStatus {
                status: ComfyStatusKind::ExternalRunning,
                base_url: COMFY_DEFAULT_URL.to_string(),
                is_managed: false,
                install_dir: install_dir_str,
                vram_mode: "external".to_string(),
            };
        }

        let status = if find_portable_layout(&install_dir).is_some() {
            ComfyStatusKind::InstalledStopped
        } else {
            ComfyStatusKind::NotInstalled
        };

        ComfyUiStatus {
            status,
            base_url: COMFY_DEFAULT_URL.to_string(),
            is_managed: false,
            install_dir: install_dir_str,
            vram_mode: String::new(),
        }
    }

    pub async fn install_portable(
        &self,
        app: &AppHandle,
        db: &Database,
    ) -> Result<ComfyUiStatus, String> {
        let dir = self.comfy_dir(db);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("failed to create ComfyUI directory '{}': {e}", dir.display()))?;

        // Already extracted locally: never re-download or hit GitHub API.
        if find_portable_layout(&dir).is_some() {
            let _ = app.emit(
                "comfy-install-progress",
                ComfyInstallProgressEvent {
                    stage: "completed".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 100.0,
                    status: "ComfyUI Portable is already installed".to_string(),
                },
            );
            return Ok(self.probe_status(db).await);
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
            "comfy-install-progress",
            ComfyInstallProgressEvent {
                stage: "fetching-release".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0.0,
                status: "Resolving latest ComfyUI Windows Portable release...".to_string(),
            },
        );

        let client = reqwest::Client::builder()
            .user_agent("Kiln-Studio/0.2")
            .build()
            .map_err(|e| format!("failed to build HTTP client: {e}"))?;

        let release_assets = resolve_comfy_release_assets(&client).await?;
        let asset = select_comfy_portable_asset(&release_assets, has_nvidia)
            .ok_or_else(|| "no Windows Portable .7z asset found in latest ComfyUI release".to_string())?;

        let archive_path = dir.join(&asset.name);
        let response = client
            .get(&asset.browser_download_url)
            .send()
            .await
            .map_err(|e| format!("failed to download ComfyUI portable archive: {e}"))?
            .error_for_status()
            .map_err(|e| format!("ComfyUI archive download failed: {e}"))?;

        let total_bytes = response.content_length().unwrap_or(0);
        let mut downloaded = 0u64;
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&archive_path)
            .map_err(|e| format!("failed to create archive file: {e}"))?;

        let mut stream = response.bytes_stream();
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("error downloading ComfyUI archive: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("error writing ComfyUI archive: {e}"))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);

            if last_emit.elapsed() >= Duration::from_millis(150) {
                let percent = if total_bytes > 0 {
                    ((downloaded as f64 / total_bytes as f64) * 100.0).min(100.0)
                } else {
                    0.0
                };
                let _ = app.emit(
                    "comfy-install-progress",
                    ComfyInstallProgressEvent {
                        stage: "downloading".to_string(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent,
                        status: format!("Downloading {}...", asset.name),
                    },
                );
                last_emit = Instant::now();
            }
        }
        file.flush()
            .map_err(|e| format!("failed to flush ComfyUI archive: {e}"))?;
        drop(file);

        let _ = app.emit(
            "comfy-install-progress",
            ComfyInstallProgressEvent {
                stage: "extracting".to_string(),
                downloaded_bytes: downloaded,
                total_bytes,
                percent: 100.0,
                status: format!("Extracting {}...", asset.name),
            },
        );

        let archive_clone = archive_path.clone();
        let dir_clone = dir.clone();
        tauri::async_runtime::spawn_blocking(move || extract_7z_archive(&archive_clone, &dir_clone))
            .await
            .map_err(|e| format!("extraction task failed: {e}"))??;

        let _ = fs::remove_file(&archive_path);

        if find_portable_layout(&dir).is_none() {
            return Err(format!(
                "ComfyUI portable files (python_embeded/python.exe and ComfyUI/main.py) not found in '{}' after extraction",
                dir.display()
            ));
        }

        let _ = app.emit(
            "comfy-install-progress",
            ComfyInstallProgressEvent {
                stage: "completed".to_string(),
                downloaded_bytes: downloaded,
                total_bytes,
                percent: 100.0,
                status: "ComfyUI Portable installed".to_string(),
            },
        );

        Ok(self.probe_status(db).await)
    }

    async fn spawn_comfy_with_flag(
        &self,
        layout: &PortableLayout,
        install_dir: &Path,
        vram_flag: &str,
        vram_mode: &str,
    ) -> Result<ComfyUiStatus, String> {
        let mut cmd = Command::new(&layout.python_exe);
        cmd.current_dir(&layout.work_dir)
            .args([
                "-s",
                &layout.main_py.to_string_lossy(),
                "--windows-standalone-build",
                "--disable-auto-launch",
                "--listen",
                "127.0.0.1",
                "--port",
                "8188",
                vram_flag,
            ])
            .stdin(Stdio::null())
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
            .map_err(|e| format!("failed to launch ComfyUI Portable: {e}"))?;

        {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| "ComfyUI supervisor lock poisoned".to_string())?;
            guard.child = Some(child);
            guard.vram_mode = vram_mode.to_string();
        }

        // First launch on Windows initializes PyTorch and Alembic DB, which can take 60-150s.
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline {
            if let Ok(mut guard) = self.state.lock() {
                if let Some(child) = guard.child.as_mut() {
                    if let Ok(Some(exit_status)) = child.try_wait() {
                        drop(guard);
                        self.stop_managed();
                        return Err(format!(
                            "ComfyUI exited prematurely with status {exit_status}"
                        ));
                    }
                }
            }

            if probe_comfy_http(COMFY_DEFAULT_URL).await {
                return Ok(ComfyUiStatus {
                    status: ComfyStatusKind::ManagedRunning,
                    base_url: COMFY_DEFAULT_URL.to_string(),
                    is_managed: true,
                    install_dir: install_dir.to_string_lossy().to_string(),
                    vram_mode: vram_mode.to_string(),
                });
            }

            tokio::time::sleep(Duration::from_millis(400)).await;
        }

        self.stop_managed();
        Err("timed out waiting for ComfyUI /system_stats health check".to_string())
    }

    pub async fn start_managed(
        &self,
        db: &Database,
        hw: &HardwareTelemetry,
    ) -> Result<ComfyUiStatus, String> {
        let current = self.probe_status(db).await;
        if matches!(
            current.status,
            ComfyStatusKind::ManagedRunning | ComfyStatusKind::ExternalRunning
        ) {
            return Ok(current);
        }

        let install_dir = self.comfy_dir(db);
        let layout = find_portable_layout(&install_dir).ok_or_else(|| {
            format!(
                "ComfyUI Portable is not installed in '{}'. Install it first.",
                install_dir.display()
            )
        })?;

        let (vram_flag, vram_mode) = select_vram_flag(hw);
        match self
            .spawn_comfy_with_flag(&layout, &install_dir, vram_flag, vram_mode)
            .await
        {
            Ok(status) => Ok(status),
            Err(gpu_err) if vram_flag != "--cpu" => {
                // Automatic CPU fallback when PyTorch CUDA runtime is newer than the installed NVIDIA driver (e.g. cu130 on 56x drivers).
                self.spawn_comfy_with_flag(&layout, &install_dir, "--cpu", "cpu-fallback")
                    .await
                    .map_err(|cpu_err| {
                        format!(
                            "ComfyUI GPU launch failed ({gpu_err}) and CPU fallback also failed ({cpu_err}). Updating your NVIDIA driver enables full GPU acceleration."
                        )
                    })
            }
            Err(err) => Err(err),
        }
    }

    pub fn stop_managed(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.vram_mode.clear();
        }
    }

    pub fn shutdown(&self) {
        if let Ok(guard) = self.downloads.lock() {
            for flag in guard.values() {
                flag.store(true, Ordering::SeqCst);
            }
        }
        self.stop_managed();
    }

    /// Evicts Kiln's managed `llama-server` and asks Ollama to unload running models
    /// so diffusion workloads have clean VRAM headroom.
    pub async fn prepare_vram_for_studio(&self, engine: &EngineSupervisor) {
        let evicted = engine.evict_for_studio();
        unload_ollama_models(OLLAMA_DEFAULT_URL).await;
        if evicted.is_some() {
            // Allow the Windows NVIDIA driver a brief moment to reclaim CUDA context memory.
            tokio::time::sleep(Duration::from_millis(600)).await;
        }
    }

    /// Releases diffusion models from ComfyUI VRAM before returning to LLM inference.
    /// Silently no-ops if ComfyUI is offline.
    pub async fn free_vram_if_running(&self) {
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_millis(FREE_VRAM_TIMEOUT_MS))
            .build()
        else {
            return;
        };
        let url = format!("{}/free", self.base_url().trim_end_matches('/'));
        let _ = client
            .post(&url)
            .json(&serde_json::json!({
                "unload_models": true,
                "free_memory": true
            }))
            .send()
            .await;
    }

    pub fn load_media_catalog_with_fit(
        hw: &HardwareTelemetry,
    ) -> Result<Vec<MediaCatalogEntry>, String> {
        Self::load_media_catalog_with_status(hw, None)
    }

    pub fn load_media_catalog_with_status(
        hw: &HardwareTelemetry,
        models_dir: Option<&Path>,
    ) -> Result<Vec<MediaCatalogEntry>, String> {
        let raw_entries: Vec<RawMediaCatalogEntry> = serde_json::from_str(MEDIA_CATALOG_JSON)
            .map_err(|e| format!("failed to parse media_catalog.json: {e}"))?;

        Ok(raw_entries
            .into_iter()
            .map(|raw| {
                let fit_status =
                    compute_vram_fit(raw.total_size_mb, hw.vram_total_mb, hw.ram_total_mb);
                let installed = models_dir
                    .map(|dir| {
                        !raw.artifacts.is_empty()
                            && raw.artifacts.iter().all(|artifact| {
                                let subdir = artifact
                                    .target_subdir
                                    .trim_matches(|c| c == '/' || c == '\\');
                                let fname =
                                    artifact.filename.trim_matches(|c| c == '/' || c == '\\');
                                let path = dir.join(subdir).join(fname);
                                path.is_file()
                                    && fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false)
                            })
                    })
                    .unwrap_or(false);
                MediaCatalogEntry {
                    id: raw.id,
                    name: raw.name,
                    lane: raw.lane,
                    description: raw.description,
                    total_size_mb: raw.total_size_mb,
                    is_uncensored: raw.is_uncensored,
                    required_nodes: raw.required_nodes,
                    artifacts: raw.artifacts,
                    fit_status,
                    installed,
                }
            })
            .collect())
    }

    #[cfg(test)]
    pub fn store_child_for_test(&self, child: Child) {
        if let Ok(mut guard) = self.state.lock() {
            guard.child = Some(child);
        }
    }
}

#[tauri::command]
pub async fn comfy_get_status(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<ComfyUiStatus, String> {
    Ok(comfy.probe_status(&db).await)
}

#[tauri::command]
pub async fn comfy_install_portable(
    app: AppHandle,
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<ComfyUiStatus, String> {
    comfy.install_portable(&app, &db).await
}

#[tauri::command]
pub async fn comfy_start(
    db: State<'_, Database>,
    engine: State<'_, EngineSupervisor>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<ComfyUiStatus, String> {
    comfy.prepare_vram_for_studio(&engine).await;
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());
    comfy.start_managed(&db, &hw).await
}

#[tauri::command]
pub fn comfy_stop(comfy: State<'_, ComfyUiSupervisor>) -> Result<(), String> {
    comfy.stop_managed();
    Ok(())
}

#[tauri::command]
pub async fn comfy_free_vram(comfy: State<'_, ComfyUiSupervisor>) -> Result<(), String> {
    comfy.free_vram_if_running().await;
    Ok(())
}

#[tauri::command]
pub async fn studio_get_media_catalog(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<Vec<MediaCatalogEntry>, String> {
    let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
        .await
        .unwrap_or_else(|_| probe_hardware());
    let models_dir = comfy.comfy_models_dir(&db);
    ComfyUiSupervisor::load_media_catalog_with_status(&hw, Some(&models_dir))
}

#[tauri::command]
pub fn studio_list_generations(
    db: State<'_, Database>,
    lane_filter: Option<String>,
) -> Result<Vec<StudioGenerationRecord>, String> {
    db.list_studio_generations(lane_filter.as_deref())
}

#[tauri::command]
pub fn studio_list_characters(
    db: State<'_, Database>,
) -> Result<Vec<StudioCharacterRecord>, String> {
    db.list_studio_characters()
}

#[tauri::command]
pub async fn studio_pick_image_file(
    audio: Option<bool>,
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<Option<String>, String> {
    let initial_dir = comfy.outputs_dir(&db);
    tauri::async_runtime::spawn_blocking(move || pick_image_file_native(Some(&initial_dir), audio.unwrap_or(false)))
        .await
        .map_err(|e| format!("file picker task failed: {e}"))?
}

fn pick_image_file_native(initial_dir: Option<&Path>, audio: bool) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let (kind, extensions) = if audio {
            ("Audio", "*.wav;*.mp3;*.flac;*.ogg;*.m4a;*.aac")
        } else {
            ("Image", "*.png;*.jpg;*.jpeg;*.webp;*.bmp")
        };
        let init_line = initial_dir
            .filter(|d| d.is_dir())
            .map(|d| {
                let escaped = d.to_string_lossy().replace('\'', "''");
                format!("$d.InitialDirectory = '{escaped}';")
            })
            .unwrap_or_default();

        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.OpenFileDialog; \
             $d.Title = 'Select {kind}'; \
             $d.Filter = '{kind} Files|{extensions}|All Files (*.*)|*.*'; \
             {init_line} \
             if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($d.FileName) }}"
        );

        let output = Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Failed to open file dialog: {e}"))?;

        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = initial_dir;
        Err("Native image picker is currently supported on Windows".to_string())
    }
}

#[tauri::command]
pub fn studio_get_storage_dir(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<String, String> {
    Ok(comfy.storage_dir(&db).to_string_lossy().to_string())
}

#[tauri::command]
pub fn studio_set_storage_dir(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    path: String,
) -> Result<String, String> {
    let trimmed = path.trim();
    if !trimmed.is_empty() {
        fs::create_dir_all(trimmed)
            .map_err(|e| format!("failed to create studio storage directory '{trimmed}': {e}"))?;
    }
    db.set_setting(STUDIO_STORAGE_DIR_KEY, trimmed)?;
    Ok(comfy.storage_dir(&db).to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfyUiNodePackStatus {
    pub id: String,
    pub name: String,
    pub description: String,
    pub installed: bool,
    pub path: String,
}

const COMMON_COMFYUI_NODE_PACKS: &[(&str, &str, &[&str])] = &[
    (
        "ComfyUI-GGUF",
        "Load quantized GGUF diffusion models (Flux, Wan, SD3.5).",
        &["ComfyUI-GGUF"],
    ),
    (
        "ComfyUI-VideoHelperSuite",
        "Export generated video frames to MP4, WebM, and GIF.",
        &["ComfyUI-VideoHelperSuite"],
    ),
    (
        "ComfyUI-AnimateDiff-Evolved",
        "Motion modules and animation sampling for video workflows.",
        &["ComfyUI-AnimateDiff-Evolved"],
    ),
    (
        "ComfyUI-IPAdapter_plus",
        "Image prompt conditioning and style/face reference transfer.",
        &["ComfyUI-IPAdapter_plus"],
    ),
    (
        "ComfyUI-RMBG",
        "Local background removal and subject masking.",
        &["ComfyUI-RMBG", "ComfyUI-BRIA_AI-RMBG"],
    ),
];

pub fn inspect_comfyui_node_packs(
    primary_custom_nodes_dir: &Path,
    fallback_custom_nodes_dir: Option<&Path>,
) -> Vec<ComfyUiNodePackStatus> {
    COMMON_COMFYUI_NODE_PACKS
        .iter()
        .map(|(pack_id, description, dir_aliases)| {
            let mut matched_path: Option<PathBuf> = None;
            for alias in *dir_aliases {
                let candidate = primary_custom_nodes_dir.join(alias);
                if candidate.is_dir() {
                    matched_path = Some(candidate);
                    break;
                }
                if let Some(fallback) = fallback_custom_nodes_dir {
                    let fb_candidate = fallback.join(alias);
                    if fb_candidate.is_dir() {
                        matched_path = Some(fb_candidate);
                        break;
                    }
                }
            }
            let installed = matched_path.is_some();
            let path = matched_path
                .unwrap_or_else(|| primary_custom_nodes_dir.join(pack_id))
                .to_string_lossy()
                .to_string();
            ComfyUiNodePackStatus {
                id: (*pack_id).to_string(),
                name: (*pack_id).to_string(),
                description: (*description).to_string(),
                installed,
                path,
            }
        })
        .collect()
}

#[tauri::command]
pub fn list_comfyui_node_packs(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<Vec<ComfyUiNodePackStatus>, String> {
    let primary = comfy.comfy_custom_nodes_dir(&db);
    let direct_fallback = comfy.comfy_dir(&db).join("custom_nodes");
    let fallback_opt = if direct_fallback != primary {
        Some(direct_fallback.as_path())
    } else {
        None
    };
    Ok(inspect_comfyui_node_packs(&primary, fallback_opt))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomNodeSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub repo_url: &'static str,
    pub node_classes: &'static [&'static str],
}

pub const CUSTOM_NODE_REGISTRY: &[CustomNodeSpec] = &[
    CustomNodeSpec {
        id: "remove-bg",
        name: "ComfyUI BRIA RMBG (Remove Background)",
        repo_url: "https://github.com/ZHO-ZHO-ZHO/ComfyUI-BRIA_AI-RMBG.git",
        node_classes: &["BRIA_RMBG_ModelLoader_Zho", "BRIA_RMBG_Zho"],
    },
    CustomNodeSpec {
        id: "animatediff",
        name: "ComfyUI AnimateDiff Evolved",
        repo_url: "https://github.com/Kosinkadink/ComfyUI-AnimateDiff-Evolved.git",
        node_classes: &[
            "ADE_LoadAnimateDiffModel",
            "ADE_ApplyAnimateDiffModelSimple",
            "ADE_UseEvolvedSampling",
        ],
    },
    CustomNodeSpec {
        id: "video-helper-suite",
        name: "ComfyUI VideoHelperSuite",
        repo_url: "https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git",
        node_classes: &["VHS_VideoCombine"],
    },
    CustomNodeSpec {
        id: "framepack",
        name: "ComfyUI FramePack Wrapper",
        repo_url: "https://github.com/kijai/ComfyUI-FramePackWrapper.git",
        node_classes: &["LoadFramePackModel", "FramePackSampler"],
    },
    CustomNodeSpec {
        id: "ace-step",
        name: "ComfyUI ACE-Step",
        repo_url: "https://github.com/billwuhao/ComfyUI_ACE-Step.git",
        node_classes: &["ACEStepGenerate"],
    },
    CustomNodeSpec {
        id: "triposr",
        name: "ComfyUI Flowty TripoSR",
        repo_url: "https://github.com/flowtyone/ComfyUI-Flowty-TripoSR.git",
        node_classes: &["TripoSRModelLoader", "TripoSRSampler", "TripoSRSaveMesh"],
    },
    CustomNodeSpec {
        id: "comfyui-gguf",
        name: "ComfyUI GGUF",
        repo_url: "https://github.com/city96/ComfyUI-GGUF.git",
        node_classes: &["UnetLoaderGGUF"],
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioProgressEvent {
    pub job_id: String,
    pub step: u32,
    pub max_steps: u32,
    pub status: String,
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomNodeLogEvent {
    pub node_id: String,
    pub line: String,
    pub stream: String,
}

#[derive(Debug, Clone)]
struct ComfyOutputRef {
    filename: String,
    subfolder: String,
    file_type: String,
}

pub fn validate_custom_node_install_allowed(
    is_managed: bool,
    node_id: &str,
) -> Result<&'static CustomNodeSpec, String> {
    let spec = CUSTOM_NODE_REGISTRY
        .iter()
        .find(|entry| entry.id == node_id)
        .ok_or_else(|| {
            format!(
                "Unknown custom node pack '{node_id}'. Only vetted Kiln custom node packs can be installed."
            )
        })?;

    if !is_managed {
        let folder = repo_dir_name(spec.repo_url);
        return Err(format!(
            "Refusing to modify an external ComfyUI installation. Install '{}' manually in your ComfyUI folder:\n\
             cd ComfyUI/custom_nodes\n\
             git clone {}\n\
             cd {}\n\
             pip install -r requirements.txt",
            spec.name, spec.repo_url, folder
        ));
    }

    Ok(spec)
}

fn repo_dir_name(repo_url: &str) -> &str {
    repo_url
        .rsplit('/')
        .next()
        .unwrap_or("custom_node")
        .trim_end_matches(".git")
}

fn ws_url_for_comfy(base_url: &str, client_id: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        format!("ws://{trimmed}")
    };
    format!("{ws_base}/ws?clientId={client_id}")
}

fn extract_output_ref_from_node_output(output: &serde_json::Value) -> Option<ComfyOutputRef> {
    for key in ["images", "gifs", "videos", "audio", "meshes", "glbs", "3d"] {
        if let Some(items) = output.get(key).and_then(|v| v.as_array()) {
            for item in items {
                if let Some(filename) = item.get("filename").and_then(|v| v.as_str()) {
                    return Some(ComfyOutputRef {
                        filename: filename.to_string(),
                        subfolder: item
                            .get("subfolder")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        file_type: item
                            .get("type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("output")
                            .to_string(),
                    });
                }
            }
        }
    }
    None
}

fn decode_comfy_preview_frame(bytes: &[u8]) -> Option<String> {
    // ComfyUI binary preview frame header: [u32 event_type=1][u32 image_format (1=jpeg, 2=png)][image bytes]
    if bytes.len() <= 8 {
        return None;
    }
    let event_type = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    if event_type != 1 {
        return None;
    }
    let format_code = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let mime = match format_code {
        1 => "image/jpeg",
        2 => "image/png",
        _ => "image/jpeg",
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes[8..]);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn sanitize_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("output.bin");
    base.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn stream_command_with_logs(
    app: &AppHandle,
    node_id: &str,
    mut cmd: Command,
    label: &str,
) -> Result<(), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch {label}: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_out = app.clone();
    let id_out = node_id.to_string();
    let out_thread = std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = app_out.emit(
                    "custom-node-log",
                    CustomNodeLogEvent {
                        node_id: id_out.clone(),
                        line,
                        stream: "stdout".to_string(),
                    },
                );
            }
        }
    });

    let app_err = app.clone();
    let id_err = node_id.to_string();
    let err_thread = std::thread::spawn(move || {
        if let Some(err) = stderr {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app_err.emit(
                    "custom-node-log",
                    CustomNodeLogEvent {
                        node_id: id_err.clone(),
                        line,
                        stream: "stderr".to_string(),
                    },
                );
            }
        }
    });

    let status = child
        .wait()
        .map_err(|e| format!("failed waiting for {label}: {e}"))?;
    let _ = out_thread.join();
    let _ = err_thread.join();

    if !status.success() {
        return Err(format!("{label} exited with status {status}"));
    }
    Ok(())
}

fn format_comfy_error_body(
    endpoint: &str,
    status: reqwest::StatusCode,
    body: &str,
) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return format!("ComfyUI {endpoint} returned HTTP {status}");
    }

    if let Ok(json) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(node_errors) = json.get("node_errors").and_then(|v| v.as_object()) {
            for node_err in node_errors.values() {
                if let Some(errors) = node_err.get("errors").and_then(|v| v.as_array()) {
                    for err in errors {
                        if err.get("type").and_then(|v| v.as_str()) == Some("value_not_in_list") {
                            let extra = err.get("extra_info");
                            let input_name = extra
                                .and_then(|e| e.get("input_name"))
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty());
                            let received = extra
                                .and_then(|e| e.get("received_value"))
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                                .map(str::to_string)
                                .or_else(|| {
                                    let details = err.get("details").and_then(|v| v.as_str())?;
                                    let start = details.find('\'')? + 1;
                                    let rest = &details[start..];
                                    let end = rest.find('\'')?;
                                    Some(rest[..end].to_string())
                                });
                            if let Some(val) = received {
                                return match input_name {
                                    Some(input) => format!(
                                        "Selected model '{val}' ({input}) is not installed in ComfyUI yet. Open Media Models to download it first."
                                    ),
                                    None => format!(
                                        "Selected model '{val}' is not installed in ComfyUI yet. Open Media Models to download it first."
                                    ),
                                };
                            }
                        }
                    }
                }
            }
        }
    }

    format!("ComfyUI {endpoint} returned HTTP {status}: {trimmed}")
}

async fn ensure_comfy_success(
    resp: reqwest::Response,
    endpoint: &str,
) -> Result<reqwest::Response, String> {
    if resp.status().is_success() {
        return Ok(resp);
    }
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    Err(format_comfy_error_body(endpoint, status, &body))
}

fn decode_data_url_image(data_url: &str) -> Result<Option<(String, Vec<u8>)>, String> {
    if !data_url.starts_with("data:image/") {
        return Ok(None);
    }
    let Some((header, b64_payload)) = data_url.split_once(";base64,") else {
        return Err("invalid image data URL: missing ';base64,' separator".to_string());
    };
    let mime_sub = header
        .strip_prefix("data:image/")
        .unwrap_or("png")
        .trim()
        .to_ascii_lowercase();
    let ext = match mime_sub.as_str() {
        "png" => "png",
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        _ => "png",
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64_payload.trim())
        .map_err(|e| format!("failed to decode base64 image data URL: {e}"))?;
    if bytes.is_empty() {
        return Err("decoded image data URL is empty".to_string());
    }
    let filename = format!("kiln_mask_{}.{ext}", Uuid::new_v4());
    Ok(Some((filename, bytes)))
}

fn extract_comfy_choice_list(
    object_info: &serde_json::Value,
    node_class: &str,
    input_name: &str,
) -> Vec<String> {
    object_info
        .get(node_class)
        .and_then(|n| n.get("input"))
        .and_then(|i| i.get("required"))
        .and_then(|r| r.get(input_name))
        .and_then(|spec| spec.as_array())
        .and_then(|arr| match arr.first()? {
            serde_json::Value::Array(items) => Some(items),
            kind if kind == "COMBO" => arr.get(1)?.get("options")?.as_array(),
            _ => None,
        })
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn is_sd15_compatible_checkpoint(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !lower.contains("xl")
        && !lower.contains("sdxl")
        && !lower.contains("flux")
        && !lower.contains("pony")
}

/// Applies known compatibility patches to freshly cloned custom node repositories.
/// Returns `Ok(true)` if a patch was applied, `Ok(false)` if already patched or not applicable.
fn apply_custom_node_compat_patches(target_dir: &Path, node_id: &str) -> Result<bool, String> {
    if node_id == "framepack" {
        let dit_common = target_dir.join("diffusers_helper").join("dit_common.py");
        if dit_common.is_file() {
            let content = fs::read_to_string(&dit_common).map_err(|e| {
                format!(
                    "failed to read '{}' for compatibility patch: {e}",
                    dit_common.display()
                )
            })?;
            const OLD_IMPORT: &str = "from diffusers.models.normalization import RMSNorm, LayerNorm, FP32LayerNorm, AdaLayerNormContinuous";
            const NEW_IMPORT: &str = "from diffusers.models.normalization import RMSNorm, FP32LayerNorm, AdaLayerNormContinuous\ntry:\n    from diffusers.models.normalization import LayerNorm\nexcept ImportError:\n    LayerNorm = torch.nn.LayerNorm";
            if content.contains(OLD_IMPORT) {
                let patched = content.replace(OLD_IMPORT, NEW_IMPORT);
                fs::write(&dit_common, patched).map_err(|e| {
                    format!(
                        "failed to write compatibility patch to '{}': {e}",
                        dit_common.display()
                    )
                })?;
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Ensures CheckpointLoaderSimple and ADE_LoadAnimateDiffModel point to models actually
/// installed in ComfyUI (e.g. when a video lane selects an AnimateDiff motion module while
/// CheckpointLoaderSimple requires a base checkpoint from models/checkpoints).
fn reconcile_installed_models_in_graph(
    prompt_graph: &mut serde_json::Value,
    object_info: &serde_json::Value,
    auto_select: bool,
) -> Result<(), String> {
    let Some(nodes) = prompt_graph.as_object_mut() else {
        return Ok(());
    };
    let installed_ckpts =
        extract_comfy_choice_list(object_info, "CheckpointLoaderSimple", "ckpt_name");
    let installed_motion =
        extract_comfy_choice_list(object_info, "ADE_LoadAnimateDiffModel", "model_name");
    let uses_animatediff = nodes.values().any(|node| {
        node.get("class_type").and_then(|v| v.as_str()) == Some("ADE_LoadAnimateDiffModel")
    });

    for node in nodes.values_mut() {
        let class_type = node
            .get("class_type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if class_type == "CheckpointLoaderSimple" {
            if let Some(inputs) = node.get_mut("inputs").and_then(|v| v.as_object_mut()) {
                let requested = inputs
                    .get("ckpt_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if uses_animatediff {
                    let requested_ok = installed_ckpts.iter().any(|c| c == requested)
                        && is_sd15_compatible_checkpoint(requested);
                    if !requested_ok {
                        if let Some(sd15_fallback) = installed_ckpts
                            .iter()
                            .find(|c| is_sd15_compatible_checkpoint(c))
                        {
                            inputs.insert(
                                "ckpt_name".to_string(),
                                serde_json::Value::String(sd15_fallback.clone()),
                            );
                        } else {
                            return Err(
                                "AnimateDiff video requires an SD 1.5 base checkpoint (such as DreamShaper 8, 2.1 GB). Download DreamShaper 8 in Models -> Image to use AnimateDiff video."
                                    .to_string(),
                            );
                        }
                    }
                } else if !installed_ckpts.iter().any(|c| c == requested) {
                    if !auto_select && !installed_ckpts.is_empty() {
                        return Err(format!("Checkpoint '{requested}' is missing. Select an installed image model."));
                    }
                    if let Some(fallback) = installed_ckpts.first() {
                        inputs.insert(
                            "ckpt_name".to_string(),
                            serde_json::Value::String(fallback.clone()),
                        );
                    } else {
                        return Err(
                            "No base image checkpoint is installed in ComfyUI/models/checkpoints. Download a checkpoint (e.g. DreamShaper 8 or Juggernaut XL v9) in Models -> Image first."
                                .to_string(),
                        );
                    }
                }
            }
        } else if class_type == "ADE_LoadAnimateDiffModel" {
            if let Some(inputs) = node.get_mut("inputs").and_then(|v| v.as_object_mut()) {
                let requested = inputs
                    .get("model_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !installed_motion.iter().any(|m| m == requested) {
                    return Err(format!("Missing motion model '{requested}'. Install AnimateDiff Lightning 4-step in Models."));
                }
            }
        }
    }
    Ok(())
}

impl ComfyUiSupervisor {
    async fn fetch_object_info(&self) -> Result<serde_json::Value, String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("failed to build HTTP client: {e}"))?;
        let url = format!("{}/object_info", self.base_url().trim_end_matches('/'));
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("failed to query ComfyUI /object_info: {e}"))?;
        let resp = ensure_comfy_success(resp, "/object_info").await?;
        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("failed to parse ComfyUI /object_info JSON: {e}"))?;
        if !body.is_object() {
            return Err("ComfyUI /object_info did not return a JSON object".to_string());
        }
        Ok(body)
    }

    async fn fetch_object_info_keys(&self) -> Result<HashSet<String>, String> {
        let body = self.fetch_object_info().await?;
        let map = body
            .as_object()
            .ok_or_else(|| "ComfyUI /object_info did not return a JSON object".to_string())?;
        Ok(map.keys().cloned().collect())
    }

    async fn upload_local_image_if_needed(
        &self,
        client: &reqwest::Client,
        raw_path: &str,
    ) -> Result<String, String> {
        let trimmed = raw_path.trim();
        let (filename, bytes) = if let Some(decoded) = decode_data_url_image(trimmed)? {
            decoded
        } else {
            let path = Path::new(trimmed);
            if path.is_dir() {
                return Err(format!(
                    "Source image path '{}' is a folder, not an image file. Select a PNG/JPG file or click 'Animate to Video' on a generated image.",
                    path.display()
                ));
            }
            if !path.is_file() {
                return Ok(trimmed.to_string());
            }

            let filename = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("input.png")
                .to_string();
            let bytes = fs::read(path)
                .map_err(|e| format!("failed to read input image '{}': {e}", path.display()))?;
            (filename, bytes)
        };

        let part = reqwest::multipart::Part::bytes(bytes).file_name(filename);
        let form = reqwest::multipart::Form::new()
            .part("image", part)
            .text("overwrite", "true");

        let url = format!("{}/upload/image", self.base_url().trim_end_matches('/'));
        let resp = client
            .post(&url)
            .multipart(form)
            .send()
            .await
            .map_err(|e| format!("failed to upload image to ComfyUI: {e}"))?;
        let resp = ensure_comfy_success(resp, "/upload/image").await?;

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("failed to parse /upload/image response: {e}"))?;
        let uploaded_name = json
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "ComfyUI /upload/image response missing 'name'".to_string())?;

        Ok(uploaded_name.to_string())
    }

    pub async fn check_lane_nodes(&self, req: &WorkflowRequest) -> Result<Vec<String>, String> {
        let required = required_nodes_for_request(req)?;
        let available = self.fetch_object_info_keys().await?;
        Ok(find_missing_nodes(&required, &available))
    }

    pub async fn cancel_job(&self) -> Result<(), String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .map_err(|e| format!("failed to build HTTP client: {e}"))?;
        let url = format!("{}/interrupt", self.base_url().trim_end_matches('/'));
        let resp = client
            .post(&url)
            .send()
            .await
            .map_err(|e| format!("failed to send /interrupt to ComfyUI: {e}"))?;
        let _ = ensure_comfy_success(resp, "/interrupt").await?;
        Ok(())
    }

    pub async fn submit_and_stream_job(
        &self,
        app: &AppHandle,
        db: &Database,
        engine: &EngineSupervisor,
        mut req: WorkflowRequest,
    ) -> Result<StudioGenerationRecord, String> {
        self.prepare_vram_for_studio(engine).await;

        let status = self.probe_status(db).await;
        if status.status == ComfyStatusKind::InstalledStopped {
            let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
                .await
                .unwrap_or_else(|_| probe_hardware());
            self.start_managed(db, &hw).await?;
        } else if !matches!(
            status.status,
            ComfyStatusKind::ManagedRunning | ComfyStatusKind::ExternalRunning
        ) {
            return Err("ComfyUI is not installed yet. Click Install ComfyUI Portable first.".to_string());
        }

        if req.seed.is_none() {
            let random_seed = (Uuid::new_v4().as_u128() % (i64::MAX as u128)) as u64;
            req.seed = Some(random_seed.max(1));
        }

        // Validate workflow structure and required custom nodes before uploading any local files.
        let mut built = build_workflow(&req)?;
        let object_info = self.fetch_object_info().await?;
        let available: HashSet<String> = object_info
            .as_object()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let missing = find_missing_nodes(&built.required_nodes, &available);
        if !missing.is_empty() {
            let missing_json = serde_json::to_string(&missing).unwrap_or_else(|_| "[]".to_string());
            return Err(format!(
                "MISSING_NODES:{missing_json}: Missing ComfyUI custom nodes: {}",
                missing.join(", ")
            ));
        }
        reconcile_installed_models_in_graph(&mut built.prompt_graph, &object_info, req.checkpoint.trim().is_empty())?;

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| format!("failed to build HTTP client: {e}"))?;

        let mut uploaded_any = false;
        if let Some(input_image) = req.input_image.clone() {
            let uploaded = self
                .upload_local_image_if_needed(&client, &input_image)
                .await?;
            if uploaded != input_image {
                req.input_image = Some(uploaded);
                uploaded_any = true;
            }
        }
        if let Some(mask_image) = req.mask_image.clone() {
            let uploaded = self
                .upload_local_image_if_needed(&client, &mask_image)
                .await?;
            if uploaded != mask_image {
                req.mask_image = Some(uploaded);
                uploaded_any = true;
            }
        }
        if let Some(end_image) = req.end_image.clone() {
            let uploaded = self
                .upload_local_image_if_needed(&client, &end_image)
                .await?;
            if uploaded != end_image {
                req.end_image = Some(uploaded);
                uploaded_any = true;
            }
        }
        if uploaded_any {
            built = build_workflow(&req)?;
            reconcile_installed_models_in_graph(&mut built.prompt_graph, &object_info, req.checkpoint.trim().is_empty())?;
        }

        let client_id = Uuid::new_v4().to_string();
        let ws_url = ws_url_for_comfy(&self.base_url(), &client_id);
        let (mut ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .map_err(|e| format!("failed to connect ComfyUI WebSocket '{ws_url}': {e}"))?;

        let prompt_url = format!("{}/prompt", self.base_url().trim_end_matches('/'));
        let prompt_http_resp = client
            .post(&prompt_url)
            .json(&serde_json::json!({
                "prompt": built.prompt_graph,
                "client_id": client_id,
            }))
            .send()
            .await
            .map_err(|e| format!("failed to submit workflow to ComfyUI /prompt: {e}"))?;
        let prompt_resp: serde_json::Value = ensure_comfy_success(prompt_http_resp, "/prompt")
            .await?
            .json()
            .await
            .map_err(|e| format!("failed to parse ComfyUI /prompt response: {e}"))?;

        let prompt_id = prompt_resp
            .get("prompt_id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "ComfyUI /prompt response missing 'prompt_id'".to_string())?
            .to_string();

        let _ = app.emit(
            "studio-progress",
            StudioProgressEvent {
                job_id: prompt_id.clone(),
                step: 0,
                max_steps: req.steps,
                status: "queued".to_string(),
                preview_data_url: None,
            },
        );

        let mut last_step = 0u32;
        let mut last_max_steps = req.steps;
        let mut captured_output: Option<ComfyOutputRef> = None;

        while let Some(msg_res) = ws_stream.next().await {
            let msg = msg_res.map_err(|e| format!("ComfyUI WebSocket stream error: {e}"))?;
            match msg {
                WsMessage::Text(text) => {
                    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&text) else {
                        continue;
                    };
                    let msg_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    let data = parsed.get("data").unwrap_or(&serde_json::Value::Null);
                    let event_prompt_id = data.get("prompt_id").and_then(|v| v.as_str());

                    if let Some(pid) = event_prompt_id {
                        if pid != prompt_id {
                            continue;
                        }
                    }

                    match msg_type {
                        "progress" => {
                            let step = data.get("value").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                            let max_steps =
                                data.get("max").and_then(|v| v.as_u64()).unwrap_or(req.steps as u64)
                                    as u32;
                            last_step = step;
                            last_max_steps = max_steps;
                            let _ = app.emit(
                                "studio-progress",
                                StudioProgressEvent {
                                    job_id: prompt_id.clone(),
                                    step,
                                    max_steps,
                                    status: "sampling".to_string(),
                                    preview_data_url: None,
                                },
                            );
                        }
                        "executing" => {
                            match data.get("node").and_then(|v| v.as_str()) {
                                Some(node_id) => {
                                    let _ = app.emit(
                                        "studio-progress",
                                        StudioProgressEvent {
                                            job_id: prompt_id.clone(),
                                            step: last_step,
                                            max_steps: last_max_steps,
                                            status: format!("executing:{node_id}"),
                                            preview_data_url: None,
                                        },
                                    );
                                }
                                None => {
                                    if event_prompt_id == Some(prompt_id.as_str()) {
                                        break;
                                    }
                                }
                            }
                        }
                        "executed" => {
                            if let Some(output) = data.get("output") {
                                if let Some(found) = extract_output_ref_from_node_output(output) {
                                    captured_output = Some(found);
                                }
                            }
                        }
                        "execution_error" => {
                            let err_msg = data
                                .get("exception_message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("unknown ComfyUI execution error");
                            return Err(format!("ComfyUI execution error: {err_msg}"));
                        }
                        "execution_interrupted" => {
                            return Err("Generation cancelled".to_string());
                        }
                        _ => {}
                    }
                }
                WsMessage::Binary(bin) => {
                    if let Some(preview_url) = decode_comfy_preview_frame(&bin) {
                        let _ = app.emit(
                            "studio-progress",
                            StudioProgressEvent {
                                job_id: prompt_id.clone(),
                                step: last_step,
                                max_steps: last_max_steps,
                                status: "preview".to_string(),
                                preview_data_url: Some(preview_url),
                            },
                        );
                    }
                }
                WsMessage::Close(_) => break,
                _ => {}
            }
        }

        if captured_output.is_none() {
            let history_url = format!(
                "{}/history/{}",
                self.base_url().trim_end_matches('/'),
                prompt_id
            );
            if let Ok(resp) = client.get(&history_url).send().await {
                if let Ok(history) = resp.json::<serde_json::Value>().await {
                    if let Some(outputs) = history
                        .get(&prompt_id)
                        .and_then(|entry| entry.get("outputs"))
                        .and_then(|v| v.as_object())
                    {
                        for node_out in outputs.values() {
                            if let Some(found) = extract_output_ref_from_node_output(node_out) {
                                captured_output = Some(found);
                                break;
                            }
                        }
                    }
                }
            }
        }

        let output_ref = captured_output.ok_or_else(|| {
            format!("ComfyUI completed prompt '{prompt_id}' without producing an output file")
        })?;

        let view_url = format!("{}/view", self.base_url().trim_end_matches('/'));
        let view_resp = client
            .get(&view_url)
            .query(&[
                ("filename", output_ref.filename.as_str()),
                ("subfolder", output_ref.subfolder.as_str()),
                ("type", output_ref.file_type.as_str()),
            ])
            .send()
            .await
            .map_err(|e| format!("failed to download output from ComfyUI /view: {e}"))?;
        let output_bytes = ensure_comfy_success(view_resp, "/view")
            .await?
            .bytes()
            .await
            .map_err(|e| format!("failed to read output bytes from ComfyUI /view: {e}"))?;

        let outputs_dir = self.outputs_dir(db);
        fs::create_dir_all(&outputs_dir).map_err(|e| {
            format!(
                "failed to create studio outputs directory '{}': {e}",
                outputs_dir.display()
            )
        })?;

        let local_filename = format!("{}_{}", prompt_id, sanitize_filename(&output_ref.filename));
        let local_path = outputs_dir.join(local_filename);
        fs::write(&local_path, &output_bytes)
            .map_err(|e| format!("failed to save generated asset '{}': {e}", local_path.display()))?;

        let loras_json =
            serde_json::to_string(&req.loras).unwrap_or_else(|_| "[]".to_string());
        let params_json = serde_json::json!({
            "submode": req.submode,
            "width": req.width,
            "height": req.height,
            "steps": req.steps,
            "cfg": req.cfg,
            "denoise": req.denoise,
            "durationSec": req.duration_sec,
            "fps": req.fps,
        })
        .to_string();

        let record = db.insert_studio_generation(InsertStudioGenerationInput {
            id: Some(prompt_id.clone()),
            lane: req.lane.as_str().to_string(),
            prompt: req.prompt,
            negative_prompt: req.negative_prompt,
            model_name: req.checkpoint,
            loras_json,
            params_json,
            output_path: local_path.to_string_lossy().to_string(),
            mime_type: built.expected_mime,
            seed: req.seed.map(|s| s as i64),
        })?;

        let _ = app.emit(
            "studio-progress",
            StudioProgressEvent {
                job_id: prompt_id,
                step: last_max_steps,
                max_steps: last_max_steps,
                status: "completed".to_string(),
                preview_data_url: None,
            },
        );

        Ok(record)
    }

    pub async fn install_custom_node(
        &self,
        app: &AppHandle,
        db: &Database,
        node_id: &str,
    ) -> Result<String, String> {
        let status = self.probe_status(db).await;
        let install_dir = self.comfy_dir(db);
        if status.status == ComfyStatusKind::NotInstalled {
            return Err(format!(
                "ComfyUI Portable is not installed in '{}'. Install Portable ComfyUI first before installing custom nodes.",
                install_dir.display()
            ));
        }

        let is_managed = match status.status {
            ComfyStatusKind::ManagedRunning => true,
            ComfyStatusKind::InstalledStopped => find_portable_layout(&install_dir).is_some(),
            ComfyStatusKind::ExternalRunning | ComfyStatusKind::NotInstalled => false,
        };

        let spec = validate_custom_node_install_allowed(is_managed, node_id)?;
        let layout = find_portable_layout(&install_dir).ok_or_else(|| {
            format!(
                "Kiln-managed ComfyUI Portable not found in '{}'. Install Portable ComfyUI first.",
                install_dir.display()
            )
        })?;

        let custom_nodes_dir = layout.work_dir.join("ComfyUI").join("custom_nodes");
        fs::create_dir_all(&custom_nodes_dir).map_err(|e| {
            format!(
                "failed to create custom_nodes directory '{}': {e}",
                custom_nodes_dir.display()
            )
        })?;

        let target_dir = custom_nodes_dir.join(repo_dir_name(spec.repo_url));
        let app_clone = app.clone();
        let node_id_owned = node_id.to_string();
        let repo_url = spec.repo_url.to_string();
        let python_exe = layout.python_exe.clone();
        let target_clone = target_dir.clone();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            if target_clone.join(".git").exists() {
                let mut pull = Command::new("git");
                pull.current_dir(&target_clone).args(["pull", "--ff-only"]);
                stream_command_with_logs(&app_clone, &node_id_owned, pull, "git pull")?;
            } else {
                if target_clone.exists() {
                    fs::remove_dir_all(&target_clone).map_err(|e| {
                        format!(
                            "failed to remove incomplete custom node directory '{}': {e}",
                            target_clone.display()
                        )
                    })?;
                }
                let mut clone = Command::new("git");
                clone
                    .current_dir(&custom_nodes_dir)
                    .args(["clone", "--depth", "1", &repo_url]);
                stream_command_with_logs(&app_clone, &node_id_owned, clone, "git clone")?;
            }

            let req_txt = target_clone.join("requirements.txt");
            if req_txt.is_file() {
                let mut pip = Command::new(&python_exe);
                pip.current_dir(&target_clone).args([
                    "-m",
                    "pip",
                    "install",
                    "-r",
                    &req_txt.to_string_lossy(),
                ]);
                stream_command_with_logs(&app_clone, &node_id_owned, pip, "pip install")?;
            }

            if apply_custom_node_compat_patches(&target_clone, &node_id_owned)? {
                let _ = app_clone.emit(
                    "custom-node-log",
                    CustomNodeLogEvent {
                        node_id: node_id_owned.clone(),
                        line: format!("Applied compatibility patch for '{node_id_owned}'."),
                        stream: "stdout".to_string(),
                    },
                );
            }

            Ok(())
        })
        .await
        .map_err(|e| format!("custom node install task failed: {e}"))??;

        if self.probe_status(db).await.status == ComfyStatusKind::ManagedRunning {
            let _ = app.emit(
                "custom-node-log",
                CustomNodeLogEvent {
                    node_id: node_id.to_string(),
                    line: "Restarting ComfyUI to load newly installed nodes...".to_string(),
                    stream: "stdout".to_string(),
                },
            );
            self.stop_managed();
            let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
                .await
                .unwrap_or_else(|_| probe_hardware());
            self.start_managed(db, &hw).await?;
            return Ok(format!(
                "Installed '{}' into '{}' and restarted ComfyUI.",
                spec.name,
                target_dir.display()
            ));
        }

        Ok(format!(
            "Installed '{}' into '{}'. Start ComfyUI to load the new nodes.",
            spec.name,
            target_dir.display()
        ))
    }
}

#[tauri::command]
pub async fn studio_generate(
    app: AppHandle,
    db: State<'_, Database>,
    engine: State<'_, EngineSupervisor>,
    comfy: State<'_, ComfyUiSupervisor>,
    req: WorkflowRequest,
) -> Result<StudioGenerationRecord, String> {
    comfy.submit_and_stream_job(&app, &db, &engine, req).await
}

#[tauri::command]
pub async fn studio_cancel_job(comfy: State<'_, ComfyUiSupervisor>) -> Result<(), String> {
    comfy.cancel_job().await
}

#[tauri::command]
pub async fn studio_check_lane_nodes(
    comfy: State<'_, ComfyUiSupervisor>,
    _db: State<'_, Database>,
    req: WorkflowRequest,
) -> Result<Vec<String>, String> {
    comfy.check_lane_nodes(&req).await
}

#[tauri::command]
pub async fn studio_install_custom_node(
    app: AppHandle,
    comfy: State<'_, ComfyUiSupervisor>,
    db: State<'_, Database>,
    node_id: String,
) -> Result<String, String> {
    comfy.install_custom_node(&app, &db, &node_id).await
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalLoraFile {
    pub filename: String,
    pub path: String,
    pub size_mb: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraPreview {
    pub id: String,
    pub name: String,
    pub description: String,
    pub base_model: String,
    pub filename: String,
    pub size_bytes: u64,
    pub download_url: String,
    pub source: String,
}

/// Validates that a LoRA URL uses HTTPS and targets an allowlisted CivitAI or Hugging Face host.
pub fn validate_lora_host(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "Invalid LoRA URL. Paste a full https:// CivitAI or Hugging Face link.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only https:// LoRA links are permitted.".to_string());
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .ok_or_else(|| "LoRA URL is missing a valid host.".to_string())?;
    match host.as_str() {
        "civitai.com"
        | "www.civitai.com"
        | "civitai.red"
        | "www.civitai.red"
        | "huggingface.co"
        | "www.huggingface.co"
        | "hf.co" => Ok(host),
        _ => Err(format!(
            "Unsupported LoRA host '{host}'. Only civitai.com, civitai.red, huggingface.co, and hf.co are allowed."
        )),
    }
}

fn strip_html_tags(input: &str) -> String {
    let mut plain = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                plain.push(' ');
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let decoded = plain
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ");
    let collapsed: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > 260 {
        let truncated: String = collapsed.chars().take(257).collect();
        format!("{truncated}...")
    } else {
        collapsed
    }
}

fn sanitize_lora_filename(raw: &str) -> Result<String, String> {
    let base = sanitize_filename(raw.trim());
    let cleaned = base.trim_matches('.').to_string();
    if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("safetensors") {
        return Err("LoRA filename cannot be empty.".to_string());
    }
    if cleaned.to_ascii_lowercase().ends_with(".safetensors") {
        Ok(cleaned)
    } else {
        Ok(format!("{cleaned}.safetensors"))
    }
}

fn extract_civitai_model_preview(
    item: &serde_json::Value,
    api_host: &str,
    preferred_version_id: Option<&str>,
) -> Option<LoraPreview> {
    let id_val = item.get("id")?;
    let id_str = id_val
        .as_u64()
        .map(|n| n.to_string())
        .or_else(|| id_val.as_str().map(str::to_string))?;
    let name = item.get("name")?.as_str()?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let description = item
        .get("description")
        .and_then(|v| v.as_str())
        .map(strip_html_tags)
        .unwrap_or_default();

    let versions = item.get("modelVersions")?.as_array()?;
    let version = preferred_version_id
        .and_then(|vid| {
            versions.iter().find(|v| {
                v.get("id")
                    .and_then(|id| {
                        id.as_u64()
                            .map(|n| n.to_string())
                            .or_else(|| id.as_str().map(str::to_string))
                    })
                    .as_deref()
                    == Some(vid)
            })
        })
        .or_else(|| versions.first())?;

    let base_model = version
        .get("baseModel")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let files = version.get("files")?.as_array()?;

    let is_safetensors = |f: &&serde_json::Value| {
        f.get("name")
            .and_then(|n| n.as_str())
            .map(|n| n.to_ascii_lowercase().ends_with(".safetensors"))
            .unwrap_or(false)
    };
    let file = files
        .iter()
        .find(|f| {
            f.get("primary").and_then(|p| p.as_bool()).unwrap_or(false) && is_safetensors(f)
        })
        .or_else(|| files.iter().find(is_safetensors))?;

    let filename = file.get("name")?.as_str()?.trim().to_string();
    let size_bytes = file
        .get("sizeKB")
        .and_then(|v| v.as_f64())
        .map(|kb| (kb.max(0.0) * 1024.0) as u64)
        .unwrap_or(0);

    let version_id_str = version
        .get("id")
        .and_then(|id| {
            id.as_u64()
                .map(|n| n.to_string())
                .or_else(|| id.as_str().map(str::to_string))
        })
        .unwrap_or_default();

    let download_url = file
        .get("downloadUrl")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .or_else(|| {
            version
                .get("downloadUrl")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("https://{api_host}/api/download/models/{version_id_str}"));

    Some(LoraPreview {
        id: format!("civitai-{id_str}"),
        name,
        description,
        base_model,
        filename,
        size_bytes,
        download_url,
        source: api_host.to_string(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadProgressEvent {
    pub id: String,
    pub artifact_index: usize,
    pub artifact_count: usize,
    pub filename: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub status: String,
}

fn canonicalize_with_tail(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        return fs::canonicalize(path)
            .map_err(|e| format!("failed to canonicalize '{}': {e}", path.display()));
    }

    let mut current = path.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !current.exists() {
        let Some(name) = current.file_name() else {
            return Err(format!(
                "unable to resolve existing ancestor for '{}'",
                path.display()
            ));
        };
        tail.push(name.to_os_string());
        if !current.pop() {
            return Err(format!(
                "unable to resolve existing ancestor for '{}'",
                path.display()
            ));
        }
    }

    let mut resolved = fs::canonicalize(&current)
        .map_err(|e| format!("failed to canonicalize ancestor '{}': {e}", current.display()))?;
    for segment in tail.into_iter().rev() {
        resolved.push(segment);
    }
    Ok(resolved)
}

/// Resolves `relative_path` inside `base_dir`, blocking `..`, root/drive prefixes,
/// and symlinks that escape `base_dir`.
pub fn resolve_inside_dir(base_dir: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let trimmed = relative_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Relative path cannot be empty or contain null bytes".to_string());
    }

    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err(format!(
            "Absolute path '{trimmed}' is not allowed inside '{}'",
            base_dir.display()
        ));
    }

    let mut clean_rel = PathBuf::new();
    for component in rel.components() {
        match component {
            Component::Normal(part) => clean_rel.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!(
                    "Path '{trimmed}' escapes allowed directory '{}'",
                    base_dir.display()
                ));
            }
        }
    }

    if clean_rel.as_os_str().is_empty() {
        return Err(format!(
            "Path '{trimmed}' must point to a target inside '{}'",
            base_dir.display()
        ));
    }

    let base_canon = canonicalize_with_tail(base_dir)?;
    let candidate = base_canon.join(&clean_rel);
    let resolved = canonicalize_with_tail(&candidate)?;

    if !resolved.starts_with(&base_canon) || resolved == base_canon {
        return Err(format!(
            "Resolved path '{}' escapes allowed directory '{}'",
            resolved.display(),
            base_canon.display()
        ));
    }

    Ok(resolved)
}

pub fn resolve_existing_or_stored_inside_dir(
    base_dir: &Path,
    stored_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = stored_path.trim();
    if trimmed.is_empty() {
        return Err("Stored path cannot be empty".to_string());
    }

    let candidate = Path::new(trimmed);
    if !candidate.is_absolute() {
        return resolve_inside_dir(base_dir, trimmed);
    }

    let base_canon = canonicalize_with_tail(base_dir)?;
    let rel = if let Ok(stripped) = candidate.strip_prefix(base_dir) {
        stripped.to_path_buf()
    } else if let Ok(stripped) = candidate.strip_prefix(&base_canon) {
        stripped.to_path_buf()
    } else {
        let candidate_canon = canonicalize_with_tail(candidate)?;
        candidate_canon
            .strip_prefix(&base_canon)
            .map_err(|_| {
                format!(
                    "Path '{}' is outside allowed directory '{}'",
                    stored_path,
                    base_dir.display()
                )
            })?
            .to_path_buf()
    };

    let rel_str = rel.to_string_lossy();
    resolve_inside_dir(base_dir, &rel_str)
}

pub fn scan_loras_dir(loras_dir: &Path) -> Vec<LocalLoraFile> {
    let Ok(entries) = fs::read_dir(loras_dir) else {
        return Vec::new();
    };

    let mut loras = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_safetensors = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("safetensors"))
            .unwrap_or(false);
        if !is_safetensors {
            continue;
        }
        let Some(filename) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let size_mb = entry
            .metadata()
            .map(|m| m.len() / (1024 * 1024))
            .unwrap_or(0);
        loras.push(LocalLoraFile {
            filename: filename.to_string(),
            path: path.to_string_lossy().to_string(),
            size_mb,
        });
    }

    loras.sort_by(|a, b| a.filename.cmp(&b.filename));
    loras
}

fn replace_file(src: &Path, dst: &Path) -> Result<(), String> {
    // Windows fs::rename fails with AlreadyExists if the destination already exists.
    if dst.exists() {
        fs::remove_file(dst)
            .map_err(|e| format!("failed to remove existing destination file: {e}"))?;
    }
    fs::rename(src, dst).map_err(|e| format!("failed to move completed download into place: {e}"))
}

struct DownloadCleanupGuard<'a> {
    comfy: &'a ComfyUiSupervisor,
    catalog_id: String,
}

impl Drop for DownloadCleanupGuard<'_> {
    fn drop(&mut self) {
        self.comfy.clear_download(&self.catalog_id);
    }
}

fn resolve_media_auth_token(db: &Database, url: &str) -> Option<String> {
    let host = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    let key_name = if host.ends_with("civitai.com") || host.ends_with("civitai.red") {
        "civitai_api_key"
    } else if host.ends_with("huggingface.co") || host == "hf.co" {
        "huggingface_token"
    } else {
        return None;
    };
    db.get_setting(key_name)
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn download_artifact_resumable(
    app: &AppHandle,
    catalog_id: &str,
    artifact_index: usize,
    artifact_count: usize,
    artifact: &MediaArtifact,
    dest_path: &Path,
    cancel_flag: &Arc<AtomicBool>,
    bearer_token: Option<&str>,
) -> Result<u64, String> {
    let part_path = PathBuf::from(format!("{}.part", dest_path.to_string_lossy()));
    let mut existing_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

    let client = reqwest::Client::builder()
        .user_agent("Kiln-Studio/0.2")
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let auth_header = bearer_token
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| format!("Bearer {t}"));

    let mut req = client.get(&artifact.url);
    if let Some(ref auth) = auth_header {
        req = req.header(reqwest::header::AUTHORIZATION, auth);
    }
    if existing_len > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
    }

    let mut response = req
        .send()
        .await
        .map_err(|e| format!("download request failed for '{}': {e}", artifact.filename))?;

    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing_len > 0 {
        let _ = fs::remove_file(&part_path);
        existing_len = 0;
        let mut retry = client.get(&artifact.url);
        if let Some(ref auth) = auth_header {
            retry = retry.header(reqwest::header::AUTHORIZATION, auth);
        }
        response = retry
            .send()
            .await
            .map_err(|e| format!("download retry failed for '{}': {e}", artifact.filename))?;
    }

    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "download failed for '{}' with HTTP {status}",
            artifact.filename
        ));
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
            let percent = if total_bytes > 0 {
                ((downloaded as f64 / total_bytes as f64) * 100.0).min(100.0)
            } else {
                0.0
            };
            let _ = app.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    id: catalog_id.to_string(),
                    artifact_index,
                    artifact_count,
                    filename: artifact.filename.clone(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    percent,
                    status: "cancelled".to_string(),
                },
            );
            return Err("Download cancelled".to_string());
        }

        let chunk = chunk_res
            .map_err(|e| format!("stream error downloading '{}': {e}", artifact.filename))?;
        file.write_all(&chunk)
            .map_err(|e| format!("failed writing chunk for '{}': {e}", artifact.filename))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        if last_emit.elapsed() >= Duration::from_millis(150) {
            let percent = if total_bytes > 0 {
                ((downloaded as f64 / total_bytes as f64) * 100.0).min(100.0)
            } else {
                0.0
            };
            let _ = app.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    id: catalog_id.to_string(),
                    artifact_index,
                    artifact_count,
                    filename: artifact.filename.clone(),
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
        .map_err(|e| format!("failed to flush '{}': {e}", artifact.filename))?;
    drop(file);

    replace_file(&part_path, dest_path)?;
    Ok(downloaded)
}

pub async fn download_media_bundle(
    app: &AppHandle,
    db: &Database,
    comfy: &ComfyUiSupervisor,
    catalog_id: String,
) -> Result<Vec<String>, String> {
    let raw_entries: Vec<RawMediaCatalogEntry> = serde_json::from_str(MEDIA_CATALOG_JSON)
        .map_err(|e| format!("failed to parse media_catalog.json: {e}"))?;
    let entry = raw_entries
        .into_iter()
        .find(|e| e.id == catalog_id)
        .ok_or_else(|| format!("Unknown media catalog bundle '{catalog_id}'"))?;

    let models_dir = comfy.comfy_models_dir(db);
    fs::create_dir_all(&models_dir).map_err(|e| {
        format!(
            "failed to create ComfyUI models directory '{}': {e}",
            models_dir.display()
        )
    })?;

    let cancel_flag = comfy.register_download(&catalog_id)?;
    let _cleanup = DownloadCleanupGuard {
        comfy,
        catalog_id: catalog_id.clone(),
    };

    let artifact_count = entry.artifacts.len();
    let mut saved_paths = Vec::with_capacity(artifact_count);
    let mut last_filename = String::new();
    let mut last_bytes = 0u64;

    for (idx, artifact) in entry.artifacts.iter().enumerate() {
        let subdir = artifact.target_subdir.trim_matches(|c| c == '/' || c == '\\');
        let fname = artifact.filename.trim_matches(|c| c == '/' || c == '\\');
        let rel_path = format!("{subdir}/{fname}");
        let dest_path = resolve_inside_dir(&models_dir, &rel_path)?;

        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "failed to create target model directory '{}': {e}",
                    parent.display()
                )
            })?;
        }

        // Skip files already present on disk so multi-file bundles never re-download completed artifacts.
        let existing_complete = dest_path.is_file()
            && fs::metadata(&dest_path).map(|m| m.len() > 0).unwrap_or(false);
        let bytes = if existing_complete {
            let existing_size = fs::metadata(&dest_path).map(|m| m.len()).unwrap_or(0);
            let _ = app.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    id: catalog_id.clone(),
                    artifact_index: idx,
                    artifact_count,
                    filename: artifact.filename.clone(),
                    downloaded_bytes: existing_size,
                    total_bytes: existing_size,
                    percent: 100.0,
                    status: "downloading".to_string(),
                },
            );
            existing_size
        } else {
            let _ = app.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    id: catalog_id.clone(),
                    artifact_index: idx,
                    artifact_count,
                    filename: artifact.filename.clone(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0.0,
                    status: "connecting".to_string(),
                },
            );
            let auth_token = resolve_media_auth_token(db, &artifact.url);
            download_artifact_resumable(
                app,
                &catalog_id,
                idx,
                artifact_count,
                artifact,
                &dest_path,
                &cancel_flag,
                auth_token.as_deref(),
            )
            .await?
        };

        last_filename = artifact.filename.clone();
        last_bytes = bytes;
        saved_paths.push(dest_path.to_string_lossy().to_string());
    }

    let _ = app.emit(
        "media-download-progress",
        MediaDownloadProgressEvent {
            id: catalog_id,
            artifact_index: artifact_count.saturating_sub(1),
            artifact_count,
            filename: last_filename,
            downloaded_bytes: last_bytes,
            total_bytes: last_bytes,
            percent: 100.0,
            status: "completed".to_string(),
        },
    );

    Ok(saved_paths)
}

pub fn cancel_media_download(comfy: &ComfyUiSupervisor, catalog_id: &str) {
    comfy.cancel_media_download(catalog_id);
}

pub fn delete_generation_with_file(
    db: &Database,
    comfy: &ComfyUiSupervisor,
    id: String,
) -> Result<(), String> {
    let output_path = db.delete_studio_generation(&id)?;
    if let Some(raw_path) = output_path {
        let outputs_dir = comfy.outputs_dir(db);
        if outputs_dir.exists() {
            if let Ok(safe_path) = resolve_existing_or_stored_inside_dir(&outputs_dir, &raw_path) {
                match fs::remove_file(&safe_path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == ErrorKind::NotFound => {}
                    Err(e) => {
                        return Err(format!(
                            "deleted database record, but failed to remove output file '{}': {e}",
                            safe_path.display()
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

fn open_folder_in_os(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("explorer");
        cmd.arg(dir).creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map_err(|e| format!("failed to open outputs folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("failed to open outputs folder: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("failed to open outputs folder: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn studio_download_model_bundle(
    app: AppHandle,
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    catalog_id: String,
) -> Result<Vec<String>, String> {
    download_media_bundle(&app, &db, &comfy, catalog_id).await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteMediaBundleResult {
    pub catalog_id: String,
    pub deleted_files: Vec<String>,
    pub freed_bytes: u64,
}

pub fn delete_media_bundle_files(
    models_dir: &Path,
    catalog_id: &str,
) -> Result<DeleteMediaBundleResult, String> {
    let raw_entries: Vec<RawMediaCatalogEntry> = serde_json::from_str(MEDIA_CATALOG_JSON)
        .map_err(|e| format!("failed to parse media_catalog.json: {e}"))?;
    let target = raw_entries
        .iter()
        .find(|e| e.id == catalog_id)
        .ok_or_else(|| format!("Media bundle '{catalog_id}' not found in catalog"))?;

    // Preserve shared artifacts (e.g. VAE / text encoder) still used by another installed bundle.
    let mut shared_in_use: HashSet<PathBuf> = HashSet::new();
    for other in &raw_entries {
        if other.id == catalog_id || other.artifacts.is_empty() {
            continue;
        }
        let other_installed = other.artifacts.iter().all(|a| {
            let sub = a.target_subdir.trim_matches(|c| c == '/' || c == '\\');
            let fname = a.filename.trim_matches(|c| c == '/' || c == '\\');
            let p = models_dir.join(sub).join(fname);
            p.is_file() && fs::metadata(&p).map(|m| m.len() > 0).unwrap_or(false)
        });
        if other_installed {
            for a in &other.artifacts {
                let sub = a.target_subdir.trim_matches(|c| c == '/' || c == '\\');
                let fname = a.filename.trim_matches(|c| c == '/' || c == '\\');
                shared_in_use.insert(models_dir.join(sub).join(fname));
            }
        }
    }

    let mut deleted_files = Vec::new();
    let mut freed_bytes = 0u64;

    for artifact in &target.artifacts {
        let sub = artifact.target_subdir.trim_matches(|c| c == '/' || c == '\\');
        let fname = artifact.filename.trim_matches(|c| c == '/' || c == '\\');
        let file_path = models_dir.join(sub).join(fname);
        let part_path = models_dir.join(sub).join(format!("{fname}.part"));

        if part_path.is_file() {
            let sz = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&part_path).is_ok() {
                freed_bytes = freed_bytes.saturating_add(sz);
                deleted_files.push(format!("{fname}.part"));
            }
        }

        if file_path.is_file() && !shared_in_use.contains(&file_path) {
            let sz = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
            fs::remove_file(&file_path).map_err(|e| {
                format!("Failed to delete '{}': {e}", file_path.display())
            })?;
            freed_bytes = freed_bytes.saturating_add(sz);
            deleted_files.push(fname.to_string());
        }
    }

    Ok(DeleteMediaBundleResult {
        catalog_id: catalog_id.to_string(),
        deleted_files,
        freed_bytes,
    })
}

#[tauri::command]
pub fn studio_delete_media_bundle(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    catalog_id: String,
) -> Result<DeleteMediaBundleResult, String> {
    cancel_media_download(&comfy, &catalog_id);
    let models_dir = comfy.comfy_models_dir(&db);
    delete_media_bundle_files(&models_dir, &catalog_id)
}

#[tauri::command]
pub fn studio_cancel_media_download(
    comfy: State<'_, ComfyUiSupervisor>,
    catalog_id: String,
) -> Result<(), String> {
    cancel_media_download(&comfy, &catalog_id);
    Ok(())
}

#[tauri::command]
pub fn studio_scan_loras(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<Vec<LocalLoraFile>, String> {
    Ok(scan_loras_dir(&comfy.loras_dir(&db)))
}

#[tauri::command]
pub async fn studio_check_lora_link(
    db: State<'_, Database>,
    url: String,
) -> Result<LoraPreview, String> {
    let trimmed = url.trim();
    let host = validate_lora_host(trimmed)?;
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("failed to parse LoRA URL: {e}"))?;

    let client = reqwest::Client::builder()
        .user_agent("Kiln-Studio/0.2")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    if host.ends_with("civitai.com") || host.ends_with("civitai.red") {
        let api_host = if host.ends_with("civitai.red") {
            "civitai.red"
        } else {
            "civitai.com"
        };
        let segments: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        let model_id = segments
            .windows(2)
            .find(|w| w[0].eq_ignore_ascii_case("models"))
            .map(|w| w[1])
            .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
            .ok_or_else(|| {
                "CivitAI link must look like https://civitai.com/models/<id>.".to_string()
            })?;
        let preferred_version_id = parsed
            .query_pairs()
            .find(|(k, _)| k == "modelVersionId")
            .map(|(_, v)| v.into_owned());

        let api_url = format!("https://{api_host}/api/v1/models/{model_id}");
        let mut req = client.get(&api_url);
        if let Some(key) = resolve_media_auth_token(&db, &api_url) {
            req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {key}"));
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("CivitAI lookup failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("CivitAI returned HTTP {}", resp.status()));
        }
        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("failed to parse CivitAI response: {e}"))?;
        return extract_civitai_model_preview(&body, api_host, preferred_version_id.as_deref())
            .ok_or_else(|| "No .safetensors file found for this CivitAI model.".to_string());
    }

    // Hugging Face direct file URL (convert /blob/ -> /resolve/ when needed)
    let resolved_url = trimmed.replacen("/blob/", "/resolve/", 1);
    let resolved_parsed = reqwest::Url::parse(&resolved_url)
        .map_err(|e| format!("failed to parse Hugging Face URL: {e}"))?;
    let segments: Vec<&str> = resolved_parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    let filename = segments
        .last()
        .copied()
        .unwrap_or_default()
        .to_string();
    if !filename.to_ascii_lowercase().ends_with(".safetensors") {
        return Err(
            "Hugging Face link must point directly to a .safetensors LoRA file.".to_string(),
        );
    }

    let mut head_req = client.head(&resolved_url);
    if let Some(token) = resolve_media_auth_token(&db, &resolved_url) {
        head_req = head_req.header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let size_bytes = match head_req.send().await {
        Ok(resp) if resp.status().is_success() => resp
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0),
        _ => 0,
    };

    let repo_label = if segments.len() >= 2 {
        format!("{}/{}", segments[0], segments[1])
    } else {
        "Hugging Face".to_string()
    };
    let display_name = Path::new(&filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&filename)
        .replace(['_', '-'], " ");

    Ok(LoraPreview {
        id: format!("hf-{}", sanitize_filename(&filename)),
        name: display_name,
        description: format!("Direct .safetensors LoRA from {repo_label}."),
        base_model: "Hugging Face".to_string(),
        filename,
        size_bytes,
        download_url: resolved_url,
        source: "huggingface.co".to_string(),
    })
}

#[tauri::command]
pub async fn studio_search_civitai_loras(
    db: State<'_, Database>,
    query: String,
    mirror: String,
) -> Result<Vec<LoraPreview>, String> {
    let api_host = match mirror.trim().to_ascii_lowercase().as_str() {
        "red" | ".red" | "civitai.red" => "civitai.red",
        _ => "civitai.com",
    };

    let mut params: Vec<(&str, &str)> = vec![("types", "LORA"), ("limit", "12")];
    let trimmed_query = query.trim();
    if !trimmed_query.is_empty() {
        params.push(("query", trimmed_query));
    }
    let search_url = reqwest::Url::parse_with_params(
        &format!("https://{api_host}/api/v1/models"),
        &params,
    )
    .map_err(|e| format!("failed to build CivitAI search URL: {e}"))?;

    let client = reqwest::Client::builder()
        .user_agent("Kiln-Studio/0.2")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let mut req = client.get(search_url.clone());
    if let Some(key) = resolve_media_auth_token(&db, search_url.as_str()) {
        req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {key}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("CivitAI search failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("CivitAI search returned HTTP {}", resp.status()));
    }

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("failed to parse CivitAI search response: {e}"))?;
    let items = body
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let previews = items
        .iter()
        .filter_map(|item| extract_civitai_model_preview(item, api_host, None))
        .collect();
    Ok(previews)
}

#[tauri::command]
pub async fn studio_download_lora(
    app: AppHandle,
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    download_url: String,
    filename: String,
) -> Result<LocalLoraFile, String> {
    validate_lora_host(&download_url)?;
    let safe_filename = sanitize_lora_filename(&filename)?;

    let loras_dir = comfy.loras_dir(&db);
    fs::create_dir_all(&loras_dir).map_err(|e| {
        format!(
            "failed to create ComfyUI loras directory '{}': {e}",
            loras_dir.display()
        )
    })?;
    let dest_path = resolve_inside_dir(&loras_dir, &safe_filename)?;

    let download_id = format!("lora:{safe_filename}");
    let cancel_flag = comfy.register_download(&download_id)?;
    let _cleanup = DownloadCleanupGuard {
        comfy: &comfy,
        catalog_id: download_id.clone(),
    };

    let artifact = MediaArtifact {
        url: download_url.trim().to_string(),
        target_subdir: "loras".to_string(),
        filename: safe_filename.clone(),
        size_mb: 0,
    };

    let auth_token = resolve_media_auth_token(&db, &artifact.url);
    let bytes = download_artifact_resumable(
        &app,
        &download_id,
        0,
        1,
        &artifact,
        &dest_path,
        &cancel_flag,
        auth_token.as_deref(),
    )
    .await?;

    let _ = app.emit(
        "media-download-progress",
        MediaDownloadProgressEvent {
            id: download_id,
            artifact_index: 0,
            artifact_count: 1,
            filename: safe_filename.clone(),
            downloaded_bytes: bytes,
            total_bytes: bytes,
            percent: 100.0,
            status: "completed".to_string(),
        },
    );

    Ok(LocalLoraFile {
        filename: safe_filename,
        path: dest_path.to_string_lossy().to_string(),
        size_mb: bytes / (1024 * 1024),
    })
}

#[tauri::command]
pub fn studio_delete_generation(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    id: String,
) -> Result<(), String> {
    delete_generation_with_file(&db, &comfy, id)
}

#[tauri::command]
pub fn studio_open_outputs_folder(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
) -> Result<String, String> {
    let dir = comfy.outputs_dir(&db);
    fs::create_dir_all(&dir).map_err(|e| {
        format!(
            "failed to create outputs directory '{}': {e}",
            dir.display()
        )
    })?;
    open_folder_in_os(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn test_media_catalog_multi_file_bundles_and_fit() {
        let hw = HardwareTelemetry {
            cpu_name: "Test CPU".to_string(),
            ram_total_mb: 16384,
            ram_used_mb: 4096,
            gpu_name: Some("NVIDIA GeForce RTX 4050 Laptop GPU".to_string()),
            vram_total_mb: Some(6144),
            vram_used_mb: Some(512),
        };
        let entries = ComfyUiSupervisor::load_media_catalog_with_fit(&hw)
            .expect("media catalog should parse");
        assert!(entries.len() >= 7, "expected at least 7 media catalog entries");

        let lanes: std::collections::HashSet<&str> =
            entries.iter().map(|e| e.lane.as_str()).collect();
        for required_lane in ["image", "video", "music", "3d"] {
            assert!(
                lanes.contains(required_lane),
                "missing lane {required_lane}"
            );
        }

        let flux = entries
            .iter()
            .find(|e| e.id == "flux-1-schnell-gguf-q4")
            .expect("flux bundle present");
        assert!(
            flux.artifacts.len() >= 3,
            "flux bundle must contain multiple artifacts (unet/text_encoders/vae)"
        );
        assert_eq!(flux.fit_status, FitStatus::PartialOffload);

        for entry in &entries {
            assert!(!entry.artifacts.is_empty(), "entry {} has no artifacts", entry.id);
            for art in &entry.artifacts {
                assert!(art.url.starts_with("https://"));
                assert!(!art.target_subdir.is_empty());
                assert!(!art.filename.is_empty());
            }
        }
    }

    #[test]
    fn test_comfyui_supervisor_shutdown_clears_child() {
        let supervisor = ComfyUiSupervisor::new(std::env::temp_dir());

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

        supervisor.shutdown();
        assert!(!supervisor.has_active_child());
    }

    #[tokio::test]
    async fn test_vram_handoff_graceful_when_engines_offline() {
        let engine = EngineSupervisor::new();
        let comfy = ComfyUiSupervisor::new(std::env::temp_dir());

        // Must complete cleanly without panicking or erroring when neither llama-server,
        // Ollama, nor ComfyUI is running.
        comfy.prepare_vram_for_studio(&engine).await;
        assert_eq!(engine.take_evicted_model_id(), None);
        comfy.free_vram_if_running().await;
    }

    #[test]
    fn test_storage_dir_uses_default_or_custom_setting() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let default_dir = PathBuf::from("C:/default-kiln");
        let comfy = ComfyUiSupervisor::new(default_dir.clone());

        assert_eq!(comfy.storage_dir(&db), default_dir);
        assert_eq!(comfy.comfy_dir(&db), default_dir.join("comfyui"));
        assert_eq!(comfy.outputs_dir(&db), default_dir.join("outputs"));

        db.set_setting(STUDIO_STORAGE_DIR_KEY, "D:/StudioData")
            .expect("set custom storage dir");
        assert_eq!(comfy.storage_dir(&db), PathBuf::from("D:/StudioData"));
        assert_eq!(
            comfy.comfy_dir(&db),
            PathBuf::from("D:/StudioData").join("comfyui")
        );
    }

    #[test]
    fn test_custom_node_install_refuses_external_comfyui() {
        let err = validate_custom_node_install_allowed(false, "animatediff")
            .expect_err("external ComfyUI must refuse automated custom node install");
        assert!(
            err.to_lowercase().contains("external"),
            "error should explain external ComfyUI refusal: {err}"
        );
        assert!(
            err.contains("git clone"),
            "error should provide copyable git clone instructions: {err}"
        );
        assert!(
            err.contains("pip install"),
            "error should provide copyable pip install instructions: {err}"
        );

        let spec = validate_custom_node_install_allowed(true, "animatediff")
            .expect("managed ComfyUI should allow vetted custom node pack");
        assert_eq!(spec.id, "animatediff");
        assert!(spec.repo_url.starts_with("https://github.com/"));
    }

    #[test]
    fn test_resolve_inside_dir_blocks_escape() {
        let base = std::env::temp_dir().join(format!("kiln_resolve_test_{}", Uuid::new_v4()));
        fs::create_dir_all(base.join("checkpoints")).expect("create temp checkpoints dir");

        let allowed = resolve_inside_dir(&base, "checkpoints/juggernaut.safetensors")
            .expect("valid relative path inside base should succeed");
        assert!(allowed.ends_with(Path::new("checkpoints").join("juggernaut.safetensors")));

        assert!(
            resolve_inside_dir(&base, "../../evil.txt").is_err(),
            "parent traversal must be blocked"
        );
        assert!(
            resolve_inside_dir(&base, "../outside.safetensors").is_err(),
            "single parent traversal must be blocked"
        );
        #[cfg(target_os = "windows")]
        assert!(
            resolve_inside_dir(&base, r"C:\Windows\System32\cmd.exe").is_err(),
            "external absolute path must be blocked"
        );
        #[cfg(not(target_os = "windows"))]
        assert!(
            resolve_inside_dir(&base, "/etc/passwd").is_err(),
            "external absolute path must be blocked"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_scan_loras_dir_finds_safetensors_only() {
        let dir = std::env::temp_dir().join(format!("kiln_loras_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp loras dir");
        fs::write(dir.join("char_a.safetensors"), b"fake-lora-weights").expect("write lora");
        fs::write(dir.join("readme.txt"), b"notes").expect("write txt");
        fs::write(dir.join("preview.png"), b"png").expect("write png");

        let found = scan_loras_dir(&dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].filename, "char_a.safetensors");
        assert!(found[0].path.ends_with("char_a.safetensors"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_delete_generation_with_file_guards_outputs_dir() {
        let base = std::env::temp_dir().join(format!("kiln_del_gen_test_{}", Uuid::new_v4()));
        let outputs = base.join("outputs");
        let outside = base.join("outside.png");
        fs::create_dir_all(&outputs).expect("create outputs dir");
        let inside_file = outputs.join("gen_1.png");
        fs::write(&inside_file, b"inside").expect("write inside file");
        fs::write(&outside, b"outside").expect("write outside file");

        let db = Database::open_in_memory().expect("open in-memory db");
        let comfy = ComfyUiSupervisor::new(base.clone());

        let rec_inside = db
            .insert_studio_generation(InsertStudioGenerationInput {
                id: Some("gen-inside".to_string()),
                lane: "image".to_string(),
                prompt: "inside".to_string(),
                negative_prompt: None,
                model_name: "sdxl".to_string(),
                loras_json: "[]".to_string(),
                params_json: "{}".to_string(),
                output_path: inside_file.to_string_lossy().to_string(),
                mime_type: "image/png".to_string(),
                seed: Some(1),
            })
            .expect("insert inside gen");

        let rec_outside = db
            .insert_studio_generation(InsertStudioGenerationInput {
                id: Some("gen-outside".to_string()),
                lane: "image".to_string(),
                prompt: "outside".to_string(),
                negative_prompt: None,
                model_name: "sdxl".to_string(),
                loras_json: "[]".to_string(),
                params_json: "{}".to_string(),
                output_path: outside.to_string_lossy().to_string(),
                mime_type: "image/png".to_string(),
                seed: Some(2),
            })
            .expect("insert outside gen");

        delete_generation_with_file(&db, &comfy, rec_inside.id)
            .expect("delete inside generation");
        assert!(!inside_file.exists(), "inside output file should be deleted");

        delete_generation_with_file(&db, &comfy, rec_outside.id)
            .expect("delete outside generation record safely");
        assert!(outside.exists(), "file outside outputs_dir must NOT be deleted");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_register_download_rejects_duplicate_active_id() {
        let comfy = ComfyUiSupervisor::new(std::env::temp_dir());
        let _flag = comfy
            .register_download("sdxl-juggernaut")
            .expect("first registration should succeed");
        let dup_err = comfy
            .register_download("sdxl-juggernaut")
            .expect_err("duplicate active download must be rejected");
        assert!(dup_err.contains("Download already in progress for sdxl-juggernaut"));

        comfy.clear_download("sdxl-juggernaut");
        assert!(comfy.register_download("sdxl-juggernaut").is_ok());
    }

    #[test]
    fn test_decode_data_url_image_handles_png_and_rejects_malformed() {
        let payload = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nFAKE");
        let data_url = format!("data:image/png;base64,{payload}");

        let (filename, bytes) = decode_data_url_image(&data_url)
            .expect("valid data URL should decode")
            .expect("should return Some for data:image/ URL");
        assert!(filename.starts_with("kiln_mask_"));
        assert!(filename.ends_with(".png"));
        assert_eq!(bytes, b"\x89PNG\r\n\x1a\nFAKE");

        assert!(
            decode_data_url_image("C:\\Kiln\\outputs\\sample.png")
                .expect("regular path should not error")
                .is_none()
        );
        assert!(decode_data_url_image("data:image/png;base64,!!!not-base64!!!").is_err());
        assert!(decode_data_url_image("data:image/png;base64,").is_err());
    }

    #[test]
    fn test_validate_lora_host_allows_only_civitai_and_hf() {
        for allowed in [
            "https://civitai.com/models/12345",
            "https://www.civitai.com/models/12345",
            "https://civitai.red/models/67890",
            "https://www.civitai.red/models/67890",
            "https://huggingface.co/nerijs/pixel-art-xl/resolve/main/pixel-art-xl.safetensors",
            "https://www.huggingface.co/nerijs/pixel-art-xl/blob/main/pixel-art-xl.safetensors",
            "https://hf.co/nerijs/pixel-art-xl/resolve/main/pixel-art-xl.safetensors",
            "HTTPS://CIVITAI.COM/models/42",
        ] {
            assert!(
                validate_lora_host(allowed).is_ok(),
                "expected allowed URL to pass: {allowed}"
            );
        }

        for rejected in [
            "http://civitai.com/models/12345",
            "https://evil.com/lora.safetensors",
            "https://civitai.com.evil.com/models/12345",
            "https://civitai.com@evil.com/models/12345",
            "file:///C:/Windows/win.ini",
            "not-a-url",
        ] {
            assert!(
                validate_lora_host(rejected).is_err(),
                "expected disallowed URL to fail: {rejected}"
            );
        }
    }

    #[test]
    fn test_inspect_comfyui_node_packs() {
        let root = std::env::temp_dir().join(format!("kiln-comfy-packs-{}", std::process::id()));
        let custom_nodes = root.join("custom_nodes");
        fs::create_dir_all(custom_nodes.join("ComfyUI-GGUF")).expect("create gguf pack dir");
        fs::create_dir_all(custom_nodes.join("ComfyUI-BRIA_AI-RMBG")).expect("create rmbg alias");

        let packs = inspect_comfyui_node_packs(&custom_nodes, None);
        assert_eq!(packs.len(), 5);

        let gguf = packs.iter().find(|p| p.id == "ComfyUI-GGUF").expect("gguf entry");
        assert!(gguf.installed);

        let rmbg = packs.iter().find(|p| p.id == "ComfyUI-RMBG").expect("rmbg entry");
        assert!(rmbg.installed);

        let vhs = packs
            .iter()
            .find(|p| p.id == "ComfyUI-VideoHelperSuite")
            .expect("vhs entry");
        assert!(!vhs.installed);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_apply_custom_node_compat_patches_framepack() {
        let root = std::env::temp_dir().join(format!(
            "kiln-framepack-patch-{}",
            Uuid::new_v4()
        ));
        let helper_dir = root.join("diffusers_helper");
        fs::create_dir_all(&helper_dir).expect("create diffusers_helper dir");
        let dit_common = helper_dir.join("dit_common.py");
        let original = "import torch\nfrom diffusers.models.normalization import RMSNorm, LayerNorm, FP32LayerNorm, AdaLayerNormContinuous\n\nclass Demo:\n    pass\n";
        fs::write(&dit_common, original).expect("write dit_common.py");

        // Non-framepack node_id should not modify the file.
        assert!(!apply_custom_node_compat_patches(&root, "animatediff").expect("noop patch"));
        assert_eq!(fs::read_to_string(&dit_common).unwrap(), original);

        // First call patches framepack dit_common.py.
        assert!(apply_custom_node_compat_patches(&root, "framepack").expect("apply patch"));
        let patched = fs::read_to_string(&dit_common).unwrap();
        assert!(!patched.contains("RMSNorm, LayerNorm, FP32LayerNorm"));
        assert!(patched.contains("LayerNorm = torch.nn.LayerNorm"));

        // Second call is idempotent.
        assert!(!apply_custom_node_compat_patches(&root, "framepack").expect("idempotent patch"));
        assert_eq!(fs::read_to_string(&dit_common).unwrap(), patched);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_modern_combo_and_explicit_checkpoint() {
        let info = serde_json::json!({"CheckpointLoaderSimple":{"input":{"required":{
            "ckpt_name":["COMBO",{"options":["installed.safetensors"]}]
        }}}});
        let mut graph = serde_json::json!({"1":{"class_type":"CheckpointLoaderSimple",
            "inputs":{"ckpt_name":"missing.safetensors"}}});
        assert!(reconcile_installed_models_in_graph(&mut graph, &info, false).is_err());
        reconcile_installed_models_in_graph(&mut graph, &info, true).unwrap();
        assert_eq!(graph["1"]["inputs"]["ckpt_name"], "installed.safetensors");
    }

    #[test]
    fn test_reconcile_installed_models_prefers_sd15_for_animatediff() {
        let base_graph = || {
            serde_json::json!({
                "1": {
                    "class_type": "CheckpointLoaderSimple",
                    "inputs": { "ckpt_name": "Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors" }
                },
                "2": {
                    "class_type": "ADE_LoadAnimateDiffModel",
                    "inputs": { "model_name": "animatediff_lightning_4step_comfyui.safetensors" }
                }
            })
        };

        // When both SDXL and SD 1.5 checkpoints exist, AnimateDiff switches to SD 1.5.
        let mut graph_with_sd15 = base_graph();
        let object_info_mixed = serde_json::json!({
            "CheckpointLoaderSimple": {
                "input": {
                    "required": {
                        "ckpt_name": [["Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors", "dreamshaper_8.safetensors"]]
                    }
                }
            },
            "ADE_LoadAnimateDiffModel": {
                "input": {
                    "required": {
                        "model_name": [["animatediff_lightning_4step_comfyui.safetensors"]]
                    }
                }
            }
        });
        reconcile_installed_models_in_graph(&mut graph_with_sd15, &object_info_mixed, false)
            .expect("should pick SD 1.5 checkpoint for AnimateDiff");
        assert_eq!(
            graph_with_sd15["1"]["inputs"]["ckpt_name"],
            "dreamshaper_8.safetensors"
        );

        // When only SDXL checkpoints exist, AnimateDiff returns a clear actionable error.
        let mut graph_sdxl_only = base_graph();
        let object_info_sdxl_only = serde_json::json!({
            "CheckpointLoaderSimple": {
                "input": {
                    "required": {
                        "ckpt_name": [["Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors", "ponyDiffusionV6XL.safetensors"]]
                    }
                }
            },
            "ADE_LoadAnimateDiffModel": {
                "input": {
                    "required": {
                        "model_name": [["animatediff_lightning_4step_comfyui.safetensors"]]
                    }
                }
            }
        });
        let err = reconcile_installed_models_in_graph(&mut graph_sdxl_only, &object_info_sdxl_only, false)
            .expect_err("should reject SDXL-only setup for AnimateDiff");
        assert!(err.contains("AnimateDiff video requires an SD 1.5 base checkpoint"));
        assert!(err.contains("DreamShaper 8"));
    }

    #[test]
    fn test_format_comfy_error_body_value_not_in_list() {
        let body = r#"{
            "error": {"type": "prompt_outputs_failed_validation", "message": "Prompt outputs failed validation"},
            "node_errors": {
                "1": {
                    "class_type": "CheckpointLoaderSimple",
                    "errors": [{
                        "type": "value_not_in_list",
                        "message": "Value not in list",
                        "details": "ckpt_name: 'missing_model.safetensors' not in ['dreamshaper_8.safetensors']",
                        "extra_info": {
                            "input_name": "ckpt_name",
                            "received_value": "missing_model.safetensors"
                        }
                    }]
                }
            }
        }"#;
        let msg = format_comfy_error_body("/prompt", reqwest::StatusCode::BAD_REQUEST, body);
        assert!(msg.contains("Selected model 'missing_model.safetensors'"));
        assert!(msg.contains("ckpt_name"));
        assert!(msg.contains("Media Models"));
        assert!(!msg.contains("node_errors"));
    }

    #[test]
    fn test_migrate_legacy_comfy_models_moves_pre_portable_downloads() {
        let root = std::env::temp_dir().join(format!("kiln-migrate-test-{}", Uuid::new_v4()));
        let legacy_ckpt = root
            .join("ComfyUI")
            .join("models")
            .join("checkpoints")
            .join("DreamShaperXL_Turbo_v2_1.safetensors");
        let active_dir = root
            .join("ComfyUI_windows_portable")
            .join("ComfyUI")
            .join("models");
        let stale_part = active_dir
            .join("checkpoints")
            .join("DreamShaperXL_Turbo_v2_1.safetensors.part");

        fs::create_dir_all(legacy_ckpt.parent().unwrap()).unwrap();
        fs::create_dir_all(stale_part.parent().unwrap()).unwrap();
        fs::write(&legacy_ckpt, b"model-weights").unwrap();
        fs::write(&stale_part, b"partial").unwrap();

        migrate_legacy_comfy_models(&root.join("ComfyUI").join("models"), &active_dir);

        let moved = active_dir
            .join("checkpoints")
            .join("DreamShaperXL_Turbo_v2_1.safetensors");
        assert!(moved.is_file());
        assert_eq!(fs::read(&moved).unwrap(), b"model-weights");
        assert!(!legacy_ckpt.exists());
        assert!(!stale_part.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_delete_media_bundle_files_removes_unshared_and_keeps_shared() {
        let root = std::env::temp_dir().join(format!("kiln-del-bundle-{}", Uuid::new_v4()));
        let ckpt = root
            .join("checkpoints")
            .join("DreamShaperXL_Turbo_v2_1.safetensors");
        let part = root
            .join("checkpoints")
            .join("DreamShaperXL_Turbo_v2_1.safetensors.part");
        fs::create_dir_all(ckpt.parent().unwrap()).unwrap();
        fs::write(&ckpt, b"1234567890").unwrap();
        fs::write(&part, b"12345").unwrap();

        let res = delete_media_bundle_files(&root, "dreamshaper-xl-turbo-v2")
            .expect("delete bundle should succeed");
        assert_eq!(res.freed_bytes, 15);
        assert!(!ckpt.exists());
        assert!(!part.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
