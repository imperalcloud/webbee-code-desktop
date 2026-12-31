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

/// Format a `reqwest::Error` together with its underlying cause chain (DNS, TLS, proxy, timeout)
/// without leaking any tokens or request bodies.
pub fn format_reqwest_error(err: &reqwest::Error) -> String {
    use std::error::Error as _;
    let mut parts = vec![err.to_string()];
    let mut cur = err.source();
    let mut depth = 0;
    while let Some(src) = cur {
        let s = src.to_string();
        if !s.is_empty() && parts.last().map(|p| p.as_str()) != Some(s.as_str()) {
            parts.push(s);
        }
        cur = src.source();
        depth += 1;
        if depth >= 4 {
            break;
        }
    }
    parts.join(": ")
}

/// Build a `reqwest::Client` that uses both bundled WebPKI roots AND native OS root certificates
/// (supporting corporate/antivirus HTTPS CAs on Windows & macOS) plus OS system proxy settings.
/// If a host has a broken native certificate store that causes rustls native-root loading to fail,
/// automatically retries with bundled WebPKI roots only so HTTP never breaks completely.
fn build_resilient_client<F>(configure: F) -> Result<Client, String>
where
    F: Fn(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
{
    let primary = configure(Client::builder().user_agent(desktop_user_agent())).build();
    match primary {
        Ok(client) => Ok(client),
        Err(primary_err) => {
            crate::keychain::wait_log(&format!(
                "HTTP client build with native OS root certs failed ({}); falling back to bundled WebPKI roots",
                primary_err
            ));
            configure(
                Client::builder()
                    .user_agent(desktop_user_agent())
                    .tls_built_in_native_certs(false),
            )
            .build()
            .map_err(|fallback_err| {
                format!("HTTP client error: {} (fallback: {})", primary_err, fallback_err)
            })
        }
    }
}

/// Shared pooled HTTP client for standard Imperal gateway JSON calls (25s timeout).
pub fn http_client() -> Result<Client, String> {
    static SHARED_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = SHARED_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = build_resilient_client(|b| {
        b.connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(25))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .tcp_keepalive(Duration::from_secs(30))
    })?;
    Ok(SHARED_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for long-lived SSE streams and idle pollers (no total timeout, 15s connect).
pub fn sse_http_client() -> Result<Client, String> {
    static SHARED_SSE_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = SHARED_SSE_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = build_resilient_client(|b| {
        b.connect_timeout(Duration::from_secs(15))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4)
            .tcp_keepalive(Duration::from_secs(30))
    })?;
    Ok(SHARED_SSE_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for low-latency voice requests (45s timeout, TCP_NODELAY).
pub fn voice_http_client() -> Result<Client, String> {
    static VOICE_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = VOICE_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = build_resilient_client(|b| {
        b.timeout(Duration::from_secs(45))
            .connect_timeout(Duration::from_secs(10))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .tcp_nodelay(true)
    })?;
    Ok(VOICE_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for gateway HTTP proxy and voice STT requests (60s timeout).
pub fn proxy_http_client() -> Result<Client, String> {
    static PROXY_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = PROXY_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = build_resilient_client(|b| {
        b.connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .tcp_keepalive(Duration::from_secs(30))
    })?;
    Ok(PROXY_CLIENT.get_or_init(|| created).clone())
}

/// Shared pooled HTTP client for file uploads and downloads (90s timeout).
pub fn upload_http_client() -> Result<Client, String> {
    static UPLOAD_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = UPLOAD_CLIENT.get() {
        return Ok(c.clone());
    }
    let created = build_resilient_client(|b| {
        b.connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(90))
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4)
            .tcp_keepalive(Duration::from_secs(30))
    })?;
    Ok(UPLOAD_CLIENT.get_or_init(|| created).clone())
}

/// Builds an HTTP client with a custom total timeout and the canonical desktop User-Agent.
pub fn http_client_with_timeout(timeout_secs: u64) -> Result<Client, String> {
    build_resilient_client(|b| {
        b.connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(timeout_secs))
    })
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

/// Canonical surface identifier sent in `X-Imperal-Surface` across Rust modules.
pub fn runtime_surface() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        "ios"
    }
    #[cfg(target_os = "android")]
    {
        "android-phone"
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        "desktop"
    }
}

static ACTIVE_ACCOUNT: OnceLock<std::sync::RwLock<Option<String>>> = OnceLock::new();

fn active_account_cell() -> &'static std::sync::RwLock<Option<String>> {
    ACTIVE_ACCOUNT.get_or_init(|| std::sync::RwLock::new(None))
}

/// Optional active account context for multisession / shared-account requests (`X-Imperal-Account`).
/// Reads from runtime session context (or `IMPERAL_ACCOUNT` env override); never hardcoded.
pub fn active_account() -> Option<String> {
    if let Ok(guard) = active_account_cell().read() {
        if let Some(ref acc) = *guard {
            if !acc.trim().is_empty() {
                return Some(acc.clone());
            }
        }
    }
    std::env::var("IMPERAL_ACCOUNT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@' | ':')))
}

/// Set or clear the active account context used for `X-Imperal-Account`.
pub fn set_active_account(account: Option<String>) {
    let clean = account
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@' | ':')))
        .map(String::from);
    if let Ok(mut guard) = active_account_cell().write() {
        *guard = clean;
    }
}

/// Canonical client display name sent in `X-Client-Name` for gateway `live_agents.extract_client_meta`.
pub fn runtime_client_name() -> &'static str {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        "webbee-mobile"
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        "webbee-desktop"
    }
}

/// Sanitize a computer/host name into a safe visible-ASCII HTTP header value (max 120 chars).
/// macOS ComputerName often contains typographic apostrophes (U+2019), which would be rejected by HTTP headers.
pub(crate) fn sanitize_device_name_header(raw: &str) -> Option<String> {
    let normalized: String = raw
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02BC}' => '\'',
            '\u{201C}' | '\u{201D}' => '"',
            '\u{2013}' | '\u{2014}' => '-',
            _ => c,
        })
        .filter(|c| c.is_ascii_graphic() || *c == ' ')
        .collect();
    let trimmed = normalized.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = trimmed.chars().take(120).collect();
    if clipped.is_empty() {
        None
    } else {
        Some(clipped)
    }
}

pub(crate) fn device_name_header() -> Option<String> {
    #[cfg(desktop)]
    {
        crate::desktop::cached_device_name()
            .and_then(|s| sanitize_device_name_header(&s))
            .or_else(|| {
                crate::desktop::local_hostname().and_then(|s| sanitize_device_name_header(&s))
            })
    }
    #[cfg(not(desktop))]
    {
        None
    }
}

/// Canonical platform identifier matching Python `imperal_sdk.auth.session._canonical_platform`.
pub fn runtime_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        std::env::consts::OS
    }
}

pub(crate) fn host_name_header() -> Option<String> {
    #[cfg(desktop)]
    {
        crate::desktop::local_hostname().and_then(|s| sanitize_device_name_header(&s))
    }
    #[cfg(not(desktop))]
    {
        None
    }
}

pub(crate) fn machine_id_header() -> Option<String> {
    #[cfg(desktop)]
    {
        crate::desktop::local_machine_id().and_then(|s| sanitize_device_name_header(&s))
    }
    #[cfg(not(desktop))]
    {
        None
    }
}

/// Canonical 4-lane transport priority header (`X-Imperal-Lane`, Master Spec v1.1 §3.3 / §8.1).
/// Isolates Control Plane (auth, SSE, Stop, Consent) from Interactive (chat/billing),
/// Data Plane (File Bus uploads/downloads), and Background (prefetch/telemetry/polls).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestLane {
    Control = 0,
    Interactive = 1,
    Data = 2,
    Background = 3,
}

impl RequestLane {
    pub const fn as_header_value(self) -> &'static str {
        match self {
            RequestLane::Control => "0",
            RequestLane::Interactive => "1",
            RequestLane::Data => "2",
            RequestLane::Background => "3",
        }
    }
}

/// Deterministic 4-lane request classifier for Imperal Gateway paths.
/// Callers with explicit priority (e.g. `media_cache` background prefetch -> Lane 3)
/// may attach `X-Imperal-Lane` directly; otherwise `send_with_bearer` attaches this value.
pub fn classify_request_lane(method: &str, path: &str) -> RequestLane {
    let p = path.trim().to_ascii_lowercase();
    let m = method.trim().to_ascii_uppercase();

    // Lane 0 - Control Plane (never starved by media or polls)
    if p == "/healthz" || p == "/readyz" {
        return RequestLane::Control;
    }

    let Some(sub) = p.strip_prefix("/v1/") else {
        return RequestLane::Interactive;
    };

    if sub.starts_with("auth/")
        || sub == "events/stream"
        || sub.starts_with("hub/events")
        || sub.contains("/confirmations")
        || sub.ends_with("/stop")
        || sub.ends_with("/cancel")
        || sub.ends_with("/steer")
        || sub.ends_with("/pending-steer")
        || sub.ends_with("/poke")
        || sub.ends_with("/decide")
    {
        return RequestLane::Control;
    }

    // Lane 2 - Data Plane (File Bus & heavy binary transfers)
    if sub == "files" || sub.starts_with("files/") || sub.starts_with("media/") {
        return RequestLane::Data;
    }

    // Lane 3 - Background Plane (telemetry, analytics, audit, passive polling)
    if sub.starts_with("analytics")
        || sub.starts_with("telemetry")
        || sub.starts_with("audit")
        || sub.starts_with("notifications")
        || (m == "GET" && sub.starts_with("agents/live-sessions"))
    {
        return RequestLane::Background;
    }

    // Lane 1 - Interactive Plane (chat, conversations, rooms, billing, extensions, voice, shares)
    RequestLane::Interactive
}

/// Attach canonical Zero-Trust client identity and live-agents `viewer_device` headers
/// (`X-Imperal-Device-Id`, `X-Imperal-Machine-Id`, `X-Imperal-Host`, `X-Imperal-Device-Name`,
/// `X-Imperal-Surface`, `X-Imperal-Client`, `X-Imperal-Platform`, legacy aliases `X-Device-Id`,
/// `X-Surface`, `X-Client-Name`, `X-Device-Name`, and optional `X-Imperal-Account`)
/// to every gateway HTTP request.
pub fn attach_standard_headers(mut req: RequestBuilder) -> RequestBuilder {
    let dev_id = crate::keychain::device_id();
    let surface = runtime_surface();
    let client = runtime_client_name();
    req = req
        .header("X-Imperal-Device-Id", &dev_id)
        .header("X-Imperal-Surface", surface)
        .header("X-Imperal-Client", client)
        .header("X-Imperal-Platform", runtime_platform())
        .header("X-Device-Id", &dev_id)
        .header("X-Surface", surface)
        .header("X-Client-Name", client);
    if let Some(dev_name) = device_name_header() {
        req = req
            .header("X-Imperal-Device-Name", &dev_name)
            .header("X-Device-Name", dev_name);
    }
    if let Some(host) = host_name_header() {
        req = req.header("X-Imperal-Host", host);
    }
    if let Some(mid) = machine_id_header() {
        req = req.header("X-Imperal-Machine-Id", mid);
    }
    if let Some(acc) = active_account() {
        req = req.header("X-Imperal-Account", acc);
    }
    req
}

/// Dynamic auth discovery document from `GET /v1/auth/.well-known/auth-config` (`imperal-pq-auth-v1`).
/// Zero hardcoded PQ keys: fetched dynamically and cached in memory with TTL + graceful fallback when
/// the server has not rolled out the discovery endpoint yet.
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
pub struct AuthDiscoveryKem {
    #[serde(default)]
    pub alg: Option<String>,
    pub kid: String,
    pub x25519_pk_b64: String,
    pub mlkem768_pk_b64: String,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
pub struct AuthDiscoverySig {
    #[serde(default)]
    pub alg: Option<String>,
    #[serde(default)]
    pub supported: Vec<String>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, Default, PartialEq, Eq)]
pub struct AuthDiscoveryPq {
    #[serde(default)]
    pub kem: Option<AuthDiscoveryKem>,
    #[serde(default)]
    pub sig: Option<AuthDiscoverySig>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, Default, PartialEq)]
pub struct AuthDiscoveryConfig {
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub protocol_version: Option<String>,
    #[serde(default)]
    pub issuer: Option<String>,
    #[serde(default)]
    pub jwks_uri: Option<String>,
    #[serde(default)]
    pub access_ttl_s: Option<u64>,
    #[serde(default)]
    pub refresh_ttl_s: Option<u64>,
    #[serde(default)]
    pub refresh_grace_s: Option<u64>,
    #[serde(default)]
    pub terminal_refresh_codes: Vec<String>,
    #[serde(default)]
    pub retryable_refresh_codes: Vec<String>,
    #[serde(default)]
    pub pop_header: Option<String>,
    #[serde(default)]
    pub pop_protocol: Option<String>,
    #[serde(default)]
    pub pop_required: bool,
    #[serde(default)]
    pub pop_skew_seconds: Option<u64>,
    #[serde(default)]
    pub pop: Option<serde_json::Value>,
    #[serde(default)]
    pub pq_enabled: bool,
    #[serde(default)]
    pub pq_required: bool,
    #[serde(default)]
    pub supported_sig_algs: Vec<String>,
    #[serde(default)]
    pub supported_kem_algs: Vec<String>,
    #[serde(default)]
    pub kem_keys: Vec<AuthDiscoveryKem>,
    #[serde(default)]
    pub pairing: Option<serde_json::Value>,
    #[serde(default)]
    pub handoff: Option<serde_json::Value>,
    #[serde(default)]
    pub voice: Option<serde_json::Value>,
    #[serde(default)]
    pub refresh: Option<serde_json::Value>,
    /// Legacy nested format fallback.
    #[serde(default)]
    pub pq: Option<AuthDiscoveryPq>,
}

impl AuthDiscoveryConfig {
    /// Returns the preferred hybrid `X25519-MLKEM768` KEM key advertised by the gateway (flat `kem_keys`
    /// per wire contract U163, with fallback to legacy `pq.kem`).
    pub fn preferred_kem_key(&self) -> Option<&AuthDiscoveryKem> {
        self.kem_keys
            .iter()
            .find(|k| {
                k.alg
                    .as_deref()
                    .map(|a| a.eq_ignore_ascii_case(crate::device_key::HYBRID_KEM_ALG))
                    .unwrap_or(false)
            })
            .or_else(|| self.kem_keys.first())
            .or_else(|| self.pq.as_ref().and_then(|p| p.kem.as_ref()))
    }
}

struct CachedDiscovery {
    config: Option<AuthDiscoveryConfig>,
    expires_at: std::time::Instant,
}

const DISCOVERY_OK_TTL: Duration = Duration::from_secs(300);
const DISCOVERY_MISS_TTL: Duration = Duration::from_secs(60);

fn discovery_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, CachedDiscovery>> {
    static CACHE: OnceLock<std::sync::Mutex<std::collections::HashMap<String, CachedDiscovery>>> =
        OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Fetch (or return cached) gateway auth configuration from `GET {gateway_url}/v1/auth/.well-known/auth-config`.
/// Never fails hard: returns `None` when the gateway is older (404/405) or temporarily unreachable.
pub async fn fetch_auth_discovery(gateway_url: &str) -> Option<AuthDiscoveryConfig> {
    let base = gateway_url.trim().trim_end_matches('/').to_string();
    if !is_http_or_https(&base) {
        return None;
    }
    let now = std::time::Instant::now();
    if let Ok(guard) = discovery_cache().lock() {
        if let Some(entry) = guard.get(&base) {
            if entry.expires_at > now {
                return entry.config.clone();
            }
        }
    }

    let url = format!("{}/v1/auth/.well-known/auth-config", base);
    let parsed_cfg: Option<AuthDiscoveryConfig> = match http_client_with_timeout(5) {
        Ok(client) => match attach_standard_headers(client.get(&url).header("Accept", "application/json"))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => resp.json::<AuthDiscoveryConfig>().await.ok(),
            _ => None,
        },
        Err(_) => None,
    };

    let ttl = if parsed_cfg.is_some() {
        DISCOVERY_OK_TTL
    } else {
        DISCOVERY_MISS_TTL
    };
    if let Ok(mut guard) = discovery_cache().lock() {
        guard.insert(
            base,
            CachedDiscovery {
                config: parsed_cfg.clone(),
                expires_at: std::time::Instant::now() + ttl,
            },
        );
    }
    parsed_cfg
}

/// Optional Proof-of-Possession (`X-Imperal-Proof`) header for refresh and all authenticated requests
/// when an unlocked hybrid `ES256+ML-DSA-65` device key is available for the current account.
pub(crate) fn build_pop_header_for_request(
    user_id: Option<&str>,
    method: &str,
    url_or_path: &str,
    body: &[u8],
) -> Option<String> {
    let account = user_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(active_account)?;
    let path = Url::parse(url_or_path)
        .map(|u| u.path().to_string())
        .unwrap_or_else(|_| {
            url_or_path
                .trim()
                .split('?')
                .next()
                .unwrap_or("/")
                .to_string()
        });
    let dev_id = crate::keychain::device_id();
    crate::device_key::try_build_pop_header_for_account(&account, method, &path, body, &dev_id)
}

/// Optional PQ-hybrid KEM binding payload (`X25519-MLKEM768`) for `/v1/auth/refresh` and voice handshake
/// when gateway discovery (`GET /v1/auth/.well-known/auth-config`) advertises `kem_keys` (or legacy `pq.kem`).
/// Zero hardcoded keys; graceful `None` fallback if discovery is unavailable.
pub(crate) async fn maybe_pq_kem_binding(gateway_url: &str) -> Option<serde_json::Value> {
    let cfg = fetch_auth_discovery(gateway_url).await?;
    let kem = cfg.preferred_kem_key()?;
    let encap = crate::device_key::pq_kem_encapsulate(&kem.x25519_pk_b64, &kem.mlkem768_pk_b64).ok()?;
    Some(serde_json::json!({
        "alg": encap.alg,
        "kid": kem.kid,
        "ct_x25519_b64": encap.ct_x25519_b64,
        "ct_mlkem768_b64": encap.ct_mlkem768_b64,
    }))
}

/// Structured error from an authenticated gateway request.
/// Strictly separates confirmed terminal auth rejection (`AuthTerminal`) from temporary
/// network/keychain/5xx/429 outages (`Transient`) so outages NEVER log the user out.
#[derive(Debug)]
pub enum GatewayError {
    /// Confirmed terminal auth rejection (revoked/invalid refresh token or no stored credentials).
    AuthTerminal(String),
    /// Temporary error (network, timeout, DNS, 429, 5xx, KEYCHAIN_WAITING, KEYCHAIN_REFUSED, transient refresh failure).
    Transient(String),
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

    /// True ONLY for confirmed terminal auth rejection (never for transient refresh/keychain errors).
    pub fn is_auth_terminal(&self) -> bool {
        matches!(self, GatewayError::AuthTerminal(_))
    }

    /// Alias kept for existing callers: true ONLY on confirmed `AuthTerminal`.
    pub fn is_auth(&self) -> bool {
        self.is_auth_terminal()
    }

    pub fn is_transient(&self) -> bool {
        matches!(self, GatewayError::Transient(_) | GatewayError::Transport(_))
    }
}

impl fmt::Display for GatewayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GatewayError::AuthTerminal(msg) => write!(f, "{msg}"),
            GatewayError::Transient(msg) => write!(f, "{msg}"),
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
/// Also attaches canonical `X-Imperal-Proof` (when the account's hybrid `ES256+ML-DSA-65` device key
/// is unlocked in memory) over `METHOD`, `PATH` (no query), and raw `BODY_SHA256_HEX`.
async fn send_with_bearer(req: RequestBuilder, token: &str) -> Result<Response, reqwest::Error> {
    let mut req = attach_standard_headers(req).bearer_auth(token);
    if let Some(cloned) = req.try_clone() {
        if let Ok(built) = cloned.build() {
            let user_id = crate::keychain::jwt_user_id(token);
            let method = built.method().as_str();
            let path = built.url().path();
            let body_bytes = built.body().and_then(|b| b.as_bytes()).unwrap_or(&[]);
            if !built.headers().contains_key("x-imperal-lane") {
                req = req.header(
                    "X-Imperal-Lane",
                    classify_request_lane(method, path).as_header_value(),
                );
            }
            if let Some(pop) = build_pop_header_for_request(user_id.as_deref(), method, path, body_bytes) {
                req = req.header("X-Imperal-Proof", pop);
            }
        }
    }
    req.send().await
}

/// Obtain a valid access token from the single holder (`keychain.rs`), refreshing if near expiry.
/// Preserves the strict `RefreshError::Terminal` vs `RefreshError::Transient` classification.
async fn current_access_token(gateway_url: &str, force_refresh: bool) -> Result<String, GatewayError> {
    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() { DEFAULT_GATEWAY_URL } else { gw };
    let creds = crate::keychain::refresh_credentials_if_needed(gw, force_refresh)
        .await
        .map_err(|e| match e {
            crate::keychain::RefreshError::Terminal(msg) => GatewayError::AuthTerminal(msg),
            crate::keychain::RefreshError::Transient(msg) => GatewayError::Transient(msg),
        })?;
    let tok = creds.access_token.trim().to_string();
    if tok.is_empty() {
        return Err(GatewayError::AuthTerminal("Not signed in: empty access token".to_string()));
    }
    Ok(tok)
}

/// Force a proactive credential refresh via the single token holder (`keychain.rs`)
/// without exposing the access secret outside `gateway.rs` (preserves `single_token_path.rs`).
pub async fn force_refresh_session(gateway_url: Option<&str>) -> Result<(), String> {
    let gw = resolve_gateway_url(gateway_url).await;
    current_access_token(&gw, true)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Send an authenticated request to `gateway_url` with automatic 401 refresh + single retry.
///
/// Zero-Trust invariant: on HTTP 401, forces a refresh. If that refresh fails transiently
/// (network/5xx/429/keychain), returns `Err(GatewayError::Transient)` — NEVER a raw 401 `Response` —
/// so callers/UI never misinterpret a transient outage as a revoked session.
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
        match current_access_token(gateway_url, true).await {
            Ok(fresh) if fresh != token => {
                let retry_req = build_req().map_err(GatewayError::Build)?;
                return send_with_bearer(retry_req, &fresh)
                    .await
                    .map_err(GatewayError::Transport);
            }
            Ok(_) => {}
            Err(GatewayError::Transient(msg)) => return Err(GatewayError::Transient(msg)),
            Err(GatewayError::AuthTerminal(msg)) => return Err(GatewayError::AuthTerminal(msg)),
            Err(other) => return Err(other),
        }
    }

    Ok(resp)
}

/// Send an authenticated request with connect-error exponential backoff (0.4s, 1.2s, 3.6s + jitter)
/// and automatic 401 refresh + single retry. Uses the single `send_with_bearer` path.
/// On 401 with transient refresh failure, returns `Err(GatewayError::Transient)` (never raw 401).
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
        match current_access_token(gateway_url, true).await {
            Ok(fresh) if fresh != token => {
                return attempt_with_connect_retry(&fresh, &mut build_req).await;
            }
            Ok(_) => {}
            Err(GatewayError::Transient(msg)) => return Err(GatewayError::Transient(msg)),
            Err(GatewayError::AuthTerminal(msg)) => return Err(GatewayError::AuthTerminal(msg)),
            Err(other) => return Err(other),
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

/// Send an authenticated request through the single path — NEVER falls back to an anonymous
/// request on `Transient` or `AuthTerminal` errors (Zero-Trust invariant).
/// Public endpoints must be explicitly allowlisted as auth-exempt before calling this.
pub async fn send_authed_strict<F>(
    gateway_url: &str,
    build_req: F,
) -> Result<Response, GatewayError>
where
    F: FnMut() -> Result<RequestBuilder, String>,
{
    send_authed_raw(gateway_url, build_req).await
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
pub(crate) async fn fresh_token_for_local_rpc(gateway_url: &str, force_refresh: bool) -> Result<String, GatewayError> {
    current_access_token(gateway_url, force_refresh).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_discovery_parses_flat_well_known_contract_and_picks_hybrid_kem() {
        let json = serde_json::json!({
            "version": "1",
            "issuer": "https://auth.imperal.io",
            "jwks_uri": "https://auth.imperal.io/.well-known/jwks.json",
            "pop_header": "X-Imperal-Proof",
            "pop_protocol": "imperal-pop-v1",
            "pop_required": false,
            "pop_skew_seconds": 120,
            "pq_enabled": true,
            "pq_required": false,
            "supported_sig_algs": ["ES256+ML-DSA-65", "ES256"],
            "supported_kem_algs": ["X25519-MLKEM768", "X25519"],
            "kem_keys": [
                {
                    "kid": "kem-legacy",
                    "alg": "X25519",
                    "x25519_pk_b64": "AAAA",
                    "mlkem768_pk_b64": ""
                },
                {
                    "kid": "kem-pq-2026",
                    "alg": "X25519-MLKEM768",
                    "x25519_pk_b64": "BBBB",
                    "mlkem768_pk_b64": "CCCC"
                }
            ],
            "pairing": { "device_authorize": "/v1/auth/cli/device/authorize" },
            "voice": { "ws_path": "/v1/voice/live", "protocol": "imperal.voice.v1" },
            "refresh": { "path": "/v1/auth/refresh", "idempotent_grace_seconds": 30 }
        });

        let cfg: AuthDiscoveryConfig = serde_json::from_value(json).expect("parse AuthDiscoveryConfig");
        assert_eq!(cfg.pop_header.as_deref(), Some("X-Imperal-Proof"));
        assert_eq!(cfg.pop_protocol.as_deref(), Some("imperal-pop-v1"));
        assert_eq!(cfg.pop_skew_seconds, Some(120));
        assert!(cfg.pq_enabled);
        assert!(!cfg.pq_required);
        assert_eq!(cfg.supported_sig_algs, vec!["ES256+ML-DSA-65", "ES256"]);
        assert_eq!(cfg.supported_kem_algs, vec!["X25519-MLKEM768", "X25519"]);
        assert!(cfg.pairing.is_some());
        assert!(cfg.voice.is_some());
        assert!(cfg.refresh.is_some());

        let kem = cfg.preferred_kem_key().expect("preferred KEM key");
        assert_eq!(kem.kid, "kem-pq-2026");
        assert_eq!(kem.alg.as_deref(), Some("X25519-MLKEM768"));
        assert_eq!(kem.x25519_pk_b64, "BBBB");
        assert_eq!(kem.mlkem768_pk_b64, "CCCC");
    }

    #[test]
    fn auth_discovery_falls_back_to_legacy_nested_pq_kem() {
        let json = serde_json::json!({
            "pq": {
                "kem": {
                    "kid": "kem-nested",
                    "alg": "X25519-MLKEM768",
                    "x25519_pk_b64": "XXXX",
                    "mlkem768_pk_b64": "YYYY"
                }
            }
        });
        let cfg: AuthDiscoveryConfig = serde_json::from_value(json).expect("parse legacy AuthDiscoveryConfig");
        let kem = cfg.preferred_kem_key().expect("fallback nested KEM key");
        assert_eq!(kem.kid, "kem-nested");
    }

    #[test]
    fn gateway_error_strictly_separates_auth_terminal_from_transient() {
        let term = GatewayError::AuthTerminal("Session revoked".to_string());
        assert!(term.is_auth_terminal());
        assert!(term.is_auth());
        assert!(!term.is_transient());

        let transient = GatewayError::Transient("KEYCHAIN_WAITING".to_string());
        assert!(!transient.is_auth_terminal());
        assert!(!transient.is_auth());
        assert!(transient.is_transient());

        let build = GatewayError::Build("multipart error".to_string());
        assert!(!build.is_auth_terminal());
        assert!(!build.is_transient());
    }

    #[test]
    fn sanitize_device_name_header_strips_non_ascii_and_caps_length() {
        assert_eq!(
            sanitize_device_name_header("Val’s MacBook Pro\n\r"),
            Some("Val's MacBook Pro".to_string())
        );
        assert_eq!(sanitize_device_name_header("   \t  "), None);
        let long = "a".repeat(200);
        assert_eq!(sanitize_device_name_header(&long).unwrap().len(), 120);
    }

    #[test]
    fn auth_discovery_parses_v2_policy_fields_and_viewer_headers_build_cleanly() {
        let json = serde_json::json!({
            "protocol_version": "imperal-auth-v2",
            "access_ttl_s": 900,
            "refresh_ttl_s": 2592000,
            "refresh_grace_s": 30,
            "terminal_refresh_codes": ["invalid_grant", "rotated_beyond_grace"],
            "retryable_refresh_codes": ["refresh_in_progress", "claim_race_lost"],
            "pop": { "header": "X-Imperal-Proof", "protocol": "imperal-pop-v1" },
            "handoff": { "create": "/v1/auth/handoff", "redeem": "/v1/auth/handoff/redeem", "ttl_s": 60 }
        });
        let cfg: AuthDiscoveryConfig = serde_json::from_value(json).expect("parse v2 auth-config");
        assert_eq!(cfg.protocol_version.as_deref(), Some("imperal-auth-v2"));
        assert_eq!(cfg.refresh_grace_s, Some(30));
        assert_eq!(cfg.terminal_refresh_codes, vec!["invalid_grant", "rotated_beyond_grace"]);
        assert_eq!(cfg.retryable_refresh_codes, vec!["refresh_in_progress", "claim_race_lost"]);
        assert!(cfg.handoff.is_some());

        let client = reqwest::Client::new();
        let req = attach_standard_headers(client.get("https://auth.imperal.io/v1/agents/live-sessions"))
            .build()
            .expect("build request with viewer_device headers");
        let h = req.headers();
        assert!(h.contains_key("x-imperal-device-id"));
        assert_eq!(h.get("x-imperal-client").and_then(|v| v.to_str().ok()), Some(runtime_client_name()));
        assert_eq!(h.get("x-imperal-surface").and_then(|v| v.to_str().ok()), Some(runtime_surface()));
        assert_eq!(h.get("x-imperal-platform").and_then(|v| v.to_str().ok()), Some(runtime_platform()));
    }

    #[test]
    fn resilient_http_clients_build_cleanly_with_native_roots_and_system_proxy() {
        assert!(http_client().is_ok(), "http_client must build cleanly");
        assert!(proxy_http_client().is_ok(), "proxy_http_client must build cleanly");
        assert!(sse_http_client().is_ok(), "sse_http_client must build cleanly");
        assert!(voice_http_client().is_ok(), "voice_http_client must build cleanly");
        assert!(upload_http_client().is_ok(), "upload_http_client must build cleanly");
        assert!(http_client_with_timeout(15).is_ok(), "http_client_with_timeout must build cleanly");
    }

    #[test]
    fn format_reqwest_error_preserves_cause_chain() {
        let client = http_client_with_timeout(5).expect("client");
        let err = client
            .get("http://[invalid-host")
            .build()
            .expect_err("invalid URL must fail");
        let formatted = format_reqwest_error(&err);
        assert!(
            !formatted.trim().is_empty(),
            "formatted reqwest error must not be empty"
        );
    }

    #[test]
    fn classify_request_lane_assigns_canonical_four_lanes() {
        // Lane 0: Control Plane
        assert_eq!(classify_request_lane("POST", "/v1/auth/refresh"), RequestLane::Control);
        assert_eq!(classify_request_lane("GET", "/v1/events/stream"), RequestLane::Control);
        assert_eq!(classify_request_lane("POST", "/v1/agents/s1/stop"), RequestLane::Control);
        assert_eq!(classify_request_lane("POST", "/v1/agents/s1/steer"), RequestLane::Control);
        assert_eq!(classify_request_lane("POST", "/v1/agents/confirmations/c1/decide"), RequestLane::Control);
        assert_eq!(classify_request_lane("GET", "/healthz"), RequestLane::Control);
        assert_eq!(RequestLane::Control.as_header_value(), "0");

        // Lane 1: Interactive Plane
        assert_eq!(classify_request_lane("POST", "/v1/chat/send"), RequestLane::Interactive);
        assert_eq!(classify_request_lane("GET", "/v1/billing/payment-providers"), RequestLane::Interactive);
        assert_eq!(classify_request_lane("POST", "/v1/billing/topup"), RequestLane::Interactive);
        assert_eq!(classify_request_lane("POST", "/v1/extensions/notes/call"), RequestLane::Interactive);
        assert_eq!(RequestLane::Interactive.as_header_value(), "1");

        // Lane 2: Data Plane
        assert_eq!(classify_request_lane("GET", "/v1/files/file_123/content"), RequestLane::Data);
        assert_eq!(classify_request_lane("POST", "/v1/files/upload"), RequestLane::Data);
        assert_eq!(RequestLane::Data.as_header_value(), "2");

        // Lane 3: Background Plane
        assert_eq!(classify_request_lane("GET", "/v1/agents/live-sessions"), RequestLane::Background);
        assert_eq!(classify_request_lane("GET", "/v1/notifications/inbox"), RequestLane::Background);
        assert_eq!(classify_request_lane("POST", "/v1/telemetry/events"), RequestLane::Background);
        assert_eq!(RequestLane::Background.as_header_value(), "3");
    }
}
