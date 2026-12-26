//! Restrict the opt-in microphone check. No actions originate here.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
static OPENED: AtomicBool = AtomicBool::new(false);
static INPUT: Mutex<(usize, u8)> = Mutex::new((0, 0));

pub fn enabled() -> bool {
    std::env::var_os("KILN_CHROME_CHECK").is_some()
}
pub fn allow_native(intent: &str, target: &str) -> bool {
    if intent == "launch_app"
        && matches!(
            target.trim().to_ascii_lowercase().as_str(),
            "chrome" | "chrome.exe" | "google chrome"
        )
        && !OPENED.swap(true, Ordering::SeqCst)
    {
        eprintln!("PANDU_CHECK launch Chrome requested");
        return true;
    }
    false
}
fn chrome(win: usize) -> bool {
    use windows_sys::Win32::{
        Foundation::CloseHandle, System::Threading::*, UI::WindowsAndMessaging::*,
    };
    unsafe {
        let hwnd = win as *mut std::ffi::c_void;
        let mut pid = 0;
        if win == 0 || GetWindowThreadProcessId(hwnd, &mut pid) == 0 {
            return false;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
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
            return false;
        }
        let mut title = [0u16; 512];
        let len = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
        String::from_utf16_lossy(&title[..len as usize]).ends_with(" - Google Chrome")
    }
}
pub fn check(win: usize, p: &Primitive) -> Option<u8> {
    if !chrome(win) {
        return None;
    }
    let mut guard = INPUT.lock().unwrap();
    let input = std::mem::take(&mut *guard);
    let key = match p {
        Primitive::Key { chord } => chord.join("+").to_ascii_lowercase(),
        _ => String::new(),
    };
    let next = match p {
        Primitive::Key { .. }
            if matches!(
                key.as_str(),
                "ctrl+t" | "control+t" | "ctrl+l" | "control+l"
            ) =>
        {
            1
        }
        Primitive::Text(value)
            if input == (win, 1)
                && matches!(
                    value.trim_end_matches('/'),
                    "https://www.youtube.com" | "https://youtube.com"
                ) =>
        {
            2
        }
        Primitive::Key { .. } if input == (win, 2) && key == "enter" => 3,
        _ => return None,
    };
    Some(next)
}
pub fn commit(win: usize, next: u8) {
    *INPUT.lock().unwrap() = (win, next);
    eprintln!("PANDU_CHECK navigation stage {next}");
}
