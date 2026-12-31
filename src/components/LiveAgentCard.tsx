import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  FolderGit2,
  Laptop,
  Loader2,
  MessageSquare,
  Monitor,
  Radio,
  ShieldCheck,
  Terminal,
  Users,
  Zap,
} from 'lucide-react';
import { IdChip, formatUnixRelative, gateOptions, type ConfirmationGate, type DecisionRequestOptions, type GateDecision } from '@imperal/ui-kit/work';
import { Button } from '@imperal/ui-kit/controls';
import { AgentReplyBox, pokeAgent } from './AgentReplyBox';
import { matchPendingGateForAgent } from '../lib/remoteAgentSteering';
import {
  extractLiveAgentThought,
  isPlanOrChecklistLine,
} from '../features/verification/verificationApi';
import {
  formatAgentAccessSummary,
  type LiveAgentCategory,
  type RichLiveAgent,
  type SessionLocationInfo,
} from '../lib/liveAgents';
import { hasAccessCapability, type ResourceAccess } from '../lib/accessContract';
import { tx } from '../lib/i18n';

export function categoryIcon(category: LiveAgentCategory, className = 'h-3 w-3 shrink-0') {
  switch (category) {
    case 'mcp':
      return <Bot className={className} />;
    case 'terminal':
      return <Terminal className={className} />;
    case 'desktop':
      return <Monitor className={className} />;
    case 'shared':
      return <Users className={className} />;
    case 'cloud':
    default:
      return <Cloud className={className} />;
  }
}

export function categoryLabel(category: LiveAgentCategory): string {
  switch (category) {
    case 'mcp':
      return tx('liveAgents.category.mcp');
    case 'terminal':
      return tx('liveAgents.category.terminal');
    case 'desktop':
      return tx('liveAgents.category.desktop');
    case 'shared':
      return tx('liveAgents.category.shared');
    case 'cloud':
    default:
      return tx('liveAgents.category.cloud');
  }
}

function getAgentStateMeta(state: RichLiveAgent['state']) {
  switch (state) {
    case 'work':
      return {
        dot: 'status-dot-work',
        pill: 'live-pill-work',
        label: tx('unifiedSessionsHub.working'),
      };
    case 'wait':
      return {
        dot: 'status-dot-wait',
        pill: 'live-pill-wait',
        label: tx('unifiedSessionsHub.needs_you'),
      };
    case 'fail':
      return {
        dot: 'status-dot-fail',
        pill: 'live-pill-fail',
        label: tx('unifiedSessionsHub.error'),
      };
    case 'idle':
    default:
      return {
        dot: 'status-dot-idle',
        pill: 'live-pill-idle',
        label: tx('liveAgents.idle'),
      };
  }
}

export interface LiveAgentCardProps {
  agent: RichLiveAgent;
  location: SessionLocationInfo;
  remoteRoute?: string | null;
  compact?: boolean;
  defaultExpanded?: boolean;
  /** Highlights the card when this agent's conversation is currently open. */
  active?: boolean;
  /** Optional drag-to-project handler (used in the left Agents sidebar). */
  onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  /** Custom data-testid override (defaults to `live-agent-card-${agent.id}`). */
  testId?: string;
  /**
   * When provided (e.g. in the sidebar), clicking the main card body jumps straight into the agent's chat,
   * while clicking the expand chevron opens inline quick-reply / wake / tandem details.
   */
  onPrimaryClick?: (agent: RichLiveAgent) => void;
  onOpenChat?: (agent: RichLiveAgent) => void;
  onSelectAgent?: (agent: RichLiveAgent) => void;
  onAfterPoke?: () => void;
  pendingConfirmations?: readonly ConfirmationGate[];
  pendingGateId?: string | null;
  canReleaseHere?: boolean;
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
}

export const LiveAgentCard: React.FC<LiveAgentCardProps> = ({
  agent,
  location,
  remoteRoute,
  compact = false,
  defaultExpanded = false,
  active = false,
  onPointerDown,
  testId,
  onPrimaryClick,
  onOpenChat,
  onSelectAgent,
  onAfterPoke,
  pendingConfirmations = [],
  pendingGateId = null,
  canReleaseHere = false,
  onDecideConfirmation,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [poking, setPoking] = useState(false);
  const [pokeNote, setPokeNote] = useState<{ ok: boolean; text: string } | null>(null);

  const meta = getAgentStateMeta(agent.state);
  const title = agent.name || agent.title || agent.id;
  const rawConsent = (agent.pending_consent ??
    (agent as unknown as Record<string, unknown>).pending_consent) as
    | Record<string, unknown>
    | null
    | undefined;
  const matchedGate = matchPendingGateForAgent(agent.id, pendingConfirmations, rawConsent);
  const pq = agent.live_activity?.pending_question;
  const gateParams =
    matchedGate?.params && typeof matchedGate.params === 'object'
      ? (matchedGate.params as Record<string, unknown>)
      : undefined;
  const explicitQuestion = (
    pq?.question ||
    pq?.summary ||
    (typeof gateParams?.question === 'string' ? gateParams.question : '') ||
    matchedGate?.summary ||
    (typeof gateParams?.summary === 'string' ? gateParams.summary : '') ||
    agent.question ||
    (typeof rawConsent?.question === 'string' ? rawConsent.question : '') ||
    (typeof rawConsent?.prompt === 'string' ? rawConsent.prompt : '') ||
    (typeof rawConsent?.summary === 'string' ? rawConsent.summary : '') ||
    agent.need ||
    ''
  ).trim();
  const questionOptions =
    Array.isArray(pq?.options) && pq.options.length > 0
      ? pq.options
      : Array.isArray(agent.options) && agent.options.length > 0
        ? agent.options
        : matchedGate
          ? gateOptions(matchedGate)
          : [];
  const liveThought = extractLiveAgentThought(agent);
  const fallbackSummary =
    (agent.summary && !isPlanOrChecklistLine(agent.summary) ? agent.summary : '') ||
    (agent.task && !isPlanOrChecklistLine(agent.task) ? agent.task : '');
  const subtitleRaw = (liveThought || fallbackSummary).trim();
  const subtitle =
    subtitleRaw && (!explicitQuestion || !explicitQuestion.includes(subtitleRaw))
      ? subtitleRaw
      : '';
  const projectLabel = agent.projectInfo?.name || agent.project || agent.device?.repo_key || '';
  const roomName = agent.tandem?.room_name || agent.roomName || '';
  const roomGoal = agent.tandem?.goal || '';
  const peers = agent.tandem?.peers ?? [];
  const accessSummary =
    location.category === 'mcp' || location.category === 'shared'
      ? formatAgentAccessSummary(agent)
      : null;

  const sharedOwnerId = location.isShared ? (agent.owner_id || agent.access?.owner_id || null) : null;
  const agentProjectId = (agent.project_id || '').trim() || null;
  const sharedOwnerLabel = location.isShared
    ? (agent.owner_label || agent.access?.owner_label || '').trim() || null
    : null;
  const sharedRoleLabel = location.isShared
    ? (agent.access?.role || agent.access?.right || '').trim() || null
    : null;
  const accessForCaps = agent.access as Partial<ResourceAccess> | undefined;
  const canReply =
    agent.actions?.can_reply !== false &&
    hasAccessCapability(accessForCaps, 'steer', true);
  const canPoke =
    (agent.actions?.can_poke ?? agent.can_poke ?? agent.state !== 'work') &&
    hasAccessCapability(accessForCaps, 'poke', true);
  const canApprove = location.isShared
    ? hasAccessCapability(accessForCaps, 'approve', false)
    : true;
  const canOpenChat = Boolean(onOpenChat && agent.actions?.can_open_chat !== false);

  const progressPct =
    typeof agent.progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(agent.progress)))
      : typeof agent.done === 'number' && typeof agent.all === 'number' && agent.all > 0
        ? Math.max(0, Math.min(100, Math.round((agent.done / agent.all) * 100)))
        : null;

  const handleQuickWake = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (poking) return;
    setPoking(true);
    setPokeNote(null);
    try {
      const ok = await pokeAgent(agent.id, '', 'wake', sharedOwnerId, agentProjectId);
      setPokeNote(
        ok
          ? { ok: true, text: tx('liveAgents.wake_sent') }
          : { ok: false, text: tx('liveAgents.wake_failed') }
      );
      if (ok) onAfterPoke?.();
    } catch {
      setPokeNote({ ok: false, text: tx('liveAgents.wake_failed') });
    } finally {
      setPoking(false);
    }
  };

  return (
    <div
      data-testid={testId || `live-agent-card-${agent.id}`}
      data-agent-category={location.category}
      data-agent-group={location.group}
      data-agent-local={location.isLocal ? 'true' : 'false'}
      data-agent-shared={location.isShared ? 'true' : 'false'}
      onPointerDown={onPointerDown}
      className="flex flex-col gap-1 min-w-0"
    >
      <div
        role="button"
        tabIndex={0}
        data-active={active ? 'true' : undefined}
        data-expanded={expanded ? 'true' : undefined}
        onClick={() => {
          if (onPrimaryClick) {
            onPrimaryClick(agent);
          } else {
            setExpanded((v) => !v);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (onPrimaryClick) {
              onPrimaryClick(agent);
            } else {
              setExpanded((v) => !v);
            }
          }
        }}
        className={`w-full text-left surface border live-card-shell flex flex-col gap-1.5 min-w-0 cursor-pointer ${
          compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
        } ${active ? 'state-selected' : ''}`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className={`status-dot shrink-0 ${meta.dot}`} />
            <span className="font-semibold text-xs text-body truncate">{title}</span>
            {agent.tandem?.role && (
              <span className="shrink-0 text-2xs text-subtle truncate live-cap-80">
                · {agent.tandem.role}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className={`px-1.5 py-0.5 text-2xs font-medium leading-none ${meta.pill}`}>
              {meta.label}
            </span>
            <button
              type="button"
              data-no-thread-drag="true"
              aria-label={tx('liveAgents.show_details')}
              aria-expanded={expanded}
              title={tx('liveAgents.show_details')}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((v) => !v);
              }}
              className="p-0.5 -mr-0.5 live-card-toggle text-subtle hover:text-body"
            >
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {subtitle && (
          <div className="text-xs text-muted line-clamp-2 leading-snug" title={subtitle}>
            {subtitle}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted">
          <span className="inline-flex items-center gap-1 live-chip px-1.5 py-0.5 text-body">
            <span>{categoryIcon(location.category, 'h-2.5 w-2.5 shrink-0')}</span>
            <span>{categoryLabel(location.category)}</span>
          </span>

          {location.isShared ? (
            <span
              className="inline-flex items-center gap-1 live-chip-room px-1.5 py-0.5 font-medium"
              data-testid={`live-agent-shared-badge-${agent.id}`}
            >
              <Users className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate live-cap-140">
                {[sharedOwnerLabel, sharedRoleLabel].filter(Boolean).join(' · ') || categoryLabel('shared')}
              </span>
            </span>
          ) : location.isLocal ? (
            <span className="inline-flex items-center gap-1 live-chip-local px-1.5 py-0.5">
              <Laptop className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate live-cap-120">
                {location.machineLabel || tx('liveAgents.this_machine')}
              </span>
            </span>
          ) : location.isOtherMachine && location.machineLabel ? (
            <span className="inline-flex items-center gap-1 live-chip-remote px-1.5 py-0.5">
              <Laptop className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate live-cap-120">
                {tx('liveAgents.other_machine', { machine: location.machineLabel })}
              </span>
            </span>
          ) : null}

          {projectLabel && (
            <span className="inline-flex items-center gap-1 font-mono text-subtle truncate live-cap-140">
              <FolderGit2 className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{projectLabel}</span>
            </span>
          )}

          {roomName && (
            <span
              className="inline-flex items-center gap-1 live-chip-room px-1.5 py-0.5 font-medium"
              title={tx('liveAgents.tandem_room', { room: roomName })}
            >
              <Users className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate live-cap-110">{roomName}</span>
              {peers.length > 0 && <span className="opacity-75">+{peers.length}</span>}
            </span>
          )}

          {remoteRoute && (
            <span
              className="inline-flex items-center gap-1 live-chip-route px-1.5 py-0.5 font-medium"
              title={tx('unifiedSessionsHub.remote_control_is_on', { places: remoteRoute })}
            >
              <Radio className="h-2.5 w-2.5 shrink-0" />
              <span>{remoteRoute}</span>
            </span>
          )}

          {agent.updatedAt && (
            <span className="ml-auto inline-flex items-center gap-0.5 text-subtle shrink-0">
              <Clock className="h-2.5 w-2.5" />
              <span>{formatUnixRelative(agent.updatedAt)}</span>
            </span>
          )}
        </div>

        {accessSummary && (
          <div className="flex items-center gap-1 text-2xs text-subtle">
            <ShieldCheck className="h-3 w-3 shrink-0" />
            <span className="truncate" title={accessSummary}>
              {accessSummary}
            </span>
          </div>
        )}

        {(explicitQuestion || matchedGate) && (
          <div
            data-testid={`live-agent-question-${agent.id}`}
            className="live-need-box px-2 py-1.5 text-2xs text-warning flex items-start gap-1.5"
          >
            <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
            <span className="leading-snug break-words whitespace-pre-wrap">
              {explicitQuestion || matchedGate?.action || tx('unifiedSessionsHub.needs_you')}
            </span>
          </div>
        )}

        {progressPct !== null && (
          <div className="flex items-center gap-2 mt-0.5">
            <div className="flex-1 h-1.5 live-progress-track overflow-hidden">
              <div
                className="h-full live-progress-bar transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="text-2xs font-mono tabular-nums text-subtle shrink-0">
              {typeof agent.done === 'number' && typeof agent.all === 'number'
                ? `${agent.done}/${agent.all}`
                : `${progressPct}%`}
            </span>
          </div>
        )}
      </div>

      {expanded && (
        <div
          data-no-thread-drag="true"
          className={`px-3 py-2 flex flex-col gap-2 ${
            agent.need || agent.state === 'wait'
              ? 'live-details-box-wait'
              : 'live-details-box'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-2xs text-subtle">
            <IdChip id={agent.id} />
            {agent.device?.cwd && (
              <span className="font-mono truncate live-cap-200" title={agent.device.cwd}>
                {agent.device.cwd}
              </span>
            )}
          </div>

          {(peers.length > 0 || roomGoal) && (
            <div className="flex flex-col gap-1">
              {roomGoal && (
                <div className="text-2xs text-muted leading-snug" title={roomGoal}>
                  {roomGoal}
                </div>
              )}
              {peers.length > 0 && (
                <>
                  <div className="text-2xs font-medium text-subtle">
                    {tx('liveAgents.tandem_peers')}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {peers.slice(0, 6).map((peer) => (
                      <span
                        key={peer.session_id}
                        className="inline-flex items-center gap-1 live-chip-peer px-1.5 py-0.5 text-2xs text-body"
                      >
                        <span
                          className={`h-1.5 w-1.5 ${
                            peer.status === 'work' || peer.status === 'running'
                              ? 'live-dot-work'
                              : peer.status === 'wait' || peer.status === 'waiting'
                                ? 'live-dot-wait'
                                : 'live-dot-idle'
                          }`}
                        />
                        <span className="truncate live-cap-110">{peer.label}</span>
                        {peer.role && <span className="text-subtle">· {peer.role}</span>}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {canReply && (() => {
            const waitingFor = matchedGate
              ? ('you' as const)
              : agent.state === 'wait' || Boolean(explicitQuestion)
                ? ('other_or_reply' as const)
                : null;
            return (
              <AgentReplyBox
                sessionId={agent.id}
                ownerId={sharedOwnerId}
                projectId={agentProjectId}
                canPoke={canReply || canPoke}
                canApprove={canApprove}
                question={explicitQuestion || undefined}
                options={questionOptions.length > 0 ? questionOptions : undefined}
                pendingGate={matchedGate}
                waitingFor={waitingFor}
                onDecide={onDecideConfirmation}
                busyGateId={pendingGateId}
                canReleaseHere={canReleaseHere}
                onAfterReply={onAfterPoke}
              />
            );
          })()}

          {pokeNote && (
            <div className={`text-2xs ${pokeNote.ok ? 'text-success' : 'text-danger'}`}>
              {pokeNote.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {canPoke && (
              <Button
                size="xs"
                variant="secondary"
                disabled={poking}
                data-testid={`agent-wake-btn-${agent.id}`}
                onClick={(e) => void handleQuickWake(e)}
                title={tx('liveAgents.wake_title')}
                leading={
                  poking ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Zap className="h-3 w-3" />
                  )
                }
              >
                {tx('liveAgents.wake')}
              </Button>
            )}
            {canOpenChat && (
              <Button
                size="xs"
                variant="secondary"
                data-testid={`agent-open-chat-btn-${agent.id}`}
                onClick={() => onOpenChat?.(agent)}
                leading={<MessageSquare className="h-3 w-3" />}
              >
                {tx('liveAgents.open_chat')}
              </Button>
            )}
            {onSelectAgent && (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => onSelectAgent(agent)}
                title={tx('unifiedSessionsHub.open_this_agent_in_the')}
                leading={<Users className="h-3 w-3 text-primary" />}
              >
                {tx('unifiedSessionsHub.see_in_the_room')}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
