use crate::db::{Database, InsertAgentChangeInput};
use serde::{Deserialize, Serialize};
use std::process::Command;
use tauri::State;

pub const SETTING_COMPUTER_CONTROL_ENABLED: &str = "computer_control_enabled";
pub const SETTING_COMPUTER_CONTROL_ALLOWED_APPS: &str = "computer_control_allowed_apps";
pub const BLOCKED_WINDOWS_NOTE: &str =
    "Password managers, terminals, shells, and OS security or UAC dialogs are permanently blocked.";

const MAX_TYPE_TEXT_LEN: usize = 2000;

const BLOCKED_WINDOW_PATTERNS: &[&str] = &[
    // Password managers
    "1password",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "nordpass",
    "proton pass",
    "enpass",
    "credential manager",
    // Terminals and shells
    "powershell",
    "command prompt",
    "cmd.exe",
    "windows terminal",
    "git bash",
    "wsl",
    "mintty",
    "conhost",
    // Sensitive OS and credential dialogs
    "user account control",
    "uac",
    "windows security",
    "enter password",
    "sign in",
    "private key",
    "seed phrase",
];

const SENSITIVE_TEXT_MARKERS: &[&str] = &[
    "password=",
    "passwd=",
    "api_key=",
    "secret_key=",
    "-----begin private key-----",
    "-----begin rsa private key-----",
    "-----begin openssh private key-----",
];

fn default_mouse_button() -> String {
    "left".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ComputerAction {
    Click {
        x: i32,
        y: i32,
        #[serde(default = "default_mouse_button")]
        button: String,
    },
    DoubleClick {
        x: i32,
        y: i32,
    },
    Move {
        x: i32,
        y: i32,
    },
    Scroll {
        delta_y: i32,
    },
    TypeText {
        text: String,
    },
    Hotkey {
        keys: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComputerStatus {
    pub enabled: bool,
    pub allowed_apps: Vec<String>,
    pub active_window_title: String,
    pub blocked_windows_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComputerScreenshot {
    pub width: u32,
    pub height: u32,
    pub active_window_title: String,
    pub blocked: bool,
    pub base64_png: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComputerActionResult {
    pub ok: bool,
    pub summary: String,
    pub active_window_title: String,
}

pub fn describe_action(action: &ComputerAction) -> String {
    match action {
        ComputerAction::Click { x, y, button } => {
            format!("Click {} button at ({}, {})", button, x, y)
        }
        ComputerAction::DoubleClick { x, y } => format!("Double-click at ({}, {})", x, y),
        ComputerAction::Move { x, y } => format!("Move cursor to ({}, {})", x, y),
        ComputerAction::Scroll { delta_y } => format!("Scroll vertically by {}", delta_y),
        ComputerAction::TypeText { text } => {
            format!("Type text ({} chars)", text.chars().count())
        }
        ComputerAction::Hotkey { keys } => format!("Press hotkey '{}'", keys),
    }
}

pub fn is_computer_control_enabled(db: &Database) -> bool {
    db.get_setting(SETTING_COMPUTER_CONTROL_ENABLED)
        .ok()
        .flatten()
        .map(|v| v.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

pub fn normalize_allowed_apps(apps: Vec<String>) -> Vec<String> {
    let mut normalized = Vec::new();
    for raw in apps {
        let item = raw.trim().to_ascii_lowercase();
        if !item.is_empty() && !normalized.contains(&item) {
            normalized.push(item);
        }
    }
    normalized
}

pub fn get_allowed_apps(db: &Database) -> Vec<String> {
    let raw = db
        .get_setting(SETTING_COMPUTER_CONTROL_ALLOWED_APPS)
        .ok()
        .flatten()
        .unwrap_or_default();
    if raw.trim().is_empty() {
        return Vec::new();
    }
    match serde_json::from_str::<Vec<String>>(&raw) {
        Ok(list) => normalize_allowed_apps(list),
        Err(_) => Vec::new(),
    }
}

pub fn is_blocked_window_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    BLOCKED_WINDOW_PATTERNS
        .iter()
        .any(|pattern| lower.contains(pattern))
}

fn canonical_hotkey_parts(keys: &str) -> Vec<String> {
    let mut parts: Vec<String> = keys
        .split('+')
        .map(|part| {
            let trimmed = part.trim().to_ascii_lowercase();
            match trimmed.as_str() {
                "control" => "ctrl".to_string(),
                "windows" | "super" | "meta" | "cmd" | "lwin" | "rwin" => "win".to_string(),
                "delete" => "del".to_string(),
                other => other.to_string(),
            }
        })
        .filter(|part| !part.is_empty())
        .collect();
    parts.sort();
    parts.dedup();
    parts
}

pub fn is_dangerous_hotkey(keys: &str) -> bool {
    let parts = canonical_hotkey_parts(keys);
    if parts.is_empty() {
        return true;
    }
    let has = |needle: &str| parts.iter().any(|p| p == needle);
    (has("ctrl") && has("alt") && has("del"))
        || (has("alt") && has("f4"))
        || (has("win") && has("r"))
        || (has("win") && has("x"))
}

pub fn validate_screenshot_allowed(enabled: bool) -> Result<(), String> {
    if !enabled {
        return Err(
            "Computer Control (Beta) is disabled. Enable it in Settings -> Agent -> Computer Control."
                .to_string(),
        );
    }
    Ok(())
}

pub fn validate_action_target(
    enabled: bool,
    active_title: &str,
    allowed_apps: &[String],
    action: &ComputerAction,
) -> Result<(), String> {
    if !enabled {
        return Err(
            "Computer Control (Beta) is disabled. Enable it in Settings -> Agent -> Computer Control."
                .to_string(),
        );
    }

    if is_blocked_window_title(active_title) {
        return Err(format!(
            "Action blocked: active window '{}' is protected by the permanent safety blocklist.",
            active_title
        ));
    }

    let normalized_apps: Vec<String> = allowed_apps
        .iter()
        .map(|app| app.trim().to_ascii_lowercase())
        .filter(|app| !app.is_empty())
        .collect();

    if !normalized_apps.is_empty() {
        let lower_title = active_title.to_ascii_lowercase();
        let matched = normalized_apps
            .iter()
            .any(|pattern| lower_title.contains(pattern));
        if !matched {
            return Err(format!(
                "Action blocked: active window '{}' does not match any approved app.",
                active_title
            ));
        }
    }

    match action {
        ComputerAction::Click { button, .. } => {
            let btn = button.trim().to_ascii_lowercase();
            if btn != "left" && btn != "right" && btn != "middle" {
                return Err(format!(
                    "Unsupported mouse button '{}'. Use left, right, or middle.",
                    button
                ));
            }
        }
        ComputerAction::TypeText { text } => {
            if text.is_empty() {
                return Err("Cannot type empty text.".to_string());
            }
            if text.chars().count() > MAX_TYPE_TEXT_LEN {
                return Err(format!(
                    "Text exceeds maximum length of {} characters.",
                    MAX_TYPE_TEXT_LEN
                ));
            }
            let lower_text = text.to_ascii_lowercase();
            if SENSITIVE_TEXT_MARKERS
                .iter()
                .any(|marker| lower_text.contains(marker))
            {
                return Err(
                    "Action blocked: text appears to contain a password or private key marker."
                        .to_string(),
                );
            }
        }
        ComputerAction::Hotkey { keys } => {
            if keys.trim().is_empty() {
                return Err("Hotkey cannot be empty.".to_string());
            }
            if is_dangerous_hotkey(keys) {
                return Err(format!(
                    "Hotkey '{}' is blocked by Computer Control safety policy.",
                    keys
                ));
            }
        }
        ComputerAction::DoubleClick { .. }
        | ComputerAction::Move { .. }
        | ComputerAction::Scroll { .. } => {}
    }

    Ok(())
}

fn hidden_powershell_command(script: &str) -> Command {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(target_os = "windows")]
pub fn get_foreground_window_title() -> Result<String, String> {
    let script = r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class KilnWinTitle {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$h = [KilnWinTitle]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][KilnWinTitle]::GetWindowText($h, $sb, $sb.Capacity)
Write-Output $sb.ToString()
"#;
    let output = hidden_powershell_command(script)
        .output()
        .map_err(|err| format!("Failed to inspect active window: {err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Failed to read active window title: {}", stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn get_foreground_window_title() -> Result<String, String> {
    Ok(String::new())
}

pub fn capture_screenshot_inner(enabled: bool) -> Result<ComputerScreenshot, String> {
    validate_screenshot_allowed(enabled)?;
    let active_window_title = get_foreground_window_title().unwrap_or_default();
    if is_blocked_window_title(&active_window_title) {
        return Ok(ComputerScreenshot {
            width: 0,
            height: 0,
            active_window_title,
            blocked: true,
            base64_png: String::new(),
        });
    }

    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$src = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($src)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$targetW = $bounds.Width
$targetH = $bounds.Height
if ($targetW -gt 1280) {
    $ratio = 1280.0 / [double]$targetW
    $targetW = 1280
    $targetH = [int][Math]::Max(1, [Math]::Round($targetH * $ratio))
    $dst = New-Object System.Drawing.Bitmap $targetW, $targetH
    $g2 = [System.Drawing.Graphics]::FromImage($dst)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($src, 0, 0, $targetW, $targetH)
    $g2.Dispose()
    $src.Dispose()
    $bmp = $dst
} else {
    $bmp = $src
}
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$b64 = [Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
Write-Output ("$targetW|$targetH|$b64")
"#;
        let output = hidden_powershell_command(script)
            .output()
            .map_err(|err| format!("Failed to launch screenshot capture: {err}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Screenshot capture failed: {}", stderr.trim()));
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let line = stdout.trim();
        let mut parts = line.splitn(3, '|');
        let width = parts
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .ok_or_else(|| "Invalid screenshot width output.".to_string())?;
        let height = parts
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .ok_or_else(|| "Invalid screenshot height output.".to_string())?;
        let base64_png = parts
            .next()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| "Empty screenshot image payload.".to_string())?
            .to_string();

        Ok(ComputerScreenshot {
            width,
            height,
            active_window_title,
            blocked: false,
            base64_png,
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Computer Control screenshot capture is currently supported on Windows only.".to_string())
    }
}

fn format_sendkeys_hotkey(keys: &str) -> Result<String, String> {
    let mut prefix = String::new();
    let mut main_key: Option<String> = None;

    for raw in keys.split('+') {
        let token = raw.trim().to_ascii_lowercase();
        if token.is_empty() {
            continue;
        }
        match token.as_str() {
            "ctrl" | "control" => prefix.push('^'),
            "shift" => prefix.push('+'),
            "alt" => prefix.push('%'),
            "enter" | "return" => main_key = Some("{ENTER}".to_string()),
            "tab" => main_key = Some("{TAB}".to_string()),
            "esc" | "escape" => main_key = Some("{ESC}".to_string()),
            "backspace" | "bksp" => main_key = Some("{BACKSPACE}".to_string()),
            "del" | "delete" => main_key = Some("{DELETE}".to_string()),
            "space" => main_key = Some(" ".to_string()),
            "up" => main_key = Some("{UP}".to_string()),
            "down" => main_key = Some("{DOWN}".to_string()),
            "left" => main_key = Some("{LEFT}".to_string()),
            "right" => main_key = Some("{RIGHT}".to_string()),
            "home" => main_key = Some("{HOME}".to_string()),
            "end" => main_key = Some("{END}".to_string()),
            "pgup" | "pageup" => main_key = Some("{PGUP}".to_string()),
            "pgdn" | "pagedown" => main_key = Some("{PGDN}".to_string()),
            other if other.starts_with('f') && other[1..].parse::<u8>().is_ok() => {
                main_key = Some(format!("{{{}}}", other.to_ascii_uppercase()));
            }
            other if other.chars().count() == 1 => {
                let ch = other.chars().next().unwrap();
                if matches!(ch, '+' | '^' | '%' | '~' | '(' | ')' | '{' | '}' | '[' | ']') {
                    main_key = Some(format!("{{{ch}}}"));
                } else {
                    main_key = Some(other.to_string());
                }
            }
            other => {
                return Err(format!("Unsupported hotkey token '{}'.", other));
            }
        }
    }

    let key = main_key.ok_or_else(|| "Hotkey must include a non-modifier key.".to_string())?;
    Ok(format!("{prefix}{key}"))
}

#[cfg(target_os = "windows")]
fn run_windows_input_action(action: &ComputerAction) -> Result<(), String> {
    match action {
        ComputerAction::Move { x, y } => {
            let script = format!(
                r#"
Add-Type @"
using System.Runtime.InteropServices;
public static class KilnInput {{
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);
}}
"@
[void][KilnInput]::SetCursorPos({x}, {y})
"#
            );
            let output = hidden_powershell_command(&script)
                .output()
                .map_err(|err| format!("Failed to move cursor: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Cursor move failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        ComputerAction::Click { x, y, button } => {
            let (down_flag, up_flag) = match button.trim().to_ascii_lowercase().as_str() {
                "right" => ("0x0008", "0x0010"),
                "middle" => ("0x0020", "0x0040"),
                _ => ("0x0002", "0x0004"),
            };
            let script = format!(
                r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class KilnInput {{
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}}
"@
[void][KilnInput]::SetCursorPos({x}, {y})
Start-Sleep -Milliseconds 20
[KilnInput]::mouse_event({down_flag}, 0, 0, 0, [UIntPtr]::Zero)
[KilnInput]::mouse_event({up_flag}, 0, 0, 0, [UIntPtr]::Zero)
"#
            );
            let output = hidden_powershell_command(&script)
                .output()
                .map_err(|err| format!("Failed to execute click: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Click failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        ComputerAction::DoubleClick { x, y } => {
            let script = format!(
                r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class KilnInput {{
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}}
"@
[void][KilnInput]::SetCursorPos({x}, {y})
Start-Sleep -Milliseconds 20
[KilnInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
[KilnInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
[KilnInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
[KilnInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
"#
            );
            let output = hidden_powershell_command(&script)
                .output()
                .map_err(|err| format!("Failed to execute double click: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Double click failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        ComputerAction::Scroll { delta_y } => {
            let script = format!(
                r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class KilnInput {{
    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}}
"@
[KilnInput]::mouse_event(0x0800, 0, 0, {delta_y}, [UIntPtr]::Zero)
"#
            );
            let output = hidden_powershell_command(&script)
                .output()
                .map_err(|err| format!("Failed to scroll: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Scroll failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        ComputerAction::TypeText { text } => {
            let mut escaped = String::with_capacity(text.len() + 16);
            for ch in text.chars() {
                match ch {
                    '+' | '^' | '%' | '~' | '(' | ')' | '{' | '}' | '[' | ']' => {
                        escaped.push('{');
                        escaped.push(ch);
                        escaped.push('}');
                    }
                    '\n' => escaped.push_str("{ENTER}"),
                    '\r' => {}
                    '\t' => escaped.push_str("{TAB}"),
                    other => escaped.push(other),
                }
            }
            let script = r#"
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:KILN_CC_TEXT)
"#;
            let output = hidden_powershell_command(script)
                .env("KILN_CC_TEXT", &escaped)
                .output()
                .map_err(|err| format!("Failed to type text: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Type text failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
        ComputerAction::Hotkey { keys } => {
            let sendkeys_seq = format_sendkeys_hotkey(keys)?;
            let script = r#"
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:KILN_CC_KEYS)
"#;
            let output = hidden_powershell_command(script)
                .env("KILN_CC_KEYS", &sendkeys_seq)
                .output()
                .map_err(|err| format!("Failed to send hotkey: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "Hotkey failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn run_windows_input_action(_action: &ComputerAction) -> Result<(), String> {
    Err("Computer Control input execution is currently supported on Windows only.".to_string())
}

pub fn execute_computer_action_validated(
    enabled: bool,
    allowed_apps: &[String],
    action: &ComputerAction,
) -> Result<ComputerActionResult, String> {
    let active_window_title = get_foreground_window_title().unwrap_or_default();
    validate_action_target(enabled, &active_window_title, allowed_apps, action)?;
    run_windows_input_action(action)?;
    let summary = describe_action(action);
    Ok(ComputerActionResult {
        ok: true,
        summary,
        active_window_title,
    })
}

pub fn record_computer_action_audit(db: &Database, result: &ComputerActionResult) {
    let target = if result.active_window_title.trim().is_empty() {
        "Desktop".to_string()
    } else {
        result.active_window_title.clone()
    };
    let _ = db.insert_agent_change(InsertAgentChangeInput {
        workspace_path: "computer-control".to_string(),
        file_path: target,
        summary: format!("Computer Control: {}", result.summary),
    });
}

#[tauri::command]
pub async fn computer_get_status(db: State<'_, Database>) -> Result<ComputerStatus, String> {
    let enabled = is_computer_control_enabled(&db);
    let allowed_apps = get_allowed_apps(&db);
    let active_window_title = tauri::async_runtime::spawn_blocking(get_foreground_window_title)
        .await
        .ok()
        .and_then(|res| res.ok())
        .unwrap_or_default();
    Ok(ComputerStatus {
        enabled,
        allowed_apps,
        active_window_title,
        blocked_windows_note: BLOCKED_WINDOWS_NOTE.to_string(),
    })
}

#[tauri::command]
pub async fn computer_set_enabled(
    db: State<'_, Database>,
    enabled: bool,
) -> Result<ComputerStatus, String> {
    db.set_setting(
        SETTING_COMPUTER_CONTROL_ENABLED,
        if enabled { "true" } else { "false" },
    )?;
    computer_get_status(db).await
}

#[tauri::command]
pub async fn computer_set_allowed_apps(
    db: State<'_, Database>,
    apps: Vec<String>,
) -> Result<ComputerStatus, String> {
    let normalized = normalize_allowed_apps(apps);
    let json = serde_json::to_string(&normalized)
        .map_err(|err| format!("Failed to serialize allowed apps: {err}"))?;
    db.set_setting(SETTING_COMPUTER_CONTROL_ALLOWED_APPS, &json)?;
    computer_get_status(db).await
}

#[tauri::command]
pub async fn computer_capture_screenshot(
    db: State<'_, Database>,
) -> Result<ComputerScreenshot, String> {
    let enabled = is_computer_control_enabled(&db);
    tauri::async_runtime::spawn_blocking(move || capture_screenshot_inner(enabled))
        .await
        .map_err(|err| format!("Screenshot worker failed: {err}"))?
}

#[tauri::command]
pub async fn computer_execute_action(
    db: State<'_, Database>,
    action: ComputerAction,
) -> Result<ComputerActionResult, String> {
    let enabled = is_computer_control_enabled(&db);
    let allowed_apps = get_allowed_apps(&db);
    let action_clone = action.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        execute_computer_action_validated(enabled, &allowed_apps, &action_clone)
    })
    .await
    .map_err(|err| format!("Computer action worker failed: {err}"))??;

    record_computer_action_audit(&db, &result);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_by_default_guard_rejects_screenshot_and_actions() {
        let db = Database::open_in_memory().expect("open in-memory db");
        assert!(!is_computer_control_enabled(&db));

        let shot_err = validate_screenshot_allowed(false).expect_err("screenshot should fail");
        assert!(shot_err.to_lowercase().contains("disabled"));

        let action_err = validate_action_target(
            false,
            "Notepad - notes.txt",
            &[],
            &ComputerAction::Click {
                x: 100,
                y: 200,
                button: "left".to_string(),
            },
        )
        .expect_err("action should fail when disabled");
        assert!(action_err.to_lowercase().contains("disabled"));
    }

    #[test]
    fn safety_blocklist_rejects_password_managers_terminals_and_uac() {
        let blocked_titles = [
            "1Password",
            "Bitwarden - Vault",
            "KeePassXC - passwords.kdbx",
            "Windows PowerShell",
            "C:\\Windows\\system32\\cmd.exe",
            "Windows Terminal",
            "User Account Control",
            "Windows Security",
        ];

        for title in blocked_titles {
            assert!(
                is_blocked_window_title(title),
                "Expected '{}' to be blocked",
                title
            );
            let err = validate_action_target(
                true,
                title,
                &[],
                &ComputerAction::Move { x: 10, y: 10 },
            )
            .expect_err("blocked window must be rejected");
            assert!(err.to_lowercase().contains("blocklist"));
        }
    }

    #[test]
    fn dangerous_hotkey_combos_are_rejected() {
        for combo in ["ctrl+alt+del", "CTRL+ALT+DELETE", "win+r", "Win+X", "alt+f4"] {
            assert!(
                is_dangerous_hotkey(combo),
                "Expected '{}' to be rejected",
                combo
            );
            let err = validate_action_target(
                true,
                "Notepad - notes.txt",
                &[],
                &ComputerAction::Hotkey {
                    keys: combo.to_string(),
                },
            )
            .expect_err("dangerous hotkey must fail");
            assert!(err.to_lowercase().contains("blocked"));
        }

        // Benign hotkeys should pass.
        validate_action_target(
            true,
            "Notepad - notes.txt",
            &[],
            &ComputerAction::Hotkey {
                keys: "ctrl+s".to_string(),
            },
        )
        .expect("ctrl+s should be allowed");
    }

    #[test]
    fn approved_app_allowlist_permits_match_and_rejects_non_match() {
        let allowed = vec!["notepad".to_string()];

        validate_action_target(
            true,
            "Notepad - notes.txt",
            &allowed,
            &ComputerAction::TypeText {
                text: "Hello Kiln".to_string(),
            },
        )
        .expect("matching app title should be permitted");

        let err = validate_action_target(
            true,
            "Google Chrome",
            &allowed,
            &ComputerAction::TypeText {
                text: "Hello Kiln".to_string(),
            },
        )
        .expect_err("non-matching app title should be rejected");
        assert!(err.to_lowercase().contains("approved app"));
    }

    #[test]
    fn empty_or_sensitive_type_text_is_rejected() {
        let empty_err = validate_action_target(
            true,
            "Notepad",
            &[],
            &ComputerAction::TypeText {
                text: String::new(),
            },
        )
        .expect_err("empty text should fail");
        assert!(empty_err.to_lowercase().contains("empty"));

        let secret_err = validate_action_target(
            true,
            "Notepad",
            &[],
            &ComputerAction::TypeText {
                text: "password=supersecret".to_string(),
            },
        )
        .expect_err("password marker should fail");
        assert!(secret_err.to_lowercase().contains("blocked"));
    }
}
