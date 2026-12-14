use serde_json::json;
use webbee_code_desktop_lib::rooms::{
    act_orchestra_room, build_orchestra_room_act_payload, get_orchestra_rooms,
    get_orchestra_session_rooms, validate_safe_id, OrchestraRoomActRequest,
};

#[tokio::test]
async fn test_act_orchestra_room_rejects_invalid_op_and_role_before_network() {
    let bad_op_req: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "delete",
        "room": "ops-room",
        "version": 1
    }))
    .expect("deserialize bad_op_req");
    let bad_op = act_orchestra_room(bad_op_req, None).await;
    assert!(
        bad_op.is_err(),
        "unsupported op must be rejected locally before any HTTP call"
    );

    let bad_role_req: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "join",
        "room": "ops-room",
        "version": 1,
        "session": "sess-1",
        "role": "owner"
    }))
    .expect("deserialize bad_role_req");
    let bad_role = act_orchestra_room(bad_role_req, None).await;
    assert!(
        bad_role.is_err(),
        "unsupported role must be rejected locally before any HTTP call"
    );

    let empty_room_req: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "leave",
        "room": "   ",
        "version": 1,
        "session": "sess-1"
    }))
    .expect("deserialize empty_room_req");
    let empty_room = act_orchestra_room(empty_room_req, None).await;
    assert!(
        empty_room.is_err(),
        "empty room id must be rejected locally before any HTTP call"
    );

    let valid_join: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "join",
        "room": "desktop-room",
        "version": 3,
        "session": "sess-1",
        "role": "leads"
    }))
    .expect("deserialize valid_join");
    let payload = build_orchestra_room_act_payload(&valid_join).expect("valid payload");
    assert_eq!(payload["op"], "join");
    assert_eq!(payload["room"], "desktop-room");
    assert_eq!(payload["version"], 3);
    assert_eq!(payload["session"], "sess-1");
    assert_eq!(payload["role"], "leads");
}

#[test]
fn test_full_session_id_with_tab_suffix_preserved_for_rooms_of_join_and_leave() {
    let full_session_id = "marathon-imp_u_tE-J9c_NxX-r8ff65fbc8014-s8aeedb";

    // rooms/of/{session_id} calls validate_safe_id(sid, "session_id")
    validate_safe_id(full_session_id, "session_id")
        .expect("full kernel session_id with tab suffix must pass safe-id check");

    let join_req: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "join",
        "room": "webbee-desktop",
        "version": 4,
        "session": full_session_id,
        "role": "leads"
    }))
    .expect("deserialize full_session_id join");
    let join_payload = build_orchestra_room_act_payload(&join_req).expect("valid join payload");
    assert_eq!(join_payload["session"], full_session_id);
    assert_eq!(join_payload["op"], "join");
    assert_eq!(join_payload["role"], "leads");

    let leave_req: OrchestraRoomActRequest = serde_json::from_value(json!({
        "op": "leave",
        "room": "webbee-desktop",
        "version": 5,
        "session": full_session_id
    }))
    .expect("deserialize full_session_id leave");
    let leave_payload = build_orchestra_room_act_payload(&leave_req).expect("valid leave payload");
    assert_eq!(leave_payload["session"], full_session_id);
    assert_eq!(leave_payload["op"], "leave");
}

#[test]
fn test_embedded_agent_has_no_path_to_orchestra_room_mutations() {
    // 1. The agent has no tool catalog of its own (owner 12-14): every tool runs in the terminal's executor
    //    (src/tools_runner.rs -> webbee tools-serve), which has no orchestra room door either.
    let agent_all = include_str!("../src/agent.rs");
    for gone in ["fn execute_local_tool", "enum LocalAgentTool", "SUPPORTED_LOCAL_TOOLS"] {
        assert!(!agent_all.contains(gone), "the agent has its own tool code again: {}", gone);
    }
    let runner_src = include_str!("../src/tools_runner.rs");
    assert!(runner_src.contains("tools-serve"));

    // 2. Structural isolation check on src/agent.rs production code (before #[cfg(test)]):
    //    the embedded agent module must neither import `crate::rooms` nor touch
    //    `/v1/agents/rooms` or `act_orchestra_room`.
    let agent_src = include_str!("../src/agent.rs");
    let prod_src = agent_src
        .split("#[cfg(test)]")
        .next()
        .expect("agent.rs production section");
    for forbidden_dep in [
        "crate::rooms",
        "act_orchestra_room",
        "get_orchestra_rooms",
        "get_orchestra_session_rooms",
        "/v1/agents/rooms",
    ] {
        assert!(
            !prod_src.contains(forbidden_dep),
            "agent.rs production code must have zero dependency on `{}`",
            forbidden_dep
        );
    }
}

#[tokio::test]
#[ignore]
async fn live_orchestra_rooms_of_session_check() {
    let session_id = std::env::var("WEBBEE_DESKTOP_CHECK_SESSION_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "marathon-imp_u_tE-J9c_NxX-r8ff65fbc8014-s8aeedb".to_string());

    let all_res = get_orchestra_rooms(None)
        .await
        .expect("GET /v1/agents/rooms request failed");
    println!(
        "ORCHESTRA_ROOMS_STATUS={} OK={} VERSION={} COUNT={} ERROR={:?}",
        all_res.status,
        all_res.ok,
        all_res.version,
        all_res.rooms.len(),
        all_res.error
    );

    let of_res = get_orchestra_session_rooms(session_id.clone(), None)
        .await
        .expect("GET /v1/agents/rooms/of/{session_id} request failed");
    println!(
        "ORCHESTRA_ROOMS_OF_SESSION_ID={} STATUS={} OK={} VERSION={} IN_COUNT={} ERROR={:?}",
        session_id,
        of_res.status,
        of_res.ok,
        of_res.version,
        of_res.in_rooms.len(),
        of_res.error
    );
    println!(
        "ORCHESTRA_ROOMS_OF_JSON={}",
        serde_json::to_string(&json!({
            "session_id": session_id,
            "status": of_res.status,
            "ok": of_res.ok,
            "version": of_res.version,
            "in": of_res.in_rooms,
            "error": of_res.error,
        }))
        .unwrap_or_default()
    );

    assert!(
        of_res.status > 0,
        "expected an HTTP response status from gateway for GET /v1/agents/rooms/of/{{session_id}}"
    );
}
