//! Explicitly enabled integration harness. Never compiled into a distributed application.
use super::*;
use crate::db::Database;

use tauri::Manager;
#[path = "microphone.rs"]
pub(super) mod microphone;

pub(super) static WAV: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub(super) static TYPED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(super) struct WebTest {
    pub directory: std::path::PathBuf,
    report: tokio::sync::mpsc::UnboundedSender<(bool, String, u32)>,
}
#[tauri::command]
fn sandbox_report(state: tauri::State<WebTest>, ok: bool, reason: String, decisions: u32) {
    let _ = state.report.send((ok, reason, decisions));
}
#[tauri::command]
fn sandbox_trace(status: String) {
    println!("overlay: {status}")
}
#[test]
#[ignore = "Tauri + synthetic speech. KILN_VOICE_REPLY uses Google STT and an isolated display. Requires custom-protocol."]
fn pandu_overlay_native() {
    assert_eq!(
        std::env::var("KILN_INTERACTIVE_FIXTURE").as_deref(),
        Ok("1")
    );
    panel(false)
}

#[test]
#[ignore = "Real desktop. Requires the speaker at the laptop, explicit consent and a manual press of Suara."]
fn pandu_microphone_desktop() {
    assert_eq!(std::env::var("KILN_PERSON_PRESENT").as_deref(), Ok("1"));
    for name in [
        "KILN_LIVE_TEST",
        "KILN_INTERACTIVE_FIXTURE",
        "KILN_NOTES",
        "KILN_VOICE_REPLY",
        "KILN_AUDIO_ONLY",
        "KILN_VOICE_TEST",
    ] {
        assert!(std::env::var_os(name).is_none());
    }
    microphone::enable();
    panel(true)
}

fn panel(real: bool) {
    assert!(!tauri::is_dev());
    let dir = std::env::temp_dir().join(format!("KilnPanel-{}", token()));
    std::fs::create_dir(&dir).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = tauri::Builder::default()
        .any_thread()
        .manage(Database::open_in_memory().unwrap())
        .manage(Sessions::default())
        .manage(WebTest {
            directory: dir.join("web"),
            report: tx,
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == "pandu" {
                window.state::<Sessions>().close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            sandbox_trace,
            sandbox_report,
            crate::db_list_local_models,
            google_stt,
            google_audio,
            pandu_prepare,
            google_stop,
            crate::voice::pandu_voice_ready,
            crate::voice::voice_transcribe_wav,
            pandu_resize,
            pandu_run,
            pandu_stop
        ])
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    handle.manage(crate::voice::VoiceSupervisor::new(
        handle.path().app_data_dir().unwrap(),
    ));

    let (finished, done) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move {
        open_pandu(handle.clone()).await.unwrap();
        let overlay = handle.get_webview_window("pandu").unwrap();
        if real {
            // No eval, generated audio, injected clicks or demo window.
            let passed = microphone::monitor(&handle).await;
            handle.state::<Sessions>().close();
            let _ = overlay.destroy();
            let _ = finished.send(passed);
            return;
        }
        tokio::time::sleep(Duration::from_millis(1800)).await;
        let live = std::env::var_os("KILN_LIVE_TEST").is_some();
        let reply_test = std::env::var_os("KILN_VOICE_REPLY").is_some();
        if !live && !reply_test {
            overlay.hide().unwrap();
        }
        let audio_only = std::env::var_os("KILN_AUDIO_ONLY").is_some();
        let notes = audio_only || live || std::env::var_os("KILN_NOTES").is_some();
        if reply_test {
            assert!(!notes);
            assert!(std::env::var_os("KILN_VOICE_TEST").is_none());
        }
        let spoken = std::env::var("KILN_VOICE_TEST").unwrap_or_else(|_| {
            if reply_test {return "Pandu, jawab dengan singkat dalam bahasa Indonesia. Apa nama ibu kota negara Jepang?".into()}
            if notes {return "Klik tombol buka catatan. Kemudian klik kolom putih dan ketik kata halo dengan huruf kecil.".into()}
            "Lihat layar sekarang. Apa warna latar belakangnya? Jawab dalam bahasa Indonesia."
                .into()
        });
        let wav = crate::voice::voice_synthesize_speech(handle.clone(), spoken, "news-id".into())
            .await
            .unwrap();

        WAV.set(wav.clone()).unwrap();
        let again = if reply_test {
            crate::voice::voice_synthesize_speech(
                handle.clone(),
                "Jawab singkat saja, berapa hasil dari tujuh ditambah delapan?".into(),
                "news-id".into(),
            )
            .await
            .unwrap()
        } else {
            wav.clone()
        };
        let screen = if reply_test {
            crate::voice::voice_synthesize_speech(
                handle.clone(),
                "Lihat layar sekarang, apa warna latar layar ini? Jawab dengan satu kata.".into(),
                "news-id".into(),
            )
            .await
            .unwrap()
        } else {
            String::new()
        };
        let follow_up = if reply_test {
            crate::voice::voice_synthesize_speech(
                handle.clone(),
                "Terjemahkan jawaban terakhirmu ke bahasa Inggris. Jawab satu kata saja.".into(),
                "news-id".into(),
            )
            .await
            .unwrap()
        } else {
            String::new()
        };
        overlay
            .eval(
                include_str!("../../tests/fixtures/pandu-overlay.js")
                    .replace(
                        "__GOOGLE__",
                        if reply_test
                            || audio_only
                            || live && std::env::var_os("KILN_GOOGLE_TEST").is_some()
                        {
                            "true"
                        } else {
                            "false"
                        },
                    )
                    .replace("__NOTES__", if notes { "true" } else { "false" })
                    .replace("__REPLY__", if reply_test { "true" } else { "false" })
                    .replace("__SECOND__", &serde_json::to_string(&again).unwrap())
                    .replace(
                        "__TEST_MODEL__",
                        if std::env::var_os("KILN_TEST_VL8").is_some() {
                            "qwen3-vl-8b"
                        } else {
                            "qwen-3-5-4b-abliterated"
                        },
                    )
                    .replace(
                        "__SCREEN_FIRST__",
                        if std::env::var_os("KILN_TEST_SCREEN_FIRST").is_some() {
                            "true"
                        } else {
                            "false"
                        },
                    )
                    .replace("__SCREEN__", &serde_json::to_string(&screen).unwrap())
                    .replace("__FOLLOW_UP__", &serde_json::to_string(&follow_up).unwrap())
                    .replace("__AUDIO__", &serde_json::to_string(&wav).unwrap()),
            )
            .unwrap();
        let report = tokio::time::timeout(Duration::from_secs(220), rx.recv()).await;
        println!("DeskDive fixture: {report:?}");
        handle.state::<Sessions>().close();
        overlay.destroy().unwrap();
        finished
            .send(
                matches!(report, Ok(Some((true, _, _))))
                    && (audio_only || !notes || TYPED.load(std::sync::atomic::Ordering::SeqCst)),
            )
            .unwrap();
    });
    let started = std::time::Instant::now();
    let outcome = loop {
        #[allow(deprecated)]
        app.run_iteration(|_, _| {});
        match done.try_recv() {
            Ok(ok) => break ok,
            Err(std::sync::mpsc::TryRecvError::Disconnected) => break false,
            _ => {}
        }
        if started.elapsed().as_secs() > 275 {
            break false;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    for _ in 0..12 {
        #[allow(deprecated)]
        app.run_iteration(|_, _| {});
        std::thread::sleep(Duration::from_millis(25));
    }
    drop(app);
    std::thread::sleep(Duration::from_millis(900));
    // Only the random private directory created by this test, never Kiln's profile.
    if dir.parent() == Some(std::env::temp_dir().as_path()) && !dir.is_symlink() {
        if let Err(err) = std::fs::remove_dir_all(&dir) {
            println!("Sandbox cleanup {dir:?}: {err}")
        }
    }
    assert!(outcome);
}
