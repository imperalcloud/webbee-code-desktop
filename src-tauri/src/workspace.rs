// Webbee Code Desktop — Local Workspace, File System, Search & Git Subsystem
// Provides native project management, directory tree, file read/write/edit,
// recursive text search, Git status/diff/branches/log, and repo_key parity with webbee CLI.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

/// Creates a child process command that suppresses console popup windows on Windows GUI builds.
#[allow(unused_mut)]
/// The git this app runs (owner 12-13: "Diff cannot find git, though it is there"). An app started from Finder /
/// the Linux menu gets a short PATH without Homebrew, and macOS's /usr/bin/git is only a stub that fails without
/// the Xcode command line tools. One rule for every git call: the first git in PATH or in the usual places that
/// really answers `git --version`; found once per run.
pub(crate) fn git_program() -> &'static std::path::Path {
    static GIT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    GIT.get_or_init(|| {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(path) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path) {
                candidates.push(dir.join(if cfg!(windows) { "git.exe" } else { "git" }));
            }
        }
        for extra in [
            "/opt/homebrew/bin/git",
            "/usr/local/bin/git",
            "/usr/bin/git",
            "/bin/git",
            "/snap/bin/git",
            "C:\\Program Files\\Git\\cmd\\git.exe",
            "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
        ] {
            candidates.push(PathBuf::from(extra));
        }
        for c in candidates {
            if !c.is_file() {
                continue;
            }
            let mut probe = Command::new(&c);
            probe.arg("--version").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                probe.creation_flags(0x0800_0000);
            }
            if probe.status().map(|st| st.success()).unwrap_or(false) {
                return c;
            }
        }
        PathBuf::from("git")
    })
}

pub(crate) fn hidden_command(program: &str) -> Command {
    let mut cmd = if program == "git" { Command::new(git_program()) } else { Command::new(program) };
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

const IGNORE_DIRS: &[&str] = &[
    "node_modules",
    "vendor",
    "dist",
    "build",
    "target",
    "__pycache__",
    ".git",
    ".venv",
    "venv",
    ".next",
    ".cache",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
];

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct WorkspaceProject {
    #[serde(default)]
    pub id: String,
    pub path: String,
    pub name: String,
    pub repo_root: String,
    pub repo_key: String,
    pub is_git: bool,
    pub branch: Option<String>,
    #[serde(default)]
    pub git_branch: Option<String>,
    pub last_opened: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub extension: Option<String>,
    pub git_status: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileContentResult {
    pub path: String,
    pub rel_path: String,
    pub content: String,
    pub size: u64,
    pub line_count: usize,
    pub is_binary: bool,
    pub truncated: bool,
    pub language: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SearchMatch {
    pub rel_path: String,
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct GitFileStatus {
    pub path: String,
    pub status: String,
    #[serde(default)]
    pub code: String,
    pub staged: bool,
    pub unstaged: bool,
    #[serde(default)]
    pub untracked: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct GitStatusSummary {
    pub is_git: bool,
    #[serde(default)]
    pub is_repo: bool,
    pub repo_root: String,
    pub repo_key: String,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    #[serde(default)]
    pub clean: bool,
    pub files: Vec<GitFileStatus>,
    #[serde(default)]
    pub entries: Vec<GitFileStatus>,
    pub raw_short: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct GitCommitItem {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

// Pure-Rust SHA-256 so repo_key matches webbee/repo.py without adding crates.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

pub fn find_repo_root(start: &Path) -> PathBuf {
    let real = fs::canonicalize(start).unwrap_or_else(|_| start.to_path_buf());
    let mut cur = real.as_path();
    loop {
        if cur.join(".git").exists() {
            return cur.to_path_buf();
        }
        match cur.parent() {
            Some(parent) if parent != cur => cur = parent,
            _ => return real,
        }
    }
}

pub fn compute_repo_key(root: &Path) -> String {
    let ident = hidden_command("git")
        .args(["-C", &root.to_string_lossy(), "remote", "get-url", "origin"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            fs::canonicalize(root)
                .unwrap_or_else(|_| root.to_path_buf())
                .to_string_lossy()
                .to_string()
        });
    sha256_hex(ident.as_bytes())[..12].to_string()
}

pub fn detect_language(path: &Path) -> String {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("ts" | "tsx") => "typescript",
        Some("js" | "jsx" | "mjs" | "cjs") => "javascript",
        Some("rs") => "rust",
        Some("py") => "python",
        Some("go") => "go",
        Some("json") => "json",
        Some("toml") => "toml",
        Some("yaml" | "yml") => "yaml",
        Some("md" | "mdx") => "markdown",
        Some("css" | "scss") => "css",
        Some("html" | "htm") => "html",
        Some("sh" | "bash" | "zsh") => "bash",
        Some("sql") => "sql",
        Some("dockerfile") => "dockerfile",
        _ => {
            if path.file_name().and_then(|n| n.to_str()) == Some("Dockerfile") {
                "dockerfile"
            } else {
                "text"
            }
        }
    }
    .to_string()
}

fn normalize_path_lexical(path: &Path) -> PathBuf {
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

pub fn resolve_within_workspace(root: &str, target: &str) -> Result<PathBuf, String> {
    let root_path = fs::canonicalize(root).map_err(|e| format!("Workspace not found: {}", e))?;
    let raw = Path::new(target);
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        root_path.join(raw)
    };
    let resolved = if candidate.exists() {
        fs::canonicalize(&candidate).map_err(|e| format!("Invalid path: {}", e))?
    } else {
        let normalized = normalize_path_lexical(&candidate);
        if let Some(parent) = normalized.parent() {
            if parent.exists() {
                let canon_parent =
                    fs::canonicalize(parent).map_err(|e| format!("Invalid parent path: {}", e))?;
                if let Some(name) = normalized.file_name() {
                    canon_parent.join(name)
                } else {
                    canon_parent
                }
            } else {
                normalized
            }
        } else {
            normalized
        }
    };
    if !resolved.starts_with(&root_path) {
        return Err("Access denied: path escapes active workspace root".to_string());
    }
    Ok(resolved)
}

fn workspaces_store_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".imperal").join("desktop-workspaces.json"))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn git_branch_for(path: &Path) -> Option<String> {
    hidden_command("git")
        .args(["-C", &path.to_string_lossy(), "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn inspect_project(path_str: &str) -> Result<WorkspaceProject, String> {
    let canon = fs::canonicalize(path_str)
        .map_err(|e| format!("Cannot open workspace '{}': {}", path_str, e))?;
    if !canon.is_dir() {
        return Err(format!("'{}' is not a directory", path_str));
    }
    let canon_str = canon.to_string_lossy().to_string();
    let repo_root = find_repo_root(&canon);
    let is_git = repo_root.join(".git").exists();
    let repo_key = compute_repo_key(&repo_root);
    let branch = if is_git { git_branch_for(&canon) } else { None };
    let name = canon
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workspace")
        .to_string();
    let id = format!("ws_{}", &sha256_hex(canon_str.as_bytes())[..12]);
    Ok(WorkspaceProject {
        id,
        path: canon_str,
        name,
        repo_root: repo_root.to_string_lossy().to_string(),
        repo_key,
        is_git,
        git_branch: branch.clone(),
        branch,
        last_opened: unix_now(),
    })
}

fn load_saved_workspaces() -> Vec<WorkspaceProject> {
    let mut list: Vec<WorkspaceProject> = workspaces_store_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    list.retain(|w| Path::new(&w.path).is_dir());
    for w in &mut list {
        if w.id.trim().is_empty() {
            w.id = format!("ws_{}", &sha256_hex(w.path.as_bytes())[..12]);
        }
        if w.git_branch.is_none() && w.branch.is_some() {
            w.git_branch = w.branch.clone();
        }
    }
    list
}

fn resolve_root_arg(workspace_root: Option<String>, root: Option<String>) -> Result<String, String> {
    workspace_root
        .or(root)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing workspace_root / root argument".to_string())
}

fn save_workspaces_list(list: &[WorkspaceProject]) -> Result<(), String> {
    let Some(path) = workspaces_store_path() else {
        return Ok(());
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    #[cfg(unix)]
    {
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true).mode(0o600);
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    {
        fs::write(&tmp, &json).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn workspace_list_projects() -> Result<Vec<WorkspaceProject>, String> {
    let mut list = load_saved_workspaces();
    if list.is_empty() {
        if let Some(home) = dirs::home_dir() {
            let candidates = [
                home.join("webbee-code-desktop"),
                home.join("Nextcloud").join("Projects"),
                home.clone(),
            ];
            for cand in candidates {
                if cand.is_dir() {
                    if let Ok(proj) = inspect_project(&cand.to_string_lossy()) {
                        if !list.iter().any(|p| p.path == proj.path) {
                            list.push(proj);
                        }
                    }
                }
            }
        }
    }
    Ok(list)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn workspace_open_project(path: String) -> Result<WorkspaceProject, String> {
    let expanded = if let Some(rest) = path.strip_prefix("~/") {
        dirs::home_dir()
            .map(|h| h.join(rest).to_string_lossy().to_string())
            .unwrap_or(path)
    } else if path == "~" {
        dirs::home_dir()
            .map(|h| h.to_string_lossy().to_string())
            .unwrap_or(path)
    } else {
        path
    };
    let proj = inspect_project(&expanded)?;
    let mut list = load_saved_workspaces();
    list.retain(|w| w.path != proj.path);
    list.insert(0, proj.clone());
    list.truncate(20);
    let _ = save_workspaces_list(&list);
    Ok(proj)
}

#[tauri::command]
pub async fn workspace_remove_project(path: String) -> Result<Vec<WorkspaceProject>, String> {
    let mut list = load_saved_workspaces();
    list.retain(|w| w.path != path);
    let _ = save_workspaces_list(&list);
    Ok(list)
}

/// Environment variables that AppImage's `AppRun` commonly injects pointing into `/tmp/.mount_*`
/// or `$APPDIR`, breaking host GUI binaries (`zenity`, `kdialog`, `yad`, `qarma`) with library/ABI
/// mismatches (`symbol lookup error`, GTK4/GLib version conflicts) when spawned from an AppImage.
const APPIMAGE_COLON_PATH_VARS: &[&str] = &[
    "LD_LIBRARY_PATH",
    "XDG_DATA_DIRS",
    "GI_TYPELIB_PATH",
    "GST_PLUGIN_SYSTEM_PATH",
    "QT_PLUGIN_PATH",
    "QML2_IMPORT_PATH",
    "PATH",
];

const APPIMAGE_SCALAR_VARS: &[&str] = &[
    "LD_PRELOAD",
    "GTK_PATH",
    "GTK_EXE_PREFIX",
    "GTK_DATA_PREFIX",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
    "GDK_PIXBUF_MODULEDIR",
    "GIO_MODULE_DIR",
    "GIO_EXTRA_MODULES",
    "GSETTINGS_SCHEMA_DIR",
    "PYTHONHOME",
    "PYTHONPATH",
];

/// Returns true if a path points inside an AppImage mount (`$APPDIR` or `/tmp/.mount_*`).
fn is_appimage_path(entry: &str, appdir: Option<&str>) -> bool {
    let trimmed = entry.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(dir) = appdir {
        let dir = dir.trim_end_matches('/');
        if !dir.is_empty() && (trimmed == dir || trimmed.starts_with(&format!("{}/", dir))) {
            return true;
        }
    }
    trimmed.contains("/.mount_") || trimmed.starts_with("/tmp/.mount_")
}

/// Filter AppImage mount paths out of a colon-separated env var value.
/// Returns `None` if nothing remains (meaning the var should be removed).
pub(crate) fn sanitize_appimage_path_list(value: &str, appdir: Option<&str>) -> Option<String> {
    let kept: Vec<&str> = value
        .split(':')
        .filter(|part| !part.is_empty() && !is_appimage_path(part, appdir))
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(":"))
    }
}

/// Compute sanitized env mutations `(set, remove)` for spawning a host Linux binary from an AppImage.
pub(crate) fn compute_host_env_sanitization(
    env_vars: &[(String, String)],
) -> (Vec<(String, String)>, Vec<String>) {
    let appdir = env_vars
        .iter()
        .find(|(k, _)| k == "APPDIR")
        .map(|(_, v)| v.as_str());
    let has_appimage = appdir.is_some()
        || env_vars.iter().any(|(k, _)| k == "APPIMAGE")
        || env_vars
            .iter()
            .any(|(k, v)| k == "LD_LIBRARY_PATH" && v.contains("/.mount_"));

    if !has_appimage {
        return (Vec::new(), Vec::new());
    }

    let mut to_set = Vec::new();
    let mut to_remove = Vec::new();

    for (key, val) in env_vars {
        if APPIMAGE_COLON_PATH_VARS.contains(&key.as_str()) {
            let cleaned = sanitize_appimage_path_list(val, appdir);
            if cleaned.as_deref() != Some(val.as_str()) {
                match cleaned {
                    Some(v) => to_set.push((key.clone(), v)),
                    None => to_remove.push(key.clone()),
                }
            }
        } else if APPIMAGE_SCALAR_VARS.contains(&key.as_str()) {
            if is_appimage_path(val, appdir)
                || val
                    .split(':')
                    .any(|part| is_appimage_path(part, appdir))
                || val
                    .split_whitespace()
                    .any(|part| is_appimage_path(part, appdir))
            {
                to_remove.push(key.clone());
            }
        }
    }

    (to_set, to_remove)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum LinuxPickerOutcome {
    Selected(String),
    Cancelled,
    Failed(String),
}

/// Classify a Linux GUI picker (`zenity` / `kdialog` / `yad` / `qarma`) exit result so a
/// dynamic-linker or GTK crash (common inside AppImage) falls through to the next picker
/// instead of silently looking like user cancellation.
pub(crate) fn classify_linux_picker_output(
    tool: &str,
    exit_code: Option<i32>,
    stdout: &str,
    stderr: &str,
) -> LinuxPickerOutcome {
    if exit_code == Some(0) {
        let p = stdout.trim().to_string();
        if !p.is_empty() {
            return LinuxPickerOutcome::Selected(p);
        }
        return LinuxPickerOutcome::Cancelled;
    }

    let stderr_lower = stderr.to_lowercase();
    let looks_like_crash = stderr_lower.contains("symbol lookup error")
        || stderr_lower.contains("cannot open shared object")
        || stderr_lower.contains("version `glibc")
        || stderr_lower.contains("cannot open display")
        || stderr_lower.contains("failed to open display")
        || stderr_lower.contains("no display")
        || stderr_lower.contains("segmentation fault")
        || stderr_lower.contains("undefined symbol");

    // Exit code 1 (or 5 timeout in zenity, 252 ESC in yad) without fatal crash indicators is user cancel.
    if !looks_like_crash && matches!(exit_code, Some(1) | Some(5) | Some(252)) {
        return LinuxPickerOutcome::Cancelled;
    }

    let detail = stderr.trim();
    let code_str = exit_code
        .map(|c| c.to_string())
        .unwrap_or_else(|| "signal".to_string());
    LinuxPickerOutcome::Failed(if detail.is_empty() {
        format!("{} exited with status {}", tool, code_str)
    } else {
        format!(
            "{} failed (exit {}): {}",
            tool,
            code_str,
            detail.lines().next().unwrap_or(detail)
        )
    })
}

#[cfg(target_os = "linux")]
fn host_linux_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    let current_env: Vec<(String, String)> = std::env::vars().collect();
    let (to_set, to_remove) = compute_host_env_sanitization(&current_env);
    for key in to_remove {
        cmd.env_remove(key);
    }
    for (key, val) in to_set {
        cmd.env(key, val);
    }
    cmd
}

#[cfg(target_os = "linux")]
fn pick_folder_linux_sync() -> Result<Option<String>, String> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_lowercase();
    let prefer_kde = desktop.contains("kde") || desktop.contains("plasma");

    let candidates: Vec<(&str, Vec<&str>)> = if prefer_kde {
        vec![
            ("kdialog", vec!["--getexistingdirectory", ".", "--title", "Select Workspace Folder"]),
            ("zenity", vec!["--file-selection", "--directory", "--title=Select Workspace Folder"]),
            ("yad", vec!["--file", "--directory", "--title=Select Workspace Folder"]),
            ("qarma", vec!["--file-selection", "--directory", "--title=Select Workspace Folder"]),
        ]
    } else {
        vec![
            ("zenity", vec!["--file-selection", "--directory", "--title=Select Workspace Folder"]),
            ("kdialog", vec!["--getexistingdirectory", ".", "--title", "Select Workspace Folder"]),
            ("yad", vec!["--file", "--directory", "--title=Select Workspace Folder"]),
            ("qarma", vec!["--file-selection", "--directory", "--title=Select Workspace Folder"]),
        ]
    };

    let mut errors: Vec<String> = Vec::new();

    for (tool, args) in candidates {
        match host_linux_command(tool).args(&args).output() {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                match classify_linux_picker_output(tool, out.status.code(), &stdout, &stderr) {
                    LinuxPickerOutcome::Selected(p) => return Ok(Some(p)),
                    LinuxPickerOutcome::Cancelled => return Ok(None),
                    LinuxPickerOutcome::Failed(reason) => errors.push(reason),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => errors.push(format!("{}: {}", tool, e)),
        }
    }

    // Fallback: host Python tkinter folder dialog (works on systems without zenity/kdialog)
    let py_script = "import tkinter as tk; from tkinter import filedialog; r = tk.Tk(); r.withdraw(); p = filedialog.askdirectory(title='Select Workspace Folder'); print(p or '')";
    if let Ok(out) = host_linux_command("python3").args(["-c", py_script]).output() {
        if out.status.success() {
            let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
            return Ok(if p.is_empty() { None } else { Some(p) });
        } else {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if !stderr.trim().is_empty() {
                errors.push(format!(
                    "python3 tkinter: {}",
                    stderr.lines().next().unwrap_or("")
                ));
            }
        }
    }

    if errors.is_empty() {
        Err("No folder picker available (install zenity or kdialog, or enter the folder path manually)".to_string())
    } else {
        Err(format!(
            "Could not open system folder dialog ({}). You can also enter the folder path manually.",
            errors.join("; ")
        ))
    }
}

#[tauri::command]
pub async fn workspace_pick_folder() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "linux")]
        {
            return pick_folder_linux_sync();
        }
        #[cfg(target_os = "macos")]
        {
            if let Ok(out) = Command::new("osascript")
                .args(["-e", "POSIX path of (choose folder with prompt \"Select Workspace Folder\")"])
                .output()
            {
                if out.status.success() {
                    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !p.is_empty() {
                        return Ok(Some(p));
                    }
                }
                return Ok(None);
            }
            return Ok(None);
        }
        #[cfg(target_os = "windows")]
        {
            let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Select Workspace Folder'
$dlg.UseDescriptionForTitle = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output $dlg.SelectedPath
}
"#;
            if let Ok(out) = hidden_command("powershell.exe")
                .args(["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", script])
                .output()
            {
                if out.status.success() {
                    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !p.is_empty() {
                        return Ok(Some(p));
                    }
                }
                return Ok(None);
            }
            return Ok(None);
        }
        #[allow(unreachable_code)]
        Ok(None)
    })
    .await
    .map_err(|e| format!("Folder dialog task failed: {}", e))?
}

fn git_status_map(workspace_root: &Path) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Ok(out) = hidden_command("git")
        .args(["-C", &workspace_root.to_string_lossy(), "status", "--porcelain"])
        .output()
    else {
        return map;
    };
    if !out.status.success() {
        return map;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim().to_string();
        let file = line[3..].trim();
        let clean = file.rsplit(" -> ").next().unwrap_or(file).to_string();
        map.insert(clean, code);
    }
    map
}

#[tauri::command(rename_all = "snake_case")]
pub async fn fs_list_dir(
    workspace_root: Option<String>,
    root: Option<String>,
    rel_path: Option<String>,
    show_hidden: Option<bool>,
) -> Result<Vec<FileEntry>, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let show_hidden = show_hidden.unwrap_or(false);
    let root_canon =
        fs::canonicalize(&workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let target = match rel_path.as_deref() {
        Some(p) if !p.is_empty() && p != "." => resolve_within_workspace(&workspace_root, p)?,
        _ => root_canon.clone(),
    };
    if !target.is_dir() {
        return Err("Target path is not a directory".to_string());
    }

    let git_map = git_status_map(&root_canon);
    let mut entries = Vec::new();
    let rd = fs::read_dir(&target).map_err(|e| format!("Cannot read directory: {}", e))?;

    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        let path = item.path();
        let meta = match item.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        if is_dir && IGNORE_DIRS.contains(&name.as_str()) && !show_hidden {
            continue;
        }
        let rel = path
            .strip_prefix(&root_canon)
            .unwrap_or(&path)
            .to_string_lossy()
            .to_string();
        let extension = if is_dir {
            None
        } else {
            path.extension().and_then(|e| e.to_str()).map(|s| s.to_string())
        };
        let git_status = git_map.get(&rel).cloned();
        entries.push(FileEntry {
            name,
            path: path.to_string_lossy().to_string(),
            rel_path: rel,
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
            extension,
            git_status,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn fs_read_file(
    workspace_root: Option<String>,
    root: Option<String>,
    rel_path: String,
    max_bytes: Option<usize>,
) -> Result<FileContentResult, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let root_canon =
        fs::canonicalize(&workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let target = resolve_within_workspace(&workspace_root, &rel_path)?;
    if target.is_dir() {
        return Err("Path is a directory, not a file".to_string());
    }
    let meta = fs::metadata(&target).map_err(|e| format!("Cannot stat file: {}", e))?;
    let size = meta.len();
    let limit = max_bytes.unwrap_or(512 * 1024).min(2 * 1024 * 1024);
    let raw = fs::read(&target).map_err(|e| format!("Cannot read file: {}", e))?;

    let sample_len = raw.len().min(8192);
    let is_binary = raw[..sample_len].contains(&0);
    let rel = target
        .strip_prefix(&root_canon)
        .unwrap_or(&target)
        .to_string_lossy()
        .to_string();
    let language = detect_language(&target);

    if is_binary {
        return Ok(FileContentResult {
            path: target.to_string_lossy().to_string(),
            rel_path: rel,
            content: String::new(),
            size,
            line_count: 0,
            is_binary: true,
            truncated: false,
            language,
        });
    }

    let truncated = raw.len() > limit;
    let slice = if truncated { &raw[..limit] } else { &raw[..] };
    let content = String::from_utf8_lossy(slice).to_string();
    let line_count = content.lines().count();

    Ok(FileContentResult {
        path: target.to_string_lossy().to_string(),
        rel_path: rel,
        content,
        size,
        line_count,
        is_binary: false,
        truncated,
        language,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn fs_write_file(
    workspace_root: Option<String>,
    root: Option<String>,
    rel_path: String,
    content: String,
) -> Result<FileContentResult, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let target = resolve_within_workspace(&workspace_root, &rel_path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Cannot create parent dirs: {}", e))?;
    }
    fs::write(&target, content.as_bytes()).map_err(|e| format!("Cannot write file: {}", e))?;
    fs_read_file(Some(workspace_root), None, rel_path, None).await
}

pub fn search_in_workspace_sync(
    workspace_root: &str,
    query: &str,
    case_sensitive: bool,
    max_results: usize,
) -> Result<Vec<SearchMatch>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(vec![]);
    }
    let root_canon =
        fs::canonicalize(workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let needle = if case_sensitive {
        trimmed.to_string()
    } else {
        trimmed.to_lowercase()
    };
    let limit = max_results.min(500);
    let ignore: HashSet<&str> = IGNORE_DIRS.iter().copied().collect();

    let mut matches = Vec::new();
    let mut stack = vec![root_canon.clone()];

    while let Some(dir) = stack.pop() {
        if matches.len() >= limit {
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                if !ignore.contains(name.as_str()) {
                    stack.push(path);
                }
                continue;
            }
            if meta.len() > 512 * 1024 {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if bytes[..bytes.len().min(2048)].contains(&0) {
                continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let rel = path
                .strip_prefix(&root_canon)
                .unwrap_or(&path)
                .to_string_lossy()
                .to_string();
            for (idx, line) in text.lines().enumerate() {
                let is_match = if case_sensitive {
                    line.contains(&needle)
                } else {
                    line.to_lowercase().contains(&needle)
                };
                if is_match {
                    matches.push(SearchMatch {
                        rel_path: rel.clone(),
                        path: path.to_string_lossy().to_string(),
                        line: idx + 1,
                        text: line.chars().take(240).collect(),
                    });
                    if matches.len() >= limit {
                        break;
                    }
                }
            }
        }
    }

    Ok(matches)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn fs_search(
    workspace_root: Option<String>,
    root: Option<String>,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<SearchMatch>, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    search_in_workspace_sync(&workspace_root, &query, false, max_results.unwrap_or(100))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_status(
    workspace_root: Option<String>,
    root: Option<String>,
) -> Result<GitStatusSummary, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let root_canon =
        fs::canonicalize(&workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let repo_root = find_repo_root(&root_canon);
    let repo_key = compute_repo_key(&repo_root);
    let is_git = repo_root.join(".git").exists();
    if !is_git {
        return Ok(GitStatusSummary {
            is_git: false,
            is_repo: false,
            repo_root: repo_root.to_string_lossy().to_string(),
            repo_key,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            clean: true,
            files: vec![],
            entries: vec![],
            raw_short: String::new(),
        });
    }

    let short_out = hidden_command("git")
        .args(["-C", &root_canon.to_string_lossy(), "status", "-sb"])
        .output()
        .map_err(|e| format!("git status failed: {}", e))?;
    let raw_short = String::from_utf8_lossy(&short_out.stdout).to_string();

    let porcelain_out = hidden_command("git")
        .args(["-C", &root_canon.to_string_lossy(), "status", "--porcelain=v1"])
        .output()
        .map_err(|e| format!("git status porcelain failed: {}", e))?;
    let porcelain = String::from_utf8_lossy(&porcelain_out.stdout);

    let branch = git_branch_for(&root_canon).unwrap_or_else(|| "HEAD".to_string());
    let mut ahead = 0u32;
    let mut behind = 0u32;
    if let Some(first_line) = raw_short.lines().next() {
        if let Some(bracket) = first_line.split('[').nth(1) {
            let clean = bracket.trim_end_matches(']');
            for part in clean.split(',') {
                let part = part.trim();
                if let Some(n) = part.strip_prefix("ahead ") {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix("behind ") {
                    behind = n.parse().unwrap_or(0);
                }
            }
        }
    }

    let mut files = Vec::new();
    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let bytes = line.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let path = line[3..].trim().to_string();
        let status = line[..2].trim().to_string();
        files.push(GitFileStatus {
            path,
            code: status.clone(),
            status,
            staged: x != ' ' && x != '?',
            unstaged: y != ' ' && y != '?',
            untracked: x == '?' && y == '?',
        });
    }

    let clean = files.is_empty();
    let entries = files.clone();
    Ok(GitStatusSummary {
        is_git: true,
        is_repo: true,
        repo_root: repo_root.to_string_lossy().to_string(),
        repo_key,
        branch,
        ahead,
        behind,
        clean,
        files,
        entries,
        raw_short,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_diff(
    workspace_root: Option<String>,
    root: Option<String>,
    rel_path: Option<String>,
    staged: Option<bool>,
) -> Result<String, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let root_canon =
        fs::canonicalize(&workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let is_staged = staged.unwrap_or(false);
    let clean_rel = rel_path.and_then(|s| {
        let t = s.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    });

    let mut args = vec![
        "-C".to_string(),
        root_canon.to_string_lossy().to_string(),
        "diff".to_string(),
    ];
    if is_staged {
        args.push("--cached".to_string());
    }
    if let Some(ref p) = clean_rel {
        args.push("--".to_string());
        args.push(p.clone());
    }
    let out = hidden_command("git")
        .args(&args)
        .output()
        .map_err(|e| format!("git diff failed: {}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if !stdout.trim().is_empty() || is_staged {
        return Ok(stdout);
    }

    // For an untracked file selected via rel_path, synthesize a clean unified diff
    // so users can inspect new files in the Diff viewer just like modified ones.
    if let Some(ref p) = clean_rel {
        let untracked_check = hidden_command("git")
            .args([
                "-C",
                &root_canon.to_string_lossy(),
                "ls-files",
                "--others",
                "--exclude-standard",
                "--",
                p,
            ])
            .output();
        let is_untracked = untracked_check
            .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
            .unwrap_or(false);
        if is_untracked {
            let candidate = root_canon.join(p);
            if let Ok(canon_file) = fs::canonicalize(&candidate) {
                if canon_file.starts_with(&root_canon) && canon_file.is_file() {
                    let bytes = fs::read(&canon_file).unwrap_or_default();
                    let sample_len = bytes.len().min(8192);
                    let looks_binary = bytes[..sample_len].contains(&0);
                    if looks_binary {
                        return Ok(format!(
                            "diff --git a/{p} b/{p}\nnew file\nBinary file ({} bytes)\n",
                            bytes.len()
                        ));
                    }
                    let text = String::from_utf8_lossy(&bytes);
                    let all_lines: Vec<&str> = text.lines().collect();
                    let cap = 400usize;
                    let shown = all_lines.len().min(cap);
                    let mut buf = format!(
                        "diff --git a/{p} b/{p}\nnew file\n--- /dev/null\n+++ b/{p}\n@@ -0,0 +1,{shown} @@\n"
                    );
                    for line in &all_lines[..shown] {
                        buf.push('+');
                        buf.push_str(line);
                        buf.push('\n');
                    }
                    if all_lines.len() > cap {
                        buf.push_str(&format!(
                            "... ({} more lines truncated)\n",
                            all_lines.len() - cap
                        ));
                    }
                    return Ok(buf);
                }
            }
        }
    }

    Ok(stdout)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_log(
    workspace_root: Option<String>,
    root: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<GitCommitItem>, String> {
    let workspace_root = resolve_root_arg(workspace_root, root)?;
    let root_canon =
        fs::canonicalize(&workspace_root).map_err(|e| format!("Workspace error: {}", e))?;
    let n = limit.unwrap_or(15).min(50).to_string();
    let out = hidden_command("git")
        .args([
            "-C",
            &root_canon.to_string_lossy(),
            "log",
            "-n",
            &n,
            "--pretty=format:%H\x1f%h\x1f%an\x1f%ar\x1f%s",
        ])
        .output()
        .map_err(|e| format!("git log failed: {}", e))?;
    if !out.status.success() {
        return Ok(vec![]);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut items = Vec::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() >= 5 {
            items.push(GitCommitItem {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                author: parts[2].to_string(),
                date: parts[3].to_string(),
                subject: parts[4].to_string(),
            });
        }
    }
    Ok(items)
}

pub fn build_tree_snapshot(workspace_root: &Path, max_files: usize) -> Vec<String> {
    let ignore: HashSet<&str> = IGNORE_DIRS.iter().copied().collect();
    let mut paths = Vec::new();
    let mut stack = vec![workspace_root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if paths.len() >= max_files {
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        children.sort();
        for p in children {
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            if p.is_dir() {
                if !ignore.contains(name) {
                    stack.push(p);
                }
            } else {
                let rel = p
                    .strip_prefix(workspace_root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .to_string();
                paths.push(rel);
                if paths.len() >= max_files {
                    break;
                }
            }
        }
    }
    paths
}

pub fn detect_verify_cmd(repo_root: &Path) -> String {
    if repo_root.join("pyproject.toml").is_file()
        || repo_root.join("setup.cfg").is_file()
        || repo_root.join("tox.ini").is_file()
    {
        return "pytest -q".to_string();
    }
    if repo_root.join("package.json").is_file() {
        if let Ok(text) = fs::read_to_string(repo_root.join("package.json")) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                if val
                    .get("scripts")
                    .and_then(|s| s.get("test"))
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false)
                {
                    return "npm test".to_string();
                }
            }
        }
    }
    if repo_root.join("Cargo.toml").is_file() {
        return "cargo test".to_string();
    }
    if repo_root.join("go.mod").is_file() {
        return "go test ./...".to_string();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sha256_known_vector() {
        assert_eq!(
            sha256_hex(b"hello world"),
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        );
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn test_resolve_within_workspace_blocks_traversal() {
        let tmp = std::env::temp_dir();
        let res = resolve_within_workspace(&tmp.to_string_lossy(), "../../../etc/passwd");
        assert!(res.is_err());
    }

    #[test]
    fn test_detect_language() {
        assert_eq!(detect_language(Path::new("src/App.tsx")), "typescript");
        assert_eq!(detect_language(Path::new("src/main.rs")), "rust");
        assert_eq!(detect_language(Path::new("Dockerfile")), "dockerfile");
    }

    #[test]
    fn test_compute_host_env_sanitization_strips_appimage_mounts() {
        let env = vec![
            ("APPIMAGE".to_string(), "/home/u/Webbee.AppImage".to_string()),
            ("APPDIR".to_string(), "/tmp/.mount_WebbeeXYZ".to_string()),
            (
                "LD_LIBRARY_PATH".to_string(),
                "/tmp/.mount_WebbeeXYZ/usr/lib:/usr/local/lib".to_string(),
            ),
            (
                "GTK_PATH".to_string(),
                "/tmp/.mount_WebbeeXYZ/usr/lib/gtk-3.0".to_string(),
            ),
            (
                "GIO_MODULE_DIR".to_string(),
                "/tmp/.mount_WebbeeXYZ/usr/lib/gio/modules".to_string(),
            ),
            (
                "XDG_DATA_DIRS".to_string(),
                "/tmp/.mount_WebbeeXYZ/usr/share:/usr/share".to_string(),
            ),
            ("HOME".to_string(), "/home/u".to_string()),
        ];
        let (to_set, to_remove) = compute_host_env_sanitization(&env);
        assert!(to_set.contains(&("LD_LIBRARY_PATH".to_string(), "/usr/local/lib".to_string())));
        assert!(to_set.contains(&("XDG_DATA_DIRS".to_string(), "/usr/share".to_string())));
        assert!(to_remove.contains(&"GTK_PATH".to_string()));
        assert!(to_remove.contains(&"GIO_MODULE_DIR".to_string()));
        assert!(!to_remove.contains(&"HOME".to_string()));
    }

    #[test]
    fn test_classify_linux_picker_output_distinguishes_cancel_vs_appimage_crash() {
        assert_eq!(
            classify_linux_picker_output("zenity", Some(0), "/home/u/repo\n", ""),
            LinuxPickerOutcome::Selected("/home/u/repo".to_string())
        );
        assert_eq!(
            classify_linux_picker_output("zenity", Some(1), "", ""),
            LinuxPickerOutcome::Cancelled
        );
        assert!(matches!(
            classify_linux_picker_output(
                "zenity",
                Some(127),
                "",
                "zenity: symbol lookup error: /tmp/.mount_Webbee/usr/lib/libgio-2.0.so.0: undefined symbol"
            ),
            LinuxPickerOutcome::Failed(_)
        ));
    }
}


/// One repository's share of what an agent changed: files not committed yet and commits made since the agent began.
#[derive(Debug, Serialize, Clone)]
pub struct RepoChanges {
    pub path: String,
    pub rel: String,
    pub branch: String,
    pub files: Vec<GitFileStatus>,
    pub commits: Vec<CommitRow>,
    /// the commits are the repository's latest, made before the agent began (it has none of its own yet)
    pub before_agent: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct CommitRow {
    pub hash: String,
    pub when: i64,
    pub subject: String,
}

fn porcelain_files(porcelain: &str) -> Vec<GitFileStatus> {
    let mut files = Vec::new();
    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let bytes = line.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let status = line[..2].trim().to_string();
        files.push(GitFileStatus {
            path: line[3..].trim().trim_matches('"').to_string(),
            code: status.clone(),
            status,
            staged: x != ' ' && x != '?',
            unstaged: y != ' ' && y != '?',
            untracked: x == '?' && y == '?',
        });
    }
    files
}

fn parse_commits(log: &str) -> Vec<CommitRow> {
    log.lines()
        .filter_map(|l| {
            let mut it = l.splitn(3, '\t');
            let hash = it.next()?.trim().to_string();
            let when = it.next()?.trim().parse().ok()?;
            let subject = it.next().unwrap_or("").trim().to_string();
            (!hash.is_empty()).then_some(CommitRow { hash, when, subject })
        })
        .collect()
}

/// What the agent changed in its folder (owner 12-14: "Changes" always showed nothing - it looked only at the
/// folder's own uncommitted diff, while agents work in the repositories and worktrees inside it and commit as
/// they go). Every checkout of the folder (the same map the agent's turn carries) that has uncommitted files or
/// commits since `since_secs`; quiet checkouts are left out.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_changes(root: String, since_secs: Option<i64>) -> Result<Vec<RepoChanges>, String> {
    let ws = fs::canonicalize(&root).map_err(|e| format!("Workspace error: {}", e))?;
    let mut out = Vec::new();
    for row in crate::agent::collect_checkouts(&ws.to_string_lossy()) {
        let rel = row["path"].as_str().unwrap_or(".").to_string();
        let abs = if Path::new(&rel).is_absolute() { PathBuf::from(&rel) } else if rel == "." { ws.clone() } else { ws.join(&rel) };
        let dir = abs.to_string_lossy().to_string();
        let run = |args: &[&str]| {
            hidden_command("git")
                .args(["-C", &dir, "-c", "core.quotepath=off"])
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_default()
        };
        let files = porcelain_files(&run(&["status", "--porcelain=v1"]));
        let mut commits = match since_secs {
            Some(s) if s > 0 => parse_commits(&run(&["log", &format!("--since=@{}", s), "--format=%h%x09%ct%x09%s", "-n", "30"])),
            _ => Vec::new(),
        };
        // the folder's own repository is always shown (owner 12-14: "imperal-mcp is a repository, yet empty"):
        // a clean tree with no new commits still names its branch and its latest commits, marked as before the agent
        let own = rel == "." || abs == ws;
        let mut before_agent = false;
        if files.is_empty() && commits.is_empty() {
            if !own {
                continue;
            }
            commits = parse_commits(&run(&["log", "--format=%h%x09%ct%x09%s", "-n", "10"]));
            before_agent = true;
        }
        out.push(RepoChanges {
            path: dir,
            rel,
            branch: row["branch"].as_str().map(str::to_string).unwrap_or_else(|| {
                row["head"].as_str().map(|h| format!("@{}", h)).unwrap_or_default()
            }),
            files,
            commits,
            before_agent,
        });
    }
    // the work in progress first: repositories with uncommitted files, then those with fresh commits
    out.sort_by(|a, b| (b.files.len() > 0).cmp(&(a.files.len() > 0)).then(b.commits.len().cmp(&a.commits.len())));
    Ok(out)
}

/// One commit as a diff: its message and patch.
#[tauri::command(rename_all = "snake_case")]
pub async fn git_show_commit(root: String, hash: String) -> Result<String, String> {
    if hash.is_empty() || hash.len() > 40 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("not a commit id".into());
    }
    let out = hidden_command("git")
        .args(["-C", &root, "-c", "core.quotepath=off", "show", "--format=commit %h%n%s%n", "--patch", &hash])
        .output()
        .map_err(|e| format!("git show failed: {}", e))?;
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(test)]
mod agent_changes_tests {
    use super::*;

    #[test]
    fn test_changes_read_from_porcelain_and_log() {
        let f = porcelain_files(" M src/a.rs\n?? new.txt\nA  b.ts\n");
        assert_eq!(f.len(), 3);
        assert_eq!(f[0].path, "src/a.rs");
        assert!(f[1].untracked);
        assert!(f[2].staged);
        let c = parse_commits("ab12cd3\t1765700000\tFix the thing\nbad line\n");
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].subject, "Fix the thing");
    }
}

