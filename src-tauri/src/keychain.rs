// Webbee Desktop - its own sign-in (owner 12-13)
// Desktop: the sign-in is sealed (AES-256-GCM) in the app's own folder; the key sits in the OS key store, is made
// once and read once per run (one read for every caller, bounded). Token refreshes rewrite only the sealed file, so
// many agents refreshing never touch the key store.
// The terminal tools (webbee / imperal-mcp) keep their own ~/.imperal/credentials.json: the desktop reads it once to
// move an existing desktop sign-in over and never writes it. Each program has its own sign-in on this computer.
// Linux without a key store (no KWallet / GNOME Keyring): the key is kept next to the sealed file, 0600.
// Mobile (iOS/Android): the app sandbox data dir (0600), as before.
// Field names stay compatible with imperal-mcp: access_token, refresh_token, access_expires_at (f64), email, user_id

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

/// The window is told when a late key-store answer arrives: the start screen then opens by itself.
pub fn set_app_handle(app: tauri::AppHandle) {
    let _ = APP_HANDLE.set(app);
}

/// get_credentials says this while the OS key store waits for the person (the macOS "allow access" window).
pub const KEYCHAIN_WAITING: &str = "KEYCHAIN_WAITING";
/// get_credentials says this when the person refused the key store: the sealed sign-in stays closed.
pub const KEYCHAIN_REFUSED: &str = "KEYCHAIN_REFUSED";

/// Confirmed terminal error codes returned by `POST /v1/auth/refresh` (imperal-auth-v2 / imperal-sdk v6.19.0).
pub const TERMINAL_REFRESH_CODES: &[&str] = &[
    "invalid_grant",
    "revoked",
    "reuse_detected",
    "session_revoked",
    "token_revoked",
    "rotated_reuse_detected",
    "rotated_beyond_grace",
    "refresh_token_reused",
    "token_expired",
    "refresh_token_expired",
    "user_inactive",
    "account_disabled",
    "session_not_found",
    "invalid_refresh_token",
];

/// Canonical retryable refresh code returned with HTTP 409 when another process/device
/// holds the refresh claim (`claim_race_lost` -> `409 refresh_in_progress`).
pub const RETRYABLE_REFRESH_CODE: &str = "refresh_in_progress";
pub const RETRYABLE_REFRESH_CODES: &[&str] = &[RETRYABLE_REFRESH_CODE, "claim_race_lost"];

const MAX_REFRESH_CONFLICT_RETRIES: u32 = 3;
const MAX_REFRESH_RETRY_DELAY_MS: u64 = 5_000;

/// Structured error from credential loading or token refresh.
/// Distinguishes confirmed server-side session revocation (`Terminal`) from temporary
/// network/5xx/429/409/keychain failures (`Transient`) so transient outages NEVER log the user out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefreshError {
    /// Confirmed terminal auth rejection (revoked/invalid refresh token or no stored credentials).
    Terminal(String),
    /// Temporary error (network, timeout, DNS, 409 conflict, 429, 5xx, KEYCHAIN_WAITING, KEYCHAIN_REFUSED, transient I/O).
    Transient(String),
}

impl RefreshError {
    pub fn is_terminal(&self) -> bool {
        matches!(self, RefreshError::Terminal(_))
    }

    pub fn is_transient(&self) -> bool {
        matches!(self, RefreshError::Transient(_))
    }
}

impl std::fmt::Display for RefreshError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RefreshError::Terminal(msg) => write!(f, "{msg}"),
            RefreshError::Transient(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for RefreshError {}

fn extract_refresh_bool(val: &serde_json::Value, key: &str) -> Option<bool> {
    val.get(key)
        .and_then(|v| v.as_bool())
        .or_else(|| val.get("detail").and_then(|d| d.get(key)).and_then(|v| v.as_bool()))
}

/// Extract canonical server-directed refresh action (`"retry"` | `"reauth"`), checking top-level and `detail`.
fn extract_refresh_action(val: &serde_json::Value) -> Option<String> {
    val.get("action")
        .and_then(|v| v.as_str())
        .or_else(|| {
            val.get("detail")
                .and_then(|d| d.get("action"))
                .and_then(|v| v.as_str())
        })
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
}

fn extract_refresh_codes(val: &serde_json::Value) -> Vec<String> {
    let candidates = [
        val.get("error").and_then(|v| v.as_str()),
        val.get("error_code").and_then(|v| v.as_str()),
        val.get("code").and_then(|v| v.as_str()),
        val.get("reason").and_then(|v| v.as_str()),
        val.get("detail").and_then(|d| d.get("error")).and_then(|v| v.as_str()),
        val.get("detail").and_then(|d| d.get("error_code")).and_then(|v| v.as_str()),
        val.get("detail").and_then(|d| d.get("code")).and_then(|v| v.as_str()),
        val.get("detail").and_then(|d| d.get("reason")).and_then(|v| v.as_str()),
        val.get("detail").and_then(|v| v.as_str()),
    ];
    candidates
        .into_iter()
        .flatten()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Parse an HTTP `Retry-After` header value (seconds, integer or fractional) into milliseconds, capped at `MAX_REFRESH_RETRY_DELAY_MS`.
pub fn parse_retry_after_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(secs) = trimmed.parse::<f64>() {
        if secs.is_finite() && secs > 0.0 {
            let ms = (secs * 1000.0).round() as u64;
            if ms > 0 {
                return Some(ms.min(MAX_REFRESH_RETRY_DELAY_MS));
            }
        }
    }
    None
}

/// Returns true when a `/v1/auth/refresh` failure is transient / retryable (never logout).
/// Server-driven verdicts (`action: "retry" | "reauth"`, `retryable`, `terminal`) take precedence
/// over legacy fallback error codes.
pub fn is_retryable_refresh_response(status: u16, body: &str) -> bool {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let obj = parsed.as_ref().filter(|v| v.is_object());
    if let Some(val) = obj {
        match extract_refresh_action(val).as_deref() {
            Some("retry") => return true,
            Some("reauth") => return false,
            _ => {}
        }
        if extract_refresh_bool(val, "terminal") == Some(true) {
            return false;
        }
        if extract_refresh_bool(val, "retryable") == Some(true) {
            return true;
        }
        if extract_refresh_bool(val, "retryable") == Some(false) && status != 408 && status != 425 && status != 429 && status < 500 {
            return false;
        }
    }
    if matches!(status, 408 | 425 | 429) || status >= 500 {
        return true;
    }
    if status == 409 {
        let Some(val) = obj else {
            return true;
        };
        if extract_refresh_bool(val, "terminal") == Some(false) {
            return true;
        }
        let codes = extract_refresh_codes(val);
        if codes
            .iter()
            .any(|c| RETRYABLE_REFRESH_CODES.iter().any(|code| c == *code || c.contains(code)))
        {
            return true;
        }
    }
    false
}

/// True when the gateway reported a retryable refresh conflict / temporary throttle
/// (`409 refresh_in_progress`, `429`, `503`, or explicit `action: "retry"` / `retryable: true`)
/// that should be retried after `max(retry_after_ms, backoff_ms)` and a disk re-read of `session.sealed`.
pub fn is_refresh_conflict_retryable(status: u16, body: &str) -> bool {
    if matches!(status, 409 | 429 | 503) && is_retryable_refresh_response(status, body) {
        return true;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        if val.is_object() {
            match extract_refresh_action(&val).as_deref() {
                Some("retry") => return true,
                Some("reauth") => return false,
                _ => {}
            }
            if extract_refresh_bool(&val, "terminal") == Some(true) {
                return false;
            }
            if extract_refresh_bool(&val, "retryable") == Some(true) {
                return true;
            }
            let codes = extract_refresh_codes(&val);
            if codes
                .iter()
                .any(|c| RETRYABLE_REFRESH_CODES.iter().any(|code| c == *code))
            {
                return true;
            }
        }
    }
    false
}

fn refresh_conflict_backoff_ms(attempt: u32, jitter_seed: u64) -> u64 {
    let base = match attempt {
        0 => 180u64,
        1 => 420u64,
        _ => 850u64,
    };
    base + (jitter_seed % 151)
}

/// Compute the effective retry sleep delay honoring gateway `Retry-After` when present,
/// bounded by `MAX_REFRESH_RETRY_DELAY_MS` (~5s).
pub fn effective_refresh_retry_delay_ms(
    attempt: u32,
    jitter_seed: u64,
    retry_after_ms: Option<u64>,
) -> u64 {
    let backoff = refresh_conflict_backoff_ms(attempt, jitter_seed);
    retry_after_ms
        .map(|ra| ra.max(backoff))
        .unwrap_or(backoff)
        .min(MAX_REFRESH_RETRY_DELAY_MS)
}

/// Returns true ONLY when `POST /v1/auth/refresh` returned a confirmed terminal revocation verdict.
/// Precedence (server-driven first, fallback codes only for legacy gateways):
/// 1. HTTP 409, 429, 5xx are NEVER terminal.
/// 2. Explicit `action: "retry"`, `terminal: false`, or `retryable: true` is NEVER terminal.
/// 3. Explicit `action: "reauth"` or `terminal: true` (on 400/401/403) is ALWAYS terminal.
/// 4. Fallback for older responses without flags: code in `TERMINAL_REFRESH_CODES` on 400/401/403.
pub fn is_terminal_refresh_response(status: u16, body: &str) -> bool {
    if status != 400 && status != 401 && status != 403 {
        return false;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        match extract_refresh_action(&val).as_deref() {
            Some("retry") => return false,
            Some("reauth") => return true,
            _ => {}
        }
        if extract_refresh_bool(&val, "terminal") == Some(false)
            || extract_refresh_bool(&val, "retryable") == Some(true)
        {
            return false;
        }
        if extract_refresh_bool(&val, "terminal") == Some(true) {
            return true;
        }
        for cand in extract_refresh_codes(&val) {
            if TERMINAL_REFRESH_CODES
                .iter()
                .any(|code| cand == *code || cand.contains(code))
            {
                return true;
            }
        }
        return false;
    }
    let lower = body.to_ascii_lowercase();
    TERMINAL_REFRESH_CODES.iter().any(|code| lower.contains(code))
}

fn classify_load_error(err: String) -> RefreshError {
    if err.contains(KEYCHAIN_WAITING) || err.contains(KEYCHAIN_REFUSED) {
        RefreshError::Transient(err)
    } else {
        RefreshError::Transient(err)
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq)]
pub struct StoredCredentials {
    #[serde(rename = "access_token", alias = "token")]
    pub access_token: String,
    pub refresh_token: Option<String>,
    #[serde(default, alias = "expires_at")]
    pub access_expires_at: Option<f64>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub plan: Option<String>,
    pub plan_status: Option<String>,
    pub api_url: Option<String>,
}

/// Safe metadata snapshot of the stored sign-in returned to the WebView.
/// Raw `access_token` / `refresh_token` never cross the Rust -> JS IPC boundary.
#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq)]
pub struct SessionSummary {
    pub signed_in: bool,
    pub token_kind: Option<String>,
    pub email: Option<String>,
    pub user_id: Option<String>,
    pub nickname: Option<String>,
    pub plan: Option<String>,
    pub plan_status: Option<String>,
    pub api_url: Option<String>,
}

fn get_imperal_dir() -> Option<PathBuf> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        if let Some(dir) = APP_DATA_DIR.get() {
            return Some(dir.clone());
        }
        if let Some(dir) = dirs::data_local_dir() {
            return Some(dir.join("imperal"));
        }
        return dirs::home_dir().map(|h| h.join("Library").join("Application Support").join("imperal"));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        dirs::home_dir().map(|h| h.join(".imperal"))
    }
}

/// The terminal tools' file (on mobile: the app's own file in its sandbox).
fn get_legacy_credentials_path() -> Option<PathBuf> {
    get_imperal_dir().map(|d| d.join("credentials.json"))
}

/// One line per wait that ran out or store that was missing, in ~/.imperal/waits.log: on a computer where the start
/// once hung, the file says which store kept it waiting. Never holds a credential.
pub(crate) fn wait_log(line: &str) {
    static WRITE: Mutex<()> = Mutex::new(());
    let _one = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = get_imperal_dir().map(|d| d.join("waits.log")) else { return };
    if fs::metadata(&path).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = fs::remove_file(&path);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{} {}", now, line);
    }
}

/// Writes a file only this account can read (0600, folder 0700), replacing it in one step.
fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "no folder for the sign-in".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    let tmp = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("store"),
        std::process::id()
    ));
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    options.mode(0o600);
    let result = options
        .open(&tmp)
        .and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all()))
        .and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

fn has_token(c: &StoredCredentials) -> bool {
    !c.access_token.trim().is_empty() || c.refresh_token.as_deref().map(str::trim).map(|s| !s.is_empty()).unwrap_or(false)
}

// ---------------------------------------------------------------------------------------------------------------
// The sealed store (desktop)
// ---------------------------------------------------------------------------------------------------------------

const SEALED_FILE: &str = "session.sealed";
const SESSION_LOCK_FILE: &str = "session.lock";
const DEVICE_ID_FILE: &str = "device.id";
/// Set after the one-time move from the old stores and after every sign-out: from then on the old stores are never
/// read again, so a sign-out cannot be undone by an old copy (security review 12-13).
const MIGRATED_MARK: &str = "migrated";

/// Stable per-installation device identifier persisted in the app's own folder (0600).
/// Sent in `X-Imperal-Device-Id` and in `POST /v1/auth/refresh` for idempotent single-chain rotation.
pub fn device_id() -> String {
    static DEVICE_ID: OnceLock<String> = OnceLock::new();
    DEVICE_ID
        .get_or_init(|| {
            let path = store_dir()
                .or_else(get_imperal_dir)
                .map(|d| d.join(DEVICE_ID_FILE));
            if let Some(ref p) = path {
                if let Ok(raw) = fs::read_to_string(p) {
                    let trimmed = raw.trim();
                    if trimmed.len() >= 12
                        && trimmed.len() <= 64
                        && trimmed
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                    {
                        return trimmed.to_string();
                    }
                }
            }
            let generated = format!("wdv2-{}", uuid::Uuid::new_v4().simple());
            if let Some(ref p) = path {
                let _ = write_private(p, generated.as_bytes());
            }
            generated
        })
        .clone()
}

fn session_lock_path() -> Option<PathBuf> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        get_imperal_dir().map(|d| d.join(SESSION_LOCK_FILE))
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        store_dir().map(|d| d.join(SESSION_LOCK_FILE))
    }
}

/// Cross-process exclusive file lock (`flock` on Unix/macOS/Linux/iOS, `LockFileEx` on Windows)
/// around `session.lock` next to `session.sealed` so parallel windows/processes never race on refresh.
pub(crate) struct SessionFileLock {
    file: fs::File,
}

impl SessionFileLock {
    pub(crate) fn acquire_at(lock_path: &Path) -> Result<Self, String> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create lock dir: {}", e))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }
        }
        let mut opts = OpenOptions::new();
        opts.read(true).write(true).create(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let file = opts
            .open(lock_path)
            .map_err(|e| format!("Failed to open session lock file: {}", e))?;

        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let fd = file.as_raw_fd();
            loop {
                let rc = unsafe { libc::flock(fd, libc::LOCK_EX) };
                if rc == 0 {
                    break;
                }
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(format!("Failed to acquire flock on session lock: {}", err));
            }
        }

        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            const LOCKFILE_EXCLUSIVE_LOCK: u32 = 0x0000_0002;
            #[repr(C)]
            struct Overlapped {
                internal: usize,
                internal_high: usize,
                offset: u32,
                offset_high: u32,
                h_event: *mut core::ffi::c_void,
            }
            extern "system" {
                fn LockFileEx(
                    h_file: *mut core::ffi::c_void,
                    dw_flags: u32,
                    dw_reserved: u32,
                    n_number_of_bytes_to_lock_low: u32,
                    n_number_of_bytes_to_lock_high: u32,
                    lp_overlapped: *mut Overlapped,
                ) -> i32;
            }
            let mut ov = Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: core::ptr::null_mut(),
            };
            let ok = unsafe {
                LockFileEx(
                    file.as_raw_handle(),
                    LOCKFILE_EXCLUSIVE_LOCK,
                    0,
                    1,
                    0,
                    &mut ov,
                )
            };
            if ok == 0 {
                return Err(format!(
                    "Failed to acquire Windows LockFileEx: {}",
                    std::io::Error::last_os_error()
                ));
            }
        }

        Ok(Self { file })
    }

    pub(crate) fn acquire_default() -> Result<Self, String> {
        let path = session_lock_path().ok_or_else(|| "no folder for session lock".to_string())?;
        Self::acquire_at(&path)
    }
}

impl Drop for SessionFileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            unsafe {
                libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            #[repr(C)]
            struct Overlapped {
                internal: usize,
                internal_high: usize,
                offset: u32,
                offset_high: u32,
                h_event: *mut core::ffi::c_void,
            }
            extern "system" {
                fn UnlockFileEx(
                    h_file: *mut core::ffi::c_void,
                    dw_reserved: u32,
                    n_number_of_bytes_to_unlock_low: u32,
                    n_number_of_bytes_to_unlock_high: u32,
                    lp_overlapped: *mut Overlapped,
                ) -> i32;
            }
            let mut ov = Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: core::ptr::null_mut(),
            };
            unsafe {
                UnlockFileEx(self.file.as_raw_handle(), 0, 1, 0, &mut ov);
            }
        }
    }
}

fn mark_migrated(dir: &Path) {
    let _ = write_private(&dir.join(MIGRATED_MARK), b"1");
}
const SEAL_AAD: &[u8] = b"webbee-desktop-session-v1";
const POP_SEED_AAD: &[u8] = b"webbee-desktop-pop-seed-v1";
const POP_LOCK_FILE: &str = "pop.lock";

fn seal_with_aad(key: &[u8; 32], aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    use rand_core::RngCore;
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let mut nonce = [0u8; 12];
    rand_core::OsRng.fill_bytes(&mut nonce);
    let sealed = cipher
        .encrypt(aes_gcm::Nonce::from_slice(&nonce), Payload { msg: plain, aad })
        .map_err(|_| "the secret could not be sealed".to_string())?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&sealed);
    Ok(out)
}

fn open_with_aad(key: &[u8; 32], aad: &[u8], blob: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    if blob.len() < 12 + 16 {
        return Err("the sealed secret is too short".to_string());
    }
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    cipher
        .decrypt(aes_gcm::Nonce::from_slice(&blob[..12]), Payload { msg: &blob[12..], aad })
        .map_err(|_| "the sealed secret does not open with this key".to_string())
}

/// AES-256-GCM: a fresh 12-byte nonce, then the ciphertext with its tag. Anything changed in the file fails to open.
pub(crate) fn seal(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>, String> {
    seal_with_aad(key, SEAL_AAD, plain).map_err(|_| "the sign-in could not be sealed".to_string())
}

pub(crate) fn open(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>, String> {
    open_with_aad(key, SEAL_AAD, blob)
}

fn pop_seed_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn sanitize_pop_slot(slot: &str) -> String {
    let clean: String = slot
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(80)
        .collect();
    if clean.is_empty() {
        "default".to_string()
    } else {
        clean
    }
}

/// Load or create a persistent 32-byte PoP seed sealed with `key` (AES-256-GCM + `POP_SEED_AAD`)
/// in `dir/pop.<slot>.sealed`. Uses an independent `pop.lock` file lock so concurrent processes
/// always converge on the same seed without deadlocking with `session.lock`.
pub(crate) fn load_or_create_pop_seed_in(
    dir: &Path,
    key: &[u8; 32],
    slot: &str,
) -> Result<[u8; 32], String> {
    use rand_core::RngCore;
    let _in_proc = pop_seed_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file_lock = SessionFileLock::acquire_at(&dir.join(POP_LOCK_FILE))?;
    let path = dir.join(format!("pop.{}.sealed", sanitize_pop_slot(slot)));
    if let Ok(blob) = fs::read(&path) {
        if let Ok(plain) = open_with_aad(key, POP_SEED_AAD, &blob) {
            if let Ok(arr) = <[u8; 32]>::try_from(plain.as_slice()) {
                return Ok(arr);
            }
        }
    }
    let mut seed = [0u8; 32];
    rand_core::OsRng.fill_bytes(&mut seed);
    let sealed = seal_with_aad(key, POP_SEED_AAD, &seed)?;
    write_private(&path, &sealed)?;
    Ok(seed)
}

/// Non-interactive persistent PoP seed loader for `X-Imperal-Proof`:
/// - Desktop: seals `pop.<slot>.sealed` using the already-unlocked `session-key` (zero extra OS Keychain prompts).
///   Returns `None` only while the OS key store is not unlocked yet (never generates an ephemeral key that would
///   desync gateway anti-strip session binding on restart).
/// - iOS/Android: stores `pop.<slot>.seed` (0600) in the app sandbox dir.
pub(crate) fn load_or_create_pop_seed(slot: &str) -> Option<[u8; 32]> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let key = key_store::known_key()?;
        let dir = store_dir()?;
        load_or_create_pop_seed_in(&dir, &key, slot).ok()
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        use rand_core::RngCore;
        let dir = get_imperal_dir()?;
        let _in_proc = pop_seed_mutex().lock().unwrap_or_else(|e| e.into_inner());
        let _file_lock = SessionFileLock::acquire_at(&dir.join(POP_LOCK_FILE)).ok()?;
        let path = dir.join(format!("pop.{}.seed", sanitize_pop_slot(slot)));
        if let Ok(raw) = fs::read(&path) {
            if let Ok(arr) = <[u8; 32]>::try_from(raw.as_slice()) {
                return Some(arr);
            }
        }
        let mut seed = [0u8; 32];
        rand_core::OsRng.fill_bytes(&mut seed);
        write_private(&path, &seed).ok()?;
        Some(seed)
    }
}

fn store_dir() -> Option<PathBuf> {
    if let Some(dir) = APP_DATA_DIR.get() {
        return Some(dir.clone());
    }
    dirs::data_dir().map(|d| d.join("io.imperal.webbee.desktop"))
}

fn read_sealed_in(dir: &Path, key: &[u8; 32]) -> Option<StoredCredentials> {
    let blob = fs::read(dir.join(SEALED_FILE)).ok()?;
    let plain = open(key, &blob).ok()?;
    serde_json::from_slice::<StoredCredentials>(&plain).ok().filter(has_token)
}

fn write_sealed_in(dir: &Path, key: &[u8; 32], creds: &StoredCredentials) -> Result<(), String> {
    let plain = serde_json::to_vec(creds).map_err(|e| e.to_string())?;
    write_private(&dir.join(SEALED_FILE), &seal(key, &plain)?)
}

/// Decides whether Linux may fall back to the app-folder key (`session.key`, 0600) when the OS
/// keyring is unavailable/locked/ambiguous.
///
/// Invariant (owner 12-13): on cold start (`is_fresh_sign_in == false`), if `key.source == "keyring"`
/// AND `session.sealed` already exists on disk, NEVER switch silently to `"file"` — keep waiting for
/// the keyring so an existing sealed session is never lost. When no sealed session exists on disk or
/// the user is completing an explicit fresh sign-in (`is_fresh_sign_in == true`), falling back to
/// `"file"` guarantees the new session is sealed immediately and survives refresh + cold restarts.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn should_allow_linux_file_fallback(
    source: Option<&str>,
    has_sealed_session: bool,
    is_fresh_sign_in: bool,
) -> bool {
    if is_fresh_sign_in {
        return true;
    }
    if source == Some("keyring") && has_sealed_session {
        return false;
    }
    true
}

/// Resolve the canonical account/user id for PoP (`X-Imperal-Proof`) signing from stored credentials,
/// falling back to the JWT `user_id`/`imperal_id`/`sub` claim when `creds.user_id` is empty or absent.
pub(crate) fn resolve_pop_user_id(creds: &StoredCredentials) -> Option<String> {
    creds
        .user_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| jwt_user_id(&creds.access_token))
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod key_store {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Condvar;
    use std::time::{Duration, Instant};

    const KEY_SERVICE: &str = "io.imperal.webbee.desktop";
    const KEY_ACCOUNT: &str = "session-key";
    #[cfg(target_os = "linux")]
    const KEY_FILE: &str = "session.key";
    /// How long the first caller waits for the key store; later callers do not wait again.
    pub(super) const KEYCHAIN_WAIT: Duration = Duration::from_secs(4);

    static KEY_GEN: AtomicU64 = AtomicU64::new(0);

    fn is_stale_gen(gen: u64) -> bool {
        KEY_GEN.load(Ordering::SeqCst) != gen
    }

    #[derive(Clone)]
    pub(super) enum KeyState {
        Unknown,
        Asking { since: Instant, gen: u64 },
        Ready([u8; 32]),
        Refused(String),
    }

    pub(super) enum KeyAccess {
        Ready([u8; 32]),
        Waiting,
        Refused(String),
    }

    fn cell() -> &'static (Mutex<KeyState>, Condvar) {
        static CELL: OnceLock<(Mutex<KeyState>, Condvar)> = OnceLock::new();
        CELL.get_or_init(|| (Mutex::new(KeyState::Unknown), Condvar::new()))
    }

    /// The key when it is already known; never waits.
    pub(super) fn known_key() -> Option<[u8; 32]> {
        match &*cell().0.lock().unwrap_or_else(|e| e.into_inner()) {
            KeyState::Ready(k) => Some(*k),
            _ => None,
        }
    }

    fn start_asking_locked(st: &mut KeyState) {
        let gen = KEY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        *st = KeyState::Asking {
            since: Instant::now(),
            gen,
        };
        std::thread::spawn(move || {
            let got = obtain_key(gen);
            if is_stale_gen(gen) {
                return;
            }
            let committed = {
                let (lock, cv) = cell();
                let mut cur = lock.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(*cur, KeyState::Asking { gen: g, .. } if g == gen) {
                    *cur = got.clone();
                    cv.notify_all();
                    true
                } else {
                    false
                }
            };
            if !committed {
                return;
            }
            if let KeyState::Ready(k) = &got {
                let _ = super::flush_pending(k);
            }
            if let Some(app) = APP_HANDLE.get() {
                use tauri::Emitter;
                let _ = app.emit("session-store-ready", matches!(got, KeyState::Ready(_)));
            }
        });
    }

    /// One question to the key store for the whole run: the first caller starts it and waits at most KEYCHAIN_WAIT;
    /// a caller that comes while it is still open waits only for what is left of that time.
    pub(super) fn session_key() -> KeyAccess {
        let (lock, cv) = cell();
        let mut st = lock.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(*st, KeyState::Unknown) {
            start_asking_locked(&mut st);
        }
        if let KeyState::Asking { since, .. } = &*st {
            let left = KEYCHAIN_WAIT.saturating_sub(since.elapsed());
            if !left.is_zero() {
                st = cv
                    .wait_timeout_while(st, left, |s| matches!(s, KeyState::Asking { .. }))
                    .unwrap_or_else(|e| e.into_inner())
                    .0;
            }
        }
        match &*st {
            KeyState::Ready(k) => KeyAccess::Ready(*k),
            KeyState::Refused(r) => KeyAccess::Refused(r.clone()),
            _ => {
                static TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
                if !TOLD.swap(true, std::sync::atomic::Ordering::Relaxed) {
                    wait_log("the OS key store did not answer in 4 s; the start screen asks the person to allow it");
                }
                KeyAccess::Waiting
            }
        }
    }

    /// Key acquisition for an explicit fresh sign-in (`save_credentials`):
    /// - Re-tries the OS key store if a previous startup attempt ended in `Refused`.
    /// - Waits at most `KEYCHAIN_WAIT` (4 s) so sign-in never hangs on a locked keyring.
    /// - On Linux, if the OS keyring is still locked/refused/unavailable after the bounded wait,
    ///   falls back cleanly to `session.key` (0600) in the app folder and cancels any stale
    ///   background keyring probe so the fresh sign-in is immediately sealed to `session.sealed`
    ///   and survives both the 14-minute token refresh and cold restarts.
    pub(super) fn session_key_for_fresh_sign_in() -> KeyAccess {
        let (lock, cv) = cell();
        let mut st = lock.lock().unwrap_or_else(|e| e.into_inner());
        if let KeyState::Ready(k) = &*st {
            return KeyAccess::Ready(*k);
        }
        if matches!(*st, KeyState::Unknown | KeyState::Refused(_)) {
            start_asking_locked(&mut st);
        }
        if matches!(*st, KeyState::Asking { .. }) {
            let deadline = Instant::now() + KEYCHAIN_WAIT;
            while matches!(*st, KeyState::Asking { .. }) {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                st = cv
                    .wait_timeout_while(st, left, |s| matches!(s, KeyState::Asking { .. }))
                    .unwrap_or_else(|e| e.into_inner())
                    .0;
            }
        }
        if let KeyState::Ready(k) = &*st {
            return KeyAccess::Ready(*k);
        }

        #[cfg(target_os = "linux")]
        {
            let reason = match &*st {
                KeyState::Refused(r) => r.clone(),
                KeyState::Asking { .. } => "OS keyring locked or timed out during sign-in".to_string(),
                _ => "OS keyring unavailable".to_string(),
            };
            // Cancel any in-flight keyring probe so it cannot clobber the app-folder key or key.source.
            KEY_GEN.fetch_add(1, Ordering::SeqCst);
            drop(st);
            let fallback = key_from_file(false);
            if let KeyState::Ready(k) = fallback {
                wait_log(&format!(
                    "OS keyring unavailable on fresh sign-in ({}); using app-folder session key (0600)",
                    reason
                ));
                let (lock, cv) = cell();
                *lock.lock().unwrap_or_else(|e| e.into_inner()) = KeyState::Ready(k);
                cv.notify_all();
                if let Some(app) = APP_HANDLE.get() {
                    use tauri::Emitter;
                    let _ = app.emit("session-store-ready", true);
                }
                return KeyAccess::Ready(k);
            }
            if let KeyState::Refused(e) = fallback {
                return KeyAccess::Refused(e);
            }
            return KeyAccess::Waiting;
        }

        #[cfg(not(target_os = "linux"))]
        {
            match &*st {
                KeyState::Ready(k) => KeyAccess::Ready(*k),
                KeyState::Refused(r) => KeyAccess::Refused(r.clone()),
                _ => KeyAccess::Waiting,
            }
        }
    }

    /// Where the key lives ("keyring" or "file") and a sealed check of it, kept next to the sealed sign-in: the key
    /// source never changes silently and a different key is never taken for the old one (owner 12-13: on Linux each
    /// update asked to sign in again - a locked keyring answered "no entry" / an error, a new key was made, the
    /// sealed sign-in no longer opened).
    const KEY_SOURCE_FILE: &str = "key.source";
    const KEY_CHECK_FILE: &str = "key.check";
    const KEY_CHECK_TEXT: &[u8] = b"webbee-desktop-key-check";
    /// How long a locked or busy key store is asked again (the person may be unlocking it right now).
    const LOCKED_RETRY_FOR: Duration = Duration::from_secs(60);

    fn key_source() -> Option<String> {
        let dir = store_dir()?;
        fs::read_to_string(dir.join(KEY_SOURCE_FILE)).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    }

    fn has_sealed_session_on_disk() -> bool {
        store_dir().map(|d| d.join(SEALED_FILE).exists()).unwrap_or(false)
    }

    /// True when `k` is the key the sign-in was sealed with (or nothing was sealed yet).
    fn key_fits(k: &[u8; 32]) -> bool {
        let Some(dir) = store_dir() else { return true };
        if let Ok(check) = fs::read(dir.join(KEY_CHECK_FILE)) {
            return open(k, &check).is_ok();
        }
        if dir.join(SEALED_FILE).exists() {
            return read_sealed_in(&dir, k).is_some();
        }
        true
    }

    fn remember_key(source: &str, k: &[u8; 32]) {
        let Some(dir) = store_dir() else { return };
        let _ = write_private(&dir.join(KEY_SOURCE_FILE), source.as_bytes());
        if let Ok(check) = seal(k, KEY_CHECK_TEXT) {
            let _ = write_private(&dir.join(KEY_CHECK_FILE), &check);
        }
    }

    fn decode_key(stored: &str) -> Option<[u8; 32]> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(stored.trim()).ok()?;
        let mut k = [0u8; 32];
        (bytes.len() == 32).then(|| {
            k.copy_from_slice(&bytes);
            k
        })
    }

    enum StoreAnswer {
        Key([u8; 32]),
        Empty,
        Unavailable(String),
        Refused(String),
    }

    fn ask_store(entry: &keyring::Entry) -> StoreAnswer {
        match entry.get_password() {
            Ok(stored) => match decode_key(&stored) {
                Some(k) => StoreAnswer::Key(k),
                None => StoreAnswer::Empty,
            },
            Err(keyring::Error::NoEntry) => StoreAnswer::Empty,
            Err(keyring::Error::BadEncoding(_)) => StoreAnswer::Empty,
            Err(keyring::Error::Ambiguous(items)) => {
                // Duplicate items across OS keyring collections (common on Linux Secret Service):
                // prefer any item whose decoded 32-byte key opens our sealed check/session.
                let mut first_valid: Option<[u8; 32]> = None;
                for item in items {
                    if let Ok(stored) = item.get_password() {
                        if let Some(k) = decode_key(&stored) {
                            if key_fits(&k) {
                                return StoreAnswer::Key(k);
                            }
                            if first_valid.is_none() {
                                first_valid = Some(k);
                            }
                        }
                    }
                }
                if let Some(k) = first_valid {
                    return StoreAnswer::Key(k);
                }
                StoreAnswer::Unavailable("ambiguous keyring entries".to_string())
            }
            Err(keyring::Error::NoStorageAccess(e)) => StoreAnswer::Unavailable(e.to_string()),
            Err(keyring::Error::PlatformFailure(e)) => StoreAnswer::Unavailable(e.to_string()),
            Err(e) => StoreAnswer::Refused(e.to_string()),
        }
    }

    fn obtain_key(gen: u64) -> KeyState {
        let source = key_source();
        let has_sealed = has_sealed_session_on_disk();
        #[cfg(target_os = "linux")]
        if source.as_deref() == Some("file") {
            return key_from_file(false);
        }
        let entry = match keyring::Entry::new(KEY_SERVICE, KEY_ACCOUNT) {
            Ok(e) => e,
            Err(e) => return no_key_store(&e.to_string(), source.as_deref(), has_sealed, gen),
        };
        let started = Instant::now();
        loop {
            if is_stale_gen(gen) {
                return KeyState::Unknown;
            }
            match ask_store(&entry) {
                StoreAnswer::Key(k) => {
                    if is_stale_gen(gen) {
                        return KeyState::Unknown;
                    }
                    if key_fits(&k) {
                        remember_key("keyring", &k);
                        return KeyState::Ready(k);
                    }
                    // the keyring holds another key than the sign-in was sealed with: an earlier run may have kept
                    // its key in the app's folder - the one that opens the sign-in wins
                    #[cfg(target_os = "linux")]
                    if let KeyState::Ready(fk) = key_from_file(true) {
                        if key_fits(&fk) {
                            if is_stale_gen(gen) {
                                return KeyState::Unknown;
                            }
                            remember_key("file", &fk);
                            return KeyState::Ready(fk);
                        }
                    }
                    wait_log("the keyring holds a different key than the saved sign-in; the person signs in once");
                    if is_stale_gen(gen) {
                        return KeyState::Unknown;
                    }
                    remember_key("keyring", &k);
                    return KeyState::Ready(k);
                }
                StoreAnswer::Refused(r) => return KeyState::Refused(r),
                answer => {
                    // a key was kept in the keyring before AND a sealed session exists on disk:
                    // "no entry" or an error now means locked or busy - asked again while the person unlocks it,
                    // never replaced by a new key
                    if source.as_deref() == Some("keyring")
                        && has_sealed
                        && started.elapsed() < LOCKED_RETRY_FOR
                    {
                        std::thread::sleep(Duration::from_secs(2));
                        continue;
                    }
                    if is_stale_gen(gen) {
                        return KeyState::Unknown;
                    }
                    return match answer {
                        StoreAnswer::Empty if source.as_deref() == Some("keyring") && has_sealed => {
                            wait_log("the keyring kept no key after 60 s; a new key is made and the person signs in once");
                            make_key(&entry, gen)
                        }
                        StoreAnswer::Empty => {
                            // nothing kept yet: an earlier run may have its key in the app's folder
                            #[cfg(target_os = "linux")]
                            if let KeyState::Ready(fk) = key_from_file(true) {
                                if key_fits(&fk) {
                                    if is_stale_gen(gen) {
                                        return KeyState::Unknown;
                                    }
                                    remember_key("file", &fk);
                                    return KeyState::Ready(fk);
                                }
                            }
                            make_key(&entry, gen)
                        }
                        StoreAnswer::Unavailable(e)
                            if source.as_deref() == Some("keyring") && has_sealed =>
                        {
                            wait_log(&format!("the keyring did not answer for 60 s ({}); the start screen says so", e));
                            KeyState::Refused(e)
                        }
                        StoreAnswer::Unavailable(e) => {
                            no_key_store(&e, source.as_deref(), has_sealed, gen)
                        }
                        StoreAnswer::Key(_) | StoreAnswer::Refused(_) => unreachable!(),
                    };
                }
            }
        }
    }

    fn make_key(entry: &keyring::Entry, gen: u64) -> KeyState {
        use base64::Engine;
        use rand_core::RngCore;
        let mut k = [0u8; 32];
        rand_core::OsRng.fill_bytes(&mut k);
        match entry.set_password(&base64::engine::general_purpose::STANDARD.encode(k)) {
            Ok(()) => {
                if is_stale_gen(gen) {
                    return KeyState::Unknown;
                }
                remember_key("keyring", &k);
                KeyState::Ready(k)
            }
            Err(e) => no_key_store(&e.to_string(), None, false, gen),
        }
    }

    /// macOS and Windows always have a key store: a failure there is the person's refusal and the sign-in stays
    /// sealed. Linux may have none at all (or a locked/unavailable Secret Service with no sealed session to lose):
    /// the key then lives next to the sealed file (0600), chosen once and kept.
    fn no_key_store(reason: &str, source: Option<&str>, has_sealed: bool, gen: u64) -> KeyState {
        if is_stale_gen(gen) {
            return KeyState::Unknown;
        }
        #[cfg(target_os = "linux")]
        {
            if !should_allow_linux_file_fallback(source, has_sealed, false) {
                return KeyState::Refused(reason.to_string());
            }
            wait_log(&format!("no OS key store ({}); the key is kept in the app's own folder", reason));
            key_from_file(false)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (source, has_sealed);
            KeyState::Refused(reason.to_string())
        }
    }

    /// The key in the app's folder (Linux without a key store). `existing_only`: look, never make one.
    #[cfg(target_os = "linux")]
    fn key_from_file(existing_only: bool) -> KeyState {
        use rand_core::RngCore;
        let Some(path) = store_dir().map(|d| d.join(KEY_FILE)) else {
            return KeyState::Refused("no folder for the app".to_string());
        };
        if let Ok(bytes) = fs::read(&path) {
            if bytes.len() == 32 {
                let mut k = [0u8; 32];
                k.copy_from_slice(&bytes);
                if !existing_only {
                    remember_key("file", &k);
                }
                return KeyState::Ready(k);
            }
        }
        if existing_only {
            return KeyState::Refused("no key in the app's folder".to_string());
        }
        let mut k = [0u8; 32];
        rand_core::OsRng.fill_bytes(&mut k);
        match write_private(&path, &k) {
            Ok(()) => {
                remember_key("file", &k);
                KeyState::Ready(k)
            }
            Err(e) => KeyState::Refused(e),
        }
    }

    /// The desktop's sign-in from before this version: the terminal tools' file when it holds a desktop-kind token
    /// (no key-store question), else the old key-store item (one bounded question). Read once, never written.
    pub(super) fn previous_desktop_sign_in() -> Option<StoredCredentials> {
        let from_file = get_legacy_credentials_path()
            .and_then(|p| fs::read_to_string(p).ok())
            .and_then(|t| serde_json::from_str::<StoredCredentials>(&t).ok())
            .filter(has_token)
            .filter(|c| token_kind(&c.access_token).as_deref() == Some("desktop"));
        if from_file.is_some() {
            return from_file;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let read = keyring::Entry::new("io.imperal.webbee", "current_session")
                .ok()
                .and_then(|entry| entry.get_password().ok())
                .and_then(|t| serde_json::from_str::<StoredCredentials>(&t).ok());
            let _ = tx.send(read);
        });
        rx.recv_timeout(KEYCHAIN_WAIT).ok().flatten().filter(has_token)
    }
}

/// The sign-in this process holds: loaded once, every caller reads it from memory.
#[derive(Default)]
struct Session {
    loaded: bool,
    creds: Option<StoredCredentials>,
    /// changed while the key was not there yet: sealed as soon as it is
    unsealed_change: bool,
}

fn session() -> &'static Mutex<Session> {
    static SESSION: OnceLock<Mutex<Session>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(Session::default()))
}

/// Seals the sign-in held in memory, or removes the sealed file after a sign-out.
fn flush_pending(key: &[u8; 32]) -> Result<(), String> {
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    if !s.unsealed_change {
        return Ok(());
    }
    let Some(dir) = store_dir() else {
        return Err("no folder for the app".to_string());
    };
    let done = match &s.creds {
        Some(c) => write_sealed_in(&dir, key, c),
        None => fs::remove_file(dir.join(SEALED_FILE))
            .or_else(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    Ok(())
                } else {
                    Err(e)
                }
            })
            .map_err(|e| e.to_string()),
    };
    match done {
        Ok(()) => {
            s.unsealed_change = false;
            Ok(())
        }
        Err(e) => {
            wait_log(&format!("the sign-in could not be saved in the app's folder: {}", e));
            Err(e)
        }
    }
}

fn held_sign_in() -> Option<StoredCredentials> {
    let s = session().lock().unwrap_or_else(|e| e.into_inner());
    if s.loaded || s.creds.is_some() {
        Some(s.creds.clone().unwrap_or_default())
    } else {
        None
    }
}

/// Re-read credentials directly from disk (bypassing the in-memory RAM cache) and synchronize RAM.
/// Must be called while holding `SessionFileLock` so a refresh done by another process/window is observed immediately.
/// Preserves unsealed in-memory changes (e.g. a fresh sign-in or refresh performed while the key store was busy)
/// by flushing RAM to disk first (after releasing the `session()` mutex to prevent deadlocks).
#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn reload_from_disk_blocking() -> Result<Option<StoredCredentials>, String> {
    let key = match key_store::session_key() {
        key_store::KeyAccess::Ready(k) => k,
        key_store::KeyAccess::Waiting => return Err(KEYCHAIN_WAITING.to_string()),
        key_store::KeyAccess::Refused(r) => return Err(format!("{}: {}", KEYCHAIN_REFUSED, r)),
    };
    let has_unsealed_ram = {
        let s = session().lock().unwrap_or_else(|e| e.into_inner());
        s.unsealed_change && s.creds.as_ref().is_some_and(has_token)
    };
    if has_unsealed_ram {
        if let Err(e) = flush_pending(&key) {
            wait_log(&format!(
                "reload_from_disk: flush_pending failed; preserving RAM session: {}",
                e
            ));
        }
        let s = session().lock().unwrap_or_else(|e| e.into_inner());
        return Ok(s.creds.clone().filter(has_token));
    }
    let dir = store_dir().ok_or_else(|| "no folder for the app".to_string())?;
    let on_disk = read_sealed_in(&dir, &key);
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    s.loaded = true;
    if s.unsealed_change && s.creds.as_ref().is_some_and(has_token) {
        // Another thread saved newer credentials while we were reading disk; never overwrite them.
        return Ok(s.creds.clone().filter(has_token));
    }
    if let Some(ref c) = on_disk {
        s.creds = Some(c.clone());
        s.unsealed_change = false;
    }
    Ok(on_disk)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn reload_from_disk_blocking() -> Result<Option<StoredCredentials>, String> {
    let on_disk = get_legacy_credentials_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<StoredCredentials>(&t).ok())
        .filter(has_token);
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    s.loaded = true;
    if s.unsealed_change && s.creds.as_ref().is_some_and(has_token) {
        return Ok(s.creds.clone().filter(has_token));
    }
    if let Some(ref c) = on_disk {
        s.creds = Some(c.clone());
        s.unsealed_change = false;
    }
    Ok(on_disk)
}

async fn reload_from_disk() -> Result<Option<StoredCredentials>, String> {
    tokio::task::spawn_blocking(reload_from_disk_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn load_session() -> Result<StoredCredentials, String> {
    if let Some(c) = held_sign_in() {
        return Ok(c);
    }
    let key = match key_store::session_key() {
        key_store::KeyAccess::Ready(k) => k,
        key_store::KeyAccess::Waiting => return Err(KEYCHAIN_WAITING.to_string()),
        key_store::KeyAccess::Refused(r) => return Err(format!("{}: {}", KEYCHAIN_REFUSED, r)),
    };
    let dir = store_dir().ok_or_else(|| "no folder for the app".to_string())?;
    let creds = read_sealed_in(&dir, &key).or_else(|| {
        if dir.join(MIGRATED_MARK).exists() {
            return None;
        }
        let moved = key_store::previous_desktop_sign_in();
        if let Some(c) = &moved {
            if write_sealed_in(&dir, &key, c).is_ok() {
                wait_log("the desktop sign-in moved into the app's own sealed store");
            }
        }
        mark_migrated(&dir);
        moved
    });
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    if !s.loaded {
        s.loaded = true;
        if s.creds.is_none() {
            s.creds = creds;
        }
    }
    Ok(s.creds.clone().unwrap_or_default())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn load_session() -> Result<StoredCredentials, String> {
    if let Some(c) = held_sign_in() {
        return Ok(c);
    }
    let creds = get_legacy_credentials_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<StoredCredentials>(&t).ok())
        .filter(has_token);
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    if !s.loaded {
        s.loaded = true;
        s.creds = creds;
    }
    Ok(s.creds.clone().unwrap_or_default())
}

/// Writes what memory holds: sealed on desktop (now, or once the key store answers), the sandbox file on mobile.
/// When `for_fresh_sign_in` is true, retries a previously refused key store and (on Linux) falls back cleanly
/// to `session.key` (0600) so an explicit sign-in is sealed immediately and survives refresh + restarts.
fn persist_strict_inner(for_fresh_sign_in: bool) -> Result<(), String> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        if let Some(k) = key_store::known_key() {
            return flush_pending(&k);
        }
        if for_fresh_sign_in {
            match key_store::session_key_for_fresh_sign_in() {
                key_store::KeyAccess::Ready(k) => return flush_pending(&k),
                key_store::KeyAccess::Waiting => {
                    wait_log("save_credentials: OS key store still waiting; session kept in RAM until unlocked");
                    return Ok(());
                }
                key_store::KeyAccess::Refused(r) => {
                    wait_log(&format!(
                        "save_credentials: OS key store refused ({}); session kept in RAM",
                        r
                    ));
                    return Ok(());
                }
            }
        }
        match key_store::session_key() {
            key_store::KeyAccess::Ready(k) => flush_pending(&k),
            key_store::KeyAccess::Waiting => {
                wait_log("persist_strict: OS key store waiting; change stays pending in RAM");
                Ok(())
            }
            key_store::KeyAccess::Refused(r) => {
                wait_log(&format!(
                    "persist_strict: OS key store refused ({}); change stays pending in RAM",
                    r
                ));
                Err(format!("{}: {}", KEYCHAIN_REFUSED, r))
            }
        }
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = for_fresh_sign_in;
        let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
        let Some(path) = get_legacy_credentials_path() else {
            return Err("no folder for credentials".to_string());
        };
        let done = match &s.creds {
            Some(c) => serde_json::to_vec_pretty(c)
                .map_err(|e| e.to_string())
                .and_then(|b| write_private(&path, &b)),
            None => fs::remove_file(&path)
                .or_else(|e| {
                    if e.kind() == std::io::ErrorKind::NotFound {
                        Ok(())
                    } else {
                        Err(e)
                    }
                })
                .map_err(|e| e.to_string()),
        };
        done?;
        s.unsealed_change = false;
        Ok(())
    }
}

fn persist_strict() -> Result<(), String> {
    persist_strict_inner(false)
}

fn persist_fresh_sign_in() -> Result<(), String> {
    persist_strict_inner(true)
}

fn persist() {
    let _ = persist_strict();
}

/// Clear local credentials ONLY (without calling `/v1/auth/logout` on the server) and notify the UI.
/// Called when `POST /v1/auth/refresh` returns a confirmed `AuthTerminal` revocation error.
pub(crate) async fn clear_credentials_local_only(reason: &str) {
    crate::rooms::reset_admin_route_latches();
    let prev_uid = {
        let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
        let uid = s.creds.as_ref().and_then(resolve_pop_user_id);
        s.creds = None;
        s.loaded = true;
        s.unsealed_change = true;
        uid
    };
    if let Some(uid) = prev_uid {
        let _ = tokio::task::spawn_blocking(move || {
            let _ = crate::local_db::wipe_user_sync(&uid);
            let _ = crate::media_cache::wipe_user_sync(&uid);
        })
        .await;
    }
    let _ = tokio::task::spawn_blocking(persist).await;
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    if let Some(dir) = store_dir() {
        let _ = fs::remove_file(dir.join(SEALED_FILE));
        mark_migrated(&dir);
    }
    if let Some(app) = APP_HANDLE.get() {
        use tauri::Emitter;
        let _ = app.emit(
            "session-auth-terminal",
            serde_json::json!({ "reason": reason }),
        );
    }
}

/// Internal Rust-only credential loader (used solely by `keychain.rs` and `gateway.rs`).
pub async fn get_credentials() -> Result<StoredCredentials, String> {
    if let Some(c) = held_sign_in() {
        return Ok(c);
    }
    tokio::task::spawn_blocking(load_session).await.map_err(|e| e.to_string())?
}

/// Safe session summary for the WebView: returns profile + `token_kind` + resolved `user_id`
/// without exposing `access_token` or `refresh_token` across IPC.
#[tauri::command]
pub async fn get_session_summary() -> Result<SessionSummary, String> {
    let creds = get_credentials().await?;
    let signed_in = has_token(&creds);
    if !signed_in {
        return Ok(SessionSummary::default());
    }
    let user_id = resolve_pop_user_id(&creds);
    Ok(SessionSummary {
        signed_in: true,
        token_kind: token_kind(&creds.access_token),
        email: creds.email,
        user_id,
        nickname: creds.nickname,
        plan: creds.plan,
        plan_status: creds.plan_status,
        api_url: creds.api_url,
    })
}

#[tauri::command]
pub async fn save_credentials(creds: StoredCredentials) -> Result<(), String> {
    crate::rooms::reset_admin_route_latches();
    let new_uid = resolve_pop_user_id(&creds);
    let prev_uid = {
        let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
        let old = s.creds.as_ref().and_then(resolve_pop_user_id);
        s.creds = Some(creds);
        s.loaded = true;
        s.unsealed_change = true;
        old
    };
    // Zero-Trust account switch: wipe previous user's local SQLite DB & media cache immediately.
    if let Some(old_uid) = prev_uid {
        if new_uid.as_deref() != Some(old_uid.as_str()) {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = crate::local_db::wipe_user_sync(&old_uid);
                let _ = crate::media_cache::wipe_user_sync(&old_uid);
            })
            .await;
        }
    }
    tokio::task::spawn_blocking(persist_fresh_sign_in)
        .await
        .map_err(|e| e.to_string())?
}

/// Ends the desktop's sign-in on the server (the door imperal-mcp's logout uses too), so any copy left behind is
/// refused from then on. Bounded; the local wipe follows anyway. The terminal tools keep their own sign-in.
async fn revoke_on_server(creds: &StoredCredentials) {
    let Some(rt) = creds.refresh_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let gw = creds
        .api_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(crate::gateway::DEFAULT_GATEWAY_URL)
        .trim_end_matches('/')
        .to_string();
    let Ok(url) = crate::gateway::validate_imperal_gateway_url(&format!("{}/v1/auth/logout", gw)) else {
        return;
    };
    let Ok(client) = crate::gateway::http_client_with_timeout(10) else {
        return;
    };
    let _ = client
        .post(url.as_str())
        .header("Accept", "application/json")
        .json(&serde_json::json!({ "refresh_token": rt }))
        .send()
        .await;
}

#[tauri::command]
pub async fn clear_credentials() -> Result<(), String> {
    crate::rooms::reset_admin_route_latches();
    let mut prev_uid: Option<String> = None;
    if let Ok(held) = get_credentials().await {
        prev_uid = resolve_pop_user_id(&held);
        if has_token(&held) {
            revoke_on_server(&held).await;
        }
    }
    {
        let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
        if prev_uid.is_none() {
            prev_uid = s.creds.as_ref().and_then(resolve_pop_user_id);
        }
        s.creds = None;
        s.loaded = true;
        s.unsealed_change = true;
    }
    // Zero-Trust logout: immediately wipe this user's local SQLite database & media cache (or all if uid unknown).
    let _ = tokio::task::spawn_blocking(move || {
        if let Some(uid) = prev_uid {
            let _ = crate::local_db::wipe_user_sync(&uid);
            let _ = crate::media_cache::wipe_user_sync(&uid);
        } else {
            let _ = crate::local_db::wipe_all_sync();
            let _ = crate::media_cache::wipe_all_sync();
        }
    })
    .await;
    tokio::task::spawn_blocking(persist).await.map_err(|e| e.to_string())?;
    // nothing may open after a sign-out, key or no key
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    if let Some(dir) = store_dir() {
        let _ = fs::remove_file(dir.join(SEALED_FILE));
        mark_migrated(&dir);
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------------

static REFRESH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn refresh_mutex() -> &'static tokio::sync::Mutex<()> {
    REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn decode_base64url_no_pad(input: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let cleaned: String = input
        .chars()
        .filter(|c| !matches!(c, '=' | '\n' | '\r' | ' ' | '\t'))
        .map(|c| match c {
            '+' => '-',
            '/' => '_',
            other => other,
        })
        .collect();
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(cleaned.as_bytes())
        .ok()
}

fn jwt_claims(token: &str) -> Option<serde_json::Value> {
    let payload_b64 = token.trim().split('.').nth(1)?;
    let decoded = decode_base64url_no_pad(payload_b64)?;
    serde_json::from_slice(&decoded).ok()
}

/// Extract the `exp` UNIX timestamp (seconds) from a JWT access token without verifying signature.
pub fn jwt_exp_unix(token: &str) -> Option<f64> {
    jwt_claims(token)?.get("exp").and_then(|v| v.as_f64())
}

/// The token's kind marker (claim token_use: "desktop", "ios", ...), as the app's tokenKind reads it.
pub fn token_kind(token: &str) -> Option<String> {
    jwt_claims(token)?
        .get("token_use")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Extract the user id (`user_id`, `imperal_id`, or `sub`) from a JWT without verifying signature.
pub fn jwt_user_id(token: &str) -> Option<String> {
    let claims = jwt_claims(token)?;
    claims
        .get("user_id")
        .or_else(|| claims.get("imperal_id"))
        .or_else(|| claims.get("sub"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Return the signed-in user's id from stored credentials (or their JWT) without exposing any token.
pub async fn cached_user_id() -> Option<String> {
    let creds = get_credentials().await.ok()?;
    if let Some(uid) = creds.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return Some(uid.to_string());
    }
    jwt_user_id(&creds.access_token)
}

fn unix_now_secs() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Returns true if the stored access token is missing or will expire within `leeway_secs`.
pub fn is_token_expiring_soon(creds: &StoredCredentials, leeway_secs: f64) -> bool {
    let token = creds.access_token.trim();
    if token.is_empty() {
        return true;
    }
    let now = unix_now_secs();
    let exp = jwt_exp_unix(token).or(creds.access_expires_at);
    match exp {
        Some(ts) if ts > 0.0 => now + leeway_secs >= ts,
        _ => false,
    }
}

/// One refresh for every agent, window, and process at a time (`{gateway_url}/v1/auth/refresh`):
/// acquires both intra-process `REFRESH_LOCK` and cross-process `SessionFileLock`, ALWAYS re-reads
/// `session.sealed` from disk to observe tokens rotated by another process, sends `device_id` for
/// idempotent single-chain rotation, and strictly splits `RefreshError::Terminal` vs `RefreshError::Transient`.
pub async fn refresh_credentials_if_needed(
    gateway_url: &str,
    force: bool,
) -> Result<StoredCredentials, RefreshError> {
    let current = get_credentials().await.map_err(classify_load_error)?;
    if !has_token(&current) {
        return Err(RefreshError::Terminal("Not signed in".to_string()));
    }
    if !force && !is_token_expiring_soon(&current, 60.0) {
        return Ok(current);
    }

    let _guard = refresh_mutex().lock().await;

    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() { crate::gateway::DEFAULT_GATEWAY_URL } else { gw };
    let url = crate::gateway::validate_imperal_gateway_url(&format!("{}/v1/auth/refresh", gw))
        .map_err(RefreshError::Transient)?
        .as_str()
        .to_string();

    let client = crate::gateway::http_client_with_timeout(15)
        .map_err(|e| RefreshError::Transient(format!("Failed to build refresh HTTP client: {}", e)))?;

    let dev_id = device_id();
    // Fetch PQ KEM discovery BEFORE acquiring cross-process `SessionFileLock` so network latency
    // never holds `session.lock` across processes or blocks parallel callers.
    let pq_binding = crate::gateway::maybe_pq_kem_binding(gw).await;

    for attempt in 0..=MAX_REFRESH_CONFLICT_RETRIES {
        let file_lock = tokio::task::spawn_blocking(SessionFileLock::acquire_default)
            .await
            .map_err(|e| RefreshError::Transient(format!("Session lock task failed: {}", e)))?
            .map_err(|e| RefreshError::Transient(format!("Failed to acquire session lock: {}", e)))?;

        // ALWAYS re-read from disk after acquiring both locks: another process or window may have rotated tokens.
        // If the OS key store is temporarily locked/refused while RAM already holds a live session, fall back
        // to the RAM credentials instead of aborting before `POST /v1/auth/refresh`.
        let latest = match reload_from_disk().await {
            Ok(Some(disk)) => {
                let rotated_elsewhere = disk.access_token != current.access_token
                    || disk.refresh_token != current.refresh_token;
                if rotated_elsewhere
                    && !disk.access_token.trim().is_empty()
                    && !is_token_expiring_soon(&disk, 30.0)
                {
                    return Ok(disk);
                }
                if !force && !is_token_expiring_soon(&disk, 60.0) {
                    return Ok(disk);
                }
                disk
            }
            Ok(None) => {
                let mem = get_credentials().await.map_err(classify_load_error)?;
                if !has_token(&mem) {
                    return Err(RefreshError::Terminal("Not signed in".to_string()));
                }
                if mem.access_token != current.access_token
                    && !mem.access_token.trim().is_empty()
                    && !is_token_expiring_soon(&mem, 30.0)
                {
                    return Ok(mem);
                }
                if !force && !is_token_expiring_soon(&mem, 60.0) {
                    return Ok(mem);
                }
                mem
            }
            Err(e) => {
                wait_log(&format!(
                    "refresh_credentials_if_needed: reload_from_disk failed ({}); continuing with RAM session",
                    e
                ));
                match held_sign_in().filter(has_token) {
                    Some(mem) => {
                        if mem.access_token != current.access_token
                            && !mem.access_token.trim().is_empty()
                            && !is_token_expiring_soon(&mem, 30.0)
                        {
                            return Ok(mem);
                        }
                        if !force && !is_token_expiring_soon(&mem, 60.0) {
                            return Ok(mem);
                        }
                        mem
                    }
                    None => return Err(classify_load_error(e)),
                }
            }
        };

        let rt = latest
            .refresh_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let Some(rt) = rt else {
            if !force && !latest.access_token.trim().is_empty() {
                return Ok(latest);
            }
            return Err(RefreshError::Terminal(
                "Session expired - please sign in again".to_string(),
            ));
        };

        let mut refresh_req = crate::gateway::attach_standard_headers(
            client.post(&url).header("Accept", "application/json"),
        );

        let mut refresh_body = serde_json::json!({
            "refresh_token": rt,
            "device_id": dev_id,
        });
        if let Some(ref binding) = pq_binding {
            if let Some(obj) = refresh_body.as_object_mut() {
                obj.insert("pq_kem".to_string(), binding.clone());
            }
        }
        let body_bytes = serde_json::to_vec(&refresh_body)
            .map_err(|e| RefreshError::Transient(format!("Failed to serialize refresh body: {}", e)))?;
        let pop_uid = resolve_pop_user_id(&latest);
        if let Some(pop_header) = crate::gateway::build_pop_header_for_request(
            pop_uid.as_deref(),
            "POST",
            &url,
            &body_bytes,
        ) {
            refresh_req = refresh_req.header("X-Imperal-Proof", pop_header);
        }

        let resp = refresh_req
            .header("Content-Type", "application/json")
            .body(body_bytes)
            .send()
            .await
            .map_err(|e| RefreshError::Transient(format!("Failed to refresh session: {}", e)))?;

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let retry_after_ms = resp
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_retry_after_ms);
            let body = resp.text().await.unwrap_or_default();
            if is_refresh_conflict_retryable(status, &body) || matches!(status, 429 | 503) {
                // Release cross-process lock before backing off so a racing sibling process
                // can finish persisting rotated tokens to `session.sealed`.
                drop(file_lock);
                if attempt < MAX_REFRESH_CONFLICT_RETRIES {
                    let seed = (uuid::Uuid::new_v4().as_u128() & 0xffff_ffff) as u64;
                    let delay_ms = effective_refresh_retry_delay_ms(attempt, seed, retry_after_ms);
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(RefreshError::Transient(format!(
                    "Session refresh temporarily unavailable after retries (HTTP {}): {}",
                    status, body
                )));
            }
            if is_terminal_refresh_response(status, &body) {
                clear_credentials_local_only(&format!("refresh_terminal_http_{}", status)).await;
                return Err(RefreshError::Terminal(format!(
                    "Session revoked (HTTP {}): {}",
                    status, body
                )));
            }
            return Err(RefreshError::Transient(format!(
                "Session refresh temporarily failed (HTTP {}): {}",
                status, body
            )));
        }
        let payload: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| RefreshError::Transient(format!("Invalid refresh response: {}", e)))?;

        let new_access = payload
            .get("access_token")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| RefreshError::Transient("Refresh response missing access_token".to_string()))?
            .to_string();
        let new_refresh = payload
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or(latest.refresh_token.clone());
        let new_expires_at = jwt_exp_unix(&new_access)
            .or_else(|| payload.get("expires_at").and_then(|v| v.as_f64()))
            .or_else(|| payload.get("expires_in").and_then(|v| v.as_f64()).map(|secs| unix_now_secs() + secs))
            .or(latest.access_expires_at);

        let updated = StoredCredentials {
            access_token: new_access.clone(),
            refresh_token: new_refresh,
            access_expires_at: new_expires_at,
            email: latest.email.clone(),
            user_id: resolve_pop_user_id(&latest).or_else(|| jwt_user_id(&new_access)),
            nickname: latest.nickname.clone(),
            plan: latest.plan.clone(),
            plan_status: latest.plan_status.clone(),
            api_url: latest.api_url.clone().or_else(|| Some(gw.to_string())),
        };

        // Commit rotated tokens to RAM BEFORE persisting to disk so a transient disk/keychain seal
        // failure NEVER discards server-rotated tokens or causes reuse_detected on the next call.
        {
            let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
            s.creds = Some(updated.clone());
            s.loaded = true;
            s.unsealed_change = true;
        }
        match tokio::task::spawn_blocking(persist_strict).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                wait_log(&format!(
                    "refresh_credentials_if_needed: rotated tokens committed to RAM; disk seal deferred ({})",
                    e
                ));
            }
            Err(e) => {
                wait_log(&format!(
                    "refresh_credentials_if_needed: rotated tokens committed to RAM; disk seal task error ({})",
                    e
                ));
            }
        }
        return Ok(updated);
    }

    Err(RefreshError::Transient(
        "Session refresh conflict retry loop exhausted".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64url(s: &str) -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s.as_bytes())
    }

    fn fake_jwt(claims: &str) -> String {
        format!("{}.{}.sig", b64url(r#"{"alg":"HS256","typ":"JWT"}"#), b64url(claims))
    }

    fn sample() -> StoredCredentials {
        StoredCredentials {
            access_token: fake_jwt(r#"{"sub":"imp_u_test","token_use":"desktop","exp":4102444800}"#),
            refresh_token: Some("imp_rt_test456".to_string()),
            access_expires_at: Some(4102444800.0),
            email: Some("admin@imperal.io".to_string()),
            user_id: Some("imp_u_test".to_string()),
            nickname: Some("Admin".to_string()),
            plan: Some("pro".to_string()),
            plan_status: Some("active".to_string()),
            api_url: Some("https://api.imperal.io".to_string()),
        }
    }

    #[test]
    fn test_stored_credentials_serialization() {
        let creds = sample();
        let json = serde_json::to_string(&creds).expect("serialize");
        let parsed: StoredCredentials = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(creds, parsed);
    }

    #[test]
    fn test_legacy_credentials_compatibility() {
        let legacy_json = r#"{
            "token": "imp_at_legacy",
            "refresh_token": "imp_rt_legacy",
            "expires_at": 1750000000.0,
            "email": "dev@imperal.io"
        }"#;
        let parsed: StoredCredentials = serde_json::from_str(legacy_json).expect("deserialize legacy");
        assert_eq!(parsed.access_token, "imp_at_legacy");
        assert_eq!(parsed.refresh_token.as_deref(), Some("imp_rt_legacy"));
        assert_eq!(parsed.access_expires_at, Some(1750000000.0));
    }

    #[test]
    fn sealed_sign_in_round_trips_and_refuses_a_wrong_key_or_a_changed_byte() {
        let dir = std::env::temp_dir().join(format!("webbee-sealed-test-{}", std::process::id()));
        let key = [7u8; 32];
        write_sealed_in(&dir, &key, &sample()).expect("seal");
        assert_eq!(read_sealed_in(&dir, &key), Some(sample()));
        // nothing readable in the file itself
        let raw = fs::read(dir.join(SEALED_FILE)).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("imp_rt_test456"));
        assert_eq!(read_sealed_in(&dir, &[8u8; 32]), None);
        let mut changed = raw.clone();
        let last = changed.len() - 1;
        changed[last] ^= 1;
        fs::write(dir.join(SEALED_FILE), changed).unwrap();
        assert_eq!(read_sealed_in(&dir, &key), None);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            write_sealed_in(&dir, &key, &sample()).unwrap();
            let mode = fs::metadata(dir.join(SEALED_FILE)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_seals_of_one_sign_in_differ() {
        let key = [1u8; 32];
        let a = seal(&key, b"same").unwrap();
        let b = seal(&key, b"same").unwrap();
        assert_ne!(a, b);
        assert_eq!(open(&key, &a).unwrap(), b"same");
    }

    #[test]
    fn token_kind_reads_the_marker() {
        assert_eq!(token_kind(&sample().access_token).as_deref(), Some("desktop"));
        assert_eq!(token_kind(&fake_jwt(r#"{"sub":"x"}"#)), None);
        assert_eq!(token_kind("not-a-jwt"), None);
    }

    #[test]
    fn detects_expired_and_fresh_jwt() {
        let now = unix_now_secs() as i64;
        let expired = StoredCredentials {
            access_token: fake_jwt(&format!(r#"{{"sub":"imp_test","exp":{}}}"#, now - 120)),
            ..Default::default()
        };
        assert!(is_token_expiring_soon(&expired, 60.0));
        let fresh = StoredCredentials {
            access_token: fake_jwt(&format!(r#"{{"sub":"imp_test","exp":{}}}"#, now + 600)),
            ..Default::default()
        };
        assert!(!is_token_expiring_soon(&fresh, 60.0));
    }

    #[test]
    fn terminal_refresh_response_strictly_splits_revocation_from_transient_errors() {
        for status in [400u16, 401, 403] {
            for code in [
                "invalid_grant",
                "revoked",
                "reuse_detected",
                "session_revoked",
                "token_revoked",
                "rotated_reuse_detected",
                "user_inactive",
                "invalid_refresh_token",
            ] {
                let body = format!(r#"{{"error":"{code}"}}"#);
                assert!(
                    is_terminal_refresh_response(status, &body),
                    "expected HTTP {status} {code} to be terminal"
                );
                let nested = format!(r#"{{"detail":{{"error_code":"{code}"}}}}"#);
                assert!(
                    is_terminal_refresh_response(status, &nested),
                    "expected nested HTTP {status} {code} to be terminal"
                );
            }
        }
        // Transient statuses and generic errors must NEVER be classified as terminal revocation
        assert!(!is_terminal_refresh_response(500, r#"{"error":"invalid_grant"}"#));
        assert!(!is_terminal_refresh_response(502, "Bad Gateway"));
        assert!(!is_terminal_refresh_response(503, "Service Unavailable"));
        assert!(!is_terminal_refresh_response(429, r#"{"error":"rate_limited"}"#));
        assert!(!is_terminal_refresh_response(401, r#"{"error":"upstream_timeout"}"#));
        assert!(!is_terminal_refresh_response(403, r#"{"error":"waf_challenge"}"#));

        // Canonical gateway 710472f / imperal-sdk v6.19.0 409 conflict & explicit terminal flags
        let conflict_409 = r#"{"detail":"Concurrent token refresh in progress; retry","code":"refresh_in_progress","error":"refresh_in_progress","reason":"claim_race_lost","terminal":false,"retryable":true}"#;
        assert!(!is_terminal_refresh_response(409, conflict_409));
        assert!(is_retryable_refresh_response(409, conflict_409));
        assert!(is_refresh_conflict_retryable(409, conflict_409));
        assert!(!is_terminal_refresh_response(409, r#"{"error":"invalid_grant"}"#));
        assert!(is_retryable_refresh_response(409, ""));
        assert!(!is_retryable_refresh_response(409, "{}"));

        // Explicit terminal:false / retryable:true overrides legacy string matches -> NEVER terminal
        let non_term_401 = r#"{"error":"invalid_grant","code":"refresh_in_progress","terminal":false,"retryable":true}"#;
        assert!(!is_terminal_refresh_response(401, non_term_401));
        assert!(is_retryable_refresh_response(401, non_term_401));
        assert!(is_refresh_conflict_retryable(401, non_term_401));

        // Explicit terminal:true on 401 -> terminal, NOT retryable (even with custom reason code)
        let term_401 = r#"{"detail":"Invalid or expired refresh token","code":"session_not_found","error":"session_not_found","reason":"session_not_found","terminal":true}"#;
        assert!(is_terminal_refresh_response(401, term_401));
        assert!(!is_retryable_refresh_response(401, term_401));
        assert!(is_terminal_refresh_response(401, r#"{"code":"device_policy_revoked","terminal":true}"#));

        // Explicit server `action` directive takes precedence over hardcoded legacy codes
        let action_retry = r#"{"error":"invalid_grant","action":"retry"}"#;
        assert!(!is_terminal_refresh_response(401, action_retry));
        assert!(is_retryable_refresh_response(401, action_retry));
        assert!(is_refresh_conflict_retryable(401, action_retry));

        let action_reauth = r#"{"detail":"Re-authenticate","code":"custom_policy_block","action":"reauth"}"#;
        assert!(is_terminal_refresh_response(401, action_reauth));
        assert!(!is_retryable_refresh_response(401, action_reauth));
        assert!(!is_refresh_conflict_retryable(401, action_reauth));

        // 429 and 503 are retryable conflicts (respecting Retry-After) and never terminal
        assert!(is_retryable_refresh_response(429, r#"{"error":"rate_limited"}"#));
        assert!(is_refresh_conflict_retryable(429, r#"{"error":"rate_limited"}"#));
        assert!(is_retryable_refresh_response(503, "Service Unavailable"));
        assert!(is_refresh_conflict_retryable(503, "Service Unavailable"));
        assert!(!is_refresh_conflict_retryable(500, "Internal Server Error"));
        assert!(!is_terminal_refresh_response(503, r#"{"terminal":true,"action":"reauth"}"#));

        // Retry-After parsing and 5s ceiling
        assert_eq!(parse_retry_after_ms("2"), Some(2000));
        assert_eq!(parse_retry_after_ms("0.5"), Some(500));
        assert_eq!(parse_retry_after_ms("120"), Some(MAX_REFRESH_RETRY_DELAY_MS));
        assert_eq!(parse_retry_after_ms("0"), None);
        assert_eq!(parse_retry_after_ms("invalid"), None);
        assert_eq!(effective_refresh_retry_delay_ms(0, 77, Some(1500)), 1500);
        assert_eq!(effective_refresh_retry_delay_ms(0, 77, Some(99999)), MAX_REFRESH_RETRY_DELAY_MS);
        assert_eq!(
            effective_refresh_retry_delay_ms(0, 77, Some(50)),
            refresh_conflict_backoff_ms(0, 77)
        );

        assert!((180..=330).contains(&refresh_conflict_backoff_ms(0, 77)));
        assert!((420..=570).contains(&refresh_conflict_backoff_ms(1, 77)));
        assert!((850..=1000).contains(&refresh_conflict_backoff_ms(2, 77)));

        assert!(RefreshError::Terminal("revoked".into()).is_terminal());
        assert!(!RefreshError::Terminal("revoked".into()).is_transient());
        assert!(RefreshError::Transient(KEYCHAIN_WAITING.into()).is_transient());
        assert!(!RefreshError::Transient(KEYCHAIN_WAITING.into()).is_terminal());
    }

    #[test]
    fn pop_seed_persists_across_cold_restarts_and_isolates_accounts() {
        let dir = std::env::temp_dir().join(format!(
            "webbee-pop-seed-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let key = [0x5Au8; 32];
        let seed_a1 = load_or_create_pop_seed_in(&dir, &key, "imp_u_alice").expect("create alice pop seed");
        let seed_a2 = load_or_create_pop_seed_in(&dir, &key, "imp_u_alice").expect("reload alice pop seed");
        assert_eq!(seed_a1, seed_a2, "PoP seed must be identical across cold restarts");

        let seed_b = load_or_create_pop_seed_in(&dir, &key, "imp_u_bob").expect("create bob pop seed");
        assert_ne!(seed_a1, seed_b, "Different accounts must have isolated PoP seeds");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join("pop.imp_u_alice.sealed"))
                .expect("sealed pop seed metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn linux_file_fallback_policy_preserves_existing_keyring_sealed_session_on_cold_start() {
        // Invariant (owner 12-13): cold start with key.source="keyring" AND existing session.sealed
        // must NEVER silently switch to file key (would discard the sealed session while keyring is locked).
        assert!(!should_allow_linux_file_fallback(Some("keyring"), true, false));

        // Explicit fresh sign-in MUST be allowed to fall back to app-folder key (0600) so the new
        // session is sealed immediately and survives 14-min token refresh & cold restarts.
        assert!(should_allow_linux_file_fallback(Some("keyring"), true, true));
        assert!(should_allow_linux_file_fallback(Some("keyring"), false, true));

        // Cold start with NO sealed session on disk, or no prior keyring source, or already "file":
        // safe to use app-folder key without losing any existing sealed session.
        assert!(should_allow_linux_file_fallback(Some("keyring"), false, false));
        assert!(should_allow_linux_file_fallback(None, true, false));
        assert!(should_allow_linux_file_fallback(None, false, false));
        assert!(should_allow_linux_file_fallback(Some("file"), true, false));
    }

    #[test]
    fn resolve_pop_user_id_falls_back_to_jwt_subject_when_metadata_empty() {
        let mut creds = sample();
        assert_eq!(resolve_pop_user_id(&creds).as_deref(), Some("imp_u_test"));

        // Whitespace or missing user_id must fall back to JWT claim (`sub`/`user_id`/`imperal_id`)
        creds.user_id = Some("   ".to_string());
        assert_eq!(resolve_pop_user_id(&creds).as_deref(), Some("imp_u_test"));

        creds.user_id = None;
        creds.access_token = fake_jwt(r#"{"imperal_id":"imp_u_from_jwt","exp":4102444800}"#);
        assert_eq!(resolve_pop_user_id(&creds).as_deref(), Some("imp_u_from_jwt"));

        // Unparseable JWT with no stored user_id returns None cleanly
        creds.access_token = "not-a-jwt".to_string();
        assert_eq!(resolve_pop_user_id(&creds), None);
    }
}
