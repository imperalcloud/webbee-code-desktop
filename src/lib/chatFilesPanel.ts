/**
 * Pure domain logic for Desktop's Right Sidebar Files list and built-in
 * lightweight File Viewer & Editor (#101):
 * - Classifies files (PDF, Image, Markdown, Code, Text, Binary) strictly from filename & MIME.
 * - Aggregates generated Webbee files (PDFs, reports, images, exports), chat attachments,
 *   Unified File Bus records, and optional local workspace files into one deduplicated list.
 * - Enforces safe embed URLs (https/http/blob/data:image/data:application/pdf) with zero unsafe schemes.
 */

import type { ConversationMessage } from '@imperal/ui-kit/work';
import type { FileRef } from './files';

export type DesktopFileKind = 'pdf' | 'image' | 'audio' | 'markdown' | 'code' | 'text' | 'binary';

export type DesktopFileSource = 'generated' | 'attachment' | 'project' | 'bus' | 'workspace';

export interface DesktopFileItem {
  /** Stable deduplicated key (e.g. `bus:<file_id>`, `local:<abs_path>`, `url:<url>`, `msg:<id>:<name>`). */
  id: string;
  name: string;
  kind: DesktopFileKind;
  source: DesktopFileSource;
  mime?: string;
  size?: number;
  fileId?: string;
  localPath?: string;
  /** Workspace root when `source === 'workspace'` (needed for fs_read_file / fs_write_file confinement). */
  workspaceRoot?: string;
  /** Relative path within workspace root when `source === 'workspace'`. */
  relPath?: string;
  url?: string;
  language?: string;
  messageId?: string;
  role?: 'user' | 'assistant' | 'system';
  createdAt?: string;
  /** Inline text content when already available in memory. */
  inlineText?: string;
}

export interface LocalWorkspaceDirEntry {
  name: string;
  path?: string;
  rel_path?: string;
  is_dir?: boolean;
  isDir?: boolean;
  size?: number;
}

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico', 'avif', 'heic',
]);

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm',
]);

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdx']);

const CODE_EXTENSIONS: Readonly<Record<string, string>> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  rs: 'Rust',
  go: 'Go',
  java: 'Java',
  kt: 'Kotlin',
  swift: 'Swift',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  cc: 'C++',
  hpp: 'C++',
  cs: 'C#',
  rb: 'Ruby',
  php: 'PHP',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  sql: 'SQL',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'LESS',
  json: 'JSON',
  jsonc: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  vue: 'Vue',
  svelte: 'Svelte',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  ini: 'INI',
  env: 'ENV',
};

const TEXT_EXTENSIONS = new Set([
  'txt', 'log', 'csv', 'tsv', 'rtf', 'conf', 'cfg', 'gitignore', 'dockerignore', 'editorconfig',
]);

function extractExtension(name: string): string {
  const clean = name.trim().toLowerCase();
  if (!clean) return '';
  const base = clean.split(/[\\/]/).pop() || clean;
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1);
}

export function detectCodeLanguage(name: string): string | undefined {
  const ext = extractExtension(name);
  return ext ? CODE_EXTENSIONS[ext] : undefined;
}

export function classifyDesktopFileKind(name: string, mime?: string | null): DesktopFileKind {
  const m = (mime || '').trim().toLowerCase();
  const ext = extractExtension(name);

  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (m.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (m.startsWith('audio/') || (!m.startsWith('video/') && AUDIO_EXTENSIONS.has(ext))) return 'audio';
  if (m === 'text/markdown' || m === 'text/x-markdown' || MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (
    CODE_EXTENSIONS[ext] ||
    m === 'application/json' ||
    m === 'application/javascript' ||
    m === 'text/javascript' ||
    m === 'application/typescript' ||
    m === 'text/css' ||
    m === 'text/html' ||
    m === 'application/xml' ||
    m === 'text/xml' ||
    m === 'application/x-yaml' ||
    m === 'text/yaml'
  ) {
    return 'code';
  }
  if (m.startsWith('text/') || TEXT_EXTENSIONS.has(ext)) return 'text';
  return 'binary';
}

export function isEditableDesktopFile(
  item: Pick<DesktopFileItem, 'kind' | 'source' | 'workspaceRoot' | 'relPath'>
): boolean {
  if (item.source !== 'workspace') return false;
  if (!item.workspaceRoot?.trim() || !item.relPath?.trim()) return false;
  return item.kind === 'code' || item.kind === 'markdown' || item.kind === 'text';
}

export function isSafePreviewUrl(rawUrl: string | null | undefined): boolean {
  const u = (rawUrl || '').trim();
  if (!u) return false;
  const lower = u.toLowerCase();
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('blob:')) {
    return true;
  }
  if (lower.startsWith('data:image/') && !lower.startsWith('data:image/svg+xml')) {
    return true;
  }
  if (lower.startsWith('data:audio/')) {
    return true;
  }
  if (lower.startsWith('data:application/pdf')) {
    return true;
  }
  return false;
}

export function sanitizeEmbedFileUrl(rawUrl: string | null | undefined): string | null {
  const u = (rawUrl || '').trim();
  if (!u || !isSafePreviewUrl(u)) return null;
  return u;
}

export function decodeBase64ToText(base64: string): string {
  const clean = (base64 || '').replace(/\s+/g, '');
  if (!clean) return '';
  try {
    if (typeof atob === 'function') {
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      if (typeof TextDecoder !== 'undefined') {
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      }
      return binary;
    }
    const g = globalThis as unknown as {
      Buffer?: { from(input: string, enc: string): { toString(enc: string): string } };
    };
    if (g.Buffer) {
      return g.Buffer.from(clean, 'base64').toString('utf-8');
    }
  } catch {
    // fall through
  }
  return '';
}

export const decodeBase64Utf8 = decodeBase64ToText;

export function buildBase64DataUrl(base64: string, mime: string): string {
  const clean = (base64 || '').replace(/\s+/g, '');
  const safeMime = (mime || 'application/octet-stream').trim() || 'application/octet-stream';
  return `data:${safeMime};base64,${clean}`;
}

export function formatDesktopFileSize(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readStr(obj: Record<string, unknown> | null, ...keys: string[]): string {
  if (!obj) return '';
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function readNum(obj: Record<string, unknown> | null, ...keys: string[]): number | undefined {
  if (!obj) return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return undefined;
}

function sourceSortRank(item: DesktopFileItem): number {
  switch (item.source) {
    case 'generated':
      return 0;
    case 'attachment':
      return 1;
    case 'project':
      return 2;
    case 'bus':
      return 3;
    case 'workspace':
      return 4;
  }
}

function extractRawFileRecords(msg: ConversationMessage): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      const obj = asObj(att);
      if (obj) out.push(obj);
    }
  }
  const meta = asObj(msg.metadata);
  const raw = asObj(msg.raw);
  const rawMeta = asObj(raw?.metadata);
  for (const container of [meta, raw, rawMeta]) {
    if (!container) continue;
    for (const key of [
      'attachments',
      'files',
      'generated_files',
      'artifacts',
      'images',
      'generated_images',
      'audio',
      'generated_audio',
      'voice_clips',
    ]) {
      const list = container[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const obj = asObj(item);
        if (obj) out.push(obj);
      }
    }
  }
  return out;
}

export function collectDesktopChatFiles(input: {
  messages?: readonly ConversationMessage[];
  busFiles?: readonly FileRef[];
  projectFiles?: readonly FileRef[];
  workspaceEntries?: readonly LocalWorkspaceDirEntry[];
  workspaceRoot?: string | null;
}): DesktopFileItem[] {
  const byKey = new Map<string, DesktopFileItem>();

  const register = (item: DesktopFileItem) => {
    const prev = byKey.get(item.id);
    if (!prev) {
      byKey.set(item.id, item);
      return;
    }
    const preferredSource =
      sourceSortRank(item) < sourceSortRank(prev) ? item.source : prev.source;
    byKey.set(item.id, {
      ...prev,
      ...item,
      source: preferredSource,
      mime: item.mime || prev.mime,
      size: item.size ?? prev.size,
      url: item.url || prev.url,
      fileId: item.fileId || prev.fileId,
      localPath: item.localPath || prev.localPath,
      workspaceRoot: item.workspaceRoot || prev.workspaceRoot,
      relPath: item.relPath || prev.relPath,
      language: item.language || prev.language,
      createdAt: item.createdAt || prev.createdAt,
      inlineText: item.inlineText || prev.inlineText,
    });
  };

  for (const msg of input.messages || []) {
    const isAssistant = msg.role === 'assistant';
    const records = extractRawFileRecords(msg);
    for (const rec of records) {
      const fileId = readStr(rec, 'file_id', 'fileId') || undefined;
      const localPath = readStr(rec, 'localPath', 'local_path', 'path') || undefined;
      const rawUrl = readStr(rec, 'url', 'signed_url', 'download_url') || undefined;
      const url = isSafePreviewUrl(rawUrl) ? rawUrl : undefined;
      const name =
        readStr(rec, 'name', 'filename', 'title') ||
        (localPath ? localPath.split(/[\\/]/).pop() || '' : '') ||
        (fileId ? fileId : '');
      if (!name) continue;
      const mime = readStr(rec, 'mime', 'mime_type', 'content_type') || undefined;
      const size = readNum(rec, 'size', 'size_bytes', 'bytes');
      const kind = classifyDesktopFileKind(name, mime);
      const id = fileId
        ? `bus:${fileId}`
        : localPath
          ? `local:${localPath}`
          : url
            ? `url:${url}`
            : `msg:${msg.id || 'm'}:${name}`;
      register({
        id,
        name,
        kind,
        source: isAssistant ? 'generated' : 'attachment',
        mime,
        size,
        fileId,
        localPath,
        url,
        language: detectCodeLanguage(name),
        messageId: msg.id,
        role: msg.role === 'user' || msg.role === 'assistant' || msg.role === 'system' ? msg.role : undefined,
        createdAt: typeof msg.created_at === 'string' ? msg.created_at : undefined,
        inlineText: readStr(rec, 'textContent', 'content') || undefined,
      });
    }
  }

  for (const ref of input.busFiles || []) {
    const fileId = (ref.file_id || '').trim();
    const name = (ref.name || '').trim() || fileId;
    if (!fileId || !name) continue;
    const mime = (ref.mime || '').trim() || undefined;
    const url = isSafePreviewUrl(ref.url) ? ref.url || undefined : undefined;
    const kind = classifyDesktopFileKind(name, mime);
    register({
      id: `bus:${fileId}`,
      name,
      kind,
      source: 'bus',
      mime,
      size: typeof ref.size === 'number' && Number.isFinite(ref.size) ? ref.size : undefined,
      fileId,
      url,
      language: detectCodeLanguage(name),
      createdAt: ref.created_at || undefined,
    });
  }

  for (const ref of input.projectFiles || []) {
    const fileId = (ref.file_id || '').trim();
    const name = (ref.name || '').trim() || fileId;
    if (!fileId || !name) continue;
    const mime = (ref.mime || '').trim() || undefined;
    const url = isSafePreviewUrl(ref.url) ? ref.url || undefined : undefined;
    const kind = classifyDesktopFileKind(name, mime);
    register({
      id: `bus:${fileId}`,
      name,
      kind,
      source: 'project',
      mime,
      size: typeof ref.size === 'number' && Number.isFinite(ref.size) ? ref.size : undefined,
      fileId,
      url,
      language: detectCodeLanguage(name),
      createdAt: ref.created_at || undefined,
    });
  }

  const root = (input.workspaceRoot || '').trim();
  for (const entry of input.workspaceEntries || []) {
    if (!entry || entry.is_dir || entry.isDir) continue;
    const name = (entry.name || '').trim();
    if (!name || name === '.DS_Store') continue;
    const relPath = (entry.rel_path || name).trim();
    const localPath =
      (entry.path || '').trim() ||
      (root ? `${root.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}` : relPath);
    const kind = classifyDesktopFileKind(name);
    register({
      id: `local:${localPath}`,
      name,
      kind,
      source: 'workspace',
      size: typeof entry.size === 'number' ? entry.size : undefined,
      localPath,
      workspaceRoot: root || undefined,
      relPath,
      language: detectCodeLanguage(name),
    });
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const rankDiff = sourceSortRank(a) - sourceSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    if (a.source === 'workspace' && b.source === 'workspace') {
      return a.name.localeCompare(b.name);
    }
    const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
    const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return tb - ta;
    }
    return a.name.localeCompare(b.name);
  });
}

export function filterDesktopChatFiles(
  items: readonly DesktopFileItem[],
  query: string,
  filter: 'all' | 'generated' | 'project' | 'workspace'
): DesktopFileItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (
      filter === 'generated' &&
      item.source !== 'generated' &&
      item.source !== 'attachment' &&
      item.source !== 'bus'
    ) {
      return false;
    }
    if (filter === 'project' && item.source !== 'project') {
      return false;
    }
    if (filter === 'workspace' && item.source !== 'workspace') {
      return false;
    }
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      (item.relPath || '').toLowerCase().includes(q) ||
      (item.language || '').toLowerCase().includes(q) ||
      item.kind.toLowerCase().includes(q)
    );
  });
}
