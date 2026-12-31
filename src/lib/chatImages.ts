/**
 * Inline generated & attached image support for Webbee Desktop chat (#103).
 *
 * Extracts image references from:
 * 1. Message attachments (File Bus `file_id`, `url`, `signed_url`, `data_base64`).
 * 2. Structured message metadata (`images`, `generated_images`, `artifacts`, `files`).
 * 3. Markdown image syntax (`![alt](url)`) inside assistant/user message content.
 *
 * Strictly enforces safe URL schemes (`isSafePreviewUrl`), deduplicates across sources,
 * and caches resolved File Bus signed/data URLs per file_id so messages never flicker on re-render.
 */

import { api } from './api';
import {
  buildBase64DataUrl,
  classifyDesktopFileKind,
  sanitizeEmbedFileUrl,
  type DesktopFileItem,
} from './chatFilesPanel';
import { createBusSignedUrl, getBusFileContent } from './files';

export interface ChatInlineImageItem {
  /** Stable deduplicated key (`bus:<fileId>` or `url:<url>`). */
  id: string;
  name: string;
  alt: string;
  fileId?: string;
  url?: string;
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  prompt?: string;
  source: 'generated' | 'attachment' | 'markdown';
  messageId?: string;
  role?: 'user' | 'assistant' | 'system';
  createdAt?: string;
}

export interface ChatImageSourceMessage {
  id?: string;
  role?: 'user' | 'assistant' | 'system' | string;
  content?: string | null;
  text?: string | null;
  created_at?: string;
  attachments?: unknown;
  metadata?: unknown;
  raw?: unknown;
}

export interface ChatImagePlaceholderItem {
  id: string;
  index: number;
  total: number;
  prompt?: string;
  aspectRatio?: string;
  size?: string;
}

export interface LiveImageGenerationState {
  placeholders: ChatImagePlaceholderItem[];
  readyImages: ChatInlineImageItem[];
}

const IMAGE_GEN_TOOL_RE = /(?:^|[.:/])generate_image$/i;
const MARKDOWN_IMAGE_LINK_RE = /\[([^\]]+\.(?:png|jpe?g|webp|gif|avif|bmp))\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)(?:\s*\(document_id=(\d+)\))?/gi;
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const DATA_URL_EXT_MAP: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

const resolvedBusUrlCache = new Map<string, string>();
const inflightBusResolutions = new Map<string, Promise<string | null>>();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown> | null, ...keys: string[]): string {
  if (!obj) return '';
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return '';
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

function isOneTimeSignedFileBusUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\/v1\/files\/signed\/[^/?#]+/i.test(url);
}

function readNumber(obj: Record<string, unknown> | null, ...keys: string[]): number | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return undefined;
}

function inferImageNameFromUrl(rawUrl: string, fallbackAlt: string, mime?: string): string {
  if (fallbackAlt.trim()) {
    const cleanAlt = fallbackAlt.trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 64);
    if (/\.[a-z0-9]{2,5}$/i.test(cleanAlt)) return cleanAlt;
    const ext = (mime && DATA_URL_EXT_MAP[mime.toLowerCase()]) || 'png';
    return `${cleanAlt}.${ext}`;
  }
  try {
    if (/^https?:\/\//i.test(rawUrl)) {
      const parsed = new URL(rawUrl);
      const seg = parsed.pathname.split('/').filter(Boolean).pop();
      if (seg && /\.[a-z0-9]{2,5}$/i.test(seg)) {
        return decodeURIComponent(seg);
      }
    }
  } catch {
    // fallback below
  }
  const ext = (mime && DATA_URL_EXT_MAP[mime.toLowerCase()]) || 'png';
  return `generated-image.${ext}`;
}

function isImageCandidate(name: string, mime?: string, url?: string): boolean {
  if (mime && mime.toLowerCase().startsWith('image/') && !mime.toLowerCase().includes('svg')) {
    return true;
  }
  if (name && classifyDesktopFileKind(name, mime) === 'image') {
    return true;
  }
  if (url) {
    const lower = url.toLowerCase();
    if (lower.startsWith('data:image/') && !lower.startsWith('data:image/svg+xml')) {
      return true;
    }
    const cleanPath = lower.split('?')[0].split('#')[0];
    if (/\.(png|jpe?g|webp|gif|bmp|avif|ico|heic)$/i.test(cleanPath)) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts all safe, deduplicated inline images from a chat or agent message.
 */
export function extractChatInlineImages(message: ChatImageSourceMessage): ChatInlineImageItem[] {
  const results = new Map<string, ChatInlineImageItem>();
  const urlToKey = new Map<string, string>();
  const role: 'user' | 'assistant' | 'system' | undefined =
    message.role === 'user' || message.role === 'assistant' || message.role === 'system'
      ? message.role
      : undefined;

  const register = (item: ChatInlineImageItem) => {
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
          width: existing.width ?? item.width,
          height: existing.height ?? item.height,
          prompt: existing.prompt || item.prompt,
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
        width: existing.width ?? item.width,
        height: existing.height ?? item.height,
        prompt: existing.prompt || item.prompt,
      });
    } else {
      results.set(item.id, item);
    }
    if (normalizedUrl) {
      urlToKey.set(normalizedUrl, item.id);
    }
  };

  const ingestObjectRecord = (raw: unknown, defaultSource: 'generated' | 'attachment') => {
    const obj = asRecord(raw);
    if (!obj) return;
    const fileId = readString(obj, 'file_id', 'fileId', 'id');
    const isRealFileId =
      Boolean(fileId) &&
      (obj.file_id !== undefined ||
        obj.fileId !== undefined ||
        fileId.startsWith('file_') ||
        /^\d+$/.test(fileId));
    const mime = readString(obj, 'mime_type', 'mimeType', 'mime', 'content_type') || undefined;
    const rawUrl = readString(
      obj,
      'signed_url',
      'signedUrl',
      'url',
      'download_url',
      'image_url',
      'imageUrl',
      'src',
      'data_url',
      'dataUrl'
    );
    const base64 = readString(obj, 'data_base64', 'dataBase64', 'b64_json', 'base64');
    const constructedUrl = rawUrl || (base64 ? buildBase64DataUrl(base64, mime || 'image/png') : '');
    const resolvedUrl = resolveMaybeRelativeUrl(constructedUrl) ?? undefined;
    const safeUrl =
      isAuthGatedFileBusUrl(resolvedUrl) || (isRealFileId && isOneTimeSignedFileBusUrl(resolvedUrl))
        ? undefined
        : resolvedUrl;
    const rawName = readString(obj, 'name', 'filename', 'file_name', 'title');
    const alt = readString(obj, 'alt', 'caption', 'prompt') || rawName;
    const prompt = readString(obj, 'prompt', 'revised_prompt') || undefined;

    if (!isImageCandidate(rawName, mime, resolvedUrl || rawUrl)) {
      return;
    }
    if (!isRealFileId && !safeUrl) {
      return;
    }

    const name = rawName || inferImageNameFromUrl(resolvedUrl || '', alt, mime);
    const id = isRealFileId ? `bus:${fileId}` : `url:${safeUrl}`;
    register({
      id,
      name,
      alt: alt || name,
      fileId: isRealFileId ? fileId : undefined,
      url: safeUrl,
      mime,
      size: readNumber(obj, 'size', 'bytes', 'file_size'),
      width: readNumber(obj, 'width'),
      height: readNumber(obj, 'height'),
      prompt,
      source: defaultSource,
      messageId: message.id,
      role,
      createdAt: message.created_at,
    });
  };

  // 1. Attachments array
  if (Array.isArray(message.attachments)) {
    for (const att of message.attachments) {
      ingestObjectRecord(att, role === 'assistant' ? 'generated' : 'attachment');
    }
  }

  // 2. Metadata / raw structured arrays (`images`, `generated_images`, `artifacts`, `files`)
  for (const container of [asRecord(message.metadata), asRecord(message.raw)]) {
    if (!container) continue;
    for (const key of ['images', 'generated_images', 'artifacts', 'files', 'attachments']) {
      const list = container[key];
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (typeof entry === 'string') {
          const safe = sanitizeEmbedFileUrl(entry);
          if (safe && isImageCandidate('', undefined, safe)) {
            const name = inferImageNameFromUrl(safe, '');
            register({
              id: `url:${safe}`,
              name,
              alt: name,
              url: safe,
              source: role === 'assistant' ? 'generated' : 'attachment',
              messageId: message.id,
              role,
              createdAt: message.created_at,
            });
          }
        } else {
          ingestObjectRecord(entry, role === 'assistant' ? 'generated' : 'attachment');
        }
      }
    }
  }

  // 3. Markdown image links in message content/text (`![alt](url)`)
  const body = typeof message.content === 'string'
    ? message.content
    : typeof message.text === 'string'
      ? message.text
      : '';
  if (body && body.includes('![')) {
    MARKDOWN_IMAGE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_IMAGE_RE.exec(body)) !== null) {
      const alt = (match[1] || '').trim();
      let rawUrl = (match[2] || '').trim();
      if (rawUrl.startsWith('<') && rawUrl.endsWith('>')) {
        rawUrl = rawUrl.slice(1, -1).trim();
      }
      const busMatch = rawUrl.match(/\/v1\/files\/([^/?#]+)\/content(?:[?#]|$)/i);
      const busFileId = busMatch ? decodeURIComponent(busMatch[1]) : undefined;
      const resolvedUrl = resolveMaybeRelativeUrl(rawUrl);
      const directUrl = resolvedUrl && !isAuthGatedFileBusUrl(resolvedUrl) ? resolvedUrl : undefined;
      if (!directUrl && !busFileId) continue;
      const name = inferImageNameFromUrl(resolvedUrl || rawUrl, alt);
      register({
        id: busFileId ? `bus:${busFileId}` : `url:${directUrl}`,
        name,
        alt: alt || name,
        fileId: busFileId,
        url: directUrl,
        source: 'markdown',
        messageId: message.id,
        role,
        createdAt: message.created_at,
      });
    }
  }

  // 4. Plain markdown links to generated images (e.g. `[image.png](https://.../v1/files/signed/...) (document_id=1234)`)
  if (body && body.includes('](')) {
    MARKDOWN_IMAGE_LINK_RE.lastIndex = 0;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = MARKDOWN_IMAGE_LINK_RE.exec(body)) !== null) {
      // Skip if this was actually a `![...](...)` image already handled above
      if (linkMatch.index > 0 && body[linkMatch.index - 1] === '!') continue;
      const label = (linkMatch[1] || '').trim();
      let rawUrl = (linkMatch[2] || '').trim();
      if (rawUrl.startsWith('<') && rawUrl.endsWith('>')) {
        rawUrl = rawUrl.slice(1, -1).trim();
      }
      const explicitDocId = (linkMatch[3] || '').trim() || undefined;
      const busMatch = rawUrl.match(/\/v1\/files\/([^/?#]+)\/content(?:[?#]|$)/i);
      const busFileId = explicitDocId || (busMatch ? decodeURIComponent(busMatch[1]) : undefined);
      const resolvedUrl = resolveMaybeRelativeUrl(rawUrl);
      const isOneTime = isOneTimeSignedFileBusUrl(resolvedUrl);
      const directUrl =
        resolvedUrl && !isAuthGatedFileBusUrl(resolvedUrl) && !(busFileId && isOneTime)
          ? resolvedUrl
          : undefined;
      if (!busFileId && !directUrl) continue;
      const name = label || inferImageNameFromUrl(resolvedUrl || rawUrl, '');
      register({
        id: busFileId ? `bus:${busFileId}` : `url:${directUrl}`,
        name,
        alt: name,
        fileId: busFileId,
        url: directUrl,
        source: role === 'assistant' ? 'generated' : 'markdown',
        messageId: message.id,
        role,
        createdAt: message.created_at,
      });
    }
  }

  return Array.from(results.values());
}

/**
 * Inspects live turn activity entries (`ActivityGroupEntry[]`) for active or completed
 * `generate_image` tool calls so `ChatLiveTurn` renders Codex-style placeholders while
 * generating and transitions straight into inline image cards as soon as results arrive.
 */
export function extractLiveImageGenerationState(
  steps: readonly {
    id?: string;
    kind?: string;
    tool?: string;
    args?: Record<string, unknown>;
    ok?: boolean;
    output?: string;
    summary?: string;
    attachments?: unknown;
    result?: unknown;
  }[]
): LiveImageGenerationState {
  const placeholders: ChatImagePlaceholderItem[] = [];
  const readyMap = new Map<string, ChatInlineImageItem>();

  for (let sIdx = 0; sIdx < steps.length; sIdx++) {
    const step = steps[sIdx];
    if (!step || step.kind !== 'tool') continue;
    const toolName = (step.tool || '').trim();
    if (!IMAGE_GEN_TOOL_RE.test(toolName)) continue;

    const args = asRecord(step.args);
    const prompt = readString(args, 'prompt') || undefined;
    const aspectRatio = readString(args, 'aspect_ratio', 'aspectRatio') || undefined;
    const size = readString(args, 'size') || undefined;
    const rawCount = args ? (args.count ?? args.n) : undefined;
    const parsedCount =
      typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? Math.floor(rawCount)
        : typeof rawCount === 'string' && /^\d+$/.test(rawCount.trim())
          ? parseInt(rawCount.trim(), 10)
          : 1;
    const count = Math.max(1, Math.min(4, parsedCount || 1));

    if (step.ok === undefined) {
      for (let i = 0; i < count; i++) {
        placeholders.push({
          id: `${step.id || `img_step_${sIdx}`}_${i}`,
          index: i + 1,
          total: count,
          prompt,
          aspectRatio,
          size,
        });
      }
      continue;
    }

    if (step.ok === true) {
      const resultObj = asRecord(step.result);
      const extracted = extractChatInlineImages({
        id: step.id || `img_step_${sIdx}`,
        role: 'assistant',
        content: typeof step.output === 'string' ? step.output : undefined,
        attachments: step.attachments ?? resultObj?.attachments,
        metadata: resultObj ?? undefined,
      });
      for (const img of extracted) {
        if (!readyMap.has(img.id)) {
          readyMap.set(img.id, { ...img, prompt: img.prompt || prompt });
        }
      }
    }
  }

  return {
    placeholders,
    readyImages: Array.from(readyMap.values()),
  };
}

/**
 * Checks whether a single attachment entry is already represented as an inline image,
 * so message renderers can avoid showing duplicate plain download chips right below the preview.
 */
export function isInlineImageAttachment(att: unknown): boolean {
  const obj = asRecord(att);
  if (!obj) return false;
  const name = readString(obj, 'name', 'filename', 'file_name');
  const mime = readString(obj, 'mime_type', 'mimeType', 'mime');
  const url = readString(obj, 'signed_url', 'signedUrl', 'url', 'data_url');
  const fileId = readString(obj, 'file_id', 'fileId');
  const hasUsableSource = Boolean(fileId) || Boolean(sanitizeEmbedFileUrl(url));
  return hasUsableSource && isImageCandidate(name, mime || undefined, url || undefined);
}

/** Converts an inline chat image to a `DesktopFileItem` for full-size viewing in `DesktopFileViewerModal`. */
export function chatInlineImageToDesktopFile(
  image: ChatInlineImageItem,
  resolvedSrc?: string | null
): DesktopFileItem {
  const safeUrl = sanitizeEmbedFileUrl(resolvedSrc || image.url || null) ?? undefined;
  return {
    id: image.id,
    name: image.name,
    kind: 'image',
    source: image.source === 'attachment' ? 'attachment' : 'generated',
    mime: image.mime,
    size: image.size,
    fileId: image.fileId,
    url: safeUrl,
    messageId: image.messageId,
    role: image.role,
    createdAt: image.createdAt,
  };
}

/** Builds a clean, editable prompt snippet when the user clicks "Edit / Regenerate" on an image. */
export function buildImageRevisePrompt(
  image: Pick<ChatInlineImageItem, 'name' | 'prompt'>,
  action: 'edit' | 'regenerate' = 'edit'
): string {
  const label = (image.name || 'image').trim();
  const promptCtx = image.prompt?.trim();
  const suffix = promptCtx ? ` (original prompt: "${promptCtx}")` : '';
  if (action === 'regenerate') {
    return `Regenerate the image "${label}"${suffix} with the following changes: `;
  }
  return `Edit or regenerate the image "${label}"${suffix}: `;
}

/**
 * Resolves a safe displayable URL for a `ChatInlineImageItem`, using:
 * 1. Direct safe URL if already present.
 * 2. Cached File Bus URL if resolved earlier in this session.
 * 3. `POST /v1/files/{id}/signed-url`, falling back to `GET /v1/files/{id}/content` base64 data URL.
 */
export async function resolveChatImageSrc(
  image: Pick<ChatInlineImageItem, 'fileId' | 'url' | 'mime'>,
  deps?: {
    createSignedUrl?: typeof createBusSignedUrl;
    getFileContent?: typeof getBusFileContent;
    skipSignedUrl?: boolean;
  }
): Promise<string | null> {
  const fileId = image.fileId?.trim();
  const direct = !deps?.skipSignedUrl ? resolveMaybeRelativeUrl(image.url) : null;
  if (direct && !isAuthGatedFileBusUrl(direct) && !(fileId && isOneTimeSignedFileBusUrl(direct))) {
    return direct;
  }

  if (!fileId) return null;

  const cacheKey = fileId;
  const cached = resolvedBusUrlCache.get(cacheKey);
  if (cached) return cached;

  const inflight = inflightBusResolutions.get(cacheKey);
  if (inflight) return inflight;

  const signFn = deps?.createSignedUrl ?? createBusSignedUrl;
  const contentFn = deps?.getFileContent ?? getBusFileContent;

  const promise = (async () => {
    // Prefer authenticated /v1/files/{id}/content bytes -> reusable data URL:
    // unlike /v1/files/signed/{token} (one-time nonce, 410 on second open), content stays reopenable forever.
    try {
      const raw = await contentFn(fileId);
      if (raw.ok && raw.data_base64) {
        const mime = raw.mime || image.mime || 'image/png';
        const dataUrl = sanitizeEmbedFileUrl(buildBase64DataUrl(raw.data_base64, mime));
        if (dataUrl) {
          resolvedBusUrlCache.set(fileId, dataUrl);
          resolvedBusUrlCache.set(`content:${fileId}`, dataUrl);
          return dataUrl;
        }
      }
    } catch {
      // fall through to signed URL fallback
    }

    if (!deps?.skipSignedUrl) {
      try {
        const signed = await signFn(fileId, 900);
        const safeSigned = resolveMaybeRelativeUrl(signed.ok ? signed.url : null);
        if (safeSigned && !isAuthGatedFileBusUrl(safeSigned)) {
          // Do not cache one-time signed URLs across re-opens (their nonce is spent on first load)
          if (!isOneTimeSignedFileBusUrl(safeSigned)) {
            resolvedBusUrlCache.set(cacheKey, safeSigned);
          }
          return safeSigned;
        }
      } catch {
        // return null
      }
    }

    return null;
  })().finally(() => {
    inflightBusResolutions.delete(cacheKey);
  });

  inflightBusResolutions.set(cacheKey, promise);
  return promise;
}

/** Clears cached File Bus image URLs (for unit tests or logout). */
export function resetChatImageCacheForTests(): void {
  resolvedBusUrlCache.clear();
  inflightBusResolutions.clear();
}
