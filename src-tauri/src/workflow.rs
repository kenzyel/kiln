use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StudioLane {
    Image,
    Video,
    Music,
    Model3d,
    Characters,
}

impl StudioLane {
    pub fn as_str(&self) -> &'static str {
        match self {
            StudioLane::Image => "image",
            StudioLane::Video => "video",
            StudioLane::Music => "music",
            StudioLane::Model3d => "3d",
            StudioLane::Characters => "characters",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraSelection {
    pub filename: String,
    pub strength_model: f32,
    pub strength_clip: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRequest {
    pub lane: StudioLane,
    pub submode: String,
    pub prompt: String,
    pub negative_prompt: Option<String>,
    pub checkpoint: String,
    pub loras: Vec<LoraSelection>,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub cfg: f32,
    pub seed: Option<u64>,
    pub denoise: Option<f32>,
    pub input_image: Option<String>,
    pub mask_image: Option<String>,
    pub duration_sec: Option<u32>,
    pub fps: Option<u32>,
    #[serde(default)]
    pub frames: Option<u32>,
    #[serde(default)]
    pub end_image: Option<String>,
    #[serde(default)]
    pub scenes: Option<Vec<String>>,
    #[serde(default)]
    pub custom_workflow_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltWorkflow {
    pub prompt_graph: Value,
    pub required_nodes: Vec<String>,
    pub expected_mime: String,
}

struct GraphBuilder {
    nodes: Map<String, Value>,
    required: Vec<String>,
    seen_required: HashSet<String>,
}

impl GraphBuilder {
    fn new() -> Self {
        Self {
            nodes: Map::new(),
            required: Vec::new(),
            seen_required: HashSet::new(),
        }
    }

    fn add_node(&mut self, id: &str, class_type: &str, inputs: Value) {
        if self.seen_required.insert(class_type.to_string()) {
            self.required.push(class_type.to_string());
        }
        self.nodes.insert(
            id.to_string(),
            json!({
                "class_type": class_type,
                "inputs": inputs
            }),
        );
    }

    fn finish(self, expected_mime: &str) -> BuiltWorkflow {
        BuiltWorkflow {
            prompt_graph: Value::Object(self.nodes),
            required_nodes: self.required,
            expected_mime: expected_mime.to_string(),
        }
    }
}

fn node_ref(id: &str, slot: u32) -> Value {
    json!([id, slot])
}

/// Attaches every requested LoRA sequentially starting from `base_node_id`,
/// returning `(model_node_id, clip_node_id)` for downstream nodes.
fn attach_lora_chain(
    g: &mut GraphBuilder,
    base_node_id: &str,
    loras: &[LoraSelection],
) -> (String, String) {
    let mut model_src = base_node_id.to_string();
    let mut clip_src = base_node_id.to_string();

    for (idx, lora) in loras.iter().enumerate() {
        let filename = lora.filename.trim();
        if filename.is_empty() {
            continue;
        }
        let lora_id = format!("lora_{}", idx + 1);
        g.add_node(
            &lora_id,
            "LoraLoader",
            json!({
                "lora_name": filename,
                "strength_model": lora.strength_model,
                "strength_clip": lora.strength_clip,
                "model": node_ref(&model_src, 0),
                "clip": node_ref(&clip_src, 1),
            }),
        );
        model_src = lora_id.clone();
        clip_src = lora_id;
    }

    (model_src, clip_src)
}

fn require_checkpoint<'a>(req: &'a WorkflowRequest, fallback: Option<&'a str>) -> Result<&'a str, String> {
    let trimmed = req.checkpoint.trim();
    if !trimmed.is_empty() {
        Ok(trimmed)
    } else if let Some(default) = fallback {
        Ok(default)
    } else {
        Err("checkpoint is required for this workflow".to_string())
    }
}

fn require_input_image(req: &WorkflowRequest) -> Result<&str, String> {
    req.input_image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("input_image is required for '{}' workflow", req.submode))
}

fn resolved_seed(req: &WorkflowRequest) -> u64 {
    req.seed.unwrap_or(1)
}

fn resolved_dims(req: &WorkflowRequest) -> (u32, u32) {
    let width = if req.width == 0 { 1024 } else { req.width };
    let height = if req.height == 0 { 1024 } else { req.height };
    (width, height)
}

fn resolved_steps(req: &WorkflowRequest, default: u32) -> u32 {
    if req.steps == 0 {
        default
    } else {
        req.steps
    }
}

fn expected_mime_for_lane(lane: StudioLane) -> &'static str {
    match lane {
        StudioLane::Image | StudioLane::Characters => "image/png",
        StudioLane::Video => "video/mp4",
        StudioLane::Music => "audio/wav",
        StudioLane::Model3d => "model/gltf-binary",
    }
}

fn build_custom_workflow(raw: &str, lane: StudioLane) -> Result<BuiltWorkflow, String> {
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|err| format!("Invalid custom ComfyUI workflow JSON: {err}"))?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "Custom workflow JSON must be an object mapping node IDs to nodes".to_string())?;
    if obj.is_empty() {
        return Err("Custom workflow JSON must contain at least one node".to_string());
    }

    let mut required_nodes = Vec::new();
    let mut seen = HashSet::new();
    for (node_id, node_val) in obj {
        let node_obj = node_val
            .as_object()
            .ok_or_else(|| format!("Custom workflow node '{node_id}' must be a JSON object"))?;
        let class_type = node_obj
            .get("class_type")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                format!("Custom workflow node '{node_id}' is missing a non-empty string 'class_type'")
            })?;
        if seen.insert(class_type.to_string()) {
            required_nodes.push(class_type.to_string());
        }
    }

    let flac=lane==StudioLane::Music && required_nodes.iter().any(|n|n=="SaveAudio");
    Ok(BuiltWorkflow {
        prompt_graph: parsed,
        required_nodes,
        expected_mime: if flac {"audio/flac"} else {expected_mime_for_lane(lane)}.to_string(),
    })
}

const WAN_TI2V: &str = "wan2.2_ti2v_5B_fp16.safetensors";

fn build_wan_ti2v(req: &WorkflowRequest, prompt: &str, prefix: &str) -> Result<BuiltWorkflow, String> {
    if req.end_image.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Err("Wan 2.2 TI2V supports a start image only.".into());
    }
    if !req.loras.is_empty() {
        return Err("Remove LoRAs before using Wan 2.2 TI2V 5B.".into());
    }
    let (width, height) = resolved_dims(req);
    let fps = req.fps.unwrap_or(24).max(1);
    let frames = req.frames.unwrap_or_else(|| fps.saturating_mul(req.duration_sec.unwrap_or(2)));
    // Wan compresses time by four after the first frame.
    let length = 1 + (frames.clamp(5, 4097) - 1).div_ceil(4) * 4;
    let mut g = GraphBuilder::new();
    g.add_node("1", "UNETLoader", json!({"unet_name": WAN_TI2V, "weight_dtype": "fp8_e4m3fn"}));
    g.add_node("2", "CLIPLoader", json!({
        "clip_name": "umt5_xxl_fp8_e4m3fn_scaled.safetensors", "type": "wan", "device": "default"
    }));
    g.add_node("3", "VAELoader", json!({"vae_name": "wan2.2_vae.safetensors"}));
    g.add_node("4", "ModelSamplingSD3", json!({"model": node_ref("1", 0), "shift": 8.0}));
    g.add_node("5", "CLIPTextEncode", json!({"clip": node_ref("2", 0), "text": prompt}));
    g.add_node("6", "CLIPTextEncode", json!({
        "clip": node_ref("2", 0), "text": req.negative_prompt.as_deref().unwrap_or("")
    }));
    let mut latent = json!({
        "vae": node_ref("3", 0), "width": width, "height": height,
        "length": length, "batch_size": 1
    });
    if matches!(req.submode.as_str(), "img2vid" | "extend") {
        g.add_node("12", "LoadImage", json!({"image": require_input_image(req)?}));
        latent["start_image"] = node_ref("12", 0);
    }
    g.add_node("7", "Wan22ImageToVideoLatent", latent);
    g.add_node("8", "KSampler", json!({
        "model": node_ref("4", 0), "positive": node_ref("5", 0),
        "negative": node_ref("6", 0), "latent_image": node_ref("7", 0),
        "seed": resolved_seed(req), "steps": resolved_steps(req, 20),
        "cfg": req.cfg, "sampler_name": "uni_pc", "scheduler": "simple", "denoise": 1.0
    }));
    g.add_node("9", "VAEDecodeTiled", json!({
        "samples": node_ref("8", 0), "vae": node_ref("3", 0), "tile_size": 512,
        "overlap": 64, "temporal_size": 32, "temporal_overlap": 8
    }));
    g.add_node("10", "VHS_VideoCombine", json!({
        "images": node_ref("9", 0), "frame_rate": fps, "loop_count": 0,
        "filename_prefix": prefix, "format": "video/h264-mp4", "pingpong": false,
        "save_output": true, "crf": 17, "pix_fmt": "yuv420p"
    }));
    Ok(g.finish("video/mp4"))
}

fn build_video_txt2vid_graph(
    req: &WorkflowRequest,
    prompt_text: &str,
    filename_prefix: &str,
) -> Result<BuiltWorkflow, String> {
    if req.checkpoint.trim() == WAN_TI2V {
        return build_wan_ti2v(req, prompt_text, filename_prefix);
    }
    let ckpt = if req.checkpoint.starts_with("animatediff_") {
        "DreamShaper_8_pruned.safetensors"
    } else {
        require_checkpoint(req, Some("DreamShaper_8_pruned.safetensors"))?
    };
    let neg = req.negative_prompt.as_deref().unwrap_or("");
    let seed = resolved_seed(req);
    let (width, height) = resolved_dims(req);
    let fps = req.fps.unwrap_or(8).max(1);
    let duration = req.duration_sec.unwrap_or(4).max(1);
    let frame_count = req.frames.unwrap_or(fps.saturating_mul(duration)).max(1);

    let mut g = GraphBuilder::new();
    g.add_node("1", "CheckpointLoaderSimple", json!({ "ckpt_name": ckpt }));
    let (model_id, clip_id) = attach_lora_chain(&mut g, "1", &req.loras);

    g.add_node(
        "10",
        "ADE_LoadAnimateDiffModel",
        json!({ "model_name": "animatediff_lightning_4step_comfyui.safetensors" }),
    );
    g.add_node(
        "11",
        "ADE_ApplyAnimateDiffModelSimple",
        json!({ "motion_model": node_ref("10", 0) }),
    );
    let mut evolved_inputs = json!({
        "model": node_ref(&model_id, 0),
        "beta_schedule": "autoselect",
        "m_models": node_ref("11", 0),
    });
    if frame_count > 16 {
        g.add_node(
            "13",
            "ADE_StandardUniformContextOptions",
            json!({
                "context_length": 16,
                "context_stride": 1,
                "context_overlap": 4,
                "fuse_method": "pyramid",
                "use_on_equal_length": false,
                "start_percent": 0.0,
                "guarantee_steps": 1,
            }),
        );
        if let Some(map) = evolved_inputs.as_object_mut() {
            map.insert("context_options".to_string(), node_ref("13", 0));
        }
    }
    g.add_node("12", "ADE_UseEvolvedSampling", evolved_inputs);
    g.add_node(
        "2",
        "CLIPTextEncode",
        json!({ "text": prompt_text, "clip": node_ref(&clip_id, 1) }),
    );
    g.add_node(
        "3",
        "CLIPTextEncode",
        json!({ "text": neg, "clip": node_ref(&clip_id, 1) }),
    );
    let guided = matches!(req.submode.as_str(), "img2vid" | "extend");
    if guided {
        let image = require_input_image(req)?;
        g.add_node("20", "LoadImage", json!({ "image": image }));
        g.add_node("21", "ImageScale", json!({
            "image": node_ref("20", 0), "width": width, "height": height,
            "upscale_method": "lanczos", "crop": "center"
        }));
        g.add_node("22", "VAEEncode", json!({
            "pixels": node_ref("21", 0), "vae": node_ref("1", 2)
        }));
        g.add_node("4", "RepeatLatentBatch", json!({
            "samples": node_ref("22", 0), "amount": frame_count
        }));
    } else {
        g.add_node("4", "EmptyLatentImage", json!({
            "width": width, "height": height, "batch_size": frame_count
        }));
    }
    g.add_node(
        "5",
        "KSampler",
        json!({
            "seed": seed,
            "steps": resolved_steps(req, 4),
            "cfg": req.cfg,
            "sampler_name": "euler",
            "scheduler": "sgm_uniform",
            "denoise": req.denoise.unwrap_or(if guided { 0.75 } else { 1.0 }),
            "model": node_ref("12", 0),
            "positive": node_ref("2", 0),
            "negative": node_ref("3", 0),
            "latent_image": node_ref("4", 0),
        }),
    );
    if frame_count > 16 || width.saturating_mul(height) > 512 * 512 {
        g.add_node(
            "6",
            "VAEDecodeTiled",
            json!({
                "samples": node_ref("5", 0),
                "vae": node_ref("1", 2),
                "tile_size": 512,
                "overlap": 64,
                "temporal_size": 16,
                "temporal_overlap": 4,
            }),
        );
    } else {
        g.add_node(
            "6",
            "VAEDecode",
            json!({ "samples": node_ref("5", 0), "vae": node_ref("1", 2) }),
        );
    }
    g.add_node(
        "7",
        "VHS_VideoCombine",
        json!({
            "images": node_ref("6", 0),
            "frame_rate": fps,
            "loop_count": 0,
            "filename_prefix": filename_prefix,
            "format": "video/h264-mp4",
            "pingpong": false,
            "save_output": true,
        }),
    );

    Ok(g.finish("video/mp4"))
}

fn build_video_img2vid_graph(
    req: &WorkflowRequest,
    filename_prefix: &str,
) -> Result<BuiltWorkflow, String> {
    let input_img = require_input_image(req)?;
    let raw_ckpt = req.checkpoint.trim();
    let lower_ckpt = raw_ckpt.to_ascii_lowercase();

    if raw_ckpt == WAN_TI2V {
        return build_wan_ti2v(req, &req.prompt, filename_prefix);
    }
    if lower_ckpt.starts_with("animatediff_") {
        if req.end_image.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            return Err("AnimateDiff accepts one reference image only.".into());
        }
        return build_video_txt2vid_graph(req, &req.prompt, filename_prefix);
    }

    // Wan 2.1 / 2.2 GGUF Image-to-Video models live in ComfyUI/models/unet and use UnetLoaderGGUF + WanImageToVideo.
    if lower_ckpt.ends_with(".gguf") && lower_ckpt.contains("wan") {
        let neg = req.negative_prompt.as_deref().unwrap_or("");
        let seed = resolved_seed(req);
        let (raw_w, raw_h) = resolved_dims(req);
        let width = ((raw_w.max(256) / 16) * 16).max(256);
        let height = ((raw_h.max(256) / 16) * 16).max(256);
        let fps = req.fps.unwrap_or(16).max(1);
        let duration = req.duration_sec.unwrap_or(4).max(1);
        let frame_count = req.frames.unwrap_or(duration.saturating_mul(fps)).max(1);

        let mut g = GraphBuilder::new();
        g.add_node("1", "LoadImage", json!({ "image": input_img }));
        g.add_node("2", "UnetLoaderGGUF", json!({ "unet_name": raw_ckpt }));
        g.add_node(
            "3",
            "CLIPLoader",
            json!({
                "clip_name": "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
                "type": "wan",
                "device": "default",
            }),
        );
        g.add_node(
            "4",
            "VAELoader",
            json!({ "vae_name": "wan_2.1_vae.safetensors" }),
        );
        g.add_node(
            "5",
            "CLIPTextEncode",
            json!({ "text": req.prompt, "clip": node_ref("3", 0) }),
        );
        g.add_node(
            "6",
            "CLIPTextEncode",
            json!({ "text": neg, "clip": node_ref("3", 0) }),
        );
        g.add_node(
            "7",
            "WanImageToVideo",
            json!({
                "positive": node_ref("5", 0),
                "negative": node_ref("6", 0),
                "vae": node_ref("4", 0),
                "width": width,
                "height": height,
                "length": frame_count,
                "batch_size": 1,
                "start_image": node_ref("1", 0),
            }),
        );
        g.add_node(
            "8",
            "KSampler",
            json!({
                "seed": seed,
                "steps": resolved_steps(req, 8),
                "cfg": req.cfg.min(7.0),
                "sampler_name": "euler",
                "scheduler": "simple",
                "denoise": 1.0,
                "model": node_ref("2", 0),
                "positive": node_ref("7", 0),
                "negative": node_ref("7", 1),
                "latent_image": node_ref("7", 2),
            }),
        );
        g.add_node(
            "9",
            "VAEDecodeTiled",
            json!({
                "samples": node_ref("8", 0),
                "vae": node_ref("4", 0),
                "tile_size": 512,
                "overlap": 64,
                "temporal_size": 16,
                "temporal_overlap": 4,
            }),
        );
        g.add_node(
            "10",
            "VHS_VideoCombine",
            json!({
                "images": node_ref("9", 0),
                "frame_rate": fps,
                "loop_count": 0,
                "filename_prefix": filename_prefix,
                "format": "video/h264-mp4",
                "pingpong": false,
                "save_output": true,
            }),
        );
        return Ok(g.finish("video/mp4"));
    }

    let model_name = if raw_ckpt.is_empty() || lower_ckpt.contains("animatediff") {
        "FramePackI2V_HY_bf16.safetensors"
    } else {
        raw_ckpt
    };
    let neg = req.negative_prompt.as_deref().unwrap_or("").trim();
    let seed = resolved_seed(req);
    let fps = req.fps.unwrap_or(24).max(1);
    let duration = req.duration_sec.unwrap_or(4).max(1);
    let effective_duration = req
        .frames
        .map(|f| ((f as f32) / (fps as f32)).max(0.5))
        .unwrap_or(duration as f32);

    let mut g = GraphBuilder::new();
    g.add_node("1", "LoadImage", json!({ "image": input_img }));
    g.add_node(
        "2",
        "LoadFramePackModel",
        json!({
            "model": model_name,
            "base_precision": "bf16",
            "quantization": "fp8_e4m3fn",
            "load_device": "offload_device",
            "attention_mode": "sdpa",
        }),
    );
    g.add_node(
        "3",
        "CLIPVisionLoader",
        json!({ "clip_name": "sigclip_vision_patch14_384.safetensors" }),
    );
    g.add_node(
        "4",
        "CLIPVisionEncode",
        json!({
            "clip_vision": node_ref("3", 0),
            "image": node_ref("1", 0),
            "crop": "center",
        }),
    );
    g.add_node(
        "5",
        "VAELoader",
        json!({ "vae_name": "hunyuan_video_vae_bf16.safetensors" }),
    );
    g.add_node(
        "10",
        "DualCLIPLoader",
        json!({
            "clip_name1": "clip_l.safetensors",
            "clip_name2": "llava_llama3_fp8_scaled.safetensors",
            "type": "hunyuan_video",
            "device": "default",
        }),
    );
    g.add_node(
        "11",
        "CLIPTextEncode",
        json!({
            "text": req.prompt,
            "clip": node_ref("10", 0),
        }),
    );
    if neg.is_empty() {
        g.add_node(
            "12",
            "ConditioningZeroOut",
            json!({ "conditioning": node_ref("11", 0) }),
        );
    } else {
        g.add_node(
            "12",
            "CLIPTextEncode",
            json!({
                "text": neg,
                "clip": node_ref("10", 0),
            }),
        );
    }
    g.add_node(
        "13",
        "VAEEncode",
        json!({
            "pixels": node_ref("1", 0),
            "vae": node_ref("5", 0),
        }),
    );

    let mut sampler_inputs = json!({
        "model": node_ref("2", 0),
        "positive": node_ref("11", 0),
        "negative": node_ref("12", 0),
        "start_latent": node_ref("13", 0),
        "image_embeds": node_ref("4", 0),
        "steps": resolved_steps(req, 20),
        "use_teacache": true,
        "teacache_rel_l1_thresh": 0.15,
        "cfg": 1.0,
        "guidance_scale": 10.0,
        "shift": 0.0,
        "seed": seed,
        "latent_window_size": 9,
        "total_second_length": effective_duration,
        "gpu_memory_preservation": 6.0,
        "sampler": "unipc_bh1",
    });

    if let Some(end_img) = req
        .end_image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        g.add_node("9", "LoadImage", json!({ "image": end_img }));
        g.add_node(
            "14",
            "VAEEncode",
            json!({
                "pixels": node_ref("9", 0),
                "vae": node_ref("5", 0),
            }),
        );
        g.add_node(
            "15",
            "CLIPVisionEncode",
            json!({
                "clip_vision": node_ref("3", 0),
                "image": node_ref("9", 0),
                "crop": "center",
            }),
        );
        if let Some(map) = sampler_inputs.as_object_mut() {
            map.insert("end_latent".to_string(), node_ref("14", 0));
            map.insert("end_image_embeds".to_string(), node_ref("15", 0));
        }
    }

    g.add_node("6", "FramePackSampler", sampler_inputs);
    g.add_node(
        "7",
        "VAEDecode",
        json!({ "samples": node_ref("6", 0), "vae": node_ref("5", 0) }),
    );
    g.add_node(
        "8",
        "VHS_VideoCombine",
        json!({
            "images": node_ref("7", 0),
            "frame_rate": fps,
            "loop_count": 0,
            "filename_prefix": filename_prefix,
            "format": "video/h264-mp4",
            "pingpong": false,
            "save_output": true,
        }),
    );

    Ok(g.finish("video/mp4"))
}

pub fn build_workflow(req: &WorkflowRequest) -> Result<BuiltWorkflow, String> {
    let submode_owned = req.submode.trim().to_lowercase();
    let submode = if submode_owned.is_empty() {
        match req.lane {
            StudioLane::Image | StudioLane::Characters => "txt2img",
            StudioLane::Video => "txt2vid",
            StudioLane::Music => "music",
            StudioLane::Model3d => "txt23d",
        }
    } else {
        submode_owned.as_str()
    };

    if let Some(raw) = req
        .custom_workflow_json
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return build_custom_workflow(raw, req.lane);
    }
    if submode == "custom_workflow" {
        return Err("custom_workflow_json is required for 'custom_workflow' submode".to_string());
    }

    let neg = req.negative_prompt.as_deref().unwrap_or("");
    let seed = resolved_seed(req);
    let (width, height) = resolved_dims(req);

    match submode {
        "txt2img" => {
            let ckpt = require_checkpoint(req, Some("Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors"))?;
            let mut g = GraphBuilder::new();
            g.add_node("1", "CheckpointLoaderSimple", json!({ "ckpt_name": ckpt }));
            let (model_id, clip_id) = attach_lora_chain(&mut g, "1", &req.loras);

            g.add_node(
                "2",
                "CLIPTextEncode",
                json!({ "text": req.prompt, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "3",
                "CLIPTextEncode",
                json!({ "text": neg, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "4",
                "EmptyLatentImage",
                json!({ "width": width, "height": height, "batch_size": 1 }),
            );
            g.add_node(
                "5",
                "KSampler",
                json!({
                    "seed": seed,
                    "steps": resolved_steps(req, 20),
                    "cfg": req.cfg,
                    "sampler_name": "euler",
                    "scheduler": "normal",
                    "denoise": req.denoise.unwrap_or(1.0),
                    "model": node_ref(&model_id, 0),
                    "positive": node_ref("2", 0),
                    "negative": node_ref("3", 0),
                    "latent_image": node_ref("4", 0),
                }),
            );
            g.add_node(
                "6",
                "VAEDecode",
                json!({ "samples": node_ref("5", 0), "vae": node_ref("1", 2) }),
            );
            g.add_node(
                "7",
                "SaveImage",
                json!({ "images": node_ref("6", 0), "filename_prefix": "kiln_image" }),
            );

            Ok(g.finish("image/png"))
        }

        "img2img" => {
            let ckpt = require_checkpoint(req, Some("Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors"))?;
            let input_img = require_input_image(req)?;
            let mut g = GraphBuilder::new();
            g.add_node("1", "CheckpointLoaderSimple", json!({ "ckpt_name": ckpt }));
            let (model_id, clip_id) = attach_lora_chain(&mut g, "1", &req.loras);

            g.add_node(
                "2",
                "CLIPTextEncode",
                json!({ "text": req.prompt, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "3",
                "CLIPTextEncode",
                json!({ "text": neg, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node("4", "LoadImage", json!({ "image": input_img }));
            g.add_node(
                "5",
                "VAEEncode",
                json!({ "pixels": node_ref("4", 0), "vae": node_ref("1", 2) }),
            );
            g.add_node(
                "6",
                "KSampler",
                json!({
                    "seed": seed,
                    "steps": resolved_steps(req, 20),
                    "cfg": req.cfg,
                    "sampler_name": "euler",
                    "scheduler": "normal",
                    "denoise": req.denoise.unwrap_or(0.65),
                    "model": node_ref(&model_id, 0),
                    "positive": node_ref("2", 0),
                    "negative": node_ref("3", 0),
                    "latent_image": node_ref("5", 0),
                }),
            );
            g.add_node(
                "7",
                "VAEDecode",
                json!({ "samples": node_ref("6", 0), "vae": node_ref("1", 2) }),
            );
            g.add_node(
                "8",
                "SaveImage",
                json!({ "images": node_ref("7", 0), "filename_prefix": "kiln_img2img" }),
            );

            Ok(g.finish("image/png"))
        }

        "inpaint" => {
            let ckpt = require_checkpoint(req, Some("Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors"))?;
            let input_img = require_input_image(req)?;
            let mut g = GraphBuilder::new();
            g.add_node("1", "CheckpointLoaderSimple", json!({ "ckpt_name": ckpt }));
            let (model_id, clip_id) = attach_lora_chain(&mut g, "1", &req.loras);

            g.add_node(
                "2",
                "CLIPTextEncode",
                json!({ "text": req.prompt, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "3",
                "CLIPTextEncode",
                json!({ "text": neg, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node("4", "LoadImage", json!({ "image": input_img }));
            g.add_node(
                "5",
                "VAEEncode",
                json!({ "pixels": node_ref("4", 0), "vae": node_ref("1", 2) }),
            );

            let mask_ref = if let Some(mask_img) = req
                .mask_image
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                g.add_node("10", "LoadImage", json!({ "image": mask_img }));
                node_ref("10", 1)
            } else {
                node_ref("4", 1)
            };

            g.add_node(
                "6",
                "SetLatentNoiseMask",
                json!({ "samples": node_ref("5", 0), "mask": mask_ref }),
            );
            g.add_node(
                "7",
                "KSampler",
                json!({
                    "seed": seed,
                    "steps": resolved_steps(req, 24),
                    "cfg": req.cfg,
                    "sampler_name": "euler",
                    "scheduler": "normal",
                    "denoise": req.denoise.unwrap_or(0.85),
                    "model": node_ref(&model_id, 0),
                    "positive": node_ref("2", 0),
                    "negative": node_ref("3", 0),
                    "latent_image": node_ref("6", 0),
                }),
            );
            g.add_node(
                "8",
                "VAEDecode",
                json!({ "samples": node_ref("7", 0), "vae": node_ref("1", 2) }),
            );
            g.add_node(
                "9",
                "SaveImage",
                json!({ "images": node_ref("8", 0), "filename_prefix": "kiln_inpaint" }),
            );

            Ok(g.finish("image/png"))
        }

        "remove_bg" => {
            let input_img = require_input_image(req)?;
            let mut g = GraphBuilder::new();
            g.add_node("1", "LoadImage", json!({ "image": input_img }));
            g.add_node("2", "BRIA_RMBG_ModelLoader_Zho", json!({}));
            g.add_node(
                "3",
                "BRIA_RMBG_Zho",
                json!({
                    "rmbgmodel": node_ref("2", 0),
                    "image": node_ref("1", 0),
                }),
            );
            g.add_node(
                "4",
                "SaveImage",
                json!({ "images": node_ref("3", 0), "filename_prefix": "kiln_nobg" }),
            );

            Ok(g.finish("image/png"))
        }

        "enhance" => {
            let input_img = require_input_image(req)?;
            let trimmed_ckpt = req.checkpoint.trim();
            let model_name = if trimmed_ckpt.ends_with(".pth")
                || trimmed_ckpt.ends_with(".safetensors")
            {
                trimmed_ckpt
            } else {
                "RealESRGAN_x4plus.safetensors"
            };

            let mut g = GraphBuilder::new();
            g.add_node("1", "LoadImage", json!({ "image": input_img }));
            g.add_node(
                "2",
                "UpscaleModelLoader",
                json!({ "model_name": model_name }),
            );
            g.add_node(
                "3",
                "ImageUpscaleWithModel",
                json!({
                    "upscale_model": node_ref("2", 0),
                    "image": node_ref("1", 0),
                }),
            );
            g.add_node(
                "4",
                "SaveImage",
                json!({ "images": node_ref("3", 0), "filename_prefix": "kiln_enhance" }),
            );

            Ok(g.finish("image/png"))
        }

        "txt2vid" => build_video_txt2vid_graph(req, &req.prompt, "kiln_video"),

        "scene" => {
            let joined = req
                .scenes
                .as_ref()
                .map(|list| {
                    list.iter()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(". Next scene: ")
                })
                .filter(|s| !s.is_empty());
            let effective_prompt = joined.as_deref().unwrap_or(req.prompt.as_str());
            build_video_txt2vid_graph(req, effective_prompt, "kiln_scene")
        }

        "img2vid" => build_video_img2vid_graph(req, "kiln_i2v"),

        "extend" => build_video_img2vid_graph(req, "kiln_extend"),

        "music" => {
            let ckpt = require_checkpoint(req, Some("ace_step_v1_3.5b.safetensors"))?;
            let duration = req.duration_sec.unwrap_or(30).max(1);

            let mut g = GraphBuilder::new();
            g.add_node(
                "1",
                "ACEStepGenerate",
                json!({
                    "checkpoint": ckpt,
                    "prompt": req.prompt,
                    "lyrics": neg,
                    "audio_duration": duration,
                    "infer_step": resolved_steps(req, 27),
                    "guidance_scale": req.cfg,
                    "seed": seed,
                }),
            );
            g.add_node(
                "2",
                "SaveAudio",
                json!({
                    "audio": node_ref("1", 0),
                    "filename_prefix": "kiln_music",
                }),
            );

            Ok(g.finish("audio/wav"))
        }

        "img23d" => {
            let input_img = require_input_image(req)?;
            let model_name = require_checkpoint(req, Some("triposr_model.ckpt"))?;

            let mut g = GraphBuilder::new();
            g.add_node("1", "LoadImage", json!({ "image": input_img }));
            g.add_node("2", "TripoSRModelLoader", json!({ "model": model_name }));
            g.add_node(
                "3",
                "TripoSRSampler",
                json!({
                    "model": node_ref("2", 0),
                    "reference_image": node_ref("1", 0),
                    "geometry_resolution": 256,
                    "threshold": 25.0,
                }),
            );
            g.add_node(
                "4",
                "TripoSRSaveMesh",
                json!({
                    "mesh": node_ref("3", 0),
                    "filename_prefix": "kiln_3d",
                    "file_format": "glb",
                }),
            );

            Ok(g.finish("model/gltf-binary"))
        }

        "txt23d" => {
            // Multi-stage graph: txt2img -> BRIA background removal -> TripoSR mesh export.
            let ckpt = require_checkpoint(req, Some("Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors"))?;
            let mut g = GraphBuilder::new();
            g.add_node("1", "CheckpointLoaderSimple", json!({ "ckpt_name": ckpt }));
            let (model_id, clip_id) = attach_lora_chain(&mut g, "1", &req.loras);

            g.add_node(
                "2",
                "CLIPTextEncode",
                json!({ "text": req.prompt, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "3",
                "CLIPTextEncode",
                json!({ "text": neg, "clip": node_ref(&clip_id, 1) }),
            );
            g.add_node(
                "4",
                "EmptyLatentImage",
                json!({ "width": width, "height": height, "batch_size": 1 }),
            );
            g.add_node(
                "5",
                "KSampler",
                json!({
                    "seed": seed,
                    "steps": resolved_steps(req, 20),
                    "cfg": req.cfg,
                    "sampler_name": "euler",
                    "scheduler": "normal",
                    "denoise": req.denoise.unwrap_or(1.0),
                    "model": node_ref(&model_id, 0),
                    "positive": node_ref("2", 0),
                    "negative": node_ref("3", 0),
                    "latent_image": node_ref("4", 0),
                }),
            );
            g.add_node(
                "6",
                "VAEDecode",
                json!({ "samples": node_ref("5", 0), "vae": node_ref("1", 2) }),
            );
            g.add_node("7", "BRIA_RMBG_ModelLoader_Zho", json!({}));
            g.add_node(
                "8",
                "BRIA_RMBG_Zho",
                json!({
                    "rmbgmodel": node_ref("7", 0),
                    "image": node_ref("6", 0),
                }),
            );
            g.add_node(
                "9",
                "TripoSRModelLoader",
                json!({ "model": "triposr_model.ckpt" }),
            );
            g.add_node(
                "10",
                "TripoSRSampler",
                json!({
                    "model": node_ref("9", 0),
                    "reference_image": node_ref("8", 0),
                    "geometry_resolution": 256,
                    "threshold": 25.0,
                }),
            );
            g.add_node(
                "11",
                "TripoSRSaveMesh",
                json!({
                    "mesh": node_ref("10", 0),
                    "filename_prefix": "kiln_txt23d",
                    "file_format": "glb",
                }),
            );

            Ok(g.finish("model/gltf-binary"))
        }

        other => Err(format!("Unsupported studio workflow submode '{other}'")),
    }
}

pub fn required_nodes_for_request(req: &WorkflowRequest) -> Result<Vec<String>, String> {
    let mut probe = req.clone();
    if probe.checkpoint.trim().is_empty() {
        probe.checkpoint = "placeholder.safetensors".to_string();
    }
    if probe
        .input_image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
    {
        probe.input_image = Some("placeholder.png".to_string());
    }
    build_workflow(&probe).map(|built| built.required_nodes)
}

pub fn find_missing_nodes(
    required: &[String],
    available_object_info_keys: &HashSet<String>,
) -> Vec<String> {
    let mut missing = Vec::new();
    let mut seen = HashSet::new();
    for node in required {
        if !available_object_info_keys.contains(node) && seen.insert(node.clone()) {
            missing.push(node.clone());
        }
    }
    missing
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_request(lane: StudioLane, submode: &str) -> WorkflowRequest {
        WorkflowRequest {
            lane,
            submode: submode.to_string(),
            prompt: "a cinematic cyberpunk alley in rain".to_string(),
            negative_prompt: Some("blurry, low quality".to_string()),
            checkpoint: "Juggernaut-XL_v9_RunDiffusionPhoto_v2.safetensors".to_string(),
            loras: Vec::new(),
            width: 1024,
            height: 1024,
            steps: 24,
            cfg: 7.0,
            seed: Some(42),
            denoise: None,
            input_image: None,
            mask_image: None,
            duration_sec: None,
            fps: None,
            frames: None,
            end_image: None,
            scenes: None,
            custom_workflow_json: None,
        }
    }

    #[test]
    fn test_txt2img_and_lora_stack_graph_wiring() {
        let mut req = base_request(StudioLane::Image, "txt2img");
        req.loras = vec![
            LoraSelection {
                filename: "style_cinematic.safetensors".to_string(),
                strength_model: 0.8,
                strength_clip: 0.7,
            },
            LoraSelection {
                filename: "char_nova.safetensors".to_string(),
                strength_model: 0.9,
                strength_clip: 0.85,
            },
        ];

        let built = build_workflow(&req).expect("txt2img workflow should build");
        assert_eq!(built.expected_mime, "image/png");

        let graph = built
            .prompt_graph
            .as_object()
            .expect("prompt_graph must be a JSON object");

        let class_types: HashSet<&str> = graph
            .values()
            .filter_map(|node| node.get("class_type").and_then(|v| v.as_str()))
            .collect();
        for expected in [
            "CheckpointLoaderSimple",
            "LoraLoader",
            "CLIPTextEncode",
            "EmptyLatentImage",
            "KSampler",
            "VAEDecode",
            "SaveImage",
        ] {
            assert!(
                class_types.contains(expected),
                "missing node class {expected} in graph"
            );
        }

        // Verify two LoRA loaders are chained: Checkpoint -> LoRA 1 -> LoRA 2 -> KSampler.
        let lora_nodes: Vec<(&String, &serde_json::Value)> = graph
            .iter()
            .filter(|(_, n)| n.get("class_type").and_then(|v| v.as_str()) == Some("LoraLoader"))
            .collect();
        assert_eq!(lora_nodes.len(), 2, "expected 2 chained LoraLoader nodes");

        let ckpt_id = graph
            .iter()
            .find(|(_, n)| {
                n.get("class_type").and_then(|v| v.as_str()) == Some("CheckpointLoaderSimple")
            })
            .map(|(id, _)| id.as_str())
            .expect("checkpoint loader id");

        let first_lora = lora_nodes
            .iter()
            .find(|(_, n)| {
                n["inputs"]["lora_name"].as_str() == Some("style_cinematic.safetensors")
            })
            .expect("first lora");
        let second_lora = lora_nodes
            .iter()
            .find(|(_, n)| n["inputs"]["lora_name"].as_str() == Some("char_nova.safetensors"))
            .expect("second lora");

        assert_eq!(first_lora.1["inputs"]["model"][0].as_str(), Some(ckpt_id));
        assert_eq!(first_lora.1["inputs"]["clip"][0].as_str(), Some(ckpt_id));
        assert_eq!(
            second_lora.1["inputs"]["model"][0].as_str(),
            Some(first_lora.0.as_str())
        );
        assert_eq!(
            second_lora.1["inputs"]["clip"][0].as_str(),
            Some(first_lora.0.as_str())
        );

        let ksampler = graph
            .values()
            .find(|n| n.get("class_type").and_then(|v| v.as_str()) == Some("KSampler"))
            .expect("KSampler node");
        assert_eq!(
            ksampler["inputs"]["model"][0].as_str(),
            Some(second_lora.0.as_str())
        );
    }

    #[test]
    fn test_video_music_and_3d_workflows_declare_required_nodes() {
        let mut txt2vid = base_request(StudioLane::Video, "txt2vid");
        txt2vid.duration_sec = Some(2);
        txt2vid.fps = Some(8);
        let built_t2v = build_workflow(&txt2vid).expect("txt2vid builds");
        assert_eq!(built_t2v.expected_mime, "video/mp4");
        assert!(built_t2v
            .required_nodes
            .iter()
            .any(|n| n == "ADE_LoadAnimateDiffModel"));
        assert!(built_t2v
            .required_nodes
            .iter()
            .any(|n| n == "VHS_VideoCombine"));
        assert_eq!(built_t2v.prompt_graph["7"]["inputs"]["pingpong"], json!(false));

        let mut guided = base_request(StudioLane::Video, "img2vid");
        guided.checkpoint = "animatediff_lightning_4step_comfyui.safetensors".into();
        guided.input_image = Some("boat.png".into());
        guided.frames = Some(16);
        let graph = build_workflow(&guided).unwrap().prompt_graph;
        assert_eq!(graph["4"]["inputs"]["amount"], 16);
        assert_eq!(graph["20"]["inputs"]["image"], "boat.png");
        assert_eq!(graph["5"]["inputs"]["denoise"], 0.75);

        let mut img2vid = base_request(StudioLane::Video, "img2vid");
        img2vid.checkpoint = "FramePackI2V_HY_bf16.safetensors".to_string();
        img2vid.input_image = Some("frame_input.png".to_string());
        let built_i2v = build_workflow(&img2vid).expect("img2vid builds");
        assert_eq!(built_i2v.expected_mime, "video/mp4");
        assert!(built_i2v
            .required_nodes
            .iter()
            .any(|n| n == "FramePackSampler"));
        assert_eq!(built_i2v.prompt_graph["8"]["inputs"]["pingpong"], json!(false));

        let mut music = base_request(StudioLane::Music, "music");
        music.checkpoint = "ace_step_v1_3.5b.safetensors".to_string();
        music.duration_sec = Some(30);
        let built_music = build_workflow(&music).expect("music builds");
        assert_eq!(built_music.expected_mime, "audio/wav");
        assert!(built_music
            .required_nodes
            .iter()
            .any(|n| n == "ACEStepGenerate"));

        let mut img23d = base_request(StudioLane::Model3d, "img23d");
        img23d.checkpoint = "triposr_model.ckpt".to_string();
        img23d.input_image = Some("object_nobg.png".to_string());
        let built_i23d = build_workflow(&img23d).expect("img23d builds");
        assert_eq!(built_i23d.expected_mime, "model/gltf-binary");
        assert!(built_i23d
            .required_nodes
            .iter()
            .any(|n| n == "TripoSRModelLoader"));
        assert!(built_i23d
            .required_nodes
            .iter()
            .any(|n| n == "TripoSRSampler"));

        let txt23d = base_request(StudioLane::Model3d, "txt23d");
        let built_t23d = build_workflow(&txt23d).expect("txt23d multi-stage builds");
        assert_eq!(built_t23d.expected_mime, "model/gltf-binary");
        for node in [
            "CheckpointLoaderSimple",
            "KSampler",
            "VAEDecode",
            "BRIA_RMBG_Zho",
            "TripoSRModelLoader",
            "TripoSRSampler",
        ] {
            assert!(
                built_t23d.required_nodes.iter().any(|n| n == node),
                "txt23d missing required node {node}"
            );
        }
    }

    #[test]
    fn test_find_missing_nodes_reports_exact_gaps() {
        let required = vec![
            "CheckpointLoaderSimple".to_string(),
            "ADE_LoadAnimateDiffModel".to_string(),
            "VHS_VideoCombine".to_string(),
            "ADE_LoadAnimateDiffModel".to_string(),
        ];
        let available: HashSet<String> = [
            "CheckpointLoaderSimple".to_string(),
            "KSampler".to_string(),
        ]
        .into_iter()
        .collect();

        let missing = find_missing_nodes(&required, &available);
        assert_eq!(
            missing,
            vec![
                "ADE_LoadAnimateDiffModel".to_string(),
                "VHS_VideoCombine".to_string()
            ]
        );
    }

    #[test]
    fn test_img2img_inpaint_and_remove_bg_workflows() {
        let mut img2img = base_request(StudioLane::Image, "img2img");
        assert!(build_workflow(&img2img).is_err(), "img2img requires input_image");
        img2img.input_image = Some("source.png".to_string());
        let built_i2i = build_workflow(&img2img).expect("img2img builds");
        assert!(built_i2i.required_nodes.iter().any(|n| n == "VAEEncode"));

        let mut inpaint = base_request(StudioLane::Image, "inpaint");
        inpaint.input_image = Some("source.png".to_string());
        inpaint.mask_image = Some("mask.png".to_string());
        let built_inpaint = build_workflow(&inpaint).expect("inpaint builds");
        assert!(built_inpaint
            .required_nodes
            .iter()
            .any(|n| n == "SetLatentNoiseMask"));
        assert_eq!(built_inpaint.prompt_graph["6"]["inputs"]["mask"][0], "10");

        let mut rmbg = base_request(StudioLane::Image, "remove_bg");
        rmbg.input_image = Some("portrait.png".to_string());
        let built_rmbg = build_workflow(&rmbg).expect("remove_bg builds");
        assert!(built_rmbg
            .required_nodes
            .iter()
            .any(|n| n == "BRIA_RMBG_Zho"));

        // Pre-flight node discovery must succeed even before checkpoint/input_image are selected.
        let mut empty_i2v = base_request(StudioLane::Video, "img2vid");
        empty_i2v.checkpoint.clear();
        empty_i2v.input_image = None;
        let nodes = required_nodes_for_request(&empty_i2v)
            .expect("required_nodes_for_request should work with empty checkpoint/input_image");
        assert!(nodes.iter().any(|n| n == "FramePackSampler"));
        assert!(nodes.iter().any(|n| n == "VHS_VideoCombine"));
    }

    #[test]
    fn test_enhance_workflow_uses_upscale_model_and_fallback() {
        let mut req = base_request(StudioLane::Image, "enhance");
        assert!(build_workflow(&req).is_err(), "enhance requires input_image");

        req.input_image = Some("portrait.png".to_string());
        req.checkpoint = "custom_upscaler.pth".to_string();
        let built = build_workflow(&req).expect("enhance with .pth builds");
        assert_eq!(built.expected_mime, "image/png");
        assert_eq!(
            built.required_nodes,
            vec![
                "LoadImage",
                "UpscaleModelLoader",
                "ImageUpscaleWithModel",
                "SaveImage"
            ]
        );
        assert_eq!(
            built.prompt_graph["2"]["inputs"]["model_name"],
            json!("custom_upscaler.pth")
        );

        req.checkpoint = "not_a_model_file".to_string();
        let built_fallback = build_workflow(&req).expect("enhance fallback builds");
        assert_eq!(
            built_fallback.prompt_graph["2"]["inputs"]["model_name"],
            json!("RealESRGAN_x4plus.safetensors")
        );
    }

    #[test]
    fn test_wan_ti2v_uses_wan_nodes_and_preserves_prompt() {
        let mut req = base_request(StudioLane::Video, "txt2vid");
        req.checkpoint = WAN_TI2V.into();
        req.prompt = "Seekor bebek putih berenang ke kanan".into();
        req.frames = Some(48);
        let built = build_workflow(&req).unwrap();
        assert_eq!(built.prompt_graph["5"]["inputs"]["text"], req.prompt);
        assert_eq!(built.prompt_graph["7"]["inputs"]["length"], 49);
        assert!(built.prompt_graph["7"]["inputs"].get("start_image").is_none());
        assert!(!built.required_nodes.iter().any(|n| n.starts_with("ADE_")));
        req.submode = "img2vid".into();
        assert!(build_workflow(&req).is_err());
        req.input_image = Some("duck.png".into());
        let graph = build_workflow(&req).unwrap().prompt_graph;
        assert_eq!(graph["7"]["inputs"]["start_image"], node_ref("12", 0));
    }

    #[test]
    fn test_scene_and_extend_and_frames_override_workflows() {
        let mut scene = base_request(StudioLane::Video, "scene");
        scene.scenes = Some(vec![
            "Wide shot of misty harbor at dawn".to_string(),
            "   ".to_string(),
            "Close-up of wooden boat departing".to_string(),
        ]);
        scene.frames = Some(81);
        let built_scene = build_workflow(&scene).expect("scene workflow builds");
        assert_eq!(built_scene.expected_mime, "video/mp4");
        assert_eq!(
            built_scene.prompt_graph["2"]["inputs"]["text"],
            json!("Wide shot of misty harbor at dawn. Next scene: Close-up of wooden boat departing")
        );
        assert_eq!(
            built_scene.prompt_graph["4"]["inputs"]["batch_size"],
            json!(81)
        );
        assert_eq!(
            built_scene.prompt_graph["13"]["class_type"],
            json!("ADE_StandardUniformContextOptions")
        );
        assert_eq!(
            built_scene.prompt_graph["12"]["inputs"]["context_options"],
            json!(["13", 0])
        );
        assert_eq!(
            built_scene.prompt_graph["6"]["class_type"],
            json!("VAEDecodeTiled")
        );

        let mut extend = base_request(StudioLane::Video, "extend");
        assert!(build_workflow(&extend).is_err(), "extend requires input_image");
        extend.input_image = Some("last_frame.png".to_string());
        extend.frames = Some(65);
        extend.end_image = Some("target_end.png".to_string());
        let built_extend = build_workflow(&extend).expect("extend workflow builds");
        assert_eq!(built_extend.expected_mime, "video/mp4");
        assert_eq!(
            built_extend.prompt_graph["2"]["inputs"]["quantization"],
            json!("fp8_e4m3fn")
        );
        assert_eq!(
            built_extend.prompt_graph["4"]["inputs"]["crop"],
            json!("center")
        );
        assert_eq!(
            built_extend.prompt_graph["6"]["inputs"]["sampler"],
            json!("unipc_bh1")
        );
        assert_eq!(
            built_extend.prompt_graph["6"]["inputs"]["end_latent"],
            json!(["14", 0])
        );
        assert_eq!(
            built_extend.prompt_graph["9"]["inputs"]["image"],
            json!("target_end.png")
        );
        assert_eq!(
            built_extend.prompt_graph["8"]["inputs"]["filename_prefix"],
            json!("kiln_extend")
        );
    }

    #[test]
    fn test_custom_workflow_json_validation() {
        let mut valid = base_request(StudioLane::Video, "custom_workflow");
        valid.custom_workflow_json = Some(
            r#"{
                "1": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "a.safetensors" } },
                "2": { "class_type": "VHS_VideoCombine", "inputs": {} },
                "3": { "class_type": "CheckpointLoaderSimple", "inputs": {} }
            }"#
            .to_string(),
        );
        let built = build_workflow(&valid).expect("valid custom workflow builds");
        assert_eq!(built.expected_mime, "video/mp4");
        assert_eq!(built.required_nodes.len(), 2);
        assert!(built.required_nodes.iter().any(|n| n == "CheckpointLoaderSimple"));
        assert!(built.required_nodes.iter().any(|n| n == "VHS_VideoCombine"));

        let mut malformed = base_request(StudioLane::Image, "custom_workflow");
        malformed.custom_workflow_json = Some("{not valid json".to_string());
        assert!(build_workflow(&malformed).is_err());

        let mut non_object = base_request(StudioLane::Image, "custom_workflow");
        non_object.custom_workflow_json = Some("[1, 2, 3]".to_string());
        assert!(build_workflow(&non_object).is_err());

        let mut missing_class = base_request(StudioLane::Image, "custom_workflow");
        missing_class.custom_workflow_json = Some(r#"{"1": {"inputs": {}}}"#.to_string());
        assert!(build_workflow(&missing_class).is_err());
    }

    #[test]
    fn test_wan_gguf_img2vid_uses_unet_loader_gguf_and_wan_node() {
        let mut req = base_request(StudioLane::Video, "img2vid");
        req.checkpoint = "wan2.2-i2v-rapid-aio-v10-nsfw-Q4_K_M.gguf".to_string();
        req.input_image = Some("cat.png".to_string());
        req.frames = Some(81);
        req.fps = Some(16);

        let built = build_workflow(&req).expect("Wan GGUF img2vid builds");
        assert_eq!(built.expected_mime, "video/mp4");
        assert!(built.required_nodes.iter().any(|n| n == "UnetLoaderGGUF"));
        assert!(built.required_nodes.iter().any(|n| n == "WanImageToVideo"));
        assert_eq!(
            built.prompt_graph["2"]["inputs"]["unet_name"],
            json!("wan2.2-i2v-rapid-aio-v10-nsfw-Q4_K_M.gguf")
        );
    }
}
