import React, { useMemo, useState } from 'react';
import {
  Activity,
  Brain,
  Check,
  Clock,
  Cloud,
  FolderGit2,
  GitBranch,
  HelpCircle,
  Laptop,
  Loader2,
  MessageSquare,
  Send,
  Server,
  ShieldCheck,
  Terminal,
  UserRound,
  Wrench,
  X,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import {
  HomeSectionLabel,
  agentDisplayName,
  agentWhere,
  needsDeviceRelease,
  type ConfirmationGate,
  type DecisionRequestOptions,
  type GateDecision,
  type CloudShareRecord,
} from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../features/conversations/agentSessionsStore';
import { agentCloudId } from '../features/conversations/agentSessionsStore';
import {
  hasAccessCapability,
  isAccessSharedIn,
  parseResourceAccess,
} from '../lib/accessContract';
import { getPendingAgentRename } from '../lib/localFirstSync';
import {
  classifyAgentLocation,
  isPersonalWebbeeChat,
  isSharedLiveAgent,
  resolveAgentCategory,
  resolveCanonicalAgentName,
  type LiveAgentCategory,
  type LiveAgentUsage,
  type LocalMachineContext,
  type RichLiveAgent,
} from '../lib/liveAgents';
import {
  computeAgentSessionMetrics,
  extractUsageFallbackFromObject,
  formatCompactCredits,
  formatCompactTokens,
  getPersistedSessionUsage,
  mergeSessionUsageFallbacks,
  recordPersistedSessionUsage,
} from '../lib/sessionMetrics';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';
import { sendToAgent } from './AgentReplyBox';
import { categoryIcon, categoryLabel } from './LiveAgentCard';
import { matchPendingGateForAgent } from '../lib/remoteAgentSteering';
import {
  extractLiveAgentThought,
  isPlanOrChecklistLine,
} from '../features/verification/verificationApi';

export interface HomeActiveAgentQuestion {
  kind: 'consent' | 'question';
  reqId?: string;
  text: string;
  options: string[];
  pendingGate?: ConfirmationGate;
  localConfirmTool?: string;
}

export interface HomeActiveAgentCardModel {
  id: string;
  sessionId: string;
  localSessionId?: string;
  source: 'local' | 'remote';
  name: string;
  category: LiveAgentCategory;
  state: 'work' | 'wait' | 'fail' | 'idle';
  deviceLabel: string;
  isLocalDevice: boolean;
  clientName?: string;
  projectName?: string;
  projectId?: string;
  cwd?: string;
  roomName?: string;
  isShared: boolean;
  ownerId?: string;
  ownerLabel?: string;
  shareRight?: string;
  task?: string;
  currentThought?: string;
  liveCommentary?: string;
  currentTool?: string;
  currentToolSummary?: string;
  lastGit?: string;
  lastReply?: string;
  updatedAtMs?: number;
  usage?: {
    steps: number;
    tokens: number;
    credits: number;
  };
  pendingQuestion?: HomeActiveAgentQuestion;
  canReply: boolean;
  canApprove: boolean;
}

export interface BuildHomeActiveAgentCardsInput {
  localSessions: AgentSessionRuntimeState[];
  liveAgents: RichLiveAgent[];
  localMachineCtx: LocalMachineContext;
  pendingConfirmations?: ConfirmationGate[];
  cloudShares?: CloudShareRecord[];
  projectAgentIds?: ReadonlySet<string>;
  nowMs?: number;
}

export interface HomeActiveAgentsSectionProps {
  cards: HomeActiveAgentCardModel[];
  busyGateId?: string | null;
  canReleaseHere?: boolean;
  onOpenCard: (card: HomeActiveAgentCardModel) => void;
  onReplyLocal?: (localSessionId: string, text: string) => Promise<void> | void;
  onRespondLocalConfirm?: (localSessionId: string, reply: 'yes' | 'no') => Promise<void> | void;
  onDecideConfirmation?: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{
    ok: boolean;
    panelOnly?: boolean;
    alreadyResolved?: boolean;
    error?: string;
  }>;
  onAfterAction?: () => void;
}

function toTimestampMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return v > 1e12 ? v : v * 1000;
  }
  if (typeof v === 'string' && v.trim()) {
    const parsed = Date.parse(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeText(v: unknown, maxLen = 280): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function extractLocalGitSignal(session: AgentSessionRuntimeState): string | undefined {
  for (let i = session.timeline.length - 1; i >= 0; i -= 1) {
    const item = session.timeline[i];
    if (!item) continue;
    const text = (item.text || '').trim();
    const detail = (item.details || '').trim();
    const joined = `${text} ${detail}`;
    if (
      item.kind === 'tool' &&
      /\bgit\s+(status|diff|commit|push|pull|checkout|branch|log|merge|rebase|add|tag)\b/i.test(joined)
    ) {
      return normalizeText(detail || text, 160);
    }
    if (
      item.kind === 'status' &&
      /\b(git|commit|pushed|branch|diff|staged)\b/i.test(joined)
    ) {
      return normalizeText(text, 160);
    }
  }
  return undefined;
}

function normalizeQuestionText(v: unknown, maxLen = 2400): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function extractOptionsFromGate(gate?: ConfirmationGate | null): string[] {
  if (!gate?.params || typeof gate.params !== 'object') return [];
  const raw = (gate.params as Record<string, unknown>).options;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object') {
        const o = entry as Record<string, unknown>;
        return String(o.label || o.title || o.value || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

function extractUsageSummary(usage?: LiveAgentUsage): HomeActiveAgentCardModel['usage'] {
  if (!usage) return undefined;
  const steps = Math.max(0, Math.round(usage.steps ?? usage.tool_calls ?? 0));
  const tokens = Math.max(
    0,
    Math.round(
      usage.tokens ??
        (usage.tokens_in ?? 0) + (usage.cache ?? 0) + (usage.cache_write ?? 0) + (usage.tokens_out ?? 0)
    )
  );
  const credits = Math.max(0, Number(usage.credits ?? 0));
  if (steps === 0 && tokens === 0 && credits === 0) return undefined;
  return { steps, tokens, credits };
}

function formatRelativeTime(tsMs?: number, nowMs = Date.now()): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 45) return tx('remoteSteering.just_now');
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

/**
 * Pure SSoT builder for Home Screen Active Agent cards.
 * Combines running/waiting local Desktop agent sessions with live remote/terminal/MCP/Claude/cloud/shared
 * agents from GET /v1/agents/live-sessions (deduplicated, excluding personal Webbee chats).
 */
export function buildHomeActiveAgentCards(
  input: BuildHomeActiveAgentCardsInput
): HomeActiveAgentCardModel[] {
  const {
    localSessions,
    liveAgents,
    localMachineCtx,
    pendingConfirmations = [],
    cloudShares = [],
    projectAgentIds,
    nowMs = Date.now(),
  } = input;

  const cards: HomeActiveAgentCardModel[] = [];
  const localCloudIds = new Set<string>();
  const localDeviceFallback =
    localMachineCtx.localDeviceName ||
    localMachineCtx.localHostname ||
    tx('remoteSteering.local_machine');

  for (const sess of localSessions) {
    const cid = agentCloudId(sess);
    if (cid) localCloudIds.add(cid);
    if (projectAgentIds && !projectAgentIds.has(sess.id) && !(cid && projectAgentIds.has(cid))) {
      continue;
    }
    const isWaiting = Boolean(sess.pendingConfirm);
    const isWorking = Boolean(sess.running);
    if (!isWaiting && !isWorking) continue;

    const latestReasoning = [...sess.timeline]
      .reverse()
      .find((i) => i.kind === 'thinking' && (i.text || '').trim() && !isPlanOrChecklistLine(i.text));
    const latestCommentary = [...sess.timeline]
      .reverse()
      .find((i) => (i.kind === 'guide' || i.kind === 'status') && (i.text || '').trim() && !isPlanOrChecklistLine(i.text));
    const latestTool = [...sess.timeline].reverse().find((i) => i.kind === 'tool');
    const latestAnswer = [...sess.timeline]
      .reverse()
      .find((i) => i.kind === 'assistant');
    const latestUser = [...sess.timeline].reverse().find((i) => i.kind === 'user');
    const localMatchKeys = [
      cid,
      sess.remoteSessionId,
      sess.activeRunId,
      sess.conversationId,
      sess.id,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const matchingLive = liveAgents.find((a) => {
      const sid = (a.id || '').trim();
      const convId = ((a as { conversation_id?: string }).conversation_id || '').trim();
      return localMatchKeys.some((k) => {
        if (k === sid || (convId && k === convId)) return true;
        const tail = k.split('-').pop() || '';
        return tail.length >= 8 && (sid.endsWith(tail) || (convId && convId.endsWith(tail)));
      });
    });
    const mergedLocalFallback = mergeSessionUsageFallbacks(
      extractUsageFallbackFromObject(matchingLive),
      getPersistedSessionUsage(...localMatchKeys)
    );
    const metrics = computeAgentSessionMetrics(
      sess,
      nowMs,
      mergedLocalFallback
    );

    const pendingQuestion: HomeActiveAgentQuestion | undefined = sess.pendingConfirm
      ? {
          kind: 'consent',
          reqId: sess.pendingConfirm.req_id,
          text:
            normalizeQuestionText(sess.pendingConfirm.summary) ||
            tx('homeActiveAgents.waiting_approval_tool', { tool: sess.pendingConfirm.tool }),
          options: [],
          localConfirmTool: sess.pendingConfirm.tool,
        }
      : undefined;

    cards.push({
      id: `local:${sess.id}`,
      sessionId: cid || sess.id,
      localSessionId: sess.id,
      source: 'local',
      name: resolveCanonicalAgentName(null, {
        pendingLabel: getPendingAgentRename(cid, sess.remoteSessionId, sess.activeRunId, sess.conversationId, sess.id),
        localTitle: sess.title || null,
        conversationTitle: sess.project?.name || null,
        fallbackId: 'Webbee Agent',
      }),
      category: 'desktop',
      state: isWaiting ? 'wait' : 'work',
      deviceLabel: localDeviceFallback,
      isLocalDevice: true,
      clientName: 'Webbee Desktop',
      projectName: sess.project?.name || sess.joinProject?.name || undefined,
      projectId: sess.joinProject?.id || undefined,
      cwd: sess.project?.path || undefined,
      isShared: false,
      task: normalizeText(latestUser?.text, 160),
      currentThought: normalizeText(latestReasoning?.text, 220),
      liveCommentary: normalizeText(
        latestCommentary?.text && latestCommentary.text !== latestReasoning?.text
          ? latestCommentary.text
          : undefined,
        220
      ),
      currentTool: normalizeText(latestTool?.text, 80),
      currentToolSummary: normalizeText(latestTool?.details, 180),
      lastGit: extractLocalGitSignal(sess),
      lastReply: normalizeText(latestAnswer?.text, 220),
      updatedAtMs: toTimestampMs(sess.updatedAt),
      usage: metrics.hasData
        ? {
            steps: metrics.steps,
            tokens: metrics.totalTokens,
            credits: metrics.credits,
          }
        : undefined,
      pendingQuestion,
      canReply: true,
      canApprove: true,
    });
  }

  for (const agent of liveAgents) {
    if (!agent?.id) continue;
    if (localCloudIds.has(agent.id)) continue;
    if (agent.resource_type === 'project' || agent.resource_type === 'conversation') continue;
    if (isPersonalWebbeeChat(agent)) continue;
    if (projectAgentIds && !projectAgentIds.has(agent.id)) continue;

    const rawConsent = (agent.pending_consent ??
      (agent as unknown as Record<string, unknown>).pending_consent) as
      | Record<string, unknown>
      | null
      | undefined;
    const gate = matchPendingGateForAgent(agent.id, pendingConfirmations, rawConsent) ?? undefined;
    const la = agent.live_activity;
    const rawState =
      gate ||
      agent.needs_user ||
      agent.state === 'wait' ||
      agent.activity_state === 'waiting' ||
      agent.activity_state === 'waiting_user' ||
      Boolean(la?.pending_question?.question || la?.pending_question?.summary)
        ? 'wait'
        : agent.state === 'fail'
          ? 'fail'
          : agent.busy || agent.state === 'work' || agent.activity_state === 'working'
            ? 'work'
            : 'idle';

    if (rawState === 'idle') continue;

    const location = classifyAgentLocation(agent, localMachineCtx);
    const category = resolveAgentCategory(agent);
    const shared = isSharedLiveAgent(agent);
    const access = parseResourceAccess(agent);
    const matchingShare = cloudShares.find(
      (s) =>
        s.direction === 'incoming' &&
        !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
        s.resource_type === 'agent' &&
        s.resource_id === agent.id
    );

    const isSharedFromOther = Boolean(shared || (access && isAccessSharedIn(access)) || matchingShare);
    const shareRight =
      (isSharedFromOther
        ? access?.right || agent.access?.right || matchingShare?.right
        : undefined) || undefined;
    const ownerId = isSharedFromOther
      ? (agent.owner_id || access?.owner_id || matchingShare?.granted_by || undefined)?.trim() || undefined
      : undefined;
    const ownerLabel = isSharedFromOther
      ? (agent.owner_label || access?.owner_label || matchingShare?.granted_by_label || undefined)?.trim() ||
        undefined
      : undefined;

    const canReply = isSharedFromOther
      ? access
        ? hasAccessCapability(access, 'steer', false) || hasAccessCapability(access, 'write', false)
        : shareRight === 'work' || shareRight === 'decide' || shareRight === 'manage' || shareRight === 'owner'
      : agent.actions?.can_reply !== false;

    const canApprove = isSharedFromOther
      ? access
        ? hasAccessCapability(access, 'approve', false)
        : shareRight === 'decide' || shareRight === 'manage' || shareRight === 'owner'
      : true;

    const pq = la?.pending_question;
    const gateOptions = extractOptionsFromGate(gate);
    const consentOptions = Array.isArray(rawConsent?.options)
      ? rawConsent.options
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
    const questionOptions =
      pq?.options && pq.options.length > 0
        ? pq.options
        : agent.options && agent.options.length > 0
          ? agent.options
          : gateOptions.length > 0
            ? gateOptions
            : consentOptions;
    const gateParams =
      gate?.params && typeof gate.params === 'object'
        ? (gate.params as Record<string, unknown>)
        : undefined;
    const questionText = normalizeQuestionText(
      pq?.question ||
        pq?.summary ||
        (typeof gateParams?.question === 'string' ? gateParams.question : undefined) ||
        gate?.summary ||
        (typeof gateParams?.summary === 'string' ? gateParams.summary : undefined) ||
        agent.question ||
        (typeof rawConsent?.question === 'string' ? rawConsent.question : undefined) ||
        (typeof rawConsent?.prompt === 'string' ? rawConsent.prompt : undefined) ||
        (typeof rawConsent?.summary === 'string' ? rawConsent.summary : undefined) ||
        agent.need
    );
    const pendingQuestion: HomeActiveAgentQuestion | undefined =
      questionText || gate
        ? {
            kind:
              pq?.kind === 'consent' || Boolean(gate) || Boolean(agent.pending_consent)
                ? 'consent'
                : 'question',
            reqId: pq?.req_id || gate?.confirmation_id,
            text: questionText || gate?.action || tx('homeActiveAgents.waiting_for_you'),
            options: questionOptions,
            pendingGate: gate,
          }
        : undefined;

    const deviceLabel = location.isLocal
      ? agent.location_label || agent.device?.name || localDeviceFallback
      : agent.location_label ||
        agent.device?.name ||
        agent.device?.host ||
        location.machineLabel ||
        agentWhere(agent) ||
        (category === 'cloud'
          ? tx('remoteSteering.cloud_runtime')
          : tx('remoteSteering.remote_machine'));

    const displayName = resolveCanonicalAgentName(agent, {
      pendingLabel: getPendingAgentRename(agent.id),
      conversationTitle: agentDisplayName(agent) || null,
      shareResourceLabel: matchingShare?.resource_label ?? null,
      fallbackId: agent.id,
    });

    const extractedThought = extractLiveAgentThought(agent);
    const currentThought = normalizeText(extractedThought, 260);
    const laRec = (la && typeof la === 'object' ? (la as unknown as Record<string, unknown>) : null);
    const rawCommentaryCandidate =
      (typeof laRec?.guide === 'string' && laRec.guide.trim()) ||
      (typeof laRec?.commentary === 'string' && laRec.commentary.trim()) ||
      (typeof laRec?.live_commentary === 'string' && laRec.live_commentary.trim()) ||
      (typeof laRec?.status_text === 'string' && laRec.status_text.trim()) ||
      (typeof laRec?.current_step === 'string' && laRec.current_step.trim()) ||
      '';
    const liveCommentaryNorm =
      rawCommentaryCandidate && !isPlanOrChecklistLine(rawCommentaryCandidate)
        ? normalizeText(rawCommentaryCandidate, 240)
        : undefined;
    const liveCommentary =
      liveCommentaryNorm &&
      liveCommentaryNorm !== currentThought &&
      (!questionText || !questionText.includes(liveCommentaryNorm))
        ? liveCommentaryNorm
        : undefined;
    const currentTool = normalizeText(la?.current_tool, 80);
    const currentToolSummary = normalizeText(la?.current_tool_summary, 180);
    const lastGit = normalizeText(la?.last_git, 160);
    const rawLastReply = normalizeText(la?.last_reply || agent.summary, 220);
    const lastReply =
      rawLastReply &&
      !isPlanOrChecklistLine(rawLastReply) &&
      rawLastReply !== currentThought &&
      rawLastReply !== liveCommentary &&
      (!questionText || !questionText.includes(rawLastReply))
        ? rawLastReply
        : undefined;

    const remoteConvId = ((agent as { conversation_id?: string }).conversation_id || '').trim();
    const remoteMetricKeys = [agent.id, remoteConvId].filter(Boolean);
    const remoteUsageFromServer = extractUsageFallbackFromObject(agent);
    if (remoteUsageFromServer && remoteMetricKeys.length > 0) {
      recordPersistedSessionUsage(remoteMetricKeys, remoteUsageFromServer);
    }
    const mergedRemoteUsage = mergeSessionUsageFallbacks(
      remoteUsageFromServer,
      getPersistedSessionUsage(...remoteMetricKeys)
    );
    const remoteCardUsage = mergedRemoteUsage
      ? {
          steps: Math.max(0, Math.round(mergedRemoteUsage.steps ?? 0)),
          tokens: Math.max(
            0,
            Math.round(
              mergedRemoteUsage.tokens ??
                (mergedRemoteUsage.tokensIn ?? 0) +
                  (mergedRemoteUsage.cache ?? 0) +
                  (mergedRemoteUsage.tokensOut ?? 0)
            )
          ),
          credits: Math.max(0, Number(mergedRemoteUsage.credits ?? 0)),
        }
      : extractUsageSummary(agent.usage);
    const effectiveRemoteUsage =
      remoteCardUsage &&
      (remoteCardUsage.steps > 0 || remoteCardUsage.tokens > 0 || remoteCardUsage.credits > 0)
        ? remoteCardUsage
        : undefined;

    cards.push({
      id: `remote:${agent.id}`,
      sessionId: agent.id,
      source: 'remote',
      name: displayName,
      category,
      state: rawState,
      deviceLabel,
      isLocalDevice: location.isLocal,
      clientName: normalizeText(agent.device?.client, 60),
      projectName: normalizeText(agent.projectInfo?.name || agent.project, 80),
      projectId: agent.project_id || undefined,
      cwd: normalizeText(agent.projectInfo?.cwd || agent.device?.cwd, 140),
      roomName: normalizeText(agent.tandem?.room_name || agent.roomName, 80),
      isShared: isSharedFromOther,
      ownerId,
      ownerLabel,
      shareRight,
      task: normalizeText(agent.task || agent.tandem?.goal, 180),
      currentThought,
      liveCommentary,
      currentTool,
      currentToolSummary,
      lastGit,
      lastReply,
      updatedAtMs: toTimestampMs(la?.updated_at ?? agent.moved_at ?? agent.updatedAt),
      usage: effectiveRemoteUsage,
      pendingQuestion,
      canReply,
      canApprove,
    });
  }

  const order: Record<HomeActiveAgentCardModel['state'], number> = {
    wait: 0,
    fail: 1,
    work: 2,
    idle: 3,
  };
  return cards.sort((a, b) => {
    const diff = order[a.state] - order[b.state];
    if (diff !== 0) return diff;
    return (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
  });
}

export function buildPreviewHomeActiveAgentCards(nowMs = Date.now()): HomeActiveAgentCardModel[] {
  return [
    {
      id: 'preview:cli_release',
      sessionId: 'marathon-imp_u_preview-99aabbcc',
      source: 'remote',
      name: 'Release & Contract Auditor',
      category: 'terminal',
      state: 'wait',
      deviceLabel: 'MacBook Pro (This Mac)',
      isLocalDevice: true,
      isShared: false,
      clientName: 'Webbee CLI',
      projectName: 'webbee-code-desktop',
      task: 'Run full gateway contract suite and prepare v0.2.37',
      currentThought: 'Verified 439 OpenAPI routes and diff-only SQLite reducers.',
      currentTool: 'vitest.run',
      currentToolSummary: '78 files · 386 tests passed (exit 0)',
      lastGit: 'main · 3 files modified (+142 / -18)',
      lastReply: 'All contract checks are green. Ready to tag once you pick the release target.',
      updatedAtMs: nowMs - 18_000,
      usage: { steps: 19, tokens: 64_200, credits: 148 },
      pendingQuestion: {
        kind: 'question',
        reqId: 'req_preview_1',
        text: 'Which release channel should I prepare for v0.2.37?',
        options: ['Staging first', 'Production release'],
      },
      canReply: true,
      canApprove: true,
    },
    {
      id: 'preview:mcp_claude',
      sessionId: 'mcp-imp_u_preview-11223344',
      source: 'remote',
      name: 'Claude Code · Auth Gateway',
      category: 'mcp',
      state: 'work',
      deviceLabel: 'ubuntu-prod-01',
      isLocalDevice: false,
      isShared: false,
      clientName: 'Claude Code (MCP)',
      projectName: 'imperal-auth-gateway',
      task: 'Expose live_activity and universal usage in /v1/agents/live-sessions',
      currentThought: 'Aggregating fresh_in, cache_read, cache_write and tool_calls into Redis live hash.',
      currentTool: 'edit_file',
      currentToolSummary: 'app/agents_room/live_agents.py',
      lastGit: 'master · +84 / -6 (uncommitted)',
      updatedAtMs: nowMs - 5_000,
      usage: { steps: 11, tokens: 41_800, credits: 95 },
      canReply: true,
      canApprove: true,
    },
  ];
}

function stateDotClass(state: HomeActiveAgentCardModel['state']): string {
  if (state === 'work') return 'status-dot-work';
  if (state === 'wait') return 'status-dot-wait';
  if (state === 'fail') return 'status-dot-fail';
  return 'status-dot-idle';
}

function stateLabel(state: HomeActiveAgentCardModel['state']): string {
  if (state === 'work') return tx('unifiedSessionsHub.working');
  if (state === 'wait') return tx('unifiedSessionsHub.needs_you');
  if (state === 'fail') return tx('unifiedSessionsHub.error');
  return tx('liveAgents.idle');
}

const HomeActiveAgentCard: React.FC<{
  card: HomeActiveAgentCardModel;
  busyGateId?: string | null;
  canReleaseHere?: boolean;
  onOpen: () => void;
  onReplyLocal?: (localSessionId: string, text: string) => Promise<void> | void;
  onRespondLocalConfirm?: (localSessionId: string, reply: 'yes' | 'no') => Promise<void> | void;
  onDecideConfirmation?: HomeActiveAgentsSectionProps['onDecideConfirmation'];
  onAfterAction?: () => void;
}> = ({
  card,
  busyGateId,
  canReleaseHere = false,
  onOpen,
  onReplyLocal,
  onRespondLocalConfirm,
  onDecideConfirmation,
  onAfterAction,
}) => {
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const pq = card.pendingQuestion;
  const gate = pq?.pendingGate;
  const isGateBusy = Boolean(gate && busyGateId === gate.confirmation_id);
  const isBusy = submitting || isGateBusy;
  const isPersonOnlyGate = Boolean(gate && needsDeviceRelease(gate));
  const relTime = formatRelativeTime(card.updatedAtMs);

  const handleSendAnswer = async (raw: string) => {
    const text = raw.trim();
    if (!text || isBusy || !card.canReply) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      if (isPreviewRuntime()) {
        setReplyText('');
        setFeedback({ ok: true, text: tx('remoteSteering.sent') });
        onAfterAction?.();
        return;
      }
      if (card.source === 'local' && card.localSessionId && onReplyLocal) {
        await onReplyLocal(card.localSessionId, text);
        setReplyText('');
        setFeedback({ ok: true, text: tx('remoteSteering.sent') });
        onAfterAction?.();
        return;
      }
      if (gate && onDecideConfirmation && pq && pq.options.length > 0) {
        const res = await onDecideConfirmation(gate.confirmation_id, 'answer', {
          actionId: gate.action_id,
          answer: text,
        });
        if (res.ok || res.alreadyResolved) {
          setReplyText('');
          setFeedback({
            ok: true,
            text: res.alreadyResolved
              ? tx('remoteSteering.already_resolved')
              : tx('remoteSteering.sent'),
          });
          onAfterAction?.();
        } else {
          setFeedback({ ok: false, text: res.error || tx('agentReplyBox.the_agent_did_not_take') });
        }
        return;
      }
      const ok = await sendToAgent(card.sessionId, text, card.ownerId, card.projectId);
      if (ok) {
        setReplyText('');
        setFeedback({ ok: true, text: tx('remoteSteering.sent') });
        onAfterAction?.();
      } else {
        setFeedback({ ok: false, text: tx('agentReplyBox.the_agent_did_not_take') });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        text: `${tx('agentReplyBox.not_sent')}${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConsentDecision = async (approve: boolean) => {
    if (isBusy || !card.canApprove) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      if (isPreviewRuntime()) {
        setFeedback({ ok: true, text: tx('remoteSteering.sent') });
        onAfterAction?.();
        return;
      }
      if (card.source === 'local' && card.localSessionId && onRespondLocalConfirm) {
        await onRespondLocalConfirm(card.localSessionId, approve ? 'yes' : 'no');
        setFeedback({ ok: true, text: tx('remoteSteering.sent') });
        onAfterAction?.();
        return;
      }
      if (gate && onDecideConfirmation) {
        const res = await onDecideConfirmation(
          gate.confirmation_id,
          approve ? 'approve' : 'reject',
          { actionId: gate.action_id }
        );
        if (res.ok || res.alreadyResolved) {
          setFeedback({
            ok: true,
            text: res.alreadyResolved
              ? tx('remoteSteering.already_resolved')
              : tx('remoteSteering.sent'),
          });
          onAfterAction?.();
        } else {
          setFeedback({ ok: false, text: res.error || tx('agentReplyBox.the_agent_did_not_take') });
        }
        return;
      }
      // Fallback for consent question without a separate confirmation gate record
      const ok = await sendToAgent(
        card.sessionId,
        approve ? 'yes' : 'no',
        card.ownerId,
        card.projectId
      );
      setFeedback(
        ok
          ? { ok: true, text: tx('remoteSteering.sent') }
          : { ok: false, text: tx('agentReplyBox.the_agent_did_not_take') }
      );
      if (ok) onAfterAction?.();
    } catch (err) {
      setFeedback({
        ok: false,
        text: `${tx('agentReplyBox.not_sent')}${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const showConsentButtons =
    Boolean(pq && pq.kind === 'consent' && pq.options.length === 0 && card.canApprove);

  return (
    <article
      data-testid={`home-active-agent-card-${card.sessionId}`}
      className={`ws-home-agent-card ${card.state === 'wait' ? 'is-wait' : ''}`}
    >
      {/* Header: agent identity, status pill, Open button */}
      <div className="ws-home-agent-head">
        <button
          type="button"
          onClick={onOpen}
          className="ws-home-agent-identity text-left"
          data-testid={`home-active-agent-open-${card.sessionId}`}
        >
          <span className="ws-remote-avatar" aria-hidden="true">
            {categoryIcon(card.category, 'h-4 w-4')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-body truncate">{card.name}</span>
              <span
                className={`ws-remote-state-pill ${
                  card.state === 'work' ? 'is-work' : card.state === 'wait' ? 'is-wait' : ''
                }`}
              >
                <span className={`status-dot shrink-0 ${stateDotClass(card.state)}`} />
                <span>{stateLabel(card.state)}</span>
              </span>
            </span>
            <span className="flex items-center gap-1.5 text-2xs text-muted min-w-0 mt-0.5">
              <span className="truncate">{categoryLabel(card.category)}</span>
              {card.clientName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{card.clientName}</span>
                </>
              )}
              {relTime && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-0.5 shrink-0">
                    <Clock className="h-2.5 w-2.5" />
                    {relTime}
                  </span>
                </>
              )}
            </span>
          </span>
        </button>

        <Button
          size="xs"
          variant="ghost"
          onClick={onOpen}
          className="shrink-0"
        >
          {tx('homeActiveAgents.open')}
        </Button>
      </div>

      {/* Meta chips: Device, Project, Shared Owner, Live Usage */}
      <div className="ws-remote-meta-row">
        <span className="ws-remote-meta-chip" title={card.deviceLabel}>
          {card.isLocalDevice ? (
            <Laptop className="h-3 w-3 shrink-0" />
          ) : card.category === 'cloud' ? (
            <Cloud className="h-3 w-3 shrink-0" />
          ) : (
            <Server className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">{card.deviceLabel}</span>
        </span>

        {card.projectName && (
          <span className="ws-remote-meta-chip" title={card.cwd || card.projectName}>
            <FolderGit2 className="h-3 w-3 shrink-0" />
            <span className="truncate">{card.projectName}</span>
          </span>
        )}

        {!card.projectName && card.cwd && (
          <span className="ws-remote-meta-chip font-mono" title={card.cwd}>
            <Terminal className="h-3 w-3 shrink-0" />
            <span className="truncate">{card.cwd}</span>
          </span>
        )}

        {card.isShared && (card.ownerLabel || card.ownerId) && (
          <span className="ws-remote-meta-chip">
            <UserRound className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {tx('remoteSteering.shared_by', { owner: card.ownerLabel || card.ownerId || '' })}
              {card.shareRight ? ` · ${card.shareRight}` : ''}
            </span>
          </span>
        )}

        {card.usage && card.usage.steps > 0 && (
          <span className="ws-remote-meta-chip font-mono" data-testid="home-agent-steps-chip">
            <span>{tx('homeActiveAgents.steps_count', { count: card.usage.steps })}</span>
          </span>
        )}

        {card.usage && card.usage.tokens > 0 && (
          <span className="ws-remote-meta-chip font-mono" data-testid="home-agent-tokens-chip">
            <span>{formatCompactTokens(card.usage.tokens)} tok</span>
          </span>
        )}

        {card.usage && card.usage.credits > 0 && (
          <span className="ws-remote-meta-chip font-mono" data-testid="home-agent-credits-chip">
            <span>{formatCompactCredits(card.usage.credits)} cr</span>
          </span>
        )}
      </div>

      {/* Live real-time activity rows: Thinking, Tool call, Git status, Last reply */}
      <div className="ws-home-agent-activity" data-testid="home-agent-live-activity">
        {card.currentThought && (
          <div className="ws-home-agent-row" data-testid="home-agent-thought">
            {card.state === 'work' ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary mt-0.5" />
            ) : (
              <Brain className="h-3.5 w-3.5 shrink-0 text-primary mt-0.5" />
            )}
            <div className="min-w-0 flex-1">
              <span className="text-2xs font-medium text-muted mr-1.5">
                {tx('homeActiveAgents.thinking_label')}
              </span>
              <span className="text-xs text-body break-words">{card.currentThought}</span>
            </div>
          </div>
        )}

        {card.liveCommentary && (
          <div className="ws-home-agent-row" data-testid="home-agent-commentary">
            <Activity className="h-3.5 w-3.5 shrink-0 text-primary mt-0.5" />
            <span className="text-xs text-body break-words">{card.liveCommentary}</span>
          </div>
        )}

        {card.currentTool && (
          <div className="ws-home-agent-row" data-testid="home-agent-tool">
            <Wrench className="h-3.5 w-3.5 shrink-0 text-muted mt-0.5" />
            <div className="min-w-0 flex-1">
              <span className="text-2xs font-medium text-muted mr-1.5">
                {tx('homeActiveAgents.tool_label')}
              </span>
              <code className="font-mono text-2xs text-body">{card.currentTool}</code>
              {card.currentToolSummary && (
                <span className="text-2xs text-muted ml-1.5 break-words">
                  {card.currentToolSummary}
                </span>
              )}
            </div>
          </div>
        )}

        {card.lastGit && (
          <div className="ws-home-agent-row" data-testid="home-agent-git">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted mt-0.5" />
            <div className="min-w-0 flex-1">
              <span className="text-2xs font-medium text-muted mr-1.5">
                {tx('homeActiveAgents.git_label')}
              </span>
              <span className="font-mono text-2xs text-body break-words">{card.lastGit}</span>
            </div>
          </div>
        )}

        {card.lastReply && (
          <div className="ws-home-agent-row" data-testid="home-agent-reply">
            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted mt-0.5" />
            <div className="min-w-0 flex-1">
              <span className="text-2xs font-medium text-muted mr-1.5">
                {tx('homeActiveAgents.reply_label')}
              </span>
              <span className="text-xs text-muted break-words">{card.lastReply}</span>
            </div>
          </div>
        )}
      </div>

      {/* Pending Question / Consent + Inline Reply directly from the card */}
      {pq && (
        <div
          className="ws-remote-question-card"
          data-testid={`home-agent-question-${card.sessionId}`}
        >
          <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted">
            <span className="inline-flex items-center gap-1.5">
              {pq.kind === 'consent' ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <HelpCircle className="h-3.5 w-3.5 shrink-0 text-primary" />
              )}
              <span>
                {pq.kind === 'consent'
                  ? tx('homeActiveAgents.consent_needed')
                  : tx('homeActiveAgents.question_from_agent')}
              </span>
            </span>
            {(pq.localConfirmTool || gate?.action) && (
              <code className="font-mono text-2xs text-subtle truncate">
                {pq.localConfirmTool || gate?.action}
              </code>
            )}
          </div>

          <div className="text-xs text-body leading-snug break-words whitespace-pre-wrap">{pq.text}</div>

          {showConsentButtons && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap gap-1.5" data-testid="home-agent-consent-actions">
                <Button
                  size="xs"
                  variant="primary"
                  disabled={isBusy || (isPersonOnlyGate && !canReleaseHere)}
                  onClick={() => void handleConsentDecision(true)}
                  leading={<Check className="h-3 w-3" />}
                >
                  {tx('chat.confirm_allow')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost-danger"
                  disabled={isBusy}
                  onClick={() => void handleConsentDecision(false)}
                  leading={<X className="h-3 w-3" />}
                >
                  {tx('chat.confirm_deny')}
                </Button>
              </div>
              {isPersonOnlyGate && !canReleaseHere && (
                <p className="text-2xs text-muted">{tx('remoteSteering.device_release_hint')}</p>
              )}
            </div>
          )}

          {pq.options.length > 0 && card.canReply && (
            <div className="flex flex-wrap gap-1.5" data-testid="home-agent-question-options">
              {pq.options.map((opt) => (
                <Button
                  key={opt}
                  size="xs"
                  variant="secondary"
                  disabled={isBusy}
                  onClick={() => void handleSendAnswer(opt)}
                >
                  {opt}
                </Button>
              ))}
            </div>
          )}

          {card.canReply && !showConsentButtons && (
            <div className="ws-remote-input-shell">
              <input
                type="text"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendAnswer(replyText);
                  }
                }}
                placeholder={tx('homeActiveAgents.reply_placeholder')}
                aria-label={tx('homeActiveAgents.reply_placeholder')}
                data-testid={`home-agent-reply-input-${card.sessionId}`}
                className="ws-remote-textarea"
              />
              <Button
                size="xs"
                variant="primary"
                disabled={isBusy || !replyText.trim()}
                onClick={() => void handleSendAnswer(replyText)}
                data-testid={`home-agent-reply-send-${card.sessionId}`}
                leading={
                  isBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Send className="h-3 w-3" />
                  )
                }
              >
                {tx('remoteSteering.send_btn')}
              </Button>
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div
          data-testid="home-agent-feedback"
          className={`text-2xs ${feedback.ok ? 'text-success' : 'text-danger'}`}
        >
          {feedback.text}
        </div>
      )}
    </article>
  );
};

/**
 * Home Screen Active Agents section — rendered directly beneath the Billing SpendSummary.
 * Shows every active agent across Desktop, Terminal/CLI, MCP/Claude, Cloud and Shared sessions
 * with real-time device, thinking, tool calls, git status, reply, and direct in-card answering.
 */
export const HomeActiveAgentsSection: React.FC<HomeActiveAgentsSectionProps> = ({
  cards,
  busyGateId,
  canReleaseHere,
  onOpenCard,
  onReplyLocal,
  onRespondLocalConfirm,
  onDecideConfirmation,
  onAfterAction,
}) => {
  const waitingCount = useMemo(() => cards.filter((c) => c.state === 'wait').length, [cards]);

  if (cards.length === 0) return null;

  return (
    <section
      data-testid="home-active-agents-section"
      className="flex flex-col gap-2.5"
      aria-label={tx('homeActiveAgents.heading')}
    >
      <div className="flex items-center justify-between gap-2">
        <HomeSectionLabel>
          {tx('homeActiveAgents.heading')} · {cards.length}
        </HomeSectionLabel>
        {waitingCount > 0 && (
          <span className="text-2xs font-medium text-primary">
            {tx('homeActiveAgents.waiting_badge', { count: waitingCount })}
          </span>
        )}
      </div>

      <div className="ws-home-agents-grid">
        {cards.map((card) => (
          <HomeActiveAgentCard
            key={card.id}
            card={card}
            busyGateId={busyGateId}
            canReleaseHere={canReleaseHere}
            onOpen={() => onOpenCard(card)}
            onReplyLocal={onReplyLocal}
            onRespondLocalConfirm={onRespondLocalConfirm}
            onDecideConfirmation={onDecideConfirmation}
            onAfterAction={onAfterAction}
          />
        ))}
      </div>
    </section>
  );
};
