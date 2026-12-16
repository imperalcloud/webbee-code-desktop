import { currentLocale, tx } from './i18n';
/**
 * Who an agent is, said one way on every screen (owner 12-14: the sidebar, the hive and "Add an agent to the project"
 * each guessed on their own - eight "Webbee" rows, bare numbers, cut names). One rule here:
 *  - a person's own chat with Webbee (desktop, panel, Telegram, phone, an automation run) is NOT an agent;
 *  - an agent is named by its own name, else by what it does - no session numbers;
 *  - where it lives: this computer, the cloud, or outside through MCP;
 *  - what it does and when it last moved, in one short line.
 */

export interface CloudAgentLike {
  id: string;
  name?: string;
  title?: string;
  surface?: string;
  source?: string;
  task?: string;
  project?: string;
  state?: string;
  need?: string;
  moved_at?: number;
  updatedAt?: number;
}

const PERSON_CHAT_SURFACE =
  /^(desktop|panel|web|web-panel|webpanel|telegram|ios|ios-phone|ios-ipad|ios-watch|iphone|ipad|watch|android|android-phone|mobile|background|automation|email)$/i;

/** A person's own chat with Webbee or an automation run - not an agent one adds or opens as an agent */
export function isPersonChat(g: CloudAgentLike): boolean {
  if (PERSON_CHAT_SURFACE.test((g.surface || g.source || '').trim())) return true;
  const name = (g.name || g.title || '').trim();
  // Webbee herself, or a row named only by a number (a chat id) - there is no agent behind it to pick
  return /^webbee$/i.test(name) || /^\d+$/.test(name);
}

export function agentWhere(g: CloudAgentLike): 'cloud' | 'mcp' {
  return (g.surface || '').toLowerCase() === 'mcp' || g.id.startsWith('mcp-') ? 'mcp' : 'cloud';
}

/** A name from words: session numbers and ids out, trailing punctuation off; the row cuts it to its width */
export function cleanAgentName(raw: string, fallback: string): string {
  const words = raw
    .replace(/<[^>]*>?/g, ' ')
    .replace(/\b(agent|mcp)[-_][0-9a-z_-]{8,}\b\s*[·:-]?\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => !/^[0-9a-f]{8,}[:.,;]*$/i.test(w))
    .slice(0, 10)
    .join(' ')
    .replace(/[\s:;,.\-–—(]+$/, '');
  return words || fallback;
}

export function agentDisplayName(g: CloudAgentLike): string {
  const fallback = tx('agentDirectory.agent');
  const own = cleanAgentName(g.name || g.title || '', '');
  const generic = !own || /^(agent|агент)\b/i.test(own);
  return generic ? cleanAgentName(g.task || '', fallback) : own;
}

/** "2 min", "3 h", "Dec 12" - how long ago it last moved */
export function sinceWords(sec: number | undefined, nowMs = Date.now()): string {
  if (!sec) return '';
  const ms = sec > 1e12 ? sec : sec * 1000;
  const d = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (d < 60) return tx('agentDirectory.just_now');
  if (d < 3600) return `${Math.floor(d / 60)} ${tx('agentDirectory.min')}`;
  if (d < 86400) return `${Math.floor(d / 3600)} ${tx('agentDirectory.h')}`;
  return new Date(ms).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short' });
}

/** Its state in a word: works / waits for you / failed / free, with how long ago when free */
export function agentStateWord(state: string | undefined, movedAt: number | undefined): string {
  if (state === 'work') return tx('agentDirectory.working');
  if (state === 'wait') return tx('agentDirectory.waits_for_you');
  if (state === 'fail') return tx('agentDirectory.failed');
  const since = sinceWords(movedAt);
  // not "free" (it read like a price): an agent with nothing to do is "unoccupied" (owner 12-16)
  return since ? (tx('agentDirectory.seen', { since })) : tx('agentDirectory.unoccupied');
}

/** One short line under the name: what it does, and where */
export function agentWhatLine(g: CloudAgentLike): string {
  const task = cleanAgentName(g.need && g.state === 'wait' ? g.need : g.task || '', '');
  const where = agentWhere(g) === 'mcp' ? (tx('agentDirectory.outside_through_mcp')) : tx('agentDirectory.in_the_cloud');
  return [task, g.project ? (tx('agentDirectory.project', { project: g.project })) : '', where].filter(Boolean).join(' · ');
}
