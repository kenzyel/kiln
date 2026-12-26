use super::*;
use std::{io::Read, path::Path, process::Stdio};
use tokio::process::{Child, Command};

// The imported Qwen3-VL thinking template unconditionally opens a reasoning
// block, even when --reasoning off is set. Preserve its vision and tool
// markup. Only supply a closed, empty block to this process, never write GGUF.
fn voice_template(prefix: &[u8]) -> Option<String> {
    const NAME: &[u8] = b"tokenizer.chat_template";
    const OPEN: &str = r"<|im_start|>assistant\n<think>\n";
    let key = prefix.windows(NAME.len()).position(|v| v == NAME)?;
    if prefix.get(key.checked_sub(8)?..key)? != (NAME.len() as u64).to_le_bytes() {
        return None;
    }
    let field = prefix.get(key + NAME.len()..)?;
    if field.get(..4)? != 8u32.to_le_bytes() {
        return None;
    } // GGUF_TYPE_STRING
    let size = usize::try_from(u64::from_le_bytes(field.get(4..12)?.try_into().ok()?)).ok()?;
    let template = std::str::from_utf8(field.get(12..)?.get(..size)?).ok()?;
    if template.len() > 12000 || template.contains("enable_thinking") || !template.contains(OPEN) {
        return None;
    }
    Some(template.replacen(OPEN, r"<|im_start|>assistant\n<think>\n\n</think>\n\n", 1))
}

pub(super) struct Local {
    child: Child,
    pub(super) http: reqwest::Client,
    pub(super) base: String,
    pub(super) key: String,
}

impl Local {
    // Dedicated, offline, short-lived worker. Never call the engine installer
    // or reuse an arbitrary endpoint configured by a chat provider.
    pub(super) fn start(root: &Path, model: &Path, projector: &Path) -> Result<Self, String> {
        let bin = root.join("engines/llama-server.exe");
        if !bin.is_file() || !model.is_file() || !projector.is_file() {
            return Err(
                "Mesin Kiln, model pilihan atau proyektor visual lokal tidak tersedia.".into(),
            );
        }
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|s| s.local_addr())
            .map_err(|e| e.to_string())?
            .port();
        let key = token();
        let base = format!("http://127.0.0.1:{port}");
        let mut command = Command::new(bin);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        if model.file_name().is_some_and(|n| n == "qwen3-vl-8b.gguf") {
            let mut header = Vec::new();
            std::fs::File::open(model)
                .and_then(|f| f.take(65536).read_to_end(&mut header))
                .map_err(|e| e.to_string())?;
            if let Some(template) = voice_template(&header) {
                command.args(["--jinja", "--chat-template", &template]);
            }
            command.args([
                "--fit-target",
                "512",
                "-ctk",
                "q8_0",
                "-ctv",
                "q8_0",
                "-ub",
                "256",
            ]);
        }
        let child = command
            .kill_on_drop(true)
            .arg("-m")
            .arg(model)
            .arg("--mmproj")
            .arg(projector)
            .args([
                "--offline",
                "--no-webui",
                "--no-slots",
                "--no-warmup",
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--api-key",
                &key,
                "-c",
                "8192",
                // Grounded answers and tool arguments should be repeatable.
                "--temp",
                "0",
                "--reasoning",
                "off",
                "--reasoning-budget",
                "0",
                "-np",
                "1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            child,
            http,
            base,
            key,
        })
    }
    pub(super) async fn wait_until_ready(&mut self) -> Result<(), String> {
        for _ in 0..180 {
            self.alive()?;
            if let Ok(res) = self
                .http
                .get(format!("{}/props", self.base))
                .bearer_auth(&self.key)
                .timeout(Duration::from_secs(2))
                .send()
                .await
            {
                if res.status().is_success() {
                    let props = res
                        .json::<Value>()
                        .await
                        .map_err(|_| "Status model tidak terbaca.")?;
                    if props["modalities"]["vision"] != true {
                        return Err("Mesin tidak mengonfirmasi kemampuan visual.".into());
                    }
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Err("Model lokal belum siap dalam batas waktu.".into())
    }
    fn alive(&mut self) -> Result<(), String> {
        if self.child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return Err("Mesin visual berhenti. Periksa memori dan berkas model lokal.".into());
        }
        Ok(())
    }
}

#[test]
fn only_repair_unconditional_thinking_template() {
    let key = b"tokenizer.chat_template";
    let mut bytes = (key.len() as u64).to_le_bytes().to_vec();
    bytes.extend_from_slice(key);
    bytes.extend_from_slice(&8u32.to_le_bytes());
    let text = r"vision_prefix<|im_start|>assistant\n<think>\n";
    bytes.extend_from_slice(&(text.len() as u64).to_le_bytes());
    bytes.extend_from_slice(text.as_bytes());
    assert!(voice_template(&bytes).unwrap().starts_with("vision_prefix"));
    assert!(voice_template(&bytes).unwrap().contains("</think>"));
    bytes.pop();
    assert_eq!(voice_template(&bytes), None);
    assert_eq!(voice_template(b"unrelated model"), None);
}
