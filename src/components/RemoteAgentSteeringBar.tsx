import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Clock,
  Cloud,
  FolderGit2,
  HelpCircle,
  Laptop,
  Loader2,
  Lock,
  Send,
  Server,
  ShieldCheck,
  Terminal,
  UserRound,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import {
  CHAT_COLUMN,
  needsDeviceRelease,
  type DecisionRequestOptions,
  type GateDecision,
} from '@imperal/ui-kit/work';
import { pokeAgent, sendToAgent } from './AgentReplyBox';
import type { ChatTandemConfig, PairableAgentOption } from './ComposerPairAgentControl';
import {
  DesktopComposerIsland,
  type DesktopComposerPreferences,
  type DesktopComposerVoiceControls,
} from './DesktopComposerIsland';
import { categoryIcon, categoryLabel } from './LiveAgentCard';
import type { ObservedRemoteAgent } from '../lib/remoteAgentSteering';
import type {
  WorkspaceComposerMode,
  WorkspaceComposerModel,
} from '../lib/workspaceSidebarState';
import { formatCompactCredits } from '../lib/sessionMetrics';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';

export interface RemoteAgentUnifiedComposerProps {
  testId?: string;
  composerMode?: WorkspaceComposerMode;
  onComposerModeChange?: (mode: WorkspaceComposerMode) => void;
  composerModel?: WorkspaceComposerModel;
  onComposerModelChange?: (model: WorkspaceComposerModel) => void;
  pairChatKey?: string;
  pairChatName?: string;
  pairableAgents?: readonly PairableAgentOption[];
  tandem?: ChatTandemConfig | null;
  onSaveTandem?: (config: ChatTandemConfig) => void;
  onClearTandem?: () => void;
  canEditTandem?: boolean;
  voice?: DesktopComposerVoiceControls;
  preferences?: DesktopComposerPreferences;
  onOpenLiveVoice?: () => void;
}

export interface RemoteAgentSteeringBarProps {
  agent: ObservedRemoteAgent;
  onAfterSteer?: (sentText: string) => void;
  onOpenAgentRoom?: () => void;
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
  busyGateId?: string | null;
  canReleaseHere?: boolean;
  /** When provided (desktop workspace layout), renders the unified DesktopComposerIsland with Pair another agent instead of a separate raw input box. */
  unifiedComposer?: RemoteAgentUnifiedComposerProps;
}

function stateDotClass(state: ObservedRemoteAgent['state']): string {
  if (state === 'work') return 'status-dot-work';
  if (state === 'wait') return 'status-dot-wait';
  if (state === 'fail') return 'status-dot-fail';
  return 'status-dot-idle';
}

function statePillClass(state: ObservedRemoteAgent['state']): string {
  if (state === 'work') return 'ws-remote-state-pill is-work';
  if (state === 'wait') return 'ws-remote-state-pill is-wait';
  return 'ws-remote-state-pill';
}

function stateWord(state: ObservedRemoteAgent['state']): string {
  if (state === 'work') return tx('unifiedSessionsHub.working');
  if (state === 'wait') return tx('unifiedSessionsHub.needs_you');
  if (state === 'fail') return tx('unifiedSessionsHub.error');
  return tx('liveAgents.idle');
}

function formatRelativeActivity(tsMs?: number): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 45) return tx('remoteSteering.just_now');
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function shortenPath(raw: string): string {
  const parts = raw.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length <= 2) return raw;
  return `…/${parts.slice(-2).join('/')}`;
}

/**
 * Modern floating observation & steering island that replaces the regular chat composer
 * whenever the user watches an external / cloud / CLI / MCP / shared agent.
 * Shows clear agent identity, exact location (machine/cloud/project/owner/right),
 * a crisp 1-line live status, explicit decision/question card with real options,
 * and an auto-growing steering input that adapts cleanly across 375px / 768px / 1440px.
 */
export const RemoteAgentSteeringBar: React.FC<RemoteAgentSteeringBarProps> = ({
  agent,
  onAfterSteer,
  onOpenAgentRoom,
  onDecideConfirmation,
  busyGateId,
  canReleaseHere = false,
  unifiedComposer,
}) => {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [waking, setWaking] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setNote(null);
  }, [agent.sessionId]);

  useEffect(() => {
    if (unifiedComposer) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [text, unifiedComposer]);

  const gate = agent.pendingGate;
  const isGateBusy = Boolean(gate && busyGateId === gate.confirmation_id);
  const isBusy = sending || isGateBusy;
  const isPersonOnlyGate = Boolean(gate && needsDeviceRelease(gate));
  const questionText = (agent.question || agent.need || '').trim();
  const realOptions = agent.options || [];

  const runtimeLabel = agent.location.isLocal
    ? agent.machineName || tx('remoteSteering.local_machine')
    : agent.category === 'cloud'
      ? agent.machineName || tx('remoteSteering.cloud_runtime')
      : agent.machineName || agent.whereLabel || tx('remoteSteering.remote_machine');

  const liveActivityLine = (
    agent.currentThought ||
    agent.step ||
    agent.task ||
    tx('remoteSteering.watching_hint')
  ).trim();

  const progressText =
    typeof agent.done === 'number' && typeof agent.all === 'number' && agent.all > 0
      ? `${agent.done}/${agent.all}`
      : typeof agent.progress === 'number' && agent.progress > 0
        ? `${Math.round(agent.progress)}%`
        : '';

  const relTime = formatRelativeActivity(agent.updatedAtMs);
  const ownerDisplay = agent.ownerLabel || (agent.isSharedFromOther ? agent.ownerId : undefined);

  const handleDecideGate = async (decision: GateDecision, answer?: string) => {
    if (!gate || !onDecideConfirmation || !agent.canApprove || isBusy) return;
    setSending(true);
    setNote(null);
    try {
      const res = await onDecideConfirmation(gate.confirmation_id, decision, {
        actionId: gate.action_id,
        answer,
      });
      if (res.ok) {
        setText('');
        setNote({ ok: true, text: tx('remoteSteering.sent') });
        onAfterSteer?.(answer || decision);
      } else if (res.alreadyResolved) {
        setNote({ ok: true, text: tx('remoteSteering.already_resolved') });
        onAfterSteer?.('');
      } else {
        setNote({ ok: false, text: res.error || tx('agentReplyBox.the_agent_did_not_take') });
      }
    } catch (e) {
      setNote({
        ok: false,
        text: `${tx('agentReplyBox.not_sent')}${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setSending(false);
    }
  };

  const handleSendSteer = async (raw: string) => {
    const body = raw.trim();
    if (!body || isBusy) return;
    if (gate && onDecideConfirmation && realOptions.length > 0 && agent.canApprove) {
      await handleDecideGate('answer', body);
      return;
    }
    setSending(true);
    setNote(null);
    try {
      if (isPreviewRuntime()) {
        setText('');
        setNote({ ok: true, text: tx('remoteSteering.sent') });
        onAfterSteer?.(body);
        return;
      }
      const ok = await sendToAgent(agent.sessionId, body, agent.ownerId, agent.projectId);
      if (ok) {
        setText('');
        setNote({ ok: true, text: tx('remoteSteering.sent') });
        onAfterSteer?.(body);
      } else {
        setNote({ ok: false, text: tx('agentReplyBox.the_agent_did_not_take') });
      }
    } catch (e) {
      const status = (e as { status?: number })?.status;
      setNote({
        ok: false,
        text:
          status === 403 || status === 404
            ? tx('agentReplyBox.this_agent_does_not_take')
            : `${tx('agentReplyBox.not_sent')}${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setSending(false);
    }
  };

  const handleWake = async () => {
    if (waking) return;
    setWaking(true);
    setNote(null);
    try {
      if (isPreviewRuntime()) {
        setNote({ ok: true, text: tx('liveAgents.wake_sent') });
        return;
      }
      const ok = await pokeAgent(agent.sessionId, '', 'wake', agent.ownerId, agent.projectId);
      setNote(
        ok
          ? { ok: true, text: tx('liveAgents.wake_sent') }
          : { ok: false, text: tx('liveAgents.wake_failed') }
      );
      if (ok) onAfterSteer?.('');
    } catch {
      setNote({ ok: false, text: tx('liveAgents.wake_failed') });
    } finally {
      setWaking(false);
    }
  };

  if (unifiedComposer) {
    const compactStatusBanner = (
      <div className="flex flex-col gap-1.5 w-full">
        <div className="ws-remote-compact-bar" data-testid="remote-steering-activity" title={liveActivityLine}>
          <div className="ws-remote-compact-left">
            <span className="ws-remote-compact-icon" aria-hidden="true">
              {agent.state === 'work' ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
              ) : (
                categoryIcon(agent.category, 'h-3.5 w-3.5')
              )}
            </span>
            <span
              data-testid="remote-steering-state"
              className={statePillClass(agent.state)}
            >
              <span className={`status-dot shrink-0 ${stateDotClass(agent.state)}`} />
              <span>{stateWord(agent.state)}</span>
            </span>
            <span className="ws-remote-compact-meta" title={runtimeLabel}>
              {runtimeLabel}
            </span>
            <span className="ws-remote-compact-sep" aria-hidden="true">·</span>
            <span className="ws-remote-compact-line">{liveActivityLine}</span>
          </div>

          <div className="ws-remote-compact-actions">
            {agent.canPoke && agent.state !== 'work' && (
              <Button
                size="xs"
                variant="ghost"
                disabled={waking}
                data-testid="remote-steering-wake-btn"
                onClick={() => void handleWake()}
                title={tx('liveAgents.wake_title')}
                leading={
                  waking ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Zap className="h-3 w-3" />
                  )
                }
              >
                {tx('liveAgents.wake')}
              </Button>
            )}
            {onOpenAgentRoom && (
              <Button
                size="xs"
                variant="ghost"
                data-testid="remote-steering-room-btn"
                onClick={onOpenAgentRoom}
                title={tx('unifiedSessionsHub.open_this_agent_in_the')}
                leading={<Users className="h-3 w-3" />}
              >
                <span className="hidden sm:inline">{tx('remoteSteering.open_agent_room')}</span>
              </Button>
            )}
          </div>
        </div>

        {(questionText || agent.waitingFor) && (
          <div data-testid="remote-steering-need" className="ws-remote-question-card">
            <div className="flex flex-wrap items-center justify-between gap-2 text-2xs font-medium text-muted">
              <span className="inline-flex items-center gap-1.5">
                {agent.waitingFor === 'you' ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : (
                  <HelpCircle className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
                <span>
                  {agent.waitingFor === 'you'
                    ? tx('remoteSteering.waiting_for_you')
                    : tx('remoteSteering.waiting_for_reply_or_other')}
                </span>
              </span>
              {gate?.action && (
                <code className="font-mono text-2xs text-subtle truncate">{gate.action}</code>
              )}
            </div>

            {questionText && (
              <div className="text-xs text-body leading-snug break-words whitespace-pre-wrap">{questionText}</div>
            )}

            {gate && onDecideConfirmation && realOptions.length === 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap gap-1.5" data-testid="remote-steering-gate-actions">
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={isBusy || (isPersonOnlyGate && !canReleaseHere)}
                    onClick={() => void handleDecideGate('approve')}
                    leading={<Check className="h-3 w-3" />}
                  >
                    {tx('chat.confirm_allow')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-danger"
                    disabled={isBusy}
                    onClick={() => void handleDecideGate('reject')}
                    leading={<X className="h-3 w-3" />}
                  >
                    {tx('chat.confirm_deny')}
                  </Button>
                </div>
                {isPersonOnlyGate && !canReleaseHere && (
                  <p className="text-2xs text-muted">
                    {tx('remoteSteering.device_release_hint')}
                  </p>
                )}
              </div>
            )}

            {realOptions.length > 0 && agent.canReply && (
              <div className="flex flex-wrap gap-1.5" data-testid="remote-steering-options">
                {realOptions.map((opt) => (
                  <Button
                    key={opt}
                    size="xs"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() =>
                      gate && onDecideConfirmation
                        ? void handleDecideGate('answer', opt)
                        : void handleSendSteer(opt)
                    }
                  >
                    {opt}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {note && (
          <div
            data-testid="remote-steering-note"
            className={`px-1 text-2xs ${note.ok ? 'text-success' : 'text-danger'}`}
          >
            {note.text}
          </div>
        )}
      </div>
    );

    if (!agent.canReply) {
      return (
        <div
          data-testid="remote-agent-steering-bar"
          className="shrink-0 px-3 sm:px-4 md:px-6 pb-3 pt-1"
        >
          <div className={`${CHAT_COLUMN} flex flex-col gap-1.5`}>
            {compactStatusBanner}
            <div className="ws-remote-readonly-note" data-testid="remote-steering-readonly">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>
                {agent.isSharedFromOther
                  ? tx('remoteSteering.view_only_hint')
                  : tx('agentReplyBox.this_agent_does_not_take')}
              </span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div data-testid="remote-agent-steering-bar" className="shrink-0 w-full">
        <DesktopComposerIsland
          testId={unifiedComposer.testId || 'composer'}
          value={text}
          onChange={setText}
          onSubmit={() => void handleSendSteer(text)}
          textareaRef={textareaRef}
          running={isBusy}
          sendLabel={tx('remoteSteering.send_btn')}
          placeholder={
            agent.waitingFor === 'you' || Boolean(questionText)
              ? tx('remoteSteering.placeholder_answer')
              : tx('remoteSteering.placeholder')
          }
          composerMode={unifiedComposer.composerMode}
          onComposerModeChange={unifiedComposer.onComposerModeChange}
          composerModel={unifiedComposer.composerModel}
          onComposerModelChange={unifiedComposer.onComposerModelChange}
          pairChatKey={unifiedComposer.pairChatKey || `agent:${agent.sessionId}`}
          pairChatName={unifiedComposer.pairChatName || agent.name}
          pairableAgents={unifiedComposer.pairableAgents}
          tandem={unifiedComposer.tandem}
          onSaveTandem={unifiedComposer.onSaveTandem}
          onClearTandem={unifiedComposer.onClearTandem}
          canEditTandem={unifiedComposer.canEditTandem}
          voice={unifiedComposer.voice}
          preferences={unifiedComposer.preferences}
          onOpenLiveVoice={unifiedComposer.onOpenLiveVoice}
          aboveSlot={compactStatusBanner}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="remote-agent-steering-bar"
      className="ws-remote-island-wrap"
    >
      <div className={`${CHAT_COLUMN} ws-remote-island`}>
        {/* Row 1: Agent identity + live state pill + quick actions */}
        <div className="ws-remote-head">
          <div className="ws-remote-identity">
            <span className="ws-remote-avatar" aria-hidden="true">
              {categoryIcon(agent.category, 'h-4 w-4')}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  data-testid="remote-steering-agent-name"
                  className="text-xs font-semibold text-body truncate"
                  title={agent.name}
                >
                  {agent.name}
                </span>
                <span
                  data-testid="remote-steering-state"
                  className={statePillClass(agent.state)}
                >
                  <span className={`status-dot shrink-0 ${stateDotClass(agent.state)}`} />
                  <span>{stateWord(agent.state)}</span>
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-2xs text-muted min-w-0">
                <span className="truncate">{categoryLabel(agent.category)}</span>
                {agent.clientName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{agent.clientName}</span>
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
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {agent.canPoke && agent.state !== 'work' && (
              <Button
                size="xs"
                variant="secondary"
                disabled={waking}
                data-testid="remote-steering-wake-btn"
                onClick={() => void handleWake()}
                title={tx('liveAgents.wake_title')}
                leading={
                  waking ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Zap className="h-3 w-3" />
                  )
                }
              >
                {tx('liveAgents.wake')}
              </Button>
            )}
            {onOpenAgentRoom && (
              <Button
                size="xs"
                variant="ghost"
                data-testid="remote-steering-room-btn"
                onClick={onOpenAgentRoom}
                title={tx('unifiedSessionsHub.open_this_agent_in_the')}
                leading={<Users className="h-3 w-3" />}
              >
                <span className="hidden sm:inline">{tx('remoteSteering.open_agent_room')}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Row 2: Exact location & ownership chips (machine/cloud, project, cwd, room, owner/right, progress/usage) */}
        <div className="ws-remote-meta-row" data-testid="remote-steering-meta">
          <span className="ws-remote-meta-chip" title={runtimeLabel}>
            {agent.location.isLocal ? (
              <Laptop className="h-3 w-3 shrink-0" />
            ) : agent.category === 'cloud' ? (
              <Cloud className="h-3 w-3 shrink-0" />
            ) : (
              <Server className="h-3 w-3 shrink-0" />
            )}
            <span className="truncate">{runtimeLabel}</span>
          </span>

          {agent.projectName && (
            <span
              className="ws-remote-meta-chip"
              title={agent.cwd ? `${agent.projectName} · ${agent.cwd}` : agent.projectName}
            >
              <FolderGit2 className="h-3 w-3 shrink-0" />
              <span className="truncate">{agent.projectName}</span>
            </span>
          )}

          {agent.cwd && !agent.projectName && (
            <span className="ws-remote-meta-chip font-mono" title={agent.cwd}>
              <Terminal className="h-3 w-3 shrink-0" />
              <span className="truncate">{shortenPath(agent.cwd)}</span>
            </span>
          )}

          {agent.roomName && (
            <span className="ws-remote-meta-chip" title={agent.roomName}>
              <Users className="h-3 w-3 shrink-0" />
              <span className="truncate">{agent.roomName}</span>
            </span>
          )}

          {ownerDisplay && (
            <span className="ws-remote-meta-chip" title={ownerDisplay}>
              <UserRound className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {tx('remoteSteering.shared_by', { owner: ownerDisplay })}
                {agent.shareRight ? ` · ${agent.shareRight}` : ''}
              </span>
            </span>
          )}

          {progressText && (
            <span className="ws-remote-meta-chip font-mono">
              <span>{progressText}</span>
            </span>
          )}

          {typeof agent.usage?.credits === 'number' && agent.usage.credits > 0 && (
            <span className="ws-remote-meta-chip font-mono">
              <span>{formatCompactCredits(agent.usage.credits)} cr</span>
            </span>
          )}
        </div>

        {/* Row 3: Crisp 1-line live status of what the agent is doing right now */}
        <div
          data-testid="remote-steering-activity"
          className="ws-remote-activity-line"
          title={liveActivityLine}
        >
          {agent.state === 'work' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          ) : (
            <Activity className="h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <span className="truncate flex-1 min-w-0">{liveActivityLine}</span>
        </div>

        {/* Row 4: Highlighted decision / question card with WHO it waits on + real options or Allow/Deny */}
        {(questionText || agent.waitingFor) && (
          <div
            data-testid="remote-steering-need"
            className="ws-remote-question-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-2xs font-medium text-muted">
              <span className="inline-flex items-center gap-1.5">
                {agent.waitingFor === 'you' ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : (
                  <HelpCircle className="h-3.5 w-3.5 shrink-0 text-primary" />
                )}
                <span>
                  {agent.waitingFor === 'you'
                    ? tx('remoteSteering.waiting_for_you')
                    : tx('remoteSteering.waiting_for_reply_or_other')}
                </span>
              </span>
              {gate?.action && (
                <code className="font-mono text-2xs text-subtle truncate">{gate.action}</code>
              )}
            </div>

            {questionText && (
              <div className="text-xs text-body leading-snug break-words whitespace-pre-wrap">{questionText}</div>
            )}

            {gate && onDecideConfirmation && agent.canApprove && realOptions.length === 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap gap-1.5" data-testid="remote-steering-gate-actions">
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={isBusy || (isPersonOnlyGate && !canReleaseHere)}
                    onClick={() => void handleDecideGate('approve')}
                    leading={<Check className="h-3 w-3" />}
                  >
                    {tx('chat.confirm_allow')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-danger"
                    disabled={isBusy}
                    onClick={() => void handleDecideGate('reject')}
                    leading={<X className="h-3 w-3" />}
                  >
                    {tx('chat.confirm_deny')}
                  </Button>
                </div>
                {isPersonOnlyGate && !canReleaseHere && (
                  <p className="text-2xs text-muted">
                    {tx('remoteSteering.device_release_hint')}
                  </p>
                )}
              </div>
            )}

            {realOptions.length > 0 && (gate ? agent.canApprove : agent.canReply) && (
              <div className="flex flex-wrap gap-1.5" data-testid="remote-steering-options">
                {realOptions.map((opt) => (
                  <Button
                    key={opt}
                    size="xs"
                    variant="secondary"
                    disabled={isBusy}
                    onClick={() =>
                      gate && onDecideConfirmation
                        ? void handleDecideGate('answer', opt)
                        : void handleSendSteer(opt)
                    }
                  >
                    {opt}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Row 5: Steering / answer input shell (or clean view-only notice for read-only shared agents) */}
        {agent.canReply ? (
          <div className="ws-remote-input-shell">
            <textarea
              ref={textareaRef}
              rows={1}
              data-testid="remote-steering-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendSteer(text);
                }
              }}
              placeholder={
                agent.waitingFor === 'you' || Boolean(questionText)
                  ? tx('remoteSteering.placeholder_answer')
                  : tx('remoteSteering.placeholder')
              }
              aria-label={
                agent.waitingFor === 'you' || Boolean(questionText)
                  ? tx('remoteSteering.placeholder_answer')
                  : tx('remoteSteering.placeholder')
              }
              className="ws-remote-textarea"
            />
            <Button
              variant="primary"
              size="sm"
              data-testid="remote-steering-send-btn"
              disabled={isBusy || !text.trim()}
              onClick={() => void handleSendSteer(text)}
              className="shrink-0"
              leading={
                isBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )
              }
            >
              <span className="hidden sm:inline">{tx('remoteSteering.send_btn')}</span>
            </Button>
          </div>
        ) : (
          <div className="ws-remote-readonly-note" data-testid="remote-steering-readonly">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span>
              {agent.isSharedFromOther
                ? tx('remoteSteering.view_only_hint')
                : tx('agentReplyBox.this_agent_does_not_take')}
            </span>
          </div>
        )}

        {note && (
          <div
            data-testid="remote-steering-note"
            className={`text-2xs ${note.ok ? 'text-success' : 'text-danger'}`}
          >
            {note.text}
          </div>
        )}
      </div>
    </div>
  );
};
