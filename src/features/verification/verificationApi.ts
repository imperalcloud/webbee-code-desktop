import { gatewayFetch } from '../../lib/bridge';
/**
 * Verification Center API client.
 *
 * Talks directly to the Imperal Auth Gateway (`https://auth.imperal.io`) using
 * the user's authenticated gateway session — works identically across Desktop (macOS/Linux/Windows),
 * iOS, and Android inside the unified Tauri v2 runtime.
 *
 * Every endpoint below is verified against live `imperal-auth-gateway`:
 *   - GET  /v1/confirmations/active
 *   - GET  /v1/confirmations/{id}
 *   - POST /v1/confirmations/{id}/confirm
 *   - POST /v1/confirmations/{id}/reject  (preferred sibling of /accept; also /cancel exists)
 *   - POST /v1/auth/cli/device/approve    body: { user_code }
 *   - POST /v1/auth/cli/device/deny       body: { user_code } (RFC 8628 §3.5; graceful 404 fallback pre-deploy)
 *   - GET  /v1/auth/sessions
 *   - POST /v1/auth/sessions/{id}/revoke
 *   - POST /v1/auth/sessions/revoke-others
 *   - GET  /v1/agents                     (full graph: nodes + rooms; falls back to /v1/agents/rooms)
 *   - GET  /v1/agents/live-sessions       (merged active Temporal + open tab sessions; graceful 404 fallback pre-deploy)
 */

import type { ActiveSession, SessionDeviceKey, SignInRequest, CanonicalAgentState, ConfirmationDecideResponse, ConfirmationGate, DecisionRequestOptions, DeviceApproveResponse, DeviceDenyResponse, GateDecision, OrchestraAgentSession, OrchestraRoomSummary, SessionRevokeResponse, VerificationSnapshot } from '@imperal/ui-kit/work';
import {
  resolveAgentCategory,
  type LiveAgentAccess,
  type LiveAgentActions,
  type LiveAgentActivityState,
  type LiveAgentCategory,
  type LiveAgentDevice,
  type LiveAgentLocality,
  type LiveAgentProjectInfo,
  type LiveAgentTandem,
  type LiveAgentTandemPeer,
  type RichLiveAgent,
} from '../../lib/liveAgents';
// these are the kit's (one implementation on every surface)
import { normalizeDeviceUserCode } from '@imperal/ui-kit/work';
export { DEFAULT_PANEL_URL, normalizeDeviceUserCode, normalizeDeviceCode, formatDeviceCodeInput } from '@imperal/ui-kit/work';

import { DEFAULT_GATEWAY_URL } from '../../lib/imperalConfig';
import { applyPendingAgentOverlays } from '../../lib/localFirstSync';

export const DEFAULT_VERIFICATION_GATEWAY_URL = DEFAULT_GATEWAY_URL;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export class VerificationApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly detail: string;
  readonly isPanelOnlyMoneyGate: boolean;
  readonly isAlreadyResolved: boolean;

  get isPanelReleaseOnly(): boolean {
    return this.isPanelOnlyMoneyGate;
  }

  constructor(status: number, detail: string, code?: string) {
    super(detail || `HTTP ${status}`);
    this.name = 'VerificationApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    const lowered = `${detail} ${code ?? ''}`.toLowerCase();
    this.isPanelOnlyMoneyGate =
      status === 403 &&
      (lowered.includes('panel') ||
        lowered.includes('money') ||
        lowered.includes('requires_panel_release'));
    this.isAlreadyResolved =
      status === 409 ||
      lowered.includes('already') ||
      lowered.includes('resolved') ||
      lowered.includes('expired');
  }
}

export function isValidDeviceUserCode(code: string): boolean {
  const normalized = normalizeDeviceUserCode(code);
  const compact = normalized.replace(/-/g, '');
  return compact.length >= 4 && compact.length <= 16 && /^[A-Z0-9-]+$/.test(normalized);
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function normalizeAgentState(raw: unknown): CanonicalAgentState {
  const val = String(raw ?? '').toLowerCase().trim();
  if (val === 'work' || val === 'working' || val === 'running' || val === 'executing' || val === 'thinking') {
    return 'work';
  }
  if (val === 'wait' || val === 'waiting' || val === 'blocked' || val === 'needs_user') {
    return 'wait';
  }
  if (val === 'fail' || val === 'failed' || val === 'error' || val === 'crashed') {
    return 'fail';
  }
  return 'idle';
}

export interface SharedConfirmationAccess {
  kind: string;
  right: string;
  via: string;
  share_id: string | null;
  capabilities: string[];
  acting_as?: string;
}

export interface SharedConfirmationGate extends ConfirmationGate {
  /** Owner imperal_id for shared pending confirmations (Variant B, OpenAPI sha256=e0d40510dd16). */
  owner_id?: string;
  /** Human-readable owner label when present on shared confirmations. */
  owner_label?: string;
  /** Delegated access metadata (`kind: "shared_in"`, `right: "decide" | "read"`, `via`, `share_id`, `capabilities`). */
  access?: SharedConfirmationAccess;
}

export interface ActiveConfirmationsOptions {
  /** Filter pending shared confirmations from a specific owner (`owner_id` query param). */
  ownerId?: string;
  /** Include pending shared confirmations from all owners where caller has approve/decide right (`include_shared=true`). */
  includeShared?: boolean;
}

export interface DecisionRequestOptionsEx extends DecisionRequestOptions {
  /** Owner imperal_id for shared confirmations — sent in `POST /v1/confirmations/{id}/decide` body (fail-closed 403 `owner_mismatch` on mismatch). */
  ownerId?: string;
}

export interface ConfirmationDecideResponseEx extends ConfirmationDecideResponse {
  /** Owner imperal_id returned when a shared participant decides a confirmation. */
  owner_id?: string;
  /** Actor imperal_id (`decided_by`) returned when a shared participant decides a confirmation. */
  decided_by?: string;
}

function normalizeSharedConfirmationAccess(raw: unknown): SharedConfirmationAccess | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const kind = asString(obj.kind);
  const right = asString(obj.right);
  const via = asString(obj.via);
  const acting_as = asString(obj.acting_as);
  const capabilities = Array.isArray(obj.capabilities)
    ? obj.capabilities
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim())
    : [];
  if (!kind && !right && !via && !acting_as && capabilities.length === 0) return undefined;
  const shareIdRaw = obj.share_id;
  const share_id =
    typeof shareIdRaw === 'string' && shareIdRaw.trim().length > 0 ? shareIdRaw.trim() : null;
  return {
    kind: kind ?? 'shared_in',
    right: right ?? 'read',
    via: via ?? 'direct',
    share_id,
    capabilities,
    ...(acting_as ? { acting_as } : {}),
  };
}

export function normalizeConfirmationGate(raw: unknown): SharedConfirmationGate | null {
  const obj = asRecord(raw);
  const confirmationId =
    asString(obj.confirmation_id) ?? asString(obj.id);
  if (!confirmationId) return null;

  const requiresPanelRelease = Boolean(obj.requires_panel_release);
  const kind = asString(obj.kind);
  const level = asNumber(obj.level);
  const codeGate = Boolean(obj.code_gate) || kind === 'code_gate';
  const requiresDeviceAssertion =
    Boolean(obj.requires_device_assertion) ||
    codeGate ||
    (typeof level === 'number' && level >= 2) ||
    kind === 'money' ||
    requiresPanelRelease;
  const paramsRaw = obj.params;
  const params =
    paramsRaw && typeof paramsRaw === 'object' && !Array.isArray(paramsRaw)
      ? (paramsRaw as Record<string, unknown>)
      : undefined;
  const ownerId = asString(obj.owner_id);
  const ownerLabel = asString(obj.owner_label);
  const access = normalizeSharedConfirmationAccess(obj.access);

  return {
    confirmation_id: confirmationId,
    action_id: asString(obj.action_id),
    action: asString(obj.action) ?? 'action',
    kind,
    level,
    code_gate: codeGate || undefined,
    app_id: asString(obj.app_id),
    params,
    user_id: asString(obj.user_id) ?? ownerId ?? '',
    status: asString(obj.status) ?? 'pending',
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : undefined,
    ttl: asNumber(obj.ttl),
    requires_panel_release: requiresPanelRelease,
    requires_device_assertion: requiresDeviceAssertion || undefined,
    // Derived on host per Part 1 contract: requires_panel_release === true => human_only
    human_only: requiresPanelRelease || Boolean(obj.human_only),
    released_via: asString(obj.released_via),
    released_at:
      typeof obj.released_at === 'number' || typeof obj.released_at === 'string'
        ? obj.released_at
        : undefined,
    summary: asString(obj.summary) ?? asString(obj.description),
    ...(ownerId ? { owner_id: ownerId } : {}),
    ...(ownerLabel ? { owner_label: ownerLabel } : {}),
    ...(access ? { access } : {}),
  };
}

/** the kit's ActiveSession carries device_key since 0.10.0 (owner 12-17: a second Mac must show up in Security) */
export type SessionWithDeviceKey = ActiveSession;

/** a pending device key lives this long on the gateway (PENDING_S in device_keys.py; not returned) */
const PENDING_DEVICE_KEY_S = 600;

/** seconds left of a pending key that asked at createdAt (epoch s/ms or ISO); undefined when unknown */
export function pendingDeviceKeyExpiresIn(createdAt: number | string | undefined, nowMs = Date.now()): number | undefined {
  if (createdAt === undefined) return undefined;
  const ms = typeof createdAt === 'number' ? (createdAt < 1e12 ? createdAt * 1000 : createdAt) : Date.parse(createdAt);
  if (!Number.isFinite(ms)) return undefined;
  return Math.max(0, Math.round(PENDING_DEVICE_KEY_S - (nowMs - ms) / 1000));
}

/** GET /v1/auth/sessions/device-key/pending/{id}: when the waiting key asked (it expires 600 s after). */
export interface PendingDeviceKeyView {
  pending_id: string;
  device_name?: string;
  key_kind?: string;
  created_at?: number | string;
  /** the waiting key itself (SPKI, base64): what an approving device signs (gateway 3675742) */
  public_key?: string;
  expires_in?: number;
}

/** A new computer's sign-in addressed to this account (gateway contract v1.1, the kit's type). Never the code. */
export type { SignInRequest } from '@imperal/ui-kit/work';

export function normalizeSignInRequest(raw: unknown): SignInRequest | null {
  const obj = asRecord(raw);
  const id = asString(obj.request_id);
  if (!id) return null;
  return {
    request_id: id,
    client_kind: asString(obj.client_kind),
    device_name: asString(obj.device_name),
    os_name: asString(obj.os_name),
    os_version: asString(obj.os_version),
    app_version: asString(obj.app_version),
    ip: asString(obj.ip),
    created_at: asString(obj.created_at),
    expires_in: asNumber(obj.expires_in),
  };
}

function normalizeDeviceKey(raw: unknown): SessionDeviceKey | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    has_key: typeof obj.has_key === 'boolean' ? obj.has_key : undefined,
    key_kind: asString(obj.key_kind),
    device_name: asString(obj.device_name),
    pending_id: asString(obj.pending_id) ?? null,
  };
}

export function normalizeActiveSession(raw: unknown): SessionWithDeviceKey | null {
  const obj = asRecord(raw);
  const sessionId = asString(obj.session_id) ?? asString(obj.id);
  if (!sessionId) return null;

  const scopes = Array.isArray(obj.scopes)
    ? obj.scopes.filter((s): s is string => typeof s === 'string')
    : undefined;

  return {
    session_id: sessionId,
    device_name:
      asString(obj.device_name) ??
      asString(obj.name) ??
      asString(obj.label) ??
      asString(obj.client_name),
    surface: asString(obj.surface) ?? asString(obj.client_type),
    platform: asString(obj.platform) ?? asString(obj.os),
    ip_address: asString(obj.ip_address) ?? asString(obj.ip),
    user_agent: asString(obj.user_agent),
    created_at:
      typeof obj.created_at === 'number' || typeof obj.created_at === 'string'
        ? obj.created_at
        : undefined,
    last_seen_at:
      typeof obj.last_seen_at === 'number' || typeof obj.last_seen_at === 'string'
        ? obj.last_seen_at
        : typeof obj.updated_at === 'number' || typeof obj.updated_at === 'string'
          ? obj.updated_at
          : undefined,
    expires_at:
      typeof obj.expires_at === 'number' || typeof obj.expires_at === 'string'
        ? obj.expires_at
        : undefined,
    is_current: Boolean(obj.is_current ?? obj.current),
    scopes,
    device_key: normalizeDeviceKey(obj.device_key),
  };
}

export function normalizeAgentsRoomPayload(payload: unknown): {
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
} {
  const root = asRecord(payload);
  const rawNodes = Array.isArray(root.nodes)
    ? root.nodes
    : Array.isArray(root.agents)
      ? root.agents
      : Array.isArray(root.sessions)
        ? root.sessions
        : [];

  const agents: OrchestraAgentSession[] = [];
  for (const item of rawNodes) {
    const obj = asRecord(item);
    const id = asString(obj.id) ?? asString(obj.session_id);
    if (!id) continue;
    agents.push({
      id,
      name: asString(obj.name),
      title: asString(obj.title) ?? asString(obj.label),
      surface: asString(obj.surface),
      state: normalizeAgentState(obj.state ?? obj.status),
      task: asString(obj.task) ?? asString(obj.summary),
      project: asString(obj.project),
      done: asNumber(obj.done),
      all: asNumber(obj.all),
      need: asString(obj.need),
      needs: asNumber(obj.needs),
      error: asString(obj.error),
      moved_at: asNumber(obj.moved_at) ?? asNumber(obj.updated_at),
      updatedAt: asNumber(obj.moved_at) ?? asNumber(obj.updated_at),
      roomName: asString(obj.room_name) ?? asString(obj.roomName),
      progress:
        asNumber(obj.progress) ??
        (asNumber(obj.done) !== undefined && asNumber(obj.all) && (asNumber(obj.all) as number) > 0
          ? Math.round(((asNumber(obj.done) as number) / (asNumber(obj.all) as number)) * 100)
          : undefined),
      online: typeof obj.online === 'boolean' ? obj.online : undefined,
      mode: asString(obj.mode),
    });
  }

  const rawRooms = Array.isArray(root.rooms)
    ? root.rooms
    : Array.isArray(root.boards)
      ? root.boards
      : [];
  const rooms: OrchestraRoomSummary[] = [];
  for (const r of rawRooms) {
    const obj = asRecord(r);
    const id = asString(obj.id) ?? asString(obj.room_id);
    if (!id) continue;
    const membersRaw = Array.isArray(obj.members)
      ? obj.members
      : Array.isArray(obj.sessions)
        ? obj.sessions
        : [];
    const roomName = asString(obj.name) ?? id;
    rooms.push({
      id,
      name: roomName,
      goal: asString(obj.goal),
      master_session_id: asString(obj.master_session_id) ?? asString(obj.master),
      member_count: asNumber(obj.member_count) ?? membersRaw.length,
    });

    const seenIds = new Set(agents.map((a) => a.id));
    for (const member of membersRaw) {
      if (!member || typeof member !== "object") continue;
      const m = asRecord(member);
      const mid = asString(m.id) ?? asString(m.session_id);
      if (!mid || seenIds.has(mid)) continue;
      seenIds.add(mid);
      const done = asNumber(m.done);
      const all = asNumber(m.all);
      agents.push({
        id: mid,
        name: asString(m.name),
        title: asString(m.title) ?? asString(m.label),
        surface: asString(m.surface),
        state: normalizeAgentState(m.state ?? m.status),
        task: asString(m.task) ?? asString(m.summary),
        project: asString(m.project),
        done,
        all,
        need: asString(m.need),
        needs: asNumber(m.needs),
        error: asString(m.error),
        moved_at: asNumber(m.moved_at) ?? asNumber(m.updated_at),
        updatedAt: asNumber(m.moved_at) ?? asNumber(m.updated_at),
        roomName: asString(m.room_name) ?? asString(m.roomName) ?? roomName,
        progress:
          asNumber(m.progress) ??
          (done !== undefined && all && all > 0 ? Math.round((done / all) * 100) : undefined),
        online: typeof m.online === "boolean" ? m.online : undefined,
        mode: asString(m.mode) ?? asString(m.role),
      });
    }
  }

  return { agents, rooms };
}

function parseLiveAgentDevice(obj: Record<string, unknown>): LiveAgentDevice | undefined {
  const raw = obj.device && typeof obj.device === 'object' && !Array.isArray(obj.device) ? asRecord(obj.device) : {};
  const id = asString(raw.id) ?? asString(obj.device_id);
  const name = asString(raw.name) ?? asString(obj.device_name);
  const kind = asString(raw.kind) ?? asString(obj.device_kind);
  const host = asString(raw.host) ?? asString(raw.hostname) ?? asString(obj.host) ?? asString(obj.hostname);
  const cwd = asString(raw.cwd) ?? asString(obj.cwd);
  const repo_key = asString(raw.repo_key) ?? asString(obj.repo_key);
  const client = asString(raw.client) ?? asString(obj.client);
  const machine_id = asString(raw.machine_id) ?? asString(obj.machine_id);
  if (!id && !name && !kind && !host && !cwd && !repo_key && !client && !machine_id) {
    return undefined;
  }
  return {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(kind ? { kind } : {}),
    ...(host ? { host } : {}),
    ...(cwd ? { cwd } : {}),
    ...(repo_key ? { repo_key } : {}),
    ...(client ? { client } : {}),
    ...(machine_id ? { machine_id } : {}),
  };
}

function parseLiveAgentProject(
  obj: Record<string, unknown>,
  device?: LiveAgentDevice
): { project?: string; projectInfo?: LiveAgentProjectInfo } {
  const rawProj =
    obj.project && typeof obj.project === 'object' && !Array.isArray(obj.project)
      ? asRecord(obj.project)
      : null;
  const projectInfo: LiveAgentProjectInfo | undefined = rawProj
    ? {
        ...(asString(rawProj.name) ? { name: asString(rawProj.name) } : {}),
        ...(asString(rawProj.repo_key) ? { repo_key: asString(rawProj.repo_key) } : {}),
        ...(asString(rawProj.cwd) ? { cwd: asString(rawProj.cwd) } : {}),
      }
    : undefined;
  const hasInfo = Boolean(projectInfo && (projectInfo.name || projectInfo.repo_key || projectInfo.cwd));
  const project =
    (rawProj ? asString(rawProj.name) ?? asString(rawProj.repo_key) : asString(obj.project)) ??
    asString(obj.workspace) ??
    asString(obj.repo) ??
    device?.repo_key;
  return { project, projectInfo: hasInfo ? projectInfo : undefined };
}

function parseLiveAgentTandem(obj: Record<string, unknown>): LiveAgentTandem | undefined {
  const raw = obj.tandem && typeof obj.tandem === 'object' && !Array.isArray(obj.tandem) ? asRecord(obj.tandem) : null;
  if (!raw) return undefined;
  const room_id = asString(raw.room_id) ?? asString(raw.id);
  const room_name = asString(raw.room_name) ?? asString(raw.name);
  const goal = asString(raw.goal);
  const role = asString(raw.role);
  const rawPeers = Array.isArray(raw.peers) ? raw.peers : [];
  const peers: LiveAgentTandemPeer[] = [];
  for (const p of rawPeers) {
    if (!p || typeof p !== 'object') continue;
    const rec = asRecord(p);
    const sid = asString(rec.session_id) ?? asString(rec.id);
    if (!sid) continue;
    const peerCategory = parseLiveAgentCategory(rec.category);
    peers.push({
      session_id: sid,
      label: asString(rec.label) ?? asString(rec.name) ?? sid,
      ...(asString(rec.role) ? { role: asString(rec.role) } : {}),
      ...(asString(rec.status) ?? asString(rec.state) ? { status: asString(rec.status) ?? asString(rec.state) } : {}),
      ...(peerCategory ? { category: peerCategory } : {}),
    });
  }
  if (!room_id && !room_name && !goal && !role && peers.length === 0) return undefined;
  return {
    ...(room_id ? { room_id } : {}),
    ...(room_name ? { room_name } : {}),
    ...(goal ? { goal } : {}),
    ...(role ? { role } : {}),
    ...(peers.length > 0 ? { peers } : {}),
  };
}

function parseLiveAgentActions(obj: Record<string, unknown>): LiveAgentActions | undefined {
  const raw = obj.actions && typeof obj.actions === 'object' && !Array.isArray(obj.actions) ? asRecord(obj.actions) : null;
  const can_poke =
    typeof raw?.can_poke === 'boolean'
      ? raw.can_poke
      : typeof obj.can_poke === 'boolean'
        ? obj.can_poke
        : undefined;
  const chat_path = asString(raw?.chat_path);
  if (!raw && can_poke === undefined && !chat_path) return undefined;
  const out: LiveAgentActions = {
    ...(typeof raw?.can_reply === 'boolean' ? { can_reply: raw.can_reply } : {}),
    ...(typeof raw?.can_open_chat === 'boolean' ? { can_open_chat: raw.can_open_chat } : {}),
    ...(can_poke !== undefined ? { can_poke } : {}),
    ...(typeof raw?.can_stop === 'boolean' ? { can_stop: raw.can_stop } : {}),
    ...(chat_path ? { chat_path } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseLiveAgentAccess(obj: Record<string, unknown>): LiveAgentAccess | undefined {
  const raw = obj.access && typeof obj.access === 'object' && !Array.isArray(obj.access) ? asRecord(obj.access) : null;
  if (!raw) return undefined;
  const strList = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((s) => s.trim()) : undefined;
  const scopes = strList(raw.scopes);
  const restrictions = strList(raw.restrictions);
  const capabilities = strList(raw.capabilities) as LiveAgentAccess['capabilities'];
  const limits =
    raw.limits && typeof raw.limits === 'object' && !Array.isArray(raw.limits)
      ? (raw.limits as Record<string, unknown>)
      : undefined;
  const shareId = raw.share_id === null ? null : asString(raw.share_id);
  const out: LiveAgentAccess = {
    ...(asString(raw.kind) ? { kind: asString(raw.kind) } : {}),
    ...(asString(raw.owner_id) ? { owner_id: asString(raw.owner_id) } : {}),
    ...(asString(raw.owner_label) ? { owner_label: asString(raw.owner_label) } : {}),
    ...(asString(raw.right) ? { right: asString(raw.right) } : {}),
    ...(asString(raw.role) ? { role: asString(raw.role) } : {}),
    ...(shareId !== undefined ? { share_id: shareId } : {}),
    ...(asString(raw.via) ? { via: asString(raw.via) } : {}),
    ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
    ...(scopes && scopes.length > 0 ? { scopes } : {}),
    ...(restrictions && restrictions.length > 0 ? { restrictions } : {}),
    ...(limits && Object.keys(limits).length > 0 ? { limits } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseLiveAgentCategory(raw: unknown): LiveAgentCategory | undefined {
  const s = asString(raw)?.toLowerCase();
  if (s === 'mcp' || s === 'terminal' || s === 'desktop' || s === 'cloud' || s === 'shared') {
    return s;
  }
  return undefined;
}

function parseLiveAgentLocality(raw: unknown): LiveAgentLocality | undefined {
  const s = asString(raw)?.toLowerCase();
  if (s === 'local' || s === 'remote' || s === 'cloud') {
    return s;
  }
  return undefined;
}

function parseLiveAgentActivityState(raw: unknown): LiveAgentActivityState | undefined {
  const s = asString(raw)?.toLowerCase();
  if (s === 'working' || s === 'waiting' || s === 'idle') {
    return s;
  }
  if (s === 'waiting_user') {
    return 'waiting';
  }
  return undefined;
}

function pickNumFromSources(sources: Array<Record<string, unknown> | null>, ...keys: string[]): number | undefined {
  for (const src of sources) {
    if (!src) continue;
    for (const k of keys) {
      const n = asNumber(src[k]);
      if (n !== undefined) return n;
    }
  }
  return undefined;
}

export function parseLiveAgentUsage(obj: Record<string, unknown>): RichLiveAgent['usage'] | undefined {
  const usageObj =
    obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)
      ? (obj.usage as Record<string, unknown>)
      : null;
  const sessionUsageObj =
    obj.session_usage && typeof obj.session_usage === 'object' && !Array.isArray(obj.session_usage)
      ? (obj.session_usage as Record<string, unknown>)
      : null;
  const metricsObj =
    obj.metrics && typeof obj.metrics === 'object' && !Array.isArray(obj.metrics)
      ? (obj.metrics as Record<string, unknown>)
      : null;
  const totalsObj =
    obj.totals && typeof obj.totals === 'object' && !Array.isArray(obj.totals)
      ? (obj.totals as Record<string, unknown>)
      : null;
  const splitObj =
    usageObj?.session_split && typeof usageObj.session_split === 'object' && !Array.isArray(usageObj.session_split)
      ? (usageObj.session_split as Record<string, unknown>)
      : usageObj?.split && typeof usageObj.split === 'object' && !Array.isArray(usageObj.split)
        ? (usageObj.split as Record<string, unknown>)
        : null;
  const sources = [usageObj, sessionUsageObj, metricsObj, totalsObj, splitObj, obj];

  const usageCredits = pickNumFromSources(
    sources,
    'credits',
    'session_credits',
    'credits_used',
    'tokens_charged',
    'total_credits',
    'billed_credits'
  );
  const usageTokens = pickNumFromSources(
    sources,
    'tokens',
    'session_tokens',
    'total_tokens',
    'llm_tokens',
    'tokens_used'
  );
  const usageTokensIn = pickNumFromSources(
    sources,
    'tokens_in',
    'input_tokens',
    'fresh_in',
    'prompt_tokens'
  );
  const usageCacheWrite = pickNumFromSources(
    sources,
    'cache_write',
    'cache_creation_input_tokens',
    'cache_write_tokens'
  );
  const usageCache = pickNumFromSources(
    sources,
    'cache',
    'cache_read',
    'cached_tokens',
    'cache_read_input_tokens',
    'cache_tokens'
  );
  const usageTokensOut = pickNumFromSources(
    sources,
    'tokens_out',
    'output_tokens',
    'out',
    'completion_tokens'
  );
  const usageSteps =
    pickNumFromSources(sources, 'steps', 'step_count') ??
    (typeof obj.step === 'number' ? obj.step : undefined);
  const usageToolCalls = pickNumFromSources(sources, 'tool_calls', 'tools_count');
  const usageTurns = pickNumFromSources(sources, 'turns', 'turn_count', 'turn_seq');
  const usageWorkedMs = pickNumFromSources(sources, 'worked_ms', 'duration_ms', 'elapsed_ms');
  const rawStartedAt =
    usageObj?.started_at ??
    sessionUsageObj?.started_at ??
    obj.started_at ??
    obj.started;
  const usageStartedAt =
    typeof rawStartedAt === 'number' && Number.isFinite(rawStartedAt) && rawStartedAt > 0
      ? rawStartedAt
      : typeof rawStartedAt === 'string' && rawStartedAt.trim()
        ? rawStartedAt.trim()
        : undefined;
  const usageCostUsd = pickNumFromSources(sources, 'cost_usd');
  const byollm =
    typeof usageObj?.byollm === 'boolean'
      ? usageObj.byollm
      : typeof obj.byollm === 'boolean'
        ? obj.byollm
        : undefined;
  const source = asString(usageObj?.source) ?? asString(sessionUsageObj?.source);

  const hasUsage =
    usageCredits !== undefined ||
    usageTokens !== undefined ||
    usageTokensIn !== undefined ||
    usageCache !== undefined ||
    usageCacheWrite !== undefined ||
    usageTokensOut !== undefined ||
    usageSteps !== undefined ||
    usageToolCalls !== undefined ||
    usageTurns !== undefined ||
    usageWorkedMs !== undefined ||
    usageStartedAt !== undefined ||
    usageCostUsd !== undefined ||
    byollm !== undefined ||
    source !== undefined;
  if (!hasUsage) return undefined;

  return {
    ...(usageCredits !== undefined ? { credits: usageCredits } : {}),
    ...(usageTokens !== undefined ? { tokens: usageTokens } : {}),
    ...(usageTokensIn !== undefined ? { tokens_in: usageTokensIn } : {}),
    ...(usageCache !== undefined ? { cache: usageCache } : {}),
    ...(usageCacheWrite !== undefined ? { cache_write: usageCacheWrite } : {}),
    ...(usageTokensOut !== undefined ? { tokens_out: usageTokensOut } : {}),
    ...(usageSteps !== undefined ? { steps: usageSteps } : {}),
    ...(usageToolCalls !== undefined ? { tool_calls: usageToolCalls } : {}),
    ...(usageTurns !== undefined ? { turns: usageTurns } : {}),
    ...(usageWorkedMs !== undefined ? { worked_ms: usageWorkedMs } : {}),
    ...(usageStartedAt !== undefined ? { started_at: usageStartedAt } : {}),
    ...(usageCostUsd !== undefined ? { cost_usd: usageCostUsd } : {}),
    ...(byollm !== undefined ? { byollm } : {}),
    ...(source !== undefined ? { source } : {}),
  };
}

export function mergeLiveAgentUsage(
  base?: RichLiveAgent['usage'],
  incoming?: RichLiveAgent['usage']
): RichLiveAgent['usage'] | undefined {
  if (!base && !incoming) return undefined;
  if (!base) return incoming;
  if (!incoming) return base;
  const maxOpt = (a?: number, b?: number): number | undefined => {
    if (typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b)) {
      return Math.max(a, b);
    }
    if (typeof b === 'number' && Number.isFinite(b)) return b;
    if (typeof a === 'number' && Number.isFinite(a)) return a;
    return undefined;
  };
  const credits = maxOpt(base.credits, incoming.credits);
  const tokens = maxOpt(base.tokens, incoming.tokens);
  const tokens_in = maxOpt(base.tokens_in, incoming.tokens_in);
  const cache = maxOpt(base.cache, incoming.cache);
  const cache_write = maxOpt(base.cache_write, incoming.cache_write);
  const tokens_out = maxOpt(base.tokens_out, incoming.tokens_out);
  const steps = maxOpt(base.steps, incoming.steps);
  const tool_calls = maxOpt(base.tool_calls, incoming.tool_calls);
  const turns = maxOpt(base.turns, incoming.turns);
  const worked_ms = maxOpt(base.worked_ms, incoming.worked_ms);
  const started_at = incoming.started_at ?? base.started_at;
  const cost_usd = maxOpt(base.cost_usd, incoming.cost_usd);
  const byollm = incoming.byollm ?? base.byollm;
  const source = incoming.source ?? base.source;
  return {
    ...(credits !== undefined ? { credits } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(tokens_in !== undefined ? { tokens_in } : {}),
    ...(cache !== undefined ? { cache } : {}),
    ...(cache_write !== undefined ? { cache_write } : {}),
    ...(tokens_out !== undefined ? { tokens_out } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(tool_calls !== undefined ? { tool_calls } : {}),
    ...(turns !== undefined ? { turns } : {}),
    ...(worked_ms !== undefined ? { worked_ms } : {}),
    ...(started_at !== undefined ? { started_at } : {}),
    ...(cost_usd !== undefined ? { cost_usd } : {}),
    ...(byollm !== undefined ? { byollm } : {}),
    ...(source !== undefined ? { source } : {}),
  };
}

/**
 * Detects plan / todo checklist lines (e.g. `1. ...`, `[ ] ...`, `[x] ...`, `Step 2/5: ...`,
 * `Plan: ...`, `#97 ...`) so Home/Hub cards stream real live agent thoughts instead of plan items.
 */
export function isPlanOrChecklistLine(text: string | null | undefined): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return false;
  return (
    /^(?:[-*•]\s*)?\[[ xX✓✔~]\]\s+/.test(trimmed) ||
    /^(?:step|шаг|этап|пункт)\s*\d+(?:\s*[/изof]+\s*\d+)?\s*[:.\-–]/i.test(trimmed) ||
    /^(?:plan|todo|checklist|план|задача|список задач)\s*[:\-–]/i.test(trimmed) ||
    /^(?:#\d+\s*[:.\-–]|\d+[.)]\s+(?:verify|check|fix|add|update|implement|refactor|run|test|проверить|исправить|добавить|обновить|сделать|запустить))/i.test(
      trimmed
    )
  );
}

/**
 * Canonical SSoT extractor for an agent's live thought stream across Home, Hub, and Steering Bar.
 * Strictly prioritizes real live thoughts (`live_activity.current_thought` / `thought` / `thinking` /
 * `reasoning`) and rejects checklist/plan items so cards never show plan bullets instead of thoughts.
 */
export function extractLiveAgentThought(
  agent: Pick<RichLiveAgent, 'live_activity' | 'current_activity' | 'step' | 'summary'> | null | undefined
): string | undefined {
  if (!agent) return undefined;
  const la = agent.live_activity as Record<string, unknown> | undefined;
  const explicitCandidates = [
    asString(la?.current_thought),
    asString(la?.thought),
    asString(la?.thinking),
    asString(la?.reasoning),
    asString(la?.reasoning_summary),
  ];
  for (const cand of explicitCandidates) {
    if (cand && !isPlanOrChecklistLine(cand)) {
      return cand;
    }
  }
  const activity = asString(agent.current_activity);
  if (activity && !isPlanOrChecklistLine(activity)) {
    return activity;
  }
  return undefined;
}

export function parseLiveAgentActivity(obj: Record<string, unknown>): RichLiveAgent['live_activity'] | undefined {
  const nested =
    obj.live_activity && typeof obj.live_activity === 'object' && !Array.isArray(obj.live_activity)
      ? (obj.live_activity as Record<string, unknown>)
      : null;
  const raw: Record<string, unknown> = nested ? { ...obj, ...nested } : obj;

  const pqRaw =
    raw.pending_question && typeof raw.pending_question === 'object' && !Array.isArray(raw.pending_question)
      ? (raw.pending_question as Record<string, unknown>)
      : null;
  const pqOptions = Array.isArray(pqRaw?.options)
    ? pqRaw.options
        .map((entry) => {
          if (typeof entry === 'string') return entry.trim();
          if (entry && typeof entry === 'object') {
            const o = entry as Record<string, unknown>;
            return String(o.label || o.title || o.value || '').trim();
          }
          return '';
        })
        .filter(Boolean)
    : [];
  const pending_question = pqRaw
    ? {
        ...(asString(pqRaw.req_id) || asString(pqRaw.confirmation_id)
          ? { req_id: asString(pqRaw.req_id) ?? asString(pqRaw.confirmation_id) }
          : {}),
        ...(asString(pqRaw.kind) ? { kind: asString(pqRaw.kind) } : {}),
        ...(asString(pqRaw.question) ?? asString(pqRaw.text) ?? asString(pqRaw.prompt)
          ? { question: asString(pqRaw.question) ?? asString(pqRaw.text) ?? asString(pqRaw.prompt) }
          : {}),
        ...(asString(pqRaw.summary) ? { summary: asString(pqRaw.summary) } : {}),
        ...(pqOptions.length > 0 ? { options: pqOptions } : {}),
      }
    : raw.pending_question === null
      ? null
      : undefined;

  const rawThought =
    asString(raw.current_thought) ??
    asString(raw.thought) ??
    asString(raw.thinking) ??
    asString(raw.reasoning) ??
    asString(raw.reasoning_summary) ??
    asString(raw.last_thought);
  const current_thought = rawThought && !isPlanOrChecklistLine(rawThought) ? rawThought : undefined;
  const current_tool =
    asString(raw.current_tool) ??
    (nested ? asString(raw.tool) ?? asString(raw.tool_name) : undefined);
  const current_tool_summary =
    asString(raw.current_tool_summary) ?? (nested ? asString(raw.tool_summary) : undefined);
  const last_git = asString(raw.last_git);
  const last_reply = asString(raw.last_reply);
  const updated_at =
    nested && (typeof nested.updated_at === 'string' || typeof nested.updated_at === 'number')
      ? nested.updated_at
      : !nested &&
          (current_thought || current_tool || pending_question !== undefined) &&
          (typeof obj.updated_at === 'string' || typeof obj.updated_at === 'number')
        ? obj.updated_at
        : undefined;

  const out: NonNullable<RichLiveAgent['live_activity']> = {
    ...(current_thought ? { current_thought } : {}),
    ...(current_tool ? { current_tool } : {}),
    ...(current_tool_summary ? { current_tool_summary } : {}),
    ...(last_git ? { last_git } : {}),
    ...(pending_question !== undefined ? { pending_question } : {}),
    ...(last_reply ? { last_reply } : {}),
    ...(updated_at !== undefined ? { updated_at } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeLiveSessionsPayload(payload: unknown): RichLiveAgent[] {
  const root = asRecord(payload);
  // the list under any of the names the gateway uses (owner 12-13: AI agents were sent and not read)
  const named = ['sessions', 'items', 'rows', 'live_sessions', 'live', 'agents', 'data'].map((k) => root[k]);
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : ((named.find((v) => Array.isArray(v)) as unknown[] | undefined) ??
      (Object.values(root).find(
        (v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object' && ('session_id' in x || 'id' in x))
      ) as unknown[] | undefined) ??
      []);

  const out: RichLiveAgent[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const obj = asRecord(item);
    const id =
      asString(obj.id) ??
      asString(obj.session_id) ??
      asString(obj.conversation_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const done = asNumber(obj.done);
    const all = asNumber(obj.all);
    // epoch seconds, epoch ms or an ISO date (the gateway gives MCP sessions' moved_at as ISO, 12-13)
    const when = (v: unknown): number | undefined => {
      const n = asNumber(v);
      if (n !== undefined) return n > 1e12 ? Math.floor(n / 1000) : n;
      if (typeof v === 'string' && v.trim()) {
        const t = Date.parse(v);
        if (Number.isFinite(t)) return Math.floor(t / 1000);
      }
      return undefined;
    };
    const updatedAt = when(obj.moved_at) ?? when(obj.updated_at) ?? when(obj.last_activity_at);
    const device = parseLiveAgentDevice(obj);
    const { project, projectInfo } = parseLiveAgentProject(obj, device);
    const tandem = parseLiveAgentTandem(obj);
    const actions = parseLiveAgentActions(obj);
    const access = parseLiveAgentAccess(obj);
    const topLimits =
      obj.limits && typeof obj.limits === 'object' && !Array.isArray(obj.limits)
        ? (obj.limits as Record<string, unknown>)
        : access?.limits;
    const needs_user = typeof obj.needs_user === 'boolean' ? obj.needs_user : undefined;
    const busy = typeof obj.busy === 'boolean' ? obj.busy : undefined;
    const locality = parseLiveAgentLocality(obj.locality);
    const is_local_device =
      typeof obj.is_local_device === 'boolean' ? obj.is_local_device : undefined;
    const location_label = asString(obj.location_label);
    const activity_state = parseLiveAgentActivityState(obj.activity_state);
    const current_activity = asString(obj.current_activity);
    let state = normalizeAgentState(obj.state ?? obj.status);
    if (needs_user === true || activity_state === 'waiting' || activity_state === 'waiting_user') {
      state = 'wait';
    } else if (
      activity_state === 'working' ||
      (busy === true && activity_state !== 'idle' && state === 'idle')
    ) {
      state = 'work';
    } else if (activity_state === 'idle' && state === 'work') {
      state = 'idle';
    }
    const surface = asString(obj.surface) ?? (asString(obj.kind) === 'mcp' ? 'mcp' : undefined);
    const mode = asString(obj.mode) ?? asString(obj.role) ?? tandem?.role ?? asString(obj.kind);
    const explicitCategory = parseLiveAgentCategory(obj.category);
    const category =
      explicitCategory ??
      resolveAgentCategory({
        id,
        surface,
        kind: asString(obj.kind),
        mode,
        device,
        access,
      });
    const step = asString(obj.step) ?? (typeof obj.step === 'number' ? String(obj.step) : undefined);
    const summary = asString(obj.summary);
    const machine_id = asString(obj.machine_id) ?? device?.machine_id;
    const can_poke =
      actions?.can_poke ?? (typeof obj.can_poke === 'boolean' ? obj.can_poke : undefined);
    const rawProjObj =
      obj.project && typeof obj.project === 'object' && !Array.isArray(obj.project)
        ? asRecord(obj.project)
        : null;
    const project_id =
      asString(obj.project_id) ??
      asString(rawProjObj?.id) ??
      asString(rawProjObj?.project_id);
    const share_id = asString(obj.share_id) ?? (typeof access?.share_id === 'string' ? access.share_id : undefined);
    const shared =
      typeof obj.shared === 'boolean'
        ? obj.shared
        : typeof obj.is_shared === 'boolean'
          ? obj.is_shared
          : undefined;
    const shared_via =
      asString(obj.shared_via) ??
      asString(obj.via) ??
      (typeof access?.via === 'string' ? access.via : undefined);
    const resource_type =
      asString(obj.resource_type) ??
      (topLimits && typeof topLimits.resource_type === 'string' && topLimits.resource_type.trim()
        ? topLimits.resource_type.trim()
        : undefined);
    const owner_id = asString(obj.owner_id) ?? access?.owner_id;
    const owner_label =
      asString(obj.owner_label) ??
      access?.owner_label ??
      asString(obj.owner_email) ??
      asString(obj.granted_by_label);
    const pending_consent =
      obj.pending_consent && typeof obj.pending_consent === 'object' && !Array.isArray(obj.pending_consent)
        ? (obj.pending_consent as Record<string, unknown>)
        : undefined;
    const question =
      asString(obj.question) ??
      asString(pending_consent?.question) ??
      asString(pending_consent?.prompt);
    const rawOpts = Array.isArray(obj.options)
      ? obj.options
      : Array.isArray(pending_consent?.options)
        ? pending_consent.options
        : [];
    const options = rawOpts
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object') {
          const o = entry as Record<string, unknown>;
          return String(o.label || o.title || o.value || '').trim();
        }
        return '';
      })
      .filter(Boolean);
    const usage = parseLiveAgentUsage(obj);
    const live_activity = parseLiveAgentActivity(obj);
    const label = asString(obj.label);
    const model_tier = asString(obj.model_tier) ?? asString(obj.tier);
    const working_model = asString(obj.working_model) ?? asString(obj.model);
    const terminal_online =
      typeof obj.terminal_online === 'boolean' ? obj.terminal_online : undefined;
    const memory_access =
      obj.memory_access && typeof obj.memory_access === 'object' && !Array.isArray(obj.memory_access)
        ? (obj.memory_access as Record<string, unknown>)
        : undefined;

    out.push({
      id,
      ...(label ? { label } : {}),
      ...(model_tier !== undefined ? { model_tier } : {}),
      ...(working_model ? { working_model } : {}),
      ...(terminal_online !== undefined ? { terminal_online } : {}),
      ...(memory_access ? { memory_access } : {}),
      name: asString(obj.name) ?? asString(obj.agent_name),
      title: label ?? asString(obj.title) ?? asString(obj.about),
      surface,
      state,
      task:
        asString(obj.task) ??
        current_activity ??
        summary ??
        asString(obj.last_request),
      project,
      roomName: asString(obj.room_name) ?? asString(obj.roomName) ?? tandem?.room_name,
      done,
      all,
      progress:
        asNumber(obj.progress) ??
        (done !== undefined && all && all > 0 ? Math.round((done / all) * 100) : undefined),
      need: asString(obj.need),
      needs: asNumber(obj.needs),
      error: asString(obj.error),
      moved_at: updatedAt,
      updatedAt,
      online: typeof obj.online === "boolean" ? obj.online : true,
      mode,
      source: "live-sessions",
      category,
      ...(locality ? { locality } : {}),
      ...(is_local_device !== undefined ? { is_local_device } : {}),
      ...(location_label ? { location_label } : {}),
      ...(device ? { device } : {}),
      ...(machine_id ? { machine_id } : {}),
      ...(busy !== undefined ? { busy } : {}),
      ...(needs_user !== undefined ? { needs_user } : {}),
      ...(activity_state ? { activity_state } : {}),
      ...(current_activity ? { current_activity } : {}),
      ...(step ? { step } : {}),
      ...(summary ? { summary } : {}),
      ...(projectInfo ? { projectInfo } : {}),
      ...(tandem ? { tandem } : {}),
      ...(actions ? { actions } : {}),
      ...(access ? { access } : {}),
      ...(can_poke !== undefined ? { can_poke } : {}),
      ...(topLimits ? { limits: topLimits } : {}),
      ...(project_id ? { project_id } : {}),
      ...(share_id ? { share_id } : {}),
      ...(shared !== undefined ? { shared } : {}),
      ...(shared_via ? { shared_via } : {}),
      ...(resource_type ? { resource_type } : {}),
      ...(owner_id ? { owner_id } : {}),
      ...(owner_label ? { owner_label } : {}),
      ...(pending_consent ? { pending_consent } : {}),
      ...(question ? { question } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(live_activity ? { live_activity } : {}),
      ...(usage ? { usage } : {}),
    });
  }
  return out;
}

export function mergeAgentSessions(
  baseAgents: RichLiveAgent[],
  liveAgents: RichLiveAgent[]
): RichLiveAgent[] {
  const byId = new Map<string, RichLiveAgent>();

  for (const agent of baseAgents) {
    byId.set(agent.id, { ...agent, source: agent.source ?? "rooms" });
  }

  for (const live of liveAgents) {
    const existing = byId.get(live.id);
    if (!existing) {
      byId.set(live.id, { ...live, source: "live-sessions" });
      continue;
    }

    const mergedUpdatedAt = Math.max(existing.updatedAt ?? 0, live.updatedAt ?? 0) || undefined;
    // the live row is the fresher fact (owner 12-13: a working AI agent showed as waiting from its room record):
    // needs_user/wait, working or failed in the live list wins; otherwise the live state fills an idle one
    const mergedState =
      live.needs_user === true || live.activity_state === "waiting"
        ? "wait"
        : live.busy === true || live.activity_state === "working" || live.state === "work"
          ? "work"
          : live.busy === false || live.activity_state === "idle"
            ? "idle"
            : existing.state === "idle" && live.state !== "idle"
              ? live.state
              : existing.state;

    byId.set(live.id, {
      ...existing,
      label: live.label ?? existing.label,
      model_tier: live.model_tier ?? existing.model_tier,
      working_model: live.working_model ?? existing.working_model,
      terminal_online: live.terminal_online ?? existing.terminal_online,
      memory_access: live.memory_access ?? existing.memory_access,
      name: live.name ?? existing.name,
      title: live.title ?? existing.title,
      surface: live.surface ?? existing.surface,
      state: mergedState,
      task: live.task ?? existing.task,
      project: live.project ?? existing.project,
      roomName: live.roomName ?? existing.roomName,
      done: existing.done ?? live.done,
      all: existing.all ?? live.all,
      progress: existing.progress ?? live.progress,
      need: live.need ?? existing.need,
      needs: live.needs ?? existing.needs,
      error: live.error ?? existing.error,
      moved_at: mergedUpdatedAt,
      updatedAt: mergedUpdatedAt,
      online: live.online ?? existing.online,
      mode: live.mode ?? existing.mode,
      source: "merged",
      category: live.category ?? existing.category,
      locality: live.locality ?? existing.locality,
      is_local_device: live.is_local_device ?? existing.is_local_device,
      location_label: live.location_label ?? existing.location_label,
      device: live.device ?? existing.device,
      machine_id: live.machine_id ?? existing.machine_id,
      busy: live.busy ?? existing.busy,
      needs_user: live.needs_user ?? existing.needs_user,
      activity_state: live.activity_state ?? existing.activity_state,
      current_activity: live.current_activity ?? existing.current_activity,
      step: live.step ?? existing.step,
      summary: live.summary ?? existing.summary,
      projectInfo: live.projectInfo ?? existing.projectInfo,
      tandem: live.tandem ?? existing.tandem,
      actions: live.actions ?? existing.actions,
      access: live.access ?? existing.access,
      can_poke: live.can_poke ?? existing.can_poke,
      limits: live.limits ?? existing.limits,
      project_id: live.project_id ?? existing.project_id,
      share_id: live.share_id ?? existing.share_id,
      shared: live.shared ?? existing.shared,
      shared_via: live.shared_via ?? existing.shared_via,
      resource_type: live.resource_type ?? existing.resource_type,
      owner_id: live.owner_id ?? existing.owner_id,
      owner_label: live.owner_label ?? existing.owner_label,
      pending_consent: live.pending_consent ?? existing.pending_consent,
      question: live.question ?? existing.question,
      options: live.options?.length ? live.options : existing.options,
      live_activity: live.live_activity ?? existing.live_activity,
      usage: mergeLiveAgentUsage(existing.usage, live.usage),
    });
  }

  return Array.from(byId.values());
}

export interface VerificationClientOptions {
  baseUrl?: string;
  gatewayUrl?: string;
  accessToken?: string;
  token?: string | null;
  fetchImpl?: FetchLike;
}

export class VerificationApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: VerificationClientOptions);
  constructor(baseUrl: string, accessToken?: string, fetchImpl?: FetchLike);
  constructor(
    optionsOrBaseUrl: VerificationClientOptions | string,
    _accessTokenArg?: string,
    fetchImplArg?: FetchLike
  ) {
    if (typeof optionsOrBaseUrl === "string") {
      this.baseUrl = (optionsOrBaseUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, "");
      this.fetchImpl = fetchImplArg ?? gatewayFetch;
    } else {
      this.baseUrl = (optionsOrBaseUrl.baseUrl || optionsOrBaseUrl.gatewayUrl || DEFAULT_VERIFICATION_GATEWAY_URL).replace(/\/+$/, "");
      this.fetchImpl = optionsOrBaseUrl.fetchImpl ?? gatewayFetch;
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      let detail = response.statusText || `HTTP ${response.status}`;
      let code: string | undefined;
      try {
        const body = asRecord(await response.json());
        // the gateway sends detail as text or as an object {error|code, message} (spec 5.4: the reason in words)
        const inner = body.detail && typeof body.detail === 'object' ? asRecord(body.detail) : null;
        const d = inner ? inner.message ?? inner.detail ?? inner.error : body.detail ?? body.message ?? body.error;
        if (typeof d === 'string' && d.trim()) {
          detail = d.trim();
        }
        const c = (inner ? inner.code ?? inner.error : undefined) ?? body.code ?? body.error;
        if (typeof c === 'string' && c.trim()) {
          code = c.trim();
        }
      } catch {
        // Fallback to HTTP statusText
      }
      throw new VerificationApiError(response.status, detail, code);
    }

    if (response.status === 204) {
      return { ok: true } as T;
    }

    return (await response.json()) as T;
  }

  /** GET /v1/confirmations/active (Variant B: optional owner_id & include_shared query params) */
  async listActiveConfirmations(
    options?: ActiveConfirmationsOptions
  ): Promise<SharedConfirmationGate[]> {
    const qs = new URLSearchParams();
    if (options?.ownerId?.trim()) {
      qs.set('owner_id', options.ownerId.trim());
    }
    if (options?.includeShared === true) {
      qs.set('include_shared', 'true');
    }
    const query = qs.toString();
    const path = query ? `/v1/confirmations/active?${query}` : '/v1/confirmations/active';
    const raw = await this.request<unknown>(path, { method: 'GET' });
    const root = asRecord(raw);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(root.confirmations)
        ? root.confirmations
        : Array.isArray(root.items)
          ? root.items
          : [];
    return list
      .map(normalizeConfirmationGate)
      .filter((item): item is SharedConfirmationGate => item !== null);
  }

  /** GET /v1/confirmations/{confirmation_id} */
  async getConfirmation(confirmationId: string): Promise<SharedConfirmationGate | null> {
    const raw = await this.request<unknown>(
      `/v1/confirmations/${encodeURIComponent(confirmationId.trim())}`,
      { method: 'GET' }
    );
    const root = asRecord(raw);
    return normalizeConfirmationGate(root.confirmation ?? raw);
  }

  /**
   * Decision v1: POST /v1/confirmations/{confirmation_id}/decide
   *
   * Canonical contract (Variant B, OpenAPI sha256=e0d40510dd16):
   * - Idempotency/binding key uses ONLY confirmation_id + action_id/decision (strictly NO `step`).
   * - Supports `approve`, `reject`, and `answer` (with optional `answer` text, `device_assertion`, and `owner_id` for shared confirmations).
   * - Soft fallback to legacy `/v1/confirmations/{id}/{confirm|reject}` when gateway returns 404/405.
   * - Preserves 409 `already_resolved` and 403 `panel_release_required` / `owner_mismatch` semantics cleanly.
   */
  async decideConfirmation(
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptionsEx
  ): Promise<ConfirmationDecideResponseEx> {
    const id = confirmationId.trim();
    const canonicalDecision: 'approve' | 'reject' | 'answer' =
      decision === 'answer'
        ? 'answer'
        : decision === 'approve' || decision === 'confirm' || decision === 'accept'
          ? 'approve'
          : 'reject';

    const payload: Record<string, unknown> = {
      decision: canonicalDecision,
    };
    if (options?.actionId?.trim()) {
      payload.action_id = options.actionId.trim();
    }
    if (options?.ownerId?.trim()) {
      payload.owner_id = options.ownerId.trim();
    }
    if (options?.answer?.trim()) {
      payload.text = options.answer.trim();
    }
    if (options?.deviceAssertion?.trim()) {
      payload.device_assertion = options.deviceAssertion.trim();
      if (options.deviceNonce) payload.device_nonce = options.deviceNonce;
      if (typeof options.deviceTs === 'number') payload.device_ts = options.deviceTs;
      if (options.deviceKeyKind) payload.device_key_kind = options.deviceKeyKind;
    }

    let raw: unknown;
    try {
      raw = await this.request<unknown>(
        `/v1/confirmations/${encodeURIComponent(id)}/decide`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
    } catch (err) {
      if (
        err instanceof VerificationApiError &&
        (err.status === 404 || err.status === 405) &&
        canonicalDecision !== 'answer'
      ) {
        const legacyActionPath = canonicalDecision === 'approve' ? 'confirm' : 'reject';
        raw = await this.request<unknown>(
          `/v1/confirmations/${encodeURIComponent(id)}/${legacyActionPath}`,
          {
            method: 'POST',
            body: JSON.stringify({}),
          }
        );
      } else {
        throw err;
      }
    }

    const obj = asRecord(raw);
    const ownerId = asString(obj.owner_id);
    const decidedBy = asString(obj.decided_by);
    return {
      ok: obj.ok !== false,
      confirmation_id: asString(obj.confirmation_id) ?? id,
      status:
        asString(obj.status) ??
        (canonicalDecision === 'approve'
          ? 'confirmed'
          : canonicalDecision === 'answer'
            ? 'answered'
            : 'cancelled'),
      decision: canonicalDecision,
      released_via: asString(obj.released_via),
      released_at:
        typeof obj.released_at === 'number' || typeof obj.released_at === 'string'
          ? obj.released_at
          : undefined,
      ...(ownerId ? { owner_id: ownerId } : {}),
      ...(decidedBy ? { decided_by: decidedBy } : {}),
    };
  }

  /** POST /v1/auth/cli/device/approve; with requestId the gateway takes the code only for THAT sign-in request
   *  (409 code_for_another_request otherwise, gateway 8c6e5e5) */
  async approveDeviceCode(rawUserCode: string, requestId?: string): Promise<DeviceApproveResponse> {
    const userCode = normalizeDeviceUserCode(rawUserCode);
    if (!isValidDeviceUserCode(userCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }

    const raw = await this.request<unknown>('/v1/auth/cli/device/approve', {
      method: 'POST',
      body: JSON.stringify(requestId ? { user_code: userCode, request_id: requestId } : { user_code: userCode }),
    });
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      status: asString(obj.status) ?? 'approved',
      user_code: asString(obj.user_code) ?? userCode,
      message: asString(obj.message),
      client_name: asString(obj.client_name) ?? asString(obj.device_name),
    };
  }

  /**
   * POST /v1/auth/cli/device/deny
   *
   * Rejects a pending RFC 8628 CLI/Desktop device authorization code so the
   * polling client immediately receives `400 access_denied`.
   * Gracefully returns `{ ok: false, unsupported: true }` on 404/405 when
   * talking to a gateway build that has not rolled out /device/deny yet.
   */
  async denyDeviceCode(rawUserCode: string): Promise<DeviceDenyResponse> {
    const userCode = normalizeDeviceUserCode(rawUserCode);
    if (!isValidDeviceUserCode(userCode)) {
      throw new VerificationApiError(422, 'Invalid device code format', 'invalid_user_code');
    }

    try {
      const raw = await this.request<unknown>('/v1/auth/cli/device/deny', {
        method: 'POST',
        body: JSON.stringify({ user_code: userCode }),
      });
      const obj = asRecord(raw);
      return {
        ok: obj.ok !== false,
        status: asString(obj.status) ?? 'denied',
        user_code: asString(obj.user_code) ?? userCode,
        message: asString(obj.message),
      };
    } catch (err) {
      if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) {
        return {
          ok: false,
          status: 'unsupported',
          user_code: userCode,
          unsupported: true,
          message: err.detail,
        };
      }
      throw err;
    }
  }

  /** GET /v1/auth/sessions */
  async listSessions(): Promise<SessionWithDeviceKey[]> {
    const raw = await this.request<unknown>('/v1/auth/sessions', { method: 'GET' });
    const root = asRecord(raw);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(root.sessions)
        ? root.sessions
        : Array.isArray(root.items)
          ? root.items
          : [];
    const sessions = list
      .map(normalizeActiveSession)
      .filter((item): item is SessionWithDeviceKey => item !== null)
      .sort((a, b) => Number(b.is_current) - Number(a.is_current));
    // a waiting key's expiry is only in its own view: read it, so the card can say how long is left
    return Promise.all(
      sessions.map(async (s) => {
        const pendingId = s.device_key?.pending_id;
        if (!pendingId) return s;
        const view = await this.getPendingDeviceKey(pendingId).catch(() => null);
        const expiresIn = pendingDeviceKeyExpiresIn(view?.created_at);
        return expiresIn === undefined ? s : { ...s, device_key: { ...s.device_key, expires_in: expiresIn } };
      })
    );
  }

  /** GET /v1/auth/sessions/device-key/pending/{pending_id}: the waiting key's own view (when it asked). */
  async getPendingDeviceKey(pendingId: string): Promise<PendingDeviceKeyView | null> {
    const id = pendingId.trim();
    if (!id) return null;
    const raw = asRecord(await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(id)}`, { method: 'GET' }));
    const created = raw.created_at;
    return {
      pending_id: asString(raw.pending_id) ?? id,
      device_name: asString(raw.device_name),
      key_kind: asString(raw.key_kind),
      created_at: typeof created === 'number' || typeof created === 'string' ? created : undefined,
      public_key: asString(raw.public_key),
      expires_in: asNumber(raw.expires_in),
    };
  }

  /** POST /v1/auth/sessions/device-key/pending/{id}/approve: this device's signature over the waiting key. */
  async approvePendingDeviceKey(
    pendingId: string,
    signed: { device_assertion: string; nonce: string; ts: number }
  ): Promise<void> {
    await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(pendingId.trim())}/approve`, {
      method: 'POST',
      body: JSON.stringify({ device_assertion: signed.device_assertion, device_nonce: signed.nonce, device_ts: signed.ts }),
    });
  }

  /** POST /v1/auth/sessions/device-key/pending/{id}/deny: any sign-in of the account may refuse a waiting key. */
  async denyPendingDeviceKey(pendingId: string): Promise<void> {
    await this.request<unknown>(`/v1/auth/sessions/device-key/pending/${encodeURIComponent(pendingId.trim())}/deny`, {
      method: 'POST',
    });
  }

  /** GET /v1/auth/cli/device/requests: new computers' sign-ins addressed to this account, still open. */
  async listSignInRequests(): Promise<SignInRequest[]> {
    const raw = asRecord(await this.request<unknown>('/v1/auth/cli/device/requests', { method: 'GET' }));
    const list = Array.isArray(raw.requests) ? raw.requests : [];
    return list.map(normalizeSignInRequest).filter((r): r is SignInRequest => r !== null);
  }

  /** POST /v1/auth/cli/device/requests/{id}/deny: refuse a sign-in without its code. */
  async denySignInRequest(requestId: string): Promise<void> {
    await this.request<unknown>(`/v1/auth/cli/device/requests/${encodeURIComponent(requestId.trim())}/deny`, {
      method: 'POST',
    });
  }

  /** POST /v1/auth/sessions/{session_id}/revoke */
  async revokeSession(sessionId: string): Promise<SessionRevokeResponse> {
    const id = sessionId.trim();
    const raw = await this.request<unknown>(
      `/v1/auth/sessions/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    );
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      session_id: asString(obj.session_id) ?? id,
    };
  }

  /** POST /v1/auth/sessions/revoke-others */
  async revokeOtherSessions(): Promise<SessionRevokeResponse> {
    const raw = await this.request<unknown>('/v1/auth/sessions/revoke-others', {
      method: 'POST',
    });
    const obj = asRecord(raw);
    return {
      ok: obj.ok !== false,
      revoked_count: asNumber(obj.revoked_count) ?? asNumber(obj.revoked),
    };
  }

  /**
   * GET /v1/agents/live-sessions
   *
   * Returns merged active Temporal agent sessions + open tab sessions for the
   * authenticated user. Gracefully returns [] on 404/405 pre-deploy.
   */
  async listLiveAgentSessions(): Promise<RichLiveAgent[]> {
    try {
      const raw = await this.request<unknown>('/v1/agents/live-sessions', { method: 'GET' });
      return applyPendingAgentOverlays(normalizeLiveSessionsPayload(raw));
    } catch (err) {
      if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Fetches full agent graph (GET /v1/agents, falling back to GET /v1/agents/rooms)
   * and merges live user sessions from GET /v1/agents/live-sessions.
   */
  async getAgentsOverview(): Promise<{
    agents: RichLiveAgent[];
    rooms: OrchestraRoomSummary[];
  }> {
    // The rooms come from their own door (/v1/agents/rooms); /v1/agents is the live graph of agents and has no
    // rooms list - reading rooms from it left the Rooms tab always empty. Each room is joined with the graph so it
    // shows who is in it and what they are doing (owner 12-12).
    const loadGraph = async (): Promise<{
      agents: OrchestraAgentSession[];
      rooms: OrchestraRoomSummary[];
    }> => {
      const [graphRaw, roomsRaw] = await Promise.all([
        this.request<unknown>('/v1/agents', { method: 'GET' }).catch((err) => {
          if (err instanceof VerificationApiError && (err.status === 404 || err.status === 405)) return null;
          throw err;
        }),
        this.request<unknown>('/v1/agents/rooms', { method: 'GET' }).catch(() => null),
      ]);
      // no graph (older gateway): the agents come from the rooms payload, as before
      const graph = graphRaw
        ? normalizeAgentsRoomPayload(graphRaw)
        : roomsRaw
          ? normalizeAgentsRoomPayload(roomsRaw)
          : { agents: [], rooms: [] };
      const nodes =
        graphRaw && typeof graphRaw === 'object' && Array.isArray((graphRaw as { nodes?: unknown[] }).nodes)
          ? ((graphRaw as { nodes: unknown[] }).nodes as Array<Record<string, unknown>>)
          : [];
      const roomList =
        roomsRaw && typeof roomsRaw === 'object' && Array.isArray((roomsRaw as { rooms?: unknown[] }).rooms)
          ? ((roomsRaw as { rooms: unknown[] }).rooms as Array<Record<string, unknown>>)
          : null;
      const rooms = roomList ? buildLiveRooms(roomList, nodes) : graph.rooms;
      return { agents: withRoomMembers(graph.agents, rooms), rooms };
    };

    const [graphRes, liveRes] = await Promise.allSettled([
      loadGraph(),
      this.listLiveAgentSessions(),
    ]);

    if (graphRes.status === 'rejected' && liveRes.status === 'rejected') {
      throw graphRes.reason;
    }

    const graph =
      graphRes.status === 'fulfilled'
        ? graphRes.value
        : { agents: [], rooms: [] };
    const live = liveRes.status === 'fulfilled' ? liveRes.value : [];

    return {
      agents: applyPendingAgentOverlays(withLiveState(mergeAgentSessions(graph.agents, live))),
      rooms: graph.rooms,
    };
  }

  /**
   * Fetches all Verification Center sections in parallel with partial-failure resilience:
   * if one endpoint fails, the remaining sections still render cleanly.
   */
  listAuthSessions(): Promise<ActiveSession[]> {
    return this.listSessions();
  }

  loadSnapshot(): Promise<VerificationSnapshot> {
    return this.fetchSnapshot();
  }

  async fetchSnapshot(): Promise<VerificationSnapshot> {
    const errors: VerificationSnapshot['errors'] = {};
    const [confirmationsRes, sessionsRes, agentsRes] = await Promise.allSettled([
      this.listActiveConfirmations({ includeShared: true }),
      this.listSessions(),
      this.getAgentsOverview(),
    ]);

    const confirmations =
      confirmationsRes.status === 'fulfilled'
        ? confirmationsRes.value
        : (() => {
            errors.confirmations =
              confirmationsRes.reason instanceof Error
                ? confirmationsRes.reason.message
                : 'Failed to load confirmations';
            return [];
          })();

    const sessions =
      sessionsRes.status === 'fulfilled'
        ? sessionsRes.value
        : (() => {
            errors.sessions =
              sessionsRes.reason instanceof Error
                ? sessionsRes.reason.message
                : 'Failed to load sessions';
            return [];
          })();

    const { agents, rooms } =
      agentsRes.status === 'fulfilled'
        ? agentsRes.value
        : (() => {
            errors.agents =
              agentsRes.reason instanceof Error
                ? agentsRes.reason.message
                : 'Failed to load agents';
            return { agents: [], rooms: [] };
          })();

    return {
      confirmations,
      sessions,
      agents,
      rooms,
      fetchedAt: Date.now(),
      errors,
    };
  }
}

/** Deterministic preview fixture for visual / UI verification on localhost?preview=1 */
export function createPreviewVerificationSnapshot(): VerificationSnapshot {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    confirmations: [
      {
        confirmation_id: 'conf_deploy_prod_01',
        action: 'deploy_release',
        app_id: 'coding-remote',
        params: {
          service: 'imperal-auth-gateway',
          target: '198.51.100.1',
          commit: 'main@a8f3d21',
        },
        user_id: 'imp_u_preview',
        status: 'pending',
        created_at: nowSec - 45,
        ttl: 600,
        requires_panel_release: false,
        human_only: false,
        summary: 'Push verified auth-gateway patch to production node',
      },
      {
        confirmation_id: 'conf_billing_topup_02',
        action: 'billing.charge_wallet',
        app_id: 'billing',
        params: {
          amount_usd: 25,
          reason: 'Auto top-up credits',
        },
        user_id: 'imp_u_preview',
        status: 'pending',
        created_at: nowSec - 120,
        ttl: 900,
        requires_panel_release: true,
        human_only: true,
        summary: 'Wallet top-up requires clean human browser session on panel.imperal.io',
      },
    ],
    sessions: [
      {
        session_id: 'sess_this_phone_01',
        device_name: 'Webbee iPhone 16 Pro',
        surface: 'ios-phone',
        platform: 'iOS 26.5',
        ip_address: '192.168.1.42',
        created_at: nowSec - 86400 * 3,
        last_seen_at: nowSec - 5,
        is_current: true,
      },
      {
        session_id: 'sess_macbook_desktop_02',
        device_name: 'Val MacBook Pro (Webbee Desktop)',
        surface: 'desktop',
        platform: 'macOS',
        ip_address: '192.168.1.18',
        created_at: nowSec - 86400 * 11,
        last_seen_at: nowSec - 180,
        is_current: false,
      },
      {
        session_id: 'sess_cli_node_03',
        device_name: 'Webbee Code CLI (Linux)',
        surface: 'terminal',
        platform: 'Linux',
        ip_address: '198.51.100.14',
        created_at: nowSec - 86400 * 2,
        last_seen_at: nowSec - 900,
        is_current: false,
      },
    ],
    agents: [
      {
        id: 'mcp-imp_u_demo-a9daefbf4340',
        name: 'Master · Webbee Desktop',
        surface: 'mcp',
        state: 'work',
        task: 'Tasks, servers in the tray, Touch ID approvals',
        project: 'webbee-code-desktop',
        moved_at: nowSec - 20,
        updatedAt: nowSec - 20,
        online: true,
        source: 'live',
      },
      {
        id: 'mcp-imp_u_demo-dfeb3ba7a280',
        name: 'Executor · gateway & panel',
        surface: 'mcp',
        state: 'wait',
        task: 'Waiting for the owner’s code to deploy “connections & tasks”',
        project: 'imperal-auth-gateway',
        need: 'CONFIRM code for the deploy script',
        moved_at: nowSec - 90,
        updatedAt: nowSec - 90,
        online: true,
        source: 'live',
      },
      {
        id: 'marathon-master-sa584e1',
        name: 'Webbee Master',
        title: 'Imperal Platform Coordinator',
        surface: 'terminal',
        state: 'work',
        task: 'Coordinating Gateway & Unified Mobile contracts',
        project: 'imperal-cloud-main',
        done: 4,
        all: 5,
        moved_at: nowSec - 12,
        updatedAt: nowSec - 12,
        roomName: 'Imperal Core',
        online: true,
        source: 'rooms',
      },
      {
        id: 'marathon-desktop-s768252',
        name: 'Webbee Desktop',
        title: 'Hub Chat & Voice UX Polish',
        surface: 'terminal',
        state: 'wait',
        task: 'Waiting for owner confirmation on Piece 2 commit',
        project: 'webbee-code-desktop',
        done: 2,
        all: 5,
        need: 'Approve Piece 2 commit on main',
        needs: 1,
        moved_at: nowSec - 65,
        updatedAt: nowSec - 65,
        roomName: 'Imperal Core',
        online: true,
        source: 'merged',
      },
      {
        id: 'live-android-verify-03',
        name: 'Webbee Mobile',
        title: 'Verification Center Live Sync',
        surface: 'android-phone',
        state: 'work',
        task: 'Monitoring /v1/confirmations & device approvals',
        project: 'webbee-code-desktop',
        moved_at: nowSec - 8,
        updatedAt: nowSec - 8,
        online: true,
        source: 'live-sessions',
      },
      {
        id: 'live-cli-gateway-gw3',
        name: 'Gateway Smoke Runner',
        title: 'Live Terminal Session',
        surface: 'terminal',
        state: 'work',
        task: 'Running /opt/gw-w3 full pytest suite',
        project: 'imperal-auth-gateway',
        moved_at: nowSec - 28,
        updatedAt: nowSec - 28,
        online: true,
        source: 'live-session',
      },
    ],
    rooms: [
      {
        id: 'room-imperal-core',
        name: 'Imperal Core',
        goal: 'Unified Tauri v2 Desktop + iOS/Android + Gateway vNext',
        master_session_id: 'marathon-master-sa584e1',
        member_count: 3,
      },
    ],
    fetchedAt: Date.now(),
    errors: {},
  };
}

export const buildPreviewVerificationSnapshot = createPreviewVerificationSnapshot;

/** Rooms joined with the live agent graph: members with their role and state, how many work, how many wait or
 * failed, and the last moment anyone in the room moved. Pure; unknown shapes are skipped, never thrown. */
/**
 * Everyone in a room is an agent of the Agents list too (owner 12-13: "in the Agents Room I see you two, in Agents I
 * do not"): a room member the live graph does not hold - an AI agent working through imperal-mcp - joins the list
 * with its name, role, task and state; its kind is told by its id (mcp-...).
 */
/**
 * An agent that moved in the last two minutes is working (owner 12-13: "I do not see you two in Working"): the
 * stored state of an AI agent session lags while its steps go on; the last move is the fact.
 */
export function withLiveState(agents: RichLiveAgent[], nowSec = Date.now() / 1000): RichLiveAgent[] {
  return agents.map((a) => {
    const act = a.activity_state as string | undefined;
    if (a.needs_user === true || act === 'waiting' || act === 'waiting_user') {
      return a.state === 'wait' ? a : { ...a, state: 'wait' };
    }
    if (a.busy === true || act === 'working') {
      return a.state === 'work' ? a : { ...a, state: 'work' };
    }
    // Canonical gateway rows explicitly set `busy: false` and `activity_state: 'idle'` for open idle tabs
    // whose registry heartbeat still refreshes `moved_at` every ~4s. Never promote explicitly idle sessions to 'work'.
    if (a.busy === false || act === 'idle') {
      return a.state === 'work' ? { ...a, state: 'idle' } : a;
    }
    const moved = a.moved_at ?? a.updatedAt;
    const isLegacyMcp = a.surface === 'mcp' || a.id.startsWith('mcp-');
    if (
      a.state === 'idle' &&
      isLegacyMcp &&
      typeof moved === 'number' &&
      nowSec - (moved > 1e12 ? moved / 1000 : moved) < 120
    ) {
      return { ...a, state: 'work' };
    }
    return a;
  });
}

export function withRoomMembers(agents: OrchestraAgentSession[], rooms: OrchestraRoomSummary[]): OrchestraAgentSession[] {
  const out = [...agents];
  const seen = new Set(agents.map((a) => a.id));
  for (const room of rooms) {
    for (const m of room.members ?? []) {
      if (!m.session || seen.has(m.session)) continue;
      seen.add(m.session);
      out.push({
        id: m.session,
        name: m.role && m.role !== 'member' ? `${m.name} · ${m.role}` : m.name,
        surface: m.session.startsWith('mcp-') ? 'mcp' : undefined,
        state: normalizeAgentState(m.state),
        task: m.task,
        roomName: room.name,
        moved_at: m.moved_at,
        updatedAt: m.moved_at,
        mode: m.role,
        source: 'rooms',
      });
    }
  }
  return out;
}

export function buildLiveRooms(
  rooms: Array<Record<string, unknown>>,
  nodes: Array<Record<string, unknown>>
): OrchestraRoomSummary[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const n of nodes) if (n && typeof n.id === 'string') byId.set(n.id, n);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const out: OrchestraRoomSummary[] = [];
  for (const r of rooms) {
    const roomId = str(r.id) || str(r.room_id);
    if (!r || !roomId) continue;
    const members = (Array.isArray(r.members) ? r.members : [])
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
      .map((m) => {
        const session = str(m.session) || str(m.session_id) || str(m.id);
        const node = byId.get(session);
        // the session's own last move: from the graph, else from the room member itself (gateway may give it)
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
        const moved = num(node?.moved_at) ?? num(m.moved_at) ?? num(m.updated_at) ?? num(m.last_seen) ?? num(m.last_activity);
        return {
          session,
          name: str(node?.title) || str(node?.name) || str(m.title) || str(m.name) || session,
          role: str(m.role) || 'member',
          state: str(node?.state) || str(m.state) || 'idle',
          ...(str(node?.task) || str(m.task) ? { task: str(node?.task) || str(m.task) } : {}),
          ...(moved != null ? { moved_at: moved } : {}),
        };
      })
      .filter((m) => m.session);
    const last = members.reduce((acc, m) => Math.max(acc, m.moved_at ?? 0), 0);
    out.push({
      id: roomId,
      name: str(r.name) || roomId,
      ...(str(r.goal) ? { goal: str(r.goal) } : {}),
      member_count: members.length,
      members,
      working: members.filter((m) => m.state === 'work').length,
      attention: members.filter((m) => m.state === 'wait' || m.state === 'fail').length,
      ...(last ? { last_activity: last } : {}),
    });
  }
  return out;
}
