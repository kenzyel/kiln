use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

const IGNORED_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", ".superpowers"];
const SEARCH_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    "build",
    ".superpowers",
];
const MAX_TREE_DEPTH: usize = 16;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const DEFAULT_SEARCH_MAX_RESULTS: usize = 100;
const HARD_SEARCH_MAX_RESULTS: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileTreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Option<Vec<FileTreeNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: String,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub id: usize,
    pub old_start: usize,
    pub old_len: usize,
    pub new_start: usize,
    pub new_len: usize,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub path: String,
    pub line_number: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitChange {
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGitStatus {
    pub is_repo: bool,
    pub branch: String,
    pub changes: Vec<WorkspaceGitChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitEntry {
    pub hash: String,
    pub relative_time: String,
    pub message: String,
}

/// Resolves a relative or absolute path safely inside `workspace_root`.
/// Rejects `..` traversal and any path escaping the canonicalized workspace root.
pub fn resolve_safe_path(workspace_root: &Path, relative_or_abs: &str) -> Result<PathBuf, String> {
    let trimmed = relative_or_abs.trim();
    if trimmed.is_empty() {
        return Err("Path cannot be empty".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Path contains invalid null byte".to_string());
    }

    let canonical_root = fs::canonicalize(workspace_root)
        .map_err(|e| format!("Invalid workspace root '{}': {e}", workspace_root.display()))?;

    let input_path = Path::new(trimmed);
    for component in input_path.components() {
        if matches!(component, Component::ParentDir) {
            return Err("Path traversal ('..') is not allowed".to_string());
        }
    }

    let candidate = if input_path.is_absolute() {
        input_path.to_path_buf()
    } else {
        canonical_root.join(input_path)
    };

    if candidate.exists() {
        let canonical_target = fs::canonicalize(&candidate)
            .map_err(|e| format!("Failed to resolve path '{}': {e}", candidate.display()))?;
        if !canonical_target.starts_with(&canonical_root) {
            return Err("Path escapes workspace root".to_string());
        }
        return Ok(canonical_target);
    }

    // For not-yet-existing files, canonicalize the deepest existing ancestor and re-attach tail.
    let mut existing_ancestor = candidate.as_path();
    let mut tail_segments: Vec<std::ffi::OsString> = Vec::new();
    while !existing_ancestor.exists() {
        let file_name = existing_ancestor
            .file_name()
            .ok_or_else(|| "Path escapes workspace root".to_string())?;
        tail_segments.push(file_name.to_os_string());
        existing_ancestor = existing_ancestor
            .parent()
            .ok_or_else(|| "Path escapes workspace root".to_string())?;
    }

    let canonical_ancestor = fs::canonicalize(existing_ancestor)
        .map_err(|e| format!("Failed to resolve ancestor '{}': {e}", existing_ancestor.display()))?;
    if !canonical_ancestor.starts_with(&canonical_root) {
        return Err("Path escapes workspace root".to_string());
    }

    let mut resolved = canonical_ancestor;
    for segment in tail_segments.into_iter().rev() {
        resolved.push(segment);
    }

    if !resolved.starts_with(&canonical_root) {
        return Err("Path escapes workspace root".to_string());
    }
    Ok(resolved)
}

fn to_rel_unix_path(canonical_root: &Path, full_path: &Path) -> String {
    full_path
        .strip_prefix(canonical_root)
        .unwrap_or(full_path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn build_tree(
    canonical_root: &Path,
    dir: &Path,
    depth: usize,
) -> Result<Vec<FileTreeNode>, String> {
    if depth > MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Failed to read directory '{}': {e}", dir.display()))?;

    let mut nodes: Vec<FileTreeNode> = Vec::new();
    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }

        let full_path = entry.path();
        let rel_path = to_rel_unix_path(canonical_root, &full_path);
        let is_dir = file_type.is_dir();
        let children = if is_dir {
            Some(build_tree(canonical_root, &full_path, depth + 1)?)
        } else {
            None
        };

        nodes.push(FileTreeNode {
            name,
            path: rel_path,
            is_dir,
            children,
        });
    }

    nodes.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(nodes)
}

pub fn compute_hunks(original: &str, proposed: &str) -> Vec<DiffHunk> {
    let diff = TextDiff::from_lines(original, proposed);
    let groups = diff.grouped_ops(3);
    let mut hunks = Vec::with_capacity(groups.len());

    for (id, group) in groups.iter().enumerate() {
        let Some(first) = group.first() else {
            continue;
        };
        let Some(last) = group.last() else {
            continue;
        };

        let old_start = first.old_range().start + 1;
        let old_len = last.old_range().end.saturating_sub(first.old_range().start);
        let new_start = first.new_range().start + 1;
        let new_len = last.new_range().end.saturating_sub(first.new_range().start);

        let mut lines = Vec::new();
        for op in group {
            for change in diff.iter_changes(op) {
                let kind = match change.tag() {
                    ChangeTag::Equal => "context",
                    ChangeTag::Insert => "add",
                    ChangeTag::Delete => "del",
                };
                let text = change
                    .value()
                    .trim_end_matches(&['\r', '\n'][..])
                    .to_string();
                lines.push(DiffLine {
                    kind: kind.to_string(),
                    old_line: change.old_index().map(|i| i + 1),
                    new_line: change.new_index().map(|i| i + 1),
                    text,
                });
            }
        }

        hunks.push(DiffHunk {
            id,
            old_start,
            old_len,
            new_start,
            new_len,
            lines,
        });
    }

    hunks
}

pub fn apply_selected_hunks(
    original: &str,
    proposed: &str,
    accepted_hunk_ids: &[usize],
) -> String {
    let diff = TextDiff::from_lines(original, proposed);
    let groups = diff.grouped_ops(3);
    if groups.is_empty() {
        return original.to_string();
    }

    let accepted: HashSet<usize> = accepted_hunk_ids.iter().copied().collect();
    let old_slices = diff.old_slices();
    let new_slices = diff.new_slices();

    let mut out = String::with_capacity(original.len().max(proposed.len()));
    let mut old_cursor: usize = 0;

    for (id, group) in groups.iter().enumerate() {
        let (Some(first), Some(last)) = (group.first(), group.last()) else {
            continue;
        };
        let group_old_start = first.old_range().start;
        let group_old_end = last.old_range().end;
        let group_new_start = first.new_range().start;
        let group_new_end = last.new_range().end;

        for slice in &old_slices[old_cursor..group_old_start] {
            out.push_str(slice);
        }

        if accepted.contains(&id) {
            for slice in &new_slices[group_new_start..group_new_end] {
                out.push_str(slice);
            }
        } else {
            for slice in &old_slices[group_old_start..group_old_end] {
                out.push_str(slice);
            }
        }

        old_cursor = group_old_end;
    }

    for slice in &old_slices[old_cursor..] {
        out.push_str(slice);
    }

    out
}

pub fn load_kilnrules(workspace_root: &Path) -> Result<Option<String>, String> {
    let safe = resolve_safe_path(workspace_root, ".kilnrules")?;
    if !safe.exists() {
        return Ok(None);
    }
    fs::read_to_string(&safe)
        .map(Some)
        .map_err(|e| format!("Failed to read .kilnrules: {e}"))
}

#[tauri::command]
pub fn list_workspace_tree(workspace_root: String) -> Result<Vec<FileTreeNode>, String> {
    let root_path = Path::new(&workspace_root);
    let canonical_root = fs::canonicalize(root_path)
        .map_err(|e| format!("Invalid workspace root '{}': {e}", workspace_root))?;
    if !canonical_root.is_dir() {
        return Err("Workspace root must be a directory".to_string());
    }
    build_tree(&canonical_root, &canonical_root, 0)
}

#[tauri::command]
pub fn read_workspace_file(workspace_root: String, path: String) -> Result<String, String> {
    let safe = resolve_safe_path(Path::new(&workspace_root), &path)?;
    fs::read_to_string(&safe).map_err(|e| format!("Failed to read '{}': {e}", path))
}

#[tauri::command]
pub fn write_workspace_file(
    workspace_root: String,
    path: String,
    content: String,
) -> Result<(), String> {
    let safe = resolve_safe_path(Path::new(&workspace_root), &path)?;
    if let Some(parent) = safe.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory for '{}': {e}", path))?;
    }
    fs::write(&safe, content).map_err(|e| format!("Failed to write '{}': {e}", path))
}

#[tauri::command]
pub fn load_kilnrules_cmd(workspace_root: String) -> Result<Option<String>, String> {
    load_kilnrules(Path::new(&workspace_root))
}

#[tauri::command]
pub fn compute_file_diff(original: String, proposed: String) -> Vec<DiffHunk> {
    compute_hunks(&original, &proposed)
}

#[tauri::command]
pub fn apply_file_hunks(
    workspace_root: String,
    path: String,
    original: String,
    proposed: String,
    accepted_hunk_ids: Vec<usize>,
) -> Result<String, String> {
    let safe = resolve_safe_path(Path::new(&workspace_root), &path)?;
    let merged = apply_selected_hunks(&original, &proposed, &accepted_hunk_ids);
    if let Some(parent) = safe.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory for '{}': {e}", path))?;
    }
    fs::write(&safe, &merged).map_err(|e| format!("Failed to write '{}': {e}", path))?;
    Ok(merged)
}

fn walk_and_search(
    canonical_root: &Path,
    dir: &Path,
    depth: usize,
    needle_lower: &str,
    limit: usize,
    hits: &mut Vec<WorkspaceSearchHit>,
) {
    if depth > MAX_TREE_DEPTH || hits.len() >= limit {
        return;
    }

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    let mut dir_entries: Vec<fs::DirEntry> = entries.flatten().collect();
    dir_entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());

    for entry in dir_entries {
        if hits.len() >= limit {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }

        let full_path = entry.path();
        if file_type.is_dir() {
            if SEARCH_IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk_and_search(canonical_root, &full_path, depth + 1, needle_lower, limit, hits);
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }

        let content = match fs::read_to_string(&full_path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        if content.as_bytes().contains(&0) {
            continue;
        }

        let rel_path = to_rel_unix_path(canonical_root, &full_path);
        for (idx, line) in content.lines().enumerate() {
            if hits.len() >= limit {
                break;
            }
            if line.to_lowercase().contains(needle_lower) {
                let trimmed_line = line.trim_end_matches(&['\r', '\n'][..]);
                let line_text = if trimmed_line.len() > 300 {
                    let mut end = 300;
                    while !trimmed_line.is_char_boundary(end) && end > 0 {
                        end -= 1;
                    }
                    trimmed_line[..end].to_string()
                } else {
                    trimmed_line.to_string()
                };
                hits.push(WorkspaceSearchHit {
                    path: rel_path.clone(),
                    line_number: idx + 1,
                    line_text,
                });
            }
        }
    }
}

#[tauri::command]
pub fn workspace_search_text(
    root: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    let trimmed_query = query.trim();
    if trimmed_query.is_empty() {
        return Ok(Vec::new());
    }

    let root_path = Path::new(&root);
    let canonical_root = fs::canonicalize(root_path)
        .map_err(|e| format!("Invalid workspace root '{}': {e}", root))?;
    if !canonical_root.is_dir() {
        return Err("Workspace root must be a directory".to_string());
    }

    let limit = max_results
        .unwrap_or(DEFAULT_SEARCH_MAX_RESULTS)
        .clamp(1, HARD_SEARCH_MAX_RESULTS);
    let needle_lower = trimmed_query.to_lowercase();
    let mut hits = Vec::new();
    walk_and_search(&canonical_root, &canonical_root, 0, &needle_lower, limit, &mut hits);
    Ok(hits)
}

pub fn parse_git_status_porcelain(output: &str) -> WorkspaceGitStatus {
    let mut branch = String::new();
    let mut changes = Vec::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("## ") {
            let trimmed = rest.trim();
            if let Some(b) = trimmed.strip_prefix("No commits yet on ") {
                branch = b.trim().to_string();
            } else if let Some(b) = trimmed.strip_prefix("Initial commit on ") {
                branch = b.trim().to_string();
            } else if let Some((local_branch, _)) = trimmed.split_once("...") {
                branch = local_branch.trim().to_string();
            } else if let Some((local_branch, _)) = trimmed.split_once(" [") {
                branch = local_branch.trim().to_string();
            } else {
                branch = trimmed.to_string();
            }
            continue;
        }

        if line.len() < 4 {
            continue;
        }
        let xy = &line[..2];
        let status = xy.trim().to_string();
        if status.is_empty() {
            continue;
        }
        let raw_path = line[3..].trim();
        let target_path = if let Some((_, renamed)) = raw_path.split_once(" -> ") {
            renamed.trim()
        } else {
            raw_path
        };
        let cleaned_path = target_path
            .trim_matches('"')
            .replace('\\', "/");
        if !cleaned_path.is_empty() {
            changes.push(WorkspaceGitChange {
                path: cleaned_path,
                status,
            });
        }
    }

    WorkspaceGitStatus {
        is_repo: true,
        branch,
        changes,
    }
}

#[tauri::command]
pub fn workspace_git_status(root: String) -> Result<WorkspaceGitStatus, String> {
    let root_path = Path::new(&root);
    if !root_path.exists() || !root_path.is_dir() {
        return Ok(WorkspaceGitStatus {
            is_repo: false,
            branch: String::new(),
            changes: Vec::new(),
        });
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args(["-C", &root, "status", "--porcelain=v1", "-b"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let output = match cmd.output() {
        Ok(out) => out,
        Err(_) => {
            return Ok(WorkspaceGitStatus {
                is_repo: false,
                branch: String::new(),
                changes: Vec::new(),
            });
        }
    };

    if !output.status.success() {
        return Ok(WorkspaceGitStatus {
            is_repo: false,
            branch: String::new(),
            changes: Vec::new(),
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_git_status_porcelain(&stdout))
}

fn resolve_mutable_entry(root: &str, rel_path: &str) -> Result<(PathBuf, PathBuf, String), String> {
    let root_path = Path::new(root);
    let canonical_root = fs::canonicalize(root_path)
        .map_err(|e| format!("Invalid workspace root '{}': {e}", root))?;
    if !canonical_root.is_dir() {
        return Err("Workspace root must be a directory".to_string());
    }

    let safe_target = resolve_safe_path(&canonical_root, rel_path)?;
    if safe_target == canonical_root {
        return Err("Operation on workspace root is not allowed".to_string());
    }

    let rel = safe_target
        .strip_prefix(&canonical_root)
        .map_err(|_| "Path escapes workspace root".to_string())?;
    for component in rel.components() {
        if let Component::Normal(seg) = component {
            if seg.to_string_lossy().eq_ignore_ascii_case(".git") {
                return Err("Modifying .git internals is not allowed".to_string());
            }
        }
    }

    let normalized = to_rel_unix_path(&canonical_root, &safe_target);
    if normalized.is_empty() || normalized == "." {
        return Err("Operation on workspace root is not allowed".to_string());
    }

    Ok((canonical_root, safe_target, normalized))
}

#[tauri::command]
pub async fn pick_workspace_folder() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            use std::os::windows::process::CommandExt;

            let script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                Add-Type -AssemblyName System.Windows.Forms; \
                $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; \
                $dialog.Description = 'Select Workspace Folder for Kiln IDE'; \
                $dialog.ShowNewFolderButton = $true; \
                if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { \
                    [Console]::Write($dialog.SelectedPath) \
                }";

            let mut cmd = std::process::Command::new("powershell");
            cmd.args(["-NoProfile", "-STA", "-Command", script]);
            cmd.creation_flags(0x08000000);

            let output = cmd
                .output()
                .map_err(|e| format!("Failed to launch folder picker: {e}"))?;
            if !output.status.success() {
                return Ok(None);
            }

            let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if selected.is_empty() {
                Ok(None)
            } else {
                Ok(Some(selected))
            }
        })
        .await
        .map_err(|e| format!("Folder picker task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(None)
    }
}

#[tauri::command]
pub fn create_workspace_file(root: String, rel_path: String) -> Result<String, String> {
    let (_canonical_root, target, normalized) = resolve_mutable_entry(&root, &rel_path)?;
    if target.exists() {
        return Err(format!("File already exists: '{}'", normalized));
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory for '{}': {e}", normalized))?;
    }
    fs::write(&target, "")
        .map_err(|e| format!("Failed to create file '{}': {e}", normalized))?;
    Ok(normalized)
}

#[tauri::command]
pub fn create_workspace_folder(root: String, rel_path: String) -> Result<String, String> {
    let (_canonical_root, target, normalized) = resolve_mutable_entry(&root, &rel_path)?;
    if target.exists() && !target.is_dir() {
        return Err(format!("A file already exists at '{}'", normalized));
    }
    fs::create_dir_all(&target)
        .map_err(|e| format!("Failed to create folder '{}': {e}", normalized))?;
    Ok(normalized)
}

#[tauri::command]
pub fn rename_workspace_entry(
    root: String,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<String, String> {
    let (_canonical_root, old_target, old_norm) = resolve_mutable_entry(&root, &old_rel_path)?;
    let (_canonical_root2, new_target, new_norm) = resolve_mutable_entry(&root, &new_rel_path)?;

    if !old_target.exists() {
        return Err(format!("Source path does not exist: '{}'", old_norm));
    }
    if new_target.exists() {
        return Err(format!("Destination already exists: '{}'", new_norm));
    }
    if let Some(parent) = new_target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory for '{}': {e}", new_norm))?;
    }
    fs::rename(&old_target, &new_target)
        .map_err(|e| format!("Failed to rename '{}' to '{}': {e}", old_norm, new_norm))?;
    Ok(new_norm)
}

#[tauri::command]
pub fn delete_workspace_entry(root: String, rel_path: String) -> Result<(), String> {
    let (_canonical_root, target, norm) = resolve_mutable_entry(&root, &rel_path)?;
    if !target.exists() {
        return Err(format!("Path does not exist: '{}'", norm));
    }
    let meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("Failed to inspect '{}': {e}", norm))?;
    if meta.is_dir() {
        fs::remove_dir_all(&target)
            .map_err(|e| format!("Failed to delete folder '{}': {e}", norm))?;
    } else {
        fs::remove_file(&target)
            .map_err(|e| format!("Failed to delete file '{}': {e}", norm))?;
    }
    Ok(())
}

pub fn parse_git_log_lines(output: &str) -> Vec<GitCommitEntry> {
    let mut entries = Vec::new();
    for raw_line in output.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '|');
        let hash = parts.next().unwrap_or("").trim();
        let relative_time = parts.next().unwrap_or("").trim();
        let message = parts.next().unwrap_or("").trim();
        if hash.is_empty() {
            continue;
        }
        entries.push(GitCommitEntry {
            hash: hash.to_string(),
            relative_time: relative_time.to_string(),
            message: message.to_string(),
        });
    }
    entries
}

#[tauri::command]
pub fn workspace_git_file_log(root: String, rel_path: String) -> Result<Vec<GitCommitEntry>, String> {
    let root_path = Path::new(&root);
    if !root_path.exists() || !root_path.is_dir() {
        return Ok(Vec::new());
    }
    let canonical_root = match fs::canonicalize(root_path) {
        Ok(p) => p,
        Err(_) => return Ok(Vec::new()),
    };
    let safe_target = resolve_safe_path(&canonical_root, &rel_path)?;
    let norm_path = to_rel_unix_path(&canonical_root, &safe_target);
    if norm_path.is_empty() {
        return Ok(Vec::new());
    }

    let mut cmd = std::process::Command::new("git");
    cmd.args([
        "-C",
        &root,
        "log",
        "-n",
        "15",
        "--pretty=format:%h|%ar|%s",
        "--",
        &norm_path,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let output = match cmd.output() {
        Ok(out) => out,
        Err(_) => return Ok(Vec::new()),
    };
    if !output.status.success() {
        return Ok(Vec::new());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_git_log_lines(&stdout))
}

#[tauri::command]
pub fn workspace_git_file_diff(root: String, rel_path: String) -> Result<String, String> {
    let root_path = Path::new(&root);
    if !root_path.exists() || !root_path.is_dir() {
        return Ok(String::new());
    }
    let canonical_root = match fs::canonicalize(root_path) {
        Ok(p) => p,
        Err(_) => return Ok(String::new()),
    };
    let safe_target = resolve_safe_path(&canonical_root, &rel_path)?;
    let norm_path = to_rel_unix_path(&canonical_root, &safe_target);
    if norm_path.is_empty() {
        return Ok(String::new());
    }

    let run_git_diff = |cached: bool| -> Option<String> {
        let mut cmd = std::process::Command::new("git");
        if cached {
            cmd.args(["-C", &root, "diff", "--cached", "--", &norm_path]);
        } else {
            cmd.args(["-C", &root, "diff", "--", &norm_path]);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let output = cmd.output().ok()?;
        if !output.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&output.stdout).to_string())
    };

    if let Some(unstaged) = run_git_diff(false) {
        if !unstaged.trim().is_empty() {
            return Ok(unstaged);
        }
    }
    Ok(run_git_diff(true).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    fn make_temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kiln_ws_test_{}", Uuid::new_v4()));
        fs::create_dir_all(dir.join("src")).expect("create temp workspace");
        fs::write(dir.join("src").join("main.rs"), "fn main() {}\n").expect("write test file");
        dir
    }

    #[test]
    fn test_resolve_safe_path_blocks_traversal() {
        let root = make_temp_workspace();

        assert!(resolve_safe_path(&root, "../../Windows/System32").is_err());
        assert!(resolve_safe_path(&root, "../outside.txt").is_err());

        let outside = std::env::temp_dir().join("kiln_outside_file.txt");
        assert!(resolve_safe_path(&root, outside.to_string_lossy().as_ref()).is_err());

        let existing = resolve_safe_path(&root, "src/main.rs").expect("existing child allowed");
        assert!(existing.ends_with(Path::new("src").join("main.rs")));

        let nested_new = resolve_safe_path(&root, "src/components/new_file.ts")
            .expect("not-yet-existing child allowed");
        assert!(nested_new.ends_with(Path::new("src").join("components").join("new_file.ts")));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_selective_hunk_apply() {
        let original = [
            "line 1",
            "line 2",
            "line 3",
            "line 4",
            "line 5",
            "line 6",
            "line 7",
            "line 8",
            "line 9",
            "line 10",
            "line 11",
            "line 12",
            "",
        ]
        .join("\n");

        let proposed = [
            "line 1",
            "line 2 MODIFIED",
            "line 3",
            "line 4",
            "line 5",
            "line 6",
            "line 7",
            "line 8",
            "line 9",
            "line 10",
            "line 11 MODIFIED",
            "line 12",
            "",
        ]
        .join("\n");

        let hunks = compute_hunks(&original, &proposed);
        assert_eq!(hunks.len(), 2, "expected 2 separated hunks");
        assert_eq!(hunks[0].id, 0);
        assert_eq!(hunks[1].id, 1);

        let only_first = apply_selected_hunks(&original, &proposed, &[0]);
        assert!(only_first.contains("line 2 MODIFIED"));
        assert!(only_first.contains("line 11\n"));
        assert!(!only_first.contains("line 11 MODIFIED"));

        let only_second = apply_selected_hunks(&original, &proposed, &[1]);
        assert!(only_second.contains("line 2\n"));
        assert!(!only_second.contains("line 2 MODIFIED"));
        assert!(only_second.contains("line 11 MODIFIED"));

        let both = apply_selected_hunks(&original, &proposed, &[0, 1]);
        assert_eq!(both, proposed);

        let none = apply_selected_hunks(&original, &proposed, &[]);
        assert_eq!(none, original);
    }

    #[test]
    fn test_workspace_search_text_skips_ignored_dirs_and_finds_matches() {
        let root = make_temp_workspace();
        fs::create_dir_all(root.join("node_modules").join("pkg")).expect("create node_modules");
        fs::create_dir_all(root.join("target").join("debug")).expect("create target");
        fs::create_dir_all(root.join(".next")).expect("create .next");
        fs::create_dir_all(root.join("build")).expect("create build");

        fs::write(
            root.join("src").join("app.ts"),
            "export function KilnSearchTarget() {\n  return 'kilnsearchtarget';\n}\n",
        )
        .expect("write src/app.ts");
        fs::write(
            root.join("node_modules").join("pkg").join("index.js"),
            "const KilnSearchTarget = 1;\n",
        )
        .expect("write node_modules file");
        fs::write(
            root.join("target").join("debug").join("out.txt"),
            "KilnSearchTarget in target\n",
        )
        .expect("write target file");
        fs::write(
            root.join(".next").join("cache.txt"),
            "KilnSearchTarget in .next\n",
        )
        .expect("write .next file");
        fs::write(
            root.join("build").join("bundle.js"),
            "KilnSearchTarget in build\n",
        )
        .expect("write build file");

        let hits = workspace_search_text(
            root.to_string_lossy().to_string(),
            "kilnsearchtarget".to_string(),
            Some(50),
        )
        .expect("search should succeed");

        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].path, "src/app.ts");
        assert_eq!(hits[0].line_number, 1);
        assert!(hits[0].line_text.contains("KilnSearchTarget"));
        assert_eq!(hits[1].path, "src/app.ts");
        assert_eq!(hits[1].line_number, 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_parse_git_status_porcelain_extracts_branch_and_changes() {
        let sample = "\
## main...origin/main [ahead 2]
 M src/components/code/CodeView.tsx
A  src/components/code/NewFile.tsx
?? docs/notes.md
 D old_file.txt
R  old_name.ts -> src/new_name.ts
";
        let status = parse_git_status_porcelain(sample);
        assert!(status.is_repo);
        assert_eq!(status.branch, "main");
        assert_eq!(status.changes.len(), 5);
        assert_eq!(
            status.changes[0],
            WorkspaceGitChange {
                path: "src/components/code/CodeView.tsx".to_string(),
                status: "M".to_string(),
            }
        );
        assert_eq!(
            status.changes[1],
            WorkspaceGitChange {
                path: "src/components/code/NewFile.tsx".to_string(),
                status: "A".to_string(),
            }
        );
        assert_eq!(
            status.changes[2],
            WorkspaceGitChange {
                path: "docs/notes.md".to_string(),
                status: "??".to_string(),
            }
        );
        assert_eq!(
            status.changes[3],
            WorkspaceGitChange {
                path: "old_file.txt".to_string(),
                status: "D".to_string(),
            }
        );
        assert_eq!(
            status.changes[4],
            WorkspaceGitChange {
                path: "src/new_name.ts".to_string(),
                status: "R".to_string(),
            }
        );
    }

    #[test]
    fn test_workspace_crud_create_rename_delete_and_blocks_traversal() {
        let root = make_temp_workspace();
        let root_str = root.to_string_lossy().to_string();

        // Create folder
        let folder = create_workspace_folder(root_str.clone(), "src/nested/utils".to_string())
            .expect("create nested folder");
        assert_eq!(folder, "src/nested/utils");
        assert!(root.join("src").join("nested").join("utils").is_dir());

        // Create file
        let created = create_workspace_file(root_str.clone(), "src/nested/utils/helper.ts".to_string())
            .expect("create file");
        assert_eq!(created, "src/nested/utils/helper.ts");
        assert!(root.join("src").join("nested").join("utils").join("helper.ts").is_file());

        // Creating an already-existing file fails cleanly
        assert!(create_workspace_file(root_str.clone(), "src/nested/utils/helper.ts".to_string()).is_err());

        // Rename file
        let renamed = rename_workspace_entry(
            root_str.clone(),
            "src/nested/utils/helper.ts".to_string(),
            "src/nested/utils/renamed_helper.ts".to_string(),
        )
        .expect("rename file");
        assert_eq!(renamed, "src/nested/utils/renamed_helper.ts");
        assert!(!root.join("src").join("nested").join("utils").join("helper.ts").exists());
        assert!(root.join("src").join("nested").join("utils").join("renamed_helper.ts").is_file());

        // Rename onto existing destination fails cleanly
        assert!(rename_workspace_entry(
            root_str.clone(),
            "src/nested/utils/renamed_helper.ts".to_string(),
            "src/main.rs".to_string(),
        )
        .is_err());

        // Traversal and .git writes/deletes and root delete are blocked
        assert!(create_workspace_file(root_str.clone(), "../escape.txt".to_string()).is_err());
        assert!(create_workspace_file(root_str.clone(), ".git/config".to_string()).is_err());
        assert!(create_workspace_folder(root_str.clone(), ".git/hooks/evil".to_string()).is_err());
        assert!(rename_workspace_entry(
            root_str.clone(),
            "src/main.rs".to_string(),
            ".git/HEAD".to_string(),
        )
        .is_err());
        assert!(delete_workspace_entry(root_str.clone(), ".git".to_string()).is_err());
        assert!(delete_workspace_entry(root_str.clone(), ".".to_string()).is_err());
        assert!(delete_workspace_entry(root_str.clone(), "../outside".to_string()).is_err());

        // Delete file and folder
        delete_workspace_entry(root_str.clone(), "src/nested/utils/renamed_helper.ts".to_string())
            .expect("delete file");
        assert!(!root.join("src").join("nested").join("utils").join("renamed_helper.ts").exists());

        delete_workspace_entry(root_str.clone(), "src/nested".to_string())
            .expect("delete folder");
        assert!(!root.join("src").join("nested").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_parse_git_log_lines() {
        let sample = "\
8d2c14d|2 hours ago|feat(v2): redesign Code tab
8d5a12f|3 hours ago|fix(chat): tighten popover | handle edge case
   
7b7979d|1 day ago|feat(v2): upgrade Code tab
";
        let entries = parse_git_log_lines(sample);
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0],
            GitCommitEntry {
                hash: "8d2c14d".to_string(),
                relative_time: "2 hours ago".to_string(),
                message: "feat(v2): redesign Code tab".to_string(),
            }
        );
        assert_eq!(
            entries[1],
            GitCommitEntry {
                hash: "8d5a12f".to_string(),
                relative_time: "3 hours ago".to_string(),
                message: "fix(chat): tighten popover | handle edge case".to_string(),
            }
        );
        assert_eq!(
            entries[2],
            GitCommitEntry {
                hash: "7b7979d".to_string(),
                relative_time: "1 day ago".to_string(),
                message: "feat(v2): upgrade Code tab".to_string(),
            }
        );
    }
}
