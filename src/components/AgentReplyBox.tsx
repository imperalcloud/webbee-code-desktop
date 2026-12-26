import React, { useState } from 'react';
import { Check, HelpCircle, Loader2, Send, ShieldCheck, X } from 'lucide-react';
import {
  gateOptions,
  needsDeviceRelease,
  type ConfirmationGate,
  type DecisionRequestOptions,
  type GateDecision,
} from '@imperal/ui-kit/work';
import { api } from '../lib/api';
import { tx } from '../lib/i18n';
import { Button, Input } from '@imperal/ui-kit/controls';

/**
 * Answer or wake an agent directly from its card (owner 12-13, gateway 710472f / U816):
 * uses canonical `POST /v1/agents/{session_id}/poke` (`{ reason: "user_poke", text, iid }`),
 * which wakes paused/idle sessions AND injects the reply cleanly, with graceful fallback to
 * legacy `/v1/agent/sessions/{id}/inject` if talking to an older gateway build.
 */
export async function pokeAgent(
  sessionId: string,
  text = '',
  reason: 'user_poke' | 'agent_message' | 'steer_inject' | 'wake' = 'user_poke',
  ownerId?: string | null,
  projectId?: string | null
): Promise<boolean> {
  const sid = sessionId.trim();
  if (!sid) return false;
  const iid = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `p_${Date.now()}`;
  const trimmed = text.trim();
  const payload: Record<string, string> = { reason, iid };
  if (trimmed) payload.text = trimmed;
  const cleanOwner = typeof ownerId === 'string' ? ownerId.trim() : '';
  if (cleanOwner) payload.owner_id = cleanOwner;
  const cleanProject = typeof projectId === 'string' ? projectId.trim() : '';
  if (cleanProject) payload.project_id = cleanProject;
  try {
    const res = await api.gateway<{ ok?: boolean }>(`/v1/agents/${encodeURIComponent(sid)}/poke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return Boolean(res?.ok !== false);
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if ((status === 404 || status === 405) && trimmed) {
      const legacy = await api.gateway<{ ok?: boolean }>(`/v1/agent/sessions/${encodeURIComponent(sid)}/inject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trimmed, steer_iid: iid, ...(cleanOwner ? { owner_id: cleanOwner } : {}) }),
      });
      return Boolean(legacy?.ok);
    }
    throw err;
  }
}

export async function sendToAgent(
  sessionId: string,
  text: string,
  ownerId?: string | null,
  projectId?: string | null
): Promise<boolean> {
  return pokeAgent(sessionId, text, 'user_poke', ownerId, projectId);
}

export interface AgentReplyBoxProps {
  sessionId: string;
  /** Optional owner user_id when poking/steering a shared agent (Coworking & Sharing v2). */
  ownerId?: string | null;
  /** Optional project_id for project-scoped shared agent authorization (Coworking & Sharing v2). */
  projectId?: string | null;
  /** Real question / summary the agent is waiting on (from ConfirmationGate, pending_consent, or need). */
  question?: string;
  /** Real answer choices provided by the agent/gate (never fabricated). */
  options?: string[];
  /** Matching active ConfirmationGate addressed to the current user. */
  pendingGate?: ConfirmationGate | null;
  /** Whether the agent is explicitly waiting on the current user or on a free reply / another participant. */
  waitingFor?: 'you' | 'other_or_reply' | null;
  /** Optional decision handler from useVerificationCenter so real gates resolve canonically. */
  onDecide?: (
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
  /** Capability gate from canonical `access.capabilities` (`poke`/`steer`/`run`). Defaults to true for own agents. */
  canPoke?: boolean;
  /** Capability gate from canonical `access.capabilities` (`approve`, i.e. owner/manage/decide). Defaults to true for own agents. */
  canApprove?: boolean;
  /** Optional explanation shown instead of the reply input when `canPoke === false` (e.g. view-only share). */
  readOnlyReason?: string;
  onAfterReply?: () => void;
}

export const AgentReplyBox: React.FC<AgentReplyBoxProps> = ({
  sessionId,
  ownerId,
  projectId,
  question,
  options,
  pendingGate,
  waitingFor,
  onDecide,
  busyGateId,
  canReleaseHere = false,
  canPoke = true,
  canApprove = true,
  readOnlyReason,
  onAfterReply,
}) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const gateOpts = pendingGate ? gateOptions(pendingGate) : [];
  const resolvedOptions =
    gateOpts.length > 0
      ? gateOpts.slice(0, 6)
      : options && options.length > 0
        ? options.slice(0, 6)
        : [];
  const resolvedQuestion = (
    question ||
    pendingGate?.summary ||
    (pendingGate?.params && typeof (pendingGate.params as Record<string, unknown>).question === 'string'
      ? String((pendingGate.params as Record<string, unknown>).question)
      : '') ||
    ''
  ).trim();
  const isGateBusy = Boolean(pendingGate && busyGateId === pendingGate.confirmation_id);
  const isBusy = busy || isGateBusy;
  const isPersonOnlyGate = Boolean(pendingGate && needsDeviceRelease(pendingGate));
  const resolvedWaitingFor = waitingFor ?? (pendingGate ? 'you' : null);

  const decideGate = async (decision: GateDecision, answer?: string) => {
    if (!pendingGate || !onDecide || !canApprove || isBusy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await onDecide(pendingGate.confirmation_id, decision, {
        actionId: pendingGate.action_id,
        answer,
      });
      if (res.ok) {
        setText('');
        setNote({ ok: true, text: tx('agentReplyBox.sent_to_the_agent') });
        onAfterReply?.();
      } else if (res.alreadyResolved) {
        setNote({ ok: true, text: tx('remoteSteering.already_resolved') });
        onAfterReply?.();
      } else {
        setNote({ ok: false, text: res.error || tx('agentReplyBox.the_agent_did_not_take') });
      }
    } catch (e) {
      setNote({
        ok: false,
        text: `${tx('agentReplyBox.not_sent')}${e instanceof Error ? e.message : String(e)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const send = async (raw: string) => {
    if (!canPoke) return;
    const body = raw.trim();
    if (!body || isBusy) return;
    if (pendingGate && onDecide && canApprove && gateOpts.length > 0) {
      await decideGate('answer', body);
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const ok = await sendToAgent(sessionId, body, ownerId, projectId);
      setNote(
        ok
          ? { ok: true, text: tx('agentReplyBox.sent_to_the_agent') }
          : { ok: false, text: tx('agentReplyBox.the_agent_did_not_take') }
      );
      if (ok) {
        setText('');
        onAfterReply?.();
      }
    } catch (e) {
      const status = (e as { status?: number })?.status;
      setNote({
        ok: false,
        text:
          status === 403 || status === 404
            ? tx('agentReplyBox.this_agent_does_not_take')
            : tx('agentReplyBox.not_sent') + (e instanceof Error ? e.message : String(e)),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 min-w-0" data-testid="agent-reply-box" onClick={(e) => e.stopPropagation()}>
      {(resolvedQuestion || resolvedWaitingFor) && (
        <div className="agent-question-card p-2.5 flex flex-col gap-1.5" data-testid="agent-question-card">
          {resolvedWaitingFor && (
            <div className="flex items-center gap-1.5 text-2xs font-medium text-muted">
              {resolvedWaitingFor === 'you' ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <HelpCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {resolvedWaitingFor === 'you'
                  ? tx('remoteSteering.waiting_for_you')
                  : tx('remoteSteering.waiting_for_reply_or_other')}
              </span>
            </div>
          )}
          {resolvedQuestion && (
            <div className="text-xs text-body leading-snug break-words">{resolvedQuestion}</div>
          )}
        </div>
      )}

      {pendingGate && onDecide && canApprove && resolvedOptions.length === 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="agent-gate-actions">
          <Button
            size="xs"
            variant="primary"
            disabled={isBusy || (isPersonOnlyGate && !canReleaseHere)}
            onClick={() => void decideGate('approve')}
            leading={<Check className="h-3 w-3" />}
          >
            {tx('chat.confirm_allow')}
          </Button>
          <Button
            size="xs"
            variant="ghost-danger"
            disabled={isBusy}
            onClick={() => void decideGate('reject')}
            leading={<X className="h-3 w-3" />}
          >
            {tx('chat.confirm_deny')}
          </Button>
        </div>
      )}

      {resolvedOptions.length > 0 && (pendingGate ? canApprove : canPoke) && (
        <div className="flex flex-wrap gap-1.5" data-testid="agent-real-options">
          {resolvedOptions.map((opt) => (
            <Button
              key={opt}
              size="xs"
              variant="secondary"
              disabled={isBusy}
              onClick={() =>
                pendingGate && onDecide
                  ? void decideGate('answer', opt)
                  : void send(opt)
              }
              title={tx('agentReplyBox.answer_the_agent', { q: opt })}
            >
              {opt}
            </Button>
          ))}
        </div>
      )}

      {canPoke ? (
        <div className="flex items-center gap-1.5 min-w-0">
          <Input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void send(text);
            }}
            placeholder={tx('agentReplyBox.your_answer_to_the_agent')}
            size="sm"
            className="flex-1 min-w-0"
          />
          <Button
            variant="primary"
            disabled={isBusy || !text.trim()}
            onClick={() => void send(text)}
            title={tx('agentReplyBox.send_to_the_agent')}
            size="xs"
            className="border shrink-0"
          >
            {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
            {tx('agentReplyBox.answer')}
          </Button>
        </div>
      ) : (
        <div
          data-testid="agent-reply-readonly"
          className="text-2xs text-muted px-2 py-1.5 surface border"
        >
          {readOnlyReason || tx('agentReplyBox.this_agent_does_not_take')}
        </div>
      )}
      {note && <div className={`text-2xs ${note.ok ? 'text-success' : 'text-danger'}`}>{note.text}</div>}
    </div>
  );
};
