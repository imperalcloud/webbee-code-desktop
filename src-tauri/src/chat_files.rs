// Webbee Desktop & Mobile — Unified File Bus v1 (/v1/files*) + Native Local File Upload
//
// Canonical Imperal Cloud Unified File Bus v1 contract:
// - POST   /v1/files                 (multipart upload -> FileRef)
// - GET    /v1/files                 (list files by scope / conversation_id)
// - GET    /v1/files/{id}            (get FileRef metadata)
// - GET    /v1/files/{id}/content    (download bytes as base64)
// - POST   /v1/files/{id}/signed-url (short-lived signed download URL)
// - DELETE /v1/files/{id}            (delete file)
//
// Soft fallback: while the gateway returns 404/405/501 on `/v1/files`,
// uploads transparently fall back to legacy `/v1/extensions/file-reader/call`
// (`receive_files`) and return a normalized `FileRef` with `mode = "legacy"`.

use crate::rooms::{
    b64_decode, b64_encode, build_http_client, build_upload_http_client, chat_upload_file,
    force_refresh_token, resolve_gateway_and_token, ChatFileUploadResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

/// One file limit for every upload door (owner 12-13): the gateway takes 50 MB on /v1/files on every layer; the
/// app's side holds the same number in src/lib/fileLimits.ts.
pub const MAX_LOCAL_FILE_BYTES: u64 = 50 * 1024 * 1024;
/// The same file as base64 plus room for the JSON around it.
pub const MAX_BASE64_LEN: usize = ((MAX_LOCAL_FILE_BYTES as usize) / 3 + 1) * 4 + 1024;
pub const FILE_TOO_LARGE: &str = "File exceeds 50 MB upload limit";

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct FileRef {
    pub file_id: String,
    pub name: String,
    pub mime: String,
    pub mime_type: String,
    pub size: u64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub source_app: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusUploadResult {
    pub ok: bool,
    pub status: u16,
    pub mode: String, // "bus" | "legacy" | "error"
    pub unsupported: bool,
    pub payment_required: bool,
    pub file: Option<FileRef>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusListResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub files: Vec<FileRef>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusGetResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub file: Option<FileRef>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusContentResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub file_id: String,
    pub name: Option<String>,
    pub mime: String,
    pub size: u64,
    pub data_base64: String,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusSignedUrlResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub file_id: String,
    pub url: Option<String>,
    pub expires_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileBusDeleteResult {
    pub ok: bool,
    pub status: u16,
    pub unsupported: bool,
    pub deleted_id: Option<String>,
    pub error: Option<String>,
}

pub fn is_file_bus_unsupported(status: u16) -> bool {
    matches!(status, 404 | 405 | 501)
}

pub fn validate_file_id(file_id: &str) -> Result<String, String> {
    let trimmed = file_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err("Invalid file_id format".to_string());
    }
    if trimmed.contains("..") {
        return Err("Invalid file_id format".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn guess_mime_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "pdf" => "application/pdf",
        "txt" | "log" | "env" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "yaml" | "yml" => "application/x-yaml",
        "toml" => "application/toml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "text/javascript",
        "ts" | "tsx" | "jsx" => "text/plain",
        "py" | "rs" | "go" | "java" | "c" | "cpp" | "h" | "sh" | "sql" => "text/plain",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "rtf" => "application/rtf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "webm" => "audio/webm",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

/// Pure-Rust SHA-256 hex digest (works identically on desktop and mobile targets).
pub fn sha256_hex(data: &[u8]) -> String {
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
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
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
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

fn sanitize_header_value(raw: &str) -> String {
    raw.chars()
        .filter(|c| *c != '\r' && *c != '\n' && *c != '"')
        .collect()
}

/// Builds a standards-compliant RFC 7578 `multipart/form-data` payload for `POST /v1/files`.
pub fn build_multipart_file_body(
    boundary: &str,
    filename: &str,
    mime: &str,
    bytes: &[u8],
    scope: &str,
    conversation_id: Option<&str>,
    source_app: Option<&str>,
    sha256: &str,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(bytes.len() + 512);
    let safe_name = sanitize_header_value(filename);
    let safe_mime = sanitize_header_value(mime);

    let push_text_field = |buf: &mut Vec<u8>, field: &str, val: &str| {
        buf.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
        buf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{}\"\r\n\r\n", field).as_bytes(),
        );
        buf.extend_from_slice(val.as_bytes());
        buf.extend_from_slice(b"\r\n");
    };

    push_text_field(&mut body, "scope", scope);
    push_text_field(&mut body, "sha256", sha256);
    if let Some(cid) = conversation_id.map(str::trim).filter(|s| !s.is_empty()) {
        push_text_field(&mut body, "conversation_id", cid);
    }
    if let Some(app) = source_app.map(str::trim).filter(|s| !s.is_empty()) {
        push_text_field(&mut body, "source_app", app);
    }

    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\n",
            if safe_name.is_empty() { "file" } else { &safe_name }
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "Content-Type: {}\r\n\r\n",
            if safe_mime.is_empty() {
                "application/octet-stream"
            } else {
                &safe_mime
            }
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());
    body
}

fn first_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_error_detail(payload: &Value, fallback: String) -> String {
    payload
        .get("detail")
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.get("message").and_then(|m| m.as_str()).map(String::from))
        })
        .or_else(|| payload.get("error").and_then(|v| v.as_str()).map(String::from))
        .or_else(|| payload.get("message").and_then(|v| v.as_str()).map(String::from))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback)
}

pub fn parse_file_ref(
    raw: &Value,
    fallback_name: Option<&str>,
    fallback_mime: Option<&str>,
    fallback_size: Option<u64>,
    fallback_sha256: Option<&str>,
    fallback_scope: Option<&str>,
) -> Option<FileRef> {
    let target = raw
        .get("file")
        .filter(|v| v.is_object())
        .or_else(|| raw.get("data").filter(|v| v.is_object()))
        .unwrap_or(raw);

    let file_id = first_str(target, &["file_id", "id"])?;
    let name = first_str(target, &["name", "filename"])
        .or_else(|| fallback_name.map(String::from))
        .unwrap_or_else(|| file_id.clone());
    let mime = first_str(target, &["mime", "mime_type", "content_type"])
        .or_else(|| fallback_mime.map(String::from))
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let size = target
        .get("size")
        .or_else(|| target.get("size_bytes"))
        .and_then(|v| v.as_u64())
        .or(fallback_size)
        .unwrap_or(0);
    let sha256 = first_str(target, &["sha256"]).or_else(|| fallback_sha256.map(String::from));
    let scope = first_str(target, &["scope"]).or_else(|| fallback_scope.map(String::from));
    let url = first_str(target, &["url", "signed_url", "download_url"]);
    let source_app = first_str(target, &["source_app", "app_id"]);
    let conversation_id = first_str(target, &["conversation_id"]);
    let created_at = first_str(target, &["created_at"]);

    Some(FileRef {
        file_id,
        name,
        mime: mime.clone(),
        mime_type: mime,
        size,
        sha256,
        scope,
        url,
        source_app,
        conversation_id,
        created_at,
    })
}

async fn upload_raw_bytes_to_bus(
    name: String,
    mime: String,
    bytes: Vec<u8>,
    scope: String,
    conversation_id: Option<String>,
    source_app: Option<String>,
    gateway_url: Option<String>,
) -> Result<FileBusUploadResult, String> {
    let size = bytes.len() as u64;
    if size > MAX_LOCAL_FILE_BYTES {
        return Ok(FileBusUploadResult {
            ok: false,
            status: 413,
            mode: "error".to_string(),
            unsupported: false,
            payment_required: false,
            file: None,
            error: Some(FILE_TOO_LARGE.to_string()),
        });
    }

    let digest = sha256_hex(&bytes);
    let (gw, token) = resolve_gateway_and_token(gateway_url.clone()).await?;
    let client = build_upload_http_client()?;
    let url = format!("{}/v1/files", gw);
    let boundary = format!("----WebbeeFileBus{}", uuid::Uuid::new_v4().simple());
    let multipart_body = build_multipart_file_body(
        &boundary,
        &name,
        &mime,
        &bytes,
        &scope,
        conversation_id.as_deref(),
        source_app.as_deref(),
        &digest,
    );
    let content_type = format!("multipart/form-data; boundary={}", boundary);

    let mut resp = client
        .post(&url)
        .bearer_auth(&token)
        .header("Accept", "application/json")
        .header("Content-Type", &content_type)
        .body(multipart_body.clone())
        .send()
        .await
        .map_err(|e| format!("Failed to upload file {} via /v1/files: {}", name, e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .post(&url)
                .bearer_auth(&fresh)
                .header("Accept", "application/json")
                .header("Content-Type", &content_type)
                .body(multipart_body)
                .send()
                .await
                .map_err(|e| format!("Failed to upload file {} via /v1/files: {}", name, e))?;
        }
    }

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_file_bus_unsupported(status) {
        // Soft fallback to legacy file-reader while gateway rolls out /v1/files
        let b64 = b64_encode(&bytes);
        let legacy = chat_upload_file(name.clone(), Some(mime.clone()), size, b64, gateway_url).await?;
        if legacy.payment_required || legacy.status == 402 {
            return Ok(FileBusUploadResult {
                ok: false,
                status: 402,
                mode: "legacy".to_string(),
                unsupported: true,
                payment_required: true,
                file: None,
                error: legacy.error,
            });
        }
        if legacy.ok {
            if let Some(first) = legacy.items.first() {
                let final_mime = first.mime_type.clone().unwrap_or_else(|| mime.clone());
                return Ok(FileBusUploadResult {
                    ok: true,
                    status: legacy.status,
                    mode: "legacy".to_string(),
                    unsupported: true,
                    payment_required: false,
                    file: Some(FileRef {
                        file_id: first.file_id.clone(),
                        name: first.name.clone(),
                        mime: final_mime.clone(),
                        mime_type: final_mime,
                        size: first.size.unwrap_or(size),
                        sha256: Some(digest),
                        scope: Some(scope),
                        url: None,
                        source_app,
                        conversation_id,
                        created_at: None,
                    }),
                    error: None,
                });
            }
        }
        return Ok(FileBusUploadResult {
            ok: false,
            status: legacy.status,
            mode: "legacy".to_string(),
            unsupported: true,
            payment_required: false,
            file: None,
            error: legacy
                .error
                .or_else(|| Some("Legacy file-reader upload failed".to_string())),
        });
    }

    if status == 402 {
        return Ok(FileBusUploadResult {
            ok: false,
            status: 402,
            mode: "error".to_string(),
            unsupported: false,
            payment_required: true,
            file: None,
            error: Some(extract_error_detail(
                &payload,
                "Credits or subscription required (HTTP 402)".to_string(),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(FileBusUploadResult {
            ok: false,
            status,
            mode: "error".to_string(),
            unsupported: false,
            payment_required: false,
            file: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} uploading file", status),
            )),
        });
    }

    let parsed = parse_file_ref(
        &payload,
        Some(&name),
        Some(&mime),
        Some(size),
        Some(&digest),
        Some(&scope),
    );
    Ok(FileBusUploadResult {
        ok: parsed.is_some(),
        status,
        mode: "bus".to_string(),
        unsupported: false,
        payment_required: false,
        file: parsed,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_upload_bytes(
    name: String,
    mime_type: Option<String>,
    size: Option<u64>,
    data_base64: String,
    scope: Option<String>,
    conversation_id: Option<String>,
    source_app: Option<String>,
    gateway_url: Option<String>,
) -> Result<FileBusUploadResult, String> {
    if data_base64.len() > MAX_BASE64_LEN {
        return Ok(FileBusUploadResult {
            ok: false,
            status: 413,
            mode: "error".to_string(),
            unsupported: false,
            payment_required: false,
            file: None,
            error: Some(FILE_TOO_LARGE.to_string()),
        });
    }
    let bytes = b64_decode(&data_base64)?;
    let _ = size;
    let resolved_mime = mime_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| guess_mime_from_path(Path::new(&name)).to_string());
    let resolved_scope = scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("chat")
        .to_string();

    upload_raw_bytes_to_bus(
        name,
        resolved_mime,
        bytes,
        resolved_scope,
        conversation_id,
        source_app,
        gateway_url,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_upload_local_path(
    path: String,
    scope: Option<String>,
    conversation_id: Option<String>,
    source_app: Option<String>,
    gateway_url: Option<String>,
) -> Result<FileBusUploadResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".to_string());
    }
    let p = Path::new(trimmed);
    let meta = fs::metadata(p).map_err(|e| format!("Cannot read file metadata: {}", e))?;
    if !meta.is_file() {
        return Err("Only regular files can be uploaded".to_string());
    }
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .map(String::from)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file".to_string());
    if meta.len() > MAX_LOCAL_FILE_BYTES {
        return Ok(FileBusUploadResult {
            ok: false,
            status: 413,
            mode: "error".to_string(),
            unsupported: false,
            payment_required: false,
            file: None,
            error: Some(FILE_TOO_LARGE.to_string()),
        });
    }
    let bytes = fs::read(p).map_err(|e| format!("Cannot read file {}: {}", name, e))?;
    let mime = guess_mime_from_path(p).to_string();
    let resolved_scope = scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("chat")
        .to_string();

    upload_raw_bytes_to_bus(
        name,
        mime,
        bytes,
        resolved_scope,
        conversation_id,
        source_app,
        gateway_url,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_list(
    scope: Option<String>,
    conversation_id: Option<String>,
    limit: Option<u32>,
    gateway_url: Option<String>,
) -> Result<FileBusListResult, String> {
    let (gw, token) = resolve_gateway_and_token(gateway_url).await?;
    let client = build_http_client()?;

    let mut params: Vec<String> = Vec::new();
    if let Some(s) = scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        params.push(format!("scope={}", urlencoding_simple(s)));
    }
    if let Some(c) = conversation_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        params.push(format!("conversation_id={}", urlencoding_simple(c)));
    }
    if let Some(lim) = limit {
        params.push(format!("limit={}", lim.clamp(1, 200)));
    }
    let url = if params.is_empty() {
        format!("{}/v1/files", gw)
    } else {
        format!("{}/v1/files?{}", gw, params.join("&"))
    };

    let mut resp = client
        .get(&url)
        .bearer_auth(&token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Failed to list files: {}", e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .get(&url)
                .bearer_auth(&fresh)
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| format!("Failed to list files: {}", e))?;
        }
    }

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_file_bus_unsupported(status) {
        return Ok(FileBusListResult {
            ok: false,
            status,
            unsupported: true,
            files: Vec::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(FileBusListResult {
            ok: false,
            status,
            unsupported: false,
            files: Vec::new(),
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} listing files", status),
            )),
        });
    }

    let raw_list = payload
        .get("files")
        .or_else(|| payload.get("items"))
        .and_then(|v| v.as_array())
        .or_else(|| payload.as_array());
    let files = raw_list
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_file_ref(item, None, None, None, None, None))
                .collect()
        })
        .unwrap_or_default();

    Ok(FileBusListResult {
        ok: true,
        status,
        unsupported: false,
        files,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_get(
    file_id: String,
    gateway_url: Option<String>,
) -> Result<FileBusGetResult, String> {
    let fid = validate_file_id(&file_id)?;
    let (gw, token) = resolve_gateway_and_token(gateway_url).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/files/{}", gw, fid);

    let mut resp = client
        .get(&url)
        .bearer_auth(&token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Failed to get file metadata: {}", e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .get(&url)
                .bearer_auth(&fresh)
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| format!("Failed to get file metadata: {}", e))?;
        }
    }

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_file_bus_unsupported(status) {
        return Ok(FileBusGetResult {
            ok: false,
            status,
            unsupported: true,
            file: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(FileBusGetResult {
            ok: false,
            status,
            unsupported: false,
            file: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} fetching file metadata", status),
            )),
        });
    }

    let file = parse_file_ref(&payload, None, None, None, None, None);
    Ok(FileBusGetResult {
        ok: file.is_some(),
        status,
        unsupported: false,
        file,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_get_content(
    file_id: String,
    gateway_url: Option<String>,
) -> Result<FileBusContentResult, String> {
    let fid = validate_file_id(&file_id)?;
    let (gw, token) = resolve_gateway_and_token(gateway_url).await?;
    let client = build_upload_http_client()?;
    let url = format!("{}/v1/files/{}/content", gw, fid);

    let mut resp = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Failed to download file content: {}", e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .get(&url)
                .bearer_auth(&fresh)
                .send()
                .await
                .map_err(|e| format!("Failed to download file content: {}", e))?;
        }
    }

    let status = resp.status().as_u16();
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

    if resp_mime.eq_ignore_ascii_case("application/json") {
        if let Ok(payload) = serde_json::from_slice::<Value>(&raw_bytes) {
            if let Some(b64) = first_str(&payload, &["data_base64", "content_base64"]) {
                let mime = first_str(&payload, &["mime", "mime_type"]).unwrap_or(resp_mime);
                let name = first_str(&payload, &["name", "filename"]);
                let size = payload
                    .get("size")
                    .and_then(|v| v.as_u64())
                    .unwrap_or((b64.len() * 3 / 4) as u64);
                return Ok(FileBusContentResult {
                    ok: true,
                    status,
                    unsupported: false,
                    file_id: fid,
                    name,
                    mime,
                    size,
                    data_base64: b64,
                    error: None,
                });
            }
        }
    }

    let size = raw_bytes.len() as u64;
    let data_base64 = b64_encode(&raw_bytes);
    Ok(FileBusContentResult {
        ok: true,
        status,
        unsupported: false,
        file_id: fid,
        name: None,
        mime: resp_mime,
        size,
        data_base64,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_signed_url(
    file_id: String,
    ttl_seconds: Option<u64>,
    gateway_url: Option<String>,
) -> Result<FileBusSignedUrlResult, String> {
    let fid = validate_file_id(&file_id)?;
    let (gw, token) = resolve_gateway_and_token(gateway_url).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/files/{}/signed-url", gw, fid);
    let body = json!({
        "ttl_seconds": ttl_seconds.unwrap_or(300).clamp(30, 86400),
    });

    let mut resp = client
        .post(&url)
        .bearer_auth(&token)
        .header("Accept", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to request signed URL: {}", e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .post(&url)
                .bearer_auth(&fresh)
                .header("Accept", "application/json")
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Failed to request signed URL: {}", e))?;
        }
    }

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_file_bus_unsupported(status) {
        return Ok(FileBusSignedUrlResult {
            ok: false,
            status,
            unsupported: true,
            file_id: fid,
            url: None,
            expires_at: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(FileBusSignedUrlResult {
            ok: false,
            status,
            unsupported: false,
            file_id: fid,
            url: None,
            expires_at: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} creating signed URL", status),
            )),
        });
    }

    let signed_url = first_str(&payload, &["url", "signed_url", "download_url"]);
    let expires_at = first_str(&payload, &["expires_at"]);
    Ok(FileBusSignedUrlResult {
        ok: signed_url.is_some(),
        status,
        unsupported: false,
        file_id: fid,
        url: signed_url,
        expires_at,
        error: None,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn files_delete(
    file_id: String,
    gateway_url: Option<String>,
) -> Result<FileBusDeleteResult, String> {
    let fid = validate_file_id(&file_id)?;
    let (gw, token) = resolve_gateway_and_token(gateway_url).await?;
    let client = build_http_client()?;
    let url = format!("{}/v1/files/{}", gw, fid);

    let mut resp = client
        .delete(&url)
        .bearer_auth(&token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Failed to delete file: {}", e))?;

    if resp.status().as_u16() == 401 {
        if let Some(fresh) = force_refresh_token(&gw).await {
            resp = client
                .delete(&url)
                .bearer_auth(&fresh)
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| format!("Failed to delete file: {}", e))?;
        }
    }

    let status = resp.status().as_u16();
    let payload: Value = resp.json().await.unwrap_or_else(|_| json!({}));

    if is_file_bus_unsupported(status) {
        return Ok(FileBusDeleteResult {
            ok: false,
            status,
            unsupported: true,
            deleted_id: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Unified File Bus unavailable (HTTP {})", status),
            )),
        });
    }

    if !(200..300).contains(&status) {
        return Ok(FileBusDeleteResult {
            ok: false,
            status,
            unsupported: false,
            deleted_id: None,
            error: Some(extract_error_detail(
                &payload,
                format!("Gateway HTTP {} deleting file", status),
            )),
        });
    }

    Ok(FileBusDeleteResult {
        ok: payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
        status,
        unsupported: false,
        deleted_id: first_str(&payload, &["deleted_id", "file_id"]).or(Some(fid)),
        error: None,
    })
}

fn urlencoding_simple(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[tauri::command(rename_all = "snake_case")]
pub async fn chat_upload_local_file(
    path: String,
    gateway_url: Option<String>,
) -> Result<ChatFileUploadResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".to_string());
    }

    let p = Path::new(trimmed);
    let meta = fs::metadata(p).map_err(|e| format!("Cannot read file metadata: {}", e))?;
    if !meta.is_file() {
        return Err("Only regular files can be attached to chat".to_string());
    }

    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "file".to_string());

    let size = meta.len();
    if size > MAX_LOCAL_FILE_BYTES {
        return Ok(ChatFileUploadResult {
            ok: false,
            status: 413,
            payment_required: false,
            items: Vec::new(),
            rejected: vec![json!({ "name": name, "reason": FILE_TOO_LARGE })],
            error: Some(FILE_TOO_LARGE.to_string()),
        });
    }

    let bytes = fs::read(p).map_err(|e| format!("Cannot read file {}: {}", name, e))?;
    let data_base64 = b64_encode(&bytes);
    let mime_type = Some(guess_mime_from_path(p).to_string());

    chat_upload_file(name, mime_type, size, data_base64, gateway_url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_guess_mime_from_path() {
        assert_eq!(guess_mime_from_path(Path::new("/tmp/photo.PNG")), "image/png");
        assert_eq!(guess_mime_from_path(Path::new("/tmp/doc.pdf")), "application/pdf");
        assert_eq!(
            guess_mime_from_path(Path::new("/tmp/sheet.xlsx")),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        assert_eq!(guess_mime_from_path(Path::new("/tmp/notes.md")), "text/markdown");
        assert_eq!(
            guess_mime_from_path(Path::new("/tmp/unknown.xyz")),
            "application/octet-stream"
        );
    }

    #[test]
    fn test_sha256_hex_known_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_build_multipart_file_body_and_parse_file_ref() {
        let body = build_multipart_file_body(
            "TESTBOUNDARY",
            "hero.png",
            "image/png",
            b"PNGDATA",
            "extension",
            Some("conv_42"),
            Some("wordpress-hub"),
            "deadbeef",
        );
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("--TESTBOUNDARY\r\n"));
        assert!(text.contains("name=\"scope\"\r\n\r\nextension\r\n"));
        assert!(text.contains("name=\"sha256\"\r\n\r\ndeadbeef\r\n"));
        assert!(text.contains("name=\"conversation_id\"\r\n\r\nconv_42\r\n"));
        assert!(text.contains("name=\"source_app\"\r\n\r\nwordpress-hub\r\n"));
        assert!(text.contains("filename=\"hero.png\""));
        assert!(text.contains("Content-Type: image/png"));
        assert!(text.contains("PNGDATA"));
        assert!(text.ends_with("--TESTBOUNDARY--\r\n"));

        let parsed = parse_file_ref(
            &json!({
                "file": {
                    "file_id": "fil_wp_1",
                    "name": "hero.png",
                    "mime": "image/png",
                    "size": 7,
                    "sha256": "deadbeef",
                    "scope": "extension",
                    "url": "https://auth.imperal.io/v1/files/fil_wp_1/content?sig=ok"
                }
            }),
            None,
            None,
            None,
            None,
            None,
        )
        .expect("should parse FileRef");
        assert_eq!(parsed.file_id, "fil_wp_1");
        assert_eq!(parsed.mime, "image/png");
        assert_eq!(parsed.mime_type, "image/png");
        assert_eq!(parsed.size, 7);
        assert_eq!(parsed.scope.as_deref(), Some("extension"));
    }

    #[test]
    fn test_validate_file_id_blocks_traversal() {
        assert!(validate_file_id("fil_abc-123.png").is_ok());
        assert!(validate_file_id("").is_err());
        assert!(validate_file_id("../etc/passwd").is_err());
        assert!(validate_file_id("fil/123").is_err());
    }
}
