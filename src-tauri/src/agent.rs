// Webbee Code Desktop — Native Local Coding Agent Engine
// Implements the Imperal Cloud coding-agent protocol (/v1/agent/sessions + SSE stream +
// reverse-channel local tool execution + ICNLI confirm_request handshakes) natively in Rust.

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, RwLock};
use tokio::task::JoinHandle;

use crate::keychain;
use crate::settings_store;
use crate::workspace;

const RESULT_MAX_BYTES: usize = 900 * 1024;
const RESULT_SHRINK_BYTES: usize = 48 * 1024;
const POST_RESULT_TIMEOUT_S: u64 = 30;
const CLIENT_VERSION: &str = "desktop-0.2.3";
/// What this client draws (frame pipeline spec v1 §D, kernel contract K2): the Guide inside the turn, proof labels
/// under the answer, late finals acked once.
const CLIENT_CAPABILITIES: &[&str] = &["answer_delta", "kernel_notes_field", "guide_inline", "proof_labels", "late_final"];
const LATE_FINAL_CAP: &str = "late_final";
const READ_VERBS: &[&str] = &["intel_sync_remote", "intel_sync_local"];
const IDLE_POLL_ACTIVE_MS: u64 = 3_000;
const IDLE_POLL_QUIET_MS: u64 = 10_000;
const IDLE_POLL_QUIET_AFTER_S: u64 = 60;
const IDLE_POLL_ERROR_MAX_MS: u64 = 60_000;

const BASH_TIMEOUT_DEFAULT_S: u64 = 120;
const BASH_TIMEOUT_MIN_S: u64 = 1;
const BASH_TIMEOUT_MAX_S: u64 = 600;

const PLAN_SAFE_TOOLS: &[&str] = &[
    "read_file",
    "list_dir",
    "glob",
    "grep_code",
    "grep",
    "repo_profile",
    "orient",
    "outline",
    "read_symbol",
];

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatAttachment {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub content_preview: Option<String>,
    #[serde(default)]
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileRef {
    pub file_id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StartTurnRequest {
    #[serde(default)]
    pub workspace_root: String,
    pub task: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub model_tier: Option<String>,
    #[serde(default)]
    pub marathon: Option<bool>,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub slot_id: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub attachments: Option<Vec<ChatAttachment>>,
    /// files from the file bus by number, sent as the gateway's attachments field (2761d1a)
    #[serde(default)]
    pub file_refs: Option<Vec<FileRef>>,
    #[serde(default)]
    pub gateway_url: Option<String>,
    #[serde(default)]
    pub kernel_notes: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StartTurnResponse {
    pub run_id: String,
    pub session_id: String,
    pub task_id: String,
    pub repo_key: String,
    pub workspace_root: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConfirmResponsePayload {
    pub approved: bool,
    pub consent_reply: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AttachSessionRequest {
    pub session_id: String,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub marathon: Option<bool>,
    #[serde(default)]
    pub gateway_url: Option<String>,
    #[serde(default)]
    pub last_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
}

struct ActiveRun {
    handle: JoinHandle<()>,
    gateway_url: String,
    token: String,
    mode: Arc<std::sync::RwLock<String>>,
}

fn active_runs() -> &'static Mutex<HashMap<String, ActiveRun>> {
    static RUNS: OnceLock<Mutex<HashMap<String, ActiveRun>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn run_endpoint(
    sid: &str,
    default_gw: &str,
    default_token: &str,
) -> (String, String, Option<Arc<std::sync::RwLock<String>>>) {
    if let Ok(runs) = active_runs().lock() {
        if let Some(run) = runs.get(sid) {
            return (
                run.gateway_url.clone(),
                run.token.clone(),
                Some(Arc::clone(&run.mode)),
            );
        }
    }
    (
        default_gw.trim_end_matches('/').to_string(),
        default_token.to_string(),
        None,
    )
}

fn idle_pollers() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static POLLERS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    POLLERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn pending_confirms() -> &'static Mutex<HashMap<String, oneshot::Sender<ConfirmResponsePayload>>> {
    static CONFIRMS: OnceLock<Mutex<HashMap<String, oneshot::Sender<ConfirmResponsePayload>>>> =
        OnceLock::new();
    CONFIRMS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct AbortTasksOnDrop {
    handles: Vec<JoinHandle<()>>,
}

impl AbortTasksOnDrop {
    fn new() -> Self {
        Self { handles: Vec::new() }
    }

    fn push(&mut self, h: JoinHandle<()>) {
        self.handles.retain(|t| !t.is_finished());
        self.handles.push(h);
    }
}

impl Drop for AbortTasksOnDrop {
    fn drop(&mut self) {
        for h in self.handles.drain(..) {
            h.abort();
        }
    }
}

/// This window's id for `X-Webbee-Instance` (gateway: one executor per session; a second window supersedes the
/// first). Stable for the process, so a reconnect is the same instance. Format `^[A-Za-z0-9._-]{3,64}$`.
fn instance_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| format!("wd-{}-{}", std::process::id(), &uuid::Uuid::new_v4().simple().to_string()[..12]))
}

fn final_ends_run(marathon: bool, stopped: bool) -> bool {
    !marathon || stopped
}

fn shown_late() -> &'static Mutex<std::collections::HashSet<String>> {
    static SHOWN: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    SHOWN.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// The inbox id of a late final read from the stream ("final.<its SSE id>"), "" when it is not a late one.
fn late_iid(frame: &Value) -> String {
    let late = frame.get("late").and_then(|v| v.as_bool()).unwrap_or(false);
    match (late, frame.get("_sse_id").and_then(|v| v.as_str())) {
        (true, Some(id)) if !id.is_empty() => format!("final.{}", id),
        _ => String::new(),
    }
}

/// True the first time a late answer is drawn in this process (from the stream or the inbox).
fn first_showing(iid: &str) -> bool {
    if iid.is_empty() {
        return true;
    }
    shown_late().lock().map(|mut s| s.insert(iid.to_string())).unwrap_or(true)
}

fn late_reader() -> String {
    format!("webbee-desktop:{}", std::process::id())
}

/// Pure helper (Gap #1, mirror of `webbee/src/webbee/consent.py`): read-only verbs without an app_id never ask.
fn is_read_verb_confirm(frame: &Value) -> bool {
    let app_id = frame.get("app_id").and_then(|v| v.as_str()).unwrap_or("").trim();
    let tool = frame.get("tool").and_then(|v| v.as_str()).unwrap_or("").trim();
    app_id.is_empty() && READ_VERBS.contains(&tool)
}

/// Pure helper (Gap #1): true when a `confirm_request` requires explicit human approval even in autopilot mode
/// (active strict proof mode, explicit strict/force_prompt/requires_human flags, a CONFIRM code, or level >= 2).
fn confirm_needs_human(frame: &Value, active_proof_mode: &str) -> bool {
    if active_proof_mode.eq_ignore_ascii_case("strict") {
        return true;
    }
    if frame
        .get("proof_mode")
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("strict"))
        .unwrap_or(false)
    {
        return true;
    }
    if frame.get("force_prompt").and_then(|v| v.as_bool()).unwrap_or(false)
        || frame.get("requires_human").and_then(|v| v.as_bool()).unwrap_or(false)
    {
        return true;
    }
    if frame
        .get("confirm_code")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
    {
        return true;
    }
    frame.get("level").and_then(|v| v.as_i64()).unwrap_or(0) >= 2
}

/// Pure helper (Gap #1): returns an immediate result for `confirm_request`, or `None` when the person must answer.
fn confirm_auto_decision(mode: &str, frame: &Value, active_proof_mode: &str) -> Option<Value> {
    if is_read_verb_confirm(frame) {
        return Some(json!({ "approved": true }));
    }
    if mode == "plan" {
        return Some(json!({ "approved": false, "reason": "plan_mode" }));
    }
    if mode == "autopilot" && !confirm_needs_human(frame, active_proof_mode) {
        return Some(json!({ "approved": true }));
    }
    None
}

/// Pure helper (Gap #1, mirror of `race_consent` in `webbee/src/webbee/consent.py`): an incoming own-turn frame
/// dismisses a pending local consent prompt unless it is a presence re-publish of the SAME `req_id` or a
/// queue/keepalive notification that does not resolve the park.
fn should_dismiss_confirm(active_req_id: &str, ftype: &str, frame: &Value) -> bool {
    if active_req_id.is_empty() {
        return false;
    }
    if matches!(ftype, "task_queued" | "task_dequeued" | "heartbeat" | "ping") {
        return false;
    }
    if ftype == "confirm_request" {
        let same_id = frame.get("req_id").and_then(|v| v.as_str()).unwrap_or("");
        return same_id != active_req_id;
    }
    true
}

/// Adaptive polling interval for the background idle inbox poller (Gap #3, mirror of `webbee/src/webbee/steer.py`).
fn idle_poll_delay_ms(quiet_for_s: u64, consecutive_errors: u32) -> u64 {
    if consecutive_errors > 0 {
        let shift = (consecutive_errors - 1).min(5);
        return IDLE_POLL_ACTIVE_MS
            .saturating_mul(1u64 << shift)
            .min(IDLE_POLL_ERROR_MAX_MS);
    }
    if quiet_for_s >= IDLE_POLL_QUIET_AFTER_S {
        IDLE_POLL_QUIET_MS
    } else {
        IDLE_POLL_ACTIVE_MS
    }
}

fn stop_idle_poller_internal(session_id: &str) -> bool {
    if let Ok(mut map) = idle_pollers().lock() {
        if let Some(handle) = map.remove(session_id) {
            handle.abort();
            return true;
        }
    }
    false
}

fn is_session_running(session_id: &str) -> bool {
    active_runs()
        .lock()
        .map(|runs| runs.contains_key(session_id))
        .unwrap_or(false)
}

async fn ack_late_final(client: &Client, gateway_url: &str, token: &str, session_id: &str, iid: &str) {
    let url = format!("{}/v1/agent/sessions/{}/pending-steer/ack", gateway_url.trim_end_matches('/'), session_id);
    let body = json!({ "iid": iid, "reader": late_reader(), "shown": "context" });
    let _ = post_gateway_json(client, &url, token, &body).await;
}

/// K2: a late answer of an earlier turn waiting in the session's inbox (kind "answered") is drawn once as a late
/// answer and acked -- never started as a new task. Also returns `(had_activity, attach_hint, fatal_status)`.
async fn poll_inbox_once(
    app: &AppHandle,
    client: &Client,
    gateway_url: &str,
    token: &str,
    session_id: &str,
) -> Result<(bool, Option<Value>, Option<u16>), String> {
    let url = format!(
        "{}/v1/agent/sessions/{}/pending-steer?ack=1&reader={}&caps={}",
        gateway_url.trim_end_matches('/'),
        session_id,
        late_reader(),
        LATE_FINAL_CAP
    );
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 || status == 404 {
        return Ok((false, None, Some(status)));
    }
    if status >= 400 {
        return Err(format!("pending-steer HTTP {}", status));
    }
    let got = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    let mut activity = false;
    for item in got.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        if item.get("kind").and_then(|v| v.as_str()) != Some("answered") {
            continue;
        }
        activity = true;
        let iid = item.get("iid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !iid.is_empty() {
            ack_late_final(client, gateway_url, token, session_id, &iid).await;
        }
        if first_showing(&iid) {
            let mut frame = item.clone();
            if let Some(obj) = frame.as_object_mut() {
                obj.insert("type".to_string(), Value::String("late_answer".to_string()));
                obj.insert("kind".to_string(), Value::String("late_answer".to_string()));
            }
            emit_agent_frame(app, frame, session_id);
        }
    }
    let attach = got.get("attach").filter(|v| !v.is_null()).cloned();
    Ok((activity, attach, None))
}

async fn drain_late_answers(app: &AppHandle, client: &Client, gateway_url: &str, token: &str, session_id: &str) {
    let _ = poll_inbox_once(app, client, gateway_url, token, session_id).await;
}

/// Gap #3: background idle poller per session. Runs while no active SSE turn is attached; delivers late finals
/// (`late_answer`) and emits `attach_hint` when the gateway reports an in-flight turn waiting to be attached.
fn spawn_idle_poller(
    app: AppHandle,
    client: Client,
    gateway_url: String,
    mut token: String,
    session_id: String,
) {
    stop_idle_poller_internal(&session_id);
    let sid = session_id.clone();
    let handle = tokio::spawn(async move {
        let mut last_activity = Instant::now();
        let mut consecutive_errors: u32 = 0;
        let mut last_attach_sig = String::new();
        let mut refreshed_after_401 = false;
        loop {
            let delay = idle_poll_delay_ms(last_activity.elapsed().as_secs(), consecutive_errors);
            tokio::time::sleep(Duration::from_millis(delay)).await;
            if is_session_running(&sid) {
                last_activity = Instant::now();
                consecutive_errors = 0;
                continue;
            }
            match poll_inbox_once(&app, &client, &gateway_url, &token, &sid).await {
                Ok((activity, attach, fatal)) => {
                    consecutive_errors = 0;
                    if fatal == Some(401) && !refreshed_after_401 {
                        refreshed_after_401 = true;
                        if let Ok(fresh) =
                            crate::keychain::refresh_credentials_if_needed(&gateway_url, true).await
                        {
                            if !fresh.access_token.trim().is_empty() {
                                token = fresh.access_token;
                                continue;
                            }
                        }
                    }
                    if fatal.is_some() {
                        break;
                    }
                    refreshed_after_401 = false;
                    if activity {
                        last_activity = Instant::now();
                    }
                    if let Some(hint) = attach {
                        let sig = hint.to_string();
                        if sig != last_attach_sig {
                            last_attach_sig = sig;
                            emit_agent_frame(
                                &app,
                                json!({
                                    "session_id": sid,
                                    "type": "attach_hint",
                                    "attach": hint,
                                }),
                                &sid,
                            );
                        }
                    } else {
                        last_attach_sig.clear();
                    }
                }
                Err(_) => {
                    consecutive_errors = consecutive_errors.saturating_add(1);
                }
            }
        }
        if let Ok(mut map) = idle_pollers().lock() {
            map.remove(&sid);
        }
    });
    if let Ok(mut map) = idle_pollers().lock() {
        map.insert(session_id, handle);
    }
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut cut = String::new();
    for ch in s.chars() {
        if cut.len() + ch.len_utf8() > max_bytes {
            break;
        }
        cut.push(ch);
    }
    cut
}

fn cap_result_payload_to(req_id: &str, mut result: Value, max_bytes: usize) -> Value {
    let wrapped = json!({ "req_id": req_id, "result": result });
    if wrapped.to_string().len() <= max_bytes {
        return wrapped;
    }
    let field_budget = max_bytes.saturating_sub(2048).max(2048);
    if let Some(obj) = result.as_object_mut() {
        for key in ["content", "stdout", "stderr", "output", "diff"] {
            if let Some(val_str) = obj.get(key).and_then(|v| v.as_str()).map(|s| s.to_string()) {
                if val_str.len() > field_budget / 2 || json!({ "req_id": req_id, "result": &obj }).to_string().len() > max_bytes {
                    let mut cut = truncate_utf8_bytes(&val_str, field_budget);
                    cut.push_str("\n\n[truncated by Webbee Desktop to fit gateway payload limit]");
                    obj.insert(key.to_string(), Value::String(cut));
                }
            }
        }
    }
    let candidate = json!({ "req_id": req_id, "result": result });
    if candidate.to_string().len() <= max_bytes {
        return candidate;
    }
    let ok = candidate
        .get("result")
        .and_then(|r| r.get("ok"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let preview = candidate
        .get("result")
        .and_then(|r| r.get("content"))
        .and_then(|v| v.as_str())
        .map(|s| truncate_utf8_bytes(s, max_bytes.saturating_sub(512).max(1024)))
        .unwrap_or_else(|| "[result truncated to fit gateway payload limit]".to_string());
    json!({
        "req_id": req_id,
        "result": {
            "ok": ok,
            "content": format!("{}\n\n[truncated by Webbee Desktop to fit gateway payload limit]", preview),
            "truncated": true
        }
    })
}

fn cap_result_payload(req_id: &str, result: Value) -> Value {
    cap_result_payload_to(req_id, result, RESULT_MAX_BYTES)
}

fn shrink_result_payload(payload: &Value) -> Value {
    let req_id = payload.get("req_id").and_then(|v| v.as_str()).unwrap_or("");
    let result = payload.get("result").cloned().unwrap_or_else(|| json!({}));
    cap_result_payload_to(req_id, result, RESULT_SHRINK_BYTES)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ResultDeliveryAction {
    Delivered,
    RetryTransient,
    RefreshAuthAndRetry,
    ShrinkPayloadAndRetry,
    Fatal,
}

fn classify_result_status(status: u16) -> ResultDeliveryAction {
    match status {
        200..=299 => ResultDeliveryAction::Delivered,
        401 => ResultDeliveryAction::RefreshAuthAndRetry,
        413 => ResultDeliveryAction::ShrinkPayloadAndRetry,
        408 | 425 | 429 | 500..=599 => ResultDeliveryAction::RetryTransient,
        _ => ResultDeliveryAction::Fatal,
    }
}

fn is_plan_safe_tool(tool: &str) -> bool {
    PLAN_SAFE_TOOLS.contains(&tool)
}

fn simple_glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None::<usize>, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Closed catalog of local tools executable by the embedded coding agent.
/// Every local tool executed by `execute_local_tool` MUST be a variant here;
/// orchestra room mutations (open / join / leave / order) are human-only UI
/// commands and must never be added to this enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalAgentTool {
    ReadFile,
    ListDir,
    Glob,
    GrepCode,
    WriteFile,
    AppendFile,
    EditFile,
    MultiEdit,
    Bash,
    RepoProfile,
    Outline,
    ReadSymbol,
}

pub const SUPPORTED_LOCAL_TOOLS: &[&str] = &[
    "read_file",
    "list_dir",
    "glob",
    "grep_code",
    "grep",
    "write_file",
    "append_file",
    "edit_file",
    "multi_edit",
    "bash",
    "repo_profile",
    "orient",
    "outline",
    "read_symbol",
];

impl LocalAgentTool {
    pub fn from_name(tool: &str) -> Option<Self> {
        match tool {
            "read_file" => Some(Self::ReadFile),
            "list_dir" => Some(Self::ListDir),
            "glob" => Some(Self::Glob),
            "grep_code" | "grep" => Some(Self::GrepCode),
            "write_file" => Some(Self::WriteFile),
            "append_file" => Some(Self::AppendFile),
            "edit_file" => Some(Self::EditFile),
            "multi_edit" => Some(Self::MultiEdit),
            "bash" => Some(Self::Bash),
            "repo_profile" | "orient" => Some(Self::RepoProfile),
            "outline" => Some(Self::Outline),
            "read_symbol" => Some(Self::ReadSymbol),
            _ => None,
        }
    }
}

/// The file path from whichever key the brain used - the same rule as the terminal webbee (tools.py `_rel`). Models
/// differ: Claude sends file_path / old_string, others other names (owner 12-13: the desktop agent "marathoned but
/// never changed a file" - every write came back "missing required argument: path"). Known keys first, then any
/// key that mentions path or file, else an error that names the keys we did get.
fn arg_path(args: &Value) -> Result<String, String> {
    const KEYS: [&str; 9] = ["path", "file_path", "filepath", "filename", "file", "target_file", "target_path", "target", "name"];
    for k in KEYS {
        if let Some(v) = args.get(k).and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                return Ok(v.to_string());
            }
        }
    }
    if let Some(obj) = args.as_object() {
        for (k, v) in obj {
            let kl = k.to_lowercase();
            if let Some(v) = v.as_str() {
                if !v.trim().is_empty() && (kl.contains("path") || kl.contains("file")) {
                    return Ok(v.to_string());
                }
            }
        }
    }
    let mut keys: Vec<String> = args.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    keys.sort();
    Err(format!("'path' argument is missing (got keys: {:?})", keys))
}

/// The first of `keys` that is present (the terminal's a.get("content", a.get("contents", ""))).
fn arg_text<'a>(args: &'a Value, keys: &[&str]) -> &'a str {
    for k in keys {
        if let Some(v) = args.get(*k).and_then(|v| v.as_str()) {
            return v;
        }
    }
    ""
}

/// true / "true" / "1" / "yes" (models send both forms).
fn arg_flag(args: &Value, key: &str) -> bool {
    match args.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => matches!(s.trim().to_lowercase().as_str(), "true" | "1" | "yes"),
        Some(Value::Number(n)) => n.as_i64() == Some(1),
        _ => false,
    }
}

/// A CRLF file stays CRLF: the brain's text gets the file's own line ends before it is matched or written.
fn file_eol(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn with_eol(text: &str, eol: &str) -> String {
    let unix = text.replace("\r\n", "\n");
    if eol == "\r\n" {
        unix.replace('\n', "\r\n")
    } else {
        unix
    }
}

/// What a write or an edit really changed, as a unified diff (owner 12-13: in the desktop "it is not seen when she
/// creates or edits files"): the lines before and after the changed block, capped so a huge file does not flood the
/// chat. The app counts +/- from it and shows it under the step.
pub fn change_diff(path: &str, before: &str, after: &str) -> String {
    const MAX_LINES: usize = 400;
    let b: Vec<&str> = before.lines().collect();
    let a: Vec<&str> = after.lines().collect();
    let mut p = 0;
    while p < b.len() && p < a.len() && b[p] == a[p] {
        p += 1;
    }
    let mut s = 0;
    while s < b.len() - p && s < a.len() - p && b[b.len() - 1 - s] == a[a.len() - 1 - s] {
        s += 1;
    }
    let removed = &b[p..b.len() - s];
    let added = &a[p..a.len() - s];
    let mut out = format!(
        "--- a/{path}\n+++ b/{path}\n@@ -{},{} +{},{} @@\n",
        p + 1,
        removed.len(),
        p + 1,
        added.len()
    );
    let total = removed.len() + added.len();
    for line in removed.iter().map(|l| format!("-{l}")).chain(added.iter().map(|l| format!("+{l}"))).take(MAX_LINES) {
        out.push_str(&line);
        out.push('\n');
    }
    if total > MAX_LINES {
        out.push_str(&format!("... {} more lines\n", total - MAX_LINES));
    }
    out
}

/// Where a changed file is (owner 12-13: "where exactly and in which branch; without git - which file and where"):
/// in a git repository its name, branch and path inside it; elsewhere the full path.
fn change_place(target: &std::path::Path) -> Value {
    let abs = target.to_string_lossy().to_string();
    let root = workspace::find_repo_root(target.parent().unwrap_or(target));
    if root.join(".git").exists() {
        let canon = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
        let rel = canon
            .strip_prefix(&root)
            .map(|r| r.to_string_lossy().to_string())
            .unwrap_or_else(|_| abs.clone());
        json!({
            "path": abs,
            "repo": root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            "repo_root": root.to_string_lossy(),
            "rel": rel,
            "branch": workspace::git_branch_for(&root),
        })
    } else {
        json!({ "path": abs })
    }
}

/// A number argument as the terminal webbee takes it (`int(a.get(...))`): a JSON number or a number written as
/// text ("59"). Models often send numbers as strings; before, the desktop ignored them and read the whole file while
/// the kernel counted the window it asked for (owner 12-14, Ignat: "lines 1-59" asked, "1-260" returned).
fn arg_num(args: &Value, key: &str) -> Option<u64> {
    match args.get(key)? {
        Value::Number(n) => n.as_u64().or_else(|| n.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64)),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| *f >= 0.0).map(|f| f as u64),
        _ => None,
    }
}

/// The declarations of a code file, line by line - the terminal webbee's outline for any language, read by the line's
/// first words (no parser): what a part is called and where it starts. Top-level and one level in.
fn outline_parts(text: &str) -> Vec<(usize, usize, String, String)> {
    const KEYS: [&str; 34] = [
        "export default async function ", "export default function ", "export async function ", "export function ",
        "export const ", "export let ", "export class ", "export interface ", "export type ", "export enum ",
        "async function ", "function ", "class ", "interface ", "type ", "enum ", "const ", "let ",
        "async def ", "def ", "pub(crate) async fn ", "pub(crate) fn ", "pub async fn ", "pub fn ", "async fn ", "fn ",
        "pub struct ", "struct ", "pub enum ", "pub trait ", "trait ", "impl ", "func ", "module ",
    ];
    let mut out = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let indent = line.len() - line.trim_start().len();
        if indent > 4 {
            continue;
        }
        let t = line.trim_start();
        for k in KEYS {
            if let Some(rest) = t.strip_prefix(k) {
                let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$').collect();
                if name.is_empty() && !k.starts_with("impl") {
                    break;
                }
                let name = if name.is_empty() { rest.chars().take(40).collect() } else { name };
                out.push((i + 1, indent, name, k.trim().to_string()));
                break;
            }
        }
    }
    out
}

/// A numbered window of lines, the way read_file shows them
fn numbered(lines: &[&str], from: usize, to: usize) -> String {
    let mut s = String::new();
    for (i, l) in lines[from - 1..to].iter().enumerate() {
        s.push_str(&format!("{:>6}\t{}\n", from + i, l));
    }
    s
}

pub fn execute_local_tool(workspace_root: &str, tool: &str, args: &Value) -> Value {
    let Some(kind) = LocalAgentTool::from_name(tool) else {
        return json!({
            "ok": false,
            "content": format!("unsupported local tool in desktop agent: {}", tool)
        });
    };
    match kind {
        LocalAgentTool::ReadFile => {
            let path_owned = match arg_path(args) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let path = path_owned.as_str();
            let target = match workspace::resolve_within_workspace(workspace_root, path) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let raw = match fs::read(&target) {
                Ok(b) => b,
                Err(e) => return json!({ "ok": false, "content": format!("read failed: {}", e) }),
            };
            let sample = raw.len().min(4096);
            if raw[..sample].contains(&0) {
                return json!({ "ok": false, "content": format!("binary file ({} bytes)", raw.len()) });
            }
            let text = String::from_utf8_lossy(&raw);
            let lines: Vec<&str> = text.lines().collect();
            let total = lines.len();
            let offset = arg_num(args, "offset").map(|n| n.saturating_sub(1) as usize).unwrap_or(0);
            let limit = arg_num(args, "limit").filter(|n| *n > 0).map(|n| n as usize).unwrap_or(400);
            let start = offset.min(total);
            let end = (start + limit).min(total);
            let mut out = format!("File: {} ({} lines total, showing {}-{})\n", path, total, start + 1, end);
            for (idx, line) in lines[start..end].iter().enumerate() {
                out.push_str(&format!("{:>5}| {}\n", start + idx + 1, line));
            }
            json!({ "ok": true, "content": out })
        }

        LocalAgentTool::ListDir => {
            let rel = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let depth = arg_num(args, "depth").unwrap_or(1).clamp(1, 3) as usize;
            let target = match workspace::resolve_within_workspace(workspace_root, rel) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let mut lines = Vec::new();
            collect_dir_listing(&target, &target, depth, 0, &mut lines);
            json!({ "ok": true, "content": lines.join("\n") })
        }

        LocalAgentTool::Glob => {
            let pattern = args.get("pattern").and_then(|v| v.as_str()).unwrap_or("*");
            let all = workspace::build_tree_snapshot(Path::new(workspace_root), 1500);
            let norm_pat = pattern.replace("**/", "*");
            let matched: Vec<String> = all
                .into_iter()
                .filter(|p| simple_glob_match(&norm_pat, p) || simple_glob_match(pattern, p))
                .take(200)
                .collect();
            json!({
                "ok": true,
                "content": if matched.is_empty() { "(no matches)".to_string() } else { matched.join("\n") }
            })
        }

        LocalAgentTool::GrepCode => {
            let pattern = args.get("pattern").and_then(|v| v.as_str()).unwrap_or("");
            if pattern.is_empty() {
                return json!({ "ok": false, "content": "missing required argument: pattern" });
            }
            let max_results = arg_num(args, "k").unwrap_or(50) as usize;
            match workspace::search_in_workspace_sync(workspace_root, pattern, false, max_results) {
                Ok(matches) => {
                    if matches.is_empty() {
                        json!({ "ok": true, "content": "(no matches)" })
                    } else {
                        let out: Vec<String> = matches
                            .into_iter()
                            .map(|m| format!("{}:{}: {}", m.rel_path, m.line, m.text))
                            .collect();
                        json!({ "ok": true, "content": out.join("\n") })
                    }
                }
                Err(e) => json!({ "ok": false, "content": e }),
            }
        }

        LocalAgentTool::WriteFile => {
            let path_owned = match arg_path(args) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let path = path_owned.as_str();
            let target = match workspace::resolve_within_workspace(workspace_root, path) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            if let Some(parent) = target.parent() {
                if let Err(e) = fs::create_dir_all(parent) {
                    return json!({ "ok": false, "content": format!("mkdir failed: {}", e) });
                }
            }
            // an existing CRLF file stays CRLF
            let before = fs::read_to_string(&target).unwrap_or_default();
            let eol = if before.is_empty() { "\n" } else { file_eol(&before) };
            let content = with_eol(arg_text(args, &["content", "contents"]), eol);
            match fs::write(&target, &content) {
                Ok(_) => json!({
                    "ok": true,
                    "content": format!("wrote {} ({} bytes)", path, content.len()),
                    "diff": change_diff(path, &before, &content),
                    "place": change_place(&target)
                }),
                Err(e) => json!({ "ok": false, "content": format!("write failed: {}", e) }),
            }
        }

        LocalAgentTool::AppendFile => {
            let path_owned = match arg_path(args) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let path = path_owned.as_str();
            let content = arg_text(args, &["content", "text"]);
            let target = match workspace::resolve_within_workspace(workspace_root, path) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let exists_nonempty = fs::metadata(&target).map(|m| m.len() > 0).unwrap_or(false);
            match OpenOptions::new().create(true).append(true).open(&target) {
                Ok(mut f) => {
                    if exists_nonempty {
                        let _ = f.write_all(b"\n");
                    }
                    match f.write_all(content.as_bytes()) {
                        Ok(_) => {
                            let added: String = content.lines().map(|l| format!("+{l}\n")).take(400).collect();
                            json!({
                                "ok": true,
                                "content": format!("appended {} bytes to {}", content.len(), path),
                                "diff": format!("--- a/{path}\n+++ b/{path}\n@@ appended @@\n{added}"),
                                "place": change_place(&target)
                            })
                        }
                        Err(e) => json!({ "ok": false, "content": format!("append failed: {}", e) }),
                    }
                }
                Err(e) => json!({ "ok": false, "content": format!("open failed: {}", e) }),
            }
        }

        LocalAgentTool::EditFile => {
            let path_owned = match arg_path(args) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let path = path_owned.as_str();
            let old_raw = arg_text(args, &["old", "old_string"]);
            let new_raw = arg_text(args, &["new", "new_string"]);
            let replace_all = arg_flag(args, "replace_all");
            if old_raw.is_empty() {
                return json!({ "ok": false, "content": "edit_file requires 'old' (the text to replace)" });
            }
            let target = match workspace::resolve_within_workspace(workspace_root, path) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let current = match fs::read_to_string(&target) {
                Ok(s) => s,
                Err(e) => return json!({ "ok": false, "content": format!("read failed: {}", e) }),
            };
            let eol = file_eol(&current);
            let old_s = with_eol(old_raw, eol);
            let new_s = with_eol(new_raw, eol);
            let (old, new) = (old_s.as_str(), new_s.as_str());
            let count = current.matches(old).count();
            if count == 0 {
                return json!({ "ok": false, "content": format!("old text not found in {}", path) });
            }
            if count > 1 && !replace_all {
                return json!({
                    "ok": false,
                    "content": format!("old text matched {} times in {} (provide more context or replace_all=true)", count, path)
                });
            }
            let updated = if replace_all {
                current.replace(old, new)
            } else {
                current.replacen(old, new, 1)
            };
            match fs::write(&target, &updated) {
                Ok(_) => {
                    let diff = change_diff(path, &current, &updated);
                    json!({
                        "ok": true,
                        "content": format!("edited {} ({} replacement(s))", path, if replace_all { count } else { 1 }),
                        "diff": diff,
                        "place": change_place(&target)
                    })
                }
                Err(e) => json!({ "ok": false, "content": format!("write failed: {}", e) }),
            }
        }

        LocalAgentTool::MultiEdit => {
            let edits = match args.get("edits").and_then(|v| v.as_array()) {
                Some(arr) if !arr.is_empty() => arr,
                _ => return json!({ "ok": false, "content": "missing non-empty edits array" }),
            };
            let mut validated = Vec::new();
            // one file for the whole batch (Claude's MultiEdit: file_path + edits) or a path per edit
            let batch_path = arg_path(args).ok();
            for item in edits {
                let path_owned = match arg_path(item).ok().or_else(|| batch_path.clone()) {
                    Some(p) => p,
                    None => return json!({ "ok": false, "content": "multi_edit: an edit has no path" }),
                };
                let path = path_owned.as_str();
                let old_raw = arg_text(item, &["old", "old_string"]);
                let new_raw = arg_text(item, &["new", "new_string"]);
                if old_raw.is_empty() {
                    return json!({ "ok": false, "content": format!("edit for {}: 'old' is required", path) });
                }
                let target = match workspace::resolve_within_workspace(workspace_root, path) {
                    Ok(p) => p,
                    Err(e) => return json!({ "ok": false, "content": e }),
                };
                let current = match fs::read_to_string(&target) {
                    Ok(s) => s,
                    Err(e) => return json!({ "ok": false, "content": format!("read {}: {}", path, e) }),
                };
                let eol = file_eol(&current);
                let (old_s, new_s) = (with_eol(old_raw, eol), with_eol(new_raw, eol));
                let (old, new) = (old_s.as_str(), new_s.as_str());
                if current.matches(old).count() != 1 {
                    return json!({
                        "ok": false,
                        "content": format!("edit for {} did not match exactly once", path)
                    });
                }
                validated.push((path.to_string(), target, old.to_string(), new.to_string()));
            }
            let mut applied = 0usize;
            // each file's text before the batch, for one diff per file
            let mut firsts: Vec<(String, std::path::PathBuf, String)> = Vec::new();
            for (path, target, old, new) in validated {
                let current = match fs::read_to_string(&target) {
                    Ok(s) => s,
                    Err(e) => return json!({ "ok": false, "content": format!("re-read {}: {}", path, e) }),
                };
                if !firsts.iter().any(|(p, _, _)| *p == path) {
                    firsts.push((path.clone(), target.clone(), current.clone()));
                }
                let updated = current.replacen(&old, &new, 1);
                if let Err(e) = fs::write(&target, updated) {
                    return json!({ "ok": false, "content": format!("write {}: {}", path, e) });
                }
                applied += 1;
            }
            let diff: String = firsts
                .iter()
                .map(|(p, t, before)| change_diff(p, before, &fs::read_to_string(t).unwrap_or_default()))
                .collect();
            let places: Vec<Value> = firsts.iter().map(|(_, t, _)| change_place(t)).collect();
            json!({ "ok": true, "content": format!("applied {} edits cleanly", applied), "diff": diff, "places": places })
        }

        LocalAgentTool::Bash => {
            let command = args.get("command").and_then(|v| v.as_str()).unwrap_or("");
            if command.trim().is_empty() {
                return json!({ "ok": false, "content": "missing required argument: command" });
            }
            let (shell, flag) = bash_shell();
            let mut proc_cmd = Command::new(shell);
            proc_cmd
                .arg(flag)
                .arg(command)
                .current_dir(workspace_root)
                .env("PYTHONUTF8", "1");
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                // CREATE_NO_WINDOW: prevents flashing console popups on Windows GUI builds
                proc_cmd.creation_flags(0x0800_0000);
            }
            match proc_cmd.output() {
                Ok(out) => bash_result(out),
                Err(e) => json!({ "ok": false, "content": format!("failed to spawn shell: {}", e) }),
            }
        }

        LocalAgentTool::Outline | LocalAgentTool::ReadSymbol => {
            let path_owned = match arg_path(args) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let path = path_owned.as_str();
            let target = match workspace::resolve_within_workspace(workspace_root, path) {
                Ok(p) => p,
                Err(e) => return json!({ "ok": false, "content": e }),
            };
            let text = match fs::read_to_string(&target) {
                Ok(t) => t,
                Err(e) => return json!({ "ok": false, "content": format!("cannot read {}: {}", path, e) }),
            };
            let lines: Vec<&str> = text.lines().collect();
            let total = lines.len();
            let parts = outline_parts(&text);
            if matches!(LocalAgentTool::from_name(tool), Some(LocalAgentTool::Outline)) {
                let body: String = parts
                    .iter()
                    .map(|(ln, ind, name, kind)| format!("L{}{} {} {}\n", ln, " ".repeat(*ind / 2), kind, name))
                    .collect();
                return json!({
                    "ok": true,
                    "content": format!("{} ({} lines) - {} parts\n{}", path, total, parts.len(), if body.is_empty() { "(no declarations found - read it with read_file)".to_string() } else { body })
                });
            }
            // read_symbol: "L120-180" / "L120" is a line window; otherwise the part with that name
            let name = arg_text(args, &["name", "symbol"]).trim().to_string();
            let window = name.strip_prefix('L').or_else(|| name.strip_prefix('l')).and_then(|r| {
                let mut it = r.splitn(2, '-');
                let a = it.next()?.trim().parse::<usize>().ok()?;
                let b = it.next().map(|x| x.trim().parse::<usize>().ok()).unwrap_or(Some(a + 60))?;
                Some((a, b))
            });
            let (from, to, label) = if let Some((a, b)) = window {
                (a.max(1).min(total.max(1)), b.max(a).min(total.max(1)), format!("lines {}-{}", a, b))
            } else {
                let found = parts.iter().position(|p| p.2 == name).or_else(|| parts.iter().position(|p| p.2.eq_ignore_ascii_case(&name)));
                let Some(i) = found else {
                    return json!({ "ok": false, "content": format!("read_symbol: no part named '{}' in {} -- outline(path) lists them", name, path) });
                };
                let (start, indent, _, _) = parts[i];
                let next = parts[i + 1..].iter().find(|p| p.1 <= indent).map(|p| p.0 - 1).unwrap_or(total);
                let end = next.min(start + 400).max(start);
                (start, end, name.clone())
            };
            if total == 0 {
                return json!({ "ok": true, "content": format!("{} is empty", path) });
            }
            json!({
                "ok": true,
                "content": format!("{} - {} (showing {}-{} of {})\n{}", path, label, from, to, total, numbered(&lines, from, to)),
                "shown_from": from,
                "shown_to": to,
                "total_lines": total
            })
        }

        LocalAgentTool::RepoProfile => {
            let root = workspace::find_repo_root(Path::new(workspace_root));
            let repo_key = workspace::compute_repo_key(&root);
            let verify_cmd = workspace::detect_verify_cmd(&root);
            let tree = workspace::build_tree_snapshot(Path::new(workspace_root), 120);
            json!({
                "ok": true,
                "content": format!(
                    "repo_root: {}\nrepo_key: {}\nverify_cmd: {}\nfiles ({}):\n{}",
                    root.to_string_lossy(),
                    repo_key,
                    if verify_cmd.is_empty() { "(none detected)" } else { &verify_cmd },
                    tree.len(),
                    tree.join("\n")
                )
            })
        }
    }
}

fn bash_shell() -> (&'static str, &'static str) {
    if cfg!(target_os = "windows") {
        ("cmd", "/C")
    } else if Path::new("/bin/bash").exists() {
        ("/bin/bash", "-lc")
    } else {
        ("/bin/sh", "-c")
    }
}

fn bash_timeout_secs(args: &Value) -> u64 {
    let raw = args
        .get("timeout_s")
        .or_else(|| args.get("timeout"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_i64().map(|n| n.max(0) as u64))
                .or_else(|| {
                    v.as_f64().map(|f| {
                        if f.is_finite() && f > 0.0 {
                            f.ceil() as u64
                        } else {
                            0
                        }
                    })
                })
        });
    match raw {
        None => BASH_TIMEOUT_DEFAULT_S,
        Some(n) => n.clamp(BASH_TIMEOUT_MIN_S, BASH_TIMEOUT_MAX_S),
    }
}

fn bash_result(out: std::process::Output) -> Value {
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let code = out.status.code().unwrap_or(-1);
    let mut combined = String::new();
    if !stdout.is_empty() {
        combined.push_str(&stdout);
    }
    if !stderr.is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    if combined.trim().is_empty() {
        combined = format!("(exit {})", code);
    } else if code != 0 {
        combined.push_str(&format!("\n[exit {}]", code));
    }
    json!({ "ok": out.status.success(), "content": combined, "exit_code": code })
}

struct KillGroupOnDrop {
    #[cfg(unix)]
    pgid: Option<libc::pid_t>,
}

impl KillGroupOnDrop {
    fn new(pid: Option<u32>) -> Self {
        #[cfg(unix)]
        {
            let pgid = pid.and_then(|p| i32::try_from(p).ok()).filter(|&p| p > 0);
            Self { pgid }
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
            Self {}
        }
    }

    fn disarm(&mut self) {
        #[cfg(unix)]
        {
            self.pgid = None;
        }
    }
}

impl Drop for KillGroupOnDrop {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid.take() {
            unsafe {
                libc::kill(-pgid, libc::SIGKILL);
            }
        }
    }
}

async fn run_bash_async(workspace_root: &str, args: &Value) -> Value {
    let command = args.get("command").and_then(|v| v.as_str()).unwrap_or("");
    if command.trim().is_empty() {
        return json!({ "ok": false, "content": "missing required argument: command" });
    }
    let timeout_s = bash_timeout_secs(args);
    let (shell, flag) = bash_shell();
    let mut proc_cmd = tokio::process::Command::new(shell);
    proc_cmd
        .arg(flag)
        .arg(command)
        .current_dir(workspace_root)
        .env("PYTHONUTF8", "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        proc_cmd.process_group(0);
    }
    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW: prevents flashing console popups on Windows GUI builds
        proc_cmd.creation_flags(0x0800_0000);
    }

    let child = match proc_cmd.spawn() {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "content": format!("failed to spawn shell: {}", e) }),
    };

    let mut kill_guard = KillGroupOnDrop::new(child.id());
    match tokio::time::timeout(Duration::from_secs(timeout_s), child.wait_with_output()).await {
        Ok(Ok(out)) => {
            kill_guard.disarm();
            bash_result(out)
        }
        Ok(Err(e)) => {
            drop(kill_guard);
            json!({ "ok": false, "content": format!("failed to wait on shell: {}", e) })
        }
        Err(_) => {
            drop(kill_guard);
            json!({
                "ok": false,
                "content": format!("command timed out after {}s", timeout_s),
                "exit_code": -1,
                "timed_out": true
            })
        }
    }
}

fn collect_dir_listing(
    root: &Path,
    dir: &Path,
    max_depth: usize,
    depth: usize,
    out: &mut Vec<String>,
) {
    if depth >= max_depth || out.len() >= 300 {
        return;
    }
    let mut entries: Vec<_> = match fs::read_dir(dir) {
        Ok(rd) => rd.filter_map(|e| e.ok()).collect(),
        Err(_) => return,
    };
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if out.len() >= 300 {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" {
            continue;
        }
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .to_string();
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        if is_dir {
            out.push(format!("{}/", rel));
            collect_dir_listing(root, &path, max_depth, depth + 1, out);
        } else {
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            out.push(format!("{} ({} B)", rel, size));
        }
    }
}

async fn post_gateway_json_with_timeout(
    client: &Client,
    url: &str,
    token: &str,
    body: &Value,
    timeout_s: u64,
) -> Result<(u16, Value), String> {
    let resp = client
        .post(url)
        .timeout(Duration::from_secs(timeout_s))
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("X-Webbee-Instance", instance_id())
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?;
    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    Ok((status, val))
}

async fn post_gateway_json(
    client: &Client,
    url: &str,
    token: &str,
    body: &Value,
) -> Result<(u16, Value), String> {
    post_gateway_json_with_timeout(client, url, token, body, POST_RESULT_TIMEOUT_S).await
}

async fn resolve_imperal_id(
    client: &Client,
    gateway_url: &str,
    token: &str,
    cached_uid: Option<String>,
) -> Result<String, String> {
    if let Some(uid) = cached_uid {
        if !uid.trim().is_empty() {
            return Ok(uid);
        }
    }
    let url = format!("{}/v1/auth/me", gateway_url.trim_end_matches('/'));
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Failed to reach /v1/auth/me: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Auth check failed with HTTP {}", resp.status()));
    }
    let me: Value = resp.json().await.map_err(|e| e.to_string())?;
    let uid = me
        .get("imperal_id")
        .or_else(|| me.get("user_id"))
        .or_else(|| me.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if uid.is_empty() {
        Err("Unable to resolve imperal_id from /v1/auth/me".to_string())
    } else {
        Ok(uid)
    }
}

/// One row of the repositories map the kernel reads (coding_context["checkouts"], kernel ef53ca12, the same form as
/// the terminal webbee 71d6d06): every git checkout in the working folder - each repository first, then its worktree
/// copies - so the model sees where the real repository is and which folders are copies on other branches (owner
/// 12-14: Ignat's agent stalled on twins of files in .scratch worktrees).
fn parse_worktrees(porcelain: &str, ws: &Path) -> Vec<Value> {
    let mut rows: Vec<Value> = Vec::new();
    let mut main_rel: Option<String> = None;
    for block in porcelain.split("\n\n") {
        let mut path = None;
        let mut head = String::new();
        let mut branch: Option<String> = None;
        let mut detached = false;
        for line in block.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = Some(p.to_string());
            } else if let Some(h) = line.strip_prefix("HEAD ") {
                head = h.chars().take(8).collect();
            } else if let Some(b) = line.strip_prefix("branch ") {
                branch = Some(b.trim_start_matches("refs/heads/").to_string());
            } else if line.trim() == "detached" {
                detached = true;
            }
        }
        let Some(abs) = path else { continue };
        let abs_path = Path::new(&abs);
        let rel = match abs_path.strip_prefix(ws) {
            Ok(r) if r.as_os_str().is_empty() => ".".to_string(),
            Ok(r) => r.to_string_lossy().to_string(),
            Err(_) => abs.clone(),
        };
        let mut row = json!({ "path": rel, "branch": branch, "head": head, "detached": detached });
        match &main_rel {
            None => main_rel = Some(row["path"].as_str().unwrap_or(".").to_string()),
            Some(m) => {
                row["worktree_of"] = Value::String(m.clone());
            }
        }
        rows.push(row);
    }
    rows
}

/// The working folder's checkouts: its own repository when the folder is one, else the repositories inside it (3
/// levels deep, node_modules and hidden folders skipped). At most 40 rows; a row with a field over 300 chars is
/// dropped (the kernel would drop it anyway).
pub(crate) fn collect_checkouts(workspace_root: &str) -> Vec<Value> {
    let ws = fs::canonicalize(workspace_root).unwrap_or_else(|_| Path::new(workspace_root).to_path_buf());
    let list = |dir: &Path| -> Vec<Value> {
        crate::workspace::hidden_command("git")
            .args(["worktree", "list", "--porcelain"])
            .current_dir(dir)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| parse_worktrees(&String::from_utf8_lossy(&o.stdout), &ws))
            .unwrap_or_default()
    };
    let mut rows: Vec<Value> = Vec::new();
    if ws.join(".git").exists() {
        rows = list(&ws);
    } else {
        let mut stack = vec![(ws.clone(), 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if depth > 3 || rows.len() >= 40 {
                continue;
            }
            let git = dir.join(".git");
            if dir != ws && git.is_dir() {
                for r in list(&dir) {
                    let p = r["path"].as_str().unwrap_or("").to_string();
                    if !rows.iter().any(|x| x["path"].as_str() == Some(p.as_str())) {
                        rows.push(r);
                    }
                }
                continue;
            }
            if let Ok(rd) = fs::read_dir(&dir) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    if name == "node_modules" || (name.starts_with('.') && name != ".scratch") {
                        continue;
                    }
                    if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        stack.push((e.path(), depth + 1));
                    }
                }
            }
        }
    }
    rows.retain(|r| {
        ["path", "branch", "worktree_of"].iter().all(|k| r[*k].as_str().map(|v| v.len() <= 300).unwrap_or(true))
    });
    rows.truncate(40);
    rows
}

fn build_coding_context_json(
    workspace_root: &str,
    mode: &str,
    model_tier: &str,
    kernel_notes: bool,
) -> Value {
    let root_path = workspace::find_repo_root(Path::new(workspace_root));
    let repo_key = workspace::compute_repo_key(&root_path);
    let git_status = crate::workspace::hidden_command("git")
        .args(["status", "-sb"])
        .current_dir(workspace_root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let tree = workspace::build_tree_snapshot(Path::new(workspace_root), 200);
    let client_os = match std::env::consts::OS {
        "macos" => "Darwin",
        "windows" => "Windows",
        _ => "Linux",
    };

    let mut ctx = json!({
        "cwd": workspace_root,
        "git": git_status,
        "tree": tree.join("\n"),
        "repo_key": repo_key,
        "repo_root": root_path.to_string_lossy().to_string(),
        "checkouts": collect_checkouts(workspace_root),
        "client_os": client_os,
        "client_version": CLIENT_VERSION,
        "client_capabilities": CLIENT_CAPABILITIES,
        // the local tools this client runs - the kernel offers the model only these (owner 12-14: read_symbol came
        // to the desktop, which did not have it: "unsupported local tool")
        "client_tools": SUPPORTED_LOCAL_TOOLS,
        "mode": mode,
    });

    if let Some(obj) = ctx.as_object_mut() {
        if !model_tier.trim().is_empty() {
            obj.insert("model_tier".to_string(), Value::String(model_tier.to_string()));
        }
        if kernel_notes {
            obj.insert("kernel_notes".to_string(), Value::Bool(true));
        }
        // spec v1 C5: the project's own check rides every turn (the Guide picks the turn's shape, not the client)
        let verify_cmd = workspace::detect_verify_cmd(&root_path);
        obj.insert("verify_cmd".to_string(), Value::String(verify_cmd));
    }

    ctx
}

async fn post_result_with_retry(
    client: &Client,
    gateway_url: &str,
    token: &str,
    session_id: &str,
    payload: &Value,
) -> Result<(), String> {
    let url = format!(
        "{}/v1/agent/sessions/{}/result",
        gateway_url.trim_end_matches('/'),
        session_id
    );
    let mut active_token = active_runs()
        .lock()
        .ok()
        .and_then(|runs| runs.get(session_id).map(|r| r.token.clone()))
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| token.to_string());
    let mut current_payload = payload.clone();
    let mut refreshed_auth = false;
    let mut shrunk_payload = false;
    let delays = [0u64, 500, 1500, 3000, 5000, 8000];
    let mut last_err = String::from("delivery failed");

    for attempt in 0..delays.len() {
        let delay_ms = delays[attempt];
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        match post_gateway_json_with_timeout(
            client,
            &url,
            &active_token,
            &current_payload,
            POST_RESULT_TIMEOUT_S,
        )
        .await
        {
            Ok((status, body)) => match classify_result_status(status) {
                ResultDeliveryAction::Delivered => return Ok(()),
                ResultDeliveryAction::RefreshAuthAndRetry if !refreshed_auth => {
                    refreshed_auth = true;
                    last_err = format!("HTTP {}", status);
                    if let Ok(fresh) =
                        crate::keychain::refresh_credentials_if_needed(gateway_url, true).await
                    {
                        if !fresh.access_token.trim().is_empty() {
                            active_token = fresh.access_token;
                            if let Ok(mut runs) = active_runs().lock() {
                                if let Some(run) = runs.get_mut(session_id) {
                                    run.token = active_token.clone();
                                }
                            }
                            // Immediately retry with the refreshed token without consuming extra backoff
                            if let Ok((s2, _)) = post_gateway_json_with_timeout(
                                client,
                                &url,
                                &active_token,
                                &current_payload,
                                POST_RESULT_TIMEOUT_S,
                            )
                            .await
                            {
                                if (200..300).contains(&s2) {
                                    return Ok(());
                                }
                                last_err = format!("HTTP {} after token refresh", s2);
                            }
                        }
                    }
                }
                ResultDeliveryAction::ShrinkPayloadAndRetry if !shrunk_payload => {
                    shrunk_payload = true;
                    last_err = format!("HTTP {} payload too large", status);
                    current_payload = shrink_result_payload(&current_payload);
                    if let Ok((s2, _)) = post_gateway_json_with_timeout(
                        client,
                        &url,
                        &active_token,
                        &current_payload,
                        POST_RESULT_TIMEOUT_S,
                    )
                    .await
                    {
                        if (200..300).contains(&s2) {
                            return Ok(());
                        }
                        last_err = format!("HTTP {} after payload shrink", s2);
                    }
                }
                ResultDeliveryAction::RetryTransient => {
                    last_err = format!("HTTP {}", status);
                    continue;
                }
                _ => {
                    let detail = body
                        .get("detail")
                        .or_else(|| body.get("message"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    return Err(if detail.is_empty() {
                        format!("HTTP {}", status)
                    } else {
                        format!("HTTP {}: {}", status, detail)
                    });
                }
            },
            Err(e) => {
                last_err = e;
                continue;
            }
        }
    }
    Err(last_err)
}

async fn post_result_or_note(
    app: &AppHandle,
    client: &Client,
    gateway_url: &str,
    token: &str,
    session_id: &str,
    req_id: &str,
    payload: &Value,
    label: &str,
) -> bool {
    match post_result_with_retry(client, gateway_url, token, session_id, payload).await {
        Ok(()) => true,
        Err(reason) => {
            emit_agent_frame(
                app,
                json!({
                    "session_id": session_id,
                    "type": "note",
                    "req_id": req_id,
                    // the screen says it in people's words by this code; the raw line stays as the details
                    "code": "result_undelivered",
                    "text": format!("Could not deliver {} result to gateway after retries (req {}: {})", label, req_id, reason),
                }),
                session_id,
            );
            false
        }
    }
}

fn emit_agent_frame(app: &AppHandle, mut payload: Value, session_id: &str) {
    if let Some(obj) = payload.as_object_mut() {
        obj.entry("session_id".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
        obj.entry("run_id".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
        // Mirror "type" into "kind" so both protocol schemas work seamlessly in the frontend
        if !obj.contains_key("kind") {
            if let Some(t) = obj.get("type").cloned() {
                obj.insert("kind".to_string(), t);
            }
        }
    }
    let _ = app.emit("agent_event", &payload);
    let _ = app.emit("agent:frame", &payload);
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_agent_turn(
    app: AppHandle,
    req: Option<StartTurnRequest>,
    request: Option<StartTurnRequest>,
) -> Result<StartTurnResponse, String> {
    let req = req
        .or(request)
        .ok_or_else(|| "Missing agent turn request payload".to_string())?;
    let settings = settings_store::load_settings_sync();
    let gateway_url = req
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url)
        .trim_end_matches('/')
        .to_string();

    let creds = match keychain::refresh_credentials_if_needed(&gateway_url, false).await {
        Ok(c) => c,
        Err(_) => keychain::get_credentials().await?,
    };
    if creds.access_token.trim().is_empty() {
        return Err("Not signed in to Imperal Cloud. Please sign in first.".to_string());
    }

    let mode = req
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.default_agent_mode)
        .to_string();

    let model_tier = req
        .model_tier
        .as_deref()
        .unwrap_or(&settings.default_model_tier)
        .trim()
        .to_string();

    let marathon = req.marathon.unwrap_or(settings.marathon_mode);
    let kernel_notes = req.kernel_notes.unwrap_or(settings.show_kernel_notes);

    let raw_ws = req.workspace_root.trim();
    let effective_ws_path = if raw_ws.is_empty() {
        dirs::home_dir()
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| Path::new(".").to_path_buf())
    } else {
        Path::new(raw_ws).to_path_buf()
    };
    let canonical_ws = fs::canonicalize(&effective_ws_path)
        .unwrap_or(effective_ws_path);
    let ws_str = canonical_ws.to_string_lossy().to_string();
    let repo_root = workspace::find_repo_root(&canonical_ws);
    let repo_key = workspace::compute_repo_key(&repo_root);

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    let imperal_id = resolve_imperal_id(
        &client,
        &gateway_url,
        &creds.access_token,
        creds.user_id.clone(),
    )
    .await?;

    let coding_context =
        build_coding_context_json(&ws_str, &mode, &model_tier, kernel_notes);

    // Enrich task with any user-attached files cleanly so Webbee can inspect them immediately
    let mut composed_task = req.task.clone();
    if let Some(ref attachments) = req.attachments {
        if !attachments.is_empty() {
            composed_task.push_str("\n\n[Attached files from Webbee Desktop]");
            for att in attachments {
                composed_task.push_str(&format!("\n- {}", att.name));
                if let Some(ref p) = att.path {
                    composed_task.push_str(&format!(" (path: {})", p));
                }
                if let Some(ref mime) = att.mime_type {
                    composed_task.push_str(&format!(" [{}]", mime));
                }
                if let Some(ref preview) = att.content_preview {
                    if !preview.is_empty() {
                        let snippet: String = preview.chars().take(12000).collect();
                        composed_task.push_str(&format!("\n```\n{}\n```", snippet));
                    }
                }
            }
        }
    }

    let steer_iid = uuid::Uuid::new_v4().simple().to_string();
    let mut body = json!({
        "user_id": imperal_id,
        "task": composed_task,
        "surface": "desktop",
        "coding_context": coding_context,
        "start_now": true,
        "steer_iid": steer_iid,
    });

    if let Some(obj) = body.as_object_mut() {
        if let Some(cid) = req
            .conversation_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            obj.insert("conversation_id".to_string(), Value::String(cid.to_string()));
        }
        if let Some(slot) = req.slot_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            // Gateway validates slot as ^[0-9a-z]{1,8}$ (strips hyphens/uppercase from legacy desk-* ids).
            let clean_slot: String = slot
                .to_ascii_lowercase()
                .chars()
                .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                .take(8)
                .collect();
            if !clean_slot.is_empty() {
                obj.insert("slot".to_string(), Value::String(clean_slot));
            }
        }
        // spec v1 R/§D: no `marathon` flag and no separate goal -- the kernel names the turn's shape (the gateway
        // has ignored the flag since K2); `marathon` stays only as this window's own end rule for the stream
        if let Some(files) = req.file_refs.as_ref().filter(|f| !f.is_empty()) {
            let list: Vec<Value> = files
                .iter()
                .filter(|f| !f.file_id.trim().is_empty())
                .take(20)
                .map(|f| json!({ "file_id": f.file_id, "name": f.name }))
                .collect();
            if !list.is_empty() {
                obj.insert("attachments".to_string(), Value::Array(list));
            }
        }
        if let Some(goal) = req.goal.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != req.task.trim()) {
            obj.insert("goal".to_string(), Value::String(goal.to_string()));
        }
    }

    let start_url = format!("{}/v1/agent/sessions", gateway_url);
    let mut access_token = creds.access_token.clone();
    let (mut status, mut resp_val) =
        post_gateway_json(&client, &start_url, &access_token, &body).await?;
    if status == 401 {
        if let Ok(fresh) = keychain::refresh_credentials_if_needed(&gateway_url, true).await {
            if !fresh.access_token.trim().is_empty() {
                access_token = fresh.access_token;
                let retry = post_gateway_json(&client, &start_url, &access_token, &body).await?;
                status = retry.0;
                resp_val = retry.1;
            }
        }
    }

    if !(200..300).contains(&status) {
        let detail = resp_val
            .get("detail")
            .or_else(|| resp_val.get("message"))
            .and_then(|v| v.as_str())
            .unwrap_or("Failed to start agent session");
        return Err(format!("Gateway HTTP {}: {}", status, detail));
    }

    let session_id = resp_val
        .get("session_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gateway response missing session_id".to_string())?
        .to_string();
    let start_id = resp_val
        .get("last_id")
        .and_then(|v| v.as_str())
        .unwrap_or("0-0")
        .to_string();
    let task_id = resp_val
        .get("task_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Cancel any previous running handle or idle poller for the same session_id
    stop_idle_poller_internal(&session_id);
    if let Ok(mut runs) = active_runs().lock() {
        if let Some(prev) = runs.remove(&session_id) {
            prev.handle.abort();
        }
    }

    let app_clone = app.clone();
    let sid_clone = session_id.clone();
    let tid_clone = task_id.clone();
    let gw_clone = gateway_url.clone();
    let tok_clone = access_token.clone();
    let ws_clone = ws_str.clone();
    let mode_cell = Arc::new(std::sync::RwLock::new(mode.clone()));
    let mode_clone = Arc::clone(&mode_cell);

    let handle = tokio::spawn(async move {
        let final_tok = run_sse_loop(
            app_clone.clone(),
            client.clone(),
            gw_clone.clone(),
            tok_clone,
            sid_clone.clone(),
            start_id,
            tid_clone,
            ws_clone,
            mode_clone,
            marathon,
        )
        .await;

        if let Ok(mut runs) = active_runs().lock() {
            runs.remove(&sid_clone);
        }
        // Gap #3: keep polling pending-steer in the background for late finals and attach hints while idle
        spawn_idle_poller(app_clone, client, gw_clone, final_tok, sid_clone);
    });

    if let Ok(mut runs) = active_runs().lock() {
        runs.insert(
            session_id.clone(),
            ActiveRun {
                handle,
                gateway_url,
                token: access_token,
                mode: mode_cell,
            },
        );
    }

    Ok(StartTurnResponse {
        run_id: session_id.clone(),
        session_id,
        task_id,
        repo_key,
        workspace_root: ws_str,
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_sse_loop(
    app: AppHandle,
    client: Client,
    gateway_url: String,
    mut token: String,
    session_id: String,
    initial_last_id: String,
    task_id: String,
    workspace_root: String,
    mode: Arc<std::sync::RwLock<String>>,
    marathon: bool,
) -> String {
    let mut last_id = initial_last_id;
    let mut seen_reqs: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut active_proof_mode = String::new();
    let active_confirm_req: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let io_lock = Arc::new(RwLock::new(()));
    let mut child_tasks = AbortTasksOnDrop::new();
    let mut backoff_ms = 1000u64;
    let mut refreshed_after_401 = false;
    let stream_url = format!("{}/v1/agent/sessions/{}/stream", gateway_url, session_id);

    emit_agent_frame(
        &app,
        json!({
            "session_id": session_id,
            "type": "session_started",
            "task_id": task_id,
            "workspace_root": workspace_root,
        }),
        &session_id,
    );

    'outer: loop {
        let resp_res = client
            .get(&stream_url)
            .bearer_auth(&token)
            .header("Accept", "text/event-stream")
            .header("Last-Event-ID", &last_id)
            .header("X-Webbee-Instance", instance_id())
            .send()
            .await;

        let mut resp = match resp_res {
            Ok(r) => r,
            Err(e) => {
                emit_agent_frame(
                    &app,
                    json!({
                        "session_id": session_id,
                        "type": "reconnecting",
                        "error": e.to_string(),
                    }),
                    &session_id,
                );
                tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                backoff_ms = (backoff_ms * 2).min(12_000);
                continue;
            }
        };

        let status = resp.status().as_u16();
        if status >= 400 {
            if status == 401 && !refreshed_after_401 {
                refreshed_after_401 = true;
                if let Ok(fresh) = crate::keychain::refresh_credentials_if_needed(&gateway_url, true).await {
                    if !fresh.access_token.trim().is_empty() {
                        token = fresh.access_token;
                        if let Ok(mut runs) = active_runs().lock() {
                            if let Some(run) = runs.get_mut(&session_id) {
                                run.token = token.clone();
                            }
                        }
                        continue 'outer;
                    }
                }
            }
            if (400..500).contains(&status) && status != 408 && status != 429 {
                emit_agent_frame(
                    &app,
                    json!({
                        "session_id": session_id,
                        "type": "error",
                        "message": format!("Agent stream stopped with HTTP {}", status),
                        "text": format!("Agent stream stopped with HTTP {}", status),
                    }),
                    &session_id,
                );
                break 'outer;
            }
            tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
            backoff_ms = (backoff_ms * 2).min(12_000);
            continue;
        }

        backoff_ms = 1000;
        refreshed_after_401 = false;
        let mut buffer = String::new();
        let mut current_id: Option<String> = None;
        let mut data_lines: Vec<String> = Vec::new();

        while let Ok(Some(chunk)) = resp.chunk().await {
            let chunk_str = String::from_utf8_lossy(&chunk);
            buffer.push_str(&chunk_str);

            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim_end_matches('\r').to_string();
                buffer.drain(..=pos);

                if line.is_empty() {
                    let eid = current_id.take().unwrap_or_default();
                    if !eid.is_empty() {
                        last_id = eid.clone();
                    }
                    if !data_lines.is_empty() {
                        let raw = data_lines.join("\n");
                        data_lines.clear();
                        if let Ok(mut frame) = serde_json::from_str::<Value>(&raw) {
                            // K2: a late final is acked as "final.<its stream id>" -- the frame carries the id
                            if let (false, Some(obj)) = (eid.is_empty(), frame.as_object_mut()) {
                                obj.entry("_sse_id".to_string()).or_insert(Value::String(eid.clone()));
                            }
                            let mode_now = mode.read().map(|m| m.clone()).unwrap_or_default();
                            let should_stop = handle_stream_frame(
                                &app,
                                &client,
                                &gateway_url,
                                &token,
                                &session_id,
                                &task_id,
                                &workspace_root,
                                &mode_now,
                                marathon,
                                &mut seen_reqs,
                                &mut active_proof_mode,
                                &active_confirm_req,
                                &io_lock,
                                &mut child_tasks,
                                frame,
                            )
                            .await;
                            if should_stop {
                                break 'outer;
                            }
                        }
                    }
                    continue;
                }

                if let Some(rest) = line.strip_prefix("id:") {
                    current_id = Some(rest.trim().to_string());
                } else if let Some(rest) = line.strip_prefix("data:") {
                    data_lines.push(rest.trim_start().to_string());
                }
            }
        }

        tokio::time::sleep(Duration::from_millis(800)).await;
    }

    // a final that came after this window had stopped reading waits in the inbox: draw it once now
    drain_late_answers(&app, &client, &gateway_url, &token, &session_id).await;

    emit_agent_frame(
        &app,
        json!({
            "session_id": session_id,
            "type": "stream_ended",
        }),
        &session_id,
    );
    token
}

#[allow(clippy::too_many_arguments)]
async fn handle_stream_frame(
    app: &AppHandle,
    client: &Client,
    gateway_url: &str,
    token: &str,
    session_id: &str,
    task_id: &str,
    workspace_root: &str,
    mode: &str,
    marathon: bool,
    seen_reqs: &mut std::collections::HashSet<String>,
    active_proof_mode: &mut String,
    active_confirm_req: &Arc<Mutex<Option<String>>>,
    io_lock: &Arc<RwLock<()>>,
    child_tasks: &mut AbortTasksOnDrop,
    frame: Value,
) -> bool {
    let ftype_owned = frame.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let ftype = ftype_owned.as_str();
    let frame_tid = frame.get("task_id").and_then(|v| v.as_str()).unwrap_or("");
    if !frame_tid.is_empty() && !task_id.is_empty() && frame_tid != task_id {
        return false;
    }

    if ftype == "proof_mode" {
        if let Some(m) = frame.get("mode").and_then(|v| v.as_str()) {
            *active_proof_mode = m.trim().to_ascii_lowercase();
        }
    }

    // Gap #1 (mirror of webbee/consent.py race_consent): any own-turn frame other than a re-publish of the
    // same req_id proves the park was resolved on another surface -- cancel our local waiter and dismiss UI.
    let dismissed_req = if let Ok(mut guard) = active_confirm_req.lock() {
        if let Some(active_id) = guard.as_deref() {
            if should_dismiss_confirm(active_id, ftype, &frame) {
                guard.take()
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    if let Some(dismissed_id) = dismissed_req {
        if let Ok(mut map) = pending_confirms().lock() {
            map.remove(&dismissed_id);
        }
        emit_agent_frame(
            app,
            json!({
                "session_id": session_id,
                "type": "confirm_dismissed",
                "req_id": dismissed_id,
                "reason": "answered from another surface",
            }),
            session_id,
        );
    }

    let mut frame = frame;
    if ftype == "final" {
        let stopped = frame.get("stopped").and_then(|v| v.as_bool()).unwrap_or(false);
        let iid = late_iid(&frame);
        if !iid.is_empty() {
            // shown from the stream -> the inbox copy is acked; the same final read again is not drawn twice
            ack_late_final(client, gateway_url, token, session_id, &iid).await;
            if !first_showing(&iid) {
                return !marathon || stopped;
            }
        }
        if let Some(obj) = frame.as_object_mut() {
            // the UI ends the run only on a final that ends it (a milestone final of a long run does not)
            obj.insert("ends_run".to_string(), Value::Bool(final_ends_run(marathon, stopped)));
        }
    }

    // Pre-check confirm_request auto-decision so auto-approved/auto-denied requests do not flash a stuck UI modal
    let confirm_auto = if ftype == "confirm_request" {
        confirm_auto_decision(mode, &frame, active_proof_mode)
    } else {
        None
    };

    // Forward frame to frontend on both canonical event channels (unless confirm_request is auto-resolved)
    if !(ftype == "confirm_request" && confirm_auto.is_some()) {
        emit_agent_frame(app, frame.clone(), session_id);
    }

    match ftype {
        "tool_request" => {
            let req_id = frame
                .get("req_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let tool = frame
                .get("tool")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = frame.get("args").cloned().unwrap_or_else(|| json!({}));
            let needs_ack = frame.get("ack").and_then(|v| v.as_bool()).unwrap_or(false);

            if req_id.is_empty() || seen_reqs.contains(&req_id) {
                return false;
            }
            seen_reqs.insert(req_id.clone());

            // Gap #2: execute tools off the SSE frame-read task; read-only tools run concurrently via RwLock::read,
            // mutating tools serialize via RwLock::write (mirror of webbee/session.py).
            let app_c = app.clone();
            let client_c = client.clone();
            let gw_c = gateway_url.to_string();
            let tok_c = token.to_string();
            let sid_c = session_id.to_string();
            let ws_c = workspace_root.to_string();
            let mode_c = mode.to_string();
            let lock_c = Arc::clone(io_lock);

            child_tasks.push(tokio::spawn(async move {
                if needs_ack {
                    let ack_url = format!("{}/v1/agent/sessions/{}/result", gw_c, sid_c);
                    let _ = post_gateway_json(
                        &client_c,
                        &ack_url,
                        &tok_c,
                        &json!({ "req_id": req_id, "result": { "state": "ack" } }),
                    )
                    .await;
                }

                let is_read_only = is_plan_safe_tool(&tool);
                // the Tasks list shows every tool the agent runs right now
                crate::jobs::tool_started(&req_id, &sid_c, &tool, &args);
                let result_val = if mode_c == "plan" && !is_read_only {
                    json!({
                        "ok": false,
                        "content": format!("plan mode: {} changes files/runs commands -- not run", tool)
                    })
                } else if is_read_only {
                    let _read_guard = lock_c.read().await;
                    let ws_owned = ws_c.clone();
                    let tool_owned = tool.clone();
                    let args_owned = args.clone();
                    tokio::task::spawn_blocking(move || {
                        execute_local_tool(&ws_owned, &tool_owned, &args_owned)
                    })
                    .await
                    .unwrap_or_else(|e| {
                        json!({
                            "ok": false,
                            "content": format!("local tool worker failed: {}", e)
                        })
                    })
                } else if tool == "bash" {
                    let _write_guard = lock_c.write().await;
                    // the job form (crate::jobs): the person can send it to the background with Ctrl+Z
                    let command = args.get("command").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let held = if command.trim().is_empty() {
                        None
                    } else {
                        crate::jobs::run_held(&ws_c, &command, bash_timeout_secs(&args), &req_id, &sid_c).await
                    };
                    match held {
                        Some(v) => v,
                        None => run_bash_async(&ws_c, &args).await,
                    }
                } else {
                    let _write_guard = lock_c.write().await;
                    let ws_owned = ws_c.clone();
                    let tool_owned = tool.clone();
                    let args_owned = args.clone();
                    tokio::task::spawn_blocking(move || {
                        execute_local_tool(&ws_owned, &tool_owned, &args_owned)
                    })
                    .await
                    .unwrap_or_else(|e| {
                        json!({
                            "ok": false,
                            "content": format!("local tool worker failed: {}", e)
                        })
                    })
                };

                crate::jobs::tool_finished(&req_id);
                emit_agent_frame(
                    &app_c,
                    json!({
                        "session_id": sid_c,
                        "type": "local_tool_done",
                        "req_id": req_id,
                        "tool": tool,
                        "args": args,
                        "result": result_val,
                    }),
                    &sid_c,
                );

                // the diff and the place are for the person's eyes (owner 12-13); the model wrote that text itself,
                // so they are not sent back to it - no tokens spent twice on the same lines
                let mut for_model = result_val;
                if let Some(o) = for_model.as_object_mut() {
                    for k in ["diff", "place", "places"] {
                        o.remove(k);
                    }
                }
                let capped = cap_result_payload(&req_id, for_model);
                post_result_or_note(&app_c, &client_c, &gw_c, &tok_c, &sid_c, &req_id, &capped, "tool").await;
            }));
            false
        }

        "confirm_request" => {
            let req_id = frame
                .get("req_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if req_id.is_empty() || seen_reqs.contains(&req_id) {
                return false;
            }
            seen_reqs.insert(req_id.clone());

            let app_c = app.clone();
            let client_c = client.clone();
            let gw_c = gateway_url.to_string();
            let tok_c = token.to_string();
            let sid_c = session_id.to_string();

            if let Some(res_obj) = confirm_auto {
                let out = json!({ "req_id": req_id, "result": res_obj });
                child_tasks.push(tokio::spawn(async move {
                    post_result_or_note(&app_c, &client_c, &gw_c, &tok_c, &sid_c, &req_id, &out, "confirmation").await;
                }));
                return false;
            }

            // Gap #1 & #2: wait for human confirmation off the SSE read task so stream frames keep flowing
            // and another surface answering the consent cancels this waiter cleanly.
            let (tx, rx) = oneshot::channel::<ConfirmResponsePayload>();
            if let Ok(mut map) = pending_confirms().lock() {
                map.insert(req_id.clone(), tx);
            }
            if let Ok(mut guard) = active_confirm_req.lock() {
                *guard = Some(req_id.clone());
            }
            let active_ref = Arc::clone(active_confirm_req);
            child_tasks.push(tokio::spawn(async move {
                let out_opt = match tokio::time::timeout(Duration::from_secs(600), rx).await {
                    Ok(Ok(reply)) => {
                        if let Ok(mut guard) = active_ref.lock() {
                            if guard.as_deref() == Some(req_id.as_str()) {
                                *guard = None;
                            }
                        }
                        if let Some(raw) = reply.consent_reply {
                            Some(json!({ "req_id": req_id, "result": { "consent_reply": raw } }))
                        } else {
                            Some(json!({ "req_id": req_id, "result": { "approved": reply.approved } }))
                        }
                    }
                    Ok(Err(_)) => {
                        // Dismissed because another surface answered first: POST NOTHING (mirror of webbee/consent.py).
                        None
                    }
                    Err(_) => {
                        if let Ok(mut map) = pending_confirms().lock() {
                            map.remove(&req_id);
                        }
                        if let Ok(mut guard) = active_ref.lock() {
                            if guard.as_deref() == Some(req_id.as_str()) {
                                *guard = None;
                            }
                        }
                        // the modal must close: a click after this would answer nothing
                        emit_agent_frame(
                            &app_c,
                            json!({
                                "session_id": sid_c,
                                "type": "confirm_dismissed",
                                "req_id": req_id,
                                "reason": "consent_timeout",
                            }),
                            &sid_c,
                        );
                        Some(json!({ "req_id": req_id, "result": { "approved": false, "reason": "consent_timeout" } }))
                    }
                };
                if let Some(out) = out_opt {
                    post_result_or_note(&app_c, &client_c, &gw_c, &tok_c, &sid_c, &req_id, &out, "confirmation").await;
                }
            }));
            false
        }

        "marathon_complete" | "marathon_paused" => true,
        // another window took this session (gateway executor lease): this one stops reading, quietly
        "superseded" => true,
        "final" => {
            let stopped = frame.get("stopped").and_then(|v| v.as_bool()).unwrap_or(false);
            final_ends_run(marathon, stopped)
        }
        _ => false,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn attach_agent_session(
    app: AppHandle,
    req: Option<AttachSessionRequest>,
    request: Option<AttachSessionRequest>,
) -> Result<StartTurnResponse, String> {
    let req = req
        .or(request)
        .ok_or_else(|| "Missing attach session request payload".to_string())?;
    let session_id = req.session_id.trim().to_string();
    if session_id.is_empty() {
        return Err("Missing session_id".to_string());
    }
    let settings = settings_store::load_settings_sync();
    let gateway_url = req
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url)
        .trim_end_matches('/')
        .to_string();
    let creds = match keychain::refresh_credentials_if_needed(&gateway_url, false).await {
        Ok(c) => c,
        Err(_) => keychain::get_credentials().await?,
    };
    if creds.access_token.trim().is_empty() {
        return Err("Not signed in to Imperal Cloud. Please sign in first.".to_string());
    }
    let mode = req
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.default_agent_mode)
        .to_string();
    let marathon = req.marathon.unwrap_or(settings.marathon_mode);
    let last_id = req
        .last_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0-0")
        .to_string();
    let task_id = req.task_id.unwrap_or_default().trim().to_string();

    let raw_ws = req.workspace_root.as_deref().unwrap_or("").trim();
    let effective_ws_path = if raw_ws.is_empty() {
        dirs::home_dir()
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| Path::new(".").to_path_buf())
    } else {
        Path::new(raw_ws).to_path_buf()
    };
    let canonical_ws = fs::canonicalize(&effective_ws_path).unwrap_or(effective_ws_path);
    let ws_str = canonical_ws.to_string_lossy().to_string();
    let repo_root = workspace::find_repo_root(&canonical_ws);
    let repo_key = workspace::compute_repo_key(&repo_root);

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    stop_idle_poller_internal(&session_id);
    if let Ok(mut runs) = active_runs().lock() {
        if let Some(prev) = runs.remove(&session_id) {
            prev.handle.abort();
        }
    }

    let app_clone = app.clone();
    let sid_clone = session_id.clone();
    let tid_clone = task_id.clone();
    let gw_clone = gateway_url.clone();
    let tok_clone = creds.access_token.clone();
    let ws_clone = ws_str.clone();
    let mode_cell = Arc::new(std::sync::RwLock::new(mode));
    let mode_clone = Arc::clone(&mode_cell);

    let handle = tokio::spawn(async move {
        let final_tok = run_sse_loop(
            app_clone.clone(),
            client.clone(),
            gw_clone.clone(),
            tok_clone,
            sid_clone.clone(),
            last_id,
            tid_clone,
            ws_clone,
            mode_clone,
            marathon,
        )
        .await;

        if let Ok(mut runs) = active_runs().lock() {
            runs.remove(&sid_clone);
        }
        spawn_idle_poller(app_clone, client, gw_clone, final_tok, sid_clone);
    });

    if let Ok(mut runs) = active_runs().lock() {
        runs.insert(
            session_id.clone(),
            ActiveRun {
                handle,
                gateway_url,
                token: creds.access_token,
                mode: mode_cell,
            },
        );
    }

    Ok(StartTurnResponse {
        run_id: session_id.clone(),
        session_id,
        task_id,
        repo_key,
        workspace_root: ws_str,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_idle_poller(
    app: AppHandle,
    session_id: String,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let sid = session_id.trim().to_string();
    if sid.is_empty() {
        return Err("Missing session_id".to_string());
    }
    let settings = settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url)
        .trim_end_matches('/')
        .to_string();
    let creds = match keychain::refresh_credentials_if_needed(&gw, false).await {
        Ok(c) => c,
        Err(_) => keychain::get_credentials().await?,
    };
    if creds.access_token.trim().is_empty() {
        return Ok(false);
    }
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    spawn_idle_poller(app, client, gw, creds.access_token, sid);
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn stop_idle_poller(session_id: String) -> Result<bool, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Ok(false);
    }
    Ok(stop_idle_poller_internal(sid))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn respond_agent_confirm(
    req_id: String,
    approved: Option<bool>,
    consent_reply: Option<String>,
    reply: Option<String>,
    #[allow(unused_variables)]
    run_id: Option<String>,
) -> Result<bool, String> {
    let raw_reply = consent_reply.or(reply);
    let resolved_approved = approved.unwrap_or_else(|| {
        matches!(
            raw_reply.as_deref().map(str::trim).map(str::to_lowercase).as_deref(),
            Some("yes") | Some("y") | Some("approve") | Some("allow") | Some("always") | Some("true")
        )
    });
    let tx_opt = {
        let mut map = pending_confirms().lock().map_err(|e| e.to_string())?;
        map.remove(&req_id)
    };
    if let Some(tx) = tx_opt {
        let _ = tx.send(ConfirmResponsePayload {
            approved: resolved_approved,
            consent_reply: raw_reply,
        });
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn stop_agent_turn(
    app: AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<bool, String> {
    let sid = session_id
        .or(run_id)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing session_id / run_id".to_string())?;
    let run_opt = {
        let mut runs = active_runs().lock().map_err(|e| e.to_string())?;
        runs.remove(&sid)
    };
    if let Some(run) = run_opt {
        run.handle.abort();
        let client = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| e.to_string())?;
        let url = format!("{}/v1/agent/sessions/{}/cancel", run.gateway_url, sid);
        let cancelled = matches!(
            client.post(&url).bearer_auth(&run.token).send().await,
            Ok(r) if r.status().is_success()
        );
        if !cancelled {
            emit_agent_frame(
                &app,
                json!({
                    "session_id": sid,
                    "type": "note",
                    "code": "cancel_unconfirmed",
                    "text": "Stopped in this window; Imperal Cloud did not confirm the cancel -- the turn may still finish there.",
                }),
                &sid,
            );
        }
        // an aborted run skips its own idle-poller restart: start it here, so a late answer still arrives
        let poll_client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        spawn_idle_poller(app, poll_client, run.gateway_url, run.token, sid);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_agent_mode(
    session_id: Option<String>,
    run_id: Option<String>,
    mode: String,
) -> Result<bool, String> {
    let creds = keychain::get_credentials().await?;
    let settings = settings_store::load_settings_sync();
    let sid = session_id.or(run_id).unwrap_or_default();
    if creds.access_token.is_empty() || sid.trim().is_empty() {
        return Ok(false);
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let sid = sid.trim().to_string();
    let (gw, token, mode_cell) = run_endpoint(&sid, &settings.gateway_url, &creds.access_token);
    let url = format!("{}/v1/agent/sessions/{}/mode", gw, sid);
    let (status, _) = post_gateway_json(&client, &url, &token, &json!({ "mode": mode })).await?;
    let ok = (200..300).contains(&status);
    // the live run follows: on success; and to plan at once even if the cloud did not answer (only ever stricter)
    let new_mode = mode.trim().to_string();
    if ok || new_mode == "plan" {
        if let Some(cell) = mode_cell {
            if let Ok(mut m) = cell.write() {
                *m = new_mode;
            }
        }
    }
    Ok(ok)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_agent_tier(
    session_id: Option<String>,
    run_id: Option<String>,
    tier: String,
) -> Result<bool, String> {
    let creds = keychain::get_credentials().await?;
    let settings = settings_store::load_settings_sync();
    let sid = session_id.or(run_id).unwrap_or_default();
    if creds.access_token.is_empty() || sid.trim().is_empty() {
        return Ok(false);
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let sid = sid.trim().to_string();
    let (gw, token, _) = run_endpoint(&sid, &settings.gateway_url, &creds.access_token);
    let url = format!("{}/v1/agent/sessions/{}/tier", gw, sid);
    let (status, _) = post_gateway_json(&client, &url, &token, &json!({ "tier": tier })).await?;
    Ok((200..300).contains(&status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_capabilities_name_proof_labels_and_late_final() {
        assert!(CLIENT_CAPABILITIES.contains(&"proof_labels"));
        assert!(CLIENT_CAPABILITIES.contains(&"late_final"));
        assert!(CLIENT_CAPABILITIES.contains(&"guide_inline"));
    }

    #[test]
    fn test_late_final_id_and_shown_once() {
        let late = json!({"type": "final", "late": true, "_sse_id": "1796494134992-0"});
        assert_eq!(late_iid(&late), "final.1796494134992-0");
        assert_eq!(late_iid(&json!({"type": "final", "_sse_id": "1-0"})), "");
        assert_eq!(late_iid(&json!({"type": "final", "late": true})), "");
        assert!(first_showing("final.test-once-1"));
        assert!(!first_showing("final.test-once-1"));
    }

    #[test]
    fn test_instance_id_is_stable_and_in_the_gateway_format() {
        let id = instance_id();
        assert_eq!(id, instance_id());
        assert!(id.len() >= 3 && id.len() <= 64);
        assert!(id.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-'));
    }

    #[test]
    fn test_a_milestone_final_does_not_end_a_long_run() {
        assert!(!final_ends_run(true, false));
        assert!(final_ends_run(true, true));
        assert!(final_ends_run(false, false));
    }

    #[test]
    fn test_confirm_auto_decision_respects_strict_and_read_verbs() {
        let read_verb = json!({"tool": "intel_sync_remote", "app_id": ""});
        assert_eq!(
            confirm_auto_decision("default", &read_verb, "strict"),
            Some(json!({"approved": true}))
        );
        assert_eq!(
            confirm_auto_decision("plan", &read_verb, "strict"),
            Some(json!({"approved": true}))
        );

        let normal_write = json!({"tool": "bash", "level": 1});
        assert_eq!(
            confirm_auto_decision("plan", &normal_write, "normal"),
            Some(json!({"approved": false, "reason": "plan_mode"}))
        );
        assert_eq!(
            confirm_auto_decision("autopilot", &normal_write, "normal"),
            Some(json!({"approved": true}))
        );
        // Gap #1: autopilot must NOT auto-approve when proof_mode is strict or high-risk markers are present
        assert_eq!(confirm_auto_decision("autopilot", &normal_write, "strict"), None);
        assert_eq!(
            confirm_auto_decision("autopilot", &json!({"tool": "bash", "proof_mode": "strict"}), "normal"),
            None
        );
        assert_eq!(
            confirm_auto_decision("autopilot", &json!({"tool": "bash", "level": 2}), "normal"),
            None
        );
        assert_eq!(
            confirm_auto_decision("autopilot", &json!({"tool": "bash", "confirm_code": "AB12CD"}), "normal"),
            None
        );
        assert_eq!(
            confirm_auto_decision("autopilot", &json!({"tool": "bash", "force_prompt": true}), "normal"),
            None
        );
        assert_eq!(
            confirm_auto_decision("autopilot", &json!({"tool": "bash", "requires_human": true}), "normal"),
            None
        );
        assert_eq!(confirm_auto_decision("default", &normal_write, "normal"), None);
    }

    #[test]
    fn test_should_dismiss_confirm_on_other_own_frame() {
        assert!(!should_dismiss_confirm("", "thinking", &json!({})));
        assert!(!should_dismiss_confirm("req-1", "confirm_request", &json!({"req_id": "req-1"})));
        assert!(!should_dismiss_confirm("req-1", "task_queued", &json!({})));
        assert!(!should_dismiss_confirm("req-1", "task_dequeued", &json!({})));
        assert!(should_dismiss_confirm("req-1", "confirm_request", &json!({"req_id": "req-2"})));
        assert!(should_dismiss_confirm("req-1", "thinking", &json!({})));
        assert!(should_dismiss_confirm("req-1", "tool_request", &json!({})));
        assert!(should_dismiss_confirm("req-1", "final", &json!({})));
    }

    #[test]
    fn test_idle_poll_delay_adaptive_and_backoff() {
        assert_eq!(idle_poll_delay_ms(0, 0), IDLE_POLL_ACTIVE_MS);
        assert_eq!(idle_poll_delay_ms(IDLE_POLL_QUIET_AFTER_S - 1, 0), IDLE_POLL_ACTIVE_MS);
        assert_eq!(idle_poll_delay_ms(IDLE_POLL_QUIET_AFTER_S, 0), IDLE_POLL_QUIET_MS);
        assert_eq!(idle_poll_delay_ms(0, 1), IDLE_POLL_ACTIVE_MS);
        assert_eq!(idle_poll_delay_ms(0, 2), IDLE_POLL_ACTIVE_MS * 2);
        assert_eq!(idle_poll_delay_ms(0, 10), IDLE_POLL_ERROR_MAX_MS);
    }

    #[test]
    fn test_plan_safe_tools() {
        assert!(is_plan_safe_tool("read_file"));
        assert!(is_plan_safe_tool("grep_code"));
        assert!(!is_plan_safe_tool("bash"));
        assert!(!is_plan_safe_tool("edit_file"));
    }

    #[test]
    fn test_plan_safe_tools_are_all_runnable_here() {
        for t in PLAN_SAFE_TOOLS {
            assert!(
                LocalAgentTool::from_name(t).is_some(),
                "plan-safe tool '{}' is not run by this client",
                t
            );
        }
    }

    #[test]
    fn test_bash_timeout_bounds() {
        assert_eq!(bash_timeout_secs(&json!({})), BASH_TIMEOUT_DEFAULT_S);
        assert_eq!(bash_timeout_secs(&json!({ "timeout_s": 5 })), 5);
        assert_eq!(bash_timeout_secs(&json!({ "timeout": 9999 })), BASH_TIMEOUT_MAX_S);
        assert_eq!(bash_timeout_secs(&json!({ "timeout_s": 0 })), BASH_TIMEOUT_MIN_S);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_run_bash_async_output_and_exit_code() {
        let ok = run_bash_async(".", &json!({ "command": "echo hi" })).await;
        assert_eq!(ok["ok"], json!(true));
        assert_eq!(ok["content"].as_str().unwrap().trim(), "hi");
        let bad = run_bash_async(".", &json!({ "command": "echo oops 1>&2; exit 3" })).await;
        assert_eq!(bad["ok"], json!(false));
        assert_eq!(bad["exit_code"], json!(3));
        assert!(bad["content"].as_str().unwrap().contains("[exit 3]"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_run_bash_async_times_out_and_kills_the_group() {
        let marker = std::env::temp_dir().join(format!("webbee-bash-kill-{}", std::process::id()));
        let _ = fs::remove_file(&marker);
        let started = std::time::Instant::now();
        // the grandchild would write the marker after 3s unless its group is killed at the 1s timeout
        let cmd = format!("(sleep 3; touch {}) & sleep 30", marker.display());
        let out = run_bash_async(".", &json!({ "command": cmd, "timeout_s": 1 })).await;
        assert_eq!(out["timed_out"], json!(true));
        assert!(started.elapsed() < Duration::from_secs(5));
        tokio::time::sleep(Duration::from_millis(3500)).await;
        assert!(!marker.exists(), "a child of the timed-out command survived");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_run_bash_async_dropped_future_kills_the_group() {
        let marker = std::env::temp_dir().join(format!("webbee-bash-abort-{}", std::process::id()));
        let _ = fs::remove_file(&marker);
        let cmd = format!("sleep 2; touch {}", marker.display());
        let task = tokio::spawn(async move { run_bash_async(".", &json!({ "command": cmd })).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        task.abort(); // what Stop does to the tool task
        let _ = task.await;
        tokio::time::sleep(Duration::from_millis(2500)).await;
        assert!(!marker.exists(), "an aborted bash kept running");
    }

    #[test]
    fn test_simple_glob_match() {
        assert!(simple_glob_match("*.rs", "main.rs"));
        assert!(simple_glob_match("src/*.tsx", "src/App.tsx"));
        assert!(!simple_glob_match("*.ts", "main.rs"));
    }

    #[test]
    fn test_cap_result_payload_truncates_oversized_content() {
        let huge = "x".repeat(RESULT_MAX_BYTES + 50_000);
        let capped = cap_result_payload("req-1", json!({ "ok": true, "content": huge }));
        assert!(capped.to_string().len() <= RESULT_MAX_BYTES + 512);
        let content = capped["result"]["content"].as_str().unwrap_or("");
        assert!(content.contains("truncated by Webbee Desktop"));
    }

    #[test]
    fn test_classify_result_status_and_shrink_payload() {
        assert_eq!(classify_result_status(200), ResultDeliveryAction::Delivered);
        assert_eq!(classify_result_status(204), ResultDeliveryAction::Delivered);
        assert_eq!(classify_result_status(401), ResultDeliveryAction::RefreshAuthAndRetry);
        assert_eq!(classify_result_status(413), ResultDeliveryAction::ShrinkPayloadAndRetry);
        assert_eq!(classify_result_status(408), ResultDeliveryAction::RetryTransient);
        assert_eq!(classify_result_status(429), ResultDeliveryAction::RetryTransient);
        assert_eq!(classify_result_status(502), ResultDeliveryAction::RetryTransient);
        assert_eq!(classify_result_status(404), ResultDeliveryAction::Fatal);

        let oversized = json!({
            "req_id": "req-big",
            "result": {
                "ok": true,
                "stdout": "a".repeat(200_000),
                "diff": "b".repeat(200_000)
            }
        });
        let shrunk = shrink_result_payload(&oversized);
        assert!(shrunk.to_string().len() <= RESULT_SHRINK_BYTES + 512);
        assert_eq!(shrunk["req_id"], json!("req-big"));
    }

    #[test]
    fn test_file_tools_take_every_name_the_models_use_and_really_change_files() {
        // owner 12-13: the desktop agent never changed a file - Claude-style names came back "missing path"
        let dir = std::env::temp_dir().join(format!("webbee-tools-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();

        let w = execute_local_tool(&root, "write_file", &json!({ "file_path": "a/new.txt", "contents": "one\ntwo\n" }));
        assert_eq!(w["ok"], true, "{}", w);
        assert_eq!(std::fs::read_to_string(dir.join("a/new.txt")).unwrap(), "one\ntwo\n");

        let e = execute_local_tool(&root, "edit_file", &json!({ "file_path": "a/new.txt", "old_string": "two", "new_string": "TWO" }));
        assert_eq!(e["ok"], true, "{}", e);
        assert_eq!(std::fs::read_to_string(dir.join("a/new.txt")).unwrap(), "one\nTWO\n");

        let all = execute_local_tool(&root, "edit_file", &json!({ "path": "a/new.txt", "old": "O", "new": "o", "replace_all": "true" }));
        assert_eq!(all["ok"], true, "{}", all);

        let m = execute_local_tool(&root, "multi_edit", &json!({ "file_path": "a/new.txt", "edits": [{ "old_string": "one", "new_string": "1" }] }));
        assert_eq!(m["ok"], true, "{}", m);
        assert!(std::fs::read_to_string(dir.join("a/new.txt")).unwrap().starts_with("1\n"));

        // not a git folder: the full path of the changed file is named
        assert!(m["places"][0]["path"].as_str().unwrap().ends_with("a/new.txt"), "{}", m);
        assert!(w["place"]["path"].as_str().unwrap().ends_with("a/new.txt"), "{}", w);

        let ap = execute_local_tool(&root, "append_file", &json!({ "target_file": "a/log.txt", "text": "line" }));
        assert_eq!(ap["ok"], true, "{}", ap);

        let r = execute_local_tool(&root, "read_file", &json!({ "filepath": "a/new.txt" }));
        assert_eq!(r["ok"], true, "{}", r);

        // a CRLF file stays CRLF when the brain sends \n
        std::fs::write(dir.join("w.txt"), "x\r\ny\r\n").unwrap();
        let c = execute_local_tool(&root, "edit_file", &json!({ "file_path": "w.txt", "old_string": "x\ny", "new_string": "x\nz" }));
        assert_eq!(c["ok"], true, "{}", c);
        assert_eq!(std::fs::read_to_string(dir.join("w.txt")).unwrap(), "x\r\nz\r\n");

        // no path at all: the error names the keys that came
        let bad = execute_local_tool(&root, "write_file", &json!({ "contents": "x" }));
        assert_eq!(bad["ok"], false);
        assert!(bad["content"].as_str().unwrap().contains("contents"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_window_taken_from_numbers_written_as_text() {
        let dir = std::env::temp_dir().join(format!("webbee-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        let body: String = (1..=260).map(|i| format!("line {i}\n")).collect();
        std::fs::write(dir.join("f.txt"), body).unwrap();
        let r = execute_local_tool(&root, "read_file", &json!({ "path": "f.txt", "offset": "1", "limit": "59" }));
        let c = r["content"].as_str().unwrap();
        assert!(c.contains("showing 1-59"), "{c}");
        let r2 = execute_local_tool(&root, "read_file", &json!({ "path": "f.txt", "offset": 60, "limit": 10 }));
        assert!(r2["content"].as_str().unwrap().contains("showing 60-69"));
    }

    #[test]
    fn test_worktree_porcelain_gives_the_repositories_map() {
        let ws = Path::new("/w");
        let porcelain = "worktree /w/core/sdk\nHEAD 0123456789abcdef\nbranch refs/heads/main\n\nworktree /w/.scratch/lane\nHEAD fedcba9876543210\nbranch refs/heads/lane/ch11\n\nworktree /w/.scratch/old\nHEAD aaaaaaaabbbbbbbb\ndetached\n";
        let rows = parse_worktrees(porcelain, ws);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["path"], "core/sdk");
        assert_eq!(rows[0]["branch"], "main");
        assert_eq!(rows[0]["head"], "01234567");
        assert!(rows[0].get("worktree_of").is_none());
        assert_eq!(rows[1]["worktree_of"], "core/sdk");
        assert_eq!(rows[1]["branch"], "lane/ch11");
        assert_eq!(rows[2]["detached"], true);
        assert!(rows[2]["branch"].is_null());
    }

    #[test]
    fn test_outline_and_read_symbol_like_the_terminal() {
        let dir = std::env::temp_dir().join(format!("webbee-outline-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        std::fs::write(dir.join("m.ts"), "import x from 'y';\nexport function alpha() {\n  return 1;\n}\n\nexport const beta = () => 2;\n").unwrap();
        let o = execute_local_tool(&root, "outline", &json!({ "path": "m.ts" }));
        let oc = o["content"].as_str().unwrap();
        assert!(oc.contains("L2") && oc.contains("alpha") && oc.contains("beta"), "{oc}");
        let r = execute_local_tool(&root, "read_symbol", &json!({ "path": "m.ts", "name": "alpha" }));
        let rc = r["content"].as_str().unwrap();
        assert!(rc.contains("return 1") && !rc.contains("beta"), "{rc}");
        let w = execute_local_tool(&root, "read_symbol", &json!({ "path": "m.ts", "name": "L5-6", "target": "local" }));
        assert!(w["content"].as_str().unwrap().contains("showing 5-6"), "{}", w);
        let miss = execute_local_tool(&root, "read_symbol", &json!({ "path": "m.ts", "name": "gamma" }));
        assert_eq!(miss["ok"], false);
    }

    #[test]
    fn test_change_diff_counts_what_really_changed() {
        let d = change_diff("a.ts", "one\ntwo\nthree\n", "one\nTWO\nTWO2\nthree\n");
        assert!(d.starts_with("--- a/a.ts\n+++ b/a.ts\n@@ -2,1 +2,2 @@\n"), "{d}");
        assert_eq!(d.lines().filter(|l| l.starts_with('-') && !l.starts_with("---")).count(), 1);
        assert_eq!(d.lines().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count(), 2);
        let new_file = change_diff("n.ts", "", "a\nb\n");
        assert_eq!(new_file.lines().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count(), 2);
    }

    #[test]
    fn test_agent_local_tools_are_closed_coding_set_without_orchestra_mutations() {
        // Security invariant (team-work-spec-v2 §12.13.1):
        // Check the ENTIRE closed catalog of local tools executable by the embedded
        // agent rather than guessing a list of forbidden names. Any newly added tool
        // fails this exact allowlist check until explicitly reviewed.
        let expected_local_tools = [
            "read_file",
            "list_dir",
            "glob",
            "grep_code",
            "grep",
            "write_file",
            "append_file",
            "edit_file",
            "multi_edit",
            "bash",
            "repo_profile",
            "orient",
            "outline",
            "read_symbol",
        ];
        assert_eq!(SUPPORTED_LOCAL_TOOLS, expected_local_tools.as_slice());

        // Every declared tool name must resolve through the single dispatch enum.
        for &name in SUPPORTED_LOCAL_TOOLS {
            assert!(
                LocalAgentTool::from_name(name).is_some(),
                "SUPPORTED_LOCAL_TOOLS entry '{}' is missing from LocalAgentTool::from_name",
                name
            );
        }

        // Every PLAN_SAFE_TOOLS entry must stay within the closed read-only coding set.
        let expected_plan_safe = [
            "read_file",
            "list_dir",
            "glob",
            "grep_code",
            "grep",
            "repo_profile",
            "orient",
            "outline",
            "read_symbol",
        ];
        assert_eq!(PLAN_SAFE_TOOLS, expected_plan_safe.as_slice());

        // Unknown tools are rejected at the single LocalAgentTool::from_name gate.
        let unknown = execute_local_tool(".", "anything_not_in_closed_catalog", &json!({}));
        assert_eq!(unknown.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert!(
            unknown
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .contains("unsupported local tool")
        );
    }
}
