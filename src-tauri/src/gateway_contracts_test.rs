//! Gateway API contract tests for the Rust (Tauri) backend.
//!
//! Ensures every `/v1/*`, `/healthz`, and `/readyz` gateway path referenced in `src-tauri/src/`
//! exists in the canonical `contracts/gateway-contracts.snapshot.json` snapshot, uses a valid
//! HTTP method, contains zero known dead routes, and explicitly accounts for admin-gated routes.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const SNAPSHOT_JSON: &str = include_str!("../../contracts/gateway-contracts.snapshot.json");

/// Dead or deprecated routes that must never reappear in `src-tauri/src/`.
const FORBIDDEN_DEAD_ROUTES: &[&str] = &[
    "/v1/agent/sessions/{param}/message",
    "/v1/agents/{param}/passport",
    "/v1/auth/cli/device/code",
    "/v1/health",
    "/v1/healthz",
    "/health",
];

/// Admin or service-token gated routes explicitly allowed in Rust (allowlist or guarded commands).
const ALLOWED_ADMIN_OR_SERVICE_ROUTES: &[&str] = &[
    "/v1/agencies",
    "/v1/roles",
    "/v1/auth/register",
    "/v1/auth/handoff/redeem",
    "/v1/tasks/active",
    "/v1/tasks/{param}/cancel",
];

fn normalize_gateway_path(raw: &str) -> Option<String> {
    // Strip query string / fragment first.
    let no_query = raw.split(&['?', '#'][..]).next().unwrap_or(raw).trim();
    if no_query.is_empty() {
        return None;
    }

    // Must start at a gateway route prefix.
    let start_idx = if let Some(i) = no_query.find("/v1/") {
        i
    } else if no_query == "/healthz" || no_query == "/readyz" || no_query == "/health" {
        0
    } else {
        return None;
    };

    let mut path = no_query[start_idx..].to_string();

    // Trim trailing quotes, punctuation, or format delimiters.
    while path.ends_with('"')
        || path.ends_with('\'')
        || path.ends_with(')')
        || path.ends_with(',')
        || path.ends_with(';')
        || path.ends_with('\\')
    {
        path.pop();
    }

    // Strip trailing format placeholder attached directly without slash (e.g. "/v1/foo{}" -> query suffix).
    if let Some(pos) = path.find("{}") {
        // Check if `{}` is a full path segment (preceded by `/`) or a trailing query suffix.
        let prev = if pos > 0 {
            path.as_bytes()[pos - 1] as char
        } else {
            '\0'
        };
        if prev != '/' {
            path.truncate(pos);
        }
    }

    // Replace `{...}` Rust format placeholders with `{param}`.
    let mut normalized = String::with_capacity(path.len());
    let chars: Vec<char> = path.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '{' {
            if let Some(end_rel) = chars[i..].iter().position(|&c| c == '}') {
                normalized.push_str("{param}");
                i += end_rel + 1;
                continue;
            }
        }
        normalized.push(chars[i]);
        i += 1;
    }

    // Strip trailing slash except root.
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }

    // Ignore prefix-only matchers like `/v1/auth/login`? No, keep them; ignore bare `/v1`.
    if normalized == "/v1" || normalized.is_empty() {
        return None;
    }

    // Ignore internal non-route strings or whitespace.
    if normalized.contains(char::is_whitespace) {
        return None;
    }

    Some(normalized)
}

fn strip_cfg_test_tail(src: &str) -> &str {
    if let Some(idx) = src.find("#[cfg(test)]") {
        &src[..idx]
    } else {
        src
    }
}

fn extract_string_literals_from_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    // Skip full-line comments.
    let trimmed = line.trim_start();
    if trimmed.starts_with("//") {
        return out;
    }

    // Strip naive trailing `//` comment outside string literals.
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            break;
        }
        if bytes[i] == b'"' {
            let start = i + 1;
            i += 1;
            let mut escaped = false;
            while i < bytes.len() {
                if escaped {
                    escaped = false;
                } else if bytes[i] == b'\\' {
                    escaped = true;
                } else if bytes[i] == b'"' {
                    out.push(line[start..i].to_string());
                    break;
                }
                i += 1;
            }
        }
        i += 1;
    }
    out
}

fn infer_rust_http_method(lines: &[&str], idx: usize) -> Option<&'static str> {
    // Look in a small window around the URL literal for reqwest `.get(`, `.post(`, `.put(`, `.patch(`, `.delete(`.
    let start = idx.saturating_sub(2);
    let end = (idx + 8).min(lines.len());
    let window = lines[start..end].join(" ");
    if window.contains("is_auth_refresh_exempt") || window.contains("starts_with(") {
        return None;
    }
    if window.contains("post_gateway_json(") {
        return Some("POST");
    }
    let has_get = window.contains(".get(");
    let has_post = window.contains(".post(");
    let has_put = window.contains(".put(");
    let has_patch = window.contains(".patch(");
    let has_delete = window.contains(".delete(");

    let count = [has_get, has_post, has_put, has_patch, has_delete]
        .iter()
        .filter(|&&b| b)
        .count();
    if count != 1 {
        return None;
    }
    if has_get {
        Some("GET")
    } else if has_post {
        Some("POST")
    } else if has_put {
        Some("PUT")
    } else if has_patch {
        Some("PATCH")
    } else {
        Some("DELETE")
    }
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                collect_rs_files(&p, out);
            } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
                if p.file_name().and_then(|n| n.to_str()) == Some("gateway_contracts_test.rs") {
                    continue;
                }
                out.push(p);
            }
        }
    }
}

fn load_snapshot_routes() -> BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)> {
    let root: Value =
        serde_json::from_str(SNAPSHOT_JSON).expect("gateway-contracts.snapshot.json must be valid JSON");
    let routes_obj = root
        .get("routes")
        .and_then(|v| v.as_object())
        .expect("snapshot must contain a 'routes' object");

    let mut map = BTreeMap::new();
    for (norm, entry) in routes_obj {
        let methods: BTreeSet<String> = entry
            .get("methods")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_uppercase()))
                    .collect()
            })
            .unwrap_or_default();
        let deps: BTreeSet<String> = entry
            .get("deps")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        map.insert(norm.clone(), (methods, deps));
    }
    map
}

#[test]
fn snapshot_contains_required_canonical_gateway_routes() {
    let root: Value =
        serde_json::from_str(SNAPSHOT_JSON).expect("gateway-contracts.snapshot.json must be valid JSON");
    assert_eq!(
        root.get("schemaVersion").and_then(|v| v.as_u64()),
        Some(2),
        "Expected gateway-contracts.snapshot.json schemaVersion == 2"
    );
    let door_types = root
        .pointer("/stats/doorTypes")
        .and_then(|v| v.as_object())
        .expect("snapshot v2 must contain stats.doorTypes");
    assert!(door_types.get("rest").and_then(|v| v.as_u64()).unwrap_or(0) >= 400);
    assert!(door_types.get("sse").and_then(|v| v.as_u64()).unwrap_or(0) >= 6);
    assert!(door_types.get("websocket").and_then(|v| v.as_u64()).unwrap_or(0) >= 1);
    assert!(
        root.pointer("/stats/operationsWithResponseSchema")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            >= 250,
        "Expected >= 250 operations with responseSchema in snapshot v2"
    );
    assert!(
        root.get("enums").and_then(|v| v.as_object()).map(|o| o.len()).unwrap_or(0) >= 16,
        "Expected >= 16 canonical enums in snapshot v2 (including surface, agent category & realtime chat sync v1 allowlists)"
    );
    let chat_surfaces: Vec<&str> = root
        .pointer("/enums/chat_surface")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let rt_surface = crate::gateway::runtime_surface();
    assert!(
        chat_surfaces.contains(&rt_surface),
        "Rust runtime_surface() '{}' must exist in snapshot enums.chat_surface ({:?})",
        rt_surface,
        chat_surfaces
    );
    let hub_events: Vec<&str> = root
        .pointer("/routes/~1v1~1events~1stream/operations/GET/serverEvents")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    for ev in [
        "agents.label_updated",
        "conversation.created",
        "conversation.updated",
        "conversation.deleted",
        "conversation.activated",
        "conversation.message_created",
        "conversation.message_delivered",
    ] {
        assert!(
            hub_events.contains(&ev),
            "Snapshot /v1/events/stream must include canonical event {}",
            ev
        );
    }
    let conv_sse_events: Vec<&str> = root
        .pointer("/routes/~1v1~1conversations~1{param}~1events/operations/GET/serverEvents")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    for ev in [
        "user_message",
        "status",
        "token",
        "thinking",
        "progress",
        "tool_call",
        "tool_result",
        "step_started",
        "step_finished",
        "done",
        "error",
        "guide",
        "access_revoked",
    ] {
        assert!(
            conv_sse_events.contains(&ev),
            "Snapshot /v1/conversations/{{param}}/events must include canonical event {}",
            ev
        );
    }
    assert!(
        root.get("busEvents").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0) >= 10,
        "Expected >= 10 canonical busEvents in snapshot v2"
    );

    // Verify canonical SSE & WebSocket door types in snapshot v2
    for (door_path, expected_door) in [
        ("/v1/voice/live", "websocket"),
        ("/v1/events/stream", "sse"),
        ("/v1/conversations/{param}/events", "sse"),
        ("/v1/chat/turn/{param}/stream", "sse"),
        ("/v1/agent/sessions/{param}/stream", "sse"),
    ] {
        let actual_door = root
            .get("routes")
            .and_then(|r| r.get(door_path))
            .and_then(|e| e.get("doorType"))
            .and_then(|d| d.as_str());
        assert_eq!(
            actual_door,
            Some(expected_door),
            "Snapshot route {} must declare doorType={}",
            door_path,
            expected_door
        );
    }

    let routes = load_snapshot_routes();
    assert!(
        routes.len() >= 400,
        "Expected >= 400 normalized gateway routes in snapshot, got {}",
        routes.len()
    );

    for (path, expected_method) in [
        ("/v1/auth/login", "POST"),
        ("/v1/auth/login/poll", "POST"),
        ("/v1/auth/login/recovery/send", "POST"),
        ("/v1/auth/login/recovery/verify", "POST"),
        ("/v1/auth/refresh", "POST"),
        ("/v1/auth/me", "GET"),
        ("/v1/auth/sessions/current/device-key", "GET"),
        ("/v1/auth/sessions/current/device-key", "POST"),
        ("/v1/me/settings", "GET"),
        ("/v1/me/settings", "PATCH"),
        ("/v1/voice/reply-pref", "GET"),
        ("/v1/voice/reply-pref", "PUT"),
        ("/v1/voice/live", "WEBSOCKET"),
        ("/v1/voice/live/ticket", "POST"),
        ("/v1/conversations", "GET"),
        ("/v1/conversations/shared", "GET"),
        ("/v1/conversations/{param}/events", "GET"),
        ("/v1/conversations/{param}/messages", "GET"),
        ("/v1/events/contract", "GET"),
        ("/v1/chat/projects/{param}/members", "GET"),
        ("/v1/agent/sessions", "POST"),
        ("/v1/agent/sessions/register", "POST"),
        ("/v1/agent/sessions/{param}/inject", "POST"),
        ("/v1/agent/sessions/{param}/label", "PATCH"),
        ("/v1/agent/sessions/{param}/pending-steer", "GET"),
        ("/v1/agents/live-sessions", "GET"),
        ("/v1/agents/{param}/poke", "POST"),
        ("/v1/shares", "GET"),
        ("/v1/shares", "POST"),
        ("/v1/shared-with-me", "GET"),
        ("/v1/presence/heartbeat", "POST"),
        ("/v1/presence/{param}/{param}", "GET"),
        ("/v1/projects/{param}/sources", "GET"),
        ("/v1/projects/{param}/sources", "POST"),
        ("/v1/projects/{param}/sources/{param}/files", "GET"),
        ("/v1/projects/{param}/sources/{param}/files/signed-url", "POST"),
        ("/healthz", "GET"),
        ("/readyz", "GET"),
    ] {
        let (methods, _) = routes
            .get(path)
            .unwrap_or_else(|| panic!("Canonical gateway route missing from snapshot: {}", path));
        assert!(
            methods.contains(expected_method),
            "Snapshot route {} missing method {} (found {:?})",
            path,
            expected_method,
            methods
        );
    }

    for dead in FORBIDDEN_DEAD_ROUTES {
        assert!(
            !routes.contains_key(*dead),
            "Known dead route {} unexpectedly appeared in snapshot",
            dead
        );
    }
}

#[test]
fn parse_conversation_preserves_shared_project_gateway_contract_fields() {
    let raw = serde_json::json!({
        "id": "conv_shared_1",
        "title": "W-panel rollout",
        "project_id": "proj_wpanel",
        "owner_id": "imp_u_owner",
        "my_role": "work",
        "via": "project",
        "share_id": "sh_123",
        "primary_surface": "desktop",
        "updated_at": "2026-12-25T06:00:00Z"
    });
    let conv = crate::rooms::parse_conversation_for_test(&raw)
        .expect("shared conversation payload must parse");
    assert_eq!(conv.id, "conv_shared_1");
    assert_eq!(conv.project_id.as_deref(), Some("proj_wpanel"));
    assert_eq!(conv.owner_id.as_deref(), Some("imp_u_owner"));
    assert_eq!(conv.my_role.as_deref(), Some("work"));
    assert_eq!(conv.via.as_deref(), Some("project"));
    assert_eq!(conv.share_id.as_deref(), Some("sh_123"));
}

#[test]
fn all_rust_gateway_routes_and_methods_match_snapshot() {
    let routes = load_snapshot_routes();
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut rs_files = Vec::new();
    collect_rs_files(&src_dir, &mut rs_files);
    rs_files.sort();
    assert!(!rs_files.is_empty(), "Expected Rust source files in src-tauri/src");

    let allowed_admin: BTreeSet<&str> = ALLOWED_ADMIN_OR_SERVICE_ROUTES.iter().copied().collect();
    let forbidden_dead: BTreeSet<&str> = FORBIDDEN_DEAD_ROUTES.iter().copied().collect();

    let mut checked_sites = 0usize;
    let mut missing_routes = Vec::new();
    let mut dead_hits = Vec::new();
    let mut method_mismatches = Vec::new();
    let mut untracked_admin_routes = Vec::new();

    for file in rs_files {
        let content = fs::read_to_string(&file).expect("failed to read rust source file");
        let prod_code = strip_cfg_test_tail(&content);
        let lines: Vec<&str> = prod_code.lines().collect();
        let rel = file
            .strip_prefix(Path::new(env!("CARGO_MANIFEST_DIR")))
            .unwrap_or(&file)
            .display()
            .to_string();

        for (idx, line) in lines.iter().enumerate() {
            for lit in extract_string_literals_from_line(line) {
                if !(lit.contains("/v1/") || lit == "/healthz" || lit == "/readyz" || lit == "/health") {
                    continue;
                }
                // Skip non-gateway local prefixes or partial match prefixes that end with `/`
                if lit.ends_with('/') {
                    continue;
                }
                let Some(norm) = normalize_gateway_path(&lit) else {
                    continue;
                };

                // Skip internal non-gateway URLs (e.g. external docs/APIs if any).
                if lit.starts_with("http://") || lit.starts_with("https://") {
                    if !lit.contains("imperal.io") && !lit.contains("127.0.0.1") {
                        continue;
                    }
                }

                checked_sites += 1;

                if forbidden_dead.contains(norm.as_str()) {
                    dead_hits.push(format!("{}:{} -> {} (raw: {})", rel, idx + 1, norm, lit));
                    continue;
                }

                match routes.get(&norm) {
                    None => {
                        missing_routes.push(format!("{}:{} -> {} (raw: {})", rel, idx + 1, norm, lit));
                    }
                    Some((methods, deps)) => {
                        if let Some(m) = infer_rust_http_method(&lines, idx) {
                            if !methods.contains(m) {
                                method_mismatches.push(format!(
                                    "{}:{} -> {} {} not in gateway {:?}",
                                    rel,
                                    idx + 1,
                                    m,
                                    norm,
                                    methods
                                ));
                            }
                        }

                        let is_admin_or_service = deps.contains("get_admin_or_service")
                            || deps.contains("verify_service_token")
                            || deps.contains("require_admin");
                        if is_admin_or_service && !allowed_admin.contains(norm.as_str()) {
                            untracked_admin_routes.push(format!(
                                "{}:{} -> {} (deps: {:?})",
                                rel,
                                idx + 1,
                                norm,
                                deps
                            ));
                        }
                    }
                }
            }
        }
    }

    assert!(
        checked_sites >= 30,
        "Expected Rust contract scanner to verify >= 30 gateway route sites, only checked {}",
        checked_sites
    );
    assert!(
        dead_hits.is_empty(),
        "Dead gateway routes found in src-tauri/src:\n{}",
        dead_hits.join("\n")
    );
    assert!(
        missing_routes.is_empty(),
        "Rust gateway routes missing from contracts/gateway-contracts.snapshot.json:\n{}",
        missing_routes.join("\n")
    );
    assert!(
        method_mismatches.is_empty(),
        "Rust HTTP method mismatches against gateway snapshot:\n{}",
        method_mismatches.join("\n")
    );
    assert!(
        untracked_admin_routes.is_empty(),
        "Untracked admin/service-gated routes called from Rust (must be gated and explicitly audited):\n{}",
        untracked_admin_routes.join("\n")
    );
}
