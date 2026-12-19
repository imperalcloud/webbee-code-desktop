// Webbee Code Desktop — Live Imperal Panel Host & Native Desktop Bridge
// Hosts https://panel.imperal.io natively in the main window (1:1 literal panel)
// while providing a scoped Desktop Bridge, keyboard shortcuts, and the native
// Desktop Tools window (local PTY terminal, BYOLLM proxy, MCP Hub, OS Keychain).

use serde::Serialize;
use std::path::PathBuf;
use tauri::{
    webview::NewWindowResponse, App, AppHandle, Emitter, Manager, Url, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

pub use crate::gateway::DEFAULT_PANEL_URL as PANEL_URL;
pub const MAIN_WINDOW_LABEL: &str = "main";
pub const TOOLS_WINDOW_LABEL: &str = "desktop-tools";
pub const CLOUD_PANEL_WINDOW_LABEL: &str = "cloud-panel";

const ALLOWED_TOOL_TABS: &[&str] = &["terminal", "byollm", "mcp", "settings"];

#[derive(Debug, Clone, Serialize)]
pub struct DesktopInfo {
    pub app_name: String,
    pub version: String,
    pub platform: String,
    pub panel_url: String,
    pub mode: String,
    /// 2026-12-12: what the gateway names this device by ("Webbee Desktop 0.2.4 (macOS 26.2)", label = computer
    /// name). Read from the OS itself: the WebView user agent is frozen at "Mac OS X 10_15_7" on every macOS 11+.
    /// A value the OS does not give is left out, never guessed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

/// One short line of a command's stdout, or nothing (missing tool, error, empty answer).
fn command_line(program: &str, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new(program).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next()?.trim();
    if line.is_empty() {
        None
    } else {
        Some(line.chars().take(80).collect())
    }
}

/// The OS name, its version and the computer's name, each only when the OS says it.
pub fn device_identity() -> (Option<String>, Option<String>, Option<String>) {
    #[cfg(target_os = "macos")]
    {
        let version = command_line("/usr/bin/sw_vers", &["-productVersion"]);
        let name = command_line("/usr/sbin/scutil", &["--get", "ComputerName"]);
        return (Some("macOS".to_string()), version, name);
    }
    #[cfg(target_os = "windows")]
    {
        let key = r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let reg_value = |name: &str| -> Option<String> {
            use std::os::windows::process::CommandExt;
            // no console window flashing up for it (CREATE_NO_WINDOW)
            let out = std::process::Command::new("reg")
                .args(["query", key, "/v", name])
                .creation_flags(0x0800_0000)
                .output()
                .ok()?;
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            text.lines()
                .find(|l| l.trim_start().starts_with(name))
                .and_then(|l| l.split_whitespace().last().map(|s| s.to_string()))
        };
        // Windows 11 still reports "10.0" in its kernel version: the build number tells them apart.
        let build = reg_value("CurrentBuild");
        let display = reg_value("DisplayVersion");
        let major = match build.as_deref().and_then(|b| b.parse::<u32>().ok()) {
            Some(b) if b >= 22000 => Some("11"),
            Some(_) => Some("10"),
            None => None,
        };
        let version = match (major, display) {
            (Some(m), Some(d)) => Some(format!("{} {}", m, d)),
            (Some(m), None) => Some(m.to_string()),
            (None, d) => d,
        };
        let name = std::env::var("COMPUTERNAME").ok().filter(|s| !s.trim().is_empty());
        return (Some("Windows".to_string()), version, name);
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        let field = |key: &str| -> Option<String> {
            release.lines().find_map(|l| {
                l.strip_prefix(&format!("{}=", key))
                    .map(|v| v.trim_matches('"').to_string())
                    .filter(|v| !v.is_empty())
            })
        };
        let os_name = field("NAME").or_else(|| Some("Linux".to_string()));
        let version = field("VERSION_ID");
        let name = std::fs::read_to_string("/etc/hostname")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| command_line("hostname", &[]));
        return (os_name, version, name);
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemResourcesInfo {
    pub total_memory_mb: u64,
    pub available_memory_mb: u64,
    pub cpu_cores: usize,
    pub os: String,
    pub arch: String,
    pub configured_memory_limit_mb: u32,
}

#[cfg(target_os = "macos")]
fn read_host_memory_mb() -> (u64, u64) {
    let mut memsize: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    let mut mib = [libc::CTL_HW, libc::HW_MEMSIZE];
    let ok = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            2,
            (&mut memsize as *mut u64).cast::<libc::c_void>(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    let total_mb = if ok == 0 { memsize / (1024 * 1024) } else { 0 };
    // Best-effort free/inactive pages via `vm_stat` without heavy crates
    let available_mb = std::process::Command::new("vm_stat")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|txt| {
            let mut page_size: u64 = 16384;
            let mut free_pages: u64 = 0;
            for line in txt.lines() {
                if let Some(pos) = line.find("page size of ") {
                    let rest = &line[pos + "page size of ".len()..];
                    if let Some(num_str) = rest.split_whitespace().next() {
                        if let Ok(ps) = num_str.parse::<u64>() {
                            if ps > 0 {
                                page_size = ps;
                            }
                        }
                    }
                } else if line.starts_with("Pages free:")
                    || line.starts_with("Pages inactive:")
                    || line.starts_with("Pages speculative:")
                    || line.starts_with("Pages purgeable:")
                {
                    if let Some(val) = line.split(':').nth(1) {
                        let digits: String = val.chars().filter(|c| c.is_ascii_digit()).collect();
                        if let Ok(n) = digits.parse::<u64>() {
                            free_pages = free_pages.saturating_add(n);
                        }
                    }
                }
            }
            free_pages.saturating_mul(page_size) / (1024 * 1024)
        })
        .unwrap_or(0)
        .min(total_mb);
    (total_mb, available_mb)
}

#[cfg(target_os = "linux")]
fn read_host_memory_mb() -> (u64, u64) {
    let raw = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let mut total_kb: u64 = 0;
    let mut avail_kb: u64 = 0;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    (total_kb / 1024, avail_kb / 1024)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn read_host_memory_mb() -> (u64, u64) {
    (0, 0)
}

#[tauri::command]
pub async fn get_system_resources() -> Result<SystemResourcesInfo, String> {
    let (total_memory_mb, available_memory_mb) = read_host_memory_mb();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let settings = crate::settings_store::load_settings_sync();
    Ok(SystemResourcesInfo {
        total_memory_mb,
        available_memory_mb,
        cpu_cores,
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        configured_memory_limit_mb: settings.memory_limit_mb,
    })
}

/// Returns true only for the canonical HTTPS Imperal Panel origin.
pub fn is_panel_origin(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    if !matches!(url.port(), None | Some(443)) {
        return false;
    }
    matches!(url.host_str(), Some(crate::gateway::DEFAULT_PANEL_HOST))
}

/// Strict allowlist for navigations kept inside the desktop WebView.
/// Everything else (external docs, third-party links) opens in the OS browser.
/// The app's own bundled page only (tauri://localhost, the Windows http://tauri.localhost, the dev server on
/// 1420) - not about:blank, not any web site the window may otherwise show. What may use the microphone.
pub fn is_bundled_app_url(url: &Url) -> bool {
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("http", Some("tauri.localhost"), None) => true,
        // the dev server only in a dev build: a released app never trusts a local port (security review 12-18)
        ("http", Some("127.0.0.1" | "localhost"), Some(1420)) => cfg!(debug_assertions),
        _ => false,
    }
}

pub fn is_allowed_in_app_url(url: &Url) -> bool {
    let scheme = url.scheme();

    if scheme == "about" && url.path() == "blank" {
        return true;
    }

    // Local bundled Tauri SPA / dev server
    if scheme == "tauri" {
        return url.host_str() == Some("localhost") && url.port().is_none();
    }
    if scheme == "http" {
        if let Some(host) = url.host_str() {
            // the bundled app on Windows: no port (security review 12-13)
            if host == "tauri.localhost" {
                return url.port().is_none();
            }
            if (host == "127.0.0.1" || host == "localhost") && url.port() == Some(1420) {
                return true;
            }
        }
        return false;
    }

    if scheme != "https" {
        return false;
    }

    let Some(host) = url.host_str() else {
        return false;
    };

    // Imperal Panel, Auth Gateway, and Imperal subdomains
    if crate::gateway::is_imperal_host(host)
        || (host == "tauri.localhost" && url.port().is_none())
    {
        return true;
    }

    // Trusted OAuth / SSO sign-in providers used during panel login
    if matches!(
        host,
        "accounts.google.com"
            | "appleid.apple.com"
            | "login.microsoftonline.com"
            | "oauth.telegram.org"
    ) {
        return true;
    }

    // Allow GitHub OAuth sign-in paths inside the window, while sending normal GitHub links to browser
    if host == "github.com" {
        let path = url.path();
        return path.starts_with("/login") || path.starts_with("/sessions");
    }

    false
}

/// Only allow safe external schemes when handing a URL to the OS opener.
pub fn is_safe_external_url(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "mailto")
}

/// Decide whether to set `WEBKIT_DISABLE_DMABUF_RENDERER=1` on Linux.
/// WebKitGTK + NVIDIA Wayland DMA-BUF currently leaks `anon_inode:sync_file` FDs
/// until hitting `RLIMIT_NOFILE` (1024) and pinning WebKitWebProcess at ~100% CPU.
pub fn should_disable_webkit_dmabuf(
    has_nvidia: bool,
    existing_dmabuf_env: Option<&str>,
    allow_dmabuf_override: Option<&str>,
) -> bool {
    if existing_dmabuf_env.is_some() {
        return false;
    }
    if matches!(allow_dmabuf_override, Some("1" | "true" | "TRUE" | "yes")) {
        return false;
    }
    has_nvidia
}

/// Webbee's face for the Linux desktop shell (owner 12-13: KDE showed the Wayland "W" in the window frame and
/// notifications came without the avatar). The shell finds a window's icon through a .desktop entry named like the
/// window's app id; the installers name theirs differently and an AppImage has none. So at every start the app puts
/// its avatar and hidden entries for both possible app ids (binary name and bundle id) into the user's folders.
/// Works the same on KDE, GNOME, XFCE, X11 and Wayland; nothing is rewritten when it is already right.
pub const LINUX_APP_IDS: [&str; 2] = ["webbee-code-desktop", "io.imperal.webbee.desktop"];
const WEBBEE_ICON_PNG: &[u8] = include_bytes!("../icons/128x128@2x.png");

pub fn linux_desktop_entry(app_id: &str, exec: &str, icon_path: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Webbee Desktop\nComment=Webbee - your AI workspace\nExec=\"{exec}\" %U\nIcon={icon_path}\nStartupWMClass={app_id}\nCategories=Development;Utility;\nNoDisplay=true\nTerminal=false\n"
    )
}

fn write_if_changed(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    if std::fs::read(path).map(|old| old == bytes).unwrap_or(false) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, bytes)
}

/// Where the avatar lives for notifications (absolute path, so no icon theme lookup is needed).
pub fn linux_icon_path() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("icons/hicolor/256x256/apps").join(format!("{}.png", LINUX_APP_IDS[0])))
}

pub fn ensure_linux_desktop_identity() {
    #[cfg(target_os = "linux")]
    {
        let Some(data) = dirs::data_dir() else { return };
        let exec = std::env::var("APPIMAGE")
            .ok()
            .filter(|p| !p.is_empty())
            .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()))
            .unwrap_or_else(|| LINUX_APP_IDS[0].to_string());
        for id in LINUX_APP_IDS {
            let icon = data.join("icons/hicolor/256x256/apps").join(format!("{id}.png"));
            if let Err(e) = write_if_changed(&icon, WEBBEE_ICON_PNG) {
                eprintln!("[desktop] icon {}: {e}", icon.display());
                continue;
            }
            let entry = linux_desktop_entry(id, &exec, &icon.to_string_lossy());
            let file = data.join("applications").join(format!("{id}.desktop"));
            if let Err(e) = write_if_changed(&file, entry.as_bytes()) {
                eprintln!("[desktop] entry {}: {e}", file.display());
            }
        }
    }
}

/// Apply Linux-specific WebKitGTK stability & resource optimizations before GTK/Tauri
/// initializes (must run on the main thread before spawning threads or WebViews).
pub fn apply_linux_runtime_optimizations() {
    #[cfg(target_os = "linux")]
    {
        // 1. Raise RLIMIT_NOFILE soft limit (e.g., 1024 -> up to 65536) so WebKitGTK,
        //    PTYs, and local MCP stdio/SSE bridges never hit the default 1024 FD ceiling.
        unsafe {
            let mut rl = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::getrlimit(libc::RLIMIT_NOFILE, &mut rl) == 0 {
                let target = rl.rlim_max.min(65536);
                if rl.rlim_cur < target {
                    rl.rlim_cur = target;
                    let _ = libc::setrlimit(libc::RLIMIT_NOFILE, &rl);
                }
            }
        }

        // 2. Mitigate WebKitGTK NVIDIA DMA-BUF sync_file FD leak & 100% CPU spin.
        let has_nvidia = std::path::Path::new("/dev/nvidiactl").exists()
            || std::path::Path::new("/proc/driver/nvidia/version").exists();
        let existing_dmabuf = std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").ok();
        let allow_override = std::env::var("WEBBEE_ENABLE_DMABUF").ok();
        if should_disable_webkit_dmabuf(
            has_nvidia,
            existing_dmabuf.as_deref(),
            allow_override.as_deref(),
        ) {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

/// Normalize requested Desktop Tools tab against strict allowlist.
pub fn normalize_tool_tab(tab: Option<&str>) -> &'static str {
    match tab {
        Some(t) => ALLOWED_TOOL_TABS
            .iter()
            .copied()
            .find(|allowed| *allowed == t)
            .unwrap_or("terminal"),
        None => "terminal",
    }
}

/// Build the Shadow-DOM-isolated bridge injected into the top-level Imperal Panel window,
/// parameterized by the configured panel origin and Cargo package version (no hardcoded URL/version).
pub fn build_desktop_bridge_js(panel_origin: &str) -> String {
    let origin = panel_origin.trim().trim_end_matches('/');
    let origin = if origin.is_empty() { PANEL_URL } else { origin };
    DESKTOP_BRIDGE_JS
        .replace("__IMPERAL_PANEL_ORIGIN__", origin)
        .replace("__WEBBEE_APP_VERSION__", env!("CARGO_PKG_VERSION"))
}

/// Lightweight, Shadow-DOM-isolated bridge template injected into the top-level Imperal Panel window.
/// Never alters panel DOM/hydration; exposes window.__WEBBEE_DESKTOP__, native hotkeys
/// (Ctrl/Cmd+` for Terminal, Ctrl/Cmd+Shift+B for BYOLLM, Ctrl/Cmd+Shift+M for MCP),
/// and a collapsible Imperal-styled floating pill in the bottom-right corner.
pub const DESKTOP_BRIDGE_JS: &str = r#"
(function () {
  if (window.top !== window.self) return;
  if (window.location.origin !== '__IMPERAL_PANEL_ORIGIN__') return;
  if (window.__WEBBEE_DESKTOP_BOOTSTRAPPED__) return;
  window.__WEBBEE_DESKTOP_BOOTSTRAPPED__ = true;

  function tauriInvoke(cmd, args) {
    var payload = args || {};
    if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
      return window.__TAURI__.core.invoke(cmd, payload);
    }
    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
      return window.__TAURI_INTERNALS__.invoke(cmd, payload);
    }
    return Promise.reject(new Error('Tauri IPC unavailable'));
  }

  var api = {
    isDesktop: true,
    version: '__WEBBEE_APP_VERSION__',
    invoke: tauriInvoke,
    openTools: function (tab) {
      return tauriInvoke('open_desktop_tools', { tab: tab || 'terminal' });
    },
    toggleTools: function (tab) {
      return tauriInvoke('toggle_desktop_tools', { tab: tab || 'terminal' });
    },
    reloadPanel: function () {
      return tauriInvoke('reload_panel', {});
    },
    getInfo: function () {
      return tauriInvoke('get_desktop_info', {});
    }
  };

  try {
    Object.defineProperty(window, '__WEBBEE_DESKTOP__', {
      value: api,
      writable: false,
      configurable: false
    });
  } catch (_) {
    window.__WEBBEE_DESKTOP__ = api;
  }

  // Native Desktop keyboard shortcuts
  window.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.code === 'Backquote' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      api.toggleTools('terminal').catch(function () {});
    } else if (e.shiftKey && !e.altKey && e.code === 'KeyB') {
      e.preventDefault();
      api.openTools('byollm').catch(function () {});
    } else if (e.shiftKey && !e.altKey && e.code === 'KeyM') {
      e.preventDefault();
      api.openTools('mcp').catch(function () {});
    }
  }, true);

  // Mount unobtrusive collapsible Desktop Tools pill in Shadow DOM AFTER window load
  // (attaching to documentElement prevents any Next.js/React body hydration mismatch)
  function mountDesktopPill() {
    if (document.getElementById('webbee-desktop-dock-host')) return;
    var rootEl = document.documentElement;
    if (!rootEl) return;

    rootEl.classList.add('webbee-desktop');

    var host = document.createElement('div');
    host.id = 'webbee-desktop-dock-host';
    host.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483000;pointer-events:auto;';
    var shadow = host.attachShadow({ mode: 'open' });

    var collapsed = false;
    try {
      collapsed = window.localStorage.getItem('webbee_desktop_pill_collapsed') === '1';
    } catch (_) {}

    var style = document.createElement('style');
    style.textContent = [
      ':host { all: initial; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }',
      '.pill { display:flex; align-items:center; gap:4px; padding:4px 6px; border-radius:999px; background:rgba(15,17,21,0.95); border:1px solid rgba(255,255,255,0.14); box-shadow:0 6px 18px rgba(0,0,0,0.32); color:#f3f4f6; font-size:11px; line-height:1; contain:layout style paint; }',
      '.pill.light { background:rgba(255,255,255,0.96); border:1px solid rgba(15,23,42,0.14); color:#0f172a; box-shadow:0 6px 18px rgba(15,23,42,0.12); }',
      '.btn { display:inline-flex; align-items:center; gap:4px; border:none; background:transparent; color:inherit; padding:5px 8px; border-radius:999px; cursor:pointer; font-size:11px; font-weight:600; transition:background 0.15s ease, color 0.15s ease; white-space:nowrap; }',
      '.btn:hover { background:rgba(245,158,11,0.18); color:#f59e0b; }',
      '.btn.primary { background:rgba(245,158,11,0.16); color:#fbbf24; }',
      '.pill.light .btn.primary { background:rgba(245,158,11,0.14); color:#b45309; }',
      '.btn.icon { padding:5px 7px; font-size:12px; }',
      '.kbd { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:9px; opacity:0.65; padding:1px 4px; border-radius:4px; border:1px solid currentColor; }',
      '.sep { width:1px; height:14px; background:currentColor; opacity:0.15; }',
      '.hidden { display:none !important; }'
    ].join('\n');

    var pill = document.createElement('div');
    pill.className = 'pill';

    var lastIsLight = null;
    function syncTheme() {
      var isLight = rootEl.getAttribute('data-theme') === 'light' ||
        (rootEl.classList.contains('light') && !rootEl.classList.contains('dark'));
      if (isLight === lastIsLight) return;
      lastIsLight = isLight;
      if (isLight) {
        pill.classList.add('light');
      } else {
        pill.classList.remove('light');
      }
    }

    var toggleBtn = document.createElement('button');
    toggleBtn.className = 'btn icon';
    toggleBtn.title = 'Webbee Desktop Tools (Ctrl+`)';
    toggleBtn.textContent = '\uD83D\uDC1D';

    var actionsWrap = document.createElement('div');
    actionsWrap.style.cssText = 'display:flex;align-items:center;gap:3px;';

    function makeBtn(label, tab, title, isPrimary, hotkey) {
      var b = document.createElement('button');
      b.className = isPrimary ? 'btn primary' : 'btn';
      b.title = title;
      var txt = document.createElement('span');
      txt.textContent = label;
      b.appendChild(txt);
      if (hotkey) {
        var k = document.createElement('span');
        k.className = 'kbd';
        k.textContent = hotkey;
        b.appendChild(k);
      }
      b.addEventListener('click', function () {
        api.openTools(tab).catch(function () {});
      });
      return b;
    }

    var termBtn = makeBtn('Terminal', 'terminal', 'Open local PTY terminal (Ctrl+`)', true, '^`');
    var byoBtn = makeBtn('BYOLLM', 'byollm', 'Local Ollama / LM Studio proxy (Ctrl+Shift+B)', false, '');
    var mcpBtn = makeBtn('MCP', 'mcp', 'Local MCP Hub (Ctrl+Shift+M)', false, '');

    var sep = document.createElement('span');
    sep.className = 'sep';

    var hideBtn = document.createElement('button');
    hideBtn.className = 'btn icon';
    hideBtn.title = 'Collapse desktop bar';
    hideBtn.textContent = '\u203A';

    function renderCollapsed() {
      if (collapsed) {
        actionsWrap.classList.add('hidden');
        toggleBtn.title = 'Expand Webbee Desktop tools (Click) — or press Ctrl+` for Terminal';
      } else {
        actionsWrap.classList.remove('hidden');
        toggleBtn.title = 'Toggle Terminal (Ctrl+`)';
      }
      try {
        window.localStorage.setItem('webbee_desktop_pill_collapsed', collapsed ? '1' : '0');
      } catch (_) {}
    }

    toggleBtn.addEventListener('click', function () {
      if (collapsed) {
        collapsed = false;
        renderCollapsed();
      } else {
        api.toggleTools('terminal').catch(function () {});
      }
    });

    hideBtn.addEventListener('click', function () {
      collapsed = true;
      renderCollapsed();
    });

    actionsWrap.appendChild(termBtn);
    actionsWrap.appendChild(byoBtn);
    actionsWrap.appendChild(mcpBtn);
    actionsWrap.appendChild(sep);
    actionsWrap.appendChild(hideBtn);

    pill.appendChild(toggleBtn);
    pill.appendChild(actionsWrap);

    shadow.appendChild(style);
    shadow.appendChild(pill);
    rootEl.appendChild(host);

    syncTheme();
    renderCollapsed();

    try {
      var obs = new MutationObserver(syncTheme);
      obs.observe(rootEl, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    } catch (_) {}
  }

  if (document.readyState === 'complete') {
    setTimeout(mountDesktopPill, 250);
  } else {
    window.addEventListener('load', function () {
      setTimeout(mountDesktopPill, 250);
    }, { once: true });
  }
})();
"#;

pub fn create_main_panel_window(app: &App) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::setup_macos_menu(app)?;
    }

    let saved_geometry = crate::macos_window::load_saved_window_geometry();
    let app_handle_nav = app.handle().clone();
    let app_handle_new = app.handle().clone();

    let mut builder = WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW_LABEL,
        WebviewUrl::App(PathBuf::from("index.html")),
    )
    .title("Webbee Desktop")
    .on_navigation(move |url| {
        if is_allowed_in_app_url(url) {
            true
        } else {
            if is_safe_external_url(url) {
                let _ = app_handle_nav.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        }
    })
    .on_new_window(move |url, _features| {
        if is_safe_external_url(&url) {
            let _ = app_handle_new.opener().open_url(url.as_str(), None::<&str>);
        }
        NewWindowResponse::Deny
    });

    builder = crate::macos_window::apply_window_geometry_to_builder(
        builder,
        saved_geometry.as_ref(),
    );

    // Persist local preferences, web storage, and session cache across launches
    if let Ok(mut data_dir) = app.path().app_data_dir() {
        data_dir.push("webview");
        let _ = std::fs::create_dir_all(&data_dir);
        builder = builder.data_directory(data_dir);
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let window = builder.build()?;
    crate::macos_window::attach_main_window_lifecycle(&window, saved_geometry.as_ref());
    #[cfg(target_os = "linux")]
    allow_microphone_on_linux(&window);
    Ok(())
}

/// WebKitGTK (Linux) answers every microphone request "no" unless the app answers it: nothing asks the person and
/// the recorder fails with "not allowed" (owner 12-18, a Linux desktop). Our own page in our own main window (its
/// navigation is held to the app) may use the microphone - audio only; the camera, the screen and every other
/// request keep WebKitGTK's own answer (no).
#[cfg(target_os = "linux")]
fn allow_microphone_on_linux(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| {
        use webkit2gtk::glib::prelude::*;
        use webkit2gtk::{
            DeviceInfoPermissionRequest, PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
            UserMediaPermissionRequestExt, WebViewExt,
        };
        let view = wv.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
        }
        view.connect_permission_request(|view, request| {
            // only while the window shows the app itself (security review 12-18): never a page it was led to
            let own_page = view
                .uri()
                .and_then(|u| Url::parse(u.as_str()).ok())
                .is_some_and(|u| is_bundled_app_url(&u));
            if !own_page {
                return false;
            }
            // the list of the computer's devices: without it WebKitGTK finds no microphone to match and the
            // recorder fails with "invalid constraint" (owner 12-18, 0.2.20 on Linux)
            if request.downcast_ref::<DeviceInfoPermissionRequest>().is_some() {
                request.allow();
                return true;
            }
            if let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() {
                if media.is_for_audio_device() && !media.is_for_video_device() {
                    request.allow();
                    return true;
                }
            }
            false
        });
    });
}

#[tauri::command]
pub fn open_cloud_panel(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(CLOUD_PANEL_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let configured_panel = crate::settings_store::load_settings_sync().panel_url;
    let panel_url = Url::parse(&configured_panel)
        .or_else(|_| Url::parse(PANEL_URL))
        .map_err(|e| e.to_string())?;
    let panel_origin = panel_url.origin().ascii_serialization();
    let app_handle_nav = app.clone();
    let app_handle_new = app.clone();

    let mut builder = WebviewWindowBuilder::new(
        &app,
        CLOUD_PANEL_WINDOW_LABEL,
        WebviewUrl::External(panel_url),
    )
    .title("Imperal Cloud Panel")
    .inner_size(1360.0, 880.0)
    .min_inner_size(900.0, 600.0)
    .resizable(true)
    .center()
    .initialization_script(&build_desktop_bridge_js(&panel_origin))
    .on_navigation(move |url| {
        if is_allowed_in_app_url(url) {
            true
        } else {
            if is_safe_external_url(url) {
                let _ = app_handle_nav.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        }
    })
    .on_new_window(move |url, _features| {
        if is_allowed_in_app_url(&url) {
            if let Some(win) = app_handle_new.get_webview_window(CLOUD_PANEL_WINDOW_LABEL) {
                let _ = win.navigate(url);
            }
            NewWindowResponse::Deny
        } else {
            if is_safe_external_url(&url) {
                let _ = app_handle_new.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        }
    });

    if let Ok(mut data_dir) = app.path().app_data_dir() {
        data_dir.push("webview");
        let _ = std::fs::create_dir_all(&data_dir);
        builder = builder.data_directory(data_dir);
    }

    builder
        .build()
        .map_err(|e| format!("Failed to open Imperal Cloud Panel window: {}", e))?;

    Ok(())
}

// off the main thread: on Windows it asks `reg` for the version, and a slow `reg` must never freeze the window or
// hold up a sign-in (owner 12-18, Windows 11: the QR span forever)
#[tauri::command(async)]
pub fn get_desktop_info() -> DesktopInfo {
    let configured_panel = crate::settings_store::load_settings_sync().panel_url;
    let (os_name, os_version, device_name) = device_identity();
    DesktopInfo {
        app_name: "Webbee Desktop".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        panel_url: configured_panel,
        mode: "native_desktop".to_string(),
        os_name,
        os_version,
        device_name,
    }
}

#[tauri::command]
pub fn open_desktop_tools(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let safe_tab = normalize_tool_tab(tab.as_deref());

    if let Some(win) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("desktop-tools-select-tab", safe_tab);
        return Ok(());
    }

    let url = WebviewUrl::App(PathBuf::from(format!(
        "index.html?mode=tools&tab={}",
        safe_tab
    )));

    let builder = WebviewWindowBuilder::new(&app, TOOLS_WINDOW_LABEL, url)
        .title("Webbee Desktop — Tools")
        .inner_size(1080.0, 720.0)
        .min_inner_size(760.0, 500.0)
        .resizable(true)
        .center();

    builder
        .build()
        .map_err(|e| format!("Failed to open Desktop Tools window: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn toggle_desktop_tools(app: AppHandle, tab: Option<String>) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = win.hide();
            return Ok(false);
        }
    }
    open_desktop_tools(app, tab)?;
    Ok(true)
}

#[tauri::command]
pub fn focus_panel_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        Ok(())
    } else {
        Err("Main panel window not found".to_string())
    }
}

#[tauri::command]
pub fn reload_panel(app: AppHandle) -> Result<(), String> {
    let configured_panel = crate::settings_store::load_settings_sync().panel_url;
    let url = Url::parse(&configured_panel)
        .or_else(|_| Url::parse(PANEL_URL))
        .map_err(|e| e.to_string())?;
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        win.navigate(url)
            .map_err(|e| format!("Failed to reload panel: {}", e))?;
        let _ = win.show();
        let _ = win.set_focus();
        Ok(())
    } else {
        Err("Main panel window not found".to_string())
    }
}

#[tauri::command]
pub fn open_offline_fallback(app: AppHandle) -> Result<(), String> {
    const OFFLINE_WINDOW_LABEL: &str = "offline-fallback";

    if let Some(win) = app.get_webview_window(OFFLINE_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let url = WebviewUrl::App(PathBuf::from("index.html?mode=offline"));
    let builder = WebviewWindowBuilder::new(&app, OFFLINE_WINDOW_LABEL, url)
        .title("Webbee Desktop — Offline Fallback")
        .inner_size(1180.0, 780.0)
        .min_inner_size(800.0, 560.0)
        .resizable(true)
        .center();

    builder
        .build()
        .map_err(|e| format!("Failed to open Offline Fallback window: {}", e))?;

    Ok(())
}

/// Sanitize notification title/body for native OS notification APIs.
pub fn sanitize_notification_text(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '\n' | '\r' | '\t' => ' ',
            c if c.is_control() => ' ',
            other => other,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let truncated: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{}…", truncated.trim_end())
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn send_os_notification(
    app: AppHandle,
    title: String,
    body: String,
    conversation_id: Option<String>,
    agent_id: Option<String>,
    kind: Option<String>,
) -> Result<bool, String> {
    let clean_title = sanitize_notification_text(&title, 100);
    let clean_body = sanitize_notification_text(&body, 260);
    let final_title = if clean_title.is_empty() {
        "Webbee".to_string()
    } else {
        clean_title
    };
    let final_body = if clean_body.is_empty() {
        "Waiting for your reply".to_string()
    } else {
        clean_body
    };

    #[cfg(target_os = "macos")]
    {
        return crate::macos_notifications::send_notification(
            &app,
            &final_title,
            &final_body,
            conversation_id.as_deref(),
            agent_id.as_deref(),
            kind.as_deref(),
        );
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &conversation_id, &agent_id, &kind);
        tokio::task::spawn_blocking(move || -> Result<bool, String> {
            #[cfg(target_os = "linux")]
            {
                let mut cmd = std::process::Command::new("notify-send");
                // the avatar by absolute path + the entry that names the app: right on any shell
                let icon_arg = format!(
                    "--icon={}",
                    linux_icon_path()
                        .filter(|p| p.is_file())
                        .map(|p| p.to_string_lossy().into_owned())
                        .unwrap_or_else(|| LINUX_APP_IDS[0].to_string())
                );
                let hint_arg = format!("--hint=string:desktop-entry:{}", LINUX_APP_IDS[0]);
                cmd.args([
                    "--app-name=Webbee Desktop",
                    icon_arg.as_str(),
                    hint_arg.as_str(),
                    "--",
                    &final_title,
                    &final_body,
                ]);
                // Avoid AppImage bundled libs breaking host notify-send
                if std::env::var_os("APPIMAGE").is_some() || std::env::var_os("APPDIR").is_some() {
                    cmd.env_remove("LD_LIBRARY_PATH");
                    cmd.env_remove("LD_PRELOAD");
                }
                match cmd.status() {
                    Ok(s) => Ok(s.success()),
                    Err(_) => Ok(false),
                }
            }

            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = try { [System.Drawing.Icon]::ExtractAssociatedIcon($env:WEBBEE_NOTIF_EXE) } catch { [System.Drawing.SystemIcons]::Information }
$n.BalloonTipTitle = $env:WEBBEE_NOTIF_TITLE
$n.BalloonTipText = $env:WEBBEE_NOTIF_BODY
$n.Visible = $true
$n.ShowBalloonTip(4000)
Start-Sleep -Milliseconds 4200
$n.Dispose()
"#;
                let status = std::process::Command::new("powershell")
                    .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
                    .env("WEBBEE_NOTIF_TITLE", &final_title)
                    .env("WEBBEE_NOTIF_BODY", &final_body)
                    // Webbee's own icon from its exe instead of the system "i"
                    .env(
                        "WEBBEE_NOTIF_EXE",
                        std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                    )
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
                    .map_err(|e| format!("Failed to invoke Windows notification: {}", e))?;
                Ok(status.success())
            }

            #[cfg(not(any(target_os = "linux", target_os = "windows")))]
            {
                let _ = (final_title, final_body);
                Ok(false)
            }
        })
        .await
        .map_err(|e| format!("Notification task join error: {}", e))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_bundled_app_page_may_use_the_microphone() {
        let ok = |s: &str| is_bundled_app_url(&Url::parse(s).unwrap());
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("http://tauri.localhost/"));
        assert_eq!(ok("http://localhost:1420/"), cfg!(debug_assertions));
        assert!(!ok("about:blank"));
        assert!(!ok("https://panel.imperal.io/"));
        assert!(!ok("https://evil.example/"));
        assert!(!ok("tauri://localhost:8080/"));
        assert!(!ok("http://localhost:8080/"));
    }

    #[test]
    fn linux_entry_names_the_window_and_the_avatar() {
        let e = linux_desktop_entry("webbee-code-desktop", "/opt/Webbee.AppImage", "/home/u/.local/share/icons/hicolor/256x256/apps/webbee-code-desktop.png");
        assert!(e.contains("StartupWMClass=webbee-code-desktop"));
        assert!(e.contains("Icon=/home/u/.local/share/icons/hicolor/256x256/apps/webbee-code-desktop.png"));
        assert!(e.contains("Exec=\"/opt/Webbee.AppImage\" %U"));
        assert!(e.contains("NoDisplay=true"));
        assert!(!WEBBEE_ICON_PNG.is_empty() && WEBBEE_ICON_PNG.starts_with(&[0x89, b'P', b'N', b'G']));
    }

    #[test]
    fn write_if_changed_leaves_a_right_file_alone() {
        let dir = std::env::temp_dir().join(format!("webbee-wic-{}", std::process::id()));
        let f = dir.join("a/b.txt");
        write_if_changed(&f, b"one").unwrap();
        let m1 = std::fs::metadata(&f).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_if_changed(&f, b"one").unwrap();
        assert_eq!(std::fs::metadata(&f).unwrap().modified().unwrap(), m1);
        write_if_changed(&f, b"two").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"two");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_panel_origin_strict_https_only() {
        assert!(is_panel_origin(
            &Url::parse("https://panel.imperal.io/workspace/agents").unwrap()
        ));
        assert!(is_panel_origin(
            &Url::parse("https://panel.imperal.io:443/").unwrap()
        ));
        assert!(!is_panel_origin(
            &Url::parse("http://panel.imperal.io/").unwrap()
        ));
        assert!(!is_panel_origin(
            &Url::parse("https://evil-panel.imperal.io.attacker.com/").unwrap()
        ));
        assert!(!is_panel_origin(
            &Url::parse("https://panel.imperal.io:8443/").unwrap()
        ));
    }

    #[test]
    fn test_allowed_in_app_navigation_boundaries() {
        // Imperal domains
        assert!(is_allowed_in_app_url(
            &Url::parse("https://panel.imperal.io/login").unwrap()
        ));
        assert!(is_allowed_in_app_url(
            &Url::parse("https://auth.imperal.io/oauth/authorize").unwrap()
        ));
        // Trusted OAuth providers
        assert!(is_allowed_in_app_url(
            &Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap()
        ));
        assert!(is_allowed_in_app_url(
            &Url::parse("https://github.com/login/oauth/authorize").unwrap()
        ));
        // Local Tauri / Vite dev fallback
        assert!(is_allowed_in_app_url(
            &Url::parse("http://127.0.0.1:1420/?mode=tools").unwrap()
        ));
        assert!(is_allowed_in_app_url(
            &Url::parse("tauri://localhost/index.html").unwrap()
        ));
        // External / untrusted must NOT stay inside webview
        assert!(!is_allowed_in_app_url(
            &Url::parse("https://github.com/imperalcloud/webbee-code-desktop").unwrap()
        ));
        assert!(!is_allowed_in_app_url(
            &Url::parse("https://example.com").unwrap()
        ));
        assert!(!is_allowed_in_app_url(
            &Url::parse("http://panel.imperal.io/").unwrap()
        ));
        assert!(!is_allowed_in_app_url(
            &Url::parse("file:///etc/passwd").unwrap()
        ));
        assert!(!is_allowed_in_app_url(
            &Url::parse("javascript:alert(1)").unwrap()
        ));
    }

    #[test]
    fn test_safe_external_url_filter() {
        assert!(is_safe_external_url(&Url::parse("https://docs.imperal.io").unwrap()));
        assert!(is_safe_external_url(&Url::parse("http://example.com").unwrap()));
        assert!(is_safe_external_url(&Url::parse("mailto:support@imperal.io").unwrap()));
        assert!(!is_safe_external_url(&Url::parse("file:///etc/passwd").unwrap()));
        assert!(!is_safe_external_url(&Url::parse("javascript:alert(1)").unwrap()));
    }

    #[test]
    fn test_normalize_tool_tab_allowlist() {
        assert_eq!(normalize_tool_tab(Some("terminal")), "terminal");
        assert_eq!(normalize_tool_tab(Some("byollm")), "byollm");
        assert_eq!(normalize_tool_tab(Some("mcp")), "mcp");
        assert_eq!(normalize_tool_tab(Some("settings")), "settings");
        assert_eq!(normalize_tool_tab(Some("../evil")), "terminal");
        assert_eq!(normalize_tool_tab(None), "terminal");
    }

    #[test]
    fn test_sanitize_notification_text_strips_controls_and_truncates() {
        assert_eq!(
            sanitize_notification_text("  Webbee\n\treplied\r\nready!  ", 64),
            "Webbee replied ready!"
        );
        let long = "a".repeat(50);
        let truncated = sanitize_notification_text(&long, 10);
        assert_eq!(truncated.chars().count(), 10);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn test_should_disable_webkit_dmabuf_policy() {
        // NVIDIA detected, no user overrides -> disable DMA-BUF to prevent sync_file FD leak
        assert!(should_disable_webkit_dmabuf(true, None, None));
        // Non-NVIDIA -> keep default
        assert!(!should_disable_webkit_dmabuf(false, None, None));
        // User explicitly set WEBKIT_DISABLE_DMABUF_RENDERER -> never overwrite
        assert!(!should_disable_webkit_dmabuf(true, Some("0"), None));
        assert!(!should_disable_webkit_dmabuf(true, Some("1"), None));
        // User opted back in via WEBBEE_ENABLE_DMABUF=1 -> respect override
        assert!(!should_disable_webkit_dmabuf(true, None, Some("1")));
        assert!(!should_disable_webkit_dmabuf(true, None, Some("true")));
        assert!(should_disable_webkit_dmabuf(true, None, Some("0")));
    }
}
