// Webbee Code Desktop — PTY Terminal Subsystem
// Uses portable-pty to provide embedded shell execution for xterm.js
// Supports window resize, cwd configuration, and robust process lifecycle cleanup

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub struct PtySessionState {
    pub writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    pub child_killer: Arc<Mutex<Option<Box<dyn portable_pty::ChildKiller + Send + Sync>>>>,
}

fn pty_sessions() -> &'static Mutex<HashMap<String, PtySessionState>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, PtySessionState>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SpawnPtyResult {
    pub pty_id: String,
    pub status: String,
}

#[cfg(target_os = "windows")]
pub fn resolve_default_shell(configured: &str) -> (String, Vec<String>) {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        return (trimmed.to_string(), Vec::new());
    }
    // Prefer modern PowerShell 7 (pwsh.exe), then built-in Windows PowerShell, then COMSPEC/cmd.exe
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path_var) {
        let pwsh = dir.join("pwsh.exe");
        if pwsh.is_file() {
            return (pwsh.to_string_lossy().to_string(), vec!["-NoLogo".to_string()]);
        }
    }
    if let Ok(sys_root) = std::env::var("SystemRoot") {
        let win_ps = std::path::Path::new(&sys_root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if win_ps.is_file() {
            return (win_ps.to_string_lossy().to_string(), vec!["-NoLogo".to_string()]);
        }
    }
    let comspec = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string());
    (comspec, Vec::new())
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_default_shell(configured: &str) -> (String, Vec<String>) {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        return (trimmed.to_string(), Vec::new());
    }
    if let Ok(env_shell) = std::env::var("SHELL") {
        let s = env_shell.trim();
        if !s.is_empty() && std::path::Path::new(s).exists() {
            return (s.to_string(), Vec::new());
        }
    }
    let candidates: &[&str] = if cfg!(target_os = "macos") {
        &["/bin/zsh", "/bin/bash", "/bin/sh"]
    } else {
        &["/bin/bash", "/bin/zsh", "/bin/sh"]
    };
    for candidate in candidates {
        if std::path::Path::new(candidate).exists() {
            return ((*candidate).to_string(), Vec::new());
        }
    }
    ("/bin/sh".to_string(), Vec::new())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pty_spawn(
    app: AppHandle,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
) -> Result<SpawnPtyResult, String> {
    let pty_system = native_pty_system();
    let safe_cols = cols.max(2);
    let safe_rows = rows.max(1);
    let pair = pty_system
        .openpty(PtySize {
            rows: safe_rows,
            cols: safe_cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let pty_id = format!("pty_{}", uuid::Uuid::new_v4().simple());

    // Determine shell cross-platform (Windows ConPTY PowerShell/cmd, macOS zsh, Linux bash/zsh/sh)
    let desktop_settings = crate::settings_store::load_settings_sync();
    let (default_shell, shell_args) = resolve_default_shell(&desktop_settings.terminal_shell);
    let mut cmd = CommandBuilder::new(&default_shell);
    for arg in &shell_args {
        cmd.arg(arg);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("PYTHONUTF8", "1");
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }

    // Apply configured RAM limit to local PTY / Node-based tooling
    if desktop_settings.memory_limit_mb > 0 {
        let mb = desktop_settings.memory_limit_mb;
        cmd.env("WEBBEE_MEMORY_LIMIT_MB", mb.to_string());
        let existing_node_opts = std::env::var("NODE_OPTIONS").unwrap_or_default();
        if !existing_node_opts.contains("--max-old-space-size") {
            let next_opts = if existing_node_opts.trim().is_empty() {
                format!("--max-old-space-size={}", mb)
            } else {
                format!("{} --max-old-space-size={}", existing_node_opts.trim(), mb)
            };
            cmd.env("NODE_OPTIONS", next_opts);
        }
    }

    if let Some(ref dir) = cwd {
        let expanded = crate::os_access::expand_tilde(dir);
        let normalized = crate::os_access::normalize_fs_path(&expanded);
        if normalized.is_dir() {
            cmd.cwd(normalized);
        } else {
            cmd.cwd(crate::os_access::default_home_dir());
        }
    } else {
        cmd.cwd(crate::os_access::default_home_dir());
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let writer_arc = Arc::new(Mutex::new(writer));
    let master_arc = Arc::new(Mutex::new(pair.master));
    let child_killer = Arc::new(Mutex::new(Some(child.clone_killer())));

    {
        let mut map = pty_sessions().lock().map_err(|e| e.to_string())?;
        map.insert(
            pty_id.clone(),
            PtySessionState {
                writer: Arc::clone(&writer_arc),
                master: Arc::clone(&master_arc),
                child_killer: Arc::clone(&child_killer),
            },
        );
    }

    // Spawn reader thread emitting events to frontend with streaming UTF-8 carry-buffer
    let app_handle = app.clone();
    let thread_pty_id = pty_id.clone();
    let cleanup_pty_id = pty_id.clone();

    std::thread::spawn(move || {
        let mut carry: Vec<u8> = Vec::new();
        let mut raw_buf = [0u8; 4096];
        let mut child_proc = child;
        loop {
            match reader.read(&mut raw_buf) {
                Ok(0) => {
                    if !carry.is_empty() {
                        let text = String::from_utf8_lossy(&carry).to_string();
                        let _ = app_handle.emit(&format!("pty_data_{}", thread_pty_id), text);
                    }
                    break;
                }
                Ok(n) => {
                    let mut combined = Vec::with_capacity(carry.len() + n);
                    combined.extend_from_slice(&carry);
                    combined.extend_from_slice(&raw_buf[..n]);
                    carry.clear();

                    match std::str::from_utf8(&combined) {
                        Ok(valid_str) => {
                            let _ = app_handle.emit(&format!("pty_data_{}", thread_pty_id), valid_str.to_string());
                        }
                        Err(e) => {
                            let valid_up_to = e.valid_up_to();
                            if valid_up_to > 0 {
                                if let Ok(valid_str) = std::str::from_utf8(&combined[..valid_up_to]) {
                                    let _ = app_handle.emit(&format!("pty_data_{}", thread_pty_id), valid_str.to_string());
                                }
                            }
                            if let Some(err_len) = e.error_len() {
                                // Invalid byte sequence that cannot be recovered
                                let invalid_end = valid_up_to + err_len;
                                let lossy = String::from_utf8_lossy(&combined[valid_up_to..invalid_end]).to_string();
                                let _ = app_handle.emit(&format!("pty_data_{}", thread_pty_id), lossy);
                                carry.extend_from_slice(&combined[invalid_end..]);
                            } else {
                                // Incomplete sequence at buffer boundary: carry over to next chunk
                                carry.extend_from_slice(&combined[valid_up_to..]);
                            }
                        }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let _ = child_proc.wait();
        let _ = app_handle.emit(&format!("pty_exit_{}", thread_pty_id), ());

        // Clean up from active sessions map upon exit
        if let Ok(mut map) = pty_sessions().lock() {
            map.remove(&cleanup_pty_id);
        }
    });

    Ok(SpawnPtyResult {
        pty_id,
        status: "spawned".to_string(),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pty_write(pty_id: String, data: String) -> Result<usize, String> {
    let writer_opt = {
        let map = pty_sessions().lock().map_err(|e| e.to_string())?;
        map.get(&pty_id).map(|s| Arc::clone(&s.writer))
    };

    if let Some(writer_arc) = writer_opt {
        let mut w = writer_arc.lock().map_err(|e| e.to_string())?;
        w.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        w.flush().map_err(|e| e.to_string())?;
        Ok(data.len())
    } else {
        Err(format!("PTY session {} not found", pty_id))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pty_resize(pty_id: String, cols: u16, rows: u16) -> Result<(), String> {
    let master_opt = {
        let map = pty_sessions().lock().map_err(|e| e.to_string())?;
        map.get(&pty_id).map(|s| Arc::clone(&s.master))
    };

    if let Some(master_arc) = master_opt {
        // Guard against 0x0 resize events (e.g. minimized window / hidden drawer on Windows ConPTY)
        let safe_cols = cols.max(2);
        let safe_rows = rows.max(1);
        let master = master_arc.lock().map_err(|e| e.to_string())?;
        master
            .resize(PtySize {
                rows: safe_rows,
                cols: safe_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err(format!("PTY session {} not found for resize", pty_id))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pty_kill(pty_id: String) -> Result<(), String> {
    let mut map = pty_sessions().lock().map_err(|e| e.to_string())?;
    if let Some(state) = map.remove(&pty_id) {
        if let Ok(mut killer_guard) = state.child_killer.lock() {
            if let Some(mut killer) = killer_guard.take() {
                let _ = killer.kill();
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_default_shell_honors_explicit_config() {
        let (shell, args) = resolve_default_shell("  /custom/mysh  ");
        assert_eq!(shell, "/custom/mysh");
        assert!(args.is_empty());
    }

    #[test]
    fn test_resolve_default_shell_returns_existing_os_shell() {
        let (shell, _args) = resolve_default_shell("");
        assert!(!shell.is_empty());
        #[cfg(not(target_os = "windows"))]
        assert!(
            std::path::Path::new(&shell).exists(),
            "resolved unix shell should exist: {}",
            shell
        );
    }
}
