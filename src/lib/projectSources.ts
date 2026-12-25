/**
 * A project's file sources (spec 2026-12-12 section 10b): Imperal's own files (the file bus, always there) and the
 * storages the project connected - S3-compatible, WebDAV / Nextcloud, SFTP. Everything goes through the gateway's
 * one file bus: access keys live only in Imperal's vault and never come back to any app; every action is checked
 * against the person's (or agent's) right in the project and written to the file log.
 *
 * Doors: /v1/projects/{pid}/sources[/{sid}[/check|/files[/signed-url]]]. Errors carry detail {code, message} in words.
 */
import { api, ApiRequestError, isDoorMissing } from './api';

export type SourceKind = 'imperal' | 's3' | 'webdav' | 'sftp';
export type ConnectableKind = 's3' | 'webdav' | 'sftp';

export interface ProjectFileSource {
  id: string;
  kind: SourceKind | string;
  label: string;
  root: string;
  status: 'ok' | 'failed' | 'unchecked' | string;
  checked_at: string | null;
  rights: 'read' | 'read_write' | string;
  connected_by: string | null;
  /** may the current person connect / check / disconnect it (project owner or manage) */
  can_manage: boolean;
  fingerprint: string | null;
}

export interface ConnectSourceInput {
  kind: ConnectableKind;
  label: string;
  rights: 'read' | 'read_write';
  config: Record<string, string | number>;
  /** sent once over TLS to the gateway, which puts it in the vault; never stored on this device */
  credential: Record<string, string>;
}

export interface SourceEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir';
  size?: number;
  modified?: string;
}

export interface SourceListing {
  path: string;
  parent: string | null;
  entries: SourceEntry[];
}

/** The fields each storage kind asks for, in the order shown; `secret` fields go to the vault only. A field's name on
 * screen is projectFiles.field.<kind>.<key> in the language files. */
export const SOURCE_FIELDS: Record<
  ConnectableKind,
  Array<{ key: string; secret?: boolean; required?: boolean; multiline?: boolean; placeholder?: string }>
> = {
  s3: [
    { key: 'endpoint', placeholder: 'https://s3.eu-central-1.amazonaws.com' },
    { key: 'region', placeholder: 'eu-central-1' },
    { key: 'bucket', required: true, placeholder: 'my-bucket' },
    { key: 'prefix', placeholder: 'projects/acme/' },
    { key: 'access_key_id', secret: true, required: true },
    { key: 'secret_access_key', secret: true, required: true },
  ],
  webdav: [
    { key: 'url', required: true, placeholder: 'https://cloud.example.com/remote.php/dav/files/me/' },
    { key: 'root', placeholder: '/Projects/Acme' },
    { key: 'username', secret: true, required: true },
    { key: 'password', secret: true, required: true },
  ],
  sftp: [
    { key: 'host', required: true, placeholder: 'files.example.com' },
    { key: 'port', placeholder: '22' },
    { key: 'root', placeholder: '/srv/projects/acme' },
    { key: 'username', secret: true, required: true },
    { key: 'private_key', secret: true, required: true, multiline: true },
  ],
};

export function normalizeProjectFileSource(raw: unknown): ProjectFileSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : typeof r.id === 'number' ? String(r.id) : '';
  const kind = typeof r.kind === 'string' ? r.kind : '';
  if (!id || !kind) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    id,
    kind,
    label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : kind,
    root: typeof r.root === 'string' ? r.root : '',
    status: typeof r.status === 'string' ? r.status : 'unchecked',
    checked_at: str(r.checked_at),
    rights: typeof r.rights === 'string' ? r.rights : 'read',
    connected_by: str(r.connected_by),
    can_manage: r.can_manage === true,
    fingerprint: str(r.fingerprint),
  };
}

export function normalizeSourceListing(raw: unknown, askedPath: string): SourceListing {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const base = askedPath.replace(/\/$/, '');
  const entries = (Array.isArray(r.entries) ? r.entries : [])
    .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
    .filter((e) => typeof e.name === 'string' && e.name !== '')
    .map((e) => ({
      name: String(e.name),
      path: typeof e.path === 'string' ? e.path : `${base}/${String(e.name)}`,
      kind: e.kind === 'dir' ? ('dir' as const) : ('file' as const),
      ...(typeof e.size === 'number' ? { size: e.size } : {}),
      ...(typeof e.modified === 'string' ? { modified: e.modified } : {}),
    }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
  return {
    path: typeof r.path === 'string' ? r.path : askedPath,
    parent: typeof r.parent === 'string' ? r.parent : null,
    entries,
  };
}

/** "/a/b" -> crumbs [/, a, b] with their paths, for the path bar. */
export function pathCrumbs(path: string): Array<{ name: string; path: string }> {
  const parts = path.split('/').filter(Boolean);
  const out = [{ name: '/', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc += `/${p}`;
    out.push({ name: p, path: acc });
  }
  return out;
}

/** A child path; a name never carries a separator, so it cannot climb out of the folder. */
export function joinPath(dir: string, name: string): string {
  const clean = name.replace(/[/\\]/g, '_').trim();
  return `${dir.replace(/\/$/, '')}/${clean}`;
}

const base = (pid: string) => `/v1/projects/${encodeURIComponent(pid)}/sources`;
const one = (pid: string, sid: string) => `${base(pid)}/${encodeURIComponent(sid)}`;
const withOwner = (url: string, ownerId?: string | null): string => {
  const oid = (ownerId || '').trim();
  if (!oid) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}owner_id=${encodeURIComponent(oid)}`;
};
const unwrap = (body: unknown) =>
  body && typeof body === 'object' && 'source' in (body as object) ? (body as { source: unknown }).source : body;

/** The sources, or null while the door is not rolled out on this gateway. */
export async function listProjectSources(
  projectId: string,
  ownerId?: string | null
): Promise<ProjectFileSource[] | null> {
  try {
    const body = await api.gateway<{ sources?: unknown[] } | unknown[]>(
      withOwner(base(projectId), ownerId),
      { silent: true }
    );
    const list = Array.isArray(body) ? body : Array.isArray(body?.sources) ? body.sources : [];
    return list.map(normalizeProjectFileSource).filter((x): x is ProjectFileSource => x !== null);
  } catch (err) {
    if (err instanceof ApiRequestError && isDoorMissing(err)) return null;
    throw err;
  }
}

export async function connectProjectSource(
  projectId: string,
  input: ConnectSourceInput,
  ownerId?: string | null
): Promise<ProjectFileSource | null> {
  const body = await api.gateway<unknown>(withOwner(base(projectId), ownerId), {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return normalizeProjectFileSource(unwrap(body));
}

export async function checkProjectSource(
  projectId: string,
  sourceId: string,
  ownerId?: string | null
): Promise<ProjectFileSource | null> {
  const body = await api.gateway<unknown>(withOwner(`${one(projectId, sourceId)}/check`, ownerId), {
    method: 'POST',
  });
  return normalizeProjectFileSource(unwrap(body));
}

export async function disconnectProjectSource(
  projectId: string,
  sourceId: string,
  ownerId?: string | null
): Promise<void> {
  await api.gateway(withOwner(one(projectId, sourceId), ownerId), { method: 'DELETE' });
}

export async function listSourceFiles(
  projectId: string,
  sourceId: string,
  path: string,
  ownerId?: string | null
): Promise<SourceListing> {
  const body = await api.gateway<unknown>(
    withOwner(`${one(projectId, sourceId)}/files?path=${encodeURIComponent(path)}`, ownerId),
    { silent: true }
  );
  return normalizeSourceListing(body, path);
}

/** A one-time link of the file bus (minutes) to open or download one file. */
export async function sourceFileLink(
  projectId: string,
  sourceId: string,
  path: string,
  ownerId?: string | null
): Promise<string> {
  const body = await api.gateway<{ url?: string; signed_url?: string }>(
    withOwner(`${one(projectId, sourceId)}/files/signed-url`, ownerId),
    {
      method: 'POST',
      body: JSON.stringify({ path }),
    }
  );
  const url = body?.url || body?.signed_url || '';
  if (!url) throw new Error('no link');
  return url.startsWith('http') ? url : `${api.getBaseUrl()}${url}`;
}

export async function putSourceFile(
  projectId: string,
  sourceId: string,
  path: string,
  data: Blob,
  ownerId?: string | null
): Promise<void> {
  await api.gateway(
    withOwner(`${one(projectId, sourceId)}/files?path=${encodeURIComponent(path)}`, ownerId),
    {
      method: 'PUT',
      body: data,
      headers: { 'Content-Type': 'application/octet-stream' },
    }
  );
}

export async function moveSourceFile(
  projectId: string,
  sourceId: string,
  from: string,
  to: string,
  ownerId?: string | null
): Promise<void> {
  await api.gateway(withOwner(`${one(projectId, sourceId)}/files`, ownerId), {
    method: 'PATCH',
    body: JSON.stringify({ from, to }),
  });
}

export async function deleteSourceFile(
  projectId: string,
  sourceId: string,
  path: string,
  ownerId?: string | null
): Promise<void> {
  await api.gateway(
    withOwner(`${one(projectId, sourceId)}/files?path=${encodeURIComponent(path)}`, ownerId),
    { method: 'DELETE' }
  );
}
