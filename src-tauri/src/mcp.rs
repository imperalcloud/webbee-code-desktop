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

                            list.push(McpServerRecord {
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

    // Default built-in fallback: imperal-mcp
    Ok(vec![
        McpServerRecord {
            id: "mcp_imperal_default".to_string(),
            name: "imperal-mcp".to_string(),
            server_type: "stdio".to_string(),
            command: Some("imperal-mcp".to_string()),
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
}

fn is_executable_in_path(cmd: &str) -> bool {
    if Path::new(cmd).is_absolute() || cmd.contains('/') || cmd.contains('\\') {
        return Path::new(cmd).is_file();
    }

    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(cmd);
            if candidate.is_file() {
                return true;
            }
            #[cfg(windows)]
            {
                if dir.join(format!("{}.exe", cmd)).is_file() {
                    return true;
                }
            }
        }
    }
    false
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
            if is_executable_in_path(&cmd) {
                Ok(McpTestResult {
                    ok: true,
                    message: format!("Binary '{}' verified in PATH", cmd),
                    tool_count: 0,
                })
            } else {
                Ok(McpTestResult {
                    ok: false,
                    message: format!("Binary '{}' not found in PATH or filesystem", cmd),
                    tool_count: 0,
                })
            }
        } else {
            Ok(McpTestResult {
                ok: false,
                message: "No command specified for stdio server".to_string(),
                tool_count: 0,
            })
        }
    } else if let Some(url_str) = server.url {
        let valid_url = match is_safe_sse_url(&url_str) {
            Ok(u) => u,
            Err(err) => return Ok(McpTestResult {
                ok: false,
                message: err,
                tool_count: 0,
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
                    })
                } else if status.as_u16() == 401 || status.as_u16() == 403 {
                    Ok(McpTestResult {
                        ok: false,
                        message: format!("Authentication required (HTTP {})", status.as_u16()),
                        tool_count: 0,
                    })
                } else {
                    Ok(McpTestResult {
                        ok: false,
                        message: format!("Server returned status {}", status),
                        tool_count: 0,
                    })
                }
            }
            Err(e) => Ok(McpTestResult {
                ok: false,
                message: format!("Connection failed: {}", e),
                tool_count: 0,
            }),
        }
    } else {
        Ok(McpTestResult {
            ok: false,
            message: "No URL specified for SSE server".to_string(),
            tool_count: 0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
