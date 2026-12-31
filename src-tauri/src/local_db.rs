//! Webbee Desktop & Mobile — Local-First SQLite Store (WAL mode, Zero-Trust per-user isolation)
//!
//! Security & Architecture invariants:
//! - One isolated SQLite database file per `imperal_id`: `u_<sha256_prefix16>.sqlite` (0600 perms).
//! - ZERO auth secrets, tokens, passwords, or private keys are ever persisted in SQLite.
//! - Every Tauri command resolves the active user exclusively from `keychain::cached_user_id()`.
//! - Immediate Zero-Trust wipe on logout, account switch, or terminal session revocation.
//! - Immediate Zero-Trust conversation/project/agent purge on `share.revoked` or `access_revoked`.
//! - Aligned 1:1 with Realtime Chat Sync v1 (`sha256=24d93225b7ab`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

pub use crate::local_db_v2::{
    build_fts5_match_query, validate_kv_key, LocalBalanceSnapshot, LocalKvEntry,
    LocalMediaCacheRow, LocalMediaCacheStats, LocalMessageSearchHit,
};

pub const SCHEMA_VERSION: i32 = 2;
const DB_SUBDIR: &str = "local_db";

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_app_data_dir(dir: PathBuf) {
    let _ = APP_DATA_DIR.set(dir);
}

fn default_base_dir() -> Result<PathBuf, String> {
    if let Some(dir) = APP_DATA_DIR.get() {
        return Ok(dir.join(DB_SUBDIR));
    }
    dirs::data_dir()
        .map(|d| d.join("io.imperal.webbee.desktop").join(DB_SUBDIR))
        .ok_or_else(|| "Unable to resolve platform data directory for local_db".to_string())
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create local_db dir: {}", e))?;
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

pub fn db_filename_for_user(user_id: &str) -> Result<String, String> {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return Err("Empty imperal_id cannot open local_db".to_string());
    }
    let digest = Sha256::digest(trimmed.as_bytes());
    let hex_str = hex::encode(digest);
    Ok(format!("u_{}.sqlite", &hex_str[..16]))
}

pub fn db_path_in(base_dir: &Path, user_id: &str) -> Result<PathBuf, String> {
    Ok(base_dir.join(db_filename_for_user(user_id)?))
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn now_iso_millis() -> String {
    crate::rooms::epoch_ms_to_iso(now_epoch_ms())
}

/// Validates canonical `client_msg_id`: 1..=128 chars, `[A-Za-z0-9_.:-]`.
pub fn is_valid_client_msg_id(id: &str) -> bool {
    let len = id.len();
    (1..=128).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

// ---------------------------------------------------------------------------
// Serializable Domain Models
// ---------------------------------------------------------------------------

fn default_kind_chat() -> String {
    "chat".to_string()
}

fn default_status_delivered() -> String {
    "delivered".to_string()
}

fn default_msg_type() -> String {
    "message".to_string()
}

fn default_outbox_kind() -> String {
    "chat_send".to_string()
}

fn default_outbox_status() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalConversation {
    pub id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub title_generated: bool,
    #[serde(default = "default_kind_chat")]
    pub kind: String,
    #[serde(default)]
    pub primary_surface: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub message_count: i64,
    #[serde(default)]
    pub preview: String,
    #[serde(default)]
    pub last_seq: i64,
    #[serde(default)]
    pub local_read_seq: i64,
    #[serde(default)]
    pub unread_count: i64,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub access_json: Option<String>,
    #[serde(default)]
    pub raw_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalMessage {
    pub id: String,
    #[serde(default)]
    pub client_msg_id: Option<String>,
    pub conversation_id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub seq: i64,
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_status_delivered")]
    pub status: String,
    #[serde(rename = "type", default = "default_msg_type")]
    pub msg_type: String,
    #[serde(default)]
    pub surface: String,
    #[serde(default)]
    pub actor_id: String,
    #[serde(default)]
    pub attachments_json: Option<String>,
    #[serde(default)]
    pub meta_json: Option<String>,
    #[serde(default)]
    pub ts: String,
    #[serde(default)]
    pub optimistic_state: Option<String>,
    #[serde(default)]
    pub raw_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalOutboxEntry {
    pub client_msg_id: String,
    pub conversation_id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default = "default_outbox_kind")]
    pub kind: String,
    pub payload_json: String,
    #[serde(default = "default_outbox_status")]
    pub status: String,
    #[serde(default)]
    pub attempts: i64,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalProjectRow {
    pub id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_shared: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub updated_at: String,
    pub data_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalSharedRow {
    pub id: String,
    #[serde(default)]
    pub resource_type: String,
    #[serde(default)]
    pub resource_id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub updated_at: String,
    pub data_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalAgentRow {
    pub id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub updated_at: String,
    pub data_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalFileMetaRow {
    pub id: String,
    pub scope_key: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub updated_at: String,
    pub data_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalAppCacheRow {
    pub id: String,
    pub bucket: String,
    #[serde(default)]
    pub updated_at: String,
    pub data_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LocalSyncCursor {
    pub scope_key: String,
    #[serde(default)]
    pub last_seq: i64,
    #[serde(default)]
    pub last_event_id: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LocalMessageBounds {
    pub count: i64,
    pub min_seq: i64,
    pub max_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalBootstrapSnapshot {
    pub user_id: String,
    pub schema_version: i32,
    pub conversations: Vec<LocalConversation>,
    pub projects: Vec<LocalProjectRow>,
    pub shared_with_me: Vec<LocalSharedRow>,
    pub agents: Vec<LocalAgentRow>,
    pub files_meta: Vec<LocalFileMetaRow>,
    pub installed_apps: Vec<LocalAppCacheRow>,
    pub marketplace_apps: Vec<LocalAppCacheRow>,
    pub outbox: Vec<LocalOutboxEntry>,
    pub sync_cursors: Vec<LocalSyncCursor>,
    #[serde(default)]
    pub balance_snapshot: Option<LocalBalanceSnapshot>,
}

// ---------------------------------------------------------------------------
// Connection + Migration Engine (WAL mode) + Zero-Trust Wipe
// ---------------------------------------------------------------------------

pub struct UserDb {
    user_id: String,
    path: PathBuf,
    conn: Connection,
}

impl UserDb {
    pub fn open_in(base_dir: &Path, user_id: &str) -> Result<Self, String> {
        ensure_private_dir(base_dir)?;
        let path = db_path_in(base_dir, user_id)?;
        let conn = Connection::open(&path)
            .map_err(|e| format!("Failed to open SQLite local_db: {}", e))?;
        tighten_file_perms(&path);
        configure_pragmas(&conn)?;
        run_migrations(&conn)?;
        Ok(Self {
            user_id: user_id.trim().to_string(),
            path,
            conn,
        })
    }

    pub fn user_id(&self) -> &str {
        &self.user_id
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

fn configure_pragmas(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("Failed to configure SQLite PRAGMAs: {}", e))
}

fn run_migrations(conn: &Connection) -> Result<(), String> {
    let current: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| format!("Failed to read SQLite user_version: {}", e))?;
    if current >= SCHEMA_VERSION {
        return Ok(());
    }
    if current < 1 {
        conn.execute_batch(
            "BEGIN IMMEDIATE;

            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                project_id TEXT,
                title TEXT NOT NULL DEFAULT '',
                title_generated INTEGER NOT NULL DEFAULT 0,
                kind TEXT NOT NULL DEFAULT 'chat',
                primary_surface TEXT NOT NULL DEFAULT '',
                pinned INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                message_count INTEGER NOT NULL DEFAULT 0,
                preview TEXT NOT NULL DEFAULT '',
                last_seq INTEGER NOT NULL DEFAULT 0,
                local_read_seq INTEGER NOT NULL DEFAULT 0,
                unread_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT '',
                is_draft INTEGER NOT NULL DEFAULT 0,
                access_json TEXT,
                raw_json TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_conversations_order
                ON conversations(archived, pinned DESC, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_conversations_project
                ON conversations(project_id);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY NOT NULL,
                client_msg_id TEXT UNIQUE,
                conversation_id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                seq INTEGER NOT NULL DEFAULT 0,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'delivered',
                msg_type TEXT NOT NULL DEFAULT 'message',
                surface TEXT NOT NULL DEFAULT '',
                actor_id TEXT NOT NULL DEFAULT '',
                attachments_json TEXT,
                meta_json TEXT,
                ts TEXT NOT NULL DEFAULT '',
                optimistic_state TEXT,
                raw_json TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conv_seq
                ON messages(conversation_id, seq ASC, ts ASC);
            CREATE INDEX IF NOT EXISTS idx_messages_client_id
                ON messages(client_msg_id);

            CREATE TABLE IF NOT EXISTS outbox (
                client_msg_id TEXT PRIMARY KEY NOT NULL,
                conversation_id TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'chat_send',
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_outbox_status_created
                ON outbox(status, created_at ASC);
            CREATE INDEX IF NOT EXISTS idx_outbox_conv
                ON outbox(conversation_id);

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY NOT NULL,
                owner_id TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL DEFAULT '',
                is_shared INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_projects_updated
                ON projects(archived, updated_at DESC);

            CREATE TABLE IF NOT EXISTS shared_with_me (
                id TEXT PRIMARY KEY NOT NULL,
                resource_type TEXT NOT NULL DEFAULT '',
                resource_id TEXT NOT NULL DEFAULT '',
                owner_id TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'active',
                updated_at TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_resource
                ON shared_with_me(resource_type, resource_id);

            CREATE TABLE IF NOT EXISTS agents (
                id TEXT PRIMARY KEY NOT NULL,
                session_id TEXT NOT NULL DEFAULT '',
                owner_id TEXT NOT NULL DEFAULT '',
                project_id TEXT,
                category TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agents_project
                ON agents(project_id);

            CREATE TABLE IF NOT EXISTS files_meta (
                id TEXT PRIMARY KEY NOT NULL,
                scope_key TEXT NOT NULL DEFAULT '',
                project_id TEXT,
                owner_id TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_files_scope
                ON files_meta(scope_key);

            CREATE TABLE IF NOT EXISTS apps_cache (
                id TEXT PRIMARY KEY NOT NULL,
                bucket TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_apps_bucket
                ON apps_cache(bucket);

            CREATE TABLE IF NOT EXISTS sync_cursors (
                scope_key TEXT PRIMARY KEY NOT NULL,
                last_seq INTEGER NOT NULL DEFAULT 0,
                last_event_id TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            );

            PRAGMA user_version = 1;
            COMMIT;",
        )
        .map_err(|e| format!("Failed to run SQLite migration v1: {}", e))?;
    }
    if current < 2 {
        crate::local_db_v2::migrate_to_v2(conn)?;
    }
    sanitize_poisoned_sync_cursors(conn)?;
    Ok(())
}

/// Validates canonical Gateway SSE cursor IDs for Channel A (`hub:conversations`)
/// and Channel B (`conv:{id}`). Accepts:
/// - Signed Gateway v2 cursor: `v2.<payload>.<sig>` (ASCII `[A-Za-z0-9._-]`, <= 512 bytes)
/// - Redis Stream ID: `<digits>-<digits>`
/// - Pure numeric SSE event ID: `<digits>` (1..=20 digits)
/// Strictly rejects control/sentinel strings (`"revoked"`, `"error"`, etc.) and
/// business entity IDs (e.g., `"app/github-connector-extension"`, `"conv_..."`).
pub fn is_valid_sync_cursor_id(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 || s.contains('\0') {
        return false;
    }
    if s.eq_ignore_ascii_case("revoked") {
        return false;
    }
    if let Some(rest) = s.strip_prefix("v2.") {
        if rest.is_empty()
            || !s
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return false;
        }
        let mut parts = rest.split('.');
        let p1 = parts.next().unwrap_or("");
        let p2 = parts.next().unwrap_or("");
        return !p1.is_empty() && !p2.is_empty() && parts.all(|p| !p.is_empty());
    }
    if let Some((a, b)) = s.split_once('-') {
        return !b.contains('-')
            && (1..=20).contains(&a.len())
            && (1..=10).contains(&b.len())
            && a.bytes().all(|c| c.is_ascii_digit())
            && b.bytes().all(|c| c.is_ascii_digit());
    }
    (1..=20).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_digit())
}

/// Self-heal any previously persisted invalid `sync_cursors.last_event_id` values
/// (e.g. `"revoked"` from Gateway token_expired control frames or `"app/..."` business IDs).
fn sanitize_poisoned_sync_cursors(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("SELECT scope_key, last_event_id FROM sync_cursors WHERE last_event_id != ''")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut poisoned_keys: Vec<String> = Vec::new();
    for row in rows {
        let (key, eid) = row.map_err(|e| e.to_string())?;
        if !is_valid_sync_cursor_id(&eid) {
            poisoned_keys.push(key);
        }
    }
    drop(stmt);
    for key in poisoned_keys {
        conn.execute(
            "UPDATE sync_cursors SET last_event_id = '' WHERE scope_key = ?1",
            params![key],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn active_db_slot() -> &'static Mutex<Option<UserDb>> {
    static SLOT: OnceLock<Mutex<Option<UserDb>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn with_user_db<T, F>(user_id: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&mut UserDb) -> Result<T, String>,
{
    let uid = user_id.trim();
    if uid.is_empty() {
        return Err("Not signed in: no imperal_id for local_db".to_string());
    }
    let base = default_base_dir()?;
    let mut guard = active_db_slot().lock().unwrap_or_else(|e| e.into_inner());
    let needs_open = match guard.as_ref() {
        Some(db) => db.user_id() != uid,
        None => true,
    };
    if needs_open {
        *guard = None;
        *guard = Some(UserDb::open_in(&base, uid)?);
    }
    let db = guard
        .as_mut()
        .ok_or_else(|| "local_db connection unavailable".to_string())?;
    f(db)
}

fn remove_db_files(path: &Path) {
    let base_str = path.to_string_lossy().to_string();
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{}", base_str, suffix)));
    }
}

pub fn wipe_user_in(base_dir: &Path, user_id: &str) -> Result<bool, String> {
    let trimmed = user_id.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    if let Ok(mut guard) = active_db_slot().lock() {
        if guard.as_ref().map(|d| d.user_id() == trimmed).unwrap_or(false) {
            *guard = None;
        }
    }
    let path = db_path_in(base_dir, trimmed)?;
    let existed = path.exists()
        || PathBuf::from(format!("{}-wal", path.to_string_lossy())).exists()
        || PathBuf::from(format!("{}-shm", path.to_string_lossy())).exists();
    remove_db_files(&path);
    Ok(existed)
}

pub fn wipe_user_sync(user_id: &str) -> Result<bool, String> {
    let base = default_base_dir()?;
    let db_existed = wipe_user_in(&base, user_id)?;
    let media_existed = crate::media_cache::wipe_user_sync(user_id).unwrap_or(false);
    Ok(db_existed || media_existed)
}

pub fn wipe_all_sync() -> Result<usize, String> {
    if let Ok(mut guard) = active_db_slot().lock() {
        *guard = None;
    }
    let base = default_base_dir()?;
    let mut removed = 0usize;
    if base.exists() {
        for entry in fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("u_") && name.contains(".sqlite") && fs::remove_file(&p).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    removed += crate::media_cache::wipe_all_sync().unwrap_or(0);
    Ok(removed)
}

// ---------------------------------------------------------------------------
// UserDb CRUD — Conversations, Messages, Drafts, Optimistic Dedup & Outbox
// ---------------------------------------------------------------------------

fn row_to_conversation(row: &rusqlite::Row<'_>) -> rusqlite::Result<LocalConversation> {
    Ok(LocalConversation {
        id: row.get(0)?,
        owner_id: row.get(1)?,
        project_id: row.get(2)?,
        title: row.get(3)?,
        title_generated: row.get::<_, i64>(4)? != 0,
        kind: row.get(5)?,
        primary_surface: row.get(6)?,
        pinned: row.get::<_, i64>(7)? != 0,
        archived: row.get::<_, i64>(8)? != 0,
        message_count: row.get(9)?,
        preview: row.get(10)?,
        last_seq: row.get(11)?,
        local_read_seq: row.get(12)?,
        unread_count: row.get(13)?,
        updated_at: row.get(14)?,
        created_at: row.get(15)?,
        is_draft: row.get::<_, i64>(16)? != 0,
        access_json: row.get(17)?,
        raw_json: row.get(18)?,
    })
}

fn row_to_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<LocalMessage> {
    Ok(LocalMessage {
        id: row.get(0)?,
        client_msg_id: row.get(1)?,
        conversation_id: row.get(2)?,
        owner_id: row.get(3)?,
        seq: row.get(4)?,
        role: row.get(5)?,
        content: row.get(6)?,
        status: row.get(7)?,
        msg_type: row.get(8)?,
        surface: row.get(9)?,
        actor_id: row.get(10)?,
        attachments_json: row.get(11)?,
        meta_json: row.get(12)?,
        ts: row.get(13)?,
        optimistic_state: row.get(14)?,
        raw_json: row.get(15)?,
    })
}

fn row_to_outbox(row: &rusqlite::Row<'_>) -> rusqlite::Result<LocalOutboxEntry> {
    Ok(LocalOutboxEntry {
        client_msg_id: row.get(0)?,
        conversation_id: row.get(1)?,
        owner_id: row.get(2)?,
        kind: row.get(3)?,
        payload_json: row.get(4)?,
        status: row.get(5)?,
        attempts: row.get(6)?,
        last_error: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

impl UserDb {
    pub fn list_conversations(&self, include_archived: bool) -> Result<Vec<LocalConversation>, String> {
        let sql = if include_archived {
            "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                    pinned, archived, message_count, preview, last_seq, local_read_seq,
                    unread_count, updated_at, created_at, is_draft, access_json, raw_json
             FROM conversations
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        } else {
            "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                    pinned, archived, message_count, preview, last_seq, local_read_seq,
                    unread_count, updated_at, created_at, is_draft, access_json, raw_json
             FROM conversations
             WHERE archived = 0
             ORDER BY pinned DESC, updated_at DESC, id ASC"
        };
        let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], row_to_conversation)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_conversation(&self, id: &str) -> Result<Option<LocalConversation>, String> {
        self.conn
            .query_row(
                "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                        pinned, archived, message_count, preview, last_seq, local_read_seq,
                        unread_count, updated_at, created_at, is_draft, access_json, raw_json
                 FROM conversations WHERE id = ?1",
                params![id],
                row_to_conversation,
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_conversations(&mut self, items: &[LocalConversation]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO conversations (
                        id, owner_id, project_id, title, title_generated, kind, primary_surface,
                        pinned, archived, message_count, preview, last_seq, local_read_seq,
                        unread_count, updated_at, created_at, is_draft, access_json, raw_json
                     ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19
                     )
                     ON CONFLICT(id) DO UPDATE SET
                        owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE conversations.owner_id END,
                        project_id = excluded.project_id,
                        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE conversations.title END,
                        title_generated = MAX(conversations.title_generated, excluded.title_generated),
                        kind = CASE WHEN excluded.kind != '' THEN excluded.kind ELSE conversations.kind END,
                        primary_surface = CASE WHEN excluded.primary_surface != '' THEN excluded.primary_surface ELSE conversations.primary_surface END,
                        pinned = excluded.pinned,
                        archived = excluded.archived,
                        message_count = MAX(conversations.message_count, excluded.message_count),
                        preview = CASE WHEN excluded.preview != '' THEN excluded.preview ELSE conversations.preview END,
                        last_seq = MAX(conversations.last_seq, excluded.last_seq),
                        local_read_seq = MAX(conversations.local_read_seq, excluded.local_read_seq),
                        unread_count = CASE
                            WHEN MAX(conversations.last_seq, excluded.last_seq) <= MAX(conversations.local_read_seq, excluded.local_read_seq) THEN 0
                            ELSE MAX(excluded.unread_count, MAX(conversations.last_seq, excluded.last_seq) - MAX(conversations.local_read_seq, excluded.local_read_seq))
                        END,
                        updated_at = CASE WHEN excluded.updated_at >= conversations.updated_at THEN excluded.updated_at ELSE conversations.updated_at END,
                        created_at = CASE WHEN conversations.created_at != '' THEN conversations.created_at ELSE excluded.created_at END,
                        is_draft = excluded.is_draft,
                        access_json = COALESCE(excluded.access_json, conversations.access_json),
                        raw_json = COALESCE(excluded.raw_json, conversations.raw_json)",
                )
                .map_err(|e| e.to_string())?;
            for c in items {
                let id = c.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    c.owner_id,
                    c.project_id,
                    c.title,
                    if c.title_generated { 1i64 } else { 0i64 },
                    if c.kind.is_empty() { "chat" } else { c.kind.as_str() },
                    c.primary_surface,
                    if c.pinned { 1i64 } else { 0i64 },
                    if c.archived { 1i64 } else { 0i64 },
                    c.message_count,
                    c.preview,
                    c.last_seq,
                    c.local_read_seq,
                    c.unread_count,
                    c.updated_at,
                    c.created_at,
                    if c.is_draft { 1i64 } else { 0i64 },
                    c.access_json,
                    c.raw_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn patch_conversation(&mut self, id: &str, patch: &Value) -> Result<bool, String> {
        let Some(mut conv) = self.get_conversation(id)? else {
            return Ok(false);
        };
        if let Some(obj) = patch.as_object() {
            if let Some(title) = obj.get("title").and_then(|v| v.as_str()) {
                conv.title = title.to_string();
            }
            if let Some(tg) = obj.get("title_generated").and_then(|v| v.as_bool()) {
                conv.title_generated = tg;
            }
            if let Some(pinned) = obj.get("pinned").and_then(|v| v.as_bool()) {
                conv.pinned = pinned;
            }
            if let Some(archived) = obj.get("archived").and_then(|v| v.as_bool()) {
                conv.archived = archived;
            }
            if obj.contains_key("project_id") {
                conv.project_id = obj
                    .get("project_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
            }
            if let Some(preview) = obj.get("preview").and_then(|v| v.as_str()) {
                conv.preview = preview.to_string();
            }
            if let Some(updated_at) = obj.get("updated_at").and_then(|v| v.as_str()) {
                if !updated_at.trim().is_empty() {
                    conv.updated_at = updated_at.to_string();
                }
            }
            if let Some(mc) = obj.get("message_count").and_then(|v| v.as_i64()) {
                conv.message_count = conv.message_count.max(mc);
            }
            if let Some(seq) = obj.get("last_seq").and_then(|v| v.as_i64()) {
                conv.last_seq = conv.last_seq.max(seq);
            }
        }
        self.conn
            .execute(
                "UPDATE conversations SET
                    project_id = ?2,
                    title = ?3,
                    title_generated = ?4,
                    pinned = ?5,
                    archived = ?6,
                    message_count = ?7,
                    preview = ?8,
                    last_seq = ?9,
                    updated_at = ?10
                 WHERE id = ?1",
                params![
                    conv.id,
                    conv.project_id,
                    conv.title,
                    if conv.title_generated { 1i64 } else { 0i64 },
                    if conv.pinned { 1i64 } else { 0i64 },
                    if conv.archived { 1i64 } else { 0i64 },
                    conv.message_count,
                    conv.preview,
                    conv.last_seq,
                    conv.updated_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn delete_conversation(&mut self, id: &str) -> Result<bool, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let affected = tx
            .execute("DELETE FROM conversations WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM messages WHERE conversation_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM outbox WHERE conversation_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        let cursor_key = format!("conv:{}", id);
        tx.execute(
            "DELETE FROM sync_cursors WHERE scope_key = ?1",
            params![cursor_key],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn mark_conversation_read(&mut self, id: &str, read_seq: Option<i64>) -> Result<bool, String> {
        let affected = match read_seq {
            Some(seq) => self
                .conn
                .execute(
                    "UPDATE conversations
                     SET local_read_seq = MAX(local_read_seq, ?2, last_seq),
                         unread_count = 0
                     WHERE id = ?1",
                    params![id, seq],
                )
                .map_err(|e| e.to_string())?,
            None => self
                .conn
                .execute(
                    "UPDATE conversations
                     SET local_read_seq = MAX(local_read_seq, last_seq),
                         unread_count = 0
                     WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?,
        };
        Ok(affected > 0)
    }

    pub fn create_draft_conversation(
        &mut self,
        draft_id: Option<&str>,
        title: Option<&str>,
        project_id: Option<&str>,
        surface: Option<&str>,
    ) -> Result<LocalConversation, String> {
        let id = draft_id
            .map(str::trim)
            .filter(|s| s.starts_with("draft-") && s.len() <= 128)
            .map(String::from)
            .unwrap_or_else(|| format!("draft-{}", uuid::Uuid::new_v4()));
        let now = now_iso_millis();
        let conv = LocalConversation {
            id: id.clone(),
            owner_id: self.user_id.clone(),
            project_id: project_id.map(str::trim).filter(|s| !s.is_empty()).map(String::from),
            title: title.unwrap_or("").to_string(),
            title_generated: false,
            kind: "chat".to_string(),
            primary_surface: surface.unwrap_or("desktop").to_string(),
            pinned: false,
            archived: false,
            message_count: 0,
            preview: String::new(),
            last_seq: 0,
            local_read_seq: 0,
            unread_count: 0,
            updated_at: now.clone(),
            created_at: now,
            is_draft: true,
            access_json: None,
            raw_json: None,
        };
        self.upsert_conversations(std::slice::from_ref(&conv))?;
        Ok(conv)
    }

    /// Atomically promotes a local `draft-<uuid>` conversation to its canonical server `conv_id`,
    /// re-binding all queued messages and outbox items in one SQLite transaction.
    pub fn promote_draft_conversation(
        &mut self,
        draft_id: &str,
        real_id: &str,
        title: Option<&str>,
    ) -> Result<Option<LocalConversation>, String> {
        let draft_id = draft_id.trim();
        let real_id = real_id.trim();
        if draft_id.is_empty() || real_id.is_empty() || draft_id == real_id {
            return self.get_conversation(real_id);
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let draft_row = tx
            .query_row(
                "SELECT id, owner_id, project_id, title, title_generated, kind, primary_surface,
                        pinned, archived, message_count, preview, last_seq, local_read_seq,
                        unread_count, updated_at, created_at, is_draft, access_json, raw_json
                 FROM conversations WHERE id = ?1",
                params![draft_id],
                row_to_conversation,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(mut d) = draft_row {
            d.id = real_id.to_string();
            d.is_draft = false;
            if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
                d.title = t.to_string();
            }
            tx.execute(
                "INSERT INTO conversations (
                    id, owner_id, project_id, title, title_generated, kind, primary_surface,
                    pinned, archived, message_count, preview, last_seq, local_read_seq,
                    unread_count, updated_at, created_at, is_draft, access_json, raw_json
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 0, ?17, ?18
                 )
                 ON CONFLICT(id) DO UPDATE SET
                    project_id = COALESCE(conversations.project_id, excluded.project_id),
                    title = CASE WHEN conversations.title != '' THEN conversations.title ELSE excluded.title END,
                    is_draft = 0,
                    updated_at = MAX(conversations.updated_at, excluded.updated_at)",
                params![
                    d.id,
                    d.owner_id,
                    d.project_id,
                    d.title,
                    if d.title_generated { 1i64 } else { 0i64 },
                    d.kind,
                    d.primary_surface,
                    if d.pinned { 1i64 } else { 0i64 },
                    if d.archived { 1i64 } else { 0i64 },
                    d.message_count,
                    d.preview,
                    d.last_seq,
                    d.local_read_seq,
                    d.unread_count,
                    d.updated_at,
                    d.created_at,
                    d.access_json,
                    d.raw_json,
                ],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE messages SET conversation_id = ?2 WHERE conversation_id = ?1",
                params![draft_id, real_id],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE outbox SET conversation_id = ?2 WHERE conversation_id = ?1",
                params![draft_id, real_id],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM conversations WHERE id = ?1", params![draft_id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        self.get_conversation(real_id)
    }

    pub fn list_messages(
        &self,
        conversation_id: &str,
        after_seq: Option<i64>,
        limit: Option<i64>,
    ) -> Result<Vec<LocalMessage>, String> {
        self.list_messages_paged(conversation_id, after_seq, None, limit)
    }

    pub fn list_messages_paged(
        &self,
        conversation_id: &str,
        after_seq: Option<i64>,
        before_seq: Option<i64>,
        limit: Option<i64>,
    ) -> Result<Vec<LocalMessage>, String> {
        let lim = limit.unwrap_or(200).clamp(1, 2000);
        if let Some(after) = after_seq.filter(|&v| v > 0) {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                            status, msg_type, surface, actor_id, attachments_json, meta_json,
                            ts, optimistic_state, raw_json
                     FROM messages
                     WHERE conversation_id = ?1 AND seq > ?2
                     ORDER BY seq ASC, ts ASC, id ASC
                     LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![conversation_id, after, lim], row_to_message)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        } else if let Some(before) = before_seq.filter(|&v| v > 0) {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                            status, msg_type, surface, actor_id, attachments_json, meta_json,
                            ts, optimistic_state, raw_json
                     FROM (
                         SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                                status, msg_type, surface, actor_id, attachments_json, meta_json,
                                ts, optimistic_state, raw_json
                         FROM messages
                         WHERE conversation_id = ?1 AND seq > 0 AND seq < ?2
                         ORDER BY seq DESC, ts DESC, id DESC
                         LIMIT ?3
                     )
                     ORDER BY seq ASC, ts ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![conversation_id, before, lim], row_to_message)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        } else {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                            status, msg_type, surface, actor_id, attachments_json, meta_json,
                            ts, optimistic_state, raw_json
                     FROM (
                         SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                                status, msg_type, surface, actor_id, attachments_json, meta_json,
                                ts, optimistic_state, raw_json
                         FROM messages
                         WHERE conversation_id = ?1
                         ORDER BY CASE WHEN seq > 0 THEN 0 ELSE 1 END DESC, seq DESC, ts DESC, id DESC
                         LIMIT ?2
                     )
                     ORDER BY CASE WHEN seq > 0 THEN 0 ELSE 1 END ASC, seq ASC, ts ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![conversation_id, lim], row_to_message)
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
    }

    pub fn message_bounds(&self, conversation_id: &str) -> Result<LocalMessageBounds, String> {
        self.conn
            .query_row(
                "SELECT COUNT(*),
                        COALESCE(MIN(CASE WHEN seq > 0 THEN seq END), 0),
                        COALESCE(MAX(CASE WHEN seq > 0 THEN seq END), 0)
                 FROM messages
                 WHERE conversation_id = ?1",
                params![conversation_id],
                |row| {
                    Ok(LocalMessageBounds {
                        count: row.get(0)?,
                        min_seq: row.get(1)?,
                        max_seq: row.get(2)?,
                    })
                },
            )
            .map_err(|e| e.to_string())
    }

    /// Upserts messages with 0% duplication by matching on `client_msg_id` (reconciling any
    /// optimistic placeholder in place) AND on canonical primary key `id`.
    pub fn upsert_messages(&mut self, items: &[LocalMessage]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        let mut touched_convs: HashMap<String, (i64, String, String)> = HashMap::new();

        for m in items {
            let id = m.id.trim();
            let cid = m.conversation_id.trim();
            if id.is_empty() || cid.is_empty() {
                continue;
            }
            let cmid = m
                .client_msg_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());

            // If an optimistic placeholder with the same client_msg_id exists under a different id,
            // remove the placeholder before inserting the canonical server id.
            if let Some(c_id) = cmid {
                let existing_id: Option<String> = tx
                    .query_row(
                        "SELECT id FROM messages WHERE client_msg_id = ?1",
                        params![c_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(old_id) = existing_id {
                    if old_id != id {
                        tx.execute("DELETE FROM messages WHERE id = ?1", params![old_id])
                            .map_err(|e| e.to_string())?;
                    }
                }
            }

            tx.execute(
                "INSERT INTO messages (
                    id, client_msg_id, conversation_id, owner_id, seq, role, content, status,
                    msg_type, surface, actor_id, attachments_json, meta_json, ts, optimistic_state, raw_json
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
                 )
                 ON CONFLICT(id) DO UPDATE SET
                    client_msg_id = COALESCE(excluded.client_msg_id, messages.client_msg_id),
                    owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE messages.owner_id END,
                    seq = MAX(messages.seq, excluded.seq),
                    content = CASE WHEN excluded.content != '' THEN excluded.content ELSE messages.content END,
                    status = CASE WHEN excluded.status != '' THEN excluded.status ELSE messages.status END,
                    msg_type = CASE WHEN excluded.msg_type != '' THEN excluded.msg_type ELSE messages.msg_type END,
                    surface = CASE WHEN excluded.surface != '' THEN excluded.surface ELSE messages.surface END,
                    actor_id = CASE WHEN excluded.actor_id != '' THEN excluded.actor_id ELSE messages.actor_id END,
                    attachments_json = COALESCE(excluded.attachments_json, messages.attachments_json),
                    meta_json = COALESCE(excluded.meta_json, messages.meta_json),
                    ts = CASE WHEN excluded.ts != '' THEN excluded.ts ELSE messages.ts END,
                    optimistic_state = excluded.optimistic_state,
                    raw_json = COALESCE(excluded.raw_json, messages.raw_json)",
                params![
                    id,
                    cmid,
                    cid,
                    m.owner_id,
                    m.seq,
                    m.role,
                    m.content,
                    if m.status.is_empty() { "delivered" } else { m.status.as_str() },
                    if m.msg_type.is_empty() { "message" } else { m.msg_type.as_str() },
                    m.surface,
                    m.actor_id,
                    m.attachments_json,
                    m.meta_json,
                    m.ts,
                    m.optimistic_state,
                    m.raw_json,
                ],
            )
            .map_err(|e| e.to_string())?;

            let entry = touched_convs
                .entry(cid.to_string())
                .or_insert_with(|| (0, String::new(), String::new()));
            if m.seq > entry.0 {
                entry.0 = m.seq;
            }
            if m.ts >= entry.1 {
                entry.1 = m.ts.clone();
                if !m.content.trim().is_empty() {
                    entry.2 = m.content.chars().take(160).collect();
                }
            }
            count += 1;
        }

        for (cid, (max_seq, last_ts, preview)) in touched_convs {
            let msg_count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM messages WHERE conversation_id = ?1",
                    params![cid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            tx.execute(
                "UPDATE conversations SET
                    last_seq = MAX(last_seq, ?2),
                    message_count = MAX(message_count, ?3),
                    updated_at = CASE WHEN ?4 != '' AND ?4 > updated_at THEN ?4 ELSE updated_at END,
                    preview = CASE WHEN ?5 != '' THEN ?5 ELSE preview END
                 WHERE id = ?1",
                params![cid, max_seq, msg_count, last_ts, preview],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn reconcile_optimistic_message(
        &mut self,
        client_msg_id: &str,
        server_id: &str,
        conversation_id: &str,
        seq: i64,
        ts: Option<&str>,
    ) -> Result<bool, String> {
        let client_msg_id = client_msg_id.trim();
        let server_id = server_id.trim();
        let conversation_id = conversation_id.trim();
        if client_msg_id.is_empty() || server_id.is_empty() || conversation_id.is_empty() {
            return Ok(false);
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let existing = tx
            .query_row(
                "SELECT id, client_msg_id, conversation_id, owner_id, seq, role, content,
                        status, msg_type, surface, actor_id, attachments_json, meta_json,
                        ts, optimistic_state, raw_json
                 FROM messages WHERE client_msg_id = ?1",
                params![client_msg_id],
                row_to_message,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(mut msg) = existing else {
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(false);
        };

        let old_id = msg.id.clone();
        msg.id = server_id.to_string();
        msg.conversation_id = conversation_id.to_string();
        msg.seq = msg.seq.max(seq);
        msg.status = "delivered".to_string();
        msg.optimistic_state = None;
        if let Some(t) = ts.map(str::trim).filter(|s| !s.is_empty()) {
            msg.ts = t.to_string();
        }

        if old_id != server_id {
            tx.execute("DELETE FROM messages WHERE id = ?1", params![old_id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "INSERT INTO messages (
                id, client_msg_id, conversation_id, owner_id, seq, role, content, status,
                msg_type, surface, actor_id, attachments_json, meta_json, ts, optimistic_state, raw_json
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL, ?15
             )
             ON CONFLICT(id) DO UPDATE SET
                client_msg_id = COALESCE(excluded.client_msg_id, messages.client_msg_id),
                seq = MAX(messages.seq, excluded.seq),
                status = 'delivered',
                optimistic_state = NULL,
                ts = CASE WHEN excluded.ts != '' THEN excluded.ts ELSE messages.ts END",
            params![
                msg.id,
                msg.client_msg_id,
                msg.conversation_id,
                msg.owner_id,
                msg.seq,
                msg.role,
                msg.content,
                msg.status,
                msg.msg_type,
                msg.surface,
                msg.actor_id,
                msg.attachments_json,
                msg.meta_json,
                msg.ts,
                msg.raw_json,
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM outbox WHERE client_msg_id = ?1",
            params![client_msg_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE conversations
             SET last_seq = MAX(last_seq, ?2),
                 local_read_seq = MAX(local_read_seq, ?2)
             WHERE id = ?1",
            params![conversation_id, msg.seq],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn set_message_optimistic_state(
        &mut self,
        client_msg_id: &str,
        optimistic_state: Option<&str>,
    ) -> Result<bool, String> {
        let affected = self
            .conn
            .execute(
                "UPDATE messages SET optimistic_state = ?2 WHERE client_msg_id = ?1",
                params![client_msg_id, optimistic_state],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn enqueue_outbox(&mut self, entry: &LocalOutboxEntry) -> Result<LocalOutboxEntry, String> {
        let cmid = entry.client_msg_id.trim();
        if !is_valid_client_msg_id(cmid) {
            return Err("Invalid client_msg_id for outbox entry".to_string());
        }
        let now = now_iso_millis();
        let created = if entry.created_at.trim().is_empty() {
            now.clone()
        } else {
            entry.created_at.clone()
        };
        let updated = if entry.updated_at.trim().is_empty() {
            now
        } else {
            entry.updated_at.clone()
        };
        let kind = if entry.kind.trim().is_empty() {
            "chat_send".to_string()
        } else {
            entry.kind.clone()
        };
        let status = if entry.status.trim().is_empty() {
            "pending".to_string()
        } else {
            entry.status.clone()
        };
        self.conn
            .execute(
                "INSERT INTO outbox (
                    client_msg_id, conversation_id, owner_id, kind, payload_json,
                    status, attempts, last_error, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(client_msg_id) DO UPDATE SET
                    conversation_id = excluded.conversation_id,
                    owner_id = excluded.owner_id,
                    payload_json = excluded.payload_json,
                    status = excluded.status,
                    attempts = excluded.attempts,
                    last_error = excluded.last_error,
                    updated_at = excluded.updated_at",
                params![
                    cmid,
                    entry.conversation_id,
                    entry.owner_id,
                    kind,
                    entry.payload_json,
                    status,
                    entry.attempts,
                    entry.last_error,
                    created,
                    updated,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(LocalOutboxEntry {
            client_msg_id: cmid.to_string(),
            conversation_id: entry.conversation_id.clone(),
            owner_id: entry.owner_id.clone(),
            kind,
            payload_json: entry.payload_json.clone(),
            status,
            attempts: entry.attempts,
            last_error: entry.last_error.clone(),
            created_at: created,
            updated_at: updated,
        })
    }

    pub fn list_outbox(&self, status_filter: Option<&str>) -> Result<Vec<LocalOutboxEntry>, String> {
        match status_filter.map(str::trim).filter(|s| !s.is_empty()) {
            Some(status) => {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT client_msg_id, conversation_id, owner_id, kind, payload_json,
                                status, attempts, last_error, created_at, updated_at
                         FROM outbox WHERE status = ?1
                         ORDER BY created_at ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![status], row_to_outbox)
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            }
            None => {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT client_msg_id, conversation_id, owner_id, kind, payload_json,
                                status, attempts, last_error, created_at, updated_at
                         FROM outbox
                         ORDER BY created_at ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], row_to_outbox)
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
            }
        }
    }

    pub fn bump_outbox_attempt(
        &mut self,
        client_msg_id: &str,
        status: &str,
        last_error: Option<&str>,
    ) -> Result<bool, String> {
        let now = now_iso_millis();
        let affected = self
            .conn
            .execute(
                "UPDATE outbox
                 SET attempts = attempts + 1,
                     status = ?2,
                     last_error = ?3,
                     updated_at = ?4
                 WHERE client_msg_id = ?1",
                params![client_msg_id, status, last_error, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn remove_outbox(&mut self, client_msg_id: &str) -> Result<bool, String> {
        let affected = self
            .conn
            .execute(
                "DELETE FROM outbox WHERE client_msg_id = ?1",
                params![client_msg_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }
}

// ---------------------------------------------------------------------------
// Remaining Entities, Sync Cursors, Bootstrap & Realtime Sync v1 Reducers
// ---------------------------------------------------------------------------

impl UserDb {
    pub fn replace_projects(&mut self, rows: &[LocalProjectRow]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM projects", [])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO projects (id, owner_id, name, is_shared, archived, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    r.owner_id,
                    r.name,
                    if r.is_shared { 1i64 } else { 0i64 },
                    if r.archived { 1i64 } else { 0i64 },
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn list_projects(&self) -> Result<Vec<LocalProjectRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, owner_id, name, is_shared, archived, updated_at, data_json
                 FROM projects
                 ORDER BY archived ASC, updated_at DESC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalProjectRow {
                    id: row.get(0)?,
                    owner_id: row.get(1)?,
                    name: row.get(2)?,
                    is_shared: row.get::<_, i64>(3)? != 0,
                    archived: row.get::<_, i64>(4)? != 0,
                    updated_at: row.get(5)?,
                    data_json: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn replace_shared_with_me(&mut self, rows: &[LocalSharedRow]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM shared_with_me", [])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO shared_with_me (id, resource_type, resource_id, owner_id, status, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    r.resource_type,
                    r.resource_id,
                    r.owner_id,
                    r.status,
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn list_shared_with_me(&self) -> Result<Vec<LocalSharedRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, resource_type, resource_id, owner_id, status, updated_at, data_json
                 FROM shared_with_me
                 ORDER BY updated_at DESC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalSharedRow {
                    id: row.get(0)?,
                    resource_type: row.get(1)?,
                    resource_id: row.get(2)?,
                    owner_id: row.get(3)?,
                    status: row.get(4)?,
                    updated_at: row.get(5)?,
                    data_json: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn replace_agents(&mut self, rows: &[LocalAgentRow]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM agents", [])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO agents (id, session_id, owner_id, project_id, category, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    r.session_id,
                    r.owner_id,
                    r.project_id,
                    r.category,
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Replace only agents belonging to a specific category (`local`, `cloud`, `shared`)
    /// so local coding sessions and remote/cloud live agents never clobber each other in SQLite.
    pub fn replace_agents_for_category(
        &mut self,
        category: &str,
        rows: &[LocalAgentRow],
    ) -> Result<usize, String> {
        let cat = category.trim();
        if cat.is_empty() {
            return Err("category must not be empty".to_string());
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM agents WHERE category = ?1", params![cat])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO agents (id, session_id, owner_id, project_id, category, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(id) DO UPDATE SET
                        session_id = excluded.session_id,
                        owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE agents.owner_id END,
                        project_id = COALESCE(excluded.project_id, agents.project_id),
                        category = excluded.category,
                        updated_at = excluded.updated_at,
                        data_json = excluded.data_json",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    r.session_id,
                    r.owner_id,
                    r.project_id,
                    cat,
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Incremental delta upsert for one or more agent rows (SSE status/label/poke updates).
    pub fn upsert_agents(&mut self, rows: &[LocalAgentRow]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO agents (id, session_id, owner_id, project_id, category, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(id) DO UPDATE SET
                        session_id = CASE WHEN excluded.session_id != '' THEN excluded.session_id ELSE agents.session_id END,
                        owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE agents.owner_id END,
                        project_id = COALESCE(excluded.project_id, agents.project_id),
                        category = CASE WHEN excluded.category != '' THEN excluded.category ELSE agents.category END,
                        updated_at = CASE WHEN excluded.updated_at >= agents.updated_at THEN excluded.updated_at ELSE agents.updated_at END,
                        data_json = excluded.data_json",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    r.session_id,
                    r.owner_id,
                    r.project_id,
                    r.category,
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn delete_agent(&mut self, id_or_session: &str) -> Result<bool, String> {
        let key = id_or_session.trim();
        if key.is_empty() {
            return Ok(false);
        }
        let n = self
            .conn
            .execute(
                "DELETE FROM agents WHERE id = ?1 OR session_id = ?1",
                params![key],
            )
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// Apply a canonical Channel A `scope="agents"` delta event directly into the local SQLite agents cache.
    pub fn apply_agent_event(&mut self, action: &str, data: &Value) -> Result<bool, String> {
        let act = action.trim().strip_prefix("agents.").unwrap_or(action.trim());
        let sid = non_empty_or(
            str_field(data, "session_id"),
            &non_empty_or(str_field(data, "id"), &str_field(data, "conversation_id")),
        );
        if sid.is_empty() {
            return Ok(false);
        }
        if act == "session_removed" || act == "removed" || act == "deleted" {
            return self.delete_agent(&sid);
        }

        let existing: Option<LocalAgentRow> = self
            .conn
            .query_row(
                "SELECT id, session_id, owner_id, project_id, category, updated_at, data_json
                 FROM agents
                 WHERE id = ?1 OR session_id = ?1
                 LIMIT 1",
                params![sid],
                |row| {
                    Ok(LocalAgentRow {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        owner_id: row.get(2)?,
                        project_id: row.get(3)?,
                        category: row.get(4)?,
                        updated_at: row.get(5)?,
                        data_json: row.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let now = now_iso_millis();
        let mut merged_obj = existing
            .as_ref()
            .and_then(|r| serde_json::from_str::<Value>(&r.data_json).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();

        if let Some(incoming_obj) = data.as_object() {
            let source = incoming_obj
                .get("session")
                .and_then(Value::as_object)
                .unwrap_or(incoming_obj);
            for (k, v) in source {
                merged_obj.insert(k.clone(), v.clone());
            }
        }
        merged_obj
            .entry("id".to_string())
            .or_insert_with(|| Value::String(sid.clone()));
        merged_obj
            .entry("session_id".to_string())
            .or_insert_with(|| Value::String(sid.clone()));

        if act == "label_updated" {
            let label = str_field(data, "label");
            if !label.is_empty() {
                merged_obj.insert("label".to_string(), Value::String(label.clone()));
                merged_obj.insert("title".to_string(), Value::String(label));
            }
        }

        let merged_val = Value::Object(merged_obj);
        let owner_id = non_empty_or(
            str_field(&merged_val, "owner_id"),
            existing
                .as_ref()
                .map(|r| r.owner_id.as_str())
                .unwrap_or(""),
        );
        let project_id = opt_str_field(&merged_val, "project_id")
            .or_else(|| existing.as_ref().and_then(|r| r.project_id.clone()));
        let category = existing
            .as_ref()
            .map(|r| r.category.clone())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| {
                let raw_cat = str_field(&merged_val, "category");
                let acting_as = str_field(&merged_val, "acting_as");
                if raw_cat.eq_ignore_ascii_case("shared")
                    || acting_as.eq_ignore_ascii_case("member")
                    || (!owner_id.is_empty() && owner_id != self.user_id)
                {
                    "shared".to_string()
                } else if !raw_cat.is_empty() {
                    raw_cat.to_ascii_lowercase()
                } else {
                    "cloud".to_string()
                }
            });
        let updated_at = non_empty_or(
            str_field(&merged_val, "updated_at"),
            &non_empty_or(str_field(&merged_val, "last_active_at"), &now),
        );
        let row = LocalAgentRow {
            id: existing.as_ref().map(|r| r.id.clone()).unwrap_or_else(|| sid.clone()),
            session_id: sid,
            owner_id,
            project_id,
            category,
            updated_at,
            data_json: merged_val.to_string(),
        };
        self.upsert_agents(std::slice::from_ref(&row))?;
        Ok(true)
    }

    pub fn list_agents(&self) -> Result<Vec<LocalAgentRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, session_id, owner_id, project_id, category, updated_at, data_json
                 FROM agents
                 ORDER BY updated_at DESC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalAgentRow {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    owner_id: row.get(2)?,
                    project_id: row.get(3)?,
                    category: row.get(4)?,
                    updated_at: row.get(5)?,
                    data_json: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn replace_files_meta(
        &mut self,
        scope_key: &str,
        rows: &[LocalFileMetaRow],
    ) -> Result<usize, String> {
        let scope = scope_key.trim();
        if scope.is_empty() {
            return Err("scope_key must not be empty".to_string());
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM files_meta WHERE scope_key = ?1", params![scope])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO files_meta (id, scope_key, project_id, owner_id, name, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(id) DO UPDATE SET
                        scope_key = excluded.scope_key,
                        project_id = excluded.project_id,
                        owner_id = excluded.owner_id,
                        name = excluded.name,
                        updated_at = excluded.updated_at,
                        data_json = excluded.data_json",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![
                    id,
                    scope,
                    r.project_id,
                    r.owner_id,
                    r.name,
                    r.updated_at,
                    r.data_json,
                ])
                .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn list_files_meta(&self, scope_key: Option<&str>) -> Result<Vec<LocalFileMetaRow>, String> {
        if let Some(scope) = scope_key.map(str::trim).filter(|s| !s.is_empty()) {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, scope_key, project_id, owner_id, name, updated_at, data_json
                     FROM files_meta
                     WHERE scope_key = ?1
                     ORDER BY updated_at DESC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![scope], |row| {
                    Ok(LocalFileMetaRow {
                        id: row.get(0)?,
                        scope_key: row.get(1)?,
                        project_id: row.get(2)?,
                        owner_id: row.get(3)?,
                        name: row.get(4)?,
                        updated_at: row.get(5)?,
                        data_json: row.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        } else {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, scope_key, project_id, owner_id, name, updated_at, data_json
                     FROM files_meta
                     ORDER BY updated_at DESC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(LocalFileMetaRow {
                        id: row.get(0)?,
                        scope_key: row.get(1)?,
                        project_id: row.get(2)?,
                        owner_id: row.get(3)?,
                        name: row.get(4)?,
                        updated_at: row.get(5)?,
                        data_json: row.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
        }
    }

    pub fn put_apps_cache(
        &mut self,
        bucket: &str,
        rows: &[LocalAppCacheRow],
    ) -> Result<usize, String> {
        let bucket = bucket.trim();
        if bucket.is_empty() {
            return Err("bucket must not be empty".to_string());
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM apps_cache WHERE bucket = ?1", params![bucket])
            .map_err(|e| e.to_string())?;
        let mut count = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO apps_cache (id, bucket, updated_at, data_json)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(id) DO UPDATE SET
                        bucket = excluded.bucket,
                        updated_at = excluded.updated_at,
                        data_json = excluded.data_json",
                )
                .map_err(|e| e.to_string())?;
            for r in rows {
                let id = r.id.trim();
                if id.is_empty() {
                    continue;
                }
                stmt.execute(params![id, bucket, r.updated_at, r.data_json])
                    .map_err(|e| e.to_string())?;
                count += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn get_apps_cache(&self, bucket: &str) -> Result<Vec<LocalAppCacheRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, bucket, updated_at, data_json
                 FROM apps_cache
                 WHERE bucket = ?1
                 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![bucket.trim()], |row| {
                Ok(LocalAppCacheRow {
                    id: row.get(0)?,
                    bucket: row.get(1)?,
                    updated_at: row.get(2)?,
                    data_json: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_sync_cursor(&self, scope_key: &str) -> Result<Option<LocalSyncCursor>, String> {
        self.conn
            .query_row(
                "SELECT scope_key, last_seq, last_event_id, updated_at
                 FROM sync_cursors WHERE scope_key = ?1",
                params![scope_key.trim()],
                |row| {
                    let raw_eid: String = row.get(2)?;
                    let clean_eid = if is_valid_sync_cursor_id(&raw_eid) {
                        raw_eid.trim().to_string()
                    } else {
                        String::new()
                    };
                    Ok(LocalSyncCursor {
                        scope_key: row.get(0)?,
                        last_seq: row.get(1)?,
                        last_event_id: clean_eid,
                        updated_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set_sync_cursor(
        &mut self,
        scope_key: &str,
        last_seq: i64,
        last_event_id: &str,
    ) -> Result<(), String> {
        let key = scope_key.trim();
        if key.is_empty() {
            return Err("scope_key must not be empty".to_string());
        }
        let clean_eid = {
            let trimmed = last_event_id.trim();
            if is_valid_sync_cursor_id(trimmed) {
                trimmed
            } else {
                ""
            }
        };
        if last_seq <= 0 && clean_eid.is_empty() {
            return Ok(());
        }
        let now = now_iso_millis();
        self.conn
            .execute(
                "INSERT INTO sync_cursors (scope_key, last_seq, last_event_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(scope_key) DO UPDATE SET
                    last_seq = MAX(sync_cursors.last_seq, excluded.last_seq),
                    last_event_id = CASE WHEN excluded.last_event_id != '' THEN excluded.last_event_id ELSE sync_cursors.last_event_id END,
                    updated_at = excluded.updated_at",
                params![key, last_seq, clean_eid, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_sync_cursor(&mut self, scope_key: &str) -> Result<(), String> {
        let key = scope_key.trim();
        if key.is_empty() {
            return Ok(());
        }
        self.conn
            .execute("DELETE FROM sync_cursors WHERE scope_key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_sync_cursors(&self) -> Result<Vec<LocalSyncCursor>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT scope_key, last_seq, last_event_id, updated_at
                 FROM sync_cursors ORDER BY scope_key ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(LocalSyncCursor {
                    scope_key: row.get(0)?,
                    last_seq: row.get(1)?,
                    last_event_id: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn bootstrap_snapshot(&self, include_archived: bool) -> Result<LocalBootstrapSnapshot, String> {
        Ok(LocalBootstrapSnapshot {
            user_id: self.user_id.clone(),
            schema_version: SCHEMA_VERSION,
            conversations: self.list_conversations(include_archived)?,
            projects: self.list_projects()?,
            shared_with_me: self.list_shared_with_me()?,
            agents: self.list_agents()?,
            files_meta: self.list_files_meta(None)?,
            installed_apps: self.get_apps_cache("installed")?,
            marketplace_apps: self.get_apps_cache("marketplace")?,
            outbox: self.list_outbox(None)?,
            sync_cursors: self.list_sync_cursors()?,
            balance_snapshot: self.get_balance_snapshot()?,
        })
    }

    pub fn search_messages_fts(
        &self,
        query: &str,
        conversation_id: Option<&str>,
        limit: Option<i64>,
    ) -> Result<Vec<LocalMessageSearchHit>, String> {
        crate::local_db_v2::search_messages_fts(&self.conn, query, conversation_id, limit)
    }

    pub fn rebuild_messages_fts(&self) -> Result<(), String> {
        crate::local_db_v2::rebuild_messages_fts(&self.conn)
    }

    pub fn kv_get(&self, key: &str) -> Result<Option<LocalKvEntry>, String> {
        crate::local_db_v2::kv_get(&self.conn, key)
    }

    pub fn kv_get_many(&self, keys: &[String]) -> Result<HashMap<String, String>, String> {
        crate::local_db_v2::kv_get_many(&self.conn, keys)
    }

    pub fn kv_set(&self, key: &str, value_json: &str) -> Result<(), String> {
        let now = now_iso_millis();
        crate::local_db_v2::kv_set(&self.conn, key, value_json, &now)
    }

    pub fn kv_delete(&self, key: &str) -> Result<bool, String> {
        crate::local_db_v2::kv_delete(&self.conn, key)
    }

    pub fn kv_list_prefix(&self, prefix: &str) -> Result<Vec<LocalKvEntry>, String> {
        crate::local_db_v2::kv_list_prefix(&self.conn, prefix)
    }

    pub fn get_balance_snapshot(&self) -> Result<Option<LocalBalanceSnapshot>, String> {
        crate::local_db_v2::get_balance_snapshot(&self.conn)
    }

    pub fn upsert_balance_snapshot(
        &self,
        snap: &LocalBalanceSnapshot,
        force: bool,
    ) -> Result<LocalBalanceSnapshot, String> {
        let now = now_iso_millis();
        crate::local_db_v2::upsert_balance_snapshot(&self.conn, snap, force, &now)
    }

    pub fn media_cache_get(&self, file_id: &str) -> Result<Option<LocalMediaCacheRow>, String> {
        let hit = crate::local_db_v2::get_media_cache_entry(&self.conn, file_id)?;
        if hit.is_some() {
            let _ = crate::local_db_v2::touch_media_cache_entry(&self.conn, file_id, now_epoch_ms());
        }
        Ok(hit)
    }

    pub fn media_cache_put(&self, row: &LocalMediaCacheRow) -> Result<(), String> {
        let mut stamped = row.clone();
        if stamped.last_accessed_at <= 0 {
            stamped.last_accessed_at = now_epoch_ms();
        }
        if stamped.created_at.trim().is_empty() {
            stamped.created_at = now_iso_millis();
        }
        crate::local_db_v2::upsert_media_cache_entry(&self.conn, &stamped)
    }

    pub fn media_cache_delete(&self, file_id: &str) -> Result<Option<LocalMediaCacheRow>, String> {
        crate::local_db_v2::delete_media_cache_entry(&self.conn, file_id)
    }

    pub fn media_cache_stats(&self) -> Result<LocalMediaCacheStats, String> {
        crate::local_db_v2::media_cache_stats(&self.conn)
    }

    pub fn media_cache_evict_lru(
        &mut self,
        target_bytes: i64,
    ) -> Result<Vec<LocalMediaCacheRow>, String> {
        crate::local_db_v2::evict_media_cache_lru(&mut self.conn, target_bytes)
    }

    pub fn media_cache_clear(&self) -> Result<usize, String> {
        crate::local_db_v2::clear_media_cache_table(&self.conn)
    }

    /// Strict Realtime Chat Sync v1 (`sha256=24d93225b7ab`) delta reducer for Channel A
    /// (`conversation.*`) and Channel B (`user_message` / `access_revoked`).
    pub fn apply_conversation_event(
        &mut self,
        event_name: &str,
        data: &Value,
        active_conversation_id: Option<&str>,
        event_id: Option<&str>,
    ) -> Result<bool, String> {
        let ev = event_name.trim();
        let active_id = active_conversation_id.map(str::trim).filter(|s| !s.is_empty());
        let mut applied = false;

        match ev {
            "conversation.created" => {
                let snap = data.get("conversation").unwrap_or(data);
                let default_owner = non_empty_or(str_field(data, "owner_id"), &self.user_id);
                if let Some(conv) = parse_conversation_snapshot(snap, &default_owner) {
                    self.upsert_conversations(std::slice::from_ref(&conv))?;
                    applied = true;
                }
            }
            "conversation.updated" => {
                // Canonical Pydantic v2 contract: changes live inside `data.patch`
                // (`ConversationPatch`: title, pinned, archived, project_id, updated_at)
                // plus optional full `data.conversation` (`ConversationSnapshot`).
                if let Some(snap) = data.get("conversation").filter(|v| v.is_object()) {
                    let default_owner = non_empty_or(str_field(data, "owner_id"), &self.user_id);
                    if let Some(conv) = parse_conversation_snapshot(snap, &default_owner) {
                        self.upsert_conversations(std::slice::from_ref(&conv))?;
                        applied = true;
                    }
                }
                let conv_id = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .or_else(|| {
                        data.get("conversation")
                            .and_then(|c| c.get("id"))
                            .and_then(|v| v.as_str())
                    })
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let (Some(cid), Some(patch)) = (conv_id, data.get("patch").filter(|v| v.is_object())) {
                    if self.patch_conversation(cid, patch)? {
                        applied = true;
                    }
                }
            }
            "conversation.deleted" => {
                if let Some(cid) = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.delete_conversation(cid)?;
                    applied = true;
                }
            }
            "conversation.activated" => {
                // Canonical payload: { conversation_id, owner_id, actor_id, surface }
                if let Some(cid) = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let surface = data
                        .get("surface")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if !surface.is_empty() {
                        let _ = self.conn.execute(
                            "UPDATE conversations SET primary_surface = ?2 WHERE id = ?1",
                            params![cid, surface],
                        );
                    }
                    applied = true;
                }
            }
            "conversation.message_created" => {
                // Canonical payload: { conversation_id, owner_id, turn_id, user_message_id,
                // client_msg_id, role, text, preview, surface, sender_id, user_seq,
                // attachments_count, ts, kind?, actor_label?, metadata? }
                let cid = str_field(data, "conversation_id");
                if !cid.is_empty() {
                    let owner_id = str_field(data, "owner_id");
                    let msg_id = str_field(data, "user_message_id");
                    let client_msg_id = opt_str_field(data, "client_msg_id");
                    let role = non_empty_or(str_field(data, "role"), "user");
                    let text = str_field(data, "text");
                    let preview = non_empty_or(str_field(data, "preview"), &text);
                    let surface = str_field(data, "surface");
                    let sender_id = str_field(data, "sender_id");
                    let seq = data.get("user_seq").and_then(|v| v.as_i64()).unwrap_or(0);
                    let ts = non_empty_or(str_field(data, "ts"), &now_iso_millis());
                    let meta_json = build_message_meta_json(data, &sender_id);

                    let reconciled = if let Some(ref cmid) = client_msg_id {
                        if !msg_id.is_empty() {
                            self.reconcile_optimistic_message(cmid, &msg_id, &cid, seq, Some(&ts))?
                        } else {
                            false
                        }
                    } else {
                        false
                    };

                    if !reconciled && !msg_id.is_empty() {
                        let msg = LocalMessage {
                            id: msg_id,
                            client_msg_id,
                            conversation_id: cid.clone(),
                            owner_id: owner_id.clone(),
                            seq,
                            role,
                            content: text,
                            status: "delivered".to_string(),
                            msg_type: non_empty_or(str_field(data, "kind"), "message"),
                            surface: surface.clone(),
                            actor_id: non_empty_or(sender_id.clone(), &str_field(data, "actor_id")),
                            attachments_json: None,
                            meta_json,
                            ts: ts.clone(),
                            optimistic_state: None,
                            raw_json: Some(data.to_string()),
                        };
                        self.upsert_messages(std::slice::from_ref(&msg))?;
                    }

                    self.bump_conversation_on_message(
                        &cid,
                        &owner_id,
                        seq,
                        &preview,
                        &ts,
                        &surface,
                        active_id == Some(cid.as_str()) || sender_id == self.user_id,
                    )?;
                    applied = true;
                }
            }
            "conversation.message_delivered" => {
                // Canonical Pydantic v2 contract (ConversationMessageDeliveredData):
                // { conversation_id, owner_id, msg_id, turn_id, type, preview, surface,
                //   checked, stopped, ts, updated_at }
                let cid = str_field(data, "conversation_id");
                if !cid.is_empty() {
                    let owner_id = str_field(data, "owner_id");
                    let msg_id = non_empty_or(
                        str_field(data, "msg_id"),
                        &str_field(data, "assistant_message_id"),
                    );
                    let role = non_empty_or(str_field(data, "role"), "assistant");
                    let msg_type = non_empty_or(str_field(data, "type"), "message");
                    let full_text = str_field(data, "text");
                    let preview = non_empty_or(str_field(data, "preview"), &full_text);
                    let surface = str_field(data, "surface");
                    let seq = data
                        .get("assistant_seq")
                        .or_else(|| data.get("seq"))
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let ts = non_empty_or(
                        str_field(data, "updated_at"),
                        &non_empty_or(str_field(data, "ts"), &now_iso_millis()),
                    );

                    // Only upsert a message row when full text is carried (never overwrite
                    // full message body with a truncated sidebar preview).
                    if !msg_id.is_empty() && !full_text.is_empty() {
                        let msg = LocalMessage {
                            id: msg_id,
                            client_msg_id: None,
                            conversation_id: cid.clone(),
                            owner_id: owner_id.clone(),
                            seq,
                            role,
                            content: full_text,
                            status: "delivered".to_string(),
                            msg_type,
                            surface: surface.clone(),
                            actor_id: "assistant".to_string(),
                            attachments_json: None,
                            meta_json: None,
                            ts: ts.clone(),
                            optimistic_state: None,
                            raw_json: Some(data.to_string()),
                        };
                        self.upsert_messages(std::slice::from_ref(&msg))?;
                    }

                    self.bump_conversation_on_message(
                        &cid,
                        &owner_id,
                        seq,
                        &preview,
                        &ts,
                        &surface,
                        active_id == Some(cid.as_str()),
                    )?;
                    applied = true;
                }
            }
            "user_message" => {
                // Channel B event: { id | user_message_id | message_id, turn_id, conversation_id, owner_id, role, content,
                // text, surface, sender_id, ts, seq, client_msg_id, attachments, ext_id }
                let cid = str_field(data, "conversation_id");
                let msg_id = non_empty_or(
                    str_field(data, "id"),
                    &non_empty_or(
                        str_field(data, "user_message_id"),
                        &non_empty_or(str_field(data, "message_id"), &str_field(data, "msg_id")),
                    ),
                );
                if !cid.is_empty() && !msg_id.is_empty() {
                    let owner_id = str_field(data, "owner_id");
                    let client_msg_id = opt_str_field(data, "client_msg_id");
                    let role = non_empty_or(str_field(data, "role"), "user");
                    let content = non_empty_or(str_field(data, "content"), &str_field(data, "text"));
                    let surface = str_field(data, "surface");
                    let sender_id = str_field(data, "sender_id");
                    let seq = data.get("seq").and_then(|v| v.as_i64()).unwrap_or(0);
                    let ts = non_empty_or(str_field(data, "ts"), &now_iso_millis());
                    let attachments_json = data
                        .get("attachments")
                        .filter(|v| !v.is_null())
                        .map(|v| v.to_string());

                    let reconciled = if let Some(ref cmid) = client_msg_id {
                        self.reconcile_optimistic_message(cmid, &msg_id, &cid, seq, Some(&ts))?
                    } else {
                        false
                    };
                    if !reconciled {
                        let msg = LocalMessage {
                            id: msg_id,
                            client_msg_id,
                            conversation_id: cid.clone(),
                            owner_id: owner_id.clone(),
                            seq,
                            role,
                            content: content.clone(),
                            status: "delivered".to_string(),
                            msg_type: non_empty_or(str_field(data, "kind"), "message"),
                            surface: surface.clone(),
                            actor_id: non_empty_or(sender_id.clone(), &str_field(data, "actor_id")),
                            attachments_json,
                            meta_json: build_message_meta_json(data, &sender_id),
                            ts: ts.clone(),
                            optimistic_state: None,
                            raw_json: Some(data.to_string()),
                        };
                        self.upsert_messages(std::slice::from_ref(&msg))?;
                    }
                    self.bump_conversation_on_message(
                        &cid,
                        &owner_id,
                        seq,
                        &content,
                        &ts,
                        &surface,
                        active_id == Some(cid.as_str()) || sender_id == self.user_id,
                    )?;
                    applied = true;
                }
            }
            "conversation.turn_started" => {
                if let Some(cid) = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let run_obj = data
                        .get("active_run")
                        .filter(|v| v.is_object())
                        .cloned()
                        .unwrap_or_else(|| {
                            serde_json::json!({
                                "turn_id": data.get("turn_id").cloned().unwrap_or(Value::Null),
                                "status": data.get("status").cloned().unwrap_or(Value::String("running".to_string())),
                                "phase": data.get("phase").cloned().unwrap_or(Value::Null),
                                "actor_id": data.get("actor_id").cloned().unwrap_or(Value::Null),
                                "actor_label": data.get("actor_label").cloned().unwrap_or(Value::Null),
                                "surface": data.get("surface").cloned().unwrap_or(Value::Null),
                                "started_at": data.get("started_at").or_else(|| data.get("ts")).cloned().unwrap_or(Value::Null),
                            })
                        });
                    if self.set_conversation_live_run(cid, true, Some(run_obj))? {
                        applied = true;
                    }
                }
            }
            "conversation.turn_done" | "conversation.turn_cancelled" => {
                if let Some(cid) = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if self.set_conversation_live_run(cid, false, None)? {
                        applied = true;
                    }
                }
            }
            "access_revoked" => {
                if let Some(cid) = data
                    .get("conversation_id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    self.purge_revoked_conversation(cid)?;
                    applied = true;
                }
            }
            _ => {}
        }

        if let Some(eid) = event_id
            .map(str::trim)
            .filter(|s| is_valid_sync_cursor_id(s))
        {
            let scope = if ev == "user_message" || ev == "access_revoked" {
                let cid = str_field(data, "conversation_id");
                if !cid.is_empty() {
                    format!("conv:{}", cid)
                } else {
                    "hub:conversations".to_string()
                }
            } else {
                "hub:conversations".to_string()
            };
            let seq = data
                .get("seq")
                .or_else(|| data.get("assistant_seq"))
                .or_else(|| data.get("user_seq"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let _ = self.set_sync_cursor(&scope, seq, eid);
        }

        Ok(applied)
    }

    fn set_conversation_live_run(
        &mut self,
        conv_id: &str,
        is_running: bool,
        active_run: Option<Value>,
    ) -> Result<bool, String> {
        let Some(conv) = self.get_conversation(conv_id)? else {
            return Ok(false);
        };
        let mut raw_obj = conv
            .raw_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(map) = raw_obj.as_object_mut() {
            map.insert("is_running".to_string(), Value::Bool(is_running));
            match active_run {
                Some(run) => {
                    map.insert("active_run".to_string(), run);
                }
                None => {
                    map.insert("active_run".to_string(), Value::Null);
                }
            }
        }
        let raw_str = raw_obj.to_string();
        let affected = self
            .conn
            .execute(
                "UPDATE conversations SET raw_json = ?2 WHERE id = ?1",
                params![conv_id, raw_str],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    fn bump_conversation_on_message(
        &mut self,
        conv_id: &str,
        owner_id: &str,
        seq: i64,
        preview: &str,
        ts: &str,
        surface: &str,
        is_read: bool,
    ) -> Result<(), String> {
        let snippet: String = preview.chars().take(180).collect();
        if self.get_conversation(conv_id)?.is_none() {
            let conv = LocalConversation {
                id: conv_id.to_string(),
                owner_id: if owner_id.is_empty() {
                    self.user_id.clone()
                } else {
                    owner_id.to_string()
                },
                project_id: None,
                title: String::new(),
                title_generated: false,
                kind: "chat".to_string(),
                primary_surface: surface.to_string(),
                pinned: false,
                archived: false,
                message_count: if seq > 0 { seq } else { 1 },
                preview: snippet,
                last_seq: seq,
                local_read_seq: if is_read { seq } else { 0 },
                unread_count: if is_read { 0 } else { 1 },
                updated_at: ts.to_string(),
                created_at: ts.to_string(),
                is_draft: false,
                access_json: None,
                raw_json: None,
            };
            self.upsert_conversations(std::slice::from_ref(&conv))?;
            return Ok(());
        }

        if is_read {
            self.conn
                .execute(
                    "UPDATE conversations SET
                        last_seq = MAX(last_seq, ?2),
                        local_read_seq = MAX(local_read_seq, ?2),
                        unread_count = 0,
                        message_count = MAX(message_count + 1, ?2),
                        preview = CASE WHEN ?3 != '' THEN ?3 ELSE preview END,
                        updated_at = CASE WHEN ?4 >= updated_at THEN ?4 ELSE updated_at END,
                        primary_surface = CASE WHEN ?5 != '' THEN ?5 ELSE primary_surface END
                     WHERE id = ?1",
                    params![conv_id, seq, snippet, ts, surface],
                )
                .map_err(|e| e.to_string())?;
        } else {
            self.conn
                .execute(
                    "UPDATE conversations SET
                        last_seq = MAX(last_seq, ?2),
                        unread_count = CASE
                            WHEN ?2 > local_read_seq THEN MAX(unread_count + 1, ?2 - local_read_seq)
                            ELSE unread_count + 1
                        END,
                        message_count = MAX(message_count + 1, ?2),
                        preview = CASE WHEN ?3 != '' THEN ?3 ELSE preview END,
                        updated_at = CASE WHEN ?4 >= updated_at THEN ?4 ELSE updated_at END,
                        primary_surface = CASE WHEN ?5 != '' THEN ?5 ELSE primary_surface END
                     WHERE id = ?1",
                    params![conv_id, seq, snippet, ts, surface],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Zero-Trust revocation purge for `share.revoked` / `share.deleted`.
    pub fn apply_share_revoked(
        &mut self,
        resource_type: &str,
        resource_id: &str,
        share_id: Option<&str>,
    ) -> Result<usize, String> {
        let rtype = resource_type.trim().to_ascii_lowercase();
        let rid = resource_id.trim();
        let mut purged = 0usize;

        if let Some(sid) = share_id.map(str::trim).filter(|s| !s.is_empty()) {
            purged += self
                .conn
                .execute("DELETE FROM shared_with_me WHERE id = ?1", params![sid])
                .map_err(|e| e.to_string())?;
        }
        if !rtype.is_empty() && !rid.is_empty() {
            purged += self
                .conn
                .execute(
                    "DELETE FROM shared_with_me WHERE LOWER(resource_type) = ?1 AND resource_id = ?2",
                    params![rtype, rid],
                )
                .map_err(|e| e.to_string())?;
        }

        if rtype == "conversation" && !rid.is_empty() {
            if self.delete_conversation(rid)? {
                purged += 1;
            }
        } else if rtype == "project" && !rid.is_empty() {
            let tx = self.conn.transaction().map_err(|e| e.to_string())?;
            purged += tx
                .execute(
                    "DELETE FROM projects WHERE id = ?1 AND owner_id != ?2",
                    params![rid, self.user_id],
                )
                .map_err(|e| e.to_string())?;
            let conv_ids: Vec<String> = {
                let mut stmt = tx
                    .prepare(
                        "SELECT id FROM conversations WHERE project_id = ?1 AND owner_id != ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let iter = stmt
                    .query_map(params![rid, self.user_id], |row| row.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                iter.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?
            };
            for cid in conv_ids {
                tx.execute("DELETE FROM conversations WHERE id = ?1", params![cid])
                    .map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM messages WHERE conversation_id = ?1", params![cid])
                    .map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM outbox WHERE conversation_id = ?1", params![cid])
                    .map_err(|e| e.to_string())?;
                let ckey = format!("conv:{}", cid);
                tx.execute("DELETE FROM sync_cursors WHERE scope_key = ?1", params![ckey])
                    .map_err(|e| e.to_string())?;
                purged += 1;
            }
            purged += tx
                .execute(
                    "DELETE FROM files_meta WHERE project_id = ?1 AND owner_id != ?2",
                    params![rid, self.user_id],
                )
                .map_err(|e| e.to_string())?;
            purged += tx
                .execute(
                    "DELETE FROM agents WHERE project_id = ?1 AND owner_id != ?2",
                    params![rid, self.user_id],
                )
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        } else if (rtype == "agent" || rtype == "agent_session") && !rid.is_empty() {
            purged += self
                .conn
                .execute(
                    "DELETE FROM agents WHERE (id = ?1 OR session_id = ?1) AND owner_id != ?2",
                    params![rid, self.user_id],
                )
                .map_err(|e| e.to_string())?;
        }

        Ok(purged)
    }

    /// Zero-Trust purge for Channel B `access_revoked` (or 403/404 on a shared thread).
    pub fn purge_revoked_conversation(&mut self, conversation_id: &str) -> Result<bool, String> {
        let cid = conversation_id.trim();
        if cid.is_empty() {
            return Ok(false);
        }
        let existed = self.delete_conversation(cid)?;
        let shared_removed = self
            .conn
            .execute(
                "DELETE FROM shared_with_me WHERE LOWER(resource_type) = 'conversation' AND resource_id = ?1",
                params![cid],
            )
            .map_err(|e| e.to_string())?;
        Ok(existed || shared_removed > 0)
    }
}

fn str_field(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

fn opt_str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn non_empty_or(s: String, fallback: &str) -> String {
    if s.is_empty() {
        fallback.to_string()
    } else {
        s
    }
}

/// Preserves steering/poke attribution metadata (`kind`, `actor_label`, `actor_id`, `surface`)
/// alongside any structured `metadata`/`meta` object so the chat feed renders attribution badges (§5).
fn build_message_meta_json(data: &Value, fallback_actor_id: &str) -> Option<String> {
    let mut map = data
        .get("metadata")
        .or_else(|| data.get("meta"))
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    for key in ["kind", "actor_label", "surface"] {
        if !map.contains_key(key) {
            let val = str_field(data, key);
            if !val.is_empty() {
                map.insert(key.to_string(), Value::String(val));
            }
        }
    }
    if !map.contains_key("actor_id") {
        let actor = opt_str_field(data, "actor_id")
            .or_else(|| opt_str_field(data, "sender_id"))
            .or_else(|| {
                let clean = fallback_actor_id.trim();
                if clean.is_empty() {
                    None
                } else {
                    Some(clean.to_string())
                }
            });
        if let Some(a) = actor {
            map.insert("actor_id".to_string(), Value::String(a));
        }
    }

    if map.is_empty() {
        None
    } else {
        serde_json::to_string(&Value::Object(map)).ok()
    }
}

fn parse_conversation_snapshot(v: &Value, default_owner: &str) -> Option<LocalConversation> {
    let obj = v.as_object()?;
    let id = obj
        .get("id")
        .or_else(|| obj.get("conversation_id"))
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let owner_id = non_empty_or(str_field(v, "owner_id"), default_owner);
    let project_id = opt_str_field(v, "project_id");
    let title = str_field(v, "title");
    let title_generated = obj
        .get("title_generated")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let kind = non_empty_or(str_field(v, "kind"), "chat");
    let primary_surface = non_empty_or(
        str_field(v, "primary_surface"),
        &str_field(v, "surface"),
    );
    let pinned = obj.get("pinned").and_then(|x| x.as_bool()).unwrap_or(false);
    let archived = obj
        .get("archived")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    let message_count = obj
        .get("message_count")
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    let preview = non_empty_or(
        str_field(v, "last_message_preview"),
        &str_field(v, "preview"),
    );
    let last_seq = obj
        .get("last_seq")
        .and_then(|x| x.as_i64())
        .unwrap_or(message_count);
    let now = now_iso_millis();
    let updated_at = non_empty_or(str_field(v, "updated_at"), &now);
    let created_at = non_empty_or(str_field(v, "created_at"), &updated_at);
    let access_json = obj
        .get("access")
        .filter(|x| !x.is_null())
        .map(|x| x.to_string());

    Some(LocalConversation {
        id,
        owner_id,
        project_id,
        title,
        title_generated,
        kind,
        primary_surface,
        pinned,
        archived,
        message_count,
        preview,
        last_seq,
        local_read_seq: 0,
        unread_count: 0,
        updated_at,
        created_at,
        is_draft: false,
        access_json,
        raw_json: Some(v.to_string()),
    })
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands (per-user Zero-Trust SQLite bridge)
// ---------------------------------------------------------------------------

async fn resolve_current_user_id() -> Result<String, String> {
    crate::keychain::cached_user_id()
        .await
        .ok_or_else(|| "Signed-in session has no imperal_id for local_db".to_string())
}

async fn run_db<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut UserDb) -> Result<T, String> + Send + 'static,
{
    let uid = resolve_current_user_id().await?;
    tokio::task::spawn_blocking(move || with_user_db(&uid, f))
        .await
        .map_err(|e| format!("local_db task join error: {}", e))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_bootstrap(
    include_archived: Option<bool>,
) -> Result<LocalBootstrapSnapshot, String> {
    let inc = include_archived.unwrap_or(false);
    run_db(move |db| db.bootstrap_snapshot(inc)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_wipe_current_user() -> Result<bool, String> {
    let uid_opt = resolve_current_user_id().await.ok();
    tokio::task::spawn_blocking(move || match uid_opt {
        Some(uid) => wipe_user_sync(&uid),
        None => wipe_all_sync().map(|n| n > 0),
    })
    .await
    .map_err(|e| format!("local_db wipe join error: {}", e))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_conversations(
    include_archived: Option<bool>,
) -> Result<Vec<LocalConversation>, String> {
    let inc = include_archived.unwrap_or(false);
    run_db(move |db| db.list_conversations(inc)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_upsert_conversations(
    items: Vec<LocalConversation>,
) -> Result<usize, String> {
    run_db(move |db| db.upsert_conversations(&items)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_patch_conversation(id: String, patch: Value) -> Result<bool, String> {
    run_db(move |db| db.patch_conversation(&id, &patch)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_delete_conversation(id: String) -> Result<bool, String> {
    run_db(move |db| db.delete_conversation(&id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_mark_conversation_read(
    id: String,
    read_seq: Option<i64>,
) -> Result<bool, String> {
    run_db(move |db| db.mark_conversation_read(&id, read_seq)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_create_draft_conversation(
    draft_id: Option<String>,
    title: Option<String>,
    project_id: Option<String>,
    surface: Option<String>,
) -> Result<LocalConversation, String> {
    run_db(move |db| {
        db.create_draft_conversation(
            draft_id.as_deref(),
            title.as_deref(),
            project_id.as_deref(),
            surface.as_deref(),
        )
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_promote_draft_conversation(
    draft_id: String,
    real_id: String,
    title: Option<String>,
) -> Result<Option<LocalConversation>, String> {
    run_db(move |db| db.promote_draft_conversation(&draft_id, &real_id, title.as_deref())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_messages(
    conversation_id: String,
    after_seq: Option<i64>,
    before_seq: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<LocalMessage>, String> {
    run_db(move |db| db.list_messages_paged(&conversation_id, after_seq, before_seq, limit)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_message_bounds(conversation_id: String) -> Result<LocalMessageBounds, String> {
    run_db(move |db| db.message_bounds(&conversation_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_upsert_messages(items: Vec<LocalMessage>) -> Result<usize, String> {
    run_db(move |db| db.upsert_messages(&items)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_reconcile_optimistic_message(
    client_msg_id: String,
    server_id: String,
    conversation_id: String,
    seq: i64,
    ts: Option<String>,
) -> Result<bool, String> {
    run_db(move |db| {
        db.reconcile_optimistic_message(
            &client_msg_id,
            &server_id,
            &conversation_id,
            seq,
            ts.as_deref(),
        )
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_set_message_optimistic_state(
    client_msg_id: String,
    optimistic_state: Option<String>,
) -> Result<bool, String> {
    run_db(move |db| db.set_message_optimistic_state(&client_msg_id, optimistic_state.as_deref()))
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_enqueue_outbox(entry: LocalOutboxEntry) -> Result<LocalOutboxEntry, String> {
    run_db(move |db| db.enqueue_outbox(&entry)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_outbox(
    status_filter: Option<String>,
) -> Result<Vec<LocalOutboxEntry>, String> {
    run_db(move |db| db.list_outbox(status_filter.as_deref())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_bump_outbox_attempt(
    client_msg_id: String,
    status: String,
    last_error: Option<String>,
) -> Result<bool, String> {
    run_db(move |db| db.bump_outbox_attempt(&client_msg_id, &status, last_error.as_deref())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_remove_outbox(client_msg_id: String) -> Result<bool, String> {
    run_db(move |db| db.remove_outbox(&client_msg_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_replace_projects(rows: Vec<LocalProjectRow>) -> Result<usize, String> {
    run_db(move |db| db.replace_projects(&rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_projects() -> Result<Vec<LocalProjectRow>, String> {
    run_db(|db| db.list_projects()).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_replace_shared_with_me(rows: Vec<LocalSharedRow>) -> Result<usize, String> {
    run_db(move |db| db.replace_shared_with_me(&rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_shared_with_me() -> Result<Vec<LocalSharedRow>, String> {
    run_db(|db| db.list_shared_with_me()).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_replace_agents(rows: Vec<LocalAgentRow>) -> Result<usize, String> {
    run_db(move |db| db.replace_agents(&rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_replace_agents_for_category(
    category: String,
    rows: Vec<LocalAgentRow>,
) -> Result<usize, String> {
    run_db(move |db| db.replace_agents_for_category(&category, &rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_upsert_agents(rows: Vec<LocalAgentRow>) -> Result<usize, String> {
    run_db(move |db| db.upsert_agents(&rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_delete_agent(id_or_session: String) -> Result<bool, String> {
    run_db(move |db| db.delete_agent(&id_or_session)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_agents() -> Result<Vec<LocalAgentRow>, String> {
    run_db(|db| db.list_agents()).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_replace_files_meta(
    scope_key: String,
    rows: Vec<LocalFileMetaRow>,
) -> Result<usize, String> {
    run_db(move |db| db.replace_files_meta(&scope_key, &rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_list_files_meta(
    scope_key: Option<String>,
) -> Result<Vec<LocalFileMetaRow>, String> {
    run_db(move |db| db.list_files_meta(scope_key.as_deref())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_put_apps_cache(
    bucket: String,
    rows: Vec<LocalAppCacheRow>,
) -> Result<usize, String> {
    run_db(move |db| db.put_apps_cache(&bucket, &rows)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_get_apps_cache(bucket: String) -> Result<Vec<LocalAppCacheRow>, String> {
    run_db(move |db| db.get_apps_cache(&bucket)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_get_sync_cursor(
    scope_key: String,
) -> Result<Option<LocalSyncCursor>, String> {
    run_db(move |db| db.get_sync_cursor(&scope_key)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_set_sync_cursor(
    scope_key: String,
    last_seq: i64,
    last_event_id: String,
) -> Result<(), String> {
    run_db(move |db| db.set_sync_cursor(&scope_key, last_seq, &last_event_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_apply_conversation_event(
    event_name: String,
    data: Value,
    active_conversation_id: Option<String>,
    event_id: Option<String>,
) -> Result<bool, String> {
    run_db(move |db| {
        db.apply_conversation_event(
            &event_name,
            &data,
            active_conversation_id.as_deref(),
            event_id.as_deref(),
        )
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_apply_share_revoked(
    resource_type: String,
    resource_id: String,
    share_id: Option<String>,
) -> Result<usize, String> {
    run_db(move |db| db.apply_share_revoked(&resource_type, &resource_id, share_id.as_deref()))
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_purge_revoked_conversation(conversation_id: String) -> Result<bool, String> {
    run_db(move |db| db.purge_revoked_conversation(&conversation_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_search_messages_fts(
    query: String,
    conversation_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<LocalMessageSearchHit>, String> {
    run_db(move |db| db.search_messages_fts(&query, conversation_id.as_deref(), limit)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_get(key: String) -> Result<Option<LocalKvEntry>, String> {
    run_db(move |db| db.kv_get(&key)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_get_many(keys: Vec<String>) -> Result<HashMap<String, String>, String> {
    run_db(move |db| db.kv_get_many(&keys)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_set(key: String, value_json: String) -> Result<(), String> {
    run_db(move |db| db.kv_set(&key, &value_json)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_delete(key: String) -> Result<bool, String> {
    run_db(move |db| db.kv_delete(&key)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_kv_list_prefix(prefix: Option<String>) -> Result<Vec<LocalKvEntry>, String> {
    run_db(move |db| db.kv_list_prefix(prefix.as_deref().unwrap_or(""))).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_get_balance_snapshot() -> Result<Option<LocalBalanceSnapshot>, String> {
    run_db(|db| db.get_balance_snapshot()).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn local_db_upsert_balance_snapshot(
    snapshot: LocalBalanceSnapshot,
    force: Option<bool>,
) -> Result<LocalBalanceSnapshot, String> {
    run_db(move |db| db.upsert_balance_snapshot(&snapshot, force.unwrap_or(false))).await
}

// ---------------------------------------------------------------------------
// Internal Rust helpers for Realtime Chat Sync v1 (hub_events.rs & rooms.rs)
// ---------------------------------------------------------------------------

pub(crate) async fn get_sync_cursor_for_current_user(scope: String) -> Option<LocalSyncCursor> {
    run_db(move |db| db.get_sync_cursor(&scope)).await.ok().flatten()
}

pub(crate) async fn set_sync_cursor_for_current_user(
    scope: String,
    last_seq: i64,
    last_event_id: String,
) {
    let _ = run_db(move |db| db.set_sync_cursor(&scope, last_seq, &last_event_id)).await;
}

pub(crate) async fn clear_sync_cursor_for_current_user(scope: String) {
    let _ = run_db(move |db| db.clear_sync_cursor(&scope)).await;
}

pub(crate) async fn apply_conversation_event_for_current_user(
    event_name: String,
    data: Value,
    active_conversation_id: Option<String>,
    event_id: Option<String>,
) -> bool {
    run_db(move |db| {
        db.apply_conversation_event(
            &event_name,
            &data,
            active_conversation_id.as_deref(),
            event_id.as_deref(),
        )
    })
    .await
    .unwrap_or(false)
}

pub(crate) async fn apply_agent_event_for_current_user(action: String, data: Value) -> bool {
    run_db(move |db| db.apply_agent_event(&action, &data))
        .await
        .unwrap_or(false)
}

pub(crate) async fn apply_share_revoked_for_current_user(data: Value) {
    let resource_type = str_field(&data, "resource_type");
    let resource_id = non_empty_or(
        str_field(&data, "resource_id"),
        &non_empty_or(
            str_field(&data, "conversation_id"),
            &str_field(&data, "project_id"),
        ),
    );
    let share_id = opt_str_field(&data, "share_id");
    let owner_id = opt_str_field(&data, "owner_id");
    let rtype = if !resource_type.is_empty() {
        resource_type
    } else if !str_field(&data, "conversation_id").is_empty() {
        "conversation".to_string()
    } else if !str_field(&data, "project_id").is_empty() {
        "project".to_string()
    } else {
        String::new()
    };
    if rtype.is_empty() && resource_id.is_empty() && share_id.is_none() {
        return;
    }
    let _ = run_db(move |db| {
        let rt = if rtype.is_empty() { "conversation" } else { rtype.as_str() };
        let rid = if !resource_id.is_empty() {
            resource_id.as_str()
        } else {
            share_id.as_deref().unwrap_or("")
        };
        if !rid.is_empty() {
            db.apply_share_revoked(rt, rid, owner_id.as_deref())?;
        }
        Ok(())
    })
    .await;
}

pub(crate) async fn purge_revoked_conversation_for_current_user(conversation_id: String) {
    let cid = conversation_id.trim().to_string();
    if cid.is_empty() {
        return;
    }
    let _ = run_db(move |db| db.purge_revoked_conversation(&cid)).await;
}

pub(crate) async fn upsert_balance_snapshot_for_current_user(
    snapshot: LocalBalanceSnapshot,
    force: bool,
) -> Option<LocalBalanceSnapshot> {
    run_db(move |db| db.upsert_balance_snapshot(&snapshot, force))
        .await
        .ok()
}

pub(crate) async fn media_cache_get_for_current_user(file_id: String) -> Option<LocalMediaCacheRow> {
    run_db(move |db| db.media_cache_get(&file_id))
        .await
        .ok()
        .flatten()
}

pub(crate) async fn media_cache_put_and_enforce_for_current_user(
    row: LocalMediaCacheRow,
    quota_bytes: i64,
) -> Vec<LocalMediaCacheRow> {
    run_db(move |db| {
        db.media_cache_put(&row)?;
        let stats = db.media_cache_stats()?;
        if quota_bytes > 0 && stats.total_bytes > quota_bytes {
            let target = (quota_bytes / 10) * 9;
            db.media_cache_evict_lru(target)
        } else {
            Ok(Vec::new())
        }
    })
    .await
    .unwrap_or_default()
}

pub(crate) async fn media_cache_stats_for_current_user() -> LocalMediaCacheStats {
    run_db(|db| db.media_cache_stats())
        .await
        .unwrap_or(LocalMediaCacheStats {
            entry_count: 0,
            total_bytes: 0,
        })
}

pub(crate) async fn media_cache_clear_for_current_user() -> usize {
    run_db(|db| db.media_cache_clear()).await.unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "webbee_local_db_test_{}_{}",
            label,
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn sample_conv(id: &str, owner: &str, title: &str, updated_at: &str) -> LocalConversation {
        LocalConversation {
            id: id.to_string(),
            owner_id: owner.to_string(),
            project_id: None,
            title: title.to_string(),
            title_generated: false,
            kind: "chat".to_string(),
            primary_surface: "desktop".to_string(),
            pinned: false,
            archived: false,
            message_count: 1,
            preview: "hello".to_string(),
            last_seq: 1,
            local_read_seq: 1,
            unread_count: 0,
            updated_at: updated_at.to_string(),
            created_at: updated_at.to_string(),
            is_draft: false,
            access_json: None,
            raw_json: None,
        }
    }

    #[test]
    fn zero_trust_per_user_isolation_and_wal_mode() {
        let root = temp_dir("isolation");
        let mut db_a = UserDb::open_in(&root, "imp_u_alice").expect("open alice");
        let db_b = UserDb::open_in(&root, "imp_u_bob").expect("open bob");
        assert_ne!(db_a.path(), db_b.path());

        let mode: String = db_a
            .conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .expect("journal_mode");
        assert_eq!(mode.to_lowercase(), "wal");

        db_a.upsert_conversations(&[sample_conv(
            "conv_1",
            "imp_u_alice",
            "Alice secret",
            "2026-12-26T01:00:00Z",
        )])
        .expect("upsert alice");
        assert_eq!(db_a.list_conversations(false).unwrap().len(), 1);
        assert_eq!(db_b.list_conversations(false).unwrap().len(), 0);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn draft_promotion_and_optimistic_message_dedup() {
        let root = temp_dir("draft_dedup");
        let mut db = UserDb::open_in(&root, "imp_u_val").expect("open db");

        let draft = db
            .create_draft_conversation(Some("draft-111"), Some("New chat"), Some("proj_1"), Some("desktop"))
            .expect("create draft");
        assert!(draft.is_draft);

        let optimistic = LocalMessage {
            id: "opt-cmid-1".to_string(),
            client_msg_id: Some("cmid-1".to_string()),
            conversation_id: "draft-111".to_string(),
            owner_id: "imp_u_val".to_string(),
            seq: 0,
            role: "user".to_string(),
            content: "Deploy now".to_string(),
            status: "sending".to_string(),
            msg_type: "message".to_string(),
            surface: "desktop".to_string(),
            actor_id: "imp_u_val".to_string(),
            attachments_json: None,
            meta_json: None,
            ts: "2026-12-26T01:10:00Z".to_string(),
            optimistic_state: Some("sending".to_string()),
            raw_json: None,
        };
        db.upsert_messages(&[optimistic]).expect("insert optimistic");

        db.enqueue_outbox(&LocalOutboxEntry {
            client_msg_id: "cmid-1".to_string(),
            conversation_id: "draft-111".to_string(),
            owner_id: "imp_u_val".to_string(),
            kind: "chat_send".to_string(),
            payload_json: json!({"text": "Deploy now"}).to_string(),
            status: "pending".to_string(),
            attempts: 0,
            last_error: None,
            created_at: "2026-12-26T01:10:00Z".to_string(),
            updated_at: "2026-12-26T01:10:00Z".to_string(),
        })
        .expect("enqueue outbox");

        db.promote_draft_conversation("draft-111", "conv_real_42", Some("Deploy now"))
            .expect("promote draft");
        assert!(db.get_conversation("draft-111").unwrap().is_none());
        let promoted = db.get_conversation("conv_real_42").unwrap().expect("real conv");
        assert!(!promoted.is_draft);
        assert_eq!(promoted.project_id.as_deref(), Some("proj_1"));

        // Reconcile optimistic message when Channel B user_message arrives with same client_msg_id
        let applied = db
            .apply_conversation_event(
                "user_message",
                &json!({
                    "id": "msg_srv_1",
                    "turn_id": "turn_1",
                    "conversation_id": "conv_real_42",
                    "owner_id": "imp_u_val",
                    "role": "user",
                    "content": "Deploy now",
                    "text": "Deploy now",
                    "surface": "desktop",
                    "sender_id": "imp_u_val",
                    "ts": "2026-12-26T01:10:01Z",
                    "seq": 1,
                    "client_msg_id": "cmid-1"
                }),
                Some("conv_real_42"),
                Some("17000001-0"),
            )
            .expect("apply user_message");
        assert!(applied);

        let msgs = db.list_messages("conv_real_42", None, Some(50)).unwrap();
        assert_eq!(msgs.len(), 1, "optimistic message must deduplicate in place");
        assert_eq!(msgs[0].id, "msg_srv_1");
        assert_eq!(msgs[0].seq, 1);
        assert_eq!(msgs[0].optimistic_state, None);
        assert_eq!(msgs[0].status, "delivered");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn realtime_chat_sync_v1_strict_contract_reducers_and_revocation_purge() {
        let root = temp_dir("realtime_reducers");
        let mut db = UserDb::open_in(&root, "imp_u_val").expect("open db");

        // 1. conversation.created with canonical ConversationSnapshot (last_message_preview)
        assert!(db
            .apply_conversation_event(
                "conversation.created",
                &json!({
                    "conversation": {
                        "id": "conv_rt_1",
                        "owner_id": "imp_u_val",
                        "title": "Initial",
                        "pinned": false,
                        "archived": false,
                        "last_message_preview": "First hello",
                        "updated_at": "2026-12-26T01:00:00Z"
                    }
                }),
                None,
                Some("100-0"),
            )
            .unwrap());
        let c1 = db.get_conversation("conv_rt_1").unwrap().unwrap();
        assert_eq!(c1.preview, "First hello");

        // 2. conversation.updated strictly via data.patch (no flat data.title)
        assert!(db
            .apply_conversation_event(
                "conversation.updated",
                &json!({
                    "conversation_id": "conv_rt_1",
                    "owner_id": "imp_u_val",
                    "patch": {
                        "title": "Renamed via patch",
                        "pinned": true,
                        "project_id": "proj_77",
                        "updated_at": "2026-12-26T01:05:00Z"
                    }
                }),
                None,
                Some("101-0"),
            )
            .unwrap());
        let c2 = db.get_conversation("conv_rt_1").unwrap().unwrap();
        assert_eq!(c2.title, "Renamed via patch");
        assert!(c2.pinned);
        assert_eq!(c2.project_id.as_deref(), Some("proj_77"));

        // 3. conversation.activated ({ conversation_id, owner_id, actor_id, surface })
        assert!(db
            .apply_conversation_event(
                "conversation.activated",
                &json!({
                    "conversation_id": "conv_rt_1",
                    "owner_id": "imp_u_val",
                    "actor_id": "imp_u_val",
                    "surface": "web"
                }),
                None,
                Some("102-0"),
            )
            .unwrap());
        assert_eq!(
            db.get_conversation("conv_rt_1").unwrap().unwrap().primary_surface,
            "web"
        );

        // 4. conversation.message_delivered (canonical ConversationMessageDeliveredData with msg_id & preview)
        assert!(db
            .apply_conversation_event(
                "conversation.message_delivered",
                &json!({
                    "conversation_id": "conv_rt_1",
                    "owner_id": "imp_u_val",
                    "msg_id": "msg_a_2",
                    "turn_id": "turn_2",
                    "type": "message",
                    "preview": "Assistant reply snippet",
                    "surface": "web",
                    "checked": true,
                    "stopped": false,
                    "ts": "2026-12-26T01:06:00Z",
                    "updated_at": "2026-12-26T01:06:00Z"
                }),
                None,
                Some("103-0"),
            )
            .unwrap());
        let c3 = db.get_conversation("conv_rt_1").unwrap().unwrap();
        assert_eq!(c3.preview, "Assistant reply snippet");
        assert!(c3.unread_count >= 1);

        let cursor = db.get_sync_cursor("hub:conversations").unwrap().unwrap();
        assert_eq!(cursor.last_event_id, "103-0");

        // 5. Channel B access_revoked -> Zero-Trust immediate SQLite purge
        assert!(db
            .apply_conversation_event(
                "access_revoked",
                &json!({
                    "conversation_id": "conv_rt_1",
                    "owner_id": "imp_u_owner",
                    "reason": "access_revoked"
                }),
                Some("conv_rt_1"),
                None,
            )
            .unwrap());
        assert!(db.get_conversation("conv_rt_1").unwrap().is_none());
        assert!(db.list_messages("conv_rt_1", None, Some(50)).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_cursor_validation_and_self_healing_purges_poisoned_ids() {
        assert!(is_valid_sync_cursor_id("1766726000123-0"));
        assert!(is_valid_sync_cursor_id("42"));
        assert!(is_valid_sync_cursor_id("v2.eyJkIjp7fX0.vhFPOUgtvVvZ-VdUnLB9cg"));
        assert!(!is_valid_sync_cursor_id("revoked"));
        assert!(!is_valid_sync_cursor_id("REVOKED"));
        assert!(!is_valid_sync_cursor_id("app/github-connector-extension"));
        assert!(!is_valid_sync_cursor_id("conv_6b12d887244e4b28969a1f"));
        assert!(!is_valid_sync_cursor_id(""));

        let root = std::env::temp_dir().join(format!(
            "webbee_local_db_cursor_heal_{}",
            uuid::Uuid::new_v4()
        ));
        let mut db = UserDb::open_in(&root, "imp_u_cursor").unwrap();

        // Direct set_sync_cursor must refuse poisoned IDs while accepting valid ones.
        db.set_sync_cursor("conv:c1", 0, "revoked").unwrap();
        assert!(db.get_sync_cursor("conv:c1").unwrap().is_none());

        db.set_sync_cursor("conv:c2", 5, "v2.eyJkIjp7fX0.sig_ok-1").unwrap();
        db.set_sync_cursor("conv:c2", 6, "revoked").unwrap();
        let c2 = db.get_sync_cursor("conv:c2").unwrap().unwrap();
        assert_eq!(c2.last_seq, 6);
        assert_eq!(c2.last_event_id, "v2.eyJkIjp7fX0.sig_ok-1");

        // Simulate legacy poisoned rows already stored in SQLite before the fix.
        db.conn
            .execute(
                "INSERT INTO sync_cursors (scope_key, last_seq, last_event_id, updated_at)
                 VALUES ('conv:poisoned_1', 0, 'revoked', '2026-12-27T02:23:34.072Z'),
                        ('hub:conversations', 0, 'app/github-connector-extension', '2026-12-27T02:14:40.440Z')",
                [],
            )
            .unwrap();
        drop(db);

        // Re-opening must self-heal poisoned rows while preserving valid cursors.
        let healed = UserDb::open_in(&root, "imp_u_cursor").unwrap();
        assert_eq!(
            healed
                .get_sync_cursor("conv:poisoned_1")
                .unwrap()
                .unwrap()
                .last_event_id,
            ""
        );
        assert_eq!(
            healed
                .get_sync_cursor("hub:conversations")
                .unwrap()
                .unwrap()
                .last_event_id,
            ""
        );
        assert_eq!(
            healed
                .get_sync_cursor("conv:c2")
                .unwrap()
                .unwrap()
                .last_event_id,
            "v2.eyJkIjp7fX0.sig_ok-1"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_messages_paged_before_seq_and_message_bounds_preserve_full_history() {
        let root = std::env::temp_dir().join(format!(
            "webbee_local_db_history_paging_{}",
            uuid::Uuid::new_v4()
        ));
        let mut db = UserDb::open_in(&root, "imp_u_paging").unwrap();
        let conv_id = "conv_hist_250";

        let batch: Vec<LocalMessage> = (1..=250)
            .map(|seq| LocalMessage {
                id: format!("m_{}", seq),
                client_msg_id: None,
                conversation_id: conv_id.to_string(),
                owner_id: "imp_u_paging".to_string(),
                seq,
                role: if seq % 2 == 1 { "user" } else { "assistant" }.to_string(),
                content: format!("Message #{}", seq),
                status: "delivered".to_string(),
                msg_type: "message".to_string(),
                surface: "desktop".to_string(),
                actor_id: "imp_u_paging".to_string(),
                attachments_json: None,
                meta_json: None,
                ts: format!("2026-12-29T10:{:02}:{:02}Z", (seq / 60) % 60, seq % 60),
                optimistic_state: None,
                raw_json: None,
            })
            .collect();
        db.upsert_messages(&batch).unwrap();

        let bounds = db.message_bounds(conv_id).unwrap();
        assert_eq!(
            bounds,
            LocalMessageBounds {
                count: 250,
                min_seq: 1,
                max_seq: 250,
            }
        );

        // Default tail window returns newest 100 messages in ascending seq order.
        let latest_100 = db.list_messages(conv_id, None, Some(100)).unwrap();
        assert_eq!(latest_100.len(), 100);
        assert_eq!(latest_100.first().unwrap().seq, 151);
        assert_eq!(latest_100.last().unwrap().seq, 250);

        // First older page (before_seq = 151) returns seq 51..=150 ascending.
        let older_page_1 = db
            .list_messages_paged(conv_id, None, Some(151), Some(100))
            .unwrap();
        assert_eq!(older_page_1.len(), 100);
        assert_eq!(older_page_1.first().unwrap().seq, 51);
        assert_eq!(older_page_1.last().unwrap().seq, 150);

        // Second older page (before_seq = 51) returns seq 1..=50 ascending.
        let older_page_2 = db
            .list_messages_paged(conv_id, None, Some(51), Some(100))
            .unwrap();
        assert_eq!(older_page_2.len(), 50);
        assert_eq!(older_page_2.first().unwrap().seq, 1);
        assert_eq!(older_page_2.last().unwrap().seq, 50);

        // Before seq 1 yields empty slice.
        let before_start = db
            .list_messages_paged(conv_id, None, Some(1), Some(100))
            .unwrap();
        assert!(before_start.is_empty());

        // Incremental delta (after_seq = 248) returns seq 249..=250 ascending.
        let delta = db.list_messages(conv_id, Some(248), Some(100)).unwrap();
        assert_eq!(delta.len(), 2);
        assert_eq!(delta[0].seq, 249);
        assert_eq!(delta[1].seq, 250);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn schema_v2_fts5_search_en_ru_and_delete_sync() {
        let root = temp_dir("fts5_v2");
        let mut db = UserDb::open_in(&root, "imp_u_fts").expect("open db");

        db.upsert_messages(&[
            LocalMessage {
                id: "m_en".to_string(),
                client_msg_id: None,
                conversation_id: "conv_a".to_string(),
                owner_id: "imp_u_fts".to_string(),
                seq: 1,
                role: "user".to_string(),
                content: "Deploy PostgreSQL migration with zero-downtime".to_string(),
                status: "delivered".to_string(),
                msg_type: "message".to_string(),
                surface: "desktop".to_string(),
                actor_id: "imp_u_fts".to_string(),
                attachments_json: None,
                meta_json: None,
                ts: "2026-12-31T21:00:00Z".to_string(),
                optimistic_state: None,
                raw_json: None,
            },
            LocalMessage {
                id: "m_ru".to_string(),
                client_msg_id: None,
                conversation_id: "conv_b".to_string(),
                owner_id: "imp_u_fts".to_string(),
                seq: 1,
                role: "assistant".to_string(),
                content: "Каноническая архитектура десктопа с офлайн поиском и биллингом".to_string(),
                status: "delivered".to_string(),
                msg_type: "message".to_string(),
                surface: "desktop".to_string(),
                actor_id: "webbee".to_string(),
                attachments_json: None,
                meta_json: None,
                ts: "2026-12-31T21:01:00Z".to_string(),
                optimistic_state: None,
                raw_json: None,
            },
        ])
        .unwrap();

        // Prefix match + punctuation safety (no fts5 syntax error on hyphens/quotes)
        let hits_en = db.search_messages_fts("zero-down \"migrat", None, Some(10)).unwrap();
        assert_eq!(hits_en.len(), 1);
        assert_eq!(hits_en[0].message_id, "m_en");

        // Russian unicode61 prefix match
        let hits_ru = db.search_messages_fts("архитектур биллинг", None, Some(10)).unwrap();
        assert_eq!(hits_ru.len(), 1);
        assert_eq!(hits_ru[0].conversation_id, "conv_b");

        // Conversation-scoped filter
        assert!(db.search_messages_fts("биллинг", Some("conv_a"), Some(10)).unwrap().is_empty());

        // Delete conversation removes messages and triggers FTS5 cleanup
        db.delete_conversation("conv_b").unwrap();
        assert!(db.search_messages_fts("биллинг", None, Some(10)).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn schema_v2_kv_state_blocks_secrets_and_balance_snapshot_is_monotonic() {
        let root = temp_dir("kv_balance_v2");
        let db = UserDb::open_in(&root, "imp_u_kv").expect("open db");

        // Zero-Trust guard: never allow auth secrets into SQLite kv_state
        assert!(db.kv_set("access_token", "\"eyJ...\"").is_err());
        assert!(db.kv_set("user_refresh_token", "\"rt\"").is_err());
        assert!(db.kv_set("openai_api_key", "\"sk-\"").is_err());

        db.kv_set("ui.sidebar_width", "280").unwrap();
        db.kv_set("ui.browser_width", "420").unwrap();
        db.kv_set("draft.conv_1", "{\"text\":\"hi\"}").unwrap();
        assert_eq!(db.kv_get("ui.sidebar_width").unwrap().unwrap().value_json, "280");
        let ui_entries = db.kv_list_prefix("ui.").unwrap();
        assert_eq!(ui_entries.len(), 2);
        let many = db
            .kv_get_many(&["ui.sidebar_width".to_string(), "draft.conv_1".to_string()])
            .unwrap();
        assert_eq!(many.len(), 2);
        assert!(db.kv_delete("ui.browser_width").unwrap());

        // Server-truth balance snapshot: stale ledger_seq is ignored unless force=true
        let s1 = db
            .upsert_balance_snapshot(
                &LocalBalanceSnapshot {
                    balance_tokens: 355_000,
                    ledger_seq: 100,
                    plan: "pro".to_string(),
                    plan_status: "active".to_string(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: "2026-12-31T21:00:00Z".to_string(),
                },
                false,
            )
            .unwrap();
        assert_eq!(s1.balance_tokens, 355_000);
        assert_eq!(s1.ledger_seq, 100);

        let stale = db
            .upsert_balance_snapshot(
                &LocalBalanceSnapshot {
                    balance_tokens: 999_999,
                    ledger_seq: 95,
                    plan: String::new(),
                    plan_status: String::new(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: "2026-12-31T20:59:00Z".to_string(),
                },
                false,
            )
            .unwrap();
        assert_eq!(stale.balance_tokens, 355_000, "stale SSE balance event must not regress");

        let forced = db
            .upsert_balance_snapshot(
                &LocalBalanceSnapshot {
                    balance_tokens: 354_975,
                    ledger_seq: 101,
                    plan: String::new(),
                    plan_status: String::new(),
                    currency: "tokens".to_string(),
                    raw_json: None,
                    updated_at: "2026-12-31T21:02:00Z".to_string(),
                },
                true,
            )
            .unwrap();
        assert_eq!(forced.balance_tokens, 354_975);
        assert_eq!(forced.plan, "pro", "existing plan preserved when omitted");

        let boot = db.bootstrap_snapshot(false).unwrap();
        assert_eq!(boot.schema_version, 2);
        assert_eq!(boot.balance_snapshot.unwrap().balance_tokens, 354_975);

        let _ = std::fs::remove_dir_all(&root);
    }
}
