mod overlay;
pub use overlay::*;
mod answer;
mod google;
mod model;
pub use google::*;
#[derive(serde::Deserialize)]
pub struct Cloud {
    provider: String,
    key: String,
}
enum Backend {
    Local(crate::db::LocalModelRecord),
    Remote(String, String, String),
}
fn cloud_backend(c: Cloud, id: String) -> Result<Backend, String> {
    let base = match c.provider.as_str() {
        "openai" => "https://api.openai.com/v1",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta/openai",
        "openrouter" => "https://openrouter.ai/api/v1",
        _ => return Err("Penyedia cloud tidak dikenal.".into()),
    };
    if c.key.trim().is_empty() || c.key.chars().any(char::is_control) {
        return Err("Kunci API tidak valid.".into());
    }
    Ok(Backend::Remote(base.into(), id, c.key.trim().to_owned()))
}
use serde_json::Value;
use std::{path::PathBuf, process::Stdio, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::mpsc,
};
fn token() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Default)]
pub struct Sessions(Mutex<Option<Session>>);
struct Session {
    id: String,
    sender: mpsc::Sender<String>,
    preview: tokio::sync::watch::Sender<String>,
}
impl Sessions {
    pub fn close(&self) {
        self.0.lock().unwrap().take();
        google::disconnect(None);
    }
}
#[tauri::command]
pub fn pandu_stop(state: tauri::State<Sessions>) {
    #[cfg(all(test, windows))]
    e2e::microphone::stopped();
    state.close()
}

fn profile(base: &str, model_id: &str) -> String {
    format!(
        r#"version = 1
[providers.kiln]
kind = "openai-compat"
endpoint = "{base}"
model = "{model_id}"
api_key_env = "KILN_MODEL_TOKEN"
vision_max_edge = 1280
[routing]
speech = "disabled"
brain = "kiln"
decide = "local"
motor = "direct"
verify = "kiln"
[control]
model_timeout_secs = 180
execution_mode = "standard"
unknown_text_focus = "block"
interrupt_on_external_input = true
[ui]
hud_style = "pill"
hud_anchor = "top-right"
"#
    )
}
struct PrivateDir(PathBuf);
impl Drop for PrivateDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn validate(text: &str) -> Result<(), String> {
    if text.is_empty()
        || text.len() > 4000
        || text.chars().any(char::is_control)
        || (text.starts_with('/') && text != "/resume")
        || text.eq_ignore_ascii_case("quit")
    {
        return Err("Gunakan satu instruksi teks biasa.".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn pandu_prepare(
    window: tauri::WebviewWindow,
    model_id: String,
    events: Channel<String>,
) -> Result<(), String> {
    #[cfg(test)]
    if std::env::var_os("KILN_AUDIO_ONLY").is_some() {
        return Ok(());
    }
    start_session(window, model_id, None, None, events).await
}

#[tauri::command]
pub async fn pandu_run(
    window: tauri::WebviewWindow,
    model_id: String,
    cloud: Option<Cloud>,
    text: String,
    events: Channel<String>,
) -> Result<(), String> {
    if window.label() != "pandu" {
        return Err("Buka panel Pandu.".into());
    }
    #[cfg(test)]
    if std::env::var_os("KILN_AUDIO_ONLY").is_some() {
        println!("Google result: {text}");
        if text.to_lowercase().contains("catatan") && text.to_lowercase().contains("halo") {
            static FIRST: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
            if FIRST.swap(false, std::sync::atomic::Ordering::SeqCst) {
                println!("Simulating running task, waiting for second utterance");
                return events
                    .send("state:Running".to_string())
                    .map_err(|e| e.to_string());
            }
            events
                .send("text:audio-verified".to_string())
                .map_err(|e| e.to_string())?;
            events
                .send("state:Ready".to_string())
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
        return Err("Transkripsi tidak sesuai".into());
    }
    let text = text.trim().to_owned();
    #[cfg(all(test, windows))]
    e2e::microphone::consume(&text)?;
    validate(&text)?;
    start_session(window, model_id, cloud, Some(text), events).await
}

async fn start_session(
    window: tauri::WebviewWindow,
    model_id: String,
    cloud: Option<Cloud>,
    text: Option<String>,
    events: Channel<String>,
) -> Result<(), String> {
    if window.label() != "pandu" {
        return Err("Buka panel Pandu.".into());
    }
    #[cfg(all(test, windows))]
    if e2e::microphone::enabled() && (cloud.is_some() || model_id != "qwen-3-5-4b-abliterated") {
        return Err("Uji hanya tersedia dengan Qwen 4B lokal.".into());
    }
    let app = window.app_handle().clone();
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let model = if let Some(c) = cloud {
        cloud_backend(c, model_id.clone())?
    } else {
        Backend::Local(
            crate::engine::installed_with_imports(&app, &app.state::<crate::db::Database>())?
                .into_iter()
                .find(|m| {
                    m.id == model_id
                        && m.supports_vision
                        && m.engine == "kilnEngine"
                        && m.mmproj_path.is_some()
                        && m.file_path.is_some()
                })
                .ok_or("Model visual lokal tidak tersedia.")?,
        )
    };
    if model_id.is_empty()
        || model_id.len() > 150
        || !model_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./:".contains(&c))
    {
        return Err("ID model tidak valid".into());
    }
    let state = app.state::<Sessions>();
    let id = token();
    let (tx, rx) = mpsc::channel(1);
    let (preview, hints) = tokio::sync::watch::channel(String::new());
    let hands_free = text.is_none();
    {
        let mut slot = state.0.lock().unwrap();
        if let Some(session) = slot.as_ref() {
            let Some(text) = text else { return Ok(()) };
            return session
                .sender
                .try_send(text)
                .map_err(|_| "Sesi sibuk atau sudah ditutup.".into());
        }
        if text.as_deref() == Some("/resume") {
            return Err("Tidak ada sesi yang dijeda.".into());
        }
        *slot = Some(Session {
            id: id.clone(),
            sender: tx,
            preview,
        });
    }
    tauri::async_runtime::spawn(async move {
        let result = tokio::time::timeout(
            Duration::from_secs(900),
            drive(root, model, text, rx, hands_free.then_some(hints), &events),
        )
        .await;
        let state = app.state::<Sessions>();
        let mut slot = state.0.lock().unwrap();
        if slot.as_ref().is_some_and(|x| x.id == id) {
            slot.take();
            let _ = events.send(match result {
                Ok(Err(e)) => format!("error:{e}"),
                Err(_) => "error:Batas sesi 15 menit tercapai.".into(),
                _ => "state:Terminated".into(),
            });
        }
    });
    Ok(())
}
async fn observe_once(child: &mut tokio::process::Child, query: &str) -> Result<String, String> {
    let mut input = child
        .stdin
        .take()
        .ok_or("Pandu tidak siap menerima pertanyaan.")?;
    input
        .write_all(format!("/view {query}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let mut out = BufReader::new(child.stdout.take().ok_or("Pandu tidak terhubung.")?).lines();
    let line = out.next_line().await.map_err(|e| e.to_string())?;
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Pandu tidak dapat membaca layar atau pengamatan diinterupsi.".into());
    }
    line.and_then(|s| serde_json::from_str::<String>(&s).ok())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Pandu tidak mendapat jawaban visual yang lengkap.".into())
}

async fn drive(
    root: PathBuf,
    model: Backend,
    mut first: Option<String>,
    mut rx: mpsc::Receiver<String>,
    previews: Option<tokio::sync::watch::Receiver<String>>,
    events: &Channel<String>,
) -> Result<(), String> {
    #[cfg(not(test))]
    let exe = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .with_file_name("kiln-deskdive.exe");
    #[cfg(test)]
    let exe = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/kiln-deskdive.exe");
    #[cfg(test)]
    let notes = std::env::var_os("KILN_NOTES").is_some();
    #[cfg(test)]
    let exe = if notes {
        exe.with_file_name("kiln-notes-test.exe")
    } else {
        exe
    };
    if !exe.is_file() {
        return Err("Komponen kiln-deskdive.exe belum dibangun.".into());
    }
    let mut worker = None;
    let (base, id, key) = match model {
        Backend::Remote(base, id, key) => (base, id, key),
        Backend::Local(model) => {
            let local = model::Local::start(
                &root,
                std::path::Path::new(model.file_path.as_ref().unwrap()),
                std::path::Path::new(model.mmproj_path.as_ref().unwrap()),
            )?;
            let opts = (
                format!("{}/v1", local.base),
                model.id.clone(),
                local.key.clone(),
            );
            worker = Some(local);
            opts
        }
    };
    if rx.is_closed() {
        return Ok(());
    }
    let dir = std::env::temp_dir().join(format!("kiln-deskdive-{}", token()));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let dir = PrivateDir(dir);
    let config = dir.0.join("kiln.toml");
    std::fs::write(&config, profile(&base, &id)).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.env_clear().current_dir(&dir.0);
    for k in [
        "SystemRoot",
        "WINDIR",
        "SystemDrive",
        "ComSpec",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
    ] {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    for k in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "XDG_CONFIG_HOME",
        "XDG_STATE_HOME",
    ] {
        cmd.env(k, &dir.0);
    }
    #[cfg(test)]
    let mut live_child = None;
    #[cfg(test)]
    if e2e::microphone::enabled() {
        cmd.env("KILN_CHROME_CHECK", "1");
    } else if std::env::var_os("KILN_LIVE_TEST").is_some() {
        assert!(!notes);
        let mut target = Command::new(exe.with_file_name("PanduLive.exe"));
        #[cfg(windows)]
        target.creation_flags(0x08000000);
        let mut target = target
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| e.to_string())?;
        cmd.env(
            "KILN_LIVE_PID",
            target.id().ok_or("No fixture")?.to_string(),
        );
        let mut lines = BufReader::new(target.stdout.take().unwrap()).lines();
        live_child = Some(target);
        let mut front = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(110);
        while let Ok(Ok(Some(s))) = tokio::time::timeout_at(deadline, lines.next_line()).await {
            println!("LIVE {s}");
            if s.ends_with(" FRONT") {
                front = true;
                break;
            }
        }
        if !front {
            return Err("Jendela uji belum aktif.".into());
        }
        tokio::spawn(async move {
            let mut open = false;
            let mut focus = false;
            while let Ok(Some(msg)) = lines.next_line().await {
                println!("LIVE {msg}");
                if msg.ends_with(" OPEN") {
                    open = true
                }
                if open && msg.ends_with(" FOCUS") {
                    focus = true
                }
                if focus && msg.ends_with(" EXACT") {
                    e2e::TYPED.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            }
        });
        tokio::time::sleep(Duration::from_millis(1600)).await;
    } else {
        cmd.env("KILN_DESKDIVE_FIXTURE", "1");
    }
    #[cfg(test)]
    if notes {
        std::fs::copy(
            exe.with_file_name("PanduNotes.exe"),
            dir.0.join("PanduNotes.exe"),
        )
        .map_err(|e| e.to_string())?;
        cmd.env("KILN_NOTES", "1");
        std::fs::write(&config, profile(&base, &id)).map_err(|e| e.to_string())?;
    }
    #[cfg(test)]
    let _target_guard = live_child;
    cmd.env("KILN_DESKDIVE", "1")
        .env("KILN_MODEL_TOKEN", &key)
        .arg("--config")
        .arg(config)
        .args(["run", "--text-only"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(all(test, windows))]
    if !e2e::microphone::enabled() && std::env::var_os("KILN_LIVE_TEST").is_none() {
        cmd.arg("--headless");
    }
    // Windows can take several seconds to create the process. Let local
    // conversation start immediately. The helper parks on stdin without
    // starting the desktop backend until it receives a complete instruction.
    #[cfg(test)]
    let starting = std::time::Instant::now();
    use answer::Route;
    let mut warm = false;
    let mut previews = previews;
    let mut dialogue = answer::Dialogue::default();
    let (mut child, first) = loop {
        let launching = tokio::task::spawn_blocking(move || {
            let result = cmd.spawn();
            #[cfg(test)]
            println!("Pandu helper spawn {:?}", starting.elapsed());
            (cmd, result)
        });
        let command = async {
            if let Some(local) = &mut worker {
                if !warm {
                    let startup = local.wait_until_ready();
                    tokio::pin!(startup);
                    loop {
                        tokio::select! {biased;
                            cmd=rx.recv()=>match cmd {
                                None=>return Ok(None),
                                Some(s)=>first=Some(s),
                            },
                            ready=&mut startup=>{ready?;break;}
                        }
                    }
                    warm = true;
                    #[cfg(test)]
                    println!("Local model ready: {id} {:?}", starting.elapsed());
                }
                if let Some(hints) = &mut previews {
                    return answer::converse(
                        local,
                        &id,
                        first.take(),
                        hints,
                        &mut rx,
                        events,
                        &mut dialogue,
                    )
                    .await;
                }
            }
            Ok(first.take().map(Route::Desktop))
        };
        let (process, decision) = tokio::join!(launching, command);
        let (reusable, result) = process.map_err(|e| e.to_string())?;
        cmd = reusable;
        let mut child = result.map_err(|e| e.to_string())?;
        if rx.is_closed() || !matches!(&decision, Ok(Some(_))) {
            let _ = child.kill().await;
            return decision.map(|_| ());
        }
        let Some(route) = decision? else {
            return Ok(());
        };
        if let Ok(correction) = rx.try_recv() {
            first = Some(correction);
            let _ = child.kill().await;
            continue;
        }
        match route {
            Route::Desktop(instruction) => break (child, instruction),
            Route::View { question, query } => {
                #[cfg(test)]
                println!("Voice route: one confirmed screen observation");
                // The observation uses a single-use helper. It never receives
                // an action and no screen pixels survive in the dialogue.
                events
                    .send("state:Running".into())
                    .map_err(|e| e.to_string())?;
                let result = tokio::select! {biased;
                    next=rx.recv()=>{
                        let _ = child.kill().await;
                        if next.is_none(){return Ok(())}
                        first=next;
                        continue;
                    }
                    r=tokio::time::timeout(Duration::from_secs(25), observe_once(&mut child, &query))=>r
                };
                let reply = result.map_err(|_| "Waktu membaca layar habis.")??;
                dialogue.record(question, &reply);
                events
                    .send(format!("text:{reply}"))
                    .map_err(|e| e.to_string())?;
                events
                    .send("state:Ready".into())
                    .map_err(|e| e.to_string())?;
            }
        }
    };
    #[cfg(test)]
    if std::env::var_os("KILN_VOICE_REPLY").is_some() {
        return Err("Percakapan uji tidak memerlukan kendali desktop.".into());
    }
    let mut input = child.stdin.take().unwrap();
    #[cfg(test)]
    println!(
        "Sending confirmed request to desktop after {:?}",
        starting.elapsed()
    );
    let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut err = BufReader::new(child.stderr.take().unwrap()).lines();
    let mut stdout_open = true;
    let mut last = String::new();
    let mut pending = Some(first);
    loop {
        if rx.is_closed() {
            break;
        }
        if let Some(text) = pending.take() {
            input
                .write_all(format!("{text}\n").as_bytes())
                .await
                .map_err(|e| e.to_string())?;
        }
        tokio::select! {biased;
        next=rx.recv()=>{if next.is_none(){break}pending=next;}
        line=out.next_line(),if stdout_open=>match line.map_err(|e|e.to_string())?{
        Some(t) if !t.is_empty()=>{
            if let Ok(delta)=serde_json::from_str::<String>(&t) {
                events.send(format!("text:{delta}")).map_err(|e|e.to_string())?;
            }
        },
        None=>stdout_open=false,_=>{}
        },
        line=err.next_line()=>match line.map_err(|e|e.to_string())?{
        #[cfg(all(test,windows))]
        Some(ref t) if {e2e::microphone::trace(t); t.starts_with("PANDU_CHECK ")}=>{},
        Some(t)=>if cfg!(test) && t.starts_with("PANDU_TIME "){println!("{t}")}else if let Some(result)=t.strip_prefix("PANDU_RESULT "){events.send(format!("outcome:{result}")).map_err(|e|e.to_string())?}else if cfg!(test) && t.starts_with("KILN_IMAGE "){println!("{t}"); #[cfg(test)] if t=="KILN_IMAGE VALUE halo" {crate::pandu::e2e::TYPED.store(true,std::sync::atomic::Ordering::SeqCst);}}else if let Some(s)=t.strip_prefix("KILN_STATE "){events.send(format!("state:{s}")).map_err(|e|e.to_string())?}else{last=t.replace(&key,"***").chars().take(280).collect()},
        None=>{let status=child.wait().await.map_err(|e|e.to_string())?;return if status.success(){Ok(())}else{Err(format!("Pandu berhenti ({status}). {last}"))}}
        }
        }
    }
    let _ = input.write_all(b"/stop\n").await;
    drop(input);
    if tokio::time::timeout(Duration::from_millis(500), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    Ok(())
}
#[test]
fn pandu_commands() {
    for x in ["a\n/resume", "/reconnect", "quit", ""] {
        assert!(validate(x).is_err())
    }
    assert!(validate("Buka catatan").is_ok());
}

#[cfg(all(windows, test))]
mod e2e;
