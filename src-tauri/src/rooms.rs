// Webbee Code Desktop — Imperal Rooms, Conversations & Cloud Ecosystem Sync
// Proxies authenticated requests to auth.imperal.io directly from Rust (bypassing WebView CORS)
// using credentials stored in OS Keychain / ~/.imperal/credentials.json.

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::task::JoinHandle;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ShareRecipientSummary {
    pub id: String,
    pub label: String,
    pub kind: String, // "user" | "agent"
    #[serde(default)]
    pub right: Option<String>, // "view" | "work" | "decide" | "manage"
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationShareSummary {
    pub shared: bool,
    pub count: u64,
    #[serde(default)]
    pub direction: Option<String>, // "outgoing" | "incoming" | "both"
    #[serde(default)]
    pub recipients: Vec<ShareRecipientSummary>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationSummary {
    pub id: String,
    pub title: String,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    pub surface: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    pub updated_at: Option<String>,
    pub created_at: Option<String>,
    pub message_count: Option<u64>,
    pub unread: Option<bool>,
    pub preview: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub owner_label: Option<String>,
    #[serde(default)]
    pub my_role: Option<String>,
    #[serde(default)]
    pub my_right: Option<String>,
    #[serde(default)]
    pub via: Option<String>,
    #[serde(default)]
    pub share_id: Option<String>,
    #[serde(default)]
    pub access: Option<Value>,
    #[serde(default)]
    pub share_summary: Option<ConversationShareSummary>,
    #[serde(default)]
    pub created_by: Option<String>,
    #[serde(default)]
    pub author_id: Option<String>,
    #[serde(default)]
    pub author_label: Option<String>,
    #[serde(default)]
    pub is_running: Option<bool>,
    #[serde(default)]
    pub active_run: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RoomGroup {
    pub id: String,
    pub name: String,
    pub kind: String, // "workspace" | "room" | "direct" | "telegram" | "terminal"
    pub icon: Option<String>,
    pub conversation_count: usize,
    pub conversations: Vec<ConversationSummary>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: Option<String>,
    pub surface: Option<String>,
    pub model: Option<String>,
    pub metadata: Option<Value>,
    #[serde(default)]
    pub seq: Option<i64>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    /// the whole message as the gateway sent it: id, time, ledger and charge fields reach the view (owner 12-12:
    /// "всё как в панели" - time, message id, what each message cost)
    #[serde(default)]
    pub raw: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConversationMessagesPage {
    pub messages: Vec<ConversationMessage>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_before_seq: Option<i64>,
    #[serde(default)]
    pub last_seq: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pins: Option<Vec<Value>>,
}

/// Epoch milliseconds -> "YYYY-MM-DDTHH:MM:SS.mmmZ" (UTC), without a date library (civil-from-days).
pub fn epoch_ms_to_iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", y, m, d, sod / 3600, (sod % 3600) / 60, sod % 60, milli)
}

/// A time the gateway may send as ISO text or as epoch seconds / milliseconds -> ISO text.
pub fn message_time(m: &Value) -> Option<String> {
    for key in ["created_at", "timestamp", "ts", "time", "sent_at"] {
        match m.get(key) {
            Some(Value::String(s)) if !s.trim().is_empty() => return Some(s.clone()),
            Some(Value::Number(n)) => {
                let f = n.as_f64()?;
                let ms = if f > 1e12 { f } else { f * 1000.0 };
                return Some(epoch_ms_to_iso(ms as i64));
            }
            _ => {}
        }
    }
    None
}

fn build_voice_http_client() -> Result<Client, String> {
    crate::gateway::voice_http_client()
}

pub(crate) fn build_http_client() -> Result<Client, String> {
    crate::gateway::http_client()
}

pub(crate) fn build_sse_http_client() -> Result<Client, String> {
    crate::gateway::sse_http_client()
}

fn first_non_empty_str(v: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = v.get(*key).and_then(|x| x.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
pub(crate) fn parse_conversation_for_test(v: &Value) -> Option<ConversationSummary> {
    parse_conversation(v)
}

fn parse_conversation(v: &Value) -> Option<ConversationSummary> {
    let id = first_non_empty_str(v, &["id", "conversation_id"])?;
    let title = first_non_empty_str(v, &["title", "name"])
        .unwrap_or_else(|| format!("Conversation {}", &id[..id.len().min(8)]));
    let room_id = first_non_empty_str(v, &["room_id", "group_id", "channel_id"]).or_else(|| {
        v.get("room")
            .and_then(|r| r.get("id"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    });
    let room_name = first_non_empty_str(v, &["room_name", "group_name", "channel"]).or_else(|| {
        v.get("room")
            .and_then(|r| r.get("name"))
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    });
    let surface = first_non_empty_str(v, &["surface", "primary_surface", "source"]);
    let kind = first_non_empty_str(v, &["kind", "type"]);
    let updated_at = first_non_empty_str(v, &["updated_at", "last_message_at"]);
    let created_at = first_non_empty_str(v, &["created_at"]);
    let message_count = v
        .get("message_count")
        .or_else(|| v.get("messages_count"))
        .and_then(|x| x.as_u64());
    let unread = v.get("unread").and_then(|x| x.as_bool());
    let preview = first_non_empty_str(v, &["preview", "last_message_preview", "last_message", "snippet"]);
    let pinned = v
        .get("pinned")
        .or_else(|| v.get("is_pinned"))
        .and_then(|x| x.as_bool());
    let project_id = first_non_empty_str(v, &["project_id", "folder_id"]);
    let access = v.get("access").filter(|x| x.is_object()).cloned();
    let owner_id = first_non_empty_str(v, &["owner_id", "granted_by"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_id"]))
    });
    let owner_label = first_non_empty_str(v, &["owner_label", "granted_by_label"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["owner_label"]))
    });
    let my_role = first_non_empty_str(v, &["my_role", "role", "right"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["role", "right"]))
    });
    let my_right = first_non_empty_str(v, &["my_right", "right"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["right"]))
    });
    let via = first_non_empty_str(v, &["via"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["via"]))
    });
    let share_id = first_non_empty_str(v, &["share_id"]).or_else(|| {
        access.as_ref().and_then(|a| first_non_empty_str(a, &["share_id"]))
    });
    let share_summary = parse_conversation_share_summary(v);
    let created_by = first_non_empty_str(v, &["created_by", "author_id"]);
    let author_id = first_non_empty_str(v, &["author_id", "created_by"]);
    let author_label =
        first_non_empty_str(v, &["author_label", "created_by_label", "creator_label"]).or_else(
            || {
                access
                    .as_ref()
                    .and_then(|a| first_non_empty_str(a, &["author_label"]))
            },
        );
    let active_run = v.get("active_run").filter(|x| x.is_object()).cloned();
    let is_running = v.get("is_running").and_then(|x| x.as_bool()).or_else(|| {
        active_run.as_ref().and_then(|ar| {
            let st = first_non_empty_str(ar, &["status"])?.to_ascii_lowercase();
            Some(!matches!(
                st.as_str(),
                "done" | "idle" | "failed" | "error" | "stopped"
            ))
        })
    });

    Some(ConversationSummary {
        id,
        title,
        room_id,
        room_name,
        surface,
        kind,
        updated_at,
        created_at,
        message_count,
        unread,
        preview,
        pinned,
        project_id,
        owner_id,
        owner_label,
        my_role,
        my_right,
        via,
        share_id,
        access,
        share_summary,
        created_by,
        author_id,
        author_label,
        is_running,
        active_run,
    })
}

pub fn parse_conversation_share_summary(v: &Value) -> Option<ConversationShareSummary> {
    if let Some(obj) = v.get("share_summary").and_then(|x| x.as_object()) {
        let mut recipients: Vec<ShareRecipientSummary> = Vec::new();
        if let Some(arr) = obj.get("recipients").and_then(|x| x.as_array()) {
            for item in arr {
                let id = first_non_empty_str(item, &["id", "grantee_id", "email", "user_id"])
                    .unwrap_or_default();
                let label = first_non_empty_str(
                    item,
                    &["label", "grantee_label", "display_name", "name", "email", "id"],
                )
                .unwrap_or_else(|| id.clone());
                if label.is_empty() {
                    continue;
                }
                let kind = first_non_empty_str(item, &["kind", "grantee_kind", "type"])
                    .map(|k| if k.eq_ignore_ascii_case("agent") { "agent".to_string() } else { "user".to_string() })
                    .unwrap_or_else(|| "user".to_string());
                let right = first_non_empty_str(item, &["right", "role", "access"]);
                recipients.push(ShareRecipientSummary {
                    id: if id.is_empty() { label.clone() } else { id },
                    label,
                    kind,
                    right,
                });
            }
        }
        let count = obj
            .get("count")
            .and_then(|x| x.as_u64())
            .unwrap_or(recipients.len() as u64);
        let shared = obj
            .get("shared")
            .and_then(|x| x.as_bool())
            .unwrap_or(count > 0 || !recipients.is_empty());
        let direction = obj
            .get("direction")
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        if shared || count > 0 || !recipients.is_empty() {
            return Some(ConversationShareSummary {
                shared,
                count: count.max(recipients.len() as u64),
                direction,
                recipients,
            });
        }
        return None;
    }

    let is_shared = v
        .get("shared")
        .or_else(|| v.get("is_shared"))
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    if !is_shared {
        return None;
    }
    Some(ConversationShareSummary {
        shared: true,
        count: 1,
        direction: None,
        recipients: Vec::new(),
    })
}

pub fn group_conversations_into_rooms(conversations: Vec<ConversationSummary>) -> Vec<RoomGroup> {
    let mut rooms_map: std::collections::BTreeMap<String, RoomGroup> =
        std::collections::BTreeMap::new();

    for conv in conversations {
        let (room_id, room_name, kind) = if let Some(ref rid) = conv.room_id {
            let name = conv
                .room_name
                .clone()
                .unwrap_or_else(|| format!("Room {}", rid));
            (rid.clone(), name, "room".to_string())
        } else if let Some(ref rname) = conv.room_name {
            (
                format!("room_{}", rname.to_lowercase().replace(' ', "_")),
                rname.clone(),
                "room".to_string(),
            )
        } else {
            let surf = conv
                .surface
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let conv_kind = conv
                .kind
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();

            if conv_kind == "automation"
                || matches!(surf.as_str(), "background" | "automation" | "cron" | "scheduler")
            {
                (
                    "room_automations".to_string(),
                    "Automations".to_string(),
                    "automation".to_string(),
                )
            } else if conv.id.starts_with("mcp-")
                || conv_kind == "mcp"
                || matches!(surf.as_str(), "mcp" | "agent" | "external-agent")
            {
                (
                    "room_agents".to_string(),
                    "Agents".to_string(),
                    "agents".to_string(),
                )
            } else {
                match surf.as_str() {
                    "terminal" | "cli" | "code" | "webbee-code" | "webbee_code" | "ssh" => (
                        "room_terminal".to_string(),
                        "Terminal".to_string(),
                        "terminal".to_string(),
                    ),
                    "desktop" | "webbee-desktop" | "webbee_desktop" | "macos" | "windows" | "linux" => (
                        "room_desktop".to_string(),
                        "Desktop".to_string(),
                        "desktop".to_string(),
                    ),
                    "web-panel" | "web_panel" | "panel" | "web" => (
                        "room_panel".to_string(),
                        "Web Panel".to_string(),
                        "panel".to_string(),
                    ),
                    "telegram" | "tg" | "telegram-bot" => (
                        "room_telegram".to_string(),
                        "Telegram".to_string(),
                        "telegram".to_string(),
                    ),
                    "ios-phone" | "ios-ipad" | "ios-pad" | "ios-watch" | "watch" | "watchos" | "ios"
                    | "android" | "android-phone" | "mobile" => (
                        "room_mobile".to_string(),
                        "Mobile".to_string(),
                        "mobile".to_string(),
                    ),
                    _ => (
                        "room_general".to_string(),
                        "General".to_string(),
                        "general".to_string(),
                    ),
                }
            }
        };

        let entry = rooms_map.entry(room_id.clone()).or_insert_with(|| RoomGroup {
            id: room_id,
            name: room_name,
            kind,
            icon: None,
            conversation_count: 0,
            conversations: Vec::new(),
        });
        entry.conversations.push(conv);
        entry.conversation_count = entry.conversations.len();
    }

    rooms_map.into_values().collect()
}

/// Builds canonical query parameters for `GET /v1/conversations` per gateway OpenAPI contract:
/// - `limit` clamped to `1..=200` (gateway hard ceiling `le=200`)
/// - `project_id`: `Some("")` fetches unassigned/general chats outside any project;
///   `Some(pid)` fetches that specific project's chats; `None` fetches across all buckets.
pub fn build_list_conversations_query(
    limit: u32,
    project_id: Option<&str>,
    include_archived: bool,
) -> Vec<(&'static str, String)> {
    let lim = limit.clamp(1, 200);
    let mut params: Vec<(&'static str, String)> = vec![("limit", lim.to_string())];
    if include_archived {
        params.push(("include_archived", "true".to_string()));
    }
    if let Some(pid) = project_id {
        let trimmed = pid.trim();
        if trimmed.is_empty() {
            params.push(("project_id", String::new()));
        } else if trimmed.len() <= 64
            && trimmed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            params.push(("project_id", trimmed.to_string()));
        }
    }
    params
}

/// Merges conversation buckets (primary top-N, unassigned `project_id=''`, per-project buckets,
/// and incoming shared chats) with deterministic deduplication by `id` and newest-first ordering.
pub fn merge_conversation_buckets(
    buckets: Vec<Vec<ConversationSummary>>,
) -> Vec<ConversationSummary> {
    let mut merged: Vec<ConversationSummary> = Vec::new();
    let mut seen_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    for bucket in buckets {
        for conv in bucket {
            if seen_ids.insert(conv.id.clone()) {
                merged.push(conv);
            }
        }
    }
    merged.sort_by(|a, b| {
        let b_ts = b.updated_at.as_deref().unwrap_or("");
        let a_ts = a.updated_at.as_deref().unwrap_or("");
        b_ts.cmp(a_ts).then_with(|| a.id.cmp(&b.id))
    });
    merged
}

fn extract_conversations_array(raw: &Value) -> Vec<Value> {
    raw.as_array()
        .or_else(|| raw.get("conversations").and_then(|v| v.as_array()))
        .or_else(|| raw.get("items").and_then(|v| v.as_array()))
        .or_else(|| raw.get("data").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default()
}

fn is_incoming_shared_project(proj: &ChatProject) -> bool {
    if proj
        .direction
        .as_deref()
        .map(|d| d.eq_ignore_ascii_case("incoming"))
        .unwrap_or(false)
    {
        return true;
    }
    if let Some(kind) = proj
        .access
        .as_ref()
        .and_then(|a| a.get("kind"))
        .and_then(|v| v.as_str())
    {
        if kind.eq_ignore_ascii_case("shared_in") || kind.eq_ignore_ascii_case("incoming") {
            return true;
        }
    }
    false
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_rooms_and_conversations(
    gateway_url: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<RoomGroup>, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let lim = limit.unwrap_or(200).clamp(1, 200);
    let base_url = format!("{}/v1/conversations", gw);
    let primary_params = build_list_conversations_query(lim, None, false);

    let resp = crate::gateway::send_authed_infallible(&gw, || {
        client
            .get(&base_url)
            .query(&primary_params)
            .header("Accept", "application/json")
    })
    .await
    .map_err(|e| format!("Failed to fetch conversations: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading conversations", resp.status()));
    }

    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    let arr = extract_conversations_array(&raw);
    let primary_saturated = arr.len() >= lim as usize;
    let primary_parsed: Vec<ConversationSummary> = arr.iter().filter_map(parse_conversation).collect();

    let mut all_buckets: Vec<Vec<ConversationSummary>> = vec![primary_parsed];

    // Gateway caps GET /v1/conversations at limit<=200. When the global top-N bucket is saturated
    // (for instance, one busy project holds hundreds of chats), fetch the unassigned bucket
    // (`project_id=''`) AND each own project's bucket (`project_id={id}`) so regular standalone
    // chats and other projects are never crowded out of Desktop.
    if primary_saturated {
        let unassigned_params = build_list_conversations_query(lim, Some(""), false);
        if let Ok(unassigned_resp) = crate::gateway::send_authed_infallible(&gw, || {
            client
                .get(&base_url)
                .query(&unassigned_params)
                .header("Accept", "application/json")
        })
        .await
        {
            if unassigned_resp.status().is_success() {
                if let Ok(unassigned_raw) = unassigned_resp.json::<Value>().await {
                    let unassigned_arr = extract_conversations_array(&unassigned_raw);
                    let unassigned_parsed: Vec<ConversationSummary> = unassigned_arr
                        .iter()
                        .filter_map(parse_conversation)
                        .collect();
                    all_buckets.push(unassigned_parsed);
                }
            }
        }

        let projects_url = format!("{}/v1/chat/projects", gw);
        if let Ok(proj_resp) = crate::gateway::send_authed_infallible(&gw, || {
            client
                .get(&projects_url)
                .query(&[("include_archived", "false")])
                .header("Accept", "application/json")
        })
        .await
        {
            if proj_resp.status().is_success() {
                if let Ok(proj_raw) = proj_resp.json::<Value>().await {
                    let raw_projects = proj_raw
                        .get("projects")
                        .and_then(|v| v.as_array())
                        .or_else(|| proj_raw.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let own_project_ids: Vec<String> = raw_projects
                        .iter()
                        .filter_map(parse_chat_project)
                        .filter(|p| !p.archived && !is_incoming_shared_project(p))
                        .map(|p| p.id)
                        .take(40)
                        .collect();

                    for pid in own_project_ids {
                        let proj_params = build_list_conversations_query(lim, Some(&pid), false);
                        let bucket_resp = match crate::gateway::send_authed_infallible(&gw, || {
                            client
                                .get(&base_url)
                                .query(&proj_params)
                                .header("Accept", "application/json")
                        })
                        .await
                        {
                            Ok(r) => r,
                            Err(_) => continue,
                        };
                        if bucket_resp.status().as_u16() == 429 {
                            // Stop fan-out gracefully on rate limit; keep already collected buckets.
                            break;
                        }
                        if !bucket_resp.status().is_success() {
                            continue;
                        }
                        if let Ok(bucket_raw) = bucket_resp.json::<Value>().await {
                            let bucket_arr = extract_conversations_array(&bucket_raw);
                            let bucket_parsed: Vec<ConversationSummary> = bucket_arr
                                .iter()
                                .filter_map(parse_conversation)
                                .map(|mut c| {
                                    if c.project_id.is_none() {
                                        c.project_id = Some(pid.clone());
                                    }
                                    c
                                })
                                .collect();
                            all_buckets.push(bucket_parsed);
                        }
                    }
                }
            }
        }
    }

    // Also include incoming shared conversations (individual chats, shared-project chats, and
    // account-scoped shares) from GET /v1/conversations/shared (gateway aab2116).
    let shared_url = format!("{}/v1/conversations/shared", gw);
    let shared_params = build_list_conversations_query(lim, None, false);
    if let Ok(shared_resp) = crate::gateway::send_authed_infallible(&gw, || {
        client
            .get(&shared_url)
            .query(&shared_params)
            .header("Accept", "application/json")
    })
    .await
    {
        if shared_resp.status().is_success() {
            if let Ok(shared_raw) = shared_resp.json::<Value>().await {
                let shared_arr = extract_conversations_array(&shared_raw);
                let top_owner_id = first_non_empty_str(&shared_raw, &["owner_id"]);
                let top_owner_label = first_non_empty_str(&shared_raw, &["owner_label"]);
                let top_my_role = first_non_empty_str(&shared_raw, &["my_role", "role"]);
                let top_my_right = first_non_empty_str(&shared_raw, &["my_right", "right"]);
                let top_access = shared_raw.get("access").filter(|x| x.is_object()).cloned();
                let mut shared_parsed: Vec<ConversationSummary> = Vec::new();
                for item in &shared_arr {
                    if let Some(mut conv) = parse_conversation(item) {
                        if conv.owner_id.is_none() {
                            conv.owner_id = top_owner_id.clone();
                        }
                        if conv.owner_label.is_none() {
                            conv.owner_label = top_owner_label.clone();
                        }
                        if conv.my_role.is_none() {
                            conv.my_role = top_my_role.clone();
                        }
                        if conv.my_right.is_none() {
                            conv.my_right = top_my_right.clone();
                        }
                        if conv.access.is_none() {
                            conv.access = top_access.clone();
                        }
                        if conv.share_summary.is_none() {
                            conv.share_summary = Some(ConversationShareSummary {
                                shared: true,
                                count: 1,
                                direction: Some("incoming".to_string()),
                                recipients: Vec::new(),
                            });
                        }
                        shared_parsed.push(conv);
                    }
                }
                all_buckets.push(shared_parsed);
            }
        }
    }

    let merged = merge_conversation_buckets(all_buckets);
    Ok(group_conversations_into_rooms(merged))
}

pub fn is_agent_session_id(conversation_id: &str) -> bool {
    let lower = conversation_id.trim().to_ascii_lowercase();
    lower.starts_with("marathon-") || lower.starts_with("coding-") || lower.starts_with("mcp-")
}

pub fn build_agent_session_thread_url(
    gw: &str,
    session_id: &str,
    owner_id: Option<&str>,
    after_seq: Option<i64>,
) -> String {
    let base = format!(
        "{}/v1/agent/sessions/{}/thread",
        gw.trim_end_matches('/'),
        session_id.trim()
    );
    let clean_after = after_seq.filter(|&v| v > 0);
    let clean_owner = owner_id.map(str::trim).filter(|s| !s.is_empty());
    if clean_after.is_none() && clean_owner.is_none() {
        return base;
    }
    let mut parsed = match url::Url::parse(&base) {
        Ok(u) => u,
        Err(_) => return base,
    };
    {
        let mut qp = parsed.query_pairs_mut();
        if let Some(a) = clean_after {
            qp.append_pair("after_seq", &a.to_string());
        }
        if let Some(oid) = clean_owner {
            qp.append_pair("owner_id", oid);
        }
    }
    parsed.into()
}

pub fn parse_agent_thread_messages(raw: &Value, session_id: &str) -> Vec<ConversationMessage> {
    let arr = raw
        .get("messages")
        .and_then(|v| v.as_array())
        .or_else(|| raw.as_array())
        .cloned()
        .unwrap_or_default();
    let usage = raw.get("usage").cloned();
    let working_model = raw
        .get("working_model")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    arr.iter()
        .enumerate()
        .map(|(idx, m)| {
            let seq = m.get("seq").and_then(|v| v.as_i64());
            let id = m
                .get("id")
                .or_else(|| m.get("message_id"))
                .and_then(|v| match v {
                    Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .unwrap_or_else(|| match seq {
                    Some(s) => format!("{}_seq_{}", session_id, s),
                    None => format!("{}_msg_{}", session_id, idx),
                });
            let role = m
                .get("role")
                .or_else(|| m.get("sender"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("assistant")
                .to_string();
            let content = match m
                .get("content")
                .or_else(|| m.get("text"))
                .or_else(|| m.get("body"))
            {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(blocks)) => blocks
                    .iter()
                    .filter_map(|b| match b {
                        Value::String(s) => Some(s.as_str()),
                        Value::Object(obj) => obj
                            .get("text")
                            .or_else(|| obj.get("content"))
                            .and_then(|v| v.as_str()),
                        _ => None,
                    })
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n\n"),
                _ => String::new(),
            };
            let client_msg_id = m
                .get("client_msg_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let mut meta_obj = m
                .get("metadata")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            if let Some(kind) = m.get("kind").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
                meta_obj.entry("kind".to_string()).or_insert_with(|| Value::String(kind.to_string()));
            }
            if let Some(actor_id) = m.get("actor_id").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
                meta_obj.entry("actor_id".to_string()).or_insert_with(|| Value::String(actor_id.to_string()));
            }
            if let Some(ref u) = usage {
                if !u.is_null() {
                    meta_obj.entry("session_usage".to_string()).or_insert_with(|| u.clone());
                }
            }
            let metadata = if meta_obj.is_empty() {
                None
            } else {
                Some(Value::Object(meta_obj))
            };
            ConversationMessage {
                id,
                role,
                content,
                created_at: message_time(m),
                surface: m.get("surface").and_then(|v| v.as_str()).map(String::from),
                model: m
                    .get("model")
                    .or_else(|| m.get("model_tier"))
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .or_else(|| working_model.clone()),
                metadata,
                seq,
                client_msg_id,
                raw: Some(m.clone()),
            }
        })
        .collect()
}

pub fn parse_conversation_messages_page(raw: &Value) -> ConversationMessagesPage {
    let arr = raw
        .as_array()
        .or_else(|| raw.get("messages").and_then(|v| v.as_array()))
        .or_else(|| raw.get("items").and_then(|v| v.as_array()))
        .or_else(|| raw.get("data").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    let top_usage = raw
        .get("session_usage")
        .or_else(|| raw.get("usage"))
        .filter(|v| v.is_object())
        .cloned();

    let messages = arr
        .iter()
        .enumerate()
        .map(|(idx, m)| {
            let id = m
                .get("id")
                .or_else(|| m.get("message_id"))
                .and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .unwrap_or_else(|| format!("msg_{}", idx));
            let role = m
                .get("role")
                .or_else(|| m.get("sender"))
                .and_then(|v| v.as_str())
                .unwrap_or("assistant")
                .to_string();
            let content = match m
                .get("content")
                .or_else(|| m.get("text"))
                .or_else(|| m.get("body"))
            {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(blocks)) => blocks
                    .iter()
                    .filter_map(|b| match b {
                        Value::String(s) => Some(s.as_str()),
                        Value::Object(obj) => obj
                            .get("text")
                            .or_else(|| obj.get("content"))
                            .and_then(|v| v.as_str()),
                        _ => None,
                    })
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n\n"),
                _ => String::new(),
            };
            let seq = m.get("seq").and_then(|v| v.as_i64());
            let client_msg_id = m
                .get("client_msg_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let metadata = match (m.get("metadata"), top_usage.as_ref()) {
                (Some(Value::Object(obj)), Some(u)) => {
                    let mut next = obj.clone();
                    next.entry("session_usage".to_string())
                        .or_insert_with(|| u.clone());
                    Some(Value::Object(next))
                }
                (None, Some(u)) => {
                    let mut next = serde_json::Map::new();
                    next.insert("session_usage".to_string(), u.clone());
                    Some(Value::Object(next))
                }
                (other, _) => other.cloned(),
            };
            ConversationMessage {
                id,
                role,
                content,
                created_at: message_time(m),
                surface: m.get("surface").and_then(|v| v.as_str()).map(String::from),
                model: m
                    .get("model")
                    .or_else(|| m.get("model_tier"))
                    .and_then(|v| v.as_str())
                    .map(String::from),
                metadata,
                seq,
                client_msg_id,
                raw: Some(m.clone()),
            }
        })
        .collect();

    ConversationMessagesPage {
        messages,
        has_more: raw.get("has_more").and_then(|v| v.as_bool()).unwrap_or(false),
        next_before_seq: raw.get("next_before_seq").and_then(|v| v.as_i64()),
        last_seq: raw.get("last_seq").and_then(|v| v.as_i64()),
        pins: raw.get("pins").and_then(|v| v.as_array()).cloned(),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_conversation_messages_page(
    conversation_id: String,
    gateway_url: Option<String>,
    limit: Option<u32>,
    owner_id: Option<String>,
    after_seq: Option<i64>,
    before_seq: Option<i64>,
) -> Result<ConversationMessagesPage, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let lim = limit.unwrap_or(200).clamp(1, 500);
    let url = format!("{}/v1/conversations/{}/messages", gw, conversation_id);
    let clean_owner_id = owner_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut query_params: Vec<(&str, String)> = vec![("limit", lim.to_string())];
    if let Some(a) = after_seq.filter(|&v| v > 0) {
        query_params.push(("after_seq", a.to_string()));
    }
    if let Some(b) = before_seq.filter(|&v| v > 0) {
        query_params.push(("before_seq", b.to_string()));
    }
    if let Some(ref oid) = clean_owner_id {
        query_params.push(("owner_id", oid.clone()));
    }

    let resp = crate::gateway::send_authed_infallible(&gw, || {
        client
            .get(&url)
            .query(&query_params)
            .header("Accept", "application/json")
    })
    .await
    .map_err(|e| format!("Failed to fetch conversation messages: {}", e))?;

    if resp.status().as_u16() == 404 && is_agent_session_id(&conversation_id) {
        let thread_url = build_agent_session_thread_url(
            &gw,
            &conversation_id,
            clean_owner_id.as_deref(),
            after_seq,
        );
        let thread_resp = crate::gateway::send_authed_infallible(&gw, || {
            client
                .get(&thread_url)
                .header("Accept", "application/json")
        })
        .await
        .map_err(|e| format!("Failed to fetch agent session thread: {}", e))?;

        if thread_resp.status().is_success() {
            let raw: Value = thread_resp.json().await.map_err(|e| e.to_string())?;
            let msgs = parse_agent_thread_messages(&raw, &conversation_id);
            let last_seq = raw
                .get("last_seq")
                .and_then(|v| v.as_i64())
                .or_else(|| msgs.iter().filter_map(|m| m.seq).max());
            return Ok(ConversationMessagesPage {
                messages: msgs,
                has_more: false,
                next_before_seq: None,
                last_seq,
                pins: raw.get("pins").and_then(|v| v.as_array()).cloned(),
            });
        }
        return Err(format!(
            "Gateway HTTP {} loading agent thread for {}",
            thread_resp.status(),
            conversation_id
        ));
    }

    if !resp.status().is_success() {
        return Err(format!(
            "Gateway HTTP {} loading messages for {}",
            resp.status(),
            conversation_id
        ));
    }

    let raw: Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_conversation_messages_page(&raw))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_conversation_messages(
    conversation_id: String,
    gateway_url: Option<String>,
    limit: Option<u32>,
    owner_id: Option<String>,
    after_seq: Option<i64>,
    before_seq: Option<i64>,
) -> Result<Vec<ConversationMessage>, String> {
    let page = get_conversation_messages_page(
        conversation_id,
        gateway_url,
        limit,
        owner_id,
        after_seq,
        before_seq,
    )
    .await?;
    Ok(page.messages)
}

pub fn validate_safe_id(value: &str, field: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(format!("Invalid {}: must be 1..128 chars", field));
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(format!(
            "Invalid {}: only ASCII letters, digits, '_' and '-' allowed",
            field
        ));
    }
    Ok(())
}

fn is_unsupported_surface_400(status: u16, payload: &Value) -> bool {
    if status != 400 {
        return false;
    }
    let msg = payload
        .get("detail")
        .and_then(|v| v.as_str())
        .or_else(|| payload.get("error").and_then(|v| v.as_str()))
        .or_else(|| payload.get("message").and_then(|v| v.as_str()))
        .unwrap_or("");
    msg.to_ascii_lowercase().contains("surface")
}

pub fn build_desktop_create_conversation_payload(title: &str, project_id: Option<&str>) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("title".to_string(), Value::String(title.to_string()));
    obj.insert(
        "primary_surface".to_string(),
        Value::String(crate::gateway::runtime_surface().to_string()),
    );
    if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
        obj.insert("project_id".to_string(), Value::String(pid.to_string()));
    }
    Value::Object(obj)
}

pub async fn create_conversation_with_status(
    title: String,
    _room_id: Option<String>,
    project_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<(u16, ConversationSummary), String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/conversations", gw);
    let clean_pid = project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(ref pid) = clean_pid {
        validate_safe_id(pid, "project_id")?;
    }
    let body = build_desktop_create_conversation_payload(&title, clean_pid.as_deref());

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to create conversation: {}", e))?;

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Gateway HTTP {} creating conversation: {}",
            status, err_body
        ));
    }
    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let conv_val = val
        .get("conversation")
        .or_else(|| val.get("data"))
        .unwrap_or(&val);
    let conv = parse_conversation(conv_val).ok_or_else(|| {
        format!(
            "Invalid conversation payload from gateway: {}",
            val.to_string().chars().take(240).collect::<String>()
        )
    })?;
    Ok((status, conv))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_conversation(
    title: String,
    room_id: Option<String>,
    project_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<ConversationSummary, String> {
    let (_status, conv) =
        create_conversation_with_status(title, room_id, project_id, gateway_url).await?;
    Ok(conv)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSendResponse {
    pub ok: bool,
    pub status: u16,
    pub conversation_id: Option<String>,
    pub message_id: Option<String>,
    #[serde(default)]
    pub user_message_id: Option<String>,
    pub assistant_message_id: Option<String>,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    #[serde(default)]
    pub user_seq: Option<i64>,
    #[serde(default)]
    pub assistant_seq: Option<i64>,
    pub workflow_id: Option<String>,
    pub surface: Option<String>,
    pub ts: Option<Value>,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub acting_as: Option<String>,
    pub error: Option<String>,
}

fn is_valid_conversation_id(cid: &str) -> bool {
    let len = cid.len();
    (1..=128).contains(&len)
        && cid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_ext_id(eid: &str) -> bool {
    let len = eid.len();
    (1..=128).contains(&len)
        && eid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

pub fn is_valid_client_msg_id(cid: &str) -> bool {
    let len = cid.len();
    (1..=128).contains(&len)
        && cid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

pub fn build_desktop_chat_send_payload(
    text: &str,
    conversation_id: Option<&str>,
    ext_id: Option<&str>,
    attachments: Option<Value>,
    owner_id: Option<&str>,
    client_msg_id: Option<&str>,
) -> Value {
    let mut body = json!({
        "text": text,
        "surface": crate::gateway::runtime_surface(),
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(cid) = conversation_id
            .map(str::trim)
            .filter(|s| is_valid_conversation_id(s))
        {
            obj.insert("conversation_id".to_string(), Value::String(cid.to_string()));
        }
        if let Some(cmid) = client_msg_id
            .map(str::trim)
            .filter(|s| is_valid_client_msg_id(s))
        {
            obj.insert("client_msg_id".to_string(), Value::String(cmid.to_string()));
        }
        let clean_owner = owner_id
            .map(str::trim)
            .filter(|s| is_valid_conversation_id(s));
        if let Some(oid) = clean_owner {
            obj.insert("owner_id".to_string(), Value::String(oid.to_string()));
        }
        // Gateway forbids ext_id and attachments when acting as a shared member (owner_id set).
        if clean_owner.is_none() {
            if let Some(eid) = ext_id.map(str::trim).filter(|s| is_valid_ext_id(s)) {
                obj.insert("ext_id".to_string(), Value::String(eid.to_string()));
            }
            if let Some(att) = attachments {
                if let Some(arr) = att.as_array() {
                    let valid_items: Vec<Value> = arr
                        .iter()
                        .filter(|v| v.is_object())
                        .take(20)
                        .cloned()
                        .collect();
                    if !valid_items.is_empty() {
                        obj.insert("attachments".to_string(), Value::Array(valid_items));
                    }
                }
            }
        }
    }
    body
}

/// Network spec 10c: send a request again while the connection could not be made at all (the request never left
/// this machine, so a retry cannot duplicate it), waiting 0.4 s, 1.2 s, 3.6 s (+ up to 30% jitter) between tries.
/// Any answer from the server - even an error - is returned as is.
pub async fn send_with_connect_retry(
    build: impl Fn() -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, reqwest::Error> {
    let mut delay_ms: u64 = 400;
    let mut attempt = 0;
    loop {
        match build().send().await {
            Ok(r) => return Ok(r),
            Err(e) if e.is_connect() && attempt < 3 => {
                let jitter = (uuid::Uuid::new_v4().as_u128() % 1000) as u64 * delay_ms * 3 / 10 / 1000;
                tokio::time::sleep(Duration::from_millis(delay_ms + jitter)).await;
                delay_ms *= 3;
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_send_message(
    text: String,
    conversation_id: Option<String>,
    ext_id: Option<String>,
    attachments: Option<Value>,
    voice_mode: Option<String>,
    gateway_url: Option<String>,
    idempotency_key: Option<String>,
    owner_id: Option<String>,
    client_msg_id: Option<String>,
) -> Result<ChatSendResponse, String> {
    let resolved_client_msg_id = client_msg_id
        .as_deref()
        .map(str::trim)
        .filter(|s| is_valid_client_msg_id(s))
        .map(String::from);
    // one key for every try of this one message (network spec 10c): the gateway runs a repeated key only once
    let idem = idempotency_key
        .filter(|k| !k.trim().is_empty() && k.len() <= 128)
        .or_else(|| resolved_client_msg_id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if let Some(arr) = attachments.as_ref().and_then(|v| v.as_array()) {
        if arr.len() > 20 {
            return Err("At most 20 attachments are allowed per message".to_string());
        }
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/chat/send", gw);
    let body = build_desktop_chat_send_payload(
        &text,
        conversation_id.as_deref(),
        ext_id.as_deref(),
        attachments,
        owner_id.as_deref(),
        resolved_client_msg_id.as_deref(),
    );

    let mut active_body = body;
    if let Some(vm) = voice_mode
        .as_deref()
        .map(str::trim)
        .filter(|m| matches!(*m, "live" | "off"))
    {
        if let Some(obj) = active_body.as_object_mut() {
            obj.insert("voice_mode".to_string(), Value::String(vm.to_string()));
        }
    }

    let resp = crate::gateway::send_authed_with_connect_retry(&gw, || {
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .header("Idempotency-Key", &idem)
            .json(&active_body))
    })
    .await
    .map_err(|e| format!("Failed to send chat message: {}", e))?;

    let mut status = resp.status().as_u16();
    let mut payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    // Safe rollout fallback: if gateway has not rolled out canonical "ios" in _ALLOWED_SURFACES yet,
    // retry once with "ios-phone" strictly on HTTP 400 unsupported surface.
    if is_unsupported_surface_400(status, &payload)
        && active_body.get("surface").and_then(|v| v.as_str()) == Some("ios")
    {
        if let Some(obj) = active_body.as_object_mut() {
            obj.insert("surface".to_string(), Value::String("ios-phone".to_string()));
        }
        let retry_resp = crate::gateway::send_authed_raw(&gw, || {
            Ok(client
                .post(&url)
                .header("Accept", "application/json")
                .header("Idempotency-Key", &idem)
                .json(&active_body))
        })
        .await
        .map_err(|e| format!("Failed to send chat message: {}", e))?;
        status = retry_resp.status().as_u16();
        payload = retry_resp.json().await.unwrap_or_else(|_| json!({}));
    }

    if (200..300).contains(&status) {
        return Ok(ChatSendResponse {
            ok: payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            status,
            conversation_id: payload
                .get("conversation_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or(conversation_id),
            message_id: payload
                .get("message_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            user_message_id: payload
                .get("user_message_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    payload
                        .get("message_id")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                }),
            assistant_message_id: payload
                .get("assistant_message_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            client_msg_id: payload
                .get("client_msg_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or(resolved_client_msg_id),
            user_seq: payload.get("user_seq").and_then(|v| v.as_i64()),
            assistant_seq: payload.get("assistant_seq").and_then(|v| v.as_i64()),
            workflow_id: payload
                .get("workflow_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            surface: payload
                .get("surface")
                .and_then(|v| v.as_str())
                .map(String::from),
            ts: payload.get("ts").cloned(),
            owner_id: payload
                .get("owner_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or(owner_id),
            acting_as: payload
                .get("acting_as")
                .and_then(|v| v.as_str())
                .map(String::from),
            error: None,
        });
    }

    let err_msg = payload
        .get("detail")
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.get("message").and_then(|m| m.as_str()).map(String::from))
        })
        .or_else(|| payload.get("error").and_then(|v| v.as_str()).map(String::from))
        .or_else(|| payload.get("message").and_then(|v| v.as_str()).map(String::from))
        .unwrap_or_else(|| format!("Gateway HTTP {}", status));

    Ok(ChatSendResponse {
        ok: false,
        status,
        conversation_id: None,
        message_id: None,
        user_message_id: None,
        assistant_message_id: None,
        client_msg_id: resolved_client_msg_id,
        user_seq: None,
        assistant_seq: None,
        workflow_id: None,
        surface: None,
        ts: None,
        owner_id: None,
        acting_as: None,
        error: Some(err_msg),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_poll_turn_live(
    assistant_message_id: String,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&assistant_message_id, "assistant_message_id")?;
    let cursor = after
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0-0")
        .to_string();
    if !is_valid_sse_after(&cursor) {
        return Err("Invalid live after cursor: expected <digits>-<digits>".to_string());
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!(
        "{}/v1/chat/turn/{}/live?after={}",
        gw, assistant_message_id, cursor
    );

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to poll live turn: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} polling live turn: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_stop_turn(
    assistant_message_id: Option<String>,
    workflow_id: Option<String>,
    conversation_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/chat/stop", gw);
    let mut body = serde_json::Map::new();
    if let Some(mid) = assistant_message_id.filter(|s| !s.trim().is_empty()) {
        body.insert("assistant_message_id".to_string(), Value::String(mid));
    }
    if let Some(wid) = workflow_id.filter(|s| !s.trim().is_empty()) {
        body.insert("workflow_id".to_string(), Value::String(wid));
    }
    if let Some(cid) = conversation_id.filter(|s| !s.trim().is_empty()) {
        body.insert("conversation_id".to_string(), Value::String(cid));
    }
    let body_val = Value::Object(body);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body_val))
    })
    .await
    .map_err(|e| format!("Failed to stop chat turn: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} stopping chat turn", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_get_messages(
    limit: Option<u32>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let lim = limit.unwrap_or(50).clamp(1, 250);
    let url = format!("{}/v1/chat/messages?limit={}", gw, lim);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/chat/messages: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading /v1/chat/messages", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSseFrame {
    pub id: String,
    pub event: String,
    pub data: Value,
    pub elapsed_ms: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatSseReport {
    pub status: u16,
    pub closed_by_eof: bool,
    pub reopened_count: u32,
    pub last_id: String,
    pub first_status_ms: Option<u64>,
    pub first_token_ms: Option<u64>,
    pub frames: Vec<ChatSseFrame>,
}

fn active_chat_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static STREAMS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn is_valid_sse_after(after: &str) -> bool {
    let mut parts = after.split('-');
    let Some(a) = parts.next() else {
        return false;
    };
    let Some(b) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    (1..=20).contains(&a.len())
        && (1..=10).contains(&b.len())
        && a.bytes().all(|c| c.is_ascii_digit())
        && b.bytes().all(|c| c.is_ascii_digit())
}

pub async fn consume_chat_turn_sse<F>(
    gw: &str,
    assistant_message_id: &str,
    initial_after: Option<&str>,
    mut on_frame: F,
) -> Result<ChatSseReport, String>
where
    F: FnMut(&ChatSseFrame),
{
    validate_safe_id(assistant_message_id, "assistant_message_id")?;
    let mut after = initial_after
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("0-0")
        .to_string();
    if !is_valid_sse_after(&after) {
        return Err("Invalid SSE after cursor: expected <digits>-<digits>".to_string());
    }

    let client = build_sse_http_client()?;

    let started = Instant::now();
    let mut first_status_ms: Option<u64> = None;
    let mut first_token_ms: Option<u64> = None;
    let mut frames: Vec<ChatSseFrame> = Vec::new();
    let mut reopened_count: u32 = 0;
    let mut first_status: u16 = 0;
    let mut closed_by_eof = false;

    loop {
        let url = format!(
            "{}/v1/chat/turn/{}/stream?after={}",
            gw, assistant_message_id, after
        );
        let mut resp = crate::gateway::send_authed_raw(gw, || {
            Ok(client.get(&url).header("Accept", "text/event-stream"))
        })
        .await
        .map_err(|e| format!("Failed to open /v1/chat/turn/{}/stream: {}", assistant_message_id, e))?;

        let status = resp.status().as_u16();
        if first_status == 0 {
            first_status = status;
        }
        if !resp.status().is_success() {
            let err_body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "Gateway HTTP {} on /v1/chat/turn/{}/stream: {}",
                status, assistant_message_id, err_body
            ));
        }

        let mut buffer = String::new();
        let mut cur_id: Option<String> = None;
        let mut cur_event: Option<String> = None;
        let mut data_lines: Vec<String> = Vec::new();
        let mut reopen_requested: Option<String> = None;
        let mut failed_reopen = false;
        let mut saw_done = false;
        let mut saw_revoked: Option<(String, String)> = None;
        let mut control_reconnect: Option<(String, bool)> = None;
        let mut stream_read_error: Option<String> = None;

        let mut dispatch_event = |cur_id: &mut Option<String>,
                                  cur_event: &mut Option<String>,
                                  data_lines: &mut Vec<String>,
                                  saw_done: &mut bool,
                                  saw_revoked: &mut Option<(String, String)>,
                                  control_reconnect: &mut Option<(String, bool)>| {
            if data_lines.is_empty() && cur_event.is_none() {
                cur_id.take();
                return;
            }
            let raw_ev_type = cur_event.take().unwrap_or_else(|| "message".to_string());
            let raw_data = data_lines.join("\n");
            data_lines.clear();
            let data_val: Value = if raw_data.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str(&raw_data).unwrap_or_else(|_| json!({ "raw": raw_data }))
            };
            let ev_type = if raw_ev_type == "message" {
                data_val
                    .get("type")
                    .or_else(|| data_val.get("event"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or(raw_ev_type)
            } else {
                raw_ev_type
            };

            if ev_type == "token_expired" || ev_type == "stream_reconnect" {
                cur_id.take();
                let reset_cursor = ev_type == "stream_reconnect"
                    && crate::hub_events::should_reset_cursor_on_reconnect(&data_val);
                *control_reconnect = Some((ev_type, reset_cursor));
                return;
            }

            let is_revocation = is_zero_trust_revocation_event(&ev_type);
            let eid = if is_revocation || is_channel_b_control_event(&ev_type) {
                cur_id.take();
                String::new()
            } else {
                let candidate = cur_id.take().unwrap_or_else(|| after.clone());
                if is_valid_sse_after(&candidate) {
                    after = candidate.clone();
                }
                candidate
            };
            if ev_type == "done" {
                *saw_done = true;
            }
            if is_revocation {
                let reason = data_val
                    .get("reason")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(ev_type.as_str())
                    .to_string();
                *saw_revoked = Some((ev_type.clone(), reason));
            }
            let elapsed_ms = started.elapsed().as_millis() as u64;
            if ev_type == "status" && first_status_ms.is_none() {
                first_status_ms = Some(elapsed_ms);
            }
            if ev_type == "token" && first_token_ms.is_none() {
                first_token_ms = Some(elapsed_ms);
            }
            let frame = ChatSseFrame {
                id: eid,
                event: ev_type,
                data: data_val,
                elapsed_ms,
            };
            on_frame(&frame);
            frames.push(frame);
        };

        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    let chunk_str = String::from_utf8_lossy(&chunk);
                    buffer.push_str(&chunk_str);

                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim_end_matches('\r').to_string();
                        buffer.drain(..=pos);

                        if line.is_empty() {
                            dispatch_event(
                                &mut cur_id,
                                &mut cur_event,
                                &mut data_lines,
                                &mut saw_done,
                                &mut saw_revoked,
                                &mut control_reconnect,
                            );
                            if saw_revoked.is_some() || control_reconnect.is_some() {
                                break;
                            }
                            continue;
                        }
                        if let Some(comment) = line.strip_prefix(':') {
                            let trimmed = comment.trim();
                            if let Some(rest) = trimmed.strip_prefix("reopen after=") {
                                let candidate = rest.trim();
                                if is_valid_sse_after(candidate) {
                                    reopen_requested = Some(candidate.to_string());
                                }
                            } else if trimmed.starts_with("failed, reopen") {
                                failed_reopen = true;
                            }
                            continue;
                        }
                        if let Some(rest) = line.strip_prefix("id:") {
                            cur_id = Some(rest.trim().to_string());
                        } else if let Some(rest) = line.strip_prefix("event:") {
                            cur_event = Some(rest.trim().to_string());
                        } else if let Some(rest) = line.strip_prefix("data:") {
                            data_lines.push(rest.trim_start().to_string());
                        }
                    }
                    if saw_revoked.is_some() || control_reconnect.is_some() {
                        break;
                    }
                }
                Ok(None) => {
                    break;
                }
                Err(e) => {
                    stream_read_error = Some(format!(
                        "SSE read error on /v1/chat/turn/{}/stream: {}",
                        assistant_message_id, e
                    ));
                    break;
                }
            }
        }

        if saw_revoked.is_none()
            && control_reconnect.is_none()
            && (!data_lines.is_empty() || cur_event.is_some())
        {
            dispatch_event(
                &mut cur_id,
                &mut cur_event,
                &mut data_lines,
                &mut saw_done,
                &mut saw_revoked,
                &mut control_reconnect,
            );
        }

        if let Some((rev_ev, rev_reason)) = saw_revoked {
            if rev_ev == "session_revoked" {
                crate::keychain::clear_credentials_local_only(&rev_reason).await;
            }
            break;
        }
        if saw_done {
            closed_by_eof = true;
            break;
        }
        if let Some((ctrl_ev, reset_cursor)) = control_reconnect {
            if reopened_count < 8 {
                if ctrl_ev == "token_expired" {
                    let _ = crate::keychain::refresh_credentials_if_needed(gw, true).await;
                } else if reset_cursor {
                    after = "0-0".to_string();
                }
                reopened_count += 1;
                tokio::time::sleep(Duration::from_millis(150)).await;
                continue;
            }
            break;
        }
        if let Some(next_after) = reopen_requested {
            if reopened_count < 8 {
                reopened_count += 1;
                after = next_after;
                continue;
            }
        }
        if let Some(err_msg) = stream_read_error {
            if reopened_count < 8 {
                // network spec 10c: go on from the last frame we got (not from the start - that doubled the text),
                // waiting 0.4, 0.8, 1.6 ... up to 5 s between tries
                if let Some(seen) = frames
                    .iter()
                    .rev()
                    .find_map(|f| if is_valid_sse_after(&f.id) { Some(f.id.clone()) } else { None })
                {
                    after = seen;
                }
                let wait = (400u64 << reopened_count.min(4)).min(5_000);
                reopened_count += 1;
                tokio::time::sleep(Duration::from_millis(wait)).await;
                continue;
            }
            return Err(err_msg);
        }
        if failed_reopen && reopened_count < 3 {
            reopened_count += 1;
            tokio::time::sleep(Duration::from_millis(400)).await;
            continue;
        }
        break;
    }

    Ok(ChatSseReport {
        status: first_status,
        closed_by_eof,
        reopened_count,
        last_id: after,
        first_status_ms,
        first_token_ms,
        frames,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_start_turn_stream(
    app: AppHandle,
    assistant_message_id: String,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    validate_safe_id(&assistant_message_id, "assistant_message_id")?;
    if let Some(ref a) = after {
        let trimmed = a.trim();
        if !trimmed.is_empty() && !is_valid_sse_after(trimmed) {
            return Err("Invalid SSE after cursor".to_string());
        }
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    crate::gateway::ensure_signed_in(&gw).await?;

    if let Ok(mut map) = active_chat_streams().lock() {
        for (_id, handle) in map.drain() {
            handle.abort();
        }
    }

    let msg_id = assistant_message_id.clone();
    let app_clone = app.clone();
    let handle = tokio::spawn(async move {
        let res = consume_chat_turn_sse(&gw, &msg_id, after.as_deref(), |frame| {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": frame.id,
                    "event": frame.event,
                    "data": frame.data,
                    "elapsed_ms": frame.elapsed_ms,
                }),
            );
        })
        .await;

        if let Err(err) = res {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": "",
                    "event": "error",
                    "data": { "error": err },
                    "elapsed_ms": 0,
                }),
            );
        } else {
            let _ = app_clone.emit(
                "chat_stream_event",
                json!({
                    "assistant_message_id": msg_id,
                    "id": "",
                    "event": "stream_closed",
                    "data": {},
                    "elapsed_ms": 0,
                }),
            );
        }

        if let Ok(mut map) = active_chat_streams().lock() {
            map.remove(&msg_id);
        }
    });

    if let Ok(mut map) = active_chat_streams().lock() {
        map.insert(assistant_message_id, handle);
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_stop_turn_stream(assistant_message_id: Option<String>) -> Result<bool, String> {
    if let Ok(mut map) = active_chat_streams().lock() {
        if let Some(id) = assistant_message_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(h) = map.remove(id) {
                h.abort();
            }
        } else {
            for (_id, h) in map.drain() {
                h.abort();
            }
        }
    }
    Ok(true)
}

// ---------------------------------------------------------------------------
// Realtime Chat Sync v1 — Channel B: GET /v1/conversations/{conversation_id}/events
// ---------------------------------------------------------------------------

fn active_conversation_event_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static STREAMS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Build canonical Channel B SSE URL: `GET /v1/conversations/{conversation_id}/events`
/// with optional `owner_id` (shared chats) and `after` cursor query parameters.
pub fn build_conversation_events_url(
    gw: &str,
    conversation_id: &str,
    owner_id: Option<&str>,
    after: Option<&str>,
) -> String {
    let base = format!(
        "{}/v1/conversations/{}/events",
        gw.trim_end_matches('/'),
        conversation_id.trim()
    );
    let clean_after = after
        .map(str::trim)
        .filter(|s| is_valid_channel_b_after(s));
    let clean_owner = owner_id.map(str::trim).filter(|s| !s.is_empty());
    if clean_after.is_none() && clean_owner.is_none() {
        return base;
    }
    let mut parsed = match url::Url::parse(&base) {
        Ok(u) => u,
        Err(_) => return base,
    };
    {
        let mut qp = parsed.query_pairs_mut();
        if let Some(a) = clean_after {
            qp.append_pair("after", a);
        }
        if let Some(oid) = clean_owner {
            qp.append_pair("owner_id", oid);
        }
    }
    parsed.into()
}

/// Zero-Trust Stream Security canonical revocation SSE event names.
pub(crate) fn is_zero_trust_revocation_event(ev_name: &str) -> bool {
    matches!(
        ev_name.trim(),
        "access_revoked" | "session_revoked" | "stream_revoked"
    )
}

/// Detect whether an HTTP 403 payload explicitly signals revoked share/access
/// (versus a transient/parameter 403 that must NOT silently purge the chat).
pub(crate) fn is_explicit_revocation_403_body(body: &str) -> bool {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        let code = v
            .get("error_code")
            .or_else(|| v.get("code"))
            .or_else(|| v.get("error"))
            .or_else(|| v.get("detail").and_then(|d| d.get("error_code").or_else(|| d.get("code"))))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_ascii_lowercase();
        if matches!(
            code.as_str(),
            "access_revoked" | "share_revoked" | "revoked" | "session_revoked"
        ) {
            return true;
        }
        let detail_str = v
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| v.get("message").and_then(Value::as_str))
            .unwrap_or("")
            .to_ascii_lowercase();
        if detail_str.contains("access_revoked") || detail_str.contains("share_revoked") {
            return true;
        }
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("access_revoked") || lower.contains("share_revoked")
}

/// Channel B control/lifecycle frames whose IDs must never advance `Last-Event-ID` / `sync_cursors`.
pub(crate) fn is_channel_b_control_event(ev_name: &str) -> bool {
    matches!(
        ev_name.trim(),
        "token_expired"
            | "stream_reconnect"
            | "access_revoked"
            | "session_revoked"
            | "stream_revoked"
            | "heartbeat"
            | "ping"
    )
}

/// Unwrap canonical Gateway Channel B SSE frame `{id, type, data}` into
/// `(event_name, effective_frame_id, payload_data)` while preserving top-level
/// metadata (`seq`/`_seq`, `conversation_id`, `owner_id`, `turn_id`, `sender_id`).
pub(crate) fn unwrap_channel_b_frame(
    raw_ev_name: &str,
    frame_id: Option<&str>,
    data_val: &Value,
) -> (String, Option<String>, Value) {
    let trimmed_raw = raw_ev_name.trim();
    let ev_name = if trimmed_raw.is_empty() || trimmed_raw == "message" {
        data_val
            .get("type")
            .or_else(|| data_val.get("event"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| trimmed_raw.to_string())
    } else {
        trimmed_raw.to_string()
    };

    let effective_id = if is_channel_b_control_event(&ev_name) {
        None
    } else {
        frame_id
            .map(str::trim)
            .filter(|s| is_valid_channel_b_after(s))
            .map(String::from)
            .or_else(|| {
                data_val
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| is_valid_channel_b_after(s))
                    .map(String::from)
            })
    };

    let mut payload = if let Some(inner) = data_val.get("data").filter(|v| v.is_object()) {
        let mut merged = inner.clone();
        if let Some(obj) = merged.as_object_mut() {
            for key in [
                "conversation_id",
                "owner_id",
                "turn_id",
                "sender_id",
                "actor_id",
                "surface",
                "ts",
                "seq",
                "_seq",
            ] {
                if !obj.contains_key(key) {
                    if let Some(v) = data_val.get(key) {
                        if !v.is_null() {
                            obj.insert(key.to_string(), v.clone());
                        }
                    }
                }
            }
        }
        merged
    } else {
        data_val.clone()
    };

    // Gateway propagates sequence as `data._seq` when present; mirror onto `seq` for local_db.
    if let Some(obj) = payload.as_object_mut() {
        if !obj.contains_key("seq") {
            if let Some(seq_val) = obj.get("_seq").cloned() {
                if seq_val.is_i64() || seq_val.is_u64() {
                    obj.insert("seq".to_string(), seq_val);
                }
            }
        }
    }

    (ev_name, effective_id, payload)
}

pub(crate) fn is_valid_channel_b_after(s: &str) -> bool {
    crate::local_db::is_valid_sync_cursor_id(s)
}

enum ChannelBStepOutcome {
    Reconnect,
    Revoked(String),
    Stop(String),
}

async fn consume_conversation_events_once(
    app: &AppHandle,
    gw: &str,
    conversation_id: &str,
    owner_id: Option<&str>,
    last_event_id: &mut Option<String>,
) -> Result<ChannelBStepOutcome, String> {
    let cursor_scope = format!("conv:{}", conversation_id);
    if last_event_id.is_none() {
        if let Some(cursor) =
            crate::local_db::get_sync_cursor_for_current_user(cursor_scope.clone()).await
        {
            let trimmed = cursor.last_event_id.trim();
            if is_valid_channel_b_after(trimmed) {
                *last_event_id = Some(trimmed.to_string());
            }
        }
    }

    let _ = app.emit(
        "conversation_events_status",
        json!({
            "conversation_id": conversation_id,
            "owner_id": owner_id,
            "state": "connecting",
            "last_event_id": last_event_id.as_deref(),
        }),
    );

    let client = build_sse_http_client()?;
    let url = build_conversation_events_url(gw, conversation_id, owner_id, last_event_id.as_deref());
    let cursor_header = last_event_id.clone();

    let mut resp = crate::gateway::send_authed_raw(gw, || {
        let mut req = client.get(&url).header("Accept", "text/event-stream");
        if let Some(ref eid) = cursor_header {
            req = req.header("Last-Event-ID", eid.as_str());
        }
        Ok(req)
    })
    .await
    .map_err(|e| format!("Failed to open conversation events stream: {}", e))?;

    let status_u16 = resp.status().as_u16();
    if status_u16 == 403 {
        let err_body = resp.text().await.unwrap_or_default();
        if is_explicit_revocation_403_body(&err_body) {
            let reason = "access_revoked";
            crate::local_db::purge_revoked_conversation_for_current_user(
                conversation_id.to_string(),
            )
            .await;
            let _ = app.emit(
                "conversation_stream_event",
                json!({
                    "conversation_id": conversation_id,
                    "owner_id": owner_id,
                    "id": "",
                    "event": "access_revoked",
                    "data": {
                        "conversation_id": conversation_id,
                        "owner_id": owner_id.unwrap_or(""),
                        "reason": reason,
                    },
                }),
            );
            let _ = app.emit(
                "conversation_events_status",
                json!({
                    "conversation_id": conversation_id,
                    "owner_id": owner_id,
                    "state": "revoked",
                    "status": status_u16,
                    "reason": reason,
                }),
            );
            return Ok(ChannelBStepOutcome::Revoked(reason.to_string()));
        }
        // Non-revocation HTTP 403 (e.g. parameter race or scope mismatch): do NOT silently purge
        // local SQLite or kick the user back to the hub.
        let _ = app.emit(
            "conversation_events_status",
            json!({
                "conversation_id": conversation_id,
                "owner_id": owner_id,
                "state": "error",
                "status": status_u16,
                "reason": "forbidden",
            }),
        );
        return Ok(ChannelBStepOutcome::Stop("forbidden".to_string()));
    }
    if status_u16 == 404 {
        // Do NOT purge local SQLite rows on 404 (e.g. ProtectedPrincipalMiddleware or transient route mismatch):
        // Zero-Trust purge runs strictly on explicit SSE `access_revoked` or HTTP 403 from collab/share.
        let _ = app.emit(
            "conversation_events_status",
            json!({
                "conversation_id": conversation_id,
                "owner_id": owner_id,
                "state": "error",
                "status": status_u16,
                "reason": "not_found",
            }),
        );
        return Ok(ChannelBStepOutcome::Stop("not_found".to_string()));
    }
    if status_u16 == 401 {
        let _ = app.emit(
            "conversation_events_status",
            json!({
                "conversation_id": conversation_id,
                "owner_id": owner_id,
                "state": "closed",
                "status": status_u16,
            }),
        );
        return Ok(ChannelBStepOutcome::Stop("unauthorized".to_string()));
    }
    if !resp.status().is_success() {
        let _ = app.emit(
            "conversation_events_status",
            json!({
                "conversation_id": conversation_id,
                "owner_id": owner_id,
                "state": "reconnecting",
                "status": status_u16,
                "last_event_id": last_event_id.as_deref(),
            }),
        );
        return Err(format!("conversation events stream HTTP {}", status_u16));
    }

    let _ = app.emit(
        "conversation_events_status",
        json!({
            "conversation_id": conversation_id,
            "owner_id": owner_id,
            "state": "connected",
            "last_event_id": last_event_id.as_deref(),
        }),
    );

    let mut buffer = String::new();
    let mut cur_id: Option<String> = None;
    let mut cur_event: Option<String> = None;
    let mut data_lines: Vec<String> = Vec::new();
    let mut revoked_reason: Option<String> = None;
    let mut reconnect_reason: Option<String> = None;

    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim_end_matches('\r').to_string();
            buffer.drain(..=pos);
            if line.is_empty() {
                if !data_lines.is_empty() || cur_event.is_some() {
                    let raw = data_lines.join("\n");
                    data_lines.clear();
                    let raw_ev_name = cur_event.take().unwrap_or_else(|| "message".to_string());
                    let frame_id = cur_id.take();
                    let raw_data_val: Value = if raw.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| json!({ "raw": raw }))
                    };
                    // Unwrap canonical Gateway Channel B envelope `{id, type, data}` (plus unnamed frames).
                    let (ev_name, effective_id, data_val) =
                        unwrap_channel_b_frame(&raw_ev_name, frame_id.as_deref(), &raw_data_val);
                    if !is_channel_b_control_event(&ev_name) {
                        if let Some(ref eid) = effective_id {
                            if is_valid_channel_b_after(eid) {
                                *last_event_id = Some(eid.clone());
                            }
                        }
                    }

                    if ev_name == "token_expired" || ev_name == "stream_reconnect" {
                        let ctrl_reason = data_val
                            .get("reason")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(ev_name.as_str())
                            .to_string();
                        if ev_name == "token_expired" {
                            let _ = crate::keychain::refresh_credentials_if_needed(gw, true).await;
                        } else if crate::hub_events::should_reset_cursor_on_reconnect(&data_val) {
                            *last_event_id = None;
                            crate::local_db::clear_sync_cursor_for_current_user(
                                cursor_scope.clone(),
                            )
                            .await;
                        }
                        let _ = app.emit(
                            "conversation_events_status",
                            json!({
                                "conversation_id": conversation_id,
                                "owner_id": owner_id,
                                "state": "reconnecting",
                                "event": ev_name,
                                "reason": ctrl_reason,
                                "last_event_id": last_event_id.as_deref(),
                            }),
                        );
                        reconnect_reason = Some(ctrl_reason);
                        break;
                    }

                    let _ = app.emit(
                        "conversation_stream_event",
                        json!({
                            "conversation_id": conversation_id,
                            "owner_id": owner_id,
                            "id": effective_id.as_deref().unwrap_or(""),
                            "event": ev_name,
                            "data": data_val,
                        }),
                    );

                    if is_zero_trust_revocation_event(&ev_name) {
                        let reason = data_val
                            .get("reason")
                            .and_then(Value::as_str)
                            .unwrap_or(ev_name.as_str())
                            .to_string();
                        if ev_name == "access_revoked" {
                            crate::local_db::purge_revoked_conversation_for_current_user(
                                conversation_id.to_string(),
                            )
                            .await;
                        } else if ev_name == "session_revoked" {
                            let _ = app.emit(
                                "hub_stream_revoked",
                                json!({
                                    "event": ev_name,
                                    "reason": reason,
                                    "data": data_val,
                                }),
                            );
                            crate::keychain::clear_credentials_local_only(&reason).await;
                        }
                        let _ = app.emit(
                            "conversation_events_status",
                            json!({
                                "conversation_id": conversation_id,
                                "owner_id": owner_id,
                                "state": "revoked",
                                "event": ev_name,
                                "reason": reason,
                            }),
                        );
                        revoked_reason = Some(reason);
                        break;
                    } else if ev_name == "user_message" {
                        let cid_db = conversation_id.to_string();
                        let data_db = data_val.clone();
                        let eid_db = effective_id.clone();
                        let scope_db = cursor_scope.clone();
                        tokio::spawn(async move {
                            let _ = crate::local_db::apply_conversation_event_for_current_user(
                                "user_message".to_string(),
                                data_db,
                                Some(cid_db),
                                eid_db.clone(),
                            )
                            .await;
                            if let Some(eid) = eid_db {
                                crate::local_db::set_sync_cursor_for_current_user(scope_db, 0, eid)
                                    .await;
                            }
                        });
                    } else if let Some(eid) = effective_id {
                        if is_valid_channel_b_after(&eid) {
                            let scope_db = cursor_scope.clone();
                            tokio::spawn(async move {
                                crate::local_db::set_sync_cursor_for_current_user(scope_db, 0, eid)
                                    .await;
                            });
                        }
                    }
                } else {
                    cur_id = None;
                    cur_event = None;
                }
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("id:") {
                let val = rest.strip_prefix(' ').unwrap_or(rest).trim();
                if is_valid_channel_b_after(val) {
                    cur_id = Some(val.to_string());
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                let val = rest.strip_prefix(' ').unwrap_or(rest).trim();
                if !val.is_empty() {
                    cur_event = Some(val.to_string());
                }
            } else if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            }
        }
        if let Some(reason) = revoked_reason {
            return Ok(ChannelBStepOutcome::Revoked(reason));
        }
        if reconnect_reason.is_some() {
            return Ok(ChannelBStepOutcome::Reconnect);
        }
    }

    let _ = app.emit(
        "conversation_events_status",
        json!({
            "conversation_id": conversation_id,
            "owner_id": owner_id,
            "state": "reconnecting",
            "last_event_id": last_event_id.as_deref(),
        }),
    );
    Ok(ChannelBStepOutcome::Reconnect)
}

/// Start (or replace) the Realtime Chat Sync v1 Channel B SSE reader for the active conversation.
/// Subscribes to `GET /v1/conversations/{conversation_id}/events` with optional `owner_id` & `after`.
#[tauri::command(rename_all = "snake_case")]
pub async fn conversation_events_start(
    app: AppHandle,
    conversation_id: String,
    owner_id: Option<String>,
    after: Option<String>,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    if let Some(ref oid) = owner_id {
        let trimmed = oid.trim();
        if !trimmed.is_empty() {
            validate_safe_id(trimmed, "owner_id")?;
        }
    }
    let clean_after = after
        .as_deref()
        .map(str::trim)
        .filter(|s| is_valid_channel_b_after(s))
        .map(String::from);
    let clean_owner = owner_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    crate::gateway::ensure_signed_in(&gw).await?;

    // Only one active conversation Channel B stream at a time (per spec: active conversation).
    if let Ok(mut map) = active_conversation_event_streams().lock() {
        for (_id, h) in map.drain() {
            h.abort();
        }
    }

    let cid = conversation_id.clone();
    let app_clone = app.clone();
    let handle = tokio::spawn(async move {
        let mut last_event_id = clean_after;
        let mut backoff_ms: u64 = 400;
        loop {
            match consume_conversation_events_once(
                &app_clone,
                &gw,
                &cid,
                clean_owner.as_deref(),
                &mut last_event_id,
            )
            .await
            {
                Ok(ChannelBStepOutcome::Revoked(_)) | Ok(ChannelBStepOutcome::Stop(_)) => {
                    break;
                }
                Ok(ChannelBStepOutcome::Reconnect) => {
                    backoff_ms = 400;
                }
                Err(_) => {
                    backoff_ms = (backoff_ms * 2).min(5_000);
                }
            }
            tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
        }
        if let Ok(mut map) = active_conversation_event_streams().lock() {
            map.remove(&cid);
        }
    });

    if let Ok(mut map) = active_conversation_event_streams().lock() {
        map.insert(conversation_id, handle);
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn conversation_events_stop(conversation_id: Option<String>) -> Result<bool, String> {
    if let Ok(mut map) = active_conversation_event_streams().lock() {
        if let Some(id) = conversation_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(h) = map.remove(id) {
                h.abort();
            }
        } else {
            for (_id, h) in map.drain() {
                h.abort();
            }
        }
    }
    Ok(true)
}

fn active_agent_session_streams() -> &'static Mutex<HashMap<String, JoinHandle<()>>> {
    static STREAMS: OnceLock<Mutex<HashMap<String, JoinHandle<()>>>> = OnceLock::new();
    STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn agent_start_session_stream(
    app: AppHandle,
    session_id: String,
    message: String,
    stream_id: String,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    validate_safe_id(&session_id, "session_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    crate::gateway::ensure_signed_in(&gw).await?;

    if let Ok(mut map) = active_agent_session_streams().lock() {
        if let Some(prev) = map.remove(&stream_id) {
            prev.abort();
        }
    }

    let sid = session_id.clone();
    let stid = stream_id.clone();
    let app_clone = app.clone();
    let handle = tokio::spawn(async move {
        let client = match build_sse_http_client() {
            Ok(c) => c,
            Err(e) => {
                let _ = app_clone.emit(
                    "agent_session_stream_event",
                    json!({ "session_id": sid, "stream_id": stid, "event": "error", "error": e }),
                );
                return;
            }
        };
        let url = format!("{}/v1/agent/sessions/{}/inject", gw, sid);
        let body = json!({ "text": message, "steer_iid": stid });
        let resp_res = crate::gateway::send_authed_raw(&gw, || {
            Ok(client
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream, application/json")
                .json(&body))
        })
        .await;

        let mut resp = match resp_res {
            Ok(r) => r,
            Err(e) => {
                let _ = app_clone.emit(
                    "agent_session_stream_event",
                    json!({
                        "session_id": sid,
                        "stream_id": stid,
                        "event": "error",
                        "error": format!("Session message failed: {}", e),
                    }),
                );
                if let Ok(mut map) = active_agent_session_streams().lock() {
                    map.remove(&stid);
                }
                return;
            }
        };

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let _ = app_clone.emit(
                "agent_session_stream_event",
                json!({
                    "session_id": sid,
                    "stream_id": stid,
                    "event": "error",
                    "error": format!("Session message failed with HTTP {}", status),
                }),
            );
            if let Ok(mut map) = active_agent_session_streams().lock() {
                map.remove(&stid);
            }
            return;
        }

        let is_sse = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
            .unwrap_or(true);

        if !is_sse {
            let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            let _ = app_clone.emit(
                "agent_session_stream_event",
                json!({ "session_id": sid, "stream_id": stid, "event": "json", "data": payload }),
            );
            let _ = app_clone.emit(
                "agent_session_stream_event",
                json!({ "session_id": sid, "stream_id": stid, "event": "done" }),
            );
            if let Ok(mut map) = active_agent_session_streams().lock() {
                map.remove(&stid);
            }
            return;
        }

        let mut buffer = String::new();
        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    buffer.push_str(&String::from_utf8_lossy(&chunk));
                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim().to_string();
                        buffer.drain(..=pos);
                        if let Some(rest) = line.strip_prefix("data:") {
                            let data_str = rest.trim();
                            if !data_str.is_empty() && data_str != "[DONE]" {
                                let _ = app_clone.emit(
                                    "agent_session_stream_event",
                                    json!({
                                        "session_id": sid,
                                        "stream_id": stid,
                                        "event": "data",
                                        "raw": data_str,
                                    }),
                                );
                            }
                        }
                    }
                }
                Ok(None) => {
                    let trailing = buffer.trim();
                    if let Some(rest) = trailing.strip_prefix("data:") {
                        let data_str = rest.trim();
                        if !data_str.is_empty() && data_str != "[DONE]" {
                            let _ = app_clone.emit(
                                "agent_session_stream_event",
                                json!({
                                    "session_id": sid,
                                    "stream_id": stid,
                                    "event": "data",
                                    "raw": data_str,
                                }),
                            );
                        }
                    }
                    let _ = app_clone.emit(
                        "agent_session_stream_event",
                        json!({ "session_id": sid, "stream_id": stid, "event": "done" }),
                    );
                    break;
                }
                Err(e) => {
                    let _ = app_clone.emit(
                        "agent_session_stream_event",
                        json!({
                            "session_id": sid,
                            "stream_id": stid,
                            "event": "error",
                            "error": e.to_string(),
                        }),
                    );
                    break;
                }
            }
        }

        if let Ok(mut map) = active_agent_session_streams().lock() {
            map.remove(&stid);
        }
    });

    if let Ok(mut map) = active_agent_session_streams().lock() {
        map.insert(stream_id, handle);
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn agent_stop_session_stream(stream_id: Option<String>) -> Result<bool, String> {
    if let Ok(mut map) = active_agent_session_streams().lock() {
        if let Some(id) = stream_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(h) = map.remove(id) {
                h.abort();
            }
        } else {
            for (_id, h) in map.drain() {
                h.abort();
            }
        }
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_cloud_user_settings(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/me/settings", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/me/settings: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} reading cloud settings", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_cloud_user_settings(
    patch: Value,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/me/settings", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.patch(&url).json(&patch))
    })
    .await
    .map_err(|e| format!("Failed to update /v1/me/settings: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} saving cloud settings", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentsRoomBoardSaveResult {
    pub ok: bool,
    pub conflict: bool,
    pub status: u16,
    pub version: Option<u64>,
    pub boards: Option<Value>,
    pub names: Option<Value>,
    pub error: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_agents_room(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents", gw);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading agents room", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_agents_boards(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents/boards", gw);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/boards: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading agents boards", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_agents_boards(
    version: u64,
    doc: Value,
    gateway_url: Option<String>,
) -> Result<AgentsRoomBoardSaveResult, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents/boards", gw);
    let body = json!({ "version": version, "doc": doc });

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .put(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to save /v1/agents/boards: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if status == 200 {
        return Ok(AgentsRoomBoardSaveResult {
            ok: true,
            conflict: false,
            status,
            version: payload.get("version").and_then(|v| v.as_u64()),
            boards: payload.get("boards").cloned(),
            names: payload.get("names").cloned(),
            error: None,
        });
    }

    if status == 409 {
        let detail = payload.get("detail").unwrap_or(&payload);
        return Ok(AgentsRoomBoardSaveResult {
            ok: false,
            conflict: true,
            status,
            version: detail.get("version").and_then(|v| v.as_u64()),
            boards: detail.get("boards").cloned(),
            names: detail.get("names").cloned(),
            error: Some("Board version conflict: updated on another surface".to_string()),
        });
    }

    let err_msg = payload
        .get("detail")
        .and_then(|v| v.as_str())
        .or_else(|| payload.get("error").and_then(|v| v.as_str()))
        .map(String::from)
        .unwrap_or_else(|| format!("Gateway HTTP {} saving agents boards", status));

    Ok(AgentsRoomBoardSaveResult {
        ok: false,
        conflict: false,
        status,
        version: None,
        boards: None,
        names: None,
        error: Some(err_msg),
    })
}

pub(crate) use crate::gateway::{b64_decode, b64_encode};

#[tauri::command(rename_all = "snake_case")]
pub async fn activate_conversation(
    conversation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/conversations/{}/activate", gw, conversation_id);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to activate conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} activating conversation", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rename_conversation(
    conversation_id: String,
    title: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/conversations/{}", gw, conversation_id);
    let body = json!({ "title": title });
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.patch(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to rename conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} renaming conversation", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

pub fn build_update_conversation_payload(
    title: Option<String>,
    pinned: Option<bool>,
    archived: Option<bool>,
    project_id: Option<Value>,
    clear_project: Option<bool>,
) -> Value {
    let mut payload = serde_json::Map::new();
    if let Some(t) = title {
        payload.insert("title".to_string(), Value::String(t));
    }
    if let Some(p) = pinned {
        payload.insert("pinned".to_string(), Value::Bool(p));
    }
    if let Some(a) = archived {
        payload.insert("archived".to_string(), Value::Bool(a));
    }
    if clear_project == Some(true) {
        // "" = no project: the gateway's own value (it refused null with 400, spec 2026-12-12 section 4)
        payload.insert("project_id".to_string(), Value::String(String::new()));
    } else if let Some(pid) = project_id {
        if pid.is_null() {
            payload.insert("project_id".to_string(), Value::String(String::new()));
        } else {
            payload.insert("project_id".to_string(), pid);
        }
    }
    Value::Object(payload)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_conversation(
    conversation_id: String,
    title: Option<String>,
    pinned: Option<bool>,
    archived: Option<bool>,
    project_id: Option<Value>,
    clear_project: Option<bool>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    validate_safe_id(&conversation_id, "conversation_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/conversations/{}", gw, conversation_id);
    let body = build_update_conversation_payload(title, pinned, archived, project_id, clear_project);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.patch(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update conversation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} updating conversation", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

// ─── Cloud Chat Projects (/v1/chat/projects) ────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ChatProject {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub owner_label: Option<String>,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub my_role: Option<String>,
    #[serde(default)]
    pub my_right: Option<String>,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub via: Option<String>,
    #[serde(default)]
    pub share_id: Option<String>,
    #[serde(default)]
    pub access: Option<Value>,
    #[serde(default)]
    pub shared: bool,
    #[serde(default)]
    pub member_count: u64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectsListResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub version: u64,
    pub projects: Vec<ChatProject>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectMutationResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub project: Option<ChatProject>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatProjectDeleteResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub deleted_id: Option<String>,
    pub unassigned_conversations: u64,
    pub error: Option<String>,
}

/// The door is not rolled out on this gateway: 405 / 501, or a 404 that is the framework's own "Not Found" for a
/// missing route. A 404 the gateway answers itself (e.g. `{"detail": {"code": "user_not_found", ...}}`) is a real
/// answer and is shown, never mistaken for "not rolled out" (spec 2026-12-12 section 4).
pub fn is_projects_endpoint_unsupported(status: u16, payload: &Value) -> bool {
    match status {
        405 | 501 => true,
        404 => matches!(payload.get("detail"), None | Some(Value::Null))
            || payload.get("detail").and_then(|d| d.as_str()) == Some("Not Found"),
        _ => false,
    }
}

pub fn parse_chat_project(v: &Value) -> Option<ChatProject> {
    let id = first_non_empty_str(v, &["id", "project_id"])?;
    let name = first_non_empty_str(v, &["name", "title"])?;
    let description = v
        .get("description")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let icon = v
        .get("icon")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let color = v
        .get("color")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let archived = v.get("archived").and_then(|x| x.as_bool()).unwrap_or(false);
    let access = v.get("access").filter(|x| x.is_object()).cloned();
    let owner_id = first_non_empty_str(v, &["owner_id", "granted_by"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["owner_id"]))
    });
    let owner_label = first_non_empty_str(v, &["owner_label", "owner_email", "granted_by_label"])
        .or_else(|| {
            access
                .as_ref()
                .and_then(|a| first_non_empty_str(a, &["owner_label"]))
        });
    let my_role = first_non_empty_str(v, &["my_role", "role", "right"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["role", "right"]))
    });
    let my_right = first_non_empty_str(v, &["my_right", "right"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["right"]))
    });
    let direction = first_non_empty_str(v, &["direction"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["kind"]))
            .and_then(|k| match k.as_str() {
                "shared_in" => Some("incoming".to_string()),
                "shared_out" => Some("outgoing".to_string()),
                _ => None,
            })
    });
    let via = first_non_empty_str(v, &["via"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["via"]))
    });
    let share_id = first_non_empty_str(v, &["share_id"]).or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["share_id"]))
    });
    let role = my_role
        .clone()
        .unwrap_or_else(|| "owner".to_string());
    let shared = v.get("shared").and_then(|x| x.as_bool()).unwrap_or_else(|| {
        access
            .as_ref()
            .and_then(|a| first_non_empty_str(a, &["kind"]))
            .map(|k| k == "shared_in" || k == "shared_out")
            .unwrap_or(false)
    });
    let member_count = v
        .get("member_count")
        .and_then(|x| x.as_u64())
        .unwrap_or(1)
        .max(1);
    let created_at = first_non_empty_str(v, &["created_at", "createdAt"]).unwrap_or_default();
    let updated_at = first_non_empty_str(v, &["updated_at", "updatedAt"])
        .unwrap_or_else(|| created_at.clone());

    Some(ChatProject {
        id,
        name,
        description,
        icon,
        color,
        archived,
        owner_id,
        owner_label,
        role,
        my_role,
        my_right,
        direction,
        via,
        share_id,
        access,
        shared,
        member_count,
        created_at,
        updated_at,
    })
}

fn extract_chat_project_error_detail(payload: &Value, fallback: String) -> String {
    payload
        .get("detail")
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.get("message").and_then(|m| m.as_str()).map(String::from))
        })
        .or_else(|| payload.get("error").and_then(|v| v.as_str()).map(String::from))
        .or_else(|| payload.get("message").and_then(|v| v.as_str()).map(String::from))
        .unwrap_or(fallback)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_chat_projects(
    include_archived: Option<bool>,
    gateway_url: Option<String>,
) -> Result<ChatProjectsListResult, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = if include_archived == Some(true) {
        format!("{}/v1/chat/projects?include_archived=true", gw)
    } else {
        format!("{}/v1/chat/projects?include_archived=false", gw)
    };

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch chat projects: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ChatProjectsListResult {
            ok: false,
            status,
            unsupported: true,
            version: 0,
            projects: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud chat projects endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ChatProjectsListResult {
            ok: false,
            status,
            unsupported: false,
            version: 0,
            projects: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} listing chat projects", status),
            )),
        });
    }

    let version = payload.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
    let raw_list = payload
        .get("projects")
        .and_then(|v| v.as_array())
        .or_else(|| payload.as_array());
    let projects = raw_list
        .map(|arr| arr.iter().filter_map(parse_chat_project).collect())
        .unwrap_or_default();

    Ok(ChatProjectsListResult {
        ok: true,
        status,
        unsupported: false,
        version,
        projects,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_chat_project(
    name: String,
    description: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    gateway_url: Option<String>,
) -> Result<ChatProjectMutationResult, String> {
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() || trimmed.chars().count() > 120 {
        return Err("Project name must be 1..120 characters".to_string());
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/chat/projects", gw);

    let mut body_map = serde_json::Map::new();
    body_map.insert("name".to_string(), Value::String(trimmed));
    if let Some(d) = description.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("description".to_string(), Value::String(d));
    }
    if let Some(i) = icon.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("icon".to_string(), Value::String(i));
    }
    if let Some(c) = color.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("color".to_string(), Value::String(c));
    }
    let body = Value::Object(body_map);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to create chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ChatProjectMutationResult {
            ok: false,
            status,
            unsupported: true,
            project: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud chat projects endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ChatProjectMutationResult {
            ok: false,
            status,
            unsupported: false,
            project: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} creating chat project", status),
            )),
        });
    }

    let proj_val = payload.get("project").unwrap_or(&payload);
    let project = parse_chat_project(proj_val);
    Ok(ChatProjectMutationResult {
        ok: project.is_some(),
        status,
        unsupported: false,
        project,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_chat_project(
    project_id: String,
    name: Option<String>,
    description: Option<Value>,
    icon: Option<Value>,
    color: Option<Value>,
    archived: Option<bool>,
    gateway_url: Option<String>,
) -> Result<ChatProjectMutationResult, String> {
    validate_safe_id(&project_id, "project_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/chat/projects/{}", gw, project_id);

    let mut body_map = serde_json::Map::new();
    if let Some(n) = name {
        let trimmed = n.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 120 {
            return Err("Project name must be 1..120 characters".to_string());
        }
        body_map.insert("name".to_string(), Value::String(trimmed));
    }
    if let Some(d) = description {
        body_map.insert("description".to_string(), d);
    }
    if let Some(i) = icon {
        body_map.insert("icon".to_string(), i);
    }
    if let Some(c) = color {
        body_map.insert("color".to_string(), c);
    }
    if let Some(a) = archived {
        body_map.insert("archived".to_string(), Value::Bool(a));
    }
    let body = Value::Object(body_map);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.patch(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ChatProjectMutationResult {
            ok: false,
            status,
            unsupported: true,
            project: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud chat projects endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ChatProjectMutationResult {
            ok: false,
            status,
            unsupported: false,
            project: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} updating chat project", status),
            )),
        });
    }

    let proj_val = payload.get("project").unwrap_or(&payload);
    let project = parse_chat_project(proj_val);
    Ok(ChatProjectMutationResult {
        ok: project.is_some(),
        status,
        unsupported: false,
        project,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_chat_project(
    project_id: String,
    gateway_url: Option<String>,
) -> Result<ChatProjectDeleteResult, String> {
    validate_safe_id(&project_id, "project_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/chat/projects/{}", gw, project_id);

    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
        .await
        .map_err(|e| format!("Failed to delete chat project: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ChatProjectDeleteResult {
            ok: false,
            status,
            unsupported: true,
            deleted_id: None,
            unassigned_conversations: 0,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud chat projects endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ChatProjectDeleteResult {
            ok: false,
            status,
            unsupported: false,
            deleted_id: None,
            unassigned_conversations: 0,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} deleting chat project", status),
            )),
        });
    }

    Ok(ChatProjectDeleteResult {
        ok: payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
        status,
        unsupported: false,
        deleted_id: first_non_empty_str(&payload, &["deleted_id"]).or(Some(project_id)),
        unassigned_conversations: payload
            .get("unassigned_conversations")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        error: None,
    })
}

// ─── Centralized Global Granular Share & Coworking (/v1/shares, /v1/agencies, /v1/roles) ───

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CloudShareRecord {
    pub id: String,
    pub resource_type: String, // "conversation" | "project" | "agent" | "account"
    pub resource_id: String,
    #[serde(default)]
    pub resource_label: Option<String>,
    pub grantee_kind: String, // "user" | "agent"
    pub grantee_id: String,
    #[serde(default)]
    pub grantee_label: Option<String>,
    pub right: String, // "view" | "work" | "decide" | "manage"
    #[serde(default)]
    pub constraints: Option<Value>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub granted_by: Option<String>,
    #[serde(default)]
    pub granted_by_label: Option<String>,
    #[serde(default)]
    pub responsible_user: Option<String>,
    #[serde(default)]
    pub direction: Option<String>, // "outgoing" | "incoming"
    #[serde(default)]
    pub status: Option<String>, // "active" | "pending" | "revoked" | "expired"
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SharesListResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub version: u64,
    pub shares: Vec<CloudShareRecord>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ShareMutationResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub share: Option<CloudShareRecord>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ShareDeleteResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub revoked_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgencySummary {
    pub agency_id: String,
    pub display_name: String,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgenciesListResult {
    pub ok: bool,
    pub status: u16,
    pub agencies: Vec<AgencySummary>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PlatformRoleSummary {
    pub id: String,
    pub name: String,
    pub display_name: String,
    #[serde(default)]
    pub default_scopes: Vec<String>,
    #[serde(default)]
    pub is_system: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RolesListResult {
    pub ok: bool,
    pub status: u16,
    pub roles: Vec<PlatformRoleSummary>,
    pub error: Option<String>,
}

pub fn normalize_share_right(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "work" | "works" | "editor" | "edit" | "write" => "work".to_string(),
        "decide" | "decides" | "approver" | "approve" => "decide".to_string(),
        "manage" | "manages" | "admin" | "owner" => "manage".to_string(),
        _ => "view".to_string(),
    }
}

pub fn normalize_share_resource_type(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "project" | "projects" | "chat_project" => "project".to_string(),
        "agent" | "agents" | "session" | "agent_session" => "agent".to_string(),
        "account" | "workspace" | "agency" => "account".to_string(),
        _ => "conversation".to_string(),
    }
}

pub fn parse_cloud_share(v: &Value) -> Option<CloudShareRecord> {
    let id = first_non_empty_str(v, &["id", "share_id"])?;
    let resource_type = first_non_empty_str(v, &["resource_type", "scope", "target_type"])
        .map(|s| normalize_share_resource_type(&s))
        .unwrap_or_else(|| "conversation".to_string());
    let resource_id = first_non_empty_str(v, &["resource_id", "target_id"])?;
    let resource_label = first_non_empty_str(v, &["resource_label", "resource_name", "title"]);
    let grantee_kind = first_non_empty_str(v, &["grantee_kind", "grantee_type", "recipient_kind", "kind"])
        .map(|k| if k.eq_ignore_ascii_case("agent") { "agent".to_string() } else { "user".to_string() })
        .unwrap_or_else(|| "user".to_string());
    let grantee_id = first_non_empty_str(
        v,
        &["grantee_id", "invite_email", "recipient_id", "email", "user_id"],
    )?;
    let grantee_label = first_non_empty_str(
        v,
        &[
            "grantee_label",
            "recipient_label",
            "invite_email",
            "display_name",
            "name",
            "email",
        ],
    )
    .or_else(|| Some(grantee_id.clone()));
    let right = first_non_empty_str(v, &["right", "role", "access"])
        .map(|r| normalize_share_right(&r))
        .unwrap_or_else(|| "view".to_string());
    let constraints = v.get("constraints").cloned().filter(|c| !c.is_null());
    let expires_at = first_non_empty_str(v, &["expires_at", "expiration_date"]);
    let granted_by = first_non_empty_str(v, &["granted_by", "owner_id", "issuer_id"]);
    let granted_by_label = first_non_empty_str(v, &["granted_by_label", "owner_label", "issuer_label"]);
    let responsible_user = first_non_empty_str(v, &["responsible_user", "responsible_id"]);
    let direction = first_non_empty_str(v, &["direction"]);
    let status = first_non_empty_str(v, &["status"]).or_else(|| Some("active".to_string()));
    let created_at = first_non_empty_str(v, &["created_at", "createdAt"]);
    let updated_at = first_non_empty_str(v, &["updated_at", "updatedAt"]).or_else(|| created_at.clone());

    Some(CloudShareRecord {
        id,
        resource_type,
        resource_id,
        resource_label,
        grantee_kind,
        grantee_id,
        grantee_label,
        right,
        constraints,
        expires_at,
        granted_by,
        granted_by_label,
        responsible_user,
        direction,
        status,
        created_at,
        updated_at,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_shares(
    resource_type: Option<String>,
    resource_id: Option<String>,
    direction: Option<String>,
    gateway_url: Option<String>,
) -> Result<SharesListResult, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let mut params: Vec<(String, String)> = Vec::new();
    if let Some(rt) = resource_type.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.push(("resource_type".to_string(), normalize_share_resource_type(&rt)));
    }
    if let Some(rid) = resource_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.push(("resource_id".to_string(), rid));
    }
    if let Some(dir) = direction.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.push(("direction".to_string(), dir));
    }
    let url = format!("{}/v1/shares", gw);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .get(&url)
            .query(&params)
            .header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch shares: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(SharesListResult {
            ok: false,
            status,
            unsupported: true,
            version: 0,
            shares: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud shares endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(SharesListResult {
            ok: false,
            status,
            unsupported: false,
            version: 0,
            shares: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} listing shares", status),
            )),
        });
    }

    let version = payload.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
    let raw_list = payload
        .get("shares")
        .and_then(|v| v.as_array())
        .or_else(|| payload.get("items").and_then(|v| v.as_array()))
        .or_else(|| payload.as_array());
    let shares = raw_list
        .map(|arr| arr.iter().filter_map(parse_cloud_share).collect())
        .unwrap_or_default();

    Ok(SharesListResult {
        ok: true,
        status,
        unsupported: false,
        version,
        shares,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_share(
    resource_type: String,
    resource_id: String,
    resource_label: Option<String>,
    grantee_kind: String,
    grantee_id: String,
    grantee_label: Option<String>,
    right: String,
    constraints: Option<Value>,
    expires_at: Option<String>,
    owner_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<ShareMutationResult, String> {
    let rid = resource_id.trim().to_string();
    let gid = grantee_id.trim().to_string();
    if rid.is_empty() {
        return Err("resource_id is required".to_string());
    }
    if gid.is_empty() {
        return Err("grantee_id is required".to_string());
    }

    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/shares", gw);

    let mut body_map = serde_json::Map::new();
    body_map.insert(
        "resource_type".to_string(),
        Value::String(normalize_share_resource_type(&resource_type)),
    );
    body_map.insert("resource_id".to_string(), Value::String(rid));
    if let Some(rl) = resource_label.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("resource_label".to_string(), Value::String(rl));
    }
    let gk = if grantee_kind.trim().eq_ignore_ascii_case("agent") {
        "agent".to_string()
    } else {
        "user".to_string()
    };
    body_map.insert("grantee_kind".to_string(), Value::String(gk));
    body_map.insert("grantee_id".to_string(), Value::String(gid));
    if let Some(gl) = grantee_label.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("grantee_label".to_string(), Value::String(gl));
    }
    body_map.insert("right".to_string(), Value::String(normalize_share_right(&right)));
    if let Some(c) = constraints.filter(|v| !v.is_null()) {
        body_map.insert("constraints".to_string(), c);
    }
    if let Some(exp) = expires_at.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("expires_at".to_string(), Value::String(exp));
    }
    if let Some(oid) = owner_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("owner_id".to_string(), Value::String(oid));
    }
    let body = Value::Object(body_map);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to create share: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ShareMutationResult {
            ok: false,
            status,
            unsupported: true,
            share: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud shares endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ShareMutationResult {
            ok: false,
            status,
            unsupported: false,
            share: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} creating share", status),
            )),
        });
    }

    let share = payload
        .get("share")
        .and_then(parse_cloud_share)
        .or_else(|| parse_cloud_share(&payload));

    Ok(ShareMutationResult {
        ok: true,
        status,
        unsupported: false,
        share,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_share(
    share_id: String,
    right: Option<String>,
    constraints: Option<Value>,
    expires_at: Option<String>,
    gateway_url: Option<String>,
) -> Result<ShareMutationResult, String> {
    validate_safe_id(&share_id, "share_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/shares/{}", gw, share_id);

    let mut body_map = serde_json::Map::new();
    if let Some(r) = right.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("right".to_string(), Value::String(normalize_share_right(&r)));
    }
    if let Some(c) = constraints {
        body_map.insert("constraints".to_string(), c);
    }
    if let Some(exp) = expires_at {
        let trimmed = exp.trim().to_string();
        if trimmed.is_empty() {
            body_map.insert("expires_at".to_string(), Value::Null);
        } else {
            body_map.insert("expires_at".to_string(), Value::String(trimmed));
        }
    }
    let body = Value::Object(body_map);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.patch(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update share: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ShareMutationResult {
            ok: false,
            status,
            unsupported: true,
            share: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud shares endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ShareMutationResult {
            ok: false,
            status,
            unsupported: false,
            share: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} updating share", status),
            )),
        });
    }

    let share = payload
        .get("share")
        .and_then(parse_cloud_share)
        .or_else(|| parse_cloud_share(&payload));

    Ok(ShareMutationResult {
        ok: true,
        status,
        unsupported: false,
        share,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_share(
    share_id: String,
    gateway_url: Option<String>,
) -> Result<ShareDeleteResult, String> {
    validate_safe_id(&share_id, "share_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/shares/{}", gw, share_id);

    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
        .await
        .map_err(|e| format!("Failed to revoke share: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_projects_endpoint_unsupported(status, &payload) {
        return Ok(ShareDeleteResult {
            ok: false,
            status,
            unsupported: true,
            revoked_id: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Cloud shares endpoint unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(ShareDeleteResult {
            ok: false,
            status,
            unsupported: false,
            revoked_id: None,
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} revoking share", status),
            )),
        });
    }

    Ok(ShareDeleteResult {
        ok: payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
        status,
        unsupported: false,
        revoked_id: first_non_empty_str(&payload, &["revoked_id", "deleted_id"]).or(Some(share_id)),
        error: None,
    })
}

fn forbidden_admin_routes() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static ROUTES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    ROUTES.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

pub(crate) fn is_admin_route_latched(route: &str) -> bool {
    forbidden_admin_routes()
        .lock()
        .map(|s| s.contains(route))
        .unwrap_or(false)
}

pub(crate) fn latch_admin_route_forbidden(route: &str) {
    if let Ok(mut s) = forbidden_admin_routes().lock() {
        s.insert(route.to_string());
    }
}

pub(crate) fn reset_admin_route_latches() {
    if let Ok(mut s) = forbidden_admin_routes().lock() {
        s.clear();
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_agencies(gateway_url: Option<String>) -> Result<AgenciesListResult, String> {
    if is_admin_route_latched("agencies") {
        return Ok(AgenciesListResult {
            ok: true,
            status: 200,
            agencies: Vec::new(),
            error: None,
        });
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agencies", gw);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch agencies: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!([]));
    if status == 403 {
        latch_admin_route_forbidden("agencies");
        return Ok(AgenciesListResult {
            ok: true,
            status: 403,
            agencies: Vec::new(),
            error: None,
        });
    }
    if !(200..300).contains(&status) {
        return Ok(AgenciesListResult {
            ok: false,
            status,
            agencies: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} listing agencies", status),
            )),
        });
    }

    let raw_list = payload
        .as_array()
        .or_else(|| payload.get("agencies").and_then(|v| v.as_array()));
    let agencies = raw_list
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let agency_id = first_non_empty_str(item, &["agency_id", "id"])?;
                    let display_name = first_non_empty_str(item, &["display_name", "name"])
                        .unwrap_or_else(|| agency_id.clone());
                    Some(AgencySummary {
                        agency_id,
                        display_name,
                        domain: first_non_empty_str(item, &["domain"]),
                        created_at: first_non_empty_str(item, &["created_at"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(AgenciesListResult {
        ok: true,
        status,
        agencies,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_roles(gateway_url: Option<String>) -> Result<RolesListResult, String> {
    if is_admin_route_latched("roles") {
        return Ok(RolesListResult {
            ok: true,
            status: 200,
            roles: Vec::new(),
            error: None,
        });
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/roles", gw);

    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch roles: {}", e))?;

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!([]));
    if status == 403 {
        latch_admin_route_forbidden("roles");
        return Ok(RolesListResult {
            ok: true,
            status: 403,
            roles: Vec::new(),
            error: None,
        });
    }
    if !(200..300).contains(&status) {
        return Ok(RolesListResult {
            ok: false,
            status,
            roles: Vec::new(),
            error: Some(extract_chat_project_error_detail(
                &payload,
                format!("Gateway HTTP {} listing roles", status),
            )),
        });
    }

    let raw_list = payload
        .as_array()
        .or_else(|| payload.get("roles").and_then(|v| v.as_array()));
    let roles = raw_list
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = first_non_empty_str(item, &["id"])?;
                    let name = first_non_empty_str(item, &["name"])?;
                    let display_name = first_non_empty_str(item, &["display_name", "name"])
                        .unwrap_or_else(|| name.clone());
                    let default_scopes = item
                        .get("default_scopes")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|s| s.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();
                    let is_system = item.get("is_system").and_then(|v| v.as_bool()).unwrap_or(false);
                    Some(PlatformRoleSummary {
                        id,
                        name,
                        display_name,
                        default_scopes,
                        is_system,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(RolesListResult {
        ok: true,
        status,
        roles,
        error: None,
    })
}

pub fn build_delete_conversation_url(
    gateway_url: &str,
    conversation_id: &str,
    force: Option<bool>,
) -> String {
    let base = gateway_url.trim_end_matches('/');
    if force == Some(true) {
        format!("{}/v1/conversations/{}?force=true", base, conversation_id)
    } else {
        format!("{}/v1/conversations/{}", base, conversation_id)
    }
}

pub fn format_delete_conversation_error(status: u16, body: &str) -> String {
    if let Ok(payload) = serde_json::from_str::<Value>(body) {
        if let Some(detail) = payload.get("detail") {
            if let Some(obj) = detail.as_object() {
                let err_code = obj
                    .get("error")
                    .and_then(|v| v.as_str())
                    .or_else(|| obj.get("code").and_then(|v| v.as_str()));
                let msg = obj.get("message").and_then(|v| v.as_str());
                let active_count = obj.get("active_sessions").and_then(|v| v.as_u64());
                if let Some(code) = err_code {
                    return match (msg, active_count) {
                        (Some(m), Some(n)) => format!(
                            "Gateway HTTP {} ({}): {} (active_sessions={})",
                            status, code, m, n
                        ),
                        (Some(m), None) => format!("Gateway HTTP {} ({}): {}", status, code, m),
                        (None, Some(n)) => format!(
                            "Gateway HTTP {} ({}): active_sessions={}",
                            status, code, n
                        ),
                        (None, None) => format!("Gateway HTTP {} ({})", status, code),
                    };
                }
            }
            if let Some(s) = detail.as_str().filter(|s| !s.trim().is_empty()) {
                return format!("Gateway HTTP {} deleting conversation: {}", status, s);
            }
        }
        if let Some(err) = payload
            .get("error")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return format!("Gateway HTTP {} deleting conversation: {}", status, err);
        }
    }
    format!("Gateway HTTP {} deleting conversation", status)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_conversation(
    conversation_id: String,
    force: Option<bool>,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = build_delete_conversation_url(&gw, &conversation_id, force);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
        .await
        .map_err(|e| format!("Failed to delete conversation: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let retry_after_ms = if status == 429 {
            resp.headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.trim().parse::<f64>().ok())
                .filter(|secs| secs.is_finite() && *secs > 0.0)
                .map(|secs| ((secs * 1000.0).round() as u64).min(120_000))
        } else {
            None
        };
        let body = resp.text().await.unwrap_or_default();
        let mut formatted = format_delete_conversation_error(status, &body);
        if let Some(ms) = retry_after_ms {
            formatted.push_str(&format!(" (retry_after_ms={})", ms));
        }
        return Err(formatted);
    }
    Ok(true)
}

/// Permanently delete the current non-owner user account (§7.3):
/// `DELETE /v1/users/me` with `{ confirm_phrase, password?, email_code? }`.
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_my_account(
    confirm_phrase: String,
    password: Option<String>,
    email_code: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let phrase = confirm_phrase.trim().to_string();
    if phrase.is_empty() {
        return Err("Confirmation phrase (your email) is required.".to_string());
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/users/me", gw);
    let mut body_map = serde_json::Map::new();
    body_map.insert("confirm_phrase".to_string(), Value::String(phrase));
    if let Some(pwd) = password.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("password".to_string(), Value::String(pwd));
    }
    if let Some(code) = email_code.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        body_map.insert("email_code".to_string(), Value::String(code));
    }
    let body = Value::Object(body_map);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .delete(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to delete account: {}", e))?;
    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let parsed: Value = serde_json::from_str(&body_text).unwrap_or(Value::Null);
        let msg = extract_chat_project_error_detail(
            &parsed,
            format!("Gateway HTTP {} deleting account", status.as_u16()),
        );
        return Err(msg);
    }
    Ok(serde_json::from_str::<Value>(&body_text).unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_list_voices(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/voice/voices", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load voices: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading voices", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_get_reply_pref(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/voice/reply-pref", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load voice reply preference: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading voice preference", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_set_reply_pref(
    reply_mode: String,
    _voice: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/voice/reply-pref", gw);
    // Gateway PUT /v1/voice/reply-pref (_ReplyPrefReq) accepts ONLY `{ mode }` with on | off | always | when_spoken.
    let lower = reply_mode.trim().to_ascii_lowercase();
    let trimmed_mode = match lower.as_str() {
        "off" | "on" | "always" | "when_spoken" => lower,
        _ => "off".to_string(),
    };
    let body = json!({ "mode": trimmed_mode });
    let mut resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.put(&url).json(&body))
    })
    .await
    .map_err(|e| format!("Failed to update voice preference: {}", e))?;
    if resp.status().as_u16() == 422 || resp.status().as_u16() == 400 {
        let fallback_mode = if trimmed_mode.eq_ignore_ascii_case("off") {
            "off"
        } else {
            "on"
        };
        if fallback_mode != trimmed_mode {
            let fallback_body = json!({ "mode": fallback_mode });
            resp = crate::gateway::send_authed_raw(&gw, || {
                Ok(client.put(&url).json(&fallback_body))
            })
            .await
            .map_err(|e| format!("Failed to update voice preference: {}", e))?;
        }
    }
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} updating voice preference", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_transcribe_audio(
    audio_base64: String,
    mime_type: Option<String>,
    filename: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let bytes = b64_decode(&audio_base64)?;
    if bytes.len() < 1024 {
        return Err("Recorded audio is too short to transcribe".to_string());
    }
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("Audio exceeds 25 MiB gateway limit".to_string());
    }
    // Strip codec params (e.g. "audio/mp4;codecs=mp4a.40.2" -> "audio/mp4") so gateway's strict Content-Type allowlist accepts it
    let raw_ct = mime_type.unwrap_or_else(|| "audio/wav".to_string());
    let base_ct = raw_ct.split(';').next().unwrap_or("audio/wav").trim().to_ascii_lowercase();
    let (ct, default_fname) = match base_ct.as_str() {
        "audio/wav" | "audio/x-wav" | "audio/wave" => ("audio/wav", "recording.wav"),
        "audio/mp4" | "audio/x-m4a" => ("audio/mp4", "recording.m4a"),
        "audio/m4a" | "audio/aac" => ("audio/m4a", "recording.m4a"),
        "audio/mpeg" | "audio/mp3" => ("audio/mpeg", "recording.mp3"),
        "audio/ogg" => ("audio/ogg", "recording.ogg"),
        "audio/webm" => ("audio/webm", "recording.webm"),
        _ => ("audio/wav", "recording.wav"),
    };
    let fname = filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains('"') && !s.contains('\r') && !s.contains('\n'))
        .unwrap_or(default_fname)
        .to_string();
    let boundary = format!("----WebbeeBoundary{}", uuid::Uuid::new_v4().simple());
    let mut body: Vec<u8> = Vec::with_capacity(bytes.len() + 256);
    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"audio\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            fname, ct
        )
        .as_bytes(),
    );
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());

    let client = crate::gateway::proxy_http_client()?;
    let url = format!("{}/v1/voice/stt", gw);
    let content_type = format!("multipart/form-data; boundary={}", boundary);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .post(&url)
            .header("Content-Type", &content_type)
            .header("Accept", "application/json")
            .body(body.clone()))
    })
    .await
    .map_err(|e| format!("Voice transcription request failed: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} on /v1/voice/stt: {}", status, err_txt));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

static SPEAK_LIVE_404_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
const SPEAK_LIVE_404_TTL: Duration = Duration::from_secs(60);

fn is_speak_live_temporarily_disabled() -> bool {
    let lock = SPEAK_LIVE_404_UNTIL.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        if let Some(until) = *guard {
            if Instant::now() < until {
                return true;
            }
            *guard = None;
        }
    }
    false
}

fn mark_speak_live_temporarily_disabled() {
    let lock = SPEAK_LIVE_404_UNTIL.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(Instant::now() + SPEAK_LIVE_404_TTL);
    }
}

pub fn resolve_voice_speak_urls(gw: &str, mode: Option<&str>) -> (String, Option<String>) {
    let base = gw.trim_end_matches('/');
    if mode.map(str::trim) == Some("live") {
        (
            format!("{}/v1/voice/speak/live", base),
            Some(format!("{}/v1/voice/speak", base)),
        )
    } else {
        (format!("{}/v1/voice/speak", base), None)
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn voice_speak(
    text: Option<String>,
    message_id: Option<String>,
    voice: Option<String>,
    mode: Option<String>,
    stream: Option<bool>,
    turn_id: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_voice_http_client()?;
    let normalized_mode = mode
        .as_deref()
        .map(str::trim)
        .filter(|m| matches!(*m, "live" | "standard"));
    let (raw_primary_url, raw_fallback_url) = resolve_voice_speak_urls(&gw, normalized_mode);
    let (primary_url, fallback_url) = if raw_fallback_url.is_some() && is_speak_live_temporarily_disabled() {
        (raw_fallback_url.unwrap(), None)
    } else {
        (raw_primary_url, raw_fallback_url)
    };
    let mut body = serde_json::Map::new();
    if let Some(mid) = message_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("message_id".to_string(), Value::String(mid.to_string()));
    }
    if let Some(t) = text.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let clamped: String = if normalized_mode == Some("live") {
            t.chars().take(1000).collect()
        } else {
            t.to_string()
        };
        body.insert("text".to_string(), Value::String(clamped));
    }
    if !body.contains_key("text") && !body.contains_key("message_id") {
        return Err("Nothing to speak: text or message_id is required".to_string());
    }
    if let Some(v) = voice.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let safe_voice: String = v.chars().take(40).collect();
        body.insert("voice".to_string(), Value::String(safe_voice));
    }
    if let Some(m) = normalized_mode {
        body.insert("mode".to_string(), Value::String(m.to_string()));
    }
    if let Some(st) = stream {
        body.insert("stream".to_string(), Value::Bool(st));
    }
    if let Some(tid) = turn_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let safe_tid: String = tid.chars().take(128).collect();
        body.insert("turn_id".to_string(), Value::String(safe_tid));
    }
    let payload_val = Value::Object(body);

    let mut active_url = primary_url;
    let mut resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&active_url).json(&payload_val))
    })
    .await
    .map_err(|e| format!("Voice speak request failed: {}", e))?;
    // Silent fallback for older gateway before Stage 1 /v1/voice/speak/live rollout
    if matches!(resp.status().as_u16(), 404 | 405) {
        if let Some(fb_url) = fallback_url {
            mark_speak_live_temporarily_disabled();
            active_url = fb_url;
            resp = crate::gateway::send_authed_raw(&gw, || {
                Ok(client.post(&active_url).json(&payload_val))
            })
            .await
            .map_err(|e| format!("Voice speak fallback request failed: {}", e))?;
        }
    }
    if !resp.status().is_success() {
        let status = resp.status();
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} on {}: {}", status, active_url, err_txt));
    }
    let ct = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let audio_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(json!({
        "audio_base64": b64_encode(&audio_bytes),
        "content_type": ct,
        "bytes": audio_bytes.len()
    }))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_automations(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/automations", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch automations: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading automations", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pause_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/automations/{}/pause", gw, automation_id);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url)))
        .await
        .map_err(|e| format!("Failed to pause automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} pausing automation", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn resume_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/automations/{}/resume", gw, automation_id);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url)))
        .await
        .map_err(|e| format!("Failed to resume automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} resuming automation", resp.status()));
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_automation(
    automation_id: String,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/automations/{}", gw, automation_id);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
        .await
        .map_err(|e| format!("Failed to delete automation: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} deleting automation", resp.status()));
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_installed_extensions(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/me/extensions", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch installed apps: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading installed apps", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn toggle_extension_enabled(
    app_id: String,
    enabled: bool,
    gateway_url: Option<String>,
) -> Result<bool, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let resp = if enabled {
        let url = format!("{}/v1/me/extensions/disable/{}", gw, app_id);
        crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
            .await
            .map_err(|e| format!("Failed to enable extension: {}", e))?
    } else {
        let url = format!("{}/v1/me/extensions/disable", gw);
        let body = json!({ "app_id": app_id });
        crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url).json(&body)))
            .await
            .map_err(|e| format!("Failed to disable extension: {}", e))?
    };
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} toggling app state", resp.status()));
    }
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_marketplace_apps(
    search: Option<String>,
    category: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
    sort: Option<String>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let p = page.unwrap_or(1).max(1);
    let pp = per_page.unwrap_or(50).clamp(1, 500);
    let sort_val = sort
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "installs" | "actions" | "rating" | "newest" | "name"))
        .unwrap_or("installs");
    let mut query: Vec<(&str, String)> = vec![
        ("sort", sort_val.to_string()),
        ("page", p.to_string()),
        ("per_page", pp.to_string()),
    ];
    if let Some(cat) = category.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        query.push(("category", cat.to_string()));
    }
    if let Some(q) = search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("search", q.to_string()));
    }
    let url = format!("{}/v1/marketplace/apps", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .get(&url)
            .query(&query)
            .header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to load marketplace: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} loading marketplace", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn install_marketplace_app(
    app_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/marketplace/apps/{}/install", gw, app_id);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url)))
        .await
        .map_err(|e| format!("Failed to install app: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} installing {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} installing {}", status, app_id),
        });
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn uninstall_marketplace_app(
    app_id: String,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/marketplace/apps/{}/install", gw, app_id);
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.delete(&url)))
        .await
        .map_err(|e| format!("Failed to uninstall app: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} uninstalling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} uninstalling {}", status, app_id),
        });
    }
    Ok(resp.json::<Value>().await.unwrap_or_else(|_| json!({ "ok": true })))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_action(
    app_id: String,
    function: String,
    params: Option<Value>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/extensions/{}/call", gw, app_id);
    let body = json!({
        "user_id": user_id,
        "function": function,
        "params": params.unwrap_or_else(|| json!({})),
    });
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url).json(&body)))
        .await
        .map_err(|e| format!("Failed to call extension {}: {}", app_id, e))?;
    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} calling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} calling {}", status, app_id),
        });
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_batch(
    app_id: String,
    calls: Vec<Value>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/extensions/{}/batch", gw, app_id);
    let body = json!({
        "user_id": user_id,
        "calls": calls,
    });
    let resp = crate::gateway::send_authed_raw(&gw, || Ok(client.post(&url).json(&body)))
        .await
        .map_err(|e| format!("Failed to batch call extension {}: {}", app_id, e))?;
    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!("Gateway HTTP {} batch calling {}: {}", status, app_id, msg),
            None => format!("Gateway HTTP {} batch calling {}", status, app_id),
        });
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

/// Streams multi-slot extension panel responses via Gateway `POST /v1/extensions/{app_id}/batch/stream`
/// (`application/x-ndjson`), emitting each decoded JSON frame immediately on `ext_batch_stream_frame`
/// so fast slots (e.g. sidebar) render before slower slots finish.
#[tauri::command(rename_all = "snake_case")]
pub async fn call_extension_batch_stream(
    app: tauri::AppHandle,
    stream_id: String,
    app_id: String,
    calls: Vec<Value>,
    gateway_url: Option<String>,
) -> Result<Value, String> {
    let clean_app_id = app_id.trim();
    if clean_app_id.is_empty()
        || clean_app_id.contains('/')
        || clean_app_id.contains('\\')
        || clean_app_id.contains("..")
    {
        return Err("Invalid app_id".to_string());
    }
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let user_id = resolve_user_id_for_gateway(&gw).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/extensions/{}/batch/stream", gw, clean_app_id);
    let body = json!({
        "user_id": user_id,
        "calls": calls,
    });
    let mut resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .post(&url)
            .header("Accept", "application/x-ndjson, application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to stream batch extension {}: {}", clean_app_id, e))?;

    let status = resp.status();
    if !status.is_success() {
        let raw_text = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<Value>(&raw_text)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .or_else(|| v.get("error"))
                    .map(|x| {
                        x.as_str()
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| x.to_string())
                    })
            })
            .filter(|s| !s.trim().is_empty());
        return Err(match detail {
            Some(msg) => format!(
                "Gateway HTTP {} streaming batch {}: {}",
                status, clean_app_id, msg
            ),
            None => format!("Gateway HTTP {} streaming batch {}", status, clean_app_id),
        });
    }

    let mut buffer = String::new();
    let mut frames_emitted: usize = 0;

    let emit_line = |line: &str, count: &mut usize| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
            if parsed.is_object() {
                *count += 1;
                let _ = app.emit(
                    "ext_batch_stream_frame",
                    json!({
                        "stream_id": stream_id,
                        "frame": parsed,
                    }),
                );
            }
        }
    };

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Stream read error for {}: {}", clean_app_id, e))?
    {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim_end_matches('\r').to_string();
            buffer.drain(..=pos);
            emit_line(&line, &mut frames_emitted);
        }
    }
    if !buffer.trim().is_empty() {
        emit_line(&buffer, &mut frames_emitted);
    }

    Ok(json!({
        "ok": true,
        "frames": frames_emitted,
    }))
}

async fn resolve_user_id_for_gateway(gw: &str) -> Result<String, String> {
    if let Some(uid) = crate::gateway::cached_user_id().await {
        return Ok(uid);
    }
    let client = build_http_client()?;
    let url = format!("{}/v1/auth/me", gw);
    let resp = crate::gateway::send_authed_raw(gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to resolve user_id via /v1/auth/me: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Gateway HTTP {} resolving user_id", resp.status()));
    }
    let me: Value = resp.json().await.map_err(|e| e.to_string())?;
    me.get("user_id")
        .or_else(|| me.get("imperal_id"))
        .or_else(|| me.get("id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .ok_or_else(|| "Gateway /v1/auth/me did not return user_id".to_string())
}


// ---------------------------------------------------------------------------
// Orchestra Rooms (team-work-spec-v2 §12.13.1 — human footer button only)
//
// Security invariant: open / join / leave / order mutations are ONLY invoked
// by direct human clicks in the desktop footer UI. They are NEVER exposed as
// tools to the embedded agent in agent.rs.
// ---------------------------------------------------------------------------

pub const ORCHESTRA_ROOM_OPS: &[&str] = &["open", "join", "leave", "order"];
pub const ORCHESTRA_ROOM_ROLES: &[&str] = &["master", "leads", "checks", "helps"];

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraRoomActRequest {
    pub op: String,
    pub room: String,
    pub version: u64,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub board: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub order: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraRoomsHttpResult {
    pub status: u16,
    pub ok: bool,
    pub version: u64,
    pub rooms: Vec<Value>,
    pub conflict: bool,
    pub error: Option<String>,
    pub detail: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OrchestraSessionRoomsHttpResult {
    pub status: u16,
    pub ok: bool,
    pub version: u64,
    #[serde(rename = "in")]
    pub in_rooms: Vec<Value>,
    pub error: Option<String>,
    pub detail: Option<Value>,
}

fn extract_gateway_error_detail(status: u16, body: &Value) -> (String, Option<Value>) {
    let detail_val = body.get("detail").cloned();
    if let Some(d) = body.get("detail") {
        if let Some(s) = d.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            return (s.to_string(), detail_val);
        }
        if let Some(obj) = d.as_object() {
            if let Some(m) = obj
                .get("message")
                .or_else(|| obj.get("error"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return (m.to_string(), detail_val);
            }
        }
    }
    if let Some(err) = body
        .get("error")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return (err.to_string(), detail_val);
    }
    let fallback = match status {
        502 => "kernel did not respond (502)".to_string(),
        403 => "a role is given with the user's own sign-in only (403)".to_string(),
        _ => format!("HTTP {}", status),
    };
    (fallback, detail_val)
}

pub fn build_orchestra_room_act_payload(req: &OrchestraRoomActRequest) -> Result<Value, String> {
    let op = req.op.trim();
    if !ORCHESTRA_ROOM_OPS.contains(&op) {
        return Err(format!("Unsupported orchestra room op: {}", op));
    }
    let room = req.room.trim();
    validate_safe_id(room, "room")?;

    let mut body = json!({
        "op": op,
        "room": room,
        "version": req.version,
    });
    if let Some(obj) = body.as_object_mut() {
        if let Some(ref name) = req.name {
            obj.insert("name".to_string(), Value::String(name.clone()));
        }
        if let Some(ref goal) = req.goal {
            obj.insert("goal".to_string(), Value::String(goal.clone()));
        }
        if let Some(ref board) = req.board {
            obj.insert("board".to_string(), Value::String(board.clone()));
        }
        if let Some(ref session) = req.session {
            let sid = session.trim();
            if !sid.is_empty() {
                validate_safe_id(sid, "session")?;
                obj.insert("session".to_string(), Value::String(sid.to_string()));
            }
        }
        if let Some(ref role) = req.role {
            let r = role.trim();
            if !ORCHESTRA_ROOM_ROLES.contains(&r) {
                return Err(format!("Unsupported orchestra role: {}", r));
            }
            obj.insert("role".to_string(), Value::String(r.to_string()));
        }
        if let Some(ref order) = req.order {
            obj.insert(
                "order".to_string(),
                Value::Array(order.iter().cloned().map(Value::String).collect()),
            );
        }
    }
    Ok(body)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_orchestra_rooms(
    gateway_url: Option<String>,
) -> Result<OrchestraRoomsHttpResult, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents/rooms", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/rooms: {}", e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let rooms = val
            .get("rooms")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            rooms,
            conflict: false,
            error: None,
            detail: None,
        });
    }
    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        rooms: Vec::new(),
        conflict: false,
        error: Some(msg),
        detail,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_orchestra_session_rooms(
    session_id: String,
    gateway_url: Option<String>,
) -> Result<OrchestraSessionRoomsHttpResult, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Ok(OrchestraSessionRoomsHttpResult {
            status: 200,
            ok: true,
            version: 0,
            in_rooms: Vec::new(),
            error: None,
            detail: None,
        });
    }
    validate_safe_id(sid, "session_id")?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents/rooms/of/{}", gw, sid);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to fetch /v1/agents/rooms/of/{}: {}", sid, e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let in_rooms = val
            .get("in")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraSessionRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            in_rooms,
            error: None,
            detail: None,
        });
    }
    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraSessionRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        in_rooms: Vec::new(),
        error: Some(msg),
        detail,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn act_orchestra_room(
    request: OrchestraRoomActRequest,
    gateway_url: Option<String>,
) -> Result<OrchestraRoomsHttpResult, String> {
    let body = build_orchestra_room_act_payload(&request)?;
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/agents/rooms/act", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client
            .post(&url)
            .header("Accept", "application/json")
            .json(&body))
    })
    .await
    .map_err(|e| format!("Failed to call /v1/agents/rooms/act: {}", e))?;

    let status = resp.status().as_u16();
    let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        let version = val.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        let rooms = val
            .get("rooms")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
            version,
            rooms,
            conflict: false,
            error: None,
            detail: None,
        });
    }

    if status == 409 {
        let detail_obj = val.get("detail").unwrap_or(&val);
        let version = detail_obj
            .get("version")
            .or_else(|| val.get("version"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let rooms = detail_obj
            .get("rooms")
            .or_else(|| val.get("rooms"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let (msg, detail) = extract_gateway_error_detail(status, &val);
        return Ok(OrchestraRoomsHttpResult {
            status,
            ok: false,
            version,
            rooms,
            conflict: true,
            error: Some(msg),
            detail,
        });
    }

    let (msg, detail) = extract_gateway_error_detail(status, &val);
    Ok(OrchestraRoomsHttpResult {
        status,
        ok: false,
        version: 0,
        rooms: Vec::new(),
        conflict: false,
        error: Some(msg),
        detail,
    })
}


#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_status(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/connectors/telegram/status", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.get(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to check Telegram status: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} checking Telegram status: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_link(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/connectors/telegram/link", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to create Telegram link: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} creating Telegram link: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn telegram_connector_unlink(gateway_url: Option<String>) -> Result<Value, String> {
    let gw = crate::gateway::resolve_gateway_url(gateway_url.as_deref()).await;
    let client = build_http_client()?;
    let url = format!("{}/v1/connectors/telegram/unlink", gw);
    let resp = crate::gateway::send_authed_raw(&gw, || {
        Ok(client.post(&url).header("Accept", "application/json"))
    })
    .await
    .map_err(|e| format!("Failed to unlink Telegram: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gateway HTTP {} unlinking Telegram: {}", status, body));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_group_conversations_into_rooms() {
        let convs = vec![
            ConversationSummary {
                id: "c1".into(),
                title: "Webbee Desktop".into(),
                room_id: Some("r_eng".into()),
                room_name: Some("Engineering".into()),
                surface: Some("panel".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(12),
                unread: Some(false),
                preview: None,
                pinned: None,
                project_id: None,
                share_summary: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                via: None,
                share_id: None,
                access: None,
                created_by: None,
                author_id: None,
                author_label: None,
                is_running: None,
                active_run: None,
            },
            ConversationSummary {
                id: "c2".into(),
                title: "CLI Session".into(),
                room_id: None,
                room_name: None,
                surface: Some("terminal".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(4),
                unread: Some(true),
                preview: None,
                pinned: None,
                project_id: None,
                share_summary: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                via: None,
                share_id: None,
                access: None,
                created_by: None,
                author_id: None,
                author_label: None,
                is_running: None,
                active_run: None,
            },
            ConversationSummary {
                id: "c3".into(),
                title: "Desktop Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("desktop".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(2),
                unread: Some(false),
                preview: None,
                pinned: None,
                project_id: None,
                share_summary: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                via: None,
                share_id: None,
                access: None,
                created_by: None,
                author_id: None,
                author_label: None,
                is_running: None,
                active_run: None,
            },
            ConversationSummary {
                id: "c4".into(),
                title: "iPhone Chat".into(),
                room_id: None,
                room_name: None,
                surface: Some("ios-phone".into()),
                kind: Some("chat".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(3),
                unread: Some(false),
                preview: None,
                pinned: None,
                project_id: None,
                share_summary: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                via: None,
                share_id: None,
                access: None,
                created_by: None,
                author_id: None,
                author_label: None,
                is_running: None,
                active_run: None,
            },
            ConversationSummary {
                id: "c5".into(),
                title: "Nightly Cron".into(),
                room_id: None,
                room_name: None,
                surface: Some("background".into()),
                kind: Some("automation".into()),
                updated_at: None,
                created_at: None,
                message_count: Some(1),
                unread: Some(false),
                preview: None,
                pinned: None,
                project_id: None,
                share_summary: None,
                owner_id: None,
                owner_label: None,
                my_role: None,
                my_right: None,
                via: None,
                share_id: None,
                access: None,
                created_by: None,
                author_id: None,
                author_label: None,
                is_running: None,
                active_run: None,
            },
        ];
        let rooms = group_conversations_into_rooms(convs);
        assert_eq!(rooms.len(), 5);
        assert!(rooms.iter().any(|r| r.name == "Engineering" && r.kind == "room" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Terminal" && r.kind == "terminal" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Desktop" && r.kind == "desktop" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Mobile" && r.kind == "mobile" && r.conversation_count == 1));
        assert!(rooms.iter().any(|r| r.name == "Automations" && r.kind == "automation" && r.conversation_count == 1));

        // Verify parse_conversation falls back from JSON null `surface` to `primary_surface`
        let parsed = parse_conversation(&json!({
            "id": "conv_ios",
            "title": "Mobile Thread",
            "surface": null,
            "primary_surface": "ios-phone",
            "kind": "chat"
        }))
        .expect("should parse conversation with null surface");
        assert_eq!(parsed.surface.as_deref(), Some("ios-phone"));
        assert_eq!(parsed.kind.as_deref(), Some("chat"));
    }

    #[test]
    fn test_resolve_voice_speak_urls_routes_live_with_fallback() {
        let (primary, fb) = resolve_voice_speak_urls("https://auth.imperal.io/", Some("live"));
        assert_eq!(primary, "https://auth.imperal.io/v1/voice/speak/live");
        assert_eq!(fb.as_deref(), Some("https://auth.imperal.io/v1/voice/speak"));

        let (std_url, std_fb) = resolve_voice_speak_urls("https://auth.imperal.io", Some("standard"));
        assert_eq!(std_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(std_fb, None);

        let (def_url, def_fb) = resolve_voice_speak_urls("https://auth.imperal.io", None);
        assert_eq!(def_url, "https://auth.imperal.io/v1/voice/speak");
        assert_eq!(def_fb, None);
    }

    #[test]
    fn test_validate_safe_id_and_chat_payload() {
        assert!(validate_safe_id("conv_abc-123", "conversation_id").is_ok());
        assert!(validate_safe_id("", "conversation_id").is_err());
        assert!(validate_safe_id("../etc/passwd", "conversation_id").is_err());
        assert!(validate_safe_id("abc?x=1", "conversation_id").is_err());

        let create_payload = build_desktop_create_conversation_payload("Desktop Room", None);
        let create_obj = create_payload
            .as_object()
            .expect("create conversation payload must be JSON object");
        let mut create_keys: Vec<&str> = create_obj.keys().map(|k| k.as_str()).collect();
        create_keys.sort();
        assert_eq!(create_keys, vec!["primary_surface", "title"]);
        assert_eq!(
            create_obj.get("primary_surface").and_then(|v| v.as_str()),
            Some("desktop")
        );
        assert_eq!(
            create_obj.get("title").and_then(|v| v.as_str()),
            Some("Desktop Room")
        );

        let payload = build_desktop_chat_send_payload(
            "Привет",
            Some("conv_42"),
            None,
            None,
            None,
            Some("cmid_test_1"),
        );
        assert_eq!(payload.get("surface").and_then(|v| v.as_str()), Some("desktop"));
        assert_eq!(
            payload.get("conversation_id").and_then(|v| v.as_str()),
            Some("conv_42")
        );
        assert_eq!(payload.get("text").and_then(|v| v.as_str()), Some("Привет"));
        assert_eq!(
            payload.get("client_msg_id").and_then(|v| v.as_str()),
            Some("cmid_test_1")
        );
        assert!(payload.get("owner_id").is_none());

        let shared_payload = build_desktop_chat_send_payload(
            "Привет в расшаренный чат",
            Some("conv_shared_1"),
            None,
            None,
            Some("imp_u_owner_42"),
            None,
        );
        assert_eq!(
            shared_payload.get("owner_id").and_then(|v| v.as_str()),
            Some("imp_u_owner_42")
        );
        assert!(shared_payload.get("client_msg_id").is_none());

        let channel_b_url = build_conversation_events_url(
            "https://api.imperal.io",
            "conv_shared_1",
            Some("imp_u_owner_42"),
            Some("17000001-0"),
        );
        assert_eq!(
            channel_b_url,
            "https://api.imperal.io/v1/conversations/conv_shared_1/events?after=17000001-0&owner_id=imp_u_owner_42"
        );
        let channel_b_plain = build_conversation_events_url(
            "https://api.imperal.io/",
            "conv_own_1",
            None,
            None,
        );
        assert_eq!(
            channel_b_plain,
            "https://api.imperal.io/v1/conversations/conv_own_1/events"
        );

        assert!(is_valid_sse_after("0-0"));
        assert!(is_valid_sse_after("1764556000123-0"));
        assert!(!is_valid_sse_after(""));
        assert!(!is_valid_sse_after("abc-0"));
        assert!(!is_valid_sse_after("0-0-1"));
    }

    /// Live integration check against production gateway for the three desktop contracts:
    /// (1) POST /v1/conversations with strictly {title, primary_surface: "desktop"} does not shift active panel conversation_id;
    /// (2) POST /v1/chat/send with surface="desktop" & conversation_id + GET /v1/chat/turn/{id}/stream?after=0-0 (timings, event sequence, verbatim done data.content, self-closing EOF);
    /// (3) Extra field on POST /v1/conversations -> 422; nonexistent conversation_id on POST /v1/chat/send -> 404;
    /// Cleanup: deletes the test conversation afterwards.
    /// Run via: cargo test --manifest-path src-tauri/Cargo.toml live_desktop_chat_smoke_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_desktop_chat_smoke_check() {
        let extract_cid = |val: &Value| -> Option<String> {
            val.get("conversation_id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    val.get("messages")
                        .and_then(|m| m.as_array())
                        .and_then(|a| a.last())
                        .and_then(|m| m.get("conversation_id"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                })
        };

        // (1) Before creating desktop conversation: read active panel conversation_id
        let before = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages before failed");
        let before_cid = extract_cid(&before);
        println!("CHECK_1_BEFORE_ACTIVE_CID={:?}", before_cid);

        let (create_status, conv) = create_conversation_with_status(
            "Desktop Surface Live Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations failed");
        println!("CHECK_1_CREATE_STATUS={} CONV_ID={}", create_status, conv.id);

        let after_create = chat_get_messages(Some(1), None)
            .await
            .expect("GET /v1/chat/messages after create failed");
        let after_create_cid = extract_cid(&after_create);
        println!(
            "CHECK_1_AFTER_CREATE_ACTIVE_CID={:?} UNCHANGED={}",
            after_create_cid,
            before_cid == after_create_cid
        );

        // (2) Send turn into the created desktop conversation and stream via /stream
        let t0 = std::time::Instant::now();
        let send_res = chat_send_message(
            "где я сейчас с тобой разговариваю?".to_string(),
            Some(conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send failed");
        println!(
            "CHECK_2_SEND_STATUS={} OK={} SURFACE={:?} MSG_ID={:?} ASSISTANT_MSG_ID={:?} WF_ID={:?} ERR={:?}",
            send_res.status,
            send_res.ok,
            send_res.surface,
            send_res.message_id,
            send_res.assistant_message_id,
            send_res.workflow_id,
            send_res.error
        );

        let gw = crate::gateway::resolve_gateway_url(None).await;

        let sse_report = if let Some(assistant_id) = send_res.assistant_message_id.clone() {
            tokio::time::timeout(
                Duration::from_secs(120),
                consume_chat_turn_sse(&gw, &assistant_id, Some("0-0"), |_| {}),
            )
            .await
            .expect("SSE stream timed out before self-closing")
            .expect("SSE stream failed")
        } else {
            let _ = delete_conversation(conv.id.clone(), None, None).await;
            panic!("send failed or missing assistant_message_id: {:?}", send_res.error);
        };

        let total_s = t0.elapsed().as_secs_f64();
        let event_types: Vec<String> = sse_report.frames.iter().map(|f| f.event.clone()).collect();
        let done_content: Option<String> = sse_report
            .frames
            .iter()
            .find(|f| f.event == "done")
            .and_then(|f| f.data.get("content"))
            .and_then(|v| v.as_str())
            .map(String::from);

        let mut keys_by_type: std::collections::BTreeMap<String, Vec<String>> =
            std::collections::BTreeMap::new();
        for f in &sse_report.frames {
            if let Some(obj) = f.data.as_object() {
                let mut keys: Vec<String> = obj.keys().cloned().collect();
                keys.sort();
                keys_by_type.entry(f.event.clone()).or_insert(keys);
            }
        }
        println!(
            "CHECK_2_SSE_STATUS={} CLOSED_BY_EOF={} REOPENED={} LAST_ID={} FIRST_STATUS_MS={:?} FIRST_TOKEN_MS={:?} TOTAL_S={:.2}",
            sse_report.status,
            sse_report.closed_by_eof,
            sse_report.reopened_count,
            sse_report.last_id,
            sse_report.first_status_ms,
            sse_report.first_token_ms,
            total_s
        );
        println!("CHECK_2_SSE_EVENT_SEQUENCE={:?}", event_types);
        println!("CHECK_2_SSE_DATA_KEYS_BY_TYPE={:?}", keys_by_type);
        println!(
            "CHECK_2_DONE_DATA_CONTENT_BEGIN\n{}\nCHECK_2_DONE_DATA_CONTENT_END",
            done_content.as_deref().unwrap_or("<missing>")
        );

        let after_send = chat_get_messages(Some(5), None)
            .await
            .expect("GET /v1/chat/messages after send failed");
        let after_send_cid = extract_cid(&after_send);
        let leaked = after_send
            .to_string()
            .contains("где я сейчас с тобой разговариваю?");
        println!(
            "CHECK_2_AFTER_SEND_ACTIVE_CID={:?} UNCHANGED={} LEAKED_IN_PANEL={}",
            after_send_cid,
            before_cid == after_send_cid,
            leaked
        );

        // (2b) Send a second turn in a fresh desktop conversation and poll /live with string cursor
        let live_conv = create_conversation(
            "Desktop Gateway /live Cursor Check".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/conversations for /live check failed");
        let live_send_res = chat_send_message(
            "Проверь коротко: где я сейчас с тобой разговариваю и какие ещё поверхности у нас общие?".to_string(),
            Some(live_conv.id.clone()),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("POST /v1/chat/send for /live check failed");
        let live_asst_id = match live_send_res.assistant_message_id.clone() {
            Some(id) => id,
            None => {
                let _ = delete_conversation(live_conv.id.clone(), None, None).await;
                let _ = delete_conversation(conv.id.clone(), None, None).await;
                panic!(
                    "/live check send failed or missing assistant_message_id: {:?}",
                    live_send_res.error
                );
            }
        };
        let mut live_cursor = "0-0".to_string();
        let mut live_done = false;
        let mut live_polls: u32 = 0;
        let mut live_cursors_seen: Vec<String> = Vec::new();
        let mut live_deltas: Vec<String> = Vec::new();
        let mut live_final_text = String::new();
        for i in 1..=120 {
            let poll = chat_poll_turn_live(
                live_asst_id.clone(),
                Some(live_cursor.clone()),
                None,
            )
            .await
            .expect("GET /v1/chat/turn/{id}/live failed");
            live_polls = i;
            let next_cursor = poll
                .get("cursor")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let delta = poll
                .get("delta")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let done = poll.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
            let cursor_changed = !next_cursor.is_empty()
                && is_valid_sse_after(&next_cursor)
                && live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str());
            if cursor_changed || done || !delta.is_empty() {
                println!("CHECK_2B_LIVE_POLL i={} {}", i, poll);
            }
            if !next_cursor.is_empty() && is_valid_sse_after(&next_cursor) {
                if live_cursors_seen.last().map(|s| s.as_str()) != Some(next_cursor.as_str()) {
                    live_cursors_seen.push(next_cursor.clone());
                }
                live_cursor = next_cursor;
            }
            if !delta.is_empty() {
                live_deltas.push(delta);
            }
            if let Some(txt) = poll
                .get("text")
                .or_else(|| poll.get("content"))
                .and_then(|v| v.as_str())
            {
                if !txt.is_empty() {
                    live_final_text = txt.to_string();
                }
            }
            if done {
                live_done = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if live_final_text.is_empty() {
            if let Ok(msgs) = get_conversation_messages(live_conv.id.clone(), None, Some(20), None, None, None).await {
                if let Some(asst_msg) = msgs
                    .iter()
                    .rev()
                    .find(|m| m.role == "assistant" && !m.content.trim().is_empty())
                {
                    live_final_text = asst_msg.content.clone();
                }
            }
        }
        let live_delete_res = delete_conversation(live_conv.id.clone(), None, None).await;
        println!(
            "CLEANUP_LIVE_CONV_ID={} RESULT={:?}",
            live_conv.id, live_delete_res
        );
        let live_accumulated = live_deltas.concat();
        let mut repeated_nonempty_deltas = 0usize;
        for pair in live_deltas.windows(2) {
            if pair[0] == pair[1] && pair[0].len() >= 4 {
                repeated_nonempty_deltas += 1;
            }
        }
        println!(
            "CHECK_2B_LIVE_ASST_ID={} POLLS={} DONE={} CURSORS_COUNT={} REPEATED_DELTAS={} LAST_CURSOR={}",
            live_asst_id,
            live_polls,
            live_done,
            live_cursors_seen.len(),
            repeated_nonempty_deltas,
            live_cursor
        );
        println!("CHECK_2B_LIVE_CURSORS={:?}", live_cursors_seen);
        println!(
            "CHECK_2B_LIVE_ACCUMULATED_BEGIN\n{}\nCHECK_2B_LIVE_ACCUMULATED_END",
            live_accumulated
        );
        println!(
            "CHECK_2B_LIVE_FINAL_TEXT_BEGIN\n{}\nCHECK_2B_LIVE_FINAL_TEXT_END",
            live_final_text
        );

        // (3a) Extra field on POST /v1/conversations -> 422
        let client = build_http_client().expect("build http client");
        let extra_url = format!("{}/v1/conversations", gw);
        let extra_body = json!({
            "title": "Desktop Extra Field Check",
            "primary_surface": "desktop",
            "surface": "desktop"
        });
        let extra_field_resp = crate::gateway::send_authed_raw(&gw, || {
            Ok(client.post(&extra_url).json(&extra_body))
        })
        .await
        .expect("POST /v1/conversations extra-field request error");
        let extra_field_status = extra_field_resp.status().as_u16();
        let extra_field_body = extra_field_resp.text().await.unwrap_or_default();
        println!(
            "CHECK_3A_EXTRA_FIELD_STATUS={} BODY={}",
            extra_field_status,
            extra_field_body.chars().take(240).collect::<String>()
        );

        // (3b) Nonexistent conversation_id on POST /v1/chat/send -> 404
        let missing_res = chat_send_message(
            "test missing conv".to_string(),
            Some("conv_does_not_exist_99999999".to_string()),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("404 test request error");
        println!(
            "CHECK_3B_MISSING_CONV_STATUS={} OK={} ERR={:?}",
            missing_res.status, missing_res.ok, missing_res.error
        );

        // Cleanup: always delete the temporary test conversation
        let delete_res = delete_conversation(conv.id.clone(), None, None).await;
        println!(
            "CLEANUP_DELETE_CONV_ID={} RESULT={:?}",
            conv.id, delete_res
        );

        assert_eq!(create_status, 200, "expected 200 from POST /v1/conversations");
        assert_eq!(
            before_cid, after_create_cid,
            "active panel conversation_id shifted after POST /v1/conversations!"
        );
        assert!(send_res.ok, "POST /v1/chat/send failed: {:?}", send_res.error);
        assert_eq!(
            before_cid, after_send_cid,
            "active panel conversation_id shifted after POST /v1/chat/send!"
        );
        assert!(!leaked, "desktop message leaked into active panel conversation!");
        assert_eq!(sse_report.status, 200, "expected HTTP 200 from /stream");
        assert!(
            sse_report.closed_by_eof,
            "SSE stream did not close itself after done"
        );
        assert!(
            done_content.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            "missing non-empty data.content in done event"
        );
        assert!(live_done, "/live polling did not reach done=true");
        assert!(
            !live_cursors_seen.is_empty(),
            "/live polling returned no valid <ms>-<seq> string cursors"
        );
        assert_eq!(
            repeated_nonempty_deltas, 0,
            "/live polling repeated identical multi-char delta instead of advancing cursor"
        );
        assert!(
            !live_accumulated.is_empty() || !live_final_text.is_empty(),
            "/live polling returned empty response content"
        );
        assert_eq!(
            extra_field_status, 422,
            "expected HTTP 422 for extra field on POST /v1/conversations"
        );
        assert_eq!(
            missing_res.status, 404,
            "expected HTTP 404 for nonexistent conversation_id on POST /v1/chat/send"
        );
        assert!(
            matches!(delete_res, Ok(true)),
            "failed to delete temporary test conversation"
        );
    }

    fn crc32_ieee(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn adler32(data: &[u8]) -> u32 {
        let mut s1: u32 = 1;
        let mut s2: u32 = 0;
        for &b in data {
            s1 = (s1 + b as u32) % 65521;
            s2 = (s2 + s1) % 65521;
        }
        (s2 << 16) | s1
    }

    fn png_chunk(chunk_type: &[u8; 4], payload: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(payload);
        let mut crc_input = Vec::with_capacity(4 + payload.len());
        crc_input.extend_from_slice(chunk_type);
        crc_input.extend_from_slice(payload);
        out.extend_from_slice(&crc32_ieee(&crc_input).to_be_bytes());
    }

    fn make_two_color_png(width: u32, height: u32) -> Vec<u8> {
        let mut raw = Vec::with_capacity((height as usize) * (1 + (width as usize) * 3));
        for y in 0..height {
            raw.push(0); // filter type 0 (None)
            let (r, g, b) = if y < height / 2 { (255u8, 0u8, 0u8) } else { (0u8, 0u8, 255u8) };
            for _ in 0..width {
                raw.push(r);
                raw.push(g);
                raw.push(b);
            }
        }
        // Zlib wrapper with uncompressed DEFLATE stored block (fits in <= 65535 bytes)
        assert!(raw.len() <= 65535);
        let mut zlib = Vec::with_capacity(raw.len() + 11);
        zlib.push(0x78);
        zlib.push(0x01);
        zlib.push(0x01); // BFINAL=1, BTYPE=00 (no compression)
        let len = raw.len() as u16;
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw);
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

        let mut png = Vec::new();
        png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.push(8); // bit depth
        ihdr.push(2); // color type 2 = Truecolor RGB
        ihdr.push(0);
        ihdr.push(0);
        ihdr.push(0);
        png_chunk(b"IHDR", &ihdr, &mut png);
        png_chunk(b"IDAT", &zlib, &mut png);
        png_chunk(b"IEND", &[], &mut png);
        png
    }

    #[test]
    fn test_cloud_chat_projects_payloads_and_clear_project() {
        let with_proj = build_desktop_create_conversation_payload(
            "Cloud Project Thread",
            Some("proj_0123456789abcdef"),
        );
        assert_eq!(with_proj["title"], json!("Cloud Project Thread"));
        assert_eq!(with_proj["project_id"], json!("proj_0123456789abcdef"));

        let without_proj = build_desktop_create_conversation_payload("Standalone Thread", None);
        assert_eq!(without_proj["title"], json!("Standalone Thread"));
        assert!(without_proj.get("project_id").is_none());

        let parsed: ChatProject = serde_json::from_value(json!({
            "id": "proj_abcdef0123456789",
            "name": "Imperal Cloud",
            "description": "Shared cloud workspace",
            "icon": "folder",
            "color": "#6366f1",
            "archived": false,
            "owner_id": "imp_u_test",
            "role": "owner",
            "shared": false,
            "member_count": 1,
            "created_at": "2026-12-11T09:00:00Z",
            "updated_at": "2026-12-11T09:05:00Z"
        }))
        .expect("ChatProject deserialization failed");
        assert_eq!(parsed.id, "proj_abcdef0123456789");
        assert_eq!(parsed.name, "Imperal Cloud");
        assert_eq!(parsed.role, "owner");
        assert_eq!(parsed.member_count, 1);
    }
}

#[cfg(test)]
mod door_missing_tests {
    use super::is_projects_endpoint_unsupported;
    use serde_json::json;

    #[test]
    fn only_a_missing_route_is_not_rolled_out() {
        assert!(is_projects_endpoint_unsupported(404, &json!({"detail": "Not Found"})));
        assert!(is_projects_endpoint_unsupported(404, &json!({})));
        assert!(is_projects_endpoint_unsupported(405, &json!({"detail": "Method Not Allowed"})));
        assert!(!is_projects_endpoint_unsupported(
            404,
            &json!({"detail": {"code": "user_not_found", "message": "No such user"}})
        ));
        assert!(!is_projects_endpoint_unsupported(404, &json!({"detail": "Project not found"})));
        assert!(!is_projects_endpoint_unsupported(422, &json!({})));
    }
}

#[cfg(test)]
mod zero_trust_revocation_tests {
    use super::is_zero_trust_revocation_event;

    #[test]
    fn recognizes_all_zero_trust_stream_revocation_events() {
        assert!(is_zero_trust_revocation_event("access_revoked"));
        assert!(is_zero_trust_revocation_event("session_revoked"));
        assert!(is_zero_trust_revocation_event("stream_revoked"));
        assert!(!is_zero_trust_revocation_event("user_message"));
        assert!(!is_zero_trust_revocation_event("heartbeat"));
    }
}

#[cfg(test)]
mod message_time_tests {
    use super::{epoch_ms_to_iso, message_time};
    use serde_json::json;

    #[test]
    fn epoch_and_text_times_become_iso() {
        assert_eq!(epoch_ms_to_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(epoch_ms_to_iso(1_797_123_456_789), "2026-12-13T00:57:36.789Z");
        assert_eq!(message_time(&json!({"ts": 1_797_123_456})).as_deref(), Some("2026-12-13T00:57:36.000Z"));
        assert_eq!(message_time(&json!({"created_at": "2026-12-12T10:00:00Z"})).as_deref(), Some("2026-12-12T10:00:00Z"));
        assert_eq!(message_time(&json!({})), None);
    }
}

#[cfg(test)]
mod channel_b_contract_tests {
    use super::{is_explicit_revocation_403_body, unwrap_channel_b_frame};
    use serde_json::json;

    #[test]
    fn unwraps_canonical_gateway_channel_b_envelope_and_mirrors_seq() {
        let raw = json!({
            "id": "1766726000123-0",
            "type": "user_message",
            "conversation_id": "conv_shared_proj_1",
            "owner_id": "imp_u_owner",
            "data": {
                "user_message_id": "msg_u_77",
                "text": "Hello shared project",
                "sender_id": "imp_u_ignat",
                "_seq": 14
            }
        });
        let (ev, id, payload) = unwrap_channel_b_frame("message", None, &raw);
        assert_eq!(ev, "user_message");
        assert_eq!(id.as_deref(), Some("1766726000123-0"));
        assert_eq!(payload["user_message_id"], json!("msg_u_77"));
        assert_eq!(payload["text"], json!("Hello shared project"));
        assert_eq!(payload["conversation_id"], json!("conv_shared_proj_1"));
        assert_eq!(payload["owner_id"], json!("imp_u_owner"));
        assert_eq!(payload["seq"], json!(14));
        assert_eq!(payload["_seq"], json!(14));
    }

    #[test]
    fn unwraps_token_and_reconnect_frames_preserving_sse_frame_id() {
        let token_raw = json!({
            "type": "token",
            "data": { "delta": "stream chunk" }
        });
        let (ev, id, payload) = unwrap_channel_b_frame("", Some("1766726000200-0"), &token_raw);
        assert_eq!(ev, "token");
        assert_eq!(id.as_deref(), Some("1766726000200-0"));
        assert_eq!(payload["delta"], json!("stream chunk"));

        let reconnect_raw = json!({ "type": "token_expired", "data": {} });
        let (ev2, _, _) = unwrap_channel_b_frame("message", None, &reconnect_raw);
        assert_eq!(ev2, "token_expired");
    }

    #[test]
    fn explicit_revocation_403_distinguishes_revoked_from_transient_forbidden() {
        assert!(is_explicit_revocation_403_body(r#"{"error_code":"access_revoked"}"#));
        assert!(is_explicit_revocation_403_body(r#"{"detail":{"code":"share_revoked","message":"Revoked"}}"#));
        assert!(is_explicit_revocation_403_body(r#"{"detail":"access_revoked: share ended"}"#));
        assert!(!is_explicit_revocation_403_body(r#"{"detail":"Forbidden"}"#));
        assert!(!is_explicit_revocation_403_body(r#"{"error":"scope_mismatch"}"#));
        assert!(!is_explicit_revocation_403_body(""));
    }

    #[test]
    fn drops_poisoned_control_frame_ids_and_rejects_non_cursor_after_params() {
        use super::build_conversation_events_url;

        // Gateway _revoked_sse fallback previously emitted id="revoked" on routine token_expired / stream_reconnect.
        let tok_exp = json!({
            "id": "revoked",
            "type": "token_expired",
            "data": { "reason": "token_expired" }
        });
        let (ev1, id1, _) = unwrap_channel_b_frame("message", Some("revoked"), &tok_exp);
        assert_eq!(ev1, "token_expired");
        assert_eq!(id1, None);

        let reconnect = json!({
            "id": "1766726000999-0",
            "type": "stream_reconnect",
            "data": {}
        });
        let (ev2, id2, _) = unwrap_channel_b_frame("message", Some("1766726000999-0"), &reconnect);
        assert_eq!(ev2, "stream_reconnect");
        assert_eq!(id2, None);

        // Signed v2 cursor on real data frame is preserved.
        let v2_cursor = "v2.eyJkIjp7ImEiOiIxNzk4MzIyMDUxOTEyLTAifX0.vhFPOUgtvVvZ-VdUnLB9cg";
        let msg_raw = json!({
            "id": v2_cursor,
            "type": "user_message",
            "data": { "text": "hi" }
        });
        let (ev3, id3, _) = unwrap_channel_b_frame("message", Some(v2_cursor), &msg_raw);
        assert_eq!(ev3, "user_message");
        assert_eq!(id3.as_deref(), Some(v2_cursor));

        // Poisoned `after` values must never be appended to the Channel B URL.
        assert_eq!(
            build_conversation_events_url("https://auth.imperal.io", "conv_1", None, Some("revoked")),
            "https://auth.imperal.io/v1/conversations/conv_1/events"
        );
        assert_eq!(
            build_conversation_events_url(
                "https://auth.imperal.io",
                "conv_1",
                Some("imp_u_owner"),
                Some("app/github-connector-extension")
            ),
            "https://auth.imperal.io/v1/conversations/conv_1/events?owner_id=imp_u_owner"
        );
        assert_eq!(
            build_conversation_events_url("https://auth.imperal.io", "conv_1", None, Some(v2_cursor)),
            format!("https://auth.imperal.io/v1/conversations/conv_1/events?after={}", v2_cursor)
        );
    }

    #[test]
    fn delete_conversation_url_supports_force_and_formats_409_active_sessions_running() {
        use super::{build_delete_conversation_url, format_delete_conversation_error};

        assert_eq!(
            build_delete_conversation_url("https://auth.imperal.io/", "conv_42", None),
            "https://auth.imperal.io/v1/conversations/conv_42"
        );
        assert_eq!(
            build_delete_conversation_url("https://auth.imperal.io", "conv_42", Some(false)),
            "https://auth.imperal.io/v1/conversations/conv_42"
        );
        assert_eq!(
            build_delete_conversation_url("https://auth.imperal.io", "conv_42", Some(true)),
            "https://auth.imperal.io/v1/conversations/conv_42?force=true"
        );

        let body_409 = r#"{"detail":{"error":"active_sessions_running","message":"Active Temporal session is running","active_sessions":2,"session_ids":["s1","s2"]}}"#;
        assert_eq!(
            format_delete_conversation_error(409, body_409),
            "Gateway HTTP 409 (active_sessions_running): Active Temporal session is running (active_sessions=2)"
        );
        assert_eq!(
            format_delete_conversation_error(404, r#"{"detail":"Conversation not found"}"#),
            "Gateway HTTP 404 deleting conversation: Conversation not found"
        );
        assert_eq!(
            format_delete_conversation_error(500, "not-json"),
            "Gateway HTTP 500 deleting conversation"
        );
    }

    #[test]
    fn agent_session_thread_fallback_url_and_parser() {
        use super::{
            build_agent_session_thread_url, is_agent_session_id, parse_agent_thread_messages,
        };
        use serde_json::json;

        assert!(is_agent_session_id("marathon-imp_u_tE-J9c_NxX-r63405f9012a1-sgra8uo"));
        assert!(is_agent_session_id("coding-abc123"));
        assert!(is_agent_session_id("mcp-xyz789"));
        assert!(!is_agent_session_id("conv_123456"));
        assert!(!is_agent_session_id("draft-123"));

        assert_eq!(
            build_agent_session_thread_url(
                "https://auth.imperal.io/",
                "marathon-imp_u_owner-r1-s1",
                Some("imp_u_owner"),
                Some(4779)
            ),
            "https://auth.imperal.io/v1/agent/sessions/marathon-imp_u_owner-r1-s1/thread?after_seq=4779&owner_id=imp_u_owner"
        );
        assert_eq!(
            build_agent_session_thread_url(
                "https://auth.imperal.io",
                "marathon-imp_u_owner-r1-s1",
                None,
                Some(0)
            ),
            "https://auth.imperal.io/v1/agent/sessions/marathon-imp_u_owner-r1-s1/thread"
        );

        let raw = json!({
            "messages": [
                {
                    "seq": 4780,
                    "role": "assistant",
                    "content": "Shared marathon step complete",
                    "surface": "terminal",
                    "created_at": "2026-12-28T23:00:00Z",
                    "actor_id": "imp_u_owner"
                }
            ],
            "working_model": "claude-sonnet-4",
            "usage": { "steps": 12, "total_tokens": 5000 }
        });
        let parsed = parse_agent_thread_messages(&raw, "marathon-imp_u_owner-r1-s1");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].seq, Some(4780));
        assert_eq!(parsed[0].role, "assistant");
        assert_eq!(parsed[0].content, "Shared marathon step complete");
        assert_eq!(parsed[0].surface.as_deref(), Some("terminal"));
        assert_eq!(parsed[0].model.as_deref(), Some("claude-sonnet-4"));
        assert_eq!(
            parsed[0]
                .metadata
                .as_ref()
                .and_then(|m| m.get("session_usage"))
                .and_then(|u| u.get("steps"))
                .and_then(|v| v.as_i64()),
            Some(12)
        );
    }

    #[test]
    fn list_conversations_query_and_bucket_merge_preserve_unassigned_chats() {
        use super::{
            build_list_conversations_query, merge_conversation_buckets, ConversationSummary,
        };

        // Clamps limit strictly to gateway OpenAPI bounds 1..=200
        assert_eq!(
            build_list_conversations_query(500, None, false),
            vec![("limit", "200".to_string())]
        );
        assert_eq!(
            build_list_conversations_query(0, Some(""), true),
            vec![
                ("limit", "1".to_string()),
                ("include_archived", "true".to_string()),
                ("project_id", String::new()),
            ]
        );
        assert_eq!(
            build_list_conversations_query(120, Some("proj_abc_123"), false),
            vec![
                ("limit", "120".to_string()),
                ("project_id", "proj_abc_123".to_string()),
            ]
        );
        // Rejects unsafe project_id characters
        assert_eq!(
            build_list_conversations_query(50, Some("../bad/id"), false),
            vec![("limit", "50".to_string())]
        );

        let make_conv = |id: &str, project_id: Option<&str>, updated_at: &str| ConversationSummary {
            id: id.to_string(),
            title: id.to_string(),
            room_id: None,
            room_name: None,
            surface: Some("desktop".to_string()),
            kind: None,
            updated_at: Some(updated_at.to_string()),
            created_at: None,
            message_count: Some(1),
            unread: None,
            preview: None,
            pinned: None,
            project_id: project_id.map(String::from),
            owner_id: None,
            owner_label: None,
            my_role: None,
            my_right: None,
            via: None,
            share_id: None,
            access: None,
            share_summary: None,
            created_by: None,
            author_id: None,
            author_label: None,
            is_running: None,
            active_run: None,
        };

        let primary = vec![
            make_conv("conv_dup_1", Some("proj_spam"), "2026-12-29T12:00:00Z"),
            make_conv("conv_dup_2", Some("proj_spam"), "2026-12-29T11:00:00Z"),
        ];
        let unassigned = vec![
            make_conv("conv_regular_1", None, "2026-12-28T10:00:00Z"),
            make_conv("conv_dup_1", Some("proj_spam"), "2026-12-29T12:00:00Z"),
        ];
        let other_project = vec![make_conv("conv_proj_2", Some("proj_other"), "2026-12-29T11:30:00Z")];

        let merged = merge_conversation_buckets(vec![primary, unassigned, other_project]);
        let ids: Vec<&str> = merged.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["conv_dup_1", "conv_proj_2", "conv_dup_2", "conv_regular_1"]
        );
    }

    #[test]
    fn parse_conversation_messages_page_preserves_cursors_and_session_usage() {
        use super::parse_conversation_messages_page;
        let payload = serde_json::json!({
            "messages": [
                {
                    "id": "m_151",
                    "seq": 151,
                    "role": "user",
                    "content": "First in window",
                    "created_at": "2026-12-29T10:00:00Z"
                },
                {
                    "id": "m_250",
                    "seq": 250,
                    "role": "assistant",
                    "content": "Latest in window",
                    "created_at": "2026-12-29T10:05:00Z",
                    "metadata": { "kind": "answer" }
                }
            ],
            "has_more": true,
            "next_before_seq": 151,
            "last_seq": 250,
            "session_usage": {
                "steps": 9,
                "total_tokens": 12000
            }
        });

        let page = parse_conversation_messages_page(&payload);
        assert!(page.has_more);
        assert_eq!(page.next_before_seq, Some(151));
        assert_eq!(page.last_seq, Some(250));
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.messages[0].seq, Some(151));
        assert_eq!(page.messages[1].seq, Some(250));
        assert_eq!(
            page.messages[1]
                .metadata
                .as_ref()
                .and_then(|m| m.get("session_usage"))
                .and_then(|u| u.get("steps"))
                .and_then(|v| v.as_i64()),
            Some(9)
        );
        assert_eq!(
            page.messages[1]
                .metadata
                .as_ref()
                .and_then(|m| m.get("kind"))
                .and_then(|v| v.as_str()),
            Some("answer")
        );
    }
}

