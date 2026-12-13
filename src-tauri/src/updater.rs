// Webbee Desktop — Mandatory Background Portable Self-Updater
//
// Variant A architecture (Telegram-style portable single-file/bundle self-update):
// - Hosts latest.json manifest + release binaries on GitHub Releases (imperalcloud/webbee-code-desktop).
// - Runs automatically in the background (cannot be disabled).
// - Streams download with constant-memory SHA-256 verification before staging.
// - Surfaces a single "Restart to update" action in the UI once verified and staged.
// - Atomically swaps the running Windows portable .exe, macOS .app bundle, or Linux AppImage
//   and relaunches immediately on user click.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use url::Url;

pub const DEFAULT_MANIFEST_URL: &str =
    "https://github.com/imperalcloud/webbee-code-desktop/releases/latest/download/latest.json";
pub const CURRENT_APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const INITIAL_CHECK_DELAY_SECS: u64 = 8;
const CHECK_INTERVAL_SECS: u64 = 15 * 60;
const ALLOWED_GITHUB_PREFIX: &str =
    "https://github.com/imperalcloud/webbee-code-desktop/releases/";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdatePhase {
    Idle,
    Checking,
    Downloading,
    Ready,
    Applying,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UpdateStatus {
    pub status: UpdatePhase,
    pub current_version: String,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            status: UpdatePhase::Idle,
            current_version: CURRENT_APP_VERSION.to_string(),
            available_version: None,
            notes: None,
            downloaded_bytes: 0,
            total_bytes: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformAsset {
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseManifest {
    pub version: String,
    #[serde(default)]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub platforms: HashMap<String, PlatformAsset>,
    /// installer files (.deb, .rpm, .msi, .dmg) by "<platform>-<format>"; a Linux system package updates from here
    #[serde(default)]
    pub installers: HashMap<String, PlatformAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StagedUpdateRecord {
    version: String,
    platform_key: String,
    sha256: String,
    artifact_path: String,
    notes: Option<String>,
}

struct UpdaterRuntimeState {
    status: UpdateStatus,
    staged: Option<StagedUpdateRecord>,
    in_flight: bool,
}

fn runtime_state() -> &'static Mutex<UpdaterRuntimeState> {
    static STATE: OnceLock<Mutex<UpdaterRuntimeState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(UpdaterRuntimeState {
            status: UpdateStatus::default(),
            staged: None,
            in_flight: false,
        })
    })
}

/// Canonical platform key matching the GitHub Actions release matrix & latest.json.
pub fn current_platform_key() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows-x86_64"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "windows-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "darwin-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "darwin-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "linux-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "linux-aarch64"
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
    )))]
    {
        "unknown"
    }
}

/// What this copy updates from: the platform key for the self-replacing builds (portable .exe, .app,
/// AppImage) or "<platform>-deb" / "<platform>-rpm" for a Linux system package (owner 12-13: every build must
/// update, the .deb only spun)
pub fn current_update_key() -> &'static str {
    static KEY: OnceLock<String> = OnceLock::new();
    KEY.get_or_init(|| match linux_package_format() {
        Some(format) => format!("{}-{}", current_platform_key(), format),
        None => current_platform_key().to_string(),
    })
}

/// "deb" or "rpm" when the system package manager owns the running binary; None for an AppImage and elsewhere
fn linux_package_format() -> Option<&'static str> {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("APPIMAGE").filter(|p| !p.is_empty()).is_some() {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        let owns = |tool: &str, flag: &str| {
            std::process::Command::new(tool)
                .arg(flag)
                .arg(&exe)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        };
        if owns("dpkg", "-S") {
            return Some("deb");
        }
        if owns("rpm", "-qf") {
            return Some("rpm");
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

fn package_format_of(update_key: &str) -> Option<&'static str> {
    if update_key.ends_with("-deb") {
        Some("deb")
    } else if update_key.ends_with("-rpm") {
        Some("rpm")
    } else {
        None
    }
}

/// Parses a SemVer string (with optional leading `v` and optional pre-release suffix)
/// into `(major, minor, patch)`.
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn extract_prerelease(raw: &str) -> Option<&str> {
    let trimmed = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let no_build = trimmed.split('+').next().unwrap_or(trimmed);
    no_build
        .split_once('-')
        .map(|(_, pre)| pre)
        .filter(|s| !s.is_empty())
}

/// Returns true strictly when `candidate` is newer than `current` (SemVer 2.0.0 precedence).
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    let (Some(c), Some(n)) = (parse_semver(current), parse_semver(candidate)) else {
        return false;
    };
    if n != c {
        return n > c;
    }
    match (extract_prerelease(current), extract_prerelease(candidate)) {
        (Some(_), None) => true,  // stable > pre-release of same version
        (None, Some(_)) => false, // pre-release < stable of same version
        (None, None) => false,
        (Some(cp), Some(np)) => np > cp,
    }
}

/// Strict release URL validation (no localhost).
pub fn validate_release_url(raw_url: &str) -> Result<(), String> {
    if is_allowed_download_url(raw_url, false) {
        Ok(())
    } else {
        Err(format!(
            "Untrusted update URL (must be HTTPS under {}): {}",
            ALLOWED_GITHUB_PREFIX, raw_url
        ))
    }
}

/// Validates that a download URL belongs to official Imperal GitHub Releases
/// (or localhost only when an explicit local test manifest URL override is active).
pub fn is_allowed_download_url(raw_url: &str, allow_localhost: bool) -> bool {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host_lc = host.to_ascii_lowercase();
    if allow_localhost
        && matches!(parsed.scheme(), "http" | "https")
        && matches!(host_lc.as_str(), "127.0.0.1" | "localhost")
    {
        return true;
    }
    if parsed.scheme() != "https" {
        return false;
    }
    if raw_url.trim().starts_with(ALLOWED_GITHUB_PREFIX) {
        return true;
    }
    matches!(
        host_lc.as_str(),
        "objects.githubusercontent.com" | "release-assets.githubusercontent.com"
    )
}

pub fn is_valid_sha256_hex(s: &str) -> bool {
    let trimmed = s.trim();
    trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Constant-memory streaming SHA-256 (FIPS 180-4) so 20-100 MB release artifacts
/// are verified without buffering the entire file in RAM.
pub struct StreamingSha256 {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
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

pub fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Failed to open file for SHA-256: {}", e))?;
    let mut hasher = StreamingSha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read file for SHA-256: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

pub fn updates_dir() -> Result<PathBuf, String> {
    let base = dirs::home_dir()
        .map(|h| h.join(".imperal").join("updates"))
        .or_else(|| dirs::cache_dir().map(|c| c.join("imperal-webbee").join("updates")))
        .ok_or_else(|| "Unable to resolve local updates directory".to_string())?;
    fs::create_dir_all(&base).map_err(|e| format!("Failed to create updates directory: {}", e))?;
    Ok(base)
}

fn staged_metadata_path() -> Result<PathBuf, String> {
    Ok(updates_dir()?.join("staged.json"))
}

pub fn update_log_path() -> Result<PathBuf, String> {
    Ok(updates_dir()?.join("last-update.log"))
}

pub fn last_update_error_path() -> Result<PathBuf, String> {
    Ok(updates_dir()?.join("last-error.txt"))
}

fn read_and_clear_last_update_error() -> Option<String> {
    let path = last_update_error_path().ok()?;
    let raw = fs::read_to_string(&path).ok()?;
    let _ = fs::remove_file(&path);
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(400).collect())
    }
}

fn clear_last_update_error() {
    if let Ok(path) = last_update_error_path() {
        let _ = fs::remove_file(path);
    }
}

fn save_staged_record(record: &StagedUpdateRecord) -> Result<(), String> {
    let path = staged_metadata_path()?;
    let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    let json = serde_json::to_string_pretty(record)
        .map_err(|e| format!("Failed to serialize staged update metadata: {}", e))?;
    fs::write(&tmp, json).map_err(|e| format!("Failed to write staged metadata temp file: {}", e))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit staged metadata: {}", e))?;
    Ok(())
}

fn load_staged_record() -> Option<StagedUpdateRecord> {
    let path = staged_metadata_path().ok()?;
    let raw = fs::read_to_string(&path).ok()?;
    serde_json::from_str::<StagedUpdateRecord>(&raw).ok()
}

fn clear_staged_record() {
    if let Ok(path) = staged_metadata_path() {
        let _ = fs::remove_file(path);
    }
}

fn staged_artifact_extension(platform_key: &str) -> &'static str {
    if let Some(format) = package_format_of(platform_key) {
        format
    } else if platform_key.starts_with("windows-") {
        "exe"
    } else if platform_key.starts_with("darwin-") {
        "app.tar.gz"
    } else {
        "AppImage"
    }
}

fn sanitize_version_for_filename(version: &str) -> String {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn should_download_manifest_version(current_version: &str, manifest_version: &str) -> bool {
    is_newer_version(current_version, manifest_version)
}

fn verify_staged_record_for(
    record: &StagedUpdateRecord,
    current_version: &str,
    expected_platform: &str,
) -> Result<PathBuf, String> {
    if record.platform_key != expected_platform {
        return Err("Staged update platform mismatch".to_string());
    }
    if !is_newer_version(current_version, &record.version) {
        return Err("Staged update is no longer newer than running version".to_string());
    }
    if !is_valid_sha256_hex(&record.sha256) {
        return Err("Staged update has invalid SHA-256 digest".to_string());
    }
    let artifact_path = PathBuf::from(&record.artifact_path);
    if !artifact_path.is_file() {
        return Err("Staged update binary is missing on disk".to_string());
    }
    let actual = sha256_file_hex(&artifact_path)?;
    if !actual.eq_ignore_ascii_case(record.sha256.trim()) {
        return Err(format!(
            "Staged update SHA-256 mismatch (expected {}, got {})",
            record.sha256, actual
        ));
    }
    Ok(artifact_path)
}

fn verify_staged_record_on_disk(record: &StagedUpdateRecord) -> Result<PathBuf, String> {
    verify_staged_record_for(record, CURRENT_APP_VERSION, current_update_key())
}

/// Cleans up leftover `.old` portable binary from a completed Windows update
/// and removes any obsolete staged artifacts from older versions.
pub fn cleanup_previous_update_artifacts() {
    #[cfg(target_os = "windows")]
    {
        if let Ok(exe) = std::env::current_exe() {
            let old_exe = PathBuf::from(format!("{}.old", exe.to_string_lossy()));
            if old_exe.exists() {
                let _ = fs::remove_file(&old_exe);
            }
        }
    }

    if let Some(record) = load_staged_record() {
        if !is_newer_version(CURRENT_APP_VERSION, &record.version)
            || record.platform_key != current_update_key()
        {
            let _ = fs::remove_file(&record.artifact_path);
            clear_staged_record();
        }
    }
}

fn set_and_emit_status(app: &AppHandle, next: UpdateStatus) {
    if let Ok(mut guard) = runtime_state().lock() {
        guard.status = next.clone();
    }
    let _ = app.emit("app-update-status", &next);
    // the menu-bar menu shows the version and the update line too (owner 12-13): redraw it on every change
    crate::tray::refresh_tray_menu(app);
}

pub(crate) fn current_status_snapshot() -> UpdateStatus {
    runtime_state()
        .lock()
        .map(|g| g.status.clone())
        .unwrap_or_default()
}

fn is_localhost_manifest_url(raw_url: &str) -> bool {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https")
        && parsed
            .host_str()
            .map(|h| matches!(h.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost"))
            .unwrap_or(false)
}

fn resolve_manifest_url() -> String {
    if let Ok(override_url) = std::env::var("WEBBEE_UPDATE_MANIFEST_URL") {
        let trimmed = override_url.trim();
        if !trimmed.is_empty() && is_allowed_download_url(trimmed, true) {
            return trimmed.to_string();
        }
    }
    DEFAULT_MANIFEST_URL.to_string()
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!(
            "WebbeeDesktop/{} ({})",
            CURRENT_APP_VERSION,
            current_platform_key()
        ))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed to initialize updater HTTP client: {}", e))
}

async fn download_and_verify_asset(
    app: &AppHandle,
    version: &str,
    notes: Option<String>,
    asset: &PlatformAsset,
    allow_localhost: bool,
) -> Result<StagedUpdateRecord, String> {
    if !is_allowed_download_url(&asset.url, allow_localhost) {
        return Err(format!(
            "Untrusted update URL (must be HTTPS under {}): {}",
            ALLOWED_GITHUB_PREFIX, asset.url
        ));
    }
    let expected_sha = asset.sha256.trim().to_ascii_lowercase();
    if !is_valid_sha256_hex(&expected_sha) {
        return Err("Manifest asset missing valid 64-char SHA-256 checksum".to_string());
    }

    let dir = updates_dir()?;
    let platform = current_update_key();
    let safe_ver = sanitize_version_for_filename(version);
    let ext = staged_artifact_extension(platform);
    let final_path = dir.join(format!("webbee-desktop-{}-{}.{}", safe_ver, platform, ext));
    let part_path = dir.join(format!(
        "webbee-desktop-{}-{}.{}.part",
        safe_ver, platform, ext
    ));

    // Reuse already-downloaded file if its SHA-256 already matches.
    if final_path.is_file() {
        if let Ok(existing_sha) = sha256_file_hex(&final_path) {
            if existing_sha.eq_ignore_ascii_case(&expected_sha) {
                let rec = StagedUpdateRecord {
                    version: version.to_string(),
                    platform_key: platform.to_string(),
                    sha256: expected_sha,
                    artifact_path: final_path.to_string_lossy().to_string(),
                    notes,
                };
                save_staged_record(&rec)?;
                return Ok(rec);
            }
        }
        let _ = fs::remove_file(&final_path);
    }

    let _ = fs::remove_file(&part_path);
    let client = build_http_client(300)?;
    let mut resp = client
        .get(&asset.url)
        .send()
        .await
        .map_err(|e| format!("Failed to download update artifact: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Update download failed with HTTP {}",
            resp.status().as_u16()
        ));
    }

    let total_bytes = resp.content_length().or(asset.size);
    let mut downloaded: u64 = 0;
    let mut last_emitted: u64 = 0;

    set_and_emit_status(
        app,
        UpdateStatus {
            status: UpdatePhase::Downloading,
            current_version: CURRENT_APP_VERSION.to_string(),
            available_version: Some(version.to_string()),
            notes: notes.clone(),
            downloaded_bytes: 0,
            total_bytes,
            error: None,
        },
    );

    let mut file = File::create(&part_path)
        .map_err(|e| format!("Failed to create staging artifact file: {}", e))?;
    let mut hasher = StreamingSha256::new();

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Update stream interrupted: {}", e))?
    {
        file.write_all(&chunk)
            .map_err(|e| format!("Failed writing update chunk: {}", e))?;
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        if downloaded.saturating_sub(last_emitted) >= 512 * 1024 {
            last_emitted = downloaded;
            set_and_emit_status(
                app,
                UpdateStatus {
                    status: UpdatePhase::Downloading,
                    current_version: CURRENT_APP_VERSION.to_string(),
                    available_version: Some(version.to_string()),
                    notes: notes.clone(),
                    downloaded_bytes: downloaded,
                    total_bytes,
                    error: None,
                },
            );
        }
    }

    file.sync_all()
        .map_err(|e| format!("Failed to flush staged update file: {}", e))?;
    drop(file);

    let actual_sha = hasher.finalize_hex();
    if !actual_sha.eq_ignore_ascii_case(&expected_sha) {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "Downloaded update failed SHA-256 verification (expected {}, got {})",
            expected_sha, actual_sha
        ));
    }

    #[cfg(unix)]
    if !platform.starts_with("darwin-") {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&part_path, fs::Permissions::from_mode(0o755));
    }

    fs::rename(&part_path, &final_path)
        .map_err(|e| format!("Failed to finalize staged update artifact: {}", e))?;

    let rec = StagedUpdateRecord {
        version: version.to_string(),
        platform_key: platform.to_string(),
        sha256: expected_sha,
        artifact_path: final_path.to_string_lossy().to_string(),
        notes,
    };
    save_staged_record(&rec)?;
    Ok(rec)
}

/// Mandatory single-flight check + background download + SHA-256 verification.
pub async fn check_and_stage_update(app: &AppHandle) -> UpdateStatus {
    {
        let mut guard = match runtime_state().lock() {
            Ok(g) => g,
            Err(_) => return current_status_snapshot(),
        };
        if guard.in_flight {
            return guard.status.clone();
        }
        guard.in_flight = true;
    }

    let result = check_and_stage_inner(app).await;

    if let Ok(mut guard) = runtime_state().lock() {
        guard.in_flight = false;
    }
    result
}

async fn check_and_stage_inner(app: &AppHandle) -> UpdateStatus {
    // 1. If a verified update is already staged on disk, promote to Ready right away.
    if let Some(existing) = load_staged_record() {
        if verify_staged_record_on_disk(&existing).is_ok() {
            if let Ok(mut guard) = runtime_state().lock() {
                guard.staged = Some(existing.clone());
            }
            let ready = UpdateStatus {
                status: UpdatePhase::Ready,
                current_version: CURRENT_APP_VERSION.to_string(),
                available_version: Some(existing.version.clone()),
                notes: existing.notes.clone(),
                downloaded_bytes: fs::metadata(&existing.artifact_path)
                    .map(|m| m.len())
                    .unwrap_or(0),
                total_bytes: fs::metadata(&existing.artifact_path).map(|m| m.len()).ok(),
                error: None,
            };
            set_and_emit_status(app, ready);
        } else {
            let _ = fs::remove_file(&existing.artifact_path);
            clear_staged_record();
        }
    }

    let manifest_url = resolve_manifest_url();
    let prev_staged = runtime_state()
        .lock()
        .ok()
        .and_then(|g| g.staged.clone());

    if prev_staged.is_none() {
        set_and_emit_status(
            app,
            UpdateStatus {
                status: UpdatePhase::Checking,
                current_version: CURRENT_APP_VERSION.to_string(),
                ..Default::default()
            },
        );
    }

    let client = match build_http_client(20) {
        Ok(c) => c,
        Err(err) => {
            if prev_staged.is_some() {
                return current_status_snapshot();
            }
            let status = UpdateStatus {
                status: UpdatePhase::Error,
                current_version: CURRENT_APP_VERSION.to_string(),
                error: Some(err),
                ..Default::default()
            };
            set_and_emit_status(app, status.clone());
            return status;
        }
    };

    let manifest: ReleaseManifest = match client.get(&manifest_url).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<ReleaseManifest>().await {
            Ok(m) => m,
            Err(e) => {
                if prev_staged.is_some() {
                    return current_status_snapshot();
                }
                let status = UpdateStatus {
                    status: UpdatePhase::Error,
                    current_version: CURRENT_APP_VERSION.to_string(),
                    error: Some(format!("Invalid release manifest JSON: {}", e)),
                    ..Default::default()
                };
                set_and_emit_status(app, status.clone());
                return status;
            }
        },
        Ok(resp) if resp.status().as_u16() == 404 => {
            // No release published yet — stay silently Idle.
            if prev_staged.is_some() {
                return current_status_snapshot();
            }
            let idle = UpdateStatus::default();
            set_and_emit_status(app, idle.clone());
            return idle;
        }
        Ok(resp) => {
            if prev_staged.is_some() {
                return current_status_snapshot();
            }
            let status = UpdateStatus {
                status: UpdatePhase::Error,
                current_version: CURRENT_APP_VERSION.to_string(),
                error: Some(format!(
                    "Release manifest check returned HTTP {}",
                    resp.status().as_u16()
                )),
                ..Default::default()
            };
            set_and_emit_status(app, status.clone());
            return status;
        }
        Err(_) => {
            // Offline or transient network error — keep Ready if already staged, else Idle quietly.
            if prev_staged.is_some() {
                return current_status_snapshot();
            }
            let idle = UpdateStatus::default();
            set_and_emit_status(app, idle.clone());
            return idle;
        }
    };

    let clean_version = manifest.version.trim().trim_start_matches(['v', 'V']).to_string();
    if !should_download_manifest_version(CURRENT_APP_VERSION, &clean_version) {
        if let Some(old) = prev_staged {
            let _ = fs::remove_file(&old.artifact_path);
            clear_staged_record();
            if let Ok(mut guard) = runtime_state().lock() {
                guard.staged = None;
            }
        }
        let idle = UpdateStatus::default();
        set_and_emit_status(app, idle.clone());
        return idle;
    }

    let platform = current_update_key();
    // a system package updates from its own installer file, everything else from the platform build
    let asset = if package_format_of(platform).is_some() {
        manifest.installers.get(platform)
    } else {
        manifest.platforms.get(platform)
    };
    let Some(asset) = asset else {
        // Release exists, but binary for this OS/arch is not uploaded yet.
        if prev_staged.is_some() {
            return current_status_snapshot();
        }
        let idle = UpdateStatus::default();
        set_and_emit_status(app, idle.clone());
        return idle;
    };

    // Already staged for this exact latest version & checksum?
    if let Some(ref staged) = prev_staged {
        if staged.version == clean_version
            && staged.sha256.eq_ignore_ascii_case(asset.sha256.trim())
            && verify_staged_record_on_disk(staged).is_ok()
        {
            return current_status_snapshot();
        }
    }

    let allow_localhost = is_localhost_manifest_url(&manifest_url);
    match download_and_verify_asset(
        app,
        &clean_version,
        manifest.notes.clone(),
        asset,
        allow_localhost,
    )
    .await
    {
        Ok(record) => {
            if let Some(ref old) = prev_staged {
                if old.artifact_path != record.artifact_path {
                    let _ = fs::remove_file(&old.artifact_path);
                }
            }
            let size = fs::metadata(&record.artifact_path).map(|m| m.len()).unwrap_or(0);
            if let Ok(mut guard) = runtime_state().lock() {
                guard.staged = Some(record.clone());
            }
            let ready = UpdateStatus {
                status: UpdatePhase::Ready,
                current_version: CURRENT_APP_VERSION.to_string(),
                available_version: Some(record.version),
                notes: record.notes,
                downloaded_bytes: size,
                total_bytes: Some(size),
                error: None,
            };
            set_and_emit_status(app, ready.clone());
            ready
        }
        Err(err) => {
            if prev_staged.is_some() {
                return current_status_snapshot();
            }
            let status = UpdateStatus {
                status: UpdatePhase::Error,
                current_version: CURRENT_APP_VERSION.to_string(),
                available_version: Some(clean_version),
                notes: manifest.notes,
                error: Some(err),
                ..Default::default()
            };
            set_and_emit_status(app, status.clone());
            status
        }
    }
}

pub fn resolve_macos_app_bundle(exe_path: &Path) -> Option<PathBuf> {
    // Standard macOS layout: <App>.app/Contents/MacOS/<binary>
    let macos_dir = exe_path.parent()?;
    if macos_dir.file_name().and_then(|s| s.to_str()) != Some("MacOS") {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return None;
    }
    let app_bundle = contents_dir.parent()?;
    if app_bundle.extension().and_then(|s| s.to_str()) == Some("app") {
        Some(app_bundle.to_path_buf())
    } else {
        None
    }
}

/// Detects macOS launch locations that cannot be updated in-place (Gatekeeper App Translocation
/// or running directly from a read-only mounted DMG under /Volumes/).
pub fn check_macos_bundle_updatable(target_app: &Path) -> Result<(), String> {
    let raw = target_app.to_string_lossy();
    if raw.contains("/AppTranslocation/") {
        return Err(
            "Webbee Desktop is running in macOS App Translocation (read-only). Move Webbee Desktop.app to /Applications and relaunch to enable automatic updates."
                .to_string(),
        );
    }
    if raw.starts_with("/Volumes/") {
        return Err(
            "Webbee Desktop is running directly from a mounted disk image (/Volumes). Drag Webbee Desktop.app into /Applications first."
                .to_string(),
        );
    }
    Ok(())
}

fn shell_quote(path: &Path) -> String {
    let s = path.to_string_lossy();
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub fn build_windows_update_script(
    pid: u32,
    staged_exe: &Path,
    current_exe: &Path,
    meta_path: &Path,
    script_path: &Path,
    log_path: &Path,
    error_path: &Path,
) -> String {
    format!(
        r#"$ErrorActionPreference = 'Continue'
$targetPid = {pid}
$src = {src}
$dst = {dst}
$meta = {meta}
$selfScript = {self_script}
$logFile = {log_file}
$errFile = {err_file}

function Write-UpdateLog([string]$msg) {{
    try {{
        $ts = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        Add-Content -LiteralPath $logFile -Value "[$ts] $msg" -Encoding UTF8 -ErrorAction SilentlyContinue
    }} catch {{}}
}}

Write-UpdateLog "Starting Windows update helper (pid=$targetPid, src=$src, dst=$dst)"

for ($i = 0; $i -lt 160; $i++) {{
    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) {{ break }}
    Start-Sleep -Milliseconds 250
}}
Start-Sleep -Milliseconds 400

$backup = "$dst.old"
$stagedLocal = "$dst.new"
$replaced = $false
$lastErr = ""

for ($attempt = 0; $attempt -lt 30; $attempt++) {{
    try {{
        if (-not (Test-Path -LiteralPath $src)) {{
            throw "Staged update binary missing: $src"
        }}
        if (Test-Path -LiteralPath $stagedLocal) {{
            Remove-Item -LiteralPath $stagedLocal -Force -ErrorAction SilentlyContinue
        }}
        # Copy-Item works across different volumes (e.g. C:\Users\... -> D:\...)
        Copy-Item -LiteralPath $src -Destination $stagedLocal -Force -ErrorAction Stop
        if (Test-Path -LiteralPath $backup) {{
            Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        }}
        if (Test-Path -LiteralPath $dst) {{
            Move-Item -LiteralPath $dst -Destination $backup -Force -ErrorAction Stop
        }}
        Move-Item -LiteralPath $stagedLocal -Destination $dst -Force -ErrorAction Stop
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $src -Force -ErrorAction SilentlyContinue
        $replaced = $true
        Write-UpdateLog "Swap succeeded on attempt $attempt"
        break
    }} catch {{
        $lastErr = $_.Exception.Message
        Write-UpdateLog "Attempt $attempt failed: $lastErr"
        if ((Test-Path -LiteralPath $backup) -and (-not (Test-Path -LiteralPath $dst))) {{
            Move-Item -LiteralPath $backup -Destination $dst -Force -ErrorAction SilentlyContinue
        }}
        if (Test-Path -LiteralPath $stagedLocal) {{
            Remove-Item -LiteralPath $stagedLocal -Force -ErrorAction SilentlyContinue
        }}
        if ($lastErr -match 'Access to the path|UnauthorizedAccess|denied') {{
            break
        }}
        Start-Sleep -Milliseconds 300
    }}
}}

if ((-not $replaced) -and ($lastErr -match 'Access to the path|UnauthorizedAccess|denied')) {{
    Write-UpdateLog "Attempting elevated swap via UAC for $dst"
    try {{
        $elevatedCmd = "& {{ `$ErrorActionPreference='Stop'; Copy-Item -LiteralPath '$($src -replace "'","''")' -Destination '$($stagedLocal -replace "'","''")' -Force; if (Test-Path -LiteralPath '$($backup -replace "'","''")') {{ Remove-Item -LiteralPath '$($backup -replace "'","''")' -Force -ErrorAction SilentlyContinue }}; Move-Item -LiteralPath '$($dst -replace "'","''")' -Destination '$($backup -replace "'","''")' -Force; Move-Item -LiteralPath '$($stagedLocal -replace "'","''")' -Destination '$($dst -replace "'","''")' -Force; Remove-Item -LiteralPath '$($backup -replace "'","''")' -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath '$($src -replace "'","''")' -Force -ErrorAction SilentlyContinue }}"
        $proc = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @("-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-Command",$elevatedCmd)
        if ($proc -and $proc.ExitCode -eq 0) {{
            $replaced = $true
            $lastErr = ""
            Write-UpdateLog "Elevated swap succeeded"
        }} else {{
            $lastErr = "Elevated update failed or was cancelled (exit=$($proc.ExitCode))"
            Write-UpdateLog $lastErr
        }}
    }} catch {{
        $lastErr = "Elevated update cancelled or failed: $($_.Exception.Message)"
        Write-UpdateLog $lastErr
    }}
}}

if ($replaced) {{
    Remove-Item -LiteralPath $meta -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue
}} else {{
    if (-not $lastErr) {{ $lastErr = "Could not replace $dst" }}
    try {{ Set-Content -LiteralPath $errFile -Value $lastErr -Encoding UTF8 -ErrorAction SilentlyContinue }} catch {{}}
    Write-UpdateLog "Update failed; relaunching previous binary. Error: $lastErr"
}}

try {{
    Start-Process -FilePath $dst -WorkingDirectory (Split-Path -Parent $dst) | Out-Null
    Write-UpdateLog "Relaunched $dst"
}} catch {{
    Write-UpdateLog "Failed to relaunch ${dst}: $($_.Exception.Message)"
}}

Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue
"#,
        pid = pid,
        src = ps_single_quote(&staged_exe.to_string_lossy()),
        dst = ps_single_quote(&current_exe.to_string_lossy()),
        meta = ps_single_quote(&meta_path.to_string_lossy()),
        self_script = ps_single_quote(&script_path.to_string_lossy()),
        log_file = ps_single_quote(&log_path.to_string_lossy()),
        err_file = ps_single_quote(&error_path.to_string_lossy()),
    )
}

pub fn build_macos_update_script(
    pid: u32,
    extracted_app: &Path,
    target_app: &Path,
    staged_archive: &Path,
    extract_dir: &Path,
    meta_path: &Path,
    script_path: &Path,
    log_path: &Path,
    error_path: &Path,
    relaunch_cmd: &str,
) -> String {
    format!(
        r#"#!/bin/sh
# Webbee Desktop macOS self-update helper — never aborts before relaunching the app.
set +e
PID={pid}
NEW_APP={new_app}
TARGET_APP={target_app}
STAGE_APP="${{TARGET_APP}}.new.{pid}"
BACKUP_APP="${{TARGET_APP}}.old.{pid}"
ARCHIVE={archive}
EXTRACT_DIR={extract_dir}
META={meta}
SELF_SCRIPT={self_script}
LOG_FILE={log_file}
ERR_FILE={err_file}
RELAUNCH_CMD={relaunch_cmd}

log() {{
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo now)" "$1" >> "$LOG_FILE" 2>/dev/null || true
}}

log "Starting macOS update helper (pid=$PID, target=$TARGET_APP, new=$NEW_APP)"

# Wait for the running app process to exit cleanly (up to 30s)
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 120 ]; then
    log "Timed out waiting for pid $PID to exit; continuing anyway"
    break
  fi
  sleep 0.25
done
sleep 0.3

REPLACED=0
LAST_ERR=""

if [ ! -d "$NEW_APP" ]; then
  LAST_ERR="Extracted update bundle is missing: $NEW_APP"
  log "$LAST_ERR"
else
  # Stage inside the same parent directory as TARGET_APP so mv is an atomic same-volume rename.
  rm -rf "$STAGE_APP" "$BACKUP_APP" 2>/dev/null || true
  if /usr/bin/ditto "$NEW_APP" "$STAGE_APP" >> "$LOG_FILE" 2>&1; then
    if mv "$TARGET_APP" "$BACKUP_APP" >> "$LOG_FILE" 2>&1; then
      if mv "$STAGE_APP" "$TARGET_APP" >> "$LOG_FILE" 2>&1; then
        rm -rf "$BACKUP_APP" 2>/dev/null || true
        REPLACED=1
        log "Atomic bundle swap succeeded"
      else
        LAST_ERR="Failed to move staged bundle into $TARGET_APP"
        log "$LAST_ERR — restoring backup"
        mv "$BACKUP_APP" "$TARGET_APP" >> "$LOG_FILE" 2>&1 || true
        rm -rf "$STAGE_APP" 2>/dev/null || true
      fi
    else
      LAST_ERR="Permission denied moving $TARGET_APP to backup"
      log "$LAST_ERR"
      rm -rf "$STAGE_APP" 2>/dev/null || true
    fi
  else
    LAST_ERR="Permission denied staging update next to $TARGET_APP"
    log "$LAST_ERR"
    rm -rf "$STAGE_APP" 2>/dev/null || true
  fi

  # Fallback: try direct in-place ditto if atomic rename failed (e.g. directory write restricted)
  if [ "$REPLACED" -eq 0 ] && [ -w "$TARGET_APP" ]; then
    log "Trying in-place ditto update into $TARGET_APP"
    if /usr/bin/ditto "$NEW_APP" "$TARGET_APP" >> "$LOG_FILE" 2>&1; then
      REPLACED=1
      LAST_ERR=""
      log "In-place ditto update succeeded"
    else
      LAST_ERR="In-place ditto update failed for $TARGET_APP"
      log "$LAST_ERR"
    fi
  fi

  # Fallback: request macOS administrator privileges via osascript when /Applications requires elevation
  if [ "$REPLACED" -eq 0 ] && [ -x /usr/bin/osascript ]; then
    log "Trying macOS administrator elevation via osascript"
    if /usr/bin/osascript - "$NEW_APP" "$TARGET_APP" "$STAGE_APP" "$BACKUP_APP" >> "$LOG_FILE" 2>&1 <<'APPLESCRIPT'
on run argv
  set newApp to item 1 of argv
  set targetApp to item 2 of argv
  set stageApp to item 3 of argv
  set backupApp to item 4 of argv
  set cmd to "rm -rf " & quoted form of stageApp & " " & quoted form of backupApp & " && /usr/bin/ditto " & quoted form of newApp & " " & quoted form of stageApp & " && mv " & quoted form of targetApp & " " & quoted form of backupApp & " && mv " & quoted form of stageApp & " " & quoted form of targetApp & " && rm -rf " & quoted form of backupApp
  do shell script cmd with administrator privileges
end run
APPLESCRIPT
    then
      REPLACED=1
      LAST_ERR=""
      log "Elevated macOS bundle swap succeeded"
    else
      LAST_ERR="macOS update could not replace $TARGET_APP (administrator permission required or cancelled)"
      log "$LAST_ERR"
    fi
  fi
fi

if [ "$REPLACED" -eq 1 ]; then
  /usr/bin/xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
  rm -f "$META" "$ARCHIVE" "$ERR_FILE" 2>/dev/null || true
  rm -rf "$EXTRACT_DIR" 2>/dev/null || true
  log "Cleaned up staged artifacts after successful update"
else
  if [ -z "$LAST_ERR" ]; then
    LAST_ERR="Could not replace $TARGET_APP"
  fi
  printf '%s\n' "$LAST_ERR" > "$ERR_FILE" 2>/dev/null || true
  rm -rf "$EXTRACT_DIR" 2>/dev/null || true
  log "Update did not complete; preserving staged archive and relaunching existing app. Error: $LAST_ERR"
fi

# Always relaunch the app so the user is never left with a closed window.
if [ -n "$RELAUNCH_CMD" ]; then
  "$RELAUNCH_CMD" "$TARGET_APP" >> "$LOG_FILE" 2>&1 || true
else
  if ! /usr/bin/open -n "$TARGET_APP" >> "$LOG_FILE" 2>&1; then
    log "open -n failed; falling back to open without -n"
    if ! /usr/bin/open "$TARGET_APP" >> "$LOG_FILE" 2>&1; then
      log "open failed; launching binary directly"
      BIN_PATH="$TARGET_APP/Contents/MacOS/webbee-code-desktop"
      if [ -x "$BIN_PATH" ]; then
        "$BIN_PATH" >/dev/null 2>&1 &
      fi
    fi
  fi
fi

log "Relaunch triggered; removing helper script"
rm -f "$SELF_SCRIPT" 2>/dev/null || true
"#,
        pid = pid,
        new_app = shell_quote(extracted_app),
        target_app = shell_quote(target_app),
        archive = shell_quote(staged_archive),
        extract_dir = shell_quote(extract_dir),
        meta = shell_quote(meta_path),
        self_script = shell_quote(script_path),
        log_file = shell_quote(log_path),
        err_file = shell_quote(error_path),
        relaunch_cmd = shell_quote(Path::new(relaunch_cmd)),
    )
}

pub fn build_linux_update_script(
    pid: u32,
    staged_path: &Path,
    target_path: &Path,
    meta_path: &Path,
    script_path: &Path,
    log_path: &Path,
    error_path: &Path,
) -> String {
    format!(
        r#"#!/bin/sh
set +e
PID={pid}
SRC={src}
DST={dst}
TMP_DST="${{DST}}.new.{pid}"
META={meta}
SELF_SCRIPT={self_script}
LOG_FILE={log_file}
ERR_FILE={err_file}

log() {{
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo now)" "$1" >> "$LOG_FILE" 2>/dev/null || true
}}

log "Starting Linux update helper (pid=$PID, src=$SRC, dst=$DST)"

i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 120 ]; then break; fi
  sleep 0.25
done
sleep 0.25

REPLACED=0
LAST_ERR=""
if cp -f "$SRC" "$TMP_DST" >> "$LOG_FILE" 2>&1 && chmod 0755 "$TMP_DST" >> "$LOG_FILE" 2>&1 && mv -f "$TMP_DST" "$DST" >> "$LOG_FILE" 2>&1; then
  REPLACED=1
  log "Linux binary swap succeeded"
else
  LAST_ERR="Failed to replace $DST (check file permissions or update via package manager)"
  log "$LAST_ERR"
  rm -f "$TMP_DST" 2>/dev/null || true
fi

if [ "$REPLACED" -eq 1 ]; then
  rm -f "$SRC" "$META" "$ERR_FILE" 2>/dev/null || true
else
  printf '%s\n' "$LAST_ERR" > "$ERR_FILE" 2>/dev/null || true
fi

nohup "$DST" >/dev/null 2>&1 &
rm -f "$SELF_SCRIPT" 2>/dev/null || true
"#,
        pid = pid,
        src = shell_quote(staged_path),
        dst = shell_quote(target_path),
        meta = shell_quote(meta_path),
        self_script = shell_quote(script_path),
        log_file = shell_quote(log_path),
        err_file = shell_quote(error_path),
    )
}

#[cfg(target_os = "windows")]
fn spawn_platform_swap_and_relaunch(record: &StagedUpdateRecord) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let current_exe =
        std::env::current_exe().map_err(|e| format!("Cannot resolve current executable: {}", e))?;
    let staged_exe = PathBuf::from(&record.artifact_path);
    let updates_root = updates_dir()?;
    let script_path = updates_root.join(format!("apply-update-{}.ps1", std::process::id()));
    let meta_path = staged_metadata_path()?;
    let log_path = update_log_path()?;
    let error_path = last_update_error_path()?;
    let pid = std::process::id();

    clear_last_update_error();

    let script = build_windows_update_script(
        pid,
        &staged_exe,
        &current_exe,
        &meta_path,
        &script_path,
        &log_path,
        &error_path,
    );

    fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write Windows updater helper script: {}", e))?;

    // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP (never combine with DETACHED_PROCESS).
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map_err(|e| format!("Failed to launch Windows updater helper: {}", e))?;

    Ok(())
}

#[cfg(target_os = "macos")]
fn spawn_platform_swap_and_relaunch(record: &StagedUpdateRecord) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;

    let current_exe =
        std::env::current_exe().map_err(|e| format!("Cannot resolve current executable: {}", e))?;
    let target_app = resolve_macos_app_bundle(&current_exe).ok_or_else(|| {
        "Self-update on macOS requires running from Webbee Desktop.app bundle".to_string()
    })?;
    check_macos_bundle_updatable(&target_app)?;

    let staged_archive = PathBuf::from(&record.artifact_path);
    let updates_root = updates_dir()?;
    let extract_dir = updates_root.join(format!("extract-{}", std::process::id()));
    if extract_dir.exists() {
        let _ = fs::remove_dir_all(&extract_dir);
    }
    fs::create_dir_all(&extract_dir)
        .map_err(|e| format!("Failed to create macOS extract dir: {}", e))?;

    let tar_status = std::process::Command::new("/usr/bin/tar")
        .args(["-xzf"])
        .arg(&staged_archive)
        .arg("-C")
        .arg(&extract_dir)
        .status()
        .map_err(|e| format!("Failed to run tar for macOS update archive: {}", e))?;
    if !tar_status.success() {
        let _ = fs::remove_dir_all(&extract_dir);
        return Err("Failed to extract macOS update archive".to_string());
    }

    let extracted_app = fs::read_dir(&extract_dir)
        .map_err(|e| format!("Failed to inspect extracted macOS update: {}", e))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().and_then(|s| s.to_str()) == Some("app") && p.join("Contents/MacOS").is_dir())
        .ok_or_else(|| {
            let _ = fs::remove_dir_all(&extract_dir);
            "Update archive does not contain a valid .app bundle".to_string()
        })?;

    let script_path = updates_root.join(format!("apply-update-{}.sh", std::process::id()));
    let meta_path = staged_metadata_path()?;
    let log_path = update_log_path()?;
    let error_path = last_update_error_path()?;
    let pid = std::process::id();

    clear_last_update_error();

    let script = build_macos_update_script(
        pid,
        &extracted_app,
        &target_app,
        &staged_archive,
        &extract_dir,
        &meta_path,
        &script_path,
        &log_path,
        &error_path,
        "",
    );

    fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write macOS updater helper script: {}", e))?;
    let _ = fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700));

    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.arg(&script_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // Detach into a new session so app.exit(0) / LaunchServices cannot terminate the helper.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch macOS updater helper: {}", e))?;

    Ok(())
}

#[cfg(target_os = "linux")]
fn spawn_platform_swap_and_relaunch(record: &StagedUpdateRecord) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;

    let target_path = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| std::env::current_exe().ok())
        .ok_or_else(|| "Cannot resolve running Linux executable / AppImage path".to_string())?;

    let staged_path = PathBuf::from(&record.artifact_path);
    let _ = fs::set_permissions(&staged_path, fs::Permissions::from_mode(0o755));

    let updates_root = updates_dir()?;
    let script_path = updates_root.join(format!("apply-update-{}.sh", std::process::id()));
    let meta_path = staged_metadata_path()?;
    let log_path = update_log_path()?;
    let error_path = last_update_error_path()?;
    let pid = std::process::id();

    clear_last_update_error();

    let script = build_linux_update_script(
        pid,
        &staged_path,
        &target_path,
        &meta_path,
        &script_path,
        &log_path,
        &error_path,
    );

    fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write Linux updater helper script: {}", e))?;
    let _ = fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700));

    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.arg(&script_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch Linux updater helper: {}", e))?;

    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn spawn_platform_swap_and_relaunch(_record: &StagedUpdateRecord) -> Result<(), String> {
    Err("Self-update is only supported on desktop platforms".to_string())
}

fn restore_or_cleanup_staged_on_startup(app: &AppHandle) {
    let prev_error = read_and_clear_last_update_error();
    let Some(record) = load_staged_record() else {
        if let Some(err) = prev_error {
            set_and_emit_status(
                app,
                UpdateStatus {
                    status: UpdatePhase::Error,
                    current_version: CURRENT_APP_VERSION.to_string(),
                    error: Some(err),
                    ..Default::default()
                },
            );
        }
        return;
    };
    if record.platform_key != current_update_key() || !is_newer_version(CURRENT_APP_VERSION, &record.version) {
        let _ = fs::remove_file(&record.artifact_path);
        clear_staged_record();
        return;
    }
    if verify_staged_record_on_disk(&record).is_ok() {
        let size = fs::metadata(&record.artifact_path).map(|m| m.len()).unwrap_or(0);
        if let Ok(mut guard) = runtime_state().lock() {
            guard.staged = Some(record.clone());
        }
        set_and_emit_status(
            app,
            UpdateStatus {
                status: UpdatePhase::Ready,
                current_version: CURRENT_APP_VERSION.to_string(),
                available_version: Some(record.version),
                notes: record.notes,
                downloaded_bytes: size,
                total_bytes: Some(size),
                error: prev_error,
            },
        );
    } else {
        let _ = fs::remove_file(&record.artifact_path);
        clear_staged_record();
    }
}

/// What the start does about updates (owner 12-13: the app opens already updated, the person presses at most one
/// button and only while working): "install" - a verified download waits on disk; "download" - a newer release is
/// out and its download has started; "none" - up to date, offline or the release list did not answer quickly.
#[derive(Debug, Clone, Serialize)]
pub struct LaunchUpdatePlan {
    pub action: String,
    pub version: Option<String>,
}

#[tauri::command]
pub async fn launch_update_plan(app: AppHandle) -> Result<LaunchUpdatePlan, String> {
    let plan = |action: &str, version: Option<String>| LaunchUpdatePlan { action: action.to_string(), version };
    let staged = runtime_state()
        .lock()
        .ok()
        .and_then(|g| g.staged.clone())
        .or_else(load_staged_record);
    if let Some(rec) = staged {
        if is_newer_version(CURRENT_APP_VERSION, &rec.version) && verify_staged_record_on_disk(&rec).is_ok() {
            if let Ok(mut guard) = runtime_state().lock() {
                guard.staged = Some(rec.clone());
            }
            return Ok(plan("install", Some(rec.version)));
        }
    }
    // a quick look at the release list; the download runs through the same single flight as the background loop
    let Ok(client) = build_http_client(6) else { return Ok(plan("none", None)) };
    let manifest = match client.get(resolve_manifest_url()).send().await {
        Ok(resp) if resp.status().is_success() => resp.json::<ReleaseManifest>().await.ok(),
        _ => None,
    };
    let Some(manifest) = manifest else { return Ok(plan("none", None)) };
    let version = manifest.version.trim().trim_start_matches(['v', 'V']).to_string();
    if !is_newer_version(CURRENT_APP_VERSION, &version) {
        return Ok(plan("none", None));
    }
    let key = current_update_key();
    let has_build = if package_format_of(key).is_some() {
        manifest.installers.contains_key(key)
    } else {
        manifest.platforms.contains_key(key)
    };
    if !has_build {
        return Ok(plan("none", None));
    }
    tauri::async_runtime::spawn(async move {
        let _ = check_and_stage_update(&app).await;
    });
    Ok(plan("download", Some(version)))
}

/// Starts the mandatory background update loop (cannot be disabled).
pub fn start_mandatory_background_updater(app: AppHandle) {
    cleanup_previous_update_artifacts();
    restore_or_cleanup_staged_on_startup(&app);

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(INITIAL_CHECK_DELAY_SECS)).await;
        loop {
            let _ = check_and_stage_update(&app).await;
            tokio::time::sleep(Duration::from_secs(CHECK_INTERVAL_SECS)).await;
        }
    });
}

/// The folder the running app is installed in (on macOS the folder holding Webbee Desktop.app).
fn install_dir() -> Option<std::path::PathBuf> {
    // an AppImage runs from a read-only mount (/tmp/.mount_*); the file that gets replaced is $APPIMAGE itself
    // (owner 12-13: the Linux update only spun - the check probed the read-only mount and refused)
    #[cfg(target_os = "linux")]
    {
        if let Some(img) = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).filter(|p| !p.as_os_str().is_empty()) {
            return img.parent().map(|p| p.to_path_buf());
        }
    }
    let exe = std::env::current_exe().ok()?;
    #[cfg(target_os = "macos")]
    {
        let mut p = exe.as_path();
        while let Some(parent) = p.parent() {
            if p.extension().map(|e| e == "app").unwrap_or(false) {
                return Some(parent.to_path_buf());
            }
            p = parent;
        }
    }
    exe.parent().map(|p| p.to_path_buf())
}

/// Can the update be written where the app lives? A test file is created and removed; no rights -> a plain
/// message before anything quits (the old updater found out only after quitting and left the old version).
pub fn install_dir_writable() -> Result<(), String> {
    // macOS and Windows helpers ask for administrator rights themselves (osascript / UAC) when the folder is
    // protected; only the Linux helper cannot, so only Linux is checked before quitting
    if !cfg!(target_os = "linux") {
        return Ok(());
    }
    let Some(dir) = install_dir() else { return Ok(()) };
    let probe = dir.join(format!(".webbee-update-probe-{}", std::process::id()));
    match fs::write(&probe, b"") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            Ok(())
        }
        Err(_) => Err(format!(
                "The update cannot be written to {} - no permission to write there. Move Webbee Desktop to a folder your account can write to (on a Mac: Applications) and try again; nothing was closed.",
                dir.display()
            )),
    }
}

#[tauri::command]
pub async fn get_update_status() -> Result<UpdateStatus, String> {
    Ok(current_status_snapshot())
}

#[tauri::command]
pub async fn check_for_updates_now(app: AppHandle) -> Result<UpdateStatus, String> {
    Ok(check_and_stage_update(&app).await)
}

#[tauri::command]
pub async fn restart_to_update(app: AppHandle) -> Result<(), String> {
    let record = runtime_state()
        .lock()
        .ok()
        .and_then(|g| g.staged.clone())
        .or_else(load_staged_record)
        .ok_or_else(|| "No verified update is currently staged".to_string())?;

    if !is_newer_version(CURRENT_APP_VERSION, &record.version) {
        clear_staged_record();
        return Err("Current version is already up to date".to_string());
    }

    verify_staged_record_on_disk(&record)?;

    // a .deb / .rpm copy is replaced by its own package, installed with the system password prompt while the
    // app is still open: a refusal or a failure leaves everything running
    if let Some(format) = package_format_of(&record.platform_key) {
        let exe = std::env::current_exe().map_err(|e| format!("Cannot find the running app: {}", e))?;
        set_and_emit_status(&app, applying_status(&record));
        let rec = record.clone();
        let result = tauri::async_runtime::spawn_blocking(move || install_linux_package(&rec, format))
            .await
            .map_err(|e| format!("The package install stopped: {}", e))
            .and_then(|r| r);
        if let Err(err) = result {
            set_and_emit_status(&app, ready_status(&record));
            return Err(err);
        }
        let _ = fs::remove_file(&record.artifact_path);
        clear_staged_record();
        if let Ok(mut guard) = runtime_state().lock() {
            guard.staged = None;
        }
        relaunch_after_exit(&exe)?;
        quit_for_update(&app);
        return Ok(());
    }

    // spec section 10.2: say it BEFORE quitting when the new version cannot be written where the app lives
    install_dir_writable()?;

    set_and_emit_status(&app, applying_status(&record));
    if let Err(err) = spawn_platform_swap_and_relaunch(&record) {
        set_and_emit_status(&app, ready_status(&record));
        return Err(err);
    }
    quit_for_update(&app);
    Ok(())
}

fn applying_status(record: &StagedUpdateRecord) -> UpdateStatus {
    let size = fs::metadata(&record.artifact_path).map(|m| m.len()).ok();
    UpdateStatus {
        status: UpdatePhase::Applying,
        current_version: CURRENT_APP_VERSION.to_string(),
        available_version: Some(record.version.clone()),
        notes: record.notes.clone(),
        downloaded_bytes: size.unwrap_or(0),
        total_bytes: size,
        error: None,
    }
}

fn ready_status(record: &StagedUpdateRecord) -> UpdateStatus {
    UpdateStatus { status: UpdatePhase::Ready, ..applying_status(record) }
}

/// Ends the app so the helper can swap and relaunch it; if a tray or a window keeps the app alive after exit
/// (seen on Linux), it is ended for sure
fn quit_for_update(app: &AppHandle) {
    crate::lifecycle::allow_exit();
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(2500));
        std::process::exit(0);
    });
    app.exit(0);
}

/// The root part of a package update. It runs on root's own copy: the copy is made into a fresh root-only
/// folder and its SHA-256 is checked there, so nothing the user account can touch is installed unchecked.
/// Exit 3 = the copy does not match the verified download.
pub fn linux_package_install_script() -> &'static str {
    r#"set -e
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cp -- "$1" "$d/pkg"
printf '%s  %s\n' "$2" "$d/pkg" | sha256sum -c --status || exit 3
if [ "$3" = deb ]; then dpkg -i "$d/pkg"; else rpm -U --replacepkgs "$d/pkg"; fi"#
}

/// Installs the staged .deb / .rpm through pkexec (the desktop's own password window)
#[cfg(target_os = "linux")]
fn install_linux_package(record: &StagedUpdateRecord, format: &str) -> Result<(), String> {
    let out = std::process::Command::new("pkexec")
        .arg("/bin/sh")
        .arg("-c")
        .arg(linux_package_install_script())
        .arg("webbee-update")
        .arg(&record.artifact_path)
        .arg(record.sha256.trim().to_ascii_lowercase())
        .arg(format)
        .stdin(std::process::Stdio::null())
        .output();
    let out = match out {
        Ok(o) => o,
        Err(_) => {
            return Err(format!(
                "Your system has no password window for installs (pkexec). Install the new version yourself: sudo {} - nothing was closed.",
                if format == "deb" { "apt install ./Webbee-Desktop-linux-x86_64.deb" } else { "dnf install ./Webbee-Desktop-linux-x86_64.rpm" }
            ))
        }
    };
    if let Ok(log) = update_log_path() {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(log) {
            let _ = writeln!(f, "package update {} exit {:?}", record.version, out.status.code());
            let _ = f.write_all(&out.stdout);
            let _ = f.write_all(&out.stderr);
        }
    }
    match out.status.code() {
        Some(0) => Ok(()),
        Some(126) => Err("The password window was closed, so the update was not installed - nothing was closed.".to_string()),
        Some(127) => Err("Your account is not allowed to install system packages - ask an administrator. Nothing was closed.".to_string()),
        Some(3) => Err("The downloaded package changed after it was checked, so it was not installed - nothing was closed.".to_string()),
        code => Err(format!(
            "The package manager could not install the update (code {}). Details: ~/.imperal/updates/last-update.log - nothing was closed.",
            code.map(|c| c.to_string()).unwrap_or_else(|| "none".to_string())
        )),
    }
}

#[cfg(not(target_os = "linux"))]
fn install_linux_package(_record: &StagedUpdateRecord, _format: &str) -> Result<(), String> {
    Err("System packages are updated only on Linux".to_string())
}

/// Starts the freshly installed app once this one has ended. The path is taken before the install: after it
/// Linux reports the running file as "(deleted)".
fn relaunch_after_exit(exe: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = std::process::Command::new("/bin/sh");
        cmd.arg("-c")
            .arg("i=0; while kill -0 \"$1\" 2>/dev/null && [ $i -lt 120 ]; do i=$((i+1)); sleep 0.25; done; exec \"$2\"")
            .arg("webbee-relaunch")
            .arg(std::process::id().to_string())
            .arg(exe)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        cmd.spawn().map_err(|e| format!("The update is installed, but the app could not restart itself: {} - open it again.", e))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = exe;
        Err("Relaunch after a package install is Linux only".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_linux_package_update_key() {
        assert_eq!(package_format_of("linux-x86_64-deb"), Some("deb"));
        assert_eq!(package_format_of("linux-x86_64-rpm"), Some("rpm"));
        assert_eq!(package_format_of("linux-x86_64"), None);
        assert_eq!(staged_artifact_extension("linux-x86_64-deb"), "deb");
        assert_eq!(staged_artifact_extension("linux-x86_64-rpm"), "rpm");
        assert_eq!(staged_artifact_extension("linux-x86_64"), "AppImage");
        let m: ReleaseManifest = serde_json::from_str(
            r#"{"version":"0.2.6","platforms":{"linux-x86_64":{"url":"u","sha256":"a"}},
               "installers":{"linux-x86_64-deb":{"platform":"linux-x86_64","format":"deb","url":"d","sha256":"b","size":1}}}"#,
        )
        .unwrap();
        assert_eq!(m.installers.get("linux-x86_64-deb").unwrap().url, "d");
    }

    #[test]
    fn test_linux_package_script_checks_root_copy() {
        let script = linux_package_install_script();
        let ok = std::process::Command::new("/bin/sh").arg("-n").arg("-c").arg(script).status().unwrap();
        assert!(ok.success());
        assert!(script.contains("sha256sum -c") && script.contains("mktemp -d"));
        // a copy that differs from the verified hash is refused with exit 3, nothing is installed
        let dir = std::env::temp_dir().join(format!("webbee-pkg-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let pkg = dir.join("p.deb");
        fs::write(&pkg, b"not the verified file").unwrap();
        let has_sha256sum = std::process::Command::new("sh").arg("-c").arg("command -v sha256sum").status().map(|s| s.success()).unwrap_or(false);
        if has_sha256sum {
            let st = std::process::Command::new("/bin/sh")
                .arg("-c").arg(script).arg("t").arg(&pkg).arg("0".repeat(64)).arg("none")
                .status().unwrap();
            assert_eq!(st.code(), Some(3));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer_version("0.2.0", "0.2.1"));
        assert!(is_newer_version("0.2.0", "v0.3.0"));
        assert!(is_newer_version("0.2.0", "1.0.0"));
        assert!(is_newer_version("0.2.0-beta.1", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(!is_newer_version("0.3.0", "0.2.9"));
        assert!(!is_newer_version("0.2.0", "0.2.0-rc.1"));
    }

    #[test]
    fn test_release_url_allowlist() {
        assert!(validate_release_url(
            "https://github.com/imperalcloud/webbee-code-desktop/releases/latest/download/latest.json"
        )
        .is_ok());
        assert!(validate_release_url(
            "https://github.com/imperalcloud/webbee-code-desktop/releases/download/v0.2.1/Webbee-Desktop-windows-x86_64.exe"
        )
        .is_ok());
        assert!(validate_release_url(
            "http://github.com/imperalcloud/webbee-code-desktop/releases/latest/download/latest.json"
        )
        .is_err());
        assert!(validate_release_url(
            "https://github.com/evil/webbee-code-desktop/releases/latest/download/latest.json"
        )
        .is_err());
        assert!(validate_release_url("https://example.com/latest.json").is_err());
    }

    #[test]
    fn test_streaming_sha256_matches_known_vectors() {
        let empty = StreamingSha256::new();
        assert_eq!(
            empty.finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );

        let mut hello = StreamingSha256::new();
        hello.update(b"hello ");
        hello.update(b"world");
        assert_eq!(
            hello.finalize_hex(),
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        );

        let big: Vec<u8> = (0..10_000).map(|i| (i % 251) as u8).collect();
        let mut s = StreamingSha256::new();
        for chunk in big.chunks(137) {
            s.update(chunk);
        }
        assert_eq!(s.finalize_hex(), crate::workspace::sha256_hex(&big));
    }

    #[test]
    fn test_resolve_macos_app_bundle_extracts_bundle_root() {
        let exe = PathBuf::from("/Applications/Webbee Desktop.app/Contents/MacOS/webbee-code-desktop");
        assert_eq!(
            resolve_macos_app_bundle(&exe),
            Some(PathBuf::from("/Applications/Webbee Desktop.app"))
        );
        let dev_exe = PathBuf::from("/Users/test/target/debug/webbee-code-desktop");
        assert_eq!(resolve_macos_app_bundle(&dev_exe), None);
    }

    #[test]
    fn test_is_valid_sha256_hex() {
        assert!(is_valid_sha256_hex(
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        ));
        assert!(!is_valid_sha256_hex("short"));
        assert!(!is_valid_sha256_hex(
            "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
        ));
    }

    #[test]
    fn test_should_download_manifest_version_argument_order() {
        // Regression test: running 0.2.1 must download 0.2.2, and never downgrade to 0.2.0 or re-download 0.2.1
        assert!(should_download_manifest_version("0.2.1", "0.2.2"));
        assert!(should_download_manifest_version("0.2.2", "0.2.3"));
        assert!(should_download_manifest_version("0.2.2", "v0.3.0"));
        assert!(!should_download_manifest_version("0.2.2", "0.2.2"));
        assert!(!should_download_manifest_version("0.2.2", "0.2.1"));
        assert!(!should_download_manifest_version("0.2.2", "0.2.0"));
    }

    #[test]
    fn test_verify_staged_record_for_accepts_newer_and_rejects_same_or_older() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "webbee-updater-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&tmp_dir).unwrap();
        let artifact = tmp_dir.join("webbee-desktop-0.2.3.app.tar.gz");
        fs::write(&artifact, b"verified-release-payload").unwrap();
        let digest = sha256_file_hex(&artifact).unwrap();

        let rec = StagedUpdateRecord {
            version: "0.2.3".to_string(),
            platform_key: "darwin-aarch64".to_string(),
            sha256: digest.clone(),
            artifact_path: artifact.to_string_lossy().to_string(),
            notes: Some("test".to_string()),
        };

        // Newer staged version passes verification
        assert_eq!(
            verify_staged_record_for(&rec, "0.2.2", "darwin-aarch64").unwrap(),
            artifact
        );
        // Same or older version is rejected
        assert!(verify_staged_record_for(&rec, "0.2.3", "darwin-aarch64").is_err());
        assert!(verify_staged_record_for(&rec, "0.2.4", "darwin-aarch64").is_err());
        // Platform mismatch is rejected
        assert!(verify_staged_record_for(&rec, "0.2.2", "windows-x86_64").is_err());
        // Checksum mismatch is rejected
        let mut bad_rec = rec.clone();
        bad_rec.sha256 = "0".repeat(64);
        assert!(verify_staged_record_for(&bad_rec, "0.2.2", "darwin-aarch64").is_err());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_localhost_manifest_override_policy() {
        assert!(is_localhost_manifest_url("http://127.0.0.1:8787/latest.json"));
        assert!(is_localhost_manifest_url("http://localhost:8787/latest.json"));
        assert!(!is_localhost_manifest_url(DEFAULT_MANIFEST_URL));
        assert!(is_allowed_download_url(
            "http://127.0.0.1:8787/Webbee-Desktop-darwin-aarch64.app.tar.gz",
            true
        ));
        assert!(!is_allowed_download_url(
            "http://127.0.0.1:8787/Webbee-Desktop-darwin-aarch64.app.tar.gz",
            false
        ));
        assert!(!is_allowed_download_url("https://evil.example.com/payload.exe", true));
    }
}
