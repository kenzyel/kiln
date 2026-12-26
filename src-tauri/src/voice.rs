use crate::db::Database;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sysinfo::Disks;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const VOICE_PROFILE_SETTING_KEY: &str = "voice_profile";
const VOICE_SPEECH_PREFERENCES_KEY: &str = "voice_speech_preferences";
const DEFAULT_VOICE_ID: &str = "alba";
const ALLOWED_DICTATION_ENGINES: [&str; 4] = [
    "faster-whisper",
    "parakeet",
    "external-http",
    "kiln-engine",
];
const ALLOWED_TTS_ENGINES: [&str; 4] = ["voice", "piper-neural", "external-http", "kiln-engine"];
const ALLOWED_TALK_MODES: [&str; 2] = ["hands-free", "push-to-talk"];
const DOWNLOAD_SIZE_MB: u64 = 696;
const SPACE_NEEDED_MB: u64 = 2048;

const PIPER_WINDOWS_URL: &str =
    "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";
const WHISPER_WINDOWS_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip";
const WHISPER_BASE_EN_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfile {
    pub id: String,
    pub name: String,
    pub accent: String,
    pub piper_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub installed: bool,
    pub selected_voice: String,
    pub available_voices: Vec<VoiceProfile>,
    pub download_size_mb: u64,
    pub space_needed_mb: u64,
    pub free_space_gb: f64,
    pub install_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceSpeechPreferences {
    pub dictation_engine: String,
    pub tts_engine: String,
    pub talk_mode: String,
    pub mic_threshold: u8,
    pub dont_listen_while_speaking: bool,
    pub enable_read_aloud: bool,
    pub selected_mic_id: String,
    pub piper_voice: String,
}

impl Default for VoiceSpeechPreferences {
    fn default() -> Self {
        Self {
            dictation_engine: "faster-whisper".to_string(),
            tts_engine: "voice".to_string(),
            talk_mode: "hands-free".to_string(),
            mic_threshold: 0,
            dont_listen_while_speaking: true,
            enable_read_aloud: false,
            selected_mic_id: "default".to_string(),
            piper_voice: DEFAULT_VOICE_ID.to_string(),
        }
    }
}

pub fn sanitize_speech_preferences(mut prefs: VoiceSpeechPreferences) -> VoiceSpeechPreferences {
    if !ALLOWED_DICTATION_ENGINES.contains(&prefs.dictation_engine.as_str()) {
        prefs.dictation_engine = "faster-whisper".to_string();
    }
    if !ALLOWED_TTS_ENGINES.contains(&prefs.tts_engine.as_str()) {
        prefs.tts_engine = "voice".to_string();
    }
    if !ALLOWED_TALK_MODES.contains(&prefs.talk_mode.as_str()) {
        prefs.talk_mode = "hands-free".to_string();
    }
    prefs.mic_threshold = prefs.mic_threshold.min(100);

    let trimmed_mic = prefs.selected_mic_id.trim();
    prefs.selected_mic_id = if trimmed_mic.is_empty() {
        "default".to_string()
    } else {
        trimmed_mic.chars().take(128).collect()
    };

    let voice_candidate = prefs.piper_voice.trim().to_lowercase();
    let profiles = builtin_voice_profiles();
    if profiles.iter().any(|p| p.id == voice_candidate) {
        prefs.piper_voice = voice_candidate;
    } else {
        prefs.piper_voice = DEFAULT_VOICE_ID.to_string();
    }
    prefs
}

pub fn load_speech_preferences(db: &Database) -> VoiceSpeechPreferences {
    if let Ok(Some(raw)) = db.get_setting(VOICE_SPEECH_PREFERENCES_KEY) {
        if let Ok(parsed) = serde_json::from_str::<VoiceSpeechPreferences>(&raw) {
            return sanitize_speech_preferences(parsed);
        }
    }
    VoiceSpeechPreferences {
        piper_voice: resolve_selected_voice(db),
        ..VoiceSpeechPreferences::default()
    }
}

pub fn save_speech_preferences(
    db: &Database,
    prefs: VoiceSpeechPreferences,
) -> Result<VoiceSpeechPreferences, String> {
    let clean = sanitize_speech_preferences(prefs);
    let json = serde_json::to_string(&clean)
        .map_err(|e| format!("Failed to serialize speech preferences: {e}"))?;
    db.set_setting(VOICE_SPEECH_PREFERENCES_KEY, &json)?;
    db.set_setting(VOICE_PROFILE_SETTING_KEY, &clean.piper_voice)?;
    Ok(clean)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInstallProgressEvent {
    pub stage: String,
    pub percent: f64,
    pub status: String,
}

pub fn builtin_voice_profiles() -> Vec<VoiceProfile> {
    vec![
        VoiceProfile {
            id: "news-id".to_string(),
            name: "Berita".to_string(),
            accent: "Bahasa Indonesia".to_string(),
            piper_model: "id_ID-news_tts-medium".to_string(),
        },
        VoiceProfile {
            id: "alba".to_string(),
            name: "Alba".to_string(),
            accent: "Scottish English".to_string(),
            piper_model: "en_GB-alba-medium".to_string(),
        },
        VoiceProfile {
            id: "anna".to_string(),
            name: "Anna".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-amy-medium".to_string(),
        },
        VoiceProfile {
            id: "azelma".to_string(),
            name: "Azelma".to_string(),
            accent: "British English".to_string(),
            piper_model: "en_GB-aru-medium".to_string(),
        },
        VoiceProfile {
            id: "charles".to_string(),
            name: "Charles".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-ryan-medium".to_string(),
        },
        VoiceProfile {
            id: "eponine".to_string(),
            name: "Eponine".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-lessac-medium".to_string(),
        },
        VoiceProfile {
            id: "eve".to_string(),
            name: "Eve".to_string(),
            accent: "Irish English".to_string(),
            piper_model: "en_GB-jenny_dioco-medium".to_string(),
        },
        VoiceProfile {
            id: "fantine".to_string(),
            name: "Fantine".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-kristin-medium".to_string(),
        },
        VoiceProfile {
            id: "george".to_string(),
            name: "George".to_string(),
            accent: "Northern English".to_string(),
            piper_model: "en_GB-northern_english_male-medium".to_string(),
        },
        VoiceProfile {
            id: "jane".to_string(),
            name: "Jane".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-ljspeech-medium".to_string(),
        },
        VoiceProfile {
            id: "javert".to_string(),
            name: "Javert".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-joe-medium".to_string(),
        },
        VoiceProfile {
            id: "marius".to_string(),
            name: "Marius".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-bryce-medium".to_string(),
        },
        VoiceProfile {
            id: "mary".to_string(),
            name: "Mary".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-kathleen-low".to_string(),
        },
        VoiceProfile {
            id: "michael".to_string(),
            name: "Michael".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-john-medium".to_string(),
        },
        VoiceProfile {
            id: "paul".to_string(),
            name: "Paul".to_string(),
            accent: "American English".to_string(),
            piper_model: "en_US-arctic-medium".to_string(),
        },
        VoiceProfile {
            id: "vera".to_string(),
            name: "Vera".to_string(),
            accent: "British English".to_string(),
            piper_model: "en_GB-cori-medium".to_string(),
        },
    ]
}

pub struct VoiceSupervisor {
    voice_dir: PathBuf,
    install_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

impl VoiceSupervisor {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            voice_dir: app_data_dir.join("voice"),
            install_cancel: Mutex::new(None),
        }
    }

    pub fn voice_dir(&self) -> &Path {
        &self.voice_dir
    }

    fn begin_install(&self) -> Result<Arc<AtomicBool>, String> {
        let mut guard = self
            .install_cancel
            .lock()
            .map_err(|_| "Voice supervisor lock poisoned".to_string())?;
        if guard.is_some() {
            return Err("Voice runtime installation is already in progress.".to_string());
        }
        let flag = Arc::new(AtomicBool::new(false));
        *guard = Some(Arc::clone(&flag));
        Ok(flag)
    }

    fn end_install(&self) {
        if let Ok(mut guard) = self.install_cancel.lock() {
            *guard = None;
        }
    }

    pub fn shutdown(&self) {
        if let Ok(guard) = self.install_cancel.lock() {
            if let Some(flag) = guard.as_ref() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }
}

impl Drop for VoiceSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn free_disk_gb(path: &Path) -> f64 {
    let disks = Disks::new_with_refreshed_list();
    let target = std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_lowercase();
    let normalized_target = target.trim_start_matches(r"\\?\");

    let mut best_match: Option<(usize, u64)> = None;
    for disk in disks.list() {
        let mount = disk.mount_point().to_string_lossy().to_lowercase();
        let normalized_mount = mount.trim_start_matches(r"\\?\");
        if !normalized_mount.is_empty() && normalized_target.starts_with(normalized_mount) {
            let len = normalized_mount.len();
            if best_match.map(|(best_len, _)| len > best_len).unwrap_or(true) {
                best_match = Some((len, disk.available_space()));
            }
        }
    }

    let bytes = best_match
        .map(|(_, avail)| avail)
        .or_else(|| disks.list().first().map(|d| d.available_space()))
        .unwrap_or(0);

    let gb = bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    (gb * 10.0).round() / 10.0
}

fn find_whisper_binary(voice_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        voice_dir.join("whisper-cli.exe"),
        voice_dir.join("whisper.exe"),
        voice_dir.join("main.exe"),
        voice_dir.join("whisper").join("whisper-cli.exe"),
        voice_dir.join("whisper").join("whisper.exe"),
        voice_dir.join("whisper").join("main.exe"),
        voice_dir.join("whisper-cli"),
        voice_dir.join("whisper"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn find_piper_binary(voice_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        voice_dir.join("piper.exe"),
        voice_dir.join("piper").join("piper.exe"),
        voice_dir.join("piper"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn find_whisper_model(voice_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        voice_dir.join("models").join("ggml-base.en.bin"),
        voice_dir.join("ggml-base.en.bin"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn find_piper_voice_model(voice_dir: &Path, voice_id: &str) -> Option<PathBuf> {
    let profiles = builtin_voice_profiles();
    let target_model = profiles
        .iter()
        .find(|p| p.id == voice_id)
        .map(|p| p.piper_model.as_str())
        .unwrap_or("en_GB-alba-medium");

    let voices_dir = voice_dir.join("voices");
    let exact = voices_dir.join(format!("{target_model}.onnx"));
    if exact.is_file() {
        return Some(exact);
    }

    if voice_id == "news-id" { return None; }
    // Fall back to any installed .onnx voice model in the voices directory.
    if let Ok(entries) = std::fs::read_dir(&voices_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("onnx") && path.is_file() && path.file_stem().is_some_and(|s| s != "id_ID-news_tts-medium") {
                return Some(path);
            }
        }
    }
    None
}

fn is_runtime_installed(voice_dir: &Path) -> bool {
    find_whisper_binary(voice_dir).is_some() && find_piper_binary(voice_dir).is_some()
}

fn resolve_selected_voice(db: &Database) -> String {
    let profiles = builtin_voice_profiles();
    if let Ok(Some(saved)) = db.get_setting(VOICE_PROFILE_SETTING_KEY) {
        if profiles.iter().any(|p| p.id == saved) {
            return saved;
        }
    }
    DEFAULT_VOICE_ID.to_string()
}

fn build_voice_status(db: &Database, voice_dir: &Path) -> VoiceStatus {
    VoiceStatus {
        installed: is_runtime_installed(voice_dir),
        selected_voice: resolve_selected_voice(db),
        available_voices: builtin_voice_profiles(),
        download_size_mb: DOWNLOAD_SIZE_MB,
        space_needed_mb: SPACE_NEEDED_MB,
        free_space_gb: free_disk_gb(voice_dir),
        install_dir: voice_dir.to_string_lossy().to_string(),
    }
}

fn emit_progress(app: &AppHandle, stage: &str, percent: f64, status: &str) {
    let _ = app.emit(
        "voice-install-progress",
        VoiceInstallProgressEvent {
            stage: stage.to_string(),
            percent,
            status: status.to_string(),
        },
    );
}

async fn download_file_with_progress(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    cancel: &Arc<AtomicBool>,
    app: &AppHandle,
    stage: &str,
    base_percent: f64,
    span_percent: f64,
    label: &str,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("Voice runtime installation cancelled.".to_string());
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    }

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download {label}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Failed to download {label}: HTTP {}",
            response.status()
        ));
    }

    let total = response.content_length().unwrap_or(0);
    let part_path = dest.with_extension("part");
    let mut file = std::fs::File::create(&part_path)
        .map_err(|e| format!("Failed to create {}: {e}", part_path.display()))?;

    let mut downloaded: u64 = 0;
    let mut last_emitted_pct = -1.0_f64;
    let mut stream = response.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            drop(file);
            let _ = std::fs::remove_file(&part_path);
            return Err("Voice runtime installation cancelled.".to_string());
        }
        let chunk = chunk_res.map_err(|e| format!("Download stream error for {label}: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Failed writing {label}: {e}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        let ratio = if total > 0 {
            (downloaded as f64 / total as f64).min(1.0)
        } else {
            0.5
        };
        let pct = base_percent + ratio * span_percent;
        if (pct - last_emitted_pct).abs() >= 1.5 {
            last_emitted_pct = pct;
            emit_progress(app, stage, pct, &format!("Downloading {label}..."));
        }
    }

    file.flush()
        .map_err(|e| format!("Failed flushing {label}: {e}"))?;
    drop(file);
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&part_path, dest)
        .map_err(|e| format!("Failed moving {} into place: {e}", dest.display()))?;
    Ok(())
}

fn extract_zip_archive(archive_path: &Path, dest_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create {}: {e}", dest_dir.display()))?;

    let archive_str = archive_path.to_string_lossy().to_string();
    let dest_str = dest_dir.to_string_lossy().to_string();

    let mut cmd = Command::new("tar");
    cmd.args(["-xf", &archive_str, "-C", &dest_str]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let status = cmd
        .status()
        .map_err(|e| format!("Failed to invoke tar to extract {}: {e}", archive_str))?;
    if !status.success() {
        return Err(format!(
            "Archive extraction failed for {} (exit code {:?})",
            archive_str,
            status.code()
        ));
    }
    Ok(())
}

fn piper_hf_urls(piper_model: &str) -> (String, String) {
    // piper_model format: <locale>-<voice>-<quality>, e.g. en_GB-alba-medium
    let parts: Vec<&str> = piper_model.split('-').collect();
    let (locale, voice, quality) = if parts.len() >= 3 {
        (parts[0], parts[1], parts[2])
    } else {
        ("en_GB", "alba", "medium")
    };
    let lang = locale.split('_').next().unwrap_or("en");
    let base = format!(
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/{lang}/{locale}/{voice}/{quality}/{piper_model}"
    );
    let base = if locale == "id_ID" { base.replace("v1.0.0", "main") } else { base };
    (format!("{base}.onnx"), format!("{base}.onnx.json"))
}

#[tauri::command]
pub fn voice_get_preferences(db: State<'_, Database>) -> Result<VoiceSpeechPreferences, String> {
    Ok(load_speech_preferences(&db))
}

#[tauri::command]
pub fn voice_save_preferences(
    db: State<'_, Database>,
    prefs: VoiceSpeechPreferences,
) -> Result<VoiceSpeechPreferences, String> {
    save_speech_preferences(&db, prefs)
}

#[tauri::command]
pub fn voice_get_status(
    _app: AppHandle,
    db: State<'_, Database>,
    voice: State<'_, VoiceSupervisor>,
) -> Result<VoiceStatus, String> {
    Ok(build_voice_status(&db, voice.voice_dir()))
}

#[tauri::command]
pub fn voice_set_profile(
    db: State<'_, Database>,
    voice_id: String,
) -> Result<VoiceProfile, String> {
    let trimmed = voice_id.trim().to_lowercase();
    let profile = builtin_voice_profiles()
        .into_iter()
        .find(|p| p.id == trimmed)
        .ok_or_else(|| format!("Unknown voice profile '{voice_id}'."))?;
    db.set_setting(VOICE_PROFILE_SETTING_KEY, &profile.id)?;
    Ok(profile)
}

#[tauri::command]
pub async fn voice_install_runtime(
    app: AppHandle,
    db: State<'_, Database>,
    voice: State<'_, VoiceSupervisor>,
) -> Result<VoiceStatus, String> {
    let cancel = voice.begin_install()?;
    let voice_dir = voice.voice_dir().to_path_buf();
    let selected_id = resolve_selected_voice(&db);
    let selected_profile = builtin_voice_profiles()
        .into_iter()
        .find(|p| p.id == selected_id)
        .unwrap_or_else(|| builtin_voice_profiles().remove(0));

    let result: Result<(), String> = async {
        std::fs::create_dir_all(&voice_dir)
            .map_err(|e| format!("Failed to create voice directory: {e}"))?;

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

        // 1. Piper TTS Windows binary
        emit_progress(&app, "piper", 5.0, "Downloading Piper TTS runtime...");
        let piper_zip = voice_dir.join("piper_windows_amd64.zip");
        download_file_with_progress(
            &client,
            PIPER_WINDOWS_URL,
            &piper_zip,
            &cancel,
            &app,
            "piper",
            5.0,
            25.0,
            "Piper TTS",
        )
        .await?;
        emit_progress(&app, "piper", 32.0, "Extracting Piper TTS...");
        extract_zip_archive(&piper_zip, &voice_dir)?;
        let _ = std::fs::remove_file(&piper_zip);

        // 2. Whisper STT Windows binary
        emit_progress(&app, "whisper", 35.0, "Downloading Whisper STT runtime...");
        let whisper_zip = voice_dir.join("whisper-bin-x64.zip");
        download_file_with_progress(
            &client,
            WHISPER_WINDOWS_URL,
            &whisper_zip,
            &cancel,
            &app,
            "whisper",
            35.0,
            20.0,
            "Whisper STT",
        )
        .await?;
        emit_progress(&app, "whisper", 56.0, "Extracting Whisper STT...");
        extract_zip_archive(&whisper_zip, &voice_dir.join("whisper"))?;
        let _ = std::fs::remove_file(&whisper_zip);

        // 3. Whisper base.en model
        emit_progress(&app, "whisper-model", 58.0, "Downloading Whisper base.en model...");
        let whisper_model_path = voice_dir.join("models").join("ggml-base.en.bin");
        download_file_with_progress(
            &client,
            WHISPER_BASE_EN_URL,
            &whisper_model_path,
            &cancel,
            &app,
            "whisper-model",
            58.0,
            27.0,
            "Whisper base.en model",
        )
        .await?;

        // 4. Selected Piper voice ONNX model + config
        let (onnx_url, json_url) = piper_hf_urls(&selected_profile.piper_model);
        let voices_dir = voice_dir.join("voices");
        let onnx_path = voices_dir.join(format!("{}.onnx", selected_profile.piper_model));
        let json_path = voices_dir.join(format!("{}.onnx.json", selected_profile.piper_model));

        emit_progress(
            &app,
            "voice-model",
            86.0,
            &format!("Downloading {} voice model...", selected_profile.name),
        );
        download_file_with_progress(
            &client,
            &onnx_url,
            &onnx_path,
            &cancel,
            &app,
            "voice-model",
            86.0,
            11.0,
            &format!("{} voice", selected_profile.name),
        )
        .await?;
        download_file_with_progress(
            &client,
            &json_url,
            &json_path,
            &cancel,
            &app,
            "voice-model",
            97.0,
            2.0,
            &format!("{} voice config", selected_profile.name),
        )
        .await?;

        emit_progress(&app, "complete", 100.0, "Local Voice runtime installed.");
        Ok(())
    }
    .await;

    voice.end_install();
    result?;
    Ok(build_voice_status(&db, &voice_dir))
}

#[tauri::command]
pub fn pandu_voice_ready(voice: State<'_, VoiceSupervisor>) -> bool {
    let dir = voice.voice_dir();
    find_whisper_binary(dir).is_some() && dir.join("models/ggml-small.bin").is_file()
}

#[tauri::command]
pub async fn voice_transcribe_wav(
    app: AppHandle,
    audio_base64: String,
    language: Option<String>,
) -> Result<String, String> {
    let voice_dir = app.state::<VoiceSupervisor>().voice_dir().to_path_buf();
    let whisper_bin = find_whisper_binary(&voice_dir).ok_or_else(|| {
        "Local Whisper runtime is not installed. Click Install in Voice or switch to Browser Speech."
            .to_string()
    })?;
    let indonesian = language.as_deref() == Some("id");
    let model_path = if indonesian {
        let model = voice_dir.join("models/ggml-small.bin");
        if !model.is_file() {
            return Err("Model Whisper multibahasa tidak tersedia.".into());
        }
        model
    } else {
        find_whisper_model(&voice_dir).ok_or_else(|| {
            "Whisper base.en model is missing. Re-run Voice runtime installation.".to_string()
        })?
    };

    let raw_b64 = if let Some((_, payload)) = audio_base64.split_once(";base64,") {
        payload.trim()
    } else {
        audio_base64.trim()
    };
    let wav_bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("Invalid base64 WAV audio: {e}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        let tmp_wav = std::env::temp_dir().join(format!("kiln-voice-{}.wav", Uuid::new_v4()));
        std::fs::write(&tmp_wav, &wav_bytes)
            .map_err(|e| format!("Failed to write temporary WAV file: {e}"))?;

        let mut cmd = Command::new(&whisper_bin);
        if indonesian { cmd.args(["-l", "id"]); }
        cmd.args([
            "-m",
            &model_path.to_string_lossy(),
            "-f",
            &tmp_wav.to_string_lossy(),
            "--no-timestamps",
            "-nt",
        ]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd.output();
        let _ = std::fs::remove_file(&tmp_wav);

        let output = output.map_err(|e| format!("Failed to launch Whisper binary: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Whisper transcription failed: {}",
                stderr.trim()
            ));
        }

        let transcript = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(transcript)
    })
    .await
    .map_err(|e| format!("Transcription task failed: {e}"))?
}

#[tauri::command]
pub async fn voice_synthesize_speech(
    app: AppHandle,
    text: String,
    voice_id: String,
) -> Result<String, String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("Cannot synthesize empty text.".to_string());
    }

    let voice_dir = app.state::<VoiceSupervisor>().voice_dir().to_path_buf();
    let piper_bin = if voice_id == "news-id" {
        let bin = voice_dir.join(if cfg!(windows) { "piper-id/Scripts/piper.exe" } else { "piper-id/bin/piper" });
        if !bin.is_file() { return Err("Indonesian narration requires Piper >= 1.5 in voice/piper-id".into()); }
        Some(bin)
    } else { find_piper_binary(&voice_dir) }.ok_or_else(|| {
        "Local Piper TTS runtime is not installed. Click Install in Voice or switch to Browser Speech."
            .to_string()
    })?;
    let model_path = find_piper_voice_model(&voice_dir, &voice_id).ok_or_else(|| {
        format!(
            "Piper voice model for '{voice_id}' is not installed yet. Re-run Voice runtime installation."
        )
    })?;

    tauri::async_runtime::spawn_blocking(move || {
        let tmp_wav = std::env::temp_dir().join(format!("kiln-tts-{}.wav", Uuid::new_v4()));

        let mut cmd = Command::new(&piper_bin);
        cmd.args([
            "--model",
            &model_path.to_string_lossy(),
            "--output_file",
            &tmp_wav.to_string_lossy(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch Piper TTS binary: {e}"))?;

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(trimmed.as_bytes());
            let _ = stdin.write_all(b"\n");
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("Failed waiting for Piper TTS: {e}"))?;

        if !output.status.success() {
            let _ = std::fs::remove_file(&tmp_wav);
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Piper speech synthesis failed: {}", stderr.trim()));
        }

        let wav_bytes = std::fs::read(&tmp_wav)
            .map_err(|e| format!("Failed reading synthesized WAV file: {e}"))?;
        let _ = std::fs::remove_file(&tmp_wav);

        Ok(base64::engine::general_purpose::STANDARD.encode(&wav_bytes))
    })
    .await
    .map_err(|e| format!("Speech synthesis task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn test_voice_profiles_and_disk_probe() {
        let profiles = builtin_voice_profiles();
        assert_eq!(profiles.len(), 16);

        let unique_ids: HashSet<&str> = profiles.iter().map(|p| p.id.as_str()).collect();
        let unique_names: HashSet<&str> = profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(unique_ids.len(), 16);
        assert_eq!(unique_names.len(), 16);
        assert!(unique_names.contains("Alba"));
        assert!(unique_names.contains("Vera"));

        let free_gb = free_disk_gb(Path::new("."));
        assert!(free_gb >= 0.0);
    }

    #[test]
    fn test_speech_preferences_defaults_and_persistence() {
        let db = Database::open_in_memory().expect("in-memory db");
        let defaults = load_speech_preferences(&db);
        assert_eq!(defaults.dictation_engine, "faster-whisper");
        assert_eq!(defaults.tts_engine, "voice");
        assert_eq!(defaults.talk_mode, "hands-free");
        assert_eq!(defaults.mic_threshold, 0);
        assert!(defaults.dont_listen_while_speaking);
        assert!(!defaults.enable_read_aloud);
        assert_eq!(defaults.selected_mic_id, "default");
        assert_eq!(defaults.piper_voice, "alba");

        let saved = save_speech_preferences(
            &db,
            VoiceSpeechPreferences {
                dictation_engine: "parakeet".to_string(),
                tts_engine: "piper-neural".to_string(),
                talk_mode: "push-to-talk".to_string(),
                mic_threshold: 42,
                dont_listen_while_speaking: false,
                enable_read_aloud: true,
                selected_mic_id: "mic-usb-1".to_string(),
                piper_voice: "vera".to_string(),
            },
        )
        .expect("save speech prefs");
        assert_eq!(saved.mic_threshold, 42);
        assert_eq!(saved.piper_voice, "vera");

        let reloaded = load_speech_preferences(&db);
        assert_eq!(reloaded, saved);
        assert_eq!(resolve_selected_voice(&db), "vera");
    }
}
