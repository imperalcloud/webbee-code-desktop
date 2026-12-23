import React, { useState } from 'react';
import {
  Check,
  Eye,
  HelpCircle,
  Loader2,
  Send,
  ShieldCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { Button, Input } from '@imperal/ui-kit/controls';
import {
  CHAT_COLUMN,
  needsDeviceRelease,
  type DecisionRequestOptions,
  type GateDecision,
} from '@imperal/ui-kit/work';
import { pokeAgent, sendToAgent } from './AgentReplyBox';
import { categoryIcon, categoryLabel } from './LiveAgentCard';
import type { ObservedRemoteAgent } from '../lib/remoteAgentSteering';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';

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
}

function stateDotClass(state: ObservedRemoteAgent['state']): string {
  if (state === 'work') return 'status-dot-work';
  if (state === 'wait') return 'status-dot-wait';
  if (state === 'fail') return 'status-dot-fail';
  return 'status-dot-idle';
}

function stateWord(state: ObservedRemoteAgent['state']): string {
  if (state === 'work') return tx('unifiedSessionsHub.working');
  if (state === 'wait') return tx('unifiedSessionsHub.needs_you');
  if (state === 'fail') return tx('unifiedSessionsHub.error');
  return tx('liveAgents.idle');
}

/**
 * Replaces the regular chat prompt composer whenever the user is viewing a
 * remote / cloud / terminal / MCP agent that runs outside this Desktop tab.
 * Makes it unmistakable that the user is observing an agent running elsewhere,
 * clearly shows what the agent is asking for (and who it is waiting on),
 * renders real confirmation/option actions without fabricating Yes/No,
 * and allows injecting custom steering instructions on the fly.
 */
export const RemoteAgentSteeringBar: React.FC<RemoteAgentSteeringBarProps> = ({
  agent,
  onAfterSteer,
  onOpenAgentRoom,
  onDecideConfirmation,
  busyGateId,
  canReleaseHere = false,
}) => {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [waking, setWaking] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const locationText = agent.whereLabel
    ? `${categoryLabel(agent.category)} · ${agent.whereLabel}`
    : categoryLabel(agent.category);

  const gate = agent.pendingGate;
  const isGateBusy = Boolean(gate && busyGateId === gate.confirmation_id);
  const isBusy = sending || isGateBusy;
  const isPersonOnlyGate = Boolean(gate && needsDeviceRelease(gate));
  const questionText = (agent.question || agent.need || '').trim();
  const realOptions = agent.options || [];

  const handleDecideGate = async (decision: GateDecision, answer?: string) => {
    if (!gate || !onDecideConfirmation || isBusy) return;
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
    if (gate && onDecideConfirmation && realOptions.length > 0) {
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
      const ok = await sendToAgent(agent.sessionId, body);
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
      const ok = await pokeAgent(agent.sessionId, '', 'wake');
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

  return (
    <div
      data-testid="remote-agent-steering-bar"
      className="shrink-0 border-t divide-hairline pane-panel px-3 sm:px-4 md:px-6 py-3"
    >
      <div className={`${CHAT_COLUMN} flex flex-col gap-2.5`}>
        {/* Explicit observation header: unmistakable that you are watching an external agent */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <span className="icon-tile shrink-0 mt-0.5 text-muted">
              <Eye className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="text-xs font-semibold text-body">
                  {tx('remoteSteering.watching_title')}
                </span>
                <span className="inline-flex items-center gap-1 text-2xs text-muted">
                  <span>{categoryIcon(agent.category, 'h-3 w-3 shrink-0')}</span>
                  <span className="truncate">{locationText}</span>
                </span>
                <span className="inline-flex items-center gap-1 text-2xs text-subtle">
                  <span className={`status-dot shrink-0 ${stateDotClass(agent.state)}`} />
                  <span>{stateWord(agent.state)}</span>
                </span>
              </div>
              <p className="text-2xs text-muted leading-snug mt-0.5">
                {tx('remoteSteering.watching_hint')}
              </p>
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

        {/* Highlighted decision / waiting card: shows WHO the agent waits on + WHAT it asks + REAL options */}
        {(questionText || agent.waitingFor) && (
          <div
            data-testid="remote-steering-need"
            className="agent-question-card px-3 py-2.5 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted">
              <span className="inline-flex items-center gap-1.5">
                {agent.waitingFor === 'you' ? (
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <HelpCircle className="h-3.5 w-3.5 shrink-0" />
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
              <div className="text-xs text-body leading-snug break-words">{questionText}</div>
            )}

            {gate && onDecideConfirmation && realOptions.length === 0 && (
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

        {/* Steering input field */}
        {agent.canReply ? (
          <div className="flex items-center gap-2 min-w-0">
            <Input
              type="text"
              size="sm"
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
                agent.waitingFor === 'you'
                  ? tx('remoteSteering.placeholder_answer')
                  : tx('remoteSteering.placeholder')
              }
              className="flex-1 min-w-0"
            />
            <Button
              variant="primary"
              size="sm"
              data-testid="remote-steering-send-btn"
              disabled={isBusy || !text.trim()}
              onClick={() => void handleSendSteer(text)}
              className="border shrink-0"
              leading={
                isBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )
              }
            >
              {tx('remoteSteering.send_btn')}
            </Button>
          </div>
        ) : (
          <div className="text-2xs text-subtle">
            {tx('agentReplyBox.this_agent_does_not_take')}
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
