use crate::computer::{
    describe_action, validate_action_target, ComputerAction as Action, ComputerActionResult,
};
use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Target {
    pub handle: usize,
    pub(crate) pid: u32,
    pub title: String,
    pub(crate) exe: String,
    pub width: i32,
    pub height: i32,
}
#[tauri::command]
pub fn chat_windows() -> Vec<Target> {
    #[cfg(windows)]
    {
        let _pixels = win::PhysicalPixels::enter();
        win::list()
    }
    #[cfg(not(windows))]
    {
        vec![]
    }
}
// Resolve just the granted HWND. Don't enumerate unrelated windows on each frame.
pub(crate) fn current(handle:usize)->Option<Target> {
    #[cfg(windows)] {
        let _pixels=win::PhysicalPixels::enter();
        unsafe { win::inspect(handle as _) }
    }
    #[cfg(not(windows))] { let _=handle; None }
}
pub(crate) fn activate_approved(t:&Target)->Result<(),String>{
    #[cfg(windows)] {
        let _pixels=win::PhysicalPixels::enter();
        win::activate(t)
    }
    #[cfg(not(windows))]
    {let _=t;Err("Windows required".into())}
}
#[cfg(windows)]
fn revalidate(t: &Target, apps: &[String], a: &Action, label: Option<&str>) -> Result<(), String> {
    // A focus change may move or replace a toolbar. Re-read AFTER activation,
    // and never reacquire focus once the final check has begun.
    win::activate(t)?;
    verify_control(t,apps,a,label)
}
#[cfg(windows)]
fn verify_control(t:&Target,apps:&[String],a:&Action,label:Option<&str>)->Result<(),String>{
    if matches!(a,Action::TypeText{..}) && label==Some("uia-editable") {
        crate::window_label::resolve(t,apps,"uia-editable")?;
        return Ok(())
    }
    if let Some(name) = label {
        if crate::window_label::resolve(t, apps, name)? != *a {
            return Err("Posisi berubah. Klik dibatalkan.".into());
        }
    }

    Ok(())
}
pub fn send_approved(
    t: &Target,
    apps: &[String],
    a: &Action,
    label: Option<&str>,
    cancelled: impl Fn() -> bool,
) -> Result<ComputerActionResult, String> {
    validate_action_target(true, &t.title, apps, a)?;
    #[cfg(windows)]
    {
        let _pixels = win::PhysicalPixels::enter();
        if cancelled() {
            return Err("Tindakan dibatalkan.".into());
        }
        revalidate(t, apps, a, label)?;
        if cancelled() {
            return Err("Tindakan dibatalkan.".into());
        }
        win::send(t, a, cancelled)?;
    }
    #[cfg(not(windows))]
    {
        return Err("Windows required".into());
    }
    Ok(ComputerActionResult {
        ok: true,
        summary: describe_action(a),
        active_window_title: t.title.clone(),
    })
}
#[cfg(windows)]
mod win {
    use super::*;
    use windows_sys::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT,
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows_sys::Win32::{
        Foundation::*,
        Graphics::Gdi::ClientToScreen,
        System::Threading::*,
        UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    };
    // IPC, OCR and input dispatch may run on different worker threads.
    // Client bounds and the final hit test must agree on physical pixels.
    pub(super) struct PhysicalPixels(DPI_AWARENESS_CONTEXT);
    impl PhysicalPixels {
        pub(super) fn enter() -> Self {
            Self(unsafe {
                SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
            })
        }
    }
    impl Drop for PhysicalPixels {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    SetThreadDpiAwarenessContext(self.0);
                }
            }
        }
    }
    pub(super) unsafe fn inspect(h: HWND) -> Option<Target> {
        let mut pid = 0;
        GetWindowThreadProcessId(h, &mut pid);
        if pid == 0 || pid == std::process::id() || IsWindowVisible(h) == 0 || IsIconic(h) != 0 {
            return None;
        }
        let mut buf = [0u16; 1024];
        let n = GetWindowTextW(h, buf.as_mut_ptr(), 1024);
        if n <= 0 || n >= 1023 {
            return None;
        }
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if p.is_null() {
            return None;
        }
        let mut len = 1024;
        let ok = QueryFullProcessImageNameW(p, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(p);
        if ok == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let exe = std::path::Path::new(&path)
            .file_name()?
            .to_str()?
            .to_ascii_lowercase();
        if crate::computer::is_blocked_window_title(&title)
            || crate::computer::is_blocked_window_title(&exe)
            || matches!(
                exe.as_str(),
                "windowsterminal.exe"
                    | "pwsh.exe"
                    | "consent.exe"
                    | "credentialuibroker.exe"
                    | "kiln.exe"
            )
        {
            return None;
        }
        let mut rect = RECT::default();
        if GetClientRect(h, &mut rect) == 0 || rect.right <= 0 || rect.bottom <= 0 {
            return None;
        }
        Some(Target {
            handle: h as usize,
            pid,
            title,
            exe,
            width: rect.right,
            height: rect.bottom,
        })
    }
    unsafe extern "system" fn collect(h: HWND, data: LPARAM) -> i32 {
        if let Some(t) = inspect(h) {
            (*(data as *mut Vec<Target>)).push(t)
        }
        1
    }
    pub fn list() -> Vec<Target> {
        let mut out = Vec::new();
        unsafe {
            EnumWindows(Some(collect), &mut out as *mut _ as isize);
        }
        out
    }
    pub(super) fn activate(t: &Target) -> Result<(), String> {
        let h = t.handle as HWND;
        unsafe {
            if inspect(h).as_ref() != Some(t) {
                return Err("Target berubah. Pilih ulang jendela.".into());
            }
            if GetForegroundWindow() == h {
                return Ok(());
            }
            // Windows can complete activation asynchronously. Do not force it
            // with simulated keys or attach to another application's input queue.
            SetForegroundWindow(h);
            let start = std::time::Instant::now();
            while GetForegroundWindow() != h {
                if start.elapsed() >= std::time::Duration::from_secs(3) {
                    return Err("Windows belum mengaktifkan jendela tujuan. Buka jendela itu dan ulangi langkah ini. Tidak ada input dikirim.".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            if inspect(h).as_ref() != Some(t) {
                return Err("Jendela berubah setelah aktif. Pilih ulang target.".into());
            }
            Ok(())
        }
    }
    pub(super) unsafe fn pointer_destination(t: &Target, x: i32, y: i32) -> Result<POINT, String> {
        let h = t.handle as HWND;
        if GetForegroundWindow() != h || inspect(h).as_ref() != Some(t) {
            return Err("Jendela berubah atau kehilangan fokus.".into());
        }
        if !(0..t.width).contains(&x) || !(0..t.height).contains(&y) {
            return Err("Di luar area aplikasi".into());
        }
        let mut pt = POINT { x, y };
        if ClientToScreen(h, &mut pt) == 0 { return Err("Koordinat tidak tersedia".into()) }
        if GetAncestor(WindowFromPoint(pt), GA_ROOT) != h {
            return Err("Posisi tertutup atau tidak tersedia".into());
        }
        Ok(pt)
    }
    pub(super) fn send(t: &Target, a: &Action, cancelled: impl Fn() -> bool) -> Result<(), String> {
        unsafe {
            let h = t.handle as HWND;
            let check = || {
                if inspect(h).as_ref() == Some(t) && GetForegroundWindow() == h {
                    Ok(())
                } else {
                    Err("Jendela berubah atau tidak aktif. Pilih ulang target.")
                }
            };
            check()?;
            for key in [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN] {
                if GetAsyncKeyState(key as i32) < 0 {
                    return Err("Lepaskan tombol pengubah dahulu".into());
                }
            }
            let mut inputs = Vec::new();
            let mut key = |vk, scan, flags| {
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: scan,
                            dwFlags: flags,
                            ..Default::default()
                        },
                    },
                })
            };
            match a {
                Action::TypeText { text } => {
                    if text.chars().any(char::is_control) {
                        return Err("Gunakan hotkey terpisah untuk tombol kontrol".into());
                    }
                    for c in text.encode_utf16() {
                        key(0, c, KEYEVENTF_UNICODE);
                        key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
                    }
                }
                Action::Hotkey { keys } => {
                    let ks = match keys.to_ascii_lowercase().as_str() {
                        "enter" => vec![VK_RETURN],
                        "tab" => vec![VK_TAB],
                        "backspace" => vec![VK_BACK],
                        "escape" => vec![VK_ESCAPE],
                        "ctrl+a" => vec![VK_CONTROL, VK_A],
                        "ctrl+z" => vec![VK_CONTROL, VK_Z],
                        "ctrl+s" => vec![VK_CONTROL, VK_S],
                        _ => return Err("Pintasan tidak diizinkan di Chat".into()),
                    };
                    for &k in &ks {
                        key(k, 0, 0)
                    }
                    for &k in ks.iter().rev() {
                        key(k, 0, KEYEVENTF_KEYUP)
                    }
                }
                _ => {
                    let (x, y) = match a {
                        Action::Click { x, y, .. }
                        | Action::DoubleClick { x, y }
                        | Action::Move { x, y } => (*x, *y),
                        _ => (t.width / 2, t.height / 2),
                    };
                    let pt = pointer_destination(t, x, y)?;
                    if cancelled() { return Err("Tindakan dibatalkan.".into()); }
                    if SetCursorPos(pt.x, pt.y) == 0 {
                        return Err("Posisi tertutup atau tidak tersedia".into());
                    }
                    let mut cur = POINT::default();
                    if GetCursorPos(&mut cur) == 0
                        || cur.x != pt.x
                        || cur.y != pt.y
                        || GetAncestor(WindowFromPoint(cur), GA_ROOT) != h
                    {
                        return Err("Posisi berubah".into());
                    }
                    let mut mouse = |flags, data| {
                        inputs.push(INPUT {
                            r#type: INPUT_MOUSE,
                            Anonymous: INPUT_0 {
                                mi: MOUSEINPUT {
                                    dwFlags: flags,
                                    mouseData: data,
                                    ..Default::default()
                                },
                            },
                        })
                    };
                    match a {
                        Action::Move { .. } => return Ok(()),
                        Action::Scroll { delta_y } => mouse(MOUSEEVENTF_WHEEL, *delta_y as u32),
                        _ => {
                            let (down, up) = match a {
                                Action::Click { button, .. }
                                    if button.eq_ignore_ascii_case("right") =>
                                {
                                    (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
                                }
                                Action::Click { button, .. }
                                    if button.eq_ignore_ascii_case("middle") =>
                                {
                                    (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP)
                                }
                                _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                            };
                            mouse(down, 0);
                            mouse(up, 0);
                            if matches!(a, Action::DoubleClick { .. }) {
                                mouse(down, 0);
                                mouse(up, 0)
                            }
                        }
                    }
                }
            }
            check()?;
            if cancelled() {
                return Err("Tindakan dibatalkan.".into());
            }
            // Submit paired press/release events together. Never release a user's keys.
            let size = std::mem::size_of::<INPUT>() as i32;
            let batch = if matches!(a, Action::TypeText { .. }) { 2 } else { inputs.len() };
            for part in inputs.chunks(batch.max(1)) {
                if cancelled() { return Err("Input dihentikan. Periksa hasil parsial.".into()); }
                check()?;
                let sent = SendInput(part.len() as u32, part.as_ptr(), size) as usize;
                if sent != part.len() {
                    if sent > 0 {
                        // Complete only unmatched releases after a partial Windows write.
                        for event in part[sent..].iter().filter(|e| {
                            if e.r#type == INPUT_KEYBOARD { e.Anonymous.ki.dwFlags & KEYEVENTF_KEYUP != 0 }
                            else { e.Anonymous.mi.dwFlags & (MOUSEEVENTF_LEFTUP|MOUSEEVENTF_RIGHTUP|MOUSEEVENTF_MIDDLEUP) != 0 }
                        }) { SendInput(1, event, size); }
                    }
                    return Err("Windows tidak menerima seluruh input".into());
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_missing_or_protected_targets() {
        let mut target = Target {
            handle: 0,
            pid: 0,
            title: "Test".into(),
            exe: "test.exe".into(),
            width: 20,
            height: 20,
        };
        let action = Action::Move { x: 10, y: 10 };
        assert!(send_approved(&target, &[], &action, None, || false).is_err());
        assert!(
            send_approved(&target, &["other".into()], &action, None, || false)
                .unwrap_err()
                .contains("approved")
        );
        target.title = "Windows Security".into();
        assert!(send_approved(&target, &[], &action, None, || false)
            .unwrap_err()
            .contains("protected"));
    }
    // Only takes measurements in the spawned canvas. A tester supplies the actual
    // clicks so the test can never move the user's pointer or approve a prompt.
    #[cfg(windows)]
    #[test]
    #[ignore = "interactive Windows test, requires Python Tk and a visible desktop"]
    fn live_chat_navigation() {
        use std::{
            io::{BufRead, BufReader},
            process::{Command, Stdio},
        };
        use windows_sys::Win32::{Foundation::RECT, UI::WindowsAndMessaging::GetWindowRect};
        let _pixels = win::PhysicalPixels::enter();
        let title = format!("Kiln icon test {}", std::process::id());
        let mut child = Command::new("python")
            .args(["-u", "tests/fixtures/chat_icons.py", &title])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        struct Fixture(std::process::Child);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let fixture = Fixture(child);
        let target = (0..70)
            .find_map(|_| {
                std::thread::sleep(std::time::Duration::from_millis(150));
                chat_windows()
                    .into_iter()
                    .find(|t| t.pid == fixture.0.id() && t.title == title && t.width > 500)
            })
            .expect("missing test canvas");
        let labels=crate::window_label::route("Klik ikon cari lalu klik ikon tambah lalu klik tombol Preview lalu klik ikon centang lalu klik ikon tutup").unwrap();
        let actions = ["search", "plus", "Preview", "check", "close"];
        for (command, expected) in labels.iter().zip(actions) {
            let name = command.label().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(500));
            let step = crate::window_label::resolve(&target, &[], name).unwrap();
            let (guided, png) = crate::window_label::detect(&target, &[], name, true).unwrap();
            assert_eq!(guided, step);
            assert!(png.starts_with("iVBORw0KGgo"));
            revalidate(&target, &[], &step, Some(name)).unwrap();
            let Action::Click { x, y, .. } = step else {
                panic!("expected click")
            };
            let mut rect = RECT::default();
            let pt = unsafe {
                assert_ne!(GetWindowRect(target.handle as _, &mut rect), 0);
                win::pointer_destination(&target, x, y).unwrap()
            };
            println!(
                "READY {name} client={x},{y} window={},{} extent={}x{}",
                pt.x - rect.left,
                pt.y - rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top
            );
            let mut line = String::new();
            output.read_line(&mut line).unwrap();
            assert_eq!(line.trim(), format!("clicked {expected}"));
            println!("PASS {name}");
        }
    }
}
