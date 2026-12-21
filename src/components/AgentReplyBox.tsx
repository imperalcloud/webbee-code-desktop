import React, { useState } from 'react';
import { Check, Loader2, Send, X } from 'lucide-react';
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
  reason: 'user_poke' | 'agent_message' | 'steer_inject' | 'wake' = 'user_poke'
): Promise<boolean> {
  const sid = sessionId.trim();
  if (!sid) return false;
  const iid = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `p_${Date.now()}`;
  const trimmed = text.trim();
  const payload: Record<string, string> = { reason, iid };
  if (trimmed) payload.text = trimmed;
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
        body: JSON.stringify({ text: trimmed, steer_iid: iid }),
      });
      return Boolean(legacy?.ok);
    }
    throw err;
  }
}

export async function sendToAgent(sessionId: string, text: string): Promise<boolean> {
  return pokeAgent(sessionId, text, 'user_poke');
}

export const AgentReplyBox: React.FC<{ sessionId: string; options?: string[] }> = ({ sessionId, options }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const quick = options && options.length
    ? options.slice(0, 4)
    : [tx('agentReplyBox.yes_go_on'), tx('agentReplyBox.no_wait')];

  const send = async (t: string) => {
    const body = t.trim();
    if (!body) return;
    setBusy(true);
    setNote(null);
    try {
      const ok = await sendToAgent(sessionId, body);
      setNote(ok ? { ok: true, text: tx('agentReplyBox.sent_to_the_agent') } : { ok: false, text: tx('agentReplyBox.the_agent_did_not_take') });
      if (ok) setText('');
    } catch (e) {
      const status = (e as { status?: number })?.status;
      // the gateway does not yet write into AI agent (MCP) sessions from here - say it plainly (owner 12-13)
      setNote({
        ok: false,
        text:
          status === 403 || status === 404
            ? tx('agentReplyBox.this_agent_does_not_take')
            : (tx('agentReplyBox.not_sent')) + (e instanceof Error ? e.message : String(e)),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 min-w-0" data-testid="agent-reply-box" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap gap-1">
        {quick.map((q, i) => (
          <Button
            key={q}
            size="xs"
            variant={!options?.length && i === 1 ? 'ghost-danger' : 'secondary'}
            disabled={busy}
            onClick={() => void send(q)}
            className={!options?.length && i === 1 ? undefined : 'text-success'}
            title={tx('agentReplyBox.answer_the_agent', { q })}
            leading={!options?.length && i === 1 ? <X className="h-3 w-3" /> : <Check className="h-3 w-3" />}
          >
            {q}
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-1 min-w-0">
        <Input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send(text);
          }}
          placeholder={tx('agentReplyBox.your_answer_to_the_agent')}
          size="sm" className="flex-1 min-w-0" />
        <Button variant="primary"
          disabled={busy || !text.trim()}
          onClick={() => void send(text)}
          title={tx('agentReplyBox.send_to_the_agent')}
          size="xs" className="border shrink-0"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          {tx('agentReplyBox.answer')}
        </Button>
      </div>
      {note && <div className={`text-2xs ${note.ok ? 'text-success' : 'text-danger'}`}>{note.text}</div>}
    </div>
  );
};
