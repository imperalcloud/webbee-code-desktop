// Webbee Code Desktop — BYOLLM Rust Core Subsystem
// Handles local model proxying (Ollama, LM Studio, vLLM) to bypass CORS + test connection + latency
// Hardened with SSRF protection, strict timeouts, redirect::Policy::none(), and atomic configuration storage

use reqwest::{redirect, Client, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use uuid::Uuid;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct LocalLlmTestResult {
    pub ok: bool,
    pub endpoint: String,
    pub latency_ms: u64,
    pub models: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct LocalProviderProbe {
    pub id: String,
    pub label: String,
    pub endpoint: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub models: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct OAuthLoopbackSession {
    pub session_id: String,
    pub callback_url: String,
    pub port: u16,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct OAuthLoopbackResult {
    pub ok: bool,
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

struct PendingOAuthSession {
    rx: oneshot::Receiver<OAuthLoopbackResult>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static OAUTH_SESSIONS: OnceLock<Mutex<HashMap<String, PendingOAuthSession>>> = OnceLock::new();

fn oauth_sessions() -> &'static Mutex<HashMap<String, PendingOAuthSession>> {
    OAUTH_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn default_fallback() -> String {
    "platform".to_string()
}

fn default_purpose() -> String {
    "all".to_string()
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct ByollmConfigRecord {
    #[serde(default)]
    pub enabled: bool,
    pub provider: String,
    #[serde(default)]
    pub api_key: Option<String>,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    pub is_local: bool,
    #[serde(default = "default_fallback")]
    pub fallback: String, // "platform" | "error"
    #[serde(default = "default_purpose")]
    pub purpose: String, // "all" | "chat" | "code"
}

fn get_config_file_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".imperal").join("desktop-byollm.json"))
}

#[tauri::command]
pub async fn get_byollm_config() -> Result<ByollmConfigRecord, String> {
    // 1. Try reading ~/.imperal/desktop-byollm.json
    if let Some(path) = get_config_file_path() {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(mut cfg) = serde_json::from_str::<ByollmConfigRecord>(&content) {
                    // Security invariant (byollm-spec-v3): never return plaintext secrets to JS.
                    // Cloud API keys live exclusively in Vault on the gateway; local config stays keyless.
                    cfg.api_key = None;
                    return Ok(cfg);
                }
            }
        }
    }

    // Default configuration: Imperal AI (managed) with BYOLLM off and platform failover ready
    Ok(ByollmConfigRecord {
        enabled: false,
        provider: "imperal_cloud".to_string(),
        api_key: None,
        model: "auto".to_string(),
        base_url: None,
        is_local: false,
        fallback: "platform".to_string(),
        purpose: "all".to_string(),
    })
}

#[tauri::command]
pub async fn save_byollm_config(mut config: ByollmConfigRecord) -> Result<(), String> {
    // 1. If api_key provided and not local, persist securely in keychain and do not write to plain file
    let secret_to_store = config.api_key.take();

    if let Some(key) = secret_to_store {
        if !key.is_empty() && !config.is_local {
            let entry = keyring::Entry::new("io.imperal.webbee.llm", &config.provider)
                .map_err(|e| e.to_string())?;
            entry.set_password(&key).map_err(|e| e.to_string())?;
        }
    }

    // 2. Persist metadata to ~/.imperal/desktop-byollm.json via atomic write
    if let Some(path) = get_config_file_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let json_str = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        let tmp_path = path.with_extension(format!("tmp.{}", std::process::id()));

        #[cfg(unix)]
        {
            let mut options = OpenOptions::new();
            options.write(true).create(true).truncate(true).mode(0o600);
            let mut file = options.open(&tmp_path).map_err(|e| e.to_string())?;
            file.write_all(json_str.as_bytes()).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
        }
        #[cfg(not(unix))]
        {
            fs::write(&tmp_path, &json_str).map_err(|e| e.to_string())?;
        }

        fs::rename(&tmp_path, &path).map_err(|e| e.to_string())?;
    }

    Ok(())
}

pub fn is_allowed_local_host(host_str: &str) -> bool {
    let clean = host_str.trim().trim_start_matches('[').trim_end_matches(']');
    if clean.eq_ignore_ascii_case("localhost") {
        return true;
    }

    // Parse strict IP address
    if let Ok(ip) = clean.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                // Loopback 127.0.0.0/8
                if v4.is_loopback() {
                    return true;
                }
                // Disallow metadata, link-local, broadcast
                if v4.is_link_local() || v4.is_broadcast() || v4.octets()[0] == 0 {
                    return false;
                }
                // Disallow cloud metadata 169.254.169.254
                if v4.octets() == [169, 254, 169, 254] {
                    return false;
                }
                // Allow RFC 1918 private subnets for user local servers
                if v4.is_private() {
                    return true;
                }
            }
            IpAddr::V6(v6) => {
                if v6.is_loopback() {
                    return true;
                }
            }
        }
    }

    false
}

#[tauri::command]
pub async fn test_local_llm_proxy(endpoint: String) -> Result<LocalLlmTestResult, String> {
    // SSRF Guard: Validate URL and protocol
    let parsed_url = match Url::parse(&endpoint) {
        Ok(u) => u,
        Err(_) => {
            return Ok(LocalLlmTestResult {
                ok: false,
                endpoint,
                latency_ms: 0,
                models: vec![],
                error: Some("Invalid URL scheme or format. Must be http:// or https://".to_string()),
            });
        }
    };

    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Ok(LocalLlmTestResult {
            ok: false,
            endpoint,
            latency_ms: 0,
            models: vec![],
            error: Some("Only http:// and https:// protocols are supported".to_string()),
        });
    }

    if let Some(host) = parsed_url.host_str() {
        if !is_allowed_local_host(host) {
            return Ok(LocalLlmTestResult {
                ok: false,
                endpoint,
                latency_ms: 0,
                models: vec![],
                error: Some(format!("Host '{}' is not an allowed local or private network host (SSRF protection)", host)),
            });
        }
    } else {
        return Ok(LocalLlmTestResult {
            ok: false,
            endpoint,
            latency_ms: 0,
            models: vec![],
            error: Some("Missing host in endpoint URL".to_string()),
        });
    }

    // Client with redirect policy NONE to stop SSRF redirect jumps
    let client = Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let start = Instant::now();
    let clean_endpoint = endpoint.trim_end_matches('/');

    // 1. Try Ollama tags endpoint: /api/tags
    let ollama_url = format!("{}/api/tags", clean_endpoint);
    if let Ok(res) = client.get(&ollama_url).send().await {
        if res.status().is_success() {
            let latency_ms = start.elapsed().as_millis() as u64;
            if let Ok(json) = res.json::<serde_json::Value>().await {
                let models = json["models"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m["name"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();

                return Ok(LocalLlmTestResult {
                    ok: true,
                    endpoint,
                    latency_ms,
                    models,
                    error: None,
                });
            }
        }
    }

    // 2. Try OpenAI-compatible models endpoint: /v1/models (vLLM, LM Studio, llama.cpp)
    let openai_url = format!("{}/v1/models", clean_endpoint);
    match client.get(&openai_url).send().await {
        Ok(res) if res.status().is_success() => {
            let latency_ms = start.elapsed().as_millis() as u64;
            if let Ok(json) = res.json::<serde_json::Value>().await {
                let models = json["data"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m["id"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();

                Ok(LocalLlmTestResult {
                    ok: true,
                    endpoint,
                    latency_ms,
                    models,
                    error: None,
                })
            } else {
                Ok(LocalLlmTestResult {
                    ok: true,
                    endpoint,
                    latency_ms,
                    models: vec![],
                    error: None,
                })
            }
        }
        Ok(res) => Ok(LocalLlmTestResult {
            ok: false,
            endpoint,
            latency_ms: start.elapsed().as_millis() as u64,
            models: vec![],
            error: Some(format!("HTTP error {}", res.status())),
        }),
        Err(e) => Ok(LocalLlmTestResult {
            ok: false,
            endpoint,
            latency_ms: start.elapsed().as_millis() as u64,
            models: vec![],
            error: Some(e.to_string()),
        }),
    }
}

#[tauri::command]
pub async fn detect_local_llm_servers() -> Result<Vec<LocalProviderProbe>, String> {
    let (ollama_res, lm_res) = tokio::join!(
        test_local_llm_proxy("http://127.0.0.1:11434".to_string()),
        test_local_llm_proxy("http://127.0.0.1:1234".to_string()),
    );

    let ollama = ollama_res.unwrap_or(LocalLlmTestResult {
        ok: false,
        endpoint: "http://127.0.0.1:11434".to_string(),
        latency_ms: 0,
        models: vec![],
        error: Some("Not running".to_string()),
    });
    let lm = lm_res.unwrap_or(LocalLlmTestResult {
        ok: false,
        endpoint: "http://127.0.0.1:1234".to_string(),
        latency_ms: 0,
        models: vec![],
        error: Some("Not running".to_string()),
    });

    Ok(vec![
        LocalProviderProbe {
            id: "ollama".to_string(),
            label: "Ollama".to_string(),
            endpoint: ollama.endpoint,
            ok: ollama.ok,
            latency_ms: ollama.latency_ms,
            models: ollama.models,
            error: ollama.error,
        },
        LocalProviderProbe {
            id: "lm_studio".to_string(),
            label: "LM Studio".to_string(),
            endpoint: lm.endpoint,
            ok: lm.ok,
            latency_ms: lm.latency_ms,
            models: lm.models,
            error: lm.error,
        },
    ])
}

/// Parse an HTTP request line for `/oauth/openrouter?code=...&state=...` on the ephemeral loopback listener.
pub fn parse_oauth_callback_request(raw_request: &str) -> Result<(String, Option<String>), String> {
    let first_line = raw_request
        .lines()
        .next()
        .ok_or_else(|| "Empty HTTP request".to_string())?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if !method.eq_ignore_ascii_case("GET") {
        return Err("Unsupported HTTP method".to_string());
    }

    let full_url = format!("http://127.0.0.1{}", target);
    let parsed = Url::parse(&full_url).map_err(|_| "Malformed callback URL".to_string())?;
    if parsed.path() != "/oauth/openrouter" {
        return Err("Unexpected callback path".to_string());
    }

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" if !v.trim().is_empty() => code = Some(v.into_owned()),
            "state" if !v.trim().is_empty() => state = Some(v.into_owned()),
            "error" if !v.trim().is_empty() => error = Some(v.into_owned()),
            _ => {}
        }
    }

    if let Some(err) = error {
        return Err(format!("Authorization canceled or rejected: {}", err));
    }
    match code {
        Some(c) => Ok((c, state)),
        None => Err("Missing authorization code in callback".to_string()),
    }
}

fn build_oauth_html_response(status_line: &str, title: &str, body: &str) -> Vec<u8> {
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/><title>{}</title>\
        <style>body{{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#0d1117;color:#e6edf3;\
        display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;}}\
        .card{{max-width:420px;background:#161b22;border:1px solid #30363d;border-radius:14px;padding:24px;text-align:center;}}\
        h1{{font-size:18px;margin:0 0 8px;}}p{{font-size:13px;color:#8b949e;margin:0;line-height:1.5;}}</style></head>\
        <body><div class=\"card\"><h1>{}</h1><p>{}</p></div></body></html>",
        title, title, body
    );
    format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{}",
        status_line,
        html.len(),
        html
    )
    .into_bytes()
}

#[tauri::command]
pub async fn start_openrouter_oauth_loopback() -> Result<OAuthLoopbackSession, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind local OAuth callback listener: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect local callback port: {}", e))?
        .port();

    let session_id = Uuid::new_v4().to_string();
    let callback_url = format!("http://127.0.0.1:{}/oauth/openrouter", port);

    let (result_tx, result_rx) = oneshot::channel::<OAuthLoopbackResult>();
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();

    tokio::spawn(async move {
        let mut tx = Some(result_tx);
        let deadline = tokio::time::sleep(Duration::from_secs(300));
        tokio::pin!(deadline);

        loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    if let Some(sender) = tx.take() {
                        let _ = sender.send(OAuthLoopbackResult {
                            ok: false,
                            code: None,
                            state: None,
                            error: Some("Authorization canceled".to_string()),
                        });
                    }
                    break;
                }
                _ = &mut deadline => {
                    if let Some(sender) = tx.take() {
                        let _ = sender.send(OAuthLoopbackResult {
                            ok: false,
                            code: None,
                            state: None,
                            error: Some("Authorization timed out waiting for browser callback".to_string()),
                        });
                    }
                    break;
                }
                accepted = listener.accept() => {
                    match accepted {
                        Ok((mut stream, _addr)) => {
                            let mut buf = vec![0u8; 8192];
                            let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await {
                                Ok(Ok(n)) if n > 0 => n,
                                _ => continue,
                            };
                            let raw = String::from_utf8_lossy(&buf[..n]);
                            // Ignore browser favicon/preflight noise without consuming the session
                            if raw.starts_with("GET /favicon.ico") {
                                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                                continue;
                            }

                            match parse_oauth_callback_request(&raw) {
                                Ok((code, state)) => {
                                    let resp = build_oauth_html_response(
                                        "200 OK",
                                        "OpenRouter Connected",
                                        "Authorization received by Webbee Desktop. You can close this tab and return to the app.",
                                    );
                                    let _ = stream.write_all(&resp).await;
                                    let _ = stream.shutdown().await;
                                    if let Some(sender) = tx.take() {
                                        let _ = sender.send(OAuthLoopbackResult {
                                            ok: true,
                                            code: Some(code),
                                            state,
                                            error: None,
                                        });
                                    }
                                    break;
                                }
                                Err(err_msg) => {
                                    let resp = build_oauth_html_response(
                                        "400 Bad Request",
                                        "Authorization Incomplete",
                                        "Could not complete OpenRouter sign-in. Return to Webbee Desktop to retry.",
                                    );
                                    let _ = stream.write_all(&resp).await;
                                    let _ = stream.shutdown().await;
                                    if let Some(sender) = tx.take() {
                                        let _ = sender.send(OAuthLoopbackResult {
                                            ok: false,
                                            code: None,
                                            state: None,
                                            error: Some(err_msg),
                                        });
                                    }
                                    break;
                                }
                            }
                        }
                        Err(e) => {
                            if let Some(sender) = tx.take() {
                                let _ = sender.send(OAuthLoopbackResult {
                                    ok: false,
                                    code: None,
                                    state: None,
                                    error: Some(format!("Loopback listener error: {}", e)),
                                });
                            }
                            break;
                        }
                    }
                }
            }
        }
    });

    {
        let mut map = oauth_sessions()
            .lock()
            .map_err(|_| "OAuth session lock poisoned".to_string())?;
        // Single-use hygiene: cancel stale sessions if > 4 accumulate
        if map.len() >= 4 {
            for (_, mut old) in map.drain() {
                if let Some(c) = old.cancel_tx.take() {
                    let _ = c.send(());
                }
            }
        }
        map.insert(
            session_id.clone(),
            PendingOAuthSession {
                rx: result_rx,
                cancel_tx: Some(cancel_tx),
            },
        );
    }

    Ok(OAuthLoopbackSession {
        session_id,
        callback_url,
        port,
    })
}

#[tauri::command]
pub async fn wait_openrouter_oauth_loopback(
    session_id: String,
    timeout_secs: Option<u64>,
) -> Result<OAuthLoopbackResult, String> {
    let pending = {
        let mut map = oauth_sessions()
            .lock()
            .map_err(|_| "OAuth session lock poisoned".to_string())?;
        map.remove(&session_id)
    };

    let Some(mut session) = pending else {
        return Ok(OAuthLoopbackResult {
            ok: false,
            code: None,
            state: None,
            error: Some("OAuth callback session not found or already completed".to_string()),
        });
    };

    let wait_secs = timeout_secs.unwrap_or(180).clamp(5, 300);
    match tokio::time::timeout(Duration::from_secs(wait_secs), session.rx).await {
        Ok(Ok(res)) => Ok(res),
        Ok(Err(_)) => Ok(OAuthLoopbackResult {
            ok: false,
            code: None,
            state: None,
            error: Some("OAuth listener closed before receiving callback".to_string()),
        }),
        Err(_) => {
            if let Some(cancel) = session.cancel_tx.take() {
                let _ = cancel.send(());
            }
            Ok(OAuthLoopbackResult {
                ok: false,
                code: None,
                state: None,
                error: Some("Timed out waiting for OpenRouter browser authorization".to_string()),
            })
        }
    }
}

#[tauri::command]
pub async fn cancel_openrouter_oauth_loopback(session_id: String) -> Result<bool, String> {
    let mut map = oauth_sessions()
        .lock()
        .map_err(|_| "OAuth session lock poisoned".to_string())?;
    if let Some(mut session) = map.remove(&session_id) {
        if let Some(cancel) = session.cancel_tx.take() {
            let _ = cancel.send(());
        }
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_allowed_local_hosts() {
        assert!(is_allowed_local_host("localhost"));
        assert!(is_allowed_local_host("127.0.0.1"));
        assert!(is_allowed_local_host("[::1]"));
        assert!(is_allowed_local_host("192.168.1.100"));
        assert!(is_allowed_local_host("10.0.0.5"));

        // Reject public, metadata, link-local, broadcast, unassigned
        assert!(!is_allowed_local_host("8.8.8.8"));
        assert!(!is_allowed_local_host("169.254.169.254"));
        assert!(!is_allowed_local_host("169.254.1.1")); // link-local
        assert!(!is_allowed_local_host("255.255.255.255")); // broadcast
        assert!(!is_allowed_local_host("0.0.0.0")); // zero network
        assert!(!is_allowed_local_host("google.com"));
    }

    #[test]
    fn test_parse_oauth_callback_request() {
        let req = "GET /oauth/openrouter?code=or_code_123&state=st_abc HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let (code, state) = parse_oauth_callback_request(req).expect("valid callback");
        assert_eq!(code, "or_code_123");
        assert_eq!(state.as_deref(), Some("st_abc"));

        let no_state = "GET /oauth/openrouter?code=only_code HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let (code2, state2) = parse_oauth_callback_request(no_state).expect("code without state");
        assert_eq!(code2, "only_code");
        assert_eq!(state2, None);

        let wrong_path = "GET /other?code=abc HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert!(parse_oauth_callback_request(wrong_path).is_err());

        let access_denied = "GET /oauth/openrouter?error=access_denied HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert!(parse_oauth_callback_request(access_denied).is_err());

        let post_req = "POST /oauth/openrouter?code=abc HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert!(parse_oauth_callback_request(post_req).is_err());
    }

    #[tokio::test]
    async fn test_openrouter_oauth_loopback_roundtrip() {
        let session = start_openrouter_oauth_loopback().await.expect("start listener");
        assert!(session.callback_url.starts_with("http://127.0.0.1:"));
        assert!(session.callback_url.ends_with("/oauth/openrouter"));

        let url = format!("{}?code=test_auth_code_99&state=st_xyz", session.callback_url);
        let client = Client::builder().redirect(redirect::Policy::none()).build().unwrap();
        let http_task = tokio::spawn(async move { client.get(&url).send().await });

        let res = wait_openrouter_oauth_loopback(session.session_id.clone(), Some(5))
            .await
            .expect("wait result");
        assert!(res.ok);
        assert_eq!(res.code.as_deref(), Some("test_auth_code_99"));
        assert_eq!(res.state.as_deref(), Some("st_xyz"));

        let resp = http_task.await.unwrap().expect("http ok");
        assert_eq!(resp.status(), 200);

        // Single-use: waiting again returns not found
        let replay = wait_openrouter_oauth_loopback(session.session_id, Some(5))
            .await
            .expect("replay result");
        assert!(!replay.ok);
    }
}
