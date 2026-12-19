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
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url};
use std::fmt;
use std::sync::OnceLock;
use std::time::Duration;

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

/// Validates a user-configured gateway or panel URL: any `https://` origin, or `http://` only on loopback.
pub fn validate_configured_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid gateway URL format".to_string())?;
    match parsed.scheme() {
        "https" => Ok(parsed),
        "http" => {
            if parsed.host_str().is_some_and(is_loopback_host) {
                Ok(parsed)
            } else {
                Err("HTTP gateway is only allowed for localhost or 127.0.0.1".to_string())
            }
        }
        _ => Err("Gateway URL must use https:// or local http://127.0.0.1".to_string()),
    }
}

/// Validates a strict Imperal gateway/panel request URL (`https://*.imperal.io` or loopback dev).
pub fn validate_imperal_gateway_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|e| format!("Invalid URL: {}", e))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?
        .to_ascii_lowercase();
    let is_imperal = is_imperal_host(&host);
    let is_loopback = is_loopback_host(&host);
    match parsed.scheme() {
        "https" if is_imperal || is_loopback => Ok(parsed),
        "http" if is_loopback => Ok(parsed),
        _ => Err(format!("Blocked non-gateway host or insecure scheme: {}", host)),
    }
}

/// Canonical User-Agent sent by every Rust HTTP client in Webbee Desktop / Mobile.
pub fn desktop_user_agent() -> String {
    format!(
        "ImperalDesktop/{} ({} {}; tauri)",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

/// Shared pooled HTTP client for standard Imperal gateway JSON calls (25s timeout).
pub fn http_client() -> Result<Client, String> {
    static SHARED_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = SHARED_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok(SHARED_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for long-lived SSE streams and idle pollers (no total timeout, 15s connect).
pub fn sse_http_client() -> Result<Client, String> {
    static SHARED_SSE_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = SHARED_SSE_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(Duration::from_secs(15))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(4)
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok(SHARED_SSE_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for low-latency voice requests (45s timeout, TCP_NODELAY).
pub fn voice_http_client() -> Result<Client, String> {
    static VOICE_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = VOICE_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = Client::builder()
        .user_agent(desktop_user_agent())
        .timeout(Duration::from_secs(45))
        .connect_timeout(Duration::from_secs(10))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_nodelay(true)
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok(VOICE_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for gateway HTTP proxy and voice STT requests (60s timeout).
pub fn proxy_http_client() -> Result<Client, String> {
    static PROXY_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = PROXY_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok(PROXY_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for file uploads and downloads (90s timeout).
pub fn upload_http_client() -> Result<Client, String> {
    static UPLOAD_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = UPLOAD_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(4)
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    Ok(UPLOAD_CLIENT.get_or_init(|| created).clone())
}

/// Builds an HTTP client with a custom total timeout and the canonical desktop User-Agent.
pub fn http_client_with_timeout(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))
}

/// Single cross-platform constant-memory streaming SHA-256 (FIPS 180-4) implementation
/// shared by desktop (`updater`, `workspace`, `tools_runner`) and mobile (`chat_files`).
pub struct StreamingSha256 {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Default for StreamingSha256 {
    fn default() -> Self {
        Self::new()
    }
}

impl StreamingSha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    pub fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }

        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
        self.h[4] = self.h[4].wrapping_add(e);
        self.h[5] = self.h[5].wrapping_add(f);
        self.h[6] = self.h[6].wrapping_add(g);
        self.h[7] = self.h[7].wrapping_add(h);
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = String::with_capacity(64);
        for word in self.h {
            out.push_str(&format!("{:08x}", word));
        }
        out
    }
}

/// Computes the lowercase SHA-256 hex digest of `data` using the single [`StreamingSha256`] implementation.
pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = StreamingSha256::new();
    hasher.update(data);
    hasher.finalize_hex()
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
