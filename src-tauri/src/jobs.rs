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
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const RUNS: &str = ".runs";
/// the end of the log a poll reads (the SDK's TAIL_CHARS)
const TAIL_CHARS: usize = 2000;
/// an ended job's folder stays this long: its log is what "show its output" reads
const KEEP_SECS: u64 = 14 * 24 * 3600;
const MARK: &str = "---imperal-job---";
const REPORTED: &str = "reported";
/// written by the desktop when it adopts a command: the full session id (the folder name holds a reduced one)
const SESSION_FILE: &str = "session";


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

fn normalize_cmd_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Match a held command returned by `tools-serve` (which only reports `{command, started}`)
/// back to the Desktop's active `(req_id, session_id)` tracked via `tool_started`.
pub fn match_held_session(command: &str) -> Option<(String, String)> {
    let needle = command.trim();
    if needle.is_empty() {
        return None;
    }
    let norm_needle = normalize_cmd_whitespace(needle);
    let g = running_tools().lock().ok()?;
    let mut bash_calls: Vec<(&String, &String, &String, f64)> = g
        .iter()
        .filter(|(_, (_, tool, _, _))| tool == "bash")
        .map(|(rid, (sid, _, what, started))| (rid, sid, what, *started))
        .collect();
    if bash_calls.is_empty() {
        return None;
    }
    bash_calls.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));
    let needle_prefix: String = needle.chars().take(200).collect();
    if let Some((rid, sid, _, _)) = bash_calls.iter().find(|(_, _, what, _)| {
        let w = what.trim();
        if w.is_empty() {
            return false;
        }
        if w == needle || w == needle_prefix {
            return true;
        }
        let norm_w = normalize_cmd_whitespace(w);
        if norm_w == norm_needle {
            return true;
        }
        // Only allow prefix matching when `what` hit the 200-char truncation cap in `tool_started`.
        what.chars().count() >= 200 && (needle.starts_with(w) || norm_needle.starts_with(&norm_w))
    }) {
        return Some(((*rid).clone(), (*sid).clone()));
    }
    None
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
/// Runs on a blocking worker thread so filesystem scans never stall the Tauri main/UI thread.
#[tauri::command(rename_all = "snake_case")]
pub async fn jobs_scan() -> Vec<JobView> {
    tauri::async_runtime::spawn_blocking(jobs_scan_sync)
        .await
        .unwrap_or_default()
}

fn jobs_scan_sync() -> Vec<JobView> {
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
pub async fn jobs_mark_reported(name: String, state: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = job_path(&name)?;
        fs::write(p.join(REPORTED), if state.trim().is_empty() { "ended" } else { state.trim() })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// sj.cancel_line: the mark first (the state then reads "cancelled", not "lost"), then the whole group.
#[tauri::command(rename_all = "snake_case")]
pub async fn jobs_cancel(name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = job_path(&name)?;
        let pid = pid_of(&p);
        let _ = fs::write(p.join("cancel"), "");
        #[cfg(unix)]
        if signal_group(pid, libc::SIGTERM) {
            return Ok("cancel sent".into());
        }
        let _ = fs::remove_file(p.join("cancel"));
        Err("no such job is running".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Take an ended job off this computer's list (its folder and log go). A running job is refused: stop it first.
#[tauri::command(rename_all = "snake_case")]
pub async fn jobs_forget(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The end of a job's output (16 kB, whole lines).
#[tauri::command(rename_all = "snake_case")]
pub async fn jobs_log(name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(log_tail(&job_path(&name)?, 16_000)))
        .await
        .map_err(|e| e.to_string())?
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
    fn match_held_session_finds_running_bash_and_clears_on_finish() {
        let req_id = "req_match_held_test_1";
        let sid = "coding-imp_u_test-r1-s1";
        let cmd = "pnpm   test --run   unit_marker_held_107";
        let args = serde_json::json!({ "command": cmd });
        tool_started(req_id, sid, "bash", &args);

        // Exact and whitespace-normalized commands resolve back to (req_id, session_id)
        let matched_exact = match_held_session(cmd);
        assert_eq!(matched_exact, Some((req_id.to_string(), sid.to_string())));

        let matched_norm = match_held_session("pnpm test --run unit_marker_held_107");
        assert_eq!(matched_norm, Some((req_id.to_string(), sid.to_string())));

        // Unrelated command returns None
        assert_eq!(match_held_session("echo totally_other_cmd_107"), None);

        // Non-bash tools are never matched as held shell commands
        let read_req = "req_match_held_read_2";
        tool_started(read_req, sid, "read_file", &serde_json::json!({ "path": "foo.ts" }));
        assert_eq!(match_held_session("foo.ts"), None);
        tool_finished(read_req);

        // Once the bash tool finishes, it is no longer matched
        tool_finished(req_id);
        assert_eq!(match_held_session(cmd), None);
    }

}
