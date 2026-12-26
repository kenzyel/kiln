use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub async fn open_pandu(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("pandu") {
        w.show().map_err(|e| e.to_string())?;
        return w.set_focus().map_err(|e| e.to_string());
    }
    let builder = WebviewWindowBuilder::new(&app, "pandu", WebviewUrl::App("index.html".into()))
        .title("Pandu · Kiln")
        .inner_size(424., 224.)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .content_protected(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false);
    #[cfg(all(windows, test))]
    let builder = builder.data_directory(app.state::<super::e2e::WebTest>().directory.clone());
    let w = builder.build().map_err(|e| e.to_string())?;
    if let Ok(Some(m)) = app
        .get_webview_window("main")
        .map_or_else(|| w.primary_monitor(), |main| main.current_monitor())
    {
        let work = m.work_area();
        let scale = m.scale_factor();
        let x = work.position.x + work.size.width as i32 - (446. * scale) as i32;
        let y = work.position.y + work.size.height as i32 - (264. * scale) as i32;
        w.set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }
    w.show().map_err(|e| e.to_string())?;
    w.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pandu_resize(window: tauri::WebviewWindow, height: u32) -> Result<(), String> {
    if window.label() != "pandu" {
        return Err("Panel tidak sesuai".into());
    }
    let h = height.clamp(76, 460);
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let old = window.outer_size().map_err(|e| e.to_string())?.height;
    let mut y = pos.y + old as i32 - (h as f64 * scale).round() as i32;
    if let Ok(Some(m)) = window.current_monitor() {
        y = y.max(m.work_area().position.y)
    }
    window
        .set_size(tauri::LogicalSize::new(424., h as f64))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(pos.x, y))
        .map_err(|e| e.to_string())
}
