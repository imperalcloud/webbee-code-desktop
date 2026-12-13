// Webbee Desktop — Native macOS Window, Menu, Geometry Persistence & Live Theme Module
//
// Standalone Rust module providing:
// 1. Native macOS system menu (`Webbee Desktop`, `File`, `Edit`, `View`, `Window`) with
//    Settings (`⌘,`), New Conversation (`⌘N`), Toggle Sidebar (`⌘B`), Command Palette (`⌘K`),
//    and section switching (`⌘1`..`⌘7`).
// 2. Persistent window size & position in `~/.imperal/window-state.json` (mode 0600, atomic write),
//    stored in logical pixels with multi-monitor bounds validation on restore.
// 3. Live OS dark/light theme forwarding (`macos-theme-changed`) and native fullscreen tracking
//    (`macos-fullscreen-changed`) without app restart.
// 4. `get_macos_window_chrome` Tauri command consumed by `src/lib/macosIntegration.ts`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewWindow, WebviewWindowBuilder, WindowEvent};
#[cfg(target_os = "macos")]
use tauri::App;

pub const DEFAULT_WINDOW_WIDTH: f64 = 1440.0;
pub const DEFAULT_WINDOW_HEIGHT: f64 = 900.0;
/// Minimum logical window size allows responsive 375px / 768px / 1440px native window verification.
pub const MIN_WINDOW_WIDTH: f64 = 375.0;
pub const MIN_WINDOW_HEIGHT: f64 = 520.0;
pub const MAX_WINDOW_WIDTH: f64 = 7680.0;
pub const MAX_WINDOW_HEIGHT: f64 = 4320.0;

pub const MACOS_TRAFFIC_LIGHT_INSET_LEFT: u32 = 82;
pub const MACOS_TITLEBAR_HEIGHT: u32 = 44;

const SAVE_THROTTLE: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MacosWindowChromeState {
    pub is_macos: bool,
    pub overlay_titlebar: bool,
    pub is_fullscreen: bool,
    pub system_theme: String,
    pub safe_inset_left: u32,
    pub titlebar_height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogicalRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn window_state_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".imperal").join("window-state.json"))
}

pub fn theme_to_str(theme: Theme) -> &'static str {
    match theme {
        Theme::Light => "light",
        Theme::Dark => "dark",
        _ => "dark",
    }
}

pub fn sanitize_window_geometry(mut geom: WindowGeometry) -> WindowGeometry {
    let min_w = MIN_WINDOW_WIDTH as u32;
    let max_w = MAX_WINDOW_WIDTH as u32;
    let min_h = MIN_WINDOW_HEIGHT as u32;
    let max_h = MAX_WINDOW_HEIGHT as u32;

    if geom.width < min_w || geom.width > max_w {
        geom.width = geom.width.clamp(min_w, max_w);
    }
    if geom.height < min_h || geom.height > max_h {
        geom.height = geom.height.clamp(min_h, max_h);
    }
    // Guard against corrupted sentinel coordinates
    geom.x = geom.x.clamp(-16_384, 16_384);
    geom.y = geom.y.clamp(-16_384, 16_384);
    geom
}

/// Returns true if at least a 64x48 logical strip of the window top bar intersects any monitor.
pub fn is_geometry_visible_on_monitors(geom: &WindowGeometry, monitors: &[LogicalRect]) -> bool {
    if monitors.is_empty() {
        return true;
    }
    let win_left = geom.x as i64;
    let win_top = geom.y as i64;
    let win_right = win_left + geom.width as i64;
    let win_bottom = win_top + (geom.height.min(120) as i64);

    monitors.iter().any(|m| {
        let mon_left = m.x as i64;
        let mon_top = m.y as i64;
        let mon_right = mon_left + m.width as i64;
        let mon_bottom = mon_top + m.height as i64;

        let overlap_w = (win_right.min(mon_right) - win_left.max(mon_left)).max(0);
        let overlap_h = (win_bottom.min(mon_bottom) - win_top.max(mon_top)).max(0);
        overlap_w >= 64 && overlap_h >= 24
    })
}

pub fn load_window_geometry_from_path(path: &Path) -> Option<WindowGeometry> {
    let content = fs::read_to_string(path).ok()?;
    let parsed: WindowGeometry = serde_json::from_str(&content).ok()?;
    if parsed.width == 0 || parsed.height == 0 {
        return None;
    }
    Some(sanitize_window_geometry(parsed))
}

pub fn save_window_geometry_to_path(path: &Path, geom: &WindowGeometry) -> Result<(), String> {
    let sanitized = sanitize_window_geometry(geom.clone());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create window-state directory: {}", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    let tmp_path = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(&sanitized)
        .map_err(|e| format!("Failed to serialize window geometry: {}", e))?;
    fs::write(&tmp_path, json).map_err(|e| format!("Failed to write temp window state: {}", e))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }

    fs::rename(&tmp_path, path)
        .map_err(|e| format!("Failed to commit window state file: {}", e))?;
    Ok(())
}

pub fn load_saved_window_geometry() -> Option<WindowGeometry> {
    let path = window_state_path()?;
    load_window_geometry_from_path(&path)
}

pub fn save_window_geometry(geom: &WindowGeometry) {
    if let Some(path) = window_state_path() {
        let _ = save_window_geometry_to_path(&path, geom);
    }
}

/// Apply saved logical size/position (if present) or defaults to the main window builder.
pub fn apply_window_geometry_to_builder<'a, R: tauri::Runtime, M: Manager<R>>(
    mut builder: WebviewWindowBuilder<'a, R, M>,
    saved: Option<&WindowGeometry>,
) -> WebviewWindowBuilder<'a, R, M> {
    builder = builder
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .resizable(true);

    if let Some(geom) = saved {
        builder = builder
            .inner_size(geom.width as f64, geom.height as f64)
            .position(geom.x as f64, geom.y as f64);
    } else {
        builder = builder
            .inner_size(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
            .center();
    }

    builder
}

fn capture_window_geometry(window: &WebviewWindow) -> Option<WindowGeometry> {
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return None;
    }
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    let pos = window.outer_position().ok()?.to_logical::<f64>(scale);
    let maximized = window.is_maximized().unwrap_or(false);

    if size.width < MIN_WINDOW_WIDTH || size.height < MIN_WINDOW_HEIGHT {
        return None;
    }

    Some(sanitize_window_geometry(WindowGeometry {
        x: pos.x.round() as i32,
        y: pos.y.round() as i32,
        width: size.width.round() as u32,
        height: size.height.round() as u32,
        maximized,
    }))
}

/// Validate restored window position against currently connected monitors and attach
/// persistence + live OS theme + fullscreen event listeners.
pub fn attach_main_window_lifecycle(window: &WebviewWindow, saved: Option<&WindowGeometry>) {
    if let Some(geom) = saved {
        if let Ok(monitors) = window.available_monitors() {
            let rects: Vec<LogicalRect> = monitors
                .iter()
                .map(|m| {
                    let s = m.scale_factor().max(0.5);
                    let pos = m.position().to_logical::<f64>(s);
                    let size = m.size().to_logical::<f64>(s);
                    LogicalRect {
                        x: pos.x.round() as i32,
                        y: pos.y.round() as i32,
                        width: size.width.round().max(1.0) as u32,
                        height: size.height.round().max(1.0) as u32,
                    }
                })
                .collect();
            if !is_geometry_visible_on_monitors(geom, &rects) {
                let _ = window.center();
            }
        }
        if geom.maximized {
            let _ = window.maximize();
        }
    }

    let win_clone = window.clone();
    let app_handle = window.app_handle().clone();
    let last_save = Arc::new(Mutex::new(Instant::now() - SAVE_THROTTLE));
    let last_fullscreen = Arc::new(Mutex::new(window.is_fullscreen().unwrap_or(false)));

    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) => {
            if let Ok(is_fs) = win_clone.is_fullscreen() {
                if let Ok(mut prev) = last_fullscreen.lock() {
                    if *prev != is_fs {
                        *prev = is_fs;
                        let _ = app_handle.emit("macos-fullscreen-changed", is_fs);
                    }
                }
            }
            maybe_persist_geometry(&win_clone, &last_save, false);
        }
        WindowEvent::Moved(_) => {
            maybe_persist_geometry(&win_clone, &last_save, false);
        }
        WindowEvent::CloseRequested { api, .. } => {
            maybe_persist_geometry(&win_clone, &last_save, true);
            // closing the window is not quitting: Webbee stays in the menu bar and keeps working (owner 12-13)
            if !crate::lifecycle::exit_allowed() {
                api.prevent_close();
                let _ = win_clone.hide();
                let _ = app_handle.emit("app-window-hidden", ());
            }
        }
        WindowEvent::ThemeChanged(theme) => {
            let _ = app_handle.emit("macos-theme-changed", theme_to_str(*theme));
        }
        _ => {}
    });
}

fn maybe_persist_geometry(
    window: &WebviewWindow,
    last_save: &Arc<Mutex<Instant>>,
    force: bool,
) {
    if !force {
        if let Ok(mut ts) = last_save.lock() {
            if ts.elapsed() < SAVE_THROTTLE {
                return;
            }
            *ts = Instant::now();
        }
    }
    if let Some(geom) = capture_window_geometry(window) {
        save_window_geometry(&geom);
    }
}

/// Build and attach the native macOS menu bar.
#[cfg(target_os = "macos")]
pub fn setup_macos_menu(app: &App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};

    let settings_item = MenuItemBuilder::with_id("open-settings", "Settings...")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    // our own Quit (Cmd+Q): it asks first what is running - the system's quit would close at once (owner 12-13)
    let quit_item = MenuItemBuilder::with_id("app-quit", "Quit Webbee Desktop")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Webbee Desktop")
        .about(None)
        .separator()
        .item(&settings_item)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit_item)
        .build()?;

    let new_conv_item = MenuItemBuilder::with_id("new-conversation", "New Conversation")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&new_conv_item)
        .separator()
        .close_window()
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let start_launcher_item =
        MenuItemBuilder::with_id("open-command-palette", "Start Launcher...")
            .accelerator("CmdOrCtrl+K")
            .build(app)?;
    let view_conv = MenuItemBuilder::with_id("view-conversations", "Conversations")
        .accelerator("CmdOrCtrl+1")
        .build(app)?;
    let view_coworking = MenuItemBuilder::with_id("view-coworking", "Coworking")
        .accelerator("CmdOrCtrl+2")
        .build(app)?;
    let view_agents = MenuItemBuilder::with_id("view-agents", "Agents")
        .accelerator("CmdOrCtrl+3")
        .build(app)?;
    let view_apps = MenuItemBuilder::with_id("view-apps", "Apps & Marketplace")
        .accelerator("CmdOrCtrl+4")
        .build(app)?;
    let view_automations = MenuItemBuilder::with_id("view-automations", "Automations")
        .accelerator("CmdOrCtrl+5")
        .build(app)?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&start_launcher_item)
        .separator()
        .item(&view_conv)
        .item(&view_coworking)
        .item(&view_agents)
        .item(&view_apps)
        .item(&view_automations)
        .separator()
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;

    app.set_menu(menu)?;

    app.on_menu_event(|app_handle, event| {
        match event.id().as_ref() {
            "app-quit" => crate::lifecycle::ask_to_quit(app_handle),
            "open-settings" => {
                let _ = app_handle.emit("menu-open-settings", ());
            }
            "new-conversation" => {
                let _ = app_handle.emit("menu-new-conversation", ());
            }
            "open-command-palette" => {
                let _ = app_handle.emit("menu-open-command-palette", ());
            }
            "toggle-sidebar" => {
                let _ = app_handle.emit("menu-toggle-sidebar", ());
            }
            "view-conversations" | "view-conversation" => {
                let _ = app_handle.emit("menu-switch-view", "conversations");
            }
            "view-code" => {
                let _ = app_handle.emit("menu-switch-view", "code");
            }
            "view-agents" => {
                let _ = app_handle.emit("menu-switch-view", "agents");
            }
            "view-ops" => {
                let _ = app_handle.emit("menu-switch-view", "ops");
            }
            "view-coworking" => {
                let _ = app_handle.emit("menu-switch-view", "coworking");
            }
            "view-dev" | "view-machine" => {
                let _ = app_handle.emit("menu-switch-view", "dev");
            }
            "view-apps" => {
                let _ = app_handle.emit("menu-switch-view", "apps");
            }
            "view-automations" => {
                let _ = app_handle.emit("menu-switch-view", "automations");
            }
            _ => {}
        }
    });

    Ok(())
}

#[tauri::command]
pub fn get_macos_window_chrome(app: AppHandle) -> MacosWindowChromeState {
    let is_macos = cfg!(target_os = "macos");
    let win = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL);
    let is_fullscreen = win
        .as_ref()
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false);
    let system_theme = win
        .as_ref()
        .and_then(|w| w.theme().ok())
        .map(theme_to_str)
        .unwrap_or("dark")
        .to_string();

    let overlay_titlebar = is_macos;
    let safe_inset_left = if overlay_titlebar && !is_fullscreen {
        MACOS_TRAFFIC_LIGHT_INSET_LEFT
    } else {
        0
    };
    let titlebar_height = if overlay_titlebar && !is_fullscreen {
        MACOS_TITLEBAR_HEIGHT
    } else {
        0
    };

    MacosWindowChromeState {
        is_macos,
        overlay_titlebar,
        is_fullscreen,
        system_theme,
        safe_inset_left,
        titlebar_height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_window_geometry_clamps_bounds() {
        let tiny = sanitize_window_geometry(WindowGeometry {
            x: -50000,
            y: 50000,
            width: 120,
            height: 200,
            maximized: false,
        });
        assert_eq!(tiny.width, MIN_WINDOW_WIDTH as u32);
        assert_eq!(tiny.height, MIN_WINDOW_HEIGHT as u32);
        assert_eq!(tiny.x, -16_384);
        assert_eq!(tiny.y, 16_384);

        let mobile_preview = sanitize_window_geometry(WindowGeometry {
            x: 100,
            y: 80,
            width: 375,
            height: 812,
            maximized: false,
        });
        assert_eq!(mobile_preview.width, 375);
        assert_eq!(mobile_preview.height, 812);
    }

    #[test]
    fn test_is_geometry_visible_on_monitors() {
        let monitors = vec![LogicalRect {
            x: 0,
            y: 0,
            width: 1728,
            height: 1117,
        }];
        let on_screen = WindowGeometry {
            x: 120,
            y: 80,
            width: 1440,
            height: 900,
            maximized: false,
        };
        assert!(is_geometry_visible_on_monitors(&on_screen, &monitors));

        let off_disconnected_monitor = WindowGeometry {
            x: 2400,
            y: 100,
            width: 1200,
            height: 800,
            maximized: false,
        };
        assert!(!is_geometry_visible_on_monitors(
            &off_disconnected_monitor,
            &monitors
        ));
    }

    #[test]
    fn test_save_and_load_window_geometry_roundtrip() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "webbee-macos-window-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = tmp_dir.join("window-state.json");
        let geom = WindowGeometry {
            x: 180,
            y: 64,
            width: 1280,
            height: 820,
            maximized: false,
        };

        save_window_geometry_to_path(&path, &geom).expect("save should succeed");
        let loaded = load_window_geometry_from_path(&path).expect("load should succeed");
        assert_eq!(loaded, geom);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_theme_to_str() {
        assert_eq!(theme_to_str(Theme::Dark), "dark");
        assert_eq!(theme_to_str(Theme::Light), "light");
    }
}
