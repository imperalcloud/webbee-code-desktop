/**
 * Canonical state, ordering, collapse persistence, and status-priority logic for the
 * Webbee Desktop 4-Zone Shell (Variant A) + Sidebar Vlad v4 (5 sections without Files).
 *
 * Sections (exact order, without Files per owner decision U2968):
 *   1. chats       — unassigned Chats
 *   2. agents      — unassigned Agents
 *   3. projects    — Projects (each with up to 4 non-empty groups: agent, automation, chat, orchestra)
 *   4. automations — unassigned Automations
 *   5. orchestra   — unassigned Orchestra rooms/pipelines
 *
 * This module is pure TypeScript (no JSX, no CSS) so it works identically across
 * tests, Tauri desktop runtime, and browser preview, and stays decoupled from the
 * `@imperal/ui-kit` visual primitives being built by the ui-kit sister.
 */

import type { AgentMode, ModelTier } from '@imperal/ui-kit/work';
import type { ChatProjectRole } from '../features/conversations/chatProjectsStore';
import type { ResourceAccess } from './accessContract';
import type { LiveAgentGroup } from './liveAgents';

export type WorkspaceSidebarSectionKey =
  | 'projects'
  | 'chats'
  | 'automations'
  | 'orchestra';

export type WorkspaceItemKind = 'agent' | 'automation' | 'chat' | 'orchestra';

export type WorkspaceChatCategory = 'folder_agent' | 'cloud_chat' | 'chat';

export const WORKSPACE_CHAT_CATEGORY_ORDER: readonly WorkspaceChatCategory[] = [
  'folder_agent',
  'cloud_chat',
  'chat',
] as const;

export type WorkspaceSurfaceSubgroupKey =
  | 'desktop'
  | 'panel'
  | 'mobile'
  | 'telegram'
  | 'terminal'
  | 'shared';

export const WORKSPACE_SURFACE_SUBGROUP_ORDER: readonly WorkspaceSurfaceSubgroupKey[] = [
  'desktop',
  'panel',
  'mobile',
  'telegram',
  'terminal',
  'shared',
] as const;

export const WORKSPACE_SIDEBAR_SECTIONS: readonly WorkspaceSidebarSectionKey[] = [
  'projects',
  'chats',
  'automations',
  'orchestra',
] as const;

/** Order of sub-groups inside an expanded Project (Chats & Agents unified like port 4173). */
export const WORKSPACE_PROJECT_GROUP_ORDER: readonly WorkspaceItemKind[] = [
  'chat',
  'automation',
  'orchestra',
] as const;

export type WorkspaceProjectConnection = 'local' | 'cloud' | null;

/** Left-of-icon status signal (error > working > attention > unseen, matching 4173). */
export type WorkspaceItemSignal = 'error' | 'attention' | 'unseen' | null;

export interface WorkspaceSidebarItem {
  id: string;
  kind: WorkspaceItemKind;
  /** Underlying runtime kind when agents are unified into 'chat' rows (like port 4173). */
  backingKind?: WorkspaceItemKind;
  /** Explicit visual category for chat/agent rows (folder agents, cloud chats, regular chats). */
  chatCategory?: WorkspaceChatCategory;
  /** Canonical gateway surface group (panel, desktop, telegram, ios, terminal, etc.). */
  surfaceGroup?: string;
  title: string;
  projectId: string | null;
  /** True when actively executing (renders the 3 green wave dots on the right). */
  working: boolean;
  /** Left-of-icon priority signal: 'error' beats 'unseen' and suppresses 'working'. */
  signal: WorkspaceItemSignal;
  /** Monotonic signature of the latest completed result/update, used to clear 'unseen' on open. */
  resultSignature?: string;
  /** Optional subtitle/source hint (e.g., folder name, schedule, member count). */
  subtitle?: string;
  /** Raw entity id in its backing store (conversation id, local agent id, automation id, room id). */
  entityId: string;
  /** Linked cloud conversation id when this row represents an agent attached to a chat. */
  conversationId?: string;
  /** Cloud identifier for agents (null when a local agent has not synced with the cloud yet and cannot be shared). */
  cloudId?: string | null;
  /** Whether this item is backed by a local folder agent on this machine. */
  isLocal?: boolean;
  /** Canonical 3-group classification for agents (local / cloud / shared). */
  agentGroup?: LiveAgentGroup;
  /** True when this item is an incoming shared resource (`access.kind === 'shared_in'`). */
  isShared?: boolean;
  /** Human-readable owner label for shared_in items. */
  ownerLabel?: string;
  /** Human-readable role badge for shared_in items (e.g. viewer/editor/decider/manager). */
  roleBadge?: string;
  /** Canonical server-side access object (Coworking & Sharing v2). */
  access?: ResourceAccess;
  /** True when the agent is explicitly waiting for a user decision or question reply. */
  waitingQuestion?: boolean;
  /** Optional updated timestamp (ms) for tie-breaking when no manual order exists. */
  updatedAtMs?: number;
  /** Canonical alias identifiers (session_id, conversation_id, remoteSessionId, activeRunId, cloudId) for persistent active selection matching. */
  matchIds?: string[];
  /** Human-readable author/creator label (e.g. who created a chat inside a shared project). */
  authorLabel?: string;
  /** True when this chat or agent currently holds an unsent draft (text or attached files). */
  hasDraft?: boolean;
}

export interface WorkspaceProjectGroup {
  kind: WorkspaceItemKind;
  items: WorkspaceSidebarItem[];
}

export interface WorkspaceSidebarProject {
  id: string;
  name: string;
  connection: WorkspaceProjectConnection;
  /** Shared people count (independent of connection icon; 0 hides the access counter). */
  memberCount: number;
  /** Non-empty groups in strict WORKSPACE_PROJECT_GROUP_ORDER. */
  groups: WorkspaceProjectGroup[];
  /** True iff the project currently contains at least one Agent (gate for Orchestra creation). */
  hasAgent: boolean;
  /** Role of current user in this project (canonical gateway ROLE_OF + owner). */
  role?: ChatProjectRole;
  /** Whether project is shared with other members. */
  shared?: boolean;
  /** True when this project is shared INTO the user's account (`access.kind === 'shared_in'`). */
  isSharedIn?: boolean;
  /** Owner id for shared projects. */
  ownerId?: string | null;
  /** Owner display label for shared_in projects. */
  ownerLabel?: string;
  /** Share id if incoming shared project. */
  shareId?: string | null;
  /** Canonical server-side access object (Coworking & Sharing v2). */
  access?: ResourceAccess;
}

export interface WorkspaceSidebarModel {
  chats: WorkspaceSidebarItem[];
  agents: WorkspaceSidebarItem[];
  projects: WorkspaceSidebarProject[];
  automations: WorkspaceSidebarItem[];
  orchestra: WorkspaceSidebarItem[];
}

export interface WorkspaceSelection {
  kind: WorkspaceItemKind | 'project_board';
  id: string;
  projectId: string | null;
  /** Additional canonical IDs for the active selection (e.g. session_id, conversation_id, agentCloudId). */
  altIds?: string[];
}

function sidebarIdMatches(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const tailA = a.split('-').pop() || a;
  const tailB = b.split('-').pop() || b;
  if (tailA.length >= 8 && b.endsWith(tailA)) return true;
  if (tailB.length >= 8 && a.endsWith(tailB)) return true;
  return false;
}

/**
 * Canonical SSoT matcher for persistent active/selected highlighting in the sidebar.
 * Prevents selection highlight from dropping on agents when `session_id`, `conversation_id`,
 * `remoteSessionId`, `activeRunId`, or `agentCloudId` differ across views.
 */
export function matchesWorkspaceSelection(
  item: Pick<WorkspaceSidebarItem, 'kind' | 'backingKind' | 'id' | 'entityId' | 'conversationId' | 'cloudId' | 'matchIds'>,
  selection: WorkspaceSelection | null | undefined
): boolean {
  if (!selection) return false;
  const kindMatches =
    selection.kind === item.kind ||
    Boolean(item.backingKind && selection.kind === item.backingKind);
  if (!kindMatches) return false;
  const selIds = [selection.id, ...(selection.altIds ?? [])]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (selIds.length === 0) return false;
  const itemIds = [item.id, item.entityId, item.conversationId ?? '', item.cloudId ?? '', ...(item.matchIds ?? [])]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const isAgent = item.kind === 'agent' || item.backingKind === 'agent';
  for (const sId of selIds) {
    for (const iId of itemIds) {
      if (isAgent ? sidebarIdMatches(iId, sId) : iId === sId) {
        return true;
      }
    }
  }
  return false;
}

export type WorkspaceComposerMode = 'default' | 'plan' | 'autopilot' | 'no_asking';
export type WorkspaceComposerModel = 'auto' | 'smart' | 'super' | 'ultra';

export interface WorkspaceShellLayoutState {
  leftSidebarCollapsed: boolean;
  leftSidebarWidth: number;
  rightSummaryOpen: boolean;
}

export interface WorkspaceSidebarPrefs {
  /** Closed state for top-level sections. */
  closedSections: Partial<Record<WorkspaceSidebarSectionKey, boolean>>;
  /** Closed state for individual projects (keyed by projectId). */
  closedProjects: Record<string, boolean>;
  /** Closed state for project sub-groups (keyed by `${projectId}:${kind}`). */
  closedGroups: Record<string, boolean>;
  /** Closed state for collapsible surface subgroups (keyed by `${scopePrefix}:${surface}`). */
  closedSurfaceSubgroups: Record<string, boolean>;
  /** Manual DnD order per scope key (e.g. 'projects', 'global:chat', 'project:<id>:agent'). */
  manualOrders: Record<string, string[]>;
  /** Last seen result signature per item key (`${kind}:${id}`) to dismiss 'unseen' dot on open. */
  seenSignatures: Record<string, string>;
  /** Local project assignment maps for automations & orchestra rooms until server persists project_id. */
  automationProjectMap: Record<string, string>;
  orchestraProjectMap: Record<string, string>;
  /** 4-zone shell layout preferences. */
  layout: WorkspaceShellLayoutState;
}

export const WORKSPACE_SIDEBAR_PREFS_KEY = 'webbee_desktop_workspace_sidebar_v1';
export const WORKSPACE_SIDEBAR_MIN_WIDTH = 240;
export const WORKSPACE_SIDEBAR_MAX_WIDTH = 480;
export const WORKSPACE_SIDEBAR_DEFAULT_WIDTH = 346;

export function createDefaultWorkspaceSidebarPrefs(): WorkspaceSidebarPrefs {
  return {
    closedSections: {
      projects: false,
      chats: false,
      automations: false,
      orchestra: false,
    },
    closedProjects: {},
    closedGroups: {},
    closedSurfaceSubgroups: {},
    manualOrders: {},
    seenSignatures: {},
    automationProjectMap: {},
    orchestraProjectMap: {},
    layout: {
      leftSidebarCollapsed: false,
      leftSidebarWidth: WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
      rightSummaryOpen: false,
    },
  };
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return WORKSPACE_SIDEBAR_DEFAULT_WIDTH;
  return Math.max(WORKSPACE_SIDEBAR_MIN_WIDTH, Math.min(WORKSPACE_SIDEBAR_MAX_WIDTH, Math.round(width)));
}

export function makeItemKey(kind: WorkspaceItemKind, id: string): string {
  return `${kind}:${id}`;
}

export function makeProjectGroupKey(projectId: string, kind: WorkspaceItemKind): string {
  return `${projectId}:${kind}`;
}

export function makeSurfaceSubgroupKey(
  scopePrefix: string,
  surface: WorkspaceSurfaceSubgroupKey
): string {
  return `${scopePrefix}:${surface}`;
}

export function makeOrderScopeKey(
  scope:
    | { type: 'projects' }
    | { type: 'global'; kind: WorkspaceItemKind }
    | { type: 'project'; projectId: string; kind: WorkspaceItemKind }
): string {
  if (scope.type === 'projects') return 'projects';
  if (scope.type === 'global') return `global:${scope.kind}`;
  return `project:${scope.projectId}:${scope.kind}`;
}

/**
 * Resolves the canonical status & signal priority per Sidebar Vlad v4 (§5) and
 * Webbee UX Principles (§4.1):
 *   1. `error` (stopped/failed) has highest priority — suppresses `unseen` and `working`,
 *      and is NEVER cleared merely by opening the item.
 *   2. `working` shows the 3 animated green wave dots on the right.
 *   3. `unseen` shows the pulsing green dot left of the type icon when a new result
 *      signature exists and has not been marked seen (and item is not currently active).
 */
export function resolveItemStatus(input: {
  hasError?: boolean;
  isWorking?: boolean;
  hasAttention?: boolean;
  hasUnseenResult?: boolean;
  resultSignature?: string;
  seenSignature?: string;
  isSelected?: boolean;
}): { working: boolean; signal: WorkspaceItemSignal } {
  if (input.hasError) {
    return { working: false, signal: 'error' };
  }
  const working = Boolean(input.isWorking);
  if (working) {
    return { working: true, signal: null };
  }
  if (input.hasAttention) {
    return { working: false, signal: 'attention' };
  }
  if (input.isSelected) {
    return { working: false, signal: null };
  }
  const sig = (input.resultSignature || '').trim();
  const seen = (input.seenSignature || '').trim();
  const unseenBySig = Boolean(sig && seen && sig !== seen);
  const unseen = Boolean(input.hasUnseenResult) || unseenBySig;
  if (unseen) {
    return { working: false, signal: 'unseen' };
  }
  return { working: false, signal: null };
}

/**
 * Returns true if the given project may create/add an Orchestra pipeline.
 * Per Sidebar-Spec.md §1: depends solely on having at least one Agent in the project,
 * NOT on members, connection type, or group expansion state.
 */
export function canAddOrchestraToProject(project: Pick<WorkspaceSidebarProject, 'hasAgent'>): boolean {
  return project.hasAgent;
}

/**
 * Returns true if at least one project currently contains an Agent.
 * When false, global Orchestra creation displays "Add an agent to a project first."
 */
export function canAddAnyOrchestra(projects: readonly Pick<WorkspaceSidebarProject, 'hasAgent'>[]): boolean {
  return projects.some((p) => p.hasAgent);
}

/**
 * Applies a persisted manual DnD order to a list of keyed items.
 * Items present in `savedOrder` appear in that exact order; new/unseen items
 * appear ahead of ordered items (preserving their relative input order) so newly
 * created items are immediately visible at the top of their group.
 */
export function applyManualOrder<T extends { id: string }>(
  items: readonly T[],
  savedOrder?: readonly string[] | null
): T[] {
  if (!savedOrder || savedOrder.length === 0) {
    return [...items];
  }
  const rank = new Map<string, number>();
  savedOrder.forEach((id, idx) => {
    if (!rank.has(id)) rank.set(id, idx);
  });

  const unordered: T[] = [];
  const ordered: T[] = [];
  for (const item of items) {
    if (rank.has(item.id)) ordered.push(item);
    else unordered.push(item);
  }
  ordered.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...unordered, ...ordered];
}

/**
 * Reorders `currentIds` by moving `draggedId` immediately before or after `targetId`.
 * Returns null if the move is a no-op or either ID is missing.
 */
export function reorderIds(
  currentIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: 'before' | 'after'
): string[] | null {
  if (!draggedId || !targetId || draggedId === targetId) return null;
  const fromIdx = currentIds.indexOf(draggedId);
  const targetIdx = currentIds.indexOf(targetId);
  if (fromIdx === -1 || targetIdx === -1) return null;

  const without = currentIds.filter((id) => id !== draggedId);
  const nextTargetIdx = without.indexOf(targetId);
  if (nextTargetIdx === -1) return null;

  const insertIdx = position === 'before' ? nextTargetIdx : nextTargetIdx + 1;
  const next = [...without.slice(0, insertIdx), draggedId, ...without.slice(insertIdx)];

  if (next.length === currentIds.length && next.every((id, i) => id === currentIds[i])) {
    return null;
  }
  return next;
}

/**
 * Maps Desktop's AgentMode + twoStepNoAsking flag into the 4 canonical Composer Island modes
 * (Webbee-UX-Principles.md §3.4: Default, Plan, Autopilot, No Asking).
 */
export function toWorkspaceComposerMode(
  agentMode: AgentMode | string | undefined,
  noAskingActive?: boolean
): WorkspaceComposerMode {
  if (noAskingActive) return 'no_asking';
  const norm = String(agentMode || '').trim().toLowerCase();
  if (norm === 'plan') return 'plan';
  if (norm === 'autopilot') return 'autopilot';
  if (norm === 'no_asking' || norm === 'no-asking' || norm === 'auto') return 'no_asking';
  return 'default';
}

/** Maps a canonical Composer Island mode back to Desktop's AgentMode + noAsking flag. */
export function fromWorkspaceComposerMode(mode: WorkspaceComposerMode): {
  agentMode: AgentMode;
  noAsking: boolean;
} {
  switch (mode) {
    case 'plan':
      return { agentMode: 'plan', noAsking: false };
    case 'autopilot':
      return { agentMode: 'autopilot', noAsking: false };
    case 'no_asking':
      return { agentMode: 'autopilot', noAsking: true };
    case 'default':
    default:
      return { agentMode: 'default', noAsking: false };
  }
}

/** Maps Desktop's ModelTier ('' | 'webbeesmart' | 'supersmart' | 'ultrasmart') into Composer Island model selector. */
export function toWorkspaceComposerModel(tier: ModelTier | string | undefined): WorkspaceComposerModel {
  const norm = String(tier || '').trim().toLowerCase();
  if (norm === 'webbeesmart' || norm === 'smart') return 'smart';
  if (norm === 'supersmart' || norm === 'super') return 'super';
  if (norm === 'ultrasmart' || norm === 'ultra') return 'ultra';
  return 'auto';
}

/** Maps Composer Island model selector back to Desktop's ModelTier. */
export function fromWorkspaceComposerModel(model: WorkspaceComposerModel): ModelTier {
  switch (model) {
    case 'smart':
      return 'webbeesmart';
    case 'super':
      return 'supersmart';
    case 'ultra':
      return 'ultrasmart';
    case 'auto':
    default:
      return '';
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sanitizeBoolMap(raw: unknown): Record<string, boolean> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.trim() && typeof v === 'boolean') out[k.trim()] = v;
  }
  return out;
}

function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.trim() && typeof v === 'string' && v.trim()) out[k.trim()] = v.trim();
  }
  return out;
}

function sanitizeOrderMap(raw: unknown): Record<string, string[]> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || !Array.isArray(v)) continue;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const entry of v) {
      if (typeof entry === 'string' && entry.trim() && !seen.has(entry.trim())) {
        seen.add(entry.trim());
        ids.push(entry.trim());
      }
    }
    if (ids.length > 0) out[k.trim()] = ids;
  }
  return out;
}

export function loadWorkspaceSidebarPrefs(): WorkspaceSidebarPrefs {
  const defaults = createDefaultWorkspaceSidebarPrefs();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_SIDEBAR_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return defaults;

    const closedSectionsRaw = sanitizeBoolMap(parsed.closedSections);
    const closedSections: Partial<Record<WorkspaceSidebarSectionKey, boolean>> = {
      ...defaults.closedSections,
    };
    for (const key of WORKSPACE_SIDEBAR_SECTIONS) {
      if (typeof closedSectionsRaw[key] === 'boolean') {
        closedSections[key] = closedSectionsRaw[key];
      }
    }

    const layoutRaw = isPlainRecord(parsed.layout) ? parsed.layout : {};
    return {
      closedSections,
      closedProjects: sanitizeBoolMap(parsed.closedProjects),
      closedGroups: sanitizeBoolMap(parsed.closedGroups),
      closedSurfaceSubgroups: sanitizeBoolMap(parsed.closedSurfaceSubgroups),
      manualOrders: sanitizeOrderMap(parsed.manualOrders),
      seenSignatures: sanitizeStringMap(parsed.seenSignatures),
      automationProjectMap: sanitizeStringMap(parsed.automationProjectMap),
      orchestraProjectMap: sanitizeStringMap(parsed.orchestraProjectMap),
      layout: {
        leftSidebarCollapsed: Boolean(layoutRaw.leftSidebarCollapsed),
        leftSidebarWidth: clampSidebarWidth(
          typeof layoutRaw.leftSidebarWidth === 'number'
            ? layoutRaw.leftSidebarWidth
            : WORKSPACE_SIDEBAR_DEFAULT_WIDTH
        ),
        rightSummaryOpen: Boolean(layoutRaw.rightSummaryOpen),
      },
    };
  } catch {
    return defaults;
  }
}

export function saveWorkspaceSidebarPrefs(prefs: WorkspaceSidebarPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORKSPACE_SIDEBAR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

/** Pure immutable updater: mark an item's current result signature as seen (clears green unseen dot). */
export function markItemSignatureSeen(
  prefs: WorkspaceSidebarPrefs,
  kind: WorkspaceItemKind,
  id: string,
  signature: string | undefined
): WorkspaceSidebarPrefs {
  const sig = (signature || '').trim();
  if (!sig) return prefs;
  const key = makeItemKey(kind, id);
  if (prefs.seenSignatures[key] === sig) return prefs;
  return {
    ...prefs,
    seenSignatures: {
      ...prefs.seenSignatures,
      [key]: sig,
    },
  };
}

/** Pure immutable updater: toggle top-level section expansion. */
export function toggleSectionClosed(
  prefs: WorkspaceSidebarPrefs,
  section: WorkspaceSidebarSectionKey
): WorkspaceSidebarPrefs {
  return {
    ...prefs,
    closedSections: {
      ...prefs.closedSections,
      [section]: !prefs.closedSections[section],
    },
  };
}

/** Pure immutable updater: toggle project expansion. */
export function toggleProjectClosed(
  prefs: WorkspaceSidebarPrefs,
  projectId: string
): WorkspaceSidebarPrefs {
  return {
    ...prefs,
    closedProjects: {
      ...prefs.closedProjects,
      [projectId]: !prefs.closedProjects[projectId],
    },
  };
}

/** Pure immutable updater: toggle project sub-group expansion (memorized by project + type). */
export function toggleProjectGroupClosed(
  prefs: WorkspaceSidebarPrefs,
  projectId: string,
  kind: WorkspaceItemKind
): WorkspaceSidebarPrefs {
  const key = makeProjectGroupKey(projectId, kind);
  return {
    ...prefs,
    closedGroups: {
      ...prefs.closedGroups,
      [key]: !prefs.closedGroups[key],
    },
  };
}

/**
 * Pure immutable updater: ensures a project and its target subgroup are expanded
 * (used after dropping an item into a project so the user immediately sees where it landed).
 */
export function ensureProjectAndGroupOpen(
  prefs: WorkspaceSidebarPrefs,
  projectId: string,
  kind?: WorkspaceItemKind
): WorkspaceSidebarPrefs {
  const projClosed = Boolean(prefs.closedProjects[projectId]);
  const groupKey = kind ? makeProjectGroupKey(projectId, kind) : null;
  const groupClosed = groupKey ? Boolean(prefs.closedGroups[groupKey]) : false;
  const projectsSectionClosed = Boolean(prefs.closedSections.projects);
  if (!projClosed && !groupClosed && !projectsSectionClosed) return prefs;

  return {
    ...prefs,
    closedSections: projectsSectionClosed
      ? { ...prefs.closedSections, projects: false }
      : prefs.closedSections,
    closedProjects: projClosed
      ? { ...prefs.closedProjects, [projectId]: false }
      : prefs.closedProjects,
    closedGroups:
      groupKey && groupClosed
        ? { ...prefs.closedGroups, [groupKey]: false }
        : prefs.closedGroups,
  };
}

/**
 * Inserts `movedId` into `targetIds` immediately before or after `targetId`.
 * Works both for same-list reordering and cross-list moves (when `movedId` is not yet in `targetIds`).
 */
export function insertIdRelative(
  targetIds: readonly string[],
  movedId: string,
  targetId: string,
  position: 'before' | 'after'
): string[] | null {
  if (!movedId || !targetId || movedId === targetId) return null;
  const without = targetIds.filter((id) => id !== movedId);
  const idx = without.indexOf(targetId);
  if (idx === -1) return null;
  const insertAt = position === 'before' ? idx : idx + 1;
  const next = [...without.slice(0, insertAt), movedId, ...without.slice(insertAt)];
  if (next.length === targetIds.length && next.every((id, i) => id === targetIds[i])) {
    return null;
  }
  return next;
}

export type WorkspaceDragPayload =
  | { type: 'project'; id: string }
  | {
      type: 'item';
      kind: WorkspaceItemKind;
      backingKind?: WorkspaceItemKind;
      id: string;
      sourceProjectId: string | null;
    };

export type WorkspaceDropTargetDescriptor =
  | { type: 'project-row'; projectId: string; position: 'before' | 'after' | 'inside' }
  | {
      type: 'item-row';
      kind: WorkspaceItemKind;
      id: string;
      projectId: string | null;
      position: 'before' | 'after';
    }
  | { type: 'global-section'; kind: WorkspaceItemKind };

export type WorkspaceDropPlan =
  | { action: 'reorder-project'; draggedId: string; targetId: string; position: 'before' | 'after' }
  | {
      action: 'reorder-item';
      kind: WorkspaceItemKind;
      projectId: string | null;
      draggedId: string;
      targetId: string;
      position: 'before' | 'after';
    }
  | {
      action: 'move-item-to-project';
      kind: WorkspaceItemKind;
      backingKind?: WorkspaceItemKind;
      draggedId: string;
      targetProjectId: string | null;
      anchorItemId?: string;
      position?: 'before' | 'after';
    };

/**
 * Pure, canonical DnD resolution for the Workspace Sidebar:
 * - Project -> Project row (before/after): reorders projects.
 * - Item -> Item row of same kind & same project: reorders within that scope.
 * - Item -> Item row of same kind & different project (or global): moves item into target project + positions relative to target row.
 * - Item -> Project row (different project): moves item inside that project.
 * - Item (in a project) -> matching global section (Chats/Automations/Orchestra): moves item out of project into global section.
 * Everything else returns null (disallowed drop, zero visual noise).
 */
export function resolveWorkspaceDropPlan(
  drag: WorkspaceDragPayload | null,
  target: WorkspaceDropTargetDescriptor
): WorkspaceDropPlan | null {
  if (!drag) return null;

  if (drag.type === 'project') {
    if (target.type !== 'project-row') return null;
    if (target.projectId === drag.id) return null;
    if (target.position === 'inside') return null;
    return {
      action: 'reorder-project',
      draggedId: drag.id,
      targetId: target.projectId,
      position: target.position,
    };
  }

  // drag.type === 'item'
  const backingField = drag.backingKind ? { backingKind: drag.backingKind } : {};

  if (target.type === 'project-row') {
    if (drag.sourceProjectId === target.projectId) return null;
    return {
      action: 'move-item-to-project',
      kind: drag.kind,
      ...backingField,
      draggedId: drag.id,
      targetProjectId: target.projectId,
    };
  }

  if (target.type === 'global-section') {
    const unifiedChatSection =
      target.kind === 'chat' && (drag.kind === 'chat' || drag.kind === 'agent');
    if (target.kind !== drag.kind && !unifiedChatSection) return null;
    if (drag.sourceProjectId === null) return null;
    return {
      action: 'move-item-to-project',
      kind: drag.kind,
      ...backingField,
      draggedId: drag.id,
      targetProjectId: null,
    };
  }

  // target.type === 'item-row'
  const bothInGlobalChats =
    target.projectId === null &&
    drag.sourceProjectId === null &&
    (target.kind === 'chat' || target.kind === 'agent') &&
    (drag.kind === 'chat' || drag.kind === 'agent');
  if (bothInGlobalChats) {
    if (target.id === drag.id) return null;
    return {
      action: 'reorder-item',
      kind: 'chat',
      projectId: null,
      draggedId: drag.id,
      targetId: target.id,
      position: target.position,
    };
  }
  const movingToGlobalChatsRow =
    target.projectId === null &&
    drag.sourceProjectId !== null &&
    (target.kind === 'chat' || target.kind === 'agent') &&
    (drag.kind === 'chat' || drag.kind === 'agent');
  if (movingToGlobalChatsRow) {
    return {
      action: 'move-item-to-project',
      kind: drag.kind,
      draggedId: drag.id,
      targetProjectId: null,
      anchorItemId: target.id,
      position: target.position,
    };
  }
  if (target.kind !== drag.kind) {
    // Dropping an item onto any row inside a different expanded project moves it into that project.
    if (target.projectId && target.projectId !== drag.sourceProjectId) {
      return {
        action: 'move-item-to-project',
        kind: drag.kind,
        ...backingField,
        draggedId: drag.id,
        targetProjectId: target.projectId,
      };
    }
    return null;
  }
  if (target.id === drag.id) return null;
  if (drag.sourceProjectId === target.projectId) {
    return {
      action: 'reorder-item',
      kind: drag.kind,
      projectId: target.projectId,
      draggedId: drag.id,
      targetId: target.id,
      position: target.position,
    };
  }
  return {
    action: 'move-item-to-project',
    kind: drag.kind,
    ...backingField,
    draggedId: drag.id,
    targetProjectId: target.projectId,
    anchorItemId: target.id,
    position: target.position,
  };
}

/** Pure immutable updater: persist manual DnD order for a scope. */
export function updateManualOrder(
  prefs: WorkspaceSidebarPrefs,
  scopeKey: string,
  nextOrder: string[]
): WorkspaceSidebarPrefs {
  return {
    ...prefs,
    manualOrders: {
      ...prefs.manualOrders,
      [scopeKey]: nextOrder,
    },
  };
}

export interface WorkspaceChatCategoryGroup {
  category: WorkspaceChatCategory;
  items: WorkspaceSidebarItem[];
}

/**
 * Classifies a unified sidebar chat/agent row into its explicit visual category:
 * - `folder_agent`: local Desktop/folder agent with OS workspace access
 * - `cloud_chat`: cloud chat created in web panel or remote/cloud agent
 * - `chat`: regular Desktop / mobile / Telegram chat
 */
export function classifyWorkspaceChatCategory(
  item: Pick<WorkspaceSidebarItem, 'kind' | 'backingKind' | 'chatCategory' | 'isLocal' | 'agentGroup' | 'surfaceGroup'>
): WorkspaceChatCategory {
  if (item.chatCategory) return item.chatCategory;
  const effectiveKind = item.backingKind ?? item.kind;
  if (effectiveKind === 'agent') {
    return item.isLocal || item.agentGroup === 'local' ? 'folder_agent' : 'cloud_chat';
  }
  if (item.surfaceGroup === 'panel' || item.surfaceGroup === 'terminal' || item.surfaceGroup === 'agents') {
    return 'cloud_chat';
  }
  return 'chat';
}

/**
 * Groups unified chat/agent rows by category in strict canonical order
 * (`folder_agent` -> `cloud_chat` -> `chat`), preserving relative order within each group.
 */
export function groupChatsByCategory(
  items: readonly WorkspaceSidebarItem[]
): WorkspaceChatCategoryGroup[] {
  const buckets: Record<WorkspaceChatCategory, WorkspaceSidebarItem[]> = {
    folder_agent: [],
    cloud_chat: [],
    chat: [],
  };
  for (const item of items) {
    buckets[classifyWorkspaceChatCategory(item)].push(item);
  }
  const result: WorkspaceChatCategoryGroup[] = [];
  for (const category of WORKSPACE_CHAT_CATEGORY_ORDER) {
    if (buckets[category].length > 0) {
      result.push({ category, items: buckets[category] });
    }
  }
  return result;
}

/**
 * Shows subtle category dividers whenever a list mixes multiple chat types
 * or consists solely of specialized items (`folder_agent` / `cloud_chat`).
 */
export function shouldShowChatCategoryHeaders(
  groups: readonly WorkspaceChatCategoryGroup[]
): boolean {
  if (groups.length > 1) return true;
  if (groups.length === 1 && groups[0].category !== 'chat') return true;
  return false;
}

export interface WorkspaceSurfaceSubgroup {
  surface: WorkspaceSurfaceSubgroupKey;
  items: WorkspaceSidebarItem[];
}

/** Pure immutable updater: toggle collapsible surface subgroup expansion (memorized per scope + surface). */
export function toggleSurfaceSubgroupClosed(
  prefs: WorkspaceSidebarPrefs,
  scopePrefix: string,
  surface: WorkspaceSurfaceSubgroupKey
): WorkspaceSidebarPrefs {
  const key = makeSurfaceSubgroupKey(scopePrefix, surface);
  const next = { ...prefs.closedSurfaceSubgroups };
  if (next[key]) {
    delete next[key];
  } else {
    next[key] = true;
  }
  return {
    ...prefs,
    closedSurfaceSubgroups: next,
  };
}

/**
 * Classifies a unified sidebar chat/agent row into one of the 6 canonical collapsible surface subgroups:
 * - `shared`   : incoming shared chats/agents from another account
 * - `terminal` : Webbee CLI / Terminal / MCP agents
 * - `telegram` : Telegram chats
 * - `mobile`   : iOS / iPhone / iPad / Apple Watch / Android chats
 * - `panel`    : Web Panel & Cloud chats/agents
 * - `desktop`  : Desktop chats & local folder agents on this machine
 */
export function classifyWorkspaceSurfaceSubgroup(
  item: Pick<
    WorkspaceSidebarItem,
    'kind' | 'backingKind' | 'isLocal' | 'isShared' | 'agentGroup' | 'surfaceGroup' | 'chatCategory'
  >
): WorkspaceSurfaceSubgroupKey {
  if (item.isShared || item.agentGroup === 'shared') {
    return 'shared';
  }
  const sg = (item.surfaceGroup || '').trim().toLowerCase();
  if (sg === 'terminal' || sg === 'agents') {
    return 'terminal';
  }
  if (sg === 'telegram') {
    return 'telegram';
  }
  if (sg === 'ios' || sg === 'watch' || sg === 'android' || sg === 'mobile') {
    return 'mobile';
  }
  if (sg === 'panel') {
    return 'panel';
  }
  const effectiveKind = item.backingKind ?? item.kind;
  if (effectiveKind === 'agent' && !item.isLocal && item.agentGroup !== 'local') {
    return 'panel';
  }
  if (item.chatCategory === 'cloud_chat' && sg !== 'desktop') {
    return 'panel';
  }
  return 'desktop';
}

/**
 * Groups unified chat/agent rows by surface in strict canonical order
 * (`desktop` -> `panel` -> `mobile` -> `telegram` -> `terminal` -> `shared`),
 * preserving relative order inside each subgroup.
 */
export function groupChatsBySurfaceSubgroup(
  items: readonly WorkspaceSidebarItem[]
): WorkspaceSurfaceSubgroup[] {
  const buckets: Record<WorkspaceSurfaceSubgroupKey, WorkspaceSidebarItem[]> = {
    desktop: [],
    panel: [],
    mobile: [],
    telegram: [],
    terminal: [],
    shared: [],
  };
  for (const item of items) {
    buckets[classifyWorkspaceSurfaceSubgroup(item)].push(item);
  }
  const result: WorkspaceSurfaceSubgroup[] = [];
  for (const surface of WORKSPACE_SURFACE_SUBGROUP_ORDER) {
    if (buckets[surface].length > 0) {
      result.push({ surface, items: buckets[surface] });
    }
  }
  return result;
}

/**
 * Shows collapsible surface subgroup headers whenever a list mixes multiple surfaces
 * or consists of a non-desktop surface (Panel, Mobile, Telegram, Terminal, Shared).
 */
export function shouldShowSurfaceSubgroups(
  groups: readonly WorkspaceSurfaceSubgroup[]
): boolean {
  if (groups.length > 1) return true;
  if (groups.length === 1 && groups[0].surface !== 'desktop') return true;
  return false;
}

export interface SidebarMultiSelectParams {
  currentSelected: readonly string[];
  anchorKey: string | null;
  activeKey?: string | null;
  clickedKey: string;
  visibleOrder: readonly string[];
  shiftKey: boolean;
  toggleKey: boolean;
}

export interface SidebarMultiSelectResult {
  selectedKeys: string[];
  anchorKey: string | null;
  handled: boolean;
}

/**
 * Pure Shift-range & Cmd/Ctrl-toggle multi-selection reducer for sidebar items.
 * - Shift+Click selects the contiguous visible range between anchor (falling back to the currently open item) and clickedKey.
 * - Cmd/Ctrl+Click toggles clickedKey in the selection set (preserving existing selection or seeding with clickedKey).
 * - Plain click clears multi-selection and delegates to normal single-item navigation (`handled: false`).
 */
export function applySidebarMultiSelect(
  params: SidebarMultiSelectParams
): SidebarMultiSelectResult {
  const {
    currentSelected,
    anchorKey,
    activeKey = null,
    clickedKey,
    visibleOrder,
    shiftKey,
    toggleKey,
  } = params;

  if (!clickedKey) {
    return { selectedKeys: [...currentSelected], anchorKey, handled: false };
  }

  if (shiftKey) {
    const effectiveAnchor =
      (anchorKey && visibleOrder.includes(anchorKey) ? anchorKey : null) ??
      (activeKey && visibleOrder.includes(activeKey) ? activeKey : null) ??
      clickedKey;
    const startIdx = visibleOrder.indexOf(effectiveAnchor);
    const endIdx = visibleOrder.indexOf(clickedKey);
    if (startIdx >= 0 && endIdx >= 0) {
      const from = Math.min(startIdx, endIdx);
      const to = Math.max(startIdx, endIdx);
      const range = visibleOrder.slice(from, to + 1);
      const nextSet = toggleKey ? new Set<string>(currentSelected) : new Set<string>();
      for (const key of range) nextSet.add(key);
      const ordered = visibleOrder.filter((key) => nextSet.has(key));
      return {
        selectedKeys: ordered,
        anchorKey: effectiveAnchor,
        handled: true,
      };
    }
    const nextSet = new Set<string>(currentSelected);
    nextSet.add(clickedKey);
    return {
      selectedKeys: Array.from(nextSet),
      anchorKey: effectiveAnchor,
      handled: true,
    };
  }

  if (toggleKey) {
    const nextSet = new Set<string>(currentSelected);
    if (nextSet.has(clickedKey)) {
      nextSet.delete(clickedKey);
    } else {
      nextSet.add(clickedKey);
    }
    const ordered =
      visibleOrder.length > 0
        ? visibleOrder.filter((key) => nextSet.has(key))
        : Array.from(nextSet);
    return {
      selectedKeys: ordered,
      anchorKey: nextSet.size > 0 ? clickedKey : null,
      handled: true,
    };
  }

  return {
    selectedKeys: [],
    anchorKey: clickedKey,
    handled: false,
  };
}

/** Removes any selected keys that are no longer present in the current sidebar model. */
export function pruneSidebarMultiSelect(
  selectedKeys: readonly string[],
  validKeys: ReadonlySet<string> | readonly string[]
): string[] {
  if (selectedKeys.length === 0) return [];
  const allowed = validKeys instanceof Set ? validKeys : new Set(validKeys);
  const next = selectedKeys.filter((k) => allowed.has(k));
  return next.length === selectedKeys.length ? [...selectedKeys] : next;
}
