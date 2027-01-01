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

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const TOOLS_WINDOW_LABEL: &str = "desktop-tools";

const ALLOWED_TOOL_TABS: &[&str] = &["terminal", "byollm", "mcp", "settings"];

#[derive(Debug, Clone, Serialize)]
pub struct DesktopInfo {
    pub app_name: String,
    pub version: String,
    pub platform: String,
    pub panel_url: String,
    pub mode: String,
    /// Stable per-installation device identifier (`wdv2-...`) matching `X-Device-Id` / `X-Imperal-Device-Id`.
    pub device_id: String,
    /// 2026-12-12: what the gateway names this device by ("Webbee Desktop 0.2.4 (macOS 26.2)", label = computer
    /// name). Read from the OS itself: the WebView user agent is frozen at "Mac OS X 10_15_7" on every macOS 11+.
    /// A value the OS does not give is left out, never guessed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
    /// POSIX / OS hostname matching `socket.gethostname()` reported by local `imperal-mcp` / `webbee` CLI agents.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
    /// Read-only public `device_id` of local CLI/MCP tools on this machine (from `~/.imperal/pop.json`)
    /// so Desktop can tell local machine agents apart from other machines / cloud without reading any secrets.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli_device_id: Option<String>,
    /// Canonical machine fingerprint matching `webbee` CLI / `imperal-mcp` (`IOPlatformUUID` on macOS,
    /// `/etc/machine-id` on Linux, `MachineGuid` on Windows) for deterministic local-vs-remote dedup.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    /// Active cross-platform GPU vendor and WebView rendering optimization profile (NVIDIA / AMD Radeon / Intel / Apple).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_profile: Option<crate::gpu_profile::GpuRuntimeProfile>,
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

/// Extract the filesystem socket path from an `AT_SPI_BUS_ADDRESS` value like
/// `unix:path=/root/.cache/at-spi/bus_0` or `unix:path=/run/user/1000/at-spi/bus_0,guid=...`.
pub fn parse_at_spi_unix_socket_path(addr: &str) -> Option<&str> {
    let rest = addr.trim().strip_prefix("unix:")?;
    for part in rest.split(',') {
        if let Some(path) = part.trim().strip_prefix("path=") {
            let clean = path.trim();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

/// Decide whether to set `NO_AT_BRIDGE=1` on Linux so GTK/atk-bridge does not emit
/// `dbind-WARNING: Couldn't connect to accessibility bus: Failed to connect to socket /root/.cache/at-spi/bus_0: Permission denied`.
/// Respects explicit user overrides (`NO_AT_BRIDGE`, `WEBBEE_ENABLE_A11Y=1`, `ACCESSIBILITY_ENABLED=1`)
/// and keeps accessibility enabled whenever a reachable user AT-SPI socket exists.
pub fn should_disable_linux_at_bridge(
    existing_no_at_bridge: Option<&str>,
    enable_a11y_override: Option<&str>,
    accessibility_enabled: Option<&str>,
    has_reachable_a11y_socket: bool,
) -> bool {
    if existing_no_at_bridge.is_some() {
        return false;
    }
    if matches!(enable_a11y_override, Some("1" | "true" | "TRUE" | "yes")) {
        return false;
    }
    if matches!(accessibility_enabled, Some("1" | "true" | "TRUE" | "yes")) {
        return false;
    }
    !has_reachable_a11y_socket
}

/// Returns true when a path points under `/root` while running as a non-root user.
pub fn is_root_owned_path_for_non_root(path: &str, is_root_user: bool) -> bool {
    if is_root_user {
        return false;
    }
    let trimmed = path.trim();
    trimmed == "/root" || trimmed.starts_with("/root/")
}

/// Preferred fallback UTF-8 locales tried in order when the inherited `LANG`/`LC_*`
/// environment is not supported by the host C library (eliminates `Gtk-WARNING: Locale
/// not supported by C library. Using the fallback 'C' locale.` in both the main process
/// and spawned WebKitGTK child processes).
pub const LINUX_FALLBACK_LOCALES: [&str; 4] = ["C.UTF-8", "en_US.UTF-8", "POSIX", "C"];

#[cfg(target_os = "linux")]
fn sanitize_linux_locale() {
    use std::ffi::CString;

    let current_ok = unsafe {
        let empty = b"\0";
        !libc::setlocale(libc::LC_ALL, empty.as_ptr() as *const libc::c_char).is_null()
    };
    if current_ok {
        return;
    }

    for candidate in LINUX_FALLBACK_LOCALES {
        let Ok(cstr) = CString::new(candidate) else {
            continue;
        };
        let ok = unsafe { !libc::setlocale(libc::LC_ALL, cstr.as_ptr()).is_null() };
        if ok {
            // Propagate the supported locale to GTK and every spawned WebKitGTK worker process
            // (`WebKitWebProcess`, `WebKitNetworkProcess`). Remove invalid `LC_*` overrides so
            // child processes do not re-trigger `Locale not supported by C library`.
            for key in [
                "LC_ALL",
                "LC_CTYPE",
                "LC_NUMERIC",
                "LC_TIME",
                "LC_COLLATE",
                "LC_MONETARY",
                "LC_MESSAGES",
                "LC_PAPER",
                "LC_NAME",
                "LC_ADDRESS",
                "LC_TELEPHONE",
                "LC_MEASUREMENT",
                "LC_IDENTIFICATION",
            ] {
                std::env::remove_var(key);
            }
            std::env::set_var("LANG", candidate);
            std::env::set_var("LC_ALL", candidate);
            break;
        }
    }
}

#[cfg(target_os = "linux")]
fn can_connect_unix_socket(path: &std::path::Path) -> bool {
    std::os::unix::net::UnixStream::connect(path).is_ok()
}

#[cfg(target_os = "linux")]
fn sanitize_linux_accessibility_bus() {
    let is_root = unsafe { libc::geteuid() == 0 };

    // If `XDG_CACHE_HOME` was leaked from a root/sudo session (`/root/.cache`), clear it so
    // GTK/AT-SPI/WebKit never attempt to open sockets or cache files inside `/root`.
    if let Ok(cache_home) = std::env::var("XDG_CACHE_HOME") {
        if is_root_owned_path_for_non_root(&cache_home, is_root) {
            std::env::remove_var("XDG_CACHE_HOME");
        }
    }

    let mut reachable_socket = false;

    if let Ok(addr) = std::env::var("AT_SPI_BUS_ADDRESS") {
        if let Some(sock_path) = parse_at_spi_unix_socket_path(&addr) {
            let p = std::path::Path::new(sock_path);
            if !is_root_owned_path_for_non_root(sock_path, is_root) && can_connect_unix_socket(p) {
                reachable_socket = true;
            } else {
                // Broken or inaccessible AT-SPI socket (e.g. `/root/.cache/at-spi/bus_0`):
                // remove it so dbind does not try to connect and spam Permission denied.
                std::env::remove_var("AT_SPI_BUS_ADDRESS");
            }
        }
    }

    if !reachable_socket {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") {
            if !runtime_dir.trim().is_empty()
                && !is_root_owned_path_for_non_root(&runtime_dir, is_root)
            {
                candidates.push(PathBuf::from(&runtime_dir).join("at-spi/bus_0"));
                candidates.push(PathBuf::from(&runtime_dir).join("at-spi/bus"));
            }
        }
        if let Some(cache_dir) = dirs::cache_dir() {
            let cache_str = cache_dir.to_string_lossy();
            if !is_root_owned_path_for_non_root(&cache_str, is_root) {
                candidates.push(cache_dir.join("at-spi/bus_0"));
                candidates.push(cache_dir.join("at-spi/bus"));
            }
        }
        reachable_socket = candidates.iter().any(|p| can_connect_unix_socket(p));
    }

    let existing_no_at_bridge = std::env::var("NO_AT_BRIDGE").ok();
    let enable_a11y = std::env::var("WEBBEE_ENABLE_A11Y").ok();
    let a11y_enabled = std::env::var("ACCESSIBILITY_ENABLED").ok();
    if should_disable_linux_at_bridge(
        existing_no_at_bridge.as_deref(),
        enable_a11y.as_deref(),
        a11y_enabled.as_deref(),
        reachable_socket,
    ) {
        std::env::set_var("NO_AT_BRIDGE", "1");
    }
}

/// Webbee's face for the Linux desktop shell (owner 12-13: KDE showed the Wayland "W" in the window frame and
/// notifications came without the avatar; owner 01-01: some Linux distros still showed the old icon in shortcuts
/// and system notifications when another hicolor size or icon-theme.cache held a stale copy).
/// At every start the app ensures ALL standard hicolor sizes (32, 128, 256, 512, scalable SVG), pixmaps fallback,
/// and hidden .desktop entries for both app ids (binary name and bundle id) hold the canonical Webbee v2 logo.
/// Nothing is rewritten when already up to date; whenever any file changes, desktop/icon caches are refreshed.
pub const LINUX_APP_IDS: [&str; 2] = ["webbee-code-desktop", "io.imperal.webbee.desktop"];
const WEBBEE_ICON_32_PNG: &[u8] = include_bytes!("../icons/32x32.png");
const WEBBEE_ICON_128_PNG: &[u8] = include_bytes!("../icons/128x128.png");
const WEBBEE_ICON_PNG: &[u8] = include_bytes!("../icons/128x128@2x.png");
const WEBBEE_ICON_512_PNG: &[u8] = include_bytes!("../icons/icon.png");
const WEBBEE_ICON_SVG: &[u8] = include_bytes!("../../public/icons/webbee.svg");

const LINUX_HICOLOR_PNG_SIZES: [(&str, &[u8]); 4] = [
    ("32x32", WEBBEE_ICON_32_PNG),
    ("128x128", WEBBEE_ICON_128_PNG),
    ("256x256", WEBBEE_ICON_PNG),
    ("512x512", WEBBEE_ICON_512_PNG),
];

/// Non-canonical hicolor size buckets that older installs or AppImage integrators may have populated
/// with an outdated Webbee logo. Removing stale files here lets the desktop shell resolve our canonical
/// v2 PNGs or scalable SVG instead of falling back to an old cached size.
const LINUX_STALE_HICOLOR_SIZES: [&str; 7] = [
    "16x16", "22x22", "24x24", "48x48", "64x64", "96x96", "192x192",
];

pub fn linux_desktop_entry(app_id: &str, exec: &str, icon_path: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Webbee Desktop\nComment=Webbee - your AI workspace\nExec=\"{exec}\" %U\nIcon={icon_path}\nStartupWMClass={app_id}\nCategories=Development;Utility;\nNoDisplay=true\nTerminal=false\n"
    )
}

fn write_if_changed(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).map(|old| old == bytes).unwrap_or(false) {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, bytes)?;
    Ok(true)
}

/// Where the avatar lives for notifications (absolute path, so no icon theme lookup is needed).
pub fn linux_icon_path() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("icons/hicolor/256x256/apps").join(format!("{}.png", LINUX_APP_IDS[0])))
}

/// Writes all canonical Webbee v2 icons (32/128/256/512 PNG, scalable SVG, pixmaps fallback)
/// and hidden `.desktop` entries under `data_dir`. Returns `true` if any file was created or updated.
pub fn install_linux_desktop_identity_in(data_dir: &std::path::Path, exec: &str) -> bool {
    let mut any_changed = false;
    let hicolor = data_dir.join("icons/hicolor");

    for id in LINUX_APP_IDS {
        let mut primary_icon = hicolor.join("256x256/apps").join(format!("{id}.png"));
        for (size_dir, bytes) in LINUX_HICOLOR_PNG_SIZES {
            let icon = hicolor.join(size_dir).join("apps").join(format!("{id}.png"));
            match write_if_changed(&icon, bytes) {
                Ok(changed) => {
                    any_changed |= changed;
                    if size_dir == "256x256" {
                        primary_icon = icon;
                    }
                }
                Err(e) => eprintln!("[desktop] icon {}: {e}", icon.display()),
            }
        }

        let scalable = hicolor.join("scalable/apps").join(format!("{id}.svg"));
        match write_if_changed(&scalable, WEBBEE_ICON_SVG) {
            Ok(changed) => any_changed |= changed,
            Err(e) => eprintln!("[desktop] svg icon {}: {e}", scalable.display()),
        }

        for stale_size in LINUX_STALE_HICOLOR_SIZES {
            let stale_icon = hicolor.join(stale_size).join("apps").join(format!("{id}.png"));
            if stale_icon.exists() && std::fs::remove_file(&stale_icon).is_ok() {
                any_changed = true;
            }
        }

        let pixmap = data_dir.join("pixmaps").join(format!("{id}.png"));
        match write_if_changed(&pixmap, WEBBEE_ICON_PNG) {
            Ok(changed) => any_changed |= changed,
            Err(e) => eprintln!("[desktop] pixmap {}: {e}", pixmap.display()),
        }

        let entry = linux_desktop_entry(id, exec, &primary_icon.to_string_lossy());
        let file = data_dir.join("applications").join(format!("{id}.desktop"));
        match write_if_changed(&file, entry.as_bytes()) {
            Ok(changed) => any_changed |= changed,
            Err(e) => eprintln!("[desktop] entry {}: {e}", file.display()),
        }
    }

    any_changed
}

#[cfg(target_os = "linux")]
fn refresh_linux_icon_and_desktop_caches(data_dir: &std::path::Path) {
    let hicolor = data_dir.join("icons/hicolor");
    let apps_dir = data_dir.join("applications");
    // Drop stale user icon-theme.cache so shells without gtk-update-icon-cache never serve an old logo.
    let cache_file = hicolor.join("icon-theme.cache");
    if cache_file.exists() {
        let _ = std::fs::remove_file(&cache_file);
    }
    // Refresh GTK/KDE/freedesktop caches asynchronously so startup stays instant.
    std::thread::spawn(move || {
        let _ = std::process::Command::new("gtk-update-icon-cache")
            .args(["-f", "-q", "-t"])
            .arg(&hicolor)
            .status();
        let _ = std::process::Command::new("update-desktop-database")
            .arg("-q")
            .arg(&apps_dir)
            .status();
        if std::process::Command::new("kbuildsycoca6")
            .arg("--noincremental")
            .status()
            .is_err()
        {
            let _ = std::process::Command::new("kbuildsycoca5")
                .arg("--noincremental")
                .status();
        }
    });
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
        let changed = install_linux_desktop_identity_in(&data, &exec);
        let cache_stale = {
            let cache = data.join("icons/hicolor/icon-theme.cache");
            let icon = data.join("icons/hicolor/256x256/apps").join(format!("{}.png", LINUX_APP_IDS[0]));
            match (
                std::fs::metadata(&cache).and_then(|m| m.modified()),
                std::fs::metadata(&icon).and_then(|m| m.modified()),
            ) {
                (Ok(cache_t), Ok(icon_t)) => cache_t < icon_t,
                _ => false,
            }
        };
        if changed || cache_stale {
            refresh_linux_icon_and_desktop_caches(&data);
        }
    }
}

/// Apply Linux-specific WebKitGTK stability & resource optimizations before GTK/Tauri
/// initializes (must run on the main thread before spawning threads or WebViews).
pub fn apply_linux_runtime_optimizations() {
    #[cfg(target_os = "linux")]
    {
        // 0. Sanitize inherited locale & AT-SPI accessibility bus before GTK initializes
        //    so neither the main process nor WebKitGTK worker processes emit
        //    `Gtk-WARNING: Locale not supported by C library` or
        //    `dbind-WARNING: Couldn't connect to accessibility bus: /root/.cache/at-spi/bus_0: Permission denied`.
        sanitize_linux_locale();
        sanitize_linux_accessibility_bus();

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

        // 2. Apply unified GPU vendor/display-server profile (NVIDIA, AMD Radeon, Intel)
        //    before GTK/WebKitGTK initializes.
        let _ = crate::gpu_profile::apply_startup_gpu_optimizations();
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

    builder = crate::gpu_profile::configure_webview_builder(builder);

    let window = builder.build()?;
    crate::macos_window::attach_main_window_lifecycle(&window, saved_geometry.as_ref());
    #[cfg(target_os = "linux")]
    {
        allow_microphone_on_linux(&window);
        crate::gpu_profile::configure_linux_webview_settings(&window);
    }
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

/// Cached OS identity (OS name, OS version, computer name) so repeated HTTP requests never re-spawn `sw_vers`/`scutil`/`reg`.
pub fn cached_device_identity() -> &'static (Option<String>, Option<String>, Option<String>) {
    static IDENTITY: std::sync::OnceLock<(Option<String>, Option<String>, Option<String>)> =
        std::sync::OnceLock::new();
    IDENTITY.get_or_init(device_identity)
}

/// Cached computer display name (e.g. macOS ComputerName, Windows COMPUTERNAME, Linux hostname).
pub fn cached_device_name() -> Option<String> {
    cached_device_identity().2.clone()
}

/// Cached OS hostname matching Python `socket.gethostname()` used by local `imperal-mcp` and `webbee` CLI agents.
pub fn local_hostname() -> Option<String> {
    static HOSTNAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    HOSTNAME
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            {
                command_line("/bin/hostname", &[])
                    .or_else(|| command_line("/usr/sbin/scutil", &["--get", "LocalHostName"]))
            }
            #[cfg(target_os = "windows")]
            {
                std::env::var("COMPUTERNAME")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            }
            #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
            {
                std::fs::read_to_string("/etc/hostname")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .or_else(|| command_line("hostname", &[]))
            }
        })
        .clone()
}

/// Read-only lookup of the public `device_id` stored by local CLI/MCP tools
/// (`~/.imperal/pop.json` canonical since imperal-sdk v6.19, fallback `~/.imperal/pop_identity.json`)
/// so the UI can recognize MCP/terminal agents running on THIS computer without touching any keys or tokens.
fn extract_public_device_id_from_json(raw: &str) -> Option<String> {
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    let did = val.get("device_id").and_then(|v| v.as_str())?.trim();
    if did.len() >= 8
        && did.len() <= 128
        && did
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        Some(did.to_string())
    } else {
        None
    }
}

pub fn local_cli_device_id() -> Option<String> {
    let dir = dirs::home_dir()?.join(".imperal");
    for filename in ["pop.json", "pop_identity.json"] {
        let path = dir.join(filename);
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Some(did) = extract_public_device_id_from_json(&raw) {
                return Some(did);
            }
        }
    }
    None
}

/// Normalize a raw machine UUID/fingerprint identically to Python `webbee.intel.service.machine_id()`
/// (strip hyphens, lowercase, ASCII alphanumeric/hyphen/underscore, max 32 chars).
pub(crate) fn normalize_machine_id(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .trim_matches('"')
        .chars()
        .filter(|c| *c != '-')
        .map(|c| c.to_ascii_lowercase())
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(32)
        .collect();
    if cleaned.len() >= 8 {
        Some(cleaned)
    } else {
        None
    }
}

/// Extract `IOPlatformUUID` from macOS `ioreg -rd1 -c IOPlatformExpertDevice` output,
/// matching Python `webbee.intel.service.machine_id()` byte-for-byte.
pub(crate) fn parse_macos_platform_uuid(ioreg_stdout: &str) -> Option<String> {
    for line in ioreg_stdout.lines() {
        if line.contains("IOPlatformUUID") {
            if let Some((_, rhs)) = line.split_once('=') {
                if let Some(mid) = normalize_machine_id(rhs) {
                    return Some(mid);
                }
            }
        }
    }
    None
}

fn read_local_machine_id_uncached() -> Option<String> {
    // 1. Linux `/etc/machine-id` (same primary source as Python CLI/MCP)
    if let Ok(raw) = std::fs::read_to_string("/etc/machine-id") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if let Some(mid) = normalize_machine_id(trimmed) {
                return Some(mid);
            }
        }
    }
    // 2. macOS hardware UUID (`IOPlatformUUID`)
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout);
                if let Some(mid) = parse_macos_platform_uuid(&txt) {
                    return Some(mid);
                }
            }
        }
    }
    // 3. Windows `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .creation_flags(0x0800_0000)
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout);
                if let Some(val) = txt
                    .lines()
                    .find(|l| l.trim_start().starts_with("MachineGuid"))
                    .and_then(|l| l.split_whitespace().last())
                {
                    if let Some(mid) = normalize_machine_id(val) {
                        return Some(mid);
                    }
                }
            }
        }
    }
    // 4. Shared webbee CLI fallback file (`~/.local/share/webbee/machine-id`)
    if let Some(home) = dirs::home_dir() {
        let fallback = home
            .join(".local")
            .join("share")
            .join("webbee")
            .join("machine-id");
        if let Ok(raw) = std::fs::read_to_string(fallback) {
            if let Some(mid) = normalize_machine_id(&raw) {
                return Some(mid);
            }
        }
    }
    None
}

/// Cached canonical machine fingerprint matching `webbee` CLI and `imperal-mcp`,
/// sent as `X-Imperal-Machine-Id` and exposed to Desktop UI for deterministic local-vs-remote dedup.
pub fn local_machine_id() -> Option<String> {
    static MACHINE_ID: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    MACHINE_ID.get_or_init(read_local_machine_id_uncached).clone()
}

// off the main thread: on Windows it asks `reg` for the version, and a slow `reg` must never freeze the window or
// hold up a sign-in (owner 12-18, Windows 11: the QR span forever)
#[tauri::command(async)]
pub fn get_desktop_info() -> DesktopInfo {
    let configured_panel = crate::settings_store::load_settings_sync().panel_url;
    let (os_name, os_version, device_name) = cached_device_identity().clone();
    DesktopInfo {
        app_name: "Webbee Desktop".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        panel_url: configured_panel,
        mode: "native_desktop".to_string(),
        device_id: crate::keychain::device_id(),
        os_name,
        os_version,
        device_name,
        hostname: local_hostname(),
        cli_device_id: local_cli_device_id(),
        machine_id: local_machine_id(),
        gpu_profile: Some(crate::gpu_profile::active_gpu_profile()),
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

    let builder = crate::gpu_profile::configure_webview_builder(
        WebviewWindowBuilder::new(&app, TOOLS_WINDOW_LABEL, url)
            .title("Webbee Desktop — Tools")
            .inner_size(1080.0, 720.0)
            .min_inner_size(760.0, 500.0)
            .resizable(true)
            .center(),
    );

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open Desktop Tools window: {}", e))?;
    #[cfg(target_os = "linux")]
    crate::gpu_profile::configure_linux_webview_settings(&win);
    let _ = win;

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
pub fn open_offline_fallback(app: AppHandle) -> Result<(), String> {
    const OFFLINE_WINDOW_LABEL: &str = "offline-fallback";

    if let Some(win) = app.get_webview_window(OFFLINE_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let url = WebviewUrl::App(PathBuf::from("index.html?mode=offline"));
    let builder = crate::gpu_profile::configure_webview_builder(
        WebviewWindowBuilder::new(&app, OFFLINE_WINDOW_LABEL, url)
            .title("Webbee Desktop — Offline Fallback")
            .inner_size(1180.0, 780.0)
            .min_inner_size(800.0, 560.0)
            .resizable(true)
            .center(),
    );

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open Offline Fallback window: {}", e))?;
    #[cfg(target_os = "linux")]
    crate::gpu_profile::configure_linux_webview_settings(&win);
    let _ = win;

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
                // Ensure the canonical v2 icon file is present on disk before notifying.
                if linux_icon_path().map(|p| !p.is_file()).unwrap_or(false) {
                    ensure_linux_desktop_identity();
                }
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
        for (_, bytes) in LINUX_HICOLOR_PNG_SIZES {
            assert!(!bytes.is_empty() && bytes.starts_with(&[0x89, b'P', b'N', b'G']));
        }
        let svg_text = std::str::from_utf8(WEBBEE_ICON_SVG).expect("valid utf8 svg");
        assert!(svg_text.contains("<svg") && !svg_text.contains("data:image/png;base64"));
    }

    #[test]
    fn linux_desktop_identity_installs_all_v2_sizes_svg_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("webbee-linux-id-{}", uuid::Uuid::new_v4()));
        // Plant a stale legacy 48x48 icon to verify cleanup.
        let stale = dir.join("icons/hicolor/48x48/apps/webbee-code-desktop.png");
        std::fs::create_dir_all(stale.parent().unwrap()).unwrap();
        std::fs::write(&stale, b"stale-old-logo").unwrap();

        assert!(install_linux_desktop_identity_in(&dir, "/opt/Webbee.AppImage"));
        assert!(!stale.exists(), "stale non-canonical size icon must be removed");
        for id in LINUX_APP_IDS {
            for (size, expected) in LINUX_HICOLOR_PNG_SIZES {
                let p = dir.join("icons/hicolor").join(size).join("apps").join(format!("{id}.png"));
                assert_eq!(std::fs::read(&p).unwrap(), expected, "missing/mismatch {size} for {id}");
            }
            let svg = dir.join("icons/hicolor/scalable/apps").join(format!("{id}.svg"));
            assert_eq!(std::fs::read(&svg).unwrap(), WEBBEE_ICON_SVG);
            let pixmap = dir.join("pixmaps").join(format!("{id}.png"));
            assert_eq!(std::fs::read(&pixmap).unwrap(), WEBBEE_ICON_PNG);
            let desktop = dir.join("applications").join(format!("{id}.desktop"));
            let content = std::fs::read_to_string(&desktop).unwrap();
            assert!(content.contains(&format!("StartupWMClass={id}")));
            assert!(content.contains(&format!("256x256/apps/{id}.png")));
        }
        // Second run must report no changes (idempotent, zero unnecessary cache rebuilds).
        assert!(!install_linux_desktop_identity_in(&dir, "/opt/Webbee.AppImage"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_if_changed_leaves_a_right_file_alone() {
        let dir = std::env::temp_dir().join(format!("webbee-wic-{}", std::process::id()));
        let f = dir.join("a/b.txt");
        assert!(write_if_changed(&f, b"one").unwrap());
        let m1 = std::fs::metadata(&f).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert!(!write_if_changed(&f, b"one").unwrap());
        assert_eq!(std::fs::metadata(&f).unwrap().modified().unwrap(), m1);
        assert!(write_if_changed(&f, b"two").unwrap());
        assert_eq!(std::fs::read(&f).unwrap(), b"two");
        let _ = std::fs::remove_dir_all(&dir);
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

    #[test]
    fn test_machine_id_and_cli_device_id_parsers() {
        let ioreg = r#"
+-o Root  <class IORegistryEntry, id 0x100000100, retain 24>
    "IOPlatformUUID" = "A1B2C3D4-E5F6-4789-ABCD-0123456789EF"
"#;
        assert_eq!(
            parse_macos_platform_uuid(ioreg).as_deref(),
            Some("a1b2c3d4e5f64789abcd0123456789ef")
        );
        assert_eq!(
            normalize_machine_id("  11223344-5566-7788-99AA-BBCCDDEEFF00 \n").as_deref(),
            Some("112233445566778899aabbccddeeff00")
        );
        assert_eq!(normalize_machine_id("short"), None);

        assert_eq!(
            extract_public_device_id_from_json(r#"{"device_id":"cli-pop-12345678","priv":"ignored"}"#).as_deref(),
            Some("cli-pop-12345678")
        );
        assert_eq!(extract_public_device_id_from_json(r#"{"device_id":"bad"}"#), None);
    }

    #[test]
    fn test_linux_at_spi_and_root_path_sanitization() {
        assert_eq!(
            parse_at_spi_unix_socket_path("unix:path=/root/.cache/at-spi/bus_0"),
            Some("/root/.cache/at-spi/bus_0")
        );
        assert_eq!(
            parse_at_spi_unix_socket_path("unix:path=/run/user/1000/at-spi/bus_0,guid=abc123"),
            Some("/run/user/1000/at-spi/bus_0")
        );
        assert_eq!(parse_at_spi_unix_socket_path("tcp:host=127.0.0.1"), None);

        assert!(is_root_owned_path_for_non_root("/root/.cache/at-spi/bus_0", false));
        assert!(is_root_owned_path_for_non_root("/root", false));
        assert!(!is_root_owned_path_for_non_root("/root/.cache/at-spi/bus_0", true));
        assert!(!is_root_owned_path_for_non_root("/home/lex/.cache/at-spi/bus_0", false));

        // Unreachable socket + no overrides -> disable at-bridge
        assert!(should_disable_linux_at_bridge(None, None, None, false));
        // Reachable user socket -> keep accessibility enabled
        assert!(!should_disable_linux_at_bridge(None, None, None, true));
        // Respect explicit user overrides
        assert!(!should_disable_linux_at_bridge(Some("0"), None, None, false));
        assert!(!should_disable_linux_at_bridge(None, Some("1"), None, false));
        assert!(!should_disable_linux_at_bridge(None, None, Some("1"), false));
        assert!(!LINUX_FALLBACK_LOCALES.is_empty());
    }
}
