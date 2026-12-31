//! Webbee Desktop & Mobile — Isolated Data Plane Media Cache (LRU, ETag, SHA-256, Zero-Trust per-user)
//!
//! Architecture invariants (aligned with Master Spec v1.1 §8.2 & §9.2, future `imperal-client-core`):
//! - Per-user Zero-Trust directory: `<app_data_dir>/media_cache/u_<sha256_prefix16>/<file_id>.bin` (0700/0600).
//! - Metadata + LRU index stored in per-user SQLite `media_cache` table (`local_db_v2.rs`).
//! - Bounded Data Plane concurrency (`DATA_PLANE_MAX_CONCURRENT = 4`) so heavy media downloads
//!   never starve Control Plane SSE, chat send, Stop, or Consent cards.
//! - Supports `tdesktop`-style Data Plane pause (`set_data_plane_paused(true)`) during active
//!   scroll/drag/resize so background prefetches yield immediately to UI frames.
//! - Immediate Zero-Trust wipe on logout, account switch, or terminal session revocation.

use crate::chat_files::{
    extract_error_detail, first_str, is_file_bus_unsupported, sha256_hex, validate_file_id,
    FileBusContentResult, MAX_LOCAL_FILE_BYTES,
};
use crate::gateway::{b64_decode, b64_encode, upload_http_client as build_data_plane_client};
use crate::local_db_v2::{LocalMediaCacheRow, LocalMediaCacheStats};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tokio::sync::Semaphore;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const MEDIA_SUBDIR: &str = "media_cache";
const DATA_PLANE_MAX_CONCURRENT: usize = 4;

#[cfg(mobile)]
const DEFAULT_MEDIA_QUOTA_MB: u64 = 512;

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static DATA_PLANE_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();
static DATA_PLANE_PAUSED: AtomicBool = AtomicBool::new(false);

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

fn semaphore() -> &'static Semaphore {
    DATA_PLANE_SEMAPHORE.get_or_init(|| Semaphore::new(DATA_PLANE_MAX_CONCURRENT))
}

pub fn set_data_plane_paused(paused: bool) {
    DATA_PLANE_PAUSED.store(paused, Ordering::SeqCst);
}

pub fn is_data_plane_paused() -> bool {
    DATA_PLANE_PAUSED.load(Ordering::SeqCst)
}

fn default_base_dir() -> Result<PathBuf, String> {
    if let Some(dir) = APP_DATA_DIR.get() {
        return Ok(dir.join(MEDIA_SUBDIR));
    }
    dirs::data_dir()
        .map(|d| d.join("io.imperal.webbee.desktop").join(MEDIA_SUBDIR))
        .ok_or_else(|| "Unable to resolve platform data directory for media_cache".to_string())
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create media_cache dir: {}", e))?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn tighten_file_perms(path: &Path) {
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

pub fn user_dir_name(user_id: &str) -> Result<String, String> {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return Err("Empty imperal_id cannot open media_cache".to_string());
    }
    let digest = Sha256::digest(trimmed.as_bytes());
    let hex_str = hex::encode(digest);
    Ok(format!("u_{}", &hex_str[..16]))
}

pub fn user_dir_in(base_dir: &Path, user_id: &str) -> Result<PathBuf, String> {
    Ok(base_dir.join(user_dir_name(user_id)?))
}

pub fn file_rel_path(file_id: &str) -> Result<String, String> {
    let fid = validate_file_id(file_id)?;
    Ok(format!("{}.bin", fid))
}

pub fn file_abs_path_in(base_dir: &Path, user_id: &str, rel_path: &str) -> Result<PathBuf, String> {
    if rel_path.is_empty()
        || rel_path.contains("..")
        || rel_path.contains('/')
        || rel_path.contains('\\')
    {
        return Err("Invalid media_cache relative path".to_string());
    }
    Ok(user_dir_in(base_dir, user_id)?.join(rel_path))
}

/// Atomically writes bytes into `<base_dir>/u_<hash>/<file_id>.bin` with 0600 permissions.
pub fn write_blob_atomic_in(
    base_dir: &Path,
    user_id: &str,
    file_id: &str,
    bytes: &[u8],
) -> Result<(String, PathBuf), String> {
    let udir = user_dir_in(base_dir, user_id)?;
    ensure_private_dir(&udir)?;
    let rel = file_rel_path(file_id)?;
    let final_path = udir.join(&rel);
    let tmp_path = udir.join(format!(".{}.tmp.{}", rel, uuid::Uuid::new_v4()));
    fs::write(&tmp_path, bytes).map_err(|e| format!("Failed to write media cache temp file: {}", e))?;
    tighten_file_perms(&tmp_path);
    if let Err(err) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to commit media cache file: {}", err));
    }
    tighten_file_perms(&final_path);
    Ok((rel, final_path))
}

/// Reads a cached blob from disk if present and returns its bytes.
pub fn read_blob_in(base_dir: &Path, user_id: &str, rel_path: &str) -> Result<Option<Vec<u8>>, String> {
    let path = file_abs_path_in(base_dir, user_id, rel_path)?;
    if !path.is_file() {
        return Ok(None);
    }
    match fs::read(&path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(_) => Ok(None),
    }
}

pub fn remove_blobs_in(base_dir: &Path, user_id: &str, rows: &[LocalMediaCacheRow]) -> usize {
    let mut removed = 0usize;
    for row in rows {
        if let Ok(path) = file_abs_path_in(base_dir, user_id, &row.local_rel_path) {
            if fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

pub fn wipe_user_in(base_dir: &Path, user_id: &str) -> Result<bool, String> {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let dir = user_dir_in(base_dir, trimmed)?;
    if !dir.exists() {
        return Ok(false);
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("Failed to wipe user media_cache: {}", e))?;
    Ok(true)
}

pub fn wipe_user_sync(user_id: &str) -> Result<bool, String> {
    let base = default_base_dir()?;
    wipe_user_in(&base, user_id)
}

pub fn wipe_all_sync() -> Result<usize, String> {
    let base = default_base_dir()?;
    if !base.exists() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for entry in fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("u_") && fs::remove_dir_all(&p).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

fn active_quota_bytes() -> u64 {
    #[cfg(desktop)]
    {
        let s = crate::settings_store::load_settings_sync();
        let mb = crate::cache_store::clamp_limit_mb(s.cache_max_mb) as u64;
        mb * 1024 * 1024
    }
    #[cfg(mobile)]
    {
        DEFAULT_MEDIA_QUOTA_MB * 1024 * 1024
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaCacheStatus {
    pub entry_count: i64,
    pub total_bytes: i64,
    pub quota_bytes: u64,
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaPrefetchSummary {
    pub requested: usize,
    pub cached_hits: usize,
    pub fetched: usize,
    pub skipped_paused: usize,
    pub failed: usize,
}

/// Core Data Plane File Bus download with offline-first SQLite + disk LRU cache & ETag revalidation.
/// `priority`: 0 = visible in viewport (never skipped on pause), 1+ = background prefetch.
pub async fn fetch_file_content_cached(
    file_id: String,
    gateway_url: Option<String>,
    priority: u8,
    revalidate: bool,
) -> Result<FileBusContentResult, String> {
    let fid = validate_file_id(&file_id)?;
    let user_id_opt = crate::keychain::cached_user_id().await;

    // 1. Try local disk + SQLite cache first (instant offline-first hit)
    let mut cached_etag: Option<String> = None;
    let mut cached_row_and_bytes: Option<(LocalMediaCacheRow, Vec<u8>)> = None;

    if let Some(ref uid) = user_id_opt {
        if let Some(row) = crate::local_db::media_cache_get_for_current_user(fid.clone()).await {
            let uid_clone = uid.clone();
            let rel = row.local_rel_path.clone();
            let expected_sha = row.sha256.clone();
            let bytes_opt = tokio::task::spawn_blocking(move || {
                let base = default_base_dir().ok()?;
                let bytes = read_blob_in(&base, &uid_clone, &rel).ok().flatten()?;
                if !expected_sha.is_empty() && sha256_hex(&bytes) != expected_sha {
                    return None;
                }
                Some(bytes)
            })
            .await
            .ok()
            .flatten();

            if let Some(bytes) = bytes_opt {
                if !revalidate {
                    let size = bytes.len() as u64;
                    let data_base64 = b64_encode(&bytes);
                    return Ok(FileBusContentResult {
                        ok: true,
                        status: 200,
                        unsupported: false,
                        file_id: fid,
                        name: if row.name.is_empty() { None } else { Some(row.name) },
                        mime: if row.mime.is_empty() {
                            "application/octet-stream".to_string()
                        } else {
                            row.mime
                        },
                        size,
                        data_base64,
                        error: None,
                    });
                }
                if !row.etag.trim().is_empty() {
                    cached_etag = Some(row.etag.clone());
                }
                cached_row_and_bytes = Some((row, bytes));
            }
        }
    }

    // 2. Yield background prefetches while UI is actively scrolling/dragging (tdesktop pattern)
    if priority > 0 && is_data_plane_paused() {
        return Ok(FileBusContentResult {
            ok: false,
            status: 0,
            unsupported: false,
            file_id: fid,
            name: None,
            mime: "application/octet-stream".to_string(),
            size: 0,
            data_base64: String::new(),
            error: Some("Data plane paused during UI interaction".to_string()),
        });
    }

    // 3. Acquire bounded Data Plane concurrency permit (isolates from Control Plane SSE/chat)
    let _permit = semaphore()
        .acquire()
        .await
        .map_err(|_| "Data plane semaphore closed".to_string())?;

    let client = build_data_plane_client()?;
    let etag_hdr = cached_etag.clone();
    let lane = if priority == 0 {
        crate::gateway::RequestLane::Data
    } else {
        crate::gateway::RequestLane::Background
    };
    let resp = match crate::gateway::send_authed_opt(gateway_url.as_deref(), |gw| {
        let mut req = client
            .get(format!("{}/v1/files/{}/content", gw, fid))
            .header("X-Imperal-Lane", lane.as_header_value());
        if let Some(ref etag) = etag_hdr {
            req = req.header(reqwest::header::IF_NONE_MATCH, etag.as_str());
        }
        Ok(req)
    })
    .await
    {
        Ok(r) => r,
        Err(err) => {
            // Offline graceful fallback: if we had a cached blob during revalidation, serve it!
            if let Some((row, bytes)) = cached_row_and_bytes {
                let size = bytes.len() as u64;
                return Ok(FileBusContentResult {
                    ok: true,
                    status: 200,
                    unsupported: false,
                    file_id: fid,
                    name: if row.name.is_empty() { None } else { Some(row.name) },
                    mime: row.mime,
                    size,
                    data_base64: b64_encode(&bytes),
                    error: None,
                });
            }
            return Err(format!("Failed to download file content: {}", err));
        }
    };

    let status = resp.status().as_u16();
    if status == 304 {
        if let Some((row, bytes)) = cached_row_and_bytes {
            let size = bytes.len() as u64;
            return Ok(FileBusContentResult {
                ok: true,
                status: 200,
                unsupported: false,
                file_id: fid,
                name: if row.name.is_empty() { None } else { Some(row.name) },
                mime: row.mime,
                size,
                data_base64: b64_encode(&bytes),
                error: None,
            });
        }
    }

    let resp_etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let resp_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "application/octet-stream".to_string());

    if is_file_bus_unsupported(status) {
        let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        return Ok(FileBusContentResult {
            ok: false,
            status,
            unsupported: true,
            file_id: fid,
            name: None,
            mime: resp_mime,
            size: 0,
            data_base64: String::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        return Ok(FileBusContentResult {
            ok: false,
            status,
            unsupported: false,
            file_id: fid,
            name: None,
            mime: resp_mime,
            size: 0,
            data_base64: String::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} downloading file", status),
            )),
        });
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read file content body: {}", e))?;

    let (final_bytes, final_mime, final_name, final_b64): (Vec<u8>, String, Option<String>, String) =
        if resp_mime.eq_ignore_ascii_case("application/json") {
            if let Ok(payload) = serde_json::from_slice::<Value>(&raw_bytes) {
                if let Some(b64) = first_str(&payload, &["data_base64", "content_base64"]) {
                    let mime = first_str(&payload, &["mime", "mime_type"]).unwrap_or(resp_mime);
                    let name = first_str(&payload, &["name", "filename"]);
                    let decoded = b64_decode(&b64).unwrap_or_default();
                    (decoded, mime, name, b64)
                } else {
                    let v = raw_bytes.to_vec();
                    let b64 = b64_encode(&v);
                    (v, resp_mime, None, b64)
                }
            } else {
                let v = raw_bytes.to_vec();
                let b64 = b64_encode(&v);
                (v, resp_mime, None, b64)
            }
        } else {
            let v = raw_bytes.to_vec();
            let b64 = b64_encode(&v);
            (v, resp_mime, None, b64)
        };

    let size = final_bytes.len() as u64;

    // 4. Persist to isolated per-user disk cache + SQLite LRU index (best-effort, bounded by quota)
    if size > 0 && size <= MAX_LOCAL_FILE_BYTES {
        if let Some(uid) = user_id_opt {
            let quota_bytes = active_quota_bytes();
            let uid_write = uid.clone();
            let fid_write = fid.clone();
            let bytes_write = final_bytes;
            let write_res = tokio::task::spawn_blocking(move || {
                let base = default_base_dir()?;
                let sha = sha256_hex(&bytes_write);
                let (rel, _) = write_blob_atomic_in(&base, &uid_write, &fid_write, &bytes_write)?;
                Ok::<(String, String), String>((rel, sha))
            })
            .await;

            if let Ok(Ok((rel_path, sha))) = write_res {
                let evicted = crate::local_db::media_cache_put_and_enforce_for_current_user(
                    LocalMediaCacheRow {
                        file_id: fid.clone(),
                        sha256: sha,
                        etag: resp_etag,
                        mime: final_mime.clone(),
                        name: final_name.clone().unwrap_or_default(),
                        size_bytes: size as i64,
                        local_rel_path: rel_path,
                        last_accessed_at: 0,
                        created_at: String::new(),
                    },
                    quota_bytes as i64,
                )
                .await;

                if !evicted.is_empty() {
                    let uid_evict = uid;
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(base) = default_base_dir() {
                            remove_blobs_in(&base, &uid_evict, &evicted);
                        }
                    })
                    .await;
                }
            }
        }
    }

    Ok(FileBusContentResult {
        ok: true,
        status,
        unsupported: false,
        file_id: fid,
        name: final_name,
        mime: final_mime,
        size,
        data_base64: final_b64,
        error: None,
    })
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands (snake_case for tauriArgNames.test.ts compliance)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_stats() -> Result<MediaCacheStatus, String> {
    let stats: LocalMediaCacheStats = crate::local_db::media_cache_stats_for_current_user().await;
    Ok(MediaCacheStatus {
        entry_count: stats.entry_count,
        total_bytes: stats.total_bytes,
        quota_bytes: active_quota_bytes(),
        paused: is_data_plane_paused(),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_clear() -> Result<MediaCacheStatus, String> {
    let uid = crate::keychain::cached_user_id().await;
    let _ = crate::local_db::media_cache_clear_for_current_user().await;
    if let Some(u) = uid {
        let _ = tokio::task::spawn_blocking(move || wipe_user_sync(&u)).await;
    }
    media_cache_stats().await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_set_paused(paused: bool) -> Result<bool, String> {
    set_data_plane_paused(paused);
    Ok(is_data_plane_paused())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn media_cache_prefetch(
    file_ids: Vec<String>,
    gateway_url: Option<String>,
) -> Result<MediaPrefetchSummary, String> {
    let mut summary = MediaPrefetchSummary {
        requested: file_ids.len(),
        cached_hits: 0,
        fetched: 0,
        skipped_paused: 0,
        failed: 0,
    };

    for fid_raw in file_ids.into_iter().take(16) {
        if is_data_plane_paused() {
            summary.skipped_paused += 1;
            continue;
        }
        let Ok(fid) = validate_file_id(&fid_raw) else {
            summary.failed += 1;
            continue;
        };
        if crate::local_db::media_cache_get_for_current_user(fid.clone())
            .await
            .is_some()
        {
            summary.cached_hits += 1;
            continue;
        }
        match fetch_file_content_cached(fid, gateway_url.clone(), 1, false).await {
            Ok(res) if res.ok => summary.fetched += 1,
            _ => summary.failed += 1,
        }
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_db::UserDb;

    fn temp_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "webbee_media_cache_test_{}_{}",
            label,
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn per_user_isolation_atomic_write_and_zero_trust_wipe() {
        let root = temp_root("isolation");
        let payload = b"hello file bus binary payload";
        let (rel, path) = write_blob_atomic_in(&root, "imp_u_alice", "file_123", payload)
            .expect("atomic write");
        assert_eq!(rel, "file_123.bin");
        assert!(path.is_file());

        // Bob cannot see Alice's file
        assert!(read_blob_in(&root, "imp_u_bob", &rel).unwrap().is_none());
        assert_eq!(
            read_blob_in(&root, "imp_u_alice", &rel).unwrap().as_deref(),
            Some(payload.as_slice())
        );

        // Path traversal is rejected
        assert!(file_abs_path_in(&root, "imp_u_alice", "../escape.bin").is_err());
        assert!(file_abs_path_in(&root, "imp_u_alice", "sub/file.bin").is_err());

        // Wipe Alice leaves no files
        assert!(wipe_user_in(&root, "imp_u_alice").unwrap());
        assert!(read_blob_in(&root, "imp_u_alice", &rel).unwrap().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lru_eviction_removes_oldest_disk_blobs_and_sqlite_rows() {
        let root = temp_root("lru");
        let db_root = root.join("db");
        let media_root = root.join("media");
        let mut db = UserDb::open_in(&db_root, "imp_u_lru").expect("open db");

        for (i, fid) in ["f_old", "f_mid", "f_new"].iter().enumerate() {
            let bytes = vec![(i as u8) + 1; 1000];
            let (rel, _) = write_blob_atomic_in(&media_root, "imp_u_lru", fid, &bytes).unwrap();
            db.media_cache_put(&LocalMediaCacheRow {
                file_id: (*fid).to_string(),
                sha256: sha256_hex(&bytes),
                etag: format!("\"etag-{}\"", i),
                mime: "image/png".to_string(),
                name: format!("{}.png", fid),
                size_bytes: bytes.len() as i64,
                local_rel_path: rel,
                last_accessed_at: 1000 + (i as i64) * 100,
                created_at: "2026-12-31T21:00:00Z".to_string(),
            })
            .unwrap();
        }

        // Enforce 2000 byte target -> f_old must be evicted from both SQLite and disk
        let evicted = db.media_cache_evict_lru(2000).unwrap();
        assert_eq!(evicted.len(), 1);
        assert_eq!(evicted[0].file_id, "f_old");
        let removed_files = remove_blobs_in(&media_root, "imp_u_lru", &evicted);
        assert_eq!(removed_files, 1);

        assert!(read_blob_in(&media_root, "imp_u_lru", "f_old.bin").unwrap().is_none());
        assert!(read_blob_in(&media_root, "imp_u_lru", "f_mid.bin").unwrap().is_some());
        assert!(read_blob_in(&media_root, "imp_u_lru", "f_new.bin").unwrap().is_some());
        assert_eq!(db.media_cache_stats().unwrap().total_bytes, 2000);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn data_plane_pause_flag_toggles_cleanly() {
        set_data_plane_paused(true);
        assert!(is_data_plane_paused());
        set_data_plane_paused(false);
        assert!(!is_data_plane_paused());
    }
}
