// Webbee Code Desktop — Native Local Coding Agent Engine
// Implements the Imperal Cloud coding-agent protocol (/v1/agent/sessions + SSE stream +
// reverse-channel local tool execution + ICNLI confirm_request handshakes) natively in Rust.

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, RwLock};
use tokio::task::JoinHandle;

use crate::os_access::{self, WorkspaceScope};
use crate::settings_store;
use crate::workspace;

const RESULT_MAX_BYTES: usize = 900 * 1024;
const RESULT_SHRINK_BYTES: usize = 48 * 1024;
const POST_RESULT_TIMEOUT_S: u64 = 30;
const CLIENT_VERSION: &str = concat!("desktop-", env!("CARGO_PKG_VERSION"));
/// What this client draws (frame pipeline spec v1 §D, kernel contract K2): the Guide inside the turn, proof labels
/// under the answer, late finals acked once.
const CLIENT_CAPABILITIES: &[&str] = &["answer_delta", "kernel_notes_field", "guide_inline", "proof_labels", "late_final"];
const LATE_FINAL_CAP: &str = "late_final";
const READ_VERBS: &[&str] = &["intel_sync_remote", "intel_sync_local"];
const IDLE_POLL_ACTIVE_MS: u64 = 3_000;
const IDLE_POLL_QUIET_MS: u64 = 10_000;
const IDLE_POLL_QUIET_AFTER_S: u64 = 60;
const IDLE_POLL_ERROR_MAX_MS: u64 = 60_000;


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

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    let opt = Option::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileRef {
    pub file_id: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub name: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StartTurnRequest {
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub workspace_scope: Option<String>,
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
    #[serde(default)]
    pub steer_iid: Option<String>,
    #[serde(default)]
    pub surface: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RegisterAgentSessionRequest {
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub workspace_scope: Option<String>,
    #[serde(default)]
    pub slot_id: Option<String>,
    #[serde(default)]
    pub surface: Option<String>,
    #[serde(default)]
    pub gateway_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RegisterAgentSessionResponse {
    pub session_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    pub registered: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StartTurnResponse {
    pub run_id: String,
    pub session_id: String,
    pub task_id: String,
    pub repo_key: String,
    pub workspace_root: String,
    pub workspace_scope: String,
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
    pub workspace_scope: Option<String>,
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
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub observe: Option<bool>,
}

struct ActiveRun {
    handle: JoinHandle<()>,
    gateway_url: String,
    mode: Arc<std::sync::RwLock<String>>,
}

fn active_runs() -> &'static Mutex<HashMap<String, ActiveRun>> {
    static RUNS: OnceLock<Mutex<HashMap<String, ActiveRun>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn run_endpoint(
    sid: &str,
    default_gw: &str,
) -> (String, Option<Arc<std::sync::RwLock<String>>>) {
    if let Ok(runs) = active_runs().lock() {
        if let Some(run) = runs.get(sid) {
            return (
                run.gateway_url.clone(),
                Some(Arc::clone(&run.mode)),
            );
        }
    }
    (
        default_gw.trim_end_matches('/').to_string(),
        None,
    )
}

fn idle_pollers() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static POLLERS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    POLLERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn session_labels() -> &'static Mutex<HashMap<String, String>> {
    static LABELS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    LABELS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn remember_session_label(session_id: &str, label: &str) {
    let sid = session_id.trim();
    let clean = label.trim();
    if sid.is_empty() || clean.is_empty() {
        return;
    }
    if let Ok(mut map) = session_labels().lock() {
        map.insert(sid.to_string(), clean.chars().take(64).collect());
    }
}

pub fn current_session_label(session_id: &str) -> Option<String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return None;
    }
    session_labels()
        .lock()
        .ok()
        .and_then(|map| map.get(sid).cloned())
        .filter(|s| !s.trim().is_empty())
}

fn encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

pub fn build_pending_steer_url(
    gateway_url: &str,
    session_id: &str,
    ack: u8,
    reader: &str,
    caps: &str,
    label: Option<&str>,
) -> String {
    let mut url = format!(
        "{}/v1/agent/sessions/{}/pending-steer?ack={}&reader={}&caps={}",
        gateway_url.trim_end_matches('/'),
        session_id,
        ack,
        encode_query_component(reader),
        encode_query_component(caps),
    );
    if let Some(lbl) = label.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str("&label=");
        url.push_str(&encode_query_component(lbl));
    }
    url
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

#[derive(Debug, Clone, PartialEq)]
enum InboxAction {
    LateAnswer { iid: String, frame: Value },
    WakeItem { iid: String, inbox_kind: String, frame: Value },
}

/// Resolves the canonical inbox item kind from gateway `/pending-steer` items.
/// Gateway `inbox_store.py::item_of` sets `kind="answered"` only for late finals and omits `kind`
/// for `agent` (`surface="agent"`, `iid="agent.<mid>"`, `origin="peer:..."`) and `steer` items.
fn resolve_inbox_kind(item: &Value) -> &'static str {
    let explicit = item.get("kind").and_then(|v| v.as_str()).unwrap_or("").trim();
    match explicit {
        "answered" => return "answered",
        "agent" => return "agent",
        "steer" => return "steer",
        "" => {}
        _ => return "",
    }
    let surface = item.get("surface").and_then(|v| v.as_str()).unwrap_or("").trim();
    let iid = item.get("iid").and_then(|v| v.as_str()).unwrap_or("").trim();
    let origin = item.get("origin").and_then(|v| v.as_str()).unwrap_or("").trim();
    if surface == "agent" || iid.starts_with("agent.") || origin.starts_with("peer:") {
        return "agent";
    }
    let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
    if !text.is_empty() && surface != "kernel" {
        return "steer";
    }
    ""
}

/// Pure helper (Section 4): classifies `/pending-steer` inbox items for idle sessions.
/// - `answered` -> `LateAnswer` (`late_answer`, same as before)
/// - `agent` | `steer` (both explicit `kind` and gateway `item_of` shape without `kind`) ->
///   `WakeItem` (`agent_inbox_item` so idle Desktop sisters wake up from `message_session` / steer)
/// Deduplicates by `iid` via `mark_seen` so a re-polled item is never emitted twice.
fn classify_inbox_items<F>(items: &[Value], mut mark_seen: F) -> Vec<InboxAction>
where
    F: FnMut(&str) -> bool,
{
    let mut actions = Vec::new();
    for item in items {
        let item_kind = resolve_inbox_kind(item);
        let iid = item
            .get("iid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        match item_kind {
            "answered" => {
                if !mark_seen(&iid) {
                    continue;
                }
                let mut frame = item.clone();
                if let Some(obj) = frame.as_object_mut() {
                    obj.insert("type".to_string(), Value::String("late_answer".to_string()));
                    obj.insert("kind".to_string(), Value::String("late_answer".to_string()));
                }
                actions.push(InboxAction::LateAnswer { iid, frame });
            }
            "agent" | "steer" => {
                let dedup_key = if iid.is_empty() {
                    String::new()
                } else {
                    format!("inbox:{}:{}", item_kind, iid)
                };
                if !mark_seen(&dedup_key) {
                    continue;
                }
                let mut frame = item.clone();
                if let Some(obj) = frame.as_object_mut() {
                    if !obj.contains_key("from_session") {
                        if let Some(from) = obj.get("from").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                            obj.insert("from_session".to_string(), Value::String(from.to_string()));
                        }
                    }
                    obj.insert("inbox_kind".to_string(), Value::String(item_kind.to_string()));
                    obj.insert("type".to_string(), Value::String("agent_inbox_item".to_string()));
                    obj.insert("kind".to_string(), Value::String("agent_inbox_item".to_string()));
                }
                actions.push(InboxAction::WakeItem {
                    iid,
                    inbox_kind: item_kind.to_string(),
                    frame,
                });
            }
            _ => continue,
        }
    }
    actions
}

async fn ack_inbox_item(client: &Client, gateway_url: &str, session_id: &str, iid: &str) {
    let url = format!("{}/v1/agent/sessions/{}/pending-steer/ack", gateway_url.trim_end_matches('/'), session_id);
    let body = json!({ "iid": iid, "reader": late_reader(), "shown": "context" });
    let _ = post_gateway_json(client, gateway_url, &url, &body).await;
}

async fn ack_late_final(client: &Client, gateway_url: &str, session_id: &str, iid: &str) {
    ack_inbox_item(client, gateway_url, session_id, iid).await;
}

/// K2 + Section 4: polls the session's idle inbox (`/pending-steer`):
/// - `kind == "answered"`: drawn once as `late_answer` and acked -- never started as a new task.
/// - `kind == "agent"` | `"steer"`: deduplicated by `iid`, acked, and emitted as `agent_inbox_item`
///   so an idle Desktop session wakes up cleanly on `message_session` or room steer.
/// Also returns `(had_activity, attach_hint, fatal_status)`.
/// Transient errors (network/5xx/429/KEYCHAIN_WAITING) return `Err` so `spawn_idle_poller` backs off
/// instead of stopping; only confirmed `AuthTerminal` or HTTP 401/403/404/410 returns `fatal_status`.
async fn poll_inbox_once(
    app: &AppHandle,
    client: &Client,
    gateway_url: &str,
    session_id: &str,
) -> Result<(bool, Option<Value>, Option<u16>), String> {
    let label = current_session_label(session_id);
    let url = build_pending_steer_url(
        gateway_url,
        session_id,
        1,
        &late_reader(),
        LATE_FINAL_CAP,
        label.as_deref(),
    );
    let resp = match crate::gateway::send_authed_infallible(gateway_url, || {
        client.get(&url).header("Accept", "application/json")
    })
    .await
    {
        Ok(r) => r,
        Err(e) if e.is_auth_terminal() => return Ok((false, None, Some(401))),
        Err(e) => return Err(e.to_string()),
    };
    let status = resp.status().as_u16();
    if status == 401 || status == 403 || status == 404 || status == 410 {
        return Ok((false, None, Some(status)));
    }
    if status >= 400 {
        return Err(format!("pending-steer HTTP {}", status));
    }
    let got = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    // Authoritative label convergence from gateway `pending-steer` (anti-clobber after remote rename)
    if let Some(remote_label) = got
        .get("label")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if label.as_deref() != Some(remote_label) {
            remember_session_label(session_id, remote_label);
            emit_agent_frame(
                app,
                json!({
                    "session_id": session_id,
                    "type": "label_updated",
                    "label": remote_label,
                }),
                session_id,
            );
        }
    }
    let items = got
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut activity = false;
    // Ack all recognized items up-front (even if already seen locally) so the server queue drains cleanly
    for item in &items {
        let k = resolve_inbox_kind(item);
        if matches!(k, "answered" | "agent" | "steer") {
            activity = true;
            if let Some(iid) = item.get("iid").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                ack_inbox_item(client, gateway_url, session_id, iid).await;
            }
        }
    }
    for action in classify_inbox_items(&items, first_showing) {
        match action {
            InboxAction::LateAnswer { frame, .. } => {
                emit_agent_frame(app, frame, session_id);
            }
            InboxAction::WakeItem { frame, .. } => {
                emit_agent_frame(app, frame, session_id);
            }
        }
    }
    let attach = got.get("attach").filter(|v| !v.is_null()).cloned();
    Ok((activity, attach, None))
}

async fn drain_late_answers(app: &AppHandle, client: &Client, gateway_url: &str, session_id: &str) {
    let _ = poll_inbox_once(app, client, gateway_url, session_id).await;
}

/// Gap #3: background idle poller per session. Runs while no active SSE turn is attached; delivers late finals
/// (`late_answer`), agent/steer inbox items (`agent_inbox_item`), and emits `attach_hint` when the gateway reports
/// an in-flight turn waiting to be attached.
fn spawn_idle_poller(
    app: AppHandle,
    client: Client,
    gateway_url: String,
    session_id: String,
) {
    spawn_idle_poller_with_opts(app, client, gateway_url, session_id, false);
}

fn spawn_idle_poller_with_opts(
    app: AppHandle,
    client: Client,
    gateway_url: String,
    session_id: String,
    poll_immediately: bool,
) {
    stop_idle_poller_internal(&session_id);
    let sid = session_id.clone();
    let handle = tokio::spawn(async move {
        let mut last_activity = Instant::now();
        let mut consecutive_errors: u32 = 0;
        let mut last_attach_sig = String::new();
        let mut immediate = poll_immediately;
        loop {
            if immediate {
                immediate = false;
            } else {
                let delay = idle_poll_delay_ms(last_activity.elapsed().as_secs(), consecutive_errors);
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
            if is_session_running(&sid) {
                last_activity = Instant::now();
                consecutive_errors = 0;
                continue;
            }
            match poll_inbox_once(&app, &client, &gateway_url, &sid).await {
                Ok((activity, attach, fatal)) => {
                    consecutive_errors = 0;
                    if fatal.is_some() {
                        break;
                    }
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
    TurnClosed,
    RetryTransient,
    RefreshAuthAndRetry,
    ShrinkPayloadAndRetry,
    Fatal,
}

fn classify_result_status(status: u16) -> ResultDeliveryAction {
    match status {
        200..=299 => ResultDeliveryAction::Delivered,
        409 | 410 => ResultDeliveryAction::TurnClosed,
        401 => ResultDeliveryAction::RefreshAuthAndRetry,
        413 => ResultDeliveryAction::ShrinkPayloadAndRetry,
        408 | 425 | 429 | 500..=599 => ResultDeliveryAction::RetryTransient,
        _ => ResultDeliveryAction::Fatal,
    }
}

/// Per-session bounded cache of local tool requests by `req_id` (mirror of CLI `_ResultStore` + `in_flight`).
/// When the kernel re-dispatches a `req_id` after a network blip/re-park:
/// - `Running` -> re-send ACK only (never execute twice)
/// - `Done(payload)` -> immediately re-POST the cached result payload
const REQ_CACHE_MAX: usize = 256;

#[derive(Clone, Debug)]
enum ReqEntry {
    Running,
    Done(Value),
}

#[derive(Default)]
struct ReqCache {
    entries: HashMap<String, ReqEntry>,
    order: VecDeque<String>,
}

impl ReqCache {
    fn get(&self, req_id: &str) -> Option<ReqEntry> {
        self.entries.get(req_id).cloned()
    }

    fn mark_running(&mut self, req_id: &str) {
        if !self.entries.contains_key(req_id) {
            self.order.push_back(req_id.to_string());
        }
        self.entries.insert(req_id.to_string(), ReqEntry::Running);
        self.evict_if_needed();
    }

    fn mark_done(&mut self, req_id: &str, payload: Value) {
        if !self.entries.contains_key(req_id) {
            self.order.push_back(req_id.to_string());
        }
        self.entries.insert(req_id.to_string(), ReqEntry::Done(payload));
        self.evict_if_needed();
    }

    fn evict_if_needed(&mut self) {
        while self.entries.len() > REQ_CACHE_MAX {
            if let Some(oldest) = self.order.pop_front() {
                // Only evict completed entries first; if oldest is still Running, drop it only as last resort
                if matches!(self.entries.get(&oldest), Some(ReqEntry::Done(_))) {
                    self.entries.remove(&oldest);
                } else if self.order.len() >= REQ_CACHE_MAX {
                    self.entries.remove(&oldest);
                } else {
                    self.order.push_back(oldest);
                    break;
                }
            } else {
                break;
            }
        }
    }
}

/// Detects OS sleep / hibernate / clock jump (mirror of CLI `WakeDetector`) by comparing wall-clock advance
/// against monotonic `Instant` advance so stale pooled HTTP/SSE sockets are immediately discarded.
struct WakeDetector {
    last_mono: Instant,
    last_wall: SystemTime,
}

impl WakeDetector {
    fn new() -> Self {
        Self {
            last_mono: Instant::now(),
            last_wall: SystemTime::now(),
        }
    }

    fn check_delta(mono_elapsed: Duration, wall_elapsed: Duration) -> bool {
        wall_elapsed.saturating_sub(mono_elapsed) > Duration::from_secs(10)
    }

    fn woke_up(&mut self) -> bool {
        let now_mono = Instant::now();
        let now_wall = SystemTime::now();
        let mono_d = now_mono.saturating_duration_since(self.last_mono);
        let wall_d = now_wall
            .duration_since(self.last_wall)
            .unwrap_or(Duration::ZERO);
        self.last_mono = now_mono;
        self.last_wall = now_wall;
        Self::check_delta(mono_d, wall_d)
    }
}

/// Reliable ACK delivery (mirrors CLI `_post_ack`: retries transient network/5xx/429/401, stops cleanly on 2xx/409/410).
async fn post_ack_with_retry(
    client: &Client,
    gateway_url: &str,
    session_id: &str,
    req_id: &str,
) {
    let url = format!(
        "{}/v1/agent/sessions/{}/result",
        gateway_url.trim_end_matches('/'),
        session_id
    );
    let body = json!({ "req_id": req_id, "result": { "state": "ack" } });
    let delays = [0u64, 200, 800, 2000];
    for delay_ms in delays {
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        match post_gateway_json_with_timeout(client, gateway_url, &url, &body, 15).await {
            Ok((status, _)) => match classify_result_status(status) {
                ResultDeliveryAction::Delivered | ResultDeliveryAction::TurnClosed => return,
                ResultDeliveryAction::RefreshAuthAndRetry | ResultDeliveryAction::RetryTransient => {
                    continue;
                }
                _ => return,
            },
            Err(_) => continue,
        }
    }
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

async fn post_gateway_json_with_timeout(
    client: &Client,
    gateway_url: &str,
    url: &str,
    body: &Value,
    timeout_s: u64,
) -> Result<(u16, Value), String> {
    let resp = crate::gateway::send_authed_infallible(gateway_url, || {
        client
            .post(url)
            .timeout(Duration::from_secs(timeout_s))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .header("X-Webbee-Instance", instance_id())
            .json(body)
    })
    .await
    .map_err(|e| format!("Network error: {}", e))?;
    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    Ok((status, val))
}

/// A refused session start as the window reads it: "Gateway HTTP <status> [<code>]: <message>". The gateway's
/// detail is a string or an object {error, message} (owner 12-18: zero credits answers 402 with
/// {"error":"insufficient_credits","message":"You have no credits left. Top up at ..."}). The window shows the message
/// and picks the top-up by the code, never by the wording.
pub(crate) fn start_refusal_text(status: u16, resp: &Value) -> String {
    let detail = resp.get("detail").unwrap_or(&Value::Null);
    let code = detail.get("error").and_then(Value::as_str).unwrap_or("");
    let message = detail
        .as_str()
        .or_else(|| detail.get("message").and_then(Value::as_str))
        .or_else(|| resp.get("message").and_then(Value::as_str))
        .unwrap_or("Failed to start agent session");
    if code.is_empty() {
        format!("Gateway HTTP {}: {}", status, message)
    } else {
        format!("Gateway HTTP {} [{}]: {}", status, code, message)
    }
}

async fn post_gateway_json(
    client: &Client,
    gateway_url: &str,
    url: &str,
    body: &Value,
) -> Result<(u16, Value), String> {
    post_gateway_json_with_timeout(client, gateway_url, url, body, POST_RESULT_TIMEOUT_S).await
}

async fn resolve_imperal_id(
    client: &Client,
    gateway_url: &str,
    cached_uid: Option<String>,
) -> Result<String, String> {
    if let Some(uid) = cached_uid {
        if !uid.trim().is_empty() {
            return Ok(uid);
        }
    }
    let url = format!("{}/v1/auth/me", gateway_url.trim_end_matches('/'));
    let resp = crate::gateway::send_authed_infallible(gateway_url, || {
        client.get(&url).header("Accept", "application/json")
    })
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

fn client_clock_fields() -> (String, String) {
    let now = chrono::Local::now();
    let client_now = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
    let tz_label = iana_time_zone::get_timezone()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let abbr = now.format("%Z").to_string();
            let trimmed = abbr.trim();
            if !trimmed.is_empty() {
                trimmed.to_string()
            } else {
                now.format("%:z").to_string()
            }
        });
    (client_now, tz_label)
}

fn merge_coding_context(
    from_runner: Option<Value>,
    workspace_root: &str,
    scope: WorkspaceScope,
    mode: &str,
    model_tier: &str,
    kernel_notes: bool,
    runner_tools: Option<&[String]>,
) -> Value {
    let (client_now, client_tz_label) = client_clock_fields();
    let client_os = match std::env::consts::OS {
        "macos" => "Darwin",
        "windows" => "Windows",
        _ => "Linux",
    };
    let os_access = os_access::inspect_os_file_access();

    let mut ctx = match from_runner {
        Some(Value::Object(mut obj)) => {
            // Canonical lightweight coding_context from `webbee tools-serve` (single source of truth
            // shared with the terminal, including lightweight `repo_profile`, `tree`, `git`, `checkouts`,
            // `verify_cmd`, `client_now`, `client_tz_label`, `client_tools`).
            obj.entry("cwd".to_string())
                .or_insert_with(|| Value::String(workspace_root.to_string()));
            obj.entry("client_now".to_string())
                .or_insert_with(|| Value::String(client_now));
            obj.entry("client_tz_label".to_string())
                .or_insert_with(|| Value::String(client_tz_label));
            obj.entry("client_os".to_string())
                .or_insert_with(|| Value::String(client_os.to_string()));
            if !obj.contains_key("client_tools") {
                obj.insert(
                    "client_tools".to_string(),
                    json!(runner_tools.unwrap_or(&[])),
                );
            }
            Value::Object(obj)
        }
        _ => {
            // Lightweight context for whole-computer (~) mode or fallback when `webbee tools-serve`
            // is unavailable/pre-0.7.56: never recursively walks `~` (avoids slow scans & macOS TCC cascades).
            let (repo_key, repo_root_str, checkouts) = if scope == WorkspaceScope::Computer {
                let rk = workspace::sha256_hex(workspace_root.as_bytes())[..12].to_string();
                (rk, workspace_root.to_string(), Vec::new())
            } else {
                let root_path = workspace::find_repo_root(Path::new(workspace_root));
                let rk = workspace::compute_repo_key(&root_path);
                (
                    rk,
                    root_path.to_string_lossy().to_string(),
                    collect_checkouts(workspace_root),
                )
            };
            json!({
                "cwd": workspace_root,
                "repo_key": repo_key,
                "repo_root": repo_root_str,
                "checkouts": checkouts,
                "client_now": client_now,
                "client_tz_label": client_tz_label,
                "client_os": client_os,
                "client_tools": runner_tools.unwrap_or(&[]),
            })
        }
    };

    if let Some(obj) = ctx.as_object_mut() {
        // Advertise native embedded Desktop Browser control tools alongside runner tools (#17)
        let entry = obj
            .entry("client_tools".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Some(arr) = entry.as_array_mut() {
            for bt in crate::desktop_browser::BROWSER_AGENT_TOOLS {
                if !arr.iter().any(|v| v.as_str() == Some(*bt)) {
                    arr.push(Value::String((*bt).to_string()));
                }
            }
        }
        obj.insert(
            "client_version".to_string(),
            Value::String(CLIENT_VERSION.to_string()),
        );
        obj.insert(
            "client_capabilities".to_string(),
            json!(CLIENT_CAPABILITIES),
        );
        obj.insert(
            "workspace_scope".to_string(),
            Value::String(scope.as_str().to_string()),
        );
        obj.insert(
            "strict_workspace_root".to_string(),
            Value::Bool(scope == WorkspaceScope::Folder),
        );
        obj.insert(
            "home_dir".to_string(),
            Value::String(os_access.home_dir.clone()),
        );
        obj.insert(
            "os_access".to_string(),
            json!({
                "os": os_access.os,
                "access_level": os_access.access_level,
                "home_readable": os_access.home_readable,
                "full_disk_access": os_access.full_disk_access,
                "sandbox": os_access.sandbox,
                "accessible_roots": os_access.accessible_roots,
            }),
        );
        obj.insert("mode".to_string(), Value::String(mode.to_string()));
        if !model_tier.trim().is_empty() {
            obj.insert(
                "model_tier".to_string(),
                Value::String(model_tier.to_string()),
            );
        }
        if kernel_notes {
            obj.insert("kernel_notes".to_string(), Value::Bool(true));
        }
    }

    ctx
}

async fn build_coding_context_json(
    workspace_root: &str,
    scope: WorkspaceScope,
    mode: &str,
    model_tier: &str,
    kernel_notes: bool,
    runner: Option<&crate::tools_runner::Runner>,
) -> Value {
    // In whole-computer mode (~), skip `tools-serve`'s repo-tree coding_context walk so we never
    // trigger macOS TCC popups across ~/Desktop, ~/Documents, ~/Downloads or stall on huge home trees.
    let from_runner = match (scope, runner) {
        (WorkspaceScope::Folder, Some(r)) => crate::tools_runner::coding_context(r).await,
        _ => None,
    };
    let tools = runner.map(|r| r.tools.as_slice());
    merge_coding_context(
        from_runner,
        workspace_root,
        scope,
        mode,
        model_tier,
        kernel_notes,
        tools,
    )
}

async fn post_result_with_retry(
    client: &Client,
    gateway_url: &str,
    session_id: &str,
    payload: &Value,
) -> Result<(), String> {
    let url = format!(
        "{}/v1/agent/sessions/{}/result",
        gateway_url.trim_end_matches('/'),
        session_id
    );
    let mut current_payload = payload.clone();
    let mut shrunk_payload = false;
    // Patient ~86s retry window (synced with webbee CLI `_result_delays`) so Wi-Fi/VPN blips never drop tool results.
    let delays = [0u64, 500, 1500, 3000, 6000, 10000, 15000, 20000, 30000];
    let mut last_err = String::from("delivery failed");

    for delay_ms in delays {
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        match post_gateway_json_with_timeout(
            client,
            gateway_url,
            &url,
            &current_payload,
            POST_RESULT_TIMEOUT_S,
        )
        .await
        {
            Ok((status, body)) => match classify_result_status(status) {
                ResultDeliveryAction::Delivered | ResultDeliveryAction::TurnClosed => return Ok(()),
                ResultDeliveryAction::RefreshAuthAndRetry => {
                    // `crate::gateway` already refreshed and retried once on 401; retry on next backoff slot.
                    last_err = format!("HTTP {}", status);
                    continue;
                }
                ResultDeliveryAction::ShrinkPayloadAndRetry if !shrunk_payload => {
                    shrunk_payload = true;
                    last_err = format!("HTTP {} payload too large", status);
                    current_payload = shrink_result_payload(&current_payload);
                    if let Ok((s2, _)) = post_gateway_json_with_timeout(
                        client,
                        gateway_url,
                        &url,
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
    session_id: &str,
    req_id: &str,
    payload: &Value,
    label: &str,
) -> bool {
    match post_result_with_retry(client, gateway_url, session_id, payload).await {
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

fn insert_device_meta(
    obj: &mut serde_json::Map<String, Value>,
    cwd: Option<&str>,
    repo_key: Option<&str>,
) {
    // Canonical StartRequest top-level device identity fields (OpenAPI POST /v1/agent/sessions).
    let dev_id = crate::keychain::device_id();
    if !dev_id.trim().is_empty() {
        obj.insert("device_id".to_string(), Value::String(dev_id));
    }
    if let Some(mid) = crate::desktop::local_machine_id().filter(|s| !s.trim().is_empty()) {
        obj.insert("machine_id".to_string(), Value::String(mid));
    }
    if let Some(host) = crate::desktop::local_hostname().filter(|s| !s.trim().is_empty()) {
        obj.insert("host".to_string(), Value::String(host));
    }
    // Extended device/workspace metadata belongs inside `coding_context` (additionalProperties: true),
    // never as unknown top-level keys on StartRequest.
    let mut extra = serde_json::Map::new();
    if let Some(dname) = crate::desktop::cached_device_name().filter(|s| !s.trim().is_empty()) {
        extra.insert("device_name".to_string(), Value::String(dname));
    }
    extra.insert(
        "device_kind".to_string(),
        Value::String(crate::gateway::runtime_surface().to_string()),
    );
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        extra.insert("cwd".to_string(), Value::String(dir.to_string()));
        extra.insert("workspace_root".to_string(), Value::String(dir.to_string()));
    }
    if let Some(rk) = repo_key.map(str::trim).filter(|s| !s.is_empty()) {
        extra.insert("repo_key".to_string(), Value::String(rk.to_string()));
    }
    if !extra.is_empty() {
        let ctx_val = obj
            .entry("coding_context".to_string())
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        if let Some(ctx_obj) = ctx_val.as_object_mut() {
            for (k, v) in extra {
                ctx_obj.entry(k).or_insert(v);
            }
        }
    }
}

fn encode_url_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub(crate) fn build_agent_stream_url(
    gateway_url: &str,
    session_id: &str,
    owner_id: Option<&str>,
    project_id: Option<&str>,
    observe: bool,
) -> String {
    let base = format!(
        "{}/v1/agent/sessions/{}/stream",
        gateway_url.trim_end_matches('/'),
        encode_url_component(session_id)
    );
    let mut params: Vec<String> = Vec::new();
    if let Some(oid) = owner_id.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(format!("owner_id={}", encode_url_component(oid)));
    }
    if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(format!("project_id={}", encode_url_component(pid)));
    }
    if observe {
        params.push("observe=true".to_string());
    }
    if params.is_empty() {
        base
    } else {
        format!("{}?{}", base, params.join("&"))
    }
}

/// Detect Zero-Trust Stream Security revocation events on `/v1/agent/sessions/{id}/stream`
/// from either the SSE `event:` header or the JSON frame body.
pub(crate) fn agent_stream_revocation_event(
    sse_event: Option<&str>,
    frame: &Value,
) -> Option<String> {
    let is_rev = |s: &str| {
        matches!(
            s.trim(),
            "access_revoked" | "session_revoked" | "stream_revoked"
        )
    };
    if let Some(ev) = sse_event.map(str::trim).filter(|s| is_rev(s)) {
        return Some(ev.to_string());
    }
    frame
        .get("type")
        .or_else(|| frame.get("action"))
        .or_else(|| frame.get("event"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| is_rev(s))
        .map(String::from)
}

/// Register a local Desktop agent session on the gateway BEFORE its first turn
/// (`POST /v1/agent/sessions/register`, `RegisterSessionRequest`) so it immediately gets a
/// canonical cloud `session_id`, binds its `project_id`, `label`, and machine locality metadata,
/// and can be shared or invited to projects right away without starting a workflow turn.
#[tauri::command(rename_all = "snake_case")]
pub async fn register_agent_session(
    req: Option<RegisterAgentSessionRequest>,
    request: Option<RegisterAgentSessionRequest>,
) -> Result<RegisterAgentSessionResponse, String> {
    let req = req
        .or(request)
        .ok_or_else(|| "Missing register agent session request payload".to_string())?;
    let settings = settings_store::load_settings_sync();
    let gateway_url = req
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url)
        .trim_end_matches('/')
        .to_string();

    crate::gateway::ensure_signed_in(&gateway_url)
        .await
        .map_err(|_| "Not signed in to Imperal Cloud. Please sign in first.".to_string())?;

    let scope = WorkspaceScope::resolve(
        req.workspace_scope.as_deref(),
        req.workspace_root.as_deref(),
    );
    let (ws_str, repo_key) = match os_access::resolve_execution_root(scope, req.workspace_root.as_deref()) {
        Ok(canonical) => {
            let ws = canonical.to_string_lossy().to_string();
            let rk = if scope == WorkspaceScope::Computer {
                workspace::sha256_hex(ws.as_bytes())[..12].to_string()
            } else {
                let repo_root = workspace::find_repo_root(&canonical);
                workspace::compute_repo_key(&repo_root)
            };
            (ws, rk)
        }
        Err(_) => (String::new(), String::new()),
    };

    let reg_surface = req
        .surface
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| crate::gateway::runtime_surface());

    let client = crate::gateway::http_client_with_timeout(15)?;

    let mut body = json!({
        "surface": reg_surface,
        "device_kind": crate::gateway::runtime_surface(),
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(pid) = req.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert("project_id".to_string(), Value::String(pid.to_string()));
        }
        if let Some(lbl) = req.label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert("label".to_string(), Value::String(lbl.to_string()));
        }
        if let Some(slot) = req.slot_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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
        let dev_id = crate::keychain::device_id();
        if !dev_id.trim().is_empty() {
            obj.insert("device_id".to_string(), Value::String(dev_id));
        }
        if let Some(mid) = crate::desktop::local_machine_id().filter(|s| !s.trim().is_empty()) {
            obj.insert("machine_id".to_string(), Value::String(mid));
        }
        if let Some(host) = crate::desktop::local_hostname().filter(|s| !s.trim().is_empty()) {
            obj.insert("host".to_string(), Value::String(host));
        }
        if let Some(dname) = crate::desktop::cached_device_name().filter(|s| !s.trim().is_empty()) {
            obj.insert("device_name".to_string(), Value::String(dname));
        }
        if !ws_str.is_empty() {
            obj.insert("cwd".to_string(), Value::String(ws_str.clone()));
        }
        if !repo_key.is_empty() {
            obj.insert("repo_key".to_string(), Value::String(repo_key));
        }
        obj.insert(
            "coding_context".to_string(),
            json!({
                "workspace_scope": scope.as_str(),
                "strict_workspace_root": scope == WorkspaceScope::Folder,
                "cwd": ws_str,
            }),
        );
    }

    let url = format!("{}/v1/agent/sessions/register", gateway_url);
    let (status, resp_val) = post_gateway_json(&client, &gateway_url, &url, &body).await?;
    if !(200..300).contains(&status) {
        return Err(start_refusal_text(status, &resp_val));
    }

    let session_id = resp_val
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Gateway register response missing session_id".to_string())?
        .to_string();
    let requested_label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let label = resp_val
        .get("label")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or(requested_label);
    if let Some(ref lbl) = label {
        remember_session_label(&session_id, lbl);
    }
    let project_id = resp_val
        .get("project_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| req.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from));
    let registered = resp_val
        .get("registered")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    Ok(RegisterAgentSessionResponse {
        session_id,
        project_id,
        label,
        registered,
    })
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

    crate::gateway::ensure_signed_in(&gateway_url)
        .await
        .map_err(|_| "Not signed in to Imperal Cloud. Please sign in first.".to_string())?;
    let cached_uid = crate::gateway::cached_user_id().await;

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

    let scope = WorkspaceScope::resolve(
        req.workspace_scope.as_deref(),
        req.workspace_root.as_deref(),
    );
    let canonical_ws = os_access::resolve_execution_root(scope, req.workspace_root.as_deref())?;
    let ws_str = canonical_ws.to_string_lossy().to_string();
    let repo_key = if scope == WorkspaceScope::Computer {
        workspace::sha256_hex(ws_str.as_bytes())[..12].to_string()
    } else {
        let repo_root = workspace::find_repo_root(&canonical_ws);
        workspace::compute_repo_key(&repo_root)
    };

    let client = crate::gateway::sse_http_client()?;

    let imperal_id = resolve_imperal_id(&client, &gateway_url, cached_uid).await?;

    // the folder's tool runner first: the turn starts with every tool - a first install waits here, and the agent's
    // window shows it ("installing the agent's tools", or the reason with Retry)
    let runner = crate::tools_runner::for_step_scoped(&ws_str, &gateway_url, scope).await;
    let coding_context = build_coding_context_json(
        &ws_str,
        scope,
        &mode,
        &model_tier,
        kernel_notes,
        runner.as_deref(),
    )
    .await;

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

    let steer_iid = req
        .steer_iid
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let turn_surface = req
        .surface
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| crate::gateway::runtime_surface());
    let mut body = json!({
        "user_id": imperal_id,
        "task": composed_task,
        "surface": turn_surface,
        "coding_context": coding_context,
        "start_now": true,
        "steer_iid": steer_iid,
    });

    if let Some(obj) = body.as_object_mut() {
        if let Some(sid) = req
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            obj.insert("session_id".to_string(), Value::String(sid.to_string()));
        }
        if let Some(pid) = req
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            obj.insert("project_id".to_string(), Value::String(pid.to_string()));
        }
        if let Some(lbl) = req
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            obj.insert("label".to_string(), Value::String(lbl.to_string()));
        }
        insert_device_meta(obj, Some(&ws_str), Some(&repo_key));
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
    let (status, resp_val) =
        post_gateway_json(&client, &gateway_url, &start_url, &body).await?;

    if !(200..300).contains(&status) {
        return Err(start_refusal_text(status, &resp_val));
    }

    let session_id = resp_val
        .get("session_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gateway response missing session_id".to_string())?
        .to_string();
    if let Some(lbl) = req.label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        remember_session_label(&session_id, lbl);
    }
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
    let ws_clone = ws_str.clone();
    let mode_cell = Arc::new(std::sync::RwLock::new(mode.clone()));
    let mode_clone = Arc::clone(&mode_cell);

    let handle = tokio::spawn(async move {
        // the folder's runner stays the same for the whole turn: a new set is taken in only between turns (the
        // executor keeps what the agent saw of each file for the turn); ended or stopped, the hold goes with it
        let _turn = crate::tools_runner::turn_runs_scoped(scope, &ws_clone);
        let was_revoked = run_sse_loop(
            app_clone.clone(),
            client.clone(),
            gw_clone.clone(),
            sid_clone.clone(),
            start_id,
            tid_clone,
            ws_clone,
            scope,
            mode_clone,
            marathon,
            None,
            None,
            false,
        )
        .await;

        if let Ok(mut runs) = active_runs().lock() {
            runs.remove(&sid_clone);
        }
        // Gap #3: keep polling pending-steer in the background for late finals and attach hints while idle
        if !was_revoked {
            spawn_idle_poller(app_clone, client, gw_clone, sid_clone);
        }
    });

    if let Ok(mut runs) = active_runs().lock() {
        runs.insert(
            session_id.clone(),
            ActiveRun {
                handle,
                gateway_url,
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
        workspace_scope: scope.as_str().to_string(),
    })
}

/// Seconds without a byte after which an agent stream is read again (owner 12-18: never stay dropped). The gateway
/// sends a heartbeat every 25 s, so 45 s of silence is a dead connection.
const STREAM_IDLE_SECS: u64 = 45;

/// The agent stream stops for good only when the person ended the session: 410 (the contract with the gateway,
/// 12-18 -- "nothing else stops a client"). Everything else -- 401 (refreshed), any other 4xx, any 5xx, a cut
/// connection -- is waited out and read again, for as long as the window is open.
fn stream_status_is_final(status: u16) -> bool {
    status == 410
}

/// 1 s, 2 s, 4 s ... up to 15 s.
fn next_backoff(ms: u64) -> u64 {
    (ms.saturating_mul(2)).min(15_000)
}

/// Up to a quarter more, so many clients cut by one gateway restart do not come back in the same millisecond.
fn with_jitter(ms: u64) -> u64 {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    ms + nanos % (ms / 4 + 1)
}

#[allow(clippy::too_many_arguments)]
async fn run_sse_loop(
    app: AppHandle,
    client: Client,
    gateway_url: String,
    session_id: String,
    initial_last_id: String,
    task_id: String,
    workspace_root: String,
    workspace_scope: WorkspaceScope,
    mode: Arc<std::sync::RwLock<String>>,
    marathon: bool,
    owner_id: Option<String>,
    project_id: Option<String>,
    observe: bool,
) -> bool {
    let mut client = client;
    let mut last_id = initial_last_id;
    let req_cache: Arc<Mutex<ReqCache>> = Arc::new(Mutex::new(ReqCache::default()));
    let mut seen_confirms: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut wake_detector = WakeDetector::new();
    let mut active_proof_mode = String::new();
    let active_confirm_req: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let io_lock = Arc::new(RwLock::new(()));
    let mut child_tasks = AbortTasksOnDrop::new();
    let mut backoff_ms = 1000u64;
    let mut was_revoked = false;
    let stream_url = build_agent_stream_url(
        &gateway_url,
        &session_id,
        owner_id.as_deref(),
        project_id.as_deref(),
        observe,
    );

    emit_agent_frame(
        &app,
        json!({
            "session_id": session_id,
            "type": "session_started",
            "task_id": task_id,
            "workspace_root": workspace_root,
            "workspace_scope": workspace_scope.as_str(),
        }),
        &session_id,
    );

    'outer: loop {
        if wake_detector.woke_up() {
            // System slept or network clock jumped: discard stale pooled connections immediately.
            if let Ok(fresh) = crate::gateway::sse_http_client() {
                client = fresh;
            }
            backoff_ms = 1000;
        }
        let resp_res = crate::gateway::send_authed_infallible(&gateway_url, || {
            client
                .get(&stream_url)
                .header("Accept", "text/event-stream")
                .header("Last-Event-ID", &last_id)
                .header("X-Webbee-Instance", instance_id())
        })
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
                tokio::time::sleep(Duration::from_millis(with_jitter(backoff_ms))).await;
                backoff_ms = next_backoff(backoff_ms);
                continue;
            }
        };

        let status = resp.status().as_u16();
        if status >= 400 {
            if stream_status_is_final(status) {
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
            emit_agent_frame(
                &app,
                json!({
                    "session_id": session_id,
                    "type": "reconnecting",
                    "error": format!("HTTP {}", status),
                }),
                &session_id,
            );
            tokio::time::sleep(Duration::from_millis(with_jitter(backoff_ms))).await;
            backoff_ms = next_backoff(backoff_ms);
            continue;
        }

        backoff_ms = 1000;
        // back after a cut: the stream replays from Last-Event-ID, so nothing said while away is lost
        let mut buffer = String::new();
        let mut current_id: Option<String> = None;
        let mut current_event: Option<String> = None;
        let mut data_lines: Vec<String> = Vec::new();

        // a stream that sends nothing for STREAM_IDLE_SECS is taken as dead (half-open after sleep or a Wi-Fi
        // change) and is read again from the last event id
        while let Ok(Ok(Some(chunk))) =
            tokio::time::timeout(Duration::from_secs(STREAM_IDLE_SECS), resp.chunk()).await
        {
            let chunk_str = String::from_utf8_lossy(&chunk);
            buffer.push_str(&chunk_str);

            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim_end_matches('\r').to_string();
                buffer.drain(..=pos);

                if line.is_empty() {
                    let eid = current_id.take().unwrap_or_default();
                    let sse_ev = current_event.take();
                    if !data_lines.is_empty() || sse_ev.is_some() {
                        let raw = data_lines.join("\n");
                        data_lines.clear();
                        let parsed = if raw.trim().is_empty() {
                            Ok(json!({}))
                        } else {
                            serde_json::from_str::<Value>(&raw)
                        };
                        if let Ok(mut frame) = parsed {
                            if let Some(rev_ev) =
                                agent_stream_revocation_event(sse_ev.as_deref(), &frame)
                            {
                                let reason = frame
                                    .get("reason")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or(rev_ev.as_str())
                                    .to_string();
                                emit_agent_frame(
                                    &app,
                                    json!({
                                        "session_id": session_id,
                                        "type": rev_ev,
                                        "revoked": true,
                                        "reason": reason,
                                        "data": frame,
                                    }),
                                    &session_id,
                                );
                                if rev_ev == "session_revoked" {
                                    let _ = app.emit(
                                        "hub_stream_revoked",
                                        json!({
                                            "event": rev_ev,
                                            "reason": reason,
                                            "data": frame,
                                        }),
                                    );
                                    crate::keychain::clear_credentials_local_only(&reason).await;
                                }
                                was_revoked = true;
                                break 'outer;
                            }
                            if let Some((ctrl_ev, ctrl_data)) =
                                crate::hub_events::stream_control_event_of(sse_ev.as_deref(), &frame)
                            {
                                let reason = ctrl_data
                                    .get("reason")
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .unwrap_or(ctrl_ev.as_str())
                                    .to_string();
                                if ctrl_ev == "token_expired" {
                                    let _ = crate::gateway::force_refresh_session(Some(
                                        gateway_url.as_str(),
                                    ))
                                    .await;
                                } else if crate::hub_events::should_reset_cursor_on_reconnect(
                                    &ctrl_data,
                                ) {
                                    last_id.clear();
                                }
                                emit_agent_frame(
                                    &app,
                                    json!({
                                        "session_id": session_id,
                                        "type": "reconnecting",
                                        "event": ctrl_ev,
                                        "reason": reason,
                                    }),
                                    &session_id,
                                );
                                break;
                            }
                            if !eid.is_empty() && crate::local_db::is_valid_sync_cursor_id(&eid) {
                                last_id = eid.clone();
                            }
                            if raw.trim().is_empty() {
                                continue;
                            }
                            // K2: a late final is acked as "final.<its stream id>" -- the frame carries the id
                            if let (false, Some(obj)) = (eid.is_empty(), frame.as_object_mut()) {
                                obj.entry("_sse_id".to_string()).or_insert(Value::String(eid.clone()));
                            }
                            let mode_now = mode.read().map(|m| m.clone()).unwrap_or_default();
                            let should_stop = handle_stream_frame(
                                &app,
                                &client,
                                &gateway_url,
                                &session_id,
                                &task_id,
                                &workspace_root,
                                workspace_scope,
                                &mode_now,
                                marathon,
                                &req_cache,
                                &mut seen_confirms,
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
                } else if let Some(rest) = line.strip_prefix("event:") {
                    current_event = Some(rest.trim().to_string());
                } else if let Some(rest) = line.strip_prefix("data:") {
                    data_lines.push(rest.trim_start().to_string());
                }
            }
        }

        // Stream broke or hit STREAM_IDLE_SECS: rebuild HTTP pool on wake or idle drop so reconnect uses a fresh socket.
        if wake_detector.woke_up() {
            if let Ok(fresh) = crate::gateway::sse_http_client() {
                client = fresh;
            }
        }
        tokio::time::sleep(Duration::from_millis(800)).await;
    }

    // a final that came after this window had stopped reading waits in the inbox: draw it once now
    if !was_revoked {
        drain_late_answers(&app, &client, &gateway_url, &session_id).await;
    }

    emit_agent_frame(
        &app,
        json!({
            "session_id": session_id,
            "type": "stream_ended",
            "revoked": was_revoked,
        }),
        &session_id,
    );
    was_revoked
}

#[allow(clippy::too_many_arguments)]
async fn handle_stream_frame(
    app: &AppHandle,
    client: &Client,
    gateway_url: &str,
    session_id: &str,
    task_id: &str,
    workspace_root: &str,
    workspace_scope: WorkspaceScope,
    mode: &str,
    marathon: bool,
    req_cache: &Arc<Mutex<ReqCache>>,
    seen_confirms: &mut std::collections::HashSet<String>,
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
            ack_late_final(client, gateway_url, session_id, &iid).await;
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

            if req_id.is_empty() {
                return false;
            }
            let existing_entry = req_cache.lock().ok().and_then(|c| c.get(&req_id));
            match existing_entry {
                Some(ReqEntry::Done(cached_payload)) => {
                    // Kernel re-dispatched a completed req_id after a network blip: re-POST cached result immediately!
                    let app_c = app.clone();
                    let client_c = client.clone();
                    let gw_c = gateway_url.to_string();
                    let sid_c = session_id.to_string();
                    child_tasks.push(tokio::spawn(async move {
                        post_result_or_note(
                            &app_c,
                            &client_c,
                            &gw_c,
                            &sid_c,
                            &req_id,
                            &cached_payload,
                            "tool (replay)",
                        )
                        .await;
                    }));
                    return false;
                }
                Some(ReqEntry::Running) => {
                    // Tool is still executing locally: re-ACK if asked, never run twice.
                    if needs_ack {
                        let client_c = client.clone();
                        let gw_c = gateway_url.to_string();
                        let sid_c = session_id.to_string();
                        child_tasks.push(tokio::spawn(async move {
                            post_ack_with_retry(&client_c, &gw_c, &sid_c, &req_id).await;
                        }));
                    }
                    return false;
                }
                None => {
                    if let Ok(mut c) = req_cache.lock() {
                        c.mark_running(&req_id);
                    }
                }
            }

            // Gap #2: execute tools off the SSE frame-read task; read-only tools run concurrently via RwLock::read,
            // mutating tools serialize via RwLock::write (mirror of webbee/session.py).
            let app_c = app.clone();
            let client_c = client.clone();
            let gw_c = gateway_url.to_string();
            let sid_c = session_id.to_string();
            let ws_c = workspace_root.to_string();
            let mode_c = mode.to_string();
            let lock_c = Arc::clone(io_lock);
            let cache_c = Arc::clone(req_cache);

            child_tasks.push(tokio::spawn(async move {
                if needs_ack {
                    post_ack_with_retry(&client_c, &gw_c, &sid_c, &req_id).await;
                }

                // every tool runs in the terminal's own executor (owner 12-14: one executor, nothing hard-coded here);
                // within a turn it is always the same runner (a newer set is taken in only between turns)
                crate::jobs::tool_started(&req_id, &sid_c, &tool, &args);
                // the call's own run time, measured here where it runs (owner 12-15: a step's time is its call's, never
                // the gap between two frames the window happened to receive -- `ls -la` was shown as 1560.0s)
                let mut call_ms: Option<u64> = None;
                let result_val = if crate::desktop_browser::is_browser_tool(&tool) {
                    if mode_c == "plan" && matches!(tool.as_str(), "browser_click" | "browser_type") {
                        json!({
                            "ok": false,
                            "content": format!("plan mode: {} modifies page state -- not run", tool)
                        })
                    } else {
                        let t0 = std::time::Instant::now();
                        let out = crate::desktop_browser::execute_agent_tool(
                            &app_c,
                            &sid_c,
                            &tool,
                            &args,
                        )
                        .await;
                        call_ms = Some(t0.elapsed().as_millis() as u64);
                        out
                    }
                } else {
                    match crate::tools_runner::for_step_scoped(&ws_c, &gw_c, workspace_scope).await {
                        None => {
                            let why = crate::tools_runner::why_not_scoped(&ws_c, workspace_scope).await;
                            json!({
                                "ok": false,
                                "content": if why.is_empty() {
                                    "the agent's tools are not ready on this computer yet".to_string()
                                } else {
                                    format!("the agent's tools are not ready on this computer yet: {}", why)
                                }
                            })
                        }
                        // a tool the executor did not name is never sent to it
                        Some(r) if !r.knows(&tool) => json!({
                            "ok": false,
                            "content": format!("{} is not a tool of this computer's agent", tool)
                        }),
                        // plan mode fails closed: only the executor's own read-only allowlist runs
                        Some(r) if mode_c == "plan" && !r.plan_allows(&tool) => json!({
                            "ok": false,
                            "content": format!("plan mode: {} is not a read-only tool -- not run", tool)
                        }),
                        Some(r) => {
                            let mut v = if r.changes(&tool) {
                                let _write_guard = lock_c.write().await;
                                let t0 = std::time::Instant::now();
                                let out = crate::tools_runner::call_with_recovery_scoped(
                                    Arc::clone(&r),
                                    &ws_c,
                                    &gw_c,
                                    workspace_scope,
                                    &tool,
                                    &args,
                                    &sid_c,
                                )
                                .await;
                                call_ms = Some(t0.elapsed().as_millis() as u64);
                                out
                            } else {
                                let _read_guard = lock_c.read().await;
                                let t0 = std::time::Instant::now();
                                let out = crate::tools_runner::call_with_recovery_scoped(
                                    Arc::clone(&r),
                                    &ws_c,
                                    &gw_c,
                                    workspace_scope,
                                    &tool,
                                    &args,
                                    &sid_c,
                                )
                                .await;
                                call_ms = Some(t0.elapsed().as_millis() as u64);
                                out
                            };
                            // where a changed file is (repository, branch, path) - for the person's eyes
                            let rel = v.get("path").and_then(|p| p.as_str()).map(str::to_string);
                            if let (Some(rel), Some(o)) = (rel, v.as_object_mut()) {
                                let target_res = match workspace_scope {
                                    WorkspaceScope::Folder => workspace::resolve_within_workspace(&ws_c, &rel),
                                    WorkspaceScope::Computer => os_access::resolve_in_computer_scope(&ws_c, &rel),
                                };
                                if let Ok(target) = target_res {
                                    o.insert("place".to_string(), change_place(&target));
                                }
                            }
                            v
                        }
                    }
                };

                crate::jobs::tool_finished(&req_id);
                // one source of a step's time (owner 12-15): the executor's own measure when it sends one, else ours
                // around the call; it rides the result to the cloud too, so the kernel and every surface show it
                let call_ms = result_val.get("duration_ms").and_then(|v| v.as_u64()).or(call_ms);
                let mut result_val = result_val;
                if let (Some(ms), Some(o)) = (call_ms, result_val.as_object_mut()) {
                    o.entry("duration_ms".to_string()).or_insert(json!(ms));
                }
                emit_agent_frame(
                    &app_c,
                    json!({
                        "session_id": sid_c,
                        "type": "local_tool_done",
                        "req_id": req_id,
                        "tool": tool,
                        "args": args,
                        "result": result_val,
                        "duration_ms": call_ms,
                    }),
                    &sid_c,
                );

                // the diff and the place are for the person's eyes (owner 12-13); the model wrote that text itself,
                // so they are not sent back to it - no tokens spent twice on the same lines
                let mut for_model = result_val;
                if let Some(o) = for_model.as_object_mut() {
                    for k in ["diff", "place", "places", "path"] {
                        o.remove(k);
                    }
                }
                let capped = cap_result_payload(&req_id, for_model);
                if let Ok(mut c) = cache_c.lock() {
                    c.mark_done(&req_id, capped.clone());
                }
                post_result_or_note(&app_c, &client_c, &gw_c, &sid_c, &req_id, &capped, "tool").await;
            }));
            false
        }

        "confirm_request" => {
            let req_id = frame
                .get("req_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if req_id.is_empty() || seen_confirms.contains(&req_id) {
                return false;
            }
            seen_confirms.insert(req_id.clone());

            let app_c = app.clone();
            let client_c = client.clone();
            let gw_c = gateway_url.to_string();
            let sid_c = session_id.to_string();

            if let Some(res_obj) = confirm_auto {
                let out = json!({ "req_id": req_id, "result": res_obj });
                child_tasks.push(tokio::spawn(async move {
                    post_result_or_note(&app_c, &client_c, &gw_c, &sid_c, &req_id, &out, "confirmation").await;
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
                    post_result_or_note(&app_c, &client_c, &gw_c, &sid_c, &req_id, &out, "confirmation").await;
                }
            }));
            false
        }

        "marathon_complete" | "marathon_paused" => true,
        // another window took this session (gateway executor lease): this one stops reading, quietly
        "superseded" | "access_revoked" | "session_revoked" | "stream_revoked" => true,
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
    crate::gateway::ensure_signed_in(&gateway_url)
        .await
        .map_err(|_| "Not signed in to Imperal Cloud. Please sign in first.".to_string())?;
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

    let scope = WorkspaceScope::resolve(
        req.workspace_scope.as_deref(),
        req.workspace_root.as_deref(),
    );
    let canonical_ws = os_access::resolve_execution_root(scope, req.workspace_root.as_deref())
        .unwrap_or_else(|_| os_access::default_home_dir());
    let ws_str = canonical_ws.to_string_lossy().to_string();
    let repo_key = if scope == WorkspaceScope::Computer {
        workspace::sha256_hex(ws_str.as_bytes())[..12].to_string()
    } else {
        let repo_root = workspace::find_repo_root(&canonical_ws);
        workspace::compute_repo_key(&repo_root)
    };

    let client = crate::gateway::sse_http_client()?;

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
    let ws_clone = ws_str.clone();
    let mode_cell = Arc::new(std::sync::RwLock::new(mode));
    let mode_clone = Arc::clone(&mode_cell);
    let owner_id_clone = req
        .owner_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let project_id_clone = req
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let observe = req.observe.unwrap_or(false);

    let handle = tokio::spawn(async move {
        // the folder's runner stays the same for the whole turn: a new set is taken in only between turns (the
        // executor keeps what the agent saw of each file for the turn); ended or stopped, the hold goes with it
        let _turn = crate::tools_runner::turn_runs_scoped(scope, &ws_clone);
        let is_shared_observe = observe || owner_id_clone.is_some();
        let was_revoked = run_sse_loop(
            app_clone.clone(),
            client.clone(),
            gw_clone.clone(),
            sid_clone.clone(),
            last_id,
            tid_clone,
            ws_clone,
            scope,
            mode_clone,
            marathon,
            owner_id_clone,
            project_id_clone,
            observe,
        )
        .await;

        if let Ok(mut runs) = active_runs().lock() {
            runs.remove(&sid_clone);
        }
        if !was_revoked && !is_shared_observe {
            spawn_idle_poller(app_clone, client, gw_clone, sid_clone);
        }
    });

    if let Ok(mut runs) = active_runs().lock() {
        runs.insert(
            session_id.clone(),
            ActiveRun {
                handle,
                gateway_url,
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
        workspace_scope: scope.as_str().to_string(),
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
    if crate::gateway::ensure_signed_in(&gw).await.is_err() {
        return Ok(false);
    }
    if is_session_running(&sid) {
        return Ok(true);
    }
    let client = crate::gateway::sse_http_client()?;
    spawn_idle_poller_with_opts(app, client, gw, sid, true);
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
        crate::tools_runner::cancel_all().await;
        let client = crate::gateway::http_client_with_timeout(10)?;
        let url = format!("{}/v1/agent/sessions/{}/cancel", run.gateway_url, sid);
        let cancelled = matches!(
            crate::gateway::send_authed_infallible(&run.gateway_url, || client.post(&url)).await,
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
        let poll_client = crate::gateway::sse_http_client()?;
        spawn_idle_poller(app, poll_client, run.gateway_url, sid);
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
    let settings = settings_store::load_settings_sync();
    let sid = session_id.or(run_id).unwrap_or_default();
    if sid.trim().is_empty() {
        return Ok(false);
    }
    let sid = sid.trim().to_string();
    let (gw, mode_cell) = run_endpoint(&sid, &settings.gateway_url);
    if crate::gateway::ensure_signed_in(&gw).await.is_err() {
        return Ok(false);
    }
    let client = crate::gateway::http_client_with_timeout(10)?;
    let url = format!("{}/v1/agent/sessions/{}/mode", gw, sid);
    let (status, _) = post_gateway_json(&client, &gw, &url, &json!({ "mode": mode })).await?;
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
    let settings = settings_store::load_settings_sync();
    let sid = session_id.or(run_id).unwrap_or_default();
    if sid.trim().is_empty() {
        return Ok(false);
    }
    let sid = sid.trim().to_string();
    let (gw, _) = run_endpoint(&sid, &settings.gateway_url);
    if crate::gateway::ensure_signed_in(&gw).await.is_err() {
        return Ok(false);
    }
    let client = crate::gateway::http_client_with_timeout(10)?;
    let url = format!("{}/v1/agent/sessions/{}/tier", gw, sid);
    let (status, _) = post_gateway_json(&client, &gw, &url, &json!({ "tier": tier })).await?;
    Ok((200..300).contains(&status))
}

/// Syncs a coding/agent session's canonical display label via the authoritative gateway route
/// `PATCH /v1/agent/sessions/{session_id}/label` (`{"label": "<1..64 chars>"}`) so every
/// surface (Mac, Linux, Mobile, Web) converges immediately with anti-clobber protection.
#[tauri::command(rename_all = "snake_case")]
pub async fn set_agent_session_label(
    session_id: Option<String>,
    run_id: Option<String>,
    label: String,
) -> Result<bool, String> {
    let sid = session_id.or(run_id).unwrap_or_default();
    let sid = sid.trim().to_string();
    if sid.is_empty() {
        return Ok(false);
    }
    // Mirror gateway `sanitize_label`: strip control chars, collapse whitespace, enforce 64-char ceiling.
    let collapsed: String = label
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let clean: String = collapsed.chars().take(64).collect();
    if clean.is_empty() {
        return Ok(false);
    }
    remember_session_label(&sid, &clean);
    let settings = settings_store::load_settings_sync();
    let (gw, _) = run_endpoint(&sid, &settings.gateway_url);
    if crate::gateway::ensure_signed_in(&gw).await.is_err() {
        return Ok(false);
    }
    let client = crate::gateway::http_client_with_timeout(10)?;
    let url = format!("{}/v1/agent/sessions/{}/label", gw, sid);
    let body = json!({ "label": clean });
    let resp = crate::gateway::send_authed_infallible(&gw, || {
        client
            .patch(&url)
            .header("Accept", "application/json")
            .json(&body)
    })
    .await;
    if let Ok(r) = resp {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                if let Some(server_label) = v
                    .get("label")
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    remember_session_label(&sid, server_label);
                }
            }
            return Ok(true);
        }
    }
    return Ok(false);
}

/// Fetches the canonical `MemoryAccessPolicy` for an agent session (§2.4):
/// `GET /v1/agent/sessions/{session_id}/memory-policy`
#[tauri::command(rename_all = "snake_case")]
pub async fn get_agent_memory_policy(
    session_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("Missing session_id".to_string());
    }
    let settings = settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| run_endpoint(sid, &settings.gateway_url).0)
        .trim_end_matches('/')
        .to_string();
    crate::gateway::ensure_signed_in(&gw)
        .await
        .map_err(|_| "Not signed in to Imperal Cloud.".to_string())?;
    let client = crate::gateway::http_client_with_timeout(12)?;
    let url = format!("{}/v1/agent/sessions/{}/memory-policy", gw, sid);
    let resp = crate::gateway::send_authed_infallible(&gw, || {
        client.get(&url).header("Accept", "application/json")
    })
    .await?;
    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), body_text));
    }
    serde_json::from_str::<Value>(&body_text)
        .map_err(|e| format!("Invalid memory policy JSON: {}", e))
}

/// Updates the canonical `MemoryAccessPolicy` for an agent session (§2.4):
/// `PATCH /v1/agent/sessions/{session_id}/memory-policy`
#[tauri::command(rename_all = "snake_case")]
pub async fn update_agent_memory_policy(
    session_id: String,
    policy: Value,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("Missing session_id".to_string());
    }
    let settings = settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| run_endpoint(sid, &settings.gateway_url).0)
        .trim_end_matches('/')
        .to_string();
    crate::gateway::ensure_signed_in(&gw)
        .await
        .map_err(|_| "Not signed in to Imperal Cloud.".to_string())?;
    let client = crate::gateway::http_client_with_timeout(12)?;
    let url = format!("{}/v1/agent/sessions/{}/memory-policy", gw, sid);
    let resp = crate::gateway::send_authed_infallible(&gw, || {
        client
            .patch(&url)
            .header("Accept", "application/json")
            .json(&policy)
    })
    .await?;
    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), body_text));
    }
    serde_json::from_str::<Value>(&body_text)
        .map_err(|e| format!("Invalid memory policy response JSON: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_start_keeps_the_gateways_code_and_message() {
        let out_of_credits = json!({"detail": {"error": "insufficient_credits", "message": "You have no credits left."}});
        assert_eq!(
            start_refusal_text(402, &out_of_credits),
            "Gateway HTTP 402 [insufficient_credits]: You have no credits left."
        );
        assert_eq!(start_refusal_text(403, &json!({"detail": "forbidden"})), "Gateway HTTP 403: forbidden");
        assert_eq!(start_refusal_text(500, &json!({})), "Gateway HTTP 500: Failed to start agent session");
    }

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
    fn test_stream_stops_only_on_a_definite_answer() {
        assert!(stream_status_is_final(410));
        for s in [400u16, 401, 403, 404, 408, 409, 425, 429, 500, 502, 503, 504] {
            assert!(!stream_status_is_final(s), "{s}");
        }
        assert_eq!(next_backoff(1000), 2000);
        assert_eq!(next_backoff(12_000), 15_000);
        assert_eq!(next_backoff(15_000), 15_000);
        for _ in 0..50 {
            let j = with_jitter(4000);
            assert!((4000..=5000).contains(&j), "{j}");
        }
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
    fn test_merge_coding_context_preserves_runner_payload_and_overlays_desktop_fields() {
        let runner_ctx = json!({
            "cwd": "/tmp/ws",
            "git": "## main",
            "tree": "src/app.py",
            "repo_key": "abc123def456",
            "repo_root": "/tmp/ws",
            "client_now": "2026-12-19T12:00:00+02:00",
            "client_tz_label": "Europe/Kyiv",
            "client_os": "Darwin",
            "client_tools": ["read_file", "edit_file"],
            "verify_cmd": "pytest -q",
            "repo_profile": {
                "file_count": 12,
                "languages": {"python": 12},
                "content_digest": "deadbeef"
            }
        });
        let merged = merge_coding_context(
            Some(runner_ctx),
            "/tmp/ws",
            WorkspaceScope::Folder,
            "autopilot",
            "supersmart",
            true,
            None,
        );
        assert_eq!(merged["client_now"], "2026-12-19T12:00:00+02:00");
        assert_eq!(merged["client_tz_label"], "Europe/Kyiv");
        assert_eq!(merged["verify_cmd"], "pytest -q");
        assert_eq!(merged["repo_profile"]["file_count"], 12);
        assert_eq!(merged["repo_profile"]["content_digest"], "deadbeef");
        assert!(merged["repo_profile"].get("endpoints").is_none());
        assert!(merged["repo_profile"].get("schemas").is_none());
        assert_eq!(merged["client_version"], CLIENT_VERSION);
        assert_eq!(merged["client_capabilities"], json!(CLIENT_CAPABILITIES));
        assert_eq!(merged["workspace_scope"], "folder");
        assert_eq!(merged["strict_workspace_root"], true);
        assert_eq!(merged["mode"], "autopilot");
        assert_eq!(merged["model_tier"], "supersmart");
        assert_eq!(merged["kernel_notes"], true);
    }

    #[test]
    fn test_merge_coding_context_fallback_includes_client_now_and_tz_label() {
        let tmp = std::env::temp_dir();
        let tools = vec!["read_file".to_string()];
        let fallback = merge_coding_context(
            None,
            &tmp.to_string_lossy(),
            WorkspaceScope::Folder,
            "default",
            "",
            false,
            Some(&tools),
        );
        let now = fallback["client_now"].as_str().unwrap_or("");
        let tz = fallback["client_tz_label"].as_str().unwrap_or("");
        assert!(now.contains('T') && now.len() >= 19, "expected RFC3339 client_now, got {now}");
        assert!(!tz.is_empty(), "expected non-empty client_tz_label");
        assert_eq!(fallback["client_version"], CLIENT_VERSION);
        assert_eq!(fallback["client_capabilities"], json!(CLIENT_CAPABILITIES));
        assert_eq!(
            fallback["client_tools"],
            json!([
                "read_file",
                "browser_open",
                "browser_navigate",
                "browser_read",
                "browser_click",
                "browser_type",
                "browser_scroll",
                "browser_close"
            ])
        );
        assert_eq!(fallback["workspace_scope"], "folder");
        assert_eq!(fallback["strict_workspace_root"], true);
        assert_eq!(fallback["mode"], "default");
        assert!(fallback.get("model_tier").is_none());
        assert!(fallback.get("kernel_notes").is_none());
    }

    #[test]
    fn test_merge_coding_context_computer_scope_sets_os_access_and_skips_home_checkouts() {
        let home = os_access::default_home_dir();
        let tools = vec!["read_file".to_string(), "bash".to_string()];
        let ctx = merge_coding_context(
            None,
            &home.to_string_lossy(),
            WorkspaceScope::Computer,
            "autopilot",
            "",
            false,
            Some(&tools),
        );
        assert_eq!(ctx["workspace_scope"], "computer");
        assert_eq!(ctx["strict_workspace_root"], false);
        assert_eq!(ctx["checkouts"], json!([]));
        assert!(!ctx["home_dir"].as_str().unwrap_or("").is_empty());
        assert!(ctx["os_access"].is_object());
        assert!(matches!(
            ctx["os_access"]["os"].as_str().unwrap_or(""),
            "macos" | "windows" | "linux"
        ));
    }

    #[test]
    fn test_classify_inbox_items_wakes_idle_sessions_for_agent_and_steer_without_duplication() {
        let items = vec![
            json!({
                "kind": "answered",
                "iid": "final.1-0",
                "text": "Late answer text"
            }),
            json!({
                "kind": "agent",
                "iid": "msg_abc123",
                "from_session": "master-room-1",
                "about": "Sync contract",
                "text": "Start step 2"
            }),
            json!({
                "kind": "steer",
                "iid": "steer_xyz",
                "text": "Check gateway.rs"
            }),
            json!({
                "kind": "agent",
                "iid": "msg_abc123",
                "text": "Duplicate delivery should be suppressed"
            }),
            json!({
                "kind": "unknown_noise",
                "iid": "noise_1",
                "text": "Ignored"
            }),
        ];

        let mut seen = std::collections::HashSet::<String>::new();
        let actions = classify_inbox_items(&items, |key| {
            if key.is_empty() {
                true
            } else {
                seen.insert(key.to_string())
            }
        });

        assert_eq!(actions.len(), 3);
        match &actions[0] {
            InboxAction::LateAnswer { iid, frame } => {
                assert_eq!(iid, "final.1-0");
                assert_eq!(frame["type"], "late_answer");
                assert_eq!(frame["kind"], "late_answer");
            }
            other => panic!("expected LateAnswer, got {:?}", other),
        }
        match &actions[1] {
            InboxAction::WakeItem { iid, inbox_kind, frame } => {
                assert_eq!(iid, "msg_abc123");
                assert_eq!(inbox_kind, "agent");
                assert_eq!(frame["type"], "agent_inbox_item");
                assert_eq!(frame["inbox_kind"], "agent");
                assert_eq!(frame["text"], "Start step 2");
            }
            other => panic!("expected WakeItem(agent), got {:?}", other),
        }
        match &actions[2] {
            InboxAction::WakeItem { iid, inbox_kind, frame } => {
                assert_eq!(iid, "steer_xyz");
                assert_eq!(inbox_kind, "steer");
                assert_eq!(frame["type"], "agent_inbox_item");
                assert_eq!(frame["inbox_kind"], "steer");
            }
            other => panic!("expected WakeItem(steer), got {:?}", other),
        }
    }

    #[test]
    fn test_classify_inbox_items_accepts_gateway_item_of_shape_without_kind_field() {
        // Real payload returned by gateway agent_sessions/inbox_store.py::item_of
        // (`kind` is omitted for both `agent` and `steer` rows).
        let items = vec![
            json!({
                "text": "[MESSAGE FROM ANOTHER AGENT] Ready for release",
                "ts": 1766350000,
                "iid": "agent.0c90bc6c310fd94e",
                "origin": "peer:marathon-imp_u_1-rabc-s1",
                "surface": "agent",
                "from": "marathon-imp_u_1-rabc-s1",
                "thread": "0c90bc6c310fd94e"
            }),
            json!({
                "text": "Please check prod logs",
                "ts": 1766350005,
                "iid": "q.abcdef1234567890",
                "origin": "person:telegram",
                "surface": "telegram"
            }),
            json!({
                "text": "   ",
                "ts": 1766350010,
                "iid": "q.empty",
                "surface": "panel"
            }),
        ];

        let mut seen = std::collections::HashSet::<String>::new();
        let actions = classify_inbox_items(&items, |key| key.is_empty() || seen.insert(key.to_string()));
        assert_eq!(actions.len(), 2);
        match &actions[0] {
            InboxAction::WakeItem { iid, inbox_kind, frame } => {
                assert_eq!(iid, "agent.0c90bc6c310fd94e");
                assert_eq!(inbox_kind, "agent");
                assert_eq!(frame["type"], "agent_inbox_item");
                assert_eq!(frame["inbox_kind"], "agent");
                assert_eq!(frame["from_session"], "marathon-imp_u_1-rabc-s1");
            }
            other => panic!("expected WakeItem(agent), got {:?}", other),
        }
        match &actions[1] {
            InboxAction::WakeItem { iid, inbox_kind, frame } => {
                assert_eq!(iid, "q.abcdef1234567890");
                assert_eq!(inbox_kind, "steer");
                assert_eq!(frame["type"], "agent_inbox_item");
                assert_eq!(frame["inbox_kind"], "steer");
            }
            other => panic!("expected WakeItem(steer), got {:?}", other),
        }
    }

    #[test]
    fn test_classify_result_status_treats_409_and_410_as_turn_closed() {
        assert_eq!(classify_result_status(200), ResultDeliveryAction::Delivered);
        assert_eq!(classify_result_status(409), ResultDeliveryAction::TurnClosed);
        assert_eq!(classify_result_status(410), ResultDeliveryAction::TurnClosed);
        assert_eq!(classify_result_status(401), ResultDeliveryAction::RefreshAuthAndRetry);
        assert_eq!(classify_result_status(413), ResultDeliveryAction::ShrinkPayloadAndRetry);
        assert_eq!(classify_result_status(429), ResultDeliveryAction::RetryTransient);
        assert_eq!(classify_result_status(503), ResultDeliveryAction::RetryTransient);
        assert_eq!(classify_result_status(400), ResultDeliveryAction::Fatal);
    }

    #[test]
    fn test_req_cache_tracks_running_done_and_evicts_oldest() {
        let mut cache = ReqCache::default();
        assert!(cache.get("r1").is_none());
        cache.mark_running("r1");
        assert!(matches!(cache.get("r1"), Some(ReqEntry::Running)));
        cache.mark_done("r1", json!({ "req_id": "r1", "result": { "ok": true } }));
        match cache.get("r1") {
            Some(ReqEntry::Done(v)) => assert_eq!(v["result"]["ok"], true),
            other => panic!("expected Done, got {:?}", other),
        }
        for i in 0..(REQ_CACHE_MAX + 10) {
            let k = format!("k_{}", i);
            cache.mark_done(&k, json!({ "ok": true }));
        }
        assert!(cache.entries.len() <= REQ_CACHE_MAX);
        assert!(cache.get("r1").is_none(), "oldest completed entry should be evicted");
        assert!(cache.get(&format!("k_{}", REQ_CACHE_MAX + 9)).is_some());
    }

    #[test]
    fn test_wake_detector_detects_sleep_jump_and_ignores_normal_tick() {
        assert!(!WakeDetector::check_delta(Duration::from_secs(5), Duration::from_secs(5)));
        assert!(!WakeDetector::check_delta(Duration::from_secs(5), Duration::from_secs(12)));
        assert!(WakeDetector::check_delta(Duration::from_secs(2), Duration::from_secs(25)));
    }

    #[test]
    fn test_build_agent_stream_url_supports_owner_project_and_observe_header_only_auth() {
        let own = build_agent_stream_url("https://api.imperal.io/", "sess_1", None, None, false);
        assert_eq!(own, "https://api.imperal.io/v1/agent/sessions/sess_1/stream");

        let shared = build_agent_stream_url(
            "https://api.imperal.io",
            "sess_shared",
            Some("imp_u_owner"),
            Some("proj_abc"),
            true,
        );
        assert_eq!(
            shared,
            "https://api.imperal.io/v1/agent/sessions/sess_shared/stream?owner_id=imp_u_owner&project_id=proj_abc&observe=true"
        );
        assert!(!shared.contains("token="));
        assert!(!shared.contains("proof="));
    }

    #[test]
    fn test_agent_stream_revocation_event_detects_header_and_body() {
        assert_eq!(
            agent_stream_revocation_event(Some("access_revoked"), &json!({})).as_deref(),
            Some("access_revoked")
        );
        assert_eq!(
            agent_stream_revocation_event(Some("session_revoked"), &json!({})).as_deref(),
            Some("session_revoked")
        );
        assert_eq!(
            agent_stream_revocation_event(Some("stream_revoked"), &json!({})).as_deref(),
            Some("stream_revoked")
        );
        assert_eq!(
            agent_stream_revocation_event(None, &json!({"type": "stream_revoked"})).as_deref(),
            Some("stream_revoked")
        );
        assert!(agent_stream_revocation_event(Some("message"), &json!({"type": "thinking"})).is_none());
    }

    #[test]
    fn test_start_turn_request_deserializes_null_missing_and_string_workspace_root() {
        let with_null: StartTurnRequest = serde_json::from_value(json!({
            "workspace_root": null,
            "workspace_scope": "computer",
            "task": "hello desktop",
            "file_refs": [{ "file_id": "f1", "name": null }]
        }))
        .expect("StartTurnRequest must accept workspace_root: null");
        assert_eq!(with_null.workspace_root, None);
        assert_eq!(with_null.workspace_scope.as_deref(), Some("computer"));
        assert_eq!(
            WorkspaceScope::resolve(
                with_null.workspace_scope.as_deref(),
                with_null.workspace_root.as_deref()
            ),
            WorkspaceScope::Computer
        );
        assert_eq!(with_null.file_refs.as_ref().unwrap()[0].name, "");

        let with_missing: StartTurnRequest = serde_json::from_value(json!({
            "task": "hello without key"
        }))
        .expect("StartTurnRequest must accept missing workspace_root");
        assert_eq!(with_missing.workspace_root, None);
        assert_eq!(
            WorkspaceScope::resolve(
                with_missing.workspace_scope.as_deref(),
                with_missing.workspace_root.as_deref()
            ),
            WorkspaceScope::Computer
        );

        let with_folder: StartTurnRequest = serde_json::from_value(json!({
            "workspace_root": "/tmp/demo-repo",
            "workspace_scope": "folder",
            "task": "inspect repo"
        }))
        .expect("StartTurnRequest must accept string workspace_root");
        assert_eq!(with_folder.workspace_root.as_deref(), Some("/tmp/demo-repo"));
        assert_eq!(
            WorkspaceScope::resolve(
                with_folder.workspace_scope.as_deref(),
                with_folder.workspace_root.as_deref()
            ),
            WorkspaceScope::Folder
        );

        let reg_null: RegisterAgentSessionRequest = serde_json::from_value(json!({
            "workspace_root": null,
            "workspace_scope": "computer",
            "slot_id": "slot_1"
        }))
        .expect("RegisterAgentSessionRequest must accept workspace_root: null");
        assert_eq!(reg_null.workspace_root, None);

        let attach_null: AttachSessionRequest = serde_json::from_value(json!({
            "session_id": "sess_1",
            "workspace_root": null
        }))
        .expect("AttachSessionRequest must accept workspace_root: null");
        assert_eq!(attach_null.workspace_root, None);
    }
}
