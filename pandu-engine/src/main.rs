mod navigation_check;
mod pointer;
mod view;
use deskdive::{
    config::{AppConfig, EnvFileStore},
    control::*,
    desktop::*,
    models::*,
    overlay::*,
};
use futures::{StreamExt, future::BoxFuture, stream::BoxStream};
use std::{
    io::BufRead,
    sync::{Arc, Mutex},
};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
type Error = Box<dyn std::error::Error + Send + Sync>;

struct Review(Arc<dyn Overlay>);
impl Overlay for Review {
    fn presentation_slot(&self) -> &PresentationSlot {
        self.0.presentation_slot()
    }
    fn active_trusted(&self) -> Option<TrustedPresentation> {
        self.0.active_trusted()
    }
    fn supports_confirmation(&self) -> bool {
        self.0.supports_confirmation()
    }
    fn events(&self) -> BoxStream<'static, Result<OverlayEvent, OverlayError>> {
        self.0.events()
    }
    fn present(&self, _: Scene) -> BoxFuture<'_, Result<(), OverlayError>> {
        Box::pin(async { Ok(()) })
    }
    fn present_reserved(
        &self,
        s: Scene,
        c: HudContext,
        t: PresentationTicket,
    ) -> BoxFuture<'_, Result<(), OverlayError>> {
        if matches!(c.presentation, HudPresentation::Trusted(_)) {
            self.0.present_reserved(s, c, t)
        } else {
            self.present(s)
        }
    }
    fn clear_trusted(&self, id: u64) -> BoxFuture<'_, Result<(), OverlayError>> {
        self.0.clear_trusted(id)
    }
    fn hide_for_capture(&self) -> BoxFuture<'_, Result<(), OverlayError>> {
        self.0.hide_for_capture()
    }
    fn restore_after_capture(&self) -> BoxFuture<'_, Result<(), OverlayError>> {
        self.0.restore_after_capture()
    }
    fn set_companion_outcome(&self, v: CommandOutcome) {
        eprintln!("PANDU_RESULT {v:?}")
    }
}
struct Desktop {
    native: Arc<dyn DesktopBackend>,
    cursor: Arc<pointer::Cursor>,
    scene: Mutex<Option<(u64, Rect, usize)>>,
}
impl DesktopBackend for Desktop {
    fn observe(&self, r: CaptureRequest) -> BoxFuture<'_, Result<Observation, DesktopError>> {
        Box::pin(async move {
            let window = pointer::foreground();
            let mut o = self.native.observe(r).await?;
            if navigation_check::enabled() && o.frame.width() > 0 && o.frame.height() > 0 {
                eprintln!("PANDU_CHECK image");
            }
            if window != pointer::foreground() {
                return Err(DesktopError::Cancelled);
            }
            *self.scene.lock().unwrap() = Some((o.observation_id, o.bounds, window));
            o.pointer = NormPoint::from_pixel(o.bounds, self.cursor.pos().0, self.cursor.pos().1)
                .ok()
                .map(|point| PointerState {
                    point,
                    left: false,
                    right: false,
                    scroll: 0,
                });
            Ok(o)
        })
    }
    fn observe_passive(
        &self,
        r: CaptureRequest,
    ) -> BoxFuture<'_, Result<Observation, DesktopError>> {
        self.native.observe_passive(r)
    }
    fn apply(
        &self,
        id: u64,
        p: Primitive,
        c: CancellationToken,
    ) -> BoxFuture<'_, Result<Receipt, DesktopError>> {
        Box::pin(async move {
            let started_at = Instant::now();
            let Some((seen, bounds, win)) = *self.scene.lock().unwrap() else {
                return Err(DesktopError::StaleObservation(id));
            };
            if seen != id || c.is_cancelled() || win != pointer::foreground() {
                return Err(DesktopError::StaleObservation(id));
            }
            if navigation_check::enabled() {
                if let Some(stage) = navigation_check::check(win, &p) {
                    let result = self.native.apply(id, p, c).await?;
                    navigation_check::commit(win, stage);
                    return Ok(result);
                }
                eprintln!("PANDU_CHECK blocked input");
                return Err(DesktopError::Unavailable(
                    "Uji dibatasi ke navigasi aman di Chrome.".into(),
                ));
            }
            match &p {
                Primitive::Text(_) | Primitive::Key { .. } => {
                    return self.native.apply(id, p, c).await;
                }
                Primitive::Click { point, .. }
                | Primitive::Move { point }
                | Primitive::Scroll { target: point, .. } => {
                    let xy = point.to_pixel(bounds)?;
                    let target = pointer::hit(xy, win)?;
                    self.cursor.glide(xy, &c).await?;
                    if pointer::hit(xy, win)? != target {
                        return Err(DesktopError::StaleObservation(id));
                    }
                    if c.is_cancelled()
                        || win != pointer::foreground()
                        || self.scene.lock().unwrap().as_ref().map(|s| s.0) != Some(id)
                    {
                        return Err(DesktopError::Cancelled);
                    }
                    self.cursor.dispatch(xy, &p, win)?;
                }
                _ => {
                    return Err(DesktopError::Unavailable(
                        "Seret tidak tersedia dengan kursor mandiri".into(),
                    ));
                }
            }
            Ok(Receipt {
                observation_id: id,
                started_at,
                completed_at: Instant::now(),
            })
        })
    }
    fn events(&self) -> BoxStream<'static, Result<InputEvent, DesktopError>> {
        Box::pin(self.native.events().filter(|e| {
            futures::future::ready(!matches!(
                e,
                Ok(InputEvent {
                    kind: InputKind::Motion { .. },
                    ..
                })
            ))
        }))
    }
    fn capabilities(&self) -> Capabilities {
        self.native.capabilities()
    }
    fn release_all_inputs(&self) -> BoxFuture<'_, Result<(), DesktopError>> {
        self.native.release_all_inputs()
    }
    fn text_entry_evidence(&self) -> BoxFuture<'_, Result<TextEntryEvidence, DesktopError>> {
        self.native.text_entry_evidence()
    }
    fn review_scroll_owner(&self, e: &InputEvent) -> Option<u64> {
        self.native.review_scroll_owner(e)
    }
    fn list_windows(&self) -> BoxFuture<'_, Result<Option<Vec<FocusCandidate>>, DesktopError>> {
        self.native.list_windows()
    }
    fn focus_window_by_id(&self, id: &str) -> BoxFuture<'_, Result<bool, DesktopError>> {
        self.native.focus_window_by_id(id)
    }
}
#[tokio::main]
async fn main() -> Result<(), Error> {
    let isolated = std::env::var_os("KILN_DESKDIVE_FIXTURE").is_some();
    if std::env::var_os("KILN_LIVE_PID").is_some()
        || (std::env::args().any(|a| a == "--headless") && !isolated)
    {
        return Err("Mode uji lama dinonaktifkan".into());
    }
    let start = Instant::now();
    let app = AppConfig::from_file(std::path::Path::new("kiln.toml"))?;
    let store = EnvFileStore::new(std::env::current_dir()?.join("env"));
    let mut models = routing::build_models_for_app(&app, &store)?;
    // Preparing a voice session can warm the model transport, but must never
    // create a native desktop or input hooks before the first final command.
    if isolated {
        eprintln!("PANDU_TIME model transport {:?}", start.elapsed());
    }
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let mut first = match rx.recv().await {
        Some(s) if !s.trim().is_empty() && (!s.starts_with('/') || s.starts_with("/view ")) => {
            Some(s)
        }
        _ => return Ok(()),
    };
    let command_start = Instant::now();
    // Exercise the same DeskDive control loop and model, with no handles
    // to physical displays, input devices or application launchers in tests.
    let (desk, ui): (Arc<dyn DesktopBackend>, Arc<dyn Overlay>) = if isolated {
        models.brain = Arc::new(PanduBrain(models.brain, None));
        eprintln!("PANDU_TIME isolated screen");
        let fake = FakeDesktop::new();
        let mut blue = (*fake.observe(CaptureRequest::default()).await?.frame).clone();
        for pixel in blue.pixels_mut() {
            pixel.0 = [0, 0, 255, 255]
        }
        fake.set_frame(blue)?;
        (Arc::new(fake), Arc::new(NoopOverlay::new()))
    } else {
        let cursor = Arc::new(pointer::Cursor::new());
        models.brain = Arc::new(PanduBrain(models.brain, Some(cursor.clone())));
        (
            Arc::new(Desktop {
                native: platform_desktop()?,
                cursor,
                scene: Mutex::new(None),
            }),
            platform_overlay()?,
        )
    };
    let overlay = Arc::new(Review(ui));
    let control = ControlHandle::start_with_runtime(
        ControlConfig::from(&app),
        desk,
        overlay,
        None,
        models,
        Default::default(),
    )
    .await?;
    let mut events = control.events().await?;
    if isolated {
        eprintln!("PANDU_TIME desktop ready {:?}", command_start.elapsed())
    }
    if let Some(question) = first
        .as_deref()
        .and_then(|s| s.strip_prefix("/view "))
        .map(str::to_owned)
    {
        // A read-only turn can never fall through to the desktop action loop.
        // Closing stdin or a control interruption cancels the observation.
        let look = view::read(&control, &app, &question);
        tokio::pin!(look);
        let result = loop {
            tokio::select! {biased;
                _=rx.recv()=>break Err("Pengamatan dibatalkan.".into()),
                event=events.recv()=>match event? {
                    SessionEvent::State(SessionState::Paused|SessionState::Terminated|SessionState::Reviewing)=>
                        break Err("Pengamatan diinterupsi.".into()),
                    SessionEvent::Error(e)=>break Err(e.into()),
                    _=>{}
                },
                result=&mut look=>break result
            }
        };
        control.stop().await?;
        println!("{}", serde_json::to_string(&result?)?);
        return Ok(());
    }
    loop {
        tokio::select! {
        biased;
        line=async {if first.is_some(){first.take()}else{rx.recv().await}}=>match line.as_deref(){
        None|Some("/stop")=>break,
        Some("/resume")=>control.resume().await?,
        Some(s)=>{
            control.command(format!(
            "Jawab langsung dalam bahasa Indonesia. Jawab pertanyaan dari gambar yang tersedia. Untuk tindakan desktop gunakan alat dan verifikasi hasilnya sebelum melaporkan. Buka aplikasi lewat semantic_action launch_app menggunakan nama aplikasi. Jika peramban ditentukan, buka situs di peramban tersebut setelah aktif dengan Ctrl+T, ketik URL https lengkap dan tekan Enter. open_url dapat membuka peramban lain. Jika muncul pemilih profil, tunggu pengguna memilih sendiri. Jangan gunakan terminal atau menebak koordinat.\n\n{s}"
            )).await?;
            if navigation_check::enabled(){eprintln!("PANDU_CHECK accepted")}
        }
        },
        event=events.recv()=>match event?{
        SessionEvent::State(s)=>{eprintln!("KILN_STATE {s:?}");if s==SessionState::Terminated{break}},
        SessionEvent::Text(t)=>println!("{}",serde_json::to_string(&t)?),
        SessionEvent::Error(e)=>{eprintln!("{e}");control.stop().await?;return Err(e.into())}
        }
        }
    }
    let _ = control.stop().await;
    Ok(())
}

struct PanduBrain(Arc<dyn Brain>, Option<Arc<pointer::Cursor>>);
impl Brain for PanduBrain {
    fn turn_timeout(&self) -> Option<std::time::Duration> {
        self.0.turn_timeout()
    }
    fn retire_session<'a>(&'a self, id: &'a str) -> BoxFuture<'a, ()> {
        self.0.retire_session(id)
    }
    fn usage(&self) -> brain::Usage {
        self.0.usage()
    }
    fn open(&self, ctx: Ctx, input: Input<BrainInput>) -> Output<BrainEvent> {
        let cursor = self.1.clone();
        let token = ctx.cancellation_token.clone();
        Box::pin(self.0.open(ctx, input).then(move |event| {
            let token = token.clone();
            let cursor = cursor.clone();
            async move {
                let Some(cursor)=cursor else {
                    if matches!(&event,Ok(BrainEvent::Update{update,..}) if !matches!(update,Update::Ready(Action::Stop | Action::Inspect{..}))){
                        return Err(ModelError::Protocol("Tindakan dinonaktifkan saat uji suara.".into()));
                    }
                    return event;
                };
                if let Ok(BrainEvent::Update {
                    update: Update::SemanticAction { intent, target, .. },
                    ..
                }) = &event
                {
                    if navigation_check::enabled() && !navigation_check::allow_native(intent,target) {
                        eprintln!("PANDU_CHECK blocked native");
                        return Err(ModelError::Protocol("Uji hanya mengizinkan pembukaan Google Chrome.".into()));
                    }
                    if intent == "launch_app" {
                        if !valid_app(target) {
                            return Err(ModelError::Protocol(
                                "Gunakan nama aplikasi terpasang, tanpa jalur atau argumen.".into(),
                            ));
                        }
                        eprintln!("KILN_STATE Opening");
                        if let Some(xy) = icon(target).await {
                            cursor
                                .glide(xy, &token)
                                .await
                                .map_err(|_| ModelError::Cancelled)?;
                        }
                    }
                }
                if token.is_cancelled() {
                    return Err(ModelError::Cancelled);
                }
                event
            }
        }))
    }
}
fn valid_app(name: &str) -> bool {
    let clean = name.trim().to_ascii_lowercase();
    !clean.is_empty()
        && !clean.contains(" --")
        && clean.len() < 100
        && clean
            .chars()
            .all(|c| c.is_alphanumeric() || " ._-+".contains(c))
        && !matches!(
            clean.trim_end_matches(".exe"),
            "cmd"
                | "powershell"
                | "pwsh"
                | "wscript"
                | "cscript"
                | "mshta"
                | "regedit"
                | "terminal"
                | "wt"
        )
}
async fn icon(name: &str) -> Option<(i32, i32)> {
    let exe = std::path::PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut cmd = tokio::process::Command::new(exe);
    cmd.creation_flags(0x08000000)
        .env_remove("KILN_MODEL_TOKEN")
        .env("PANDU_ICON_NAME", name)
        .kill_on_drop(true)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("icon.ps1"),
        ]);
    let out = tokio::time::timeout(std::time::Duration::from_secs(3), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8(out.stdout).ok()?;
    let (x, y) = s.trim().split_once(' ')?;
    Some((x.parse().ok()?, y.parse().ok()?))
}
#[test]
fn app_names() {
    assert!(valid_app("Google Chrome"));
    assert!(!valid_app("chrome --profile"));
    assert!(!valid_app("cmd.exe"));
    assert!(!valid_app("C:/bad.exe"));
}
