// Webbee Desktop — Native System Tray (Tauri v2)
// Provides one-click BYOLLM status, master toggle, fallback policy toggle,
// quick jump to BYOLLM settings / Desktop Tools, and live sync with WebView UI.

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager,
};

pub const TRAY_ID: &str = "webbee-main-tray";

const MENU_STATUS: &str = "tray-byollm-status";
const MENU_MODEL: &str = "tray-byollm-model";
const MENU_PROVIDERS_INFO: &str = "tray-byollm-providers-info";
const MENU_TOGGLE_BYOLLM: &str = "tray-byollm-toggle";
const MENU_TOGGLE_FALLBACK: &str = "tray-byollm-fallback";
const MENU_TOGGLE_CHECKER: &str = "tray-byollm-checker-mode";
const MENU_TEST_ACTIVE: &str = "tray-byollm-test";
const MENU_SLOT_MAIN: &str = "tray-byollm-slot-main";
const MENU_SLOT_FAST: &str = "tray-byollm-slot-fast";
const MENU_SLOT_REASONING: &str = "tray-byollm-slot-reasoning";
const MENU_SLOT_CHECKER: &str = "tray-byollm-slot-checker";
const MENU_EFFORT_OPEN: &str = "tray-byollm-effort";
const MENU_OPEN_BYOLLM: &str = "tray-open-byollm";
const MENU_OPEN_SECURITY: &str = "tray-open-security";
const MENU_OPEN_SESSIONS: &str = "tray-open-sessions";
const MENU_AGENT_PREFIX: &str = "tray-agent:";
const MENU_AGENTS_HEADER_LOCAL: &str = "tray-agents-hdr-local";
const MENU_AGENTS_HEADER_CLOUD: &str = "tray-agents-hdr-cloud";
const MENU_AGENTS_HEADER_SHARED: &str = "tray-agents-hdr-shared";
const MENU_OPEN_MAIN: &str = "tray-open-main";
const MENU_OPEN_SETTINGS: &str = "tray-open-settings";
const MENU_OPEN_SERVERS: &str = "tray-open-servers";
const MENU_SERVERS_CHECK_ALL: &str = "tray-servers-check-all";
const MENU_SERVERS_ADD: &str = "tray-servers-add";
const MENU_SERVER_PREFIX: &str = "tray-server:";
const MENU_REMOTE_SETUP: &str = "tray-remote-setup";
const MENU_REMOTE_OFF: &str = "tray-remote-off";

/// The title of the "control from afar" submenu.
pub fn remote_menu_text(known: bool, on: bool, places: &[String]) -> String {
    if !known {
        return "Remote Control…".to_string();
    }
    if on && !places.is_empty() {
        format!("📡 Remote Control - {}", places.join(", "))
    } else {
        "Remote Control - off".to_string()
    }
}

/// One server as the tray shows it.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TrayServer {
    pub id: String,
    pub label: String,
    pub address: String,
    pub status: String,
}

/// One server's line: colour by status, name, where it is.
pub fn server_line(s: &TrayServer) -> String {
    let dot = match s.status.as_str() {
        "connected" => "🟢",
        "error" => "🔴",
        _ => "🟡",
    };
    let name: String = s.label.chars().take(40).collect();
    let addr: String = s.address.chars().take(48).collect();
    if name.is_empty() || name == addr {
        format!("{} {}", dot, addr)
    } else {
        format!("{} {} — {}", dot, name, addr)
    }
}

/// One live agent as the native OS system tray shows it (split cleanly into Local / Cloud & Other Devices / Shared Agents).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrayAgent {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub is_local: bool,
    #[serde(default)]
    pub is_shared: bool,
    #[serde(default)]
    pub owner_label: Option<String>,
    #[serde(default)]
    pub right: Option<String>,
    #[serde(default)]
    pub machine_label: Option<String>,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub task: Option<String>,
    #[serde(default)]
    pub room_name: Option<String>,
}

fn agent_category_tag(category: &str) -> &'static str {
    match category {
        "mcp" => "MCP",
        "terminal" => "CLI",
        "desktop" => "Desktop",
        "shared" => "Shared",
        "cloud" => "Cloud",
        _ => "",
    }
}

/// One agent's menu line in the OS system tray: status dot, category, name, machine/project/task context.
pub fn agent_line(a: &TrayAgent) -> String {
    let dot = match a.state.as_str() {
        "work" => "🟢",
        "wait" => "🟡",
        "fail" => "🔴",
        _ => "⚪",
    };
    let tag = agent_category_tag(a.category.as_str());
    let name = truncate_menu_text(&a.label, 28);
    let head = if tag.is_empty() {
        format!("{} {}", dot, name)
    } else {
        format!("{} [{}] {}", dot, tag, name)
    };
    let mut extras: Vec<String> = Vec::new();
    if a.is_shared {
        if let Some(owner) = a.owner_label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            extras.push(format!("by {}", truncate_menu_text(owner, 18)));
        }
        if let Some(r) = a.right.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            extras.push(truncate_menu_text(r, 12));
        }
    } else if !a.is_local {
        if let Some(m) = a.machine_label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            extras.push(format!("@{}", truncate_menu_text(m, 18)));
        }
    }
    if let Some(proj) = a.project.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        extras.push(truncate_menu_text(proj, 20));
    } else if let Some(room) = a.room_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        extras.push(truncate_menu_text(room, 20));
    } else if let Some(task) = a.task.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        extras.push(truncate_menu_text(task, 24));
    }
    if extras.is_empty() {
        head
    } else {
        truncate_menu_text(&format!("{} · {}", head, extras.join(" · ")), 78)
    }
}

/// Submenu headline for live agents in the OS tray: highlights waiting/working counts and 3-group split.
pub fn agents_menu_text(known: bool, agents: &[TrayAgent]) -> String {
    if !known {
        return "Activity - agents & rooms…".to_string();
    }
    if agents.is_empty() {
        return "Agents & Activity — quiet".to_string();
    }
    let local_n = agents.iter().filter(|a| a.is_local && !a.is_shared).count();
    let shared_n = agents.iter().filter(|a| a.is_shared).count();
    let cloud_n = agents.len().saturating_sub(local_n + shared_n);
    let waiting = agents
        .iter()
        .filter(|a| a.state == "wait" || a.state == "fail")
        .count();
    let working = agents.iter().filter(|a| a.state == "work").count();
    let mut parts: Vec<String> = Vec::new();
    if local_n > 0 {
        parts.push(format!("{} local", local_n));
    }
    if cloud_n > 0 {
        parts.push(format!("{} cloud", cloud_n));
    }
    if shared_n > 0 {
        parts.push(format!("{} shared", shared_n));
    }
    let split = parts.join(" · ");
    if waiting > 0 {
        format!("🟡 Agents ({}) — {} need you", split, waiting)
    } else if working > 0 {
        format!("🟢 Agents ({}) — {} working", split, working)
    } else {
        format!("Agents ({})", split)
    }
}
const MENU_OPEN_TASKS: &str = "tray-open-tasks";
const MENU_OPEN_TOOLS: &str = "tray-open-tools";
const MENU_REFRESH: &str = "tray-byollm-refresh";
const MENU_QUIT: &str = "tray-quit";
const MENU_VERSION: &str = "tray-version";
const MENU_UPDATE: &str = "tray-update";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TraySlotInfo {
    pub provider: String,
    pub model: String,
    pub reasoning_effort: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrayCheckerInfo {
    pub mode: String,
    pub provider: String,
    pub model: String,
    pub reasoning_effort: String,
    pub verified_structured_output: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrayByollmSnapshot {
    pub signed_in: bool,
    pub enabled: bool,
    pub fallback_mode: String,
    pub main_provider: String,
    pub main_model: String,
    pub main_slot: TraySlotInfo,
    pub fast_slot: TraySlotInfo,
    pub reasoning_slot: TraySlotInfo,
    pub answer_checker: TrayCheckerInfo,
    pub connected_providers: usize,
    pub connected_provider_ids: Vec<String>,
    pub offline: bool,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
}

fn truncate_menu_text(s: &str, max_chars: usize) -> String {
    let single_line: String = s
        .chars()
        .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
        .collect();
    let trimmed = single_line.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let cut: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{}…", cut.trim_end())
    }
}

fn is_main_provider_connected(snap: &TrayByollmSnapshot) -> bool {
    if snap.main_provider.is_empty() {
        return false;
    }
    snap.connected_provider_ids
        .iter()
        .any(|id| id == &snap.main_provider)
}

pub struct TrayState {
    pub snapshot: Arc<Mutex<TrayByollmSnapshot>>,
    pub generation: Arc<std::sync::atomic::AtomicU64>,
    /// Security Center state for the tray item: (level, count), level = ok | attention | urgent | unknown.
    /// Kept apart from the BYOLLM snapshot so the 60 s poll never resets it (owner 12-12: green / yellow / red).
    pub security: Arc<Mutex<(String, u32)>>,
    /// The user's servers (SSH) for the tray item: (known, total, unreachable); known = false until the first load.
    pub servers: Arc<Mutex<(bool, u32, u32)>>,
    /// Every server, for the tray's servers submenu (owner 12-13: "all SSH connections at a glance").
    pub server_list: Arc<Mutex<Vec<TrayServer>>>,
    /// Control from afar for the account: (known, on, places - "Telegram", "Web panel").
    pub remote: Arc<Mutex<(bool, bool, Vec<String>)>>,
    /// The Tasks item: (known, running now, commands an agent waits for that can go to the background).
    pub tasks: Arc<Mutex<(bool, u32, u32)>>,
    /// Live agents for the native tray submenu: (known, list), split cleanly into local vs cloud/other machines.
    pub agents: Arc<Mutex<(bool, Vec<TrayAgent>)>>,
}

impl Default for TrayState {
    fn default() -> Self {
        Self {
            snapshot: Arc::new(Mutex::new(TrayByollmSnapshot {
                fallback_mode: "platform".to_string(),
                ..Default::default()
            })),
            generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            security: Arc::new(Mutex::new(("unknown".to_string(), 0))),
            servers: Arc::new(Mutex::new((false, 0, 0))),
            server_list: Arc::new(Mutex::new(Vec::new())),
            remote: Arc::new(Mutex::new((false, false, Vec::new()))),
            tasks: Arc::new(Mutex::new((false, 0, 0))),
            agents: Arc::new(Mutex::new((false, Vec::new()))),
        }
    }
}

fn current_generation(app: &AppHandle) -> u64 {
    app.try_state::<TrayState>()
        .map(|s| s.generation.load(std::sync::atomic::Ordering::SeqCst))
        .unwrap_or(0)
}

fn bump_generation(app: &AppHandle) -> u64 {
    app.try_state::<TrayState>()
        .map(|s| {
            s.generation
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1
        })
        .unwrap_or(0)
}

fn should_apply_poll(started_gen: u64, latest_gen: u64) -> bool {
    started_gen == latest_gen
}

fn provider_label(id: &str) -> &str {
    match id {
        "openrouter" => "OpenRouter",
        "anthropic" => "Anthropic",
        "openai" => "OpenAI",
        "google" => "Google Gemini",
        "groq" => "Groq",
        "deepseek" => "DeepSeek",
        "mistral" => "Mistral",
        "xai" => "xAI",
        "qwen" => "Qwen",
        "kimi" => "Kimi",
        "openai_compatible" => "Custom / Local",
        "ollama" => "Ollama (Local)",
        "lmstudio" => "LM Studio (Local)",
        "" => "None",
        other => other,
    }
}

fn effort_short_label(effort: &str) -> &str {
    match effort {
        "off" => "off",
        "low" => "low",
        "medium" => "med",
        "high" => "high",
        _ => "auto",
    }
}

fn parse_slot(models: Option<&serde_json::Map<String, serde_json::Value>>, key: &str) -> TraySlotInfo {
    let slot = models.and_then(|m| m.get(key)).and_then(|v| v.as_object());
    let provider = slot
        .and_then(|s| s.get("provider"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let model = slot
        .and_then(|s| s.get("model"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let reasoning_effort = slot
        .and_then(|s| s.get("reasoning_effort"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| matches!(*s, "auto" | "off" | "low" | "medium" | "high"))
        .unwrap_or("auto")
        .to_string();
    TraySlotInfo {
        provider,
        model,
        reasoning_effort,
    }
}

fn parse_checker(models: Option<&serde_json::Map<String, serde_json::Value>>) -> TrayCheckerInfo {
    let slot = models
        .and_then(|m| m.get("answer_checker"))
        .and_then(|v| v.as_object());
    let mode = slot
        .and_then(|s| s.get("mode"))
        .and_then(|v| v.as_str())
        .map(|s| if s == "custom" { "custom" } else { "platform" })
        .unwrap_or("platform")
        .to_string();
    let provider = slot
        .and_then(|s| s.get("provider"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let model = slot
        .and_then(|s| s.get("model"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let reasoning_effort = slot
        .and_then(|s| s.get("reasoning_effort"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| matches!(*s, "auto" | "off" | "low" | "medium" | "high"))
        .unwrap_or("auto")
        .to_string();
    let verified_structured_output = slot
        .and_then(|s| s.get("verified_structured_output"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    TrayCheckerInfo {
        mode,
        provider,
        model,
        reasoning_effort,
        verified_structured_output,
    }
}

fn parse_snapshot(val: &serde_json::Value) -> TrayByollmSnapshot {
    let enabled = val
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let fallback_mode = val
        .get("fallback_mode")
        .and_then(|v| v.as_str())
        .map(|s| if s == "error" { "error" } else { "platform" })
        .unwrap_or("platform")
        .to_string();

    let models = val.get("models").and_then(|v| v.as_object());
    let main_slot = parse_slot(models, "main_model");
    let fast_slot = parse_slot(models, "fast_model");
    let reasoning_slot = parse_slot(models, "reasoning_model");
    let answer_checker = parse_checker(models);
    let main_provider = main_slot.provider.clone();
    let main_model = main_slot.model.clone();

    let connected_provider_ids: Vec<String> = val
        .get("providers")
        .and_then(|v| v.as_object())
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| {
                    let connected = v
                        .get("connected")
                        .and_then(|b| b.as_bool())
                        .unwrap_or(false);
                    let has_key = v
                        .get("has_key")
                        .and_then(|b| b.as_bool())
                        .unwrap_or(false);
                    let has_url = v
                        .get("base_url")
                        .and_then(|s| s.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    let is_local_provider =
                        matches!(k.as_str(), "openai_compatible" | "ollama" | "lmstudio");
                    if connected || has_key || (is_local_provider && has_url) {
                        Some(k.clone())
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let connected_providers = connected_provider_ids.len();

    TrayByollmSnapshot {
        signed_in: true,
        enabled,
        fallback_mode,
        main_provider,
        main_model,
        main_slot,
        fast_slot,
        reasoning_slot,
        answer_checker,
        connected_providers,
        connected_provider_ids,
        offline: false,
        last_status: None,
        last_error: None,
    }
}

fn get_cached_snapshot(app: &AppHandle) -> Option<TrayByollmSnapshot> {
    app.try_state::<TrayState>()
        .and_then(|s| s.snapshot.lock().ok().map(|g| g.clone()))
}

fn offline_fallback_snapshot(prev: Option<TrayByollmSnapshot>, err: String) -> TrayByollmSnapshot {
    let short_err = truncate_menu_text(&err, 72);
    if let Some(mut known) = prev {
        if known.signed_in {
            known.offline = true;
            known.last_error = Some(short_err);
            return known;
        }
    }
    TrayByollmSnapshot {
        signed_in: true,
        fallback_mode: "platform".to_string(),
        offline: true,
        last_error: Some(short_err),
        ..Default::default()
    }
}

async fn fetch_byollm_snapshot(prev: Option<TrayByollmSnapshot>) -> TrayByollmSnapshot {
    let client = match crate::gateway::http_client_with_timeout(8) {
        Ok(c) => c,
        Err(e) => return offline_fallback_snapshot(prev, format!("HTTP init failed: {}", e)),
    };

    let result = crate::gateway::send_authed_url_infallible(|base| {
        client.get(format!("{}/v1/me/llm", base))
    })
    .await;

    match result {
        Ok(resp) if resp.status().is_success() => match resp.json::<serde_json::Value>().await {
            Ok(val) => parse_snapshot(&val),
            Err(e) => offline_fallback_snapshot(prev, format!("Invalid response: {}", e)),
        },
        Ok(resp) if resp.status().as_u16() == 401 => TrayByollmSnapshot {
            signed_in: false,
            fallback_mode: "platform".to_string(),
            last_error: Some("Session expired".to_string()),
            ..Default::default()
        },
        Ok(resp) => {
            offline_fallback_snapshot(prev, format!("Gateway HTTP {}", resp.status().as_u16()))
        }
        Err(crate::gateway::GatewayError::AuthTerminal(_)) => TrayByollmSnapshot {
            signed_in: false,
            fallback_mode: "platform".to_string(),
            ..Default::default()
        },
        Err(_) => offline_fallback_snapshot(prev, "Offline — gateway unreachable".to_string()),
    }
}

/// The person-readable reason of a gateway refusal. `detail` is a string, or (BYOLLM 422s since gateway b866bf6:
/// incomplete_slot, model_not_eligible, tools_unsupported, structured_output_unsupported ...) an object
/// `{error_code, message, hint}` -- its message, then its hint, so the tray says why and what to do.
fn gateway_error_text(code: u16, val: &serde_json::Value) -> String {
    let detail = val.get("detail").unwrap_or(val);
    if let Some(s) = detail.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return format!("HTTP {}: {}", code, s);
    }
    let message = detail
        .get("message")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| detail.get("error_code").and_then(|v| v.as_str()));
    let hint = detail
        .get("hint")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match (message, hint) {
        (Some(m), Some(h)) => format!("{} {}", m, h),
        (Some(m), None) => m.to_string(),
        (None, Some(h)) => h.to_string(),
        (None, None) => format!("Gateway HTTP {}", code),
    }
}

async fn test_active_byollm_connection(provider: &str, model: &str) -> Result<String, String> {
    let client = crate::gateway::http_client_with_timeout(20)
        .map_err(|e| truncate_menu_text(&format!("HTTP init failed: {}", e), 72))?;
    // the tray tests the active (main) model: the gateway's stage 3 is the kernel's own forced tool call
    let mut payload = serde_json::json!({ "provider": provider, "slot": "main_model" });
    if !model.trim().is_empty() {
        payload["model"] = serde_json::Value::String(model.trim().to_string());
    }
    let resp = crate::gateway::send_authed_url_infallible(|base| {
        client
            .post(format!("{}/v1/me/llm/test", base))
            .json(&payload)
    })
    .await
    .map_err(|e| match e {
        crate::gateway::GatewayError::AuthTerminal(_) => "Not signed in".to_string(),
        _ => "Gateway unreachable (offline)".to_string(),
    })?;
    let code = resp.status().as_u16();
    let val = resp
        .json::<serde_json::Value>()
        .await
        .unwrap_or_else(|_| serde_json::json!({}));
    if code >= 400 {
        return Err(truncate_menu_text(&gateway_error_text(code, &val), 72));
    }
    let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if ok {
        let ms = val.get("latency_ms").and_then(|v| v.as_u64());
        let tools = val
            .get("tools_supported")
            .and_then(|v| v.as_bool())
            .map(|t| if t { " · tools OK" } else { "" })
            .unwrap_or("");
        Ok(match ms {
            Some(ms) => format!("Test OK ({}ms{})", ms, tools),
            None => format!("Test OK{}", tools),
        })
    } else {
        // a 200 with ok=false carries {error_code, message, hint} at the top level
        let text = gateway_error_text(code, &serde_json::json!({ "detail": val }));
        Err(truncate_menu_text(
            if text.starts_with("Gateway HTTP") { "Provider test failed" } else { &text },
            72,
        ))
    }
}

fn format_slot_line(label: &str, slot: &TraySlotInfo, fallback_desc: &str) -> String {
    if slot.model.is_empty() {
        format!("{}: {}", label, fallback_desc)
    } else {
        let prov = if slot.provider.is_empty() {
            String::new()
        } else {
            format!("{} · ", provider_label(&slot.provider))
        };
        let eff = effort_short_label(&slot.reasoning_effort);
        let eff_tag = if eff.is_empty() || eff == "auto" {
            String::new()
        } else {
            format!(" [{}]", eff)
        };
        format!(
            "{}: {}{}{}",
            label,
            prov,
            truncate_menu_text(&slot.model, 36),
            eff_tag
        )
    }
}

fn format_checker_line(checker: &TrayCheckerInfo) -> String {
    if checker.mode == "custom" && !checker.model.is_empty() {
        let prov = if checker.provider.is_empty() {
            String::new()
        } else {
            format!("{} · ", provider_label(&checker.provider))
        };
        let ok_mark = if checker.verified_structured_output {
            " ✓"
        } else {
            ""
        };
        format!(
            "Checker: {}{}{}",
            prov,
            truncate_menu_text(&checker.model, 34),
            ok_mark
        )
    } else {
        "Checker: Imperal AI".to_string()
    }
}

fn format_status_text(snap: &TrayByollmSnapshot) -> String {
    let offline_suffix = if snap.offline { " (offline)" } else { "" };
    let main_ready = is_main_provider_connected(snap) && !snap.main_model.is_empty();

    if !snap.signed_in {
        if snap.last_error.is_some() {
            "AI Routing: Session expired — Sign in".to_string()
        } else {
            "AI Routing: Sign in to Webbee".to_string()
        }
    } else if snap.enabled && main_ready {
        // one rule with the app (byollmMeta.isOwnKeyActive): on + main model + its provider holds a key
        format!(
            "Who answers: your key ({}){}",
            provider_label(&snap.main_provider),
            offline_suffix
        )
    } else {
        format!("Who answers: Imperal AI{}", offline_suffix)
    }
}

fn format_model_text(snap: &TrayByollmSnapshot) -> String {
    if !snap.signed_in {
        if let Some(ref err) = snap.last_error {
            format!("Sign in required ({})", truncate_menu_text(err, 44))
        } else {
            "Model: —".to_string()
        }
    } else if let Some(ref err) = snap.last_error {
        format!("Error: {}", truncate_menu_text(err, 64))
    } else if let Some(ref st) = snap.last_status {
        format!("Status: {}", truncate_menu_text(st, 64))
    } else if snap.enabled && is_main_provider_connected(snap) && !snap.main_model.is_empty() {
        format_slot_line("Main", &snap.main_slot, "Imperal AI")
    } else {
        // with Imperal AI the saved own-key model does nothing, so it is not shown
        "Model: chosen by Imperal AI".to_string()
    }
}

fn build_tray_menu(app: &AppHandle, snap: &TrayByollmSnapshot) -> tauri::Result<Menu<tauri::Wry>> {
    let main_ready = is_main_provider_connected(snap) && !snap.main_model.is_empty();

    let status_text = format_status_text(snap);
    let model_text = format_model_text(snap);

    let providers_text = if !snap.signed_in {
        "Providers: Sign in to sync".to_string()
    } else if snap.connected_providers == 0 {
        "Providers: None connected".to_string()
    } else {
        let names: Vec<&str> = snap
            .connected_provider_ids
            .iter()
            .take(3)
            .map(|id| provider_label(id))
            .collect();
        let extra = snap.connected_providers.saturating_sub(names.len());
        if extra > 0 {
            format!("Providers ({}): {} +{}", snap.connected_providers, names.join(", "), extra)
        } else {
            format!("Providers ({}): {}", snap.connected_providers, names.join(", "))
        }
    };

    let can_toggle = snap.signed_in && (snap.enabled || main_ready);
    let toggle_label = if snap.enabled {
        "Change who answers (Imperal AI / my key)…"
    } else if can_toggle {
        "Change who answers (Imperal AI / my key)…"
    } else {
        "Set up my own key…"
    };

    let fallback_label = if snap.fallback_mode == "error" {
        "If my key fails: show the error (change…)"
    } else {
        "If my key fails: Imperal AI answers (change…)"
    };

    let checker_toggle_label = if snap.answer_checker.mode == "custom" {
        "Answer checker: my model (change…)"
    } else if !snap.answer_checker.model.is_empty() {
        "Answer checker: Imperal AI (change…)"
    } else {
        "Answer Checker: Platform (Configure Custom…)"
    };

    let status_item = MenuItem::with_id(app, MENU_STATUS, status_text, false, None::<&str>)?;
    let model_item = MenuItem::with_id(app, MENU_MODEL, model_text, false, None::<&str>)?;
    let providers_item = MenuItem::with_id(
        app,
        MENU_PROVIDERS_INFO,
        providers_text,
        snap.signed_in,
        None::<&str>,
    )?;
    let toggle_item =
        MenuItem::with_id(app, MENU_TOGGLE_BYOLLM, toggle_label, snap.signed_in, None::<&str>)?;
    let fallback_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_FALLBACK,
        fallback_label,
        snap.signed_in,
        None::<&str>,
    )?;

    // Models & Categories submenu (all 4 BYOLLM slots + Answer Checker + Reasoning Effort)
    let slot_main_item = MenuItem::with_id(
        app,
        MENU_SLOT_MAIN,
        format_slot_line("Main", &snap.main_slot, "Not set…"),
        true,
        None::<&str>,
    )?;
    let slot_fast_item = MenuItem::with_id(
        app,
        MENU_SLOT_FAST,
        format_slot_line("Fast", &snap.fast_slot, "Inherits Main"),
        true,
        None::<&str>,
    )?;
    let slot_reasoning_item = MenuItem::with_id(
        app,
        MENU_SLOT_REASONING,
        format_slot_line("Reasoning", &snap.reasoning_slot, "Inherits Main"),
        true,
        None::<&str>,
    )?;
    let slot_checker_item = MenuItem::with_id(
        app,
        MENU_SLOT_CHECKER,
        format_checker_line(&snap.answer_checker),
        true,
        None::<&str>,
    )?;
    let checker_toggle_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_CHECKER,
        checker_toggle_label,
        snap.signed_in,
        None::<&str>,
    )?;

    let active_effort = if snap.main_slot.reasoning_effort.is_empty() {
        "auto"
    } else {
        snap.main_slot.reasoning_effort.as_str()
    };
    // owner 12-13: a menu cannot ask "Save?", so the tray never stores an option - this item opens the quick panel,
    // where the effort is chosen and saved with one Save
    let effort_item = MenuItem::with_id(
        app,
        MENU_EFFORT_OPEN,
        format!("Main Reasoning Effort: {}…", effort_short_label(active_effort)),
        snap.signed_in && !snap.main_model.is_empty(),
        None::<&str>,
    )?;

    let categories_submenu = SubmenuBuilder::new(app, "BYOLLM Categories & Effort")
        .item(&slot_main_item)
        .item(&slot_fast_item)
        .item(&slot_reasoning_item)
        .item(&slot_checker_item)
        .separator()
        .item(&checker_toggle_item)
        .item(&effort_item)
        .build()?;

    let test_enabled = snap.signed_in && main_ready && !snap.offline;
    let test_label = if test_enabled {
        format!("Test Active ({})", provider_label(&snap.main_provider))
    } else {
        "Test Active Provider (Configure first)".to_string()
    };
    let test_item = MenuItem::with_id(app, MENU_TEST_ACTIVE, test_label, test_enabled, None::<&str>)?;

    let open_byollm_item = MenuItem::with_id(
        app,
        MENU_OPEN_BYOLLM,
        "BYOLLM Settings…",
        true,
        None::<&str>,
    )?;
    let (sec_level, sec_count) = app
        .try_state::<TrayState>()
        .and_then(|st| st.security.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| ("unknown".to_string(), 0));
    let open_security_item = MenuItem::with_id(
        app,
        MENU_OPEN_SECURITY,
        security_menu_text(&sec_level, sec_count),
        true,
        None::<&str>,
    )?;
    let (agents_known, agent_rows) = app
        .try_state::<TrayState>()
        .and_then(|st| st.agents.lock().ok().map(|g| g.clone()))
        .unwrap_or_else(|| (false, Vec::new()));
    let mut agents_builder = SubmenuBuilder::new(app, agents_menu_text(agents_known, &agent_rows));
    let local_agents: Vec<&TrayAgent> = agent_rows.iter().filter(|a| a.is_local && !a.is_shared).collect();
    let cloud_agents: Vec<&TrayAgent> = agent_rows.iter().filter(|a| !a.is_local && !a.is_shared).collect();
    let shared_agents: Vec<&TrayAgent> = agent_rows.iter().filter(|a| a.is_shared).collect();
    let mut has_prev_group = false;
    if !local_agents.is_empty() {
        let hdr = MenuItem::with_id(
            app,
            MENU_AGENTS_HEADER_LOCAL,
            format!("On this computer ({})", local_agents.len()),
            false,
            None::<&str>,
        )?;
        agents_builder = agents_builder.item(&hdr);
        for row in local_agents.iter().take(15) {
            let item = MenuItem::with_id(
                app,
                format!("{}{}", MENU_AGENT_PREFIX, row.id),
                agent_line(row),
                true,
                None::<&str>,
            )?;
            agents_builder = agents_builder.item(&item);
        }
        has_prev_group = true;
    }
    if !cloud_agents.is_empty() {
        if has_prev_group {
            agents_builder = agents_builder.separator();
        }
        let hdr = MenuItem::with_id(
            app,
            MENU_AGENTS_HEADER_CLOUD,
            format!("Cloud & other devices ({})", cloud_agents.len()),
            false,
            None::<&str>,
        )?;
        agents_builder = agents_builder.item(&hdr);
        for row in cloud_agents.iter().take(15) {
            let item = MenuItem::with_id(
                app,
                format!("{}{}", MENU_AGENT_PREFIX, row.id),
                agent_line(row),
                true,
                None::<&str>,
            )?;
            agents_builder = agents_builder.item(&item);
        }
        has_prev_group = true;
    }
    if !shared_agents.is_empty() {
        if has_prev_group {
            agents_builder = agents_builder.separator();
        }
        let hdr = MenuItem::with_id(
            app,
            MENU_AGENTS_HEADER_SHARED,
            format!("Shared agents ({})", shared_agents.len()),
            false,
            None::<&str>,
        )?;
        agents_builder = agents_builder.item(&hdr);
        for row in shared_agents.iter().take(15) {
            let item = MenuItem::with_id(
                app,
                format!("{}{}", MENU_AGENT_PREFIX, row.id),
                agent_line(row),
                true,
                None::<&str>,
            )?;
            agents_builder = agents_builder.item(&item);
        }
        has_prev_group = true;
    }
    if has_prev_group {
        agents_builder = agents_builder.separator();
    }
    let open_hub_item = MenuItem::with_id(
        app,
        MENU_OPEN_SESSIONS,
        "Open Activity Hub…",
        true,
        None::<&str>,
    )?;
    let open_sessions_item = agents_builder.item(&open_hub_item).build()?;
    let (srv_known, srv_total, srv_bad) = app
        .try_state::<TrayState>()
        .and_then(|st| st.servers.lock().ok().map(|g| *g))
        .unwrap_or((false, 0, 0));
    let server_rows = app
        .try_state::<TrayState>()
        .and_then(|st| st.server_list.lock().ok().map(|g| g.clone()))
        .unwrap_or_default();
    let mut servers_builder = SubmenuBuilder::new(app, servers_menu_text(srv_known, srv_total, srv_bad));
    for row in server_rows.iter().take(30) {
        let item = MenuItem::with_id(
            app,
            format!("{}{}", MENU_SERVER_PREFIX, row.id),
            server_line(row),
            true,
            None::<&str>,
        )?;
        servers_builder = servers_builder.item(&item);
    }
    if !server_rows.is_empty() {
        let check_all = MenuItem::with_id(app, MENU_SERVERS_CHECK_ALL, "Check the connection to all", true, None::<&str>)?;
        servers_builder = servers_builder.separator().item(&check_all);
    }
    let add_item = MenuItem::with_id(app, MENU_SERVERS_ADD, "Add a server…", true, None::<&str>)?;
    let manage_item = MenuItem::with_id(app, MENU_OPEN_SERVERS, "Manage servers…", true, None::<&str>)?;
    let open_servers_item = servers_builder.item(&add_item).item(&manage_item).build()?;
    let (tasks_known, tasks_running, tasks_held) = app
        .try_state::<TrayState>()
        .and_then(|st| st.tasks.lock().ok().map(|g| *g))
        .unwrap_or((false, 0, 0));
    let open_tasks_item = MenuItem::with_id(
        app,
        MENU_OPEN_TASKS,
        tasks_menu_text(tasks_known, tasks_running, tasks_held),
        true,
        None::<&str>,
    )?;
    let (r_known, r_on, r_places) = app
        .try_state::<TrayState>()
        .and_then(|st| st.remote.lock().ok().map(|g| g.clone()))
        .unwrap_or((false, false, Vec::new()));
    let remote_setup = MenuItem::with_id(app, MENU_REMOTE_SETUP, "Set up where sessions are seen and steered from…", true, None::<&str>)?;
    let remote_off = MenuItem::with_id(app, MENU_REMOTE_OFF, "Turn off everywhere", r_known && r_on, None::<&str>)?;
    let open_remote_item = SubmenuBuilder::new(app, remote_menu_text(r_known, r_on, &r_places))
        .item(&remote_setup)
        .item(&remote_off)
        .build()?;
    let open_main_item =
        MenuItem::with_id(app, MENU_OPEN_MAIN, "Open Webbee", true, None::<&str>)?;
    // owner 12-12: Settings straight from the menu-bar icon (Cmd+, as in every Mac app)
    let open_settings_item =
        MenuItem::with_id(app, MENU_OPEN_SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
    let open_tools_item = MenuItem::with_id(
        app,
        MENU_OPEN_TOOLS,
        "Desktop Tools (Terminal / Local)",
        true,
        None::<&str>,
    )?;
    let refresh_item =
        MenuItem::with_id(app, MENU_REFRESH, "Refresh BYOLLM Status", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "Quit Webbee", true, None::<&str>)?;
    let version_item = MenuItem::with_id(
        app,
        MENU_VERSION,
        format!("Webbee Desktop {}", crate::updater::CURRENT_APP_VERSION),
        false,
        None::<&str>,
    )?;
    let (update_label, update_enabled) = update_menu_line();
    let update_item = MenuItem::with_id(app, MENU_UPDATE, update_label, update_enabled, None::<&str>)?;

    MenuBuilder::new(app)
        .item(&status_item)
        .item(&model_item)
        .item(&providers_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&toggle_item)
        .items(&own_key_items(snap.enabled && main_ready, &fallback_item, &categories_submenu))
        .item(&test_item)
        .item(&open_byollm_item)
        .item(&PredefinedMenuItem::separator(app)?)
        // the agents' work and where it runs, together (owner 12-12); safety on its own below
        .item(&open_tasks_item)
        .item(&open_sessions_item)
        .item(&open_servers_item)
        .item(&open_remote_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&open_security_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&open_main_item)
        .item(&open_settings_item)
        .item(&open_tools_item)
        .item(&refresh_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&version_item)
        .item(&update_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&quit_item)
        .build()
}

/// The own-key items (failover, model slots) only while the own key is really in use; with Imperal AI they do
/// nothing, so the menu does not show them (spec 2026-12-12 step 4).
fn own_key_items<'a, R: tauri::Runtime>(
    active: bool,
    fallback_item: &'a MenuItem<R>,
    categories_submenu: &'a tauri::menu::Submenu<R>,
) -> Vec<&'a dyn tauri::menu::IsMenuItem<R>> {
    if active {
        vec![fallback_item, categories_submenu]
    } else {
        Vec::new()
    }
}

/// Redraw the menu from the last known state (used when the update status changes).
pub fn refresh_tray_menu(app: &AppHandle) {
    let Some(snap) = get_cached_snapshot(app) else { return };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, &snap) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

/// The update line of the menu: what the app can do about updates right now, in plain words.
fn update_menu_line() -> (String, bool) {
    use crate::updater::UpdatePhase;
    let st = crate::updater::current_status_snapshot();
    match st.status {
        UpdatePhase::Ready => (
            format!("Restart to install {}", st.available_version.unwrap_or_default()),
            true,
        ),
        UpdatePhase::Checking => ("Checking for updates…".to_string(), false),
        UpdatePhase::Downloading => ("Downloading the update…".to_string(), false),
        UpdatePhase::Applying => ("Installing the update…".to_string(), false),
        _ => ("Check for updates".to_string(), true),
    }
}

fn apply_snapshot_to_tray(app: &AppHandle, snap: TrayByollmSnapshot) {
    // the menu is rebuilt only when what it shows changed: a new menu while the old one is open closes it
    // (owner 12-18, Windows 11: the right-click menu blinked and could hardly be used)
    let mut changed = true;
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.snapshot.lock() {
            changed = *guard != snap;
            *guard = snap.clone();
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if changed {
            if let Ok(menu) = build_tray_menu(app, &snap) {
                let _ = tray.set_menu(Some(menu));
            }
        }
        let offline_tag = if snap.offline { " (offline)" } else { "" };
        let tip = if !snap.signed_in {
            "Webbee — Sign in".to_string()
        } else if snap.enabled {
            let eff = effort_short_label(&snap.main_slot.reasoning_effort);
            let eff_part = if eff.is_empty() || eff == "auto" {
                String::new()
            } else {
                format!(" [{}]", eff)
            };
            format!(
                "Webbee · BYOLLM ({} · {}{}){}",
                provider_label(&snap.main_provider),
                if snap.main_model.is_empty() {
                    "configured"
                } else {
                    &snap.main_model
                },
                eff_part,
                offline_tag
            )
        } else {
            format!("Webbee · Platform AI{}", offline_tag)
        };
        let _ = tray.set_tooltip(Some(tip));
    }
}

fn open_tray_popover_in_app(app: &AppHandle, event_name: &str) {
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit(event_name, ());
    } else {
        crate::lifecycle::show_main(app);
    }
}

fn open_byollm_in_app(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        // owner 12-12: from the tray, the compact "who answers" panel of the header opens with its settings at
        // once (choose -> its settings -> Save), not the full Settings page
        let _ = win.emit("tray-open-byollm-popover", ());
    } else {
        let _ = crate::desktop::open_desktop_tools(app.clone(), Some("byollm".to_string()));
    }
}

/// Bring the main window forward on Settings, on one section when named (e.g. "servers").
fn open_settings_in_app(app: &AppHandle, section: Option<&str>) {
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("tray-open-settings", section.unwrap_or("").to_string());
    }
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    app.manage(TrayState::default());

    let handle = app.handle().clone();
    let initial = TrayByollmSnapshot::default();
    let menu = build_tray_menu(&handle, &initial)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Webbee — Imperal AI")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if let Some(agent_id) = id.strip_prefix(MENU_AGENT_PREFIX) {
                if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                    let _ = win.emit("tray-open-agent", agent_id.to_string());
                } else {
                    crate::lifecycle::show_main(app);
                }
                return;
            }
            if let Some(server_id) = id.strip_prefix(MENU_SERVER_PREFIX) {
                // a server's line: Settings -> Cloud SSH, and its connection is checked at once
                open_settings_in_app(app, Some("servers"));
                if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
                    let _ = win.emit("tray-server-check", server_id.to_string());
                }
                return;
            }
            if id == MENU_REMOTE_SETUP {
                open_tray_popover_in_app(app, "tray-open-remote");
                return;
            }
            if id == MENU_REMOTE_OFF {
                // the safe direction acts at once: nothing is seen or steered from afar any more
                if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
                    let _ = win.emit("tray-remote-off", ());
                }
                return;
            }
            if id == MENU_SERVERS_CHECK_ALL || id == MENU_SERVERS_ADD {
                open_settings_in_app(app, Some("servers"));
                if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
                    let _ = win.emit(if id == MENU_SERVERS_ADD { "tray-server-add" } else { "tray-servers-check-all" }, ());
                }
                return;
            }
            match id {
                MENU_OPEN_MAIN => {
                    crate::lifecycle::show_main(app);
                }
                // owner 12-12: the tray never switches who answers (or failover, or the checker) by itself - a menu
                // cannot ask "Save?"; these items open the settings, where the change is made with Save
                MENU_OPEN_BYOLLM
                | MENU_TOGGLE_BYOLLM
                | MENU_TOGGLE_FALLBACK
                | MENU_TOGGLE_CHECKER
                | MENU_PROVIDERS_INFO
                | MENU_SLOT_MAIN
                | MENU_SLOT_FAST
                | MENU_SLOT_REASONING
                | MENU_SLOT_CHECKER
                | MENU_EFFORT_OPEN => {
                    open_byollm_in_app(app);
                }
                MENU_OPEN_SECURITY => {
                    open_tray_popover_in_app(app, "tray-open-security");
                }
                MENU_OPEN_SESSIONS => {
                    open_tray_popover_in_app(app, "tray-open-sessions");
                }
                MENU_OPEN_SETTINGS => {
                    open_settings_in_app(app, None);
                }
                MENU_OPEN_SERVERS => {
                    open_settings_in_app(app, Some("servers"));
                }
                MENU_OPEN_TASKS => {
                    open_tray_popover_in_app(app, "tray-open-tasks");
                }
                MENU_OPEN_TOOLS => {
                    let _ = crate::desktop::open_desktop_tools(app.clone(), Some("terminal".to_string()));
                }
                MENU_REFRESH => {
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let started_gen = current_generation(&app_clone);
                        let prev = get_cached_snapshot(&app_clone);
                        let mut snap = fetch_byollm_snapshot(prev).await;
                        if snap.signed_in && !snap.offline && snap.last_error.is_none() {
                            snap.last_status = Some("Synced with Imperal Cloud".to_string());
                        }
                        if should_apply_poll(started_gen, current_generation(&app_clone)) {
                            apply_snapshot_to_tray(&app_clone, snap);
                        }
                    });
                }
                MENU_TEST_ACTIVE => {
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let my_gen = bump_generation(&app_clone);
                        let prev = get_cached_snapshot(&app_clone);
                        let mut current = fetch_byollm_snapshot(prev).await;
                        if !current.signed_in || current.offline || current.main_provider.is_empty() {
                            if should_apply_poll(my_gen, current_generation(&app_clone)) {
                                apply_snapshot_to_tray(&app_clone, current);
                            }
                            return;
                        }
                        current.last_error = None;
                        current.last_status = Some(format!(
                            "Testing {}…",
                            provider_label(&current.main_provider)
                        ));
                        if should_apply_poll(my_gen, current_generation(&app_clone)) {
                            apply_snapshot_to_tray(&app_clone, current.clone());
                        }
                        match test_active_byollm_connection(
                            &current.main_provider,
                            &current.main_model,
                        )
                        .await
                        {
                            Ok(msg) => {
                                current.last_error = None;
                                current.last_status = Some(msg);
                                if should_apply_poll(my_gen, current_generation(&app_clone)) {
                                    apply_snapshot_to_tray(&app_clone, current);
                                }
                            }
                            Err(err) => {
                                current.last_status = None;
                                current.last_error = Some(err);
                                if should_apply_poll(my_gen, current_generation(&app_clone)) {
                                    apply_snapshot_to_tray(&app_clone, current);
                                }
                            }
                        }
                    });
                }
                MENU_UPDATE => {
                    // the same paths as the app's own update button: install a ready update, else look for one
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let ready = matches!(
                            crate::updater::current_status_snapshot().status,
                            crate::updater::UpdatePhase::Ready
                        );
                        if ready {
                            if let Err(err) = crate::updater::restart_to_update(app_clone.clone()).await {
                                eprintln!("[tray] restart to update failed: {err}");
                            }
                        } else {
                            let _ = crate::updater::check_and_stage_update(&app_clone).await;
                        }
                        refresh_tray_menu(&app_clone);
                    });
                }
                MENU_QUIT => {
                    // asks first: what is running, keep it in the background or quit (owner 12-13)
                    crate::lifecycle::ask_to_quit(app);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                crate::lifecycle::show_main(tray.app_handle());
            } else if let TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                // on Windows the right click is what opens the menu: it is never re-read under the open menu
                // (the 60 s refresh keeps it fresh) - owner 12-18, Windows 11: the menu blinked
                if cfg!(windows) {
                    return;
                }
                let app_clone = tray.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let started_gen = current_generation(&app_clone);
                    let prev = get_cached_snapshot(&app_clone);
                    let snap = fetch_byollm_snapshot(prev).await;
                    if should_apply_poll(started_gen, current_generation(&app_clone)) {
                        apply_snapshot_to_tray(&app_clone, snap);
                    }
                });
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;

    // Background initial fetch + 60s periodic refresh so left-click tray menu stays fresh
    let poll_handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            interval.tick().await;
            let started_gen = current_generation(&poll_handle);
            let prev = get_cached_snapshot(&poll_handle);
            let snap = fetch_byollm_snapshot(prev).await;
            if should_apply_poll(started_gen, current_generation(&poll_handle)) {
                apply_snapshot_to_tray(&poll_handle, snap);
            }
        }
    });

    Ok(())
}

/// The Security Center line: a coloured mark the menu shows in colour, and what it means in words.
pub fn security_menu_text(level: &str, count: u32) -> String {
    match level {
        "ok" => "🟢 Security Center - all good".to_string(),
        "attention" => format!("🟡 Security Center - {} waiting for you", count.max(1)),
        "urgent" => format!("🔴 Security Center - urgent: {} to decide now", count.max(1)),
        _ => "Security Center (2-Step & Devices)…".to_string(),
    }
}

/// The tray item of the user's servers (SSH): how many, and red when one cannot be reached.
pub fn servers_menu_text(known: bool, total: u32, unreachable: u32) -> String {
    if !known {
        return "Cloud SSH…".to_string();
    }
    match (total, unreachable) {
        (0, _) => "Cloud SSH - add a server…".to_string(),
        (t, 0) => format!("🟢 Cloud SSH - {}", t),
        (t, b) => format!("🔴 Cloud SSH - {} of {} cannot be reached", b, t),
    }
}

/// The tray item of everything that runs: how many now, and how many an agent waits for (Ctrl+Z can send them on).
pub fn tasks_menu_text(known: bool, running: u32, held: u32) -> String {
    if !known || running == 0 {
        return "Tasks - nothing running…".to_string();
    }
    if held > 0 {
        format!("🟡 Tasks - {} running, {} can go to the background…", running, held)
    } else {
        format!("🟡 Tasks - {} running…", running)
    }
}

/// The desktop tells the tray how many tasks run now (this computer and the cloud).
#[tauri::command]
pub fn tray_set_tasks_state(app: AppHandle, running: u32, held: u32) -> Result<(), String> {
    if let Some(st) = app.try_state::<TrayState>() {
        if let Ok(mut g) = st.tasks.lock() {
            if *g == (true, running, held) {
                return Ok(());
            }
            *g = (true, running, held);
        }
    }
    if let Some(snap) = get_cached_snapshot(&app) {
        apply_snapshot_to_tray(&app, snap);
    }
    Ok(())
}

/// The desktop tells the tray where sessions are seen and steered from.
#[tauri::command]
pub fn tray_set_remote_state(app: AppHandle, enabled: bool, places: Vec<String>) -> Result<(), String> {
    let names: Vec<String> = places
        .iter()
        .map(|p| match p.as_str() {
            "tg" => "Telegram".to_string(),
            "panel" => "Web panel".to_string(),
            other => other.chars().take(20).collect(),
        })
        .take(6)
        .collect();
    if let Some(st) = app.try_state::<TrayState>() {
        if let Ok(mut g) = st.remote.lock() {
            if *g == (true, enabled, names.clone()) {
                return Ok(());
            }
            *g = (true, enabled, names);
        }
    }
    if let Some(snap) = get_cached_snapshot(&app) {
        apply_snapshot_to_tray(&app, snap);
    }
    Ok(())
}

/// The desktop tells the tray how many servers the user has and how many are unreachable.
#[tauri::command(rename_all = "snake_case")]
pub fn tray_set_servers_state(
    app: AppHandle,
    total: u32,
    unreachable: u32,
    servers: Option<Vec<TrayServer>>,
    signed_out: Option<bool>,
) -> Result<(), String> {
    if let Some(st) = app.try_state::<TrayState>() {
        // sign-out: nothing of the account stays in the menu (security review 12-13)
        if signed_out.unwrap_or(false) {
            if let Ok(mut g) = st.servers.lock() {
                *g = (false, 0, 0);
            }
            if let Ok(mut g) = st.server_list.lock() {
                g.clear();
            }
            if let Ok(mut g) = st.tasks.lock() {
                *g = (false, 0, 0);
            }
            if let Ok(mut g) = st.remote.lock() {
                *g = (false, false, Vec::new());
            }
            if let Ok(mut g) = st.agents.lock() {
                *g = (false, Vec::new());
            }
            if let Some(snap) = get_cached_snapshot(&app) {
                apply_snapshot_to_tray(&app, snap);
            }
            return Ok(());
        }
        let list = servers.unwrap_or_default();
        let same_list = st.server_list.lock().map(|g| *g == list).unwrap_or(false);
        let same_count = st.servers.lock().map(|g| *g == (true, total, unreachable)).unwrap_or(false);
        if same_list && same_count {
            return Ok(());
        }
        if let Ok(mut g) = st.servers.lock() {
            *g = (true, total, unreachable);
        }
        if let Ok(mut g) = st.server_list.lock() {
            *g = list;
        }
    }
    if let Some(snap) = get_cached_snapshot(&app) {
        apply_snapshot_to_tray(&app, snap);
    }
    Ok(())
}

/// The desktop tells the OS tray which live agents exist, already split into local vs cloud/other machines.
#[tauri::command(rename_all = "snake_case")]
pub fn tray_set_agents_state(
    app: AppHandle,
    agents: Vec<TrayAgent>,
    signed_out: Option<bool>,
) -> Result<(), String> {
    if let Some(st) = app.try_state::<TrayState>() {
        let next = if signed_out.unwrap_or(false) {
            (false, Vec::new())
        } else {
            // Keep tray payload bounded and deterministic.
            (true, agents.into_iter().take(40).collect())
        };
        if let Ok(mut g) = st.agents.lock() {
            if *g == next {
                return Ok(());
            }
            *g = next;
        }
    }
    if let Some(snap) = get_cached_snapshot(&app) {
        apply_snapshot_to_tray(&app, snap);
    }
    Ok(())
}

/// The desktop tells the tray how the Security Center stands after each refresh of its data.
#[tauri::command]
pub fn tray_set_security_state(app: AppHandle, level: String, count: u32) -> Result<(), String> {
    let level = match level.as_str() {
        "ok" | "attention" | "urgent" => level,
        _ => "unknown".to_string(),
    };
    if let Some(st) = app.try_state::<TrayState>() {
        if let Ok(mut g) = st.security.lock() {
            if g.0 == level && g.1 == count {
                return Ok(());
            }
            *g = (level, count);
        }
    }
    if let Some(snap) = get_cached_snapshot(&app) {
        apply_snapshot_to_tray(&app, snap);
    }
    Ok(())
}

#[tauri::command]
pub async fn tray_refresh_byollm(app: AppHandle) -> Result<TrayByollmSnapshot, String> {
    let started_gen = current_generation(&app);
    let prev = get_cached_snapshot(&app);
    let snap = fetch_byollm_snapshot(prev).await;
    if should_apply_poll(started_gen, current_generation(&app)) {
        apply_snapshot_to_tray(&app, snap.clone());
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn security_line_says_the_state_in_colour_and_words() {
        assert!(security_menu_text("ok", 0).starts_with("🟢"));
        assert_eq!(security_menu_text("attention", 2), "🟡 Security Center - 2 waiting for you");
        assert!(security_menu_text("urgent", 1).starts_with("🔴"));
        assert_eq!(security_menu_text("weird", 0), "Security Center (2-Step & Devices)…");
    }

    #[test]
    fn test_parse_snapshot_all_four_categories_and_providers() {
        let payload = serde_json::json!({
            "enabled": true,
            "fallback_mode": "error",
            "providers": {
                "openrouter": { "connected": true },
                "kimi": { "connected": true },
                "anthropic": { "connected": false }
            },
            "models": {
                "main_model": {
                    "provider": "openrouter",
                    "model": "anthropic/claude-sonnet-4",
                    "reasoning_effort": "high"
                },
                "fast_model": {
                    "provider": "openrouter",
                    "model": "openai/gpt-4o-mini",
                    "reasoning_effort": "off"
                },
                "reasoning_model": {
                    "provider": "kimi",
                    "model": "kimi-k2-thinking",
                    "reasoning_effort": "medium"
                },
                "answer_checker": {
                    "mode": "custom",
                    "provider": "openrouter",
                    "model": "openai/gpt-4o",
                    "reasoning_effort": "low",
                    "verified_structured_output": true
                }
            }
        });
        let snap = parse_snapshot(&payload);
        assert!(snap.signed_in);
        assert!(snap.enabled);
        assert_eq!(snap.fallback_mode, "error");
        assert_eq!(snap.main_provider, "openrouter");
        assert_eq!(snap.main_model, "anthropic/claude-sonnet-4");
        assert_eq!(snap.main_slot.reasoning_effort, "high");
        assert_eq!(snap.fast_slot.model, "openai/gpt-4o-mini");
        assert_eq!(snap.reasoning_slot.provider, "kimi");
        assert_eq!(snap.answer_checker.mode, "custom");
        assert!(snap.answer_checker.verified_structured_output);
        assert_eq!(snap.connected_providers, 2);
        assert!(is_main_provider_connected(&snap));
        assert!(format_slot_line("Main", &snap.main_slot, "None").contains("OpenRouter"));
        assert!(format_checker_line(&snap.answer_checker).contains("✓"));
    }

    #[test]
    fn test_provider_labels_include_kimi_and_local() {
        assert_eq!(provider_label("kimi"), "Kimi");
        assert_eq!(provider_label("ollama"), "Ollama (Local)");
        assert_eq!(provider_label("lmstudio"), "LM Studio (Local)");
    }

    #[test]
    fn test_session_expired_shown_when_signed_out() {
        let mut snap = TrayByollmSnapshot::default();
        snap.signed_in = false;
        snap.last_error = Some("Session expired".to_string());
        let status = format_status_text(&snap);
        assert!(
            status.contains("Session expired"),
            "expected Session expired in status line, got: {status}"
        );
        let model_line = format_model_text(&snap);
        assert!(
            model_line.contains("Sign in"),
            "expected Sign in hint in model line, got: {model_line}"
        );
    }

    #[test]
    fn test_should_apply_poll_rejects_stale_generation() {
        assert!(should_apply_poll(0, 0));
        assert!(should_apply_poll(4, 4));
        assert!(!should_apply_poll(4, 5));
    }

    #[test]
    fn test_gateway_error_text_reads_string_and_object_details() {
        let s = serde_json::json!({ "detail": "Select a connected provider and Main model before enabling BYOLLM." });
        assert_eq!(
            gateway_error_text(422, &s),
            "HTTP 422: Select a connected provider and Main model before enabling BYOLLM."
        );
        let obj = serde_json::json!({ "detail": {
            "error_code": "model_not_eligible",
            "message": "small/fast cannot be the main_model.",
            "hint": "It fits: fast_model.",
            "eligible_slots": ["fast_model"],
        }});
        assert_eq!(gateway_error_text(422, &obj), "small/fast cannot be the main_model. It fits: fast_model.");
        let code_only = serde_json::json!({ "detail": { "error_code": "incomplete_slot" } });
        assert_eq!(gateway_error_text(422, &code_only), "incomplete_slot");
        assert_eq!(gateway_error_text(502, &serde_json::json!({})), "Gateway HTTP 502");
        // /test answers 200 with ok=false and the reason at the top level
        let probe = serde_json::json!({ "detail": {
            "ok": false, "error_code": "tools_unsupported",
            "message": "m does not accept a forced tool call, which Imperal makes for the main_model.",
            "hint": "Choose another model from the compatible list.",
        }});
        assert!(gateway_error_text(200, &probe).starts_with("m does not accept a forced tool call"));
    }
}

/// The unread number on the app's icon (owner 12-12): the Dock icon and, beside the menu-bar icon, the same
/// count; over 99 it reads "99+"; zero clears both.
pub fn badge_text(count: u32) -> Option<String> {
    match count {
        0 => None,
        1..=99 => Some(count.to_string()),
        _ => Some("99+".to_string()),
    }
}

#[tauri::command]
pub fn set_app_badge(app: AppHandle, count: u32) -> Result<(), String> {
    let text = badge_text(count);
    if let Some(win) = app.get_webview_window(crate::desktop::MAIN_WINDOW_LABEL) {
        #[cfg(target_os = "macos")]
        {
            let _ = win.set_badge_label(text.clone());
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_badge_count(if count == 0 { None } else { Some(count.min(99) as i64) });
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_title(text.as_deref().map(|t| format!(" {}", t)));
    }
    Ok(())
}

#[cfg(test)]
mod badge_tests {
    use super::badge_text;

    #[test]
    fn the_badge_says_99_plus_beyond_99() {
        assert_eq!(badge_text(0), None);
        assert_eq!(badge_text(7).as_deref(), Some("7"));
        assert_eq!(badge_text(99).as_deref(), Some("99"));
        assert_eq!(badge_text(100).as_deref(), Some("99+"));
    }
}

#[cfg(test)]
mod servers_menu_tests {
    use super::servers_menu_text;

    #[test]
    fn the_servers_item_says_how_many_and_which_fail() {
        assert_eq!(servers_menu_text(false, 0, 0), "Cloud SSH…");
        assert_eq!(servers_menu_text(true, 0, 0), "Cloud SSH - add a server…");
        assert_eq!(servers_menu_text(true, 3, 0), "🟢 Cloud SSH - 3");
        assert_eq!(servers_menu_text(true, 3, 1), "🔴 Cloud SSH - 1 of 3 cannot be reached");
        let s = super::TrayServer { id: "c1".into(), label: "prod".into(), address: "root@1.2.3.4:22".into(), status: "connected".into() };
        assert_eq!(super::server_line(&s), "🟢 prod — root@1.2.3.4:22");
        let s = super::TrayServer { id: "c2".into(), label: "".into(), address: "5.6.7.8".into(), status: "error".into() };
        assert_eq!(super::server_line(&s), "🔴 5.6.7.8");
    }
}

#[cfg(test)]
mod agents_menu_tests {
    use super::{agent_line, agents_menu_text, TrayAgent};

    fn sample(id: &str, category: &str, state: &str, is_local: bool) -> TrayAgent {
        TrayAgent {
            id: id.into(),
            label: format!("Agent {}", id),
            category: category.into(),
            state: state.into(),
            is_local,
            is_shared: category == "shared",
            owner_label: if category == "shared" { Some("alice@example.com".into()) } else { None },
            right: if category == "shared" { Some("editor".into()) } else { None },
            machine_label: Some("MacBook-Pro".into()),
            project: Some("webbee-desktop".into()),
            task: Some("Testing".into()),
            room_name: None,
        }
    }

    #[test]
    fn agents_menu_headline_splits_local_cloud_and_shared_and_highlights_attention() {
        assert_eq!(agents_menu_text(false, &[]), "Activity - agents & rooms…");
        assert_eq!(agents_menu_text(true, &[]), "Agents & Activity — quiet");

        let only_local = vec![sample("1", "mcp", "work", true)];
        assert_eq!(agents_menu_text(true, &only_local), "🟢 Agents (1 local) — 1 working");

        let mixed = vec![
            sample("1", "mcp", "work", true),
            sample("2", "cloud", "wait", false),
            sample("3", "shared", "idle", false),
        ];
        assert_eq!(
            agents_menu_text(true, &mixed),
            "🟡 Agents (1 local · 1 cloud · 1 shared) — 1 need you"
        );
    }

    #[test]
    fn agent_line_shows_machine_label_only_for_non_local_and_owner_for_shared() {
        let local = sample("1", "mcp", "work", true);
        let local_txt = agent_line(&local);
        assert!(local_txt.starts_with("🟢 [MCP] Agent 1"));
        assert!(!local_txt.contains("@MacBook-Pro"));
        assert!(local_txt.contains("webbee-desktop"));

        let remote = sample("2", "terminal", "wait", false);
        let remote_txt = agent_line(&remote);
        assert!(remote_txt.starts_with("🟡 [CLI] Agent 2"));
        assert!(remote_txt.contains("@MacBook-Pro"));

        let shared = sample("3", "shared", "work", false);
        let shared_txt = agent_line(&shared);
        assert!(shared_txt.starts_with("🟢 [Shared] Agent 3"));
        assert!(shared_txt.contains("by alice@example.com"));
        assert!(!shared_txt.contains("@MacBook-Pro"));
    }
}
