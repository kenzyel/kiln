use crate::agent::{McpToolBridge, McpToolSpec};
use crate::db::{Database, McpServerRecord};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::State;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_READ_SKIP_LINES: usize = 64;

struct ConnectedMcpServer {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

struct ServerEntry {
    name: String,
    tools: Vec<McpToolSpec>,
    conn: Arc<Mutex<ConnectedMcpServer>>,
}

impl ConnectedMcpServer {
    fn send_request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;

        let line = McpManager::build_jsonrpc_request(id, method, params);
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("failed to write MCP request '{method}': {e}"))?;

        self.read_response_for_id(id)
    }

    fn send_notification(&mut self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        let mut line = serde_json::to_string(&payload)
            .map_err(|e| format!("failed to serialize MCP notification '{method}': {e}"))?;
        line.push('\n');

        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("failed to write MCP notification '{method}': {e}"))
    }

    fn read_response_for_id(&mut self, expected_id: u64) -> Result<Value, String> {
        for _ in 0..MAX_READ_SKIP_LINES {
            let mut raw = String::new();
            let bytes = self
                .stdout
                .read_line(&mut raw)
                .map_err(|e| format!("failed to read MCP stdout: {e}"))?;
            if bytes == 0 {
                return Err("MCP server closed stdout unexpectedly".to_string());
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Skip server-initiated JSON-RPC notifications that have no matching id.
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                let id_matches = val
                    .get("id")
                    .and_then(Value::as_u64)
                    .map(|id| id == expected_id)
                    .unwrap_or(false);
                if val.get("id").is_none() || !id_matches {
                    continue;
                }
            }
            return McpManager::parse_jsonrpc_response(trimmed);
        }
        Err(format!(
            "timed out waiting for MCP JSON-RPC response id={expected_id}"
        ))
    }

    fn shutdown(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct McpManager {
    servers: Mutex<HashMap<String, ServerEntry>>,
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            servers: Mutex::new(HashMap::new()),
        }
    }

    pub fn build_jsonrpc_request(id: u64, method: &str, params: Value) -> String {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        format!("{payload}\n")
    }

    pub fn parse_jsonrpc_response(line: &str) -> Result<Value, String> {
        let trimmed = line.trim();
        let envelope: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("invalid MCP JSON-RPC response: {e}"))?;

        if let Some(err) = envelope.get("error") {
            let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32000);
            let message = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown MCP error");
            return Err(format!("MCP JSON-RPC error ({code}): {message}"));
        }

        envelope
            .get("result")
            .cloned()
            .ok_or_else(|| "MCP JSON-RPC response missing 'result' field".to_string())
    }

    pub fn connect_server(&self, cfg: &McpServerRecord) -> Result<Vec<McpToolSpec>, String> {
        let command_str = cfg.command.trim();
        if command_str.is_empty() {
            return Err("MCP server command cannot be empty".to_string());
        }

        let args: Vec<String> = if cfg.args_json.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(&cfg.args_json)
                .map_err(|e| format!("invalid args JSON for MCP server '{}': {e}", cfg.name))?
        };

        let env_map: HashMap<String, String> = if cfg.env_json.trim().is_empty() {
            HashMap::new()
        } else {
            serde_json::from_str(&cfg.env_json)
                .map_err(|e| format!("invalid env JSON for MCP server '{}': {e}", cfg.name))?
        };

        self.disconnect_server(&cfg.id);

        let mut cmd = Command::new(command_str);
        cmd.args(&args)
            .envs(&env_map)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn MCP server '{}': {e}", cfg.name))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("failed to open stdin for MCP server '{}'", cfg.name))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| format!("failed to open stdout for MCP server '{}'", cfg.name))?;

        let mut conn = ConnectedMcpServer {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
        };

        let init_result = conn.send_request(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {
                    "name": "kiln",
                    "version": "0.1.0"
                }
            }),
        );
        if let Err(err) = init_result {
            conn.shutdown();
            return Err(err);
        }

        if let Err(err) = conn.send_notification("notifications/initialized", json!({})) {
            conn.shutdown();
            return Err(err);
        }

        let tools_res = match conn.send_request("tools/list", json!({})) {
            Ok(val) => val,
            Err(err) => {
                conn.shutdown();
                return Err(err);
            }
        };

        let tools = parse_tools_list(&cfg.name, &tools_res);
        let entry = ServerEntry {
            name: cfg.name.clone(),
            tools: tools.clone(),
            conn: Arc::new(Mutex::new(conn)),
        };

        let prev = if let Ok(mut guard) = self.servers.lock() {
            guard.insert(cfg.id.clone(), entry)
        } else {
            None
        };
        if let Some(prev_entry) = prev {
            if let Ok(mut prev_conn) = prev_entry.conn.lock() {
                prev_conn.shutdown();
            }
        }

        Ok(tools)
    }

    pub fn disconnect_server(&self, id: &str) {
        let removed = self
            .servers
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(id));
        if let Some(entry) = removed {
            if let Ok(mut conn) = entry.conn.lock() {
                conn.shutdown();
            }
        }
    }

    pub fn disconnect_all(&self) {
        let entries: Vec<ServerEntry> = self
            .servers
            .lock()
            .ok()
            .map(|mut guard| guard.drain().map(|(_, entry)| entry).collect())
            .unwrap_or_default();
        for entry in entries {
            if let Ok(mut conn) = entry.conn.lock() {
                conn.shutdown();
            }
        }
    }

    pub fn list_connected_tools(&self) -> Vec<McpToolSpec> {
        let Ok(guard) = self.servers.lock() else {
            return Vec::new();
        };
        let mut all = Vec::new();
        for entry in guard.values() {
            all.extend(entry.tools.iter().cloned());
        }
        all
    }
}

impl Default for McpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for McpManager {
    fn drop(&mut self) {
        self.disconnect_all();
    }
}

impl McpToolBridge for McpManager {
    fn list_tools(&self) -> Vec<McpToolSpec> {
        self.list_connected_tools()
    }

    fn call_tool(&self, server: &str, name: &str, args: Value) -> Result<String, String> {
        // Release the global map lock before blocking on per-server stdio I/O.
        let server_conn = {
            let guard = self
                .servers
                .lock()
                .map_err(|e| format!("MCP manager lock poisoned: {e}"))?;
            guard
                .iter()
                .find(|(id, entry)| entry.name == server || id.as_str() == server)
                .map(|(_, entry)| Arc::clone(&entry.conn))
                .ok_or_else(|| format!("MCP server '{server}' is not connected"))?
        };

        let mut conn = server_conn
            .lock()
            .map_err(|e| format!("MCP server '{server}' lock poisoned: {e}"))?;

        let result = conn.send_request(
            "tools/call",
            json!({
                "name": name,
                "arguments": args
            }),
        )?;

        let is_error = result
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let text = extract_tool_call_text(&result);
        if is_error {
            Err(text)
        } else {
            Ok(text)
        }
    }
}

fn parse_tools_list(server_name: &str, result: &Value) -> Vec<McpToolSpec> {
    let Some(items) = result.get("tools").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.trim();
            if name.is_empty() {
                return None;
            }
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let input_schema = item
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            Some(McpToolSpec {
                server: server_name.to_string(),
                name: name.to_string(),
                description,
                input_schema,
            })
        })
        .collect()
}

fn extract_tool_call_text(result: &Value) -> String {
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        let parts: Vec<String> = content
            .iter()
            .filter_map(|item| {
                item.get("text")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| serde_json::to_string(item).ok())
            })
            .collect();
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
}

pub fn build_jsonrpc_request(id: u64, method: &str, params: Value) -> String {
    McpManager::build_jsonrpc_request(id, method, params)
}

pub fn parse_jsonrpc_response(line: &str) -> Result<Value, String> {
    McpManager::parse_jsonrpc_response(line)
}

#[tauri::command]
pub async fn mcp_test_and_connect(
    id: String,
    db: State<'_, Database>,
    manager: State<'_, Arc<McpManager>>,
) -> Result<Vec<McpToolSpec>, String> {
    let cfg = db
        .get_mcp_server(&id)?
        .ok_or_else(|| format!("MCP server '{id}' not found"))?;
    let mgr = Arc::clone(&manager);
    tauri::async_runtime::spawn_blocking(move || mgr.connect_server(&cfg))
        .await
        .map_err(|e| format!("MCP connect task failed: {e}"))?
}

#[tauri::command]
pub fn mcp_disconnect(id: String, manager: State<'_, Arc<McpManager>>) {
    manager.disconnect_server(&id);
}

#[tauri::command]
pub fn mcp_list_tools(manager: State<'_, Arc<McpManager>>) -> Vec<McpToolSpec> {
    manager.list_connected_tools()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_mcp_jsonrpc_framing() {
        let init_req = build_jsonrpc_request(
            1,
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "kiln", "version": "0.1.0" }
            }),
        );
        assert!(init_req.ends_with('\n'));
        let init_val: Value = serde_json::from_str(init_req.trim()).expect("valid JSON");
        assert_eq!(init_val["jsonrpc"], "2.0");
        assert_eq!(init_val["id"], 1);
        assert_eq!(init_val["method"], "initialize");
        assert_eq!(init_val["params"]["clientInfo"]["name"], "kiln");

        let list_req = build_jsonrpc_request(2, "tools/list", json!({}));
        let list_val: Value = serde_json::from_str(list_req.trim()).expect("valid JSON");
        assert_eq!(list_val["id"], 2);
        assert_eq!(list_val["method"], "tools/list");

        let ok_line = r#"{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","description":"Echo text","inputSchema":{"type":"object"}}]}}"#;
        let parsed = parse_jsonrpc_response(ok_line).expect("should parse ok result");
        assert_eq!(parsed["tools"][0]["name"], "echo");

        let specs = parse_tools_list("demo", &parsed);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].server, "demo");
        assert_eq!(specs[0].name, "echo");

        let err_line =
            r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"Method not found"}}"#;
        let err = parse_jsonrpc_response(err_line).expect_err("should fail on JSON-RPC error");
        assert!(err.contains("Method not found"));
        assert!(err.contains("-32601"));
    }
}
