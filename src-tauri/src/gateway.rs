//! Single authenticated gateway request path for Webbee Desktop (Rust).
//!
//! ARCHITECTURAL INVARIANTS (enforced by `tests/single_token_path.rs`):
//! 1. Single Token Holder: `crate::keychain` is the ONLY owner of access/refresh tokens.
//!    No caller outside `keychain.rs` caches a token or calls `refresh_credentials_if_needed`.
//! 2. Single Request Path: THIS module is the ONLY place in Rust that attaches a Bearer
//!    token to an HTTP request (one `.bearer_auth(` call in `send_with_bearer`).
//!
//! Every authenticated HTTP request to the Imperal gateway — from `http_proxy.rs` (Tauri
//! window), `rooms.rs`, `agent.rs`, `chat_files.rs`, `hub_events.rs`, `tray.rs`, and any
//! future module — goes through `send_authed*` here. On `401 Unauthorized`, this module
//! performs a single serialized refresh via `keychain::refresh_credentials_if_needed(gw, true)`
//! and retries once automatically.

use base64::Engine as _;
use reqwest::{RequestBuilder, Response, StatusCode};
use std::fmt;

/// Canonical root domain for Imperal Cloud services.
pub const IMPERAL_ROOT_DOMAIN: &str = "imperal.io";

/// Canonical default production Imperal gateway host.
pub const DEFAULT_GATEWAY_HOST: &str = "auth.imperal.io";

/// Canonical default production Imperal panel host.
pub const DEFAULT_PANEL_HOST: &str = "panel.imperal.io";

/// Default production Imperal gateway URL when no custom override is stored.
pub const DEFAULT_GATEWAY_URL: &str = "https://auth.imperal.io";

/// Default production Imperal panel URL when no custom override is stored.
pub const DEFAULT_PANEL_URL: &str = "https://panel.imperal.io";

/// Returns true if `host` is `imperal.io` or any subdomain of `imperal.io` (case-insensitive).
pub fn is_imperal_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    h == IMPERAL_ROOT_DOMAIN
        || (h.len() > IMPERAL_ROOT_DOMAIN.len()
            && h.ends_with(IMPERAL_ROOT_DOMAIN)
            && h.as_bytes()[h.len() - IMPERAL_ROOT_DOMAIN.len() - 1] == b'.')
}

/// Returns true if `host` is a local loopback address (`localhost`, `127.0.0.1`, `::1`).
pub fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']');
    h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1" || h == "::1"
}

/// Returns true if `raw` begins with an `http://` or `https://` scheme.
pub fn is_http_or_https(raw: &str) -> bool {
    raw.starts_with("http://") || raw.starts_with("https://")
}

/// Single shared standard Base64 encoder backed by the `base64` crate.
pub(crate) fn b64_encode(input: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(input)
}

/// Single shared Base64 decoder backed by the `base64` crate (accepts standard and URL-safe alphabets, ignoring whitespace and padding).
pub(crate) fn b64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut normalized = String::with_capacity(input.len());
    for ch in input.chars() {
        if ch.is_ascii_whitespace() || ch == '=' {
            continue;
        }
        match ch {
            '-' => normalized.push('+'),
            '_' => normalized.push('/'),
            _ => normalized.push(ch),
        }
    }
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(normalized.as_bytes())
        .map_err(|_| "Invalid base64 data".to_string())
}

/// Structured error from an authenticated gateway request.
#[derive(Debug)]
pub enum GatewayError {
    /// Missing credentials or token refresh failure.
    Auth(String),
    /// Caller's request builder closure returned an error (e.g. file/multipart error).
    Build(String),
    /// Network / HTTP transport error from `reqwest`.
    Transport(reqwest::Error),
}

impl GatewayError {
    pub fn is_timeout(&self) -> bool {
        matches!(self, GatewayError::Transport(e) if e.is_timeout())
    }

    pub fn is_connect(&self) -> bool {
        matches!(self, GatewayError::Transport(e) if e.is_connect())
    }

    pub fn is_auth(&self) -> bool {
        matches!(self, GatewayError::Auth(_))
    }
}

impl fmt::Display for GatewayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GatewayError::Auth(msg) => write!(f, "{msg}"),
            GatewayError::Build(msg) => write!(f, "{msg}"),
            GatewayError::Transport(err) => write!(f, "{err}"),
        }
    }
}

impl std::error::Error for GatewayError {}

impl From<GatewayError> for String {
    fn from(e: GatewayError) -> Self {
        e.to_string()
    }
}

/// Resolve the configured gateway base URL (without exposing any token).
pub async fn resolve_gateway_url(override_url: Option<&str>) -> String {
    if let Some(u) = override_url
        .map(str::trim)
        .filter(|s| is_http_or_https(s))
    {
        return u.trim_end_matches('/').to_string();
    }
    if let Ok(env_url) = std::env::var("IMPERAL_GATEWAY_URL") {
        let trimmed = env_url.trim().trim_end_matches('/');
        if is_http_or_https(trimmed) {
            return trimmed.to_string();
        }
    }
    let configured = crate::settings_store::load_settings_sync().gateway_url;
    let trimmed = configured.trim().trim_end_matches('/');
    if is_http_or_https(trimmed) {
        return trimmed.to_string();
    }
    if let Ok(creds) = crate::keychain::get_credentials().await {
        if let Some(api_url) = creds
            .api_url
            .as_deref()
            .map(str::trim)
            .filter(|s| is_http_or_https(s))
        {
            return api_url.trim_end_matches('/').to_string();
        }
    }
    DEFAULT_GATEWAY_URL.to_string()
}

/// Resolve the configured gateway base URL with no explicit override.
pub async fn gateway_base_url() -> String {
    resolve_gateway_url(None).await
}

/// THE ONLY PLACE IN THE ENTIRE RUST CODEBASE THAT ATTACHES A BEARER TOKEN TO AN HTTP REQUEST.
async fn send_with_bearer(req: RequestBuilder, token: &str) -> Result<Response, reqwest::Error> {
    req.bearer_auth(token).send().await
}

/// Obtain a valid access token from the single holder (`keychain.rs`), refreshing if near expiry.
async fn current_access_token(gateway_url: &str, force_refresh: bool) -> Result<String, GatewayError> {
    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() { DEFAULT_GATEWAY_URL } else { gw };
    let creds = crate::keychain::refresh_credentials_if_needed(gw, force_refresh)
        .await
        .map_err(|e| GatewayError::Auth(format!("Not signed in: {e}")))?;
    let tok = creds.access_token.trim().to_string();
    if tok.is_empty() {
        return Err(GatewayError::Auth("Not signed in: empty access token".to_string()));
    }
    Ok(tok)
}

/// Send an authenticated request to `gateway_url` with automatic 401 refresh + single retry.
///
/// The `build_req` closure may be invoked up to twice (initial attempt + 401 retry) so
/// non-cloneable request bodies (such as `multipart::Form`) can be rebuilt cleanly.
pub async fn send_authed_raw<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    let token = current_access_token(gateway_url, false).await?;
    let req = build_req().map_err(GatewayError::Build)?;
    let resp = send_with_bearer(req, &token)
        .await
        .map_err(GatewayError::Transport)?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        if let Ok(fresh) = current_access_token(gateway_url, true).await {
            if fresh != token {
                let retry_req = build_req().map_err(GatewayError::Build)?;
                return send_with_bearer(retry_req, &fresh)
                    .await
                    .map_err(GatewayError::Transport);
            }
        }
    }

    Ok(resp)
}

/// Send an authenticated request with connect-error exponential backoff (0.4s, 1.2s, 3.6s + jitter)
/// and automatic 401 refresh + single retry. Uses the single `send_with_bearer` path.
pub async fn send_authed_with_connect_retry<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    async fn attempt_with_connect_retry<F>(
        token: &str,
        build_req: &mut F,
    ) -> Result<Response, GatewayError>
    where
        F: FnMut() -> Result<RequestBuilder, String>,
    {
        let mut delay_ms: u64 = 400;
        let mut attempt = 0;
        loop {
            let req = build_req().map_err(GatewayError::Build)?;
            match send_with_bearer(req, token).await {
                Ok(r) => return Ok(r),
                Err(e) if e.is_connect() && attempt < 3 => {
                    let jitter =
                        (uuid::Uuid::new_v4().as_u128() % 1000) as u64 * delay_ms * 3 / 10 / 1000;
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms + jitter)).await;
                    delay_ms *= 3;
                    attempt += 1;
                }
                Err(e) => return Err(GatewayError::Transport(e)),
            }
        }
    }

    let token = current_access_token(gateway_url, false).await?;
    let resp = attempt_with_connect_retry(&token, &mut build_req).await?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        if let Ok(fresh) = current_access_token(gateway_url, true).await {
            if fresh != token {
                return attempt_with_connect_retry(&fresh, &mut build_req).await;
            }
        }
    }

    Ok(resp)
}

/// Convenience wrapper around [`send_authed_raw`] for infallible request builders (`FnMut() -> RequestBuilder`).
pub async fn send_authed_infallible<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> RequestBuilder,
{
    send_authed_raw(gateway_url, || Ok(build_req())).await
}

/// Convenience wrapper returning `Result<Response, String>` for an explicit `gateway_url`.
pub async fn send_authed_with_url<F>(
    gateway_url: &str,
    build_req: F,
) -> Result<Response, String>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    send_authed_raw(gateway_url, build_req)
        .await
        .map_err(|e| e.to_string())
}

/// Convenience wrapper that resolves the gateway URL (with an optional override)
/// and passes `&str` (base URL without trailing slash) to the request builder.
pub async fn send_authed_opt<F>(
    gateway_url: Option<&str>,
    mut build_req: F,
) -> Result<Response, String>
where
    F: FnMut(&str) -> Result<RequestBuilder, String>,
{
    let gw = resolve_gateway_url(gateway_url).await;
    send_authed_raw(&gw, || build_req(&gw))
        .await
        .map_err(|e| e.to_string())
}

/// Convenience wrapper that resolves the gateway URL automatically from settings/keychain
/// and passes `&str` (base URL without trailing slash) to the request builder.
pub async fn send_authed<F>(build_req: F) -> Result<Response, String>
where
    F: FnMut(&str) -> Result<RequestBuilder, String>,
{
    send_authed_opt(None, build_req).await
}

/// Convenience wrapper for infallible builders that also need the resolved gateway base URL.
pub async fn send_authed_url_infallible<F>(mut build_req: F) -> Result<Response, GatewayError>
where
    F: FnMut(&str) -> RequestBuilder,
{
    let gw = gateway_base_url().await;
    send_authed_raw(&gw, || Ok(build_req(&gw))).await
}

/// Send through the single authenticated path when credentials exist in keychain,
/// falling back to an unauthenticated request when signed out (used by `http_proxy.rs`).
pub async fn send_authed_or_anon<F>(
    gateway_url: &str,
    mut build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    match send_authed_raw(gateway_url, &mut build_req).await {
        Ok(resp) => Ok(resp),
        Err(GatewayError::Auth(_)) => {
            let req = build_req().map_err(GatewayError::Build)?;
            req.send().await.map_err(GatewayError::Transport)
        }
        Err(e) => Err(e),
    }
}

/// Check whether valid credentials exist (without exposing any token to callers).
pub async fn ensure_signed_in(gateway_url: &str) -> Result<(), String> {
    current_access_token(gateway_url, false)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Return the signed-in user's id from stored credentials/JWT without exposing any token.
pub async fn cached_user_id() -> Option<String> {
    crate::keychain::cached_user_id().await
}

/// Internal helper for child-process JSON-RPC authentication (e.g. `tools_runner.rs`)
/// that requires passing an auth header over local stdio without ever storing the token
/// in any struct or environment variable.
pub(crate) async fn fresh_token_for_local_rpc(gateway_url: &str, force_refresh: bool) -> Result<String, String> {
    current_access_token(gateway_url, force_refresh)
        .await
        .map_err(|e| e.to_string())
}
