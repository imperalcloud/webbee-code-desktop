/**
 * Canonical Unified File Bus v1 Client for Webbee Desktop & Mobile.
 *
 * Implements the Imperal Cloud Unified File Bus v1 contract:
 * - POST   /v1/files                    (multipart upload -> FileRef)
 * - GET    /v1/files                    (list files by scope / conversation)
 * - GET    /v1/files/{id}               (get FileRef metadata)
 * - GET    /v1/files/{id}/content       (download bytes as base64)
 * - POST   /v1/files/{id}/signed-url    (create short-lived signed download URL)
 * - DELETE /v1/files/{id}               (delete file)
 *
 * Soft fallback: while the gateway returns 404/405/501 on `/v1/files`, uploads fall back
 * transparently to legacy `/v1/extensions/file-reader/call` (`receive_files`) and still
 * return a normalized `FileRef` so chat attachments and cross-extension transfers work seamlessly.
 */

import { api, ApiRequestError } from './api';
import { gatewayFetch, invokeCommand, isTauriEnvironment } from './bridge';
import type {
  FileBusContentResult,
  FileBusDeleteResult,
  FileBusGetResult,
  FileBusListResult,
  FileBusScope,
  FileBusSignedUrlResult,
  FileBusUploadResult,
  FileRef,
} from '../types';

import { FILE_TOO_LARGE, MAX_FILE_BUS_BASE64_LEN, MAX_FILE_BUS_UPLOAD_BYTES } from './fileLimits';
export { MAX_FILE_BUS_BASE64_LEN, MAX_FILE_BUS_UPLOAD_BYTES };

export interface UploadFileInput {
  name: string;
  mime?: string;
  mime_type?: string;
  size: number;
  data_base64: string;
  scope?: FileBusScope;
  conversation_id?: string | null;
  source_app?: string | null;
  sha256?: string | null;
  onProgress?: (percent: number) => void;
}

export interface FileBusTransport {
  uploadBytes: (input: UploadFileInput) => Promise<FileBusUploadResult>;
  uploadLocalPath?: (
    path: string,
    opts?: {
      scope?: FileBusScope;
      conversation_id?: string | null;
      source_app?: string | null;
      onProgress?: (percent: number) => void;
    }
  ) => Promise<FileBusUploadResult>;
  listFiles: (params?: {
    scope?: FileBusScope;
    conversation_id?: string;
    limit?: number;
  }) => Promise<FileBusListResult>;
  getFile: (fileId: string) => Promise<FileBusGetResult>;
  getFileContent: (fileId: string) => Promise<FileBusContentResult>;
  createSignedUrl: (fileId: string, ttlSeconds?: number) => Promise<FileBusSignedUrlResult>;
  deleteFile: (fileId: string) => Promise<FileBusDeleteResult>;
}

const SAFE_FILE_ID_RE = /^[A-Za-z0-9._:-]{1,160}$/;

export function isValidFileId(fileId: string): boolean {
  return SAFE_FILE_ID_RE.test(fileId.trim());
}

export function isUnsupportedStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

export function normalizeFileRef(raw: unknown): FileRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const idRaw = item.file_id ?? item.id;
  const fileId = typeof idRaw === 'string' ? idRaw.trim() : '';
  if (!fileId) return null;

  const nameRaw = item.name ?? item.filename ?? item.file_name;
  const name =
    typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : `file_${fileId.slice(0, 8)}`;

  const mimeRaw = item.mime ?? item.mime_type ?? item.content_type;
  const mime =
    typeof mimeRaw === 'string' && mimeRaw.trim()
      ? mimeRaw.trim()
      : 'application/octet-stream';

  const sizeRaw = item.size ?? item.bytes ?? item.byte_size;
  const size =
    typeof sizeRaw === 'number' && Number.isFinite(sizeRaw) && sizeRaw >= 0
      ? Math.floor(sizeRaw)
      : 0;

  const sha256 =
    typeof item.sha256 === 'string' && item.sha256.trim() ? item.sha256.trim() : null;
  const scope =
    typeof item.scope === 'string' && item.scope.trim()
      ? (item.scope.trim() as FileBusScope)
      : undefined;
  const url =
    typeof item.url === 'string' && item.url.trim()
      ? item.url.trim()
      : typeof item.download_url === 'string' && item.download_url.trim()
        ? item.download_url.trim()
        : null;
  const sourceApp =
    typeof item.source_app === 'string' && item.source_app.trim()
      ? item.source_app.trim()
      : null;
  const conversationId =
    typeof item.conversation_id === 'string' && item.conversation_id.trim()
      ? item.conversation_id.trim()
      : null;
  const createdAt =
    typeof item.created_at === 'string' && item.created_at.trim()
      ? item.created_at.trim()
      : null;

  return {
    file_id: fileId,
    name,
    mime,
    mime_type: mime,
    size,
    sha256,
    scope,
    url,
    source_app: sourceApp,
    conversation_id: conversationId,
    created_at: createdAt,
  };
}

/**
 * Formats a `FileRef` into the canonical chat attachment object accepted by
 * `POST /v1/chat/send` (compatible with both File Bus v1 and legacy file-reader).
 */
export function toChatAttachmentPayload(ref: FileRef): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    file_id: ref.file_id,
    name: ref.name,
    mime: ref.mime,
    mime_type: ref.mime_type || ref.mime,
    size: ref.size,
  };
  if (ref.sha256) payload.sha256 = ref.sha256;
  if (ref.scope) payload.scope = ref.scope;
  if (ref.url) payload.url = ref.url;
  return payload;
}

/**
 * Extracts all canonical `FileRef` objects produced by an arbitrary extension tool response
 * (supports top-level `file_ref`, `file_refs`, `files`, `attachments`, or nested `data.*`).
 */
export function extractFileRefsFromExtensionResponse(
  response: unknown,
  sourceApp?: string
): FileRef[] {
  if (!response || typeof response !== 'object') return [];
  const root = response as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : null;

  const candidates: unknown[] = [];
  const collectFrom = (obj: Record<string, unknown>) => {
    if (obj.file_ref) candidates.push(obj.file_ref);
    if (obj.file && typeof obj.file === 'object') candidates.push(obj.file);
    for (const key of ['file_refs', 'files', 'attachments', 'items', 'artifacts']) {
      if (Array.isArray(obj[key])) {
        candidates.push(...(obj[key] as unknown[]));
      }
    }
    if (typeof obj.file_id === 'string' && obj.file_id.trim()) {
      candidates.push(obj);
    }
  };

  collectFrom(root);
  if (data) collectFrom(data);

  const out: FileRef[] = [];
  const seen = new Set<string>();
  for (const cand of candidates) {
    const normalized = normalizeFileRef(cand);
    if (!normalized || seen.has(normalized.file_id)) continue;
    seen.add(normalized.file_id);
    if (sourceApp && !normalized.source_app) {
      normalized.source_app = sourceApp;
    }
    out.push(normalized);
  }
  return out;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function extractErrorMessage(payload: Record<string, unknown>, fallback: string): string {
  for (const key of ['detail', 'error', 'message', 'summary']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (val && typeof val === 'object' && typeof (val as Record<string, unknown>).message === 'string') {
      const nested = String((val as Record<string, unknown>).message).trim();
      if (nested) return nested;
    }
  }
  return fallback;
}

function getGatewayAuthContext(): { baseUrl: string; headers: Record<string, string> } {
  const baseUrl = api.getBaseUrl().replace(/\/+$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = api.getToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return { baseUrl, headers };
}

export interface HttpFileBusTransportOptions {
  gatewayUrl?: string;
  accessToken?: string;
  fetchImpl?: typeof fetch;
  legacyUpload?: (input: {
    name: string;
    mime_type: string;
    size: number;
    data_base64: string;
  }) => Promise<{
    ok: boolean;
    status: number;
    payment_required?: boolean;
    items: Array<{ file_id: string; name?: string; mime_type?: string; size?: number }>;
    rejected?: unknown[];
    error?: string | null;
  }>;
}

/**
 * Browser / Web HTTP transport against `/v1/files*` with automatic soft fallback
 * to legacy `file-reader` (`receive_files`) when gateway returns 404/405/501.
 */
export function createHttpFileBusTransport(
  options?: HttpFileBusTransportOptions
): FileBusTransport {
  const doFetch = options?.fetchImpl ?? gatewayFetch;
  const resolveAuth = (): { baseUrl: string; headers: Record<string, string> } => {
    const defaults = getGatewayAuthContext();
    const baseUrl = (options?.gatewayUrl ?? defaults.baseUrl).replace(/\/+$/, '');
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = options?.accessToken !== undefined ? options.accessToken : api.getToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return { baseUrl, headers };
  };
  const doLegacyUpload =
    options?.legacyUpload ??
    ((payload: { name: string; mime_type: string; size: number; data_base64: string }) =>
      api.uploadChatFile(payload));

  return {
    async uploadBytes(input: UploadFileInput): Promise<FileBusUploadResult> {
      const mime = (input.mime || input.mime_type || 'application/octet-stream').trim();
      if (input.size > MAX_FILE_BUS_UPLOAD_BYTES || input.data_base64.length > MAX_FILE_BUS_BASE64_LEN) {
        return {
          ok: false,
          status: 413,
          mode: 'error',
          file: null,
          error: FILE_TOO_LARGE,
        };
      }

      const { baseUrl, headers } = resolveAuth();
      const reportProgress = (pct: number) => {
        if (!input.onProgress) return;
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        input.onProgress(clamped);
      };
      reportProgress(5);

      try {
        const bytes = base64ToUint8Array(input.data_base64);
        const form = new FormData();
        const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
        form.append('file', blob, input.name || 'attachment');
        form.append('name', input.name || 'attachment');
        form.append('mime', mime);
        if (input.scope) form.append('scope', input.scope);
        if (input.conversation_id) form.append('conversation_id', input.conversation_id);
        if (input.source_app) form.append('source_app', input.source_app);
        if (input.sha256) form.append('sha256', input.sha256);

        let status = 0;
        let payload: Record<string, unknown> = {};

        if (
          input.onProgress &&
          !options?.fetchImpl &&
          typeof XMLHttpRequest !== 'undefined'
        ) {
          const xhrRes = await new Promise<{ status: number; bodyText: string }>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', `${baseUrl}/v1/files`, true);
            for (const [k, v] of Object.entries(headers)) {
              xhr.setRequestHeader(k, v);
            }
            xhr.upload.addEventListener('progress', (ev) => {
              if (ev.lengthComputable && ev.total > 0) {
                reportProgress(10 + (ev.loaded / ev.total) * 80);
              }
            });
            xhr.addEventListener('load', () => {
              resolve({ status: xhr.status, bodyText: xhr.responseText || '' });
            });
            xhr.addEventListener('error', () => {
              reject(new Error('Network error uploading file'));
            });
            xhr.addEventListener('abort', () => {
              reject(new Error('File upload aborted'));
            });
            xhr.send(form);
          });
          status = xhrRes.status;
          try {
            payload = (JSON.parse(xhrRes.bodyText || '{}') || {}) as Record<string, unknown>;
          } catch {
            payload = {};
          }
        } else {
          reportProgress(25);
          const resp = await doFetch(`${baseUrl}/v1/files`, {
            method: 'POST',
            headers,
            body: form,
          });
          status = resp.status;
          payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        }

        if (status === 402) {
          return {
            ok: false,
            status: 402,
            mode: 'error',
            payment_required: true,
            file: null,
            error: extractErrorMessage(payload, 'Payment required for file upload (HTTP 402)'),
          };
        }

        if (status >= 200 && status < 300) {
          const ref = normalizeFileRef(payload.file ?? payload.data ?? payload);
          if (ref) {
            reportProgress(100);
            return { ok: true, status, mode: 'bus', file: ref, error: null };
          }
          return {
            ok: false,
            status,
            mode: 'error',
            file: null,
            error: 'Gateway /v1/files returned invalid FileRef payload',
          };
        }

        if (!isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            mode: 'error',
            file: null,
            error: extractErrorMessage(payload, `Gateway HTTP ${status} uploading file`),
          };
        }
      } catch (err) {
        if (err instanceof ApiRequestError && !isUnsupportedStatus(err.status)) {
          return {
            ok: false,
            status: err.status,
            mode: 'error',
            payment_required: err.status === 402,
            file: null,
            error: err.detail,
          };
        }
        // Network/CORS error on /v1/files falls through to legacy only if unsupported; otherwise surface error
        if (!(err instanceof ApiRequestError)) {
          return {
            ok: false,
            status: 0,
            mode: 'error',
            file: null,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      // Soft fallback to legacy File Reader (`receive_files`) while gateway rolls out /v1/files
      reportProgress(65);
      const legacy = await doLegacyUpload({
        name: input.name,
        mime_type: mime,
        size: input.size,
        data_base64: input.data_base64,
      });

      if (legacy.payment_required || legacy.status === 402) {
        return {
          ok: false,
          status: 402,
          mode: 'error',
          payment_required: true,
          file: null,
          error: legacy.error || 'File Reader subscription required (HTTP 402)',
        };
      }

      if (legacy.ok && legacy.items.length > 0) {
        const first = legacy.items[0];
        const ref = normalizeFileRef({
          file_id: first.file_id,
          name: first.name || input.name,
          mime: first.mime_type || mime,
          size: first.size ?? input.size,
          scope: input.scope || 'chat',
          source_app: input.source_app || 'file-reader',
          conversation_id: input.conversation_id ?? null,
        });
        if (ref) reportProgress(100);
        return {
          ok: Boolean(ref),
          status: legacy.status,
          mode: 'legacy',
          unsupported: true,
          file: ref,
          error: ref ? null : 'Legacy file upload returned empty file_id',
        };
      }

      return {
        ok: false,
        status: legacy.status,
        mode: 'error',
        file: null,
        error: legacy.error || 'File upload failed',
      };
    },

    async listFiles(params): Promise<FileBusListResult> {
      const { baseUrl, headers } = resolveAuth();
      const qs = new URLSearchParams();
      if (params?.scope) qs.set('scope', params.scope);
      if (params?.conversation_id) qs.set('conversation_id', params.conversation_id);
      if (typeof params?.limit === 'number' && params.limit > 0) {
        qs.set('limit', String(Math.floor(params.limit)));
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      try {
        const resp = await doFetch(`${baseUrl}/v1/files${suffix}`, {
          method: 'GET',
          headers,
        });
        const status = resp.status;
        const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            unsupported: true,
            files: [],
            error: extractErrorMessage(payload, `Unified File Bus unavailable (HTTP ${status})`),
          };
        }
        if (status < 200 || status >= 300) {
          return {
            ok: false,
            status,
            unsupported: false,
            files: [],
            error: extractErrorMessage(payload, `Gateway HTTP ${status}`),
          };
        }
        const rawList = Array.isArray(payload.files)
          ? payload.files
          : Array.isArray(payload.items)
            ? payload.items
            : Array.isArray(payload)
              ? payload
              : [];
        const files = rawList
          .map(normalizeFileRef)
          .filter((item): item is FileRef => item !== null);
        return { ok: true, status, unsupported: false, files, error: null };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          unsupported: false,
          files: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async getFile(fileId: string): Promise<FileBusGetResult> {
      const id = fileId.trim();
      if (!isValidFileId(id)) {
        return { ok: false, status: 422, unsupported: false, file: null, error: 'Invalid file_id' };
      }
      const { baseUrl, headers } = resolveAuth();
      try {
        const resp = await doFetch(`${baseUrl}/v1/files/${encodeURIComponent(id)}`, {
          method: 'GET',
          headers,
        });
        const status = resp.status;
        const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            unsupported: true,
            file: null,
            error: extractErrorMessage(payload, `Unified File Bus unavailable (HTTP ${status})`),
          };
        }
        if (status < 200 || status >= 300) {
          return {
            ok: false,
            status,
            unsupported: false,
            file: null,
            error: extractErrorMessage(payload, `Gateway HTTP ${status}`),
          };
        }
        const file = normalizeFileRef(payload.file ?? payload.data ?? payload);
        return {
          ok: Boolean(file),
          status,
          unsupported: false,
          file,
          error: file ? null : 'Malformed FileRef response',
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          unsupported: false,
          file: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async getFileContent(fileId: string): Promise<FileBusContentResult> {
      const id = fileId.trim();
      if (!isValidFileId(id)) {
        return {
          ok: false,
          status: 422,
          unsupported: false,
          file_id: id,
          mime: 'application/octet-stream',
          size: 0,
          data_base64: '',
          error: 'Invalid file_id',
        };
      }
      const { baseUrl, headers } = resolveAuth();
      try {
        const resp = await doFetch(
          `${baseUrl}/v1/files/${encodeURIComponent(id)}/content`,
          {
            method: 'GET',
            headers: { ...headers, Accept: '*/*' },
          }
        );
        const status = resp.status;
        if (isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            unsupported: true,
            file_id: id,
            mime: 'application/octet-stream',
            size: 0,
            data_base64: '',
            error: `Unified File Bus content endpoint unavailable (HTTP ${status})`,
          };
        }
        if (status < 200 || status >= 300) {
          const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
          return {
            ok: false,
            status,
            unsupported: false,
            file_id: id,
            mime: 'application/octet-stream',
            size: 0,
            data_base64: '',
            error: extractErrorMessage(payload, `Gateway HTTP ${status}`),
          };
        }
        const mime = resp.headers.get('content-type') || 'application/octet-stream';
        const buf = new Uint8Array(await resp.arrayBuffer());
        return {
          ok: true,
          status,
          unsupported: false,
          file_id: id,
          mime,
          size: buf.byteLength,
          data_base64: uint8ArrayToBase64(buf),
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          unsupported: false,
          file_id: id,
          mime: 'application/octet-stream',
          size: 0,
          data_base64: '',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async createSignedUrl(fileId: string, ttlSeconds = 300): Promise<FileBusSignedUrlResult> {
      const id = fileId.trim();
      if (!isValidFileId(id)) {
        return {
          ok: false,
          status: 422,
          unsupported: false,
          file_id: id,
          url: null,
          error: 'Invalid file_id',
        };
      }
      const { baseUrl, headers } = resolveAuth();
      try {
        const resp = await doFetch(
          `${baseUrl}/v1/files/${encodeURIComponent(id)}/signed-url`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ttl_seconds: ttlSeconds }),
          }
        );
        const status = resp.status;
        const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            unsupported: true,
            file_id: id,
            url: null,
            error: extractErrorMessage(payload, `Signed URL endpoint unavailable (HTTP ${status})`),
          };
        }
        if (status < 200 || status >= 300) {
          return {
            ok: false,
            status,
            unsupported: false,
            file_id: id,
            url: null,
            error: extractErrorMessage(payload, `Gateway HTTP ${status}`),
          };
        }
        const url =
          typeof payload.url === 'string' && payload.url.trim()
            ? payload.url.trim()
            : typeof payload.signed_url === 'string' && payload.signed_url.trim()
              ? payload.signed_url.trim()
              : null;
        const expiresAt =
          typeof payload.expires_at === 'string' && payload.expires_at.trim()
            ? payload.expires_at.trim()
            : null;
        return {
          ok: Boolean(url),
          status,
          unsupported: false,
          file_id: id,
          url,
          expires_at: expiresAt,
          error: url ? null : 'Gateway did not return signed url',
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          unsupported: false,
          file_id: id,
          url: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async deleteFile(fileId: string): Promise<FileBusDeleteResult> {
      const id = fileId.trim();
      if (!isValidFileId(id)) {
        return {
          ok: false,
          status: 422,
          unsupported: false,
          deleted_id: null,
          error: 'Invalid file_id',
        };
      }
      const { baseUrl, headers } = resolveAuth();
      try {
        const resp = await doFetch(`${baseUrl}/v1/files/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers,
        });
        const status = resp.status;
        const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (isUnsupportedStatus(status)) {
          return {
            ok: false,
            status,
            unsupported: true,
            deleted_id: null,
            error: extractErrorMessage(payload, `File delete endpoint unavailable (HTTP ${status})`),
          };
        }
        if (status < 200 || status >= 300) {
          return {
            ok: false,
            status,
            unsupported: false,
            deleted_id: null,
            error: extractErrorMessage(payload, `Gateway HTTP ${status}`),
          };
        }
        return {
          ok: payload.ok !== false,
          status,
          unsupported: false,
          deleted_id: typeof payload.deleted_id === 'string' ? payload.deleted_id : id,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          unsupported: false,
          deleted_id: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

export function getDefaultFileBusTransport(): FileBusTransport {
  if (isTauriEnvironment()) {
    return {
      uploadBytes: async (input) => {
        input.onProgress?.(20);
        const res = await invokeCommand<FileBusUploadResult>('files_upload_bytes', {
          name: input.name,
          mime_type: input.mime || input.mime_type || 'application/octet-stream',
          size: input.size,
          data_base64: input.data_base64,
          scope: input.scope ?? 'chat',
          conversation_id: input.conversation_id ?? undefined,
          source_app: input.source_app ?? undefined,
        });
        if (res.ok) input.onProgress?.(100);
        return res;
      },
      uploadLocalPath: async (path, opts) => {
        opts?.onProgress?.(20);
        const res = await invokeCommand<FileBusUploadResult>('files_upload_local_path', {
          path,
          scope: opts?.scope ?? 'chat',
          conversation_id: opts?.conversation_id ?? undefined,
          source_app: opts?.source_app ?? undefined,
        });
        if (res.ok) opts?.onProgress?.(100);
        return res;
      },
      listFiles: (params) =>
        invokeCommand<FileBusListResult>('files_list', {
          scope: params?.scope,
          conversation_id: params?.conversation_id,
          limit: params?.limit,
        }),
      getFile: (fileId) =>
        invokeCommand<FileBusGetResult>('files_get', { file_id: fileId }),
      getFileContent: (fileId) =>
        invokeCommand<FileBusContentResult>('files_get_content', { file_id: fileId }),
      createSignedUrl: (fileId, ttlSeconds = 300) =>
        invokeCommand<FileBusSignedUrlResult>('files_signed_url', {
          file_id: fileId,
          ttl_seconds: ttlSeconds,
        }),
      deleteFile: (fileId) =>
        invokeCommand<FileBusDeleteResult>('files_delete', { file_id: fileId }),
    };
  }
  return createHttpFileBusTransport();
}

/**
 * Uploads raw bytes via Unified File Bus v1 (`POST /v1/files`) with transparent fallback
 * to legacy `file-reader` when the gateway returns 404/405/501.
 */
export async function uploadFileToBus(
  input: UploadFileInput,
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusUploadResult> {
  const res = await transport.uploadBytes(input);
  if (res.file) {
    return { ...res, file: normalizeFileRef(res.file) };
  }
  return res;
}

/**
 * Uploads a native local file path via Rust Tauri command (`POST /v1/files` with SHA-256 + fallback).
 */
export async function uploadLocalPathToBus(
  path: string,
  opts?: {
    scope?: FileBusScope;
    conversation_id?: string | null;
    source_app?: string | null;
    onProgress?: (percent: number) => void;
  },
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusUploadResult> {
  if (!transport.uploadLocalPath) {
    return {
      ok: false,
      status: 501,
      mode: 'error',
      unsupported: true,
      file: null,
      error: 'Local path upload requires native Tauri runtime',
    };
  }
  const res = await transport.uploadLocalPath(path, opts);
  if (res.file) {
    return { ...res, file: normalizeFileRef(res.file) };
  }
  return res;
}

export async function listBusFiles(
  params?: { scope?: FileBusScope; conversation_id?: string; limit?: number },
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusListResult> {
  const res = await transport.listFiles(params);
  return {
    ...res,
    files: (res.files || [])
      .map(normalizeFileRef)
      .filter((item): item is FileRef => item !== null),
  };
}

export async function getBusFile(
  fileId: string,
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusGetResult> {
  const res = await transport.getFile(fileId);
  return {
    ...res,
    file: res.file ? normalizeFileRef(res.file) : null,
  };
}

export async function getBusFileContent(
  fileId: string,
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusContentResult> {
  return transport.getFileContent(fileId);
}

export async function createBusSignedUrl(
  fileId: string,
  ttlSeconds = 300,
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusSignedUrlResult> {
  return transport.createSignedUrl(fileId, ttlSeconds);
}

export async function deleteBusFile(
  fileId: string,
  transport: FileBusTransport = getDefaultFileBusTransport()
): Promise<FileBusDeleteResult> {
  return transport.deleteFile(fileId);
}

/**
 * Builds canonical parameters to pass a `FileRef` to any Imperal extension
 * (e.g. `wordpress-hub` `upload_media`, `google-drive-connector`, `docusign-connector`).
 *
 * Includes `file_id`, full `file_ref`, and optional `signed_url` so the target extension
 * can stream directly from the Unified File Bus without duplicating binary blobs in prompts.
 */
export function buildExtensionFileTransferParams(
  file: FileRef,
  extraParams: Record<string, unknown> = {},
  signedUrl?: string | null
): Record<string, unknown> {
  const normalized = normalizeFileRef(file) || file;
  const resolvedUrl = signedUrl || normalized.url || undefined;
  const params: Record<string, unknown> = {
    ...extraParams,
    file_id: normalized.file_id,
    filename: normalized.name,
    name: normalized.name,
    mime_type: normalized.mime,
    mime: normalized.mime,
    size: normalized.size,
    file_ref: {
      file_id: normalized.file_id,
      name: normalized.name,
      mime: normalized.mime,
      size: normalized.size,
      sha256: normalized.sha256 ?? null,
      scope: normalized.scope ?? 'extension',
      url: resolvedUrl ?? null,
    },
  };
  if (resolvedUrl) {
    params.file_url = resolvedUrl;
    params.signed_url = resolvedUrl;
  }
  return params;
}

export interface TransferFileToExtensionOptions {
  targetAppId: string;
  targetFunction: string;
  file: FileRef;
  extraParams?: Record<string, unknown>;
  /** Request a short-lived signed URL from `/v1/files/{id}/signed-url` when available. */
  attachSignedUrl?: boolean;
  /** Optional custom caller (defaults to Tauri `call_extension_action` / `api.callExtension`). */
  callExtension?: (
    appId: string,
    fnName: string,
    params: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  transport?: FileBusTransport;
}

/**
 * End-to-end cross-extension transfer over Unified File Bus v1:
 * e.g. file produced by `file-reader` / `chat` / `google-drive-connector` -> `wordpress-hub` (`upload_media`).
 */
export async function transferFileToExtension(
  options: TransferFileToExtensionOptions
): Promise<{
  ok: boolean;
  response: Record<string, unknown>;
  signedUrl: string | null;
  paramsSent: Record<string, unknown>;
}> {
  const transport = options.transport || getDefaultFileBusTransport();
  let signedUrl: string | null = options.file.url ?? null;

  if (options.attachSignedUrl !== false && !signedUrl) {
    try {
      const signed = await transport.createSignedUrl(options.file.file_id, 300);
      if (signed.ok && signed.url) {
        signedUrl = signed.url;
      }
    } catch {
      // Soft fallback: extension can still resolve file_id directly when bus is live
    }
  }

  const paramsSent = buildExtensionFileTransferParams(
    options.file,
    options.extraParams || {},
    signedUrl
  );

  const caller =
    options.callExtension ||
    (async (appId: string, fnName: string, params: Record<string, unknown>) => {
      if (isTauriEnvironment()) {
        return invokeCommand<Record<string, unknown>>('call_extension_action', {
          app_id: appId,
          function: fnName,
          params,
        });
      }
      return (await api.callExtension(appId, fnName, params)) as Record<string, unknown>;
    });

  const response = await caller(options.targetAppId, options.targetFunction, paramsSent);
  const ok = response?.ok !== false && response?.status !== 'error';
  return { ok, response, signedUrl, paramsSent };
}
