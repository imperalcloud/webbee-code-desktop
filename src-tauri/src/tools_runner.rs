//! One tool executor for the terminal and the desktop (owner 12-14: "every tool Webbee Code has in the terminal,
//! fully in the desktop - one executor, nothing hard-coded"). Every tool the cloud asks this computer for runs in
//! the terminal's own executor - `webbee tools-serve` - started in the agent's folder: the same tools and the same
//! answers (files, commands with their jobs and the background, code index and code graph, time machine, page
//! inspection, web search and reading, images). A tool added to the terminal is in the desktop at once.
//!
//! It installs and updates itself, with no person involved, into the app's own folder (never the terminal's install):
//! uv - the one on this computer, else a pinned release downloaded from astral-sh and checked against its sha256 -
//! then the newest releases of our three packages (webbee, imperal-mcp, imperal-sdk), each only from a wheel PyPI
//! attests (PEP 740) was published by its own repository's workflow. Every set of versions goes into its own folder
//! (`sets/<versions>`); a set becomes the current one only after it holds exactly the proven versions and its
//! `tools-serve` answers ready - a failed or half-made set never replaces a working one. PyPI is looked at on launch
//! and every 10 minutes; a running runner whose set is not the current one is retired at the agent's next step while
//! it has nothing in work and no command waited for, and the next step starts in the new set - a new webbee or a new
//! MCP reaches a marathon without restarting the app and without breaking a step (owner 12-21). A retired runner's
//! stdin is closed: it finishes what it runs and ends by itself. The access goes only inside the requests on stdin,
//! never in the environment. Settings and the MCP tab show the versions and have the one button that forces the
//! update; the agent's window shows the first install.
//!
//! Wire: JSON lines. The runner prints `{"ready": true, "version", "tools", "writes"}` first, then one
//! `{"id", "result"}` per request `{"id", "tool", "args", "token", "session_id"}`; `{"cancel": true}` stops running
//! commands; `{"id", "held": sid}` lists the commands waited for, `{"id", "background": sid}` sends them away.

use crate::os_access::WorkspaceScope;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

/// the uv release taken when this computer has none: pinned, and its download checked against the sha256 built in
/// here (taken once from astral-sh's release; a download that differs is refused, whatever the server says)
const UV_VERSION: &str = "0.12.23";
const UV_SHA256: &[(&str, &str)] = &[
    ("aarch64-apple-darwin", "50487ae565ccd96e499056b4674d438f4c53170202617b4c759defe0c6a1b544"),
    ("x86_64-apple-darwin", "960da44cb4b73685206ddd250b19e0a117fa41095710c1038f081f5cb613efb4"),
    ("x86_64-unknown-linux-gnu", "9167d72b3319674b6303c4cbe071854bba13ebdf3d76b1a7cbdc175471fb66d6"),
    ("aarch64-unknown-linux-gnu", "6524bd338177ed50d035d39354e12545e993bbeba2ecbddf0480c5b3a81d313f"),
    ("x86_64-pc-windows-msvc", "75d05de6762778c31ee183398de7dd15093fad0ed90b1f236d8205ea5ec00c90"),
];
/// One of our packages the agent's tools are made of, and who alone may have published it: a wheel is installed only
/// when PyPI's PEP 740 provenance names this repository and workflow (all three are published that way - checked on
/// PyPI 12-21 for webbee 0.7.58, imperal-mcp 0.9.36, imperal-sdk 6.19.0).
#[derive(Clone, Copy, Debug)]
struct Package {
    dist: &'static str,
    repository: &'static str,
    workflow: &'static str,
}

/// webbee first: it is the tool uv installs; the other two go in with it (`--with`), in place of what PyPI would pick
/// the agent's runner, and the app's own MCP server - each is also a package of the set below
const WEBBEE: &str = "webbee";
pub const OWN_MCP: &str = "imperal-mcp";
const PACKAGES: [Package; 3] = [
    Package { dist: WEBBEE, repository: "imperalcloud/webbee-code", workflow: "publish.yml" },
    Package { dist: OWN_MCP, repository: "imperalcloud/imperal-mcp", workflow: "release.yml" },
    Package { dist: "imperal-sdk", repository: "imperalcloud/imperal-sdk", workflow: "publish.yml" },
];

/// package name -> version, for exactly the PACKAGES
type Versions = BTreeMap<String, String>;

/// the runners started before the sets existed (the old one-folder install): replaced once a set is current
const LEGACY: &str = "legacy";

/// how often PyPI is looked at while the app runs
const CHECK_EVERY: Duration = Duration::from_secs(600);
/// short capped exponential backoff after a runner spawn failure (1s, 2s, 5s, 10s, 15s) -- never a 120s blackout
const RETRY_BACKOFF_SECS: &[u64] = &[1, 2, 5, 10, 15];
/// health-probe a silent runner with `ping` before reusing it after this many seconds of inactivity
const PING_IDLE_MS: u64 = 30_000;
const PING_TIMEOUT: Duration = Duration::from_secs(3);
/// default ceiling for a single RPC to `tools-serve` when the tool itself declares no timeout
const DEFAULT_ASK_TIMEOUT: Duration = Duration::from_secs(300);
/// keep the last N non-empty stderr lines of `tools-serve` for crash diagnostics
const STDERR_TAIL_LINES: usize = 32;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn retry_backoff(failures: u32) -> Duration {
    let idx = failures.saturating_sub(1) as usize;
    let secs = RETRY_BACKOFF_SECS
        .get(idx)
        .copied()
        .unwrap_or(*RETRY_BACKOFF_SECS.last().unwrap_or(&15));
    Duration::from_secs(secs)
}

/// Purely local filesystem/code/shell tools that must keep working even when cloud auth has a transient hiccup.
pub(crate) fn is_pure_local_tool(tool: &str) -> bool {
    matches!(
        tool,
        "read_file"
            | "write_file"
            | "edit_file"
            | "multi_edit"
            | "append_file"
            | "list_dir"
            | "glob"
            | "grep_code"
            | "bash"
            | "checkpoint"
            | "checkpoint_diff"
            | "checkpoint_rollback"
            | "outline"
            | "read_symbol"
            | "search_code"
            | "graph_slice"
            | "impact_of_change"
            | "repo_profile"
            | "orient"
            | "view_image"
            | "job_start"
            | "job_status"
            | "job_cancel"
            | "held"
            | "intel_sync_local"
    )
}

/// Compute a safe RPC deadline for a tool call from its declared `timeout` argument (+45s headroom).
pub(crate) fn tool_rpc_timeout(args: &Value) -> Duration {
    let requested_s = args
        .get("timeout")
        .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f.max(0.0) as u64)))
        .unwrap_or(0);
    if requested_s > 0 {
        Duration::from_secs((requested_s.saturating_add(45)).clamp(60, 3660))
    } else {
        DEFAULT_ASK_TIMEOUT
    }
}

pub struct Runner {
    /// None once the runner is retired: its stdin closed, it finishes what it runs and ends
    stdin: AsyncMutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    pub tools: Vec<String>,
    /// the tools that change files or run commands - the terminal's own list (they run one at a time)
    pub writes: Vec<String>,
    /// the only tools plan mode runs - the terminal's own allowlist (empty from an older runner: plan mode runs none)
    pub plan_safe: Vec<String>,
    /// true when this runner supports the `{"coding_context": true}` RPC (webbee >= 0.7.56)
    pub supports_coding_context: bool,
    /// true when this runner answers inline `{"ping": true}` health probes without entering worker pools
    pub supports_ping: bool,
    pub version: String,
    /// the set it was started from (`sets/<set>`, or LEGACY): another current set replaces it when it is idle
    set: String,
    /// the gateway it was started for: every request to it that is not a tool call gets its access from this one
    gateway: String,
    alive: AtomicBool,
    /// epoch ms of last ready/response line received from this runner
    last_activity: AtomicU64,
    /// ring buffer of recent stderr lines from `tools-serve` for failure diagnostics
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    _child: AsyncMutex<Child>,
}

impl Runner {
    pub fn changes(&self, tool: &str) -> bool {
        self.writes.iter().any(|t| t == tool)
    }
    /// a tool this runner said it runs (the cloud's index refresh included)
    pub fn knows(&self, tool: &str) -> bool {
        self.tools.iter().any(|t| t == tool) || tool == "intel_sync_local" || tool == "intel_sync_remote"
    }
    /// plan mode, fail-closed: only a tool on the runner's own read-only allowlist
    pub fn plan_allows(&self, tool: &str) -> bool {
        self.plan_safe.iter().any(|t| t == tool) && !self.changes(tool)
    }
    fn idle(&self) -> bool {
        self.pending.lock().map(|p| p.is_empty()).unwrap_or(false)
    }
    fn touch(&self) {
        self.last_activity.store(now_ms(), Ordering::SeqCst);
    }
    fn idle_ms(&self) -> u64 {
        now_ms().saturating_sub(self.last_activity.load(Ordering::SeqCst))
    }
    fn recent_stderr(&self) -> String {
        self.stderr_tail
            .lock()
            .map(|buf| buf.iter().cloned().collect::<Vec<_>>().join(" | "))
            .unwrap_or_default()
    }
    /// Close its stdin: `tools-serve` ends its read loop, waits for the tools it runs and exits by itself - nothing
    /// is cut. (Only dropping it from the list left the process running: the reader task holds it.)
    async fn retire(&self) {
        self.stdin.lock().await.take();
    }
    /// Force-kill an unresponsive/zombie runner so it releases handles and cannot hang future steps.
    async fn kill_now(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.stdin.lock().await.take();
        let mut child = self._child.lock().await;
        let _ = child.kill().await;
    }
}

struct FailedAttempt {
    at: Instant,
    count: u32,
    why: String,
}

struct State {
    runners: HashMap<String, Arc<Runner>>,
    failed: HashMap<String, FailedAttempt>,
    /// retired runners still finishing: their sets stay until they end
    retiring: Vec<Arc<Runner>>,
}

fn state() -> &'static AsyncMutex<State> {
    static S: OnceLock<AsyncMutex<State>> = OnceLock::new();
    S.get_or_init(|| AsyncMutex::new(State { runners: HashMap::new(), failed: HashMap::new(), retiring: Vec::new() }))
}

#[derive(Default, Clone)]
struct Install {
    updating: bool,
    last_error: String,
}

/// The set the next runner starts from: written last, only after the set was proven (`current.json`)
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Current {
    set: String,
    versions: Versions,
}

fn install_state() -> &'static Mutex<Install> {
    static I: OnceLock<Mutex<Install>> = OnceLock::new();
    I.get_or_init(|| Mutex::new(Install::default()))
}

/// one install or upgrade at a time
fn install_lock() -> &'static AsyncMutex<()> {
    static L: OnceLock<AsyncMutex<()>> = OnceLock::new();
    L.get_or_init(|| AsyncMutex::new(()))
}

fn next_id() -> String {
    static N: AtomicU64 = AtomicU64::new(1);
    format!("d{}", N.fetch_add(1, Ordering::SeqCst))
}

/// The app's own folder for the agent's tools: webbee, its Python, uv's cache - apart from the terminal's install
pub fn tools_home() -> PathBuf {
    // tests only: the live probe installs into a folder of its own, never the app's
    #[cfg(test)]
    if let Some(h) = std::env::var_os("WEBBEE_TOOLS_HOME_TEST") {
        return PathBuf::from(h);
    }
    dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Webbee Desktop")
        .join("agent-tools")
}

fn exe_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{}.exe", name)
    } else {
        name.to_string()
    }
}

// ---- the folder's layout: agent-tools/{sets/<set>/{tools,bin}, current.json, python, cache, uv, downloads};
// ---- before the sets: agent-tools/{tools,bin} (LEGACY), used until the first set is current, then removed

/// A version from PyPI is used in a folder name: only the characters a release number has, nothing that walks paths
fn safe_version(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 40
        && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'+' || b == b'-' || b == b'_')
        && !v.starts_with('.')
}

/// The set's name: every package with its version, in PACKAGES order ("webbee-0.7.59_imperal-mcp-0.9.36_..."); None
/// unless all of them are there with a sound version
fn set_name(v: &Versions) -> Option<String> {
    let mut parts = Vec::new();
    for p in PACKAGES {
        let ver = v.get(p.dist)?;
        if !safe_version(ver) {
            return None;
        }
        parts.push(format!("{}-{}", p.dist, ver));
    }
    (v.len() == PACKAGES.len()).then(|| parts.join("_"))
}

fn set_dir(home: &Path, set: &str) -> PathBuf {
    if set == LEGACY {
        home.to_path_buf()
    } else {
        home.join("sets").join(set)
    }
}

/// webbee's launcher in a set (uv's tool bin)
fn set_webbee(home: &Path, set: &str) -> PathBuf {
    set_dir(home, set).join("bin").join(exe_name(WEBBEE))
}

/// A program of the set's own Python environment (imperal-mcp is there, not in the tool bin)
fn set_program(home: &Path, set: &str, name: &str) -> PathBuf {
    let env = set_dir(home, set).join("tools").join(WEBBEE);
    if cfg!(windows) {
        env.join("Scripts").join(exe_name(name))
    } else {
        env.join("bin").join(name)
    }
}

fn read_current(home: &Path) -> Option<Current> {
    let raw = std::fs::read(home.join("current.json")).ok()?;
    let c: Current = serde_json::from_slice(&raw).ok()?;
    // a record that does not match its own versions, or whose set is gone, is no current set
    (set_name(&c.versions).as_deref() == Some(c.set.as_str()) && set_webbee(home, &c.set).is_file()).then_some(c)
}

/// Written whole and renamed into place: a crash leaves the old record or the new one, never half of one
fn write_current(home: &Path, c: &Current) -> Result<(), String> {
    let tmp = home.join("current.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(c).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, home.join("current.json")).map_err(|e| e.to_string())
}

/// The set the next runner starts from: the current one, else the install from before the sets, else none
fn active_set(home: &Path) -> Option<String> {
    if let Some(c) = read_current(home) {
        return Some(c.set);
    }
    set_webbee(home, LEGACY).is_file().then(|| LEGACY.to_string())
}

/// webbee as this app installed it (only there - never the terminal's)
fn webbee_bin() -> Option<(String, PathBuf)> {
    let home = tools_home();
    let set = active_set(&home)?;
    let bin = set_webbee(&home, &set);
    Some((set, bin))
}

/// imperal-mcp as this app installed it, the same one the agent's runner loads (the MCP tab checks this one)
pub fn own_mcp_program() -> Option<PathBuf> {
    let home = tools_home();
    let p = set_program(&home, &active_set(&home)?, OWN_MCP);
    p.is_file().then_some(p)
}

/// The one rule for "this MCP server is the app's own imperal-mcp": its command is the bare program name (a path
/// someone typed is theirs). The MCP tab learns it from `get_mcp_servers` (`own`), the test resolves it here.
pub fn is_own_mcp_command(cmd: &str) -> bool {
    let t = cmd.trim();
    t == OWN_MCP || t.strip_suffix(".exe") == Some(OWN_MCP)
}

/// The versions of our packages a Python environment really holds, read from its `*.dist-info` folders (what uv
/// installed - not what was asked for)
fn dist_versions(env: &Path) -> Versions {
    fn walk(dir: &Path, depth: u32, out: &mut Versions) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".dist-info") {
                if let Some((dist, ver)) = stem.rsplit_once('-') {
                    let dist = dist.to_ascii_lowercase().replace('_', "-");
                    if PACKAGES.iter().any(|p| p.dist == dist) {
                        out.insert(dist, ver.to_string());
                    }
                }
            } else if depth > 0 && p.is_dir() && !p.is_symlink() {
                // inside site-packages only its own entries count: the packages' folders are not walked
                walk(&p, if name.eq_ignore_ascii_case("site-packages") { 0 } else { depth - 1 }, out);
            }
        }
    }
    let mut out = Versions::new();
    walk(env, 6, &mut out);
    out
}

/// what the active set holds (shown in Settings and the MCP tab)
fn installed_versions() -> Versions {
    let home = tools_home();
    match active_set(&home) {
        Some(set) => dist_versions(&set_dir(&home, &set).join("tools")),
        None => Versions::new(),
    }
}

fn uv_env(cmd: &mut Command, home: &Path, set: &str) {
    let dir = set_dir(home, set);
    cmd.env("UV_TOOL_DIR", dir.join("tools"))
        .env("UV_TOOL_BIN_DIR", dir.join("bin"))
        .env("UV_PYTHON_INSTALL_DIR", home.join("python"))
        .env("UV_CACHE_DIR", home.join("cache"))
        .env("UV_NO_MODIFY_PATH", "1");
}

/// A program on PATH or where people's tools usually are (an app started from the Dock has a short PATH)
pub fn find_program(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) { format!("{}.exe", name) } else { name.to_string() };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".cargo").join("bin"));
    }
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        dirs.push(PathBuf::from(d));
    }
    dirs.into_iter().map(|d| d.join(&file)).find(|p| p.is_file())
}

/// No console window flashing up on Windows for a helper (owner 12-18, Windows 11: a terminal blinked at start -
/// `webbee --version` runs on launch and every 10 minutes, and the runner itself is a console program).
fn no_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

async fn run_quiet(mut cmd: Command, limit: Duration, what: &str) -> Result<String, String> {
    no_console(&mut cmd);
    let out = tokio::time::timeout(limit, cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).output())
        .await
        .map_err(|_| format!("{} took too long", what))?
        .map_err(|e| format!("{} did not start: {}", what, e))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(format!("{} failed: {}", what, err.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("").trim()))
    }
}

fn uv_target() -> Option<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(("aarch64-apple-darwin", "tar.gz")),
        ("macos", "x86_64") => Some(("x86_64-apple-darwin", "tar.gz")),
        ("linux", "x86_64") => Some(("x86_64-unknown-linux-gnu", "tar.gz")),
        ("linux", "aarch64") => Some(("aarch64-unknown-linux-gnu", "tar.gz")),
        ("windows", "x86_64") => Some(("x86_64-pc-windows-msvc", "zip")),
        _ => None,
    }
}

fn find_file(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            if let Some(f) = find_file(&p, name) {
                return Some(f);
            }
        } else if p.file_name().map(|n| n == name).unwrap_or(false) {
            return Some(p);
        }
    }
    None
}

/// uv: the one this computer has, else the pinned release - downloaded, its sha256 checked, unpacked into the app's
/// folder (no installer script runs)
async fn uv_program() -> Result<PathBuf, String> {
    if let Some(p) = find_program("uv") {
        return Ok(p);
    }
    let dir = tools_home().join("uv");
    let own = dir.join(exe_name("uv"));
    if own.is_file() {
        return Ok(own);
    }
    let (target, ext) = uv_target().ok_or("no uv release for this computer")?;
    let asset = format!("uv-{}.{}", target, ext);
    let base = format!("https://github.com/astral-sh/uv/releases/download/{}/{}", UV_VERSION, asset);
    let want = UV_SHA256.iter().find(|(t, _)| *t == target).map(|(_, h)| h.to_string()).ok_or("no pinned uv for this computer")?;
    let client = crate::gateway::http_client_with_timeout(300)?;
    let bytes = client.get(&base).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    let got = crate::gateway::sha256_hex(&bytes);
    if want.len() != 64 || got != want {
        return Err(format!("the uv download did not match its sha256 ({} vs {})", got, want));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let archive = dir.join(&asset);
    std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
    let unpack = dir.join("unpack");
    let _ = std::fs::remove_dir_all(&unpack);
    std::fs::create_dir_all(&unpack).map_err(|e| e.to_string())?;
    let mut tar = Command::new("tar");
    tar.arg(if ext == "zip" { "-xf" } else { "-xzf" }).arg(&archive).arg("-C").arg(&unpack);
    run_quiet(tar, Duration::from_secs(120), "unpacking uv").await?;
    let found = find_file(&unpack, &exe_name("uv")).ok_or("uv was not in its archive")?;
    std::fs::copy(&found, &own).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&own, std::fs::Permissions::from_mode(0o755));
    }
    let _ = std::fs::remove_dir_all(&unpack);
    let _ = std::fs::remove_file(&archive);
    Ok(own)
}

/// the newest release of `p` on PyPI ("" when it cannot be read - offline)
async fn newest_version(client: &reqwest::Client, p: &Package) -> String {
    let Ok(resp) = client.get(format!("https://pypi.org/pypi/{}/json", p.dist)).send().await else { return String::new() };
    let Ok(v) = resp.json::<Value>().await else { return String::new() };
    v.pointer("/info/version").and_then(|x| x.as_str()).unwrap_or("").to_string()
}

/// The newest release of every package; a package PyPI did not answer for is missing (then no set is named)
async fn newest_versions() -> Versions {
    let Ok(client) = crate::gateway::http_client_with_timeout(30) else { return Versions::new() };
    let (a, b, c) = tokio::join!(
        newest_version(&client, &PACKAGES[0]),
        newest_version(&client, &PACKAGES[1]),
        newest_version(&client, &PACKAGES[2])
    );
    PACKAGES
        .iter()
        .zip([a, b, c])
        .filter(|(_, v)| !v.is_empty())
        .map(|(p, v)| (p.dist.to_string(), v))
        .collect()
}

/// A wheel's file name from PyPI is used as a file name here: one plain name, no folder in it
fn safe_wheel_name(f: &str) -> bool {
    f.ends_with(".whl")
        && f.len() <= 200
        && f.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-' || b == b'+')
        && !f.starts_with('.')
}

/// The wheel of `p` at `version`, downloaded and proven: PyPI's PEP 740 provenance names the package's own repository
/// and workflow, and the file's sha256 is the one the attestation signed and the one PyPI lists. Anything else is
/// refused - nothing unproven is installed.
async fn attested_wheel(home: &Path, p: &Package, version: &str) -> Result<PathBuf, String> {
    let client = crate::gateway::http_client_with_timeout(300)?;
    let meta: Value = client.get(format!("https://pypi.org/pypi/{}/{}/json", p.dist, version)).send().await
        .map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let wheel = meta["urls"].as_array().and_then(|a| a.iter().find(|u| u["packagetype"] == "bdist_wheel"))
        .ok_or_else(|| format!("no wheel of {} {} on PyPI", p.dist, version))?;
    let file = wheel["filename"].as_str().unwrap_or("").to_string();
    let url = wheel["url"].as_str().unwrap_or("").to_string();
    let listed = wheel["digests"]["sha256"].as_str().unwrap_or("").to_lowercase();
    if !safe_wheel_name(&file) || !url.starts_with("https://") || listed.len() != 64 {
        return Err(format!("PyPI's record of {} {} is incomplete", p.dist, version));
    }
    let prov: Value = client
        .get(format!("https://pypi.org/integrity/{}/{}/{}/provenance", p.dist, version, file))
        .header("Accept", "application/vnd.pypi.integrity.v1+json")
        .send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|_| format!("{} {} has no publication proof on PyPI - not installed", p.dist, version))?;
    if !provenance_names_us(p, &prov, &listed, &file, |s| crate::gateway::b64_decode(s).ok()) {
        return Err(format!("{} {} is not proven to come from {} ({}) - not installed", p.dist, version, p.repository, p.workflow));
    }
    let bytes = client.get(&url).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    if crate::gateway::sha256_hex(&bytes) != listed {
        return Err(format!("the {} download did not match its proven sha256 - not installed", p.dist));
    }
    let dir = home.join("downloads");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&file);
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A provenance (PyPI integrity API) proves the file when one of its bundles was published by the package's own
/// repository's workflow and one of its attestations' signed statements names this file with this sha256.
fn provenance_names_us(p: &Package, prov: &Value, sha256: &str, file: &str, decode: impl Fn(&str) -> Option<Vec<u8>>) -> bool {
    let Some(bundles) = prov["attestation_bundles"].as_array() else { return false };
    bundles.iter().any(|b| {
        let publ = &b["publisher"];
        let ours = publ["kind"].as_str() == Some("GitHub")
            && publ["repository"].as_str().map(|r| r.eq_ignore_ascii_case(p.repository)).unwrap_or(false)
            && publ["workflow"].as_str() == Some(p.workflow);
        ours && b["attestations"].as_array().map(|atts| {
            atts.iter().any(|a| {
                a["envelope"]["statement"].as_str().and_then(&decode)
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                    .and_then(|st| st["subject"].as_array().cloned())
                    .map(|subj| subj.iter().any(|s| {
                        s["name"].as_str() == Some(file) && s["digest"]["sha256"].as_str().map(|d| d.eq_ignore_ascii_case(sha256)).unwrap_or(false)
                    }))
                    .unwrap_or(false)
            })
        }).unwrap_or(false)
    })
}

/// uv's arguments for a set: webbee is the tool, the other two go in with it - the proven files, not PyPI's pick
fn install_args(wheels: &[PathBuf]) -> Vec<std::ffi::OsString> {
    let mut a: Vec<std::ffi::OsString> = ["tool", "install", "--force", "--python", "3.12"].iter().map(|s| s.into()).collect();
    if let Some((tool, with)) = wheels.split_first() {
        a.push(tool.clone().into_os_string());
        for w in with {
            a.push("--with".into());
            a.push(w.clone().into_os_string());
        }
    }
    a
}

/// Build the set of `want` in its own folder and prove it: it holds exactly the proven versions, and its
/// `tools-serve` answers ready with that webbee. A set that fails is removed; the current one is never touched.
async fn build_set(home: &Path, want: &Versions) -> Result<Current, String> {
    let set = set_name(want).ok_or("PyPI gave no sound version for every package")?;
    let dir = set_dir(home, &set);
    let result = async {
        let mut wheels = Vec::new();
        for p in PACKAGES {
            wheels.push(attested_wheel(home, &p, &want[p.dist]).await?);
        }
        let uv = uv_program().await?;
        // what an earlier try left half made goes first (never the current set: the caller checked it differs)
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut c = Command::new(uv);
        c.args(install_args(&wheels));
        uv_env(&mut c, home, &set);
        run_quiet(c, Duration::from_secs(900), "installing the agent's tools").await?;
        let got = dist_versions(&dir.join("tools"));
        if &got != want {
            return Err(format!("the installed tools are {:?}, not the proven {:?}", got, want));
        }
        let probe = dir.join("probe");
        std::fs::create_dir_all(&probe).map_err(|e| e.to_string())?;
        let r = spawn_from(
            &set_webbee(home, &set),
            &set,
            &probe.to_string_lossy(),
            "",
            WorkspaceScope::Folder,
        )
        .await?;
        r.retire().await;
        let _ = std::fs::remove_dir_all(&probe);
        if r.version != want[WEBBEE] {
            return Err(format!("the new tools started as webbee {}, not {}", r.version, want[WEBBEE]));
        }
        Ok(Current { set: set.clone(), versions: want.clone() })
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    for f in std::fs::read_dir(home.join("downloads")).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(f.path());
    }
    result
}

/// Bring the agent's tools to the newest proven set (uv first when missing). Nothing changes when PyPI cannot be
/// read or the current set is the newest; a new set becomes current only once proven. Running runners of another
/// set are retired between turns (`for_step`). Never called under the runners' lock.
pub async fn update_tools() -> Result<Versions, String> {
    let _one = install_lock().lock().await;
    let home = tools_home();
    if let Ok(mut st) = install_state().lock() {
        st.updating = true;
    }
    announce();
    let result = async {
        let want = newest_versions().await;
        if set_name(&want).is_none() {
            return Err("PyPI cannot be reached - the agent's tools stay as they are".to_string());
        }
        if let Some(c) = read_current(&home) {
            if c.versions == want {
                return Ok(c);
            }
        }
        let c = build_set(&home, &want).await?;
        write_current(&home, &c)?;
        Ok(c)
    }
    .await;
    if let Ok(mut st) = install_state().lock() {
        st.updating = false;
        match &result {
            Ok(_) => st.last_error.clear(),
            Err(e) => st.last_error = e.clone(),
        }
    }
    if let Ok(c) = &result {
        let mut st = state().lock().await;
        st.failed.clear();
        prune(&home, &c.set, &mut st);
    }
    announce();
    result.map(|c| c.versions)
}

/// Remove every set no runner uses and that is not current, and the install from before the sets once nothing runs
/// from it (best effort: a folder still open - Windows - goes next time)
fn prune(home: &Path, current: &str, st: &mut State) {
    st.retiring.retain(|r| r.alive.load(Ordering::SeqCst));
    let in_use: HashSet<String> = st
        .runners
        .values()
        .chain(st.retiring.iter())
        .filter(|r| r.alive.load(Ordering::SeqCst))
        .map(|r| r.set.clone())
        .collect();
    for e in std::fs::read_dir(home.join("sets")).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name != current && !in_use.contains(&name) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    if current != LEGACY && !in_use.contains(LEGACY) {
        let _ = std::fs::remove_dir_all(home.join("tools"));
        let _ = std::fs::remove_dir_all(home.join("bin"));
    }
}

fn app_handle() -> &'static Mutex<Option<tauri::AppHandle>> {
    static A: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(None))
}

/// the install's state to the windows (the agent's window shows the first install and a failure with Retry)
fn announce() {
    use tauri::Emitter;
    let app = app_handle().lock().ok().and_then(|a| a.clone());
    if let Some(app) = app {
        let _ = app.emit("agent-tools-state", status_json());
    }
}

/// On launch and every 10 minutes after: when PyPI has another version of any of our packages than the current set
/// (or there is no set yet - a first install, or the install from before the sets), the newest proven set is built
/// in the background and taken in at the agent's next step (owner 12-14, 12-21: a new webbee or MCP reaches a
/// marathon without restarting the app)
pub fn start_background_update(app: tauri::AppHandle) {
    if let Ok(mut a) = app_handle().lock() {
        *a = Some(app);
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let newest = newest_versions().await;
            let have = read_current(&tools_home()).map(|c| c.versions);
            if needs_update(have.as_ref(), &newest) {
                let _ = update_tools().await;
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

/// A new set is built when there is none yet, or PyPI named every package and the set differs from the current one
/// (PyPI unreachable or partly answering changes nothing that runs)
fn needs_update(have: Option<&Versions>, newest: &Versions) -> bool {
    match have {
        None => true,
        Some(h) => set_name(newest).is_some() && h != newest,
    }
}

fn names(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// Stable map key isolating whole-computer (`computer`) runners from strict folder-scoped (`folder`) runners
/// even if both happen to start in the same directory (for example, if a user explicitly pins `~` as a folder).
pub(crate) fn runner_key(scope: WorkspaceScope, root: &str) -> String {
    format!("{}::{}", scope.as_str(), root)
}

/// One runner from `bin` (a set's webbee) in `root`; `gateway_url` empty for the probe of a new set
async fn spawn_from(
    bin: &Path,
    set: &str,
    root: &str,
    gateway_url: &str,
    scope: WorkspaceScope,
) -> Result<Arc<Runner>, String> {
    let mut serve = Command::new(bin);
    no_console(&mut serve);
    #[cfg(target_os = "linux")]
    {
        // When running inside a Linux AppImage, sanitize AppRun's mount-point env vars so child
        // shells / host binaries invoked by `tools-serve` never hit GTK/GLib/Python ABI mismatches.
        let current_env: Vec<(String, String)> = std::env::vars().collect();
        let (to_set, to_remove) = crate::workspace::compute_host_env_sanitization(&current_env);
        for key in to_remove {
            serve.env_remove(key);
        }
        for (key, val) in to_set {
            serve.env(key, val);
        }
    }
    serve
        .args(["tools-serve", "--root", root])
        .env("WEBBEE_NO_AUTOUPDATE", "1")
        .env("WEBBEE_WORKSPACE_SCOPE", scope.as_str())
        // Force UTF-8 pipes on Windows/Linux so non-ASCII paths/args never crash tools-serve with UnicodeDecodeError
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8");
    if scope == WorkspaceScope::Computer {
        // Never recursively index the user's entire home directory on boot: avoids slow walks on
        // Windows/Linux and prevents macOS TCC permission popup cascades across protected folders.
        serve.env("IMPERAL_INTEL", "false");
    }
    if !gateway_url.trim().is_empty() {
        serve.env("IMPERAL_API_URL", gateway_url.trim_end_matches('/'));
    }
    let mut child = serve
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("webbee did not start: {}", e))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take();
    let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LINES)));
    if let Some(err_pipe) = stderr {
        let tail_ref = Arc::clone(&stderr_tail);
        tokio::spawn(async move {
            let mut err_lines = BufReader::new(err_pipe).lines();
            while let Ok(Some(line)) = err_lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(mut buf) = tail_ref.lock() {
                    if buf.len() >= STDERR_TAIL_LINES {
                        buf.pop_front();
                    }
                    buf.push_back(trimmed.chars().take(240).collect());
                }
            }
        });
    }
    let mut lines = BufReader::new(stdout).lines();
    // the first line says it is ready and which tools it runs; an older webbee has no tools-serve and just ends
    let ready = {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        let mut parsed: Option<Value> = None;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match tokio::time::timeout(remaining, lines.next_line()).await {
                Err(_) => {
                    let diag = stderr_tail
                        .lock()
                        .map(|b| b.iter().cloned().collect::<Vec<_>>().join(" | "))
                        .unwrap_or_default();
                    return Err(if diag.is_empty() {
                        "webbee tools-serve gave no ready line in 90 s".to_string()
                    } else {
                        format!("webbee tools-serve gave no ready line in 90 s (stderr: {})", diag)
                    });
                }
                Ok(Err(e)) => return Err(e.to_string()),
                Ok(Ok(None)) => {
                    let diag = stderr_tail
                        .lock()
                        .map(|b| b.iter().cloned().collect::<Vec<_>>().join(" | "))
                        .unwrap_or_default();
                    return Err(if diag.is_empty() {
                        "this webbee has no tools-serve (an older version)".to_string()
                    } else {
                        format!("webbee tools-serve exited before ready (stderr: {})", diag)
                    });
                }
                Ok(Ok(Some(line))) => {
                    // Skip any accidental non-JSON noise lines emitted by older runners before the ready JSON frame
                    if let Ok(v) = serde_json::from_str::<Value>(&line) {
                        if v.is_object() && v.get("ready").is_some() {
                            parsed = Some(v);
                            break;
                        }
                    }
                }
            }
        }
        parsed.ok_or_else(|| "webbee tools-serve spoke no ready JSON".to_string())?
    };
    if ready.get("ready").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!(
            "webbee tools-serve did not start: {}",
            ready.get("error").and_then(|v| v.as_str()).unwrap_or("unknown reason")
        ));
    }
    let version = ready.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let runner = Arc::new(Runner {
        stdin: AsyncMutex::new(Some(stdin)),
        pending: Mutex::new(HashMap::new()),
        tools: names(&ready, "tools"),
        writes: names(&ready, "writes"),
        plan_safe: names(&ready, "plan_safe"),
        supports_coding_context: ready.get("coding_context").and_then(|v| v.as_bool()).unwrap_or(false),
        supports_ping: ready.get("ping").and_then(|v| v.as_bool()).unwrap_or(false),
        version,
        set: set.to_string(),
        gateway: gateway_url.trim_end_matches('/').to_string(),
        alive: AtomicBool::new(true),
        last_activity: AtomicU64::new(now_ms()),
        stderr_tail,
        _child: AsyncMutex::new(child),
    });
    let r = Arc::clone(&runner);
    let root_key = runner_key(scope, root);
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            r.touch();
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let Some(id) = v.get("id").and_then(|x| x.as_str()) else { continue };
            let tx = r.pending.lock().ok().and_then(|mut p| p.remove(id));
            if let Some(tx) = tx {
                let _ = tx.send(v.get("result").cloned().unwrap_or(Value::Null));
            }
        }
        // the runner ended: every waiting tool gets an answer, never a hang; the next tool starts a new runner
        r.alive.store(false, Ordering::SeqCst);
        let diag = r.recent_stderr();
        let msg = if diag.is_empty() {
            "the tool runner stopped; the step was not finished".to_string()
        } else {
            format!("the tool runner stopped ({}); the step was not finished", diag)
        };
        let waiting: Vec<_> = r.pending.lock().map(|mut p| p.drain().collect()).unwrap_or_default();
        for (_, tx) in waiting {
            let _ = tx.send(json!({ "ok": false, "error": "runner_stopped", "content": msg }));
        }
        let mut st = state().lock().await;
        if st.runners.get(&root_key).map(|x| Arc::ptr_eq(x, &r)).unwrap_or(false) {
            st.runners.remove(&root_key);
        }
    });
    Ok(runner)
}

/// A runner of the active set in `root` for the given `scope`
async fn spawn(root: &str, gateway_url: &str, scope: WorkspaceScope) -> Result<Arc<Runner>, String> {
    let (set, bin) = webbee_bin().ok_or_else(|| "the agent's tools are not installed yet".to_string())?;
    spawn_from(&bin, &set, root, gateway_url, scope).await
}

/// The commands the runner waits for now; a runner that cannot be asked (no access now, no answer in time) counts as
/// busy - it is not replaced
async fn has_held(r: &Runner) -> bool {
    let Ok(access) = local_access(&r.gateway, "held").await else { return true };
    match tokio::time::timeout(Duration::from_secs(5), ask(r, json!({ "held": "", "token": access }))).await {
        Ok(v) => v.as_array().map(|a| !a.is_empty()).unwrap_or(true),
        Err(_) => true,
    }
}

/// A live runner is replaced only when a current set exists, it is not that set, it has no tool in work and no turn of
/// any conversation runs in its folder: the executor keeps, for the turn, what the agent saw of each file (the stale
/// edit warning, the files a rollback may restore) - so a new set is taken in between turns, never inside one. The
/// commands it waits for are asked after this.
fn replaceable(alive: bool, current: Option<&str>, runner_set: &str, idle: bool, turn_running: bool) -> bool {
    alive && idle && !turn_running && current.map(|c| c != runner_set).unwrap_or(false)
}

/// The turns running now in each folder (every conversation in the folder shares its runner)
fn turns_running() -> &'static Mutex<HashMap<String, usize>> {
    static T: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

fn turn_running_in_key(key: &str) -> bool {
    turns_running().lock().map(|t| t.get(key).copied().unwrap_or(0) > 0).unwrap_or(true)
}

#[cfg(test)]
fn turn_running_in(root: &str) -> bool {
    turn_running_in_key(&runner_key(WorkspaceScope::Folder, root))
}

/// A turn running in a folder, for as long as it is held (the agent's turn holds it from start to end)
pub struct TurnHold(String);

impl Drop for TurnHold {
    fn drop(&mut self) {
        if let Ok(mut t) = turns_running().lock() {
            if let Some(n) = t.get_mut(&self.0) {
                *n = n.saturating_sub(1);
                if *n == 0 {
                    t.remove(&self.0);
                }
            }
        }
    }
}

/// The agent's turn starts running in `(scope, root)`; its runner is not replaced until every such hold is gone
pub fn turn_runs_scoped(scope: WorkspaceScope, root: &str) -> TurnHold {
    let key = runner_key(scope, root);
    if let Ok(mut t) = turns_running().lock() {
        *t.entry(key.clone()).or_insert(0) += 1;
    }
    TurnHold(key)
}

/// The agent's turn starts running in `root` (folder-scoped default)
pub fn turn_runs(root: &str) -> TurnHold {
    turn_runs_scoped(WorkspaceScope::Folder, root)
}

/// one runner decision at a time (two tools of one step must not start two runners in one folder)
fn step_lock() -> &'static AsyncMutex<()> {
    static L: OnceLock<AsyncMutex<()>> = OnceLock::new();
    L.get_or_init(|| AsyncMutex::new(()))
}

/// Fast inline health probe: detects a frozen/zombie `tools-serve` process in 3s without touching worker pools.
async fn ping_alive(r: &Runner) -> bool {
    if !r.alive.load(Ordering::SeqCst) {
        return false;
    }
    if !r.supports_ping {
        return true;
    }
    let res = ask_with_timeout(r, json!({ "ping": true }), PING_TIMEOUT).await;
    res.get("ok").and_then(|v| v.as_bool()) == Some(true)
}

/// Remove a broken/dead runner from the map and force-kill it so the next `for_step` respawns immediately.
async fn invalidate_runner(key: &str, r: &Arc<Runner>) {
    r.kill_now().await;
    let mut st = state().lock().await;
    if st.runners.get(key).map(|x| Arc::ptr_eq(x, r)).unwrap_or(false) {
        st.runners.remove(key);
    }
    st.failed.remove(key);
}

/// The scoped runner for the next step: isolates `WorkspaceScope::Computer` from `WorkspaceScope::Folder`,
/// retires outdated sets cleanly between turns, and health-probes silent runners.
pub async fn for_step_scoped(root: &str, gateway_url: &str, scope: WorkspaceScope) -> Option<Arc<Runner>> {
    if root.trim().is_empty() {
        return None;
    }
    let key = runner_key(scope, root);
    let _one = step_lock().lock().await;
    let home = tools_home();
    let existing = state().lock().await.runners.get(&key).cloned();
    if let Some(r) = existing {
        let mut alive = r.alive.load(Ordering::SeqCst);
        if alive && r.idle_ms() >= PING_IDLE_MS && !ping_alive(&r).await {
            r.kill_now().await;
            alive = false;
        }
        let replace = replaceable(alive, active_set(&home).as_deref(), &r.set, r.idle(), turn_running_in_key(&key))
            && !has_held(&r).await;
        if alive && !replace {
            return Some(r);
        }
        if alive {
            r.retire().await;
        }
        let mut st = state().lock().await;
        if st.runners.get(&key).map(|x| Arc::ptr_eq(x, &r)).unwrap_or(false) {
            st.runners.remove(&key);
        }
        if alive {
            st.retiring.push(r);
        }
    }
    {
        let st = state().lock().await;
        if let Some(fail) = st.failed.get(&key) {
            let wait = retry_backoff(fail.count);
            if fail.at.elapsed() < wait {
                return None;
            }
        }
    }
    let started = match spawn(root, gateway_url, scope).await {
        Ok(r) => Ok(r),
        Err(first) => {
            // If the binary is already installed on disk, retry spawning once quickly (handles Windows AV/Defender locks)
            if webbee_bin().is_some() {
                tokio::time::sleep(Duration::from_millis(400)).await;
                match spawn(root, gateway_url, scope).await {
                    Ok(r) => Ok(r),
                    Err(second) => match update_tools().await {
                        Ok(_) => spawn(root, gateway_url, scope).await,
                        Err(e) => Err(format!("{}; retry: {}; {}", first, second, e)),
                    },
                }
            } else {
                match update_tools().await {
                    Ok(_) => spawn(root, gateway_url, scope).await,
                    Err(e) => Err(format!("{}; {}", first, e)),
                }
            }
        }
    };
    let mut st = state().lock().await;
    match started {
        Ok(r) => {
            st.failed.remove(&key);
            st.runners.insert(key, Arc::clone(&r));
            if let Some(cur) = active_set(&home) {
                prune(&home, &cur, &mut st);
            }
            Some(r)
        }
        Err(why) => {
            let next_count = st.failed.get(&key).map(|f| f.count.saturating_add(1)).unwrap_or(1);
            st.failed.insert(
                key,
                FailedAttempt {
                    at: Instant::now(),
                    count: next_count,
                    why,
                },
            );
            None
        }
    }
}

/// Folder-scoped runner lookup (backwards-compatible wrapper around `for_step_scoped`).
pub async fn for_step(root: &str, gateway_url: &str) -> Option<Arc<Runner>> {
    for_step_scoped(root, gateway_url, WorkspaceScope::Folder).await
}

/// Why `(scope, root)` has no runner ("" when none was tried or it runs)
pub async fn why_not_scoped(root: &str, scope: WorkspaceScope) -> String {
    let key = runner_key(scope, root);
    state().lock().await.failed.get(&key).map(|f| f.why.clone()).unwrap_or_default()
}

/// Why the folder has no runner ("" when none was tried or it runs)
pub async fn why_not(root: &str) -> String {
    why_not_scoped(root, WorkspaceScope::Folder).await
}

/// Request the canonical lightweight `coding_context` (including `client_now`, `client_tz_label`,
/// `tree`, `git`, `checkouts`, `verify_cmd`, and live `repo_profile`) from `webbee tools-serve`.
/// Returns `None` immediately for older runners that did not advertise `"coding_context": true`.
pub async fn coding_context(runner: &Runner) -> Option<Value> {
    if !runner.supports_coding_context || !runner.alive.load(Ordering::SeqCst) {
        return None;
    }
    let res = tokio::time::timeout(
        Duration::from_secs(15),
        ask(runner, json!({ "coding_context": true })),
    )
    .await
    .ok()?;
    if res.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    res.get("coding_context")
        .filter(|v| v.is_object())
        .cloned()
}

async fn ask_with_timeout(runner: &Runner, mut line: Value, timeout: Duration) -> Value {
    let id = next_id();
    let (tx, rx) = oneshot::channel();
    if let Ok(mut p) = runner.pending.lock() {
        p.insert(id.clone(), tx);
    }
    line["id"] = Value::String(id.clone());
    let text = line.to_string() + "\n";
    {
        let mut guard = runner.stdin.lock().await;
        let sent = match guard.as_mut() {
            Some(w) => w.write_all(text.as_bytes()).await.is_ok() && w.flush().await.is_ok(),
            None => false,
        };
        if !sent {
            if let Ok(mut p) = runner.pending.lock() {
                p.remove(&id);
            }
            runner.alive.store(false, Ordering::SeqCst);
            return json!({
                "ok": false,
                "error": "runner_unreachable",
                "content": "the tool runner is not reachable"
            });
        }
    }
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(val)) => {
            runner.touch();
            val
        }
        Ok(Err(_)) => {
            runner.alive.store(false, Ordering::SeqCst);
            json!({
                "ok": false,
                "error": "runner_stopped",
                "content": "the tool runner stopped; the step was not finished"
            })
        }
        Err(_) => {
            if let Ok(mut p) = runner.pending.lock() {
                p.remove(&id);
            }
            json!({
                "ok": false,
                "error": "runner_timeout",
                "content": format!("local tool runner did not answer within {}s", timeout.as_secs())
            })
        }
    }
}

async fn ask(runner: &Runner, line: Value) -> Value {
    ask_with_timeout(runner, line, DEFAULT_ASK_TIMEOUT).await
}

/// The access every request to a runner carries. `tools-serve` takes the access of EVERY request it reads as its own
/// (`_Token.set` preserves the last valid token when given `""`). For purely local tools (FS, git, shell, code graph)
/// a transient cloud auth hiccup degrades gracefully to `""` so local work never dies on a network blink; terminal
/// auth failures still fail closed (Zero-Trust).
async fn local_access(gateway_url: &str, what: &str) -> Result<String, Value> {
    if gateway_url.trim().is_empty() {
        return Ok(String::new());
    }
    match crate::gateway::fresh_token_for_local_rpc(gateway_url, false).await {
        Ok(token) => Ok(token),
        Err(err) => {
            if !err.is_auth_terminal() && is_pure_local_tool(what) {
                return Ok(String::new());
            }
            let code = if err.is_auth_terminal() { "auth_terminal" } else { "auth_transient" };
            Err(json!({
                "ok": false,
                "error": code,
                "content": format!("authentication unavailable for local tool '{}': {}", what, err)
            }))
        }
    }
}

/// One tool through the runner; its answer is the terminal's own.
pub async fn call(runner: &Runner, gateway_url: &str, tool: &str, args: &Value, session_id: &str) -> Value {
    let timeout = tool_rpc_timeout(args);
    match local_access(gateway_url, tool).await {
        Ok(access) => {
            ask_with_timeout(
                runner,
                json!({ "tool": tool, "args": args, "token": access, "session_id": session_id }),
                timeout,
            )
            .await
        }
        Err(e) => e,
    }
}

/// Execute a tool with automatic single respawn + retry when the subprocess died before running (or mid-read).
pub async fn call_with_recovery_scoped(
    runner: Arc<Runner>,
    root: &str,
    gateway_url: &str,
    scope: WorkspaceScope,
    tool: &str,
    args: &Value,
    session_id: &str,
) -> Value {
    let first = call(&runner, gateway_url, tool, args, session_id).await;
    let err_code = first.get("error").and_then(|v| v.as_str()).unwrap_or("");
    let broken = matches!(err_code, "runner_unreachable" | "runner_stopped" | "runner_timeout");
    if !broken {
        return first;
    }
    let can_retry = err_code == "runner_unreachable" || !runner.changes(tool);
    let key = runner_key(scope, root);
    invalidate_runner(&key, &runner).await;
    if !can_retry {
        return first;
    }
    match for_step_scoped(root, gateway_url, scope).await {
        Some(fresh) => call(&fresh, gateway_url, tool, args, session_id).await,
        None => first,
    }
}

/// Folder-scoped wrapper for `call_with_recovery_scoped`.
pub async fn call_with_recovery(
    runner: Arc<Runner>,
    root: &str,
    gateway_url: &str,
    tool: &str,
    args: &Value,
    session_id: &str,
) -> Value {
    call_with_recovery_scoped(runner, root, gateway_url, WorkspaceScope::Folder, tool, args, session_id).await
}

/// Stop every running command in every runner (the person pressed Stop). Stopping matters most: it is sent with the
/// access when there is one, and without it when there is none.
pub async fn cancel_all() {
    let runners: Vec<Arc<Runner>> = {
        let st = state().lock().await;
        st.runners.values().chain(st.retiring.iter()).cloned().collect()
    };
    for r in runners {
        let access = local_access(&r.gateway, "cancel").await.unwrap_or_default();
        let line = json!({ "cancel": true, "token": access }).to_string() + "\n";
        if let Some(w) = r.stdin.lock().await.as_mut() {
            let _ = w.write_all(line.as_bytes()).await;
            let _ = w.flush().await;
        }
    }
}

async fn all_runners() -> Vec<Arc<Runner>> {
    state().lock().await.runners.values().filter(|r| r.alive.load(Ordering::SeqCst)).cloned().collect()
}

/// Enrich a raw `{command, started}` held item from `tools-serve` with `req_id` and `session_id`
/// so Desktop panes (`LocalAgentPane`, `LocalTasksPanel`) can route `⌘⇧B` / `sendToBackground` to the exact session.
pub(crate) fn enrich_held_item(item: &Value, requested_sid: &str, matched: Option<(String, String)>) -> Option<Value> {
    let mut obj = item.as_object()?.clone();
    let existing_sid = obj
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let (matched_req, matched_sid) = matched.unwrap_or_default();
    let resolved_sid = if !existing_sid.is_empty() {
        existing_sid
    } else if !matched_sid.is_empty() {
        matched_sid
    } else if !requested_sid.trim().is_empty() {
        requested_sid.trim().to_string()
    } else {
        String::new()
    };
    if !requested_sid.trim().is_empty() && !resolved_sid.is_empty() && resolved_sid != requested_sid.trim() {
        return None;
    }
    if !resolved_sid.is_empty() {
        obj.insert("session_id".to_string(), Value::String(resolved_sid));
    }
    if !matched_req.is_empty() && obj.get("req_id").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
        obj.insert("req_id".to_string(), Value::String(matched_req));
    }
    Some(Value::Object(obj))
}

/// The commands the agents wait for now (Ctrl+Shift+B sends them to the background)
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_held(session_id: Option<String>) -> Vec<Value> {
    let sid = session_id.unwrap_or_default();
    let mut out = Vec::new();
    for r in all_runners().await {
        let Ok(access) = local_access(&r.gateway, "held").await else { continue };
        if let Some(list) = ask(&r, json!({ "held": sid, "token": access })).await.as_array() {
            for item in list {
                let cmd = item.get("command").and_then(|v| v.as_str()).unwrap_or("");
                let matched = crate::jobs::match_held_session(cmd);
                if let Some(enriched) = enrich_held_item(item, &sid, matched) {
                    out.push(enriched);
                }
            }
        }
    }
    out
}

/// Ctrl+Shift+B: what the agent of `session_id` waits for becomes jobs of its session (the terminal's own code)
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_to_background(session_id: String) -> Vec<String> {
    let mut lines = Vec::new();
    for r in all_runners().await {
        let access = match local_access(&r.gateway, "background").await {
            Ok(a) => a,
            Err(e) => {
                lines.push(e["content"].as_str().unwrap_or("no access now").to_string());
                continue;
            }
        };
        if let Some(list) = ask(&r, json!({ "background": session_id, "token": access })).await.as_array() {
            lines.extend(list.iter().filter_map(|x| x.as_str().map(str::to_string)));
        }
    }
    lines
}

/// Stop the commands the agents wait for (the person stops one from the Tasks list)
#[tauri::command]
pub async fn agent_stop_held() {
    cancel_all().await;
}

/// The tools' state for Settings, the MCP tab and the agent's window: `installing` only while nothing is installed
/// yet (the agent waits), `updating` while a new set is built beside the working one (nothing waits), `failed` only
/// when nothing is installed and the last try failed - a failed update of a working set is `ready` with its reason.
fn tools_state(updating: bool, installed: bool, failed: bool) -> &'static str {
    match (updating, installed) {
        (true, false) => "installing",
        (true, true) => "updating",
        (false, true) => "ready",
        (false, false) if failed => "failed",
        _ => "absent",
    }
}

fn status_json() -> Value {
    let st = install_state().lock().map(|s| s.clone()).unwrap_or_default();
    let installed = webbee_bin().is_some();
    let versions = installed_versions();
    // the packages in their own order, named here only: the window shows what it gets
    let packages: Vec<Value> =
        PACKAGES.iter().map(|p| json!({ "name": p.dist, "version": versions.get(p.dist).cloned().unwrap_or_default() })).collect();
    json!({
        "version": versions.get(WEBBEE).cloned().unwrap_or_default(),
        "own_mcp_version": versions.get(OWN_MCP).cloned().unwrap_or_default(),
        "packages": packages,
        "versions": versions,
        "updating": st.updating,
        "last_error": st.last_error,
        "installed": installed,
        "state": tools_state(st.updating, installed, !st.last_error.is_empty()),
    })
}

/// Settings and the MCP tab: the agent tools' versions and state
#[tauri::command]
pub async fn agent_tools_status() -> Value {
    status_json()
}

/// Settings and the MCP tab: update the agent tools now (the person forces it); taken in at the agent's next step
#[tauri::command]
pub async fn agent_tools_update() -> Value {
    if let Ok(mut st) = state().try_lock() {
        st.failed.clear();
    }
    let _ = update_tools().await;
    status_json()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runner_with(tools: &[&str], writes: &[&str], plan_safe: &[&str]) -> Runner {
        let mut child = tokio::process::Command::new(if cfg!(windows) { "cmd" } else { "cat" })
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        Runner {
            stdin: AsyncMutex::new(Some(stdin)),
            pending: Mutex::new(HashMap::new()),
            tools: v(tools),
            writes: v(writes),
            plan_safe: v(plan_safe),
            supports_coding_context: false,
            supports_ping: false,
            version: String::new(),
            set: String::new(),
            gateway: String::new(),
            alive: AtomicBool::new(true),
            last_activity: AtomicU64::new(now_ms()),
            stderr_tail: Arc::new(Mutex::new(VecDeque::new())),
            _child: AsyncMutex::new(child),
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("webbee-tools-test-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn versions(w: &str, m: &str, s: &str) -> Versions {
        [("webbee", w), ("imperal-mcp", m), ("imperal-sdk", s)].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    /// a set folder as uv leaves it: the launcher, and the dist-info of each package in site-packages
    fn fake_set(home: &Path, v: &Versions) -> String {
        let set = set_name(v).unwrap();
        let bin = set_webbee(home, &set);
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        let sp = set_dir(home, &set).join("tools").join("webbee").join("lib").join("python3.12").join("site-packages");
        for (d, ver) in v {
            std::fs::create_dir_all(sp.join(format!("{}-{}.dist-info", d.replace('-', "_"), ver))).unwrap();
        }
        set
    }

    #[test]
    fn test_only_each_packages_own_attested_wheel_is_installed() {
        use base64::Engine;
        let st = |name: &str, sha: &str| {
            base64::engine::general_purpose::STANDARD.encode(
                serde_json::json!({ "subject": [{ "name": name, "digest": { "sha256": sha } }] }).to_string(),
            )
        };
        let bundle = |repo: &str, wf: &str, statement: String| {
            serde_json::json!({ "attestation_bundles": [{
                "publisher": { "kind": "GitHub", "repository": repo, "workflow": wf },
                "attestations": [{ "envelope": { "statement": statement } }]
            }] })
        };
        let dec = |s: &str| base64::engine::general_purpose::STANDARD.decode(s).ok();
        let sha = "ab".repeat(32);
        let f = "pkg-1.0-py3-none-any.whl";
        for p in PACKAGES {
            assert!(provenance_names_us(&p, &bundle(p.repository, p.workflow, st(f, &sha)), &sha, f, dec), "{:?}", p);
            // another repository, another workflow, another file or digest, or no proof at all: refused
            assert!(!provenance_names_us(&p, &bundle("someone/else", p.workflow, st(f, &sha)), &sha, f, dec));
            assert!(!provenance_names_us(&p, &bundle(p.repository, "other.yml", st(f, &sha)), &sha, f, dec));
            assert!(!provenance_names_us(&p, &bundle(p.repository, p.workflow, st("x.whl", &sha)), &sha, f, dec));
            assert!(!provenance_names_us(&p, &bundle(p.repository, p.workflow, st(f, &"cd".repeat(32))), &sha, f, dec));
            assert!(!provenance_names_us(&p, &serde_json::json!({}), &sha, f, dec));
            // a file proven by ANOTHER of our repositories does not prove this package
            for other in PACKAGES.iter().filter(|o| o.repository != p.repository) {
                assert!(!provenance_names_us(&p, &bundle(other.repository, other.workflow, st(f, &sha)), &sha, f, dec));
            }
        }
        // every pinned uv hash is a sha256
        assert!(UV_SHA256.iter().all(|(_, h)| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())));
    }

    #[test]
    fn test_names_from_pypi_never_walk_paths() {
        assert!(safe_version("0.9.36") && safe_version("1.0.0rc1") && safe_version("2.0+local"));
        for bad in ["", "../x", "1/2", "1\\2", ".hidden", "a b", &"9".repeat(41)] {
            assert!(!safe_version(bad), "{}", bad);
        }
        assert!(safe_wheel_name("imperal_mcp-0.9.36-py3-none-any.whl"));
        for bad in ["x.tar.gz", "../x.whl", "a/b.whl", ".whl", "a b.whl"] {
            assert!(!safe_wheel_name(bad), "{}", bad);
        }
        let v = versions("0.7.59", "0.9.36", "6.19.0");
        assert_eq!(set_name(&v).unwrap(), "webbee-0.7.59_imperal-mcp-0.9.36_imperal-sdk-6.19.0");
        // a missing package, an extra one, or a bad version: no set
        let mut missing = v.clone();
        missing.remove("imperal-mcp");
        assert!(set_name(&missing).is_none());
        let mut extra = v.clone();
        extra.insert("other".into(), "1".into());
        assert!(set_name(&extra).is_none());
        assert!(set_name(&versions("0.7.59", "../../x", "6.19.0")).is_none());
    }

    #[test]
    fn test_uv_installs_the_proven_files_together() {
        let w = [PathBuf::from("/d/webbee.whl"), PathBuf::from("/d/mcp.whl"), PathBuf::from("/d/sdk.whl")];
        let a: Vec<String> = install_args(&w).iter().map(|s| s.to_string_lossy().to_string()).collect();
        assert_eq!(a, ["tool", "install", "--force", "--python", "3.12", "/d/webbee.whl", "--with", "/d/mcp.whl", "--with", "/d/sdk.whl"]);
    }

    #[test]
    fn test_versions_are_read_from_what_uv_installed() {
        let home = tmp("dist");
        let v = versions("0.7.59", "0.9.36", "6.19.0");
        let set = fake_set(&home, &v);
        // an unrelated package and a package's own folder do not count
        let sp = set_dir(&home, &set).join("tools").join("webbee").join("lib").join("python3.12").join("site-packages");
        std::fs::create_dir_all(sp.join("httpx-0.28.1.dist-info")).unwrap();
        std::fs::create_dir_all(sp.join("imperal_mcp").join("deep-9.9.9.dist-info")).unwrap();
        assert_eq!(dist_versions(&set_dir(&home, &set).join("tools")), v);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn test_current_set_is_only_a_proven_whole_record() {
        let home = tmp("current");
        // nothing installed: no set
        assert!(active_set(&home).is_none());
        // the install from before the sets runs until a set is current
        std::fs::create_dir_all(home.join("bin")).unwrap();
        std::fs::write(set_webbee(&home, LEGACY), "").unwrap();
        assert_eq!(active_set(&home).as_deref(), Some(LEGACY));
        let v = versions("0.7.59", "0.9.36", "6.19.0");
        let set = fake_set(&home, &v);
        // a record whose name does not match its versions is no current set
        write_current(&home, &Current { set: "webbee-0.7.58_x".into(), versions: v.clone() }).unwrap();
        assert_eq!(active_set(&home).as_deref(), Some(LEGACY));
        write_current(&home, &Current { set: set.clone(), versions: v.clone() }).unwrap();
        assert_eq!(read_current(&home).unwrap().versions, v);
        assert_eq!(active_set(&home).as_deref(), Some(set.as_str()));
        assert!(!home.join("current.json.tmp").exists());
        // a current record whose set folder is gone is no current set
        std::fs::remove_dir_all(set_dir(&home, &set)).unwrap();
        assert_eq!(active_set(&home).as_deref(), Some(LEGACY));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn test_prune_keeps_current_and_running_sets_only() {
        let home = tmp("prune");
        let cur = fake_set(&home, &versions("0.7.59", "0.9.36", "6.19.0"));
        let running = fake_set(&home, &versions("0.7.58", "0.9.36", "6.19.0"));
        let old = fake_set(&home, &versions("0.7.57", "0.9.35", "6.18.3"));
        std::fs::create_dir_all(home.join("bin")).unwrap();
        std::fs::create_dir_all(home.join("tools")).unwrap();
        let mut r = runner_with(&[], &[], &[]);
        r.set = running.clone();
        let mut st = State { runners: HashMap::new(), failed: HashMap::new(), retiring: vec![Arc::new(r)] };
        prune(&home, &cur, &mut st);
        assert!(set_dir(&home, &cur).is_dir());
        assert!(set_dir(&home, &running).is_dir(), "a retiring runner's set stays until it ends");
        assert!(!set_dir(&home, &old).exists());
        assert!(!home.join("bin").exists() && !home.join("tools").exists(), "the install from before the sets goes");
        // once the retiring runner ended, its set goes too
        st.retiring[0].alive.store(false, Ordering::SeqCst);
        prune(&home, &cur, &mut st);
        assert!(!set_dir(&home, &running).exists());
        assert!(st.retiring.is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn test_update_and_replacement_rules() {
        let v = versions("0.7.59", "0.9.36", "6.19.0");
        // no set yet: build one; PyPI partly or not answering: change nothing; another version of any package: build
        assert!(needs_update(None, &Versions::new()));
        assert!(!needs_update(Some(&v), &Versions::new()));
        let mut partial = v.clone();
        partial.remove("imperal-sdk");
        assert!(!needs_update(Some(&versions("0.7.58", "0.9.35", "6.18.3")), &partial));
        assert!(!needs_update(Some(&v), &v));
        assert!(needs_update(Some(&v), &versions("0.7.59", "0.9.37", "6.19.0")), "a new MCP alone is taken in");
        // a runner is replaced only when idle, alive, and another set is current
        assert!(replaceable(true, Some("new"), "old", true, false));
        assert!(!replaceable(true, Some("new"), "old", false, false), "a tool in work is never cut");
        assert!(!replaceable(true, Some("new"), "old", true, true), "never inside a turn");
        assert!(!replaceable(true, Some("same"), "same", true, false));
        assert!(!replaceable(true, None, "old", true, false));
        assert!(!replaceable(false, Some("new"), "old", true, false));
        // a turn holds its folder until it ends; two turns in one folder: until both end
        let root = "/turn-hold-test";
        assert!(!turn_running_in(root));
        let a = turn_runs(root);
        let b = turn_runs(root);
        drop(a);
        assert!(turn_running_in(root), "the other conversation's turn still runs");
        drop(b);
        assert!(!turn_running_in(root));
        // a background update of working tools is not "installing" (the agent's window says nothing then)
        assert_eq!(tools_state(true, false, false), "installing");
        assert_eq!(tools_state(true, true, false), "updating");
        assert_eq!(tools_state(false, true, true), "ready");
        assert_eq!(tools_state(false, false, true), "failed");
        assert_eq!(tools_state(false, false, false), "absent");
    }

    /// a real process speaking the runner's wire: ready first, then one answer per request; "held" names one command
    #[cfg(unix)]
    #[tokio::test]
    async fn test_a_retired_runner_ends_by_itself_and_held_counts_as_busy() {
        let dir = tmp("retire");
        let script = dir.join("fake-webbee");
        std::fs::write(
            &script,
            "#!/bin/sh\necho '{\"ready\": true, \"version\": \"9.9.9\", \"tools\": [\"read_file\"]}'\n\
             while IFS= read -r line; do\n\
               id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\"\\([^\"]*\\)\".*/\\1/p')\n\
               case \"$line\" in *held*) echo \"{\\\"id\\\":\\\"$id\\\",\\\"result\\\":[{\\\"command\\\":\\\"sleep 9\\\"}]}\";; \
               *) echo \"{\\\"id\\\":\\\"$id\\\",\\\"result\\\":{\\\"ok\\\":true}}\";; esac\n\
             done\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let r = spawn_from(&script, "s1", &dir.to_string_lossy(), "", WorkspaceScope::Folder).await.unwrap();
        assert_eq!((r.version.as_str(), r.set.as_str()), ("9.9.9", "s1"));
        assert_eq!(call(&r, "", "read_file", &serde_json::json!({}), "").await["ok"], true);
        assert!(has_held(&r).await, "a runner that waits for a command is not replaced");
        r.retire().await;
        for _ in 0..50 {
            if !r.alive.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(!r.alive.load(Ordering::SeqCst), "the retired runner's process ended");
        assert_eq!(ask(&r, serde_json::json!({ "tool": "x" })).await["ok"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_plan_mode_fails_closed() {
        let r = runner_with(&["read_file", "checkpoint_rollback", "write_file"], &["write_file"], &["read_file"]);
        assert!(r.plan_allows("read_file"));
        // not a write by the list, yet not a read either: refused in plan mode
        assert!(!r.plan_allows("checkpoint_rollback"));
        assert!(!r.plan_allows("write_file"));
        assert!(!r.knows("anything_else"));
        // an older runner that sent no allowlist: plan mode runs nothing
        let old = runner_with(&["read_file"], &[], &[]);
        assert!(!old.plan_allows("read_file"));
    }

    #[tokio::test]
    async fn test_coding_context_skips_older_runner_without_capability() {
        let r = runner_with(&["read_file"], &[], &["read_file"]);
        assert!(!r.supports_coding_context);
        assert!(coding_context(&r).await.is_none());
    }

    #[test]
    fn test_find_program_sees_a_tool_on_path() {
        let name = if cfg!(windows) { "cmd" } else { "sh" };
        assert!(find_program(name).is_some());
        assert!(find_program("surely-no-such-program-12-14").is_none());
    }

    #[test]
    fn test_retry_backoff_is_short_and_capped() {
        assert_eq!(retry_backoff(1), Duration::from_secs(1));
        assert_eq!(retry_backoff(2), Duration::from_secs(2));
        assert_eq!(retry_backoff(3), Duration::from_secs(5));
        assert_eq!(retry_backoff(4), Duration::from_secs(10));
        assert_eq!(retry_backoff(5), Duration::from_secs(15));
        assert_eq!(retry_backoff(99), Duration::from_secs(15));
    }

    #[test]
    fn test_tool_rpc_timeout_respects_declared_timeout_with_headroom() {
        assert_eq!(tool_rpc_timeout(&json!({})), DEFAULT_ASK_TIMEOUT);
        assert_eq!(tool_rpc_timeout(&json!({ "timeout": 120 })), Duration::from_secs(165));
        assert_eq!(tool_rpc_timeout(&json!({ "timeout": 5 })), Duration::from_secs(60));
        assert_eq!(tool_rpc_timeout(&json!({ "timeout": 99999 })), Duration::from_secs(3660));
    }

    #[test]
    fn test_pure_local_tool_classification() {
        assert!(is_pure_local_tool("read_file"));
        assert!(is_pure_local_tool("bash"));
        assert!(is_pure_local_tool("edit_file"));
        assert!(is_pure_local_tool("grep_code"));
        assert!(!is_pure_local_tool("web_search"));
        assert!(!is_pure_local_tool("stripe_charge"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_ping_health_probe_and_ask_timeout() {
        let dir = tmp("ping");
        let script = dir.join("fake-webbee-ping");
        std::fs::write(
            &script,
            "#!/bin/sh\necho 'non-json-noise-before-ready'\necho '{\"ready\": true, \"version\": \"9.9.9\", \"ping\": true, \"tools\": [\"read_file\"]}'\n\
             while IFS= read -r line; do\n\
               id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\"\\([^\"]*\\)\".*/\\1/p')\n\
               case \"$line\" in \
                 *ping*) echo \"{\\\"id\\\":\\\"$id\\\",\\\"result\\\":{\\\"ok\\\":true,\\\"alive\\\":true}}\";; \
                 *hang*) sleep 5;; \
                 *) echo \"{\\\"id\\\":\\\"$id\\\",\\\"result\\\":{\\\"ok\\\":true}}\";; \
               esac\n\
             done\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let r = spawn_from(&script, "s-ping", &dir.to_string_lossy(), "", WorkspaceScope::Folder).await.unwrap();
        assert!(r.supports_ping);
        assert!(ping_alive(&r).await);
        // Hung tool must return runner_timeout instead of blocking forever
        let timed = ask_with_timeout(&r, json!({ "tool": "hang" }), Duration::from_millis(250)).await;
        assert_eq!(timed["ok"], false);
        assert_eq!(timed["error"], "runner_timeout");
        r.kill_now().await;
        assert!(!ping_alive(&r).await);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_runner_key_and_turn_holds_isolate_computer_from_folder_scope() {
        let dir = "/tmp/same-root-test";
        let comp_key = runner_key(WorkspaceScope::Computer, dir);
        let fold_key = runner_key(WorkspaceScope::Folder, dir);
        assert_ne!(comp_key, fold_key);
        let hold = turn_runs_scoped(WorkspaceScope::Computer, dir);
        assert!(turn_running_in_key(&comp_key));
        assert!(!turn_running_in_key(&fold_key));
        drop(hold);
        assert!(!turn_running_in_key(&comp_key));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_spawn_from_passes_scope_and_disables_intel_in_computer_mode() {
        let dir = tmp("scope-env");
        let script = dir.join("fake-webbee-scope");
        std::fs::write(
            &script,
            "#!/bin/sh\necho '{\"ready\": true, \"version\": \"9.9.9\", \"tools\": [\"env\"]}'\n\
             while IFS= read -r line; do\n\
               id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\"\\([^\"]*\\)\".*/\\1/p')\n\
               echo \"{\\\"id\\\":\\\"$id\\\",\\\"result\\\":{\\\"ok\\\":true,\\\"scope\\\":\\\"$WEBBEE_WORKSPACE_SCOPE\\\",\\\"intel\\\":\\\"$IMPERAL_INTEL\\\"}}\"\n\
             done\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let r_comp = spawn_from(&script, "s-comp", &dir.to_string_lossy(), "", WorkspaceScope::Computer)
            .await
            .unwrap();
        let res_comp = call(&r_comp, "", "env", &json!({}), "").await;
        assert_eq!(res_comp["scope"], "computer");
        assert_eq!(res_comp["intel"], "false");
        r_comp.kill_now().await;

        let r_fold = spawn_from(&script, "s-fold", &dir.to_string_lossy(), "", WorkspaceScope::Folder)
            .await
            .unwrap();
        let res_fold = call(&r_fold, "", "env", &json!({}), "").await;
        assert_eq!(res_fold["scope"], "folder");
        assert_ne!(res_fold["intel"], "false");
        r_fold.kill_now().await;

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod live_probe {
    use super::{Duration, Instant, Ordering};
    /// The update taken in while the agent works, end to end with real sets from PyPI:
    /// `WEBBEE_RUNNER_PROBE=<folder> WEBBEE_SWAP_FROM=<older webbee> WEBBEE_TOOLS_HOME_TEST=<empty folder>
    /// cargo test runner_swap_live -- --ignored --nocapture`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn runner_swap_live() {
        use std::sync::Arc;
        let root = std::env::var("WEBBEE_RUNNER_PROBE").expect("set WEBBEE_RUNNER_PROBE");
        let from = std::env::var("WEBBEE_SWAP_FROM").expect("set WEBBEE_SWAP_FROM");
        let home = super::tools_home();
        // an older proven set is current and a turn works on it
        let mut old = super::newest_versions().await;
        old.insert(super::WEBBEE.to_string(), from.clone());
        let c = super::build_set(&home, &old).await.expect("the older set");
        super::write_current(&home, &c).unwrap();
        let r1 = super::for_step(&root, "").await.expect("runner of the older set");
        assert_eq!(r1.version, from);
        println!("turn starts on webbee {} ({})", r1.version, r1.set);
        let turn = super::turn_runs(&root);
        // the newest set is built in the background while the turn's tools keep working on the old one
        let up = tokio::spawn(super::update_tools());
        let mut calls = 0;
        while !up.is_finished() {
            let v = super::call(&r1, "", "outline", &serde_json::json!({ "path": "m.py" }), "").await;
            assert_eq!(v["ok"], true, "a tool during the update: {}", v);
            calls += 1;
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let newest = up.await.unwrap().expect("the update");
        println!("update -> {:?}; {} tools answered on the old set meanwhile", newest, calls);
        assert_ne!(super::read_current(&home).unwrap().set, r1.set);
        // inside the turn the runner stays
        let r = super::for_step(&root, "").await.unwrap();
        assert!(Arc::ptr_eq(&r, &r1), "never inside a turn");
        drop(turn);
        // a tool in work keeps its runner too
        let r1c = Arc::clone(&r1);
        let long = tokio::spawn(async move {
            super::call(&r1c, "", "bash", &serde_json::json!({ "command": "sleep 4; echo long-done" }), "").await
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        let r = super::for_step(&root, "").await.unwrap();
        assert!(Arc::ptr_eq(&r, &r1), "a tool in work is never cut");
        let v = long.await.unwrap();
        assert!(v["ok"] == true && v["content"].to_string().contains("long-done"), "the long tool: {}", v);
        println!("inside the turn and with a tool in work: the same runner; the long tool finished");
        // the next turn takes in the new set
        let r2 = super::for_step(&root, "").await.unwrap();
        assert!(!Arc::ptr_eq(&r2, &r1));
        assert_eq!(&r2.version, &newest[super::WEBBEE]);
        let v = super::call(&r2, "", "outline", &serde_json::json!({ "path": "m.py" }), "").await;
        assert_eq!(v["ok"], true);
        println!("next turn: webbee {} ({})", r2.version, r2.set);
        // the old runner ends by itself and its set goes
        let t = Instant::now();
        while r1.alive.load(Ordering::SeqCst) && t.elapsed() < Duration::from_secs(30) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(!r1.alive.load(Ordering::SeqCst), "the retired runner did not end");
        println!("old runner ended by itself after {:?}", t.elapsed());
        let _ = super::for_step(&root, "").await;
        let sets: Vec<String> = std::fs::read_dir(home.join("sets")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert_eq!(sets, vec![r2.set.clone()]);
        println!("sets left: {:?}", sets);
    }

    /// a real runner on a real folder: `WEBBEE_RUNNER_PROBE=<folder> [WEBBEE_TOOLS_HOME_TEST=<empty folder>]
    /// cargo test runner_live -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn runner_live() {
        let root = std::env::var("WEBBEE_RUNNER_PROBE").expect("set WEBBEE_RUNNER_PROBE");
        // the update path first: the newest attested set, checked, proven and made current
        println!("update -> {:?}", super::update_tools().await);
        let home = super::tools_home();
        println!("current -> {:?}", super::read_current(&home));
        println!("own imperal-mcp -> {:?}", super::own_mcp_program());
        // a second update with nothing new changes nothing
        println!("again -> {:?}", super::update_tools().await);
        let r = super::for_step(&root, "https://auth.imperal.io").await.expect(&super::why_not(&root).await);
        println!("version {} tools {} writes {:?} plan_safe {}", r.version, r.tools.len(), r.writes, r.plan_safe.len());
        for (tool, args) in [
            ("outline", serde_json::json!({ "path": "m.py" })),
            ("edit_file", serde_json::json!({ "path": "m.py", "old_string": "return 1", "new_string": "return 3" })),
            ("bash", serde_json::json!({ "command": "echo from-runner" })),
            ("checkpoint_diff", serde_json::json!({})),
        ] {
            let v = super::call(&r, "", tool, &args, "").await;
            println!("{} -> ok={} {}", tool, v["ok"], v["content"].to_string().chars().take(120).collect::<String>());
        }
    }
}
