// Webbee Code Desktop — MCP Hub Subsystem
// Handles reading and writing MCP server configurations in ~/.imperal/mcp.json
// Supports full CRUD (including removal of deleted servers), preserves custom fields,
// enforces strict atomic writes (0600 mode) and hardened health checks.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct McpServerRecord {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: String,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub url: Option<String>,
    pub enabled: bool,
    pub status: String,
    pub tool_count: usize,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    /// the app's own imperal-mcp (the one the agent loads, updated with it): worked out on every read, never stored
    #[serde(default)]
    pub own: bool,
}

fn get_mcp_config_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".imperal").join("mcp.json"))
}

#[tauri::command]
pub async fn get_mcp_servers() -> Result<Vec<McpServerRecord>, String> {
    if let Some(path) = get_mcp_config_path() {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(config) = serde_json::from_str::<serde_json::Value>(&content) {
                    let mut list = Vec::new();
                    if let Some(servers) = config.get("mcpServers").and_then(|s| s.as_object()) {
                        for (name, val) in servers {
                            let cmd = val.get("command").and_then(|c| c.as_str()).map(String::from);
                            let args = val.get("args").and_then(|a| a.as_array()).map(|arr| {
                                arr.iter().filter_map(|x| x.as_str().map(String::from)).collect()
                            });
                            let url = val.get("url").and_then(|u| u.as_str()).map(String::from);
                            let server_type = if url.is_some() { "sse".to_string() } else { "stdio".to_string() };

                            let mut env_map = None;
                            if let Some(env_obj) = val.get("env").and_then(|e| e.as_object()) {
                                let mut m = HashMap::new();
                                for (k, v) in env_obj {
                                    if let Some(s) = v.as_str() {
                                        m.insert(k.clone(), s.to_string());
                                    }
                                }
                                env_map = Some(m);
                            }

                            let own = url.is_none() && cmd.as_deref().is_some_and(crate::tools_runner::is_own_mcp_command);
                            list.push(McpServerRecord {
                                own,
                                id: format!("mcp_{}", name),
                                name: name.clone(),
                                server_type,
                                command: cmd,
                                args,
                                url,
                                enabled: !val.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false),
                                status: "configured".to_string(),
                                tool_count: 0,
                                env: env_map,
                            });
                        }
                        return Ok(list);
                    }
                }
            }
        }
    }

    // Default built-in fallback: the app's own imperal-mcp
    Ok(vec![
        McpServerRecord {
            own: true,
            id: "mcp_imperal_default".to_string(),
            name: crate::tools_runner::OWN_MCP.to_string(),
            server_type: "stdio".to_string(),
            command: Some(crate::tools_runner::OWN_MCP.to_string()),
            args: None,
            url: None,
            enabled: true,
            status: "configured".to_string(),
            tool_count: 0,
            env: None,
        }
    ])
}

#[tauri::command]
pub async fn save_mcp_servers(servers: Vec<McpServerRecord>) -> Result<(), String> {
    let path = get_mcp_config_path().ok_or("Cannot resolve ~/.imperal/mcp.json")?;
    
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {}", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    let mut existing_root: serde_json::Value = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|c| serde_json::from_str(&c).ok())
            .unwrap_or_else(|| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    let existing_map = existing_root
        .get("mcpServers")
        .and_then(|s| s.as_object())
        .cloned()
        .unwrap_or_default();

    let mut new_servers_map = serde_json::Map::new();

    for s in servers {
        let mut entry_obj = existing_map.get(&s.name).and_then(|v| v.as_object()).cloned().unwrap_or_default();

        if let Some(cmd) = s.command {
            entry_obj.insert("command".to_string(), serde_json::Value::String(cmd));
        }
        if let Some(args) = s.args {
            let json_args = args.into_iter().map(serde_json::Value::String).collect();
            entry_obj.insert("args".to_string(), serde_json::Value::Array(json_args));
        }
        if let Some(url) = s.url {
            entry_obj.insert("url".to_string(), serde_json::Value::String(url));
        }
        if let Some(env_map) = s.env {
            let mut env_val = serde_json::Map::new();
            for (k, v) in env_map {
                env_val.insert(k, serde_json::Value::String(v));
            }
            entry_obj.insert("env".to_string(), serde_json::Value::Object(env_val));
        }
        if !s.enabled {
            entry_obj.insert("disabled".to_string(), serde_json::Value::Bool(true));
        } else {
            entry_obj.remove("disabled");
        }

        new_servers_map.insert(s.name, serde_json::Value::Object(entry_obj));
    }

    if let Some(root_obj) = existing_root.as_object_mut() {
        root_obj.insert("mcpServers".to_string(), serde_json::Value::Object(new_servers_map));
    }

    let output = serde_json::to_string_pretty(&existing_root).map_err(|e| e.to_string())?;

    #[cfg(unix)]
    {
        if let Some(parent) = path.parent() {
            let tmp_path = parent.join(format!(".mcp.{}.tmp", std::process::id()));
            let mut options = OpenOptions::new();
            options.write(true).create(true).truncate(true).mode(0o600);
            let mut file = options.open(&tmp_path).map_err(|e| format!("Failed to create temp file: {}", e))?;
            file.write_all(output.as_bytes()).map_err(|e| format!("Failed to write temp file: {}", e))?;
            file.sync_all().map_err(|e| format!("Failed to sync temp file: {}", e))?;
            fs::rename(&tmp_path, &path).map_err(|e| format!("Failed to atomically rename mcp.json: {}", e))?;
        }
    }

    #[cfg(not(unix))]
    {
        fs::write(&path, output).map_err(|e| format!("Failed to write mcp.json: {}", e))?;
    }

    Ok(())
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct McpTestResult {
    pub ok: bool,
    pub message: String,
    pub tool_count: usize,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_name: Option<String>,
}

fn augmented_search_paths() -> Vec<PathBuf> {
    let mut dirs_list: Vec<PathBuf> = Vec::new();
    if let Some(paths) = std::env::var_os("PATH") {
        dirs_list.extend(std::env::split_paths(&paths));
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [".local/bin", ".cargo/bin", ".npm-global/bin", ".volta/bin", ".asdf/shims"] {
            let p = home.join(rel);
            if p.is_dir() && !dirs_list.contains(&p) {
                dirs_list.push(p);
            }
        }
    }
    #[cfg(unix)]
    {
        for sys_dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
            let p = PathBuf::from(sys_dir);
            if p.is_dir() && !dirs_list.contains(&p) {
                dirs_list.push(p);
            }
        }
    }
    dirs_list
}

fn resolve_executable_path(cmd: &str) -> Option<PathBuf> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if Path::new(trimmed).is_absolute() || trimmed.contains('/') || trimmed.contains('\\') {
        let p = PathBuf::from(trimmed);
        return if p.is_file() { Some(p) } else { None };
    }

    for dir in augmented_search_paths() {
        let candidate = dir.join(trimmed);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe_candidate = dir.join(format!("{}.exe", trimmed));
            if exe_candidate.is_file() {
                return Some(exe_candidate);
            }
        }
    }
    None
}

fn build_augmented_path_env() -> Option<std::ffi::OsString> {
    std::env::join_paths(augmented_search_paths()).ok()
}

/// The bare `imperal-mcp` is the app's own, proven copy - the very one the agent's runner loads, updated with it
/// (owner 12-21) - and the one on PATH only while the app has none yet. A path someone typed is taken as it is.
fn resolve_mcp_command(cmd: &str, own: Option<PathBuf>) -> Option<PathBuf> {
    if crate::tools_runner::is_own_mcp_command(cmd) {
        if let Some(p) = own {
            return Some(p);
        }
    }
    resolve_executable_path(cmd.trim())
}

/// Legacy Desktop preset saved `args: ["serve"]` for `imperal-mcp`, which fails
/// with argparse exit code 2 because `imperal-mcp` runs stdio JSON-RPC directly
/// with no subcommand. Strip that legacy argument automatically.
fn normalize_stdio_args(cmd: &str, args: Vec<String>) -> Vec<String> {
    let bin_name = Path::new(cmd.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(cmd.trim());
    if (bin_name == "imperal-mcp" || bin_name == "imperal-mcp.exe")
        && args.len() == 1
        && args[0].eq_ignore_ascii_case("serve")
    {
        return Vec::new();
    }
    args
}

fn parse_mcp_tools_from_response(resp: &serde_json::Value) -> Vec<String> {
    resp.get("result")
        .and_then(|r| r.get("tools"))
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

async fn read_jsonrpc_response_by_id<R>(
    reader: &mut tokio::io::BufReader<R>,
    expected_id: u64,
) -> Result<serde_json::Value, String>
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};

    let mut line = String::new();
    loop {
        line.clear();
        let n = reader
            .read_line(&mut line)
            .await
            .map_err(|e| format!("Failed to read MCP stdout: {}", e))?;
        if n == 0 {
            return Err("MCP server closed stdout before responding".to_string());
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Support LSP-style Content-Length framing as well as canonical MCP NDJSON lines.
        let payload_str = if let Some(rest) = trimmed
            .strip_prefix("Content-Length:")
            .or_else(|| trimmed.strip_prefix("content-length:"))
        {
            let content_len: usize = rest
                .trim()
                .parse()
                .map_err(|_| format!("Invalid Content-Length header: {}", trimmed))?;
            // Consume remaining header lines until blank separator line
            loop {
                line.clear();
                let hn = reader
                    .read_line(&mut line)
                    .await
                    .map_err(|e| format!("Failed to read MCP headers: {}", e))?;
                if hn == 0 || line.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0u8; content_len];
            reader
                .read_exact(&mut body)
                .await
                .map_err(|e| format!("Failed to read MCP framed body: {}", e))?;
            String::from_utf8(body).map_err(|e| format!("Invalid UTF-8 in MCP body: {}", e))?
        } else {
            trimmed.to_string()
        };

        let Ok(val) = serde_json::from_str::<serde_json::Value>(&payload_str) else {
            // Skip stray non-JSON diagnostic lines written to stdout
            continue;
        };

        let id_matches = val
            .get("id")
            .and_then(|v| v.as_u64())
            .map(|id| id == expected_id)
            .unwrap_or(false);
        if id_matches {
            return Ok(val);
        }
    }
}

async fn probe_stdio_mcp_server(
    resolved_bin: &Path,
    display_cmd: &str,
    args: &[String],
    env: Option<&HashMap<String, String>>,
) -> McpTestResult {
    use std::process::Stdio;
    use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};

    let mut cmd = tokio::process::Command::new(resolved_bin);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // no console window flashing up on Windows for a server being checked
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    if let Some(path_env) = build_augmented_path_env() {
        cmd.env("PATH", path_env);
    }
    if let Some(env_map) = env {
        for (k, v) in env_map {
            cmd.env(k, v);
        }
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return McpTestResult {
                ok: false,
                message: format!("Failed to spawn '{}': {}", display_cmd, e),
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            };
        }
    };

    let mut stdin = match child.stdin.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return McpTestResult {
                ok: false,
                message: "Failed to attach stdin to MCP server process".to_string(),
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            };
        }
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return McpTestResult {
                ok: false,
                message: "Failed to attach stdout to MCP server process".to_string(),
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            };
        }
    };
    let mut stderr = child.stderr.take();

    let handshake_fut = async {
        let mut reader = BufReader::new(stdout);

        let init_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {
                    "name": "webbee-desktop",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }
        });
        let init_line = format!("{}\n", init_req);
        stdin
            .write_all(init_line.as_bytes())
            .await
            .map_err(|e| format!("Failed to send initialize: {}", e))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("Failed to flush initialize: {}", e))?;

        let init_resp = read_jsonrpc_response_by_id(&mut reader, 1).await?;
        if let Some(err) = init_resp.get("error") {
            let err_msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("MCP initialize returned an error");
            return Err(format!("MCP initialize failed: {}", err_msg));
        }

        let protocol_version = init_resp
            .pointer("/result/protocolVersion")
            .and_then(|v| v.as_str())
            .map(String::from);
        let server_name = init_resp
            .pointer("/result/serverInfo/name")
            .and_then(|v| v.as_str())
            .map(String::from);

        let initialized_notif = serde_json::json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        let tools_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        });
        let batch = format!("{}\n{}\n", initialized_notif, tools_req);
        stdin
            .write_all(batch.as_bytes())
            .await
            .map_err(|e| format!("Failed to send tools/list: {}", e))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("Failed to flush tools/list: {}", e))?;

        let tools_resp = read_jsonrpc_response_by_id(&mut reader, 2).await?;
        if let Some(err) = tools_resp.get("error") {
            let err_msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("tools/list returned an error");
            return Err(format!("MCP tools/list failed: {}", err_msg));
        }

        let tools = parse_mcp_tools_from_response(&tools_resp);
        Ok::<(Vec<String>, Option<String>, Option<String>), String>((
            tools,
            protocol_version,
            server_name,
        ))
    };

    let outcome = tokio::time::timeout(std::time::Duration::from_secs(10), handshake_fut).await;

    // Close stdin and terminate child cleanly so probe never leaves orphan processes.
    drop(stdin);
    let _ = child.kill().await;
    let _ = child.wait().await;

    let mut stderr_snippet = String::new();
    if let Some(mut se) = stderr.take() {
        let mut buf = Vec::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(200),
            se.read_to_end(&mut buf),
        )
        .await;
        stderr_snippet = String::from_utf8_lossy(&buf)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .take(4)
            .collect::<Vec<_>>()
            .join(" | ");
    }

    match outcome {
        Ok(Ok((tools, protocol_version, server_name))) => {
            let count = tools.len();
            let label = server_name.as_deref().unwrap_or(display_cmd);
            let proto = protocol_version
                .as_deref()
                .map(|p| format!(" (MCP {})", p))
                .unwrap_or_default();
            McpTestResult {
                ok: true,
                message: format!(
                    "Connected to '{}'{} — {} {} discovered",
                    label,
                    proto,
                    count,
                    if count == 1 { "tool" } else { "tools" }
                ),
                tool_count: count,
                tools,
                protocol_version,
                server_name,
            }
        }
        Ok(Err(err)) => {
            let detail = if stderr_snippet.is_empty() {
                err
            } else {
                format!("{} (stderr: {})", err, stderr_snippet)
            };
            McpTestResult {
                ok: false,
                message: detail,
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            }
        }
        Err(_) => McpTestResult {
            ok: false,
            message: format!(
                "MCP stdio handshake timed out after 10s for '{}'",
                display_cmd
            ),
            tool_count: 0,
            tools: Vec::new(),
            protocol_version: None,
            server_name: None,
        },
    }
}

fn is_safe_sse_url(url_str: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url_str).map_err(|e| format!("Invalid URL: {}", e))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http and https schemes are permitted".to_string());
    }

    if let Some(host) = parsed.host_str() {
        if host.eq_ignore_ascii_case("169.254.169.254") || host.eq_ignore_ascii_case("metadata.google.internal") {
            return Err("Access to cloud metadata endpoints is forbidden".to_string());
        }

        if let Ok(ip) = host.parse::<IpAddr>() {
            if ip.is_loopback() {
                return Ok(parsed);
            }
            if ip.is_unspecified() {
                return Err("Unspecified IP address is not allowed".to_string());
            }
        }
    }

    Ok(parsed)
}

#[tauri::command]
pub async fn test_mcp_server(id: String) -> Result<McpTestResult, String> {
    let servers = get_mcp_servers().await?;
    let server = servers.into_iter().find(|s| s.id == id || s.name == id)
        .ok_or_else(|| format!("Server not found: {}", id))?;

    if server.server_type == "stdio" {
        if let Some(cmd) = server.command {
            if let Some(resolved_bin) = resolve_mcp_command(&cmd, crate::tools_runner::own_mcp_program()) {
                let args = normalize_stdio_args(&cmd, server.args.unwrap_or_default());
                Ok(probe_stdio_mcp_server(&resolved_bin, &cmd, &args, server.env.as_ref()).await)
            } else {
                Ok(McpTestResult {
                    ok: false,
                    message: format!("Binary '{}' not found in PATH or filesystem", cmd),
                    tool_count: 0,
                    tools: Vec::new(),
                    protocol_version: None,
                    server_name: None,
                })
            }
        } else {
            Ok(McpTestResult {
                ok: false,
                message: "No command specified for stdio server".to_string(),
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            })
        }
    } else if let Some(url_str) = server.url {
        let valid_url = match is_safe_sse_url(&url_str) {
            Ok(u) => u,
            Err(err) => return Ok(McpTestResult {
                ok: false,
                message: err,
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            }),
        };

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| e.to_string())?;

        match client.get(valid_url).send().await {
            Ok(resp) => {
                let status = resp.status();
                if status.is_success() || status.as_u16() == 405 {
                    Ok(McpTestResult {
                        ok: true,
                        message: format!("Endpoint reachable (HTTP {})", status.as_u16()),
                        tool_count: 0,
                        tools: Vec::new(),
                        protocol_version: None,
                        server_name: None,
                    })
                } else if status.as_u16() == 401 || status.as_u16() == 403 {
                    Ok(McpTestResult {
                        ok: false,
                        message: format!("Authentication required (HTTP {})", status.as_u16()),
                        tool_count: 0,
                        tools: Vec::new(),
                        protocol_version: None,
                        server_name: None,
                    })
                } else {
                    Ok(McpTestResult {
                        ok: false,
                        message: format!("Server returned status {}", status),
                        tool_count: 0,
                        tools: Vec::new(),
                        protocol_version: None,
                        server_name: None,
                    })
                }
            }
            Err(e) => Ok(McpTestResult {
                ok: false,
                message: format!("Connection failed: {}", e),
                tool_count: 0,
                tools: Vec::new(),
                protocol_version: None,
                server_name: None,
            }),
        }
    } else {
        Ok(McpTestResult {
            ok: false,
            message: "No URL specified for SSE server".to_string(),
            tool_count: 0,
            tools: Vec::new(),
            protocol_version: None,
            server_name: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bare_imperal_mcp_is_the_apps_own_copy() {
        let own = PathBuf::from("/agent-tools/sets/s/tools/webbee/bin/imperal-mcp");
        assert_eq!(resolve_mcp_command("imperal-mcp", Some(own.clone())), Some(own.clone()));
        assert_eq!(resolve_mcp_command(" imperal-mcp ", Some(own.clone())), Some(own.clone()));
        // another server, or a path someone typed, is never swapped
        let sh = if cfg!(windows) { "cmd" } else { "sh" };
        assert_ne!(resolve_mcp_command(sh, Some(own.clone())), Some(own.clone()));
        assert_eq!(resolve_mcp_command("/no/such/imperal-mcp", Some(own)), None);
    }

    #[test]
    fn test_own_mcp_is_only_the_bare_program_name() {
        use crate::tools_runner::is_own_mcp_command as own;
        assert!(own("imperal-mcp") && own(" imperal-mcp ") && own("imperal-mcp.exe"));
        assert!(!own("/opt/bin/imperal-mcp") && !own("npx") && !own("imperal-mcp-dev") && !own(""));
    }

    #[test]
    fn test_mcp_record_serialization() {
        let mut env = HashMap::new();
        env.insert("API_KEY".to_string(), "test_secret".to_string());

        let record = McpServerRecord {
            id: "mcp_test".to_string(),
            name: "test-server".to_string(),
            server_type: "stdio".to_string(),
            command: Some("test-bin".to_string()),
            args: Some(vec!["--verbose".to_string()]),
            url: None,
            enabled: true,
            status: "configured".to_string(),
            tool_count: 0,
            env: Some(env),
            own: false,
        };

        let json = serde_json::to_string(&record).expect("serialize");
        let parsed: McpServerRecord = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(record, parsed);
    }

    #[test]
    fn test_safe_sse_url_validation() {
        assert!(is_safe_sse_url("http://127.0.0.1:8000/sse").is_ok());
        assert!(is_safe_sse_url("https://api.example.com/mcp").is_ok());
        assert!(is_safe_sse_url("file:///etc/passwd").is_err());
        assert!(is_safe_sse_url("http://169.254.169.254/latest/meta-data").is_err());
    }

    #[tokio::test]
    async fn test_read_jsonrpc_response_supports_ndjson_and_content_length() {
        let ndjson = b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/log\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"orient\"},{\"name\":\"search_code\"}]}}\n";
        let mut reader = tokio::io::BufReader::new(&ndjson[..]);
        let resp = read_jsonrpc_response_by_id(&mut reader, 2)
            .await
            .expect("ndjson parse");
        assert_eq!(
            parse_mcp_tools_from_response(&resp),
            vec!["orient".to_string(), "search_code".to_string()]
        );

        let body = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2024-11-05\"}}";
        let framed = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut framed_reader = tokio::io::BufReader::new(framed.as_bytes());
        let framed_resp = read_jsonrpc_response_by_id(&mut framed_reader, 1)
            .await
            .expect("content-length parse");
        assert_eq!(
            framed_resp.pointer("/result/protocolVersion").and_then(|v| v.as_str()),
            Some("2024-11-05")
        );
    }

    #[tokio::test]
    async fn test_probe_stdio_mcp_server_discovers_real_tools() {
        let Some(python) = resolve_executable_path("python3") else {
            return;
        };
        let script = r#"
import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":msg["id"],"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"mock-imperal-mcp"}}}), flush=True)
    elif msg.get("method") == "tools/list":
        print(json.dumps({"jsonrpc":"2.0","id":msg["id"],"result":{"tools":[{"name":"orient"},{"name":"read_symbol"},{"name":"bash"}]}}), flush=True)
        break
"#;
        let args = vec!["-u".to_string(), "-c".to_string(), script.to_string()];
        let res = probe_stdio_mcp_server(&python, "mock-imperal-mcp", &args, None).await;
        assert!(res.ok, "expected ok, got: {:?}", res);
        assert_eq!(res.tool_count, 3);
        assert_eq!(res.tools, vec!["orient", "read_symbol", "bash"]);
        assert_eq!(res.protocol_version.as_deref(), Some("2024-11-05"));
        assert_eq!(res.server_name.as_deref(), Some("mock-imperal-mcp"));
    }

    #[test]
    fn test_normalize_legacy_imperal_mcp_serve_arg() {
        assert_eq!(
            normalize_stdio_args("imperal-mcp", vec!["serve".to_string()]),
            Vec::<String>::new()
        );
        assert_eq!(
            normalize_stdio_args("/Users/val-mac/.local/bin/imperal-mcp", vec!["serve".to_string()]),
            Vec::<String>::new()
        );
        assert_eq!(
            normalize_stdio_args("other-mcp", vec!["serve".to_string()]),
            vec!["serve".to_string()]
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_test_mcp_imperal_hub() {
        let res = test_mcp_server("mcp_imperal-mcp".to_string())
            .await
            .expect("test_mcp_server returned Err");
        println!(
            "LIVE_MCP_TEST ok={} tool_count={} proto={:?} server={:?} msg={} sample_tools={:?}",
            res.ok,
            res.tool_count,
            res.protocol_version,
            res.server_name,
            res.message,
            res.tools.iter().take(8).collect::<Vec<_>>()
        );
        assert!(res.ok, "expected ok=true, got: {:?}", res);
        assert!(res.tool_count > 0, "expected real tools > 0, got 0");
    }
}
