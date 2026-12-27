// Webbee Code Desktop — Cross-Platform OS File Access & Workspace Scope Layer
// Unifies filesystem root normalization, whole-computer (~) vs strict folder-scoped access,
// and OS-specific permission diagnostics across macOS (TCC / Full Disk Access),
// Windows (drive enumeration, verbatim \\?\ path stripping, elevation/CFA detection),
// and Linux (native, AppImage, Flatpak, Snap sandbox awareness).

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Effective workspace execution scope for a Desktop agent session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceScope {
    /// Whole-computer access starting in the user's home directory (~),
    /// governed by OS permissions and ICNLI confirmations.
    Computer,
    /// Strictly confined to a user-selected project folder.
    Folder,
}

impl WorkspaceScope {
    pub fn as_str(self) -> &'static str {
        match self {
            WorkspaceScope::Computer => "computer",
            WorkspaceScope::Folder => "folder",
        }
    }

    /// Resolve effective scope from optional explicit scope string and optional workspace_root.
    /// - Explicit `"computer"` -> `Computer`
    /// - Explicit `"folder"` -> `Folder`
    /// - Missing/empty scope + empty root -> `Computer` (new Desktop default)
    /// - Missing/empty scope + non-empty root -> `Folder` (backwards compatible)
    pub fn resolve(raw_scope: Option<&str>, raw_workspace_root: Option<&str>) -> Self {
        match raw_scope
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase())
            .as_deref()
        {
            Some("computer") | Some("whole_computer") | Some("all") => WorkspaceScope::Computer,
            Some("folder") | Some("scoped") | Some("workspace") => WorkspaceScope::Folder,
            _ => {
                let has_root = raw_workspace_root
                    .map(str::trim)
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                if has_root {
                    WorkspaceScope::Folder
                } else {
                    WorkspaceScope::Computer
                }
            }
        }
    }
}

/// Cross-platform OS file access status returned to the Desktop UI and included in `coding_context`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OsFileAccessStatus {
    /// `"macos"` | `"windows"` | `"linux"`
    pub os: String,
    /// Normalized user home directory (no Windows `\\?\` verbatim prefix).
    pub home_dir: String,
    /// Display shorthand for home directory (`"~"` on Unix, `"~"` or `%USERPROFILE%` fallback).
    pub home_label: String,
    /// `"full"` | `"standard"` | `"sandboxed"` | `"restricted"`
    pub access_level: String,
    /// True if `home_dir` is readable right now.
    pub home_readable: bool,
    /// macOS only: true when Full Disk Access (FDA) is granted to this app.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_disk_access: Option<bool>,
    /// Linux packaging/sandbox environment (`"native"` | `"appimage"` | `"flatpak"` | `"snap"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    /// Accessible top-level roots / drives on this computer (`~`, volumes, Windows drive letters).
    pub accessible_roots: Vec<String>,
    /// True when the OS exposes a native Settings/Privacy screen that Desktop can open directly.
    pub can_open_os_settings: bool,
    /// Optional human-readable command or hint for sandboxed environments (e.g. Flatpak override).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guidance_code: Option<String>,
}

/// Strip Windows extended-length verbatim path prefixes (`\\?\C:\...` -> `C:\...`,
/// `\\?\UNC\server\share` -> `\\server\share`) returned by `std::fs::canonicalize` on Windows.
/// Leaves Unix paths and non-verbatim paths untouched.
pub fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{}", rest);
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        // Only strip when followed by a drive prefix like `C:\` or `C:/`
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return rest.to_string();
        }
    }
    raw.to_string()
}

/// Normalize a canonicalized or raw filesystem path into a clean cross-platform string
/// suitable for `cwd`, `webbee tools-serve --root`, Git commands, and UI display.
pub fn normalize_fs_path(path: &Path) -> PathBuf {
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let cleaned = strip_windows_verbatim_prefix(&canon.to_string_lossy());
    PathBuf::from(cleaned)
}

/// Expand leading `~`, `~/...`, or `~\...` against the user's home directory on any OS.
pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return default_home_dir();
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix(r"~\"))
    {
        return default_home_dir().join(rest);
    }
    PathBuf::from(trimmed)
}

/// Resolve the user's home directory reliably across macOS, Windows, and Linux.
pub fn default_home_dir() -> PathBuf {
    let base = dirs::home_dir()
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            let drive = std::env::var_os("HOMEDRIVE")?;
            let path = std::env::var_os("HOMEPATH")?;
            let mut joined = PathBuf::from(drive);
            joined.push(path);
            Some(joined)
        })
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));
    normalize_fs_path(&base)
}

/// Resolve the effective `(Scope, canonical_root_string)` for starting or registering an agent turn.
/// - In `Folder` mode, fails closed if `raw_workspace_root` is empty or does not exist as a directory.
/// - In `Computer` mode, starts at the user's normalized home directory `~` (or a valid explicit dir if provided).
pub fn resolve_execution_root(
    scope: WorkspaceScope,
    raw_workspace_root: Option<&str>,
) -> Result<PathBuf, String> {
    let raw = raw_workspace_root.map(str::trim).unwrap_or("");
    match scope {
        WorkspaceScope::Folder => {
            if raw.is_empty() {
                return Err("Folder-scoped agent requires a valid workspace_root path".to_string());
            }
            let expanded = expand_tilde(raw);
            let normalized = normalize_fs_path(&expanded);
            if !normalized.is_dir() {
                return Err(format!(
                    "Selected folder does not exist or is not a directory: {}",
                    normalized.display()
                ));
            }
            Ok(normalized)
        }
        WorkspaceScope::Computer => {
            if !raw.is_empty() {
                let expanded = expand_tilde(raw);
                let normalized = normalize_fs_path(&expanded);
                if normalized.is_dir() {
                    return Ok(normalized);
                }
            }
            Ok(default_home_dir())
        }
    }
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    out
}

/// Resolve a relative or absolute path in `Computer` scope (no artificial folder jail;
/// relative paths anchor to `start_dir`, typically `~`).
pub fn resolve_in_computer_scope(start_dir: &str, target: &str) -> Result<PathBuf, String> {
    let expanded = expand_tilde(target);
    let candidate = if expanded.is_absolute() {
        expanded
    } else {
        let base = if start_dir.trim().is_empty() {
            default_home_dir()
        } else {
            normalize_fs_path(Path::new(start_dir))
        };
        base.join(expanded)
    };
    if candidate.exists() {
        Ok(normalize_fs_path(&candidate))
    } else {
        Ok(normalize_lexical(&candidate))
    }
}

/// Case-aware path containment check (case-insensitive on Windows, exact on Unix).
pub fn path_is_within(child: &Path, root: &Path) -> bool {
    let c = strip_windows_verbatim_prefix(&child.to_string_lossy());
    let r = strip_windows_verbatim_prefix(&root.to_string_lossy());
    #[cfg(target_os = "windows")]
    {
        let c_low = c.to_ascii_lowercase();
        let r_low = r.to_ascii_lowercase();
        Path::new(&c_low).starts_with(Path::new(&r_low))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Path::new(&c).starts_with(Path::new(&r))
    }
}

/// Enumerate accessible top-level filesystem roots / volumes without triggering macOS TCC prompts.
pub fn list_accessible_roots(home: &Path) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    let home_str = home.to_string_lossy().to_string();
    if !home_str.is_empty() {
        roots.push(home_str);
    }

    #[cfg(target_os = "windows")]
    {
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            let p = Path::new(&drive);
            if p.exists() && p.is_dir() && !roots.iter().any(|r| r.eq_ignore_ascii_case(&drive)) {
                roots.push(drive);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if !roots.iter().any(|r| r == "/") {
            roots.push("/".to_string());
        }
        // Listing `/Volumes` itself does not trigger TCC dialogs; only accessing removable volumes does.
        if let Ok(entries) = fs::read_dir("/Volumes") {
            let mut vols: Vec<String> = entries
                .flatten()
                .map(|e| e.path().to_string_lossy().to_string())
                .filter(|p| !p.is_empty())
                .collect();
            vols.sort();
            for v in vols.into_iter().take(12) {
                if !roots.contains(&v) {
                    roots.push(v);
                }
            }
        }
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        if !roots.iter().any(|r| r == "/") {
            roots.push("/".to_string());
        }
        for mount_base in ["/mnt", "/media", "/run/media"] {
            if Path::new(mount_base).is_dir() && !roots.iter().any(|r| r == mount_base) {
                roots.push(mount_base.to_string());
            }
        }
    }

    roots
}

/// Detect Linux packaging / sandbox mode from standard environment variables and marker files.
pub(crate) fn detect_linux_sandbox_from_env(
    has_flatpak_id: bool,
    has_flatpak_info_file: bool,
    has_snap: bool,
    has_appimage: bool,
) -> &'static str {
    if has_flatpak_id || has_flatpak_info_file {
        "flatpak"
    } else if has_snap {
        "snap"
    } else if has_appimage {
        "appimage"
    } else {
        "native"
    }
}

/// Non-invasive macOS Full Disk Access probe.
/// Reading `/Library/Application Support/com.apple.TCC/TCC.db` fails with `PermissionDenied` when
/// Full Disk Access is NOT granted and succeeds when it IS granted — crucially, macOS never shows
/// an intrusive TCC popup for this file.
#[cfg(target_os = "macos")]
fn probe_macos_full_disk_access() -> bool {
    let tcc_db = Path::new("/Library/Application Support/com.apple.TCC/TCC.db");
    match fs::File::open(tcc_db) {
        Ok(_) => true,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => false,
        Err(_) => {
            // Fallback probe: ~/Library/Safari/CloudTabs.db or ~/Library/Mail (both FDA-gated without popup)
            if let Some(home) = dirs::home_dir() {
                for rel in ["Library/Safari", "Library/Mail", "Library/Messages"] {
                    let p = home.join(rel);
                    if p.exists() {
                        match fs::read_dir(&p) {
                            Ok(_) => return true,
                            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                                return false
                            }
                            Err(_) => continue,
                        }
                    }
                }
            }
            false
        }
    }
}

/// Inspect current OS file access posture without triggering unwanted permission popups.
pub fn inspect_os_file_access() -> OsFileAccessStatus {
    let home = default_home_dir();
    let home_str = home.to_string_lossy().to_string();
    let home_readable = fs::read_dir(&home).is_ok();
    let accessible_roots = list_accessible_roots(&home);

    #[cfg(target_os = "macos")]
    {
        let fda = probe_macos_full_disk_access();
        let access_level = if fda {
            "full"
        } else if home_readable {
            "standard"
        } else {
            "restricted"
        };
        let guidance_code = if !fda {
            Some("macos_full_disk_access".to_string())
        } else {
            None
        };
        OsFileAccessStatus {
            os: "macos".to_string(),
            home_dir: home_str,
            home_label: "~".to_string(),
            access_level: access_level.to_string(),
            home_readable,
            full_disk_access: Some(fda),
            sandbox: None,
            accessible_roots,
            can_open_os_settings: true,
            guidance_code,
        }
    }

    #[cfg(target_os = "windows")]
    {
        let access_level = if home_readable { "full" } else { "restricted" };
        let guidance_code = if !home_readable {
            Some("windows_controlled_folder_access".to_string())
        } else {
            None
        };
        OsFileAccessStatus {
            os: "windows".to_string(),
            home_dir: home_str,
            home_label: "~".to_string(),
            access_level: access_level.to_string(),
            home_readable,
            full_disk_access: None,
            sandbox: None,
            accessible_roots,
            can_open_os_settings: true,
            guidance_code,
        }
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let sandbox = detect_linux_sandbox_from_env(
            std::env::var_os("FLATPAK_ID").is_some(),
            Path::new("/.flatpak-info").exists(),
            std::env::var_os("SNAP").is_some() || std::env::var_os("SNAP_NAME").is_some(),
            std::env::var_os("APPIMAGE").is_some() || std::env::var_os("APPDIR").is_some(),
        );
        let (access_level, guidance_code) = match sandbox {
            "flatpak" => {
                // In Flatpak, check if host root or home is exposed
                let has_host_root = Path::new("/run/host").exists() && home_readable;
                if has_host_root {
                    ("standard", Some("linux_flatpak_sandbox".to_string()))
                } else {
                    ("sandboxed", Some("linux_flatpak_sandbox".to_string()))
                }
            }
            "snap" => {
                if home_readable {
                    ("standard", Some("linux_snap_sandbox".to_string()))
                } else {
                    ("sandboxed", Some("linux_snap_sandbox".to_string()))
                }
            }
            _ => {
                if home_readable {
                    ("full", None)
                } else {
                    ("restricted", Some("linux_home_unreadable".to_string()))
                }
            }
        };
        OsFileAccessStatus {
            os: "linux".to_string(),
            home_dir: home_str,
            home_label: "~".to_string(),
            access_level: access_level.to_string(),
            home_readable,
            full_disk_access: None,
            sandbox: Some(sandbox.to_string()),
            accessible_roots,
            can_open_os_settings: false,
            guidance_code,
        }
    }
}

/// Tauri command: return current OS file-access status and normalized home directory.
#[tauri::command]
pub async fn get_os_file_access_status() -> Result<OsFileAccessStatus, String> {
    tokio::task::spawn_blocking(inspect_os_file_access)
        .await
        .map_err(|e| format!("OS file access inspection failed: {}", e))
}

/// Tauri command: open the OS-native privacy / filesystem permissions screen
/// (macOS Full Disk Access settings, Windows File System privacy settings).
#[tauri::command]
pub async fn open_os_file_access_settings() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("/usr/bin/open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
                .status()
                .map_err(|e| format!("Failed to open macOS Privacy settings: {}", e))?;
            return Ok(status.success());
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let status = std::process::Command::new("cmd.exe")
                .args(["/C", "start", "", "ms-settings:privacy-broadfilesystemaccess"])
                .creation_flags(0x0800_0000)
                .status()
                .map_err(|e| format!("Failed to open Windows Privacy settings: {}", e))?;
            return Ok(status.success());
        }
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            // Linux desktop environments don't have a single universal Full Disk Access URI;
            // return Ok(false) so the UI displays the exact Flatpak/Snap or POSIX guidance.
            Ok(false)
        }
    })
    .await
    .map_err(|e| format!("Failed to launch OS settings task: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_scope_resolution_defaults_and_overrides() {
        assert_eq!(WorkspaceScope::resolve(None, None), WorkspaceScope::Computer);
        assert_eq!(WorkspaceScope::resolve(None, Some("")), WorkspaceScope::Computer);
        assert_eq!(WorkspaceScope::resolve(None, Some("   ")), WorkspaceScope::Computer);
        assert_eq!(
            WorkspaceScope::resolve(None, Some("/tmp/project")),
            WorkspaceScope::Folder
        );
        assert_eq!(
            WorkspaceScope::resolve(Some("computer"), Some("/tmp/project")),
            WorkspaceScope::Computer
        );
        assert_eq!(
            WorkspaceScope::resolve(Some("folder"), None),
            WorkspaceScope::Folder
        );
        assert_eq!(
            WorkspaceScope::resolve(Some("FOLDER"), Some("/tmp/project")),
            WorkspaceScope::Folder
        );
    }

    #[test]
    fn strips_windows_verbatim_prefixes_cleanly() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Users\Val\Projects"),
            r"C:\Users\Val\Projects"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\D:\Data"),
            r"D:\Data"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\nas\share\repo"),
            r"\\nas\share\repo"
        );
        assert_eq!(
            strip_windows_verbatim_prefix("/Users/val-mac/Projects"),
            "/Users/val-mac/Projects"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Users\Val"),
            r"C:\Users\Val"
        );
    }

    #[test]
    fn folder_scope_fails_closed_when_root_missing() {
        let err = resolve_execution_root(WorkspaceScope::Folder, None).unwrap_err();
        assert!(err.contains("requires a valid workspace_root"));
        let err_empty = resolve_execution_root(WorkspaceScope::Folder, Some("   ")).unwrap_err();
        assert!(err_empty.contains("requires a valid workspace_root"));
    }

    #[test]
    fn computer_scope_resolves_to_existing_home_directory() {
        let root = resolve_execution_root(WorkspaceScope::Computer, None).expect("home dir");
        assert!(root.is_dir(), "home dir should exist: {}", root.display());
        assert!(
            !root.to_string_lossy().starts_with(r"\\?\"),
            "home dir must not keep Windows verbatim prefix"
        );
    }

    #[test]
    fn detects_linux_sandboxes_deterministically() {
        assert_eq!(detect_linux_sandbox_from_env(true, false, false, false), "flatpak");
        assert_eq!(detect_linux_sandbox_from_env(false, true, false, false), "flatpak");
        assert_eq!(detect_linux_sandbox_from_env(false, false, true, false), "snap");
        assert_eq!(detect_linux_sandbox_from_env(false, false, false, true), "appimage");
        assert_eq!(detect_linux_sandbox_from_env(false, false, false, false), "native");
    }

    #[test]
    fn inspect_os_file_access_returns_valid_cross_platform_snapshot() {
        let st = inspect_os_file_access();
        assert!(matches!(st.os.as_str(), "macos" | "windows" | "linux"));
        assert!(!st.home_dir.is_empty());
        assert_eq!(st.home_label, "~");
        assert!(matches!(
            st.access_level.as_str(),
            "full" | "standard" | "sandboxed" | "restricted"
        ));
        assert!(!st.accessible_roots.is_empty());
    }
}
