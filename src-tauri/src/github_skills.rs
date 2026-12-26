use crate::db::{
    AgentSkillRecord, Database, McpServerInput, McpServerRecord, UpsertAgentSkillInput,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;
use tauri::State;

const MAX_DISCOVERED_SKILLS: usize = 20;
const USER_AGENT: &str = "Kiln/0.2.0";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredGithubSkill {
    pub name: String,
    pub description: String,
    pub path: String,
    pub raw_url: String,
    pub content_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredGithubMcp {
    pub name: String,
    pub package_name: String,
    pub command: String,
    pub args: Vec<String>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepoPreview {
    pub repo_id: String,
    pub branch: String,
    pub skills: Vec<DiscoveredGithubSkill>,
    pub mcp_plugin: Option<DiscoveredGithubMcp>,
}

fn is_valid_github_segment(seg: &str) -> bool {
    if seg.is_empty() || seg == "." || seg == ".." {
        return false;
    }
    seg.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn contains_unsafe_traversal(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    input.contains("..")
        || input.contains('\\')
        || lower.contains("%2e%2e")
        || lower.contains("%5c")
}

/// Parses GitHub repo inputs such as:
/// - `owner/repo`
/// - `https://github.com/owner/repo`
/// - `https://github.com/owner/repo/tree/branch/subpath`
/// - `https://github.com/owner/repo/blob/branch/path/SKILL.md`
///
/// Rejects non-GitHub hosts, `..` traversal, or empty inputs.
pub fn parse_github_repo(input: &str) -> Result<(String, String, Option<String>), String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("GitHub repository URL cannot be empty.".to_string());
    }
    if contains_unsafe_traversal(trimmed) {
        return Err("Invalid GitHub URL: path traversal is not allowed.".to_string());
    }

    // Strip query string and fragment if present.
    let without_frag = trimmed.split('#').next().unwrap_or(trimmed);
    let clean = without_frag.split('?').next().unwrap_or(without_frag).trim();
    if clean.is_empty() {
        return Err("GitHub repository URL cannot be empty.".to_string());
    }

    let path_part = if let Some(rest) = clean.strip_prefix("https://") {
        let rest = rest
            .strip_prefix("www.")
            .unwrap_or(rest);
        match rest.strip_prefix("github.com/") {
            Some(p) => p,
            None => {
                return Err("Only https://github.com repositories are supported.".to_string());
            }
        }
    } else if clean.starts_with("http://") || clean.contains("://") {
        return Err("Only https://github.com repositories are supported.".to_string());
    } else if clean.starts_with("github.com/") {
        clean.strip_prefix("github.com/").unwrap_or("")
    } else if clean.contains('.') && clean.split('/').next().is_some_and(|first| first.contains('.'))
    {
        return Err("Only github.com repositories are supported.".to_string());
    } else {
        clean
    };

    let segments: Vec<&str> = path_part
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();

    if segments.len() < 2 {
        return Err(
            "Expected format owner/repo or https://github.com/owner/repo.".to_string(),
        );
    }

    let owner = segments[0];
    let raw_repo = segments[1].strip_suffix(".git").unwrap_or(segments[1]);

    if !is_valid_github_segment(owner) || !is_valid_github_segment(raw_repo) {
        return Err("Invalid GitHub owner or repository name.".to_string());
    }

    let subpath = if segments.len() >= 4 && matches!(segments[2], "tree" | "blob") {
        let rest = &segments[3..];
        for seg in rest {
            if seg.is_empty() || *seg == "." || *seg == ".." {
                return Err("Invalid path segment in GitHub URL.".to_string());
            }
        }
        Some(rest.join("/"))
    } else if segments.len() == 2 {
        None
    } else {
        // Ignore unknown trailing segments like /issues or /pulls only if not tree/blob;
        // reject malformed extra paths so callers get predictable behavior.
        return Err(
            "Unsupported GitHub URL path. Use repo root, /tree/<branch>/..., or /blob/<branch>/...."
                .to_string(),
        );
    };

    Ok((owner.to_string(), raw_repo.to_string(), subpath))
}

fn unquote_yaml_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn extract_first_prose_line(body: &str) -> String {
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.starts_with("```")
            || trimmed.starts_with("---")
        {
            continue;
        }
        let cleaned = trimmed.trim_start_matches(['-', '*', '>']).trim();
        if !cleaned.is_empty() {
            return truncate_preview(cleaned, 160);
        }
    }
    String::new()
}

fn truncate_preview(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0;
    for ch in text.chars() {
        if count >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(ch);
        count += 1;
    }
    out
}

/// Parses optional YAML frontmatter (`name:`, `description:`) from a `SKILL.md`
/// document and returns `(name, description, full_content)`.
pub fn parse_skill_frontmatter(markdown: &str, fallback_name: &str) -> (String, String, String) {
    let normalized = markdown.replace("\r\n", "\n");
    let trimmed_start = normalized.trim_start_matches('\u{feff}');

    let mut parsed_name = String::new();
    let mut parsed_desc = String::new();
    let mut body = trimmed_start;

    if let Some(after_open) = trimmed_start.strip_prefix("---\n") {
        if let Some(close_idx) = after_open.find("\n---") {
            let frontmatter = &after_open[..close_idx];
            let rest = &after_open[close_idx + 4..];
            body = rest.strip_prefix('\n').unwrap_or(rest);

            for line in frontmatter.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                if let Some((key, val)) = line.split_once(':') {
                    match key.trim().to_ascii_lowercase().as_str() {
                        "name" => {
                            let v = unquote_yaml_value(val);
                            if !v.is_empty() {
                                parsed_name = v;
                            }
                        }
                        "description" => {
                            let v = unquote_yaml_value(val);
                            if !v.is_empty() {
                                parsed_desc = v;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    let final_name = if !parsed_name.is_empty() {
        parsed_name
    } else if !fallback_name.trim().is_empty() {
        fallback_name.trim().to_string()
    } else {
        "Untitled Skill".to_string()
    };

    let final_desc = if !parsed_desc.is_empty() {
        parsed_desc
    } else {
        extract_first_prose_line(body)
    };

    (final_name, final_desc, markdown.to_string())
}

/// Inspects a `package.json` string to determine if the repository provides an MCP server.
pub fn detect_mcp_from_package_json(
    pkg_json: &str,
    repo_id: &str,
) -> Option<DiscoveredGithubMcp> {
    let value: serde_json::Value = serde_json::from_str(pkg_json).ok()?;
    let obj = value.as_object()?;

    let package_name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let description = obj
        .get("description")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let has_bin = obj.get("bin").is_some_and(|b| {
        b.as_str().is_some_and(|s| !s.trim().is_empty())
            || b.as_object().is_some_and(|m| !m.is_empty())
    });

    let has_mcp_dep = ["dependencies", "devDependencies", "peerDependencies"]
        .iter()
        .any(|dep_key| {
            obj.get(*dep_key)
                .and_then(|v| v.as_object())
                .is_some_and(|deps| {
                    deps.keys().any(|k| {
                        let lk = k.to_ascii_lowercase();
                        lk.contains("@modelcontextprotocol") || lk.contains("fastmcp")
                    })
                })
        });

    let has_mcp_keyword = obj
        .get("keywords")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| {
            arr.iter().any(|item| {
                item.as_str().is_some_and(|kw| {
                    let l = kw.to_ascii_lowercase();
                    l == "mcp"
                        || l.contains("mcp-server")
                        || l.contains("model-context-protocol")
                        || l.contains("model context protocol")
                })
            })
        });

    let name_mentions_mcp = {
        let lower = package_name.to_ascii_lowercase();
        lower.contains("mcp") || lower.contains("modelcontextprotocol")
    };

    if !has_mcp_dep && !has_mcp_keyword && !(has_bin && name_mentions_mcp) {
        return None;
    }

    let display_name = package_name
        .split('/')
        .next_back()
        .unwrap_or(&package_name)
        .to_string();

    let final_desc = if description.is_empty() {
        format!("MCP server from {repo_id}")
    } else {
        description
    };

    Some(DiscoveredGithubMcp {
        name: display_name,
        package_name: package_name.clone(),
        command: "npx".to_string(),
        args: vec!["-y".to_string(), package_name],
        description: final_desc,
    })
}

fn validate_github_raw_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Skill URL cannot be empty.".to_string());
    }
    if contains_unsafe_traversal(trimmed) || trimmed.chars().any(char::is_whitespace) {
        return Err("Invalid GitHub skill URL.".to_string());
    }

    if trimmed.starts_with("https://raw.githubusercontent.com/") {
        let rest = &trimmed["https://raw.githubusercontent.com/".len()..];
        let segs: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() < 4 {
            return Err("Incomplete raw.githubusercontent.com URL.".to_string());
        }
        return Ok(trimmed.to_string());
    }

    if let Some(rest) = trimmed.strip_prefix("https://github.com/") {
        let segs: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 5 && segs[2] == "blob" {
            let owner = segs[0];
            let repo = segs[1];
            let branch = segs[3];
            let path = segs[4..].join("/");
            return Ok(format!(
                "https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}"
            ));
        }
        return Err("GitHub URL must point to a file via /blob/<branch>/<path>.".to_string());
    }

    Err(
        "Only https://raw.githubusercontent.com/... or https://github.com/... URLs are allowed."
            .to_string(),
    )
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("failed to initialize HTTP client: {e}"))
}

async fn fetch_text_if_ok(client: &reqwest::Client, url: &str) -> Option<String> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.text().await.ok()
}

fn fallback_name_from_skill_path(path: &str, repo: &str) -> String {
    let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() >= 2 {
        let parent = parts[parts.len() - 2];
        if !parent.eq_ignore_ascii_case("skills") && !parent.starts_with('.') {
            return parent.to_string();
        }
    }
    repo.to_string()
}

fn build_discovered_skill(
    path: String,
    raw_url: String,
    markdown: &str,
    repo: &str,
) -> DiscoveredGithubSkill {
    let fallback = fallback_name_from_skill_path(&path, repo);
    let (name, description, full_content) = parse_skill_frontmatter(markdown, &fallback);
    let content_preview = truncate_preview(full_content.trim(), 240);
    DiscoveredGithubSkill {
        name,
        description,
        path,
        raw_url,
        content_preview,
    }
}

/// Extracts candidate `SKILL.md` paths from GitHub HTML tree listings when the REST API is rate-limited.
fn extract_skill_paths_from_html(
    html: &str,
    owner: &str,
    repo: &str,
    branch: &str,
    base_dir: &str,
) -> Vec<String> {
    let mut results = Vec::new();
    let mut seen = HashSet::new();

    let tree_prefix = format!("/{owner}/{repo}/tree/{branch}/{base_dir}/");
    let blob_prefix = format!("/{owner}/{repo}/blob/{branch}/");

    // Scan href="..." attributes for subdirectories under `base_dir` and direct SKILL.md blobs.
    for chunk in html.split("href=\"").skip(1) {
        let Some(href) = chunk.split('"').next() else {
            continue;
        };
        if let Some(rest) = href.strip_prefix(&tree_prefix) {
            let subdir = rest.split('/').next().unwrap_or("").trim();
            if !subdir.is_empty() && !subdir.contains('?') && !subdir.contains('#') {
                let candidate = format!("{base_dir}/{subdir}/SKILL.md");
                if seen.insert(candidate.clone()) {
                    results.push(candidate);
                }
            }
        } else if let Some(rest) = href.strip_prefix(&blob_prefix) {
            let clean = rest.split('?').next().unwrap_or(rest);
            if clean.ends_with("/SKILL.md") || clean == "SKILL.md" {
                let candidate = clean.to_string();
                if seen.insert(candidate.clone()) {
                    results.push(candidate);
                }
            }
        }
        if results.len() >= MAX_DISCOVERED_SKILLS {
            break;
        }
    }

    results
}

async fn discover_skill_paths_via_api(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
    branch: &str,
    subpath_filter: Option<&str>,
) -> Option<Vec<String>> {
    let api_url =
        format!("https://api.github.com/repos/{owner}/{repo}/git/trees/{branch}?recursive=1");
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    let tree = json.get("tree")?.as_array()?;
    let mut paths = Vec::new();
    for entry in tree {
        let is_blob = entry.get("type").and_then(|v| v.as_str()) == Some("blob");
        if !is_blob {
            continue;
        }
        let Some(path) = entry.get("path").and_then(|v| v.as_str()) else {
            continue;
        };
        let is_skill = path == "SKILL.md" || path.ends_with("/SKILL.md");
        if !is_skill {
            continue;
        }
        if let Some(filter) = subpath_filter {
            if !path.starts_with(filter) {
                continue;
            }
        }
        paths.push(path.to_string());
        if paths.len() >= MAX_DISCOVERED_SKILLS {
            break;
        }
    }
    Some(paths)
}

#[tauri::command]
pub async fn github_inspect_repo(url: String) -> Result<GithubRepoPreview, String> {
    let (owner, repo, ref_and_subpath) = parse_github_repo(&url)?;
    let repo_id = format!("{owner}/{repo}");
    let client = build_http_client()?;

    let (candidate_branches, subpath): (Vec<String>, Option<String>) = match ref_and_subpath {
        Some(ref combined) => {
            if let Some((b, rest)) = combined.split_once('/') {
                (vec![b.to_string()], Some(rest.to_string()))
            } else {
                (vec![combined.clone()], None)
            }
        }
        None => (vec!["main".to_string(), "master".to_string()], None),
    };

    let mut resolved_branch = candidate_branches[0].clone();
    let mut skills: Vec<DiscoveredGithubSkill> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut mcp_plugin: Option<DiscoveredGithubMcp> = None;
    let mut any_hit = false;

    // 1. Direct raw.githubusercontent.com checks first (zero api.github.com calls).
    for branch in &candidate_branches {
        let mut branch_hit = false;

        // If user linked directly to a SKILL.md or skill subdirectory, fetch it first.
        if let Some(ref sub) = subpath {
            let direct_path = if sub.to_ascii_lowercase().ends_with(".md") {
                sub.clone()
            } else {
                format!("{}/SKILL.md", sub.trim_end_matches('/'))
            };
            let direct_raw =
                format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{direct_path}");
            if let Some(md) = fetch_text_if_ok(&client, &direct_raw).await {
                branch_hit = true;
                any_hit = true;
                resolved_branch = branch.clone();
                if seen_paths.insert(direct_path.clone()) {
                    skills.push(build_discovered_skill(direct_path, direct_raw, &md, &repo));
                }
            }
        }

        // Check root SKILL.md.
        if !seen_paths.contains("SKILL.md") {
            let root_skill_raw =
                format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/SKILL.md");
            if let Some(md) = fetch_text_if_ok(&client, &root_skill_raw).await {
                branch_hit = true;
                any_hit = true;
                resolved_branch = branch.clone();
                if seen_paths.insert("SKILL.md".to_string()) {
                    skills.push(build_discovered_skill(
                        "SKILL.md".to_string(),
                        root_skill_raw,
                        &md,
                        &repo,
                    ));
                }
            }
        }

        // Check root package.json for MCP server metadata.
        if mcp_plugin.is_none() {
            let pkg_raw =
                format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/package.json");
            if let Some(pkg_text) = fetch_text_if_ok(&client, &pkg_raw).await {
                branch_hit = true;
                any_hit = true;
                resolved_branch = branch.clone();
                mcp_plugin = detect_mcp_from_package_json(&pkg_text, &repo_id);
            }
        }

        if branch_hit {
            break;
        }
    }

    // 2. Discover multi-skill repos (skills/*/SKILL.md, .claude/skills/*/SKILL.md, etc.).
    let mut candidate_skill_paths: Vec<String> = Vec::new();
    let mut api_succeeded = false;

    for branch in &candidate_branches {
        if let Some(api_paths) =
            discover_skill_paths_via_api(&client, &owner, &repo, branch, subpath.as_deref()).await
        {
            api_succeeded = true;
            any_hit = true;
            resolved_branch = branch.clone();
            candidate_skill_paths = api_paths;
            break;
        }
    }

    // Fallback to GitHub HTML tree page if api.github.com was rate-limited (403/429) or unavailable.
    if !api_succeeded {
        let mut html_dirs: Vec<String> = Vec::new();
        if let Some(ref sub) = subpath {
            if !sub.to_ascii_lowercase().ends_with(".md") {
                html_dirs.push(sub.trim_matches('/').to_string());
            }
        } else {
            html_dirs.push("skills".to_string());
            html_dirs.push(".claude/skills".to_string());
        }

        for dir in html_dirs {
            let tree_url = format!("https://github.com/{owner}/{repo}/tree/{resolved_branch}/{dir}");
            if let Some(html) = fetch_text_if_ok(&client, &tree_url).await {
                any_hit = true;
                let extracted =
                    extract_skill_paths_from_html(&html, &owner, &repo, &resolved_branch, &dir);
                for p in extracted {
                    if !candidate_skill_paths.contains(&p) {
                        candidate_skill_paths.push(p);
                    }
                }
            }
        }
    }

    // Fetch discovered SKILL.md files from raw.githubusercontent.com.
    for path in candidate_skill_paths {
        if skills.len() >= MAX_DISCOVERED_SKILLS {
            break;
        }
        if !seen_paths.insert(path.clone()) {
            continue;
        }
        let raw_url =
            format!("https://raw.githubusercontent.com/{owner}/{repo}/{resolved_branch}/{path}");
        if let Some(md) = fetch_text_if_ok(&client, &raw_url).await {
            any_hit = true;
            skills.push(build_discovered_skill(path, raw_url, &md, &repo));
        }
    }

    if !any_hit {
        // Final check: verify if the repo page itself exists so we distinguish 404 vs empty repo.
        let repo_url = format!("https://github.com/{owner}/{repo}");
        if fetch_text_if_ok(&client, &repo_url).await.is_none() {
            return Err(format!(
                "Could not reach GitHub repository \"{repo_id}\". Check the URL and your internet connection."
            ));
        }
    }

    Ok(GithubRepoPreview {
        repo_id,
        branch: resolved_branch,
        skills,
        mcp_plugin,
    })
}

#[tauri::command]
pub async fn github_install_skill(
    db: State<'_, Database>,
    raw_url: String,
    fallback_name: String,
) -> Result<AgentSkillRecord, String> {
    let safe_url = validate_github_raw_url(&raw_url)?;
    let client = build_http_client()?;

    let resp = client
        .get(&safe_url)
        .send()
        .await
        .map_err(|e| format!("Failed to download skill from GitHub: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub returned HTTP {} while downloading skill.",
            resp.status()
        ));
    }

    let markdown = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read skill content: {e}"))?;

    if markdown.trim().is_empty() {
        return Err("Downloaded SKILL.md file is empty.".to_string());
    }

    let (name, description, content) = parse_skill_frontmatter(&markdown, &fallback_name);

    db.upsert_agent_skill(UpsertAgentSkillInput {
        id: None,
        name,
        description,
        content,
        enabled: true,
    })
}

#[tauri::command]
pub fn github_install_mcp_plugin(
    db: State<'_, Database>,
    name: String,
    command: String,
    args: Vec<String>,
) -> Result<McpServerRecord, String> {
    let clean_name = name.trim();
    let clean_cmd = command.trim();
    if clean_name.is_empty() || clean_cmd.is_empty() {
        return Err("MCP plugin name and command are required.".to_string());
    }

    let args_json =
        serde_json::to_string(&args).map_err(|e| format!("Failed to encode MCP args: {e}"))?;

    db.upsert_mcp_server(McpServerInput {
        id: None,
        name: clean_name.to_string(),
        command: clean_cmd.to_string(),
        args_json,
        env_json: "{}".to_string(),
        enabled: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_github_repo_variants_and_rejects_unsafe() {
        assert_eq!(
            parse_github_repo("anthropics/skills").unwrap(),
            ("anthropics".to_string(), "skills".to_string(), None)
        );
        assert_eq!(
            parse_github_repo("https://github.com/obra/superpowers").unwrap(),
            ("obra".to_string(), "superpowers".to_string(), None)
        );
        assert_eq!(
            parse_github_repo("https://github.com/obra/superpowers.git/").unwrap(),
            ("obra".to_string(), "superpowers".to_string(), None)
        );
        assert_eq!(
            parse_github_repo("https://github.com/anthropics/skills/tree/main/skills/pdf").unwrap(),
            (
                "anthropics".to_string(),
                "skills".to_string(),
                Some("main/skills/pdf".to_string())
            )
        );
        assert_eq!(
            parse_github_repo("https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md")
                .unwrap(),
            (
                "anthropics".to_string(),
                "skills".to_string(),
                Some("main/skills/pdf/SKILL.md".to_string())
            )
        );

        // Unsafe / invalid inputs must be rejected.
        assert!(parse_github_repo("").is_err());
        assert!(parse_github_repo("   ").is_err());
        assert!(parse_github_repo("https://gitlab.com/owner/repo").is_err());
        assert!(parse_github_repo("http://github.com/owner/repo").is_err());
        assert!(parse_github_repo("https://github.com.evil.com/owner/repo").is_err());
        assert!(parse_github_repo("owner/../secret").is_err());
        assert!(parse_github_repo("https://github.com/owner/repo/tree/main/../../etc").is_err());
        assert!(parse_github_repo("onlyowner").is_err());
    }

    #[test]
    fn test_parse_skill_frontmatter_and_fallback() {
        let with_fm = "---\nname: \"PDF Toolkit\"\ndescription: 'Extract and merge PDF files safely.'\n---\n\n# PDF Toolkit\nFollow these steps.";
        let (name, desc, content) = parse_skill_frontmatter(with_fm, "fallback-skill");
        assert_eq!(name, "PDF Toolkit");
        assert_eq!(desc, "Extract and merge PDF files safely.");
        assert_eq!(content, with_fm);

        let without_fm = "# Custom Playbook\n\nAlways verify migrations before running them.";
        let (name2, desc2, content2) = parse_skill_frontmatter(without_fm, "sql-migration");
        assert_eq!(name2, "sql-migration");
        assert_eq!(desc2, "Always verify migrations before running them.");
        assert_eq!(content2, without_fm);
    }

    #[test]
    fn test_detect_mcp_from_package_json() {
        let mcp_pkg = r#"{
            "name": "@playwright/mcp",
            "description": "Playwright Model Context Protocol server",
            "bin": { "mcp-server-playwright": "cli.js" },
            "keywords": ["mcp", "playwright"],
            "dependencies": {
                "@modelcontextprotocol/sdk": "^1.0.0"
            }
        }"#;
        let detected =
            detect_mcp_from_package_json(mcp_pkg, "microsoft/playwright-mcp").expect("should detect MCP");
        assert_eq!(detected.package_name, "@playwright/mcp");
        assert_eq!(detected.command, "npx");
        assert_eq!(detected.args, vec!["-y".to_string(), "@playwright/mcp".to_string()]);
        assert_eq!(detected.description, "Playwright Model Context Protocol server");

        let regular_pkg = r#"{
            "name": "my-react-app",
            "description": "Just a frontend app",
            "dependencies": {
                "react": "^19.0.0"
            }
        }"#;
        assert!(detect_mcp_from_package_json(regular_pkg, "user/my-react-app").is_none());
    }
}
