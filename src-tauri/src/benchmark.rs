use crate::chat::{StreamToken, ThinkStreamParser};
use crate::db::{BenchmarkRunRecord, Database, InsertBenchmarkRunInput};
use crate::engine::{self, EngineSupervisor};
use crate::hardware;
use crate::media::ComfyUiSupervisor;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_LM_STUDIO_URL: &str = "http://127.0.0.1:1234/v1";
const DEFAULT_LLAMA_CPP_URL: &str = "http://127.0.0.1:8080/v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareModelTarget {
    pub model_id: String,
    pub engine_kind: String,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComparePromptRequest {
    pub run_id: String,
    pub prompt: String,
    pub system_prompt: Option<String>,
    pub slot_a: CompareModelTarget,
    pub slot_b: CompareModelTarget,
    pub sequential_vram_safe: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareDeltaEvent {
    pub run_id: String,
    pub slot: String,
    pub thinking_delta: String,
    pub content_delta: String,
    pub ttft_ms: Option<f64>,
    pub tokens_per_sec: Option<f64>,
    pub total_tokens: u64,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkPromptRequest {
    pub model_id: String,
    pub engine_kind: String,
    pub base_url: Option<String>,
    pub prompt_name: String,
    pub prompt: String,
}

#[derive(Default)]
pub struct CompareCancelManager {
    active: Mutex<HashMap<String, Arc<watch::Sender<bool>>>>,
}

impl CompareCancelManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, run_id: &str) -> (Arc<watch::Sender<bool>>, watch::Receiver<bool>) {
        let (tx, rx) = watch::channel(false);
        let tx = Arc::new(tx);
        if let Ok(mut guard) = self.active.lock() {
            if let Some(prev) = guard.insert(run_id.to_string(), Arc::clone(&tx)) {
                let _ = prev.send(true);
            }
        }
        (tx, rx)
    }

    pub fn cancel(&self, run_id: &str) -> bool {
        if let Ok(guard) = self.active.lock() {
            if let Some(tx) = guard.get(run_id) {
                let _ = tx.send(true);
                return true;
            }
        }
        false
    }

    pub fn clear(&self, run_id: &str, tx: &Arc<watch::Sender<bool>>) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(existing) = guard.get(run_id) {
                if Arc::ptr_eq(existing, tx) {
                    guard.remove(run_id);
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

/// Computes `(ttft_ms, tokens_per_sec)` from monotonic millisecond timestamps.
pub fn compute_benchmark_metrics(
    started_ms: u64,
    first_token_ms: u64,
    finished_ms: u64,
    token_count: u64,
) -> (f64, f64) {
    let ttft_ms = first_token_ms.saturating_sub(started_ms) as f64;
    if token_count == 0 {
        return (ttft_ms, 0.0);
    }
    let gen_ms = if finished_ms > first_token_ms {
        finished_ms - first_token_ms
    } else {
        finished_ms.saturating_sub(started_ms)
    };
    let elapsed_sec = (gen_ms.max(1) as f64) / 1000.0;
    let tokens_per_sec = token_count as f64 / elapsed_sec;
    (ttft_ms, tokens_per_sec)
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

fn resolve_openai_endpoint(
    engine_kind: &str,
    base_url: Option<&str>,
    supervisor: &EngineSupervisor,
) -> Result<String, String> {
    let raw_base = match engine_kind {
        "kilnEngine" => base_url
            .map(str::to_string)
            .or_else(|| supervisor.active_base_url())
            .ok_or_else(|| "Kiln Engine is not running. Load a model first.".to_string())?,
        "lmStudio" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_LM_STUDIO_URL.to_string()),
        "llamacpp" | "llamaCpp" => base_url
            .map(str::to_string)
            .unwrap_or_else(|| DEFAULT_LLAMA_CPP_URL.to_string()),
        _ => base_url
            .map(str::to_string)
            .ok_or_else(|| format!("Missing base URL for engine '{engine_kind}'"))?,
    };

    let trimmed = raw_base.trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed.to_string())
    } else if trimmed.ends_with("/v1") {
        Ok(format!("{trimmed}/chat/completions"))
    } else {
        Ok(format!("{trimmed}/v1/chat/completions"))
    }
}

async fn ensure_target_ready(
    app: &AppHandle,
    supervisor: &EngineSupervisor,
    target: &CompareModelTarget,
) -> Result<Option<String>, String> {
    if target.engine_kind != "kilnEngine" {
        return Ok(target.base_url.clone());
    }

    if supervisor.loaded_model_id().as_deref() == Some(target.model_id.as_str()) {
        if let Some(url) = supervisor.active_base_url() {
            return Ok(Some(url));
        }
    }

    let loaded = engine::load_local_gguf(
        app.clone(),
        app.state::<Database>(),
        app.state::<EngineSupervisor>(),
        target.model_id.clone(),
    )
    .await?;
    Ok(Some(loaded.base_url))
}

async fn evict_other_engine_vram(
    supervisor: &EngineSupervisor,
    target: &CompareModelTarget,
) {
    if target.engine_kind == "kilnEngine" {
        engine::unload_ollama_models(DEFAULT_OLLAMA_URL).await;
    } else {
        supervisor.stop_server();
    }
}

async fn release_vram_between_slots(
    supervisor: &EngineSupervisor,
    prev: &CompareModelTarget,
    next: &CompareModelTarget,
) {
    if prev.engine_kind == next.engine_kind && prev.model_id == next.model_id {
        return;
    }
    if prev.engine_kind == "kilnEngine" {
        supervisor.stop_server();
    } else if prev.engine_kind == "ollama" {
        let base = prev.base_url.as_deref().unwrap_or(DEFAULT_OLLAMA_URL);
        engine::unload_ollama_models(base).await;
    }
}

struct StreamRunMetrics {
    ttft_ms: f64,
    tokens_per_sec: f64,
    total_tokens: u64,
    peak_vram_mb: Option<i64>,
}

async fn probe_vram_used_mb() -> Option<i64> {
    let hw = tauri::async_runtime::spawn_blocking(hardware::probe_hardware)
        .await
        .ok()?;
    hw.vram_used_mb.map(|v| v as i64)
}

fn emit_compare_delta(app: &AppHandle, event: &CompareDeltaEvent) {
    let _ = app.emit("compare-delta", event);
}

async fn stream_single_target(
    app: &AppHandle,
    supervisor: &EngineSupervisor,
    target: &CompareModelTarget,
    prompt: &str,
    system_prompt: Option<&str>,
    compare_ctx: Option<(&str, &str)>,
    sample_vram: bool,
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<StreamRunMetrics, String> {
    let resolved_base_url = ensure_target_ready(app, supervisor, target).await?;

    let mut peak_vram: Option<i64> = if sample_vram {
        probe_vram_used_mb().await
    } else {
        None
    };

    let mut messages: Vec<Value> = Vec::new();
    if let Some(sys) = system_prompt {
        let trimmed = sys.trim();
        if !trimmed.is_empty() {
            messages.push(json!({ "role": "system", "content": trimmed }));
        }
    }
    messages.push(json!({ "role": "user", "content": prompt }));

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let is_ollama = target.engine_kind == "ollama";
    let (endpoint, body) = if is_ollama {
        let base = resolved_base_url
            .as_deref()
            .unwrap_or(DEFAULT_OLLAMA_URL)
            .trim_end_matches('/');
        (
            format!("{base}/api/chat"),
            json!({
                "model": target.model_id,
                "messages": messages,
                "stream": true,
            }),
        )
    } else {
        let url = resolve_openai_endpoint(
            &target.engine_kind,
            resolved_base_url.as_deref(),
            supervisor,
        )?;
        (
            url,
            json!({
                "model": target.model_id,
                "messages": messages,
                "stream": true,
            }),
        )
    };

    let started = Instant::now();
    let request = client.post(&endpoint).json(&body);

    let response = tokio::select! {
        biased;
        _ = wait_cancelled(&mut cancel_rx) => {
            return Ok(StreamRunMetrics {
                ttft_ms: 0.0,
                tokens_per_sec: 0.0,
                total_tokens: 0,
                peak_vram_mb: peak_vram,
            });
        }
        res = request.send() => {
            res.map_err(|e| format!("Failed to reach local engine at {endpoint}: {e}"))?
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        return Err(format!("Local engine returned HTTP {status}: {text}"));
    }

    let mut parser = ThinkStreamParser::new();
    let mut byte_buf: Vec<u8> = Vec::new();
    let mut first_token_ms: Option<u64> = None;
    let mut token_count: u64 = 0;
    let mut server_eval_count: Option<u64> = None;
    let mut sampled_mid_vram = false;

    let mut byte_stream = response.bytes_stream();
    'stream: loop {
        let next_item = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => {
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
            let mut think_delta = String::new();
            let mut content_delta = String::new();
            let mut is_done_line = false;

            if is_ollama {
                let Ok(val) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(err) = val.get("error").and_then(Value::as_str) {
                    return Err(format!("Ollama error: {err}"));
                }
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
                if let Some(ec) = val.get("eval_count").and_then(Value::as_u64) {
                    server_eval_count = Some(ec);
                }
                if val.get("done").and_then(Value::as_bool) == Some(true) {
                    is_done_line = true;
                }
            } else {
                if !line.starts_with("data:") {
                    continue;
                }
                let payload = line.trim_start_matches("data:").trim();
                if payload == "[DONE]" {
                    is_done_line = true;
                } else if let Ok(val) = serde_json::from_str::<Value>(payload) {
                    if let Some(delta) = val
                        .get("choices")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(|choice| choice.get("delta"))
                    {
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
                    }
                }
            }

            if !think_delta.is_empty() || !content_delta.is_empty() {
                let now_ms = started.elapsed().as_millis() as u64;
                if first_token_ms.is_none() {
                    first_token_ms = Some(now_ms);
                }
                token_count += 1;

                if sample_vram && !sampled_mid_vram && token_count >= 4 {
                    sampled_mid_vram = true;
                    if let Some(v) = probe_vram_used_mb().await {
                        peak_vram = Some(peak_vram.map_or(v, |prev| prev.max(v)));
                    }
                }

                if let Some((run_id, slot)) = compare_ctx {
                    let (ttft_ms, tps) = compute_benchmark_metrics(
                        0,
                        first_token_ms.unwrap_or(now_ms),
                        now_ms,
                        token_count,
                    );
                    emit_compare_delta(
                        app,
                        &CompareDeltaEvent {
                            run_id: run_id.to_string(),
                            slot: slot.to_string(),
                            thinking_delta: think_delta,
                            content_delta,
                            ttft_ms: Some(ttft_ms),
                            tokens_per_sec: Some(tps),
                            total_tokens: token_count,
                            done: false,
                            error: None,
                        },
                    );
                }
            }

            if is_done_line {
                break 'stream;
            }
        }
    }

    let mut flushed_think = String::new();
    let mut flushed_content = String::new();
    for tok in parser.flush() {
        match tok {
            StreamToken::Thinking(s) => flushed_think.push_str(&s),
            StreamToken::Content(s) => flushed_content.push_str(&s),
        }
    }
    if !flushed_think.is_empty() || !flushed_content.is_empty() {
        let now_ms = started.elapsed().as_millis() as u64;
        if first_token_ms.is_none() {
            first_token_ms = Some(now_ms);
        }
        token_count += 1;
        if let Some((run_id, slot)) = compare_ctx {
            let (ttft_ms, tps) = compute_benchmark_metrics(
                0,
                first_token_ms.unwrap_or(now_ms),
                now_ms,
                token_count,
            );
            emit_compare_delta(
                app,
                &CompareDeltaEvent {
                    run_id: run_id.to_string(),
                    slot: slot.to_string(),
                    thinking_delta: flushed_think,
                    content_delta: flushed_content,
                    ttft_ms: Some(ttft_ms),
                    tokens_per_sec: Some(tps),
                    total_tokens: token_count,
                    done: false,
                    error: None,
                },
            );
        }
    }

    if sample_vram {
        if let Some(v) = probe_vram_used_mb().await {
            peak_vram = Some(peak_vram.map_or(v, |prev| prev.max(v)));
        }
    }

    let finished_ms = started.elapsed().as_millis() as u64;
    let final_tokens = server_eval_count.unwrap_or(token_count).max(token_count);
    let (ttft_ms, tokens_per_sec) = compute_benchmark_metrics(
        0,
        first_token_ms.unwrap_or(finished_ms),
        finished_ms,
        final_tokens,
    );

    Ok(StreamRunMetrics {
        ttft_ms,
        tokens_per_sec,
        total_tokens: final_tokens,
        peak_vram_mb: peak_vram,
    })
}

async fn run_compare_slot(
    app: &AppHandle,
    supervisor: &EngineSupervisor,
    run_id: &str,
    slot: &str,
    target: &CompareModelTarget,
    prompt: &str,
    system_prompt: Option<&str>,
    cancel_rx: watch::Receiver<bool>,
) {
    match stream_single_target(
        app,
        supervisor,
        target,
        prompt,
        system_prompt,
        Some((run_id, slot)),
        false,
        cancel_rx,
    )
    .await
    {
        Ok(metrics) => {
            emit_compare_delta(
                app,
                &CompareDeltaEvent {
                    run_id: run_id.to_string(),
                    slot: slot.to_string(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    ttft_ms: Some(metrics.ttft_ms),
                    tokens_per_sec: Some(metrics.tokens_per_sec),
                    total_tokens: metrics.total_tokens,
                    done: true,
                    error: None,
                },
            );
        }
        Err(err) => {
            emit_compare_delta(
                app,
                &CompareDeltaEvent {
                    run_id: run_id.to_string(),
                    slot: slot.to_string(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    ttft_ms: None,
                    tokens_per_sec: None,
                    total_tokens: 0,
                    done: true,
                    error: Some(err),
                },
            );
        }
    }
}

#[tauri::command]
pub async fn run_compare_prompt(
    app: AppHandle,
    supervisor: State<'_, EngineSupervisor>,
    cancel_manager: State<'_, CompareCancelManager>,
    req: ComparePromptRequest,
) -> Result<(), String> {
    if req.prompt.trim().is_empty() {
        return Err("Prompt cannot be empty.".to_string());
    }

    if let Some(comfy) = app.try_state::<ComfyUiSupervisor>() {
        comfy.free_vram_if_running().await;
    }

    let (cancel_tx, cancel_rx) = cancel_manager.register(&req.run_id);

    if req.sequential_vram_safe {
        evict_other_engine_vram(&supervisor, &req.slot_a).await;
        run_compare_slot(
            &app,
            &supervisor,
            &req.run_id,
            "a",
            &req.slot_a,
            &req.prompt,
            req.system_prompt.as_deref(),
            cancel_rx.clone(),
        )
        .await;

        if !*cancel_rx.borrow() {
            release_vram_between_slots(&supervisor, &req.slot_a, &req.slot_b).await;
            run_compare_slot(
                &app,
                &supervisor,
                &req.run_id,
                "b",
                &req.slot_b,
                &req.prompt,
                req.system_prompt.as_deref(),
                cancel_rx.clone(),
            )
            .await;
        } else {
            emit_compare_delta(
                &app,
                &CompareDeltaEvent {
                    run_id: req.run_id.clone(),
                    slot: "b".to_string(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    ttft_ms: None,
                    tokens_per_sec: None,
                    total_tokens: 0,
                    done: true,
                    error: None,
                },
            );
        }
    } else {
        let fut_a = run_compare_slot(
            &app,
            &supervisor,
            &req.run_id,
            "a",
            &req.slot_a,
            &req.prompt,
            req.system_prompt.as_deref(),
            cancel_rx.clone(),
        );
        let fut_b = run_compare_slot(
            &app,
            &supervisor,
            &req.run_id,
            "b",
            &req.slot_b,
            &req.prompt,
            req.system_prompt.as_deref(),
            cancel_rx.clone(),
        );
        tokio::join!(fut_a, fut_b);
    }

    cancel_manager.clear(&req.run_id, &cancel_tx);
    Ok(())
}

#[tauri::command]
pub fn cancel_compare_prompt(
    cancel_manager: State<'_, CompareCancelManager>,
    run_id: String,
) -> Result<(), String> {
    cancel_manager.cancel(&run_id);
    Ok(())
}

#[tauri::command]
pub async fn run_model_benchmark(
    app: AppHandle,
    db: State<'_, Database>,
    supervisor: State<'_, EngineSupervisor>,
    req: BenchmarkPromptRequest,
) -> Result<BenchmarkRunRecord, String> {
    if req.model_id.trim().is_empty() {
        return Err("Select a model before running a benchmark.".to_string());
    }
    if req.prompt.trim().is_empty() {
        return Err("Benchmark prompt cannot be empty.".to_string());
    }

    if let Some(comfy) = app.try_state::<ComfyUiSupervisor>() {
        comfy.free_vram_if_running().await;
    }

    let target = CompareModelTarget {
        model_id: req.model_id.clone(),
        engine_kind: req.engine_kind.clone(),
        base_url: req.base_url.clone(),
    };

    evict_other_engine_vram(&supervisor, &target).await;

    let (_tx, rx) = watch::channel(false);
    let metrics = stream_single_target(
        &app,
        &supervisor,
        &target,
        &req.prompt,
        None,
        None,
        true,
        rx,
    )
    .await?;

    db.insert_benchmark_run(InsertBenchmarkRunInput {
        model_id: req.model_id,
        engine: req.engine_kind,
        prompt_name: req.prompt_name,
        ttft_ms: metrics.ttft_ms,
        tokens_per_sec: metrics.tokens_per_sec,
        total_tokens: metrics.total_tokens as i64,
        peak_vram_mb: metrics.peak_vram_mb,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_benchmark_metrics() {
        let (ttft_ms, tps) = compute_benchmark_metrics(1000, 1250, 3250, 100);
        assert!((ttft_ms - 250.0).abs() < 1e-6);
        assert!((tps - 50.0).abs() < 1e-6);

        // Zero tokens yields 0 tok/s without NaN/Inf.
        let (ttft_zero, tps_zero) = compute_benchmark_metrics(500, 700, 900, 0);
        assert!((ttft_zero - 200.0).abs() < 1e-6);
        assert_eq!(tps_zero, 0.0);

        // Guard against inverted or equal timestamps.
        let (ttft_clamped, tps_safe) = compute_benchmark_metrics(1000, 900, 1000, 10);
        assert_eq!(ttft_clamped, 0.0);
        assert!(tps_safe.is_finite() && tps_safe > 0.0);
    }
}
