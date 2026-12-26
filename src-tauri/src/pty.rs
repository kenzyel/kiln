use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, BufReader};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommandResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub session_id: String,
    pub data: String,
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

pub struct PtyManager {
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn spawn_session(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        on_output: impl Fn(String, String) + Send + 'static,
    ) -> Result<String, String> {
        if !cwd.is_dir() {
            return Err(format!(
                "Workspace directory does not exist: {}",
                cwd.display()
            ));
        }

        let safe_cols = cols.max(2);
        let safe_rows = rows.max(2);

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: safe_rows,
                cols: safe_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

        #[cfg(windows)]
        let mut cmd = {
            let mut builder = CommandBuilder::new("powershell.exe");
            builder.args(["-NoLogo", "-NoProfile"]);
            builder
        };

        #[cfg(not(windows))]
        let mut cmd = {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
            CommandBuilder::new(shell)
        };

        cmd.cwd(cwd);

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell process: {e}"))?;
        let killer = child.clone_killer();

        // Drop slave handle immediately so reader observes EOF once the child exits.
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to take PTY writer: {e}"))?;

        let session_id = Uuid::new_v4().to_string();
        let session = PtySession {
            master: pair.master,
            writer,
            child,
            killer,
        };

        {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "PTY session lock poisoned".to_string())?;
            guard.insert(session_id.clone(), session);
        }

        let sid_for_thread = session_id.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending_utf8 = Vec::<u8>::new();

            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        pending_utf8.extend_from_slice(&buf[..n]);
                        let emitted = drain_valid_utf8(&mut pending_utf8);
                        if !emitted.is_empty() {
                            on_output(sid_for_thread.clone(), emitted);
                        }
                    }
                    Err(_) => break,
                }
            }

            if !pending_utf8.is_empty() {
                let tail = String::from_utf8_lossy(&pending_utf8).into_owned();
                if !tail.is_empty() {
                    on_output(sid_for_thread, tail);
                }
            }
        });

        Ok(session_id)
    }

    pub fn write_input(&self, session_id: &str, data: &str) -> Result<(), String> {
        let mut guard = self
            .sessions
            .lock()
            .map_err(|_| "PTY session lock poisoned".to_string())?;
        let session = guard
            .get_mut(session_id)
            .ok_or_else(|| format!("PTY session not found: {session_id}"))?;
        session
            .writer
            .write_all(data.as_bytes())
            .map_err(|e| format!("Failed to write to PTY: {e}"))?;
        session
            .writer
            .flush()
            .map_err(|e| format!("Failed to flush PTY: {e}"))?;
        Ok(())
    }

    pub fn resize_session(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let guard = self
            .sessions
            .lock()
            .map_err(|_| "PTY session lock poisoned".to_string())?;
        let session = guard
            .get(session_id)
            .ok_or_else(|| format!("PTY session not found: {session_id}"))?;
        session
            .master
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to resize PTY: {e}"))?;
        Ok(())
    }

    pub fn kill_session(&self, session_id: &str) -> Result<(), String> {
        let removed = {
            let mut guard = self
                .sessions
                .lock()
                .map_err(|_| "PTY session lock poisoned".to_string())?;
            guard.remove(session_id)
        };

        if let Some(session) = removed {
            terminate_session(session);
            Ok(())
        } else {
            Err(format!("PTY session not found: {session_id}"))
        }
    }

    pub fn kill_all(&self) {
        let drained: Vec<PtySession> = match self.sessions.lock() {
            Ok(mut guard) => guard.drain().map(|(_, s)| s).collect(),
            Err(poisoned) => poisoned.into_inner().drain().map(|(_, s)| s).collect(),
        };

        for session in drained {
            terminate_session(session);
        }
    }

    pub fn active_count(&self) -> usize {
        match self.sessions.lock() {
            Ok(guard) => guard.len(),
            Err(poisoned) => poisoned.into_inner().len(),
        }
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn terminate_session(mut session: PtySession) {
    let _ = session.killer.kill();
    let _ = session.child.kill();
    drop(session.writer);
    drop(session.master);
    drop(session.child);
}

/// Decodes valid UTF-8 chunks while retaining trailing incomplete multibyte sequences.
fn drain_valid_utf8(pending: &mut Vec<u8>) -> String {
    let mut output = String::new();
    while !pending.is_empty() {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                output.push_str(valid);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(prefix) = std::str::from_utf8(&pending[..valid_up_to]) {
                        output.push_str(prefix);
                    }
                    pending.drain(..valid_up_to);
                }

                match err.error_len() {
                    Some(invalid_len) => {
                        output.push('\u{FFFD}');
                        pending.drain(..invalid_len);
                    }
                    None => {
                        // Incomplete multi-byte sequence at end of chunk; wait for next read.
                        break;
                    }
                }
            }
        }
    }
    output
}

/// Finds Git Bash on Windows (never WSL `system32\bash.exe`, which fails without a WSL distro).
#[cfg(windows)]
pub fn find_git_bash() -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = vec![
        std::path::PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"),
        std::path::PathBuf::from(r"C:\Program Files\Git\usr\bin\bash.exe"),
        std::path::PathBuf::from(r"C:\Program Files (x86)\Git\bin\bash.exe"),
    ];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(std::path::PathBuf::from(local).join(r"Programs\Git\bin\bash.exe"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Detects whether a command uses POSIX/bash-specific syntax that fails in Windows PowerShell 5.1.
pub fn looks_like_posix_bash(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.contains("/dev/null")
        || trimmed.contains("pwd -P")
        || trimmed.contains("pwd -L")
        || trimmed.contains("mkdir -p")
        || trimmed.contains("rm -rf")
        || trimmed.contains("<<'EOF'")
        || trimmed.contains("<<\"EOF\"")
        || trimmed.contains("<<EOF")
        || trimmed.contains("|| ")
        || trimmed.contains("if [")
        || trimmed.contains("[[ ")
        || trimmed.contains("; fi")
        || trimmed.contains("; done")
        || trimmed.starts_with("export ")
        || trimmed.contains("; export ")
        || trimmed.contains("&& export ")
    {
        return true;
    }

    // Detect POSIX inline env assignment like `GIT_DIR=... cmd` or `FOO=bar` at start.
    if let Some(eq_idx) = trimmed.find('=') {
        let lhs = &trimmed[..eq_idx];
        if !lhs.is_empty()
            && !lhs.starts_with('$')
            && lhs
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
            && lhs.chars().next().map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false)
        {
            return true;
        }
    }

    false
}

fn replace_unquoted_token(input: &str, needle: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_single = false;
    let mut in_double = false;
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\'' && !in_double {
            in_single = !in_single;
            out.push('\'');
            i += 1;
            continue;
        }
        if b == b'"' && !in_single {
            in_double = !in_double;
            out.push('"');
            i += 1;
            continue;
        }
        if !in_single && !in_double && input[i..].starts_with(needle) {
            out.push_str(replacement);
            i += needle.len();
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Translates POSIX-style unquoted `&&` / `||` command chaining and `/dev/null`
/// redirects into Windows PowerShell 5.1 compatible syntax.
pub fn translate_powershell_chaining(command: &str) -> String {
    let normalized = replace_unquoted_token(command, "2>/dev/null", "2>$null");
    let normalized = replace_unquoted_token(&normalized, "1>/dev/null", ">$null");
    let normalized = replace_unquoted_token(&normalized, ">/dev/null", ">$null");
    let normalized = replace_unquoted_token(&normalized, "pwd -P", "(Get-Location).Path");

    let mut segments: Vec<(Option<&'static str>, String)> = Vec::new();
    let mut current = String::new();
    let mut next_op: Option<&'static str> = None;
    let mut in_single = false;
    let mut in_double = false;
    let chars: Vec<char> = normalized.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\'' && !in_double {
            in_single = !in_single;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            current.push(ch);
            i += 1;
            continue;
        }
        if !in_single && !in_double && i + 1 < chars.len() {
            let op = if ch == '&' && chars[i + 1] == '&' {
                Some("&&")
            } else if ch == '|' && chars[i + 1] == '|' {
                Some("||")
            } else {
                None
            };
            if let Some(op_str) = op {
                let trimmed = current.trim();
                if !trimmed.is_empty() {
                    segments.push((next_op, trimmed.to_string()));
                }
                next_op = Some(op_str);
                current.clear();
                i += 2;
                continue;
            }
        }
        current.push(ch);
        i += 1;
    }

    let tail = current.trim();
    if !tail.is_empty() {
        segments.push((next_op, tail.to_string()));
    }

    if segments.len() <= 1 {
        return normalized;
    }

    let mut out = segments[0].1.clone();
    let mut open_braces = 0usize;
    for (op, part) in &segments[1..] {
        match *op {
            Some("||") => out.push_str("; if (-not $?) { "),
            _ => out.push_str("; if ($?) { "),
        }
        out.push_str(part);
        open_braces += 1;
    }
    for _ in 0..open_braces {
        out.push_str(" }");
    }
    out
}

pub async fn run_agent_command(
    cwd: &Path,
    command: &str,
    on_line: impl Fn(String) + Send + Sync + 'static,
) -> Result<AgentCommandResult, String> {
    if !cwd.is_dir() {
        return Err(format!(
            "Workspace directory does not exist: {}",
            cwd.display()
        ));
    }

    #[cfg(windows)]
    let mut cmd = {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if looks_like_posix_bash(command) {
            if let Some(bash_path) = find_git_bash() {
                let mut builder = tokio::process::Command::new(bash_path);
                builder.args(["-c", command]).creation_flags(CREATE_NO_WINDOW);
                builder
            } else {
                let ps_command = translate_powershell_chaining(command);
                let mut builder = tokio::process::Command::new("powershell.exe");
                builder
                    .args([
                        "-NoLogo",
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        &ps_command,
                    ])
                    .creation_flags(CREATE_NO_WINDOW);
                builder
            }
        } else {
            let ps_command = translate_powershell_chaining(command);
            let mut builder = tokio::process::Command::new("powershell.exe");
            builder
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &ps_command,
                ])
                .creation_flags(CREATE_NO_WINDOW);
            builder
        }
    };

    #[cfg(not(windows))]
    let mut cmd = {
        let mut builder = tokio::process::Command::new("sh");
        builder.args(["-c", command]);
        builder
    };

    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn agent command: {e}"))?;

    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture agent command stdout".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture agent command stderr".to_string())?;

    let callback: Arc<dyn Fn(String) + Send + Sync> = Arc::new(on_line);

    let cb_out = Arc::clone(&callback);
    let stdout_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stdout_pipe);
        let mut collected = String::new();
        let mut line_buf = Vec::<u8>::new();
        loop {
            line_buf.clear();
            match reader.read_until(b'\n', &mut line_buf).await {
                Ok(0) => break,
                Ok(_) => {
                    let raw = String::from_utf8_lossy(&line_buf);
                    collected.push_str(&raw);
                    let trimmed = raw.trim_end_matches(&['\r', '\n'][..]).to_string();
                    cb_out(trimmed);
                }
                Err(_) => break,
            }
        }
        collected
    });

    let cb_err = Arc::clone(&callback);
    let stderr_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr_pipe);
        let mut collected = String::new();
        let mut line_buf = Vec::<u8>::new();
        loop {
            line_buf.clear();
            match reader.read_until(b'\n', &mut line_buf).await {
                Ok(0) => break,
                Ok(_) => {
                    let raw = String::from_utf8_lossy(&line_buf);
                    collected.push_str(&raw);
                    let trimmed = raw.trim_end_matches(&['\r', '\n'][..]).to_string();
                    cb_err(trimmed);
                }
                Err(_) => break,
            }
        }
        collected
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed while waiting for agent command: {e}"))?;

    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    let exit_code = status.code().unwrap_or(-1);

    Ok(AgentCommandResult {
        stdout,
        stderr,
        exit_code,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    #[test]
    fn test_pty_spawn_write_and_kill_cleanup() {
        let manager = PtyManager::new();
        let collected = Arc::new(Mutex::new(String::new()));
        let collected_clone = Arc::clone(&collected);

        let session_id = manager
            .spawn_session(&std::env::temp_dir(), 80, 24, move |_sid, chunk| {
                if let Ok(mut buf) = collected_clone.lock() {
                    buf.push_str(&chunk);
                }
            })
            .expect("spawn_session should succeed");

        assert_eq!(manager.active_count(), 1);

        manager
            .write_input(&session_id, "echo KILN_PTY_OK\r\n")
            .expect("write_input should succeed");

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut found = false;
        while Instant::now() < deadline {
            if let Ok(buf) = collected.lock() {
                if buf.contains("KILN_PTY_OK") {
                    found = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        manager.kill_all();
        assert!(
            found,
            "expected KILN_PTY_OK in PTY output, got: {:?}",
            collected.lock().map(|b| b.clone()).unwrap_or_default()
        );
        assert_eq!(manager.active_count(), 0);
    }

    #[tokio::test]
    async fn test_run_agent_command_captures_exit_code() {
        let lines = Arc::new(Mutex::new(Vec::<String>::new()));
        let lines_clone = Arc::clone(&lines);

        let result = run_agent_command(
            &std::env::temp_dir(),
            "echo KILN_AGENT_CMD",
            move |line| {
                if let Ok(mut guard) = lines_clone.lock() {
                    guard.push(line);
                }
            },
        )
        .await
        .expect("run_agent_command should succeed");

        assert_eq!(result.exit_code, 0);
        assert!(
            result.stdout.contains("KILN_AGENT_CMD"),
            "expected stdout to contain KILN_AGENT_CMD, got: {:?}",
            result.stdout
        );
        let streamed = lines.lock().expect("lock lines");
        assert!(
            streamed.iter().any(|l| l.contains("KILN_AGENT_CMD")),
            "expected streamed lines to contain KILN_AGENT_CMD, got: {:?}",
            *streamed
        );
    }

    #[test]
    fn test_translate_powershell_chaining_handles_unquoted_and_quoted_ampersands() {
        assert_eq!(translate_powershell_chaining("git status"), "git status");
        assert_eq!(
            translate_powershell_chaining("cd \"C:\\Users\\test\" && pwd"),
            "cd \"C:\\Users\\test\"; if ($?) { pwd }"
        );
        assert_eq!(
            translate_powershell_chaining("echo \"a && b\" && echo ok"),
            "echo \"a && b\"; if ($?) { echo ok }"
        );
        assert_eq!(
            translate_powershell_chaining("git status 2>/dev/null || echo fallback"),
            "git status 2>$null; if (-not $?) { echo fallback }"
        );
    }

    #[test]
    fn test_looks_like_posix_bash_detects_bash_idioms() {
        assert!(looks_like_posix_bash(
            r#"GIT_DIR=$(cd "$(git rev-parse --git-dir)" 2>/dev/null && pwd -P)"#
        ));
        assert!(looks_like_posix_bash("mkdir -p src/components"));
        assert!(!looks_like_posix_bash("cargo test --lib"));
        assert!(!looks_like_posix_bash("Get-ChildItem -Force"));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn test_run_agent_command_runs_posix_bash_when_git_bash_available() {
        if find_git_bash().is_none() {
            return;
        }
        let res = run_agent_command(
            &std::env::temp_dir(),
            "FOO=KILN_BASH_OK && echo \"$FOO\" 2>/dev/null && pwd -P",
            |_| {},
        )
        .await
        .expect("POSIX bash command should succeed via Git Bash");
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("KILN_BASH_OK"));
    }
}
