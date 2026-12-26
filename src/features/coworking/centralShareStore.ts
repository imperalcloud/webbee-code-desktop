/**
 * Centralized Cloud Granular Share & Coworking Store.
 *
 * Canonical Imperal Cloud Contract v1 (shared across Desktop, iOS, and Web Panel):
 * - GET    /v1/shares?resource_type=&resource_id=&direction= -> { shares: CloudShareRecord[], version: number }
 * - POST   /v1/shares                                        -> 201 CloudShareRecord
 * - PATCH  /v1/shares/{share_id}                             -> 200 CloudShareRecord
 * - DELETE /v1/shares/{share_id}                             -> 200 { ok, deleted_id }
 * - GET    /v1/agencies                                      -> CloudAgency[]
 * - GET    /v1/roles                                         -> CloudRole[]
 *
 * Cloud is the authoritative source of truth whenever `/v1/shares` responds 200.
 * While gateway deployment is rolling out (HTTP 404/405/501), localStorage acts as a
 * non-destructive cache with automatic one-time migration (`migrated_v1`) upon the first 200.
 */

import { api, ApiRequestError } from '../../lib/api';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { localDb, type LocalSharedRow } from '../../lib/localDb';
import { isLocalOnlyAgentId } from '../conversations/agentSessionsStore';
import type { CloudAgency, CloudRole, CloudShareRecord, ConversationShareSummary, ShareGranteeKind, ShareRecipientSummary, ShareResourceType, ShareRight } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';

export type CloudSharesSyncMode = 'cloud' | 'fallback' | 'error';

export interface SharesListApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  version: number;
  shares: Array<Record<string, unknown> | CloudShareRecord>;
  error?: string | null;
}

export interface ShareMutationApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  share: Record<string, unknown> | CloudShareRecord | null;
  error?: string | null;
}

export interface ShareDeleteApiResult {
  ok: boolean;
  status: number;
  unsupported: boolean;
  deleted_id: string | null;
  error?: string | null;
}

export interface CreateShareInput {
  resource_type: ShareResourceType;
  resource_id: string;
  resource_label?: string | null;
  grantee_kind: ShareGranteeKind;
  grantee_id: string;
  grantee_label?: string | null;
  right: ShareRight;
  constraints?: Record<string, unknown> | null;
  expires_at?: string | null;
  /** Owner id of a shared project when a participant invites their own agent into it (Coworking v2). */
  owner_id?: string | null;
}

export interface UpdateShareInput {
  right?: ShareRight;
  constraints?: Record<string, unknown> | null;
  expires_at?: string | null;
}

export interface CentralShareTransport {
  listShares: (params?: {
    resource_type?: ShareResourceType;
    resource_id?: string;
    direction?: 'outgoing' | 'incoming' | 'all';
  }) => Promise<SharesListApiResult>;
  createShare: (input: CreateShareInput) => Promise<ShareMutationApiResult>;
  updateShare: (shareId: string, patch: UpdateShareInput) => Promise<ShareMutationApiResult>;
  deleteShare: (shareId: string) => Promise<ShareDeleteApiResult>;
  listAgencies: () => Promise<CloudAgency[]>;
  listRoles: () => Promise<CloudRole[]>;
}

const SHARES_STORAGE_KEY = 'webbee_desktop_central_shares_v1';
const SHARES_MIGRATED_KEY = 'webbee_desktop_central_shares_migrated_v1';
export const CENTRAL_SHARES_MIGRATED_V1_KEY = SHARES_MIGRATED_KEY;

export function makeLocalShareId(): string {
  return `shr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeShareResourceType(raw: unknown): ShareResourceType | null {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'conversation':
    case 'chat':
    case 'history':
    case 'thread':
      return 'conversation';
    case 'project':
    case 'chat_project':
    case 'folder':
      return 'project';
    case 'agent':
    case 'session':
    case 'agent_session':
      return 'agent';
    case 'account':
    case 'workspace':
    case 'agency':
      return 'account';
    default:
      return null;
  }
}

export function normalizeShareGranteeKind(raw: unknown): ShareGranteeKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return s === 'agent' || s === 'bot' ? 'agent' : 'user';
}

export function normalizeShareRight(raw: unknown): ShareRight {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (s) {
    case 'view':
    case 'read':
    case 'viewer':
      return 'view';
    case 'work':
    case 'edit':
    case 'editor':
    case 'write':
      return 'work';
    case 'decide':
    case 'approve':
    case 'approver':
      return 'decide';
    case 'manage':
    case 'admin':
    case 'owner':
      return 'manage';
    default:
      return 'view';
  }
}

export function normalizeShareRecord(raw: unknown): CloudShareRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const strOpt = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v.trim() : null;

  const id = strOpt(item.id) ?? strOpt(item.share_id) ?? '';
  const resourceId = strOpt(item.resource_id) ?? strOpt(item.target_id) ?? '';
  // Outgoing pending user invitations from gateway may carry `invite_email` before `grantee_id` is resolved.
  const granteeId =
    strOpt(item.grantee_id) ??
    strOpt(item.invite_email) ??
    strOpt(item.recipient_id) ??
    strOpt(item.email) ??
    strOpt(item.user_id) ??
    '';
  if (!id || !resourceId || !granteeId) return null;

  const resourceType = normalizeShareResourceType(item.resource_type ?? item.scope ?? item.target_type);
  if (!resourceType) return null;

  const constraints =
    item.constraints && typeof item.constraints === 'object' && !Array.isArray(item.constraints)
      ? (item.constraints as Record<string, unknown>)
      : null;

  const nowIso = new Date().toISOString();
  const createdAt = strOpt(item.created_at) ?? strOpt(item.createdAt) ?? nowIso;
  const updatedAt = strOpt(item.updated_at) ?? strOpt(item.updatedAt) ?? createdAt;

  return {
    id,
    resource_type: resourceType,
    resource_id: resourceId,
    resource_label: strOpt(item.resource_label) ?? strOpt(item.resource_name) ?? strOpt(item.title),
    grantee_kind: normalizeShareGranteeKind(item.grantee_kind ?? item.grantee_type ?? item.recipient_kind),
    grantee_id: granteeId,
    grantee_label:
      strOpt(item.grantee_label) ??
      strOpt(item.recipient_label) ??
      strOpt(item.invite_email) ??
      strOpt(item.display_name) ??
      strOpt(item.email) ??
      granteeId,
    right: normalizeShareRight(item.right ?? item.role ?? item.access),
    constraints,
    expires_at: strOpt(item.expires_at) ?? strOpt(item.expiration_date),
    granted_by: strOpt(item.granted_by) ?? strOpt(item.owner_id) ?? strOpt(item.issuer_id),
    granted_by_label: strOpt(item.granted_by_label) ?? strOpt(item.owner_label) ?? strOpt(item.issuer_label),
    responsible_user: strOpt(item.responsible_user) ?? strOpt(item.responsible_id),
    direction: strOpt(item.direction) ?? 'outgoing',
    status: strOpt(item.status) ?? 'active',
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

export function loadLocalShares(): CloudShareRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SHARES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CloudShareRecord[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const norm = normalizeShareRecord(entry);
      if (norm && !seen.has(norm.id)) {
        seen.add(norm.id);
        out.push(norm);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveLocalShares(shares: CloudShareRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = shares
      .map((s) => normalizeShareRecord(s))
      .filter((s): s is CloudShareRecord => s !== null);
    window.localStorage.setItem(SHARES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore quota errors
  }
}

export function isCentralSharesMigratedV1(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SHARES_MIGRATED_KEY) === '1';
  } catch {
    return false;
  }
}

export function markCentralSharesMigratedV1(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SHARES_MIGRATED_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

export function buildPreviewShares(): CloudShareRecord[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'shr_preview_conv_1',
      resource_type: 'conversation',
      resource_id: 'preview_desktop_1',
      resource_label: tx('centralShareStore.desktop_v0_2_release_launch'),
      grantee_kind: 'user',
      grantee_id: 'alex@imperal.io',
      grantee_label: 'Alex (Lead)',
      right: 'work',
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      id: 'shr_preview_conv_2',
      resource_type: 'conversation',
      resource_id: 'preview_desktop_1',
      resource_label: tx('centralShareStore.desktop_v0_2_release_launch'),
      grantee_kind: 'agent',
      grantee_id: 'agent_qa_reviewer',
      grantee_label: tx('centralShareStore.qa_review_agent'),
      right: 'view',
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      id: 'shr_preview_proj_1',
      resource_type: 'project',
      resource_id: 'proj_preview_product',
      resource_label: tx('centralShareStore.imperal_product'),
      grantee_kind: 'user',
      grantee_id: 'maria@imperal.io',
      grantee_label: 'Maria (Product)',
      right: 'decide',
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      id: 'shr_preview_proj_2',
      resource_type: 'project',
      resource_id: 'proj_preview_product',
      resource_label: tx('centralShareStore.imperal_product'),
      grantee_kind: 'agent',
      grantee_id: 'agent_desktop_builder',
      grantee_label: 'Webbee Code · Desktop',
      right: 'work',
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      id: 'shr_preview_agent_1',
      resource_type: 'agent',
      resource_id: 'sess_preview_codex',
      resource_label: 'Webbee Code · Gateway Ops',
      grantee_kind: 'user',
      grantee_id: 'devops@imperal.io',
      grantee_label: 'DevOps Team',
      right: 'work',
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
    {
      id: 'shr_preview_account_1',
      resource_type: 'account',
      resource_id: 'account_primary',
      resource_label: tx('centralShareStore.primary_imperal_account'),
      grantee_kind: 'user',
      grantee_id: 'ops@imperal.io',
      grantee_label: 'Ops Lead',
      right: 'view',
      constraints: { scope: 'billing_and_status_readonly' },
      direction: 'outgoing',
      status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    },
  ];
}

export function buildPreviewAgencies(): CloudAgency[] {
  return [
    {
      agency_id: 'ag_imperal_core',
      display_name: 'Imperal Cloud Core',
      domain: 'imperal.io',
      created_at: '2026-10-01T00:00:00Z',
    },
  ];
}

export function buildPreviewRoles(): CloudRole[] {
  return [
    { id: 'role_view', name: 'view', display_name: 'View', is_system: true },
    { id: 'role_work', name: 'work', display_name: 'Work', is_system: true },
    { id: 'role_decide', name: 'decide', display_name: 'Decide', is_system: true },
    { id: 'role_manage', name: 'manage', display_name: 'Manage', is_system: true },
  ];
}

/**
 * Merges server-provided `share_summary` (from `/v1/conversations`) with active
 * `CloudShareRecord` entries for a specific resource so UI always shows who has access.
 */
export function computeShareSummaryForResource(
  resourceType: ShareResourceType,
  resourceId: string,
  shares: CloudShareRecord[],
  serverSummary?: ConversationShareSummary | null
): ConversationShareSummary | null {
  const byId = new Map<string, ShareRecipientSummary>();
  let hasOutgoing = false;
  let hasIncoming = false;

  if (serverSummary && Array.isArray(serverSummary.recipients)) {
    for (const r of serverSummary.recipients) {
      if (!r?.label) continue;
      const key = `${r.kind}:${(r.id || r.label).toLowerCase()}`;
      byId.set(key, {
        id: r.id || r.label,
        label: r.label,
        kind: normalizeShareGranteeKind(r.kind),
        right: r.right || undefined,
      });
    }
    if (serverSummary.direction === 'incoming') hasIncoming = true;
    else if (serverSummary.direction === 'outgoing') hasOutgoing = true;
    else if (serverSummary.direction === 'both') {
      hasIncoming = true;
      hasOutgoing = true;
    }
  }

  for (const s of shares) {
    if (s.resource_type !== resourceType || s.resource_id !== resourceId) continue;
    if (s.status === 'revoked' || s.status === 'expired' || s.status === 'declined') continue;
    const isIncoming = s.direction === 'incoming';
    if (isIncoming) hasIncoming = true;
    else hasOutgoing = true;

    const label = isIncoming
      ? s.granted_by_label || s.granted_by || s.grantee_label || s.grantee_id
      : s.grantee_label || s.grantee_id;
    const id = isIncoming ? s.granted_by || s.grantee_id : s.grantee_id;
    const kind: ShareGranteeKind = isIncoming ? 'user' : normalizeShareGranteeKind(s.grantee_kind);
    const key = `${kind}:${id.toLowerCase()}`;
    byId.set(key, {
      id,
      label,
      kind,
      right: s.right,
    });
  }

  const recipients = Array.from(byId.values());
  const count = Math.max(recipients.length, serverSummary?.count || 0);
  const shared = count > 0 || Boolean(serverSummary?.shared);
  if (!shared) return null;

  const direction =
    hasOutgoing && hasIncoming
      ? 'both'
      : hasIncoming
        ? 'incoming'
        : 'outgoing';

  return {
    shared: true,
    count,
    direction,
    recipients,
  };
}

export function getDefaultCentralShareTransport(): CentralShareTransport {
  if (isTauriEnvironment()) {
    return {
      listShares: (params) =>
        invokeCommand<SharesListApiResult>('list_shares', {
          resource_type: params?.resource_type,
          resource_id: params?.resource_id,
          direction: params?.direction,
        }),
      createShare: (input) =>
        invokeCommand<ShareMutationApiResult>('create_share', {
          resource_type: input.resource_type,
          resource_id: input.resource_id,
          resource_label: input.resource_label ?? undefined,
          grantee_kind: input.grantee_kind,
          grantee_id: input.grantee_id,
          grantee_label: input.grantee_label ?? undefined,
          right: input.right,
          constraints: input.constraints ?? undefined,
          expires_at: input.expires_at ?? undefined,
          owner_id: input.owner_id ?? undefined,
        }),
      updateShare: (shareId, patch) =>
        invokeCommand<ShareMutationApiResult>('update_share', {
          share_id: shareId,
          right: patch.right,
          constraints: patch.constraints ?? undefined,
          expires_at: patch.expires_at ?? undefined,
        }),
      deleteShare: (shareId) =>
        invokeCommand<ShareDeleteApiResult>('delete_share', {
          share_id: shareId,
        }),
      listAgencies: async () => {
        if (api.isAdminRouteLatched('agencies') || !api.canCallAdminRoutes()) return [];
        try {
          const res = await invokeCommand<
            unknown | { ok?: boolean; status?: number; agencies?: CloudAgency[]; error?: string | null }
          >('list_agencies');
          if (Array.isArray(res)) return res as CloudAgency[];
          if (res && typeof res === 'object') {
            const obj = res as { ok?: boolean; status?: number; agencies?: unknown };
            if (obj.status === 403) {
              api.latchAdminRouteForbidden('agencies');
              return [];
            }
            if (Array.isArray(obj.agencies)) return obj.agencies as CloudAgency[];
          }
          return [];
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (
            (err instanceof ApiRequestError && err.status === 403) ||
            /\b403\b|forbidden/i.test(msg)
          ) {
            api.latchAdminRouteForbidden('agencies');
            return [];
          }
          throw err;
        }
      },
      listRoles: async () => {
        if (api.isAdminRouteLatched('roles') || !api.canCallAdminRoutes()) return [];
        try {
          const res = await invokeCommand<
            unknown | { ok?: boolean; status?: number; roles?: CloudRole[]; error?: string | null }
          >('list_roles');
          if (Array.isArray(res)) return res as CloudRole[];
          if (res && typeof res === 'object') {
            const obj = res as { ok?: boolean; status?: number; roles?: unknown };
            if (obj.status === 403) {
              api.latchAdminRouteForbidden('roles');
              return [];
            }
            if (Array.isArray(obj.roles)) return obj.roles as CloudRole[];
          }
          return [];
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (
            (err instanceof ApiRequestError && err.status === 403) ||
            /\b403\b|forbidden/i.test(msg)
          ) {
            api.latchAdminRouteForbidden('roles');
            return [];
          }
          throw err;
        }
      },
    };
  }

  return {
    listShares: (params) => api.listShares({ ...params, silent: true }),
    createShare: (input) => api.createShare(input),
    updateShare: (shareId, patch) => api.updateShare(shareId, patch),
    deleteShare: (shareId) => api.deleteShare(shareId),
    listAgencies: async () => (await api.listAgencies({ silent: true })) as unknown as CloudAgency[],
    listRoles: async () => (await api.listRoles({ silent: true })) as unknown as CloudRole[],
  };
}

export interface SyncCloudSharesResult {
  mode: CloudSharesSyncMode;
  shares: CloudShareRecord[];
  migratedCount: number;
  version: number;
  error?: string | null;
}

export async function syncCloudShares(
  transport: CentralShareTransport = getDefaultCentralShareTransport()
): Promise<SyncCloudSharesResult> {
  const localShares = loadLocalShares();

  let listRes: SharesListApiResult;
  try {
    listRes = await transport.listShares({ direction: 'all' });
  } catch (err) {
    return {
      mode: 'error',
      shares: localShares,
      migratedCount: 0,
      version: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (listRes.unsupported) {
    return {
      mode: 'fallback',
      shares: localShares,
      migratedCount: 0,
      version: 0,
      error: listRes.error ?? null,
    };
  }

  if (!listRes.ok) {
    return {
      mode: 'error',
      shares: localShares,
      migratedCount: 0,
      version: 0,
      error: listRes.error ?? `HTTP ${listRes.status}`,
    };
  }

  const cloudShares: CloudShareRecord[] = [];
  const seenIds = new Set<string>();
  const dedupKey = (s: CloudShareRecord) =>
    `${s.resource_type}:${s.resource_id}:${s.grantee_kind}:${s.grantee_id.toLowerCase()}`;
  const cloudKeys = new Set<string>();

  for (const raw of listRes.shares || []) {
    const norm = normalizeShareRecord(raw);
    if (norm && !seenIds.has(norm.id)) {
      seenIds.add(norm.id);
      cloudKeys.add(dedupKey(norm));
      cloudShares.push(norm);
    }
  }

  let migratedCount = 0;
  if (!isCentralSharesMigratedV1()) {
    let hadHardError = false;
    for (const ls of localShares) {
      if (seenIds.has(ls.id) || cloudKeys.has(dedupKey(ls))) continue;
      if (ls.direction === 'incoming') continue;
      if (
        (ls.resource_type === 'agent' && isLocalOnlyAgentId(ls.resource_id)) ||
        (ls.grantee_kind === 'agent' && isLocalOnlyAgentId(ls.grantee_id))
      ) {
        continue;
      }
      try {
        const created = await transport.createShare({
          resource_type: ls.resource_type,
          resource_id: ls.resource_id,
          resource_label: ls.resource_label,
          grantee_kind: ls.grantee_kind,
          grantee_id: ls.grantee_id,
          grantee_label: ls.grantee_label,
          right: ls.right,
          constraints: ls.constraints,
          expires_at: ls.expires_at,
        });
        if (created.ok && created.share) {
          const norm = normalizeShareRecord(created.share);
          if (norm) {
            seenIds.add(norm.id);
            cloudKeys.add(dedupKey(norm));
            cloudShares.push(norm);
            migratedCount += 1;
          }
        } else if (created.unsupported) {
          return {
            mode: 'fallback',
            shares: localShares,
            migratedCount: 0,
            version: listRes.version || 1,
            error: created.error ?? null,
          };
        } else {
          hadHardError = true;
        }
      } catch {
        hadHardError = true;
      }
    }
    if (!hadHardError) {
      markCentralSharesMigratedV1();
    }
  }

  saveLocalShares(cloudShares);
  persistSharesToLocalDb(cloudShares);
  return {
    mode: 'cloud',
    shares: cloudShares,
    migratedCount,
    version: listRes.version || 1,
    error: null,
  };
}

function persistSharesToLocalDb(shares: CloudShareRecord[]): void {
  const now = new Date().toISOString();
  const rows: LocalSharedRow[] = shares
    .filter((s) => !['revoked', 'declined', 'expired'].includes(String(s.status || '')))
    .map((s) => ({
      id: s.id,
      resource_type: s.resource_type,
      resource_id: s.resource_id,
      owner_id: s.granted_by || '',
      status: s.status || 'active',
      updated_at: s.updated_at || s.created_at || now,
      data_json: JSON.stringify(s),
    }));
  void localDb.replaceSharedWithMe(rows).catch(() => {});
}

export async function hydrateCachedShares(): Promise<CloudShareRecord[]> {
  try {
    const rows = await localDb.listSharedWithMe();
    const out: CloudShareRecord[] = [];
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.data_json);
        const norm = normalizeShareRecord(parsed);
        if (norm) out.push(norm);
      } catch {
        // skip malformed cache row
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function createCloudShare(
  input: CreateShareInput,
  transport: CentralShareTransport = getDefaultCentralShareTransport()
): Promise<{ mode: CloudSharesSyncMode; share: CloudShareRecord; error?: string | null }> {
  const nowIso = new Date().toISOString();
  const fallbackRecord: CloudShareRecord = {
    id: makeLocalShareId(),
    resource_type: input.resource_type,
    resource_id: input.resource_id.trim(),
    resource_label: input.resource_label?.trim() || input.resource_id.trim(),
    grantee_kind: input.grantee_kind,
    grantee_id: input.grantee_id.trim(),
    grantee_label: input.grantee_label?.trim() || input.grantee_id.trim(),
    right: input.right,
    constraints: input.constraints ?? null,
    expires_at: input.expires_at ?? null,
    direction: 'outgoing',
    status: 'active',
    created_at: nowIso,
    updated_at: nowIso,
  };

  // Never send a local-only Desktop tab id (`agent_<ts>_<rand>`) to POST /v1/shares:
  // the cloud gateway rejects unknown local ids with `403 not_your_agent`.
  if (
    (input.resource_type === 'agent' && isLocalOnlyAgentId(input.resource_id)) ||
    (input.grantee_kind === 'agent' && isLocalOnlyAgentId(input.grantee_id))
  ) {
    return {
      mode: 'error',
      share: fallbackRecord,
      error: tx('conversationsView.agent_sync_required_for_share'),
    };
  }

  try {
    const res = await transport.createShare(input);
    if (res.ok) {
      // a 2xx IS the grant (owner 12-14: "HTTP 200" in red, and a second press said "already there"): the cloud's
      // answer may be a full record, or a short one (an invitation by email: its id and status only) - what it
      // gave wins, the rest is what was asked
      const body = (res.share ?? {}) as Record<string, unknown>;
      const norm =
        normalizeShareRecord(body) ??
        normalizeShareRecord({
          ...fallbackRecord,
          ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null && v !== undefined && v !== '')),
          id: String(body.id || body.share_id || body.invite_id || body.invitation_id || fallbackRecord.id),
          status: String(body.status || (input.grantee_kind === 'agent' ? 'active' : 'pending')),
        });
      return { mode: 'cloud', share: norm ?? fallbackRecord, error: null };
    }
    if (res.unsupported) {
      return { mode: 'fallback', share: fallbackRecord, error: res.error ?? null };
    }
    return {
      mode: 'error',
      share: fallbackRecord,
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      share: fallbackRecord,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function updateCloudShare(
  shareId: string,
  patch: UpdateShareInput,
  transport: CentralShareTransport = getDefaultCentralShareTransport()
): Promise<{ mode: CloudSharesSyncMode; share: CloudShareRecord | null; error?: string | null }> {
  try {
    const res = await transport.updateShare(shareId, patch);
    if (res.ok && res.share) {
      return {
        mode: 'cloud',
        share: normalizeShareRecord(res.share),
        error: null,
      };
    }
    if (res.unsupported) {
      return { mode: 'fallback', share: null, error: res.error ?? null };
    }
    return {
      mode: 'error',
      share: null,
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      share: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deleteCloudShare(
  shareId: string,
  transport: CentralShareTransport = getDefaultCentralShareTransport()
): Promise<{ mode: CloudSharesSyncMode; error?: string | null }> {
  try {
    const res = await transport.deleteShare(shareId);
    if (res.ok) {
      return { mode: 'cloud', error: null };
    }
    if (res.unsupported) {
      return { mode: 'fallback', error: res.error ?? null };
    }
    return {
      mode: 'error',
      error: res.error ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      mode: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Fetches pending incoming share invitations addressed to the signed-in user
 * (`GET /v1/shares?direction=incoming`, filtered to `status === 'pending'`).
 * Canonical source of truth for Security Center incoming share requests.
 */
export async function fetchIncomingPendingShares(): Promise<CloudShareRecord[]> {
  const { api } = await import('../../lib/api');
  try {
    const body = await api.gateway<{ shares?: unknown[]; items?: unknown[] }>(
      '/v1/shares?direction=incoming',
      { method: 'GET', silent: true }
    );
    const rawList = Array.isArray(body?.shares)
      ? body.shares
      : Array.isArray(body?.items)
        ? body.items
        : [];
    const out: CloudShareRecord[] = [];
    for (const raw of rawList) {
      const norm = normalizeShareRecord(raw);
      if (norm && norm.status === 'pending') {
        out.push({ ...norm, direction: 'incoming' });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * The recipient's answer to a share (owner 12-12): accept turns a pending share into access, decline refuses it.
 * Only the recipient may answer (gateway POST /v1/shares/{id}/accept | /decline).
 */
export async function answerCloudShare(
  shareId: string,
  answer: 'accept' | 'decline'
): Promise<{ ok: boolean; share: CloudShareRecord | null; error?: string | null }> {
  const { api, ApiRequestError } = await import('../../lib/api');
  try {
    const body = await api.gateway<unknown>(`/v1/shares/${encodeURIComponent(shareId)}/${answer}`, { method: 'POST' });
    const raw = body && typeof body === 'object' && 'share' in (body as object) ? (body as { share: unknown }).share : body;
    return { ok: true, share: normalizeShareRecord(raw), error: null };
  } catch (err) {
    return { ok: false, share: null, error: err instanceof ApiRequestError ? err.detail : err instanceof Error ? err.message : String(err) };
  }
}
