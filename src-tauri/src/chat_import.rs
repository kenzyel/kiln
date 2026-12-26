use crate::db::{Database, ImportedMessageInput, ImportedThreadInput};
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatImportSummary {
    pub source: String,
    pub threads_imported: usize,
    pub messages_imported: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImportFormat {
    ChatGpt,
    Claude,
    Gemini,
}

impl ImportFormat {
    fn label(self) -> &'static str {
        match self {
            ImportFormat::ChatGpt => "ChatGPT",
            ImportFormat::Claude => "Claude",
            ImportFormat::Gemini => "Gemini",
        }
    }
}

fn sanitize_title(raw: Option<&str>) -> String {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => t.to_string(),
        None => "Imported chat".to_string(),
    }
}

/// Normalizes Unix seconds/milliseconds or RFC3339 timestamps to Unix milliseconds.
fn parse_timestamp_ms(val: Option<&Value>) -> Option<i64> {
    let v = val?;
    if let Some(n) = v.as_i64() {
        return Some(if n.abs() < 1_000_000_000_000 {
            n * 1000
        } else {
            n
        });
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f > 0.0 {
            return Some(if f < 1_000_000_000_000.0 {
                (f * 1000.0) as i64
            } else {
                f as i64
            });
        }
    }
    if let Some(s) = v.as_str() {
        if let Ok(dt) = DateTime::parse_from_rfc3339(s.trim()) {
            return Some(dt.timestamp_millis());
        }
    }
    None
}

fn normalize_role(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "user" | "human" => Some("user"),
        "assistant" | "model" | "gemini" => Some("assistant"),
        "system" => Some("system"),
        _ => None,
    }
}

fn extract_parts_text(parts: &Value) -> String {
    match parts {
        Value::String(s) => s.trim().to_string(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                if let Some(s) = item.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                } else if let Some(obj) = item.as_object() {
                    if let Some(text) = obj.get("text").and_then(Value::as_str) {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            return Some(trimmed.to_string());
                        }
                    }
                }
                None
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(obj) => obj
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string(),
        _ => String::new(),
    }
}

fn looks_like_chatgpt_conv(val: &Value) -> bool {
    val.as_object()
        .and_then(|o| o.get("mapping"))
        .and_then(Value::as_object)
        .is_some()
}

fn looks_like_claude_conv(val: &Value) -> bool {
    val.as_object()
        .and_then(|o| o.get("chat_messages"))
        .and_then(Value::as_array)
        .is_some()
}

fn looks_like_gemini_thread(val: &Value) -> bool {
    val.as_object()
        .map(|o| {
            o.get("messages").and_then(Value::as_array).is_some()
                || o.get("turns").and_then(Value::as_array).is_some()
                || o.get("contents").and_then(Value::as_array).is_some()
        })
        .unwrap_or(false)
}

fn detect_format(root: &Value, source_hint: Option<&str>) -> Result<ImportFormat, String> {
    if let Some(hint) = source_hint.map(str::trim).filter(|s| !s.is_empty()) {
        match hint.to_ascii_lowercase().as_str() {
            "auto" => {}
            "chatgpt" | "openai" => return Ok(ImportFormat::ChatGpt),
            "claude" | "anthropic" => return Ok(ImportFormat::Claude),
            "gemini" | "google" => return Ok(ImportFormat::Gemini),
            other => {
                return Err(format!(
                    "Unsupported import source hint '{other}'. Use auto, chatgpt, claude, or gemini."
                ))
            }
        }
    }

    if let Some(arr) = root.as_array() {
        if arr.iter().any(looks_like_chatgpt_conv) {
            return Ok(ImportFormat::ChatGpt);
        }
        if arr.iter().any(looks_like_claude_conv) {
            return Ok(ImportFormat::Claude);
        }
        if arr.iter().any(looks_like_gemini_thread) {
            return Ok(ImportFormat::Gemini);
        }
    } else if let Some(obj) = root.as_object() {
        if looks_like_chatgpt_conv(root) {
            return Ok(ImportFormat::ChatGpt);
        }
        if looks_like_claude_conv(root) {
            return Ok(ImportFormat::Claude);
        }
        if obj.get("conversations").and_then(Value::as_array).is_some()
            || obj.get("threads").and_then(Value::as_array).is_some()
            || looks_like_gemini_thread(root)
        {
            return Ok(ImportFormat::Gemini);
        }
    }

    Err(
        "Unrecognized chat export format. Supported formats: ChatGPT, Claude, and Gemini JSON exports."
            .to_string(),
    )
}

fn parse_chatgpt_message(node: &Value) -> Option<ImportedMessageInput> {
    let message = node.get("message")?.as_object()?;
    let role_raw = message
        .get("author")
        .and_then(|a| a.get("role"))
        .and_then(Value::as_str)?;
    let role = normalize_role(role_raw)?;

    let content_val = message.get("content")?;
    let text = if let Some(parts) = content_val.get("parts") {
        extract_parts_text(parts)
    } else if let Some(t) = content_val.get("text").and_then(Value::as_str) {
        t.trim().to_string()
    } else if let Some(s) = content_val.as_str() {
        s.trim().to_string()
    } else {
        String::new()
    };

    if text.is_empty() {
        return None;
    }

    Some(ImportedMessageInput {
        role: role.to_string(),
        content: text,
        created_at: parse_timestamp_ms(message.get("create_time")),
    })
}

fn parse_chatgpt(root: &Value) -> Result<(Vec<ImportedThreadInput>, usize), String> {
    let items: Vec<&Value> = match root {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![root],
        _ => return Err("Expected a ChatGPT conversations array or object.".to_string()),
    };

    let mut threads = Vec::new();
    let mut skipped = 0usize;

    for conv in items {
        let Some(mapping) = conv.get("mapping").and_then(Value::as_object) else {
            skipped += 1;
            continue;
        };

        let title = sanitize_title(conv.get("title").and_then(Value::as_str));
        let created_at = parse_timestamp_ms(conv.get("create_time"));
        let updated_at = parse_timestamp_ms(conv.get("update_time")).or(created_at);

        let mut ordered_nodes: Vec<&Value> = Vec::new();
        if let Some(current_id) = conv.get("current_node").and_then(Value::as_str) {
            if mapping.contains_key(current_id) {
                // Walk parent pointers from current_node to root to preserve active branch order.
                let mut cursor = Some(current_id.to_string());
                let mut visited = HashSet::new();
                while let Some(node_id) = cursor {
                    if !visited.insert(node_id.clone()) {
                        break;
                    }
                    if let Some(node) = mapping.get(&node_id) {
                        ordered_nodes.push(node);
                        cursor = node
                            .get("parent")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                    } else {
                        break;
                    }
                }
                ordered_nodes.reverse();
            }
        }

        if ordered_nodes.is_empty() {
            let mut sortable: Vec<(i64, &str, &Value)> = mapping
                .iter()
                .map(|(id, node)| {
                    let ts = node
                        .get("message")
                        .and_then(|m| parse_timestamp_ms(m.get("create_time")))
                        .unwrap_or(i64::MAX);
                    (ts, id.as_str(), node)
                })
                .collect();
            sortable.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
            ordered_nodes = sortable.into_iter().map(|(_, _, n)| n).collect();
        }

        let messages: Vec<ImportedMessageInput> = ordered_nodes
            .into_iter()
            .filter_map(parse_chatgpt_message)
            .collect();

        if messages.is_empty() {
            skipped += 1;
            continue;
        }

        threads.push(ImportedThreadInput {
            title,
            created_at,
            updated_at,
            messages,
        });
    }

    Ok((threads, skipped))
}

fn parse_claude(root: &Value) -> Result<(Vec<ImportedThreadInput>, usize), String> {
    let items: Vec<&Value> = match root {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![root],
        _ => return Err("Expected a Claude conversations array or object.".to_string()),
    };

    let mut threads = Vec::new();
    let mut skipped = 0usize;

    for conv in items {
        let Some(raw_messages) = conv.get("chat_messages").and_then(Value::as_array) else {
            skipped += 1;
            continue;
        };

        let title = sanitize_title(
            conv.get("name")
                .and_then(Value::as_str)
                .or_else(|| conv.get("title").and_then(Value::as_str)),
        );
        let created_at = parse_timestamp_ms(conv.get("created_at"));
        let updated_at = parse_timestamp_ms(conv.get("updated_at")).or(created_at);

        let mut messages = Vec::new();
        for msg in raw_messages {
            let role_raw = msg
                .get("sender")
                .and_then(Value::as_str)
                .or_else(|| msg.get("role").and_then(Value::as_str));
            let Some(role) = role_raw.and_then(normalize_role) else {
                continue;
            };

            let direct_text = msg
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default()
                .to_string();
            let content = if !direct_text.is_empty() {
                direct_text
            } else if let Some(blocks) = msg.get("content") {
                extract_parts_text(blocks)
            } else {
                String::new()
            };

            if content.is_empty() {
                continue;
            }

            messages.push(ImportedMessageInput {
                role: role.to_string(),
                content,
                created_at: parse_timestamp_ms(msg.get("created_at")),
            });
        }

        if messages.is_empty() {
            skipped += 1;
            continue;
        }

        threads.push(ImportedThreadInput {
            title,
            created_at,
            updated_at,
            messages,
        });
    }

    Ok((threads, skipped))
}

fn parse_gemini(root: &Value) -> Result<(Vec<ImportedThreadInput>, usize), String> {
    let items: Vec<&Value> = match root {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(obj) => {
            if let Some(convs) = obj.get("conversations").and_then(Value::as_array) {
                convs.iter().collect()
            } else if let Some(threads) = obj.get("threads").and_then(Value::as_array) {
                threads.iter().collect()
            } else if looks_like_gemini_thread(root) {
                vec![root]
            } else {
                return Err("Expected Gemini conversations, threads, or messages array.".to_string());
            }
        }
        _ => return Err("Expected a Gemini JSON object or array.".to_string()),
    };

    let mut threads = Vec::new();
    let mut skipped = 0usize;

    for conv in items {
        let raw_messages = conv
            .get("messages")
            .and_then(Value::as_array)
            .or_else(|| conv.get("turns").and_then(Value::as_array))
            .or_else(|| conv.get("contents").and_then(Value::as_array));

        let Some(raw_messages) = raw_messages else {
            skipped += 1;
            continue;
        };

        let title = sanitize_title(
            conv.get("title")
                .and_then(Value::as_str)
                .or_else(|| conv.get("name").and_then(Value::as_str)),
        );
        let created_at = parse_timestamp_ms(
            conv.get("created_at")
                .or_else(|| conv.get("createdAt"))
                .or_else(|| conv.get("create_time")),
        );
        let updated_at = parse_timestamp_ms(
            conv.get("updated_at")
                .or_else(|| conv.get("updatedAt"))
                .or_else(|| conv.get("update_time")),
        )
        .or(created_at);

        let mut messages = Vec::new();
        for msg in raw_messages {
            let role_raw = msg
                .get("role")
                .and_then(Value::as_str)
                .or_else(|| msg.get("author").and_then(Value::as_str))
                .or_else(|| msg.get("sender").and_then(Value::as_str));
            let Some(role) = role_raw.and_then(normalize_role) else {
                continue;
            };

            let content = if let Some(text) = msg.get("text").and_then(Value::as_str) {
                text.trim().to_string()
            } else if let Some(parts) = msg.get("parts") {
                extract_parts_text(parts)
            } else if let Some(content_val) = msg.get("content") {
                extract_parts_text(content_val)
            } else {
                String::new()
            };

            if content.is_empty() {
                continue;
            }

            messages.push(ImportedMessageInput {
                role: role.to_string(),
                content,
                created_at: parse_timestamp_ms(
                    msg.get("created_at")
                        .or_else(|| msg.get("createdAt"))
                        .or_else(|| msg.get("timestamp")),
                ),
            });
        }

        if messages.is_empty() {
            skipped += 1;
            continue;
        }

        threads.push(ImportedThreadInput {
            title,
            created_at,
            updated_at,
            messages,
        });
    }

    Ok((threads, skipped))
}

pub fn import_chats_json_impl(
    db: &Database,
    json_text: &str,
    source_hint: Option<&str>,
) -> Result<ChatImportSummary, String> {
    let trimmed = json_text.trim();
    if trimmed.is_empty() {
        return Err("Import file is empty.".to_string());
    }

    let root: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid JSON export: {e}"))?;
    let format = detect_format(&root, source_hint)?;

    let (parsed_threads, skipped) = match format {
        ImportFormat::ChatGpt => parse_chatgpt(&root)?,
        ImportFormat::Claude => parse_claude(&root)?,
        ImportFormat::Gemini => parse_gemini(&root)?,
    };

    let (threads_imported, messages_imported) = db.import_threads_tx(parsed_threads)?;

    Ok(ChatImportSummary {
        source: format.label().to_string(),
        threads_imported,
        messages_imported,
        skipped,
    })
}

#[tauri::command]
pub fn import_chats_json(
    db: State<'_, Database>,
    json_text: String,
    source_hint: Option<String>,
) -> Result<ChatImportSummary, String> {
    import_chats_json_impl(&db, &json_text, source_hint.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_import_chatgpt_mapping_tree_follows_current_node() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let payload = r#"[
            {
                "title": "  ",
                "create_time": 1700000000.0,
                "update_time": 1700000200.0,
                "current_node": "n3",
                "mapping": {
                    "root": { "id": "root", "parent": null, "message": null },
                    "n1": {
                        "id": "n1",
                        "parent": "root",
                        "message": {
                            "author": { "role": "user" },
                            "create_time": 1700000010.0,
                            "content": { "parts": ["Explain ownership in Rust."] }
                        }
                    },
                    "n2_abandoned": {
                        "id": "n2_abandoned",
                        "parent": "n1",
                        "message": {
                            "author": { "role": "assistant" },
                            "create_time": 1700000020.0,
                            "content": { "parts": ["Abandoned draft branch"] }
                        }
                    },
                    "n2": {
                        "id": "n2",
                        "parent": "n1",
                        "message": {
                            "author": { "role": "assistant" },
                            "create_time": 1700000030.0,
                            "content": { "parts": ["Each value has a single owner."] }
                        }
                    },
                    "n3": {
                        "id": "n3",
                        "parent": "n2",
                        "message": {
                            "author": { "role": "user" },
                            "create_time": 1700000040.0,
                            "content": { "parts": ["Give a short example."] }
                        }
                    }
                }
            }
        ]"#;

        let summary = import_chats_json_impl(&db, payload, None).expect("import chatgpt");
        assert_eq!(summary.source, "ChatGPT");
        assert_eq!(summary.threads_imported, 1);
        assert_eq!(summary.messages_imported, 3);
        assert_eq!(summary.skipped, 0);

        let threads = db.list_threads().expect("list threads");
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "Imported chat");

        let messages = db.list_messages(&threads[0].id).expect("list messages");
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "Explain ownership in Rust.");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].content, "Each value has a single owner.");
        assert_eq!(messages[2].role, "user");
        assert_eq!(messages[2].content, "Give a short example.");
    }

    #[test]
    fn test_import_claude_conversations_text_and_content_blocks() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let payload = r#"[
            {
                "name": "SQLite WAL Notes",
                "created_at": "2026-01-10T10:00:00Z",
                "updated_at": "2026-01-10T10:05:00Z",
                "chat_messages": [
                    {
                        "sender": "human",
                        "text": "Why enable WAL mode?",
                        "created_at": "2026-01-10T10:00:01Z"
                    },
                    {
                        "sender": "assistant",
                        "text": "",
                        "content": [
                            { "type": "text", "text": "WAL allows concurrent readers." },
                            { "type": "text", "text": "Writes append to a write-ahead log." }
                        ],
                        "created_at": "2026-01-10T10:00:05Z"
                    }
                ]
            },
            {
                "name": "Empty thread",
                "chat_messages": []
            }
        ]"#;

        let summary = import_chats_json_impl(&db, payload, None).expect("import claude");
        assert_eq!(summary.source, "Claude");
        assert_eq!(summary.threads_imported, 1);
        assert_eq!(summary.messages_imported, 2);
        assert_eq!(summary.skipped, 1);

        let threads = db.list_threads().expect("list threads");
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "SQLite WAL Notes");

        let messages = db.list_messages(&threads[0].id).expect("list messages");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "Why enable WAL mode?");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(
            messages[1].content,
            "WAL allows concurrent readers.\nWrites append to a write-ahead log."
        );
    }

    #[test]
    fn test_import_gemini_takeout_conversations() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let payload = r#"{
            "conversations": [
                {
                    "title": "Local Inference Checklist",
                    "turns": [
                        {
                            "role": "user",
                            "parts": [{ "text": "What quantization fits 6GB VRAM?" }]
                        },
                        {
                            "role": "model",
                            "parts": [{ "text": "Q4_K_M on a 7B-8B model fits cleanly." }]
                        }
                    ]
                }
            ]
        }"#;

        let summary = import_chats_json_impl(&db, payload, Some("gemini")).expect("import gemini");
        assert_eq!(summary.source, "Gemini");
        assert_eq!(summary.threads_imported, 1);
        assert_eq!(summary.messages_imported, 2);
        assert_eq!(summary.skipped, 0);

        let threads = db.list_threads().expect("list threads");
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "Local Inference Checklist");

        let messages = db.list_messages(&threads[0].id).expect("list messages");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "What quantization fits 6GB VRAM?");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(
            messages[1].content,
            "Q4_K_M on a 7B-8B model fits cleanly."
        );
    }

    #[test]
    fn test_import_invalid_json_returns_error() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let err = import_chats_json_impl(&db, "{ not valid json", None)
            .expect_err("invalid JSON should fail");
        assert!(err.contains("Invalid JSON"));

        let err_empty = import_chats_json_impl(&db, "   ", None)
            .expect_err("empty payload should fail");
        assert!(err_empty.contains("empty"));

        let err_unknown = import_chats_json_impl(&db, r#"{"hello": "world"}"#, None)
            .expect_err("unknown structure should fail");
        assert!(err_unknown.contains("Unrecognized"));
    }
}
