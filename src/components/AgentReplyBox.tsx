import React from 'react';
import {
  AgentReplyBox as KitAgentReplyBox,
  gateOptions,
  type ConfirmationGate,
  type DecisionRequestOptions,
  type GateDecision,
} from '@imperal/ui-kit/work';
import { api } from '../lib/api';
import { tx } from '../lib/i18n';

/**
 * Answer or wake an agent directly from its card (owner 12-13, gateway 710472f / U816):
 * uses canonical `POST /v1/agents/{session_id}/poke` (`{ reason: "user_poke", text, iid }`),
 * which wakes paused/idle sessions AND injects the reply cleanly.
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
  const res = await api.gateway<{ ok?: boolean }>(`/v1/agents/${encodeURIComponent(sid)}/poke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return Boolean(res?.ok !== false);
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
  const effectiveGate = canApprove ? pendingGate ?? null : null;
  const gateOpts = effectiveGate ? gateOptions(effectiveGate) : [];
  const resolvedWaitingFor = waitingFor ?? (pendingGate ? 'you' : null);

  const waitingHeadline =
    resolvedWaitingFor === 'you'
      ? tx('remoteSteering.waiting_for_you')
      : resolvedWaitingFor === 'other_or_reply'
        ? tx('remoteSteering.waiting_for_reply_or_other')
        : '';

  const resolvedQuestion = (
    question ||
    pendingGate?.summary ||
    (pendingGate?.params && typeof (pendingGate.params as Record<string, unknown>).question === 'string'
      ? String((pendingGate.params as Record<string, unknown>).question)
      : '') ||
    ''
  ).trim();

  const waitingBanner = resolvedQuestion || waitingHeadline || null;

  const handleSend = async (raw: string) => {
    const body = raw.trim();
    if (!body || !canPoke) return { ok: false };
    if (effectiveGate && onDecide && gateOpts.length > 0) {
      const res = await onDecide(effectiveGate.confirmation_id, 'answer', {
        actionId: effectiveGate.action_id,
        answer: body,
      });
      if (res.ok) return { ok: true, message: tx('agentReplyBox.sent_to_the_agent') };
      if (res.alreadyResolved) return { ok: true, message: tx('remoteSteering.already_resolved') };
      return { ok: false, error: res.error || tx('agentReplyBox.the_agent_did_not_take') };
    }
    try {
      const ok = await sendToAgent(sessionId, body, ownerId, projectId);
      return ok
        ? { ok: true, message: tx('agentReplyBox.sent_to_the_agent') }
        : { ok: false, error: tx('agentReplyBox.the_agent_did_not_take') };
    } catch (e) {
      const status = (e as { status?: number })?.status;
      return {
        ok: false,
        error:
          status === 403 || status === 404
            ? tx('agentReplyBox.this_agent_does_not_take')
            : tx('agentReplyBox.not_sent') + (e instanceof Error ? e.message : String(e)),
      };
    }
  };

  return (
    <KitAgentReplyBox
      sessionId={sessionId}
      waitingFor={waitingBanner}
      options={effectiveGate ? gateOpts : options}
      pendingGate={effectiveGate}
      onDecideGate={effectiveGate && onDecide ? onDecide : undefined}
      canReleaseHere={canReleaseHere}
      busy={Boolean(effectiveGate && busyGateId === effectiveGate.confirmation_id)}
      readOnly={!canPoke}
      readOnlyReason={readOnlyReason || tx('agentReplyBox.this_agent_does_not_take')}
      placeholder={tx('agentReplyBox.your_answer_to_the_agent')}
      sendLabel={tx('agentReplyBox.answer')}
      onSend={handleSend}
      onSent={onAfterReply}
      testId="agent-reply-box"
    />
  );
};
