import React, { useState } from 'react';
import { Check, Loader2, Send, X } from 'lucide-react';
import { api } from '../lib/api';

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

export const AgentReplyBox: React.FC<{ sessionId: string; isRu: boolean; options?: string[] }> = ({ sessionId, isRu, options }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const quick = options && options.length
    ? options.slice(0, 4)
    : isRu
      ? ['Да, продолжай', 'Нет, подожди']
      : ['Yes, go on', 'No, wait'];

  const send = async (t: string) => {
    const body = t.trim();
    if (!body) return;
    setBusy(true);
    setNote(null);
    try {
      const ok = await sendToAgent(sessionId, body);
      setNote(ok ? { ok: true, text: isRu ? 'Ответ отправлен агенту.' : 'Sent to the agent.' } : { ok: false, text: isRu ? 'Агент не принял ответ.' : 'The agent did not take it.' });
      if (ok) setText('');
    } catch (e) {
      const status = (e as { status?: number })?.status;
      // the gateway does not yet write into AI agent (MCP) sessions from here - say it plainly (owner 12-13)
      setNote({
        ok: false,
        text:
          status === 403 || status === 404
            ? isRu
              ? 'Этот агент пока не принимает ответы отсюда - ответь ему в его окне. Скоро заработает и здесь.'
              : 'This agent does not take answers from here yet - answer it in its own window. Coming here soon.'
            : (isRu ? 'Не отправилось: ' : 'Not sent: ') + (e instanceof Error ? e.message : String(e)),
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
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium disabled:opacity-50 ${
              !options?.length && i === 1
                ? 'border-[var(--imp-color-danger)]/35 text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10'
                : 'border-[var(--imp-color-success)]/40 text-[var(--imp-color-success)] hover:bg-[var(--imp-color-success)]/10'
            }`}
            title={isRu ? `Ответить агенту: «${q}»` : `Answer the agent: "${q}"`}
          >
            {!options?.length && i === 1 ? <X className="h-3 w-3" /> : <Check className="h-3 w-3" />}
            {q}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1 min-w-0">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send(text);
          }}
          placeholder={isRu ? 'Свой ответ агенту…' : 'Your answer to the agent…'}
          className="flex-1 min-w-0 rounded-[var(--imp-radius-sm)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-2 py-1 text-[11px] text-[var(--imp-color-text)]"
        />
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void send(text)}
          title={isRu ? 'Отправить агенту' : 'Send to the agent'}
          className="shrink-0 inline-flex items-center gap-1 rounded-[var(--imp-radius-sm)] bg-[var(--imp-color-primary)] px-2 py-1 text-[10px] font-semibold text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          {isRu ? 'Ответить' : 'Answer'}
        </button>
      </div>
      {note && <div className={`text-[10px] ${note.ok ? 'text-[var(--imp-color-success)]' : 'text-[var(--imp-color-danger)]'}`}>{note.text}</div>}
    </div>
  );
};
