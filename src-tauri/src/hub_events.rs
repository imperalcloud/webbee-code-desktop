//! The account's hub event stream (GET /v1/events/stream), read for the one thing the desktop needs from it now:
//! `usage_charged` - what a turn was charged, re-sent when a late charge lands (kernel usage_breakdown, owner 12-17:
//! the line under an answer must be the whole charge, not the first part). Plain SSE, data-only frames of JSON;
//! the first frame is `connected`, comment lines are heartbeats. Only usage_charged frames (event
//! `hub_usage_charged`) and sign-in requests (event `hub_sign_in_request`) reach the window; after every reconnect
//! the window hears `hub_events_reconnect` and re-reads what it shows. One reader for the signed-in account.

use crate::gateway::sse_http_client as build_sse_http_client;
use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::task::JoinHandle;

fn running() -> &'static Mutex<Option<JoinHandle<()>>> {
    static RUNNING: OnceLock<Mutex<Option<JoinHandle<()>>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(None))
}

/// The frame the window cares about: action usage_charged with a msg_id (or session/conversation id).
pub(crate) fn usage_charged_of(frame: &Value) -> Option<&Value> {
    if frame.get("action").and_then(Value::as_str) != Some("usage_charged") {
        return None;
    }
    let data = frame.get("data")?;
    let has_target = data
        .get("msg_id")
        .or_else(|| data.get("session_id"))
        .or_else(|| data.get("conversation_id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .is_some();
    if !has_target {
        return None;
    }
    Some(data)
}

/// A sign-in on a new computer addressed to this account (gateway contract v1.1, owner 12-17: a new sign-in must
/// reach every open device): action sign_in_request (asks) or sign_in_request_closed (approved, denied, signed_in),
/// both with a request_id. Never a user_code: the person types the code they see on the new computer.
pub(crate) fn sign_in_request_of(frame: &Value) -> Option<(&str, &Value)> {
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "sign_in_request" && action != "sign_in_request_closed" {
        return None;
    }
    let data = frame.get("data")?;
    data.get("request_id").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    Some((action, data))
}

/// Another device's key waits for approval, or stopped waiting (gateway 3675742): device_key_pending /
/// device_key_pending_closed, both with a pending_id. The window re-reads the sessions it shows.
pub(crate) fn device_key_pending_of(frame: &Value) -> Option<(&str, &Value)> {
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "device_key_pending" && action != "device_key_pending_closed" {
        return None;
    }
    let data = frame.get("data")?;
    data.get("pending_id").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    Some((action, data))
}

/// The one bell (gateway c98d61a, owner 12-18: every device sees the same): scope notifications, action added
/// ({item, unseen}) or seen ({ids | all, unseen}). The window's bell re-reads at once instead of in 30 s.
pub(crate) fn notifications_of(frame: &Value) -> Option<(&str, &Value)> {
    if frame.get("scope").and_then(Value::as_str) != Some("notifications") {
        return None;
    }
    let action = frame.get("action").and_then(Value::as_str)?;
    if action != "added" && action != "seen" {
        return None;
    }
    Some((action, frame.get("data").unwrap_or(&Value::Null)))
}

/// Canonical confirmation resolution notification from `GET /v1/events/stream` (Variant B, OpenAPI sha256=e0d40510dd16):
/// `scope="hub"`, `action="confirmation.confirmed"` | `"confirmation.cancelled"`, `id=confirmation_id`.
/// Delivered to owner + `actor_id`; for delegated decisions `data` carries `owner_id`, `decided_by`,
/// and optional `conversation_id`, `project_id`, `session_id`.
pub(crate) fn confirmation_event_of(frame: &Value) -> Option<(&str, Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    let canonical = match action_raw {
        "confirmation.confirmed" | "confirmation.cancelled" => action_raw,
        _ => return None,
    };
    if !scope.is_empty() && scope != "hub" {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(frame);
    let confirmation_id = data
        .get("confirmation_id")
        .or_else(|| frame.get("id"))
        .or_else(|| data.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let mut out = data.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.entry("confirmation_id".to_string())
            .or_insert_with(|| Value::String(confirmation_id.to_string()));
    }
    Some((canonical, out))
}

/// Canonical wake/poke notification from `GET /v1/events/stream` (gateway 710472f, U816):
/// emitted when a user or sister pokes/wakes a paused or idle session (`scope="agents", action="poke"`
/// or `action="agents.poke"` / `type="agents.poke"`). Normalizes `session_id` onto the emitted payload
/// so Desktop can immediately attach/wake the local session and refresh live agent state.
pub(crate) fn agent_poke_of(frame: &Value) -> Option<Value> {
    let scope = frame.get("scope").and_then(Value::as_str);
    let action = frame.get("action").and_then(Value::as_str);
    let kind = frame.get("type").and_then(Value::as_str);
    let is_poke = (scope == Some("agents") && action == Some("poke"))
        || action == Some("agents.poke")
        || kind == Some("agents.poke");
    if !is_poke {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(frame);
    let session_id = data
        .get("session_id")
        .or_else(|| data.get("conversation_id"))
        .or_else(|| data.get("id"))
        .or_else(|| frame.get("session_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let mut out = data.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.entry("session_id".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
    }
    Some(out)
}

/// Canonical remote rename notification from `GET /v1/events/stream` (`PATCH /v1/agent/sessions/{session_id}/label`):
/// emitted as `scope="agents", action="label_updated", data={"session_id", "label", "vault_synced"}`.
pub(crate) fn agent_label_updated_of(frame: &Value) -> Option<Value> {
    let scope = frame.get("scope").and_then(Value::as_str);
    let action = frame.get("action").and_then(Value::as_str);
    let kind = frame.get("type").and_then(Value::as_str);
    let is_label = (scope == Some("agents") && action == Some("label_updated"))
        || action == Some("agents.label_updated")
        || kind == Some("agents.label_updated");
    if !is_label {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(frame);
    let session_id = data
        .get("session_id")
        .or_else(|| frame.get("id"))
        .or_else(|| frame.get("session_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let label = data
        .get("label")
        .or_else(|| frame.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let mut out = data.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.insert("session_id".to_string(), Value::String(session_id.to_string()));
        obj.insert("label".to_string(), Value::String(label.to_string()));
    }
    Some(out)
}

/// Canonical live usage update from `GET /v1/events/stream` (`scope="agents", action="usage_updated"`
/// or flat `type="agents.usage_updated"`): emitted for terminal, MCP, Claude, cloud, and shared agents
/// so Desktop's metrics counter stays live across every surface without waiting for polling.
pub(crate) fn agent_usage_updated_of(frame: &Value) -> Option<Value> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    let is_usage = (scope == "agents" && action_raw == "usage_updated")
        || action_raw == "agents.usage_updated";
    if !is_usage {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(frame);
    let session_id = data
        .get("session_id")
        .or_else(|| data.get("conversation_id"))
        .or_else(|| data.get("id"))
        .or_else(|| frame.get("id"))
        .or_else(|| frame.get("session_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let mut out = data.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.entry("session_id".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
        if !obj.contains_key("conversation_id") {
            if let Some(cid) = frame
                .get("conversation_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                obj.insert("conversation_id".to_string(), Value::String(cid.to_string()));
            }
        }
    }
    Some(out)
}

/// Canonical lifecycle/status delta events for live agents from `GET /v1/events/stream`
/// (`scope="agents"`): `session_upserted`, `status_changed`, `session_removed`,
/// `session_started`, `session_ended`, `session_updated` (plus flat `agents.*` forms).
/// Normalizes `session_id` onto the emitted payload so Desktop updates SQLite & UI in real time
/// without waiting for a polling tick.
pub(crate) fn agent_lifecycle_event_of(frame: &Value) -> Option<(String, Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    if action_raw.is_empty() {
        return None;
    }
    let bare = action_raw.strip_prefix("agents.").unwrap_or(action_raw);
    let valid_bare = matches!(
        bare,
        "session_upserted"
            | "status_changed"
            | "session_removed"
            | "session_started"
            | "session_ended"
            | "session_updated"
            | "state_changed"
            | "activity"
            | "live_activity"
            | "tool_activity"
            | "thought"
            | "thinking"
            | "reasoning"
            | "thought_delta"
            | "pending_question"
            | "memory_policy_updated"
            | "turn_started"
            | "turn_completed"
    );
    if !valid_bare {
        return None;
    }
    let has_prefix = action_raw.starts_with("agents.");
    if scope != "agents" && !(scope.is_empty() && has_prefix) {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(frame);
    let session_id = data
        .get("session_id")
        .or_else(|| data.get("conversation_id"))
        .or_else(|| data.get("id"))
        .or_else(|| frame.get("session_id"))
        .or_else(|| frame.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let mut out = data.clone();
    if let Some(obj) = out.as_object_mut() {
        obj.entry("session_id".to_string())
            .or_insert_with(|| Value::String(session_id.to_string()));
    }
    Some((bare.to_string(), out))
}

/// Canonical coworking/sharing realtime event from `GET /v1/events/stream` (Coworking & Sharing v2):
/// `scope="collab"` with action in:
/// - `share.created`, `share.accepted`, `share.declined`, `share.updated`, `share.revoked`
/// - `presence.updated`
/// Also accepts flat `type="share.*"` / `type="presence.updated"` / `type="collab.*"` frames.
pub(crate) fn collab_event_of(frame: &Value) -> Option<(String, Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    if action_raw.is_empty() {
        return None;
    }
    let normalized = action_raw.strip_prefix("collab.").unwrap_or(action_raw);
    let canonical = match normalized {
        "share.created" | "share.accepted" | "share.declined" | "share.updated" | "share.revoked"
        | "presence.updated" => normalized.to_string(),
        "created" | "accepted" | "declined" | "updated" | "revoked" if scope == "collab" => {
            format!("share.{}", normalized)
        }
        _ => return None,
    };
    if scope != "collab" && !scope.is_empty() && !action_raw.starts_with("collab.") {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| frame.clone());
    Some((canonical, data))
}

/// Canonical Realtime Chat Sync v1 Channel A conversation event from `GET /v1/events/stream`
/// (`sha256=24d93225b7ab`, `GET /v1/events/contract` + sharing-project-layer-spec-v2 §4.2/§7.1):
/// `scope="conversation"` (plus plural alias `scope="conversations"` as resilience fallback) with action in:
/// - `created`, `updated`, `deleted`, `activated`, `message_created`, `message_delivered`,
///   `turn_started`, `turn_done`, `turn_cancelled`
/// Also accepts flat `action`/`type` already prefixed with `conversation.` or `conversations.`.
/// Always returns the canonical dotted event name (`conversation.<action>`) and its `data` payload.
pub(crate) fn conversation_event_of(frame: &Value) -> Option<(String, Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    if action_raw.is_empty() {
        return None;
    }
    let bare = action_raw
        .strip_prefix("conversation.")
        .or_else(|| action_raw.strip_prefix("conversations."))
        .unwrap_or(action_raw);
    let valid_bare = matches!(
        bare,
        "created"
            | "updated"
            | "deleted"
            | "activated"
            | "message_created"
            | "message_delivered"
            | "turn_started"
            | "turn_done"
            | "turn_cancelled"
    );
    if !valid_bare {
        return None;
    }
    let has_prefix =
        action_raw.starts_with("conversation.") || action_raw.starts_with("conversations.");
    let valid_scope = scope == "conversation" || scope == "conversations";
    if !valid_scope && !(scope.is_empty() && has_prefix) {
        return None;
    }
    let canonical = format!("conversation.{}", bare);
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| frame.clone());
    Some((canonical, data))
}

/// Normalizes canonical Gateway `StreamFrameV1` envelopes:
/// `{ "v": 1, "event_id": str, "lane": 0|1|2|3, "scope": str, "type": str, "seq": int,
///    "client_msg_id": str?, "entity_id": str?, "ts": str, "payload": object }`
/// into the unified frame shape consumed by all existing hub extractors (zero drift
/// across legacy and v1 frames).
pub(crate) fn normalize_stream_frame_v1(raw: &Value) -> Value {
    let is_v1 = raw.get("v").and_then(Value::as_i64) == Some(1);
    let has_payload = raw.get("payload").is_some_and(Value::is_object);
    if !is_v1 || !has_payload {
        return raw.clone();
    }
    let mut out = raw.clone();
    if let Some(obj) = out.as_object_mut() {
        let mut data_obj = obj
            .get("payload")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        if let Some(seq) = obj.get("seq").cloned() {
            data_obj.entry("seq".to_string()).or_insert(seq);
        }
        if let Some(cmid) = obj.get("client_msg_id").filter(|v| !v.is_null()).cloned() {
            data_obj.entry("client_msg_id".to_string()).or_insert(cmid);
        }
        if let Some(eid) = obj.get("entity_id").filter(|v| !v.is_null()).cloned() {
            data_obj.entry("entity_id".to_string()).or_insert(eid);
        }
        if let Some(ts) = obj.get("ts").filter(|v| !v.is_null()).cloned() {
            data_obj.entry("ts".to_string()).or_insert(ts);
        }
        if !obj.contains_key("action") {
            if let Some(ty) = obj.get("type").cloned() {
                obj.insert("action".to_string(), ty);
            }
        }
        obj.insert("data".to_string(), Value::Object(data_obj));
    }
    out
}

/// Authoritative server-truth token balance push from `GET /v1/events/stream`
/// (`scope="billing"`, `action`/`type` in `balance_updated | billing.balance_updated | wallet_updated`).
/// Persisted into per-user SQLite `balance_snapshot` with monotonic `ledger_seq` guard.
pub(crate) fn balance_updated_of(
    frame: &Value,
) -> Option<(crate::local_db_v2::LocalBalanceSnapshot, Value)> {
    let scope = frame.get("scope").and_then(Value::as_str).unwrap_or("");
    let action_raw = frame
        .get("action")
        .or_else(|| frame.get("type"))
        .and_then(Value::as_str)?
        .trim();
    let is_balance = matches!(
        action_raw,
        "billing.balance_updated" | "billing.wallet_updated"
    ) || (scope == "billing"
        && matches!(action_raw, "balance_updated" | "wallet_updated"));
    if !is_balance {
        return None;
    }
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .or_else(|| frame.get("payload").filter(|v| v.is_object()))
        .unwrap_or(frame);
    let balance_tokens = data
        .get("balance_tokens")
        .or_else(|| data.get("balance"))
        .or_else(|| data.get("tokens"))
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f.round() as i64)))?;
    let ledger_seq = data
        .get("ledger_seq")
        .or_else(|| data.get("seq"))
        .or_else(|| frame.get("seq"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let plan = data
        .get("plan")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let plan_status = data
        .get("plan_status")
        .or_else(|| data.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let currency = data
        .get("currency")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("tokens")
        .to_string();
    let updated_at = data
        .get("updated_at")
        .or_else(|| data.get("ts"))
        .or_else(|| frame.get("ts"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let snap = crate::local_db_v2::LocalBalanceSnapshot {
        balance_tokens,
        ledger_seq,
        plan,
        plan_status,
        currency,
        raw_json: Some(data.to_string()),
        updated_at,
    };
    Some((snap, data.clone()))
}

/// Zero-Trust Stream Security canonical revocation SSE event names
/// (`GET /v1/events/stream`, `/v1/conversations/{id}/events`, `/v1/agent/sessions/{id}/stream`).
pub(crate) const ZERO_TRUST_REVOCATION_EVENTS: [&str; 3] = [
    "access_revoked",
    "session_revoked",
    "stream_revoked",
];

/// Detect a Zero-Trust stream revocation signal from either the SSE `event:` header
/// or the JSON frame's `type`/`action`/`event` field.
pub(crate) fn revocation_event_of(
    sse_event: Option<&str>,
    frame: &Value,
) -> Option<(String, Value)> {
    let from_header = sse_event
        .map(str::trim)
        .filter(|s| ZERO_TRUST_REVOCATION_EVENTS.contains(s));
    let from_body = frame
        .get("type")
        .or_else(|| frame.get("action"))
        .or_else(|| frame.get("event"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| ZERO_TRUST_REVOCATION_EVENTS.contains(s));
    let ev = from_header.or(from_body)?;
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| frame.clone());
    Some((ev.to_string(), data))
}

/// Canonical server-initiated stream control frames on `GET /v1/events/stream`:
/// - `stream_reconnect` (`reason: "cursor_expired" | "queue_overflow" | ...`): drop stale cursor on
///   `cursor_expired` and immediately reconnect + trigger full client reconciliation.
/// - `token_expired`: proactively force-refresh JWT via `gateway::force_refresh_session` and
///   immediately reconnect.
pub(crate) const STREAM_CONTROL_EVENTS: [&str; 2] = ["stream_reconnect", "token_expired"];

pub(crate) fn stream_control_event_of(
    sse_event: Option<&str>,
    frame: &Value,
) -> Option<(String, Value)> {
    let from_header = sse_event
        .map(str::trim)
        .filter(|s| STREAM_CONTROL_EVENTS.contains(s));
    let from_body = frame
        .get("type")
        .or_else(|| frame.get("action"))
        .or_else(|| frame.get("event"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| STREAM_CONTROL_EVENTS.contains(s));
    let ev = from_header.or(from_body)?;
    let data = frame
        .get("data")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| frame.clone());
    Some((ev.to_string(), data))
}

/// True when a `stream_reconnect` control frame indicates the replay cursor expired/cannot be resumed
/// and must be cleared before reconnecting.
pub(crate) fn should_reset_cursor_on_reconnect(data: &Value) -> bool {
    let reason = data
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(reason.as_str(), "cursor_expired" | "invalid_cursor" | "cursor_invalid")
        || data
            .get("reset_cursor")
            .and_then(Value::as_bool)
            .unwrap_or(false)
}

/// Parse an SSE `id:` line per WHATWG EventSource rules (ignoring NUL bytes).
pub(crate) fn parse_sse_id_line(line: &str) -> Option<String> {
    let rest = line.strip_prefix("id:")?;
    let val = rest.strip_prefix(' ').unwrap_or(rest).trim();
    if val.is_empty() || val.contains('\0') {
        return None;
    }
    Some(val.to_string())
}

enum HubStreamOutcome {
    Reconnect,
    ReconnectImmediate,
    Revoked(String),
}

async fn read_once(app: &AppHandle, last_event_id: &mut Option<String>) -> Result<HubStreamOutcome, String> {
    // Hydrate persisted Last-Event-ID cursor from per-user SQLite on cold start/reconnect.
    if last_event_id.is_none() {
        if let Some(cursor) =
            crate::local_db::get_sync_cursor_for_current_user("hub:conversations".to_string()).await
        {
            let trimmed = cursor.last_event_id.trim();
            if crate::local_db::is_valid_sync_cursor_id(trimmed) {
                *last_event_id = Some(trimmed.to_string());
            }
        }
    }

    let _ = app.emit(
        "hub_events_status",
        serde_json::json!({
            "state": "connecting",
            "last_event_id": last_event_id.as_deref(),
        }),
    );

    let client = build_sse_http_client()?;
    let cursor_header = last_event_id.clone();
    let mut resp = crate::gateway::send_authed(|gw| {
        let mut req = client
            .get(format!("{}/v1/events/stream", gw))
            .header("Accept", "text/event-stream");
        if let Some(ref eid) = cursor_header {
            req = req.header("Last-Event-ID", eid.as_str());
        }
        Ok(req)
    })
    .await?;
    if !resp.status().is_success() {
        let _ = app.emit(
            "hub_events_status",
            serde_json::json!({
                "state": "reconnecting",
                "status": resp.status().as_u16(),
                "last_event_id": last_event_id.as_deref(),
            }),
        );
        return Err(format!("events stream HTTP {}", resp.status().as_u16()));
    }
    let _ = app.emit(
        "hub_events_status",
        serde_json::json!({
            "state": "connected",
            "last_event_id": last_event_id.as_deref(),
        }),
    );
    let _ = app.emit("hub_events_reconnect", ());
    let mut buffer = String::new();
    let mut data_lines: Vec<String> = Vec::new();
    let mut frame_event_id: Option<String> = None;
    let mut frame_event_name: Option<String> = None;
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim_end_matches('\r').to_string();
            buffer.drain(..=pos);
            if line.is_empty() {
                if !data_lines.is_empty() || frame_event_name.is_some() {
                    let raw = data_lines.join("\n");
                    data_lines.clear();
                    let cur_eid = frame_event_id.take();
                    let cur_ev = frame_event_name.take();
                    let parsed = if raw.trim().is_empty() {
                        Ok(serde_json::json!({}))
                    } else {
                        serde_json::from_str::<Value>(&raw)
                    };
                    if let Ok(raw_frame) = parsed {
                        let frame = normalize_stream_frame_v1(&raw_frame);
                        if let Some((rev_ev, rev_data)) =
                            revocation_event_of(cur_ev.as_deref(), &frame)
                        {
                            let reason = rev_data
                                .get("reason")
                                .and_then(Value::as_str)
                                .unwrap_or(rev_ev.as_str())
                                .to_string();
                            let _ = app.emit(
                                "hub_stream_revoked",
                                serde_json::json!({
                                    "event": rev_ev,
                                    "reason": reason,
                                    "data": rev_data,
                                }),
                            );
                            let _ = app.emit(
                                "hub_events_status",
                                serde_json::json!({
                                    "state": "revoked",
                                    "event": rev_ev,
                                    "reason": reason,
                                    "last_event_id": last_event_id.as_deref(),
                                }),
                            );
                            if rev_ev == "session_revoked" {
                                crate::keychain::clear_credentials_local_only(&reason).await;
                            }
                            return Ok(HubStreamOutcome::Revoked(rev_ev));
                        }
                        if let Some((ctrl_ev, ctrl_data)) =
                            stream_control_event_of(cur_ev.as_deref(), &frame)
                        {
                            let reason = ctrl_data
                                .get("reason")
                                .and_then(Value::as_str)
                                .unwrap_or(ctrl_ev.as_str())
                                .to_string();
                            if ctrl_ev == "stream_reconnect" {
                                if should_reset_cursor_on_reconnect(&ctrl_data) {
                                    *last_event_id = None;
                                    crate::local_db::clear_sync_cursor_for_current_user(
                                        "hub:conversations".to_string(),
                                    )
                                    .await;
                                }
                                let _ = app.emit(
                                    "hub_events_status",
                                    serde_json::json!({
                                        "state": "reconnecting",
                                        "event": ctrl_ev,
                                        "reason": reason,
                                        "last_event_id": last_event_id.as_deref(),
                                    }),
                                );
                                let _ = app.emit("hub_events_reconnect", ());
                                return Ok(HubStreamOutcome::ReconnectImmediate);
                            }
                            if ctrl_ev == "token_expired" {
                                let _ = crate::gateway::force_refresh_session(None).await;
                                let _ = app.emit(
                                    "hub_events_status",
                                    serde_json::json!({
                                        "state": "reconnecting",
                                        "event": ctrl_ev,
                                        "reason": reason,
                                        "last_event_id": last_event_id.as_deref(),
                                    }),
                                );
                                return Ok(HubStreamOutcome::ReconnectImmediate);
                            }
                        }
                        if raw.trim().is_empty() {
                            continue;
                        }
                        let effective_eid = cur_eid
                            .filter(|s| crate::local_db::is_valid_sync_cursor_id(s))
                            .or_else(|| {
                                frame
                                    .get("event_id")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| crate::local_db::is_valid_sync_cursor_id(s))
                                    .map(String::from)
                            });
                        if let Some(ref eid) = effective_eid {
                            *last_event_id = Some(eid.clone());
                        }
                        if let Some(data) = usage_charged_of(&frame) {
                            let _ = app.emit("hub_usage_charged", data.clone());
                        } else if let Some((snap, bal_data)) = balance_updated_of(&frame) {
                            let _ = app.emit("hub_balance_updated", bal_data);
                            tokio::spawn(async move {
                                let _ = crate::local_db::upsert_balance_snapshot_for_current_user(
                                    snap, false,
                                )
                                .await;
                            });
                        } else if let Some((action, data)) = sign_in_request_of(&frame) {
                            let _ = app.emit("hub_sign_in_request", serde_json::json!({ "action": action, "data": data }));
                        } else if let Some((action, data)) = device_key_pending_of(&frame) {
                            let _ = app.emit("hub_device_key", serde_json::json!({ "action": action, "data": data }));
                        } else if let Some((action, data)) = notifications_of(&frame) {
                            let _ = app.emit("hub_notifications", serde_json::json!({ "action": action, "data": data }));
                        } else if let Some((action, data)) = confirmation_event_of(&frame) {
                            let _ = app.emit(
                                "hub_confirmation_event",
                                serde_json::json!({
                                    "action": action,
                                    "data": data,
                                    "event_id": effective_eid,
                                }),
                            );
                        } else if let Some(poke) = agent_poke_of(&frame) {
                            let data_db = poke.clone();
                            tokio::spawn(async move {
                                let _ = crate::local_db::apply_agent_event_for_current_user(
                                    "poke".to_string(),
                                    data_db,
                                )
                                .await;
                            });
                            let _ = app.emit("hub_agent_poke", poke);
                        } else if let Some(label_ev) = agent_label_updated_of(&frame) {
                            let data_db = label_ev.clone();
                            tokio::spawn(async move {
                                let _ = crate::local_db::apply_agent_event_for_current_user(
                                    "label_updated".to_string(),
                                    data_db,
                                )
                                .await;
                            });
                            let _ = app.emit("hub_agent_label_updated", label_ev);
                        } else if let Some(usage_ev) = agent_usage_updated_of(&frame) {
                            let _ = app.emit("hub_agent_usage_updated", usage_ev);
                        } else if let Some((action, data)) = agent_lifecycle_event_of(&frame) {
                            let action_db = action.clone();
                            let data_db = data.clone();
                            tokio::spawn(async move {
                                let _ = crate::local_db::apply_agent_event_for_current_user(
                                    action_db, data_db,
                                )
                                .await;
                            });
                            let _ = app.emit(
                                "hub_agent_event",
                                serde_json::json!({
                                    "action": action,
                                    "data": data,
                                    "event_id": effective_eid,
                                }),
                            );
                        } else if let Some((action, data)) = conversation_event_of(&frame) {
                            let _ = app.emit(
                                "hub_conversation_event",
                                serde_json::json!({
                                    "action": action,
                                    "data": data,
                                    "event_id": effective_eid,
                                }),
                            );
                            let action_db = action.clone();
                            let data_db = data.clone();
                            let eid_db = effective_eid.clone();
                            tokio::spawn(async move {
                                let _ = crate::local_db::apply_conversation_event_for_current_user(
                                    action_db, data_db, None, eid_db,
                                )
                                .await;
                            });
                        } else if let Some((action, data)) = collab_event_of(&frame) {
                            if action == "share.revoked" {
                                let data_db = data.clone();
                                tokio::spawn(async move {
                                    crate::local_db::apply_share_revoked_for_current_user(data_db)
                                        .await;
                                });
                            }
                            let _ = app.emit(
                                "hub_collab_event",
                                serde_json::json!({ "action": action, "data": data }),
                            );
                        } else if let Some(ref eid) = effective_eid {
                            if crate::local_db::is_valid_sync_cursor_id(eid) {
                                let eid_db = eid.clone();
                                tokio::spawn(async move {
                                    crate::local_db::set_sync_cursor_for_current_user(
                                        "hub:conversations".to_string(),
                                        0,
                                        eid_db,
                                    )
                                    .await;
                                });
                            }
                        }
                    }
                } else {
                    frame_event_id = None;
                    frame_event_name = None;
                }
                continue;
            }
            if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            } else if let Some(rest) = line.strip_prefix("event:") {
                let ev = rest.strip_prefix(' ').unwrap_or(rest).trim();
                if !ev.is_empty() {
                    frame_event_name = Some(ev.to_string());
                }
            } else if let Some(eid) = parse_sse_id_line(&line) {
                frame_event_id = Some(eid);
            }
            // comments (heartbeats) and retry: lines carry no extra routing state here
        }
    }
    let _ = app.emit(
        "hub_events_status",
        serde_json::json!({
            "state": "reconnecting",
            "last_event_id": last_event_id.as_deref(),
        }),
    );
    Ok(HubStreamOutcome::Reconnect)
}

/// Start (or restart) reading the account's event stream. Idempotent: a running reader is replaced.
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_events_start(app: AppHandle) -> Result<bool, String> {
    let handle = tokio::spawn(async move {
        let mut backoff = 2u64;
        let mut last_event_id: Option<String> = None;
        loop {
            match read_once(&app, &mut last_event_id).await {
                Ok(HubStreamOutcome::Revoked(_)) => break,
                Ok(HubStreamOutcome::ReconnectImmediate) => {
                    backoff = 2;
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    continue;
                }
                Ok(HubStreamOutcome::Reconnect) => backoff = 2,
                Err(_) => backoff = (backoff * 2).min(60),
            }
            tokio::time::sleep(Duration::from_secs(backoff)).await;
        }
    });
    if let Ok(mut slot) = running().lock() {
        if let Some(old) = slot.replace(handle) {
            old.abort();
        }
    }
    Ok(true)
}

/// Stop reading (the chat view closed, or sign-out).
#[tauri::command(rename_all = "snake_case")]
pub async fn hub_events_stop() -> Result<bool, String> {
    if let Ok(mut slot) = running().lock() {
        if let Some(old) = slot.take() {
            old.abort();
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::{
        agent_label_updated_of, agent_lifecycle_event_of, agent_poke_of, agent_usage_updated_of,
        balance_updated_of, collab_event_of, confirmation_event_of, conversation_event_of,
        device_key_pending_of, normalize_stream_frame_v1, notifications_of, parse_sse_id_line,
        revocation_event_of, should_reset_cursor_on_reconnect, sign_in_request_of,
        stream_control_event_of, usage_charged_of,
    };

    #[test]
    fn agent_usage_updated_passes_canonical_and_flat_forms() {
        let scoped = json!({
            "scope": "agents",
            "action": "usage_updated",
            "id": "mcp-u1-abc",
            "data": {
                "session_id": "mcp-u1-abc",
                "surface": "mcp",
                "usage": {
                    "steps": 12,
                    "tool_calls": 28,
                    "tokens": 45200,
                    "input_tokens": 39000,
                    "output_tokens": 6200,
                    "credits": 150
                }
            }
        });
        let got = agent_usage_updated_of(&scoped).expect("canonical scope=agents action=usage_updated");
        assert_eq!(got.get("session_id").and_then(|v| v.as_str()), Some("mcp-u1-abc"));
        assert_eq!(got.pointer("/usage/steps").and_then(|v| v.as_i64()), Some(12));

        let flat = json!({
            "type": "agents.usage_updated",
            "conversation_id": "marathon-u1-xyz",
            "usage": { "steps": 5, "credits": 25 }
        });
        let got2 = agent_usage_updated_of(&flat).expect("flat type=agents.usage_updated");
        assert_eq!(got2.get("session_id").and_then(|v| v.as_str()), Some("marathon-u1-xyz"));

        assert!(agent_usage_updated_of(&json!({"scope": "agents", "action": "usage_updated", "data": {}})).is_none());
        assert!(agent_usage_updated_of(&json!({"scope": "hub", "action": "usage_updated", "data": {"session_id": "s1"}})).is_none());
    }

    #[test]
    fn zero_trust_revocation_events_detected_from_sse_header_or_body() {
        for ev in ["access_revoked", "session_revoked", "stream_revoked"] {
            let from_hdr = revocation_event_of(Some(ev), &json!({"reason": "revoked_now"}))
                .expect("header revocation");
            assert_eq!(from_hdr.0, ev);
            assert_eq!(from_hdr.1["reason"], "revoked_now");

            let from_body =
                revocation_event_of(Some("message"), &json!({"type": ev, "reason": "body_rev"}))
                    .expect("body revocation");
            assert_eq!(from_body.0, ev);
            assert_eq!(from_body.1["reason"], "body_rev");
        }
        assert!(revocation_event_of(Some("message"), &json!({"scope": "conversation"})).is_none());
    }

    #[test]
    fn conversation_events_match_canonical_realtime_chat_sync_v1_contract() {
        for (bare, data) in [
            (
                "created",
                json!({
                    "conversation": {
                        "id": "conv_1",
                        "owner_id": "u1",
                        "title": "New Chat"
                    },
                    "actor_id": "u1"
                }),
            ),
            (
                "updated",
                json!({
                    "conversation_id": "conv_1",
                    "owner_id": "u1",
                    "actor_id": "u1",
                    "patch": { "title": "Renamed", "pinned": true }
                }),
            ),
            (
                "deleted",
                json!({
                    "conversation_id": "conv_1",
                    "owner_id": "u1",
                    "actor_id": "u1"
                }),
            ),
            (
                "activated",
                json!({
                    "conversation_id": "conv_1",
                    "owner_id": "u1",
                    "actor_id": "u1",
                    "surface": "web"
                }),
            ),
            (
                "message_created",
                json!({
                    "conversation_id": "conv_1",
                    "owner_id": "u1",
                    "user_message_id": "m1",
                    "client_msg_id": "cli-1",
                    "user_seq": 1,
                    "text": "hello"
                }),
            ),
            (
                "message_delivered",
                json!({
                    "conversation_id": "conv_1",
                    "owner_id": "u1",
                    "msg_id": "m2",
                    "preview": "hi back",
                    "surface": "desktop"
                }),
            ),
        ] {
            let scoped = json!({
                "scope": "conversation",
                "action": bare,
                "data": data
            });
            let (ev, got_data) =
                conversation_event_of(&scoped).unwrap_or_else(|| panic!("expected {}", bare));
            assert_eq!(ev, format!("conversation.{}", bare));
            assert!(got_data.is_object());

            let flat = json!({
                "type": format!("conversation.{}", bare),
                "data": data
            });
            let (ev2, _) = conversation_event_of(&flat).expect("flat dotted form");
            assert_eq!(ev2, format!("conversation.{}", bare));
        }

        // Wrong scope or unknown action must be rejected.
        assert!(conversation_event_of(&json!({
            "scope": "hub",
            "action": "created",
            "data": {}
        }))
        .is_none());
        assert!(conversation_event_of(&json!({
            "scope": "conversation",
            "action": "unknown_event",
            "data": {}
        }))
        .is_none());
    }

    #[test]
    fn parse_sse_id_line_follows_whatwg_rules() {
        assert_eq!(parse_sse_id_line("id: 1735170000-0").as_deref(), Some("1735170000-0"));
        assert_eq!(parse_sse_id_line("id:42").as_deref(), Some("42"));
        assert_eq!(parse_sse_id_line("id:   "), None);
        assert_eq!(parse_sse_id_line("id: bad\0id"), None);
        assert_eq!(parse_sse_id_line("data: 123"), None);
    }

    #[test]
    fn collab_events_pass_share_and_presence_actions() {
        for action in [
            "share.created",
            "share.accepted",
            "share.declined",
            "share.updated",
            "share.revoked",
            "presence.updated",
        ] {
            let frame = json!({
                "scope": "collab",
                "action": action,
                "data": {"share_id": "shr_1", "project_id": "proj_1", "online": true}
            });
            let (got_action, got_data) =
                collab_event_of(&frame).unwrap_or_else(|| panic!("expected {}", action));
            assert_eq!(got_action, action);
            assert_eq!(got_data.get("project_id").and_then(|v| v.as_str()), Some("proj_1"));
        }
        let flat = json!({"type": "presence.updated", "user_id": "u1", "online": true, "surfaces": ["desktop"]});
        let (flat_action, flat_data) = collab_event_of(&flat).expect("flat presence.updated");
        assert_eq!(flat_action, "presence.updated");
        assert_eq!(flat_data.get("user_id").and_then(|v| v.as_str()), Some("u1"));

        assert!(collab_event_of(&json!({"scope": "hub", "action": "share.created", "data": {}})).is_none());
        assert!(collab_event_of(&json!({"scope": "collab", "action": "unknown", "data": {}})).is_none());
    }

    #[test]
    fn agent_label_updated_passes_canonical_and_flat_forms() {
        let scoped = json!({
            "scope": "agents",
            "action": "label_updated",
            "id": "coding-u1-abc",
            "data": {"session_id": "coding-u1-abc", "label": "Frontend Sister", "vault_synced": true}
        });
        let got = agent_label_updated_of(&scoped).expect("canonical scope=agents action=label_updated");
        assert_eq!(got.get("session_id").and_then(|v| v.as_str()), Some("coding-u1-abc"));
        assert_eq!(got.get("label").and_then(|v| v.as_str()), Some("Frontend Sister"));

        let flat = json!({
            "type": "agents.label_updated",
            "id": "mcp-u1-xyz",
            "label": "Design Tokens"
        });
        let got2 = agent_label_updated_of(&flat).expect("flat type=agents.label_updated");
        assert_eq!(got2.get("session_id").and_then(|v| v.as_str()), Some("mcp-u1-xyz"));
        assert_eq!(got2.get("label").and_then(|v| v.as_str()), Some("Design Tokens"));

        assert!(agent_label_updated_of(&json!({"scope": "agents", "action": "label_updated", "data": {"session_id": "s1", "label": "   "}})).is_none());
        assert!(agent_label_updated_of(&json!({"scope": "agents", "action": "poke", "data": {"session_id": "s1", "label": "X"}})).is_none());
    }

    #[test]
    fn agent_poke_passes_canonical_and_flat_forms_with_normalized_session_id() {
        let scoped = json!({
            "scope": "agents",
            "action": "poke",
            "data": {"session_id": "sess-1", "reason": "user_poke", "text": "wake up"}
        });
        let got = agent_poke_of(&scoped).expect("canonical scope=agents action=poke");
        assert_eq!(got.get("session_id").and_then(|v| v.as_str()), Some("sess-1"));
        assert_eq!(got.get("text").and_then(|v| v.as_str()), Some("wake up"));

        let flat = json!({
            "type": "agents.poke",
            "conversation_id": "conv-2",
            "attach": {"last_id": "170000-0", "task_id": "t1"}
        });
        let got2 = agent_poke_of(&flat).expect("flat type=agents.poke");
        assert_eq!(got2.get("session_id").and_then(|v| v.as_str()), Some("conv-2"));
        assert!(got2.get("attach").is_some());

        assert!(agent_poke_of(&json!({"scope": "agents", "action": "poke", "data": {}})).is_none());
        assert!(agent_poke_of(&json!({"scope": "hub", "action": "usage_charged", "data": {"session_id": "s1"}})).is_none());
    }

    #[test]
    fn the_one_bell_passes_added_and_seen_of_its_own_scope() {
        let added = json!({"scope": "notifications", "action": "added", "data": {"item": {"id": "n1"}, "unseen": 3}});
        assert_eq!(notifications_of(&added).map(|(a, _)| a), Some("added"));
        let seen = json!({"scope": "notifications", "action": "seen", "data": {"all": true, "unseen": 0}});
        assert_eq!(notifications_of(&seen).map(|(a, _)| a), Some("seen"));
        assert!(notifications_of(&json!({"scope": "hub", "action": "added", "data": {}})).is_none());
        assert!(notifications_of(&json!({"scope": "notifications", "action": "deleted"})).is_none());
    }

    #[test]
    fn a_waiting_device_key_passes_with_its_pending_id() {
        let ask = json!({"scope": "auth", "action": "device_key_pending", "data": {"pending_id": "pk_1"}});
        assert_eq!(device_key_pending_of(&ask).map(|(a, _)| a), Some("device_key_pending"));
        let closed = json!({"action": "device_key_pending_closed", "data": {"pending_id": "pk_1", "status": "denied"}});
        assert_eq!(device_key_pending_of(&closed).map(|(a, _)| a), Some("device_key_pending_closed"));
        assert!(device_key_pending_of(&json!({"action": "device_key_pending", "data": {}})).is_none());
    }
    use serde_json::json;

    #[test]
    fn passes_sign_in_requests_and_their_close_with_a_request_id() {
        let ask = json!({"scope": "auth", "action": "sign_in_request", "data": {"request_id": "r1", "ip": "1.2.3.4"}});
        assert_eq!(sign_in_request_of(&ask).map(|(a, _)| a), Some("sign_in_request"));
        let closed = json!({"action": "sign_in_request_closed", "data": {"request_id": "r1", "status": "approved"}});
        assert_eq!(sign_in_request_of(&closed).map(|(a, _)| a), Some("sign_in_request_closed"));
        assert!(sign_in_request_of(&json!({"action": "sign_in_request", "data": {}})).is_none());
        assert!(sign_in_request_of(&json!({"action": "usage_charged", "data": {"request_id": "r1"}})).is_none());
    }

    #[test]
    fn confirmation_events_preserve_shared_owner_and_decided_by_metadata() {
        let confirmed = json!({
            "scope": "hub",
            "action": "confirmation.confirmed",
            "id": "cnf_shared_1",
            "data": {
                "owner_id": "imp_u_owner",
                "decided_by": "imp_u_member",
                "conversation_id": "conv_9",
                "project_id": "proj_3",
                "session_id": "sess_7"
            }
        });
        let (act, data) = confirmation_event_of(&confirmed).expect("confirmation.confirmed");
        assert_eq!(act, "confirmation.confirmed");
        assert_eq!(data.get("confirmation_id").and_then(|v| v.as_str()), Some("cnf_shared_1"));
        assert_eq!(data.get("owner_id").and_then(|v| v.as_str()), Some("imp_u_owner"));
        assert_eq!(data.get("decided_by").and_then(|v| v.as_str()), Some("imp_u_member"));
        assert_eq!(data.get("conversation_id").and_then(|v| v.as_str()), Some("conv_9"));

        let cancelled = json!({
            "scope": "hub",
            "action": "confirmation.cancelled",
            "id": "cnf_shared_2",
            "data": { "owner_id": "imp_u_owner", "decided_by": "imp_u_member" }
        });
        let (act2, data2) = confirmation_event_of(&cancelled).expect("confirmation.cancelled");
        assert_eq!(act2, "confirmation.cancelled");
        assert_eq!(data2.get("confirmation_id").and_then(|v| v.as_str()), Some("cnf_shared_2"));

        assert!(confirmation_event_of(&json!({"scope": "hub", "action": "usage_charged", "id": "cnf_1", "data": {}})).is_none());
        assert!(confirmation_event_of(&json!({"scope": "hub", "action": "confirmation.confirmed", "data": {}})).is_none());
    }

    #[test]
    fn shared_agent_sse_events_preserve_variant_b_member_metadata() {
        let shared_label = json!({
            "scope": "agents",
            "action": "label_updated",
            "data": {
                "owner_id": "imp_u_owner",
                "session_id": "mcp-owner-1",
                "label": "Shared Worker",
                "acting_as": "member",
                "category": "shared",
                "project_id": "proj_1",
                "agent_id": "agent_1",
                "actor_id": "imp_u_owner"
            }
        });
        let got = agent_label_updated_of(&shared_label).expect("shared agents.label_updated");
        assert_eq!(got.get("owner_id").and_then(|v| v.as_str()), Some("imp_u_owner"));
        assert_eq!(got.get("acting_as").and_then(|v| v.as_str()), Some("member"));
        assert_eq!(got.get("category").and_then(|v| v.as_str()), Some("shared"));
        assert_eq!(got.get("project_id").and_then(|v| v.as_str()), Some("proj_1"));

        let shared_poke = json!({
            "scope": "agents",
            "action": "poke",
            "data": {
                "owner_id": "imp_u_owner",
                "session_id": "mcp-owner-1",
                "acting_as": "member",
                "category": "shared",
                "project_id": "proj_1",
                "actor_id": "imp_u_member",
                "text": "check status"
            }
        });
        let got_poke = agent_poke_of(&shared_poke).expect("shared agents.poke");
        assert_eq!(got_poke.get("owner_id").and_then(|v| v.as_str()), Some("imp_u_owner"));
        assert_eq!(got_poke.get("acting_as").and_then(|v| v.as_str()), Some("member"));
        assert_eq!(got_poke.get("category").and_then(|v| v.as_str()), Some("shared"));

        for action in ["live_activity", "tool_activity", "turn_started", "turn_completed"] {
            let frame = json!({
                "scope": "agents",
                "action": action,
                "data": {
                    "owner_id": "imp_u_owner",
                    "session_id": "mcp-owner-1",
                    "acting_as": "member",
                    "category": "shared",
                    "project_id": "proj_1",
                    "activity": "Running checks"
                }
            });
            let (bare, got_life) = agent_lifecycle_event_of(&frame).expect(action);
            assert_eq!(bare, action);
            assert_eq!(got_life.get("owner_id").and_then(|v| v.as_str()), Some("imp_u_owner"));
            assert_eq!(got_life.get("acting_as").and_then(|v| v.as_str()), Some("member"));
            assert_eq!(got_life.get("activity").and_then(|v| v.as_str()), Some("Running checks"));
        }
    }

    #[test]
    fn stream_control_events_detect_stream_reconnect_and_token_expired() {
        let (ev1, data1) = stream_control_event_of(
            Some("stream_reconnect"),
            &json!({"reason": "cursor_expired", "ts": "2026-12-30T00:00:00Z"}),
        )
        .expect("header stream_reconnect");
        assert_eq!(ev1, "stream_reconnect");
        assert!(should_reset_cursor_on_reconnect(&data1));

        let (ev2, data2) = stream_control_event_of(
            Some("message"),
            &json!({"type": "stream_reconnect", "data": {"reason": "queue_overflow"}}),
        )
        .expect("body stream_reconnect");
        assert_eq!(ev2, "stream_reconnect");
        assert!(!should_reset_cursor_on_reconnect(&data2));

        let (ev3, data3) = stream_control_event_of(
            Some("token_expired"),
            &json!({"reason": "jwt_exp"}),
        )
        .expect("header token_expired");
        assert_eq!(ev3, "token_expired");
        assert_eq!(data3["reason"], "jwt_exp");

        let (ev4, _) = stream_control_event_of(
            None,
            &json!({"action": "token_expired", "reason": "exp"}),
        )
        .expect("body token_expired");
        assert_eq!(ev4, "token_expired");

        assert!(stream_control_event_of(Some("message"), &json!({"scope": "conversation"})).is_none());
    }

    #[test]
    fn passes_only_usage_charged_with_a_msg_id() {
        let ok = json!({"scope": "hub", "action": "usage_charged", "data": {"msg_id": "m1", "credits": 219}});
        assert_eq!(usage_charged_of(&ok).and_then(|d| d.get("credits")).and_then(|v| v.as_i64()), Some(219));
        assert!(usage_charged_of(&json!({"type": "connected", "tenant_id": "t"})).is_none());
        assert!(usage_charged_of(&json!({"action": "usage_charged", "data": {"credits": 1}})).is_none());
        assert!(usage_charged_of(&json!({"action": "bell", "data": {"msg_id": "m1"}})).is_none());
    }

    #[test]
    fn stream_frame_v1_normalizes_for_existing_extractors() {
        let raw = json!({
            "v": 1,
            "event_id": "1766726000999-0",
            "lane": 0,
            "scope": "conversation",
            "type": "conversation.message_delivered",
            "seq": 42,
            "client_msg_id": "cm-abc-1",
            "entity_id": "conv_99",
            "ts": "2027-01-01T00:00:00Z",
            "payload": {
                "conversation_id": "conv_99",
                "msg_id": "msg_42",
                "preview": "Hello from v1"
            }
        });
        let norm = normalize_stream_frame_v1(&raw);
        let (canonical, data) = conversation_event_of(&norm).expect("v1 conversation event");
        assert_eq!(canonical, "conversation.message_delivered");
        assert_eq!(data.get("conversation_id").and_then(|v| v.as_str()), Some("conv_99"));
        assert_eq!(data.get("seq").and_then(|v| v.as_i64()), Some(42));
        assert_eq!(data.get("client_msg_id").and_then(|v| v.as_str()), Some("cm-abc-1"));
    }

    #[test]
    fn balance_updated_extracts_server_truth_from_v1_and_legacy_frames() {
        let v1_raw = json!({
            "v": 1,
            "event_id": "1766726001000-0",
            "lane": 1,
            "scope": "billing",
            "type": "billing.balance_updated",
            "seq": 88,
            "ts": "2027-01-01T00:01:00Z",
            "payload": {
                "balance_tokens": 333369,
                "ledger_seq": 1005,
                "plan": "pro",
                "plan_status": "active"
            }
        });
        let norm = normalize_stream_frame_v1(&v1_raw);
        let (snap, _) = balance_updated_of(&norm).expect("v1 balance snapshot");
        assert_eq!(snap.balance_tokens, 333369);
        assert_eq!(snap.ledger_seq, 1005);
        assert_eq!(snap.plan, "pro");
        assert_eq!(snap.plan_status, "active");

        let legacy = json!({
            "scope": "billing",
            "action": "balance_updated",
            "data": { "balance": 12500, "seq": 77 }
        });
        let (snap2, _) = balance_updated_of(&legacy).expect("legacy balance snapshot");
        assert_eq!(snap2.balance_tokens, 12500);
        assert_eq!(snap2.ledger_seq, 77);
    }
}
