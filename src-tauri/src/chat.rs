use crate::db::{Database, DocumentRecord, InsertMessageInput, MessageRecord};
use crate::engine::EngineSupervisor;
use crate::media::ComfyUiSupervisor;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

const OPEN_THINK_TAG: &str = "<think>";
const CLOSE_THINK_TAG: &str = "</think>";
const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_LM_STUDIO_URL: &str = "http://127.0.0.1:1234/v1";
const DEFAULT_LLAMA_CPP_URL: &str = "http://127.0.0.1:8080/v1";
pub const DEFAULT_OPENAI_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_ANTHROPIC_URL: &str = "https://api.anthropic.com/v1";
pub const DEFAULT_GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
pub const DEFAULT_OPENROUTER_URL: &str = "https://openrouter.ai/api/v1";
pub const ANTHROPIC_API_VERSION: &str = "2023-06-01";
const MAX_DOC_CONTEXT_CHARS: usize = 7200;
const DOC_CHUNK_MAX_CHARS: usize = 1800;
const DOC_CHUNK_OVERLAP: usize = 250;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiModelOption {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub context_window: u32,
    pub supports_vision: bool,
    pub supports_tools: bool,
}

pub fn list_api_models_from_db(db: &Database) -> Result<Vec<ApiModelOption>, String> {
    let mut models = Vec::new();
    let has_key = |setting_key: &str| -> Result<bool, String> {
        Ok(db
            .get_setting(setting_key)?
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false))
    };

    if has_key("api_key_openai")? {
        models.push(ApiModelOption {
            id: "gpt-4o".to_string(),
            name: "GPT-4o".to_string(),
            provider: "openai".to_string(),
            base_url: DEFAULT_OPENAI_URL.to_string(),
            context_window: 128_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "gpt-4o-mini".to_string(),
            name: "GPT-4o mini".to_string(),
            provider: "openai".to_string(),
            base_url: DEFAULT_OPENAI_URL.to_string(),
            context_window: 128_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "o3-mini".to_string(),
            name: "o3-mini".to_string(),
            provider: "openai".to_string(),
            base_url: DEFAULT_OPENAI_URL.to_string(),
            context_window: 200_000,
            supports_vision: false,
            supports_tools: true,
        });
    }

    if has_key("api_key_anthropic")? {
        models.push(ApiModelOption {
            id: "claude-sonnet-4-20250514".to_string(),
            name: "Claude Sonnet 4".to_string(),
            provider: "anthropic".to_string(),
            base_url: DEFAULT_ANTHROPIC_URL.to_string(),
            context_window: 200_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "claude-3-5-haiku-latest".to_string(),
            name: "Claude 3.5 Haiku".to_string(),
            provider: "anthropic".to_string(),
            base_url: DEFAULT_ANTHROPIC_URL.to_string(),
            context_window: 200_000,
            supports_vision: true,
            supports_tools: true,
        });
    }

    if has_key("api_key_gemini")? {
        models.push(ApiModelOption {
            id: "gemini-2.5-pro".to_string(),
            name: "Gemini 2.5 Pro".to_string(),
            provider: "gemini".to_string(),
            base_url: DEFAULT_GEMINI_URL.to_string(),
            context_window: 1_000_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "gemini-2.5-flash".to_string(),
            name: "Gemini 2.5 Flash".to_string(),
            provider: "gemini".to_string(),
            base_url: DEFAULT_GEMINI_URL.to_string(),
            context_window: 1_000_000,
            supports_vision: true,
            supports_tools: true,
        });
    }

    if has_key("api_key_openrouter")? {
        models.push(ApiModelOption {
            id: "anthropic/claude-sonnet-4".to_string(),
            name: "Claude Sonnet 4 (OpenRouter)".to_string(),
            provider: "openrouter".to_string(),
            base_url: DEFAULT_OPENROUTER_URL.to_string(),
            context_window: 200_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "google/gemini-2.5-pro".to_string(),
            name: "Gemini 2.5 Pro (OpenRouter)".to_string(),
            provider: "openrouter".to_string(),
            base_url: DEFAULT_OPENROUTER_URL.to_string(),
            context_window: 1_000_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "openai/gpt-4o".to_string(),
            name: "GPT-4o (OpenRouter)".to_string(),
            provider: "openrouter".to_string(),
            base_url: DEFAULT_OPENROUTER_URL.to_string(),
            context_window: 128_000,
            supports_vision: true,
            supports_tools: true,
        });
        models.push(ApiModelOption {
            id: "deepseek/deepseek-r1".to_string(),
            name: "DeepSeek R1 (OpenRouter)".to_string(),
            provider: "openrouter".to_string(),
            base_url: DEFAULT_OPENROUTER_URL.to_string(),
            context_window: 128_000,
            supports_vision: false,
            supports_tools: true,
        });
    }

    Ok(models)
}

#[tauri::command]
pub fn list_api_models(db: State<'_, Database>) -> Result<Vec<ApiModelOption>, String> {
    list_api_models_from_db(&db)
}

pub fn resolve_api_key_for_engine(db: &Database, engine: &str) -> Result<Option<String>, String> {
    let setting_key = match engine {
        "openai" => "api_key_openai",
        "anthropic" => "api_key_anthropic",
        "gemini" => "api_key_gemini",
        "openrouter" => "api_key_openrouter",
        _ => return Ok(None),
    };
    let key = db
        .get_setting(setting_key)?
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    match key {
        Some(k) => Ok(Some(k)),
        None => Err(format!(
            "Missing API key for '{engine}'. Configure it in Settings -> General."
        )),
    }
}

pub fn resolve_anthropic_endpoint(base_url: Option<&str>) -> String {
    let raw = base_url.unwrap_or(DEFAULT_ANTHROPIC_URL).trim_end_matches('/');
    if raw.ends_with("/messages") {
        raw.to_string()
    } else if raw.ends_with("/v1") {
        format!("{raw}/messages")
    } else {
        format!("{raw}/v1/messages")
    }
}

pub fn is_cloud_openai_engine(engine: &str) -> bool {
    matches!(engine, "openai" | "gemini" | "openrouter")
}

pub fn estimate_tokens_fallback(text: &str) -> u32 {
    let chars = text.chars().count();
    if chars == 0 {
        0
    } else {
        ((chars + 3) / 4) as u32
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AnthropicSseDelta {
    pub thinking_delta: String,
    pub content_delta: String,
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub done: bool,
    pub error: Option<String>,
}

pub fn parse_anthropic_sse_payload(payload: &str) -> AnthropicSseDelta {
    let mut out = AnthropicSseDelta::default();
    let Ok(val) = serde_json::from_str::<Value>(payload) else {
        return out;
    };
    let event_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    match event_type {
        "message_start" => {
            if let Some(usage) = val.get("message").and_then(|m| m.get("usage")) {
                out.input_tokens = usage
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
                out.output_tokens = usage
                    .get("output_tokens")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
            }
        }
        "content_block_delta" => {
            if let Some(delta) = val.get("delta") {
                let delta_type = delta.get("type").and_then(Value::as_str).unwrap_or("");
                if delta_type == "text_delta" {
                    if let Some(text) = delta.get("text").and_then(Value::as_str) {
                        out.content_delta.push_str(text);
                    }
                } else if delta_type == "thinking_delta" {
                    if let Some(thinking) = delta.get("thinking").and_then(Value::as_str) {
                        out.thinking_delta.push_str(thinking);
                    }
                }
            }
        }
        "message_delta" => {
            if let Some(usage) = val.get("usage") {
                out.input_tokens = usage
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
                out.output_tokens = usage
                    .get("output_tokens")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
            }
        }
        "message_stop" => {
            out.done = true;
        }
        "error" => {
            let msg = val
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Anthropic stream error");
            out.error = Some(msg.to_string());
        }
        _ => {}
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamToken {
    Thinking(String),
    Content(String),
}

/// Stateful parser that separates `<think>...</think>` blocks across arbitrary
/// chunk boundaries without leaking partial tag fragments or dropping tokens.
pub struct ThinkStreamParser {
    in_think: bool,
    pending: String,
}

impl ThinkStreamParser {
    pub fn new() -> Self {
        Self {
            in_think: false,
            pending: String::new(),
        }
    }

    pub fn push(&mut self, delta: &str) -> Vec<StreamToken> {
        if delta.is_empty() {
            return Vec::new();
        }
        self.pending.push_str(delta);
        let mut out: Vec<StreamToken> = Vec::new();

        loop {
            let target = if self.in_think {
                CLOSE_THINK_TAG
            } else {
                OPEN_THINK_TAG
            };

            if let Some(idx) = self.pending.find(target) {
                if idx > 0 {
                    let text = self.pending[..idx].to_string();
                    push_token(&mut out, self.in_think, text);
                }
                self.pending.drain(..idx + target.len());
                self.in_think = !self.in_think;
                continue;
            }

            let keep_len = trailing_tag_prefix_len(&self.pending, target);
            let emit_len = self.pending.len().saturating_sub(keep_len);
            if emit_len > 0 {
                let text = self.pending[..emit_len].to_string();
                push_token(&mut out, self.in_think, text);
                self.pending.drain(..emit_len);
            }
            break;
        }

        out
    }

    pub fn flush(&mut self) -> Vec<StreamToken> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let remainder = std::mem::take(&mut self.pending);
        let mut out = Vec::new();
        push_token(&mut out, self.in_think, remainder);
        out
    }
}

impl Default for ThinkStreamParser {
    fn default() -> Self {
        Self::new()
    }
}

fn push_token(out: &mut Vec<StreamToken>, is_thinking: bool, text: String) {
    if text.is_empty() {
        return;
    }
    match (out.last_mut(), is_thinking) {
        (Some(StreamToken::Thinking(existing)), true) => existing.push_str(&text),
        (Some(StreamToken::Content(existing)), false) => existing.push_str(&text),
        (_, true) => out.push(StreamToken::Thinking(text)),
        (_, false) => out.push(StreamToken::Content(text)),
    }
}

/// Returns the byte length of the longest suffix of `buf` that is a strict prefix of `tag`.
fn trailing_tag_prefix_len(buf: &str, tag: &str) -> usize {
    let max_check = buf.len().min(tag.len().saturating_sub(1));
    for len in (1..=max_check).rev() {
        let split_at = buf.len() - len;
        if buf.is_char_boundary(split_at) && tag.starts_with(&buf[split_at..]) {
            return len;
        }
    }
    0
}

/// UTF-8 char-safe text chunker that prefers word/whitespace boundaries and
/// preserves configurable character overlap between consecutive chunks.
pub fn chunk_text(text: &str, max_chars: usize, overlap: usize) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if max_chars == 0 {
        return vec![trimmed.to_string()];
    }

    let chars: Vec<(usize, char)> = trimmed.char_indices().collect();
    let total_chars = chars.len();
    if total_chars <= max_chars {
        return vec![trimmed.to_string()];
    }

    let effective_overlap = overlap.min(max_chars.saturating_sub(1));
    let byte_at = |char_idx: usize| -> usize {
        if char_idx >= total_chars {
            trimmed.len()
        } else {
            chars[char_idx].0
        }
    };

    let mut chunks = Vec::new();
    let mut start = 0usize;

    while start < total_chars {
        let mut end = (start + max_chars).min(total_chars);
        if end < total_chars {
            // Prefer splitting on whitespace within the second half of the chunk.
            let min_boundary = start + (max_chars / 2).max(1);
            if let Some(ws_idx) = (min_boundary..=end)
                .rev()
                .find(|&idx| idx < total_chars && chars[idx].1.is_whitespace())
            {
                end = ws_idx;
            }
        }

        let chunk = trimmed[byte_at(start)..byte_at(end)].trim();
        if !chunk.is_empty() {
            chunks.push(chunk.to_string());
        }

        if end >= total_chars {
            break;
        }

        let mut next_start = end.saturating_sub(effective_overlap);
        // Snap overlap start to a word start when possible without stalling progress.
        if next_start > start && next_start < end && !chars[next_start].1.is_whitespace() {
            if let Some(ws_idx) = (start..next_start)
                .rev()
                .find(|&idx| chars[idx].1.is_whitespace())
            {
                if ws_idx + 1 > start && ws_idx + 1 < end {
                    next_start = ws_idx + 1;
                }
            }
        }

        if next_start <= start {
            next_start = end;
        }
        while next_start < total_chars && chars[next_start].1.is_whitespace() {
            next_start += 1;
        }
        start = next_start;
    }

    chunks
}

pub fn extract_document_text(path: &Path) -> Result<String, String> {
    if !path.exists() {
        return Err(format!("Document not found: {}", path.display()));
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ext == "pdf" {
        pdf_extract::extract_text(path)
            .map_err(|e| format!("Failed to extract text from PDF {}: {e}", path.display()))
    } else {
        std::fs::read_to_string(path)
            .map_err(|e| format!("Failed to read UTF-8 text from {}: {e}", path.display()))
    }
}

fn infer_mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("pdf") => "application/pdf",
        Some("md") | Some("markdown") => "text/markdown",
        Some("json") => "application/json",
        Some("csv") => "text/csv",
        Some("html") | Some("htm") => "text/html",
        Some("css") => "text/css",
        Some("rs") | Some("ts") | Some("tsx") | Some("js") | Some("jsx") | Some("py")
        | Some("toml") | Some("yaml") | Some("yml") => "text/plain",
        _ => "text/plain",
    }
}

#[derive(Default)]
pub struct ChatStreamManager {
    active: Mutex<HashMap<String, Arc<watch::Sender<bool>>>>,
}

impl ChatStreamManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, thread_id: &str) -> (Arc<watch::Sender<bool>>, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        let tx = Arc::new(tx);
        if let Ok(mut guard) = self.active.lock() {
            if let Some(prev) = guard.insert(thread_id.to_string(), Arc::clone(&tx)) {
                let _ = prev.send(true);
            }
        }
        (tx, rx)
    }

    pub fn cancel(&self, thread_id: &str) -> bool {
        if let Ok(guard) = self.active.lock() {
            if let Some(tx) = guard.get(thread_id) {
                let _ = tx.send(true);
                return true;
            }
        }
        false
    }

    pub fn clear(&self, thread_id: &str, tx: &Arc<watch::Sender<bool>>) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(existing) = guard.get(thread_id) {
                if Arc::ptr_eq(existing, tx) {
                    guard.remove(thread_id);
                }
            }
        }
    }

    pub fn cancel_all(&self) {
        if let Ok(guard) = self.active.lock() {
            for tx in guard.values() {
                let _ = tx.send(true);
            }
        }
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            return;
        }
    }
}

/// Drains all complete `\n`-terminated lines from a raw byte buffer so multi-byte
/// UTF-8 sequences split across TCP/HTTP chunks are decoded intact.
fn drain_utf8_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
        let raw_line: Vec<u8> = buf.drain(..=pos).collect();
        let trimmed = String::from_utf8_lossy(&raw_line).trim().to_string();
        if !trimmed.is_empty() {
            lines.push(trimmed);
        }
    }
    lines
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub thread_id: String,
    pub content: String,
    pub model_id: String,
    pub engine: String,
    pub base_url: Option<String>,
    pub persona_id: Option<String>,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub context_length: Option<u32>,
    #[serde(default)]
    pub thinking_enabled: Option<bool>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub top_p: Option<f64>,
}

fn build_ollama_chat_payload(req: &ChatRequest, messages: Vec<Value>) -> Value {
    let mut payload = json!({
        "model": req.model_id,
        "messages": messages,
        "stream": true,
    });

    if req.thinking_enabled == Some(false) {
        payload["think"] = json!(false);
    }

    let mut options = serde_json::Map::new();
    if req.model_id=="qwen3:4b" {options.insert("repeat_penalty".into(),json!(1.12));options.insert("repeat_last_n".into(),json!(192));}
    if let Some(ctx) = req.context_length {
        if ctx > 0 {
            options.insert("num_ctx".to_string(), json!(ctx));
        }
    }
    if let Some(temp) = req.temperature {
        options.insert("temperature".to_string(), json!(temp));
    }
    if let Some(top_p) = req.top_p {
        options.insert("top_p".to_string(), json!(top_p));
    }
    if !options.is_empty() {
        payload["options"] = Value::Object(options);
    }

    payload
}

fn build_openai_chat_payload(req: &ChatRequest, messages: Vec<Value>) -> Value {
    let mut payload = json!({
        "model": req.model_id,
        "messages": messages,
        "stream": true,
        "stream_options": { "include_usage": true },
    });

    let is_cloud = is_cloud_openai_engine(&req.engine);
    let is_openai_reasoning = req.engine == "openai" && req.model_id.starts_with("o3");

    if !is_openai_reasoning {
        if let Some(temp) = req.temperature {
            payload["temperature"] = json!(temp);
        }
        if let Some(top_p) = req.top_p {
            payload["top_p"] = json!(top_p);
        }
    }
    if !is_cloud {
        if let Some(ctx) = req.context_length {
            if ctx > 0 {
                payload["n_ctx"] = json!(ctx);
            }
        }
        if req.thinking_enabled == Some(false) {
            payload["chat_template_kwargs"] = json!({ "enable_thinking": false });
        }
    }

    payload
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDeltaEvent {
    pub thread_id: String,
    pub thinking_delta: String,
    pub content_delta: String,
    pub tokens_per_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completion_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u32>,
    pub done: bool,
    pub error: Option<String>,
}

fn normalize_image_for_ollama(image: &str) -> Result<String, String> {
    let raw = if let Some((_, b64)) = image.split_once(";base64,") {
        b64.trim()
    } else {
        image.trim()
    };
    base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
    Ok(raw.to_string())
}

fn normalize_image_for_openai(image: &str) -> Result<String, String> {
    let trimmed = image.trim();
    if trimmed.starts_with("data:image/") {
        if let Some((_, b64)) = trimmed.split_once(";base64,") {
            base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        }
        return Ok(trimmed.to_string());
    }
    base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
    Ok(format!("data:image/png;base64,{trimmed}"))
}

fn build_system_prompt(
    persona_prompt: Option<&str>,
    memories: &[crate::db::MemoryRecord],
    doc_chunks: &[crate::db::DocChunkMatch],
) -> Option<String> {
    let mut sections = Vec::new();
    if let Some(prompt) = persona_prompt {
        let trimmed = prompt.trim();
        if !trimmed.is_empty() {
            sections.push(trimmed.to_string());
        }
    }

    let memories_block = crate::agent::format_memories_and_skills_prompt(memories, &[]);
    if !memories_block.is_empty() {
        sections.push(memories_block);
    }

    if !doc_chunks.is_empty() {
        let mut doc_block = String::from(
            "Relevant excerpts from documents attached to this thread (use when answering):\n",
        );
        let mut used = doc_block.chars().count();
        for chunk in doc_chunks {
            let entry = format!(
                "\n[Source: {} | chunk {}]\n{}\n",
                chunk.filename,
                chunk.chunk_index + 1,
                chunk.content.trim()
            );
            let entry_len = entry.chars().count();
            if used + entry_len > MAX_DOC_CONTEXT_CHARS {
                break;
            }
            doc_block.push_str(&entry);
            used += entry_len;
        }
        sections.push(doc_block);
    }

    if sections.is_empty() {
        None
    } else {
        Some(sections.join("\n\n"))
    }
}

fn resolve_openai_endpoint(engine: &str, base_url: Option<&str>, supervisor: &EngineSupervisor) -> Result<String, String> {
    let raw_base = match engine {
        "kilnEngine" => supervisor
            .active_base_url()
            .ok_or_else(|| {
                "Kiln Engine is not running. Select a model in the top bar to reload it."
                    .to_string()
            })?,
        "lmStudio" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_LM_STUDIO_URL.to_string()),
        "llamacpp" | "llamaCpp" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_LLAMA_CPP_URL.to_string()),
        "openai" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_OPENAI_URL.to_string()),
        "gemini" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_GEMINI_URL.to_string()),
        "openrouter" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_OPENROUTER_URL.to_string()),
        _ => base_url
            .map(str::to_string)
            .ok_or_else(|| format!("Missing base URL for engine '{engine}'"))?,
    };

    let trimmed = raw_base.trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed.to_string())
    } else if trimmed.ends_with("/v1") || trimmed.ends_with("/openai") {
        Ok(format!("{trimmed}/chat/completions"))
    } else {
        Ok(format!("{trimmed}/v1/chat/completions"))
    }
}

fn emit_delta(app: &AppHandle, event: &ChatDeltaEvent) {
    let _ = app.emit("chat-delta", event);
}

pub(crate) fn derive_thread_title(content: &str) -> String {
    let single_line = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut title: String = single_line.chars().take(48).collect();
    if single_line.chars().count() > 48 {
        title.push_str("...");
    }
    if title.is_empty() {
        "New Chat".to_string()
    } else {
        title
    }
}

#[tauri::command]
pub async fn send_chat_message(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    streams: State<'_, ChatStreamManager>,
    req: ChatRequest,
) -> Result<Option<MessageRecord>, String> {
    if req.content.trim().is_empty() && req.images.is_empty() {
        return Err("Message content cannot be empty.".to_string());
    }

    let local_id=req.engine=="ollama" && req.model_id=="qwen3:4b" && req.base_url.as_deref().unwrap_or(DEFAULT_OLLAMA_URL).trim_end_matches('/')=="http://127.0.0.1:11434";
    if local_id {crate::engine::ensure_local_ollama().await?;}
    let thread = db.get_thread(&req.thread_id)?;
    let prior_messages = db.list_messages(&req.thread_id)?;

    let effective_persona_id = req
        .persona_id
        .clone()
        .or_else(|| thread.as_ref().and_then(|t| t.persona_id.clone()));

    let persona_prompt = if let Some(pid) = effective_persona_id.as_deref() {
        db.get_persona(pid)?.map(|p| p.system_prompt)
    } else {
        None
    };

    let doc_chunks = db.search_doc_chunks(&req.thread_id, &req.content, 4)?;
    let memories = db.list_memories().unwrap_or_default();
    let mut system_prompt = build_system_prompt(persona_prompt.as_deref(), &memories, &doc_chunks);
    if local_id {
        system_prompt=Some(format!("Kamu Kiln, asisten percakapan. Gunakan bahasa Indonesia yang alami kecuali diminta bahasa lain. Jawab langsung sesuai maksud pengguna, gunakan riwayat untuk memahami rujukan. Balas sapaan dengan singkat dan hangat. Jangan mengulang jawaban, mengarang tindakan, atau memberi panduan penggunaan kecuali diminta. Bila maksud belum jelas, tanyakan satu hal.\n{}",system_prompt.unwrap_or_default()));
    }

    let attachments_json = if req.images.is_empty() {
        None
    } else {
        Some(json!({ "images": req.images }).to_string())
    };

    db.insert_message(InsertMessageInput {
        thread_id: req.thread_id.clone(),
        role: "user".to_string(),
        content: req.content.clone(),
        thinking: None,
        attachments_json,
        tool_calls_json: None,
        tokens_per_sec: None,
    })?;

    if let Some(ref t) = thread {
        if t.title == "New Chat" && !req.content.trim().is_empty() {
            let _ = db.rename_thread(&req.thread_id, &derive_thread_title(&req.content));
        }
    }

    if let Some(comfy) = app.try_state::<ComfyUiSupervisor>() {
        comfy.free_vram_if_running().await;
    }

    if req.engine == "kilnEngine" {
        if let Err(err) = crate::engine::ensure_kiln_engine_running(
            &app,
            &db,
            &supervisor,
            Some(&req.model_id),
            req.context_length,
        )
        .await
        {
            emit_delta(
                &app,
                &ChatDeltaEvent {
                    thread_id: req.thread_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    tokens_per_sec: None,
                    prompt_tokens: None,
                    completion_tokens: None,
                    total_tokens: None,
                    done: true,
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    }

    let api_key = match resolve_api_key_for_engine(&db, &req.engine) {
        Ok(k) => k,
        Err(err) => {
            emit_delta(
                &app,
                &ChatDeltaEvent {
                    thread_id: req.thread_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    tokens_per_sec: None,
                    prompt_tokens: None,
                    completion_tokens: None,
                    total_tokens: None,
                    done: true,
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }
    };

    let (cancel_tx, cancel_rx) = streams.register(&req.thread_id);
    let stream_result = if req.engine == "ollama" {
        stream_ollama(
            &app,
            &req,
            system_prompt.as_deref(),
            &prior_messages,
            cancel_rx,
        )
        .await
    } else if req.engine == "anthropic" {
        let endpoint = resolve_anthropic_endpoint(req.base_url.as_deref());
        stream_anthropic(
            &app,
            &endpoint,
            api_key.as_deref().unwrap_or_default(),
            &req,
            system_prompt.as_deref(),
            &prior_messages,
            cancel_rx,
        )
        .await
    } else {
        let endpoint = resolve_openai_endpoint(&req.engine, req.base_url.as_deref(), &supervisor);
        match endpoint {
            Ok(url) => {
                stream_openai(
                    &app,
                    &url,
                    api_key.as_deref(),
                    &req,
                    system_prompt.as_deref(),
                    &prior_messages,
                    cancel_rx,
                )
                .await
            }
            Err(err) => Err(err),
        }
    };
    streams.clear(&req.thread_id, &cancel_tx);

    match stream_result {
        Ok(outcome) => {
            let has_thinking = !outcome.thinking.trim().is_empty();
            let has_content = !outcome.content.trim().is_empty();

            let saved = if outcome.cancelled && !has_thinking && !has_content {
                None
            } else {
                let thinking = if has_thinking {
                    Some(outcome.thinking)
                } else {
                    None
                };
                Some(db.insert_message(InsertMessageInput {
                    thread_id: req.thread_id.clone(),
                    role: "assistant".to_string(),
                    content: outcome.content,
                    thinking,
                    attachments_json: None,
                    tool_calls_json: None,
                    tokens_per_sec: outcome.tokens_per_sec,
                })?)
            };

            emit_delta(
                &app,
                &ChatDeltaEvent {
                    thread_id: req.thread_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    tokens_per_sec: outcome.tokens_per_sec,
                    prompt_tokens: Some(outcome.prompt_tokens),
                    completion_tokens: Some(outcome.completion_tokens),
                    total_tokens: Some(outcome.total_tokens),
                    done: true,
                    error: None,
                },
            );

            Ok(saved)
        }
        Err(err) => {
            emit_delta(
                &app,
                &ChatDeltaEvent {
                    thread_id: req.thread_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    tokens_per_sec: None,
                    prompt_tokens: None,
                    completion_tokens: None,
                    total_tokens: None,
                    done: true,
                    error: Some(err.clone()),
                },
            );
            Err(err)
        }
    }
}

struct StreamOutcome {
    thinking: String,
    content: String,
    tokens_per_sec: Option<f64>,
    prompt_tokens: u32,
    completion_tokens: u32,
    total_tokens: u32,
    cancelled: bool,
}

fn estimate_prompt_tokens(
    system_prompt: Option<&str>,
    prior_messages: &[MessageRecord],
    user_content: &str,
) -> u32 {
    let mut total = system_prompt.map(estimate_tokens_fallback).unwrap_or(0);
    for msg in prior_messages {
        total = total.saturating_add(estimate_tokens_fallback(&msg.content));
    }
    total.saturating_add(estimate_tokens_fallback(user_content))
}

async fn stream_ollama(
    app: &AppHandle,
    req: &ChatRequest,
    system_prompt: Option<&str>,
    prior_messages: &[MessageRecord],
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<StreamOutcome, String> {
    let base = req
        .base_url
        .as_deref()
        .unwrap_or(DEFAULT_OLLAMA_URL)
        .trim_end_matches('/');
    let endpoint = format!("{base}/api/chat");

    let mut messages: Vec<Value> = Vec::new();
    if let Some(sys) = system_prompt {
        messages.push(json!({ "role": "system", "content": sys }));
    }
    for msg in prior_messages {
        // A stopped reply can contain only a partial reasoning trace.
        if msg.role == "assistant" && msg.content.trim().is_empty() {
            continue;
        }
        messages.push(json!({ "role": msg.role, "content": msg.content }));
    }

    let mut user_msg = json!({
        "role": "user",
        "content": req.content,
    });
    if !req.images.is_empty() {
        let encoded: Result<Vec<String>, String> = req
            .images
            .iter()
            .map(|img| normalize_image_for_ollama(img))
            .collect();
        user_msg["images"] = json!(encoded?);
    }
    messages.push(user_msg);

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let fallback_prompt_tokens =
        estimate_prompt_tokens(system_prompt, prior_messages, &req.content);
    let dialogue=req.model_id=="qwen3:4b" && base==DEFAULT_OLLAMA_URL && req.thinking_enabled==Some(false);
    if dialogue {
        if let Some(msg)=messages.last_mut(){msg["content"]=json!(format!("{}\n/no_think",req.content));}
    }
    let mut draft=String::new();
    let payload = build_ollama_chat_payload(req, messages);
    let request = client.post(&endpoint).json(&payload);

    let response = tokio::select! {
        biased;
        _ = wait_cancelled(&mut cancel_rx) => {
            return Ok(StreamOutcome {
                thinking: String::new(),
                content: String::new(),
                tokens_per_sec: None,
                prompt_tokens: fallback_prompt_tokens,
                completion_tokens: 0,
                total_tokens: fallback_prompt_tokens,
                cancelled: true,
            });
        }
        res = request.send() => {
            res.map_err(|e| format!("Failed to reach Ollama at {endpoint}: {e}"))?
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Ollama returned HTTP {status}: {body}"));
    }

    let mut parser = ThinkStreamParser::new();
    let mut full_thinking = String::new();
    let mut full_content = String::new();
    let mut byte_buf: Vec<u8> = Vec::new();
    let mut token_count: usize = 0;
    let mut server_tps: Option<f64> = None;
    let mut reported_prompt_tokens: Option<u32> = None;
    let mut reported_completion_tokens: Option<u32> = None;
    let mut was_cancelled = false;
    let started = Instant::now();

    let mut byte_stream = response.bytes_stream();
    'stream: loop {
        let next_item = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => {
                was_cancelled = true;
                break 'stream;
            }
            item = byte_stream.next() => item,
        };
        let Some(chunk_res) = next_item else {
            break 'stream;
        };
        let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
        byte_buf.extend_from_slice(&chunk);

        for line in drain_utf8_lines(&mut byte_buf) {
            if let Ok(val) = serde_json::from_str::<Value>(&line) {
                if let Some(err) = val.get("error").and_then(Value::as_str) {
                    return Err(format!("Ollama error: {err}"));
                }

                let mut think_delta = String::new();
                let mut content_delta = String::new();

                if let Some(t) = val
                    .get("message")
                    .and_then(|m| m.get("thinking"))
                    .and_then(Value::as_str)
                {
                    if !t.is_empty() {
                        think_delta.push_str(t);
                    }
                }

                if let Some(c) = val
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_str)
                {
                    for tok in parser.push(c) {
                        match tok {
                            StreamToken::Thinking(s) => think_delta.push_str(&s),
                            StreamToken::Content(s) => content_delta.push_str(&s),
                        }
                    }
                }

                if let Some(prompt_eval) = val.get("prompt_eval_count").and_then(Value::as_u64) {
                    reported_prompt_tokens = Some(prompt_eval as u32);
                }
                if let Some(eval_c) = val.get("eval_count").and_then(Value::as_u64) {
                    reported_completion_tokens = Some(eval_c as u32);
                }

                if let (Some(eval_count), Some(eval_dur)) = (
                    val.get("eval_count").and_then(Value::as_f64),
                    val.get("eval_duration").and_then(Value::as_f64),
                ) {
                    if eval_dur > 0.0 {
                        server_tps = Some(eval_count / (eval_dur / 1_000_000_000.0));
                    }
                }

                if req.thinking_enabled == Some(false) {
                    think_delta.clear();
                }

                if dialogue {
                    draft.push_str(&content_delta);
                    if val["done"]!=true {continue}
                    think_delta.clear();
                    let answer=draft.rsplit("</think>").next().unwrap_or_default().trim();
                    let mut lines=Vec::new();
                    for line in answer.lines(){
                        let trimmed=line.trim();
                        if trimmed.len()>=35 && lines.iter().rev().take(6).any(|prev:&&str|prev.trim()==trimmed){continue}
                        lines.push(line);
                    }
                    content_delta=lines.join("\n");
                    if content_delta.is_empty(){return Err("Model tidak menghasilkan jawaban. Coba kirim ulang.".into())}
                }
                if !think_delta.is_empty() || !content_delta.is_empty() {
                    token_count += 1;
                    full_thinking.push_str(&think_delta);
                    full_content.push_str(&content_delta);
                    let elapsed = started.elapsed().as_secs_f64().max(0.05);
                    let tps = server_tps.or_else(|| Some(token_count as f64 / elapsed));
                    let prompt_t = reported_prompt_tokens.unwrap_or(fallback_prompt_tokens);
                    let comp_t = reported_completion_tokens.unwrap_or_else(|| {
                        estimate_tokens_fallback(&full_thinking)
                            .saturating_add(estimate_tokens_fallback(&full_content))
                    });
                    emit_delta(
                        app,
                        &ChatDeltaEvent {
                            thread_id: req.thread_id.clone(),
                            thinking_delta: think_delta,
                            content_delta,
                            tokens_per_sec: tps,
                            prompt_tokens: Some(prompt_t),
                            completion_tokens: Some(comp_t),
                            total_tokens: Some(prompt_t.saturating_add(comp_t)),
                            done: false,
                            error: None,
                        },
                    );
                }

                if val.get("done").and_then(Value::as_bool) == Some(true) {
                    break 'stream;
                }
            }
        }
    }

    flush_parser_into_stream(
        app,
        &req.thread_id,
        &mut parser,
        &mut full_thinking,
        &mut full_content,
    );

    let elapsed = started.elapsed().as_secs_f64().max(0.05);
    let final_tps = server_tps.or_else(|| {
        if token_count > 0 {
            Some(token_count as f64 / elapsed)
        } else {
            None
        }
    });

    let prompt_tokens = reported_prompt_tokens.unwrap_or(fallback_prompt_tokens);
    let completion_tokens = reported_completion_tokens.unwrap_or_else(|| {
        estimate_tokens_fallback(&full_thinking)
            .saturating_add(estimate_tokens_fallback(&full_content))
    });
    let total_tokens = prompt_tokens.saturating_add(completion_tokens);

    Ok(StreamOutcome {
        thinking: full_thinking,
        content: full_content,
        tokens_per_sec: final_tps,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cancelled: was_cancelled,
    })
}

async fn stream_openai(
    app: &AppHandle,
    endpoint: &str,
    api_key: Option<&str>,
    req: &ChatRequest,
    system_prompt: Option<&str>,
    prior_messages: &[MessageRecord],
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<StreamOutcome, String> {
    let mut messages: Vec<Value> = Vec::new();
    if let Some(sys) = system_prompt {
        messages.push(json!({ "role": "system", "content": sys }));
    }
    for msg in prior_messages {
        messages.push(json!({ "role": msg.role, "content": msg.content }));
    }

    if req.images.is_empty() {
        messages.push(json!({ "role": "user", "content": req.content }));
    } else {
        let mut parts: Vec<Value> = Vec::new();
        if !req.content.is_empty() {
            parts.push(json!({ "type": "text", "text": req.content }));
        }
        for img in &req.images {
            let url = normalize_image_for_openai(img)?;
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": url }
            }));
        }
        messages.push(json!({ "role": "user", "content": parts }));
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let fallback_prompt_tokens =
        estimate_prompt_tokens(system_prompt, prior_messages, &req.content);
    let payload = build_openai_chat_payload(req, messages);
    let mut request = client.post(endpoint).json(&payload);
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }
    if req.engine == "openrouter" {
        request = request
            .header("HTTP-Referer", "https://kiln.local")
            .header("X-Title", "Kiln Studio");
    }

    let response = tokio::select! {
        biased;
        _ = wait_cancelled(&mut cancel_rx) => {
            return Ok(StreamOutcome {
                thinking: String::new(),
                content: String::new(),
                tokens_per_sec: None,
                prompt_tokens: fallback_prompt_tokens,
                completion_tokens: 0,
                total_tokens: fallback_prompt_tokens,
                cancelled: true,
            });
        }
        res = request.send() => {
            res.map_err(|e| format!("Failed to reach model endpoint at {endpoint}: {e}"))?
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Model server returned HTTP {status}: {body}"));
    }

    let mut parser = ThinkStreamParser::new();
    let mut full_thinking = String::new();
    let mut full_content = String::new();
    let mut byte_buf: Vec<u8> = Vec::new();
    let mut token_count: usize = 0;
    let mut reported_prompt_tokens: Option<u32> = None;
    let mut reported_completion_tokens: Option<u32> = None;
    let mut reported_total_tokens: Option<u32> = None;
    let mut finish_reason: Option<String> = None;
    let mut was_cancelled = false;
    let started = Instant::now();

    let mut byte_stream = response.bytes_stream();
    'stream: loop {
        let next_item = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => {
                was_cancelled = true;
                break 'stream;
            }
            item = byte_stream.next() => item,
        };
        let Some(chunk_res) = next_item else {
            break 'stream;
        };
        let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
        byte_buf.extend_from_slice(&chunk);

        for line in drain_utf8_lines(&mut byte_buf) {
            if !line.starts_with("data:") {
                continue;
            }
            let payload = line.trim_start_matches("data:").trim();
            if payload == "[DONE]" {
                break 'stream;
            }

            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                if let Some(usage) = val.get("usage") {
                    if let Some(pt) = usage.get("prompt_tokens").and_then(Value::as_u64) {
                        reported_prompt_tokens = Some(pt as u32);
                    }
                    if let Some(ct) = usage.get("completion_tokens").and_then(Value::as_u64) {
                        reported_completion_tokens = Some(ct as u32);
                    }
                    if let Some(tt) = usage.get("total_tokens").and_then(Value::as_u64) {
                        reported_total_tokens = Some(tt as u32);
                    }
                }

                if let Some(fr) = val
                    .get("choices")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|choice| choice.get("finish_reason"))
                    .and_then(Value::as_str)
                {
                    if !fr.is_empty() {
                        finish_reason = Some(fr.to_string());
                    }
                }

                let Some(delta) = val
                    .get("choices")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|choice| choice.get("delta"))
                else {
                    continue;
                };

                let mut think_delta = String::new();
                let mut content_delta = String::new();

                if let Some(reasoning) = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(Value::as_str)
                {
                    if !reasoning.is_empty() {
                        think_delta.push_str(reasoning);
                    }
                }

                if let Some(content) = delta.get("content").and_then(Value::as_str) {
                    for tok in parser.push(content) {
                        match tok {
                            StreamToken::Thinking(s) => think_delta.push_str(&s),
                            StreamToken::Content(s) => content_delta.push_str(&s),
                        }
                    }
                }

                if req.thinking_enabled == Some(false) {
                    think_delta.clear();
                }

                if !think_delta.is_empty() || !content_delta.is_empty() {
                    token_count += 1;
                    full_thinking.push_str(&think_delta);
                    full_content.push_str(&content_delta);
                    let elapsed = started.elapsed().as_secs_f64().max(0.05);
                    let tps = Some(token_count as f64 / elapsed);
                    let prompt_t = reported_prompt_tokens.unwrap_or(fallback_prompt_tokens);
                    let comp_t = reported_completion_tokens.unwrap_or_else(|| {
                        estimate_tokens_fallback(&full_thinking)
                            .saturating_add(estimate_tokens_fallback(&full_content))
                    });
                    let total_t = reported_total_tokens.unwrap_or(prompt_t.saturating_add(comp_t));
                    emit_delta(
                        app,
                        &ChatDeltaEvent {
                            thread_id: req.thread_id.clone(),
                            thinking_delta: think_delta,
                            content_delta,
                            tokens_per_sec: tps,
                            prompt_tokens: Some(prompt_t),
                            completion_tokens: Some(comp_t),
                            total_tokens: Some(total_t),
                            done: false,
                            error: None,
                        },
                    );
                }
            }
        }
    }

    flush_parser_into_stream(
        app,
        &req.thread_id,
        &mut parser,
        &mut full_thinking,
        &mut full_content,
    );

    if !was_cancelled {
        let cutoff_note = match finish_reason.as_deref() {
            Some("length") => Some(
                "\n\n_[Response reached the token limit. Type \"lanjut\" to continue.]_",
            ),
            Some("content_filter") => Some(
                "\n\n_[Response stopped by provider safety filter. Switch to a local Uncensored/Abliterated model to bypass.]_",
            ),
            _ => None,
        };
        if let Some(note) = cutoff_note {
            full_content.push_str(note);
            emit_delta(
                app,
                &ChatDeltaEvent {
                    thread_id: req.thread_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: note.to_string(),
                    tokens_per_sec: None,
                    prompt_tokens: None,
                    completion_tokens: None,
                    total_tokens: None,
                    done: false,
                    error: None,
                },
            );
        }
    }

    let elapsed = started.elapsed().as_secs_f64().max(0.05);
    let final_tps = if token_count > 0 {
        Some(token_count as f64 / elapsed)
    } else {
        None
    };

    let prompt_tokens = reported_prompt_tokens.unwrap_or(fallback_prompt_tokens);
    let completion_tokens = reported_completion_tokens.unwrap_or_else(|| {
        estimate_tokens_fallback(&full_thinking)
            .saturating_add(estimate_tokens_fallback(&full_content))
    });
    let total_tokens = reported_total_tokens.unwrap_or(prompt_tokens.saturating_add(completion_tokens));

    Ok(StreamOutcome {
        thinking: full_thinking,
        content: full_content,
        tokens_per_sec: final_tps,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cancelled: was_cancelled,
    })
}

fn normalize_image_for_anthropic(image: &str) -> Result<(String, String), String> {
    let trimmed = image.trim();
    if let Some((prefix, b64)) = trimmed.split_once(";base64,") {
        let media_type = prefix
            .strip_prefix("data:")
            .filter(|m| !m.is_empty())
            .unwrap_or("image/png")
            .to_string();
        base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        return Ok((media_type, b64.trim().to_string()));
    }
    base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
    Ok(("image/png".to_string(), trimmed.to_string()))
}

async fn stream_anthropic(
    app: &AppHandle,
    endpoint: &str,
    api_key: &str,
    req: &ChatRequest,
    system_prompt: Option<&str>,
    prior_messages: &[MessageRecord],
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<StreamOutcome, String> {
    let mut messages: Vec<Value> = Vec::new();
    for msg in prior_messages {
        if msg.role == "user" || msg.role == "assistant" {
            messages.push(json!({ "role": msg.role, "content": msg.content }));
        }
    }

    if req.images.is_empty() {
        messages.push(json!({ "role": "user", "content": req.content }));
    } else {
        let mut parts: Vec<Value> = Vec::new();
        for img in &req.images {
            let (media_type, data) = normalize_image_for_anthropic(img)?;
            parts.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": media_type,
                    "data": data,
                }
            }));
        }
        if !req.content.is_empty() {
            parts.push(json!({ "type": "text", "text": req.content }));
        }
        messages.push(json!({ "role": "user", "content": parts }));
    }

    let mut payload = json!({
        "model": req.model_id,
        "max_tokens": 8192,
        "stream": true,
        "messages": messages,
    });
    if let Some(sys) = system_prompt {
        if !sys.trim().is_empty() {
            payload["system"] = json!(sys);
        }
    }
    if let Some(temp) = req.temperature {
        payload["temperature"] = json!(temp);
    }
    if let Some(top_p) = req.top_p {
        payload["top_p"] = json!(top_p);
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let fallback_prompt_tokens =
        estimate_prompt_tokens(system_prompt, prior_messages, &req.content);
    let request = client
        .post(endpoint)
        .header("x-api-key", api_key)
        .header("anthropic-version", ANTHROPIC_API_VERSION)
        .json(&payload);

    let response = tokio::select! {
        biased;
        _ = wait_cancelled(&mut cancel_rx) => {
            return Ok(StreamOutcome {
                thinking: String::new(),
                content: String::new(),
                tokens_per_sec: None,
                prompt_tokens: fallback_prompt_tokens,
                completion_tokens: 0,
                total_tokens: fallback_prompt_tokens,
                cancelled: true,
            });
        }
        res = request.send() => {
            res.map_err(|e| format!("Failed to reach Anthropic at {endpoint}: {e}"))?
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Anthropic returned HTTP {status}: {body}"));
    }

    let mut parser = ThinkStreamParser::new();
    let mut full_thinking = String::new();
    let mut full_content = String::new();
    let mut byte_buf: Vec<u8> = Vec::new();
    let mut token_count: usize = 0;
    let mut reported_input_tokens: Option<u32> = None;
    let mut reported_output_tokens: Option<u32> = None;
    let mut was_cancelled = false;
    let started = Instant::now();

    let mut byte_stream = response.bytes_stream();
    'stream: loop {
        let next_item = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => {
                was_cancelled = true;
                break 'stream;
            }
            item = byte_stream.next() => item,
        };
        let Some(chunk_res) = next_item else {
            break 'stream;
        };
        let chunk = chunk_res.map_err(|e| format!("Stream read error: {e}"))?;
        byte_buf.extend_from_slice(&chunk);

        for line in drain_utf8_lines(&mut byte_buf) {
            if !line.starts_with("data:") {
                continue;
            }
            let data = line.trim_start_matches("data:").trim();
            if data == "[DONE]" {
                break 'stream;
            }

            let parsed = parse_anthropic_sse_payload(data);
            if let Some(err) = parsed.error {
                return Err(format!("Anthropic error: {err}"));
            }
            if let Some(inp) = parsed.input_tokens {
                reported_input_tokens = Some(inp);
            }
            if let Some(outp) = parsed.output_tokens {
                reported_output_tokens = Some(outp);
            }

            let mut think_delta = parsed.thinking_delta;
            let mut content_delta = String::new();
            if !parsed.content_delta.is_empty() {
                for tok in parser.push(&parsed.content_delta) {
                    match tok {
                        StreamToken::Thinking(s) => think_delta.push_str(&s),
                        StreamToken::Content(s) => content_delta.push_str(&s),
                    }
                }
            }
            if req.thinking_enabled == Some(false) {
                think_delta.clear();
            }

            if !think_delta.is_empty() || !content_delta.is_empty() {
                token_count += 1;
                full_thinking.push_str(&think_delta);
                full_content.push_str(&content_delta);
                let elapsed = started.elapsed().as_secs_f64().max(0.05);
                let tps = Some(token_count as f64 / elapsed);
                let prompt_t = reported_input_tokens.unwrap_or(fallback_prompt_tokens);
                let comp_t = reported_output_tokens.unwrap_or_else(|| {
                    estimate_tokens_fallback(&full_thinking)
                        .saturating_add(estimate_tokens_fallback(&full_content))
                });
                emit_delta(
                    app,
                    &ChatDeltaEvent {
                        thread_id: req.thread_id.clone(),
                        thinking_delta: think_delta,
                        content_delta,
                        tokens_per_sec: tps,
                        prompt_tokens: Some(prompt_t),
                        completion_tokens: Some(comp_t),
                        total_tokens: Some(prompt_t.saturating_add(comp_t)),
                        done: false,
                        error: None,
                    },
                );
            }

            if parsed.done {
                break 'stream;
            }
        }
    }

    flush_parser_into_stream(
        app,
        &req.thread_id,
        &mut parser,
        &mut full_thinking,
        &mut full_content,
    );

    let elapsed = started.elapsed().as_secs_f64().max(0.05);
    let final_tps = if token_count > 0 {
        Some(token_count as f64 / elapsed)
    } else {
        None
    };

    let prompt_tokens = reported_input_tokens.unwrap_or(fallback_prompt_tokens);
    let completion_tokens = reported_output_tokens.unwrap_or_else(|| {
        estimate_tokens_fallback(&full_thinking)
            .saturating_add(estimate_tokens_fallback(&full_content))
    });
    let total_tokens = prompt_tokens.saturating_add(completion_tokens);

    Ok(StreamOutcome {
        thinking: full_thinking,
        content: full_content,
        tokens_per_sec: final_tps,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        cancelled: was_cancelled,
    })
}

fn flush_parser_into_stream(
    app: &AppHandle,
    thread_id: &str,
    parser: &mut ThinkStreamParser,
    full_thinking: &mut String,
    full_content: &mut String,
) {
    let mut think_delta = String::new();
    let mut content_delta = String::new();
    for tok in parser.flush() {
        match tok {
            StreamToken::Thinking(s) => think_delta.push_str(&s),
            StreamToken::Content(s) => content_delta.push_str(&s),
        }
    }
    if !think_delta.is_empty() || !content_delta.is_empty() {
        full_thinking.push_str(&think_delta);
        full_content.push_str(&content_delta);
        emit_delta(
            app,
            &ChatDeltaEvent {
                thread_id: thread_id.to_string(),
                thinking_delta: think_delta,
                content_delta,
                tokens_per_sec: None,
                prompt_tokens: None,
                completion_tokens: None,
                total_tokens: None,
                done: false,
                error: None,
            },
        );
    }
}

#[tauri::command]
pub fn stop_chat_stream(
    streams: State<'_, ChatStreamManager>,
    thread_id: String,
) -> Result<(), String> {
    streams.cancel(&thread_id);
    Ok(())
}

#[tauri::command]
pub fn attach_document_to_thread(
    db: State<'_, Database>,
    thread_id: String,
    path: String,
) -> Result<DocumentRecord, String> {
    let file_path = Path::new(&path);
    let text = extract_document_text(file_path)?;
    let chunks = chunk_text(&text, DOC_CHUNK_MAX_CHARS, DOC_CHUNK_OVERLAP);
    if chunks.is_empty() {
        return Err("Document contains no extractable text.".to_string());
    }
    let filename = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.txt")
        .to_string();
    let mime_type = infer_mime_type(file_path);
    db.index_document(&thread_id, &filename, mime_type, &chunks)
}

#[tauri::command]
pub fn list_thread_documents(
    db: State<'_, Database>,
    thread_id: String,
) -> Result<Vec<DocumentRecord>, String> {
    db.list_thread_documents(&thread_id)
}

#[tauri::command]
pub fn save_artifact_to_file(path: String, content: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("File path cannot be empty.".to_string());
    }
    let target = Path::new(trimmed);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent directory: {e}"))?;
        }
    }
    std::fs::write(target, content).map_err(|e| format!("Failed to save artifact: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_think_parser_split_across_chunks() {
        let mut parser = ThinkStreamParser::new();
        let mut tokens = Vec::new();
        for chunk in ["<thi", "nk>step 1", "</th", "ink>Final answer"] {
            tokens.extend(parser.push(chunk));
        }
        tokens.extend(parser.flush());

        let thinking: String = tokens
            .iter()
            .filter_map(|t| match t {
                StreamToken::Thinking(s) => Some(s.as_str()),
                StreamToken::Content(_) => None,
            })
            .collect();
        let content: String = tokens
            .iter()
            .filter_map(|t| match t {
                StreamToken::Content(s) => Some(s.as_str()),
                StreamToken::Thinking(_) => None,
            })
            .collect();

        assert_eq!(thinking, "step 1");
        assert_eq!(content, "Final answer");
        assert!(!thinking.contains("<think>") && !thinking.contains("</think>"));
        assert!(!content.contains("<think>") && !content.contains("</think>"));
    }

    #[test]
    fn test_think_parser_preserves_false_tag_prefixes() {
        let mut parser = ThinkStreamParser::new();
        let mut tokens = Vec::new();
        for chunk in ["if a <", "b && c <t", "rue"] {
            tokens.extend(parser.push(chunk));
        }
        tokens.extend(parser.flush());

        let content: String = tokens
            .iter()
            .filter_map(|t| match t {
                StreamToken::Content(s) => Some(s.as_str()),
                StreamToken::Thinking(_) => None,
            })
            .collect();
        assert_eq!(content, "if a <b && c <true");
    }

    #[test]
    fn test_chunk_text_overlap() {
        let sentence = "Rust ownership ensures memory safety without garbage collection. ";
        let text = format!("{}{}", sentence.repeat(20), "Unicode check: café 日本語.");
        assert!(text.chars().count() >= 1200);

        let chunks = chunk_text(&text, 500, 100);
        assert!(
            chunks.len() >= 3,
            "expected at least 3 chunks, got {}",
            chunks.len()
        );
        for chunk in &chunks {
            assert!(chunk.chars().count() <= 500);
            assert!(!chunk.is_empty());
        }
        let chunk0_words: Vec<&str> = chunks[0].split_whitespace().collect();
        let tail_word = chunk0_words.last().copied().unwrap_or("");
        assert!(
            chunks[1].contains(tail_word),
            "expected chunk 1 to overlap with tail word '{tail_word}'"
        );
        assert!(chunks.last().unwrap().contains("café"));
        assert!(chunks.last().unwrap().contains("日本語"));
    }

    #[test]
    fn test_extract_document_text_reads_utf8_file() {
        let dir = std::env::temp_dir().join(format!("kiln-chat-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let file = dir.join("notes.md");
        std::fs::write(&file, "# Spec\nLocal BM25 retrieval works offline.").expect("write file");

        let extracted = extract_document_text(&file).expect("extract text");
        assert!(extracted.contains("Local BM25 retrieval works offline."));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_drain_utf8_lines_across_split_chunks() {
        // Split a 3-byte UTF-8 character ('日' = E6 97 A5) across two chunks.
        let full = "data: {\"text\":\"日本語\"}\n".as_bytes();
        let split_at = full.iter().position(|&b| b == 0x97).expect("mid-char byte");

        let mut buf = Vec::new();
        buf.extend_from_slice(&full[..split_at]);
        assert!(drain_utf8_lines(&mut buf).is_empty());

        buf.extend_from_slice(&full[split_at..]);
        let lines = drain_utf8_lines(&mut buf);
        assert_eq!(lines, vec!["data: {\"text\":\"日本語\"}"]);
        assert!(buf.is_empty());
    }

    #[test]
    fn test_build_ollama_and_openai_chat_payload_options() {
        let req = ChatRequest {
            thread_id: "t-1".to_string(),
            content: "Hello".to_string(),
            model_id: "qwen3:8b".to_string(),
            engine: "ollama".to_string(),
            base_url: None,
            persona_id: None,
            images: vec![],
            context_length: Some(131072),
            thinking_enabled: Some(false),
            temperature: Some(0.35),
            top_p: Some(0.85),
        };

        let ollama = build_ollama_chat_payload(&req, vec![json!({ "role": "user", "content": "Hello" })]);
        assert_eq!(ollama["think"], json!(false));
        assert_eq!(ollama["options"]["num_ctx"], json!(131072));
        assert_eq!(ollama["options"]["temperature"], json!(0.35));
        assert_eq!(ollama["options"]["top_p"], json!(0.85));

        let openai = build_openai_chat_payload(&req, vec![json!({ "role": "user", "content": "Hello" })]);
        assert_eq!(openai["n_ctx"], json!(131072));
        assert_eq!(openai["temperature"], json!(0.35));
        assert_eq!(openai["top_p"], json!(0.85));
        assert_eq!(openai["chat_template_kwargs"]["enable_thinking"], json!(false));
        assert_eq!(openai["stream_options"]["include_usage"], json!(true));
    }

    #[test]
    fn test_list_api_models_only_returns_configured_providers() {
        let db = Database::open_in_memory().expect("open in-memory db");
        assert!(list_api_models_from_db(&db).unwrap().is_empty());

        db.set_setting("api_key_openai", "sk-test-openai").unwrap();
        db.set_setting("api_key_anthropic", "   ").unwrap();
        let openai_only = list_api_models_from_db(&db).unwrap();
        assert_eq!(openai_only.len(), 3);
        assert!(openai_only.iter().all(|m| m.provider == "openai"));
        assert!(openai_only.iter().any(|m| m.id == "gpt-4o"));
        assert!(openai_only.iter().any(|m| m.id == "o3-mini"));

        db.set_setting("api_key_anthropic", "sk-ant-test").unwrap();
        db.set_setting("api_key_gemini", "AIza-test").unwrap();
        db.set_setting("api_key_openrouter", "sk-or-test").unwrap();
        let all_models = list_api_models_from_db(&db).unwrap();
        assert_eq!(all_models.len(), 11);
        assert!(all_models
            .iter()
            .any(|m| m.provider == "anthropic" && m.id == "claude-sonnet-4-20250514"));
        assert!(all_models
            .iter()
            .any(|m| m.provider == "gemini" && m.id == "gemini-2.5-pro"));
        assert!(all_models
            .iter()
            .any(|m| m.provider == "openrouter" && m.id == "deepseek/deepseek-r1"));
    }

    #[test]
    fn test_estimate_tokens_fallback_and_anthropic_sse_parsing() {
        assert_eq!(estimate_tokens_fallback(""), 0);
        assert_eq!(estimate_tokens_fallback("a"), 1);
        assert_eq!(estimate_tokens_fallback("abcd"), 1);
        assert_eq!(estimate_tokens_fallback("abcde"), 2);
        assert_eq!(estimate_tokens_fallback("12345678"), 2);

        let start = parse_anthropic_sse_payload(
            r#"{"type":"message_start","message":{"usage":{"input_tokens":142,"output_tokens":1}}}"#,
        );
        assert_eq!(start.input_tokens, Some(142));
        assert_eq!(start.output_tokens, Some(1));
        assert!(!start.done);

        let think = parse_anthropic_sse_payload(
            r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Step 1"}}"#,
        );
        assert_eq!(think.thinking_delta, "Step 1");
        assert!(think.content_delta.is_empty());

        let text = parse_anthropic_sse_payload(
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello world"}}"#,
        );
        assert_eq!(text.content_delta, "Hello world");
        assert!(text.thinking_delta.is_empty());

        let usage_delta = parse_anthropic_sse_payload(
            r#"{"type":"message_delta","usage":{"output_tokens":58}}"#,
        );
        assert_eq!(usage_delta.output_tokens, Some(58));

        let stop = parse_anthropic_sse_payload(r#"{"type":"message_stop"}"#);
        assert!(stop.done);

        let err = parse_anthropic_sse_payload(
            r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
        );
        assert_eq!(err.error.as_deref(), Some("Overloaded"));
    }
}
