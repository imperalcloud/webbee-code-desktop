/**
 * Pure SSoT helper for deciding whether the conversation currently open in
 * ConversationsView is an external / remote / cloud / CLI / MCP agent that the
 * user is observing (and can steer via POST /v1/agents/{id}/poke) rather than
 * a regular 1-on-1 Webbee chat.
 */
import type { CloudShareRecord, ConfirmationGate, ConversationSummary } from '@imperal/ui-kit/work';
import { agentDisplayName, agentWhere, gateOptions } from '@imperal/ui-kit/work';
import { classifyConversationChannel } from './channelGroups';
import {
  classifyAgentLocation,
  isPersonalWebbeeChat,
  isSharedLiveAgent,
  resolveAgentCategory,
  resolveCanonicalAgentName,
  type LiveAgentCategory,
  type LocalMachineContext,
  type RichLiveAgent,
  type SessionLocationInfo,
} from './liveAgents';
import { getPendingAgentRename } from './localFirstSync';
import { hasAccessCapability, isAccessSharedIn, parseResourceAccess } from './accessContract';
import { agentCloudId, type AgentSessionRuntimeState } from '../features/conversations/agentSessionsStore';
import { extractLiveAgentThought } from '../features/verification/verificationApi';

export interface ObservedRemoteAgent {
  sessionId: string;
  name: string;
  state: RichLiveAgent['state'];
  category: LiveAgentCategory;
  location: SessionLocationInfo;
  whereLabel: string;
  /** Canonical project_id where the agent is working, if known (forwarded to POST /v1/agents/{id}/poke). */
  projectId?: string;
  /** Project / repo name where the agent is working, if known. */
  projectName?: string;
  /** Machine / host name where the agent runs, if known. */
  machineName?: string;
  /** Client tool / surface (e.g. Claude Code, Cursor, Webbee CLI, Cloud). */
  clientName?: string;
  /** Working directory path on the agent's machine, if known. */
  cwd?: string;
  /** Orchestra / tandem room name, if part of a room. */
  roomName?: string;
  /** Orchestra / tandem room id & role reported by gateway. */
  roomId?: string;
  roomRole?: string;
  /** Authoritative cloud mode & model tier for cross-device composer sync. */
  mode?: string;
  modelTier?: string;
  workingModel?: string;
  /** Canonical server-side access object for composer permissions. */
  access?: RichLiveAgent['access'];
  /** Canonical live thought stream (never a checklist/plan bullet). */
  currentThought?: string;
  task: string;
  step: string;
  need: string;
  /** Resolved human-readable question or action the agent is waiting on. */
  question: string;
  /** Real answer options provided by a matching ConfirmationGate or pending_consent (never fabricated). */
  options: string[];
  /** Matching active confirmation gate addressed to the current user (GET /v1/confirmations/active). */
  pendingGate: ConfirmationGate | null;
  /** Whether the agent is explicitly waiting on the current user ('you') vs a free reply / another participant. */
  waitingFor: 'you' | 'other_or_reply' | null;
  canReply: boolean;
  canPoke: boolean;
  /** Whether the current user holds canonical `approve` capability (owner / manage / decide) on this agent. */
  canApprove: boolean;
  isLive: boolean;
  /** True when observing an agent shared from another account (gateway forbids cross-account poke/steer). */
  isSharedFromOther?: boolean;
  /** Access right granted on this shared agent (view / work / decide / manage). */
  shareRight?: string;
  /** Owner user id / human-readable label for shared remote agents/conversations (passed as ?owner_id= when reading messages). */
  ownerId?: string;
  ownerLabel?: string;
  /** Last activity epoch ms, if reported. */
  updatedAtMs?: number;
  /** Progress percentage or done/all counters, if reported. */
  progress?: number;
  done?: number;
  all?: number;
  /** Live usage metrics reported by gateway for this remote/cloud session. */
  usage?: RichLiveAgent['usage'];
}

export function isNonAgentSharedLiveEntry(agent: RichLiveAgent): boolean {
  if (!isSharedLiveAgent(agent)) return false;
  const explicitResourceType = (agent.resource_type || '').trim().toLowerCase();
  if (
    explicitResourceType === 'project' ||
    explicitResourceType === 'conversation' ||
    explicitResourceType === 'account' ||
    explicitResourceType === 'file'
  ) {
    return true;
  }
  const sid = (agent.id || '').trim();
  const pid = (agent.project_id || '').trim();
  const via = (agent.shared_via || agent.access?.via || '').trim().toLowerCase();
  if (via === 'project' && pid && sid && sid !== pid) {
    return false;
  }
  const rtype = (
    (typeof agent.limits?.resource_type === 'string' ? agent.limits.resource_type : '') ||
    (typeof agent.access?.limits?.resource_type === 'string' ? agent.access.limits.resource_type : '') ||
    agent.surface ||
    ''
  )
    .trim()
    .toLowerCase();
  return rtype === 'project' || rtype === 'conversation' || rtype === 'account' || rtype === 'file';
}

function idMatches(candidate: string | null | undefined, target: string, tail: string): boolean {
  const c = (candidate || '').trim();
  if (!c) return false;
  if (c === target) return true;
  if (tail.length >= 8 && c.endsWith(tail)) return true;
  return false;
}

/**
 * Matches an active ConfirmationGate (addressed to the current user from /v1/confirmations/active)
 * to a specific agent session id or its embedded pending_consent record.
 */
export function matchPendingGateForAgent(
  sessionId: string,
  pendingConfirmations: readonly ConfirmationGate[],
  pendingConsent?: Record<string, unknown> | null
): ConfirmationGate | null {
  if (!pendingConfirmations.length) return null;
  const sid = sessionId.trim();
  const tail = sid.split('-').pop() || sid;
  const consentId =
    pendingConsent && typeof pendingConsent.confirmation_id === 'string'
      ? pendingConsent.confirmation_id.trim()
      : '';

  for (const gate of pendingConfirmations) {
    if (consentId && gate.confirmation_id === consentId) return gate;
    const p = (gate.params || {}) as Record<string, unknown>;
    const candidates = [
      p.session_id,
      p.conversation_id,
      p.agent_id,
      p.agent_session_id,
      p.target_session,
      p.run_id,
    ];
    if (candidates.some((c) => typeof c === 'string' && idMatches(c, sid, tail))) {
      return gate;
    }
  }
  return null;
}

/**
 * Returns only those pending ConfirmationGates that are NOT already represented inside
 * any visible agent card (Home or Activity Hub), preventing duplicate question/approval cards.
 */
export function filterUnhandledConfirmations(
  agents: ReadonlyArray<Pick<RichLiveAgent, 'id' | 'pending_consent'>>,
  pendingConfirmations: readonly ConfirmationGate[]
): ConfirmationGate[] {
  if (!pendingConfirmations.length || !agents.length) {
    return [...pendingConfirmations];
  }
  const handledGateIds = new Set<string>();
  for (const agent of agents) {
    if (!agent?.id) continue;
    const rawConsent = (agent.pending_consent ??
      (agent as unknown as Record<string, unknown>).pending_consent) as
      | Record<string, unknown>
      | null
      | undefined;
    const matched = matchPendingGateForAgent(agent.id, pendingConfirmations, rawConsent);
    if (matched?.confirmation_id) {
      handledGateIds.add(matched.confirmation_id);
    }
  }
  if (handledGateIds.size === 0) return [...pendingConfirmations];
  return pendingConfirmations.filter((gate) => !handledGateIds.has(gate.confirmation_id));
}

function extractConsentStrings(raw: unknown): { question: string; options: string[] } {
  if (!raw || typeof raw !== 'object') return { question: '', options: [] };
  const rec = raw as Record<string, unknown>;
  const question = String(rec.question || rec.summary || rec.prompt || rec.tool || '').trim();
  const options = Array.isArray(rec.options)
    ? rec.options
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            const o = item as Record<string, unknown>;
            return String(o.label || o.title || o.value || '').trim();
          }
          return '';
        })
        .filter(Boolean)
    : [];
  return { question, options };
}

/**
 * Resolves a live agent record by id (exact or >=8-char tail) while excluding
 * personal 1-on-1 Webbee chats.
 */
export function findLiveRemoteAgent(
  id: string | null | undefined,
  liveAgents: readonly RichLiveAgent[]
): RichLiveAgent | null {
  const trimmed = (id || '').trim();
  if (!trimmed) return null;
  const tail = trimmed.split('-').pop() || trimmed;
  for (const agent of liveAgents) {
    if (!idMatches(agent.id, trimmed, tail)) continue;
    // Never hijack shared projects / shared ordinary conversations as remote agents
    if (isNonAgentSharedLiveEntry(agent)) continue;
    if (isPersonalWebbeeChat(agent)) {
      continue;
    }
    return agent;
  }
  return null;
}

/**
 * Builds a synthetic conversation summary so clicking any remote/live agent
 * opens its thread directly in ConversationsView instead of redirecting to Agent Room.
 */
export function buildSyntheticAgentConversation(
  agentId: string,
  liveAgent: RichLiveAgent | null
): ConversationSummary {
  const category = liveAgent
    ? resolveAgentCategory(liveAgent)
    : agentId.startsWith('mcp-')
      ? 'mcp'
      : 'cloud';
  const surface =
    liveAgent?.surface ||
    (category === 'terminal' ? 'terminal' : category === 'mcp' ? 'mcp' : 'agent');
  const title = resolveCanonicalAgentName(liveAgent, {
    pendingLabel: getPendingAgentRename(liveAgent?.id, agentId),
    conversationTitle: liveAgent ? agentDisplayName(liveAgent) : null,
    fallbackId: agentId,
  });
  const updatedMs =
    typeof liveAgent?.updatedAt === 'number' && Number.isFinite(liveAgent.updatedAt)
      ? liveAgent.updatedAt > 1e12
        ? liveAgent.updatedAt
        : liveAgent.updatedAt * 1000
      : Date.now();
  const resolvedOwnerId = (liveAgent?.owner_id || liveAgent?.access?.owner_id || '').trim() || undefined;
  const resolvedOwnerLabel =
    (liveAgent?.owner_label || liveAgent?.access?.owner_label || '').trim() || undefined;
  const resolvedProjectId = (liveAgent?.project_id || '').trim() || undefined;
  return {
    id: liveAgent?.id || agentId,
    title,
    room_id: '',
    room_name: '',
    surface,
    updated_at: new Date(updatedMs).toISOString(),
    message_count: 0,
    ...(resolvedProjectId ? { project_id: resolvedProjectId } : {}),
    ...(resolvedOwnerId ? { owner_id: resolvedOwnerId } : {}),
    ...(resolvedOwnerLabel ? { owner_label: resolvedOwnerLabel } : {}),
    ...(liveAgent?.access ? { access: liveAgent.access } : {}),
  } as ConversationSummary;
}

/**
 * Determines whether `selectedConv` is an observed external/remote/cloud/CLI/MCP agent
 * whose regular prompt composer should be replaced by RemoteAgentSteeringBar.
 */
export function resolveObservedRemoteAgent(
  selectedConv: ConversationSummary | null,
  liveAgents: readonly RichLiveAgent[],
  localCtx: LocalMachineContext,
  localDesktopSessions: readonly AgentSessionRuntimeState[] = [],
  pendingConfirmations: readonly ConfirmationGate[] = [],
  shares: readonly CloudShareRecord[] = []
): ObservedRemoteAgent | null {
  if (!selectedConv?.id) return null;
  const convId = selectedConv.id.trim();
  if (!convId) return null;
  const tail = convId.split('-').pop() || convId;

  // Never treat a conversation belonging to an open local Desktop agent tab as external.
  for (const s of localDesktopSessions) {
    const ids = [s.id, s.remoteSessionId, s.activeRunId, s.conversationId, agentCloudId(s)];
    if (ids.some((candidate) => idMatches(candidate, convId, tail))) {
      return null;
    }
  }

  const matchedLive = findLiveRemoteAgent(convId, liveAgents);
  if (matchedLive) {
    const location = classifyAgentLocation(matchedLive, localCtx);
    const whereLabel = (
      location.machineLabel ||
      agentWhere(matchedLive) ||
      matchedLive.location_label ||
      ''
    ).trim();
    const state =
      matchedLive.state === 'work' || matchedLive.state === 'wait' || matchedLive.state === 'fail'
        ? matchedLive.state
        : 'idle';
    const rawConsent = (matchedLive.pending_consent ??
      (matchedLive as unknown as Record<string, unknown>).pending_consent) as
      | Record<string, unknown>
      | null
      | undefined;
    const pendingGate = matchPendingGateForAgent(matchedLive.id, pendingConfirmations, rawConsent);
    const consentInfo = extractConsentStrings(rawConsent);
    const gateOpts = pendingGate ? gateOptions(pendingGate) : [];
    const pq = matchedLive.live_activity?.pending_question;
    const pqOpts = Array.isArray(pq?.options) ? pq.options.filter(Boolean) : [];
    const liveOpts = Array.isArray(matchedLive.options) ? matchedLive.options.filter(Boolean) : [];
    const options =
      pqOpts.length > 0
        ? pqOpts
        : gateOpts.length > 0
          ? gateOpts
          : liveOpts.length > 0
            ? liveOpts
            : consentInfo.options;
    const needText = (matchedLive.need || '').trim();
    const pqQuestion = (pq?.question || pq?.summary || '').trim();
    const liveQuestion = (matchedLive.question || '').trim();
    const gateQuestion = pendingGate
      ? String(
          pendingGate.summary ||
            (pendingGate.params as Record<string, unknown> | undefined)?.question ||
            (pendingGate.params as Record<string, unknown> | undefined)?.summary ||
            pendingGate.action ||
            ''
        ).trim()
      : '';
    const question = pqQuestion || gateQuestion || liveQuestion || needText || consentInfo.question;
    const currentThought = extractLiveAgentThought(matchedLive);
    const waitingFor: ObservedRemoteAgent['waitingFor'] = pendingGate
      ? 'you'
      : state === 'wait' || Boolean(question)
        ? 'other_or_reply'
        : null;
    const incomingShare = shares.find(
      (s) =>
        s.direction === 'incoming' &&
        !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
        ((matchedLive.share_id && s.id === matchedLive.share_id) ||
          (s.resource_type === 'agent' && s.resource_id === matchedLive.id))
    );
    const convOwnerId = (selectedConv as unknown as { owner_id?: string }).owner_id;
    const isSharedFromOther = Boolean(isSharedLiveAgent(matchedLive) || incomingShare);
    const ownerId = isSharedFromOther
      ? (matchedLive.owner_id || matchedLive.access?.owner_id || incomingShare?.granted_by || convOwnerId || '').trim() ||
        undefined
      : undefined;
    const ownerLabel = isSharedFromOther
      ? (matchedLive.owner_label || incomingShare?.granted_by_label || '').trim() || undefined
      : undefined;
    const shareRight = isSharedFromOther
      ? (matchedLive.access?.right || incomingShare?.right || '').trim() || undefined
      : undefined;
    const resolvedName = resolveCanonicalAgentName(matchedLive, {
      pendingLabel: getPendingAgentRename(matchedLive.id, convId),
      conversationTitle: selectedConv.title || agentDisplayName(matchedLive) || null,
      shareResourceLabel: incomingShare?.resource_label ?? null,
      fallbackId: matchedLive.id,
    });
    const projectId = (matchedLive.project_id || '').trim() || undefined;
    const projectName = (matchedLive.projectInfo?.name || matchedLive.project || '').trim() || undefined;
    const machineName =
      (matchedLive.device?.name || matchedLive.device?.host || location.machineLabel || '').trim() || undefined;
    const clientName = (matchedLive.device?.client || '').trim() || undefined;
    const cwd = (matchedLive.projectInfo?.cwd || matchedLive.device?.cwd || '').trim() || undefined;
    const roomName = (matchedLive.tandem?.room_name || matchedLive.roomName || '').trim() || undefined;
    const roomId = (matchedLive.tandem?.room_id || '').trim() || undefined;
    const roomRole = (matchedLive.tandem?.role || '').trim() || undefined;
    const liveMode = (matchedLive.mode || '').trim() || undefined;
    const liveModelTier = (matchedLive.model_tier || '').trim() || undefined;
    const liveWorkingModel = (matchedLive.working_model || '').trim() || undefined;
    const updatedRaw = matchedLive.moved_at ?? matchedLive.updatedAt;
    const updatedAtMs =
      typeof updatedRaw === 'number' && Number.isFinite(updatedRaw) && updatedRaw > 0
        ? updatedRaw > 1e12
          ? updatedRaw
          : updatedRaw * 1000
        : undefined;
    // Honor canonical Coworking v2 access.capabilities (steer/poke/approve) first, falling back to explicit actions.
    const hasCanonicalAccess = Boolean(matchedLive.access);
    const accessCanSteer =
      hasAccessCapability(matchedLive.access, 'steer') ||
      hasAccessCapability(matchedLive.access, 'poke');
    const accessCanApprove = hasAccessCapability(matchedLive.access, 'approve', false);
    const canReply = isSharedFromOther
      ? hasCanonicalAccess
        ? accessCanSteer
        : matchedLive.actions?.can_reply === true
      : matchedLive.actions?.can_reply !== false;
    const canPoke = isSharedFromOther
      ? hasCanonicalAccess
        ? accessCanSteer
        : matchedLive.actions?.can_poke === true
      : matchedLive.actions?.can_poke ?? matchedLive.can_poke ?? state !== 'work';
    const canApprove = isSharedFromOther
      ? hasCanonicalAccess
        ? accessCanApprove
        : shareRight === 'decide' || shareRight === 'manage' || shareRight === 'owner'
      : true;

    return {
      sessionId: matchedLive.id,
      name: resolvedName,
      state: pendingGate ? 'wait' : state,
      category: location.category,
      location,
      whereLabel,
      ...(projectId ? { projectId } : {}),
      ...(projectName ? { projectName } : {}),
      ...(machineName ? { machineName } : {}),
      ...(clientName ? { clientName } : {}),
      ...(cwd ? { cwd } : {}),
      ...(roomName ? { roomName } : {}),
      ...(roomId ? { roomId } : {}),
      ...(roomRole ? { roomRole } : {}),
      ...(liveMode ? { mode: liveMode } : {}),
      ...(liveModelTier ? { modelTier: liveModelTier } : {}),
      ...(liveWorkingModel ? { workingModel: liveWorkingModel } : {}),
      ...(matchedLive.access ? { access: matchedLive.access } : {}),
      ...(currentThought ? { currentThought } : {}),
      task: (matchedLive.task || '').trim(),
      step: (currentThought || matchedLive.current_activity || matchedLive.summary || '').trim(),
      need: needText,
      question,
      options,
      pendingGate,
      waitingFor,
      canReply,
      canPoke,
      canApprove,
      isLive: true,
      ...(isSharedFromOther ? { isSharedFromOther: true } : {}),
      ...(shareRight ? { shareRight } : {}),
      ...(ownerId ? { ownerId } : {}),
      ...(ownerLabel ? { ownerLabel } : {}),
      ...(updatedAtMs ? { updatedAtMs } : {}),
      ...(typeof matchedLive.progress === 'number' ? { progress: matchedLive.progress } : {}),
      ...(typeof matchedLive.done === 'number' ? { done: matchedLive.done } : {}),
      ...(typeof matchedLive.all === 'number' ? { all: matchedLive.all } : {}),
      ...(matchedLive.usage ? { usage: matchedLive.usage } : {}),
    };
  }

  // Fallback for historical/offline external agent threads (terminal CLI or MCP/external agent).
  const ch = classifyConversationChannel(
    selectedConv as Partial<ConversationSummary> & Record<string, unknown>
  );
  if (ch.kind === 'agents' || ch.kind === 'terminal') {
    const category: LiveAgentCategory = ch.kind === 'terminal' ? 'terminal' : 'mcp';
    const synthetic: Partial<RichLiveAgent> = {
      id: convId,
      surface: selectedConv.surface || (category === 'terminal' ? 'terminal' : 'mcp'),
      category,
    };
    const location = classifyAgentLocation(synthetic, localCtx);
    const pendingGate = matchPendingGateForAgent(convId, pendingConfirmations);
    const gateOpts = pendingGate ? gateOptions(pendingGate) : [];
    const question = pendingGate
      ? String(pendingGate.summary || pendingGate.action || '').trim()
      : '';
    const convOwnerId = ((selectedConv as unknown as { owner_id?: string }).owner_id || '').trim() || undefined;
    const convAccess = parseResourceAccess(selectedConv);
    const offlineShared = Boolean(convAccess && isAccessSharedIn(convAccess));
    const offlineCanReply = offlineShared
      ? hasAccessCapability(convAccess, 'steer', false) || hasAccessCapability(convAccess, 'poke', false)
      : true;
    const offlineCanApprove = offlineShared
      ? hasAccessCapability(convAccess, 'approve', false)
      : true;
    return {
      sessionId: convId,
      name: resolveCanonicalAgentName(null, {
        pendingLabel: getPendingAgentRename(convId),
        conversationTitle: selectedConv.title,
        fallbackId: convId,
      }),
      state: pendingGate ? 'wait' : 'idle',
      category,
      location,
      whereLabel: ch.name,
      task: '',
      step: '',
      need: '',
      question,
      options: gateOpts,
      pendingGate,
      waitingFor: pendingGate ? 'you' : null,
      canReply: offlineCanReply,
      canPoke: offlineCanReply,
      canApprove: offlineCanApprove,
      isLive: false,
      ...(offlineShared ? { isSharedFromOther: true, shareRight: convAccess?.right } : {}),
      ...(convOwnerId ? { ownerId: convOwnerId } : {}),
    };
  }

  return null;
}

/**
 * Pure SSoT decision: determines whether sending a message from Desktop should
 * run natively through the local Desktop agent engine (providing uniform OS/folder
 * capabilities for both new dialogs and existing own cloud chats from web-panel/mobile),
 * while keeping shared-in cross-account threads and observed remote agents on their routes.
 */
export function shouldAutoUpgradeChatToNativeDesktop(input: {
  enableLocalCoding: boolean;
  isOnline: boolean;
  isResend?: boolean;
  observedRemoteAgent?: ObservedRemoteAgent | null;
  isSharedViewOnly?: boolean;
  isSharedIn?: boolean;
}): boolean {
  if (!input.enableLocalCoding) return false;
  if (!input.isOnline) return false;
  if (input.isResend) return false;
  if (input.observedRemoteAgent) return false;
  if (input.isSharedViewOnly) return false;
  if (input.isSharedIn) return false;
  return true;
}

/**
 * Determines whether a currently selected conversation that is absent from
 * `/v1/conversations` list sync should still be preserved (not evicted to null).
 *
 * Keeps:
 * - local instant drafts (`draft-*`)
 * - explicit agent room threads (`surface === 'agent'` / `room_id === 'agents'`)
 * - cross-account shared threads (`owner_id` differs from current user)
 * - active remote/CLI/MCP/cloud agent threads (same owner on another device or live agent)
 */
export function shouldPreserveSelectedConversationOnListSync(input: {
  selected: ConversationSummary;
  currentUserId?: string | null;
  liveAgents?: RichLiveAgent[];
  isDraft?: boolean;
}): boolean {
  const { selected, currentUserId, liveAgents = [], isDraft = false } = input;
  if (isDraft) return true;
  if (selected.surface === 'agent' || selected.room_id === 'agents') return true;

  const myId = (currentUserId || '').trim();
  const selMeta = selected as unknown as {
    owner_id?: string;
    access?: { owner_id?: string };
  };
  const selOwner = (selMeta.owner_id || selMeta.access?.owner_id || '').trim();
  if (selOwner && myId && selOwner !== myId) return true;

  const ch = classifyConversationChannel(selected as Partial<ConversationSummary> & Record<string, unknown>);
  if (
    ch.kind === 'terminal' ||
    ch.kind === 'agents' ||
    selected.surface === 'terminal' ||
    selected.surface === 'mcp'
  ) {
    return true;
  }

  const liveMatch = findLiveRemoteAgent(selected.id, liveAgents);
  if (liveMatch) return true;

  return false;
}
