#!/usr/bin/env python3
"""Generate canonical contracts/gateway-contracts.snapshot.json from gateway OpenAPI + route_registry dump.

Usage:
  python3 scripts/sync_gateway_contracts.py [/tmp/imperal-gateway-openapi.json] [contracts/gateway-contracts.snapshot.json]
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
        "methods": ["WEBSOCKET"],
        "deps": ["require_voice"],
        "operations": {
            "WEBSOCKET": {
                "deps": ["require_voice"],
            }
        },
    },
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
        }
    if resolved.get("type") == "object":
        return {"required": [], "properties": [], "additionalProperties": True}
    return None


def build_snapshot(raw: dict[str, Any]) -> dict[str, Any]:
    openapi = raw.get("openapi") or {}
    paths = openapi.get("paths") or {}
    schemas = (openapi.get("components") or {}).get("schemas") or {}
    registry = raw.get("route_registry") or []

    routes: dict[str, dict[str, Any]] = {}

    def ensure_entry(norm: str, original_path: str) -> dict[str, Any]:
        entry = routes.get(norm)
        if entry is None:
            entry = {
                "path": original_path,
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
        item_deps = sorted(
            {str(d).strip() for d in raw_deps if isinstance(d, str) and d.strip()}
        )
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

    # 2. Merge OpenAPI 3.x paths (requestBody schemas + response codes)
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

    # 3. Merge known WebSocket routes omitted by FastAPI OpenAPI / HTTP route_registry
    for norm, ws_spec in KNOWN_WEBSOCKET_ROUTES.items():
        entry = ensure_entry(norm, ws_spec["path"])
        for m in ws_spec.get("methods", []):
            if m not in entry["methods"]:
                entry["methods"].append(m)
        for dep in ws_spec.get("deps", []):
            if dep not in entry["deps"]:
                entry["deps"].append(dep)
        for m, op_spec in (ws_spec.get("operations") or {}).items():
            op_info = entry["operations"].setdefault(m, {})
            if op_spec.get("deps"):
                existing = set(op_info.get("deps") or [])
                existing.update(op_spec["deps"])
                op_info["deps"] = sorted(existing)

    for entry in routes.values():
        entry["methods"].sort()
        entry["deps"].sort()

    ordered_routes = {k: routes[k] for k in sorted(routes.keys())}
    return {
        "schemaVersion": 1,
        "source": "imperal-auth-gateway OpenAPI + FastAPI route_registry",
        "stats": {
            "normalizedRoutes": len(ordered_routes),
            "openapiPaths": len(paths),
            "registryEntries": len(registry),
        },
        "routes": ordered_routes,
    }


def main() -> int:
    src_path = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/imperal-gateway-openapi.json")
    dst_path = Path(sys.argv[2] if len(sys.argv) > 2 else "contracts/gateway-contracts.snapshot.json")
    raw = json.loads(src_path.read_text(encoding="utf-8"))
    snapshot = build_snapshot(raw)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"Wrote {dst_path} ({dst_path.stat().st_size} bytes): "
        f"{snapshot['stats']['normalizedRoutes']} normalized routes, "
        f"{snapshot['stats']['openapiPaths']} openapi paths, "
        f"{snapshot['stats']['registryEntries']} registry entries."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
