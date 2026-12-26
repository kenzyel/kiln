use super::*;
use std::{ptr::null_mut, sync::mpsc, time::Duration};
use windows_sys::{
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::Gdi::*,
        UI::WindowsAndMessaging::*,
    },
    core::w,
};
pub fn foreground() -> usize {
    unsafe { GetForegroundWindow() as usize }
}
pub struct Cursor {
    xy: Mutex<(i32, i32)>,
    paint: mpsc::Sender<(i32, i32)>,
}
fn unavailable() -> DesktopError {
    DesktopError::Unavailable("Target tidak mendukung kursor Pandu atau telah berubah.".into())
}
fn packed(x: i32, y: i32) -> Result<isize, DesktopError> {
    let x = i16::try_from(x).map_err(|_| unavailable())?;
    let y = i16::try_from(y).map_err(|_| unavailable())?;
    Ok(((y as u16 as u32) << 16 | x as u16 as u32) as isize)
}
fn draw(rx: mpsc::Receiver<(i32, i32)>) {
    unsafe {
        let mut data = [0x00ff00ffu32; 32 * 32];
        for y in 0..29 {
            for x in 0..25 {
                let a = x as f64;
                let b = y as f64;
                if (a <= b * 1.15 && b <= 18. && a <= 21.)
                    || (b >= 14. && b < 28. && a >= 0.48 * b - 2. && a <= 0.48 * b + 4.)
                {
                    data[(31 - y) * 32 + x] = if x == 0 || a > b * 1.15 - 2. || y == 18 {
                        0x000e2030
                    } else {
                        0x0047e7ff
                    };
                }
            }
        }
        let bitmap = CreateBitmap(32, 32, 1, 32, data.as_ptr().cast());
        let h = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_TOPMOST,
            w!("STATIC"),
            w!("Pandu"),
            WS_POPUP | 14,
            0,
            0,
            32,
            32,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
        );
        if h.is_null() {
            DeleteObject(bitmap);
            return;
        }
        SendMessageW(h, STM_SETIMAGE, IMAGE_BITMAP as usize, bitmap as isize);
        SetLayeredWindowAttributes(h, 0xff00ff, 255, LWA_COLORKEY);
        SetWindowDisplayAffinity(h, 0x11);
        let mut last = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(12)) {
                Ok((x, y)) => {
                    SetWindowPos(
                        h,
                        HWND_TOPMOST,
                        x,
                        y,
                        32,
                        32,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    last = Some(std::time::Instant::now());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => {
                    if last.is_some_and(|t| t.elapsed() > Duration::from_millis(800)) {
                        ShowWindow(h, SW_HIDE);
                        last = None
                    }
                }
            }
            let mut msg = std::mem::zeroed();
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        DestroyWindow(h);
        DeleteObject(bitmap);
    }
}
fn send(h: HWND, msg: u32, key: usize, point: isize) -> Result<(), DesktopError> {
    let mut result = 0;
    if unsafe {
        SendMessageTimeoutW(
            h,
            msg,
            key,
            point,
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            300,
            &mut result,
        )
    } == 0
    {
        return Err(unavailable());
    }
    Ok(())
}
impl Cursor {
    pub fn new() -> Self {
        let (paint, rx) = mpsc::channel();
        std::thread::spawn(move || draw(rx));
        let xy = unsafe {
            (
                GetSystemMetrics(SM_CXSCREEN) / 2,
                GetSystemMetrics(SM_CYSCREEN) / 2,
            )
        };
        Self {
            xy: Mutex::new(xy),
            paint,
        }
    }
    pub fn pos(&self) -> (i32, i32) {
        *self.xy.lock().unwrap()
    }
    pub async fn glide(
        &self,
        to: (i32, i32),
        token: &CancellationToken,
    ) -> Result<(), DesktopError> {
        let (x, y) = self.pos();
        let dx = to.0 as f64 - x as f64;
        let dy = to.1 as f64 - y as f64;
        let steps = ((460. + 0.52 * dx.hypot(dy)).clamp(480., 1350.) / 16.) as u64;
        for i in 1..=steps {
            tokio::select! {_=token.cancelled()=>return Err(DesktopError::Cancelled),_=tokio::time::sleep(Duration::from_millis(16))=>{}}
            let t = i as f64 / steps as f64;
            let s = t * t * (3. - 2. * t);
            let p = (
                (x as f64 + s * dx).round() as i32,
                (y as f64 + s * dy).round() as i32,
            );
            *self.xy.lock().unwrap() = p;
            self.paint.send(p).map_err(|_| unavailable())?;
        }
        Ok(())
    }
    pub fn dispatch(
        &self,
        (x, y): (i32, i32),
        action: &Primitive,
        win: usize,
    ) -> Result<(), DesktopError> {
        if matches!(action, Primitive::Move { .. }) {
            return Ok(());
        }
        unsafe {
            let mut p = POINT { x, y };
            let h = WindowFromPoint(p);
            if h.is_null()
                || win == 0
                || GetAncestor(h, GA_ROOT) as usize != win
                || foreground() != win
            {
                return Err(unavailable());
            }
            let mut r = RECT::default();
            if ScreenToClient(h, &mut p) == 0
                || GetClientRect(h, &mut r) == 0
                || p.x < 0
                || p.y < 0
                || p.x >= r.right
                || p.y >= r.bottom
            {
                return Err(unavailable());
            }
            let pt = packed(p.x, p.y)?;
            match action {
                Primitive::Click {
                    button: MouseButton::Left,
                    count: 1 | 2,
                    ..
                } => {
                    send(h, WM_MOUSEMOVE, 0, pt)?;
                    if foreground() != win || WindowFromPoint(POINT { x, y }) != h {
                        return Err(unavailable());
                    }
                    send(h, WM_LBUTTONDOWN, 1, pt)?;
                    send(h, WM_LBUTTONUP, 0, pt)?;
                    if matches!(action, Primitive::Click { count: 2, .. }) {
                        if foreground() != win || WindowFromPoint(POINT { x, y }) != h {
                            return Err(unavailable());
                        }
                        send(h, WM_LBUTTONDBLCLK, 1, pt)?;
                        send(h, WM_LBUTTONUP, 0, pt)?;
                    }
                    Ok(())
                }
                Primitive::Scroll { delta, .. } if (-20..=20).contains(delta) => send(
                    h,
                    WM_MOUSEWHEEL,
                    ((*delta * 120) as u16 as usize) << 16,
                    packed(x, y)?,
                ),
                _ => Err(unavailable()),
            }
        }
    }
}
#[test]
fn point_bounds() {
    assert_eq!(packed(-1, 2).unwrap(), 196607);
    assert!(packed(40000, 2).is_err());
}

#[tokio::test]
async fn independent_pointer_on_own_window() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static CLICK: AtomicBool = AtomicBool::new(false);
    unsafe extern "system" fn handler(h: HWND, m: u32, w: usize, l: isize) -> isize {
        if m == WM_LBUTTONDOWN {
            CLICK.store(true, Ordering::SeqCst);
        }
        unsafe { DefWindowProcW(h, m, w, l) }
    }
    unsafe {
        let instance = windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(null_mut());
        let class = WNDCLASSW {
            lpfnWndProc: Some(handler),
            hInstance: instance,
            lpszClassName: w!("KilnPointerCheck"),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&class), 0);
        let h = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            class.lpszClassName,
            w!("Kiln · Uji kursor"),
            WS_POPUP | WS_VISIBLE,
            200,
            200,
            180,
            100,
            null_mut(),
            null_mut(),
            instance,
            null_mut(),
        );
        assert!(!h.is_null());
        let cursor = Cursor::new();
        let mut before = POINT::default();
        GetCursorPos(&mut before);
        let token = CancellationToken::new();
        cursor.glide((270, 245), &token).await.unwrap();
        let mut after = POINT::default();
        GetCursorPos(&mut after);
        println!(
            "pointer Pandu {:?}, mouse before {:?} after {:?}",
            cursor.pos(),
            (before.x, before.y),
            (after.x, after.y)
        );
        assert_eq!(cursor.pos(), (270, 245));
        assert_eq!((before.x, before.y), (after.x, after.y));
        let action = Primitive::Click {
            point: NormPoint { x: 0.5, y: 0.5 },
            button: MouseButton::Left,
            count: 1,
        };
        assert!(cursor.dispatch((270, 245), &action, 0).is_err());
        assert!(!CLICK.load(Ordering::SeqCst));
        if foreground() == h as usize {
            cursor.dispatch((270, 245), &action, h as usize).unwrap();
            assert!(CLICK.load(Ordering::SeqCst));
            println!("verified native click");
        } else {
            println!("foreground unavailable, click not tested");
        }
        token.cancel();
        assert!(cursor.glide((350, 320), &token).await.is_err());
        DestroyWindow(h);
    }
}

pub fn hit((x, y): (i32, i32), win: usize) -> Result<usize, DesktopError> {
    unsafe {
        let h = WindowFromPoint(POINT { x, y });
        if h.is_null() || win == 0 || GetAncestor(h, GA_ROOT) as usize != win || foreground() != win
        {
            return Err(unavailable());
        }
        let mut name = [0u16; 128];
        let n = GetClassNameW(h, name.as_mut_ptr(), 128);
        if matches!(
            String::from_utf16_lossy(&name[..n as usize]).as_str(),
            "Progman" | "WorkerW" | "SHELLDLL_DefView"
        ) {
            return Err(unavailable());
        }
        Ok(h as usize)
    }
}
