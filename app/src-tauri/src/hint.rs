//! The meeting panel owns the single live workflow listener. Hide, never
//! destroy it on close, so recording and editor drafts survive tray use.
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

const PANEL: &str = "meeting_panel";

// Focus by itself is not a request to expand. A taskbar activation and
// a click on the launcher can both give focus to this same native window.
#[cfg(any(target_os = "windows", test))]
fn shell_surface(class: &str) -> bool {
    matches!(
        class,
        "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "TaskListThumbnailWnd"
    )
}

#[cfg(target_os = "windows")]
fn over_taskbar() -> bool {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetClassNameW, GetCursorPos, WindowFromPoint, GA_ROOT,
    };
    // Only sample the surface under the pointer at activation/minimize time.
    unsafe {
        let mut point = POINT::default();
        if GetCursorPos(&mut point).is_err() {
            return false;
        }
        let root = GetAncestor(WindowFromPoint(point), GA_ROOT);
        let mut name = [0u16; 64];
        let count = GetClassNameW(root, &mut name);
        count > 0 && shell_surface(&String::from_utf16_lossy(&name[..count as usize]))
    }
}

#[cfg(not(target_os = "windows"))]
fn over_taskbar() -> bool {
    false
}

fn action(focused: Option<bool>, taskbar: bool) -> &'static str {
    match (focused, taskbar) {
        (Some(false), _) => "blur",
        (Some(true), true) => "taskbar",
        (Some(true), false) => "focus",
        (None, true) => "taskbar-minimized",
        (None, false) => "minimized",
    }
}

// Restore the minimized launcher without bringing the user back from the
// app they just switched to. An explicitly hidden window must stay hidden.
#[tauri::command]
#[specta::specta]
pub fn meeting_wake_panel(app: AppHandle) -> Result<(), String> {
    let panel = app.get_webview_window(PANEL).ok_or("Meeting panel closed")?;
    if !panel.is_visible().map_err(|e| e.to_string())?
        || !panel.is_minimized().map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        let hwnd = panel.hwnd().map_err(|e| e.to_string())?;
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }
    #[cfg(not(target_os = "windows"))]
    panel.unminimize().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn taskbar_and_direct_focus_have_distinct_actions() {
        assert_eq!(action(Some(true), false), "focus");
        assert_eq!(action(Some(false), true), "blur");
        assert_eq!(action(Some(true), true), "taskbar");
        assert_eq!(action(None, false), "minimized");
        assert_eq!(action(None, true), "taskbar-minimized");
        assert!(shell_surface("Shell_TrayWnd"));
        assert!(shell_surface("Shell_SecondaryTrayWnd"));
        assert!(shell_surface("TaskListThumbnailWnd"));
        assert!(!shell_surface("Chrome_WidgetWin_0"));
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::App("/".into()))
        .title("HandyMeet")
        .inner_size(470.0, 624.0)
        .min_inner_size(398.0, 440.0)
        .visible(false)
        .focused(false)
        .decorations(false)
        .resizable(true)
        .shadow(true);
    if let Some(dir) = crate::portable::data_dir() {
        builder = builder.data_directory(dir.join("webview"));
    }
    let window = builder.build()?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        let kind = match event {
            tauri::WindowEvent::Focused(active) => action(Some(*active), *active && over_taskbar()),
            tauri::WindowEvent::Resized(size) if size.width == 0 && size.height == 0 => {
                action(None, over_taskbar())
            }
            _ => return,
        };
        let _ = handle.emit("meeting-panel-action", kind);
    });
    #[cfg(target_os = "windows")]
    if let Err(e) = window.set_content_protected(true) {
        log::warn!("Meeting panel capture protection unavailable: {e}");
    }
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let rect = monitor.work_area();
        let pad = (16.0 * monitor.scale_factor()) as i32;
        if let Ok(mut size) = window.outer_size() {
            size.height = size.height.min(rect.size.height.saturating_sub(2 * pad as u32));
            let _ = window.set_size(size);
            let _ = window.set_position(PhysicalPosition::new(
                rect.position.x + (rect.size.width as i32 - size.width as i32 - pad).max(0),
                rect.position.y + pad,
            ));
        }
    }
    Ok(())
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(PANEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("meeting-panel-action", "tray");
    } else {
        crate::show_main_window(app);
    }
}
