// Webbee Desktop - the OpenRouter sign-in for the person's own key (BYOLLM)
// The system has two modes only (owner 12-13): Imperal AI, or the person's own cloud keys through the one gateway
// door /v1/me/llm (the same for the panel, the desktop, the phone and the terminal). This file keeps only the local
// loopback listener that receives OpenRouter's OAuth answer; the on-device "local LLM" mode is gone.

use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use uuid::Uuid;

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

#[tauri::command(rename_all = "snake_case")]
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

#[tauri::command(rename_all = "snake_case")]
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
        let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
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
