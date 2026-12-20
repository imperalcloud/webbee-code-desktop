//! One tool executor for the terminal and the desktop (owner 12-14: "every tool Webbee Code has in the terminal,
//! fully in the desktop - one executor, nothing hard-coded"). Every tool the cloud asks this computer for runs in
//! the terminal's own executor - `webbee tools-serve` - started in the agent's folder: the same tools and the same
//! answers (files, commands with their jobs and the background, code index and code graph, time machine, page
//! inspection, web search and reading, images). A tool added to the terminal is in the desktop at once.
//!
//! It installs and updates itself, with no person involved, into the app's own folder (never the terminal's install):
//! uv - the one on this computer, else a pinned release downloaded from astral-sh and checked against its sha256 -
//! then exactly the newest released `webbee==X` from PyPI (uv checks the package hashes). PyPI is looked at on
//! launch and every 10 minutes; a new release is installed in the background and the running runner is replaced at
//! the agent's next step while it has nothing in work - a marathon gets the update without restarting the app and
//! without breaking a step. The access goes only inside the requests on stdin, never in the environment. Settings
//! shows the version and has a button that forces the update; the agent's window shows the first install.
//!
//! Wire: JSON lines. The runner prints `{"ready": true, "version", "tools", "writes"}` first, then one
//! `{"id", "result"}` per request `{"id", "tool", "args", "token", "session_id"}`; `{"cancel": true}` stops running
//! commands; `{"id", "held": sid}` lists the commands waited for, `{"id", "background": sid}` sends them away.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

/// the newest released webbee: PyPI's own record (its CI publishes each tag there)
const PYPI_WEBBEE: &str = "https://pypi.org/pypi/webbee/json";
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
/// webbee is installed only from a wheel PyPI attests (PEP 740) was published by this repository's workflow
const WEBBEE_REPOSITORY: &str = "imperalcloud/webbee-code";
const WEBBEE_WORKFLOW: &str = "publish.yml";
/// how often the stable branch is looked at while the app runs
const CHECK_EVERY: Duration = Duration::from_secs(600);
/// a runner that failed to start is tried again after this long, not on every tool
const RETRY_AFTER: Duration = Duration::from_secs(120);

pub struct Runner {
    stdin: AsyncMutex<ChildStdin>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    pub tools: Vec<String>,
    /// the tools that change files or run commands - the terminal's own list (they run one at a time)
    pub writes: Vec<String>,
    /// the only tools plan mode runs - the terminal's own allowlist (empty from an older runner: plan mode runs none)
    pub plan_safe: Vec<String>,
    /// true when this runner supports the `{"coding_context": true}` RPC (webbee >= 0.7.56)
    pub supports_coding_context: bool,
    pub version: String,
    alive: AtomicBool,
    /// a newer webbee was installed: replace this runner when it is idle
    stale: AtomicBool,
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
}

struct State {
    runners: HashMap<String, Arc<Runner>>,
    failed: HashMap<String, (Instant, String)>,
}

fn state() -> &'static AsyncMutex<State> {
    static S: OnceLock<AsyncMutex<State>> = OnceLock::new();
    S.get_or_init(|| AsyncMutex::new(State { runners: HashMap::new(), failed: HashMap::new() }))
}

#[derive(Default, Clone)]
struct Install {
    version: String,
    updating: bool,
    last_error: String,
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

/// webbee as this app installed it (only there - never the terminal's)
fn webbee_bin() -> Option<PathBuf> {
    let p = tools_home().join("bin").join(exe_name("webbee"));
    p.is_file().then_some(p)
}

fn uv_env(cmd: &mut Command) {
    let home = tools_home();
    cmd.env("UV_TOOL_DIR", home.join("tools"))
        .env("UV_TOOL_BIN_DIR", home.join("bin"))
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

async fn installed_version() -> String {
    let Some(bin) = webbee_bin() else { return String::new() };
    let mut c = Command::new(bin);
    c.arg("--version");
    run_quiet(c, Duration::from_secs(60), "webbee --version")
        .await
        .map(|s| s.trim().trim_start_matches("webbee").trim().to_string())
        .unwrap_or_default()
}

/// the newest released webbee on PyPI ("" when it cannot be read - offline)
async fn newest_version() -> String {
    let Ok(client) = crate::gateway::http_client_with_timeout(30) else { return String::new() };
    let Ok(resp) = client.get(PYPI_WEBBEE).send().await else { return String::new() };
    let Ok(v) = resp.json::<Value>().await else { return String::new() };
    v.pointer("/info/version").and_then(|x| x.as_str()).unwrap_or("").to_string()
}

/// The newest wheel of `version`, downloaded and proven: PyPI's PEP 740 provenance names this repository and its
/// publish workflow, and the file's sha256 is the one the attestation signed and the one PyPI lists. Anything else is
/// refused - nothing unproven is installed.
async fn attested_wheel(version: &str) -> Result<PathBuf, String> {
    let client = crate::gateway::http_client_with_timeout(300)?;
    let meta: Value = client.get(format!("https://pypi.org/pypi/webbee/{}/json", version)).send().await
        .map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let wheel = meta["urls"].as_array().and_then(|a| a.iter().find(|u| u["packagetype"] == "bdist_wheel"))
        .ok_or("no wheel of webbee on PyPI")?;
    let file = wheel["filename"].as_str().unwrap_or("").to_string();
    let url = wheel["url"].as_str().unwrap_or("").to_string();
    let listed = wheel["digests"]["sha256"].as_str().unwrap_or("").to_lowercase();
    if file.is_empty() || url.is_empty() || listed.len() != 64 {
        return Err("PyPI's record of webbee is incomplete".into());
    }
    let prov: Value = client
        .get(format!("https://pypi.org/integrity/webbee/{}/{}/provenance", version, file))
        .header("Accept", "application/vnd.pypi.integrity.v1+json")
        .send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|_| format!("webbee {} has no publication proof on PyPI - not installed", version))?;
    if !provenance_names_us(&prov, &listed, &file, |s| crate::gateway::b64_decode(s).ok()) {
        return Err(format!("webbee {} is not proven to come from {} ({}) - not installed", version, WEBBEE_REPOSITORY, WEBBEE_WORKFLOW));
    }
    let bytes = client.get(&url).send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    if crate::gateway::sha256_hex(&bytes) != listed {
        return Err("the webbee download did not match its proven sha256 - not installed".into());
    }
    let dir = tools_home().join("downloads");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&file);
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A provenance (PyPI integrity API) proves the file when one of its bundles was published by our repository's
/// workflow and one of its attestations' signed statements names this file with this sha256.
fn provenance_names_us(prov: &Value, sha256: &str, file: &str, decode: impl Fn(&str) -> Option<Vec<u8>>) -> bool {
    let Some(bundles) = prov["attestation_bundles"].as_array() else { return false };
    bundles.iter().any(|b| {
        let p = &b["publisher"];
        let ours = p["kind"].as_str() == Some("GitHub")
            && p["repository"].as_str().map(|r| r.eq_ignore_ascii_case(WEBBEE_REPOSITORY)).unwrap_or(false)
            && p["workflow"].as_str() == Some(WEBBEE_WORKFLOW);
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

/// Install or upgrade webbee to exactly the newest release (uv first when missing), into the app's own folder.
/// Running runners are replaced at their next idle step.
pub async fn update_webbee() -> Result<String, String> {
    let _one = install_lock().lock().await;
    if let Ok(mut st) = install_state().lock() {
        st.updating = true;
    }
    announce();
    let result = async {
        let want = newest_version().await;
        if !want.is_empty() && want == installed_version().await {
            return Ok::<String, String>(want);
        }
        if want.is_empty() {
            return Err("PyPI cannot be reached - the agent's tools stay as they are".to_string());
        }
        // only a wheel proven to come from our repository's publish workflow (PEP 740); a running install stays if not
        let wheel = attested_wheel(&want).await?;
        let uv = uv_program().await?;
        let mut c = Command::new(uv);
        c.arg("tool").arg("install").arg("--force").arg("--python").arg("3.12").arg(&wheel);
        uv_env(&mut c);
        run_quiet(c, Duration::from_secs(900), "installing webbee").await?;
        Ok::<String, String>(installed_version().await)
    }
    .await;
    if let Ok(mut st) = install_state().lock() {
        st.updating = false;
        match &result {
            Ok(v) => {
                st.version = v.clone();
                st.last_error.clear();
            }
            Err(e) => st.last_error = e.clone(),
        }
    }
    announce();
    if let Ok(v) = &result {
        let mut stt = state().lock().await;
        stt.failed.clear();
        for r in stt.runners.values() {
            if r.version != *v {
                r.stale.store(true, Ordering::SeqCst);
            }
        }
    }
    result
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

/// On launch and every 10 minutes after: a new webbee release is installed in the background and taken in at the
/// agent's next step (owner 12-14: an important update during a marathon comes in without restarting the app)
pub fn start_background_update(app: tauri::AppHandle) {
    if let Ok(mut a) = app_handle().lock() {
        *a = Some(app);
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let v = installed_version().await;
        if let Ok(mut st) = install_state().lock() {
            st.version = v;
        }
        loop {
            let newest = newest_version().await;
            let have = install_state().lock().map(|s| s.version.clone()).unwrap_or_default();
            if have.is_empty() || (!newest.is_empty() && newest != have) {
                let _ = update_webbee().await;
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

fn names(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

async fn spawn(root: &str, gateway_url: &str) -> Result<Arc<Runner>, String> {
    let bin = webbee_bin().ok_or_else(|| "the agent's tools are not installed yet".to_string())?;
    let mut serve = Command::new(&bin);
    no_console(&mut serve);
    let mut child = serve
        .args(["tools-serve", "--root", root])
        .env("IMPERAL_API_URL", gateway_url.trim_end_matches('/'))
        .env("WEBBEE_NO_AUTOUPDATE", "1")
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("webbee did not start: {}", e))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut lines = BufReader::new(stdout).lines();
    // the first line says it is ready and which tools it runs; an older webbee has no tools-serve and just ends
    let first = tokio::time::timeout(Duration::from_secs(90), lines.next_line())
        .await
        .map_err(|_| "webbee tools-serve gave no ready line in 90 s".to_string())?
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "this webbee has no tools-serve (an older version)".to_string())?;
    let ready: Value = serde_json::from_str(&first).map_err(|_| "webbee tools-serve spoke no JSON".to_string())?;
    if ready.get("ready").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!(
            "webbee tools-serve did not start: {}",
            ready.get("error").and_then(|v| v.as_str()).unwrap_or("unknown reason")
        ));
    }
    let version = ready.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if let Ok(mut st) = install_state().lock() {
        if st.version.is_empty() {
            st.version = version.clone();
        }
    }
    let runner = Arc::new(Runner {
        stdin: AsyncMutex::new(stdin),
        pending: Mutex::new(HashMap::new()),
        tools: names(&ready, "tools"),
        writes: names(&ready, "writes"),
        plan_safe: names(&ready, "plan_safe"),
        supports_coding_context: ready.get("coding_context").and_then(|v| v.as_bool()).unwrap_or(false),
        version,
        alive: AtomicBool::new(true),
        stale: AtomicBool::new(false),
        _child: AsyncMutex::new(child),
    });
    let r = Arc::clone(&runner);
    let root_key = root.to_string();
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let Some(id) = v.get("id").and_then(|x| x.as_str()) else { continue };
            let tx = r.pending.lock().ok().and_then(|mut p| p.remove(id));
            if let Some(tx) = tx {
                let _ = tx.send(v.get("result").cloned().unwrap_or(Value::Null));
            }
        }
        // the runner ended: every waiting tool gets an answer, never a hang; the next tool starts a new runner
        r.alive.store(false, Ordering::SeqCst);
        let waiting: Vec<_> = r.pending.lock().map(|mut p| p.drain().collect()).unwrap_or_default();
        for (_, tx) in waiting {
            let _ = tx.send(json!({ "ok": false, "content": "the tool runner stopped; the step was not finished" }));
        }
        let mut st = state().lock().await;
        if st.runners.get(&root_key).map(|x| Arc::ptr_eq(x, &r)).unwrap_or(false) {
            st.runners.remove(&root_key);
        }
    });
    Ok(runner)
}

/// The folder's runner for the next step: the one running (replaced by a fresh one when a newer webbee came and it
/// has nothing in work), else a new one - webbee installed when missing or too old. None while it cannot start.
pub async fn for_step(root: &str, gateway_url: &str) -> Option<Arc<Runner>> {
    if root.trim().is_empty() {
        return None;
    }
    let mut st = state().lock().await;
    if let Some(r) = st.runners.get(root) {
        if r.alive.load(Ordering::SeqCst) && !(r.stale.load(Ordering::SeqCst) && r.idle()) {
            return Some(Arc::clone(r));
        }
        st.runners.remove(root);
    }
    if let Some((at, _)) = st.failed.get(root) {
        if at.elapsed() < RETRY_AFTER {
            return None;
        }
    }
    let started = match spawn(root, gateway_url).await {
        Ok(r) => Ok(r),
        Err(first) => match update_webbee().await {
            Ok(_) => spawn(root, gateway_url).await,
            Err(e) => Err(format!("{}; {}", first, e)),
        },
    };
    match started {
        Ok(r) => {
            st.failed.remove(root);
            st.runners.insert(root.to_string(), Arc::clone(&r));
            Some(r)
        }
        Err(why) => {
            st.failed.insert(root.to_string(), (Instant::now(), why));
            None
        }
    }
}

/// Why the folder has no runner ("" when none was tried or it runs)
pub async fn why_not(root: &str) -> String {
    state().lock().await.failed.get(root).map(|(_, w)| w.clone()).unwrap_or_default()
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

async fn ask(runner: &Runner, mut line: Value) -> Value {
    let id = next_id();
    let (tx, rx) = oneshot::channel();
    if let Ok(mut p) = runner.pending.lock() {
        p.insert(id.clone(), tx);
    }
    line["id"] = Value::String(id.clone());
    let text = line.to_string() + "\n";
    {
        let mut w = runner.stdin.lock().await;
        if w.write_all(text.as_bytes()).await.is_err() || w.flush().await.is_err() {
            if let Ok(mut p) = runner.pending.lock() {
                p.remove(&id);
            }
            return json!({ "ok": false, "content": "the tool runner is not reachable" });
        }
    }
    rx.await.unwrap_or_else(|_| json!({ "ok": false, "content": "the tool runner stopped; the step was not finished" }))
}

/// One tool through the runner; its answer is the terminal's own.
/// Fetches a fresh token from `gateway` on every call instead of accepting a cached copy.
/// Zero-Trust: never falls back to an empty token when authentication fails.
pub async fn call(runner: &Runner, gateway_url: &str, tool: &str, args: &Value, session_id: &str) -> Value {
    let token = if gateway_url.trim().is_empty() {
        String::new()
    } else {
        match crate::gateway::fresh_token_for_local_rpc(gateway_url, false).await {
            Ok(tok) => tok,
            Err(err) => {
                let code = if err.is_auth_terminal() {
                    "auth_terminal"
                } else {
                    "auth_transient"
                };
                return json!({
                    "ok": false,
                    "error": code,
                    "content": format!("authentication unavailable for local tool '{}': {}", tool, err),
                });
            }
        }
    };
    ask(runner, json!({ "tool": tool, "args": args, "token": token, "session_id": session_id })).await
}

/// Stop every running command in every runner (the person pressed Stop)
pub async fn cancel_all() {
    let runners: Vec<Arc<Runner>> = state().lock().await.runners.values().cloned().collect();
    for r in runners {
        let mut w = r.stdin.lock().await;
        let _ = w.write_all(b"{\"cancel\": true}\n").await;
        let _ = w.flush().await;
    }
}

async fn all_runners() -> Vec<Arc<Runner>> {
    state().lock().await.runners.values().filter(|r| r.alive.load(Ordering::SeqCst)).cloned().collect()
}

/// The commands the agents wait for now (Ctrl+Shift+B sends them to the background)
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_held(session_id: Option<String>) -> Vec<Value> {
    let sid = session_id.unwrap_or_default();
    let mut out = Vec::new();
    for r in all_runners().await {
        if let Some(list) = ask(&r, json!({ "held": sid })).await.as_array() {
            out.extend(list.iter().cloned());
        }
    }
    out
}

/// Ctrl+Shift+B: what the agent of `session_id` waits for becomes jobs of its session (the terminal's own code)
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_to_background(session_id: String) -> Vec<String> {
    let mut lines = Vec::new();
    for r in all_runners().await {
        if let Some(list) = ask(&r, json!({ "background": session_id })).await.as_array() {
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

fn status_json() -> Value {
    let st = install_state().lock().map(|s| s.clone()).unwrap_or_default();
    let installed = webbee_bin().is_some();
    json!({
        "version": st.version,
        "updating": st.updating,
        "last_error": st.last_error,
        "installed": installed,
        "state": if st.updating { "installing" } else if installed { "ready" } else if !st.last_error.is_empty() { "failed" } else { "absent" },
    })
}

/// Settings: the agent tools' version and state
#[tauri::command]
pub async fn agent_tools_status() -> Value {
    let empty = install_state().lock().map(|s| s.version.is_empty() && !s.updating).unwrap_or(true);
    if empty {
        let v = installed_version().await;
        if let Ok(mut st) = install_state().lock() {
            if st.version.is_empty() {
                st.version = v;
            }
        }
    }
    status_json()
}

/// Settings: update the agent tools now (the person forces it); taken in at the agent's next step
#[tauri::command]
pub async fn agent_tools_update() -> Value {
    if let Ok(mut st) = state().try_lock() {
        st.failed.clear();
    }
    let _ = update_webbee().await;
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
            stdin: AsyncMutex::new(stdin),
            pending: Mutex::new(HashMap::new()),
            tools: v(tools),
            writes: v(writes),
            plan_safe: v(plan_safe),
            supports_coding_context: false,
            version: String::new(),
            alive: AtomicBool::new(true),
            stale: AtomicBool::new(false),
            _child: AsyncMutex::new(child),
        }
    }

    #[test]
    fn test_only_our_attested_wheel_is_installed() {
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
        let f = "webbee-1.0-py3-none-any.whl";
        assert!(provenance_names_us(&bundle(WEBBEE_REPOSITORY, WEBBEE_WORKFLOW, st(f, &sha)), &sha, f, dec));
        // another repository, another workflow, another file or digest, or no proof at all: refused
        assert!(!provenance_names_us(&bundle("someone/else", WEBBEE_WORKFLOW, st(f, &sha)), &sha, f, dec));
        assert!(!provenance_names_us(&bundle(WEBBEE_REPOSITORY, "other.yml", st(f, &sha)), &sha, f, dec));
        assert!(!provenance_names_us(&bundle(WEBBEE_REPOSITORY, WEBBEE_WORKFLOW, st("x.whl", &sha)), &sha, f, dec));
        assert!(!provenance_names_us(&bundle(WEBBEE_REPOSITORY, WEBBEE_WORKFLOW, st(f, &"cd".repeat(32))), &sha, f, dec));
        assert!(!provenance_names_us(&serde_json::json!({}), &sha, f, dec));
        // every pinned uv hash is a sha256
        assert!(UV_SHA256.iter().all(|(_, h)| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())));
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
}

#[cfg(test)]
mod live_probe {
    /// a real runner on a real folder: `WEBBEE_RUNNER_PROBE=<folder> cargo test runner_live -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn runner_live() {
        let root = std::env::var("WEBBEE_RUNNER_PROBE").expect("set WEBBEE_RUNNER_PROBE");
        // the update path first: the newest attested wheel, checked and installed into the app's own folder
        println!("update -> {:?}", super::update_webbee().await);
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
