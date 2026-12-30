#!/usr/bin/env python3
"""Generate canonical contracts/gateway-contracts.snapshot.json from gateway OpenAPI + route_registry + AST truth.

Usage:
  python3 scripts/sync_gateway_contracts.py \
    [/tmp/imperal-gateway-openapi.json] \
    [contracts/gateway-contracts.snapshot.json] \
    [/tmp/gw_ast_responses.json] \
    [/tmp/gw_sse_ws_schemas.json]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

PARAM_RE = re.compile(r"\{[^}]+\}")
HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "WEBSOCKET"}

# FastAPI OpenAPI 3.x omits @router.websocket() endpoints by spec; track canonical gateway WebSocket routes here.
KNOWN_WEBSOCKET_ROUTES: dict[str, dict[str, Any]] = {
    "/v1/voice/live": {
        "path": "/v1/voice/live",
        "doorType": "websocket",
        "methods": ["WEBSOCKET"],
        "deps": ["require_voice"],
        "operations": {
            "WEBSOCKET": {
                "doorType": "websocket",
                "deps": ["require_voice"],
                "protocol": "imperal.voice.v1",
                "ticketSubprotocolPrefix": "imperal.ticket.",
                "clientEvents": ["auth", "hello", "barge_in", "utterance_end", "text", "bye"],
                "serverEvents": [
                    "ready",
                    "stt_partial",
                    "stt_final",
                    "turn_start",
                    "phase",
                    "text_delta",
                    "tts_start",
                    "turn_done",
                    "error",
                ],
            }
        },
    },
}

# Canonical SSE streaming doors and their server-emitted event/frame contracts (verified against gateway source).
KNOWN_SSE_DOORS: dict[str, dict[str, Any]] = {
    "/v1/chat/turn/{param}/stream": {
        "serverEvents": ["status", "guide", "thinking", "tool", "plan", "activity", "token", "done", "error"],
        "frameKeys": ["delta", "text", "content", "phase", "error", "detail", "message", "role"],
    },
    "/v1/chat/guest/turn/{param}/stream": {
        "serverEvents": ["status", "token", "done", "error", "next_steps"],
        "frameKeys": ["delta", "text", "content", "error", "next_steps"],
    },
    "/v1/conversations/{param}/events": {
        "serverEvents": [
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
            "session_revoked",
            "token_expired",
            "stream_reconnect",
            "tool_activity",
            "usage",
        ],
        "frameKeys": [
            "id",
            "turn_id",
            "conversation_id",
            "owner_id",
            "content",
            "text",
            "role",
            "sender_id",
            "surface",
            "seq",
            "client_msg_id",
            "ext_id",
            "attachments",
            "ts",
            "delta",
            "phase",
            "reason",
            "error",
            "detail",
            "message",
        ],
    },
    "/v1/events/stream": {
        "serverEvents": [
            "connected",
            "usage_charged",
            "sign_in_request",
            "sign_in_request_closed",
            "device_key_pending",
            "device_key_pending_closed",
            "notifications",
            "confirmation.confirmed",
            "confirmation.cancelled",
            "agents.poke",
            "agents.label_updated",
            "presence.updated",
            "share.created",
            "share.accepted",
            "share.declined",
            "share.updated",
            "share.revoked",
            "conversation.created",
            "conversation.updated",
            "conversation.deleted",
            "conversation.activated",
            "conversation.message_created",
            "conversation.message_delivered",
            "hub.message_delivered",
            "state_changed",
            "access_revoked",
            "session_revoked",
            "stream_revoked",
            "token_expired",
            "stream_reconnect",
        ],
        "frameKeys": ["id", "event_id", "tenant_id", "user_id", "actor", "timestamp", "scope", "action", "type", "reason", "data"],
    },
    "/v1/events/admin/stream": {
        "serverEvents": ["connected", "state_changed"],
        "frameKeys": ["scope", "action", "type", "data"],
    },
    "/v1/agent/sessions/{param}/stream": {
        "serverEvents": [
            "status",
            "token",
            "tool_request",
            "confirm_request",
            "proof_mode",
            "final",
            "marathon_complete",
            "marathon_paused",
            "superseded",
            "error",
            "access_revoked",
            "session_revoked",
            "stream_revoked",
            "token_expired",
            "stream_reconnect",
        ],
        "frameKeys": ["type", "task_id", "req_id", "tool", "args", "mode", "stopped", "late", "text", "error", "reason"],
    },
}

# Routes whose FastAPI handler delegates to a helper module returning a dict (so single-file AST misses keys).
# Verified directly against /opt/imperal-auth-gateway/current/app sources.
KNOWN_DELEGATED_RESPONSE_KEYS: dict[tuple[str, str], list[str]] = {
    ("/v1/agents/live-sessions", "GET"): [
        "locality_summary",
        "sessions",
        "summary",
        "user_id",
        "viewer_device",
    ],
}

# Canonical enum values enforced across gateway + Desktop/Mobile/Watch clients.
CANONICAL_ENUMS: dict[str, list[str]] = {
    "voice_reply_mode": ["off", "always", "when_spoken"],
    "voice_reply_pref_put_mode": ["on", "off", "always", "when_spoken"],
    "agent_activity_state": ["working", "waiting", "idle"],
    "project_member_role": ["owner", "manager", "decider", "editor", "viewer"],
    "share_right": ["view", "work", "decide", "manage"],
    "share_resource_type": ["project", "conversation", "agent", "account"],
    "share_grantee_kind": ["user", "agent", "agency", "role", "link"],
    "confirmation_decision": ["approve", "deny", "modify"],
    "chat_surface": [
        "web-panel",
        "desktop",
        "ios",
        "ios-phone",
        "ios-ipad",
        "ios-watch",
        "watch",
        "android",
        "android-phone",
    ],
    "activity_surface": [
        "web-panel",
        "terminal",
        "telegram",
        "discord",
        "api",
        "background",
        "desktop",
        "ios",
        "ios-phone",
        "ios-ipad",
        "ios-watch",
        "android",
        "android-phone",
    ],
    "control_surface": ["web-panel", "telegram", "desktop", "ios", "watch"],
    "agent_category": ["mcp", "terminal", "desktop", "cloud", "shared"],
    "conversation_action": [
        "created",
        "updated",
        "deleted",
        "activated",
        "message_created",
        "message_delivered",
    ],
    "conversation_update_reason": ["user_patch", "auto_title"],
    "access_revoked_reason": ["access_revoked", "conversation_deleted"],
    "sse_control_event": [
        "access_revoked",
        "session_revoked",
        "stream_revoked",
        "token_expired",
        "stream_reconnect",
    ],
    "stream_reconnect_reason": [
        "revocation_check_failed",
        "cursor_expired",
        "queue_overflow",
    ],
    "realtime_stream_event": [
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
        "session_revoked",
        "token_expired",
        "stream_reconnect",
        "tool_activity",
        "usage",
    ],
}


def normalize_path(path: str) -> str:
    p = path.strip()
    if p != "/" and p.endswith("/"):
        p = p.rstrip("/")
    return PARAM_RE.sub("{param}", p)


def resolve_schema(schema: Any, schemas: dict[str, Any], depth: int = 0) -> Any:
    if depth > 6 or not isinstance(schema, dict):
        return schema
    if "$ref" in schema:
        name = schema["$ref"].rsplit("/", 1)[-1]
        return resolve_schema(schemas.get(name, {}), schemas, depth + 1)
    return schema


def summarize_body_schema(schema: Any, schemas: dict[str, Any]) -> dict[str, Any] | None:
    resolved = resolve_schema(schema, schemas)
    if not isinstance(resolved, dict):
        return None
    if "properties" in resolved and isinstance(resolved["properties"], dict):
        props = sorted(resolved["properties"].keys())
        req = sorted(k for k in (resolved.get("required") or []) if k in resolved["properties"])
        return {
            "required": req,
            "properties": props,
            "additionalProperties": bool(resolved.get("additionalProperties", False)),
            "strict": resolved.get("additionalProperties") is False,
        }
    if resolved.get("type") == "object":
        return {"required": [], "properties": [], "additionalProperties": True, "strict": False}
    return None


def summarize_response_schema(responses: dict[str, Any], schemas: dict[str, Any]) -> dict[str, Any] | None:
    props_set: set[str] = set()
    content_types: set[str] = set()
    for code, robj in responses.items():
        if not str(code).startswith("2") or not isinstance(robj, dict):
            continue
        content = robj.get("content") or {}
        if not isinstance(content, dict):
            continue
        for ct, cobj in content.items():
            content_types.add(str(ct))
            if ct == "application/json" and isinstance(cobj, dict) and "schema" in cobj:
                resolved = resolve_schema(cobj["schema"], schemas)
                if isinstance(resolved, dict) and isinstance(resolved.get("properties"), dict):
                    props_set.update(str(k) for k in resolved["properties"].keys())
    if not props_set and not content_types:
        return None
    return {
        "properties": sorted(props_set),
        "contentTypes": sorted(content_types),
    }


def infer_door_type(norm_path: str, method: str, content_types: list[str] | None = None) -> str:
    if method == "WEBSOCKET" or norm_path in KNOWN_WEBSOCKET_ROUTES:
        return "websocket"
    if norm_path in KNOWN_SSE_DOORS or norm_path.endswith("/stream"):
        return "sse"
    if content_types and any("text/event-stream" in ct for ct in content_types):
        return "sse"
    return "rest"


def index_ast_responses(ast_responses: dict[str, Any] | None) -> dict[tuple[str, str], dict[str, Any]]:
    """Index AST return_keys and error_statuses by (norm_path, METHOD)."""
    indexed: dict[tuple[str, str], dict[str, Any]] = {}
    if not isinstance(ast_responses, dict):
        return indexed
    for item in ast_responses.get("routes") or []:
        if not isinstance(item, dict):
            continue
        method = str(item.get("method") or "").upper()
        raw_path = str(item.get("norm_path") or item.get("path") or "").strip()
        if not method or not raw_path:
            continue
        # Handle sub-router mounted under /v1/agent
        if raw_path.startswith("/sessions/") and "stream_router" in str(item.get("file") or ""):
            raw_path = "/v1/agent" + raw_path
        norm = normalize_path(raw_path)
        rec = indexed.setdefault((norm, method), {"returnKeys": set(), "errorStatuses": set()})
        for k in item.get("return_keys") or []:
            if isinstance(k, str) and k:
                rec["returnKeys"].add(k)
        for st in item.get("error_statuses") or []:
            if isinstance(st, int):
                rec["errorStatuses"].add(st)
    return indexed


def build_snapshot(
    raw: dict[str, Any],
    ast_responses: dict[str, Any] | None = None,
    sse_ws_schemas: dict[str, Any] | None = None,
) -> dict[str, Any]:
    openapi = raw.get("openapi") or {}
    paths = openapi.get("paths") or {}
    schemas = (openapi.get("components") or {}).get("schemas") or {}
    registry = raw.get("route_registry") or []
    ast_index = index_ast_responses(ast_responses)

    routes: dict[str, dict[str, Any]] = {}

    def ensure_entry(norm: str, original_path: str) -> dict[str, Any]:
        entry = routes.get(norm)
        if entry is None:
            entry = {
                "path": original_path,
                "doorType": "rest",
                "methods": [],
                "deps": [],
                "operations": {},
            }
            routes[norm] = entry
        return entry

    # 1. Merge FastAPI route_registry (methods + auth/role/feature Depends names)
    for item in registry:
        if not isinstance(item, dict):
            continue
        raw_path = str(item.get("path") or "").strip()
        if not raw_path.startswith("/"):
            continue
        norm = normalize_path(raw_path)
        entry = ensure_entry(norm, raw_path)

        raw_deps = item.get("depends") or item.get("deps") or []
        item_deps = sorted({str(d).strip() for d in raw_deps if isinstance(d, str) and d.strip()})
        for dep in item_deps:
            if dep not in entry["deps"]:
                entry["deps"].append(dep)

        raw_methods = item.get("methods") or []
        if not raw_methods and item.get("type") == "websocket":
            raw_methods = ["WEBSOCKET"]
        for m in raw_methods:
            mu = str(m).upper()
            if mu not in HTTP_METHODS:
                continue
            if mu not in entry["methods"]:
                entry["methods"].append(mu)
            op_info = entry["operations"].setdefault(mu, {})
            if item_deps:
                existing_op_deps = set(op_info.get("deps") or [])
                existing_op_deps.update(item_deps)
                op_info["deps"] = sorted(existing_op_deps)

    # 2. Merge OpenAPI 3.x paths (requestBody schemas + response codes + response schemas)
    for raw_path, methods_obj in paths.items():
        if not isinstance(raw_path, str) or not isinstance(methods_obj, dict):
            continue
        norm = normalize_path(raw_path)
        entry = ensure_entry(norm, raw_path)
        for method, op in methods_obj.items():
            mu = str(method).upper()
            if mu not in HTTP_METHODS or not isinstance(op, dict):
                continue
            if mu not in entry["methods"]:
                entry["methods"].append(mu)

            op_info = entry["operations"].setdefault(mu, {})
            req_body = op.get("requestBody")
            if isinstance(req_body, dict):
                content = req_body.get("content") or {}
                json_ct = content.get("application/json")
                if isinstance(json_ct, dict) and "schema" in json_ct:
                    body_summary = summarize_body_schema(json_ct["schema"], schemas)
                    if body_summary is not None:
                        op_info["requestBody"] = body_summary
                elif "multipart/form-data" in content:
                    op_info["multipart"] = True

            responses = op.get("responses") or {}
            if isinstance(responses, dict) and responses:
                op_info["responseCodes"] = sorted(str(c) for c in responses.keys())
                resp_summary = summarize_response_schema(responses, schemas)
                if resp_summary is not None:
                    op_info["responseSchema"] = resp_summary

    # 3. Merge known WebSocket routes omitted by FastAPI OpenAPI / HTTP route_registry
    for norm, ws_spec in KNOWN_WEBSOCKET_ROUTES.items():
        entry = ensure_entry(norm, ws_spec["path"])
        entry["doorType"] = "websocket"
        for m in ws_spec.get("methods", []):
            if m not in entry["methods"]:
                entry["methods"].append(m)
        for dep in ws_spec.get("deps", []):
            if dep not in entry["deps"]:
                entry["deps"].append(dep)
        for m, op_spec in (ws_spec.get("operations") or {}).items():
            op_info = entry["operations"].setdefault(m, {})
            for key, val in op_spec.items():
                if key == "deps":
                    existing = set(op_info.get("deps") or [])
                    existing.update(val)
                    op_info["deps"] = sorted(existing)
                else:
                    op_info[key] = val

    # 4. Enrich every operation with AST return_keys, doorType (REST/SSE/WS), and SSE frame contracts
    door_counts = {"rest": 0, "sse": 0, "websocket": 0}
    ops_with_response_schema = 0

    for norm, entry in routes.items():
        entry["methods"].sort()
        entry["deps"].sort()

        route_door = "rest"
        for mu, op_info in entry["operations"].items():
            ast_rec = ast_index.get((norm, mu))
            delegated_keys = KNOWN_DELEGATED_RESPONSE_KEYS.get((norm, mu)) or []
            merged_extra_keys = sorted(
                set((ast_rec["returnKeys"] if ast_rec else ())).union(delegated_keys)
            )
            if merged_extra_keys:
                rs = op_info.setdefault("responseSchema", {"properties": [], "contentTypes": ["application/json"]})
                merged_props = sorted(set(rs.get("properties") or []).union(merged_extra_keys))
                rs["properties"] = merged_props
            if ast_rec and ast_rec["errorStatuses"]:
                op_info["errorStatuses"] = sorted(ast_rec["errorStatuses"])

            content_types = (op_info.get("responseSchema") or {}).get("contentTypes")
            door_type = op_info.get("doorType") or infer_door_type(norm, mu, content_types)
            op_info["doorType"] = door_type
            if door_type == "websocket":
                route_door = "websocket"
            elif door_type == "sse" and route_door != "websocket":
                route_door = "sse"

            if norm in KNOWN_SSE_DOORS and door_type == "sse":
                op_info["serverEvents"] = list(KNOWN_SSE_DOORS[norm]["serverEvents"])
                op_info["frameKeys"] = list(KNOWN_SSE_DOORS[norm]["frameKeys"])

            if (op_info.get("responseSchema") or {}).get("properties"):
                ops_with_response_schema += 1

        entry["doorType"] = route_door
        door_counts[route_door] = door_counts.get(route_door, 0) + 1

    ordered_routes = {k: routes[k] for k in sorted(routes.keys())}
    bus_events = sorted((sse_ws_schemas or {}).get("bus_events") or [])
    return {
        "schemaVersion": 2,
        "source": "imperal-auth-gateway OpenAPI + FastAPI route_registry + AST response/SSE/WS contracts",
        "stats": {
            "normalizedRoutes": len(ordered_routes),
            "openapiPaths": len(paths),
            "registryEntries": len(registry),
            "doorTypes": door_counts,
            "operationsWithResponseSchema": ops_with_response_schema,
        },
        "enums": CANONICAL_ENUMS,
        "busEvents": bus_events,
        "routes": ordered_routes,
    }


def main() -> int:
    src_path = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/imperal-gateway-openapi.json")
    dst_path = Path(sys.argv[2] if len(sys.argv) > 2 else "contracts/gateway-contracts.snapshot.json")
    ast_path = Path(sys.argv[3] if len(sys.argv) > 3 else "/tmp/gw_ast_responses.json")
    sse_path = Path(sys.argv[4] if len(sys.argv) > 4 else "/tmp/gw_sse_ws_schemas.json")

    raw = json.loads(src_path.read_text(encoding="utf-8"))
    ast_responses = json.loads(ast_path.read_text(encoding="utf-8")) if ast_path.exists() else None
    sse_ws_schemas = json.loads(sse_path.read_text(encoding="utf-8")) if sse_path.exists() else None

    existing_snapshot = (
        json.loads(dst_path.read_text(encoding="utf-8"))
        if dst_path.exists() and (ast_responses is None or sse_ws_schemas is None)
        else None
    )

    snapshot = build_snapshot(raw, ast_responses=ast_responses, sse_ws_schemas=sse_ws_schemas)

    if isinstance(existing_snapshot, dict):
        if sse_ws_schemas is None and not snapshot.get("busEvents"):
            prev_bus = existing_snapshot.get("busEvents")
            if isinstance(prev_bus, list) and prev_bus:
                snapshot["busEvents"] = list(prev_bus)
        if ast_responses is None:
            prev_routes = existing_snapshot.get("routes") or {}
            ops_with_schema = 0
            for norm, entry in (snapshot.get("routes") or {}).items():
                prev_ops = (prev_routes.get(norm) or {}).get("operations") or {}
                for mu, op_info in (entry.get("operations") or {}).items():
                    prev_op = prev_ops.get(mu)
                    if isinstance(prev_op, dict):
                        prev_rs = prev_op.get("responseSchema") or {}
                        prev_props = prev_rs.get("properties") or []
                        if prev_props:
                            cur_rs = op_info.setdefault(
                                "responseSchema",
                                {
                                    "properties": [],
                                    "contentTypes": list(prev_rs.get("contentTypes") or ["application/json"]),
                                },
                            )
                            cur_rs["properties"] = sorted(
                                set(cur_rs.get("properties") or []).union(prev_props)
                            )
                        if "errorStatuses" not in op_info and prev_op.get("errorStatuses"):
                            op_info["errorStatuses"] = list(prev_op["errorStatuses"])
                    if (op_info.get("responseSchema") or {}).get("properties"):
                        ops_with_schema += 1
            snapshot["stats"]["operationsWithResponseSchema"] = ops_with_schema

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"Wrote {dst_path} ({dst_path.stat().st_size} bytes): "
        f"{snapshot['stats']['normalizedRoutes']} normalized routes "
        f"(doors={snapshot['stats']['doorTypes']}), "
        f"{snapshot['stats']['operationsWithResponseSchema']} ops with responseSchema, "
        f"{snapshot['stats']['openapiPaths']} openapi paths, "
        f"{snapshot['stats']['registryEntries']} registry entries."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
