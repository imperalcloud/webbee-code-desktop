// Webbee — OS Keychain & Credentials Synchronization
// Desktop: macOS/OS Keychain via `keyring` crate + atomic sync with ~/.imperal/credentials.json (flock).
// Mobile (iOS/Android): App sandbox data dir (0600) registered during Tauri setup.
// Exact field names compatible with imperal-mcp & webbee CLI:
// access_token, refresh_token, access_expires_at (f64), email, user_id

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
const KEYCHAIN_SERVICE: &str = "io.imperal.webbee";
#[cfg(not(any(target_os = "ios", target_os = "android")))]
const KEYCHAIN_USER: &str = "current_session";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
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

fn get_legacy_credentials_path() -> Option<PathBuf> {
    get_imperal_dir().map(|d| d.join("credentials.json"))
}

fn get_credentials_lock_path() -> Option<PathBuf> {
    get_imperal_dir().map(|d| d.join("credentials.lock"))
}

pub struct FileLock {
    #[cfg(unix)]
    file: Option<fs::File>,
}

impl FileLock {
    pub fn acquire(exclusive: bool) -> Self {
        #[cfg(unix)]
        {
            if let Some(lock_path) = get_credentials_lock_path() {
                if let Some(parent) = lock_path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let mut options = OpenOptions::new();
                options.read(true).write(true).create(true);
                options.mode(0o600);
                if let Ok(file) = options.open(&lock_path) {
                    let fd = file.as_raw_fd();
                    let op = if exclusive { libc::LOCK_EX } else { libc::LOCK_SH };
                    unsafe {
                        libc::flock(fd, op);
                    }
                    return FileLock { file: Some(file) };
                }
            }
        }
        FileLock {
            #[cfg(unix)]
            file: None,
        }
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            if let Some(ref file) = self.file {
                let fd = file.as_raw_fd();
                unsafe {
                    libc::flock(fd, libc::LOCK_UN);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn get_credentials() -> Result<StoredCredentials, String> {
    // 1. Desktop: try reading from OS Keychain first
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER) {
            if let Ok(password) = entry.get_password() {
                if let Ok(creds) = serde_json::from_str::<StoredCredentials>(&password) {
                    if !creds.access_token.is_empty() {
                        return Ok(creds);
                    }
                }
            }
        }
    }

    // 2. Sandbox file (mobile) or ~/.imperal/credentials.json fallback (desktop)
    let _lock = FileLock::acquire(false);
    if let Some(path) = get_legacy_credentials_path() {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(creds) = serde_json::from_str::<StoredCredentials>(&content) {
                    return Ok(creds);
                }
            }
        }
    }

    Ok(StoredCredentials::default())
}

#[tauri::command]
pub async fn save_credentials(creds: StoredCredentials) -> Result<(), String> {
    let json_str = serde_json::to_string_pretty(&creds).map_err(|e| e.to_string())?;

    // 1. Desktop: save to OS Keychain
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let keychain_saved = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)
        .ok()
        .and_then(|entry| entry.set_password(&json_str).ok())
        .is_some();
    #[cfg(any(target_os = "ios", target_os = "android"))]
    let keychain_saved = false;

    // 2. Acquire exclusive lock and write credentials.json atomically with 0600 mode
    let mut disk_saved = false;
    let _lock = FileLock::acquire(true);
    if let Some(path) = get_legacy_credentials_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }

            let tmp_path = parent.join(format!(".credentials.{}.tmp", std::process::id()));
            #[cfg(unix)]
            {
                let mut options = OpenOptions::new();
                options.write(true).create(true).truncate(true).mode(0o600);
                if let Ok(mut file) = options.open(&tmp_path) {
                    if file.write_all(json_str.as_bytes()).is_ok() && file.sync_all().is_ok() {
                        if fs::rename(&tmp_path, &path).is_ok() {
                            disk_saved = true;
                        }
                    }
                }
                let _ = fs::remove_file(&tmp_path);
            }
            #[cfg(not(unix))]
            {
                if fs::write(&path, &json_str).is_ok() {
                    disk_saved = true;
                }
            }
        }
    }

    if !keychain_saved && !disk_saved {
        return Err("Failed to save credentials to both OS Keychain and filesystem".to_string());
    }

    Ok(())
}

#[tauri::command]
pub async fn clear_credentials() -> Result<(), String> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER) {
            let _ = entry.delete_password();
        }
    }

    let _lock = FileLock::acquire(true);
    if let Some(path) = get_legacy_credentials_path() {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stored_credentials_serialization() {
        let creds = StoredCredentials {
            access_token: "imp_at_test123".to_string(),
            refresh_token: Some("imp_rt_test456".to_string()),
            access_expires_at: Some(1780000000.0),
            email: Some("admin@imperal.io".to_string()),
            user_id: Some("imp_u_test".to_string()),
            nickname: Some("Admin".to_string()),
            plan: Some("pro".to_string()),
            plan_status: Some("active".to_string()),
            api_url: Some("https://api.imperal.io".to_string()),
        };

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
        assert_eq!(parsed.email.as_deref(), Some("dev@imperal.io"));
    }
}
static REFRESH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn refresh_mutex() -> &'static tokio::sync::Mutex<()> {
    REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn decode_base64url_no_pad(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

/// Extract the `exp` UNIX timestamp (seconds) from a JWT access token without verifying signature.
pub fn jwt_exp_unix(token: &str) -> Option<f64> {
    let payload_b64 = token.trim().split('.').nth(1)?;
    let decoded = decode_base64url_no_pad(payload_b64)?;
    let val: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    val.get("exp").and_then(|v| v.as_f64())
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

/// Single-flight JWT refresh against `{gateway_url}/v1/auth/refresh`.
/// Safe to call concurrently from many Tauri commands and `gateway_http_request`.
pub async fn refresh_credentials_if_needed(
    gateway_url: &str,
    force: bool,
) -> Result<StoredCredentials, String> {
    let current = get_credentials().await?;
    if !force && !is_token_expiring_soon(&current, 60.0) {
        return Ok(current);
    }

    let _guard = refresh_mutex().lock().await;

    // Re-read after acquiring lock: another concurrent request may have refreshed already.
    let latest = get_credentials().await?;
    if !force && !is_token_expiring_soon(&latest, 60.0) {
        return Ok(latest);
    }
    // Even under `force`, if the token changed while we waited on the lock and is fresh, reuse it.
    if force
        && !latest.access_token.trim().is_empty()
        && latest.access_token != current.access_token
        && !is_token_expiring_soon(&latest, 30.0)
    {
        return Ok(latest);
    }

    let refresh_token = latest
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let Some(rt) = refresh_token else {
        if !force && !latest.access_token.trim().is_empty() {
            return Ok(latest);
        }
        return Err("Session expired — please sign in again".to_string());
    };

    let gw = gateway_url.trim().trim_end_matches('/');
    let gw = if gw.is_empty() {
        "https://auth.imperal.io"
    } else {
        gw
    };
    let url = format!("{}/v1/auth/refresh", gw);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to build refresh HTTP client: {}", e))?;

    let resp = client
        .post(&url)
        .header("Accept", "application/json")
        .json(&serde_json::json!({ "refresh_token": rt }))
        .send()
        .await
        .map_err(|e| format!("Failed to refresh session: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Session refresh failed (HTTP {}): {}", status, body));
    }

    let payload: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid refresh response: {}", e))?;

    let new_access = payload
        .get("access_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Refresh response missing access_token".to_string())?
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
        .or_else(|| {
            payload
                .get("expires_in")
                .and_then(|v| v.as_f64())
                .map(|secs| unix_now_secs() + secs)
        })
        .or(latest.access_expires_at);

    let updated = StoredCredentials {
        access_token: new_access,
        refresh_token: new_refresh,
        access_expires_at: new_expires_at,
        email: latest.email.clone(),
        user_id: latest.user_id.clone(),
        nickname: latest.nickname.clone(),
        plan: latest.plan.clone(),
        plan_status: latest.plan_status.clone(),
        api_url: latest.api_url.clone().or_else(|| Some(gw.to_string())),
    };

    let _ = save_credentials(updated.clone()).await;
    Ok(updated)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn refresh_stored_credentials(
    gateway_url: Option<String>,
    force: Option<bool>,
) -> Result<StoredCredentials, String> {
    let settings = crate::settings_store::load_settings_sync();
    let gw = gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&settings.gateway_url);
    refresh_credentials_if_needed(gw, force.unwrap_or(false)).await
}

#[cfg(test)]
mod jwt_refresh_tests {
    use super::*;

    fn fake_jwt_with_exp(exp: i64) -> String {
        // {"alg":"HS256","typ":"JWT"} -> eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9
        let payload = format!(r#"{{"sub":"imp_test","exp":{}}}"#, exp);
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let bytes = payload.as_bytes();
        let mut enc = String::new();
        let mut i = 0;
        while i < bytes.len() {
            let b0 = bytes[i] as u32;
            let b1 = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
            let b2 = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            enc.push(TABLE[((n >> 18) & 63) as usize] as char);
            enc.push(TABLE[((n >> 12) & 63) as usize] as char);
            if i + 1 < bytes.len() {
                enc.push(TABLE[((n >> 6) & 63) as usize] as char);
            }
            if i + 2 < bytes.len() {
                enc.push(TABLE[(n & 63) as usize] as char);
            }
            i += 3;
        }
        format!("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.{}.sig", enc)
    }

    #[test]
    fn detects_expired_and_fresh_jwt() {
        let now = unix_now_secs() as i64;
        let expired = StoredCredentials {
            access_token: fake_jwt_with_exp(now - 120),
            ..Default::default()
        };
        assert!(is_token_expiring_soon(&expired, 60.0));

        let fresh = StoredCredentials {
            access_token: fake_jwt_with_exp(now + 600),
            ..Default::default()
        };
        assert!(!is_token_expiring_soon(&fresh, 60.0));
    }
}
