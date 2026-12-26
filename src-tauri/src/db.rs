use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonaRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub system_prompt: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaInput {
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub system_prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRecord {
    pub id: String,
    pub title: String,
    pub mode: String,
    pub workspace_id: Option<String>,
    pub model_id: Option<String>,
    pub persona_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadInput {
    pub title: String,
    pub mode: String,
    pub workspace_id: Option<String>,
    pub model_id: Option<String>,
    pub persona_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MessageRecord {
    pub id: String,
    pub thread_id: String,
    pub role: String,
    pub content: String,
    pub thinking: Option<String>,
    pub attachments_json: Option<String>,
    pub tool_calls_json: Option<String>,
    pub tokens_per_sec: Option<f64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertMessageInput {
    pub thread_id: String,
    pub role: String,
    pub content: String,
    pub thinking: Option<String>,
    pub attachments_json: Option<String>,
    pub tool_calls_json: Option<String>,
    pub tokens_per_sec: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct ImportedMessageInput {
    pub role: String,
    pub content: String,
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct ImportedThreadInput {
    pub title: String,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub messages: Vec<ImportedMessageInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRecord {
    pub id: String,
    pub thread_id: String,
    pub filename: String,
    pub mime_type: String,
    pub char_count: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DocChunkMatch {
    pub chunk_id: i64,
    pub document_id: String,
    pub filename: String,
    pub chunk_index: i64,
    pub content: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelRecord {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub file_path: Option<String>,
    pub mmproj_path: Option<String>,
    pub size_bytes: i64,
    pub supports_vision: bool,
    pub supports_native_tools: bool,
    pub is_uncensored: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelInput {
    pub id: Option<String>,
    pub name: String,
    pub engine: String,
    pub file_path: Option<String>,
    pub mmproj_path: Option<String>,
    pub size_bytes: i64,
    pub supports_vision: bool,
    pub supports_native_tools: bool,
    pub is_uncensored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatProject {
    pub id: String,
    pub name: String,
    pub managed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    pub last_opened_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInput {
    pub id: Option<String>,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRecord {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args_json: String,
    pub env_json: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInput {
    pub id: Option<String>,
    pub name: String,
    pub command: String,
    pub args_json: String,
    pub env_json: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioGenerationRecord {
    pub id: String,
    pub lane: String,
    pub prompt: String,
    pub negative_prompt: Option<String>,
    pub model_name: String,
    pub loras_json: String,
    pub params_json: String,
    pub output_path: String,
    pub mime_type: String,
    pub seed: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertStudioGenerationInput {
    #[serde(default)]
    pub id: Option<String>,
    pub lane: String,
    pub prompt: String,
    pub negative_prompt: Option<String>,
    pub model_name: String,
    pub loras_json: String,
    pub params_json: String,
    pub output_path: String,
    pub mime_type: String,
    pub seed: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioCharacterRecord {
    pub id: String,
    pub name: String,
    pub trigger_word: String,
    pub base_model: String,
    pub lora_path: String,
    pub sample_image_path: Option<String>,
    pub status: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertStudioCharacterInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub trigger_word: String,
    pub base_model: String,
    pub lora_path: String,
    pub sample_image_path: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryRecord {
    pub id: String,
    pub content: String,
    pub category: String,
    pub enabled: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertMemoryInput {
    #[serde(default)]
    pub id: Option<String>,
    pub content: String,
    pub category: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AllowedCommandRecord {
    pub id: String,
    pub prefix: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentChangeRecord {
    pub id: String,
    pub workspace_path: String,
    pub file_path: String,
    pub summary: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertAgentChangeInput {
    pub workspace_path: String,
    pub file_path: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatcherRecord {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub workspace_path: Option<String>,
    pub interval_minutes: i64,
    pub enabled: bool,
    pub last_run_at: Option<i64>,
    pub last_output: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertWatcherInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub prompt: String,
    pub workspace_path: Option<String>,
    pub interval_minutes: i64,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub content: String,
    pub enabled: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAgentSkillInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub content: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubAgentRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub model_id: Option<String>,
    pub system_prompt: String,
    pub enabled: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSubAgentInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub model_id: Option<String>,
    pub system_prompt: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkRunRecord {
    pub id: String,
    pub model_id: String,
    pub engine: String,
    pub prompt_name: String,
    pub ttft_ms: f64,
    pub tokens_per_sec: f64,
    pub total_tokens: i64,
    pub peak_vram_mb: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertBenchmarkRunInput {
    pub model_id: String,
    pub engine: String,
    pub prompt_name: String,
    pub ttft_ms: f64,
    pub tokens_per_sec: f64,
    pub total_tokens: i64,
    pub peak_vram_mb: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatBackupPayload {
    pub version: u32,
    pub exported_at: i64,
    pub app: String,
    pub threads: Vec<ThreadRecord>,
    pub messages: Vec<MessageRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatBackupRestoreSummary {
    pub threads_restored: usize,
    pub messages_restored: usize,
    pub skipped: usize,
}

pub struct Database {
    conn: Mutex<Connection>,
}

const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS personas (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    system_prompt TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mode TEXT NOT NULL,
    workspace_id TEXT,
    model_id TEXT,
    persona_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    thinking TEXT,
    attachments_json TEXT,
    tool_calls_json TEXT,
    tokens_per_sec REAL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    char_count INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
    content,
    content='doc_chunks',
    content_rowid='id'
);

CREATE TRIGGER IF NOT EXISTS doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
    INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
    INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
    INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TABLE IF NOT EXISTS local_models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    engine TEXT NOT NULL,
    file_path TEXT,
    mmproj_path TEXT,
    size_bytes INTEGER NOT NULL,
    supports_vision INTEGER NOT NULL,
    supports_native_tools INTEGER NOT NULL,
    is_uncensored INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT UNIQUE NOT NULL,
    last_opened_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    args_json TEXT NOT NULL,
    env_json TEXT NOT NULL,
    enabled INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_generations (
    id TEXT PRIMARY KEY,
    lane TEXT NOT NULL,
    prompt TEXT NOT NULL,
    negative_prompt TEXT,
    model_name TEXT NOT NULL,
    loras_json TEXT NOT NULL,
    params_json TEXT NOT NULL,
    output_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    seed INTEGER,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_characters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    trigger_word TEXT NOT NULL,
    base_model TEXT NOT NULL,
    lora_path TEXT NOT NULL,
    sample_image_path TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    category TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS allowed_commands (
    id TEXT PRIMARY KEY,
    prefix TEXT UNIQUE NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_changes (
    id TEXT PRIMARY KEY,
    workspace_path TEXT NOT NULL,
    file_path TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watchers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    workspace_path TEXT,
    interval_minutes INTEGER NOT NULL,
    enabled INTEGER NOT NULL,
    last_run_at INTEGER,
    last_output TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_skills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    content TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sub_agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    model_id TEXT,
    system_prompt TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_runs (
    id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL,
    engine TEXT NOT NULL,
    prompt_name TEXT NOT NULL,
    ttft_ms REAL NOT NULL,
    tokens_per_sec REAL NOT NULL,
    total_tokens INTEGER NOT NULL,
    peak_vram_mb INTEGER,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_thread_created ON messages(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_documents_thread ON documents(thread_id);
CREATE INDEX IF NOT EXISTS idx_doc_chunks_document ON doc_chunks(document_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_studio_generations_lane_created ON studio_generations(lane, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_changes_workspace_created ON agent_changes(workspace_path, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_benchmark_runs_created ON benchmark_runs(created_at DESC);
"#;

const DEFAULT_PERSONAS: &[(&str, &str, &str, &str)] = &[
    (
        "persona-general-direct",
        "General Direct",
        "Concise, direct answers without filler.",
        "You are a helpful, direct local AI assistant. Answer clearly and concisely without unnecessary preamble.",
    ),
    (
        "persona-coding-partner",
        "Coding Partner",
        "Pragmatic software engineering collaborator.",
        "You are a pragmatic software engineer. Focus on clean, maintainable, well-tested code and explain trade-offs concisely.",
    ),
    (
        "persona-technical-writer",
        "Technical Writer",
        "Clear documentation, specs, and guides.",
        "You are a technical writer. Produce structured, precise, and easy-to-scan documentation, guides, and specifications.",
    ),
    (
        "persona-researcher",
        "Researcher",
        "Deep analysis with careful source synthesis.",
        "You are a careful researcher. Synthesize evidence methodically, distinguish facts from assumptions, and highlight open questions.",
    ),
];

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

/// Tokenizes user text into quoted FTS5 terms joined by OR so punctuation
/// and reserved operators (AND/OR/NOT/NEAR) never cause SQLite syntax errors.
fn build_fts5_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect();

    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" OR "))
    }
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create database directory: {e}"))?;
            }
        }
        let conn =
            Connection::open(path).map_err(|e| format!("failed to open sqlite database: {e}"))?;
        Self::init_connection(conn)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("failed to open in-memory sqlite database: {e}"))?;
        Self::init_connection(conn)
    }

    fn init_connection(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("failed to initialize database schema: {e}"))?;

        let persona_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM personas", [], |row| row.get(0))
            .map_err(|e| format!("failed to count personas: {e}"))?;

        if persona_count == 0 {
            let now = now_ms();
            for (idx, (id, name, description, system_prompt)) in DEFAULT_PERSONAS.iter().enumerate()
            {
                conn.execute(
                    "INSERT INTO personas (id, name, description, system_prompt, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, name, description, system_prompt, now + idx as i64],
                )
                .map_err(|e| format!("failed to seed default persona {name}: {e}"))?;
            }
        }

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|e| format!("database mutex poisoned: {e}"))
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("failed to get setting {key}: {e}"))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("failed to set setting {key}: {e}"))?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM settings WHERE key = ?1", params![key])
            .map_err(|e| format!("failed to delete setting {key}: {e}"))?;
        Ok(())
    }

    pub fn clear_settings(&self) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM settings", [])
            .map_err(|e| format!("failed to clear settings: {e}"))?;
        Ok(())
    }

    pub fn list_personas(&self) -> Result<Vec<PersonaRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, system_prompt, created_at
                 FROM personas
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| format!("failed to prepare list_personas: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(PersonaRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    system_prompt: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| format!("failed to query personas: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect personas: {e}"))
    }

    pub fn upsert_persona(&self, p: PersonaInput) -> Result<PersonaRecord, String> {
        let conn = self.lock()?;
        let id = p.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();

        conn.execute(
            "INSERT INTO personas (id, name, description, system_prompt, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                system_prompt = excluded.system_prompt",
            params![id, p.name, p.description, p.system_prompt, now],
        )
        .map_err(|e| format!("failed to upsert persona: {e}"))?;

        conn.query_row(
            "SELECT id, name, description, system_prompt, created_at
             FROM personas WHERE id = ?1",
            params![id],
            |row| {
                Ok(PersonaRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    system_prompt: row.get(3)?,
                    created_at: row.get(4)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted persona: {e}"))
    }

    pub fn get_persona(&self, id: &str) -> Result<Option<PersonaRecord>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, name, description, system_prompt, created_at
             FROM personas WHERE id = ?1",
            params![id],
            |row| {
                Ok(PersonaRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    system_prompt: row.get(3)?,
                    created_at: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("failed to get persona {id}: {e}"))
    }

    pub fn delete_persona(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM personas WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete persona {id}: {e}"))?;
        Ok(())
    }

    pub fn list_chat_projects(&self) -> Result<Vec<ChatProject>, String> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, 1 FROM chat_projects UNION ALL
             SELECT id, name, 0 FROM workspaces ORDER BY name COLLATE NOCASE",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| Ok(ChatProject {
            id: row.get(0)?, name: row.get(1)?, managed: row.get(2)?,
        })).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn save_chat_project(&self, id: Option<String>, name: &str) -> Result<ChatProject, String> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("Gunakan 1 sampai 80 karakter untuk nama proyek.".into());
        }
        let conn = self.lock()?;
        let id = if let Some(id) = id {
            let count = conn.execute("UPDATE chat_projects SET name=?1 WHERE id=?2", params![name, id])
                .map_err(|e| e.to_string())?;
            if count == 0 { return Err("Proyek tidak ditemukan.".into()); }
            id
        } else {
            let id = format!("chat-{}", Uuid::new_v4());
            conn.execute("INSERT INTO chat_projects(id, name) VALUES(?1, ?2)", params![id, name])
                .map_err(|e| e.to_string())?;
            id
        };
        Ok(ChatProject { id, name: name.into(), managed: true })
    }

    pub fn move_thread(&self, id: &str, project_id: Option<&str>) -> Result<(), String> {
        let conn = self.lock()?;
        let count = conn.execute(
            "UPDATE threads SET workspace_id=?1 WHERE id=?2 AND
             (?1 IS NULL OR EXISTS(SELECT 1 FROM chat_projects WHERE id=?1)
                         OR EXISTS(SELECT 1 FROM workspaces WHERE id=?1))",
            params![project_id, id],
        ).map_err(|e| e.to_string())?;
        if count == 0 { return Err("Percakapan atau proyek tidak ditemukan.".into()); }
        Ok(())
    }

    // Only remove a Chat grouping. Never delete messages or a workspace on disk.
    pub fn delete_chat_project(&self, id: &str) -> Result<(), String> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if tx.execute("DELETE FROM chat_projects WHERE id=?1", [id]).map_err(|e| e.to_string())? == 0 {
            return Err("Proyek Chat tidak ditemukan.".into());
        }
        tx.execute("UPDATE threads SET workspace_id=NULL WHERE workspace_id=?1", [id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn list_threads(&self) -> Result<Vec<ThreadRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at,
                    CASE WHEN title='New Chat' THEN (
                        SELECT substr(content,1,160) FROM messages
                        WHERE thread_id=threads.id AND role='user' AND trim(content)<>''
                        ORDER BY created_at, rowid LIMIT 1
                    ) END
                 FROM threads
                 ORDER BY updated_at DESC, created_at DESC",
            )
            .map_err(|e| format!("failed to prepare list_threads: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(ThreadRecord {
                    id: row.get(0)?,
                    title: match row.get::<_, Option<String>>(8)? {
                        Some(prompt) => crate::chat::derive_thread_title(&prompt),
                        None => row.get(1)?,
                    },
                    mode: row.get(2)?,
                    workspace_id: row.get(3)?,
                    model_id: row.get(4)?,
                    persona_id: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| format!("failed to query threads: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect threads: {e}"))
    }

    pub fn create_thread(&self, input: CreateThreadInput) -> Result<ThreadRecord, String> {
        let conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();

        conn.execute(
            "INSERT INTO threads (id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                input.title,
                input.mode,
                input.workspace_id,
                input.model_id,
                input.persona_id,
                now,
                now
            ],
        )
        .map_err(|e| format!("failed to create thread: {e}"))?;

        Ok(ThreadRecord {
            id,
            title: input.title,
            mode: input.mode,
            workspace_id: input.workspace_id,
            model_id: input.model_id,
            persona_id: input.persona_id,
            created_at: now,
            updated_at: now,
        })
    }

    pub fn rename_thread(&self, id: &str, title: &str) -> Result<(), String> {
        let conn = self.lock()?;
        let now = now_ms();
        conn.execute(
            "UPDATE threads SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![title, now, id],
        )
        .map_err(|e| format!("failed to rename thread {id}: {e}"))?;
        Ok(())
    }

    pub fn get_thread(&self, id: &str) -> Result<Option<ThreadRecord>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at
             FROM threads WHERE id = ?1",
            params![id],
            |row| {
                Ok(ThreadRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    mode: row.get(2)?,
                    workspace_id: row.get(3)?,
                    model_id: row.get(4)?,
                    persona_id: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("failed to get thread {id}: {e}"))
    }

    pub fn update_thread_persona(
        &self,
        id: &str,
        persona_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        let now = now_ms();
        conn.execute(
            "UPDATE threads SET persona_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![persona_id, now, id],
        )
        .map_err(|e| format!("failed to update thread persona {id}: {e}"))?;
        Ok(())
    }

    pub fn delete_thread(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM threads WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete thread {id}: {e}"))?;
        Ok(())
    }

    pub fn list_messages(&self, thread_id: &str) -> Result<Vec<MessageRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at
                 FROM messages
                 WHERE thread_id = ?1
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| format!("failed to prepare list_messages: {e}"))?;

        let rows = stmt
            .query_map(params![thread_id], |row| {
                Ok(MessageRecord {
                    id: row.get(0)?,
                    thread_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    thinking: row.get(4)?,
                    attachments_json: row.get(5)?,
                    tool_calls_json: row.get(6)?,
                    tokens_per_sec: row.get(7)?,
                    created_at: row.get(8)?,
                })
            })
            .map_err(|e| format!("failed to query messages: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect messages: {e}"))
    }

    pub fn insert_message(&self, msg: InsertMessageInput) -> Result<MessageRecord, String> {
        let conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();

        conn.execute(
            "INSERT INTO messages (id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                msg.thread_id,
                msg.role,
                msg.content,
                msg.thinking,
                msg.attachments_json,
                msg.tool_calls_json,
                msg.tokens_per_sec,
                now
            ],
        )
        .map_err(|e| format!("failed to insert message: {e}"))?;

        conn.execute(
            "UPDATE threads SET updated_at = ?1 WHERE id = ?2",
            params![now, msg.thread_id],
        )
        .map_err(|e| format!("failed to touch thread updated_at: {e}"))?;

        Ok(MessageRecord {
            id,
            thread_id: msg.thread_id,
            role: msg.role,
            content: msg.content,
            thinking: msg.thinking,
            attachments_json: msg.attachments_json,
            tool_calls_json: msg.tool_calls_json,
            tokens_per_sec: msg.tokens_per_sec,
            created_at: now,
        })
    }

    /// Persists imported threads and their messages inside a single SQLite transaction.
    pub fn import_threads_tx(
        &self,
        threads: Vec<ImportedThreadInput>,
    ) -> Result<(usize, usize), String> {
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("failed to start chat import transaction: {e}"))?;

        let now = now_ms();
        let mut threads_imported = 0usize;
        let mut messages_imported = 0usize;

        {
            let mut insert_thread = tx
                .prepare(
                    "INSERT INTO threads (id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at)
                     VALUES (?1, ?2, 'chat', NULL, NULL, NULL, ?3, ?4)",
                )
                .map_err(|e| format!("failed to prepare thread import insert: {e}"))?;

            let mut insert_message = tx
                .prepare(
                    "INSERT INTO messages (id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at)
                     VALUES (?1, ?2, ?3, ?4, NULL, NULL, NULL, NULL, ?5)",
                )
                .map_err(|e| format!("failed to prepare message import insert: {e}"))?;

            for (t_idx, thread) in threads.into_iter().enumerate() {
                let thread_id = Uuid::new_v4().to_string();
                let clean_title = thread.title.trim();
                let title = if clean_title.is_empty() {
                    "Imported chat".to_string()
                } else {
                    clean_title.to_string()
                };
                let created_at = thread.created_at.unwrap_or(now + t_idx as i64);
                let updated_at = thread.updated_at.unwrap_or(created_at);

                insert_thread
                    .execute(params![thread_id, title, created_at, updated_at])
                    .map_err(|e| format!("failed to insert imported thread: {e}"))?;
                threads_imported += 1;

                for (m_idx, msg) in thread.messages.into_iter().enumerate() {
                    let msg_id = Uuid::new_v4().to_string();
                    let msg_created_at = msg.created_at.unwrap_or(created_at + m_idx as i64);
                    insert_message
                        .execute(params![
                            msg_id,
                            thread_id,
                            msg.role,
                            msg.content,
                            msg_created_at
                        ])
                        .map_err(|e| format!("failed to insert imported message: {e}"))?;
                    messages_imported += 1;
                }
            }
        }

        tx.commit()
            .map_err(|e| format!("failed to commit chat import transaction: {e}"))?;

        Ok((threads_imported, messages_imported))
    }

    /// Forks an existing thread at `message_id`, copying thread settings and all
    /// chronological messages up to and including `message_id` into a new thread.
    pub fn fork_thread_at_message(
        &self,
        thread_id: &str,
        message_id: &str,
    ) -> Result<ThreadRecord, String> {
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("failed to start fork transaction: {e}"))?;

        let source = tx
            .query_row(
                "SELECT id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at
                 FROM threads WHERE id = ?1",
                params![thread_id],
                |row| {
                    Ok(ThreadRecord {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        mode: row.get(2)?,
                        workspace_id: row.get(3)?,
                        model_id: row.get(4)?,
                        persona_id: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("failed to read source thread {thread_id}: {e}"))?
            .ok_or_else(|| format!("thread not found: {thread_id}"))?;

        let messages: Vec<MessageRecord> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at
                     FROM messages
                     WHERE thread_id = ?1
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(|e| format!("failed to prepare source messages query: {e}"))?;
            let rows = stmt
                .query_map(params![thread_id], |row| {
                    Ok(MessageRecord {
                        id: row.get(0)?,
                        thread_id: row.get(1)?,
                        role: row.get(2)?,
                        content: row.get(3)?,
                        thinking: row.get(4)?,
                        attachments_json: row.get(5)?,
                        tool_calls_json: row.get(6)?,
                        tokens_per_sec: row.get(7)?,
                        created_at: row.get(8)?,
                    })
                })
                .map_err(|e| format!("failed to query source messages: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect source messages: {e}"))?
        };

        let target_idx = messages
            .iter()
            .position(|m| m.id == message_id)
            .ok_or_else(|| format!("message not found in thread: {message_id}"))?;

        let new_thread_id = Uuid::new_v4().to_string();
        let now = now_ms();
        let base_title = source.title.trim();
        let fork_title = if base_title.is_empty() {
            "Imported chat (Fork)".to_string()
        } else {
            format!("{base_title} (Fork)")
        };

        tx.execute(
            "INSERT INTO threads (id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                new_thread_id,
                fork_title,
                source.mode,
                source.workspace_id,
                source.model_id,
                source.persona_id,
                now,
                now
            ],
        )
        .map_err(|e| format!("failed to create forked thread: {e}"))?;

        {
            let mut insert_msg = tx
                .prepare(
                    "INSERT INTO messages (id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| format!("failed to prepare forked message insert: {e}"))?;

            for msg in &messages[..=target_idx] {
                let new_msg_id = Uuid::new_v4().to_string();
                insert_msg
                    .execute(params![
                        new_msg_id,
                        new_thread_id,
                        msg.role,
                        msg.content,
                        msg.thinking,
                        msg.attachments_json,
                        msg.tool_calls_json,
                        msg.tokens_per_sec,
                        msg.created_at
                    ])
                    .map_err(|e| format!("failed to copy message into fork: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("failed to commit fork transaction: {e}"))?;

        Ok(ThreadRecord {
            id: new_thread_id,
            title: fork_title,
            mode: source.mode,
            workspace_id: source.workspace_id,
            model_id: source.model_id,
            persona_id: source.persona_id,
            created_at: now,
            updated_at: now,
        })
    }

    /// Exports all threads and messages as a versioned Kiln JSON backup string.
    pub fn export_chat_backup(&self) -> Result<String, String> {
        let conn = self.lock()?;

        let threads: Vec<ThreadRecord> = {
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at
                     FROM threads
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(|e| format!("failed to prepare backup threads query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(ThreadRecord {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        mode: row.get(2)?,
                        workspace_id: row.get(3)?,
                        model_id: row.get(4)?,
                        persona_id: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })
                .map_err(|e| format!("failed to query backup threads: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect backup threads: {e}"))?
        };

        let messages: Vec<MessageRecord> = {
            let mut stmt = conn
                .prepare(
                    "SELECT id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at
                     FROM messages
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(|e| format!("failed to prepare backup messages query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(MessageRecord {
                        id: row.get(0)?,
                        thread_id: row.get(1)?,
                        role: row.get(2)?,
                        content: row.get(3)?,
                        thinking: row.get(4)?,
                        attachments_json: row.get(5)?,
                        tool_calls_json: row.get(6)?,
                        tokens_per_sec: row.get(7)?,
                        created_at: row.get(8)?,
                    })
                })
                .map_err(|e| format!("failed to query backup messages: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect backup messages: {e}"))?
        };

        let payload = ChatBackupPayload {
            version: 1,
            exported_at: now_ms(),
            app: "Kiln".to_string(),
            threads,
            messages,
        };

        serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("failed to serialize chat backup JSON: {e}"))
    }

    /// Restores missing threads and messages from a Kiln JSON backup inside a single transaction.
    /// Existing records are preserved via INSERT OR IGNORE so re-imports are idempotent.
    pub fn restore_chat_backup(&self, json_text: &str) -> Result<ChatBackupRestoreSummary, String> {
        let payload: ChatBackupPayload = serde_json::from_str(json_text)
            .map_err(|e| format!("invalid chat backup JSON: {e}"))?;

        if payload.version != 1 {
            return Err(format!("unsupported chat backup version: {}", payload.version));
        }

        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("failed to start chat restore transaction: {e}"))?;

        let mut threads_restored = 0usize;
        let mut messages_restored = 0usize;
        let mut skipped = 0usize;

        {
            let mut insert_thread = tx
                .prepare(
                    "INSERT OR IGNORE INTO threads (id, title, mode, workspace_id, model_id, persona_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )
                .map_err(|e| format!("failed to prepare thread restore insert: {e}"))?;

            for thread in &payload.threads {
                if thread.id.trim().is_empty() {
                    skipped += 1;
                    continue;
                }
                let affected = insert_thread
                    .execute(params![
                        thread.id,
                        thread.title,
                        thread.mode,
                        thread.workspace_id,
                        thread.model_id,
                        thread.persona_id,
                        thread.created_at,
                        thread.updated_at
                    ])
                    .map_err(|e| format!("failed to restore thread {}: {e}", thread.id))?;
                if affected > 0 {
                    threads_restored += 1;
                } else {
                    skipped += 1;
                }
            }

            let mut insert_message = tx
                .prepare(
                    "INSERT OR IGNORE INTO messages (id, thread_id, role, content, thinking, attachments_json, tool_calls_json, tokens_per_sec, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| format!("failed to prepare message restore insert: {e}"))?;

            for msg in &payload.messages {
                if msg.id.trim().is_empty() || msg.thread_id.trim().is_empty() {
                    skipped += 1;
                    continue;
                }
                let affected = insert_message
                    .execute(params![
                        msg.id,
                        msg.thread_id,
                        msg.role,
                        msg.content,
                        msg.thinking,
                        msg.attachments_json,
                        msg.tool_calls_json,
                        msg.tokens_per_sec,
                        msg.created_at
                    ])
                    .map_err(|e| format!("failed to restore message {}: {e}", msg.id))?;
                if affected > 0 {
                    messages_restored += 1;
                } else {
                    skipped += 1;
                }
            }
        }

        tx.commit()
            .map_err(|e| format!("failed to commit chat restore transaction: {e}"))?;

        Ok(ChatBackupRestoreSummary {
            threads_restored,
            messages_restored,
            skipped,
        })
    }

    pub fn index_document(
        &self,
        thread_id: &str,
        filename: &str,
        mime_type: &str,
        chunks: &[String],
    ) -> Result<DocumentRecord, String> {
        let mut conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let char_count: i64 = chunks.iter().map(|c| c.chars().count() as i64).sum();

        let tx = conn
            .transaction()
            .map_err(|e| format!("failed to start document index transaction: {e}"))?;

        tx.execute(
            "INSERT INTO documents (id, thread_id, filename, mime_type, char_count, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, thread_id, filename, mime_type, char_count, now],
        )
        .map_err(|e| format!("failed to insert document: {e}"))?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO doc_chunks (document_id, chunk_index, content)
                     VALUES (?1, ?2, ?3)",
                )
                .map_err(|e| format!("failed to prepare doc_chunks insert: {e}"))?;

            for (index, content) in chunks.iter().enumerate() {
                stmt.execute(params![id, index as i64, content])
                    .map_err(|e| format!("failed to insert doc chunk {index}: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("failed to commit document index transaction: {e}"))?;

        Ok(DocumentRecord {
            id,
            thread_id: thread_id.to_string(),
            filename: filename.to_string(),
            mime_type: mime_type.to_string(),
            char_count,
            created_at: now,
        })
    }

    pub fn list_thread_documents(&self, thread_id: &str) -> Result<Vec<DocumentRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, thread_id, filename, mime_type, char_count, created_at
                 FROM documents
                 WHERE thread_id = ?1
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_thread_documents: {e}"))?;

        let rows = stmt
            .query_map(params![thread_id], |row| {
                Ok(DocumentRecord {
                    id: row.get(0)?,
                    thread_id: row.get(1)?,
                    filename: row.get(2)?,
                    mime_type: row.get(3)?,
                    char_count: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("failed to query thread documents: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect thread documents: {e}"))
    }

    pub fn search_doc_chunks(
        &self,
        thread_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<Vec<DocChunkMatch>, String> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let Some(fts_query) = build_fts5_query(query) else {
            return Ok(Vec::new());
        };

        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT
                    dc.id,
                    dc.document_id,
                    d.filename,
                    dc.chunk_index,
                    dc.content,
                    bm25(doc_chunks_fts) AS rank
                 FROM doc_chunks_fts
                 JOIN doc_chunks dc ON dc.id = doc_chunks_fts.rowid
                 JOIN documents d ON d.id = dc.document_id
                 WHERE d.thread_id = ?1
                   AND doc_chunks_fts MATCH ?2
                 ORDER BY rank ASC, dc.chunk_index ASC
                 LIMIT ?3",
            )
            .map_err(|e| format!("failed to prepare search_doc_chunks: {e}"))?;

        let rows = stmt
            .query_map(params![thread_id, fts_query, limit as i64], |row| {
                Ok(DocChunkMatch {
                    chunk_id: row.get(0)?,
                    document_id: row.get(1)?,
                    filename: row.get(2)?,
                    chunk_index: row.get(3)?,
                    content: row.get(4)?,
                    rank: row.get(5)?,
                })
            })
            .map_err(|e| format!("failed to search document chunks: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect document chunk matches: {e}"))
    }

    pub fn list_local_models(&self) -> Result<Vec<LocalModelRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, engine, file_path, mmproj_path, size_bytes,
                        supports_vision, supports_native_tools, is_uncensored, created_at
                 FROM local_models
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_local_models: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(LocalModelRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    engine: row.get(2)?,
                    file_path: row.get(3)?,
                    mmproj_path: row.get(4)?,
                    size_bytes: row.get(5)?,
                    supports_vision: row.get::<_, i64>(6)? != 0,
                    supports_native_tools: row.get::<_, i64>(7)? != 0,
                    is_uncensored: row.get::<_, i64>(8)? != 0,
                    created_at: row.get(9)?,
                })
            })
            .map_err(|e| format!("failed to query local_models: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect local_models: {e}"))
    }

    pub fn upsert_local_model(&self, m: LocalModelInput) -> Result<LocalModelRecord, String> {
        let conn = self.lock()?;
        let id = m.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();

        conn.execute(
            "INSERT INTO local_models (
                id, name, engine, file_path, mmproj_path, size_bytes,
                supports_vision, supports_native_tools, is_uncensored, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                engine = excluded.engine,
                file_path = excluded.file_path,
                mmproj_path = excluded.mmproj_path,
                size_bytes = excluded.size_bytes,
                supports_vision = excluded.supports_vision,
                supports_native_tools = excluded.supports_native_tools,
                is_uncensored = excluded.is_uncensored",
            params![
                id,
                m.name,
                m.engine,
                m.file_path,
                m.mmproj_path,
                m.size_bytes,
                i64::from(m.supports_vision),
                i64::from(m.supports_native_tools),
                i64::from(m.is_uncensored),
                now
            ],
        )
        .map_err(|e| format!("failed to upsert local model: {e}"))?;

        conn.query_row(
            "SELECT id, name, engine, file_path, mmproj_path, size_bytes,
                    supports_vision, supports_native_tools, is_uncensored, created_at
             FROM local_models WHERE id = ?1",
            params![id],
            |row| {
                Ok(LocalModelRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    engine: row.get(2)?,
                    file_path: row.get(3)?,
                    mmproj_path: row.get(4)?,
                    size_bytes: row.get(5)?,
                    supports_vision: row.get::<_, i64>(6)? != 0,
                    supports_native_tools: row.get::<_, i64>(7)? != 0,
                    is_uncensored: row.get::<_, i64>(8)? != 0,
                    created_at: row.get(9)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted local model: {e}"))
    }

    pub fn delete_local_model(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM local_models WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete local model {id}: {e}"))?;
        Ok(())
    }

    pub fn list_workspaces(&self) -> Result<Vec<WorkspaceRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, path, last_opened_at
                 FROM workspaces
                 ORDER BY last_opened_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_workspaces: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(WorkspaceRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    path: row.get(2)?,
                    last_opened_at: row.get(3)?,
                })
            })
            .map_err(|e| format!("failed to query workspaces: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect workspaces: {e}"))
    }

    pub fn upsert_workspace(&self, w: WorkspaceInput) -> Result<WorkspaceRecord, String> {
        let conn = self.lock()?;
        let id = w.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();

        conn.execute(
            "INSERT INTO workspaces (id, name, path, last_opened_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(path) DO UPDATE SET
                name = excluded.name,
                last_opened_at = excluded.last_opened_at",
            params![id, w.name, w.path, now],
        )
        .map_err(|e| format!("failed to upsert workspace: {e}"))?;

        conn.query_row(
            "SELECT id, name, path, last_opened_at FROM workspaces WHERE path = ?1",
            params![w.path],
            |row| {
                Ok(WorkspaceRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    path: row.get(2)?,
                    last_opened_at: row.get(3)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted workspace: {e}"))
    }

    pub fn list_mcp_servers(&self) -> Result<Vec<McpServerRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, command, args_json, env_json, enabled
                 FROM mcp_servers
                 ORDER BY name ASC, rowid ASC",
            )
            .map_err(|e| format!("failed to prepare list_mcp_servers: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(McpServerRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    command: row.get(2)?,
                    args_json: row.get(3)?,
                    env_json: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                })
            })
            .map_err(|e| format!("failed to query mcp_servers: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect mcp_servers: {e}"))
    }

    pub fn upsert_mcp_server(&self, s: McpServerInput) -> Result<McpServerRecord, String> {
        let conn = self.lock()?;
        let id = s.id.unwrap_or_else(|| Uuid::new_v4().to_string());

        conn.execute(
            "INSERT INTO mcp_servers (id, name, command, args_json, env_json, enabled)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                command = excluded.command,
                args_json = excluded.args_json,
                env_json = excluded.env_json,
                enabled = excluded.enabled",
            params![
                id,
                s.name,
                s.command,
                s.args_json,
                s.env_json,
                i64::from(s.enabled)
            ],
        )
        .map_err(|e| format!("failed to upsert mcp server: {e}"))?;

        Ok(McpServerRecord {
            id,
            name: s.name,
            command: s.command,
            args_json: s.args_json,
            env_json: s.env_json,
            enabled: s.enabled,
        })
    }

    pub fn get_mcp_server(&self, id: &str) -> Result<Option<McpServerRecord>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, name, command, args_json, env_json, enabled
             FROM mcp_servers WHERE id = ?1",
            params![id],
            |row| {
                Ok(McpServerRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    command: row.get(2)?,
                    args_json: row.get(3)?,
                    env_json: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                })
            },
        )
        .optional()
        .map_err(|e| format!("failed to get mcp server {id}: {e}"))
    }

    pub fn delete_mcp_server(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete mcp server {id}: {e}"))?;
        Ok(())
    }

    pub fn clear_all_history(&self) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM threads", [])
            .map_err(|e| format!("failed to clear chat history: {e}"))?;
        Ok(())
    }

    pub fn list_studio_generations(
        &self,
        lane_filter: Option<&str>,
    ) -> Result<Vec<StudioGenerationRecord>, String> {
        let conn = self.lock()?;
        let normalized_lane = lane_filter.map(str::trim).filter(|s| !s.is_empty());

        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<StudioGenerationRecord> {
            Ok(StudioGenerationRecord {
                id: row.get(0)?,
                lane: row.get(1)?,
                prompt: row.get(2)?,
                negative_prompt: row.get(3)?,
                model_name: row.get(4)?,
                loras_json: row.get(5)?,
                params_json: row.get(6)?,
                output_path: row.get(7)?,
                mime_type: row.get(8)?,
                seed: row.get(9)?,
                created_at: row.get(10)?,
            })
        };

        if let Some(lane) = normalized_lane {
            let mut stmt = conn
                .prepare(
                    "SELECT id, lane, prompt, negative_prompt, model_name, loras_json,
                            params_json, output_path, mime_type, seed, created_at
                     FROM studio_generations
                     WHERE lane = ?1
                     ORDER BY created_at DESC, rowid DESC",
                )
                .map_err(|e| format!("failed to prepare list_studio_generations: {e}"))?;
            let rows = stmt
                .query_map(params![lane], map_row)
                .map_err(|e| format!("failed to query studio_generations: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect studio_generations: {e}"))
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, lane, prompt, negative_prompt, model_name, loras_json,
                            params_json, output_path, mime_type, seed, created_at
                     FROM studio_generations
                     ORDER BY created_at DESC, rowid DESC",
                )
                .map_err(|e| format!("failed to prepare list_studio_generations: {e}"))?;
            let rows = stmt
                .query_map([], map_row)
                .map_err(|e| format!("failed to query studio_generations: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect studio_generations: {e}"))
        }
    }

    pub fn insert_studio_generation(
        &self,
        input: InsertStudioGenerationInput,
    ) -> Result<StudioGenerationRecord, String> {
        let conn = self.lock()?;
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();

        conn.execute(
            "INSERT INTO studio_generations (
                id, lane, prompt, negative_prompt, model_name, loras_json,
                params_json, output_path, mime_type, seed, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                input.lane,
                input.prompt,
                input.negative_prompt,
                input.model_name,
                input.loras_json,
                input.params_json,
                input.output_path,
                input.mime_type,
                input.seed,
                now
            ],
        )
        .map_err(|e| format!("failed to insert studio generation: {e}"))?;

        Ok(StudioGenerationRecord {
            id,
            lane: input.lane,
            prompt: input.prompt,
            negative_prompt: input.negative_prompt,
            model_name: input.model_name,
            loras_json: input.loras_json,
            params_json: input.params_json,
            output_path: input.output_path,
            mime_type: input.mime_type,
            seed: input.seed,
            created_at: now,
        })
    }

    pub fn delete_studio_generation(&self, id: &str) -> Result<Option<String>, String> {
        let conn = self.lock()?;
        let output_path: Option<String> = conn
            .query_row(
                "SELECT output_path FROM studio_generations WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("failed to lookup studio generation {id}: {e}"))?;

        if output_path.is_some() {
            conn.execute("DELETE FROM studio_generations WHERE id = ?1", params![id])
                .map_err(|e| format!("failed to delete studio generation {id}: {e}"))?;
        }

        Ok(output_path)
    }

    pub fn list_studio_characters(&self) -> Result<Vec<StudioCharacterRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, trigger_word, base_model, lora_path,
                        sample_image_path, status, created_at
                 FROM studio_characters
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_studio_characters: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(StudioCharacterRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    trigger_word: row.get(2)?,
                    base_model: row.get(3)?,
                    lora_path: row.get(4)?,
                    sample_image_path: row.get(5)?,
                    status: row.get(6)?,
                    created_at: row.get(7)?,
                })
            })
            .map_err(|e| format!("failed to query studio_characters: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect studio_characters: {e}"))
    }

    pub fn upsert_studio_character(
        &self,
        input: UpsertStudioCharacterInput,
    ) -> Result<StudioCharacterRecord, String> {
        let conn = self.lock()?;
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();

        conn.execute(
            "INSERT INTO studio_characters (
                id, name, trigger_word, base_model, lora_path,
                sample_image_path, status, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                trigger_word = excluded.trigger_word,
                base_model = excluded.base_model,
                lora_path = excluded.lora_path,
                sample_image_path = excluded.sample_image_path,
                status = excluded.status",
            params![
                id,
                input.name,
                input.trigger_word,
                input.base_model,
                input.lora_path,
                input.sample_image_path,
                input.status,
                now
            ],
        )
        .map_err(|e| format!("failed to upsert studio character: {e}"))?;

        conn.query_row(
            "SELECT id, name, trigger_word, base_model, lora_path,
                    sample_image_path, status, created_at
             FROM studio_characters WHERE id = ?1",
            params![id],
            |row| {
                Ok(StudioCharacterRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    trigger_word: row.get(2)?,
                    base_model: row.get(3)?,
                    lora_path: row.get(4)?,
                    sample_image_path: row.get(5)?,
                    status: row.get(6)?,
                    created_at: row.get(7)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted studio character: {e}"))
    }

    pub fn delete_studio_character(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM studio_characters WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete studio character {id}: {e}"))?;
        Ok(())
    }

    pub fn list_memories(&self) -> Result<Vec<MemoryRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, content, category, enabled, created_at
                 FROM memories
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_memories: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(MemoryRecord {
                    id: row.get(0)?,
                    content: row.get(1)?,
                    category: row.get(2)?,
                    enabled: row.get::<_, i64>(3)? != 0,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| format!("failed to query memories: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect memories: {e}"))
    }

    pub fn upsert_memory(&self, input: UpsertMemoryInput) -> Result<MemoryRecord, String> {
        let conn = self.lock()?;
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();
        let enabled_int: i64 = if input.enabled { 1 } else { 0 };

        conn.execute(
            "INSERT INTO memories (id, content, category, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                category = excluded.category,
                enabled = excluded.enabled",
            params![id, input.content, input.category, enabled_int, now],
        )
        .map_err(|e| format!("failed to upsert memory: {e}"))?;

        conn.query_row(
            "SELECT id, content, category, enabled, created_at FROM memories WHERE id = ?1",
            params![id],
            |row| {
                Ok(MemoryRecord {
                    id: row.get(0)?,
                    content: row.get(1)?,
                    category: row.get(2)?,
                    enabled: row.get::<_, i64>(3)? != 0,
                    created_at: row.get(4)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted memory: {e}"))
    }

    pub fn delete_memory(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM memories WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete memory {id}: {e}"))?;
        Ok(())
    }

    pub fn list_allowed_commands(&self) -> Result<Vec<AllowedCommandRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, prefix, created_at
                 FROM allowed_commands
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_allowed_commands: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(AllowedCommandRecord {
                    id: row.get(0)?,
                    prefix: row.get(1)?,
                    created_at: row.get(2)?,
                })
            })
            .map_err(|e| format!("failed to query allowed_commands: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect allowed_commands: {e}"))
    }

    pub fn add_allowed_command(&self, prefix: &str) -> Result<AllowedCommandRecord, String> {
        let trimmed = prefix.trim();
        if trimmed.is_empty() {
            return Err("command prefix cannot be empty".to_string());
        }
        let conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();

        conn.execute(
            "INSERT INTO allowed_commands (id, prefix, created_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(prefix) DO UPDATE SET prefix = excluded.prefix",
            params![id, trimmed, now],
        )
        .map_err(|e| format!("failed to add allowed command: {e}"))?;

        conn.query_row(
            "SELECT id, prefix, created_at FROM allowed_commands WHERE prefix = ?1",
            params![trimmed],
            |row| {
                Ok(AllowedCommandRecord {
                    id: row.get(0)?,
                    prefix: row.get(1)?,
                    created_at: row.get(2)?,
                })
            },
        )
        .map_err(|e| format!("failed to read allowed command: {e}"))
    }

    pub fn delete_allowed_command(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM allowed_commands WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete allowed command {id}: {e}"))?;
        Ok(())
    }

    pub fn clear_allowed_commands(&self) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM allowed_commands", [])
            .map_err(|e| format!("failed to clear allowed commands: {e}"))?;
        Ok(())
    }

    pub fn list_agent_changes(
        &self,
        workspace_path: Option<&str>,
    ) -> Result<Vec<AgentChangeRecord>, String> {
        let conn = self.lock()?;
        if let Some(ws) = workspace_path {
            let mut stmt = conn
                .prepare(
                    "SELECT id, workspace_path, file_path, summary, created_at
                     FROM agent_changes
                     WHERE workspace_path = ?1
                     ORDER BY created_at DESC, rowid DESC",
                )
                .map_err(|e| format!("failed to prepare list_agent_changes: {e}"))?;
            let rows = stmt
                .query_map(params![ws], |row| {
                    Ok(AgentChangeRecord {
                        id: row.get(0)?,
                        workspace_path: row.get(1)?,
                        file_path: row.get(2)?,
                        summary: row.get(3)?,
                        created_at: row.get(4)?,
                    })
                })
                .map_err(|e| format!("failed to query agent_changes: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect agent_changes: {e}"))
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, workspace_path, file_path, summary, created_at
                     FROM agent_changes
                     ORDER BY created_at DESC, rowid DESC",
                )
                .map_err(|e| format!("failed to prepare list_agent_changes: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(AgentChangeRecord {
                        id: row.get(0)?,
                        workspace_path: row.get(1)?,
                        file_path: row.get(2)?,
                        summary: row.get(3)?,
                        created_at: row.get(4)?,
                    })
                })
                .map_err(|e| format!("failed to query agent_changes: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("failed to collect agent_changes: {e}"))
        }
    }

    pub fn insert_agent_change(
        &self,
        input: InsertAgentChangeInput,
    ) -> Result<AgentChangeRecord, String> {
        let conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();

        conn.execute(
            "INSERT INTO agent_changes (id, workspace_path, file_path, summary, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, input.workspace_path, input.file_path, input.summary, now],
        )
        .map_err(|e| format!("failed to insert agent change: {e}"))?;

        Ok(AgentChangeRecord {
            id,
            workspace_path: input.workspace_path,
            file_path: input.file_path,
            summary: input.summary,
            created_at: now,
        })
    }

    pub fn clear_agent_changes(&self, workspace_path: Option<&str>) -> Result<(), String> {
        let conn = self.lock()?;
        if let Some(ws) = workspace_path {
            conn.execute(
                "DELETE FROM agent_changes WHERE workspace_path = ?1",
                params![ws],
            )
            .map_err(|e| format!("failed to clear agent changes for workspace: {e}"))?;
        } else {
            conn.execute("DELETE FROM agent_changes", [])
                .map_err(|e| format!("failed to clear agent changes: {e}"))?;
        }
        Ok(())
    }

    pub fn list_watchers(&self) -> Result<Vec<WatcherRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, prompt, workspace_path, interval_minutes, enabled,
                        last_run_at, last_output, created_at
                 FROM watchers
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_watchers: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(WatcherRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    prompt: row.get(2)?,
                    workspace_path: row.get(3)?,
                    interval_minutes: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                    last_run_at: row.get(6)?,
                    last_output: row.get(7)?,
                    created_at: row.get(8)?,
                })
            })
            .map_err(|e| format!("failed to query watchers: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect watchers: {e}"))
    }

    pub fn upsert_watcher(&self, input: UpsertWatcherInput) -> Result<WatcherRecord, String> {
        let conn = self.lock()?;
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();
        let enabled_int: i64 = if input.enabled { 1 } else { 0 };

        conn.execute(
            "INSERT INTO watchers (
                id, name, prompt, workspace_path, interval_minutes, enabled, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                prompt = excluded.prompt,
                workspace_path = excluded.workspace_path,
                interval_minutes = excluded.interval_minutes,
                enabled = excluded.enabled",
            params![
                id,
                input.name,
                input.prompt,
                input.workspace_path,
                input.interval_minutes,
                enabled_int,
                now
            ],
        )
        .map_err(|e| format!("failed to upsert watcher: {e}"))?;

        conn.query_row(
            "SELECT id, name, prompt, workspace_path, interval_minutes, enabled,
                    last_run_at, last_output, created_at
             FROM watchers WHERE id = ?1",
            params![id],
            |row| {
                Ok(WatcherRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    prompt: row.get(2)?,
                    workspace_path: row.get(3)?,
                    interval_minutes: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                    last_run_at: row.get(6)?,
                    last_output: row.get(7)?,
                    created_at: row.get(8)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted watcher: {e}"))
    }

    pub fn delete_watcher(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM watchers WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete watcher {id}: {e}"))?;
        Ok(())
    }

    pub fn update_watcher_run(&self, id: &str, output: &str) -> Result<(), String> {
        let conn = self.lock()?;
        let now = now_ms();
        conn.execute(
            "UPDATE watchers SET last_run_at = ?1, last_output = ?2 WHERE id = ?3",
            params![now, output, id],
        )
        .map_err(|e| format!("failed to update watcher run {id}: {e}"))?;
        Ok(())
    }

    pub fn list_agent_skills(&self) -> Result<Vec<AgentSkillRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, content, enabled, created_at
                 FROM agent_skills
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_agent_skills: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(AgentSkillRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    content: row.get(3)?,
                    enabled: row.get::<_, i64>(4)? != 0,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("failed to query agent_skills: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect agent_skills: {e}"))
    }

    pub fn upsert_agent_skill(
        &self,
        input: UpsertAgentSkillInput,
    ) -> Result<AgentSkillRecord, String> {
        let conn = self.lock()?;
        let id = match input.id {
            Some(explicit) if !explicit.trim().is_empty() => explicit,
            _ => conn
                .query_row(
                    "SELECT id FROM agent_skills WHERE lower(trim(name)) = lower(trim(?1)) LIMIT 1",
                    params![input.name],
                    |row| row.get(0),
                )
                .ok()
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
        };
        let now = now_ms();
        let enabled_int: i64 = if input.enabled { 1 } else { 0 };

        conn.execute(
            "INSERT INTO agent_skills (id, name, description, content, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                content = excluded.content,
                enabled = excluded.enabled",
            params![
                id,
                input.name,
                input.description,
                input.content,
                enabled_int,
                now
            ],
        )
        .map_err(|e| format!("failed to upsert agent skill: {e}"))?;

        conn.query_row(
            "SELECT id, name, description, content, enabled, created_at
             FROM agent_skills WHERE id = ?1",
            params![id],
            |row| {
                Ok(AgentSkillRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    content: row.get(3)?,
                    enabled: row.get::<_, i64>(4)? != 0,
                    created_at: row.get(5)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted agent skill: {e}"))
    }

    pub fn delete_agent_skill(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM agent_skills WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete agent skill {id}: {e}"))?;
        Ok(())
    }

    pub fn list_sub_agents(&self) -> Result<Vec<SubAgentRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, model_id, system_prompt, enabled, created_at
                 FROM sub_agents
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_sub_agents: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(SubAgentRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    model_id: row.get(3)?,
                    system_prompt: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                    created_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("failed to query sub_agents: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect sub_agents: {e}"))
    }

    pub fn upsert_sub_agent(&self, input: UpsertSubAgentInput) -> Result<SubAgentRecord, String> {
        let conn = self.lock()?;
        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_ms();
        let enabled_int: i64 = if input.enabled { 1 } else { 0 };

        conn.execute(
            "INSERT INTO sub_agents (
                id, name, description, model_id, system_prompt, enabled, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                model_id = excluded.model_id,
                system_prompt = excluded.system_prompt,
                enabled = excluded.enabled",
            params![
                id,
                input.name,
                input.description,
                input.model_id,
                input.system_prompt,
                enabled_int,
                now
            ],
        )
        .map_err(|e| format!("failed to upsert sub agent: {e}"))?;

        conn.query_row(
            "SELECT id, name, description, model_id, system_prompt, enabled, created_at
             FROM sub_agents WHERE id = ?1",
            params![id],
            |row| {
                Ok(SubAgentRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    model_id: row.get(3)?,
                    system_prompt: row.get(4)?,
                    enabled: row.get::<_, i64>(5)? != 0,
                    created_at: row.get(6)?,
                })
            },
        )
        .map_err(|e| format!("failed to read upserted sub agent: {e}"))
    }

    pub fn delete_sub_agent(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM sub_agents WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete sub agent {id}: {e}"))?;
        Ok(())
    }

    pub fn list_benchmark_runs(&self) -> Result<Vec<BenchmarkRunRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, model_id, engine, prompt_name, ttft_ms, tokens_per_sec,
                        total_tokens, peak_vram_mb, created_at
                 FROM benchmark_runs
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("failed to prepare list_benchmark_runs: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(BenchmarkRunRecord {
                    id: row.get(0)?,
                    model_id: row.get(1)?,
                    engine: row.get(2)?,
                    prompt_name: row.get(3)?,
                    ttft_ms: row.get(4)?,
                    tokens_per_sec: row.get(5)?,
                    total_tokens: row.get(6)?,
                    peak_vram_mb: row.get(7)?,
                    created_at: row.get(8)?,
                })
            })
            .map_err(|e| format!("failed to query benchmark_runs: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to collect benchmark_runs: {e}"))
    }

    pub fn insert_benchmark_run(
        &self,
        input: InsertBenchmarkRunInput,
    ) -> Result<BenchmarkRunRecord, String> {
        let conn = self.lock()?;
        let id = Uuid::new_v4().to_string();
        let now = now_ms();

        conn.execute(
            "INSERT INTO benchmark_runs (
                id, model_id, engine, prompt_name, ttft_ms, tokens_per_sec,
                total_tokens, peak_vram_mb, created_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                input.model_id,
                input.engine,
                input.prompt_name,
                input.ttft_ms,
                input.tokens_per_sec,
                input.total_tokens,
                input.peak_vram_mb,
                now
            ],
        )
        .map_err(|e| format!("failed to insert benchmark run: {e}"))?;

        Ok(BenchmarkRunRecord {
            id,
            model_id: input.model_id,
            engine: input.engine,
            prompt_name: input.prompt_name,
            ttft_ms: input.ttft_ms,
            tokens_per_sec: input.tokens_per_sec,
            total_tokens: input.total_tokens,
            peak_vram_mb: input.peak_vram_mb,
            created_at: now,
        })
    }

    pub fn delete_benchmark_run(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM benchmark_runs WHERE id = ?1", params![id])
            .map_err(|e| format!("failed to delete benchmark run {id}: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_schema_and_default_personas() {
        let db = Database::open_in_memory().expect("open in-memory db");

        let personas = db.list_personas().expect("list personas");
        let names: Vec<&str> = personas.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(personas.len(), 4);
        assert!(names.contains(&"General Direct"));
        assert!(names.contains(&"Coding Partner"));
        assert!(names.contains(&"Technical Writer"));
        assert!(names.contains(&"Researcher"));

        db.set_setting("theme", "dark").expect("set setting");
        assert_eq!(
            db.get_setting("theme").expect("get setting"),
            Some("dark".to_string())
        );

        let model = db
            .upsert_local_model(LocalModelInput {
                id: None,
                name: "Qwen2.5-7B".to_string(),
                engine: "llamacpp".to_string(),
                file_path: Some("/models/qwen.gguf".to_string()),
                mmproj_path: None,
                size_bytes: 4_200_000_000,
                supports_vision: false,
                supports_native_tools: true,
                is_uncensored: false,
            })
            .expect("upsert model");
        assert_eq!(db.list_local_models().expect("list models").len(), 1);
        db.delete_local_model(&model.id).expect("delete model");
        assert!(db.list_local_models().expect("list models").is_empty());

        let ws = db
            .upsert_workspace(WorkspaceInput {
                id: None,
                name: "Kiln".to_string(),
                path: "C:/projects/kiln".to_string(),
            })
            .expect("upsert workspace");
        assert_eq!(db.list_workspaces().expect("list workspaces").len(), 1);
        assert_eq!(ws.path, "C:/projects/kiln");

        let mcp = db
            .upsert_mcp_server(McpServerInput {
                id: None,
                name: "filesystem".to_string(),
                command: "npx".to_string(),
                args_json: "[\"-y\",\"@modelcontextprotocol/server-filesystem\"]".to_string(),
                env_json: "{}".to_string(),
                enabled: true,
            })
            .expect("upsert mcp");
        assert_eq!(db.list_mcp_servers().expect("list mcp").len(), 1);
        db.delete_mcp_server(&mcp.id).expect("delete mcp");
        assert!(db.list_mcp_servers().expect("list mcp").is_empty());
    }

    #[test]
    fn chat_project_roundtrip_preserves_threads_messages_and_workspace() {
        let db = Database::open_in_memory().unwrap();
        let ws = db.upsert_workspace(WorkspaceInput {
            id: None, name: "Workspace".into(), path: "example".into(),
        }).unwrap();
        let project = db.save_chat_project(None, "Kiln").unwrap();
        assert!(db.save_chat_project(None, " kiln ").is_err());
        let all = db.list_chat_projects().unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|p| p.id == ws.id && !p.managed));
        let thread = db.create_thread(CreateThreadInput {
            title: "New Chat".into(), mode: "chat".into(),
            workspace_id: None, model_id: None, persona_id: None,
        }).unwrap();
        db.insert_message(InsertMessageInput {
            thread_id: thread.id.clone(), role: "user".into(), content: "Periksa   desain Kiln".into(),
            thinking: None, attachments_json: None, tool_calls_json: None, tokens_per_sec: None,
        }).unwrap();
        assert_eq!(db.list_threads().unwrap()[0].title, "Periksa desain Kiln");
        db.move_thread(&thread.id, Some(&project.id)).unwrap();
        db.save_chat_project(Some(project.id.clone()), "Proyek baru").unwrap();
        assert!(db.move_thread(&thread.id, Some("invalid")).is_err());
        assert_eq!(db.list_threads().unwrap()[0].workspace_id.as_ref(), Some(&project.id));
        db.delete_chat_project(&project.id).unwrap();
        assert!(db.list_threads().unwrap()[0].workspace_id.is_none());
        assert_eq!(db.list_messages(&thread.id).unwrap().len(), 1);
        db.move_thread(&thread.id, Some(&ws.id)).unwrap();
        assert!(db.delete_chat_project(&ws.id).is_err());
        assert_eq!(db.list_workspaces().unwrap().len(), 1);
        db.move_thread(&thread.id, None).unwrap();
    }

    #[test]
    fn test_thread_and_message_crud() {
        let db = Database::open_in_memory().expect("open in-memory db");

        let thread = db
            .create_thread(CreateThreadInput {
                title: "Initial chat".to_string(),
                mode: "chat".to_string(),
                workspace_id: None,
                model_id: Some("qwen2.5:7b".to_string()),
                persona_id: None,
            })
            .expect("create thread");

        db.rename_thread(&thread.id, "Renamed chat")
            .expect("rename thread");
        let threads = db.list_threads().expect("list threads");
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "Renamed chat");

        let user_msg = db
            .insert_message(InsertMessageInput {
                thread_id: thread.id.clone(),
                role: "user".to_string(),
                content: "Explain Rust ownership.".to_string(),
                thinking: None,
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: None,
            })
            .expect("insert user msg");

        let assistant_msg = db
            .insert_message(InsertMessageInput {
                thread_id: thread.id.clone(),
                role: "assistant".to_string(),
                content: "Each value in Rust has a single owner.".to_string(),
                thinking: Some("Break down ownership rules concisely.".to_string()),
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: Some(42.5),
            })
            .expect("insert assistant msg");

        let messages = db.list_messages(&thread.id).expect("list messages");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].id, user_msg.id);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[1].id, assistant_msg.id);
        assert_eq!(
            messages[1].thinking.as_deref(),
            Some("Break down ownership rules concisely.")
        );
        assert_eq!(messages[1].tokens_per_sec, Some(42.5));

        db.delete_thread(&thread.id).expect("delete thread");
        assert!(db.list_threads().expect("list threads").is_empty());
        assert!(db
            .list_messages(&thread.id)
            .expect("list messages after cascade")
            .is_empty());
    }

    #[test]
    fn test_fts5_bm25_document_retrieval() {
        let db = Database::open_in_memory().expect("open in-memory db");

        let thread = db
            .create_thread(CreateThreadInput {
                title: "PDF Q&A".to_string(),
                mode: "chat".to_string(),
                workspace_id: None,
                model_id: None,
                persona_id: None,
            })
            .expect("create thread");

        let chunks = vec![
            "Quarterly revenue summary and hiring plan for Q3.".to_string(),
            "HTTP client configuration: set request timeout to 30s and exponential retry backoff up to 3 attempts.".to_string(),
            "Note on timeout thresholds for background health checks.".to_string(),
        ];

        let doc = db
            .index_document(&thread.id, "architecture.pdf", "application/pdf", &chunks)
            .expect("index document");
        assert_eq!(doc.filename, "architecture.pdf");
        assert!(doc.char_count > 0);

        let matches = db
            .search_doc_chunks(&thread.id, "timeout retry", 5)
            .expect("search chunks");
        assert_eq!(matches.len(), 2);
        // Chunk 1 matches both terms and must rank first via BM25; unrelated chunk 0 is excluded.
        assert_eq!(matches[0].chunk_index, 1);
        assert!(matches[0].content.contains("timeout"));
        assert!(matches[0].content.contains("retry"));
        assert_eq!(matches[1].chunk_index, 2);

        // Punctuation must be safely escaped without FTS5 syntax errors.
        let punctuated = db
            .search_doc_chunks(&thread.id, "timeout/retry?", 5)
            .expect("search chunks with punctuation");
        assert_eq!(punctuated.len(), 2);
        assert_eq!(punctuated[0].chunk_index, 1);

        // Unrelated query returns empty.
        let empty = db
            .search_doc_chunks(&thread.id, "kubernetes helm", 5)
            .expect("search unrelated");
        assert!(empty.is_empty());

        // Punctuation-only query returns empty without error.
        let punct_only = db
            .search_doc_chunks(&thread.id, "??? / ***", 5)
            .expect("search punctuation only");
        assert!(punct_only.is_empty());

        // Deleting the thread cascades document chunks and keeps FTS5 index clean.
        db.delete_thread(&thread.id).expect("delete thread");
        let after_delete = db
            .search_doc_chunks(&thread.id, "timeout retry", 5)
            .expect("search after thread delete");
        assert!(after_delete.is_empty());
    }

    #[test]
    fn test_file_open_enables_wal_and_persists() {
        let dir = std::env::temp_dir().join(format!("kiln-db-test-{}", Uuid::new_v4()));
        let db_path = dir.join("kiln.db");

        {
            let db = Database::open(&db_path).expect("open file-backed db");
            let mode: String = db
                .lock()
                .expect("lock")
                .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
                .expect("query journal_mode");
            assert_eq!(mode.to_lowercase(), "wal");
            db.set_setting("offline_mode", "true").expect("set setting");
        }

        {
            let db = Database::open(&db_path).expect("reopen file-backed db");
            assert_eq!(
                db.get_setting("offline_mode").expect("get setting"),
                Some("true".to_string())
            );
            // Re-opening must not duplicate default personas.
            assert_eq!(db.list_personas().expect("list personas").len(), 4);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_studio_generations_and_characters_crud() {
        let db = Database::open_in_memory().expect("open in-memory db");

        let img_gen = db
            .insert_studio_generation(InsertStudioGenerationInput {
                id: None,
                lane: "image".to_string(),
                prompt: "warm ceramic studio mug on oak table".to_string(),
                negative_prompt: Some("blurry, watermark".to_string()),
                model_name: "juggernaut-xl-v9".to_string(),
                loras_json: "[]".to_string(),
                params_json: r#"{"steps":25,"cfg":6.5}"#.to_string(),
                output_path: "C:/kiln/outputs/mug.png".to_string(),
                mime_type: "image/png".to_string(),
                seed: Some(424242),
            })
            .expect("insert image generation");

        let vid_gen = db
            .insert_studio_generation(InsertStudioGenerationInput {
                id: None,
                lane: "video".to_string(),
                prompt: "steam rising gently from ceramic mug".to_string(),
                negative_prompt: None,
                model_name: "animatediff-lightning-4step".to_string(),
                loras_json: "[]".to_string(),
                params_json: r#"{"fps":8,"frames":16}"#.to_string(),
                output_path: "C:/kiln/outputs/mug.mp4".to_string(),
                mime_type: "video/mp4".to_string(),
                seed: Some(99),
            })
            .expect("insert video generation");

        let all_gens = db.list_studio_generations(None).expect("list all gens");
        assert_eq!(all_gens.len(), 2);

        let image_only = db
            .list_studio_generations(Some("image"))
            .expect("list image gens");
        assert_eq!(image_only.len(), 1);
        assert_eq!(image_only[0].id, img_gen.id);
        assert_eq!(image_only[0].seed, Some(424242));

        let deleted_path = db
            .delete_studio_generation(&img_gen.id)
            .expect("delete image gen");
        assert_eq!(deleted_path.as_deref(), Some("C:/kiln/outputs/mug.png"));
        assert_eq!(
            db.delete_studio_generation("nonexistent-id")
                .expect("delete missing gen"),
            None
        );

        let remaining = db
            .list_studio_generations(None)
            .expect("list remaining gens");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, vid_gen.id);

        let character = db
            .upsert_studio_character(UpsertStudioCharacterInput {
                id: None,
                name: "Sora".to_string(),
                trigger_word: "sora_char".to_string(),
                base_model: "juggernaut-xl-v9".to_string(),
                lora_path: "C:/kiln/comfyui/models/loras/sora_char.safetensors".to_string(),
                sample_image_path: Some("C:/kiln/outputs/sora_sample.png".to_string()),
                status: "ready".to_string(),
            })
            .expect("insert character");

        let updated = db
            .upsert_studio_character(UpsertStudioCharacterInput {
                id: Some(character.id.clone()),
                name: "Sora v2".to_string(),
                trigger_word: "sora_char".to_string(),
                base_model: "juggernaut-xl-v9".to_string(),
                lora_path: "C:/kiln/comfyui/models/loras/sora_v2.safetensors".to_string(),
                sample_image_path: None,
                status: "ready".to_string(),
            })
            .expect("update character");
        assert_eq!(updated.id, character.id);
        assert_eq!(updated.name, "Sora v2");

        let chars = db.list_studio_characters().expect("list characters");
        assert_eq!(chars.len(), 1);
        assert_eq!(chars[0].name, "Sora v2");

        db.delete_studio_character(&character.id)
            .expect("delete character");
        assert!(db
            .list_studio_characters()
            .expect("list characters after delete")
            .is_empty());
    }

    #[test]
    fn test_v25_power_suite_tables_crud() {
        let db = Database::open_in_memory().expect("open in-memory db");

        // 1. memories
        let mem = db
            .upsert_memory(UpsertMemoryInput {
                id: None,
                content: "User prefers concise Rust answers".to_string(),
                category: "preference".to_string(),
                enabled: true,
            })
            .expect("insert memory");
        assert_eq!(db.list_memories().expect("list memories").len(), 1);
        let mem_updated = db
            .upsert_memory(UpsertMemoryInput {
                id: Some(mem.id.clone()),
                content: "User prefers concise Rust and TypeScript answers".to_string(),
                category: "preference".to_string(),
                enabled: false,
            })
            .expect("update memory");
        assert_eq!(mem_updated.id, mem.id);
        assert!(!mem_updated.enabled);
        db.delete_memory(&mem.id).expect("delete memory");
        assert!(db.list_memories().expect("list memories after delete").is_empty());

        // 2. allowed_commands
        let cmd = db
            .add_allowed_command("cargo test")
            .expect("add allowed command");
        assert_eq!(cmd.prefix, "cargo test");
        assert_eq!(db.list_allowed_commands().expect("list allowed commands").len(), 1);
        db.delete_allowed_command(&cmd.id)
            .expect("delete allowed command");
        assert!(db
            .list_allowed_commands()
            .expect("list allowed commands after delete")
            .is_empty());

        // 3. agent_changes
        let change = db
            .insert_agent_change(InsertAgentChangeInput {
                workspace_path: "C:/repo".to_string(),
                file_path: "src/main.rs".to_string(),
                summary: "Updated CLI flags".to_string(),
            })
            .expect("insert agent change");
        assert_eq!(change.file_path, "src/main.rs");
        assert_eq!(
            db.list_agent_changes(Some("C:/repo"))
                .expect("list agent changes")
                .len(),
            1
        );
        db.clear_agent_changes(Some("C:/repo"))
            .expect("clear agent changes");
        assert!(db
            .list_agent_changes(None)
            .expect("list agent changes after clear")
            .is_empty());

        // 4. watchers
        let watcher = db
            .upsert_watcher(UpsertWatcherInput {
                id: None,
                name: "Nightly test check".to_string(),
                prompt: "Run cargo test and summarize failures".to_string(),
                workspace_path: Some("C:/repo".to_string()),
                interval_minutes: 60,
                enabled: true,
            })
            .expect("insert watcher");
        assert_eq!(db.list_watchers().expect("list watchers").len(), 1);
        db.update_watcher_run(&watcher.id, "All 42 tests passed")
            .expect("update watcher run");
        let watchers_after = db.list_watchers().expect("list watchers after run");
        assert_eq!(
            watchers_after[0].last_output.as_deref(),
            Some("All 42 tests passed")
        );
        assert!(watchers_after[0].last_run_at.is_some());
        db.delete_watcher(&watcher.id).expect("delete watcher");
        assert!(db.list_watchers().expect("list watchers after delete").is_empty());

        // 5. agent_skills
        let skill = db
            .upsert_agent_skill(UpsertAgentSkillInput {
                id: None,
                name: "rust-review".to_string(),
                description: "Audit Rust unsafe blocks".to_string(),
                content: "Check all unsafe blocks for invariants.".to_string(),
                enabled: true,
            })
            .expect("insert agent skill");
        assert_eq!(db.list_agent_skills().expect("list agent skills").len(), 1);
        db.delete_agent_skill(&skill.id).expect("delete agent skill");
        assert!(db
            .list_agent_skills()
            .expect("list agent skills after delete")
            .is_empty());

        // 6. sub_agents
        let sub = db
            .upsert_sub_agent(UpsertSubAgentInput {
                id: None,
                name: "Test Writer".to_string(),
                description: "Writes unit tests".to_string(),
                model_id: Some("qwen3-coder-8b".to_string()),
                system_prompt: "Write focused unit tests.".to_string(),
                enabled: true,
            })
            .expect("insert sub agent");
        assert_eq!(db.list_sub_agents().expect("list sub agents").len(), 1);
        db.delete_sub_agent(&sub.id).expect("delete sub agent");
        assert!(db
            .list_sub_agents()
            .expect("list sub agents after delete")
            .is_empty());

        // 7. benchmark_runs
        let bench = db
            .insert_benchmark_run(InsertBenchmarkRunInput {
                model_id: "qwen3-coder-8b".to_string(),
                engine: "kilnEngine".to_string(),
                prompt_name: "Short reasoning".to_string(),
                ttft_ms: 185.4,
                tokens_per_sec: 48.2,
                total_tokens: 256,
                peak_vram_mb: Some(5120),
            })
            .expect("insert benchmark run");
        assert_eq!(db.list_benchmark_runs().expect("list benchmark runs").len(), 1);
        assert_eq!(bench.total_tokens, 256);
        db.delete_benchmark_run(&bench.id)
            .expect("delete benchmark run");
        assert!(db
            .list_benchmark_runs()
            .expect("list benchmark runs after delete")
            .is_empty());
    }

    #[test]
    fn test_fork_thread_at_message_copies_up_to_target_only() {
        let db = Database::open_in_memory().expect("open in-memory db");

        let source = db
            .create_thread(CreateThreadInput {
                title: "Rust Architecture".to_string(),
                mode: "chat".to_string(),
                workspace_id: Some("ws-1".to_string()),
                model_id: Some("qwen3-8b".to_string()),
                persona_id: Some("persona-coding-partner".to_string()),
            })
            .expect("create source thread");

        let m1 = db
            .insert_message(InsertMessageInput {
                thread_id: source.id.clone(),
                role: "user".to_string(),
                content: "First question".to_string(),
                thinking: None,
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: None,
            })
            .expect("insert m1");

        let m2 = db
            .insert_message(InsertMessageInput {
                thread_id: source.id.clone(),
                role: "assistant".to_string(),
                content: "First answer".to_string(),
                thinking: Some("Reasoning step".to_string()),
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: Some(42.5),
            })
            .expect("insert m2");

        let _m3 = db
            .insert_message(InsertMessageInput {
                thread_id: source.id.clone(),
                role: "user".to_string(),
                content: "Later message that must not be in fork".to_string(),
                thinking: None,
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: None,
            })
            .expect("insert m3");

        let forked = db
            .fork_thread_at_message(&source.id, &m2.id)
            .expect("fork at m2");

        assert_ne!(forked.id, source.id);
        assert_eq!(forked.title, "Rust Architecture (Fork)");
        assert_eq!(forked.mode, "chat");
        assert_eq!(forked.workspace_id.as_deref(), Some("ws-1"));
        assert_eq!(forked.model_id.as_deref(), Some("qwen3-8b"));
        assert_eq!(forked.persona_id.as_deref(), Some("persona-coding-partner"));

        let forked_msgs = db.list_messages(&forked.id).expect("list forked messages");
        assert_eq!(forked_msgs.len(), 2);
        assert_eq!(forked_msgs[0].role, "user");
        assert_eq!(forked_msgs[0].content, "First question");
        assert_ne!(forked_msgs[0].id, m1.id);
        assert_eq!(forked_msgs[1].role, "assistant");
        assert_eq!(forked_msgs[1].content, "First answer");
        assert_eq!(forked_msgs[1].thinking.as_deref(), Some("Reasoning step"));
        assert_eq!(forked_msgs[1].tokens_per_sec, Some(42.5));

        // Source thread remains intact with all 3 messages.
        assert_eq!(db.list_messages(&source.id).expect("source msgs").len(), 3);

        // Missing message returns error.
        assert!(db.fork_thread_at_message(&source.id, "nonexistent").is_err());
        // Missing thread returns error.
        assert!(db.fork_thread_at_message("nonexistent", &m1.id).is_err());
    }

    #[test]
    fn test_chat_backup_export_restore_and_idempotency() {
        let source_db = Database::open_in_memory().expect("open source db");

        let t1 = source_db
            .create_thread(CreateThreadInput {
                title: "Local LLM Setup".to_string(),
                mode: "chat".to_string(),
                workspace_id: None,
                model_id: Some("qwen3-8b".to_string()),
                persona_id: Some("persona-general-direct".to_string()),
            })
            .expect("create t1");

        let t2 = source_db
            .create_thread(CreateThreadInput {
                title: "Rust Refactor".to_string(),
                mode: "chat".to_string(),
                workspace_id: Some("ws-main".to_string()),
                model_id: None,
                persona_id: None,
            })
            .expect("create t2");

        source_db
            .insert_message(InsertMessageInput {
                thread_id: t1.id.clone(),
                role: "user".to_string(),
                content: "How much VRAM for 8B Q4?".to_string(),
                thinking: None,
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: None,
            })
            .expect("insert m1");

        source_db
            .insert_message(InsertMessageInput {
                thread_id: t1.id.clone(),
                role: "assistant".to_string(),
                content: "Around 5.5 GB with KV cache.".to_string(),
                thinking: Some("Estimate weights plus KV cache".to_string()),
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: Some(41.2),
            })
            .expect("insert m2");

        source_db
            .insert_message(InsertMessageInput {
                thread_id: t2.id.clone(),
                role: "user".to_string(),
                content: "Review db.rs backup code.".to_string(),
                thinking: None,
                attachments_json: None,
                tool_calls_json: None,
                tokens_per_sec: None,
            })
            .expect("insert m3");

        let backup_json = source_db.export_chat_backup().expect("export chat backup");
        let parsed: ChatBackupPayload =
            serde_json::from_str(&backup_json).expect("parse exported backup");
        assert_eq!(parsed.version, 1);
        assert_eq!(parsed.app, "Kiln");
        assert_eq!(parsed.threads.len(), 2);
        assert_eq!(parsed.messages.len(), 3);

        // Restore into a fresh DB that already has one existing thread.
        let target_db = Database::open_in_memory().expect("open target db");
        let existing = target_db
            .create_thread(CreateThreadInput {
                title: "Existing Chat".to_string(),
                mode: "chat".to_string(),
                workspace_id: None,
                model_id: None,
                persona_id: None,
            })
            .expect("create existing thread");

        let first = target_db
            .restore_chat_backup(&backup_json)
            .expect("first restore");
        assert_eq!(
            first,
            ChatBackupRestoreSummary {
                threads_restored: 2,
                messages_restored: 3,
                skipped: 0,
            }
        );

        assert_eq!(target_db.list_threads().expect("list threads").len(), 3);
        assert!(target_db.get_thread(&existing.id).expect("get existing").is_some());
        let restored_t1_msgs = target_db.list_messages(&t1.id).expect("list t1 msgs");
        assert_eq!(restored_t1_msgs.len(), 2);
        assert_eq!(
            restored_t1_msgs[1].thinking.as_deref(),
            Some("Estimate weights plus KV cache")
        );
        assert_eq!(restored_t1_msgs[1].tokens_per_sec, Some(41.2));

        // Re-importing the exact same backup must be idempotent with zero duplicates.
        let second = target_db
            .restore_chat_backup(&backup_json)
            .expect("second restore");
        assert_eq!(
            second,
            ChatBackupRestoreSummary {
                threads_restored: 0,
                messages_restored: 0,
                skipped: 5,
            }
        );
        assert_eq!(target_db.list_threads().expect("list threads again").len(), 3);
        assert_eq!(target_db.list_messages(&t1.id).expect("list t1 msgs again").len(), 2);

        // Invalid JSON and unsupported versions are rejected.
        assert!(target_db.restore_chat_backup("not json").is_err());
        assert!(target_db
            .restore_chat_backup(r#"{"version":99,"exportedAt":0,"app":"Kiln","threads":[],"messages":[]}"#)
            .is_err());
    }
}
