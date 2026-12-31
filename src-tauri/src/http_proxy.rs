// Webbee — CORS-safe Imperal Gateway HTTP Proxy for Tauri v2 (Desktop + iOS/Android)
// Routes `https://*.imperal.io` (and localhost dev) API calls through Rust `reqwest`
// so WKWebView on iOS (`tauri://localhost`) never hits CORS preflight blocks,
// and transparently auto-refreshes expired Bearer JWTs on 401.

use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Deserialize)]
pub struct GatewayHttpRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub response_base64: bool,
}

fn default_method() -> String {
    "GET".to_string()
}

#[derive(Debug, Serialize)]
pub struct GatewayHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub is_base64: bool,
}

pub(crate) use crate::gateway::validate_imperal_gateway_url as validate_gateway_url;

fn is_auth_refresh_exempt(url: &Url) -> bool {
    let p = url.path().trim_end_matches('/');
    p.starts_with("/v1/auth/refresh")
        || p.starts_with("/v1/auth/login")
        || p.starts_with("/v1/auth/register")
        || p.starts_with("/v1/auth/forgot-password")
        || p == "/v1/auth/.well-known/auth-config"
        || p == "/v1/auth/cli/device/authorize"
        || p == "/v1/auth/cli/device/token"
        || p == "/healthz"
        || p == "/readyz"
}

fn origin_from_url(url: &Url) -> String {
    match url.port() {
        Some(port) => format!(
            "{}://{}:{}",
            url.scheme(),
            url.host_str().unwrap_or(crate::gateway::DEFAULT_GATEWAY_HOST),
            port
        ),
        None => format!(
            "{}://{}",
            url.scheme(),
            url.host_str().unwrap_or(crate::gateway::DEFAULT_GATEWAY_HOST)
        ),
    }
}

fn refresh_gateway_url_for(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if crate::gateway::is_loopback_host(&host) || host.starts_with("auth.") {
        return origin_from_url(url);
    }
    let configured = crate::settings_store::load_settings_sync().gateway_url;
    let trimmed = configured.trim().trim_end_matches('/');
    if crate::gateway::is_http_or_https(trimmed) {
        trimmed.to_string()
    } else {
        crate::gateway::DEFAULT_GATEWAY_URL.to_string()
    }
}

pub(crate) fn is_stripped_proxy_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("host")
        || name.eq_ignore_ascii_case("content-length")
        || name.eq_ignore_ascii_case("authorization")
        || name.eq_ignore_ascii_case("x-imperal-surface")
        || name.eq_ignore_ascii_case("x-client-surface")
        || name.eq_ignore_ascii_case("x-surface")
        || name.eq_ignore_ascii_case("x-imperal-device-id")
        || name.eq_ignore_ascii_case("x-imperal-device-type")
        || name.eq_ignore_ascii_case("x-imperal-os-name")
        || name.eq_ignore_ascii_case("x-imperal-device-name")
        || name.eq_ignore_ascii_case("x-imperal-app-version")
        || name.eq_ignore_ascii_case("x-imperal-auth-protocol")
}

fn build_proxy_request(
    client: &Client,
    method: &Method,
    url: &Url,
    headers: &HashMap<String, String>,
    body_bytes: Option<&[u8]>,
) -> reqwest::RequestBuilder {
    let mut builder = client.request(method.clone(), url.clone());
    for (k, v) in headers {
        // Strip host, content-length, any caller-supplied Authorization header,
        // and canonical Imperal identity/surface headers (in parity with webbee-ios):
        // `crate::gateway::attach_standard_headers` is the sole authoritative
        // emitter of surface/device headers and Bearer tokens (prevents duplicates
        // or stale WebView surface tags leaking to the gateway).
        if is_stripped_proxy_header(k) {
            continue;
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    if let Some(bytes) = body_bytes {
        builder = builder.body(bytes.to_vec());
    }
    builder
}

pub use crate::gateway::desktop_user_agent;

#[tauri::command]
pub async fn gateway_http_request(req: GatewayHttpRequest) -> Result<GatewayHttpResponse, String> {
    let url = validate_gateway_url(&req.url)?;
    let method = Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {}", e))?;

    let client = crate::gateway::proxy_http_client()?;

    let decoded_body: Option<Vec<u8>> = if let Some(ref b64) = req.body_base64 {
        Some(crate::gateway::b64_decode(b64)?)
    } else {
        req.body.as_ref().map(|s| s.as_bytes().to_vec())
    };

    let resp = if is_auth_refresh_exempt(&url) {
        let lane = crate::gateway::classify_request_lane(method.as_str(), url.path());
        crate::gateway::attach_standard_headers(build_proxy_request(
            &client,
            &method,
            &url,
            &req.headers,
            decoded_body.as_deref(),
        ))
        .header("X-Imperal-Lane", lane.as_header_value())
        .send()
        .await
        .map_err(|e| {
            let detail = crate::gateway::format_reqwest_error(&e);
            crate::keychain::wait_log(&format!(
                "gateway_http_request exempt {} {} failed: {}",
                method,
                url.path(),
                detail
            ));
            format!("TRANSIENT: Gateway request failed: {}", detail)
        })?
    } else {
        let refresh_gw = refresh_gateway_url_for(&url);
        match crate::gateway::send_authed_strict(&refresh_gw, || {
            Ok(build_proxy_request(
                &client,
                &method,
                &url,
                &req.headers,
                decoded_body.as_deref(),
            ))
        })
        .await
        {
            Ok(r) => r,
            // Zero-Trust: NEVER send an unauthenticated request when refresh fails.
            // Confirmed AuthTerminal -> return synthetic 401 with explicit error_code so UI signs out cleanly.
            Err(crate::gateway::GatewayError::AuthTerminal(msg)) => {
                let mut resp_headers = HashMap::new();
                resp_headers.insert("content-type".to_string(), "application/json".to_string());
                let body = serde_json::json!({
                    "detail": {
                        "error": "auth_terminal",
                        "error_code": "auth_terminal",
                        "message": msg,
                    }
                })
                .to_string();
                return Ok(GatewayHttpResponse {
                    status: 401,
                    ok: false,
                    headers: resp_headers,
                    body: if req.response_base64 {
                        crate::gateway::b64_encode(body.as_bytes())
                    } else {
                        body
                    },
                    is_base64: req.response_base64,
                });
            }
            // Transient outage / keychain wait / 5xx / 429 -> surface as transport error, NEVER 401.
            Err(crate::gateway::GatewayError::Transient(msg)) => {
                return Err(format!("TRANSIENT: {}", msg));
            }
            Err(crate::gateway::GatewayError::Transport(e)) => {
                let detail = crate::gateway::format_reqwest_error(&e);
                return Err(format!("TRANSIENT: Gateway transport error: {}", detail));
            }
            Err(crate::gateway::GatewayError::Build(msg)) => {
                return Err(format!("Gateway request build error: {}", msg));
            }
        }
    };

    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let mut resp_headers = HashMap::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            resp_headers.insert(k.as_str().to_string(), s.to_string());
        }
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading gateway response: {}", e))?;

    if req.response_base64 {
        Ok(GatewayHttpResponse {
            status,
            ok,
            headers: resp_headers,
            body: crate::gateway::b64_encode(&raw_bytes),
            is_base64: true,
        })
    } else {
        Ok(GatewayHttpResponse {
            status,
            ok,
            headers: resp_headers,
            body: String::from_utf8_lossy(&raw_bytes).into_owned(),
            is_base64: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_imperal_https_and_loopback() {
        assert!(validate_gateway_url("https://auth.imperal.io/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://panel.imperal.io/api/health").is_ok());
        assert!(validate_gateway_url("http://127.0.0.1:8000/v1/auth/me").is_ok());
        assert!(validate_gateway_url("https://evil.example.com/v1/auth/me").is_err());
        assert!(validate_gateway_url("http://auth.imperal.io/v1/auth/me").is_err());
        assert!(validate_gateway_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn refresh_gateway_url_keeps_auth_origin_and_routes_other_imperal_hosts_to_auth_gateway() {
        let auth_url = Url::parse("https://auth.imperal.io/v1/billing/wallet").unwrap();
        assert_eq!(refresh_gateway_url_for(&auth_url), "https://auth.imperal.io");

        let local_url = Url::parse("http://127.0.0.1:8000/v1/auth/me").unwrap();
        assert_eq!(refresh_gateway_url_for(&local_url), "http://127.0.0.1:8000");

        let panel_url = Url::parse("https://panel.imperal.io/api/v1/something").unwrap();
        let resolved = refresh_gateway_url_for(&panel_url);
        assert!(
            resolved.starts_with("https://") || resolved.starts_with("http://"),
            "resolved refresh gateway should be a valid URL: {}",
            resolved
        );
        assert_ne!(resolved, "https://panel.imperal.io");
    }

    #[test]
    fn health_endpoints_are_exempt_from_jwt_refresh() {
        for path in [
            "https://auth.imperal.io/healthz",
            "https://auth.imperal.io/healthz/",
            "https://auth.imperal.io/readyz",
            "https://auth.imperal.io/readyz/",
        ] {
            let url = Url::parse(path).unwrap();
            assert!(is_auth_refresh_exempt(&url), "expected exempt: {}", path);
        }
        let authed = Url::parse("https://auth.imperal.io/v1/auth/me").unwrap();
        assert!(!is_auth_refresh_exempt(&authed));
    }

    #[test]
    fn device_approve_and_deny_are_not_exempt_from_jwt_refresh() {
        let approve = Url::parse("https://auth.imperal.io/v1/auth/cli/device/approve").unwrap();
        let deny = Url::parse("https://auth.imperal.io/v1/auth/cli/device/deny").unwrap();
        let authorize = Url::parse("https://auth.imperal.io/v1/auth/cli/device/authorize").unwrap();
        let token = Url::parse("https://auth.imperal.io/v1/auth/cli/device/token").unwrap();
        let recovery_send = Url::parse("https://auth.imperal.io/v1/auth/login/recovery/send").unwrap();
        let recovery_verify = Url::parse("https://auth.imperal.io/v1/auth/login/recovery/verify").unwrap();

        assert!(!is_auth_refresh_exempt(&approve));
        assert!(!is_auth_refresh_exempt(&deny));
        assert!(is_auth_refresh_exempt(&authorize));
        assert!(is_auth_refresh_exempt(&token));
        assert!(is_auth_refresh_exempt(&recovery_send));
        assert!(is_auth_refresh_exempt(&recovery_verify));
    }

    #[test]
    fn build_proxy_request_strips_canonical_identity_and_surface_headers() {
        let client = Client::new();
        let url = Url::parse("https://auth.imperal.io/v1/auth/me").unwrap();
        let mut headers = HashMap::new();
        for stripped in [
            "Host",
            "Content-Length",
            "Authorization",
            "X-Imperal-Surface",
            "X-Client-Surface",
            "X-Surface",
            "X-Imperal-Device-Id",
            "X-Imperal-Device-Type",
            "X-Imperal-OS-Name",
            "X-Imperal-Device-Name",
            "X-Imperal-App-Version",
            "X-Imperal-Auth-Protocol",
        ] {
            headers.insert(stripped.to_string(), "spoofed".to_string());
        }
        headers.insert("Accept".to_string(), "application/json".to_string());
        headers.insert("If-None-Match".to_string(), "W/\"abc\"".to_string());

        let req = build_proxy_request(&client, &Method::GET, &url, &headers, None)
            .build()
            .unwrap();
        let h = req.headers();
        for stripped in [
            "host",
            "content-length",
            "authorization",
            "x-imperal-surface",
            "x-client-surface",
            "x-surface",
            "x-imperal-device-id",
            "x-imperal-device-type",
            "x-imperal-os-name",
            "x-imperal-device-name",
            "x-imperal-app-version",
            "x-imperal-auth-protocol",
        ] {
            assert!(!h.contains_key(stripped), "header {} must be stripped", stripped);
        }
        assert_eq!(h.get("accept").and_then(|v| v.to_str().ok()), Some("application/json"));
        assert_eq!(h.get("if-none-match").and_then(|v| v.to_str().ok()), Some("W/\"abc\""));
    }
}
