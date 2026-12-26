//! Opt-in check of the real Pandu WebView. Count events without retaining
//! audio, transcriptions, screenshots, account names or browser titles.
use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};

static ENABLED: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static ACTIVE: AtomicBool = AtomicBool::new(false);
static FINALS: AtomicUsize = AtomicUsize::new(0);
static WHILE_BUSY: AtomicBool = AtomicBool::new(false);
static FRAMES: AtomicUsize = AtomicUsize::new(0);
static ACCEPTED: AtomicUsize = AtomicUsize::new(0);
static SPOKEN: Mutex<Option<String>> = Mutex::new(None);
pub fn enable() {
    ENABLED.store(true, SeqCst)
}
pub fn enabled() -> bool {
    ENABLED.load(SeqCst)
}
pub fn stopped() {
    STOP.store(true, SeqCst)
}
pub fn google(message: &str) {
    match message.split_once(':') {
        Some(("final", text)) => {
            *SPOKEN.lock().unwrap() = Some(text.trim().to_owned());
            println!("PANDU mic final {}", FINALS.fetch_add(1, SeqCst) + 1);
        }
        Some(("error", _)) => println!("PANDU recognition error"),
        _ if message == "started" || message == "ready" => println!("PANDU mic {message}"),
        _ => {}
    }
}
pub fn consume(text: &str) -> Result<(), String> {
    if !enabled() || text == "/resume" {
        return Ok(());
    }
    if SPOKEN.lock().unwrap().take().as_deref() != Some(text.trim()) {
        return Err("Uji mikrofon memerlukan perintah suara.".into());
    }
    let busy = ACTIVE.load(SeqCst);
    let lower = text.to_lowercase();
    println!(
        "PANDU received spoken command busy={busy} browser={} site={} tab={}",
        lower.contains("chrome"),
        lower.contains("youtube"),
        lower.contains("tab")
    );
    if busy {
        WHILE_BUSY.store(true, SeqCst)
    }
    Ok(())
}
pub fn trace(t: &str) {
    if !enabled() {
        return;
    }
    if let Some(state) = t.strip_prefix("KILN_STATE ") {
        ACTIVE.store(matches!(state, "Opening" | "Running"), SeqCst);
        println!("PANDU engine state {state}");
    } else if t.starts_with("PANDU_RESULT ") {
        println!("{t}");
    } else if let Some(event) = t.strip_prefix("PANDU_CHECK ") {
        if event == "image" {
            FRAMES.fetch_add(1, SeqCst);
        }
        if event == "accepted" {
            ACCEPTED.fetch_add(1, SeqCst);
        }
        println!("PANDU {event}");
    }
}

// Only the foreground Chrome process is checked. Never print the title.
fn chrome() -> (bool, bool) {
    use windows_sys::Win32::{
        Foundation::CloseHandle, System::Threading::*, UI::WindowsAndMessaging::*,
    };
    unsafe {
        let win = GetForegroundWindow();
        let mut pid = 0;
        if win.is_null() || GetWindowThreadProcessId(win, &mut pid) == 0 {
            return (false, false);
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return (false, false);
        }
        let mut exe = [0u16; 512];
        let mut len = exe.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, exe.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0
            || !String::from_utf16_lossy(&exe[..len as usize])
                .to_ascii_lowercase()
                .ends_with("\\chrome.exe")
        {
            return (false, false);
        }
        let mut title = [0u16; 512];
        let size = GetWindowTextW(win, title.as_mut_ptr(), title.len() as i32);
        let title = String::from_utf16_lossy(&title[..size as usize]);
        let page = title.split(" - ").next().unwrap_or("").trim();
        let page = page.split_once(") ").map_or(page, |(_, s)| s);
        (true, page.eq_ignore_ascii_case("YouTube"))
    }
}

pub async fn monitor(app: &tauri::AppHandle) -> bool {
    let start = std::time::Instant::now();
    let mut chrome_seen = false;
    let mut youtube = false;
    let mut count = 0;
    println!("PANDU READY manual microphone only");
    while start.elapsed().as_secs() < 210 && app.get_webview_window("pandu").is_some() {
        if STOP.load(SeqCst) {
            break;
        }
        if ACCEPTED.load(SeqCst) > 0 {
            let (browser, page) = chrome();
            if browser && !chrome_seen {
                println!("PANDU Chrome foreground");
                chrome_seen = true;
            }
            count = if page { count + 1 } else { 0 };
            if count >= 4 && !youtube {
                println!("PANDU Chrome YouTube foreground stable");
                youtube = true;
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let accepted = ACCEPTED.load(SeqCst);
    let busy = WHILE_BUSY.load(SeqCst);
    let frames = FRAMES.load(SeqCst);
    let stop = STOP.load(SeqCst);
    println!("PANDU live accepted={accepted} busy={busy} frames={frames} chrome={chrome_seen} youtube={youtube} stop={stop}");
    accepted >= 2 && busy && frames > 0 && youtube && stop
}
