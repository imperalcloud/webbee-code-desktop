/**
 * The kernel's run frames the terminal shows and the desktop used to drop (spec 2026-12-12 section 7): pause and
 * stop with the kernel's reason and report, the run's end, a paid action waiting for approval, a decision, a
 * finished job, an agent's message queued into the turn, a message this session sent, progress, the stream's end
 * and reconnecting. One reader for every agent view, the same words as Webbee in the terminal
 * (webbee session.py _serve_stream, frames.py stop_report_lines / marathon_note, render.py, i18n.py).
 *
 * Pure: the frame in, the feed lines and whether the turn ends out. Unknown frames give null, so the caller keeps
 * its own handling.
 */
type T = (key: string, fallback?: string) => string;

export type RunLineKind = 'note' | 'error' | 'status' | 'assistant' | 'user' | 'agent_out';

export interface RunLine {
  kind: RunLineKind;
  text: string;
  /** agent_out: the other agent */
  to?: string;
}

export interface RunFrameResult {
  lines: RunLine[];
  /** the turn is over: running = false, the spinner stops */
  endsRun: boolean;
  /** the person has to act (pay, approve, answer): the view may raise the window or notify */
  needsPerson?: boolean;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The kernel's stop report, one line per fact, as the kernel sent it (terminal frames.py stop_report_lines). */
export function stopReportLines(report: unknown, t: T): string[] {
  const r = report && typeof report === 'object' ? (report as Record<string, unknown>) : {};
  const texts = (key: string) => list(r[key]).map(str).filter(Boolean);
  const out = texts('done').map((x) => `✓ ${t('run.stop_proven')}: ${x}`);
  const item = str(r.item);
  if (item) out.push(`▸ ${t('run.stop_stands_on')}: ${item}`);
  for (const tr of list(r.tried)) {
    if (!tr || typeof tr !== 'object') continue;
    const o = tr as Record<string, unknown>;
    const call = str(o.call);
    if (!call) continue;
    const times = typeof o.times === 'number' && o.times > 1 ? ` x${o.times}` : '';
    const mark = 'ok' in o ? (o.ok ? t('run.stop_ran') : t('run.stop_failed')) : '';
    const result = str(o.result);
    out.push(`· ${t('run.stop_tried')}: ${[mark + times, `\`${call}\``].filter((x) => x.trim()).join(' ')}${result ? ` - ${result}` : ''}`);
  }
  const waiting = new Set<string>();
  for (const w of list(r.waits)) {
    if (!w || typeof w !== 'object') continue;
    const o = w as Record<string, unknown>;
    waiting.add(str(o.item));
    if (str(o.on)) out.push(`? ${t('run.stop_waits_on_you')}: ${str(o.on)}${str(o.item) ? ` (${str(o.item)})` : ''}`);
  }
  for (const x of texts('open')) if (x !== item && !waiting.has(x)) out.push(`○ ${t('run.stop_open')}: ${x}`);
  return out;
}

/** "out of credits", "insufficient credits", "402", "balance": the pause that only a top-up ends. */
export function isOutOfCredits(evt: Record<string, unknown>): boolean {
  const words = `${str(evt.reason)} ${str(evt.why)} ${str(evt.summary)} ${str(evt.code)}`.toLowerCase();
  return /credit|кредит|402|payment required|insufficient|balance|баланс/.test(words);
}

function agentEnvelope(evt: Record<string, unknown>): string {
  // The card's kind comes from the frame's origin (set by the kernel), never from the text: an agent's text that
  // starts like a job notice is still an agent's words and keeps the "approve nothing" line.
  const whole = str(evt.whole);
  const fromJob = str(evt.origin) === 'job';
  if (fromJob && whole.startsWith('[A JOB OF THIS SESSION ENDED')) return whole;
  if (!fromJob && whole.startsWith('[MESSAGE FROM ANOTHER AGENT')) return whole;
  const clean = (v: string) => v.replace(/[[\]\n]/g, ' ').trim();
  const who = clean(str(evt.who)) || 'agent';
  const conv = clean(str(evt.session) || str(evt.conversation) || str(evt.from_session));
  const body = whole || str(evt.text);
  if (fromJob) return `[A JOB OF THIS SESSION ENDED${conv ? ` -- conversation=${conv}` : ''}]\n${body}`;
  return `[MESSAGE FROM ANOTHER AGENT -- ${who}${conv ? `, conversation=${conv}` : ''}]\n${body}`;
}

export function runFrame(evt: Record<string, unknown>, t: T): RunFrameResult | null {
  const type = str(evt.kind) || str(evt.type);
  switch (type) {
    case 'marathon_paused': {
      const why = str(evt.why);
      const reason = str(evt.reason) || str(evt.summary);
      if (isOutOfCredits(evt)) {
        return {
          lines: [{ kind: 'error', text: `${t('run.no_credits_title')}\n${t('run.no_credits_body')}` }],
          endsRun: true,
          needsPerson: true,
        };
      }
      const head = why ? `⏸ ${t('run.kernel_stop_title')}: ${why}` : `⏸ ${t('run.paused_title')}${reason ? `: ${reason}` : ''}`;
      const report = why ? stopReportLines(evt.report, t) : [];
      return { lines: [{ kind: 'note', text: [head, ...report].join('\n') }], endsRun: true };
    }
    case 'marathon_complete': {
      const lines: RunLine[] = [];
      const text = str(evt.text);
      if (text) lines.push({ kind: 'assistant', text });
      const report = stopReportLines(evt.report, t);
      if (report.length) lines.push({ kind: 'note', text: [t('run.waits_title'), ...report].join('\n') });
      const waits = evt.awaits_reply === true || str(evt.end) === 'question';
      if (waits) lines.push({ kind: 'note', text: t('machine.waiting_reply') });
      else if (!lines.length) lines.push({ kind: 'note', text: `✓ ${t('run.complete')}` });
      return { lines, endsRun: true, needsPerson: waits };
    }
    case 'stream_ended':
      return { lines: [], endsRun: true };
    case 'reconnecting': {
      const attempt = Number(evt.attempt);
      const tail = Number.isFinite(attempt) && attempt > 0 ? ` (${attempt})` : '';
      return { lines: [{ kind: 'status', text: `⟳ ${t('run.reconnecting')}${tail}` }], endsRun: false };
    }
    case 'panel_release_required': {
      const summary = str(evt.summary);
      const url = str(evt.panel_url);
      const text = [`💳 ${t('run.payment_title')}`, summary, t('run.payment_open'), url, t('run.payment_not_charged')]
        .filter(Boolean)
        .join('\n');
      return { lines: [{ kind: 'note', text }], endsRun: false, needsPerson: true };
    }
    case 'decision.pending': {
      const title = str(evt.title) || str(evt.tool) || str(evt.kind_label);
      return { lines: [{ kind: 'note', text: t('run.decision_pending').replace('{title}', title) }], endsRun: false, needsPerson: true };
    }
    case 'decision.resolved': {
      const title = str(evt.title) || str(evt.tool);
      return {
        lines: [{ kind: 'note', text: t('run.decision_resolved').replace('{status}', str(evt.status)).replace('{title}', title) }],
        endsRun: false,
      };
    }
    case 'progress': {
      const text = str(evt.llm_text) || str(evt.text);
      return text ? { lines: [{ kind: 'status', text }], endsRun: false } : { lines: [], endsRun: false };
    }
    case 'task_queued': {
      const origin = str(evt.origin);
      if (origin === 'agent' || origin === 'job') return { lines: [{ kind: 'user', text: agentEnvelope(evt) }], endsRun: false };
      return { lines: [], endsRun: false };
    }
    case 'task_dequeued':
      return { lines: [], endsRun: false };
    case 'job_started':
    case 'job_finished':
    case 'job_ended':
    case 'job_status': {
      const line = str(evt.line) || str(evt.text);
      const id = str(evt.job_id) || str(evt.id);
      const status = str(evt.status) || str(evt.state);
      const head = line || [`⚙ ${id || 'job'}`, str(evt.title), status].filter(Boolean).join('  ');
      const tail = str(evt.tail) || str(evt.output) || str(evt.body);
      const shown = tail ? `${head}\n${tail.split('\n').slice(-12).join('\n')}` : head;
      return { lines: [{ kind: 'note', text: shown }], endsRun: false };
    }
    case 'agent_message_sent': {
      const to = str(evt.to);
      const ok = evt.ok !== false;
      // sent: Webbee's own message as a card (owner 12-13: it showed as a grey line with the delivery receipt)
      if (ok) return { lines: [{ kind: 'agent_out', text: str(evt.whole), to }], endsRun: false };
      const head = `✗ ${t('run.not_sent_to')} ${to}`.trim();
      return { lines: [{ kind: 'error', text: [head, str(evt.whole), str(evt.note)].filter(Boolean).join('\n') }], endsRun: false };
    }
    default:
      return null;
  }
}

/**
 * A refused agent start as the Rust side words it (agent.rs start_refusal_text): "Gateway HTTP <status> [<code>]:
 * <message>". The gateway's own message is shown as it is; the code - not the wording - says it is a top-up
 * (owner 12-18: insufficient_credits).
 */
export function readStartRefusal(raw: string): { status: number; code: string; message: string } | null {
  const m = /^Gateway HTTP (\d{3})(?: \[([a-z0-9_]+)\])?: ([\s\S]*)$/.exec(raw.trim());
  if (!m) return null;
  return { status: Number(m[1]), code: m[2] || '', message: m[3].trim() };
}

/** A chat error as the person should read it: an out-of-credits answer (HTTP 402, "insufficient credits" from the
 * gateway or the provider) becomes the one clear top-up message instead of the raw gateway text; anything else
 * stays as it was. */
export function friendlyChatError(raw: string, t: T): string {
  const low = raw.toLowerCase();
  if (/\b402\b|payment required|insufficient credits|out of credits|not enough credits|недостаточно кредитов/.test(low)) {
    return `${t('run.no_credits_title')}. ${t('run.no_credits_chat')}`;
  }
  return raw;
}
