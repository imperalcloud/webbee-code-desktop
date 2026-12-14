/**
 * A message from another agent session, parsed the way the terminal does (webbee blocks.py parse_agent_message),
 * so the feed shows it as an agent card (who, session, topic, body) and never as a bubble of the human
 * (spec 2026-12-12 section 2). Never throws; a broken envelope keeps the raw text visible.
 */
export interface ParsedAgentMessage {
  kind: 'agent' | 'job';
  who: string;
  session: string;
  about: string;
  body: string;
}

const ENVELOPES = ['[MESSAGE FROM ANOTHER AGENT', '[A JOB OF THIS SESSION ENDED'] as const;
const CONV_RE = /conversation=([A-Za-z0-9_.:-]+)/;
const THREAD_RE = /^\(thread:[^)]*?(?:about:\s*([^)]*))?\)\s*$/;

function friendlySender(raw: string): string {
  const s = raw.trim().replace(/^[.,;:]+|[.,;:]+$/g, '');
  const low = s.toLowerCase();
  if (!s || low === 'another session' || low === 'agent') return '';
  if (low.includes('imperal-mcp') && !low.includes('claude')) return 'Claude (imperal-mcp)';
  return s;
}

/** True when the message is an agent's or a job's words and must not be drawn as the person's. */
export function isAgentMessage(content: string | null | undefined, surface?: string | null): boolean {
  if (surface === 'agent') return true;
  const text = (content ?? '').trimStart();
  return ENVELOPES.some((p) => text.startsWith(p));
}

export function parseAgentMessage(content: string | null | undefined): ParsedAgentMessage {
  const raw = (content ?? '').replace(/\r\n?/g, '\n').trim();
  const kind: ParsedAgentMessage['kind'] = raw.startsWith(ENVELOPES[1]) ? 'job' : 'agent';
  let who = '';
  let session = '';
  let about = '';
  let body = raw;

  if (ENVELOPES.some((p) => raw.startsWith(p))) {
    const close = raw.indexOf(']');
    if (close !== -1) {
      const header = raw.slice(1, close);
      body = raw.slice(close + 1).replace(/^\n+/, '').trim();
      session = (CONV_RE.exec(header)?.[1] ?? '').replace(/[.:]+$/, '');
      const dash = header.indexOf('--');
      if (dash !== -1 && kind === 'agent') {
        who = friendlySender(header.slice(dash + 2).split('conversation=')[0]);
      }
    } else {
      const nl = raw.indexOf('\n');
      session = (CONV_RE.exec(nl === -1 ? raw : raw.slice(0, nl))?.[1] ?? '').replace(/[.:]+$/, '');
      if (nl !== -1 && raw.slice(nl + 1).trim()) body = raw.slice(nl + 1).trim();
    }
    // "(thread: id=...; answers ...; about: <topic>)" is the kernel's threading line: shown as the topic.
    const lines = body.split('\n');
    const thread = THREAD_RE.exec(lines[0]?.trim() ?? '');
    if (thread) {
      // the kernel's own hint to the models ("; expects an answer -- reply with reply_to='…'") is not the topic
      about = (thread[1] ?? '').replace(/;?\s*expects an answer\b[\s\S]*$/i, '').trim();
      body = lines.slice(1).join('\n').trim();
    }
  }
  return { kind, who: who || (kind === 'job' ? 'kernel' : 'agent'), session, about, body };
}

/** The tail of a session id, short enough for a card header ("mcp-…-dfeb3ba7a280" -> "dfeb3ba7a280"). */
export function shortSession(session: string, max = 14): string {
  const tail = session.split('-').pop() || session;
  return tail.length > max ? `${tail.slice(0, max - 1)}…` : tail;
}

/** The local-folder line the desktop puts before a message for the agent ("[Active local folder: name (path)]"):
 * the agent needs it, the person does not read it as their words. Split off for display; the text sent is unchanged. */
export function splitLocalFolderNote(content: string | null | undefined): { folder: string | null; text: string } {
  const raw = content ?? '';
  const m = /^\[Active local folder: ([^\]\n]*?)(?: \([^)\n]*\))?\]\n?/.exec(raw);
  if (!m) return { folder: null, text: raw };
  return { folder: m[1].trim() || null, text: raw.slice(m[0].length) };
}
