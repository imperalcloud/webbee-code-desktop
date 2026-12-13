//! Closing and quitting, safely (owner 12-13: "a confirmation so the program is not closed by accident; let it work
//! in the background; if agents run something - ask"). Closing the window only hides it: Webbee keeps running in the
//! menu bar, agents and jobs go on. Quitting (Cmd+Q, the tray's Quit, the last window) is held until the app's own
//! window has asked the person and called `app_quit_now`. The updater's restart is let through.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

static ALLOW_EXIT: AtomicBool = AtomicBool::new(false);
/// The window answered the last quit request (it shows the question); without an answer in 2 s the app quits -
/// a frozen page or the sign-in screen must never keep the person from quitting.
static QUIT_SEEN: AtomicBool = AtomicBool::new(false);

/// Let the next exit through (the person confirmed it, or the updater restarts into a new version).
pub fn allow_exit() {
    ALLOW_EXIT.store(true, Ordering::SeqCst);
}

pub fn exit_allowed() -> bool {
    ALLOW_EXIT.load(Ordering::SeqCst)
}

pub fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// A quit that was not confirmed yet: bring the window forward and let it ask.
pub fn ask_to_quit(app: &AppHandle) {
    show_main(app);
    QUIT_SEEN.store(false, Ordering::SeqCst);
    let _ = app.emit("app-quit-requested", ());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if !QUIT_SEEN.load(Ordering::SeqCst) {
            allow_exit();
            handle.exit(0);
        }
    });
}

/// The window took the quit request and asks the person now.
#[tauri::command]
pub fn app_quit_seen() {
    QUIT_SEEN.store(true, Ordering::SeqCst);
}

/// The person confirmed: quit now.
#[tauri::command]
pub fn app_quit_now(app: AppHandle) {
    allow_exit();
    app.exit(0);
}

/// "Keep working in the background": the window goes, Webbee stays in the menu bar.
#[tauri::command]
pub fn app_hide_main(app: AppHandle) {
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        let _ = win.hide();
    }
}
