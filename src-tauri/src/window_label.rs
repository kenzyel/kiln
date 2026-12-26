use crate::chat_window::{current, Target};
use crate::computer::{validate_action_target, ComputerAction};
use serde::Deserialize;
#[derive(Deserialize)]
struct Word {
    text: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
#[derive(Deserialize)]
struct Line {
    words: Vec<Word>,
}
fn locate(lines: Vec<Line>, label: &str) -> Result<ComputerAction, String> {
    let parts: Vec<_> = label.split_whitespace().collect();
    if parts.is_empty() {
        return Err("Label kosong".into());
    }
    let mut found = None;
    for line in lines {
        for words in line.words.windows(parts.len()) {
            if words
                .iter()
                .zip(&parts)
                .all(|(w, s)| w.text.eq_ignore_ascii_case(s))
            {
                if found.is_some() {
                    return Err("Lebih dari satu label cocok. Klik dibatalkan.".into());
                }
                let a = &words[0];
                let b = &words[words.len() - 1];
                found = Some(ComputerAction::Click {
                    x: (a.x + b.x + b.w) / 2,
                    y: (a.y + b.y + b.h) / 2,
                    button: "left".into(),
                });
            }
        }
    }
    found.ok_or_else(|| "Label tidak terbaca di jendela pilihan. Klik dibatalkan.".into())
}
pub fn resolve(t: &Target, apps: &[String], label: &str) -> Result<ComputerAction, String> {
    detect(t, apps, label, false).map(|(action, _)| action)
}

#[cfg(any(windows, test))]
pub(crate) fn split_preview(data: &[u8]) -> Result<(&[u8], &[u8]), String> {
    let (prefix, body) = data
        .split_at_checked(4)
        .ok_or("Pratinjau tidak tersedia.")?;
    let len = u32::from_le_bytes(prefix.try_into().unwrap()) as usize;
    let (png, labels) = body
        .split_at_checked(len)
        .ok_or("Pratinjau tidak lengkap.")?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") || labels.is_empty() {
        return Err("Gambar atau label tidak tersedia.".into());
    }
    Ok((png, labels))
}

pub(crate) fn detect(
    t: &Target,
    apps: &[String],
    label: &str,
    preview: bool,
) -> Result<(ComputerAction, String), String> {
    inspect(t,apps,label,preview,None,None)
}

pub(crate) fn verify_text(t:&Target,apps:&[String],text:&str)->Result<(),String>{
    inspect(t,apps,"uia-editable",false,None,Some(text)).map(|_|())
}
pub(crate) fn observe(t:&Target, apps:&[String])->Result<(String,serde_json::Value),String>{
    let mut info=serde_json::Value::Null;
    let (_,png)=inspect(t,apps,"",true,Some(&mut info),None)?;
    Ok((png,info))
}

fn inspect(t:&Target, apps:&[String],label:&str,preview:bool,info:Option<&mut serde_json::Value>,proof:Option<&str>)->Result<(ComputerAction,String),String>{
    validate_action_target(true, &t.title, apps, &ComputerAction::Move { x: 0, y: 0 })?;
    if current(t.handle).as_ref()!=Some(t) || t.width > 4096 || t.height > 4096 {
        return Err("Jendela berubah atau terlalu besar".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let lower = label.to_lowercase();
        let icon = lower
            .strip_prefix("ikon ")
            .or_else(|| lower.strip_prefix("icon "))
            .map(crate::chat_icon::aliases)
            .unwrap_or_default();
        let mut child = std::process::Command::new("powershell.exe")
            .creation_flags(0x08000000)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("window_text.ps1"),
            ])
            .env("KW_BUTTON",if label.starts_with("uia-button:"){"1"}else{""})
            .env("KW_ICON", &icon)
            .env("KW_PROOF",proof.unwrap_or_default())
            .env("KW_FOCUS", if label == "uia-editable" { "1" } else { "" })
            .env(
                "KW_TAB",
                if label.starts_with("uia-tab:") {
                    "1"
                } else {
                    ""
                },
            )
            .env("KW_FRAME_ONLY", if preview && label.is_empty() { "1" } else { "" })
            .env("KW_PREVIEW", if preview { "1" } else { "" })
            .env("KW_WIDTH", t.width.to_string())
            .env("KW_HEIGHT", t.height.to_string())
            .env("KW_HANDLE", t.handle.to_string())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut pipe = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            pipe.read_to_end(&mut buf).map(|_| buf)
        });
        let start = std::time::Instant::now();
        while child.try_wait().map_err(|e| e.to_string())?.is_none() {
            if start.elapsed().as_secs() > 10 {
                let _ = child.kill();
                let _ = child.wait();
                return Err("OCR melewati batas waktu".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let buf = reader
            .join()
            .map_err(|_| "OCR gagal")?
            .map_err(|e| e.to_string())?;
        if current(t.handle).as_ref()!=Some(t) {
            return Err("Jendela berubah. Pilih ulang sasaran.".into());
        }
        if label == "uia-editable" {
            if String::from_utf8_lossy(&buf).trim() != "editable" {
                if proof.is_some(){return Err("Teks tidak dapat diverifikasi di kolom aktif. Periksa hasil parsial sebelum mengulang.".into())}
                return Err("Kolom aktif tidak bisa diverifikasi. Pengetikan dibatalkan.".into());
            }
            return Ok((ComputerAction::Move { x: 0, y: 0 }, String::new()));
        }
        let (raw, image) = if preview {
            use base64::Engine;
            let (png, payload) = split_preview(&buf)?;
            (
                payload,
                base64::engine::general_purpose::STANDARD.encode(png),
            )
        } else {
            (buf.as_slice(), String::new())
        };
        if label.is_empty() && preview {
            if let Some(out)=info{*out=serde_json::from_slice(raw).map_err(|_|"Kontrol jendela tidak terbaca.")?;}
            return Ok((ComputerAction::Move { x: 0, y: 0 }, image));
        }
        if !icon.is_empty() {
            return crate::chat_icon::locate(raw, t.width, t.height, &icon).map(|a| (a, image));
        }
        #[derive(Deserialize)]
        struct Tab {
            name: String,
            x: i32,
            y: i32,
        }
        if let Some(name) = label.strip_prefix("uia-tab:").or_else(||label.strip_prefix("uia-button:")) {
            let tabs: Vec<Tab> = serde_json::from_slice(raw).map_err(|_| "Tab tidak terbaca.")?;
            let mut matches = tabs
                .iter()
                .filter(|tab| tab.name.eq_ignore_ascii_case(name));
            let tab = matches.next().ok_or("Tab tidak ditemukan.")?;
            if matches.next().is_some() {
                return Err("Nama tab tidak unik.".into());
            }
            return Ok((
                ComputerAction::Click {
                    x: tab.x,
                    y: tab.y,
                    button: "left".into(),
                },
                image,
            ));
        }
        let lines: Vec<Line> = serde_json::from_slice(raw)
            .map_err(|_| "OCR Windows tidak tersedia untuk jendela ini")?;
        return locate(lines, label).map(|a| (a, image));
    }
    #[cfg(not(windows))]
    Err("Windows required".into())
}
#[derive(Debug, PartialEq)]
pub enum Step {
    Click(String),
    Input(ComputerAction),
}
impl Step {
    pub fn label(&self) -> Option<&str> {
        match self {
            Self::Click(name) => Some(name),
            Self::Input(_) => None,
        }
    }
    pub fn arguments(&self) -> serde_json::Value {
        match self {
            Self::Click(label) => serde_json::json!({"kind":"clickLabel","label":label}),
            Self::Input(action) => serde_json::json!(action),
        }
    }
    pub fn description(&self) -> String {
        match self {
            Self::Click(name) => format!("Klik “{name}”"),
            Self::Input(ComputerAction::Hotkey { keys }) => format!("Tekan {keys}"),
            Self::Input(ComputerAction::Scroll { delta_y }) => {
                if *delta_y > 0 {
                    "Gulir ke atas".into()
                } else {
                    "Gulir ke bawah".into()
                }
            }
            Self::Input(_) => "Ketik teks".into(),
        }
    }
}

pub(crate) fn parse_step(part: &str) -> Result<Step, String> {
    let part = part.trim().trim_end_matches('.').trim();
    let lower = part.to_ascii_lowercase();
    match lower.as_str() {
        "gulir ke bawah" | "gulir bawah" | "scroll down" => {
            return Ok(Step::Input(ComputerAction::Scroll { delta_y: -360 }))
        }
        "gulir ke atas" | "gulir atas" | "scroll up" => {
            return Ok(Step::Input(ComputerAction::Scroll { delta_y: 360 }))
        }
        _ => {}
    }
    for prefix in ["ketik ", "type "] {
        if lower.starts_with(prefix) {
            let text = part[prefix.len()..].trim();
            let text = text
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| text.strip_prefix('“').and_then(|s| s.strip_suffix('”')))
                .or_else(|| text.strip_prefix('‘').and_then(|s| s.strip_suffix('’')))
                .or_else(|| text.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .filter(|s| {
                    !s.trim().is_empty()
                        && !s.contains(['"', '“', '”'])
                        && !s.chars().any(char::is_control)
                })
                .ok_or("Apit teks dengan tanda kutip, misalnya ketik “Lentera”.")?;
            return Ok(Step::Input(ComputerAction::TypeText { text: text.into() }));
        }
    }
    for prefix in ["tekan ", "press "] {
        if lower.starts_with(prefix) {
            let keys = lower[prefix.len()..].trim();
            return match keys {
                "enter" | "escape" | "tab" | "backspace" | "ctrl+a" | "ctrl+z" | "ctrl+s" => {
                    Ok(Step::Input(ComputerAction::Hotkey { keys: keys.into() }))
                }
                _ => Err("Pintasan tidak diizinkan di Chat.".into()),
            };
        }
    }
    for p in [
        "klik tombol ",
        "klik teks ",
        "klik ",
        "click button ",
        "click ",
    ] {
        if lower.starts_with(p) {
            let name = part[p.len()..].trim().trim_matches(['"', '“', '”']);
            if !name.is_empty()
                && name.len() < 96
                && !name.chars().any(char::is_control)
                && !matches!(
                    name.to_ascii_lowercase().as_str(),
                    "ikon" | "icon" | "tombol" | "teks" | "button"
                )
            {
                return Ok(Step::Click(name.into()));
            }
            break;
        }
    }
    Err("Gunakan satu tindakan per langkah, misalnya klik ikon cari lalu ketik “Lentera” lalu tekan Enter.".into())
}

pub fn route(s: &str) -> Result<Vec<Step>, String> {
    let text = s.trim();
    if !matches!(text.split_whitespace().next(), Some(word) if word.eq_ignore_ascii_case("klik") || word.eq_ignore_ascii_case("click"))
    {
        return Ok(Vec::new());
    }
    parse_route(text)
}

pub fn parse_route(s: &str) -> Result<Vec<Step>, String> {
    let steps = split_instructions(s)?;
    if steps.len() > 10 {
        return Err("Maksimal 10 langkah per permintaan.".into());
    }
    steps.into_iter().map(parse_step).collect()
}

pub(crate) fn split_instructions(s: &str) -> Result<Vec<&str>, String> {
    let text = s.trim();
    // Keep separators within a quoted label or search term literal. Validate
    // every step before asking permission for the first one.
    let lower = text.to_ascii_lowercase();
    let mut parts = Vec::new();
    let mut start = 0;
    let mut closing = None;
    for (i, c) in lower.char_indices() {
        if i < start {
            continue;
        }
        if let Some(quote) = closing {
            if c == quote {
                closing = None;
            }
            continue;
        }
        if c == '"' || c == '“' || c == '‘' || (c == '\'' && lower[..i].ends_with(' ')) {
            closing = Some(match c {
                '“' => '”',
                '‘' => '’',
                _ => c,
            });
            continue;
        }
        if let Some(sep) = [" lalu ", " kemudian ", " -> ", " then ", "\n"]
            .iter()
            .find(|sep| lower[i..].starts_with(**sep))
        {
            let part = text[start..i].trim().trim_end_matches(',');
            if !part.is_empty() {
                parts.push(part);
            }
            start = i + sep.len();
        }
    }
    if closing.is_some() {
        return Err("Tanda kutip belum ditutup.".into());
    }
    parts.push(&text[start..]);
    if parts.len() > 20 {
        return Err("Terlalu banyak langkah untuk satu permintaan.".into());
    }
    Ok(parts)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_allows_explicit_navigation_only_and_rejects_bad_preview() {
        let steps =
            parse_route("Gulir ke bawah lalu klik ikon cari lalu ketik “bunga” lalu tekan Enter")
                .unwrap();
        assert_eq!(steps.len(), 4);
        assert_eq!(
            steps[0].arguments(),
            serde_json::json!({"kind":"scroll","deltaY":-360})
        );
        assert!(parse_route("jalankan berkas").is_err());
        assert!(parse_route("tekan alt+tab").is_err());
        assert!(route("tekan Enter").unwrap().is_empty());
        assert!(split_preview(b"").is_err());
        assert!(split_preview(&[255; 8]).is_err());
        let bytes = b"\x08\0\0\0\x89PNG\r\n\x1a\n[]";
        assert_eq!(split_preview(bytes).unwrap().1, b"[]");
    }
    #[test]
    fn ordered_clicks() {
        assert_eq!(route("Klik ikon Cari, LALU klik ikon tambah\nKlik tombol Preview kemudian klik ikon centang -> klik ikon tutup.").unwrap().iter().map(|s|s.label().unwrap()).collect::<Vec<_>>(),
           ["ikon Cari","ikon tambah","Preview","ikon centang","ikon tutup"]);
        assert!(route("klik tombol cari lalu ketik sesuatu").is_err());
        assert!(route(&["klik tombol cari"; 11].join(" lalu ")).is_err());
        assert!(route("Bagaimana cara klik tombol?").unwrap().is_empty());
    }
    #[test]
    fn mixed_route_preserves_quoted_words_and_restricts_keys() {
        let steps=route("Klik ikon cari lalu ketik “Foto lalu Video” lalu tekan Enter kemudian klik \"Preview\".").unwrap();
        assert_eq!(steps.len(), 4);
        assert_eq!(steps[0].label(), Some("ikon cari"));
        assert_eq!(
            steps[1].arguments(),
            serde_json::json!({"kind":"typeText","text":"Foto lalu Video"})
        );
        assert_eq!(
            steps[2].arguments(),
            serde_json::json!({"kind":"hotkey","keys":"enter"})
        );
        assert_eq!(steps[3].label(), Some("Preview"));
        assert!(route("klik ikon cari lalu tekan Alt+Tab").is_err());
        assert!(route("klik ikon cari lalu ketik ‘Lentera’ lalu tekan Enter").is_ok());
        assert!(route("klik ikon cari lalu ketik \"abc").is_err());
        assert!(route("klik ikon cari lalu ketik \"x\" lalu tekan Enter lalu buka cmd").is_err());
        assert!(route("klik ikon").is_err());
    }
    #[test]
    fn reject_ambiguous() {
        let l = || Line {
            words: vec![Word {
                text: "Save".into(),
                x: 10,
                y: 20,
                w: 30,
                h: 10,
            }],
        };
        assert!(locate(vec![l(), l()], "Save").is_err());
        assert!(locate(vec![l()], "Sa").is_err());
        assert_eq!(
            locate(vec![l()], "save").unwrap(),
            ComputerAction::Click {
                x: 25,
                y: 25,
                button: "left".into()
            }
        );
    }
}
