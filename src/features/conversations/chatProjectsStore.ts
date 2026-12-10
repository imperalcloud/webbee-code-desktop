/**
 * Chat Projects, Pinned Threads, and Conversation-to-Project grouping persistence.
 *
 * Syncs with gateway `PATCH /v1/conversations/{id}` when available and mirrors
 * assignments locally so Projects and Pins remain instant and durable across
 * Desktop, Tauri, and preview sessions.
 */

export interface ChatProject {
  id: string;
  name: string;
  createdAt: string;
}

const PROJECTS_KEY = 'webbee_desktop_chat_projects_v1';
const CONV_PROJECT_MAP_KEY = 'webbee_desktop_conv_project_map_v1';
const PINNED_CONVS_KEY = 'webbee_desktop_pinned_convs_v1';

export function makeChatProjectId(): string {
  return `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadChatProjects(): ChatProject[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ChatProject =>
          Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string')
      )
      .map((item) => ({
        id: item.id.trim(),
        name: item.name.trim(),
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      }))
      .filter((item) => item.id.length > 0 && item.name.length > 0);
  } catch {
    return [];
  }
}

export function saveChatProjects(projects: ChatProject[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // ignore storage quota errors
  }
}

export function loadConversationProjectMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CONV_PROJECT_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        out[k.trim()] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveConversationProjectMap(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CONV_PROJECT_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function loadPinnedConversationMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PINNED_CONVS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'boolean') {
        out[k.trim()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePinnedConversationMap(map: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PINNED_CONVS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}
