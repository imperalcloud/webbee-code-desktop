/**
 * Data adapter turning Webbee Desktop's live stores (ChatProjects, Cloud Conversations,
 * Local/Remote Agent Sessions, Live Agents, Automations, Orchestra Rooms) into the canonical
 * 5-section Sidebar Vlad v4 model (Chats, Agents, Projects, Automations, Orchestra — no Files)
 * plus Search, Add-Existing, and Breadcrumb projections for the 4-zone Workspace Shell.
 */

import type {
  AutomationItem,
  ConversationInfo,
  OrchestraRoom,
} from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../features/conversations/agentSessionsStore';
import type { ChatProject } from '../features/conversations/chatProjectsStore';
import type { RichLiveAgent } from './liveAgents';
import { parseRoutineDisplay } from './projectRoutines';
import {
  WORKSPACE_PROJECT_GROUP_ORDER,
  applyManualOrder,
  makeItemKey,
  makeOrderScopeKey,
  resolveItemStatus,
  type WorkspaceItemKind,
  type WorkspaceItemSignal,
  type WorkspaceProjectConnection,
  type WorkspaceProjectGroup,
  type WorkspaceSelection,
  type WorkspaceSidebarItem,
  type WorkspaceSidebarModel,
  type WorkspaceSidebarPrefs,
  type WorkspaceSidebarProject,
} from './workspaceSidebarState';

export interface WorkspaceSidebarAdapterInput {
  projects: readonly ChatProject[];
  conversations: readonly ConversationInfo[];
  localAgents: readonly AgentSessionRuntimeState[];
  liveAgents?: readonly RichLiveAgent[];
  automations?: readonly AutomationItem[];
  orchestraRooms?: readonly OrchestraRoom[];
  conversationProjectMap?: Readonly<Record<string, string>>;
  agentProjectMap?: Readonly<Record<string, string>>;
  projectMemberCounts?: Readonly<Record<string, number>>;
  streamingConversationIds?: ReadonlySet<string>;
  errorItemKeys?: ReadonlySet<string>;
  unseenItemKeys?: ReadonlySet<string>;
  selection?: WorkspaceSelection | null;
  prefs: WorkspaceSidebarPrefs;
}

export interface WorkspaceSearchHit {
  kind: WorkspaceItemKind | 'project';
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  sourceLabel: string;
  signal: WorkspaceItemSignal;
  working: boolean;
}

export interface WorkspaceAssignableItem {
  kind: WorkspaceItemKind;
  id: string;
  title: string;
  currentProjectId: string | null;
  currentProjectName: string | null;
  sourceLabel: string;
}

export interface WorkspaceBreadcrumbPart {
  label: string;
  target:
    | { kind: 'home' }
    | { kind: 'project_board'; projectId: string }
    | WorkspaceSelection;
}

function asRec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readStr(obj: unknown, ...keys: string[]): string {
  const rec = asRec(obj);
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function readBool(obj: unknown, ...keys: string[]): boolean {
  const rec = asRec(obj);
  for (const k of keys) {
    if (typeof rec[k] === 'boolean') return rec[k] as boolean;
  }
  return false;
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

function isSelectedItem(
  selection: WorkspaceSelection | null | undefined,
  kind: WorkspaceItemKind,
  id: string
): boolean {
  return Boolean(selection && selection.kind === kind && selection.id === id);
}

function resolveStatusForItem(
  input: WorkspaceSidebarAdapterInput,
  kind: WorkspaceItemKind,
  id: string,
  opts: { hasError?: boolean; isWorking?: boolean; resultSignature?: string }
): { working: boolean; signal: WorkspaceItemSignal } {
  const key = makeItemKey(kind, id);
  const hasError = Boolean(opts.hasError || input.errorItemKeys?.has(key));
  const hasUnseenResult = Boolean(input.unseenItemKeys?.has(key));
  const seenSignature = input.prefs.seenSignatures[key];
  return resolveItemStatus({
    hasError,
    isWorking: opts.isWorking,
    hasUnseenResult,
    resultSignature: opts.resultSignature,
    seenSignature,
    isSelected: isSelectedItem(input.selection, kind, id),
  });
}

function normalizeProjectId(
  rawProjectId: string | null | undefined,
  validProjectIds: ReadonlySet<string>
): string | null {
  const pid = String(rawProjectId || '').trim();
  if (!pid || !validProjectIds.has(pid)) return null;
  return pid;
}

function detectLiveAgentProjectId(
  agent: RichLiveAgent,
  projects: readonly ChatProject[],
  agentProjectMap: Readonly<Record<string, string>> | undefined,
  validProjectIds: ReadonlySet<string>
): string | null {
  const sid = readStr(agent, 'session_id', 'conversation_id', 'id');
  const mapped = sid ? normalizeProjectId(agentProjectMap?.[sid], validProjectIds) : null;
  if (mapped) return mapped;

  const direct = normalizeProjectId(readStr(agent, 'project_id'), validProjectIds);
  if (direct) return direct;

  const pName = readStr(agent.projectInfo, 'name').toLowerCase();
  if (pName) {
    const byName = projects.find((p) => p.name.trim().toLowerCase() === pName);
    if (byName) return byName.id;
  }
  return null;
}

function inferProjectConnection(
  project: ChatProject,
  projectAgents: readonly WorkspaceSidebarItem[]
): WorkspaceProjectConnection {
  const localPath = readStr(project, 'folder_path', 'workspace_path', 'local_path', 'path');
  if (localPath) return 'local';
  if (projectAgents.some((a) => a.isLocal)) return 'local';
  if (projectAgents.length > 0) return 'cloud';
  return null;
}

function inferProjectMemberCount(
  project: ChatProject,
  overrideCounts?: Readonly<Record<string, number>>
): number {
  const overridden = overrideCounts?.[project.id];
  if (typeof overridden === 'number' && Number.isFinite(overridden) && overridden > 0) {
    return Math.trunc(overridden);
  }
  const raw = asRec(project).member_count;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1) {
    return Math.trunc(raw);
  }
  if (project.shared) {
    return typeof raw === 'number' && raw > 0 ? Math.trunc(raw) : 2;
  }
  return 0;
}

export function buildWorkspaceSidebarModel(
  input: WorkspaceSidebarAdapterInput
): WorkspaceSidebarModel {
  const validProjectIds = new Set(input.projects.map((p) => p.id));
  const itemsByProject = new Map<string, Record<WorkspaceItemKind, WorkspaceSidebarItem[]>>();
  for (const p of input.projects) {
    itemsByProject.set(p.id, { agent: [], automation: [], chat: [], orchestra: [] });
  }

  const globalChats: WorkspaceSidebarItem[] = [];
  const globalAgents: WorkspaceSidebarItem[] = [];
  const globalAutomations: WorkspaceSidebarItem[] = [];
  const globalOrchestra: WorkspaceSidebarItem[] = [];

  const pushItem = (item: WorkspaceSidebarItem) => {
    if (item.projectId && itemsByProject.has(item.projectId)) {
      itemsByProject.get(item.projectId)![item.kind].push(item);
    } else if (item.kind === 'chat') {
      globalChats.push(item);
    } else if (item.kind === 'agent') {
      globalAgents.push(item);
    } else if (item.kind === 'automation') {
      globalAutomations.push(item);
    } else {
      globalOrchestra.push(item);
    }
  };

  // 1. Agents (local desktop agents + deduplicated live remote/cloud/terminal/MCP agents)
  const seenAgentIds = new Set<string>();
  const agentConversationIds = new Set<string>();

  for (const agent of input.localAgents) {
    seenAgentIds.add(agent.id);
    if (agent.conversationId) agentConversationIds.add(agent.conversationId);

    const projectId = normalizeProjectId(
      input.agentProjectMap?.[agent.id] ||
        (agent.conversationId ? input.conversationProjectMap?.[agent.conversationId] : undefined) ||
        readStr(agent, 'projectId', 'project_id'),
      validProjectIds
    );
    const isLocal = Boolean(agent.project?.path || agent.kind === 'local');
    const isWorking = Boolean(agent.activeRunId);
    const hasError = Boolean(readStr(agent, 'lastError', 'error'));
    const updatedAtMs = parseTimestampMs(readStr(agent, 'updatedAt', 'createdAt'));
    const sig = updatedAtMs ? String(updatedAtMs) : String(agent.timeline?.length || 0);
    const status = resolveStatusForItem(input, 'agent', agent.id, {
      hasError,
      isWorking,
      resultSignature: sig,
    });

    pushItem({
      id: agent.id,
      kind: 'agent',
      title: (agent.title || agent.project?.name || 'Agent').trim(),
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig,
      subtitle: agent.project?.name || undefined,
      entityId: agent.id,
      isLocal,
      updatedAtMs,
    });
  }

  for (const live of input.liveAgents || []) {
    const id = readStr(live, 'session_id', 'conversation_id', 'id');
    if (!id || seenAgentIds.has(id)) continue;
    const convId = readStr(live, 'conversation_id');
    if (convId && agentConversationIds.has(convId)) continue;

    seenAgentIds.add(id);
    if (convId) agentConversationIds.add(convId);

    const projectId = detectLiveAgentProjectId(
      live,
      input.projects,
      input.agentProjectMap,
      validProjectIds
    );
    const isWorking = Boolean(live.busy || live.activity_state === 'working');
    const rawStatus = readStr(live, 'status').toLowerCase();
    const hasError = rawStatus === 'error' || rawStatus === 'failed' || rawStatus === 'stopped';
    const updatedAtMs = parseTimestampMs(readStr(live, 'updated_at', 'last_active_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : readStr(live, 'step', 'summary');
    const status = resolveStatusForItem(input, 'agent', id, {
      hasError,
      isWorking,
      resultSignature: sig,
    });

    pushItem({
      id,
      kind: 'agent',
      title: readStr(live, 'label', 'title', 'name') || id,
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      subtitle: live.location_label || live.projectInfo?.name || undefined,
      entityId: id,
      isLocal: Boolean(live.is_local_device && live.locality === 'local'),
      updatedAtMs,
    });
  }

  // 2. Chats (conversations not already represented by an Agent row)
  for (const conv of input.conversations) {
    if (!conv.id || agentConversationIds.has(conv.id)) continue;
    const projectId = normalizeProjectId(
      input.conversationProjectMap?.[conv.id] || readStr(conv, 'project_id'),
      validProjectIds
    );
    const isWorking = Boolean(input.streamingConversationIds?.has(conv.id));
    const hasError = readBool(conv, 'has_error', 'failed');
    const updatedAtMs = parseTimestampMs(readStr(conv, 'updated_at', 'last_message_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : String(conv.message_count ?? '');
    const status = resolveStatusForItem(input, 'chat', conv.id, {
      hasError,
      isWorking,
      resultSignature: sig,
    });

    pushItem({
      id: conv.id,
      kind: 'chat',
      title: (conv.title || 'New chat').trim(),
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      entityId: conv.id,
      updatedAtMs,
    });
  }

  // 3. Automations / Routines
  const projectIdByLowerName = new Map<string, string>();
  for (const proj of input.projects) {
    const norm = proj.name.trim().toLowerCase();
    if (norm && !projectIdByLowerName.has(norm)) {
      projectIdByLowerName.set(norm, proj.id);
    }
  }

  for (const auto of input.automations || []) {
    const id = readStr(auto, 'id');
    if (!id) continue;
    const parsed = parseRoutineDisplay(auto);
    const embeddedPid = parsed.embeddedProjectName
      ? projectIdByLowerName.get(parsed.embeddedProjectName.trim().toLowerCase())
      : undefined;
    const projectId = normalizeProjectId(
      input.prefs.automationProjectMap[id] || readStr(auto, 'project_id') || embeddedPid,
      validProjectIds
    );
    const lastStatus = readStr(auto, 'last_status', 'status').toLowerCase();
    const isWorking = lastStatus === 'running' || lastStatus === 'working';
    const hasError = lastStatus === 'error' || lastStatus === 'failed' || lastStatus === 'stopped';
    const updatedAtMs = parseTimestampMs(readStr(auto, 'last_run_at', 'updated_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : lastStatus;
    const status = resolveStatusForItem(input, 'automation', id, {
      hasError,
      isWorking,
      resultSignature: sig,
    });

    pushItem({
      id,
      kind: 'automation',
      title: parsed.title || readStr(auto, 'name', 'title') || 'Routine',
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      subtitle: parsed.scheduleLabel || readStr(auto, 'schedule') || undefined,
      entityId: id,
      updatedAtMs,
    });
  }

  // 4. Orchestra rooms / pipelines
  for (const room of input.orchestraRooms || []) {
    const id = readStr(room, 'room', 'id');
    if (!id) continue;
    const projectId = normalizeProjectId(
      input.prefs.orchestraProjectMap[id] || readStr(room, 'project_id'),
      validProjectIds
    );
    const rawStatus = readStr(room, 'status').toLowerCase();
    const isWorking = rawStatus === 'running' || rawStatus === 'working';
    const hasError = rawStatus === 'error' || rawStatus === 'failed' || rawStatus === 'stopped';
    const updatedAtMs = parseTimestampMs(readStr(room, 'updated_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : rawStatus;
    const status = resolveStatusForItem(input, 'orchestra', id, {
      hasError,
      isWorking,
      resultSignature: sig,
    });

    pushItem({
      id,
      kind: 'orchestra',
      title: readStr(room, 'name', 'title', 'room') || 'Orchestra',
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      subtitle: readStr(room, 'goal') || undefined,
      entityId: id,
      updatedAtMs,
    });
  }

  // 5. Projects with non-empty sub-groups in strict WORKSPACE_PROJECT_GROUP_ORDER
  const orderedProjectsRaw = applyManualOrder(
    input.projects,
    input.prefs.manualOrders[makeOrderScopeKey({ type: 'projects' })]
  );

  const projects: WorkspaceSidebarProject[] = orderedProjectsRaw.map((proj) => {
    const buckets = itemsByProject.get(proj.id)!;
    const groups: WorkspaceProjectGroup[] = [];
    for (const kind of WORKSPACE_PROJECT_GROUP_ORDER) {
      const bucket = buckets[kind];
      if (!bucket.length) continue;
      const scopeKey = makeOrderScopeKey({ type: 'project', projectId: proj.id, kind });
      groups.push({
        kind,
        items: applyManualOrder(bucket, input.prefs.manualOrders[scopeKey]),
      });
    }
    const projectAgents = buckets.agent;
    return {
      id: proj.id,
      name: proj.name,
      connection: inferProjectConnection(proj, projectAgents),
      memberCount: inferProjectMemberCount(proj, input.projectMemberCounts),
      groups,
      hasAgent: projectAgents.length > 0,
      role: proj.role,
      shared: proj.shared,
    };
  });

  return {
    chats: applyManualOrder(
      globalChats,
      input.prefs.manualOrders[makeOrderScopeKey({ type: 'global', kind: 'chat' })]
    ),
    agents: applyManualOrder(
      globalAgents,
      input.prefs.manualOrders[makeOrderScopeKey({ type: 'global', kind: 'agent' })]
    ),
    projects,
    automations: applyManualOrder(
      globalAutomations,
      input.prefs.manualOrders[makeOrderScopeKey({ type: 'global', kind: 'automation' })]
    ),
    orchestra: applyManualOrder(
      globalOrchestra,
      input.prefs.manualOrders[makeOrderScopeKey({ type: 'global', kind: 'orchestra' })]
    ),
  };
}

export function searchWorkspaceItems(
  query: string,
  model: WorkspaceSidebarModel
): WorkspaceSearchHit[] {
  const q = query.trim().toLowerCase();
  const matches = (...fields: Array<string | null | undefined>) =>
    !q || fields.some((f) => Boolean(f && f.toLowerCase().includes(q)));

  const hits: WorkspaceSearchHit[] = [];

  for (const proj of model.projects) {
    if (matches(proj.name)) {
      hits.push({
        kind: 'project',
        id: proj.id,
        title: proj.name,
        projectId: proj.id,
        projectName: proj.name,
        sourceLabel: 'Projects',
        signal: null,
        working: proj.groups.some((g) => g.items.some((i) => i.working)),
      });
    }
    for (const group of proj.groups) {
      for (const item of group.items) {
        if (!matches(item.title, item.subtitle, proj.name)) continue;
        hits.push({
          kind: item.kind,
          id: item.id,
          title: item.title,
          projectId: proj.id,
          projectName: proj.name,
          sourceLabel: proj.name,
          signal: item.signal,
          working: item.working,
        });
      }
    }
  }

  const globalSources: Array<[readonly WorkspaceSidebarItem[], string]> = [
    [model.chats, 'Chats'],
    [model.agents, 'Agents'],
    [model.automations, 'Routines'],
    [model.orchestra, 'Orchestra'],
  ];

  for (const [items, sourceLabel] of globalSources) {
    for (const item of items) {
      if (!matches(item.title, item.subtitle, sourceLabel)) continue;
      hits.push({
        kind: item.kind,
        id: item.id,
        title: item.title,
        projectId: null,
        projectName: null,
        sourceLabel,
        signal: item.signal,
        working: item.working,
      });
    }
  }

  return hits;
}

export function listAssignableExistingItems(
  targetProjectId: string,
  model: WorkspaceSidebarModel,
  query: string = ''
): WorkspaceAssignableItem[] {
  const q = query.trim().toLowerCase();
  const include = (...fields: Array<string | null | undefined>) =>
    !q || fields.some((f) => Boolean(f && f.toLowerCase().includes(q)));

  const results: WorkspaceAssignableItem[] = [];
  const globalSources: Array<[readonly WorkspaceSidebarItem[], string]> = [
    [model.chats, 'Chats'],
    [model.agents, 'Agents'],
    [model.automations, 'Routines'],
    [model.orchestra, 'Orchestra'],
  ];

  for (const [items, source] of globalSources) {
    for (const item of items) {
      if (!include(item.title, source)) continue;
      results.push({
        kind: item.kind,
        id: item.id,
        title: item.title,
        currentProjectId: null,
        currentProjectName: null,
        sourceLabel: source,
      });
    }
  }

  for (const proj of model.projects) {
    if (proj.id === targetProjectId) continue;
    for (const group of proj.groups) {
      for (const item of group.items) {
        if (!include(item.title, proj.name)) continue;
        results.push({
          kind: item.kind,
          id: item.id,
          title: item.title,
          currentProjectId: proj.id,
          currentProjectName: proj.name,
          sourceLabel: proj.name,
        });
      }
    }
  }

  return results;
}

export function buildWorkspaceBreadcrumbs(
  selection: WorkspaceSelection | null | undefined,
  model: WorkspaceSidebarModel,
  homeLabel: string = 'Home'
): WorkspaceBreadcrumbPart[] {
  if (!selection) {
    return [{ label: homeLabel, target: { kind: 'home' } }];
  }

  if (selection.kind === 'project_board') {
    const proj = model.projects.find((p) => p.id === selection.id || p.id === selection.projectId);
    if (!proj) return [{ label: homeLabel, target: { kind: 'home' } }];
    return [
      { label: homeLabel, target: { kind: 'home' } },
      { label: proj.name, target: { kind: 'project_board', projectId: proj.id } },
    ];
  }

  for (const proj of model.projects) {
    for (const group of proj.groups) {
      const found = group.items.find((i) => i.kind === selection.kind && i.id === selection.id);
      if (found) {
        return [
          { label: proj.name, target: { kind: 'project_board', projectId: proj.id } },
          { label: found.title, target: selection },
        ];
      }
    }
  }

  const globals = [
    ...model.chats,
    ...model.agents,
    ...model.automations,
    ...model.orchestra,
  ];
  const loose = globals.find((i) => i.kind === selection.kind && i.id === selection.id);
  if (loose) {
    return [{ label: loose.title, target: selection }];
  }

  return [{ label: homeLabel, target: { kind: 'home' } }];
}
