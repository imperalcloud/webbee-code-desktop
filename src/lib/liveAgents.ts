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

export type LiveAgentCategory = GatewayAgentCategory;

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
  kind?: string;
  owner_id?: string;
  right?: string;
  scopes?: string[];
  restrictions?: string[];
  limits?: Record<string, unknown>;
}

/**
 * Rich live agent record extending the kit's OrchestraAgentSession with all SSoT fields
 * returned by GET /v1/agents/live-sessions.
 */
export interface RichLiveAgent extends OrchestraAgentSession {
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
  /** Structured pending consent / question payload from /v1/agents/live-sessions. */
  pending_consent?: Record<string, unknown> | null;
  question?: string;
  options?: string[];
  /** Live token/credit/step usage reported by gateway for cloud & remote sessions. */
  usage?: {
    credits?: number;
    tokens?: number;
    tokens_in?: number;
    cache?: number;
    tokens_out?: number;
    steps?: number;
    worked_ms?: number;
  };
}

export interface LocalMachineContext {
  localSessionIds: ReadonlySet<string>;
  localDeviceIds: ReadonlySet<string>;
  /** True when Desktop also discovered the local CLI/MCP public device_id from ~/.imperal/pop.json. */
  hasCliDeviceId?: boolean;
  localHostname: string | null;
  localDeviceName: string | null;
  localMachineIds?: ReadonlySet<string>;
}

export interface SessionLocationInfo {
  isLocal: boolean;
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
 * True ONLY when a live session row represents a resource shared FROM another account.
 * Never treats the user's own session (`access: { kind: 'own', right: 'owner', owner_id }`) as shared.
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
  const explicitCat = (session.category || '').toLowerCase().trim();
  if (explicitCat === 'shared') return true;
  const accessKind = (session.access?.kind || '').toLowerCase().trim();
  if (accessKind === 'shared' || accessKind === 'delegated' || accessKind === 'team') {
    return true;
  }
  if (accessKind === 'own' || accessKind === 'self' || accessKind === 'owner') {
    return false;
  }
  if ((session.share_id || '').trim()) return true;
  const right = (session.access?.right || '').toLowerCase().trim();
  if (right && right !== 'owner') {
    return Boolean((session.owner_id || session.access?.owner_id || '').trim());
  }
  return false;
}

/**
 * True when a live-sessions row is the user's own regular 1-on-1 Webbee chat
 * (desktop/web-panel/telegram/ios/mobile), rather than a standalone coding/terminal/MCP/tandem/shared agent.
 * Honors gateway's canonical `access.kind` so `access: { kind: 'own', right: 'owner' }` never turns a chat into a Cloud Agent.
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
      })
    | null
    | undefined
): boolean {
  if (!session) return false;
  if (session.tandem || isSharedLiveAgent(session)) return false;
  const category = resolveAgentCategory(session);
  if (category !== 'cloud') return false;
  return isPersonChat(session as Parameters<typeof isPersonChat>[0]);
}

const LOCAL_ELIGIBLE_CATEGORIES: ReadonlySet<LiveAgentCategory> = new Set([
  'desktop',
  'terminal',
  'mcp',
]);

/**
 * Pure SSoT classifier: determines whether an agent/session runs on THIS computer.
 *
 * Rules (canonical gateway + owner contract):
 * 1. session_id is in localSessionIds -> LOCAL.
 * 2. session.device.id is in localDeviceIds (Desktop device_id or local CLI/MCP device_id) -> LOCAL.
 * 3. category in ('desktop', 'terminal', 'mcp') AND host/machine matches this computer
 *    (and does not carry a known-foreign device.id) -> LOCAL.
 * 4. Truly cloud/shared/mobile/web/telegram/automation sessions -> CLOUD (false).
 * 5. desktop/terminal/mcp sessions with a foreign device.id or foreign host -> OTHER MACHINE (false -> Cloud with machine label).
 */
export function isSessionLocalToThisMachine(
  session: Partial<RichLiveAgent> & { id?: string; session_id?: string; kind?: string },
  ctx: LocalMachineContext
): boolean {
  const sid = (session.id || session.session_id || '').trim();
  if (sid && ctx.localSessionIds.has(sid)) {
    return true;
  }

  const devId = (session.device?.id || '').trim();
  if (devId && ctx.localDeviceIds.has(devId)) {
    return true;
  }

  const category = resolveAgentCategory(session);
  if (!LOCAL_ELIGIBLE_CATEGORIES.has(category)) {
    return false;
  }

  const sessMachineId = (session.machine_id || session.device?.machine_id || '').trim().toLowerCase();
  if (sessMachineId && ctx.localMachineIds && ctx.localMachineIds.has(sessMachineId)) {
    // Only trust machine_id match if device.id is not a known conflicting desktop/cli id
    if (!isForeignDeviceId(devId, ctx)) {
      return true;
    }
  }

  // If session carries a device.id that conflicts with our known local device IDs of the same class,
  // it belongs to another machine.
  if (isForeignDeviceId(devId, ctx)) {
    return false;
  }

  // Server-computed locality from Auth Gateway `viewer_device` headers (`X-Imperal-Device-Id`,
  // `X-Imperal-Machine-Id`, `X-Imperal-Host`, `X-Imperal-Device-Name`): trust positive local verdict
  // unless a foreign device_id contradicted it above.
  if (session.is_local_device === true || session.locality === 'local') {
    return true;
  }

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

  if (
    session.is_local_device === false ||
    session.locality === 'remote' ||
    session.locality === 'cloud'
  ) {
    return false;
  }

  return false;
}

function isForeignDeviceId(devId: string, ctx: LocalMachineContext): boolean {
  if (!devId || ctx.localDeviceIds.size === 0) return false;
  if (ctx.localDeviceIds.has(devId)) return false;
  // Desktop installation IDs start with `wdv2-`: if we have our desktop device_id and this is a different `wdv2-`,
  // it is guaranteed to be another Desktop installation.
  if (devId.startsWith('wdv2-')) {
    return Array.from(ctx.localDeviceIds).some((id) => id.startsWith('wdv2-'));
  }
  // If we ALSO know this machine's CLI/MCP public device_id (from ~/.imperal/pop.json), then any other
  // non-matching device_id belongs to a different machine.
  if (ctx.hasCliDeviceId) {
    return true;
  }
  return false;
}

/** Classify a session into local vs cloud vs other-machine with a human-readable machine label. */
export function classifyAgentLocation(
  session: Partial<RichLiveAgent> & { id?: string; session_id?: string; kind?: string },
  ctx: LocalMachineContext
): SessionLocationInfo {
  const category = resolveAgentCategory(session);
  const isLocal = isSessionLocalToThisMachine(session, ctx);
  if (isLocal) {
    return {
      isLocal: true,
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
    isLocal: false,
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
  if (access?.right) {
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
  };
}

/** Exact payload shape expected by Rust `tray::tray_set_agents_state`. */
export interface TrayAgentPayload {
  id: string;
  label: string;
  category: LiveAgentCategory;
  state: 'work' | 'wait' | 'fail' | 'idle';
  is_local: boolean;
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

/**
 * Build a deduplicated, deterministically sorted list of live agents for the native OS system tray.
 * Each session appears ONCE — either local (is_local=true) or cloud/other-machine (is_local=false).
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
    const label = (
      (agent as { label?: string }).label ||
      agent.name ||
      agent.title ||
      id
    ).trim();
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

    rows.push({
      id,
      label,
      category: loc.category,
      state,
      is_local: loc.isLocal,
      machine_label: loc.isLocal ? null : loc.machineLabel,
      project,
      task,
      room_name,
    });
  }

  rows.sort((a, b) => {
    if (a.is_local !== b.is_local) return a.is_local ? -1 : 1;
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
