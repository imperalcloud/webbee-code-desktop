/**
 * Canonical inline audio extraction & authorized File Bus Blob URL resolver for Webbee Desktop chat.
 *
 * - Extracts audio clips from message attachments and structured metadata (`audio`, `generated_audio`,
 *   `voice`, `attachments`, `files`, `artifacts`).
 * - Resolves File Bus `file_id` via authorized `getBusFileContent` -> in-memory `Blob` URL so `<audio>`
 *   plays reliably in Tauri WebView & browser with full scrubbing/seeking and zero 401/CORS failures.
 * - Falls back to `createBusSignedUrl` when binary content fetch is unavailable.
 * - Coordinates single active playback across all inline players in the chat.
 */

import { api } from './api';
import {
  buildBase64DataUrl,
  classifyDesktopFileKind,
  sanitizeEmbedFileUrl,
} from './chatFilesPanel';
import { createBusSignedUrl, getBusFileContent } from './files';

export interface ChatInlineAudioItem {
  /** Stable deduplicated key (`bus:<fileId>` or `url:<url>`). */
  id: string;
  name: string;
  fileId?: string;
  url?: string;
  mime?: string;
  size?: number;
  durationSeconds?: number;
  voice?: string;
  source: 'generated' | 'attachment';
  messageId?: string;
  role?: 'user' | 'assistant' | 'system';
  createdAt?: string;
}

export interface ChatAudioSourceMessage {
  id?: string;
  role?: 'user' | 'assistant' | 'system' | string;
  content?: string | null;
  text?: string | null;
  created_at?: string;
  attachments?: unknown;
  metadata?: unknown;
  raw?: unknown;
}

const AUDIO_EXT_RE = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i;
const AUDIO_MIME_EXT_MAP: Readonly<Record<string, string>> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
};

const resolvedAudioUrlCache = new Map<string, string>();
const createdBlobUrls = new Set<string>();
const inflightAudioResolutions = new Map<string, Promise<string | null>>();

let activeAudioElement: HTMLAudioElement | null = null;

/** Ensures only one inline chat audio player plays at a time. */
export function claimActiveChatAudio(el: HTMLAudioElement): void {
  if (activeAudioElement && activeAudioElement !== el) {
    try {
      activeAudioElement.pause();
    } catch {
      // ignore media errors on detached elements
    }
  }
  activeAudioElement = el;
}

export function releaseActiveChatAudio(el: HTMLAudioElement): void {
  if (activeAudioElement === el) {
    activeAudioElement = null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown> | null, ...keys: string[]): string {
  if (!obj) return '';
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return '';
}

function readNumber(obj: Record<string, unknown> | null, ...keys: string[]): number | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  }
  return undefined;
}

function resolveMaybeRelativeUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    const base = api.getBaseUrl().replace(/\/+$/, '');
    if (base) {
      return sanitizeEmbedFileUrl(`${base}${trimmed}`);
    }
    return null;
  }
  return sanitizeEmbedFileUrl(trimmed);
}

function isAuthGatedFileBusUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (!/\/v1\/files\/[^/?#]+\/content(?:[?#]|$)/i.test(url)) return false;
  return !/[?&](sig|signature|token|expires)=/i.test(url);
}

function isAudioCandidate(name: string, mime?: string, url?: string): boolean {
  const m = (mime || '').trim().toLowerCase();
  if (m.startsWith('audio/')) return true;
  if (name && classifyDesktopFileKind(name, mime) === 'audio') return true;
  if (url) {
    const lower = url.toLowerCase();
    if (lower.startsWith('data:audio/')) return true;
    const cleanPath = lower.split('?')[0].split('#')[0];
    if (AUDIO_EXT_RE.test(cleanPath)) return true;
  }
  return false;
}

function inferAudioName(rawUrl: string, mime?: string): string {
  try {
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const u = new URL(rawUrl);
      const seg = u.pathname.split('/').filter(Boolean).pop() || '';
      if (seg && seg.includes('.') && seg.length <= 80 && !seg.startsWith('content')) {
        return seg;
      }
    }
  } catch {
    // fallback below
  }
  const ext = (mime && AUDIO_MIME_EXT_MAP[mime.toLowerCase()]) || 'mp3';
  return `voice-clip.${ext}`;
}

/**
 * Extracts all safe, deduplicated inline audio clips from a chat or agent message.
 */
export function extractChatInlineAudio(message: ChatAudioSourceMessage): ChatInlineAudioItem[] {
  const results = new Map<string, ChatInlineAudioItem>();
  const urlToKey = new Map<string, string>();
  const role: 'user' | 'assistant' | 'system' | undefined =
    message.role === 'user' || message.role === 'assistant' || message.role === 'system'
      ? message.role
      : undefined;

  const register = (item: ChatInlineAudioItem) => {
    const normalizedUrl = item.url ? item.url.trim() : '';
    if (normalizedUrl && urlToKey.has(normalizedUrl)) {
      const existingKey = urlToKey.get(normalizedUrl)!;
      const existing = results.get(existingKey);
      if (existing) {
        results.set(existingKey, {
          ...existing,
          fileId: existing.fileId || item.fileId,
          mime: existing.mime || item.mime,
          size: existing.size ?? item.size,
          durationSeconds: existing.durationSeconds ?? item.durationSeconds,
          voice: existing.voice || item.voice,
        });
      }
      return;
    }

    const existing = results.get(item.id);
    if (existing) {
      results.set(item.id, {
        ...existing,
        url: existing.url || item.url,
        mime: existing.mime || item.mime,
        size: existing.size ?? item.size,
        durationSeconds: existing.durationSeconds ?? item.durationSeconds,
        voice: existing.voice || item.voice,
      });
    } else {
      results.set(item.id, item);
    }
    if (normalizedUrl) {
      urlToKey.set(normalizedUrl, item.id);
    }
  };

  const ingestRecord = (raw: unknown, defaultSource: 'generated' | 'attachment') => {
    const obj = asRecord(raw);
    if (!obj) return;
    const fileId = readString(obj, 'file_id', 'fileId', 'id');
    const isRealFileId =
      Boolean(fileId) &&
      (obj.file_id !== undefined ||
        obj.fileId !== undefined ||
        fileId.startsWith('file_') ||
        fileId.startsWith('fil_'));
    const mime = readString(obj, 'mime_type', 'mimeType', 'mime', 'content_type') || undefined;
    const rawUrl = readString(obj, 'signed_url', 'signedUrl', 'url', 'audio_url', 'audioUrl', 'src', 'data_url', 'dataUrl');
    const base64 = readString(obj, 'data_base64', 'dataBase64', 'audio_base64', 'base64');
    const constructedUrl = rawUrl || (base64 ? buildBase64DataUrl(base64, mime || 'audio/mpeg') : '');
    const resolvedUrl = resolveMaybeRelativeUrl(constructedUrl) ?? undefined;
    const usableUrl = isRealFileId && isAuthGatedFileBusUrl(resolvedUrl) ? undefined : resolvedUrl;
    const rawName = readString(obj, 'name', 'filename', 'file_name', 'title');
    const voice = readString(obj, 'voice', 'voice_name', 'speaker') || undefined;
    const durationSeconds = readNumber(obj, 'duration', 'duration_seconds', 'durationSeconds');

    if (!isAudioCandidate(rawName, mime, resolvedUrl)) return;
    if (!isRealFileId && !usableUrl) return;

    const name = rawName || inferAudioName(usableUrl || '', mime);
    const id = isRealFileId ? `bus:${fileId}` : `url:${usableUrl}`;
    register({
      id,
      name,
      fileId: isRealFileId ? fileId : undefined,
      url: usableUrl,
      mime,
      size: readNumber(obj, 'size', 'bytes', 'file_size'),
      durationSeconds,
      voice,
      source: defaultSource,
      messageId: message.id,
      role,
      createdAt: message.created_at,
    });
  };

  if (Array.isArray(message.attachments)) {
    for (const att of message.attachments) {
      ingestRecord(att, role === 'assistant' ? 'generated' : 'attachment');
    }
  }

  for (const container of [asRecord(message.metadata), asRecord(message.raw)]) {
    if (!container) continue;
    for (const key of ['audio', 'generated_audio', 'voice', 'artifacts', 'files', 'attachments']) {
      const entry = container[key];
      if (Array.isArray(entry)) {
        for (const item of entry) {
          ingestRecord(item, role === 'assistant' ? 'generated' : 'attachment');
        }
      } else if (entry && typeof entry === 'object') {
        ingestRecord(entry, role === 'assistant' ? 'generated' : 'attachment');
      }
    }
  }

  return Array.from(results.values());
}

/**
 * Checks whether a single attachment entry is already rendered as an inline audio player,
 * preventing duplicate plain download chips below the player.
 */
export function isInlineAudioAttachment(att: unknown): boolean {
  const obj = asRecord(att);
  if (!obj) return false;
  const name = readString(obj, 'name', 'filename', 'file_name');
  const mime = readString(obj, 'mime_type', 'mimeType', 'mime');
  const url = readString(obj, 'signed_url', 'signedUrl', 'url', 'audio_url', 'data_url');
  const fileId = readString(obj, 'file_id', 'fileId');
  const hasUsableSource = Boolean(fileId) || Boolean(resolveMaybeRelativeUrl(url));
  return hasUsableSource && isAudioCandidate(name, mime || undefined, url || undefined);
}

function base64ToBlobUrl(base64: string, mime: string): string | null {
  const clean = (base64 || '').replace(/\s+/g, '');
  if (!clean) return null;
  try {
    const safeMime = (mime || 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      let bytes: Uint8Array;
      if (typeof atob === 'function') {
        const binary = atob(clean);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
      } else {
        const g = globalThis as unknown as { Buffer?: { from(input: string, enc: string): Uint8Array } };
        if (!g.Buffer) return sanitizeEmbedFileUrl(buildBase64DataUrl(clean, safeMime));
        bytes = new Uint8Array(g.Buffer.from(clean, 'base64'));
      }
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: safeMime });
      const blobUrl = URL.createObjectURL(blob);
      createdBlobUrls.add(blobUrl);
      return blobUrl;
    }
    return sanitizeEmbedFileUrl(buildBase64DataUrl(clean, safeMime));
  } catch {
    return null;
  }
}

/**
 * Resolves a playable URL for a chat audio item:
 * 1. Direct safe non-auth-gated URL if already present.
 * 2. Session cache for `fileId`.
 * 3. Authorized `GET /v1/files/{id}/content` -> in-memory `Blob` URL (reliable seeking + zero 401/CORS).
 * 4. Fallback to `POST /v1/files/{id}/signed-url`.
 */
export async function resolveChatAudioSrc(
  audio: Pick<ChatInlineAudioItem, 'fileId' | 'url' | 'mime'>,
  deps?: {
    getFileContent?: typeof getBusFileContent;
    createSignedUrl?: typeof createBusSignedUrl;
    forceRefresh?: boolean;
  }
): Promise<string | null> {
  const direct = resolveMaybeRelativeUrl(audio.url);
  if (direct && (!audio.fileId || !isAuthGatedFileBusUrl(direct))) {
    return direct;
  }

  const fileId = audio.fileId?.trim();
  if (!fileId) return null;

  if (!deps?.forceRefresh) {
    const cached = resolvedAudioUrlCache.get(fileId);
    if (cached) return cached;
  } else {
    const prev = resolvedAudioUrlCache.get(fileId);
    if (prev && createdBlobUrls.has(prev)) {
      try {
        URL.revokeObjectURL(prev);
      } catch {
        // ignore
      }
      createdBlobUrls.delete(prev);
    }
    resolvedAudioUrlCache.delete(fileId);
  }

  const inflight = inflightAudioResolutions.get(fileId);
  if (inflight) return inflight;

  const contentFn = deps?.getFileContent ?? getBusFileContent;
  const signFn = deps?.createSignedUrl ?? createBusSignedUrl;

  const promise = (async () => {
    try {
      const raw = await contentFn(fileId);
      if (raw.ok && raw.data_base64) {
        const mime = raw.mime || audio.mime || 'audio/mpeg';
        const blobUrl = base64ToBlobUrl(raw.data_base64, mime);
        if (blobUrl) {
          resolvedAudioUrlCache.set(fileId, blobUrl);
          return blobUrl;
        }
      }
    } catch {
      // fall through to signed URL
    }

    try {
      const signed = await signFn(fileId, 900);
      const safeSigned = resolveMaybeRelativeUrl(signed.ok ? signed.url : null);
      if (safeSigned && !isAuthGatedFileBusUrl(safeSigned)) {
        resolvedAudioUrlCache.set(fileId, safeSigned);
        return safeSigned;
      }
    } catch {
      // return null
    }
    return null;
  })().finally(() => {
    inflightAudioResolutions.delete(fileId);
  });

  inflightAudioResolutions.set(fileId, promise);
  return promise;
}

/** Formats audio seconds cleanly (`0:00`, `2:05`, `1:03:12`). */
export function formatAudioTime(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  if (hrs > 0) {
    return `${hrs}:${pad2(mins)}:${pad2(secs)}`;
  }
  return `${mins}:${pad2(secs)}`;
}

/** Clears cached audio Blob URLs (for logout or unit tests). */
export function resetChatAudioCacheForTests(): void {
  for (const blobUrl of createdBlobUrls) {
    try {
      URL.revokeObjectURL(blobUrl);
    } catch {
      // ignore
    }
  }
  createdBlobUrls.clear();
  resolvedAudioUrlCache.clear();
  inflightAudioResolutions.clear();
  activeAudioElement = null;
}
