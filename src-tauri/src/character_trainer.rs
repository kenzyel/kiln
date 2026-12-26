use crate::db::{Database, StudioCharacterRecord, UpsertStudioCharacterInput};
use crate::engine::EngineSupervisor;
use crate::hardware::probe_hardware;
use crate::media::{
    resolve_existing_or_stored_inside_dir, resolve_inside_dir, ComfyUiSupervisor,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

const MIN_DATASET_IMAGES: usize = 5;
const MAX_DATASET_IMAGES: usize = 30;
const LOW_VRAM_THRESHOLD_MB: u64 = 6144;

const ISOLATED_TRAINER_SCRIPT: &str = r#"#!/usr/bin/env python3
"""Kiln isolated LoRA trainer launcher (runs strictly inside Kiln's trainer venv)."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def stage_kohya_dataset(dataset_dir: str, trigger_word: str, total_steps: int) -> str:
    images = sorted(
        f
        for f in os.listdir(dataset_dir)
        if os.path.isfile(os.path.join(dataset_dir, f))
        and os.path.splitext(f)[1].lower() in IMAGE_EXTS
    )
    if not images:
        raise RuntimeError(f"No supported training images found in {dataset_dir}")

    safe_concept = re.sub(r"[^A-Za-z0-9_-]+", "_", trigger_word.strip()).strip("_") or "subject"
    repeats = max(1, min(20, total_steps // max(1, len(images))))
    staging_root = tempfile.mkdtemp(prefix="kiln_lora_ds_")
    concept_dir = os.path.join(staging_root, f"{repeats}_{safe_concept}")
    os.makedirs(concept_dir, exist_ok=True)

    for filename in images:
        src_img = os.path.join(dataset_dir, filename)
        dst_img = os.path.join(concept_dir, filename)
        shutil.copy2(src_img, dst_img)

        stem = os.path.splitext(filename)[0]
        src_caption = os.path.join(dataset_dir, f"{stem}.txt")
        dst_caption = os.path.join(concept_dir, f"{stem}.txt")
        if os.path.isfile(src_caption):
            shutil.copy2(src_caption, dst_caption)
        else:
            with open(dst_caption, "w", encoding="utf-8") as cf:
                cf.write(trigger_word.strip() + "\n")

    return staging_root


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiln isolated LoRA trainer")
    parser.add_argument("--config", required=True, help="Path to Kiln training config JSON")
    args = parser.parse_args()

    with open(args.config, "r", encoding="utf-8") as fh:
        cfg = json.load(fh)

    total_steps = int(cfg.get("steps", 800))
    resolution = int(cfg.get("resolution", 512))
    print(f"STEP 0/{total_steps} Loading isolated trainer runtime", flush=True)

    try:
        import torch  # noqa: F401
        import diffusers  # noqa: F401
        import peft  # noqa: F401
    except ImportError as exc:
        print(
            "MISSING_TRAINER_DEPS: Install torch, diffusers, accelerate, peft, and bitsandbytes "
            f"into Kiln's isolated trainer venv ({sys.executable}): {exc}",
            file=sys.stderr,
            flush=True,
        )
        return 2

    sd_scripts_entry = os.environ.get("KILN_SD_SCRIPTS_TRAIN_NETWORK")
    if sd_scripts_entry and os.path.isfile(sd_scripts_entry):
        staging_root = stage_kohya_dataset(
            cfg["dataset_dir"],
            cfg["trigger_word"],
            total_steps,
        )
        try:
            cmd = [
                sys.executable,
                sd_scripts_entry,
                f"--pretrained_model_name_or_path={cfg['base_model']}",
                f"--train_data_dir={staging_root}",
                f"--output_dir={os.path.dirname(cfg['output_lora_path'])}",
                f"--output_name={os.path.splitext(os.path.basename(cfg['output_lora_path']))[0]}",
                f"--resolution={resolution},{resolution}",
                f"--max_train_steps={total_steps}",
                f"--learning_rate={cfg['learning_rate']}",
                f"--network_dim={cfg['network_dim']}",
                f"--network_alpha={cfg['network_alpha']}",
                f"--mixed_precision={cfg['mixed_precision']}",
                f"--optimizer_type={cfg['optimizer_type']}",
                f"--train_batch_size={cfg['batch_size']}",
                "--caption_extension=.txt",
                "--save_model_as=safetensors",
                "--network_module=networks.lora",
            ]
            if cfg.get("gradient_checkpointing"):
                cmd.append("--gradient_checkpointing")
            if cfg.get("cache_latents_to_disk"):
                cmd.append("--cache_latents_to_disk")

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            assert proc.stdout is not None
            for line in proc.stdout:
                print(line.rstrip("\r\n"), flush=True)
            return proc.wait()
        finally:
            shutil.rmtree(staging_root, ignore_errors=True)

    print(
        "MISSING_TRAINER_BACKEND: Configure KILN_SD_SCRIPTS_TRAIN_NETWORK or install kohya sd-scripts "
        "in Kiln's isolated trainer environment.",
        file=sys.stderr,
        flush=True,
    )
    return 3


if __name__ == "__main__":
    raise SystemExit(main())
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterTrainRequest {
    pub name: String,
    pub trigger_word: String,
    pub base_model: String,
    pub dataset_dir: String,
    pub steps: u32,
    pub learning_rate: f64,
    pub network_dim: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterTrainProgressEvent {
    pub character_id: String,
    pub step: u32,
    pub total_steps: u32,
    pub status: String,
    pub message: String,
}

fn is_supported_image_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp"
            )
        })
        .unwrap_or(false)
}

pub fn validate_training_dataset(dataset_dir: &Path) -> Result<Vec<PathBuf>, String> {
    if !dataset_dir.is_dir() {
        return Err(format!(
            "Dataset directory '{}' does not exist or is not a folder.",
            dataset_dir.display()
        ));
    }

    let entries = fs::read_dir(dataset_dir).map_err(|e| {
        format!(
            "Failed to read dataset directory '{}': {e}",
            dataset_dir.display()
        )
    })?;

    let mut images: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| is_supported_image_file(path))
        .collect();
    images.sort();

    if images.len() < MIN_DATASET_IMAGES {
        return Err(format!(
            "Dataset must contain at least {MIN_DATASET_IMAGES} valid images (.png, .jpg, .jpeg, .webp); found {}.",
            images.len()
        ));
    }
    if images.len() > MAX_DATASET_IMAGES {
        return Err(format!(
            "Dataset must contain at most {MAX_DATASET_IMAGES} images; found {}.",
            images.len()
        ));
    }

    Ok(images)
}

fn is_sd15_or_sdxl_base(base_model: &str) -> bool {
    let lower = base_model.to_ascii_lowercase();
    let disallowed = ["flux", "sd3", "wan", "hunyuan", "cogvideo", "ltx"];
    if disallowed.iter().any(|token| lower.contains(token)) {
        return false;
    }

    let allowed = [
        "sdxl",
        "sd_xl",
        "sd-xl",
        "xl",
        "juggernaut",
        "pony",
        "illustrious",
        "sd15",
        "sd1.5",
        "sd-1.5",
        "sd_1_5",
        "v1-5",
        "1.5",
    ];
    allowed.iter().any(|token| lower.contains(token))
}

fn is_sdxl_base(base_model: &str) -> bool {
    let lower = base_model.to_ascii_lowercase();
    ["sdxl", "sd_xl", "sd-xl", "xl", "juggernaut", "pony", "illustrious"]
        .iter()
        .any(|token| lower.contains(token))
}

pub fn generate_training_config(
    req: &CharacterTrainRequest,
    out_lora_path: &Path,
    vram_mb: Option<u64>,
) -> Result<serde_json::Value, String> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err("Character name cannot be empty.".to_string());
    }
    let trigger_word = req.trigger_word.trim();
    if trigger_word.is_empty() {
        return Err("Trigger word cannot be empty.".to_string());
    }
    let base_model = req.base_model.trim();
    if base_model.is_empty() {
        return Err("Base model cannot be empty.".to_string());
    }
    if req.steps == 0 {
        return Err("Training steps must be greater than 0.".to_string());
    }
    if !req.learning_rate.is_finite() || req.learning_rate <= 0.0 {
        return Err("Learning rate must be a positive finite number.".to_string());
    }

    let low_vram = vram_mb.map(|v| v <= LOW_VRAM_THRESHOLD_MB).unwrap_or(true);
    if low_vram && !is_sd15_or_sdxl_base(base_model) {
        return Err(format!(
            "Base model '{base_model}' is not supported for LoRA training on <= 6 GB VRAM. Select an SD 1.5 or SDXL checkpoint."
        ));
    }

    let network_dim = req.network_dim.unwrap_or(if low_vram { 16 } else { 32 }).max(1);
    let network_alpha = (network_dim / 2).max(1);
    let resolution = if is_sdxl_base(base_model) { 1024 } else { 512 };

    let (gradient_checkpointing, cache_latents_to_disk, mixed_precision, optimizer_type, batch_size) =
        if low_vram {
            (true, true, "fp16", "AdamW8bit", 1u32)
        } else {
            (false, false, "bf16", "AdamW", 2u32)
        };

    Ok(json!({
        "name": name,
        "trigger_word": trigger_word,
        "base_model": base_model,
        "dataset_dir": req.dataset_dir.trim(),
        "output_lora_path": out_lora_path.to_string_lossy(),
        "steps": req.steps,
        "learning_rate": req.learning_rate,
        "network_dim": network_dim,
        "network_alpha": network_alpha,
        "resolution": resolution,
        "gradient_checkpointing": gradient_checkpointing,
        "cache_latents_to_disk": cache_latents_to_disk,
        "mixed_precision": mixed_precision,
        "optimizer_type": optimizer_type,
        "batch_size": batch_size,
        "vram_profile": if low_vram { "low_vram_6gb" } else { "standard" },
    }))
}

fn sanitize_slug(raw: &str) -> String {
    let mut slug: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    while slug.contains("__") {
        slug = slug.replace("__", "_");
    }
    let trimmed = slug.trim_matches('_');
    if trimmed.is_empty() {
        "character".to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_step_progress(line: &str) -> Option<(u32, u32, String)> {
    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("STEP ") {
        let mut parts = rest.splitn(2, ' ');
        let frac = parts.next()?;
        let msg = parts.next().unwrap_or("").trim().to_string();
        let (step_str, total_str) = frac.split_once('/')?;
        let step = step_str.parse::<u32>().ok()?;
        let total = total_str.parse::<u32>().ok()?;
        return Some((step, total, msg));
    }

    // Parse tqdm-style progress lines (e.g. "steps: 12%|█▏ | 96/800 [00:42<05:10, 2.27it/s]")
    if let Some((_, after_bar)) = trimmed.rsplit_once('|') {
        for token in after_bar.split_whitespace() {
            let clean = token.trim_matches(|c: char| !c.is_ascii_digit() && c != '/');
            if let Some((step_str, total_str)) = clean.split_once('/') {
                if let (Ok(step), Ok(total)) =
                    (step_str.parse::<u32>(), total_str.parse::<u32>())
                {
                    if total > 0 && step <= total {
                        return Some((step, total, trimmed.to_string()));
                    }
                }
            }
        }
    }

    None
}

fn resolve_checkpoint_path(models_dir: &Path, raw_base_model: &str) -> String {
    let trimmed = raw_base_model.trim();
    if Path::new(trimmed).is_absolute() {
        return trimmed.to_string();
    }
    let checkpoints_dir = models_dir.join("checkpoints");
    if let Ok(resolved) = resolve_inside_dir(&checkpoints_dir, trimmed) {
        return resolved.to_string_lossy().to_string();
    }
    trimmed.to_string()
}

fn ensure_isolated_venv_blocking(
    trainer_dir: &Path,
    venv_dir: &Path,
    venv_python: &Path,
) -> Result<PathBuf, String> {
    fs::create_dir_all(trainer_dir).map_err(|e| {
        format!(
            "failed to create isolated trainer directory '{}': {e}",
            trainer_dir.display()
        )
    })?;

    if venv_python.is_file() {
        return Ok(venv_python.to_path_buf());
    }

    let (sys_py, prefix_args) = find_system_python().ok_or_else(|| {
        "No system Python 3 installation found to create Kiln's isolated trainer venv. \
         Install Python 3.10+ (ComfyUI's python_embeded is kept untouched)."
            .to_string()
    })?;

    let mut cmd = Command::new(sys_py);
    cmd.args(&prefix_args)
        .args(["-m", "venv", &venv_dir.to_string_lossy()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("failed to create isolated trainer venv: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "failed to initialize isolated trainer venv in '{}': {}",
            venv_dir.display(),
            stderr.trim()
        ));
    }

    if !venv_python.is_file() {
        return Err(format!(
            "isolated trainer venv Python executable missing at '{}'",
            venv_python.display()
        ));
    }

    Ok(venv_python.to_path_buf())
}

fn find_system_python() -> Option<(&'static str, Vec<&'static str>)> {
    let candidates: &[(&str, &[&str])] = &[
        ("python", &["--version"]),
        ("py", &["-3", "--version"]),
        ("python3", &["--version"]),
    ];

    for (bin, args) in candidates {
        let mut cmd = Command::new(bin);
        cmd.args(*args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(status) = cmd.status() {
            if status.success() {
                let prefix = if *bin == "py" { vec!["-3"] } else { Vec::new() };
                return Some((*bin, prefix));
            }
        }
    }
    None
}

#[derive(Default)]
struct TrainerState {
    child: Option<Child>,
    active_character_id: Option<String>,
    cancelled: Arc<AtomicBool>,
}

pub struct CharacterTrainerSupervisor {
    app_data_dir: PathBuf,
    state: Mutex<TrainerState>,
}

impl Drop for CharacterTrainerSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct TrainingSessionGuard<'a> {
    trainer: &'a CharacterTrainerSupervisor,
    character_id: String,
}

impl Drop for TrainingSessionGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.trainer.state.lock() {
            if guard.active_character_id.as_deref() == Some(self.character_id.as_str()) {
                if let Some(mut child) = guard.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                guard.active_character_id = None;
            }
        }
    }
}

impl CharacterTrainerSupervisor {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            state: Mutex::new(TrainerState::default()),
        }
    }

    pub fn trainer_dir(&self) -> PathBuf {
        self.app_data_dir.join("trainer")
    }

    pub fn trainer_venv_dir(&self) -> PathBuf {
        self.trainer_dir().join("venv")
    }

    pub fn trainer_venv_python(&self) -> PathBuf {
        #[cfg(target_os = "windows")]
        {
            self.trainer_venv_dir().join("Scripts").join("python.exe")
        }
        #[cfg(not(target_os = "windows"))]
        {
            self.trainer_venv_dir().join("bin").join("python")
        }
    }

    pub fn has_active_child(&self) -> bool {
        self.state
            .lock()
            .map(|guard| guard.child.is_some())
            .unwrap_or(false)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.cancelled.store(true, Ordering::SeqCst);
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.active_character_id = None;
        }
    }

    pub async fn start_training(
        &self,
        app: &AppHandle,
        db: &Database,
        engine: &EngineSupervisor,
        comfy: &ComfyUiSupervisor,
        req: CharacterTrainRequest,
    ) -> Result<StudioCharacterRecord, String> {
        let images = validate_training_dataset(Path::new(req.dataset_dir.trim()))?;
        let sample_image_path = images.first().map(|p| p.to_string_lossy().to_string());

        let character_id = Uuid::new_v4().to_string();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| "character trainer lock poisoned".to_string())?;
            if guard.child.is_some() || guard.active_character_id.is_some() {
                return Err("A character LoRA training job is already running.".to_string());
            }
            guard.active_character_id = Some(character_id.clone());
            guard.cancelled = Arc::clone(&cancel_flag);
        }
        let _session_guard = TrainingSessionGuard {
            trainer: self,
            character_id: character_id.clone(),
        };

        let hw = tauri::async_runtime::spawn_blocking(probe_hardware)
            .await
            .unwrap_or_else(|_| probe_hardware());

        let loras_dir = comfy.loras_dir(db);
        fs::create_dir_all(&loras_dir).map_err(|e| {
            format!(
                "failed to create LoRAs directory '{}': {e}",
                loras_dir.display()
            )
        })?;

        let short_id = &character_id[..8];
        let lora_filename = format!("{}_{}.safetensors", sanitize_slug(&req.name), short_id);
        let out_lora_path = resolve_inside_dir(&loras_dir, &lora_filename)?;

        let mut config = generate_training_config(&req, &out_lora_path, hw.vram_total_mb)?;
        let resolved_base = resolve_checkpoint_path(&comfy.comfy_models_dir(db), &req.base_model);
        config["base_model"] = serde_json::Value::String(resolved_base);

        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Character training cancelled".to_string());
        }

        comfy.prepare_vram_for_studio(engine).await;
        comfy.free_vram_if_running().await;

        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Character training cancelled".to_string());
        }

        let record = db.upsert_studio_character(UpsertStudioCharacterInput {
            id: Some(character_id.clone()),
            name: req.name.trim().to_string(),
            trigger_word: req.trigger_word.trim().to_string(),
            base_model: req.base_model.trim().to_string(),
            lora_path: out_lora_path.to_string_lossy().to_string(),
            sample_image_path: sample_image_path.clone(),
            status: "training".to_string(),
        })?;

        let _ = app.emit(
            "character-train-progress",
            CharacterTrainProgressEvent {
                character_id: character_id.clone(),
                step: 0,
                total_steps: req.steps,
                status: "preparing".to_string(),
                message: "Preparing isolated trainer environment...".to_string(),
            },
        );

        let trainer_dir = self.trainer_dir();
        let job_dir = trainer_dir.join("jobs").join(&character_id);
        fs::create_dir_all(&job_dir).map_err(|e| {
            format!(
                "failed to create trainer job directory '{}': {e}",
                job_dir.display()
            )
        })?;

        let config_path = job_dir.join("config.json");
        let serialized_config = serde_json::to_string_pretty(&config)
            .map_err(|e| format!("failed to serialize training config: {e}"))?;
        fs::write(&config_path, serialized_config)
            .map_err(|e| format!("failed to write training config: {e}"))?;

        let script_path = trainer_dir.join("train_lora.py");
        fs::write(&script_path, ISOLATED_TRAINER_SCRIPT)
            .map_err(|e| format!("failed to write isolated trainer script: {e}"))?;

        let trainer_dir_clone = trainer_dir.clone();
        let venv_dir_clone = self.trainer_venv_dir();
        let venv_python_clone = self.trainer_venv_python();
        let venv_result = tauri::async_runtime::spawn_blocking(move || {
            ensure_isolated_venv_blocking(&trainer_dir_clone, &venv_dir_clone, &venv_python_clone)
        })
        .await
        .map_err(|e| format!("isolated venv setup task failed: {e}"))
        .and_then(|res| res);

        if cancel_flag.load(Ordering::SeqCst) {
            let _ = db.upsert_studio_character(UpsertStudioCharacterInput {
                id: Some(character_id.clone()),
                name: record.name.clone(),
                trigger_word: record.trigger_word.clone(),
                base_model: record.base_model.clone(),
                lora_path: record.lora_path.clone(),
                sample_image_path: record.sample_image_path.clone(),
                status: "cancelled".to_string(),
            });
            return Err("Character training cancelled".to_string());
        }

        let venv_python = match venv_result {
            Ok(py) => py,
            Err(err) => {
                let _ = db.upsert_studio_character(UpsertStudioCharacterInput {
                    id: Some(character_id.clone()),
                    name: record.name.clone(),
                    trigger_word: record.trigger_word.clone(),
                    base_model: record.base_model.clone(),
                    lora_path: record.lora_path.clone(),
                    sample_image_path: record.sample_image_path.clone(),
                    status: "failed".to_string(),
                });
                let _ = app.emit(
                    "character-train-progress",
                    CharacterTrainProgressEvent {
                        character_id,
                        step: 0,
                        total_steps: req.steps,
                        status: "failed".to_string(),
                        message: err.clone(),
                    },
                );
                return Err(err);
            }
        };

        let mut cmd = Command::new(&venv_python);
        cmd.current_dir(&trainer_dir)
            .args([
                &script_path.to_string_lossy(),
                "--config",
                &config_path.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let err = format!("failed to launch isolated LoRA trainer: {e}");
                let _ = db.upsert_studio_character(UpsertStudioCharacterInput {
                    id: Some(character_id.clone()),
                    name: record.name.clone(),
                    trigger_word: record.trigger_word.clone(),
                    base_model: record.base_model.clone(),
                    lora_path: record.lora_path.clone(),
                    sample_image_path: record.sample_image_path.clone(),
                    status: "failed".to_string(),
                });
                let _ = app.emit(
                    "character-train-progress",
                    CharacterTrainProgressEvent {
                        character_id,
                        step: 0,
                        total_steps: req.steps,
                        status: "failed".to_string(),
                        message: err.clone(),
                    },
                );
                return Err(err);
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| "character trainer lock poisoned".to_string())?;
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Character training cancelled".to_string());
            }
            guard.child = Some(child);
        }

        let app_out = app.clone();
        let char_out = character_id.clone();
        let total_steps = req.steps;
        let out_handle = tauri::async_runtime::spawn_blocking(move || -> Vec<String> {
            let mut tail: VecDeque<String> = VecDeque::with_capacity(10);
            if let Some(out) = stdout {
                for line in BufReader::new(out).lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        if tail.len() == 10 {
                            tail.pop_front();
                        }
                        tail.push_back(line.clone());
                    }
                    if let Some((step, total, msg)) = parse_step_progress(&line) {
                        let _ = app_out.emit(
                            "character-train-progress",
                            CharacterTrainProgressEvent {
                                character_id: char_out.clone(),
                                step,
                                total_steps: total,
                                status: "training".to_string(),
                                message: msg,
                            },
                        );
                    } else if !line.trim().is_empty() {
                        let _ = app_out.emit(
                            "character-train-progress",
                            CharacterTrainProgressEvent {
                                character_id: char_out.clone(),
                                step: 0,
                                total_steps,
                                status: "training".to_string(),
                                message: line,
                            },
                        );
                    }
                }
            }
            tail.into_iter().collect()
        });

        let err_handle = tauri::async_runtime::spawn_blocking(move || -> Vec<String> {
            let mut lines = Vec::new();
            if let Some(err) = stderr {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        lines.push(line);
                    }
                }
            }
            lines
        });

        let stdout_tail = out_handle.await.unwrap_or_default();
        let stderr_lines = err_handle.await.unwrap_or_default();

        let exit_status = {
            let mut maybe_child = None;
            if let Ok(mut guard) = self.state.lock() {
                if guard.active_character_id.as_deref() == Some(character_id.as_str()) {
                    maybe_child = guard.child.take();
                }
            }
            match maybe_child {
                Some(mut c) => c.wait().ok(),
                None => None,
            }
        };

        if cancel_flag.load(Ordering::SeqCst) {
            let _ = db.upsert_studio_character(UpsertStudioCharacterInput {
                id: Some(character_id.clone()),
                name: record.name.clone(),
                trigger_word: record.trigger_word.clone(),
                base_model: record.base_model.clone(),
                lora_path: record.lora_path.clone(),
                sample_image_path: record.sample_image_path.clone(),
                status: "cancelled".to_string(),
            });
            let _ = app.emit(
                "character-train-progress",
                CharacterTrainProgressEvent {
                    character_id,
                    step: 0,
                    total_steps: req.steps,
                    status: "cancelled".to_string(),
                    message: "Character training cancelled.".to_string(),
                },
            );
            return Err("Character training cancelled".to_string());
        }

        let succeeded = exit_status.map(|s| s.success()).unwrap_or(false);
        if !succeeded {
            let detail = if !stderr_lines.is_empty() {
                stderr_lines.join("\n")
            } else if !stdout_tail.is_empty() {
                stdout_tail.join("\n")
            } else {
                format!(
                    "Character trainer exited with status {:?}",
                    exit_status.and_then(|s| s.code())
                )
            };
            let _ = db.upsert_studio_character(UpsertStudioCharacterInput {
                id: Some(character_id.clone()),
                name: record.name.clone(),
                trigger_word: record.trigger_word.clone(),
                base_model: record.base_model.clone(),
                lora_path: record.lora_path.clone(),
                sample_image_path: record.sample_image_path.clone(),
                status: "failed".to_string(),
            });
            let _ = app.emit(
                "character-train-progress",
                CharacterTrainProgressEvent {
                    character_id,
                    step: 0,
                    total_steps: req.steps,
                    status: "failed".to_string(),
                    message: detail.clone(),
                },
            );
            return Err(detail);
        }

        let ready_record = db.upsert_studio_character(UpsertStudioCharacterInput {
            id: Some(character_id.clone()),
            name: record.name,
            trigger_word: record.trigger_word,
            base_model: record.base_model,
            lora_path: record.lora_path,
            sample_image_path: record.sample_image_path,
            status: "ready".to_string(),
        })?;

        let _ = app.emit(
            "character-train-progress",
            CharacterTrainProgressEvent {
                character_id,
                step: req.steps,
                total_steps: req.steps,
                status: "completed".to_string(),
                message: "Character LoRA training completed.".to_string(),
            },
        );

        Ok(ready_record)
    }

    pub fn cancel_training(&self, app: Option<&AppHandle>) -> Result<(), String> {
        let active_id = {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| "character trainer lock poisoned".to_string())?;
            guard.cancelled.store(true, Ordering::SeqCst);
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.active_character_id.clone()
        };

        if let (Some(app_handle), Some(character_id)) = (app, active_id) {
            let _ = app_handle.emit(
                "character-train-progress",
                CharacterTrainProgressEvent {
                    character_id,
                    step: 0,
                    total_steps: 0,
                    status: "cancelled".to_string(),
                    message: "Character training cancelled.".to_string(),
                },
            );
        }

        Ok(())
    }

    pub fn delete_character(
        &self,
        db: &Database,
        comfy: &ComfyUiSupervisor,
        id: &str,
    ) -> Result<(), String> {
        {
            let guard = self
                .state
                .lock()
                .map_err(|_| "character trainer lock poisoned".to_string())?;
            if guard.active_character_id.as_deref() == Some(id) {
                return Err(
                    "Cannot delete character while training is active. Cancel training first."
                        .to_string(),
                );
            }
        }

        let characters = db.list_studio_characters()?;
        if let Some(character) = characters.into_iter().find(|c| c.id == id) {
            let loras_dir = comfy.loras_dir(db);
            if loras_dir.exists() {
                if let Ok(safe_path) =
                    resolve_existing_or_stored_inside_dir(&loras_dir, &character.lora_path)
                {
                    match fs::remove_file(&safe_path) {
                        Ok(()) => {}
                        Err(e) if e.kind() == ErrorKind::NotFound => {}
                        Err(e) => {
                            return Err(format!(
                                "failed to remove character LoRA '{}': {e}",
                                safe_path.display()
                            ));
                        }
                    }
                }
            }
        }
        db.delete_studio_character(id)
    }

    #[cfg(test)]
    pub fn store_child_for_test(&self, child: Child) {
        if let Ok(mut guard) = self.state.lock() {
            guard.child = Some(child);
            guard.active_character_id = Some("test-char".to_string());
        }
    }
}

#[tauri::command]
pub async fn studio_start_character_training(
    app: AppHandle,
    db: State<'_, Database>,
    engine: State<'_, EngineSupervisor>,
    comfy: State<'_, ComfyUiSupervisor>,
    trainer: State<'_, CharacterTrainerSupervisor>,
    req: CharacterTrainRequest,
) -> Result<StudioCharacterRecord, String> {
    trainer.start_training(&app, &db, &engine, &comfy, req).await
}

#[tauri::command]
pub fn studio_cancel_character_training(
    app: AppHandle,
    trainer: State<'_, CharacterTrainerSupervisor>,
) -> Result<(), String> {
    trainer.cancel_training(Some(&app))
}

#[tauri::command]
pub fn studio_delete_character(
    db: State<'_, Database>,
    comfy: State<'_, ComfyUiSupervisor>,
    trainer: State<'_, CharacterTrainerSupervisor>,
    id: String,
) -> Result<(), String> {
    trainer.delete_character(&db, &comfy, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_dataset_enforces_min_images() {
        let base = std::env::temp_dir().join(format!("kiln_dataset_test_{}", Uuid::new_v4()));
        let dir3 = base.join("three");
        let dir5 = base.join("five");
        let dir31 = base.join("thirtyone");
        fs::create_dir_all(&dir3).expect("create dir3");
        fs::create_dir_all(&dir5).expect("create dir5");
        fs::create_dir_all(&dir31).expect("create dir31");

        for i in 0..3 {
            fs::write(dir3.join(format!("img_{i}.png")), b"png").expect("write img");
        }
        for i in 0..5 {
            fs::write(dir5.join(format!("img_{i}.jpg")), b"jpg").expect("write img");
        }
        for i in 0..31 {
            fs::write(dir31.join(format!("img_{i}.webp")), b"webp").expect("write img");
        }

        assert!(
            validate_training_dataset(&dir3).is_err(),
            "3 images must fail min count validation"
        );
        let ok = validate_training_dataset(&dir5).expect("5 images should pass validation");
        assert_eq!(ok.len(), 5);
        assert!(
            validate_training_dataset(&dir31).is_err(),
            "31 images must fail max count validation"
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_generate_low_vram_sdxl_config() {
        let req = CharacterTrainRequest {
            name: "Aria".to_string(),
            trigger_word: "aria_kiln".to_string(),
            base_model: "juggernautXL_ragnarokBy.safetensors".to_string(),
            dataset_dir: "C:/datasets/aria".to_string(),
            steps: 800,
            learning_rate: 1e-4,
            network_dim: Some(16),
        };
        let out_path = Path::new("C:/kiln/comfyui/ComfyUI/models/loras/aria.safetensors");
        let cfg = generate_training_config(&req, out_path, Some(6141))
            .expect("6141 MB VRAM SDXL config should succeed");

        assert_eq!(cfg["gradient_checkpointing"], true);
        assert_eq!(cfg["cache_latents_to_disk"], true);
        assert_eq!(cfg["mixed_precision"], "fp16");
        assert_eq!(cfg["optimizer_type"], "AdamW8bit");
        assert_eq!(cfg["batch_size"], 1);
    }

    #[test]
    fn test_generate_training_config_rejects_invalid_inputs_and_flux_on_6gb() {
        let out_path = Path::new("C:/kiln/comfyui/ComfyUI/models/loras/test.safetensors");

        let empty_name = CharacterTrainRequest {
            name: "   ".to_string(),
            trigger_word: "tok".to_string(),
            base_model: "sdxl.safetensors".to_string(),
            dataset_dir: "C:/datasets/a".to_string(),
            steps: 500,
            learning_rate: 1e-4,
            network_dim: None,
        };
        assert!(generate_training_config(&empty_name, out_path, Some(6144)).is_err());

        let flux_low_vram = CharacterTrainRequest {
            name: "FluxChar".to_string(),
            trigger_word: "flx_tok".to_string(),
            base_model: "flux1-schnell-Q4_K_S.gguf".to_string(),
            dataset_dir: "C:/datasets/a".to_string(),
            steps: 500,
            learning_rate: 1e-4,
            network_dim: None,
        };
        assert!(generate_training_config(&flux_low_vram, out_path, Some(6144)).is_err());
    }

    #[test]
    fn test_trainer_supervisor_shutdown_clears_child() {
        let trainer = CharacterTrainerSupervisor::new(std::env::temp_dir());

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

        trainer.store_child_for_test(child);
        assert!(trainer.has_active_child());

        trainer.shutdown();
        assert!(!trainer.has_active_child());
    }

    #[test]
    fn test_delete_character_rejects_active_training_job() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let comfy = ComfyUiSupervisor::new(std::env::temp_dir());
        let trainer = CharacterTrainerSupervisor::new(std::env::temp_dir());

        if let Ok(mut guard) = trainer.state.lock() {
            guard.active_character_id = Some("active-char-1".to_string());
        }

        let err = trainer
            .delete_character(&db, &comfy, "active-char-1")
            .expect_err("deleting actively training character must be rejected");
        assert!(err.to_lowercase().contains("active"));
    }

    #[test]
    fn test_parse_step_progress_handles_step_and_tqdm_lines() {
        let (s1, t1, m1) =
            parse_step_progress("STEP 120/800 Optimizing weights").expect("STEP format");
        assert_eq!((s1, t1), (120, 800));
        assert_eq!(m1, "Optimizing weights");

        let (s2, t2, _) = parse_step_progress(
            "steps:  12%|█▏        | 96/800 [00:42<05:10,  2.27it/s, avr_loss=0.08]",
        )
        .expect("tqdm format");
        assert_eq!((s2, t2), (96, 800));

        assert!(
            parse_step_progress("epoch 1/10").is_none(),
            "lines without tqdm '|' bar must not match as step progress"
        );
    }
}
