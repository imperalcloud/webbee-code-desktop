/**
 * Data adapter turning Webbee Desktop's live stores (ChatProjects, Cloud Conversations,
 * Local/Remote Agent Sessions, Live Agents, Automations, Orchestra Rooms) into the canonical
 * 5-section Sidebar Vlad v4 model (Chats, Agents, Projects, Automations, Orchestra — no Files)
 * plus Search, Add-Existing, and Breadcrumb projections for the 4-zone Workspace Shell.
 */

import {
  type AutomationItem,
  type CloudShareRecord,
  type ConversationInfo,
  type OrchestraRoom,
} from '@imperal/ui-kit/work';
import {
  agentCloudId,
  type AgentSessionRuntimeState,
} from '../features/conversations/agentSessionsStore';
import type { ChatProject } from '../features/conversations/chatProjectsStore';
import {
  buildLocalMachineContext,
  classifyAgentLocation,
  isPersonalWebbeeChat,
  isSharedLiveAgent,
  resolveCanonicalAgentName,
  resolveCanonicalConversationTitle,
  type LocalMachineContext,
  type RichLiveAgent,
} from './liveAgents';
import { isAccessSharedIn, normalizeResourceAccess, type ResourceAccess } from './accessContract';
import { resolveEffectiveItemAccess } from './scopedDeletion';
import { parseRoutineDisplay } from './projectRoutines';
import { classifySurfaceGroup } from './surfaces';
import {
  WORKSPACE_PROJECT_GROUP_ORDER,
  applyManualOrder,
  makeItemKey,
  makeOrderScopeKey,
  matchesWorkspaceSelection,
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
import { getPendingAgentRename } from './localFirstSync';

export interface WorkspaceSidebarAdapterInput {
  projects: readonly ChatProject[];
  conversations: readonly ConversationInfo[];
  localAgents: readonly AgentSessionRuntimeState[];
  liveAgents?: readonly RichLiveAgent[];
  automations?: readonly AutomationItem[];
  orchestraRooms?: readonly OrchestraRoom[];
  shares?: readonly CloudShareRecord[];
  conversationProjectMap?: Readonly<Record<string, string>>;
  agentProjectMap?: Readonly<Record<string, string>>;
  projectMemberCounts?: Readonly<Record<string, number>>;
  streamingConversationIds?: ReadonlySet<string>;
  errorItemKeys?: ReadonlySet<string>;
  unseenItemKeys?: ReadonlySet<string>;
  /** Set of chat/agent identifiers currently holding an unsent draft (text or attachments). */
  draftItemIds?: ReadonlySet<string>;
  selection?: WorkspaceSelection | null;
  prefs: WorkspaceSidebarPrefs;
  /** Local machine identity SSoT so live agents classify deterministically into local / cloud / shared. */
  localMachineContext?: LocalMachineContext | null;
  /** Current signed-in user id so own SQLite-hydrated conversations with owner_id === currentUserId are never misclassified as shared_in. */
  currentUserId?: string | null;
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
  backingKind?: WorkspaceItemKind;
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
  id: string,
  opts?: {
    backingKind?: WorkspaceItemKind;
    conversationId?: string;
    matchIds?: readonly string[];
  }
): boolean {
  return matchesWorkspaceSelection(
    {
      kind,
      backingKind: opts?.backingKind,
      id,
      entityId: id,
      conversationId: opts?.conversationId,
      matchIds: opts?.matchIds ? [...opts.matchIds] : undefined,
    },
    selection
  );
}

function resolveStatusForItem(
  input: WorkspaceSidebarAdapterInput,
  kind: WorkspaceItemKind,
  id: string,
  opts: {
    hasError?: boolean;
    isWorking?: boolean;
    hasAttention?: boolean;
    hasUnseenResult?: boolean;
    resultSignature?: string;
    backingKind?: WorkspaceItemKind;
    conversationId?: string;
    matchIds?: readonly string[];
  }
): { working: boolean; signal: WorkspaceItemSignal } {
  const key = makeItemKey(kind, id);
  const backingKey = opts.backingKind ? makeItemKey(opts.backingKind, id) : null;
  const hasError = Boolean(
    opts.hasError || input.errorItemKeys?.has(key) || (backingKey && input.errorItemKeys?.has(backingKey))
  );
  const hasUnseenResult = Boolean(
    opts.hasUnseenResult ||
      input.unseenItemKeys?.has(key) ||
      (backingKey && input.unseenItemKeys?.has(backingKey))
  );
  const seenSignature =
    input.prefs.seenSignatures[key] ??
    (backingKey ? input.prefs.seenSignatures[backingKey] : undefined) ??
    (opts.matchIds
      ? opts.matchIds
          .map(
            (mId) =>
              input.prefs.seenSignatures[makeItemKey(kind, mId)] ??
              (opts.backingKind ? input.prefs.seenSignatures[makeItemKey(opts.backingKind, mId)] : undefined)
          )
          .find((v) => v !== undefined)
      : undefined);
  return resolveItemStatus({
    hasError,
    isWorking: opts.isWorking,
    hasAttention: opts.hasAttention,
    hasUnseenResult,
    resultSignature: opts.resultSignature,
    seenSignature,
    isSelected: isSelectedItem(input.selection, kind, id, {
      backingKind: opts.backingKind,
      conversationId: opts.conversationId,
      matchIds: opts.matchIds,
    }),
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

function isNonAgentSharedEntry(live: RichLiveAgent, validProjectIds: ReadonlySet<string>): boolean {
  if (!isSharedLiveAgent(live)) return false;
  const sid = readStr(live, 'session_id', 'conversation_id', 'id');
  if (sid && validProjectIds.has(sid)) return true;

  const explicitResourceType = (live.resource_type || '').trim().toLowerCase();
  if (
    explicitResourceType === 'project' ||
    explicitResourceType === 'conversation' ||
    explicitResourceType === 'account' ||
    explicitResourceType === 'file'
  ) {
    return true;
  }

  // An agent shared *via* a project (`shared_via: 'project'` / `access.via: 'project'` with a distinct agent id)
  // is a real project agent even if inherited share limits carry `resource_type: 'project'`.
  const liveProjectId = readStr(live, 'project_id');
  const via = (live.shared_via || live.access?.via || '').trim().toLowerCase();
  if (via === 'project' && liveProjectId && sid && sid !== liveProjectId) {
    return false;
  }

  const rtype = (
    (typeof live.limits?.resource_type === 'string' ? live.limits.resource_type : '') ||
    (typeof live.access?.limits?.resource_type === 'string' ? live.access.limits.resource_type : '') ||
    live.surface ||
    ''
  )
    .trim()
    .toLowerCase();
  if (rtype === 'project' || rtype === 'conversation' || rtype === 'account' || rtype === 'file') {
    return true;
  }
  return false;
}

function resolveIncomingAgentShare(
  live: RichLiveAgent,
  id: string,
  shares: readonly CloudShareRecord[] | undefined
): CloudShareRecord | undefined {
  if (!shares?.length) return undefined;
  const shareId = (live.share_id || '').trim();
  return shares.find(
    (s) =>
      s.direction === 'incoming' &&
      !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
      ((shareId && s.id === shareId) || (s.resource_type === 'agent' && s.resource_id === id))
  );
}

function resolveIncomingConversationShare(
  convId: string,
  shareIdRaw: string,
  shares: readonly CloudShareRecord[] | undefined
): CloudShareRecord | undefined {
  if (!shares?.length) return undefined;
  const shareId = shareIdRaw.trim();
  return shares.find(
    (s) =>
      s.direction === 'incoming' &&
      !['revoked', 'declined', 'expired'].includes(String(s.status || '')) &&
      ((shareId && s.id === shareId) || (s.resource_type === 'conversation' && s.resource_id === convId))
  );
}

export function buildWorkspaceSidebarModel(
  input: WorkspaceSidebarAdapterInput
): WorkspaceSidebarModel {
  const validProjectIds = new Set(input.projects.map((p) => p.id));
  const projectAccessById = new Map<string, ResourceAccess>();
  for (const proj of input.projects) {
    const projRec = asRec(proj);
    const projAccess = normalizeResourceAccess(
      {
        access: projRec.access,
        owner_id: proj.owner_id ?? undefined,
        owner_label: readStr(proj, 'owner_label') || undefined,
        my_role: readStr(proj, 'my_role') || proj.role,
        my_right: readStr(proj, 'my_right') || undefined,
        share_id: readStr(proj, 'share_id') || undefined,
        direction: readStr(proj, 'direction') || undefined,
        shared: proj.shared,
      },
      proj.role && proj.role !== 'owner' ? 'shared_in' : proj.shared ? 'shared_out' : 'own'
    );
    projectAccessById.set(proj.id, projAccess);
  }
  const syntheticProjects = new Map<string, ChatProject>();
  const itemsByProject = new Map<string, Record<WorkspaceItemKind, WorkspaceSidebarItem[]>>();
  for (const p of input.projects) {
    itemsByProject.set(p.id, { agent: [], automation: [], chat: [], orchestra: [] });
  }

  /**
   * Partial project view (#13): when a user receives a share for an individual chat or agent
   * that belongs to a project they are not a full member of, create a lightweight read-only
   * project container so they see the project and ONLY the items shared with them.
   */
  const ensurePartialProject = (
    rawProjectId: string | null | undefined,
    hintName?: string | null,
    ownerMeta?: { ownerId?: string | null; ownerLabel?: string | null; shareId?: string | null }
  ): string | null => {
    const pid = String(rawProjectId || '').trim();
    if (!pid) return null;
    if (validProjectIds.has(pid)) return pid;
    if (!syntheticProjects.has(pid)) {
      const fallbackName = (hintName || '').trim() || `Shared project · ${pid.slice(-6)}`;
      syntheticProjects.set(pid, {
        id: pid,
        name: fallbackName,
        role: 'viewer',
        shared: true,
        ...(ownerMeta?.ownerId ? { owner_id: ownerMeta.ownerId } : {}),
        ...(ownerMeta?.ownerLabel ? { owner_label: ownerMeta.ownerLabel } : {}),
        ...(ownerMeta?.shareId ? { share_id: ownerMeta.shareId } : {}),
        createdAt: new Date(0).toISOString(),
      } as ChatProject);
      itemsByProject.set(pid, { agent: [], automation: [], chat: [], orchestra: [] });
    }
    return pid;
  };

  const globalChats: WorkspaceSidebarItem[] = [];
  const globalAutomations: WorkspaceSidebarItem[] = [];
  const globalOrchestra: WorkspaceSidebarItem[] = [];

  const pushItem = (item: WorkspaceSidebarItem) => {
    if (item.projectId && itemsByProject.has(item.projectId)) {
      itemsByProject.get(item.projectId)![item.kind].push(item);
    } else if (item.kind === 'chat' || item.kind === 'agent') {
      globalChats.push(item);
    } else if (item.kind === 'automation') {
      globalAutomations.push(item);
    } else {
      globalOrchestra.push(item);
    }
  };

  // 1. Agents (local desktop agents + deduplicated live remote/cloud/terminal/MCP agents)
  const seenAgentIds = new Set<string>();
  const seenAgentTails = new Set<string>();
  const agentConversationIds = new Set<string>();

  // Index live gateway agents by every canonical identifier so local desktop agents
  // stay 100% in sync with gateway-canonical labels (from /v1/agents/live-sessions)
  // and gateway-resolved project_id across every machine and surface.
  const liveAgentByKey = new Map<string, RichLiveAgent>();
  const indexLiveKey = (raw: string | null | undefined, live: RichLiveAgent) => {
    const trimmed = (raw || '').trim();
    if (!trimmed) return;
    if (!liveAgentByKey.has(trimmed)) liveAgentByKey.set(trimmed, live);
    const tail = trimmed.split('-').pop() || '';
    if (tail.length >= 8 && tail !== trimmed && !liveAgentByKey.has(tail)) {
      liveAgentByKey.set(tail, live);
    }
  };
  for (const live of input.liveAgents || []) {
    indexLiveKey(readStr(live, 'session_id', 'id'), live);
    indexLiveKey(readStr(live, 'conversation_id'), live);
  }
  const findMatchingLiveAgent = (keys: Array<string | null | undefined>): RichLiveAgent | undefined => {
    for (const raw of keys) {
      const trimmed = (raw || '').trim();
      if (!trimmed) continue;
      const direct = liveAgentByKey.get(trimmed);
      if (direct) return direct;
      const tail = trimmed.split('-').pop() || '';
      if (tail.length >= 8 && tail !== trimmed) {
        const byTail = liveAgentByKey.get(tail);
        if (byTail) return byTail;
      }
    }
    return undefined;
  };

  const rememberAgentId = (rawId: string | null | undefined) => {
    const trimmed = (rawId || '').trim();
    if (!trimmed) return;
    seenAgentIds.add(trimmed);
    const tail = trimmed.split('-').pop() || '';
    if (tail.length >= 8 && tail !== trimmed) seenAgentTails.add(tail);
  };

  const isKnownAgentId = (rawId: string | null | undefined): boolean => {
    const trimmed = (rawId || '').trim();
    if (!trimmed) return false;
    if (seenAgentIds.has(trimmed)) return true;
    const tail = trimmed.split('-').pop() || '';
    if (tail.length >= 8 && tail !== trimmed && seenAgentTails.has(tail)) return true;
    return false;
  };

  const convTitleById = new Map<string, string>();
  for (const conv of input.conversations) {
    if (conv.id && conv.title?.trim()) {
      convTitleById.set(conv.id, conv.title.trim());
    }
  }
  const localMachineCtx: LocalMachineContext =
    input.localMachineContext ?? buildLocalMachineContext(null, input.localAgents.map((a) => a.id));

  for (const agent of input.localAgents) {
    const cloudId = agentCloudId(agent);
    const matchedLive = findMatchingLiveAgent([
      cloudId,
      agent.remoteSessionId,
      agent.activeRunId,
      agent.conversationId,
      agent.id,
    ]);
    rememberAgentId(agent.id);
    rememberAgentId(agent.remoteSessionId);
    rememberAgentId(agent.activeRunId);
    rememberAgentId(cloudId);
    if (agent.conversationId) {
      agentConversationIds.add(agent.conversationId);
      rememberAgentId(agent.conversationId);
    }
    if (matchedLive) {
      const matchedSid = readStr(matchedLive, 'session_id', 'id');
      const matchedCid = readStr(matchedLive, 'conversation_id');
      if (matchedSid) {
        rememberAgentId(matchedSid);
        agentConversationIds.add(matchedSid);
      }
      if (matchedCid) {
        rememberAgentId(matchedCid);
        agentConversationIds.add(matchedCid);
      }
    }

    const projectId = normalizeProjectId(
      input.agentProjectMap?.[agent.id] ||
        (cloudId ? input.agentProjectMap?.[cloudId] : undefined) ||
        (agent.remoteSessionId ? input.agentProjectMap?.[agent.remoteSessionId] : undefined) ||
        (agent.activeRunId ? input.agentProjectMap?.[agent.activeRunId] : undefined) ||
        (agent.conversationId ? input.conversationProjectMap?.[agent.conversationId] : undefined) ||
        (cloudId ? input.conversationProjectMap?.[cloudId] : undefined) ||
        readStr(agent, 'projectId', 'project_id') ||
        (matchedLive ? readStr(matchedLive, 'project_id') : ''),
      validProjectIds
    );
    const isLocal = Boolean(agent.project?.path || agent.kind === 'local');
    const hasError = Boolean(readStr(agent, 'lastError', 'error'));
    const hasWaiting = Boolean(agent.pendingConfirm);
    const isWorking = Boolean(agent.running) && !hasWaiting && !hasError;
    const updatedAtMs = parseTimestampMs(readStr(agent, 'updatedAt', 'createdAt'));
    const sig = updatedAtMs ? String(updatedAtMs) : String(agent.timeline?.length || 0);
    const linkedConvId = agent.conversationId?.trim() || undefined;
    const linkedConvTitle = linkedConvId ? convTitleById.get(linkedConvId) : undefined;
    const localMatchIds = Array.from(
      new Set(
        [
          agent.id,
          agent.remoteSessionId,
          agent.activeRunId,
          agent.conversationId,
          cloudId,
          matchedLive ? readStr(matchedLive, 'session_id', 'id') : '',
          matchedLive ? readStr(matchedLive, 'conversation_id') : '',
        ].filter((v): v is string => Boolean(v && v.trim()))
      )
    );
    const status = resolveStatusForItem(input, 'chat', agent.id, {
      hasError,
      isWorking,
      hasUnseenResult: hasWaiting,
      resultSignature: sig,
      backingKind: 'agent',
      conversationId: linkedConvId,
      matchIds: localMatchIds,
    });

    // Prefer pending local-first rename, then canonical OSIIF gateway label from /v1/agents/live-sessions,
    // then the local tab title, and only then conversation/project fallbacks so every surface agrees on the name.
    const pendingLabel = getPendingAgentRename(
      cloudId,
      agent.remoteSessionId,
      agent.activeRunId,
      agent.conversationId,
      agent.id
    );
    const canonicalTitle = resolveCanonicalAgentName(matchedLive, {
      pendingLabel,
      localTitle: agent.title || null,
      conversationTitle: linkedConvTitle || agent.project?.name || null,
      fallbackId: agent.title || agent.project?.name || 'Agent',
    });

    pushItem({
      id: agent.id,
      kind: 'chat',
      backingKind: 'agent',
      chatCategory: isLocal ? 'folder_agent' : 'cloud_chat',
      surfaceGroup: isLocal ? 'desktop' : 'panel',
      title: canonicalTitle.trim(),
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig,
      subtitle: agent.project?.name || undefined,
      entityId: agent.id,
      conversationId: linkedConvId,
      cloudId: cloudId ?? null,
      matchIds: localMatchIds,
      isLocal,
      agentGroup: isLocal ? 'local' : 'cloud',
      isShared: false,
      waitingQuestion: hasWaiting,
      updatedAtMs,
      hasDraft: Boolean(
        input.draftItemIds &&
          (input.draftItemIds.has(agent.id) ||
            localMatchIds.some((mid) => input.draftItemIds!.has(mid)))
      ),
    });
  }

  for (const live of input.liveAgents || []) {
    const id = readStr(live, 'session_id', 'conversation_id', 'id');
    if (!id || isKnownAgentId(id)) continue;
    const convId = readStr(live, 'conversation_id');
    if (convId && (agentConversationIds.has(convId) || isKnownAgentId(convId))) continue;
    // Gateway /v1/agents/live-sessions includes incoming shares of all resource types (project/conversation/account/file):
    // only real agents belong here; shared projects/conversations render in their own sections.
    if (isNonAgentSharedEntry(live, validProjectIds)) continue;
    // Personal 1-on-1 Webbee chats (desktop/web/telegram/ios, even with access.kind='own') belong in Chats, never duplicated as Agents.
    if (isPersonalWebbeeChat(live)) continue;

    rememberAgentId(id);
    agentConversationIds.add(id);
    if (convId) agentConversationIds.add(convId);

    const incomingShare = resolveIncomingAgentShare(live, id, input.shares);
    const rawLivePid =
      readStr(live, 'project_id') ||
      input.conversationProjectMap?.[id] ||
      (convId ? input.conversationProjectMap?.[convId] : '') ||
      '';
    const projectId =
      detectLiveAgentProjectId(
        live,
        input.projects,
        input.agentProjectMap,
        validProjectIds
      ) ||
      normalizeProjectId(rawLivePid, validProjectIds) ||
      (rawLivePid
        ? ensurePartialProject(rawLivePid, readStr(live.projectInfo, 'name') || undefined, {
            ownerId: live.owner_id || live.access?.owner_id || incomingShare?.granted_by || null,
            ownerLabel:
              live.owner_label ||
              live.access?.owner_label ||
              incomingShare?.granted_by_label ||
              null,
            shareId: live.share_id || incomingShare?.id || null,
          })
        : null);
    const rawStatus = readStr(live, 'status').toLowerCase();
    const hasError =
      live.state === 'fail' ||
      rawStatus === 'error' ||
      rawStatus === 'failed' ||
      rawStatus === 'stopped';
    const hasWaiting = Boolean(
      live.needs_user ||
        live.activity_state === 'waiting' ||
        live.activity_state === 'waiting_user' ||
        live.state === 'wait' ||
        rawStatus === 'parked' ||
        live.need?.trim() ||
        (live as unknown as Record<string, unknown>).pending_consent
    );
    // Gateway sets busy=true for BOTH running and parked sessions (live_agents.py:397),
    // and busy=false + activity_state='idle' for open idle terminals/tabs.
    // An open idle tab or parked/waiting session must never show as actively working.
    const isExplicitlyWorking =
      live.activity_state === 'working' || rawStatus === 'running';
    const isExplicitlyIdle =
      live.activity_state === 'idle' ||
      rawStatus === 'idle' ||
      rawStatus === 'done' ||
      live.state === 'idle' ||
      (live.busy === false && !isExplicitlyWorking);
    const isWorking =
      !hasWaiting &&
      !hasError &&
      !isExplicitlyIdle &&
      (isExplicitlyWorking || live.state === 'work' || Boolean(live.busy));
    const updatedAtMs = parseTimestampMs(readStr(live, 'updated_at', 'last_active_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : readStr(live, 'step', 'summary', 'need');
    const liveMatchIds = Array.from(
      new Set([id, convId].filter((v): v is string => Boolean(v && v.trim())))
    );
    const status = resolveStatusForItem(input, 'chat', id, {
      hasError,
      isWorking,
      hasAttention: hasWaiting,
      resultSignature: sig,
      backingKind: 'agent',
      matchIds: liveMatchIds,
    });

    const resolvedTitle = resolveCanonicalAgentName(live, {
      pendingLabel: getPendingAgentRename(id, convId),
      conversationTitle: (convId ? convTitleById.get(convId) : undefined) ?? convTitleById.get(id) ?? null,
      shareResourceLabel: incomingShare?.resource_label ?? null,
      fallbackId: id,
    });
    const ownerHint =
      live.owner_label ||
      live.access?.owner_label ||
      incomingShare?.granted_by_label ||
      undefined;
    const loc = classifyAgentLocation(live, localMachineCtx);
    const rawLiveOwnerId = (live.owner_id || live.access?.owner_id || '').trim();
    const liveCurrentUserId = (input.currentUserId || '').trim();
    const liveOwnerIsOther = Boolean(
      rawLiveOwnerId && (!liveCurrentUserId || rawLiveOwnerId !== liveCurrentUserId)
    );
    const liveIsSharedHint = loc.isShared || Boolean(incomingShare) || liveOwnerIsOther;
    const parentProjAccess = projectId ? projectAccessById.get(projectId) ?? null : null;
    const normAccess = resolveEffectiveItemAccess({
      rawItem: {
        access: live.access,
        owner_id: live.owner_id ?? incomingShare?.granted_by,
        owner_label: ownerHint,
        share_id: live.share_id ?? incomingShare?.id,
        right: live.access?.right ?? (liveIsSharedHint ? incomingShare?.right : undefined),
        role: live.access?.role,
        direction: liveIsSharedHint ? 'incoming' : undefined,
        shared: liveIsSharedHint,
      },
      parentProjectAccess: parentProjAccess,
      currentUserId: liveCurrentUserId || null,
      isSharedHint: liveIsSharedHint,
    });
    const isSharedIn = loc.isShared || isAccessSharedIn(normAccess);
    const roleBadge = isSharedIn ? normAccess.role : undefined;
    const rawLiveSurfaceGroup = classifySurfaceGroup(
      readStr(live, 'surface', 'category', 'deviceKind'),
      {
        conversationId: id,
        kind: readStr(live, 'category'),
      }
    );
    const liveSurfaceGroup =
      rawLiveSurfaceGroup === 'terminal' ||
      rawLiveSurfaceGroup === 'agents' ||
      rawLiveSurfaceGroup === 'telegram' ||
      rawLiveSurfaceGroup === 'ios' ||
      rawLiveSurfaceGroup === 'watch' ||
      rawLiveSurfaceGroup === 'android'
        ? rawLiveSurfaceGroup
        : loc.isLocal
          ? 'desktop'
          : 'panel';

    pushItem({
      id,
      kind: 'chat',
      backingKind: 'agent',
      chatCategory: loc.isLocal ? 'folder_agent' : 'cloud_chat',
      surfaceGroup: liveSurfaceGroup,
      title: resolvedTitle,
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      subtitle: live.location_label || live.projectInfo?.name || ownerHint || undefined,
      entityId: id,
      cloudId: id,
      matchIds: liveMatchIds,
      isLocal: loc.isLocal,
      agentGroup: isSharedIn ? 'shared' : loc.group,
      isShared: isSharedIn,
      ownerLabel: isSharedIn ? (normAccess.owner_label || ownerHint || undefined) : undefined,
      roleBadge,
      access: normAccess,
      waitingQuestion: hasWaiting,
      updatedAtMs,
      hasDraft: Boolean(
        input.draftItemIds &&
          (input.draftItemIds.has(id) ||
            liveMatchIds.some((mid) => input.draftItemIds!.has(mid)))
      ),
    });
  }

  // 2. Chats (conversations not already represented by an Agent row)
  const currentUserId = (input.currentUserId || '').trim();
  for (const conv of input.conversations) {
    if (!conv.id || agentConversationIds.has(conv.id) || isKnownAgentId(conv.id)) continue;
    const rawConvProjectId = input.conversationProjectMap?.[conv.id] || readStr(conv, 'project_id');
    const convRec = asRec(conv);
    const convRawAccess =
      convRec.access && typeof convRec.access === 'object' && !Array.isArray(convRec.access)
        ? (convRec.access as Record<string, unknown>)
        : null;
    const rawOwnerId = readStr(convRawAccess, 'owner_id') || readStr(conv, 'owner_id');
    const ownerIsOtherUser = Boolean(rawOwnerId && (!currentUserId || rawOwnerId !== currentUserId));
    const explicitOwnAccess =
      typeof convRawAccess?.kind === 'string' &&
      ['own', 'self', 'owner'].includes(convRawAccess.kind.trim().toLowerCase());
    const explicitSharedInAccess =
      typeof convRawAccess?.kind === 'string' &&
      ['shared_in', 'incoming', 'shared'].includes(convRawAccess.kind.trim().toLowerCase());
    const isIncomingSharedConv =
      !explicitOwnAccess &&
      (explicitSharedInAccess ||
        conv.share_summary?.direction === 'incoming' ||
        Boolean(readStr(conv, 'via', 'share_id')) ||
        ownerIsOtherUser);
    const projectId =
      normalizeProjectId(rawConvProjectId, validProjectIds) ||
      (isIncomingSharedConv && rawConvProjectId
        ? ensurePartialProject(rawConvProjectId, readStr(conv, 'project_name') || undefined, {
            ownerId: rawOwnerId || null,
            ownerLabel:
              readStr(conv, 'owner_label') || readStr(convRawAccess, 'owner_label') || null,
            shareId: readStr(conv, 'share_id') || null,
          })
        : null);
    const activeRunObj =
      convRec.active_run && typeof convRec.active_run === 'object' && !Array.isArray(convRec.active_run)
        ? (convRec.active_run as Record<string, unknown>)
        : null;
    const activeRunStatus = readStr(activeRunObj, 'status').toLowerCase();
    const serverRunning =
      readBool(conv, 'is_running') ||
      (Boolean(activeRunObj) &&
        activeRunStatus !== 'done' &&
        activeRunStatus !== 'idle' &&
        activeRunStatus !== 'failed' &&
        activeRunStatus !== 'error');
    const isWorking =
      Boolean(input.streamingConversationIds?.has(conv.id) || readBool(conv, 'working', 'is_working')) ||
      serverRunning;
    const hasError =
      readBool(conv, 'has_error', 'failed', 'stopped') ||
      activeRunStatus === 'failed' ||
      activeRunStatus === 'error';
    const hasAttention = readBool(conv, 'attention', 'needs_attention', 'waiting');
    const hasUnseen = readBool(conv, 'unseen', 'has_unseen');
    const updatedAtMs = parseTimestampMs(readStr(conv, 'updated_at', 'last_message_at'));
    const sig = updatedAtMs ? String(updatedAtMs) : String(conv.message_count ?? '');
    const status = resolveStatusForItem(input, 'chat', conv.id, {
      hasError,
      isWorking,
      hasAttention,
      hasUnseenResult: hasUnseen,
      resultSignature: sig,
      backingKind: 'chat',
    });

    const parentProjAccess = projectId ? projectAccessById.get(projectId) ?? null : null;
    const convAccess = resolveEffectiveItemAccess({
      rawItem: {
        access: convRec.access,
        owner_id: rawOwnerId || undefined,
        owner_label: readStr(conv, 'owner_label') || undefined,
        my_role: readStr(conv, 'my_role', 'role') || undefined,
        my_right: readStr(conv, 'my_right', 'right') || undefined,
        share_id: readStr(conv, 'share_id') || undefined,
        via: readStr(conv, 'via') || undefined,
        direction: conv.share_summary?.direction ?? (isIncomingSharedConv ? 'incoming' : undefined),
        shared: conv.share_summary?.shared ?? isIncomingSharedConv,
      },
      parentProjectAccess: parentProjAccess,
      currentUserId: currentUserId || null,
      isSharedHint: isIncomingSharedConv,
    });
    const convIsSharedIn = isIncomingSharedConv || isAccessSharedIn(convAccess);
    const authorLabel =
      readStr(conv, 'author_label', 'created_by_label', 'creator_label') ||
      readStr(convRawAccess, 'author_label') ||
      (convIsSharedIn ? convAccess.owner_label || '' : '') ||
      undefined;

    const incomingConvShare = resolveIncomingConversationShare(
      conv.id,
      readStr(conv, 'share_id'),
      input.shares
    );
    const canonicalConvTitle = resolveCanonicalConversationTitle(conv, {
      shareResourceLabel: incomingConvShare?.resource_label ?? null,
      fallbackTitle: 'New chat',
    });

    const convSurfaceGroup = classifySurfaceGroup(
      readStr(conv, 'surface', 'primary_surface', 'source'),
      {
        conversationId: conv.id,
        kind: readStr(conv, 'kind', 'type'),
      }
    );
    const convChatCategory =
      convSurfaceGroup === 'panel' ||
      convSurfaceGroup === 'terminal' ||
      convSurfaceGroup === 'agents'
        ? 'cloud_chat'
        : 'chat';

    pushItem({
      id: conv.id,
      kind: 'chat',
      backingKind: 'chat',
      chatCategory: convChatCategory,
      surfaceGroup: convSurfaceGroup,
      title: canonicalConvTitle,
      projectId,
      working: status.working,
      signal: status.signal,
      resultSignature: sig || undefined,
      entityId: conv.id,
      isShared: convIsSharedIn,
      ownerLabel: convIsSharedIn ? convAccess.owner_label || undefined : undefined,
      authorLabel,
      roleBadge: convIsSharedIn ? convAccess.role : undefined,
      access: convAccess,
      updatedAtMs,
      hasDraft: Boolean(input.draftItemIds?.has(conv.id)),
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
  const allProjects =
    syntheticProjects.size > 0
      ? [...input.projects, ...Array.from(syntheticProjects.values())]
      : input.projects;
  const orderedProjectsRaw = applyManualOrder(
    allProjects,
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
    const projectAgents = [
      ...buckets.agent,
      ...buckets.chat.filter((i) => i.backingKind === 'agent'),
    ];
    const projRec = asRec(proj);
    const projAccess = normalizeResourceAccess(
      {
        access: projRec.access,
        owner_id: proj.owner_id ?? undefined,
        owner_label: readStr(proj, 'owner_label') || undefined,
        my_role: readStr(proj, 'my_role') || proj.role,
        my_right: readStr(proj, 'my_right') || undefined,
        share_id: readStr(proj, 'share_id') || undefined,
        direction: readStr(proj, 'direction') || undefined,
        shared: proj.shared,
      },
      proj.role && proj.role !== 'owner' ? 'shared_in' : proj.shared ? 'shared_out' : 'own'
    );
    const isSharedIn =
      isAccessSharedIn(projAccess) ||
      readStr(proj, 'direction') === 'incoming' ||
      Boolean(proj.role && proj.role !== 'owner');
    return {
      id: proj.id,
      name: proj.name,
      connection: inferProjectConnection(proj, projectAgents),
      memberCount: inferProjectMemberCount(proj, input.projectMemberCounts),
      groups,
      hasAgent: projectAgents.length > 0,
      role: proj.role ?? projAccess.role,
      shared: Boolean(proj.shared || isSharedIn),
      isSharedIn,
      ownerId: proj.owner_id ?? (projAccess.owner_id || null),
      ownerLabel: readStr(proj, 'owner_label') || projAccess.owner_label || undefined,
      shareId: readStr(proj, 'share_id') || projAccess.share_id || null,
      access: projAccess,
    };
  });

  // Sort unified global Chats (chats + agents) by most recently active before applying manual order
  const sortedGlobalChats = [...globalChats].sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));

  return {
    chats: applyManualOrder(
      sortedGlobalChats,
      input.prefs.manualOrders[makeOrderScopeKey({ type: 'global', kind: 'chat' })]
    ),
    agents: [],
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
    [model.automations, 'Routines'],
    [model.orchestra, 'Orchestra'],
  ];

  for (const [items, source] of globalSources) {
    for (const item of items) {
      if (!include(item.title, source)) continue;
      results.push({
        kind: item.kind,
        backingKind: item.backingKind,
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
          backingKind: item.backingKind,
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

  const matchesSelection = (item: WorkspaceSidebarItem) =>
    item.id === selection.id &&
    (item.kind === selection.kind || Boolean(item.backingKind && item.backingKind === selection.kind));

  for (const proj of model.projects) {
    for (const group of proj.groups) {
      const found = group.items.find(matchesSelection);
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
  const loose = globals.find(matchesSelection);
  if (loose) {
    return [{ label: loose.title, target: selection }];
  }

  return [{ label: homeLabel, target: { kind: 'home' } }];
}
