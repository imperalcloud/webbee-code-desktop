import { describe, expect, it } from 'vitest';
import type { AutomationItem, ConversationInfo, OrchestraRoom } from '@imperal/ui-kit/work';
import type { AgentSessionRuntimeState } from '../../features/conversations/agentSessionsStore';
import type { ChatProject } from '../../features/conversations/chatProjectsStore';
import type { RichLiveAgent } from '../liveAgents';
import {
  WORKSPACE_CHAT_CATEGORY_ORDER,
  WORKSPACE_PROJECT_GROUP_ORDER,
  WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
  WORKSPACE_SIDEBAR_SECTIONS,
  WORKSPACE_SURFACE_SUBGROUP_ORDER,
  applyManualOrder,
  applySidebarMultiSelect,
  canAddAnyOrchestra,
  canAddOrchestraToProject,
  clampSidebarWidth,
  classifyWorkspaceChatCategory,
  classifyWorkspaceSurfaceSubgroup,
  createDefaultWorkspaceSidebarPrefs,
  ensureProjectAndGroupOpen,
  fromWorkspaceComposerMode,
  fromWorkspaceComposerModel,
  groupChatsByCategory,
  groupChatsBySurfaceSubgroup,
  insertIdRelative,
  makeOrderScopeKey,
  makeSurfaceSubgroupKey,
  markItemSignatureSeen,
  matchesWorkspaceSelection,
  pruneSidebarMultiSelect,
  reorderIds,
  resolveItemStatus,
  resolveWorkspaceDropPlan,
  shouldShowChatCategoryHeaders,
  shouldShowSurfaceSubgroups,
  toWorkspaceComposerMode,
  toWorkspaceComposerModel,
  toggleProjectClosed,
  toggleProjectGroupClosed,
  toggleSectionClosed,
  toggleSurfaceSubgroupClosed,
  updateManualOrder,
} from '../workspaceSidebarState';
import {
  buildWorkspaceBreadcrumbs,
  buildWorkspaceSidebarModel,
  listAssignableExistingItems,
  searchWorkspaceItems,
} from '../workspaceSidebarAdapter';

function makeProject(partial: Partial<ChatProject> & { id: string; name: string }): ChatProject {
  return {
    createdAt: '2026-12-20T10:00:00Z',
    role: 'owner',
    shared: false,
    member_count: 1,
    ...partial,
  };
}

function makeConv(partial: Partial<ConversationInfo> & { id: string; title: string }): ConversationInfo {
  return {
    room_id: '',
    room_name: '',
    surface: 'desktop',
    updated_at: '2026-12-23T10:00:00Z',
    message_count: 2,
    project_id: null,
    ...partial,
  } as ConversationInfo;
}

function makeLocalAgent(
  partial: Partial<AgentSessionRuntimeState> & { id: string; title: string }
): AgentSessionRuntimeState {
  return {
    slotId: 'abc123',
    kind: 'local',
    project: null,
    mode: 'default',
    modelTier: '',
    marathon: true,
    timeline: [],
    todos: [],
    usage: { tokens: 0, credits: 0 },
    activeRunId: null,
    conversationId: null,
    createdAt: '2026-12-23T10:00:00Z',
    ...partial,
  } as AgentSessionRuntimeState;
}

describe('workspaceSidebarState & workspaceSidebarAdapter (Projects -> unified Chats -> Routines -> Orchestra)', () => {
  it('enforces the canonical 4 sections (Projects -> Chats -> Routines -> Orchestra) and 4 project sub-groups without Files', () => {
    expect(WORKSPACE_SIDEBAR_SECTIONS).toEqual([
      'projects',
      'chats',
      'automations',
      'orchestra',
    ]);
    expect(WORKSPACE_PROJECT_GROUP_ORDER).toEqual([
      'chat',
      'automation',
      'orchestra',
    ]);
  });

  it('enforces status priority: error > working > unseen and preserves error when selected', () => {
    expect(
      resolveItemStatus({
        hasError: true,
        isWorking: true,
        hasUnseenResult: true,
        isSelected: true,
      })
    ).toEqual({ working: false, signal: 'error' });

    expect(
      resolveItemStatus({
        hasError: false,
        isWorking: true,
        hasUnseenResult: true,
        isSelected: false,
      })
    ).toEqual({ working: true, signal: null });

    expect(
      resolveItemStatus({
        hasError: false,
        isWorking: false,
        resultSignature: 'sig-2',
        seenSignature: 'sig-1',
        isSelected: false,
      })
    ).toEqual({ working: false, signal: 'unseen' });

    expect(
      resolveItemStatus({
        hasError: false,
        isWorking: false,
        resultSignature: 'sig-2',
        seenSignature: 'sig-1',
        isSelected: true,
      })
    ).toEqual({ working: false, signal: null });
  });

  it('builds 5-section model without duplicating project items, enforces Orchestra hasAgent gate and connection/access rules', () => {
    const projects: ChatProject[] = [
      makeProject({ id: 'p_local', name: 'TRD Builders', shared: false, member_count: 1 }),
      makeProject({ id: 'p_cloud', name: 'Studio North', shared: true, member_count: 3 }),
      makeProject({ id: 'p_empty', name: 'KS Renovation', shared: true, member_count: 2 }),
    ];

    const localAgents: AgentSessionRuntimeState[] = [
      makeLocalAgent({
        id: 'ag_local',
        title: 'trdbuilders.com',
        project: { path: '/tmp/trd', name: 'trdbuilders.com', type: 'local' } as never,
        activeRunId: 'run-1',
        running: true,
        conversationId: 'conv_owned_by_agent',
      }),
    ];

    const liveAgents: RichLiveAgent[] = [
      {
        id: 'ag_cloud',
        state: 'idle',
        session_id: 'ag_cloud',
        label: 'Cloud Researcher',
        locality: 'cloud',
        busy: false,
      } as RichLiveAgent,
      {
        id: 'ag_loose',
        state: 'idle',
        session_id: 'ag_loose',
        label: 'Loose Agent',
        locality: 'cloud',
        busy: false,
      } as RichLiveAgent,
    ];

    const conversations: ConversationInfo[] = [
      makeConv({ id: 'conv_owned_by_agent', title: 'Should not duplicate' }),
      makeConv({ id: 'c_proj', title: 'Estimate discussion', project_id: 'p_empty' }),
      makeConv({ id: 'c_loose', title: 'Loose Idea', project_id: null }),
    ];

    const automations = [
      { id: 'auto_1', name: 'Morning Digest', last_status: 'ok' } as unknown as AutomationItem,
      { id: 'auto_2', name: 'Site Audit', last_status: 'failed' } as unknown as AutomationItem,
    ];

    const orchestraRooms = [
      { room: 'orch_1', name: 'Meeting Protocol', status: 'error' } as unknown as OrchestraRoom,
    ];

    const prefs = {
      ...createDefaultWorkspaceSidebarPrefs(),
      automationProjectMap: { auto_2: 'p_local' },
      orchestraProjectMap: { orch_1: 'p_local' },
    };

    const model = buildWorkspaceSidebarModel({
      projects,
      conversations,
      localAgents,
      liveAgents,
      automations,
      orchestraRooms,
      agentProjectMap: {
        ag_local: 'p_local',
        ag_cloud: 'p_cloud',
      },
      prefs,
    });

    // Global Chats holds both unassigned chats and unassigned agents (unified as kind='chat', with backingKind='agent'),
    // while project items never leak into global Chats and agent-owned conversations are never duplicated.
    expect(model.chats.map((c) => c.id)).toEqual(['c_loose', 'ag_loose']);
    expect(model.chats.map((c) => c.kind)).toEqual(['chat', 'chat']);
    expect(model.chats.map((c) => c.backingKind ?? c.kind)).toEqual(['chat', 'agent']);
    expect(model.agents).toEqual([]);
    expect(model.automations.map((a) => a.id)).toEqual(['auto_1']);
    expect(model.orchestra).toEqual([]);

    const trd = model.projects.find((p) => p.id === 'p_local')!;
    const studio = model.projects.find((p) => p.id === 'p_cloud')!;
    const ks = model.projects.find((p) => p.id === 'p_empty')!;

    expect(trd.connection).toBe('local');
    expect(trd.memberCount).toBe(0);
    expect(trd.hasAgent).toBe(true);
    expect(canAddOrchestraToProject(trd)).toBe(true);
    expect(trd.groups.map((g) => g.kind)).toEqual(['chat', 'automation', 'orchestra']);
    expect(trd.groups[0].items[0].backingKind).toBe('agent');
    expect(trd.groups[0].items[0].working).toBe(true);
    expect(trd.groups[1].items[0].signal).toBe('error');
    expect(trd.groups[2].items[0].signal).toBe('error');

    expect(studio.connection).toBe('cloud');
    expect(studio.memberCount).toBe(3);
    expect(canAddOrchestraToProject(studio)).toBe(true);

    expect(ks.connection).toBeNull();
    expect(ks.memberCount).toBe(2);
    expect(ks.hasAgent).toBe(false);
    expect(canAddOrchestraToProject(ks)).toBe(false);
    expect(ks.groups.map((g) => g.kind)).toEqual(['chat']);

    expect(canAddAnyOrchestra(model.projects)).toBe(true);
    expect(canAddAnyOrchestra([ks])).toBe(false);

    // Search & Add Existing & Breadcrumbs
    expect(searchWorkspaceItems('audit', model).map((h) => h.id)).toEqual(['auto_2']);
    expect(
      listAssignableExistingItems('p_local', model)
        .map((x) => `${x.id}@${x.sourceLabel}`)
    ).toContain('c_loose@Chats');
    expect(
      listAssignableExistingItems('p_local', model).some((x) => x.currentProjectId === 'p_local')
    ).toBe(false);

    expect(
      buildWorkspaceBreadcrumbs({ kind: 'project_board', id: 'p_cloud', projectId: 'p_cloud' }, model).map(
        (b) => b.label
      )
    ).toEqual(['Home', 'Studio North']);
    expect(
      buildWorkspaceBreadcrumbs({ kind: 'chat', id: 'c_proj', projectId: 'p_empty' }, model).map(
        (b) => b.label
      )
    ).toEqual(['KS Renovation', 'Estimate discussion']);
    expect(
      buildWorkspaceBreadcrumbs({ kind: 'chat', id: 'c_loose', projectId: null }, model).map(
        (b) => b.label
      )
    ).toEqual(['Loose Idea']);
  });

  it('reorders items manually within scope and preserves new items at the top', () => {
    const scopeKey = makeOrderScopeKey({ type: 'projects' });
    expect(scopeKey).toBe('projects');

    const moved = reorderIds(['a', 'b', 'c'], 'c', 'a', 'before');
    expect(moved).toEqual(['c', 'a', 'b']);
    expect(reorderIds(['a', 'b', 'c'], 'a', 'b', 'before')).toBeNull();

    const applied = applyManualOrder(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'new_item' }],
      moved
    );
    expect(applied.map((x) => x.id)).toEqual(['new_item', 'c', 'a', 'b']);

    let prefs = createDefaultWorkspaceSidebarPrefs();
    prefs = updateManualOrder(prefs, scopeKey, moved!);
    expect(prefs.manualOrders[scopeKey]).toEqual(['c', 'a', 'b']);
  });

  it('round-trips composer modes, model tiers, sidebar width clamping (240..480, default 346), and immutable pref updaters', () => {
    expect(WORKSPACE_SIDEBAR_DEFAULT_WIDTH).toBe(346);
    expect(toWorkspaceComposerMode('default', false)).toBe('default');
    expect(toWorkspaceComposerMode('plan', false)).toBe('plan');
    expect(toWorkspaceComposerMode('autopilot', false)).toBe('autopilot');
    expect(toWorkspaceComposerMode('autopilot', true)).toBe('no_asking');

    expect(fromWorkspaceComposerMode('plan')).toEqual({ agentMode: 'plan', noAsking: false });
    expect(fromWorkspaceComposerMode('no_asking')).toEqual({ agentMode: 'autopilot', noAsking: true });

    expect(toWorkspaceComposerModel('')).toBe('auto');
    expect(toWorkspaceComposerModel('webbeesmart')).toBe('smart');
    expect(toWorkspaceComposerModel('supersmart')).toBe('super');
    expect(toWorkspaceComposerModel('ultrasmart')).toBe('ultra');
    expect(fromWorkspaceComposerModel('auto')).toBe('');
    expect(fromWorkspaceComposerModel('smart')).toBe('webbeesmart');
    expect(fromWorkspaceComposerModel('super')).toBe('supersmart');
    expect(fromWorkspaceComposerModel('ultra')).toBe('ultrasmart');

    expect(clampSidebarWidth(100)).toBe(240);
    expect(clampSidebarWidth(900)).toBe(480);
    expect(clampSidebarWidth(346.4)).toBe(346);

    let prefs = createDefaultWorkspaceSidebarPrefs();
    prefs = toggleSectionClosed(prefs, 'chats');
    expect(prefs.closedSections.chats).toBe(true);
    prefs = toggleProjectClosed(prefs, 'proj_1');
    expect(prefs.closedProjects.proj_1).toBe(true);
    prefs = toggleProjectGroupClosed(prefs, 'proj_1', 'agent');
    expect(prefs.closedGroups['proj_1:agent']).toBe(true);
    prefs = markItemSignatureSeen(prefs, 'agent', 'ag_1', 'sig-9');
    expect(prefs.seenSignatures['agent:ag_1']).toBe('sig-9');
  });

  it('plans intuitive drag-and-drop across chats, projects, and global sections without invalid drops', () => {
    // 1. Project reordering
    expect(
      resolveWorkspaceDropPlan(
        { type: 'project', id: 'p2' },
        { type: 'project-row', projectId: 'p1', position: 'before' }
      )
    ).toEqual({ action: 'reorder-project', draggedId: 'p2', targetId: 'p1', position: 'before' });
    // Dropping a project inside another project or onto itself is disallowed
    expect(
      resolveWorkspaceDropPlan(
        { type: 'project', id: 'p2' },
        { type: 'project-row', projectId: 'p1', position: 'inside' }
      )
    ).toBeNull();
    expect(
      resolveWorkspaceDropPlan(
        { type: 'project', id: 'p1' },
        { type: 'project-row', projectId: 'p1', position: 'after' }
      )
    ).toBeNull();

    // 2. Global chat -> project row (drop inside project)
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_loose', sourceProjectId: null },
        { type: 'project-row', projectId: 'p1', position: 'inside' }
      )
    ).toEqual({
      action: 'move-item-to-project',
      kind: 'chat',
      draggedId: 'c_loose',
      targetProjectId: 'p1',
    });

    // 3. Project chat -> same project row is a no-op
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_p1', sourceProjectId: 'p1' },
        { type: 'project-row', projectId: 'p1', position: 'inside' }
      )
    ).toBeNull();

    // 4. Same-scope chat reorder
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c2', sourceProjectId: 'p1' },
        { type: 'item-row', kind: 'chat', id: 'c1', projectId: 'p1', position: 'before' }
      )
    ).toEqual({
      action: 'reorder-item',
      kind: 'chat',
      projectId: 'p1',
      draggedId: 'c2',
      targetId: 'c1',
      position: 'before',
    });

    // 5. Cross-project chat drop onto another chat row -> moves & positions relative to anchor
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_loose', sourceProjectId: null },
        { type: 'item-row', kind: 'chat', id: 'c_p1', projectId: 'p1', position: 'after' }
      )
    ).toEqual({
      action: 'move-item-to-project',
      kind: 'chat',
      draggedId: 'c_loose',
      targetProjectId: 'p1',
      anchorItemId: 'c_p1',
      position: 'after',
    });

    // 6. Mismatched item kind drop onto another kind row inside different project -> moves to that project cleanly
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_loose', sourceProjectId: null },
        { type: 'item-row', kind: 'agent', id: 'ag_1', projectId: 'p1', position: 'before' }
      )
    ).toEqual({
      action: 'move-item-to-project',
      kind: 'chat',
      draggedId: 'c_loose',
      targetProjectId: 'p1',
    });

    // 7. Project chat -> global Chats section (unassign from project)
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_p1', sourceProjectId: 'p1' },
        { type: 'global-section', kind: 'chat' }
      )
    ).toEqual({
      action: 'move-item-to-project',
      kind: 'chat',
      draggedId: 'c_p1',
      targetProjectId: null,
    });
    // Dropping a chat onto global Agents section is disallowed
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', id: 'c_p1', sourceProjectId: 'p1' },
        { type: 'global-section', kind: 'agent' }
      )
    ).toBeNull();

    // 7b. Unified agent row (kind: 'chat', backingKind: 'agent') preserves backingKind when moved
    expect(
      resolveWorkspaceDropPlan(
        { type: 'item', kind: 'chat', backingKind: 'agent', id: 'ag_loose', sourceProjectId: null },
        { type: 'project-row', projectId: 'p1', position: 'inside' }
      )
    ).toEqual({
      action: 'move-item-to-project',
      kind: 'chat',
      backingKind: 'agent',
      draggedId: 'ag_loose',
      targetProjectId: 'p1',
    });

    // 8. insertIdRelative & ensureProjectAndGroupOpen helpers
    expect(insertIdRelative(['a', 'b'], 'c', 'a', 'after')).toEqual(['a', 'c', 'b']);
    expect(insertIdRelative(['a', 'b'], 'c', 'a', 'before')).toEqual(['c', 'a', 'b']);

    let prefs = createDefaultWorkspaceSidebarPrefs();
    prefs = toggleSectionClosed(prefs, 'projects');
    prefs = toggleProjectClosed(prefs, 'p1');
    prefs = toggleProjectGroupClosed(prefs, 'p1', 'chat');
    const opened = ensureProjectAndGroupOpen(prefs, 'p1', 'chat');
    expect(opened.closedSections.projects).toBe(false);
    expect(opened.closedProjects.p1).toBe(false);
    expect(opened.closedGroups['p1:chat']).toBe(false);
  });

  it('creates partial read-only project view for individually shared chats and agents (#13)', () => {
    const model = buildWorkspaceSidebarModel({
      projects: [],
      conversations: [
        makeConv({
          id: 'c_shared_only',
          title: 'Shared Client Thread',
          project_id: 'proj_client_99',
          share_summary: { shared: true, count: 1, direction: 'incoming', recipients: [] },
        }),
      ],
      localAgents: [],
      liveAgents: [
        {
          id: 'ag_shared_only',
          session_id: 'ag_shared_only',
          state: 'work',
          label: 'wPanel Agent',
          locality: 'cloud',
          busy: true,
          project_id: 'proj_wpanel_77',
          projectInfo: { name: 'wPanel' },
        } as unknown as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    expect(model.chats).toEqual([]);
    expect(model.agents).toEqual([]);
    const clientProj = model.projects.find((p) => p.id === 'proj_client_99');
    const wpanelProj = model.projects.find((p) => p.id === 'proj_wpanel_77');
    expect(clientProj).toBeDefined();
    expect(clientProj?.groups.map((g) => g.kind)).toEqual(['chat']);
    expect(clientProj?.groups[0].items.map((i) => i.id)).toEqual(['c_shared_only']);
    expect(wpanelProj).toBeDefined();
    expect(wpanelProj?.name).toBe('wPanel');
    expect(wpanelProj?.groups.map((g) => g.kind)).toEqual(['chat']);
    expect(wpanelProj?.groups[0].items[0]).toMatchObject({
      id: 'ag_shared_only',
      kind: 'chat',
      backingKind: 'agent',
      working: true,
    });
  });

  it('keeps the user’s own regular project chat in Chats instead of duplicating it as a Cloud Agent when gateway sends access.kind="own"', () => {
    const model = buildWorkspaceSidebarModel({
      projects: [makeProject({ id: 'proj_imp', name: 'Imperal Cloud' })],
      conversations: [
        makeConv({
          id: 'conv_own_proj_chat',
          title: 'Imperal Cloud chat',
          project_id: 'proj_imp',
          surface: 'desktop',
        }),
      ],
      localAgents: [],
      liveAgents: [
        {
          id: 'conv_own_proj_chat',
          session_id: 'conv_own_proj_chat',
          name: 'Webbee',
          state: 'work',
          category: 'cloud',
          surface: 'desktop',
          project_id: 'proj_imp',
          owner_id: 'imp_u_tE-J9c_NxX',
          access: {
            kind: 'own',
            owner_id: 'imp_u_tE-J9c_NxX',
            right: 'owner',
          },
        } as unknown as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    expect(model.agents).toEqual([]);
    const imp = model.projects.find((p) => p.id === 'proj_imp');
    expect(imp).toBeDefined();
    expect(imp?.groups.map((g) => g.kind)).toEqual(['chat']);
    expect(imp?.groups[0].items.map((i) => i.id)).toEqual(['conv_own_proj_chat']);
  });

  it('keeps selected agent persistently highlighted via matchIds/altIds (§9.3), preserves chat authorLabel (§9.2), and reflects live is_running/active_run (§4.2)', () => {
    const model = buildWorkspaceSidebarModel({
      projects: [makeProject({ id: 'proj_team', name: 'Imperal Team', shared: true, member_count: 3 })],
      conversations: [
        makeConv({
          id: 'conv_team_live',
          title: 'Release Sync',
          project_id: 'proj_team',
          author_label: 'Ignat',
          created_by: 'imp_u_ignat',
          is_running: true,
          active_run: { turn_id: 'turn_1', status: 'running', actor_label: 'Ignat' },
        } as Partial<ConversationInfo> & { id: string; title: string }),
      ],
      localAgents: [
        makeLocalAgent({
          id: 'local_tab_99',
          title: 'Desktop Lead',
          remoteSessionId: 'marathon-imp_u_1-s98a5fd',
          activeRunId: 'marathon-imp_u_1-s98a5fd',
          project: { path: '/tmp/webbee', name: 'webbee-code-desktop', type: 'local' } as never,
        }),
      ],
      liveAgents: [
        {
          id: 'marathon-imp_u_1-s98a5fd',
          session_id: 'marathon-imp_u_1-s98a5fd',
          label: 'webbee-desktop-live',
          state: 'work',
          category: 'terminal',
          terminal_online: true,
          project_id: 'proj_team',
        } as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      agentProjectMap: { local_tab_99: 'proj_team', 'marathon-imp_u_1-s98a5fd': 'proj_team' },
      selection: {
        kind: 'agent',
        id: 'local_tab_99',
        altIds: ['marathon-imp_u_1-s98a5fd'],
        projectId: 'proj_team',
      },
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    const team = model.projects.find((p) => p.id === 'proj_team');
    expect(team).toBeDefined();
    const chatGroup = team?.groups.find((g) => g.kind === 'chat');
    expect(chatGroup).toBeDefined();
    const chatItem = chatGroup?.items.find((i) => i.id === 'conv_team_live');
    expect(chatItem).toMatchObject({
      id: 'conv_team_live',
      backingKind: 'chat',
      authorLabel: 'Ignat',
      working: true,
    });
    const agentItem = chatGroup?.items.find((i) => i.id === 'local_tab_99');
    expect(agentItem).toBeDefined();
    expect(agentItem?.backingKind).toBe('agent');
    expect(agentItem?.title).toBe('webbee-desktop-live');
    expect(
      matchesWorkspaceSelection(agentItem!, {
        kind: 'agent',
        id: 'marathon-imp_u_1-s98a5fd',
        projectId: 'proj_team',
      })
    ).toBe(true);
  });

  it('places project-shared agents (shared: true, access.kind: shared_in, shared_via: project) inside the shared project unified Chats group with backingKind=agent even when inherited limits carry resource_type=project', () => {
    const model = buildWorkspaceSidebarModel({
      projects: [
        makeProject({
          id: 'proj_shared_ignat',
          name: 'Imperal Shared',
          role: 'editor',
          shared: true,
          direction: 'incoming',
          owner_id: 'imp_u_valentin',
          owner_label: 'Valentin',
          member_count: 2,
        }),
      ],
      conversations: [
        makeConv({
          id: 'conv_shared_1',
          title: 'Team Sync',
          project_id: 'proj_shared_ignat',
        }),
      ],
      localAgents: [],
      liveAgents: [
        {
          id: 'marathon-imp_u_valentin-s77',
          session_id: 'marathon-imp_u_valentin-s77',
          label: 'Valentin Desktop Agent',
          state: 'work',
          category: 'desktop',
          surface: 'desktop',
          project_id: 'proj_shared_ignat',
          owner_id: 'imp_u_valentin',
          owner_label: 'Valentin',
          shared: true,
          shared_via: 'project',
          limits: { resource_type: 'project' },
          access: {
            kind: 'shared_in',
            via: 'project',
            right: 'operate',
            role: 'editor',
            owner_id: 'imp_u_valentin',
            owner_label: 'Valentin',
            limits: { resource_type: 'project' },
          },
        } as unknown as RichLiveAgent,
        // Real non-agent project share record must still be filtered out
        {
          id: 'proj_shared_ignat',
          name: 'Imperal Shared',
          state: 'idle',
          category: 'shared',
          resource_type: 'project',
          shared: true,
          access: { kind: 'shared_in', right: 'operate', owner_id: 'imp_u_valentin' },
        } as unknown as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      currentUserId: 'imp_u_ignat',
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    expect(model.agents).toEqual([]);
    const sharedProj = model.projects.find((p) => p.id === 'proj_shared_ignat');
    expect(sharedProj).toBeDefined();
    expect(sharedProj?.groups.map((g) => g.kind)).toEqual(['chat']);
    const chatGroup = sharedProj?.groups.find((g) => g.kind === 'chat');
    // 1 project-shared agent + 1 chat; non-agent resource_type=project record stays filtered out
    expect(chatGroup?.items).toHaveLength(2);
    const sharedAgentItem = chatGroup?.items.find((i) => i.id === 'marathon-imp_u_valentin-s77');
    expect(sharedAgentItem).toMatchObject({
      id: 'marathon-imp_u_valentin-s77',
      backingKind: 'agent',
      title: 'Valentin Desktop Agent',
      working: true,
      isShared: true,
    });
    expect(chatGroup?.items.some((i) => i.id === 'proj_shared_ignat')).toBe(false);
  });

  it('categorizes folder agents, cloud chats, and regular chats cleanly with canonical divider ordering', () => {
    expect(WORKSPACE_CHAT_CATEGORY_ORDER).toEqual(['folder_agent', 'cloud_chat', 'chat']);

    const model = buildWorkspaceSidebarModel({
      projects: [],
      conversations: [
        makeConv({ id: 'c_panel', title: 'Web Panel Strategy', surface: 'web-panel', updated_at: '2026-12-23T12:00:00Z' }),
        makeConv({ id: 'c_desktop', title: 'Regular Desktop Chat', surface: 'desktop', updated_at: '2026-12-23T11:00:00Z' }),
        makeConv({ id: 'c_tg', title: 'Telegram Quick Ask', surface: 'telegram', updated_at: '2026-12-23T10:00:00Z' }),
      ],
      localAgents: [
        makeLocalAgent({
          id: 'ag_folder_1',
          title: 'Local Repo Agent',
          project: { path: '/Users/dev/app', name: 'app', type: 'local' } as never,
        }),
      ],
      liveAgents: [
        {
          id: 'ag_cloud_1',
          session_id: 'ag_cloud_1',
          label: 'Cloud Worker',
          state: 'idle',
          locality: 'cloud',
          busy: false,
        } as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    const byId = new Map(model.chats.map((item) => [item.id, item]));
    expect(classifyWorkspaceChatCategory(byId.get('ag_folder_1')!)).toBe('folder_agent');
    expect(classifyWorkspaceChatCategory(byId.get('ag_cloud_1')!)).toBe('cloud_chat');
    expect(classifyWorkspaceChatCategory(byId.get('c_panel')!)).toBe('cloud_chat');
    expect(classifyWorkspaceChatCategory(byId.get('c_desktop')!)).toBe('chat');
    expect(classifyWorkspaceChatCategory(byId.get('c_tg')!)).toBe('chat');

    const grouped = groupChatsByCategory(model.chats);
    expect(grouped.map((g) => g.category)).toEqual(['folder_agent', 'cloud_chat', 'chat']);
    expect(grouped[0].items.map((i) => i.id)).toEqual(['ag_folder_1']);
    expect(grouped[1].items.map((i) => i.id).sort()).toEqual(['ag_cloud_1', 'c_panel']);
    expect(grouped[2].items.map((i) => i.id)).toEqual(['c_desktop', 'c_tg']);
    expect(shouldShowChatCategoryHeaders(grouped)).toBe(true);

    // Pure regular chat list does not clutter with a redundant single "Chats" subheader
    const onlyRegular = groupChatsByCategory([byId.get('c_desktop')!, byId.get('c_tg')!]);
    expect(shouldShowChatCategoryHeaders(onlyRegular)).toBe(false);

    // Single specialized group (e.g. only folder agents) still displays its category divider
    const onlyFolder = groupChatsByCategory([byId.get('ag_folder_1')!]);
    expect(shouldShowChatCategoryHeaders(onlyFolder)).toBe(true);
  });

  it('supports Shift-range and Cmd/Ctrl-toggle multi-selection and prunes stale keys cleanly', () => {
    const visible = ['chat:c1', 'chat:c2', 'chat:c3', 'chat:c4', 'chat:c5'];

    // Plain click sets anchor and delegates to normal single-item navigation
    const plain = applySidebarMultiSelect({
      currentSelected: ['chat:c1', 'chat:c2'],
      anchorKey: 'chat:c1',
      activeKey: 'chat:c1',
      clickedKey: 'chat:c2',
      visibleOrder: visible,
      shiftKey: false,
      toggleKey: false,
    });
    expect(plain).toEqual({ selectedKeys: [], anchorKey: 'chat:c2', handled: false });

    // Shift+Click from active item selects contiguous visible range
    const shiftDown = applySidebarMultiSelect({
      currentSelected: [],
      anchorKey: null,
      activeKey: 'chat:c2',
      clickedKey: 'chat:c4',
      visibleOrder: visible,
      shiftKey: true,
      toggleKey: false,
    });
    expect(shiftDown).toEqual({
      selectedKeys: ['chat:c2', 'chat:c3', 'chat:c4'],
      anchorKey: 'chat:c2',
      handled: true,
    });

    // Shift+Click upward from anchor selects reverse range in visible order
    const shiftUp = applySidebarMultiSelect({
      currentSelected: shiftDown.selectedKeys,
      anchorKey: shiftDown.anchorKey,
      activeKey: 'chat:c2',
      clickedKey: 'chat:c1',
      visibleOrder: visible,
      shiftKey: true,
      toggleKey: false,
    });
    expect(shiftUp).toEqual({
      selectedKeys: ['chat:c1', 'chat:c2'],
      anchorKey: 'chat:c2',
      handled: true,
    });

    // Cmd/Ctrl+Click adds and removes individual items while preserving visible order
    const toggleAdd = applySidebarMultiSelect({
      currentSelected: shiftUp.selectedKeys,
      anchorKey: shiftUp.anchorKey,
      activeKey: 'chat:c2',
      clickedKey: 'chat:c5',
      visibleOrder: visible,
      shiftKey: false,
      toggleKey: true,
    });
    expect(toggleAdd).toEqual({
      selectedKeys: ['chat:c1', 'chat:c2', 'chat:c5'],
      anchorKey: 'chat:c5',
      handled: true,
    });

    const toggleRemove = applySidebarMultiSelect({
      currentSelected: toggleAdd.selectedKeys,
      anchorKey: toggleAdd.anchorKey,
      activeKey: 'chat:c2',
      clickedKey: 'chat:c2',
      visibleOrder: visible,
      shiftKey: false,
      toggleKey: true,
    });
    expect(toggleRemove).toEqual({
      selectedKeys: ['chat:c1', 'chat:c5'],
      anchorKey: 'chat:c2',
      handled: true,
    });

    // Pruning drops deleted or filtered-out keys and keeps valid ones intact
    expect(pruneSidebarMultiSelect(['chat:c1', 'chat:deleted', 'chat:c5'], visible)).toEqual([
      'chat:c1',
      'chat:c5',
    ]);
    expect(pruneSidebarMultiSelect(['chat:c1', 'chat:c5'], new Set(visible))).toEqual([
      'chat:c1',
      'chat:c5',
    ]);
    expect(pruneSidebarMultiSelect([], visible)).toEqual([]);
  });

  it('groups unified chats & agents into collapsible surface subgroups (Desktop, Panel, Mobile, Telegram, Terminal, Shared) and preserves shared partial project owner metadata (#99)', () => {
    expect(WORKSPACE_SURFACE_SUBGROUP_ORDER).toEqual([
      'desktop',
      'panel',
      'mobile',
      'telegram',
      'terminal',
      'shared',
    ]);

    const model = buildWorkspaceSidebarModel({
      currentUserId: 'imp_u_me',
      projects: [],
      conversations: [
        makeConv({ id: 'c_desk', title: 'Desktop Chat', surface: 'desktop' }),
        makeConv({ id: 'c_web', title: 'Panel Chat', surface: 'web-panel' }),
        makeConv({ id: 'c_ios', title: 'iPhone Chat', surface: 'ios-phone' }),
        makeConv({ id: 'c_tg', title: 'Telegram Chat', surface: 'telegram' }),
        makeConv({
          id: 'c_shared',
          title: 'Shared Team Chat',
          surface: 'web-panel',
          project_id: 'proj_foreign_1',
          project_name: 'Valentin Ops',
          owner_id: 'imp_u_owner',
          owner_label: 'valentin@imperal.io',
          share_id: 'sh_conv_1',
          access: {
            kind: 'shared_in',
            owner_id: 'imp_u_owner',
            owner_label: 'valentin@imperal.io',
            role: 'editor',
            right: 'write',
            share_id: 'sh_conv_1',
            capabilities: ['read', 'write'],
          },
        } as unknown as ConversationInfo),
      ],
      localAgents: [
        makeLocalAgent({
          id: 'ag_local_desk',
          title: 'Local Folder Agent',
          project: { path: '/tmp/app', name: 'app', type: 'local' } as never,
        }),
      ],
      liveAgents: [
        {
          id: 'cli-u1-term99',
          session_id: 'cli-u1-term99',
          label: 'Terminal Runner',
          surface: 'terminal',
          category: 'terminal',
          state: 'idle',
          busy: false,
        } as RichLiveAgent,
        {
          id: 'ag_shared_direct',
          session_id: 'ag_shared_direct',
          label: 'Shared Agent',
          surface: 'desktop',
          category: 'shared',
          owner_id: 'imp_u_owner',
          owner_label: 'valentin@imperal.io',
          state: 'idle',
          busy: false,
        } as RichLiveAgent,
      ],
      automations: [],
      orchestraRooms: [],
      prefs: createDefaultWorkspaceSidebarPrefs(),
    });

    const grouped = groupChatsBySurfaceSubgroup(model.chats);
    expect(grouped.map((g) => g.surface)).toEqual([
      'desktop',
      'panel',
      'mobile',
      'telegram',
      'terminal',
      'shared',
    ]);
    expect(grouped.find((g) => g.surface === 'desktop')?.items.map((i) => i.id).sort()).toEqual([
      'ag_local_desk',
      'c_desk',
    ]);
    expect(grouped.find((g) => g.surface === 'panel')?.items.map((i) => i.id)).toEqual(['c_web']);
    expect(grouped.find((g) => g.surface === 'mobile')?.items.map((i) => i.id)).toEqual(['c_ios']);
    expect(grouped.find((g) => g.surface === 'telegram')?.items.map((i) => i.id)).toEqual(['c_tg']);
    expect(grouped.find((g) => g.surface === 'terminal')?.items.map((i) => i.id)).toEqual(['cli-u1-term99']);
    expect(grouped.find((g) => g.surface === 'shared')?.items.map((i) => i.id)).toEqual(['ag_shared_direct']);
    expect(shouldShowSurfaceSubgroups(grouped)).toBe(true);

    // Pure desktop list hides redundant subgroup header; non-desktop single group shows it
    const onlyDesktop = groupChatsBySurfaceSubgroup(
      grouped.find((g) => g.surface === 'desktop')!.items
    );
    expect(shouldShowSurfaceSubgroups(onlyDesktop)).toBe(false);
    const onlyTelegram = groupChatsBySurfaceSubgroup(
      grouped.find((g) => g.surface === 'telegram')!.items
    );
    expect(shouldShowSurfaceSubgroups(onlyTelegram)).toBe(true);

    // Collapsible subgroup preference toggles cleanly per scope
    const basePrefs = createDefaultWorkspaceSidebarPrefs();
    const closedTelegram = toggleSurfaceSubgroupClosed(basePrefs, 'global', 'telegram');
    const tgKey = makeSurfaceSubgroupKey('global', 'telegram');
    expect(closedTelegram.closedSurfaceSubgroups[tgKey]).toBe(true);
    const reopenedTelegram = toggleSurfaceSubgroupClosed(closedTelegram, 'global', 'telegram');
    expect(reopenedTelegram.closedSurfaceSubgroups[tgKey]).toBeUndefined();

    // Shared partial project carries owner metadata so shared users see owner & resolve owner_id cleanly
    const partialProj = model.projects.find((p) => p.id === 'proj_foreign_1');
    expect(partialProj).toBeDefined();
    expect(partialProj?.isSharedIn).toBe(true);
    expect(partialProj?.ownerId).toBe('imp_u_owner');
    expect(partialProj?.ownerLabel).toBe('valentin@imperal.io');
    expect(partialProj?.shareId).toBe('sh_conv_1');
    expect(classifyWorkspaceSurfaceSubgroup(partialProj!.groups[0].items[0])).toBe('shared');
  });
});
