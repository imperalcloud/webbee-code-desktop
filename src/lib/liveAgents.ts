/**
 * Canonical Live Agents & Local-vs-Cloud Deduplication (SSoT for Tray, Activity Hub & Left Agents Sidebar).
 *
 * Aligns Desktop with GET /v1/agents/live-sessions:
 * - Strict 5 categories: mcp | terminal | desktop | cloud | shared
 * - Explicit device identity (id, name, kind, host, cwd, repo_key, client, machine_id)
 * - Rich status (busy, needs_user, step, summary), project, tandem (room + peers), actions, access/limits
 * - Deterministic local-vs-cloud classification so sessions on THIS computer are NEVER duplicated in Cloud.
 */
import { useEffect, useMemo, useState } from 'react';
import { isPersonChat, type OrchestraAgentSession } from '@imperal/ui-kit/work';
import { getLocalMachineIdentity, type LocalMachineIdentity } from './deviceInfo';
import { isTauriEnvironment } from './bridge';
import { isPreviewRuntime } from './ui-helpers';

import { classifyGatewayAgentCategory, type GatewayAgentCategory } from './surfaces';
import {
  normalizeAccessKind,
  type AccessCapability,
  type AccessKind,
  type AccessRight,
  type AccessRole,
  type AccessVia,
} from './accessContract';

export type LiveAgentCategory = GatewayAgentCategory;

/** Canonical 3-group agent classification (Coworking & Sharing v2): never mix shared_in into cloud. */
export type LiveAgentGroup = 'local' | 'cloud' | 'shared';

export const LIVE_AGENT_CATEGORIES: readonly LiveAgentCategory[] = [
  'desktop',
  'terminal',
  'mcp',
  'cloud',
  'shared',
] as const;

export interface LiveAgentDevice {
  id?: string;
  name?: string;
  kind?: string;
  host?: string;
  cwd?: string;
  repo_key?: string;
  client?: string;
  machine_id?: string;
}

export interface LiveAgentProjectInfo {
  name?: string;
  repo_key?: string;
  cwd?: string;
}

export type LiveAgentLocality = 'local' | 'remote' | 'cloud';
export type LiveAgentActivityState = 'working' | 'waiting' | 'waiting_user' | 'idle';

export interface LiveAgentTandemPeer {
  session_id: string;
  label: string;
  role?: string;
  status?: string;
  category?: LiveAgentCategory;
}

export interface LiveAgentTandem {
  room_id?: string;
  room_name?: string;
  goal?: string;
  role?: string;
  peers?: LiveAgentTandemPeer[];
}

export interface LiveAgentActions {
  can_reply?: boolean;
  can_open_chat?: boolean;
  can_poke?: boolean;
  can_stop?: boolean;
  chat_path?: string;
}

export interface LiveAgentAccess {
  kind?: AccessKind | string;
  owner_id?: string;
  owner_label?: string;
  right?: AccessRight | string;
  role?: AccessRole | string;
  share_id?: string | null;
  via?: AccessVia | string;
  capabilities?: AccessCapability[];
  scopes?: string[];
  restrictions?: string[];
  limits?: Record<string, unknown>;
}

export interface LiveAgentUsage {
  credits?: number;
  tokens?: number;
  tokens_in?: number;
  cache?: number;
  cache_write?: number;
  tokens_out?: number;
  steps?: number;
  tool_calls?: number;
  turns?: number;
  worked_ms?: number;
  started_at?: string | number;
  cost_usd?: number;
  byollm?: boolean;
  source?: 'charged' | 'live' | 'external' | string;
}

export interface LiveAgentPendingQuestion {
  req_id?: string;
  kind?: 'consent' | 'question' | string;
  question?: string;
  summary?: string;
  options?: string[];
}

export interface LiveAgentActivitySnapshot {
  current_thought?: string;
  current_tool?: string;
  current_tool_summary?: string;
  last_git?: string;
  pending_question?: LiveAgentPendingQuestion | null;
  last_reply?: string;
  updated_at?: string | number;
}

/**
 * Rich live agent record extending the kit's OrchestraAgentSession with all SSoT fields
 * returned by GET /v1/agents/live-sessions.
 */
export interface RichLiveAgent extends OrchestraAgentSession {
  /** Authoritative OSIIF/Redis label from GET /v1/agents/live-sessions (highest display priority). */
  label?: string;
  /** Authoritative model tier reported by gateway ('' | 'webbeesmart' | 'supersmart' | 'ultrasmart'). */
  model_tier?: string;
  /** Working LLM model reported by gateway for this live session. */
  working_model?: string;
  /** Whether the underlying terminal/CLI runtime is currently connected online. */
  terminal_online?: boolean;
  /** Current MemoryAccessPolicy configured for this agent session. */
  memory_access?: Record<string, unknown> | null;
  category?: LiveAgentCategory;
  locality?: LiveAgentLocality;
  is_local_device?: boolean;
  location_label?: string;
  device?: LiveAgentDevice;
  machine_id?: string;
  busy?: boolean;
  needs_user?: boolean;
  activity_state?: LiveAgentActivityState;
  current_activity?: string;
  step?: string;
  summary?: string;
  projectInfo?: LiveAgentProjectInfo;
  tandem?: LiveAgentTandem;
  actions?: LiveAgentActions;
  access?: LiveAgentAccess;
  can_poke?: boolean;
  limits?: Record<string, unknown>;
  /** Share record id and target resource_type for incoming shared entries returned by /v1/agents/live-sessions. */
  share_id?: string;
  resource_type?: string;
  /** Owner user id / label when observing a shared agent/conversation from another account. */
  owner_id?: string;
  owner_label?: string;
  /** Cloud project id when the agent is assigned to a chat project. */
  project_id?: string;
  /** Explicit sharing flags returned by GET /v1/agents/live-sessions (e.g. shared: true, shared_via: 'project'). */
  shared?: boolean;
  shared_via?: string;
  /** Structured pending consent / question payload from /v1/agents/live-sessions. */
  pending_consent?: Record<string, unknown> | null;
  question?: string;
  options?: string[];
  /** Canonical live activity snapshot for Home Screen cards (thought, tool, git, question, last reply). */
  live_activity?: LiveAgentActivitySnapshot;
  /** Live token/credit/step usage reported by gateway for ALL surfaces (terminal, mcp, claude, cloud, desktop, shared). */
  usage?: LiveAgentUsage;
}

export interface LocalMachineContext {
  localSessionIds: ReadonlySet<string>;
  localDeviceIds: ReadonlySet<string>;
  /** True when Desktop also discovered the local CLI/MCP public device_id from ~/.imperal/pop.json. */
  hasCliDeviceId?: boolean;
  localHostname: string | null;
  localDeviceName: string | null;
  localMachineIds?: ReadonlySet<string>;
  /** Strict hardware machine UUID (without hostname aliases) for unambiguous same-machine matching. */
  localHardwareMachineId?: string | null;
}

export interface SessionLocationInfo {
  group: LiveAgentGroup;
  isLocal: boolean;
  isShared: boolean;
  category: LiveAgentCategory;
  isOtherMachine: boolean;
  machineLabel: string | null;
}

/** Normalize host / computer name for deterministic comparison (lowercase, no trailing `.local`). */
export function normalizeHostName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/\.local\.?$/i, '').replace(/\.+$/, '');
  return cleaned || null;
}

/** Resolve any session/agent into one of the 5 canonical categories (SSoT: src/lib/surfaces.ts). */
export function resolveAgentCategory(session: Partial<RichLiveAgent> & {
  id?: string;
  session_id?: string;
  kind?: string;
  surface?: string;
  source?: string;
  mode?: string;
}): LiveAgentCategory {
  return classifyGatewayAgentCategory({
    id: session.id,
    session_id: session.session_id,
    category: session.category,
    surface: session.surface || session.source || session.kind,
    deviceKind: session.device?.kind,
    client: session.device?.client,
    accessKind: session.access?.kind,
    mode: session.mode,
  });
}

/**
 * True ONLY when a live session row represents a resource shared FROM another account (`access.kind === 'shared_in'`).
 * Never treats the user's own session (`access.kind === 'own' | 'shared_out'`) as an incoming shared agent.
 */
export function isSharedLiveAgent(
  session:
    | (Partial<RichLiveAgent> & {
        share_id?: string;
        owner_id?: string;
      })
    | null
    | undefined
): boolean {
  if (!session) return false;
  const normKind = normalizeAccessKind(session.access?.kind);
  if (normKind === 'shared_in') return true;
  if (normKind === 'own' || normKind === 'shared_out') return false;

  if (session.shared === true) return true;
  if ((session.shared_via || '').trim()) return true;

  const explicitCat = (session.category || '').toLowerCase().trim();
  if (explicitCat === 'shared') return true;
  const rawAccessKind = (session.access?.kind || '').toLowerCase().trim();
  if (rawAccessKind === 'shared' || rawAccessKind === 'delegated' || rawAccessKind === 'team') {
    return true;
  }
  if ((session.share_id || session.access?.share_id || '').trim()) return true;
  const right = (session.access?.right || '').toLowerCase().trim();
  if (right && right !== 'owner') {
    return Boolean((session.owner_id || session.access?.owner_id || '').trim());
  }
  return false;
}

/**
 * Canonical OSIIF agent display name resolver (§6.1):
 * Priority: live authoritative `label` (excluding raw IDs & gateway fallback `agent:...`)
 * -> `name` / `title` -> fallback `conversationTitle` -> fallback `shareResourceLabel` -> raw `id`.
 */
export function resolveCanonicalAgentName(
  agent:
    | (Partial<RichLiveAgent> & {
        id?: string;
        session_id?: string;
        label?: string;
        name?: string;
        title?: string;
      })
    | null
    | undefined,
  opts?: {
    /** Highest-priority optimistic local rename currently queued in localFirstSync. */
    pendingLabel?: string | null;
    /** Local Desktop agent tab title (preferred over stale generic conversation titles when gateway has no explicit label). */
    localTitle?: string | null;
    conversationTitle?: string | null;
    shareResourceLabel?: string | null;
    fallbackId?: string | null;
  }
): string {
  const id = (agent?.id || agent?.session_id || opts?.fallbackId || '').trim();
  const isWeak = (value: string): boolean => {
    const v = value.trim();
    if (!v) return true;
    if (id && v === id) return true;
    return /^(agent|project|conversation|account|file):[A-Za-z0-9_-]{6,}$/i.test(v);
  };
  const pendingLabel = (opts?.pendingLabel || '').trim();
  if (!isWeak(pendingLabel)) return pendingLabel;

  const liveLabel = (agent?.label || '').trim();
  if (!isWeak(liveLabel)) return liveLabel;

  const localTitle = (opts?.localTitle || '').trim();
  if (!isWeak(localTitle)) return localTitle;

  // For incoming shared agents without an explicit gateway live label, honor the share's
  // human resource_label over generic client names (e.g. "Claude Code MCP").
  const shareLabel = (opts?.shareResourceLabel || '').trim();
  if (agent && isSharedLiveAgent(agent) && !isWeak(shareLabel)) return shareLabel;

  const liveName = (agent?.name || '').trim();
  if (!isWeak(liveName)) return liveName;

  const liveTitle = (agent?.title || '').trim();
  if (!isWeak(liveTitle)) return liveTitle;

  const convTitle = (opts?.conversationTitle || '').trim();
  if (!isWeak(convTitle)) return convTitle;

  if (!isWeak(shareLabel)) return shareLabel;

  return pendingLabel || liveLabel || localTitle || liveName || liveTitle || convTitle || shareLabel || id || 'Agent';
}

/**
 * Canonical conversation/chat title SSoT shared across the left sidebar, chat topbar/breadcrumbs,
 * right inspector sidebar, and shared-user views so every surface renders the exact same title.
 */
export function resolveCanonicalConversationTitle(
  conv: { id?: string | null; title?: string | null } | null | undefined,
  opts?: {
    /** Highest-priority optimistic local rename currently queued or applied. */
    pendingTitle?: string | null;
    /** Canonical name resolved for an observed remote/live agent backing this thread. */
    observedAgentName?: string | null;
    /** Incoming share resource_label when viewing as a shared collaborator. */
    shareResourceLabel?: string | null;
    /** Fallback title when no non-weak title is available. */
    fallbackTitle?: string | null;
  }
): string {
  const id = (conv?.id || '').trim();
  const isWeak = (value: string): boolean => {
    const v = value.trim();
    if (!v) return true;
    if (id && v === id) return true;
    return /^(agent|project|conversation|account|file):[A-Za-z0-9_-]{6,}$/i.test(v);
  };
  const isGenericDefault = (value: string): boolean => {
    const lower = value.trim().toLowerCase();
    return lower === 'new chat' || lower === 'новый чат' || lower === 'untitled';
  };

  const pendingTitle = (opts?.pendingTitle || '').trim();
  if (!isWeak(pendingTitle)) return pendingTitle;

  const observedAgentName = (opts?.observedAgentName || '').trim();
  if (!isWeak(observedAgentName)) return observedAgentName;

  const convTitle = (conv?.title || '').trim();
  const shareLabel = (opts?.shareResourceLabel || '').trim();

  if (!isWeak(convTitle) && !isGenericDefault(convTitle)) return convTitle;
  if (!isWeak(shareLabel)) return shareLabel;
  if (!isWeak(convTitle)) return convTitle;

  const fallback = (opts?.fallbackTitle ?? '').trim();
  if (fallback) return fallback;
  if (opts?.fallbackTitle !== undefined) return '';
  return 'New chat';
}

/**
 * True when a live-sessions row is the user's own regular 1-on-1 Webbee chat
 * (desktop/web-panel/telegram/ios/mobile), rather than a standalone coding/terminal/MCP/tandem/shared agent.
 * Enforces §9.1 Folder-Bound Agent invariant: an ordinary chat without a local folder NEVER becomes an Agent.
 */
export function isPersonalWebbeeChat(
  session:
    | (Partial<RichLiveAgent> & {
        id?: string;
        session_id?: string;
        kind?: string;
        surface?: string;
        source?: string;
        mode?: string;
        cwd?: string;
        workspace_root?: string;
      })
    | null
    | undefined
): boolean {
  if (!session) return false;
  if (session.tandem || isSharedLiveAgent(session)) return false;
  const sid = (session.id || session.session_id || '').trim().toLowerCase();
  if (sid.startsWith('mcp-') || sid.startsWith('marathon-') || sid.startsWith('coding-')) {
    return false;
  }
  const category = resolveAgentCategory(session);
  const hasBoundFolder = Boolean(
    session.device?.cwd?.trim() ||
      session.projectInfo?.cwd?.trim() ||
      session.device?.repo_key?.trim() ||
      session.projectInfo?.repo_key?.trim() ||
      session.cwd?.trim() ||
      session.workspace_root?.trim() ||
      session.kind === 'local'
  );
  if (
    !hasBoundFolder &&
    (sid.startsWith('conv_') || session.resource_type === 'conversation') &&
    (category === 'cloud' || category === 'desktop')
  ) {
    return true;
  }
  if (category !== 'cloud') return false;
  return isPersonChat(session as Parameters<typeof isPersonChat>[0]);
}

const LOCAL_ELIGIBLE_CATEGORIES: ReadonlySet<LiveAgentCategory> = new Set([
  'desktop',
  'terminal',
  'mcp',
]);

const REMOTE_ONLY_SURFACES: ReadonlySet<string> = new Set([
  'telegram',
  'discord',
  'ios',
  'ios-phone',
  'ios-ipad',
  'ios-watch',
  'watch',
  'android',
  'android-phone',
  'background',
  'web-panel',
  'web',
]);

/**
 * Pure SSoT classifier (Coworking & Sharing v2): determines whether an agent/session runs on THIS computer.
 *
 * Rules:
 * 1. Incoming shared agents (`access.kind === 'shared_in'`) are NEVER local -> false (they go to Shared Agents).
 * 2. session_id is in localSessionIds -> LOCAL.
 * 3. session.device.id is in localDeviceIds (Desktop device_id or local CLI/MCP device_id) -> LOCAL.
 * 4. Check `machine_id`, server `is_local_device`/`locality === 'local'`, and normalized `host`/`device_name`
 *    BEFORE `LOCAL_ELIGIBLE_CATEGORIES`, and do NOT discard a CLI/MCP session on THIS machine just because
 *    it carries a different CLI/MCP `device_id` (only conflicting `wdv2-` Desktop install IDs or conflicting
 *    hardware `machine_id` indicate another machine).
 * 5. Truly cloud / mobile / web / telegram / automation sessions -> false (Cloud & Other Devices).
 */
export function isSessionLocalToThisMachine(
  session: Partial<RichLiveAgent> & { id?: string; session_id?: string; kind?: string },
  ctx: LocalMachineContext
): boolean {
  if (isSharedLiveAgent(session)) {
    return false;
  }

  const idStr = (session.id || '').trim();
  const sessIdStr = (session.session_id || '').trim();
  if ((idStr && ctx.localSessionIds.has(idStr)) || (sessIdStr && ctx.localSessionIds.has(sessIdStr))) {
    return true;
  }

  const devId = (session.device?.id || '').trim();
  if (devId && ctx.localDeviceIds.has(devId)) {
    return true;
  }

  const rawSurface = (session.surface || '').trim().toLowerCase();
  if (rawSurface && REMOTE_ONLY_SURFACES.has(rawSurface)) {
    return false;
  }

  // Conflicting Desktop installation ID (`wdv2-...`) guarantees a different Desktop machine.
  if (isForeignDesktopDeviceId(devId, ctx)) {
    return false;
  }

  // Hardware machine_id check BEFORE category filtering — a matching hardware UUID proves this machine
  // even if a CLI/MCP tool on this machine uses a separate PoP device_id.
  const sessMachineId = (session.machine_id || session.device?.machine_id || '').trim().toLowerCase();
  if (sessMachineId) {
    if (ctx.localHardwareMachineId && sessMachineId === ctx.localHardwareMachineId) {
      return true;
    }
    if (ctx.localMachineIds && ctx.localMachineIds.has(sessMachineId)) {
      return true;
    }
    if (ctx.localHardwareMachineId && sessMachineId !== ctx.localHardwareMachineId) {
      return false;
    }
  }

  // Server-computed locality from Auth Gateway `viewer_device` headers (`X-Imperal-Device-Id`,
  // `X-Imperal-Machine-Id`, `X-Imperal-Host`, `X-Imperal-Device-Name`): checked BEFORE category filtering.
  if (session.is_local_device === true || session.locality === 'local') {
    return true;
  }

  // Normalized host / device_name check BEFORE category filtering — CLI/MCP sessions on the same host
  // are NOT discarded for having a different CLI/MCP device_id.
  const localHosts = new Set<string>();
  const normHost = normalizeHostName(ctx.localHostname);
  const normName = normalizeHostName(ctx.localDeviceName);
  if (normHost) localHosts.add(normHost);
  if (normName) localHosts.add(normName);

  const sessHost = normalizeHostName(session.device?.host);
  const sessDevName = normalizeHostName(session.device?.name);

  if (localHosts.size > 0 && (sessHost || sessDevName)) {
    if ((sessHost && localHosts.has(sessHost)) || (sessDevName && localHosts.has(sessDevName))) {
      return true;
    }
    // Session explicitly reports another host name -> definitely another machine
    return false;
  }

  const category = resolveAgentCategory(session);
  if (!LOCAL_ELIGIBLE_CATEGORIES.has(category)) {
    return false;
  }

  if (
    session.is_local_device === false ||
    session.locality === 'remote' ||
    session.locality === 'cloud'
  ) {
    return false;
  }

  return false;
}

function isForeignDesktopDeviceId(devId: string, ctx: LocalMachineContext): boolean {
  if (!devId || ctx.localDeviceIds.size === 0) return false;
  if (ctx.localDeviceIds.has(devId)) return false;
  if (devId.startsWith('wdv2-')) {
    return Array.from(ctx.localDeviceIds).some((id) => id.startsWith('wdv2-'));
  }
  return false;
}

/**
 * Classify a session strictly into one of the 3 canonical groups (Coworking & Sharing v2):
 * - `shared`: incoming shared agent (`access.kind === 'shared_in'`), NEVER mixed with cloud.
 * - `local`: running on THIS computer.
 * - `cloud`: cloud agent or running on another device (with `machineLabel` when another device).
 */
export function classifyAgentLocation(
  session: Partial<RichLiveAgent> & { id?: string; session_id?: string; kind?: string },
  ctx: LocalMachineContext
): SessionLocationInfo {
  const category = resolveAgentCategory(session);
  if (isSharedLiveAgent(session)) {
    return {
      group: 'shared',
      isLocal: false,
      isShared: true,
      category: 'shared',
      isOtherMachine: false,
      machineLabel: null,
    };
  }
  const isLocal = isSessionLocalToThisMachine(session, ctx);
  if (isLocal) {
    return {
      group: 'local',
      isLocal: true,
      isShared: false,
      category,
      isOtherMachine: false,
      machineLabel: ctx.localDeviceName || ctx.localHostname || null,
    };
  }
  const isOtherMachine =
    session.locality === 'remote' ||
    (session.locality !== 'cloud' && LOCAL_ELIGIBLE_CATEGORIES.has(category));
  const rawLabel =
    session.device?.name?.trim() ||
    session.device?.host?.trim() ||
    (isOtherMachine ? session.location_label?.trim() || null : null);
  return {
    group: 'cloud',
    isLocal: false,
    isShared: false,
    category,
    isOtherMachine,
    machineLabel: isOtherMachine ? rawLabel : null,
  };
}

/**
 * Remove connectedSessions that are already represented in `agents` or `localSessionIds`
 * so Activity Hub never renders the same session twice.
 */
export function deduplicateConnectedSessions<
  T extends { id: string; slot_id?: string }
>(
  agents: ReadonlyArray<{ id: string }>,
  connectedSessions: ReadonlyArray<T>,
  localSessionIds?: ReadonlySet<string>
): T[] {
  const seen = new Set<string>();
  for (const a of agents) {
    if (a.id) seen.add(a.id);
  }
  if (localSessionIds) {
    for (const id of localSessionIds) {
      if (id) seen.add(id);
    }
  }
  return connectedSessions.filter((s) => {
    if (!s.id || seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });
}

/**
 * Compact human-readable summary of access & limits for MCP / Shared agents.
 */
export function formatAgentAccessSummary(agent: RichLiveAgent): string | null {
  const parts: string[] = [];
  const access = agent.access;
  const ownerLabel = (agent.owner_label || access?.owner_label || '').trim();
  if (isSharedLiveAgent(agent) && ownerLabel) {
    parts.push(ownerLabel);
  }
  if (access?.role && access.role !== 'owner') {
    parts.push(access.role);
  } else if (access?.right) {
    parts.push(access.right);
  }
  if (Array.isArray(access?.scopes) && access.scopes.length > 0) {
    parts.push(
      access.scopes.length <= 2
        ? access.scopes.join(', ')
        : `${access.scopes.slice(0, 2).join(', ')} +${access.scopes.length - 2}`
    );
  }
  if (Array.isArray(access?.restrictions) && access.restrictions.length > 0) {
    parts.push(access.restrictions[0]);
  }
  const limits = access?.limits || agent.limits;
  if (limits && typeof limits === 'object') {
    const entries = Object.entries(limits)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .slice(0, 2)
      .map(([k, v]) => `${k}: ${String(v)}`);
    if (entries.length > 0) parts.push(entries.join(' · '));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Build a LocalMachineContext from native machine identity + dynamic local session IDs. */
export function buildLocalMachineContext(
  identity: LocalMachineIdentity | null,
  localSessionIds?: Iterable<string>
): LocalMachineContext {
  const deviceIds = new Set<string>();
  if (identity?.deviceId) deviceIds.add(identity.deviceId);
  if (identity?.cliDeviceId) deviceIds.add(identity.cliDeviceId);

  const sessionIds = new Set<string>();
  if (localSessionIds) {
    for (const id of localSessionIds) {
      if (id && id.trim()) sessionIds.add(id.trim());
    }
  }

  const machineIds = new Set<string>();
  const normMid = (identity?.machineId || '').trim().toLowerCase();
  if (normMid) machineIds.add(normMid);
  const normHost = normalizeHostName(identity?.hostname);
  const normName = normalizeHostName(identity?.deviceName);
  if (normHost) machineIds.add(normHost);
  if (normName) machineIds.add(normName);

  return {
    localSessionIds: sessionIds,
    localDeviceIds: deviceIds,
    hasCliDeviceId: Boolean(identity?.cliDeviceId),
    localHostname: identity?.hostname ?? null,
    localDeviceName: identity?.deviceName ?? null,
    localMachineIds: machineIds,
    localHardwareMachineId: normMid || null,
  };
}

/** Exact payload shape expected by Rust `tray::tray_set_agents_state`. */
export interface TrayAgentPayload {
  id: string;
  label: string;
  category: LiveAgentCategory;
  state: 'work' | 'wait' | 'fail' | 'idle';
  is_local: boolean;
  is_shared: boolean;
  owner_label: string | null;
  right: string | null;
  machine_label: string | null;
  project: string | null;
  task: string | null;
  room_name: string | null;
}

const TRAY_STATE_ORDER: Record<TrayAgentPayload['state'], number> = {
  wait: 0,
  fail: 1,
  work: 2,
  idle: 3,
};

const TRAY_GROUP_ORDER = (row: TrayAgentPayload): number => {
  if (row.is_shared) return 2;
  return row.is_local ? 0 : 1;
};

/**
 * Build a deduplicated, deterministically sorted list of live agents for the native OS system tray.
 * Each session appears ONCE in one of 3 groups: local (is_local=true), cloud/other-devices, or shared (is_shared=true).
 */
export function buildTrayAgentsPayload(
  agents: ReadonlyArray<RichLiveAgent>,
  ctx: LocalMachineContext
): TrayAgentPayload[] {
  const seen = new Set<string>();
  const rows: TrayAgentPayload[] = [];
  for (const agent of agents) {
    const id = (agent.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const loc = classifyAgentLocation(agent, ctx);
    const label = resolveCanonicalAgentName(agent);
    const explicitlyIdle =
      agent.busy === false || agent.activity_state === 'idle';
    const state: TrayAgentPayload['state'] =
      agent.state === 'fail'
        ? 'fail'
        : agent.needs_user === true ||
            agent.activity_state === 'waiting' ||
            agent.activity_state === 'waiting_user' ||
            agent.state === 'wait'
          ? 'wait'
          : explicitlyIdle
            ? 'idle'
            : agent.activity_state === 'working' ||
                agent.busy === true ||
                agent.state === 'work'
              ? 'work'
              : 'idle';
    const project =
      (agent.projectInfo?.name || agent.project || agent.device?.repo_key || '').trim() || null;
    const task =
      (agent.current_activity || agent.step || agent.summary || agent.task || '').trim() || null;
    const room_name = (agent.tandem?.room_name || agent.roomName || '').trim() || null;
    const owner_label = loc.isShared
      ? (agent.owner_label || agent.access?.owner_label || '').trim() || null
      : null;
    const right = loc.isShared
      ? (agent.access?.role || agent.access?.right || '').trim() || null
      : null;

    rows.push({
      id,
      label,
      category: loc.category,
      state,
      is_local: loc.isLocal,
      is_shared: loc.isShared,
      owner_label,
      right,
      machine_label: loc.isLocal || loc.isShared ? null : loc.machineLabel,
      project,
      task,
      room_name,
    });
  }

  rows.sort((a, b) => {
    const g = TRAY_GROUP_ORDER(a) - TRAY_GROUP_ORDER(b);
    if (g !== 0) return g;
    const st = TRAY_STATE_ORDER[a.state] - TRAY_STATE_ORDER[b.state];
    if (st !== 0) return st;
    return a.label.localeCompare(b.label);
  });

  return rows.slice(0, 40);
}

/**
 * React hook returning the current computer's LocalMachineContext, combining Rust `get_desktop_info`
 * (cached once) with the caller's live local session IDs.
 */
export function useLocalMachineContext(localSessionIds?: Iterable<string>): LocalMachineContext {
  const [identity, setIdentity] = useState<LocalMachineIdentity | null>(null);

  useEffect(() => {
    if (!isTauriEnvironment() || isPreviewRuntime()) return;
    let alive = true;
    void getLocalMachineIdentity().then((id) => {
      if (alive) setIdentity(id);
    });
    return () => {
      alive = false;
    };
  }, []);

  const sessionKey = useMemo(() => {
    if (!localSessionIds) return '';
    return Array.from(new Set(localSessionIds)).filter(Boolean).sort().join('\u0000');
  }, [localSessionIds]);

  return useMemo(
    () => buildLocalMachineContext(identity, sessionKey ? sessionKey.split('\u0000') : undefined),
    [identity, sessionKey]
  );
}
