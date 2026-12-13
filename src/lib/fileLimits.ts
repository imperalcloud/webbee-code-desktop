/**
 * One file limit for every upload in the app (owner 12-13): the gateway takes 50 MB on /v1/files on every layer
 * (nginx 51m with the multipart frame, FILE_BUS_MAX_BYTES in the gateway). The Rust side holds the same number in
 * src-tauri/src/chat_files.rs (MAX_LOCAL_FILE_BYTES).
 */
export const MAX_FILE_MB = 50;
export const MAX_FILE_BUS_UPLOAD_BYTES = MAX_FILE_MB * 1024 * 1024;
/** The same file as base64 (4 characters per 3 bytes) plus room for the JSON around it. */
export const MAX_FILE_BUS_BASE64_LEN = Math.ceil(MAX_FILE_BUS_UPLOAD_BYTES / 3) * 4 + 1024;
export const FILE_TOO_LARGE = `File exceeds ${MAX_FILE_MB} MB upload limit`;
