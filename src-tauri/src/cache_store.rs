//! The desktop's one local cache (owner 12-12: "надёжное кеширование локально ... сколько максимум и какую папку
//! можно занимать, чтобы комп не переполнился").
//!
//! - One cache folder: `settings.cache_dir`, or `~/.imperal/cache` when empty.
//! - One size limit: `settings.cache_max_mb`, kept between CACHE_MIN_MB and CACHE_MAX_MB.
//! - Over the limit, the oldest files (by last change) go first until the folder is at 90% of the limit.
//! - The built-in browser's HTTP cache (`~/Library/Caches/<bundle id>` on macOS) is counted and can be cleared;
//!   its web storage (settings, sign-in) is never touched.
//! - The updater's log is cut to its last LOG_KEEP_BYTES, so it cannot grow forever.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const CACHE_MIN_MB: u32 = 200;
pub const CACHE_MAX_MB: u32 = 20_480;
pub const CACHE_DEFAULT_MB: u32 = 2_048;
const LOG_KEEP_BYTES: u64 = 1024 * 1024;
const BUNDLE_ID: &str = "io.imperal.webbee.desktop";

/// The limit the person chose, kept inside the allowed range.
pub fn clamp_limit_mb(mb: u32) -> u32 {
    if mb == 0 {
        CACHE_DEFAULT_MB
    } else {
        mb.clamp(CACHE_MIN_MB, CACHE_MAX_MB)
    }
}

const MARKER: &str = ".webbee-cache";
const SUBDIR: &str = "webbee-cache";

/// The cache folder. A chosen folder is never used (or emptied) itself: Webbee keeps its own subfolder
/// `webbee-cache` inside it, so choosing e.g. Documents can never delete the person's files. A filesystem root or
/// the home folder itself is refused (the default is used). Empty / relative = ~/.imperal/cache.
pub fn cache_root(chosen: &str) -> Option<PathBuf> {
    let default = dirs::home_dir().map(|h| h.join(".imperal").join("cache"));
    let trimmed = chosen.trim();
    if trimmed.is_empty() {
        return default;
    }
    let p = PathBuf::from(trimmed);
    if !p.is_absolute() || p.parent().is_none() || dirs::home_dir().as_deref() == Some(p.as_path()) {
        return default;
    }
    Some(p.join(SUBDIR))
}

/// Create the cache folder with Webbee's own marker; only a folder holding the marker is ever emptied.
fn ensure_root(root: &Path) -> bool {
    if fs::create_dir_all(root).is_err() {
        return false;
    }
    let marker = root.join(MARKER);
    marker.exists() || fs::write(&marker, b"webbee desktop cache - files here may be deleted by Webbee\n").is_ok()
}

fn is_our_cache(root: &Path) -> bool {
    root.join(MARKER).is_file()
}

/// The built-in browser's HTTP cache (safe to clear; web storage lives elsewhere).
fn webview_http_cache_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(c) = dirs::cache_dir() {
        out.push(c.join(BUNDLE_ID));
    }
    out
}

struct Entry {
    path: PathBuf,
    size: u64,
    changed: SystemTime,
}

fn walk(dir: &Path, out: &mut Vec<Entry>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for item in rd.flatten() {
        let Ok(meta) = fs::symlink_metadata(item.path()) else { continue };
        if meta.file_type().is_symlink() {
            continue; // never follow links out of the cache
        }
        if meta.is_dir() {
            walk(&item.path(), out);
        } else if item.file_name() == MARKER {
            continue; // Webbee's own marker is never counted or deleted
        } else {
            out.push(Entry {
                path: item.path(),
                size: meta.len(),
                changed: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            });
        }
    }
}

pub fn dir_size(dir: &Path) -> u64 {
    let mut v = Vec::new();
    walk(dir, &mut v);
    v.iter().map(|e| e.size).sum()
}

/// Delete the oldest files until the folder is at most `target` bytes. Returns the bytes freed.
pub fn evict_oldest(dir: &Path, target: u64) -> u64 {
    let mut files = Vec::new();
    walk(dir, &mut files);
    let mut total: u64 = files.iter().map(|e| e.size).sum();
    if total <= target {
        return 0;
    }
    files.sort_by_key(|e| e.changed);
    let mut freed = 0;
    for f in files {
        if total <= target {
            break;
        }
        if fs::remove_file(&f.path).is_ok() {
            total = total.saturating_sub(f.size);
            freed += f.size;
        }
    }
    freed
}

/// Keep only the last `keep` bytes of a log file.
pub fn trim_log(path: &Path, keep: u64) {
    let Ok(meta) = fs::metadata(path) else { return };
    if meta.len() <= keep {
        return;
    }
    if let Ok(bytes) = fs::read(path) {
        let start = bytes.len().saturating_sub(keep as usize);
        let _ = fs::write(path, &bytes[start..]);
    }
}

#[derive(Debug, Serialize, Clone)]
pub struct CacheUsage {
    pub root: String,
    pub root_bytes: u64,
    pub webview_cache_bytes: u64,
    pub limit_mb: u32,
    pub min_mb: u32,
    pub max_mb: u32,
}

fn usage_for(dir: &str, limit_mb: u32) -> CacheUsage {
    let root = cache_root(dir);
    let root_bytes = root.as_deref().map(dir_size).unwrap_or(0);
    let webview_cache_bytes = webview_http_cache_dirs().iter().map(|d| dir_size(d)).sum();
    CacheUsage {
        root: root.map(|p| p.display().to_string()).unwrap_or_default(),
        root_bytes,
        webview_cache_bytes,
        limit_mb: clamp_limit_mb(limit_mb),
        min_mb: CACHE_MIN_MB,
        max_mb: CACHE_MAX_MB,
    }
}

/// Bring everything under the limit: the cache folder (oldest first, down to 90% of the limit), the browser's HTTP
/// cache (cleared when over the limit on its own), and the updater log (cut to its tail).
pub fn enforce(dir: &str, limit_mb: u32) -> u64 {
    let limit = clamp_limit_mb(limit_mb) as u64 * 1024 * 1024;
    let mut freed = 0;
    if let Some(root) = cache_root(dir) {
        if ensure_root(&root) && is_our_cache(&root) && dir_size(&root) > limit {
            freed += evict_oldest(&root, limit / 10 * 9);
        }
    }
    for d in webview_http_cache_dirs() {
        if dir_size(&d) > limit {
            freed += evict_oldest(&d, limit / 10 * 9);
        }
    }
    if let Some(h) = dirs::home_dir() {
        trim_log(&h.join(".imperal").join("updates").join("last-update.log"), LOG_KEEP_BYTES);
    }
    freed
}

#[tauri::command]
pub fn cache_usage() -> CacheUsage {
    let s = crate::settings_store::load_settings_sync();
    usage_for(&s.cache_dir, s.cache_max_mb)
}

/// "Clear": the cache folder and the browser's HTTP cache are emptied; settings and sign-in stay.
#[tauri::command]
pub fn cache_clear() -> CacheUsage {
    let s = crate::settings_store::load_settings_sync();
    if let Some(root) = cache_root(&s.cache_dir) {
        if is_our_cache(&root) {
            evict_oldest(&root, 0);
            let _ = ensure_root(&root); // the marker itself is kept / restored
        }
    }
    for d in webview_http_cache_dirs() {
        evict_oldest(&d, 0);
    }
    usage_for(&s.cache_dir, s.cache_max_mb)
}

#[tauri::command]
pub fn cache_enforce() -> CacheUsage {
    let s = crate::settings_store::load_settings_sync();
    enforce(&s.cache_dir, s.cache_max_mb);
    usage_for(&s.cache_dir, s.cache_max_mb)
}

/// At start and then every hour, in the background.
pub fn start_background_enforcer() {
    std::thread::spawn(|| loop {
        let s = crate::settings_store::load_settings_sync();
        enforce(&s.cache_dir, s.cache_max_mb);
        std::thread::sleep(std::time::Duration::from_secs(3600));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("webbee-cache-test-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_limit_stays_in_range() {
        assert_eq!(clamp_limit_mb(0), CACHE_DEFAULT_MB);
        assert_eq!(clamp_limit_mb(10), CACHE_MIN_MB);
        assert_eq!(clamp_limit_mb(999_999), CACHE_MAX_MB);
        assert_eq!(clamp_limit_mb(4096), 4096);
    }

    #[test]
    fn oldest_files_go_first_until_under_target() {
        let d = tmp("evict");
        for (i, name) in ["old", "mid", "new"].iter().enumerate() {
            fs::write(d.join(name), vec![0u8; 1000]).unwrap();
            if i < 2 {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        let freed = evict_oldest(&d, 2000);
        assert_eq!(freed, 1000);
        assert!(!d.join("old").exists());
        assert!(d.join("mid").exists() && d.join("new").exists());
        assert_eq!(evict_oldest(&d, 5000), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_log_keeps_its_tail() {
        let d = tmp("log");
        let p = d.join("last-update.log");
        fs::write(&p, b"0123456789").unwrap();
        trim_log(&p, 4);
        assert_eq!(fs::read(&p).unwrap(), b"6789");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_chosen_folder_is_never_used_itself() {
        let def = cache_root("").unwrap();
        assert!(def.ends_with(".imperal/cache"));
        assert_eq!(cache_root("relative/path"), Some(def.clone()));
        assert_eq!(cache_root("/"), Some(def.clone()));
        let home = dirs::home_dir().unwrap();
        assert_eq!(cache_root(home.to_str().unwrap()), Some(def));
        assert_eq!(cache_root("/Users/x/Documents"), Some(PathBuf::from("/Users/x/Documents/webbee-cache")));
    }

    #[test]
    fn only_a_marked_folder_is_emptied() {
        let d = tmp("marker");
        fs::write(d.join("precious.txt"), b"keep").unwrap();
        assert!(!is_our_cache(&d));
        let ours = d.join(SUBDIR);
        assert!(ensure_root(&ours) && is_our_cache(&ours));
        let _ = fs::remove_dir_all(&d);
    }
}
