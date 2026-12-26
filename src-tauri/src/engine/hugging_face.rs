use super::{
    extract_gguf_quant, parse_hf_repo_id, read_hf_token, sanitize_model_slug, Database, HfGgufFile,
};
use percent_encoding::percent_decode_str;
use reqwest::{Client, RequestBuilder, Url};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::State;

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        write!(out, "{b:02x}").unwrap();
    }
    out
}

fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .https_only(true)
        .user_agent("Kiln/0.2")
        .build()
        .map_err(|e| e.to_string())
}

pub(super) fn status_error(code: reqwest::StatusCode) -> String {
    match code.as_u16() {
        401 | 403 => "Akses ditolak. Periksa izin repositori dan Hugging Face Token di Settings → AI Backends.".into(),
        404 => "Repositori atau revisi tidak ditemukan. Periksa nama dan tautannya.".into(),
        429 => "Batas permintaan Hugging Face tercapai. Coba lagi sebentar.".into(),
        _ => format!("Hugging Face tidak dapat diakses (HTTP {code})."),
    }
}

async fn fetch<T: DeserializeOwned>(
    request: RequestBuilder,
    token: Option<&str>,
) -> Result<T, String> {
    let request = if let Some(t) = token {
        request.bearer_auth(t)
    } else {
        request
    };
    let response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "Hugging Face belum merespons. Coba lagi."
        } else {
            "Tidak dapat terhubung ke Hugging Face. Periksa koneksi internet."
        }
    })?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    response
        .json()
        .await
        .map_err(|_| "Respons Hugging Face tidak terbaca.".into())
}

#[derive(Serialize, Deserialize)]
pub struct SearchResult {
    id: String,
    #[serde(default)]
    downloads: u64,
    #[serde(default)]
    likes: u64,
    #[serde(default)]
    gated: serde_json::Value,
    #[serde(default, skip_serializing)]
    pipeline_tag: Option<String>,
}

#[tauri::command]
pub async fn search_hf_models(
    db: State<'_, Database>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let term = query.trim();
    if !(2..=120).contains(&term.len())
        || term.contains(['/', '\\', '?', '#'])
        || term.starts_with("hf_")
    {
        return Err("Masukkan nama model atau tautan repositori Hugging Face.".into());
    }
    let request = client()?.get("https://huggingface.co/api/models").query(&[
        ("search", term),
        ("filter", "gguf"),
        ("sort", "downloads"),
        ("direction", "-1"),
        ("limit", "40"),
    ]);
    let results: Vec<SearchResult> = fetch(request, read_hf_token(&db).as_deref()).await?;
    Ok(results
        .into_iter()
        .filter(|r| {
            matches!(
                r.pipeline_tag.as_deref(),
                None | Some("text-generation" | "image-text-to-text" | "conversational")
            ) && parse_hf_repo_id(&r.id).as_deref() == Ok(r.id.as_str())
        })
        .take(20)
        .collect())
}

struct Selection {
    repo: String,
    revision: String,
    path: String,
    folder: bool,
}

fn selection(input: &str) -> Result<Selection, String> {
    let repo = parse_hf_repo_id(input)?;
    let path = input
        .trim()
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .trim_end_matches('/');
    let (_, suffix) = path
        .split_once(&repo)
        .ok_or("Tautan repositori tidak valid.")?;
    let mut result = Selection {
        repo,
        revision: "main".into(),
        path: String::new(),
        folder: false,
    };
    if suffix.is_empty() {
        return Ok(result);
    }
    let mut parts = suffix.trim_start_matches('/').splitn(3, '/');
    result.folder = match parts.next() {
        Some("tree") => true,
        Some("blob" | "resolve") => false,
        _ => return Err("Gunakan tautan repositori, folder atau berkas .gguf.".into()),
    };
    let decode = |s: &str| {
        percent_decode_str(s)
            .decode_utf8()
            .map(|v| v.into_owned())
            .map_err(|_| "Tautan tidak valid.")
    };
    let revision = decode(parts.next().unwrap_or_default())?;
    if revision.is_empty() || revision == "." || revision == ".." || revision.contains('\\') {
        return Err("Revisi Hugging Face tidak valid.".into());
    }
    result.revision = revision;
    result.path = decode(parts.next().unwrap_or_default())?;
    if !result.folder && !standalone(&result.path) {
        return Err("Pilih satu model chat .gguf lengkap. File mmproj dan pecahan model tidak dapat digunakan sendiri.".into());
    }
    Ok(result)
}

fn standalone(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if !lower.ends_with(".gguf")
        || lower.contains("mmproj")
        || path.contains('\\')
        || path.chars().any(char::is_control)
        || path.split('/').any(|p| matches!(p, "" | "." | ".."))
    {
        return false;
    }
    let stem = lower.trim_end_matches(".gguf");
    !stem.rsplit_once("-of-").is_some_and(|(prefix, count)| {
        count.parse::<u32>().is_ok()
            && prefix
                .rsplit_once('-')
                .is_some_and(|(_, n)| n.parse::<u32>().is_ok())
    })
}

#[derive(Deserialize)]
struct Metadata {
    sha: String,
    siblings: Vec<Sibling>,
}
#[derive(Deserialize)]
struct Sibling {
    rfilename: String,
    #[serde(default)]
    size: u64,
    lfs: Option<Lfs>,
}
#[derive(Deserialize)]
struct Lfs {
    size: u64,
    sha256: String,
}

fn variants(target: Selection, metadata: Metadata) -> Result<Vec<HfGgufFile>, String> {
    let mut files = Vec::new();
    if metadata.sha.len() != 40 || !metadata.sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Versi model tidak valid.".into());
    }
    for entry in metadata.siblings {
        let path = entry.rfilename;
        if !standalone(&path)
            || !(target.path.is_empty()
                || if target.folder {
                    path.starts_with(&format!("{}/", target.path))
                } else {
                    path == target.path
                })
        {
            continue;
        }
        let size_bytes = entry.lfs.as_ref().map_or(entry.size, |lfs| lfs.size);
        let mut url = Url::parse(&format!(
            "https://huggingface.co/{}/resolve/{}",
            target.repo, metadata.sha
        ))
        .map_err(|_| "Repositori tidak valid.")?;
        url.path_segments_mut()
            .map_err(|_| "Berkas tidak valid.")?
            .extend(path.split('/'));
        let file_name = path.rsplit('/').next().unwrap_or(&path);
        let quant = extract_gguf_quant(file_name);
        let stem = sanitize_model_slug(file_name.trim_end_matches(".gguf"));
        let key = hex(&Sha256::digest(url.as_str().as_bytes()));
        let model_id = format!("hf-{}-{}", &stem[..stem.len().min(54)], &key[..16]);
        files.push(HfGgufFile {
            model_id,
            repo_id: target.repo.clone(),
            filename: path,
            quant,
            size_bytes,
            download_url: url.into(),
            sha256: entry.lfs.map(|lfs| lfs.sha256),
        });
    }
    files.sort_by_key(|f| f.size_bytes);
    if files.is_empty() {
        return Err(
            "Tidak ada GGUF tunggal di sini. Coba repositori lain dengan akhiran GGUF.".into(),
        );
    }
    Ok(files)
}

pub(super) async fn resolve(input: &str, token: Option<&str>) -> Result<Vec<HfGgufFile>, String> {
    let target = selection(input)?;
    let mut url = Url::parse(&format!(
        "https://huggingface.co/api/models/{}/revision",
        target.repo
    ))
    .map_err(|_| "Repositori tidak valid.")?;
    url.path_segments_mut()
        .map_err(|_| "Revisi tidak valid.")?
        .push(&target.revision);
    let metadata = fetch(client()?.get(url).query(&[("blobs", "true")]), token).await?;
    variants(target, metadata)
}

pub(super) fn verify(path: &Path, file: &HfGgufFile, cancel: &AtomicBool) -> Result<(), String> {
    let len = super::validate_gguf_header(path)?;
    if file.size_bytes > 0 && len != file.size_bytes {
        return Err("Ukuran GGUF tidak sesuai. Unduh ulang.".into());
    }
    if let Some(expected) = &file.sha256 {
        let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err("Download cancelled".into());
            }
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        if !expected.eq_ignore_ascii_case(&hex(&hash.finalize())) {
            return Err("Checksum GGUF tidak cocok. Unduh ulang berkas ini.".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_files() -> Metadata {
        Metadata {
            sha: "e".repeat(40),
            siblings: [
                "a/little Q4_K_M.gguf",
                "b/little Q4_K_M.gguf",
                "model-00001-of-00003.gguf",
                "mmproj-f16.gguf",
                "README.md",
                "../bad.gguf",
            ]
            .into_iter()
            .map(|path| Sibling {
                rfilename: path.into(),
                size: 8,
                lfs: None,
            })
            .collect(),
        }
    }

    #[test]
    fn selected_file_and_revision_are_preserved() {
        let target =
            selection("https://hf.co/org/name/blob/v2/a/little%20Q4_K_M.gguf?download=true")
                .unwrap();
        assert_eq!(target.revision, "v2");
        let files = variants(target, test_files()).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].quant, "Q4_K_M");
        assert!(files[0].download_url.ends_with("/a/little%20Q4_K_M.gguf"));
        let pinned = selection(&files[0].download_url).unwrap();
        assert_eq!(pinned.revision, "e".repeat(40));
        assert_eq!(pinned.path, files[0].filename);
        assert!(selection("https://other.com/org/name").is_err());
        assert!(selection("org/name/resolve/main/../model.gguf").is_err());
        assert!(selection("org/name/resolve/main/model.safetensors").is_err());
    }

    #[test]
    fn only_complete_models_and_distinct_paths() {
        let files = variants(selection("org/name").unwrap(), test_files()).unwrap();
        assert_eq!(files.len(), 2);
        assert_ne!(files[0].model_id, files[1].model_id);
        let folder = variants(selection("org/name/tree/main/b").unwrap(), test_files()).unwrap();
        assert_eq!(folder.len(), 1);
        assert!(folder[0].filename.starts_with("b/"));
        assert!(variants(
            selection("org/name/tree/main/missing").unwrap(),
            test_files()
        )
        .is_err());
    }

    #[test]
    fn verify_contents_before_installation() {
        let mut file = variants(selection("org/name").unwrap(), test_files())
            .unwrap()
            .remove(0);
        let path = std::env::temp_dir().join(format!("kiln-hf-{}.part", uuid::Uuid::new_v4()));
        let good = b"GGUFdata";
        let cancel = AtomicBool::new(false);
        std::fs::write(&path, good).unwrap();
        file.sha256 = Some(hex(&Sha256::digest(good)));
        verify(&path, &file, &cancel).unwrap();
        assert!(verify(&path, &file, &AtomicBool::new(true)).is_err());
        std::fs::write(&path, b"GGUFoops").unwrap();
        assert!(verify(&path, &file, &cancel)
            .unwrap_err()
            .contains("Checksum"));
        std::fs::write(&path, b"GGUF").unwrap();
        assert!(verify(&path, &file, &cancel)
            .unwrap_err()
            .contains("Ukuran"));
        std::fs::remove_file(path).unwrap();
    }
}
