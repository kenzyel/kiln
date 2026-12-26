//! A single headless recognizer for one opt-in voice session. PCM only goes
//! through the private loopback stream. Chrome never gets a microphone grant.
use axum::{
    body::Body,
    http::{HeaderMap, StatusCode},
    response::Html,
    routing::{get, post},
    Router,
};
use std::{
    convert::Infallible,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, Manager};
use tokio::sync::{mpsc, oneshot};

struct Stream {
    id: String,
    audio: mpsc::Sender<String>,
    stop: oneshot::Sender<()>,
}
static LIVE: Mutex<Option<Stream>> = Mutex::new(None);

pub(super) fn disconnect(id: Option<&str>) {
    let mut live = LIVE.lock().unwrap();
    if live
        .as_ref()
        .is_some_and(|s| id.is_none_or(|id| id == s.id))
    {
        if let Some(s) = live.take() {
            let _ = s.stop.send(());
        }
    }
}

#[tauri::command]
pub fn google_stop(window: tauri::WebviewWindow, id: String) {
    if window.label() == "pandu" {
        disconnect(Some(&id));
    }
}

// Each audio packet is 40ms at 16kHz, mono, signed 16-bit PCM, in base64.
// A bounded queue prevents delayed execution of arbitrarily old speech.
#[tauri::command]
pub fn google_audio(
    window: tauri::WebviewWindow,
    id: String,
    packet: String,
) -> Result<(), String> {
    if window.label() != "pandu"
        || (packet != "end"
            && (packet.len() != 1708
                || !packet
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))))
    {
        return Err("Paket suara tidak valid.".into());
    }
    let live = LIVE.lock().unwrap();
    let s = live
        .as_ref()
        .filter(|s| s.id == id)
        .ok_or("Sesi suara sudah berakhir.")?;
    s.audio
        .try_send(packet)
        .map_err(|_| "Aliran suara terputus atau tertinggal. Ulangi perintah.".into())
}

#[tauri::command]
pub async fn google_stt(
    window: tauri::WebviewWindow,
    events: Channel<String>,
) -> Result<String, String> {
    if window.label() != "pandu" {
        return Err("Buka Pandu".into());
    }
    let chrome = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|p| std::path::PathBuf::from(p).join("Google/Chrome/Application/chrome.exe"))
        .find(|p| p.is_file())
        .ok_or("Google Chrome tidak ditemukan. Pilih Whisper lokal.")?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let path = format!("/{}", super::token());
    let origin = format!(
        "http://{}",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    let url = format!("{origin}{path}");
    let (audio, rx) = mpsc::channel::<String>(100);
    let reader = Arc::new(Mutex::new(Some(rx)));
    let reply = events.clone();
    let key = super::token();
    let id = key.clone();
    let app = Router::new()
        .route(
            &path,
            get(|| async {
                (
                    [
                        ("Cache-Control", "no-store"),
                        ("X-Frame-Options", "DENY"),
                        ("Referrer-Policy", "no-referrer"),
                    ],
                    Html(include_str!("google.html")),
                )
            }),
        )
        .route(
            &format!("{path}/audio"),
            get(move |headers: HeaderMap| async move {
                if headers.get("sec-fetch-site").and_then(|v| v.to_str().ok())
                    != Some("same-origin")
                {
                    return Err(StatusCode::FORBIDDEN);
                }
                let rx = reader.lock().unwrap().take().ok_or(StatusCode::GONE)?;
                let packets = futures_util::stream::unfold(rx, |mut queue| async move {
                    let packet = queue.recv().await?;
                    Some((Ok::<_, Infallible>(format!("{packet}\n")), queue))
                });
                Ok((
                    [
                        ("Content-Type", "application/octet-stream"),
                        ("X-Content-Type-Options", "nosniff"),
                        ("Cache-Control", "no-store"),
                    ],
                    Body::from_stream(packets),
                ))
            }),
        )
        .route(
            &format!("{path}/result"),
            post(move |headers: HeaderMap, text: String| async move {
                if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(origin.as_str())
                    || text.len() > 4096
                    || !matches!(
                        text.split(':').next(),
                        Some("ready" | "partial" | "final" | "error" | "started")
                    )
                {
                    return StatusCode::FORBIDDEN;
                }
                if !LIVE.lock().unwrap().as_ref().is_some_and(|s| s.id == key) {
                    return StatusCode::GONE;
                }
                if let Some(hint) = text.strip_prefix("partial:") {
                    let sessions = window.state::<super::Sessions>();
                    if let Some(session) = sessions.0.lock().unwrap().as_ref() {
                        let _ = session.preview.send(hint.into());
                    };
                }
                #[cfg(all(test, windows))]
                if super::e2e::microphone::enabled() {
                    super::e2e::microphone::google(&text)
                } else {
                    println!("Google: {text}")
                }
                if reply.send(text).is_err() {
                    return StatusCode::GONE;
                }
                StatusCode::NO_CONTENT
            }),
        );
    let profile = std::env::temp_dir().join(format!("kiln-stt-{}", super::token()));
    std::fs::create_dir(&profile).map_err(|e| e.to_string())?;
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let opened = tokio::process::Command::new(chrome)
        .kill_on_drop(true)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-sync",
            "--disable-background-mode",
        ])
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    let Ok(mut child) = opened else {
        task.abort();
        let _ = std::fs::remove_dir(&profile);
        return Err("Chrome gagal dibuka.".into());
    };
    let (stop, cancelled) = oneshot::channel();
    LIVE.lock().unwrap().replace(Stream {
        id: id.clone(),
        audio,
        stop,
    });
    let key = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _=cancelled=>{},
            _=tokio::time::sleep(Duration::from_secs(900))=>{let _=events.send("error:timeout".into());},
            _=child.wait()=>{let _=events.send("error:chrome".into());}
        }
        disconnect(Some(&key));
        task.abort();
        let _ = child.kill().await;
        for _ in 0..12 {
            if tokio::fs::remove_dir_all(&profile).await.is_ok() || !profile.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    });
    Ok(id)
}
