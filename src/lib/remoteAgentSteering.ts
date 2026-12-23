/**
 * Pure SSoT helper for deciding whether the conversation currently open in
 * ConversationsView is an external / remote / cloud / CLI / MCP agent that the
 * user is observing (and can steer via POST /v1/agents/{id}/poke) rather than
 * a regular 1-on-1 Webbee chat.
 */
import type { ConfirmationGate, ConversationSummary } from '@imperal/ui-kit/work';
import { agentDisplayName, agentWhere, gateOptions, isPersonChat } from '@imperal/ui-kit/work';
import { classifyConversationChannel } from './channelGroups';
import {
  classifyAgentLocation,
  resolveAgentCategory,
  type LiveAgentCategory,
  type LocalMachineContext,
  type RichLiveAgent,
  type SessionLocationInfo,
} from './liveAgents';
import { agentCloudId, type AgentSessionRuntimeState } from '../features/conversations/agentSessionsStore';

export interface ObservedRemoteAgent {
  sessionId: string;
  name: string;
  state: RichLiveAgent['state'];
  category: LiveAgentCategory;
  location: SessionLocationInfo;
  whereLabel: string;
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
  isLive: boolean;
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
    const category = resolveAgentCategory(agent);
    if (category === 'cloud' && isPersonChat(agent) && !agent.tandem && !agent.access) {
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
  const title = (
    liveAgent?.name ||
    liveAgent?.title ||
    (liveAgent ? agentDisplayName(liveAgent) : '') ||
    agentId
  ).trim();
  const updatedMs =
    typeof liveAgent?.updatedAt === 'number' && Number.isFinite(liveAgent.updatedAt)
      ? liveAgent.updatedAt > 1e12
        ? liveAgent.updatedAt
        : liveAgent.updatedAt * 1000
      : Date.now();
  return {
    id: liveAgent?.id || agentId,
    title,
    room_id: '',
    room_name: '',
    surface,
    updated_at: new Date(updatedMs).toISOString(),
    message_count: 0,
  };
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
  pendingConfirmations: readonly ConfirmationGate[] = []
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
    const rawConsent = (matchedLive as unknown as Record<string, unknown>).pending_consent as
      | Record<string, unknown>
      | null
      | undefined;
    const pendingGate = matchPendingGateForAgent(matchedLive.id, pendingConfirmations, rawConsent);
    const consentInfo = extractConsentStrings(rawConsent);
    const gateOpts = pendingGate ? gateOptions(pendingGate) : [];
    const options = gateOpts.length > 0 ? gateOpts : consentInfo.options;
    const needText = (matchedLive.need || '').trim();
    const gateQuestion = pendingGate
      ? String(
          pendingGate.summary ||
            (pendingGate.params as Record<string, unknown> | undefined)?.question ||
            (pendingGate.params as Record<string, unknown> | undefined)?.summary ||
            pendingGate.action ||
            ''
        ).trim()
      : '';
    const question = gateQuestion || needText || consentInfo.question;
    const waitingFor: ObservedRemoteAgent['waitingFor'] = pendingGate
      ? 'you'
      : state === 'wait' || Boolean(question)
        ? 'other_or_reply'
        : null;
    return {
      sessionId: matchedLive.id,
      name: (
        matchedLive.name ||
        matchedLive.title ||
        agentDisplayName(matchedLive) ||
        selectedConv.title ||
        matchedLive.id
      ).trim(),
      state: pendingGate ? 'wait' : state,
      category: location.category,
      location,
      whereLabel,
      task: (matchedLive.task || '').trim(),
      step: (matchedLive.current_activity || matchedLive.step || matchedLive.summary || '').trim(),
      need: needText,
      question,
      options,
      pendingGate,
      waitingFor,
      canReply: matchedLive.actions?.can_reply !== false,
      canPoke: matchedLive.actions?.can_poke ?? matchedLive.can_poke ?? state !== 'work',
      isLive: true,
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
    return {
      sessionId: convId,
      name: (selectedConv.title || convId).trim(),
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
      canReply: true,
      canPoke: true,
      isLive: false,
    };
  }

  return null;
}
