//! An agent's commands on this machine in the job form the terminal uses (owner 12-12: "Ctrl+Z sends it to the
//! background", "Tasks shows everything that runs"). One form for every command (imperal_sdk.session_jobs,
//! webbee/jobs.py): a command the agent WAITS for runs detached in its own process group with its output in
//! `~/.imperal-jobs/.runs/<name>/log` and its exit code written by its own wrapper - so "to the background" changes
//! nothing of the process: the wait ends, the folder takes the job's name `~/.imperal-jobs/<session>-<n>` (the
//! kernel gives n) and the command outlives the call. The terminal and the desktop see each other's jobs because the
//! folders are the same.
//!
//! This module is the machine side only (folders, processes, state). The gateway doors (adopt a held command, report
//! a job's state) are called by the frontend, which holds the sign-in.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

pub const RUNS: &str = ".runs";
const TITLE_CHARS: usize = 120;
/// the end of the log a poll reads (the SDK's TAIL_CHARS)
const TAIL_CHARS: usize = 2000;
/// an ended job's folder stays this long: its log is what "show its output" reads
const KEEP_SECS: u64 = 14 * 24 * 3600;
/// what the call returns of a long output; the whole log stays in the folder
const OUT_CAP_BYTES: u64 = 1_000_000;
const MARK: &str = "---imperal-job---";
const REPORTED: &str = "reported";
/// written by the desktop when it adopts a command: the full session id (the folder name holds a reduced one)
const SESSION_FILE: &str = "session";

static SEQ: AtomicU64 = AtomicU64::new(0);

fn now_secs() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

pub fn root() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    Path::new(&home).join(".imperal-jobs")
}

/// shlex.quote: one shell word whatever the text holds
pub fn sh_quote(s: &str) -> String {
    if s.is_empty() {
        return "''".to_string();
    }
    if s.chars().all(|c| c.is_ascii_alphanumeric() || "@%+=:,./-_".contains(c)) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

/// sj.held_command: the command as the agent's call waits for it; the text writes its own exit code
pub fn held_command(command: &str, folder: &str, shell: &str) -> String {
    let f = sh_quote(folder.trim_end_matches('/'));
    format!("{} -c {}; c=$?; echo $c > {}/exit; exit $c", sh_quote(shell), sh_quote(command), f)
}

/// sj.session_part: the session id as a job folder's name carries it
pub fn session_part(session_id: &str) -> String {
    let mut part: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' { c } else { '_' })
        .collect();
    if part.is_empty() || part.ends_with('.') || part.ends_with('-') {
        part.push('_');
    }
    part
}

/// sj.job_dir in the "$HOME/..." form the kernel names it
pub fn job_dir(session_id: &str, n: u32) -> String {
    format!("$HOME/.imperal-jobs/{}-{}", session_part(session_id), n)
}

/// sj.job_of_dir: (session part, n) of a job folder's name
pub fn job_of_dir(name: &str) -> Option<(String, u32)> {
    let (part, n) = name.rsplit_once('-')?;
    if part.is_empty() || n.is_empty() || n.len() > 4 || !n.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    if !part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
        return None;
    }
    Some((part.to_string(), n.parse().ok()?))
}

fn read_small(path: &Path, limit: usize) -> String {
    let mut buf = Vec::new();
    if let Ok(f) = fs::File::open(path) {
        let _ = f.take(limit as u64).read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).to_string()
}

/// the end of a log, whole lines where it was cut
pub fn log_tail(folder: &Path, max_bytes: u64) -> String {
    let path = folder.join("log");
    let Ok(mut f) = fs::File::open(&path) else { return String::new() };
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = size.saturating_sub(max_bytes);
    if f.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).to_string();
    if start > 0 {
        if let Some((_, rest)) = text.split_once('\n') {
            return rest.to_string();
        }
    }
    text
}

#[cfg(unix)]
fn group_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe { libc::kill(-pid, 0) == 0 || libc::kill(pid, 0) == 0 }
}
#[cfg(not(unix))]
fn group_alive(_pid: i32) -> bool {
    false
}

#[cfg(unix)]
fn signal_group(pid: i32, sig: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe { libc::kill(-pid, sig) == 0 || libc::kill(pid, sig) == 0 }
}
#[cfg(not(unix))]
fn signal_group(_pid: i32, _sig: i32) -> bool {
    false
}

fn pid_of(folder: &Path) -> i32 {
    read_small(&folder.join("pid"), 32).trim().parse().unwrap_or(0)
}

/// What the SDK's poll line prints for this folder, made here from the same files in the same order (liveness
/// before the exit file): the kernel reads it with its own reader (sj.read_poll).
pub fn poll_output(folder: &Path) -> String {
    if !folder.is_dir() {
        return format!("{} nodir\n", MARK);
    }
    let alive = group_alive(pid_of(folder));
    let exit = read_small(&folder.join("exit"), 32).trim().to_string();
    let cancel = folder.join("cancel").exists();
    let tail = log_tail(folder, TAIL_CHARS as u64);
    format!(
        "{} alive={} exit={} cancel={}\n{}",
        MARK,
        if alive { 1 } else { 0 },
        exit,
        if cancel { 1 } else { 0 },
        tail
    )
}

/// sj.read_poll's states from the same files: running / done / failed / cancelled / lost, and the exit code
pub fn state_of(folder: &Path) -> (String, Option<i32>) {
    if !folder.is_dir() {
        return ("lost".into(), None);
    }
    let alive = group_alive(pid_of(folder));
    let exit = read_small(&folder.join("exit"), 32).trim().parse::<i32>().ok();
    let cancel = folder.join("cancel").exists();
    match exit {
        Some(c) if cancel => ("cancelled".into(), Some(c)),
        Some(0) => ("done".into(), Some(0)),
        Some(c) => ("failed".into(), Some(c)),
        None if alive => ("running".into(), None),
        None if cancel => ("cancelled".into(), None),
        None => ("lost".into(), None),
    }
}

// ---- commands the agent is waiting for -------------------------------------------------------------------------

struct HeldEntry {
    session_id: String,
    command: String,
    folder: PathBuf,
    started: f64,
    release: watch::Sender<u32>,
}

fn held() -> &'static Mutex<HashMap<String, HeldEntry>> {
    static HELD: OnceLock<Mutex<HashMap<String, HeldEntry>>> = OnceLock::new();
    HELD.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Any tool the agent runs right now (for the Tasks list): req_id -> (session, tool, what, started)
fn running_tools() -> &'static Mutex<HashMap<String, (String, String, String, f64)>> {
    static TOOLS: OnceLock<Mutex<HashMap<String, (String, String, String, f64)>>> = OnceLock::new();
    TOOLS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn tool_started(req_id: &str, session_id: &str, tool: &str, args: &Value) {
    let what = args
        .get("command")
        .or_else(|| args.get("path"))
        .or_else(|| args.get("pattern"))
        .or_else(|| args.get("query"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(200)
        .collect::<String>();
    if let Ok(mut g) = running_tools().lock() {
        g.insert(req_id.to_string(), (session_id.to_string(), tool.to_string(), what, now_secs()));
    }
}

pub fn tool_finished(req_id: &str) {
    if let Ok(mut g) = running_tools().lock() {
        g.remove(req_id);
    }
}

/// Kills the command's whole group unless the wait ended in a way that keeps it (done, or sent to the background).
struct KillUnlessKept {
    pid: i32,
    keep: bool,
}
impl Drop for KillUnlessKept {
    fn drop(&mut self) {
        #[cfg(unix)]
        if !self.keep && self.pid > 0 {
            signal_group(self.pid, libc::SIGKILL);
        }
    }
}

struct ForgetHeld(String);
impl Drop for ForgetHeld {
    fn drop(&mut self) {
        if let Ok(mut g) = held().lock() {
            g.remove(&self.0);
        }
    }
}

fn start_held(command: &str, cwd: &str) -> Result<(PathBuf, tokio::process::Child), String> {
    let seq = SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let folder = root().join(RUNS).join(format!("{}.{}.{}", now_secs() as u64, std::process::id(), seq));
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(root(), fs::Permissions::from_mode(0o700));
        let _ = fs::set_permissions(&folder, fs::Permissions::from_mode(0o700));
    }
    fs::write(folder.join("cmd"), command).map_err(|e| e.to_string())?;
    let shell = if Path::new("/bin/bash").exists() { "/bin/bash" } else { "/bin/sh" };
    let log = fs::File::create(folder.join("log")).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = tokio::process::Command::new(shell);
    // the outer shell is a login shell (the PATH of the person's profile), the command itself runs as written
    cmd.arg(if shell == "/bin/bash" { "-lc" } else { "-c" })
        .arg(held_command(command, &folder.to_string_lossy(), shell))
        .current_dir(cwd)
        .env("PYTHONUTF8", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::from(log))
        .stderr(std::process::Stdio::from(log_err));
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Some(pid) = child.id() {
        let _ = fs::write(folder.join("pid"), pid.to_string());
    }
    Ok((folder, child))
}

fn read_capped(folder: &Path) -> String {
    let size = fs::metadata(folder.join("log")).map(|m| m.len()).unwrap_or(0);
    if size > OUT_CAP_BYTES {
        format!("[the first {} bytes of the output are cut; the end follows]\n{}", size - OUT_CAP_BYTES, log_tail(folder, OUT_CAP_BYTES))
    } else {
        read_small(&folder.join("log"), OUT_CAP_BYTES as usize)
    }
}

/// The result the terminal gives for a command sent to the background (webbee tools._backgrounded): it did NOT
/// finish, so it is never ok, and the agent is told not to run it again.
pub fn backgrounded_result(n: u32, out: &str) -> Value {
    let jid = format!("j{}", n);
    let head = format!(
        "[SENT TO THE BACKGROUND BY THE PERSON -- NOT FINISHED: this command runs on as job {jid} of this session on \
         the person's own machine; its outcome is not known yet. job_status(id=\"{jid}\") reads the end of its output, \
         job_cancel(id=\"{jid}\") ends it, and this session is told when it ends. Do not run it again.]"
    );
    let content = if out.trim().is_empty() { head } else { format!("{}\nits output until now:\n{}", head, out) };
    json!({ "ok": false, "content": content, "backgrounded": true, "job": jid })
}

fn finished_result(out: String, code: i32) -> Value {
    let mut combined = out;
    if combined.trim().is_empty() {
        combined = format!("(exit {})", code);
    } else if code != 0 {
        combined.push_str(&format!("\n[exit {}]", code));
    }
    json!({ "ok": code == 0, "content": combined, "exit_code": code })
}

/// Run an agent's bash command in the job form and wait for it: done, timed out (stopped) or sent to the
/// background by the person. None when the jobs' folder cannot be made here - the caller then runs it the old way
/// (a read-only home or a full disk takes "to the background" away, never the command itself).
pub async fn run_held(cwd: &str, command: &str, timeout_s: u64, req_id: &str, session_id: &str) -> Option<Value> {
    if !cfg!(unix) {
        return None;
    }
    let (folder, mut child) = start_held(command, cwd).ok()?;
    let pid = child.id().map(|p| p as i32).unwrap_or(0);
    let mut guard = KillUnlessKept { pid, keep: false };
    let (tx, mut rx) = watch::channel(0u32);
    if let Ok(mut g) = held().lock() {
        g.insert(
            req_id.to_string(),
            HeldEntry {
                session_id: session_id.to_string(),
                command: command.to_string(),
                folder: folder.clone(),
                started: now_secs(),
                release: tx,
            },
        );
    }
    let _forget = ForgetHeld(req_id.to_string());

    enum How {
        Done(i32),
        Timeout,
        Released(u32),
    }
    let released = async {
        loop {
            if rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
            let n = *rx.borrow();
            if n > 0 {
                return n;
            }
        }
    };
    let how = tokio::select! {
        st = child.wait() => How::Done(st.ok().and_then(|s| s.code()).unwrap_or(-1)),
        _ = tokio::time::sleep(Duration::from_secs(timeout_s)) => How::Timeout,
        n = released => How::Released(n),
    };
    match how {
        How::Done(code) => {
            guard.keep = true;
            // the wrapper's own exit code when it wrote one (the outer shell may add its own)
            let code = read_small(&folder.join("exit"), 32).trim().parse().unwrap_or(code);
            let stopped = folder.join("cancel").exists();
            let mut out = read_capped(&folder);
            if stopped {
                out.push_str("\n[STOPPED BY THE PERSON from the Tasks list -- the command did not finish; do not run it again unless they ask]");
            }
            let _ = fs::remove_dir_all(&folder);
            let mut res = finished_result(out, code);
            if stopped {
                res["ok"] = json!(false);
                res["stopped_by_person"] = json!(true);
            }
            Some(res)
        }
        How::Timeout => {
            drop(guard);
            let _ = child.wait().await;
            let out = read_capped(&folder);
            let _ = fs::remove_dir_all(&folder);
            Some(json!({
                "ok": false,
                "content": format!(
                    "{}\n[timed out after {} s -- the command and every process it started were stopped; the output above is what it printed until then]",
                    out, timeout_s
                ),
                "exit_code": -1,
                "timed_out": true
            }))
        }
        How::Released(n) => {
            guard.keep = true;
            // nobody waits for it any more: a task takes its end so it never stays a zombie of this app
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            let out = read_capped(&folder);
            Some(backgrounded_result(n, &out))
        }
    }
}

#[derive(Serialize, Clone)]
pub struct HeldView {
    pub req_id: String,
    pub session_id: String,
    pub command: String,
    pub title: String,
    pub started: f64,
}

fn title_of(command: &str) -> String {
    command.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(TITLE_CHARS).collect()
}

/// The commands the agents wait for right now (they can go to the background).
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_held(session_id: Option<String>) -> Vec<HeldView> {
    let mut out: Vec<HeldView> = held()
        .lock()
        .map(|g| {
            g.iter()
                .filter(|(_, h)| session_id.as_deref().map(|s| s == h.session_id).unwrap_or(true))
                .map(|(rid, h)| HeldView {
                    req_id: rid.clone(),
                    session_id: h.session_id.clone(),
                    command: h.command.clone(),
                    title: title_of(&h.command),
                    started: h.started,
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.started.partial_cmp(&b.started).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// The kernel gave the held command `req_id` its job number `n` (gateway door .../jobs/adopt, called by the
/// frontend): its folder takes the job's name and the wait ends - the process is not touched. Fails, leaving the
/// command in front, when it already ended or the name is taken.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_release(req_id: String, n: u32) -> Result<String, String> {
    if n == 0 {
        return Err("no job number".into());
    }
    let g = held().lock().map_err(|_| "busy".to_string())?;
    let h = g.get(&req_id).ok_or_else(|| "this command is no longer running".to_string())?;
    if !group_alive(pid_of(&h.folder)) || h.folder.join("exit").exists() {
        return Err("the command ended before it was moved: its result is the call's own".into());
    }
    let dest = root().join(format!("{}-{}", session_part(&h.session_id), n));
    #[cfg(unix)]
    std::os::unix::fs::symlink(&h.folder, &dest).map_err(|e| format!("cannot name job j{}: {}", n, e))?;
    #[cfg(not(unix))]
    return Err("background jobs need macOS or Linux".into());
    let _ = fs::write(h.folder.join("title"), title_of(&h.command));
    let _ = fs::write(h.folder.join(SESSION_FILE), &h.session_id);
    let _ = h.release.send(n);
    Ok(format!("j{}", n))
}

// ---- the jobs on this machine ----------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct JobView {
    /// the folder's name under ~/.imperal-jobs (the handle for log / cancel)
    pub name: String,
    pub id: String,
    pub n: u32,
    pub session_part: String,
    /// the full session id when this app adopted it (it reports it); empty for the terminal's own jobs
    pub session_id: String,
    pub title: String,
    pub command: String,
    pub state: String,
    pub exit_code: Option<i32>,
    pub started: f64,
    pub reported: String,
    /// the raw poll output for a job this app reports (empty otherwise)
    pub poll: String,
}

fn prune(base: &Path) {
    let now = SystemTime::now();
    let old = |p: &Path| {
        fs::symlink_metadata(p)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs() > KEEP_SECS)
            .unwrap_or(false)
    };
    if let Ok(rd) = fs::read_dir(base) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if job_of_dir(&name).is_some() && p.join(REPORTED).exists() && old(&p.join(REPORTED)) {
                if let Ok(target) = fs::read_link(&p) {
                    let _ = fs::remove_dir_all(&target);
                    let _ = fs::remove_file(&p);
                } else {
                    let _ = fs::remove_dir_all(&p);
                }
            }
        }
    }
    // a waited-for folder left by a crash: nothing runs in it and it is old
    if let Ok(rd) = fs::read_dir(base.join(RUNS)) {
        for e in rd.flatten() {
            let p = e.path();
            if old(&p) && !group_alive(pid_of(&p)) {
                let linked = fs::read_dir(base)
                    .map(|rd| rd.flatten().any(|x| fs::read_link(x.path()).map(|t| t == p).unwrap_or(false)))
                    .unwrap_or(false);
                if !linked {
                    let _ = fs::remove_dir_all(&p);
                }
            }
        }
    }
}

/// Every job on this machine - this app's and the terminal's - with its state read now.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_scan() -> Vec<JobView> {
    static LAST_PRUNE: AtomicU64 = AtomicU64::new(0);
    let base = root();
    let now = now_secs() as u64;
    if now.saturating_sub(LAST_PRUNE.load(Ordering::Relaxed)) > 3600 {
        LAST_PRUNE.store(now, Ordering::Relaxed);
        prune(&base);
    }
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(&base) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some((part, n)) = job_of_dir(&name) else { continue };
        let p = e.path();
        if !p.join("pid").is_file() {
            continue;
        }
        let started = fs::metadata(p.join("pid"))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0);
        let reported = read_small(&p.join(REPORTED), 40).trim().to_string();
        let session_id = read_small(&p.join(SESSION_FILE), 400).trim().to_string();
        let (state, exit_code) = if reported.is_empty() { state_of(&p) } else { (reported.clone(), None) };
        let poll = if !session_id.is_empty() && reported.is_empty() { poll_output(&p) } else { String::new() };
        out.push(JobView {
            name,
            id: format!("j{}", n),
            n,
            session_part: part,
            session_id,
            title: read_small(&p.join("title"), 400).trim().to_string(),
            command: read_small(&p.join("cmd"), 2000).trim().to_string(),
            state,
            exit_code,
            started,
            reported,
            poll,
        });
    }
    out.sort_by(|a, b| b.started.partial_cmp(&a.started).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn job_path(name: &str) -> Result<PathBuf, String> {
    if job_of_dir(name).is_none() {
        return Err("not a job".into());
    }
    Ok(root().join(name))
}

/// The kernel took the job's end: nothing more to tell it.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_mark_reported(name: String, state: String) -> Result<(), String> {
    let p = job_path(&name)?;
    fs::write(p.join(REPORTED), if state.trim().is_empty() { "ended" } else { state.trim() }).map_err(|e| e.to_string())
}

/// sj.cancel_line: the mark first (the state then reads "cancelled", not "lost"), then the whole group.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_cancel(name: String) -> Result<String, String> {
    let p = job_path(&name)?;
    let pid = pid_of(&p);
    let _ = fs::write(p.join("cancel"), "");
    #[cfg(unix)]
    if signal_group(pid, libc::SIGTERM) {
        return Ok("cancel sent".into());
    }
    let _ = fs::remove_file(p.join("cancel"));
    Err("no such job is running".into())
}

/// Stop a command an agent waits for (and every process it started): the agent's call then returns with what it
/// printed and the stop.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_stop_held(req_id: String) -> Result<(), String> {
    let g = held().lock().map_err(|_| "busy".to_string())?;
    let h = g.get(&req_id).ok_or_else(|| "this command is no longer running".to_string())?;
    let _ = fs::write(h.folder.join("cancel"), "");
    #[cfg(unix)]
    if signal_group(pid_of(&h.folder), libc::SIGTERM) {
        return Ok(());
    }
    Err("the command could not be stopped".into())
}

/// Take an ended job off this computer's list (its folder and log go). A running job is refused: stop it first.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_forget(name: String) -> Result<(), String> {
    let p = job_path(&name)?;
    let (state, _) = state_of(&p);
    if state == "running" {
        return Err("the job is still running: stop it first".into());
    }
    if let Ok(target) = fs::read_link(&p) {
        // only a folder of our own runs is removed through the link
        if target.starts_with(root().join(RUNS)) {
            let _ = fs::remove_dir_all(&target);
        }
        fs::remove_file(&p).map_err(|e| e.to_string())
    } else {
        fs::remove_dir_all(&p).map_err(|e| e.to_string())
    }
}

/// The end of a job's output (16 kB, whole lines).
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_log(name: String) -> Result<String, String> {
    Ok(log_tail(&job_path(&name)?, 16_000))
}

#[derive(Serialize, Clone)]
pub struct RunningToolView {
    pub req_id: String,
    pub session_id: String,
    pub tool: String,
    pub what: String,
    pub started: f64,
}

/// The tools the agents run right now on this machine.
#[tauri::command(rename_all = "snake_case")]
pub fn jobs_running_tools() -> Vec<RunningToolView> {
    running_tools()
        .lock()
        .map(|g| {
            g.iter()
                .map(|(rid, (sid, tool, what, started))| RunningToolView {
                    req_id: rid.clone(),
                    session_id: sid.clone(),
                    tool: tool.clone(),
                    what: what.clone(),
                    started: *started,
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_match_the_sdk() {
        assert_eq!(session_part("ses_ab:c"), "ses_ab_c");
        assert_eq!(session_part(""), "_");
        assert_eq!(session_part("x-"), "x-_");
        assert_eq!(job_dir("ses_1", 3), "$HOME/.imperal-jobs/ses_1-3");
        assert_eq!(job_of_dir("ses_1-3"), Some(("ses_1".to_string(), 3)));
        assert_eq!(job_of_dir(".runs"), None);
        assert_eq!(job_of_dir("a-12345"), None);
        assert_eq!(sh_quote("it's"), "'it'\"'\"'s'");
        assert_eq!(sh_quote("abc"), "abc");
    }

    #[test]
    fn the_held_wrapper_writes_its_exit_code() {
        let h = held_command("exit 3", "/tmp/x y", "/bin/sh");
        assert_eq!(h, "/bin/sh -c 'exit 3'; c=$?; echo $c > '/tmp/x y'/exit; exit $c");
    }

    #[tokio::test]
    async fn a_waited_command_returns_its_output_and_code_and_leaves_nothing() {
        let out = run_held(".", "echo hi; echo oops 1>&2; exit 3", 30, "t-req-1", "t-ses").await.unwrap();
        assert_eq!(out["exit_code"], 3);
        let c = out["content"].as_str().unwrap();
        assert!(c.contains("hi") && c.contains("oops") && c.contains("[exit 3]"));
        assert!(jobs_held(None).iter().all(|h| h.req_id != "t-req-1"));
    }

    #[tokio::test]
    async fn released_command_runs_on_as_a_job() {
        let sid = format!("t-ses-{}", std::process::id());
        let task = tokio::spawn({
            let sid = sid.clone();
            async move { run_held(".", "echo start; sleep 2; echo end", 30, "t-req-2", &sid).await }
        });
        tokio::time::sleep(Duration::from_millis(400)).await;
        let n = 9000 + (std::process::id() % 900);
        let id = jobs_release("t-req-2".into(), n).unwrap();
        assert_eq!(id, format!("j{}", n));
        let out = task.await.unwrap().unwrap();
        assert_eq!(out["backgrounded"], true);
        let name = format!("{}-{}", session_part(&sid), n);
        let job = jobs_scan().into_iter().find(|j| j.name == name).unwrap();
        assert_eq!(job.state, "running");
        assert!(job.poll.contains("alive=1"));
        tokio::time::sleep(Duration::from_millis(2500)).await;
        let job = jobs_scan().into_iter().find(|j| j.name == name).unwrap();
        assert_eq!(job.state, "done");
        assert!(jobs_log(name.clone()).unwrap().contains("end"));
        // clean up the test's job
        let p = root().join(&name);
        if let Ok(t) = fs::read_link(&p) {
            let _ = fs::remove_dir_all(t);
        }
        let _ = fs::remove_file(p);
    }

    #[tokio::test]
    async fn the_person_stops_a_waited_command() {
        let task = tokio::spawn(async { run_held(".", "echo a; sleep 20; echo never", 30, "t-req-4", "t-ses").await });
        tokio::time::sleep(Duration::from_millis(400)).await;
        jobs_stop_held("t-req-4".into()).unwrap();
        let out = task.await.unwrap().unwrap();
        assert_eq!(out["ok"], false);
        assert_eq!(out["stopped_by_person"], true);
        assert!(!out["content"].as_str().unwrap().contains("never"));
    }

    #[tokio::test]
    async fn timeout_stops_the_whole_group() {
        let out = run_held(".", "sleep 30 & sleep 30; echo never", 1, "t-req-3", "t-ses").await.unwrap();
        assert_eq!(out["timed_out"], true);
        assert!(!out["content"].as_str().unwrap().contains("never"));
    }
}
