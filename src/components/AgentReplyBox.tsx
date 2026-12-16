import React, { useState } from 'react';
import { Check, Loader2, Send, X } from 'lucide-react';
import { api } from '../lib/api';
import { tx } from '../lib/i18n';
import { Input } from '@imperal/ui-kit/controls';

/**
 * Answer an agent that waits on you, right on its card (owner 12-13: "cards with questions must have answers - in
 * the tray and in the Agents Room"): quick answers and your own words, sent into the agent's own session the way the
 * terminal does (gateway door /v1/agent/sessions/{id}/inject - the kernel takes it at the agent's next step).
 */
export async function sendToAgent(sessionId: string, text: string): Promise<boolean> {
  const steerIid = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s_${Date.now()}`;
  const res = await api.gateway<{ ok?: boolean }>(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/inject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, steer_iid: steerIid }),
  });
  return Boolean(res?.ok);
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
          <button
            key={q}
            type="button"
            disabled={busy}
            onClick={() => void send(q)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-2xs font-medium disabled:opacity-50 ${
 !options?.length && i === 1
 ? 'border-danger/35 text-danger hover:bg-danger/10'
 : 'border-success/40 text-success hover:bg-success/10'
 }`}
            title={tx('agentReplyBox.answer_the_agent', { q })}
          >
            {!options?.length && i === 1 ? <X className="h-3 w-3" /> : <Check className="h-3 w-3" />}
            {q}
          </button>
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
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void send(text)}
          title={tx('agentReplyBox.send_to_the_agent')}
          data-size="xs" className="button-base button-primary border shrink-0"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          {tx('agentReplyBox.answer')}
        </button>
      </div>
      {note && <div className={`text-2xs ${note.ok ? 'text-success' : 'text-danger'}`}>{note.text}</div>}
    </div>
  );
};
