import { useEffect, useState } from 'react';
import { localDb, type LocalAgentRow } from '../../lib/localDb';
import { accountTotals, EMPTY_TOTALS, feedWorkMs, type SessionTotals } from '../../lib/sessionTotals';
import { splitLocalFolderNote, type ShareRight } from '@imperal/ui-kit/work';
import type { AgentMode, AgentTimelineItem, AgentUsage, ConversationMessage, DesktopSettings, LiveTodoItem, ModelTier, PendingConfirm, WorkspaceProject } from '@imperal/ui-kit/work';
import type { WorkspaceScope } from '../../lib/osAccess';

export const AGENT_SESSIONS_STORAGE_KEY = 'webbee_desktop_agent_sessions_v1';
export const AGENT_SESSIONS_CHANGED_EVENT = 'webbee-local-agent-sessions-changed';
const MAX_PERSISTED_SESSIONS = 24;
/** Full local agent timeline retention in per-user SQLite (localStorage mirror remains strictly bounded under 350 KB). */
const MAX_PERSISTED_TIMELINE_ITEMS = 5000;

export interface PersistedAgentSession {
  id: string;
  /** Stable slot identifier sent to /v1/agent/sessions so parallel sessions stay isolated even in the same folder. */
  slotId: string;
  title: string;
  kind: 'local' | 'remote';
  remoteSessionId?: string;
  repoKey?: string;
  /** Bound local project folder where this session is strictly confined (null in whole-computer mode). */
  project: WorkspaceProject | null;
  /** Execution scope on this Desktop: `'computer'` (whole computer starting at `~`) or `'folder'` (strictly confined to `project.path`). */
  workspaceScope?: WorkspaceScope;
  mode: AgentMode;
  modelTier: ModelTier;
  marathon: boolean;
  timeline: AgentTimelineItem[];
  todos: LiveTodoItem[];
  usage: AgentUsage;
  /** the whole session's counter: steps, work time, tokens, credits (lib/sessionTotals) */
  totals?: SessionTotals;
  /** Last active gateway session/run id for stream routing and session continuity. */
  activeRunId: string | null;
  /** Linked cloud conversation id (universal Agent contract: seamless cloud <-> local folder upgrade via POST /v1/agent/sessions conversation_id). */
  conversationId?: string | null;
  /**
   * The project it was put in before the cloud knew it (owner 12-18: an agent made from a project's "+", or
   * dragged in, stayed "unassigned" / "You can share only with your own agents"). An agent gets its cloud id at its
   * first turn; until then it shows in this project and the grant is written the moment that id exists.
   */
  joinProject?: { id: string; name: string; right: ShareRight } | null;
  createdAt: string;
  updatedAt: string;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  createdAt: number;
  /** the id the kernel dedups and drops by (the terminal webbee's steer_iid) */
  steerIid?: string;
  /** origin surface of the queued message (e.g. 'agent' for sister messages, 'remote' for steer) */
  surface?: string;
  /** files from the file bus that go with it, by number (gateway 2761d1a: attachments [{file_id, name}]) */
  files?: AgentFileRef[];
}

/** One attached file, sent as a field - the same shape as /v1/chat/send's attachments */
export interface AgentFileRef {
  file_id: string;
  name: string;
}

export interface AgentSessionRuntimeState extends PersistedAgentSession {
  running: boolean;
  pendingConfirm: PendingConfirm | null;
  /** Current turn's proof mode as set by the Guide (strict notice emitted once per turn). */
  proofMode?: string;
  /** Follow-up messages queued by the user while the agent is busy; auto-dispatched FIFO on turn end. */
  queuedMessages: QueuedMessageItem[];
}

function normalizeAgentSlotId(raw?: string | null): string {
  const cleaned = (raw || '')
    .toLowerCase()
    .replace(/^desk[-_]?/, '')
    .replace(/[^0-9a-z]/g, '')
    .slice(0, 8);
  if (cleaned.length >= 4) return cleaned;
  const rand = Math.random().toString(36).slice(2, 8).replace(/[^0-9a-z]/g, '');
  return (rand || 'a1b2c3').padEnd(6, '0').slice(0, 6);
}

export function createLocalAgentSession(
  index: number,
  settings?: Partial<DesktopSettings> | null,
  project: WorkspaceProject | null = null,
  customTitle?: string,
  opts?: {
    conversationId?: string | null;
    timeline?: AgentTimelineItem[];
    workspaceScope?: WorkspaceScope;
  }
): AgentSessionRuntimeState {
  const rand = Math.random().toString(36).slice(2, 8).replace(/[^0-9a-z]/g, '');
  const nowIso = new Date().toISOString();
  const id = `agent_${Date.now()}_${rand}`;
  const slotId = normalizeAgentSlotId(rand);
  const convId = opts?.conversationId?.trim() || null;
  const workspaceScope: WorkspaceScope = project?.path?.trim()
    ? 'folder'
    : opts?.workspaceScope === 'folder'
      ? 'folder'
      : 'computer';
  return {
    id,
    slotId,
    title: customTitle?.trim() || (project ? project.name : `Agent #${index}`),
    kind: 'local',
    project,
    workspaceScope,
    mode: settings?.default_agent_mode || 'default',
    modelTier: settings?.default_model_tier || '',
    marathon: settings?.marathon_mode ?? true,
    timeline: opts?.timeline ? sanitizeTimeline(opts.timeline) : [],
    todos: [],
    usage: { tokens: 0, credits: 0 },
    activeRunId: null,
    conversationId: convId,
    createdAt: nowIso,
    updatedAt: nowIso,
    running: false,
    pendingConfirm: null,
    proofMode: '',
    queuedMessages: [],
  };
}

/**
 * Converts cloud conversation messages into AgentTimelineItem[] for seamless cloud -> local folder upgrade
 * without duplicating feed rendering logic.
 */
export function cloudMessagesToTimeline(messages: ConversationMessage[]): AgentTimelineItem[] {
  const out: AgentTimelineItem[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m) continue;
    const role = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const rawText = (m.content || '').trim();
    const cleanedText = role === 'user' ? splitLocalFolderNote(rawText).text.trim() : rawText;
    if (!cleanedText) continue;
    const parsedTs = m.created_at ? Date.parse(m.created_at) : NaN;
    const timestamp = Number.isFinite(parsedTs) ? parsedTs : Date.now() - (messages.length - i) * 1000;
    out.push({
      id: m.id || `cloud_${role}_${i}_${timestamp}`,
      kind: role,
      text: cleanedText,
      timestamp,
      streaming: false,
      ...(m.id ? { serverId: m.id } : {}),
    });
  }
  return sanitizeTimeline(out);
}

/** Finds an existing local agent session already linked to a given cloud conversation id. */
export function findLocalAgentByConversationId(
  sessions: AgentSessionRuntimeState[],
  conversationId: string | null | undefined
): AgentSessionRuntimeState | null {
  const cid = (conversationId || '').trim();
  if (!cid) return null;
  return sessions.find((s) => (s.conversationId || '').trim() === cid) ?? null;
}

export function createRemoteAgentSession(
  remote: { id: string; title?: string; repo_key?: string; slot_id?: string },
  settings?: Partial<DesktopSettings> | null,
  project: WorkspaceProject | null = null,
  attachedNote?: string
): AgentSessionRuntimeState {
  const nowIso = new Date().toISOString();
  return {
    id: `remote_${remote.id}`,
    slotId: normalizeAgentSlotId(remote.slot_id || remote.id.slice(-6)),
    title: remote.title || remote.repo_key || remote.id,
    kind: 'remote',
    remoteSessionId: remote.id,
    repoKey: remote.repo_key,
    project,
    mode: settings?.default_agent_mode || 'default',
    modelTier: settings?.default_model_tier || '',
    marathon: settings?.marathon_mode ?? true,
    timeline: attachedNote
      ? [
          {
            id: `note_${Date.now()}`,
            kind: 'note',
            text: attachedNote,
            timestamp: Date.now(),
          },
        ]
      : [],
    todos: [],
    usage: { tokens: 0, credits: 0 },
    activeRunId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    running: false,
    pendingConfirm: null,
    proofMode: '',
    queuedMessages: [],
  };
}

function sanitizeTimeline(items: unknown): AgentTimelineItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is AgentTimelineItem => Boolean(item && typeof item === 'object' && 'id' in item && 'kind' in item))
    .slice(-MAX_PERSISTED_TIMELINE_ITEMS)
    .map((item) => ({
      ...item,
      streaming: false,
    }));
}

/** A saved counter; a stretch left open by a quit while running is closed at the session's last change */
function loadTotals(s: PersistedAgentSession): SessionTotals {
  const raw = (s.totals && typeof s.totals === 'object' ? s.totals : null) as Partial<SessionTotals> | null;
  if (!raw) {
    const seeded = accountTotals<{ running: boolean; usage: AgentUsage; timeline: AgentTimelineItem[]; totals?: SessionTotals }>(
      undefined,
      { running: false, usage: { tokens: 0, credits: 0 }, timeline: sanitizeTimeline(s.timeline) },
      Date.now()
    );
    return { ...(seeded.totals ?? EMPTY_TOTALS), workMs: feedWorkMs(sanitizeTimeline(s.timeline)), workSeeded: true };
  }
  const t: SessionTotals = {
    steps: Number(raw.steps) || 0,
    workMs: Number(raw.workMs) || 0,
    tokens: Number(raw.tokens) || 0,
    credits: Number(raw.credits) || 0,
    seenTools: Array.isArray(raw.seenTools) ? raw.seenTools.filter((x): x is string => typeof x === 'string') : [],
  };
  // a session counted before the clock existed: its time is read back from its feed, once
  if (!raw.workSeeded) {
    t.workMs = Math.max(t.workMs, feedWorkMs(sanitizeTimeline(s.timeline)));
  }
  t.workSeeded = true;
  const started = Number(raw.runStartedAt) || 0;
  const last = Date.parse(s.updatedAt || '') || 0;
  if (started && last > started) t.workMs += last - started;
  return t;
}

/** A saved project to join, only when whole */
function loadJoinProject(raw: unknown): PersistedAgentSession['joinProject'] {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  return { id: r.id, name: typeof r.name === 'string' ? r.name : '', right: r.right === 'view' ? 'view' : 'work' };
}

export function loadPersistedAgentSessions(): AgentSessionRuntimeState[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(AGENT_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s): s is PersistedAgentSession => Boolean(s && typeof s === 'object' && typeof s.id === 'string'))
      .slice(0, MAX_PERSISTED_SESSIONS)
      .map((s) => ({
        id: s.id,
        slotId: normalizeAgentSlotId(typeof s.slotId === 'string' && s.slotId.trim() ? s.slotId : s.id.slice(-6)),
        title: typeof s.title === 'string' && s.title.trim() ? s.title : 'Agent Session',
        kind: s.kind === 'remote' ? 'remote' : 'local',
        remoteSessionId: typeof s.remoteSessionId === 'string' ? s.remoteSessionId : undefined,
        repoKey: typeof s.repoKey === 'string' ? s.repoKey : undefined,
        project:
          s.project && typeof s.project === 'object' && typeof s.project.path === 'string'
            ? s.project
            : null,
        workspaceScope:
          s.project && typeof s.project === 'object' && typeof s.project.path === 'string' && s.project.path.trim()
            ? 'folder'
            : s.workspaceScope === 'folder'
              ? 'folder'
              : 'computer',
        mode: s.mode === 'plan' || s.mode === 'autopilot' ? s.mode : 'default',
        modelTier:
          s.modelTier === 'webbeesmart' || s.modelTier === 'supersmart' || s.modelTier === 'ultrasmart'
            ? s.modelTier
            : '',
        marathon: typeof s.marathon === 'boolean' ? s.marathon : true,
        timeline: sanitizeTimeline(s.timeline),
        todos: Array.isArray(s.todos) ? s.todos : [],
        // the session's own totals are kept too (owner 12-14: the counter fell back to one turn after a restart)
        usage:
          s.usage && typeof s.usage === 'object'
            ? {
                tokens: Number(s.usage.tokens) || 0,
                credits: Number(s.usage.credits) || 0,
                ...(s.usage.session_tokens != null ? { session_tokens: Number(s.usage.session_tokens) || 0 } : {}),
                ...(s.usage.session_credits != null ? { session_credits: Number(s.usage.session_credits) || 0 } : {}),
                ...(s.usage.session_split && typeof s.usage.session_split === 'object' ? { session_split: s.usage.session_split } : {}),
              }
            : { tokens: 0, credits: 0 },
        totals: loadTotals(s),
        activeRunId: typeof s.activeRunId === 'string' && s.activeRunId.trim() ? s.activeRunId : null,
        conversationId: typeof s.conversationId === 'string' && s.conversationId.trim() ? s.conversationId.trim() : null,
        joinProject: loadJoinProject(s.joinProject),
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
        updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : new Date().toISOString(),
        running: false,
        pendingConfirm: null,
        proofMode: '',
        queuedMessages: [],
      }));
  } catch {
    return [];
  }
}

const MAX_LOCALSTORAGE_AGENT_BYTES = 350_000;
const MAX_LOCALSTORAGE_TIMELINE_ITEMS = 24;
const MAX_LOCALSTORAGE_TEXT_CHARS = 1200;

/**
 * Compact mirror of agent sessions for `window.localStorage` (sync 0ms boot fallback).
 * Full timelines (up to 200 items, untruncated) live in per-user SQLite (`local_db`).
 * Keeping localStorage strictly under ~350 KB prevents WebKit's 5 MB QuotaExceededError
 * from breaking `localFirstSync`, `outbox`, and `conv_project_map` persistence.
 */
export function compactAgentSessionsForLocalStorage(
  sessions: PersistedAgentSession[]
): PersistedAgentSession[] {
  const shrink = (
    list: PersistedAgentSession[],
    maxTimeline: number,
    maxText: number
  ): PersistedAgentSession[] =>
    list.map((s) => ({
      ...s,
      timeline: maxTimeline <= 0
        ? []
        : s.timeline.slice(-maxTimeline).map((item) => {
            const compact: AgentTimelineItem = {
              id: item.id,
              kind: item.kind,
              text:
                typeof item.text === 'string' && item.text.length > maxText
                  ? `${item.text.slice(0, maxText)}…`
                  : item.text,
              timestamp: item.timestamp,
              streaming: false,
            };
            if (item.tool) compact.tool = item.tool;
            if (item.phase) compact.phase = item.phase;
            if (item.ok !== undefined) compact.ok = item.ok;
            if (item.durationMs !== undefined) compact.durationMs = item.durationMs;
            if (item.serverId) compact.serverId = item.serverId;
            if (item.stopReason) compact.stopReason = item.stopReason;
            return compact;
          }),
    }));

  const tiers: Array<[number, number]> = [
    [MAX_LOCALSTORAGE_TIMELINE_ITEMS, MAX_LOCALSTORAGE_TEXT_CHARS],
    [8, 400],
    [2, 200],
    [0, 0],
  ];
  for (const [maxItems, maxText] of tiers) {
    const candidate = shrink(sessions, maxItems, maxText);
    if (JSON.stringify(candidate).length <= MAX_LOCALSTORAGE_AGENT_BYTES) {
      return candidate;
    }
  }
  return shrink(sessions.slice(0, 12), 0, 0);
}

let pendingAgentSaveSessions: AgentSessionRuntimeState[] | null = null;
let pendingAgentSaveSkipLocalDb = false;
let pendingAgentSaveTimer: ReturnType<typeof setTimeout> | null = null;
let agentSaveUnloadHooked = false;

function performSavePersistedAgentSessions(
  sessions: AgentSessionRuntimeState[],
  opts?: { skipLocalDb?: boolean }
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedAgentSession[] = sessions
      .slice(0, MAX_PERSISTED_SESSIONS)
      .map((s) => ({
        id: s.id,
        slotId: s.slotId,
        title: s.title,
        kind: s.kind,
        remoteSessionId: s.remoteSessionId,
        repoKey: s.repoKey,
        project: s.project,
        workspaceScope: s.project?.path?.trim()
          ? 'folder'
          : s.workspaceScope === 'folder'
            ? 'folder'
            : 'computer',
        mode: s.mode,
        modelTier: s.modelTier,
        marathon: s.marathon,
        timeline: sanitizeTimeline(s.timeline),
        todos: s.todos,
        usage: s.usage,
        totals: s.totals,
        activeRunId: s.activeRunId,
        conversationId: s.conversationId ?? null,
        joinProject: s.joinProject ?? null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }));
    const compactMirror = compactAgentSessionsForLocalStorage(payload);
    try {
      window.localStorage.setItem(AGENT_SESSIONS_STORAGE_KEY, JSON.stringify(compactMirror));
    } catch {
      // Fallback: strip timelines completely from localStorage mirror (full timeline is in SQLite)
      try {
        window.localStorage.setItem(
          AGENT_SESSIONS_STORAGE_KEY,
          JSON.stringify(compactAgentSessionsForLocalStorage(payload.slice(0, 8)).map((s) => ({ ...s, timeline: [] })))
        );
      } catch {
        // ignore quota errors
      }
    }
    window.dispatchEvent(new CustomEvent(AGENT_SESSIONS_CHANGED_EVENT));
    if (!opts?.skipLocalDb) {
      const now = new Date().toISOString();
      const agentRows: LocalAgentRow[] = payload.map((s) => ({
        id: s.id,
        session_id: s.activeRunId || s.remoteSessionId || s.id,
        owner_id: '',
        project_id: s.joinProject?.id ?? null,
        category: 'local',
        updated_at: s.updatedAt || s.createdAt || now,
        data_json: JSON.stringify(s),
      }));
      void localDb.replaceAgentsForCategory('local', agentRows).catch(() => {});
    }
  } catch {
    // ignore quota / storage errors
  }
}

export function flushPersistedAgentSessions(): void {
  if (pendingAgentSaveTimer) {
    clearTimeout(pendingAgentSaveTimer);
    pendingAgentSaveTimer = null;
  }
  const sessions = pendingAgentSaveSessions;
  if (!sessions) return;
  const skipLocalDb = pendingAgentSaveSkipLocalDb;
  pendingAgentSaveSessions = null;
  pendingAgentSaveSkipLocalDb = false;
  performSavePersistedAgentSessions(sessions, { skipLocalDb });
}

export function savePersistedAgentSessions(
  sessions: AgentSessionRuntimeState[],
  opts?: { skipLocalDb?: boolean; immediate?: boolean; debounceMs?: number }
): void {
  if (typeof window === 'undefined') return;
  if (!agentSaveUnloadHooked && typeof window.addEventListener === 'function') {
    agentSaveUnloadHooked = true;
    window.addEventListener('pagehide', flushPersistedAgentSessions);
    window.addEventListener('beforeunload', flushPersistedAgentSessions);
  }
  const debounceMs = opts?.immediate ? 0 : (opts?.debounceMs ?? 0);
  if (debounceMs <= 0) {
    pendingAgentSaveSessions = null;
    if (pendingAgentSaveTimer) {
      clearTimeout(pendingAgentSaveTimer);
      pendingAgentSaveTimer = null;
    }
    performSavePersistedAgentSessions(sessions, opts);
    return;
  }
  pendingAgentSaveSessions = sessions;
  pendingAgentSaveSkipLocalDb = Boolean(opts?.skipLocalDb);
  if (pendingAgentSaveTimer) {
    clearTimeout(pendingAgentSaveTimer);
  }
  pendingAgentSaveTimer = setTimeout(() => {
    flushPersistedAgentSessions();
  }, debounceMs);
}

export async function hydrateCachedAgentSessions(): Promise<AgentSessionRuntimeState[]> {
  try {
    const rows = (await localDb.listAgents()).filter(
      (r) => !r.category || r.category === 'local'
    );
    if (!rows.length) return [];
    const out: AgentSessionRuntimeState[] = [];
    for (const r of rows) {
      try {
        const s = JSON.parse(r.data_json) as PersistedAgentSession;
        if (!s || typeof s.id !== 'string') continue;
        out.push({
          id: s.id,
          slotId: normalizeAgentSlotId(typeof s.slotId === 'string' && s.slotId.trim() ? s.slotId : s.id.slice(-6)),
          title: typeof s.title === 'string' && s.title.trim() ? s.title : s.project?.name || 'Agent Session',
          kind: s.kind === 'remote' ? 'remote' : 'local',
          remoteSessionId: typeof s.remoteSessionId === 'string' ? s.remoteSessionId : undefined,
          repoKey: typeof s.repoKey === 'string' ? s.repoKey : undefined,
          project:
            s.project && typeof s.project === 'object' && typeof s.project.path === 'string'
              ? s.project
              : null,
          workspaceScope:
            s.project && typeof s.project === 'object' && typeof s.project.path === 'string' && s.project.path.trim()
              ? 'folder'
              : s.workspaceScope === 'folder'
                ? 'folder'
                : 'computer',
          mode: s.mode === 'plan' || s.mode === 'autopilot' ? s.mode : 'default',
          modelTier:
            s.modelTier === 'webbeesmart' || s.modelTier === 'supersmart' || s.modelTier === 'ultrasmart'
              ? s.modelTier
              : '',
          marathon: typeof s.marathon === 'boolean' ? s.marathon : true,
          running: false,
          activeRunId: typeof s.activeRunId === 'string' && s.activeRunId.trim() ? s.activeRunId : null,
          conversationId: typeof s.conversationId === 'string' && s.conversationId.trim() ? s.conversationId.trim() : null,
          joinProject: loadJoinProject(s.joinProject),
          timeline: sanitizeTimeline(s.timeline),
          todos: Array.isArray(s.todos) ? s.todos : [],
          pendingConfirm: null,
          usage:
            s.usage && typeof s.usage === 'object'
              ? {
                  tokens: Number(s.usage.tokens) || 0,
                  credits: Number(s.usage.credits) || 0,
                  ...(s.usage.session_tokens != null ? { session_tokens: Number(s.usage.session_tokens) || 0 } : {}),
                  ...(s.usage.session_credits != null ? { session_credits: Number(s.usage.session_credits) || 0 } : {}),
                  ...(s.usage.session_split && typeof s.usage.session_split === 'object' ? { session_split: s.usage.session_split } : {}),
                }
              : { tokens: 0, credits: 0 },
          totals: loadTotals(s),
          createdAt: typeof s.createdAt === 'string' ? s.createdAt : r.updated_at,
          updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : r.updated_at,
          proofMode: '',
          queuedMessages: [],
        });
      } catch {
        // skip malformed cache row
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Collect every cloud/local identifier belonging to Desktop agent sessions opened on THIS computer,
 * so the OS tray, Activity Hub, and sidebar classify them strictly as local (never under Cloud).
 */
export function getPersistedLocalSessionIds(): string[] {
  const sessions = loadPersistedAgentSessions();
  const ids = new Set<string>();
  for (const s of sessions) {
    if (s.id?.trim()) ids.add(s.id.trim());
    if (s.remoteSessionId?.trim()) ids.add(s.remoteSessionId.trim());
    if (s.activeRunId?.trim()) ids.add(s.activeRunId.trim());
  }
  return Array.from(ids);
}

/** Reactive hook returning all local Desktop agent session identifiers on this machine. */
export function useLocalAgentSessionIds(): string[] {
  const [ids, setIds] = useState<string[]>(() => getPersistedLocalSessionIds());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      const next = getPersistedLocalSessionIds();
      setIds((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next
      );
    };
    window.addEventListener(AGENT_SESSIONS_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AGENT_SESSIONS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return ids;
}


/**
 * The one id an agent has in the cloud (owner 12-13: sharing with a desktop agent failed - the local id is unknown
 * to the cloud and cannot be checked there). The remote session id, else the session id the cloud gave at the first
 * turn. Null until the agent has run once: such an agent cannot be shared yet.
 */
export function agentCloudId(s: { remoteSessionId?: string | null; activeRunId?: string | null }): string | null {
  return (s.remoteSessionId && s.remoteSessionId.trim()) || (s.activeRunId && s.activeRunId.trim()) || null;
}

/**
 * True when an identifier is a local-only Desktop agent tab id (`agent_<timestamp>_<rand>`)
 * that has never been registered on the cloud gateway and would trigger `403 not_your_agent` on POST /v1/shares.
 */
export function isLocalOnlyAgentId(id: string | null | undefined): boolean {
  const trimmed = (id || '').trim();
  return /^agent_\d+_[a-z0-9]+$/i.test(trimmed);
}


/** Where this turn's answer bubble is: the last assistant item after the person's last message, or -1. */
/**
 * The answer bubble a new piece of text continues: only the one still being written (streaming) in this turn
 * (owner 12-13: duplicates, when a status line came in between). A finished answer is never written over (owner
 * 12-13: in a marathon every milestone and the final answer replaced the turn's FIRST answer, far up the feed, so
 * the final answer was never seen at the bottom) - a new answer gets its own bubble.
 */
export function turnAnswerIndex(timeline: Array<{ kind: string; streaming?: boolean }>): number {
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const m = timeline[i];
    if (m.kind === 'user') return -1;
    if (m.kind === 'assistant') return m.streaming ? i : -1;
  }
  return -1;
}

/** An answer of this turn with the same words (owner 12-13: "the answers are duplicated" - a marathon's end frame and
 *  its final both carry the closing text): the second copy is not added. */
export function sameTextIndex(timeline: Array<{ kind: string; text?: string }>, text?: string): number {
  const want = (text || '').trim();
  if (!want) return -1;
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const m = timeline[i];
    if (m.kind === 'user') return -1;
    if (m.kind === 'assistant' && (m.text || '').trim() === want) return i;
  }
  return -1;
}

/** The bubble that already holds this answer (the same message id came again): it is replaced, not repeated. */
export function sameAnswerIndex(timeline: Array<{ kind: string; serverId?: string }>, serverId?: string): number {
  if (!serverId) return -1;
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    if (timeline[i].kind === 'assistant' && timeline[i].serverId === serverId) return i;
  }
  return -1;
}
