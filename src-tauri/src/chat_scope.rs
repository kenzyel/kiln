fn directive<'a>(task: &'a str, prefix: &str) -> Option<&'a str> {
    task.lines().map(str::trim).find_map(|line| {
        line.get(..prefix.len())?
            .eq_ignore_ascii_case(prefix)
            .then(|| line[prefix.len()..].trim())
    })
}
fn names<'a>(task: &'a str, prefix: &str) -> Option<Vec<&'a str>> {
    directive(task, prefix).map(|s| {
        s.split(',')
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .collect()
    })
}
fn declarations(s: &str) -> Vec<&str> {
    let mut out = vec![];
    for line in s.lines() {
        let line = line
            .trim()
            .trim_start_matches("export ")
            .trim_start_matches("default ")
            .trim_start_matches("async ")
            .trim_start_matches("pub ");
        for k in [
            "function ",
            "fn ",
            "class ",
            "def ",
            "struct ",
            "interface ",
            "type ",
            "enum ",
        ] {
            if let Some(rest) = line.strip_prefix(k) {
                if let Some(name) = rest
                    .trim()
                    .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '$')
                    .next()
                {
                    out.push(name);
                }
            }
        }
        if let Some((lhs, rhs)) = line.split_once('=') {
            let lhs = lhs.trim();
            if lhs.contains('.') && !lhs.contains(' ') && !rhs.starts_with('=') {
                out.push(lhs);
            }
            if rhs.contains("=>") || rhs.trim_start().starts_with("function") {
                if let Some(name) = lhs
                    .strip_prefix("const ")
                    .or_else(|| lhs.strip_prefix("let "))
                {
                    out.push(name.trim())
                }
            }
        }
    }
    out
}
pub fn command_allowed(task: &str, command: &str) -> bool {
    directive(task, "Batas perintah:").map_or(true, |c| c.trim() == command.trim())
}

// Successful reads and unrelated shell commands are not a rerun of a failed test.
#[derive(Default)]
pub struct Verification {
    pub pending: bool,
    pub failed: Option<String>,
}
impl Verification {
    pub fn record(&mut self, command: &str, ok: bool) {
        let command = command.trim();
        if !ok {
            if self.failed.is_none() {
                self.failed = Some(command.to_owned());
            }
        } else if self
            .failed
            .as_deref()
            .is_none_or(|original| original == command)
        {
            self.failed = None;
            self.pending = false;
        }
    }
}

#[derive(PartialEq)]
struct Declaration {
    name: String,
    prefix: String,
    kind: String,
    position: usize,
}

fn protected(
    source: &str,
    language: &tree_sitter::Language,
    allowed: &[&str],
) -> Result<(Vec<String>, Vec<Declaration>), String> {
    let mut p = tree_sitter::Parser::new();
    p.set_language(language).map_err(|e| e.to_string())?;
    let tree = p.parse(source, None).ok_or("Parser gagal")?;
    let root = tree.root_node();
    if root.has_error() {
        return Err("Sintaks tidak valid. Perbaiki berkas sebelum menyimpan.".into());
    }
    let mut keep = vec![];
    let mut changed: Vec<Declaration> = vec![];
    let mut cur = root.walk();
    for node in root.named_children(&mut cur) {
        let decl = if node.kind() == "export_statement" {
            node.child_by_field_name("declaration").unwrap_or(node)
        } else {
            node
        };
        let name = match decl.kind() {
            "function_declaration"
            | "generator_function_declaration"
            | "class_declaration"
            | "interface_declaration"
            | "type_alias_declaration" => decl.child_by_field_name("name"),
            "lexical_declaration" | "variable_declaration" if decl.named_child_count() == 1 => decl
                .named_child(0)
                .and_then(|v| v.child_by_field_name("name")),
            _ => None,
        };
        if let Some(n) = name {
            let symbol = &source[n.byte_range()];
            if allowed.contains(&symbol) {
                if changed.iter().any(|s| s.name == symbol) {
                    return Err(format!("Simbol ganda: {symbol}"));
                }
                // A function allowlist must not turn a function into a call
                // that runs at import time or silently add an export.
                let mut kind = decl.kind();
                if matches!(kind, "lexical_declaration" | "variable_declaration") {
                    kind = decl
                        .named_child(0)
                        .and_then(|v| v.child_by_field_name("value"))
                        .map(|v| v.kind())
                        .unwrap_or("");
                    if matches!(
                        kind,
                        "call_expression"
                            | "new_expression"
                            | "assignment_expression"
                            | "sequence_expression"
                    ) {
                        return Err(format!("Inisialisasi langsung di luar fungsi: {symbol}"));
                    }
                }
                changed.push(Declaration {
                    name: symbol.to_owned(),
                    prefix: source[node.start_byte()..n.start_byte()]
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" "),
                    kind: kind.to_owned(),
                    position: keep.len(),
                });
                continue;
            }
        }
        keep.push(source[node.byte_range()].to_owned());
    }
    Ok((keep, changed))
}

pub fn check(task: &str, path: &str, original: &str, proposed: &str) -> Result<(), String> {
    let path = path.replace('\\', "/");
    if let Some(files) = names(task, "Batas berkas:") {
        if path.split('/').any(|s| s == "..")
            || !files.iter().any(|f| {
                f.replace('\\', "/").trim_start_matches("./") == path.trim_start_matches("./")
            })
        {
            return Err(format!("Di luar batas berkas: {path}"));
        }
    }
    if let Some(allowed) = names(task, "Batas simbol:") {
        let lang = match path
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "js" | "mjs" | "cjs" | "jsx" => Some(tree_sitter_javascript::LANGUAGE.into()),
            "ts" | "mts" | "cts" => Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()),
            "tsx" => Some(tree_sitter_typescript::LANGUAGE_TSX.into()),
            _ => None,
        };
        if let Some(language) = lang {
            let (before, old_symbols) = protected(original, &language, &allowed)?;
            let (after, new_symbols) = protected(proposed, &language, &allowed)?;
            if before != after || old_symbols.iter().any(|n| !new_symbols.contains(n)) {
                return Err("Only change requested symbols. Preserve all other statements and declarations exactly. Do not add extra code.".into());
            }
            return Ok(());
        }
        let old = declarations(original);
        for name in declarations(proposed) {
            if !old.contains(&name) && !allowed.contains(&name) {
                return Err(format!(
                    "Remove unrequested symbol {name}. Keep only requested changes."
                ));
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unrelated_success_does_not_clear_a_failed_test() {
        let mut state = Verification {
            pending: true,
            ..Default::default()
        };
        state.record("node test.cjs", false);
        state.record("node --version", true);
        assert_eq!(state.failed.as_deref(), Some("node test.cjs"));
        assert!(state.pending);
        state.record("node test.cjs", true);
        assert!(state.failed.is_none() && !state.pending);
    }
    #[test]
    fn existing_functions_keep_their_place_and_visibility() {
        let task = "batas berkas: src\\a.ts\nBATAS SIMBOL: total";
        let original = "function total(){return 0}\nconst kept = 1;";
        for s in [
            "export function total(){return 1}\nconst kept = 1;",
            "const kept = 1;\nfunction total(){return 1}",
            "const total = unexpected();\nconst kept = 1;",
            "function total(){return 1}\nconst kept = 2;",
        ] {
            assert!(check(task, "src/a.ts", original, s).is_err(), "{s}");
        }
        assert!(check(task, "./src/a.ts", original, &original.replace('0', "1")).is_ok());
        assert!(check(task, "src/b.ts", original, original).is_err());
        let arrow = "export const total = () => 1;";
        assert!(check(task, "src/a.ts", arrow, &arrow.replace('1', "2")).is_ok());
        assert!(check(
            task,
            "src/a.ts",
            arrow,
            "export const total = (other(), () => 1);"
        )
        .is_err());
    }
    #[test]
    fn limits() {
        let task = "Batas simbol: sum\nBatas perintah: node test.cjs";
        assert!(!command_allowed(task, "node test.cjs && echo extra"));
        assert!(command_allowed(task, "node test.cjs"));
        for extra in ["console.log(1);", "function extra(){}", "const extra=2;"] {
            assert!(check(task, "a.js", "", &format!("function sum(){{}}{extra}")).is_err());
        }
        assert!(check(task, "a.ts", "function keep(){}", "function sum(){}").is_err());
        assert!(check(task, "a.ts", "function sum(){}", "").is_err());
        assert!(check(
            task,
            "a.ts",
            "function keep(){}",
            "function keep(){} export function sum():number{return 0}"
        )
        .is_ok());
        let s = "Batas berkas: src/a.js\nBatas simbol: stock";
        assert!(check(s, "other.js", "", "").is_err());
        assert!(check(s, "src/a.js", "", "function stock(){}\nstock.max = 3").is_err());
        assert!(check(s, "src/a.js", "", "function stock(){}\nfunction extra(){}").is_err());
        assert!(check(
            s,
            "src/a.js",
            "function old(){}",
            "function old(){}\nfunction stock(){}"
        )
        .is_ok());
    }
}
