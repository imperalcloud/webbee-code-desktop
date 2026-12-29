import { describe, expect, it } from 'vitest';
import {
  buildLocalMachineContext,
  buildTrayAgentsPayload,
  classifyAgentLocation,
  deduplicateConnectedSessions,
  formatAgentAccessSummary,
  isPersonalWebbeeChat,
  isSessionLocalToThisMachine,
  isSharedLiveAgent,
  normalizeHostName,
  resolveAgentCategory,
  resolveCanonicalAgentName,
  resolveCanonicalConversationTitle,
  type LocalMachineContext,
  type RichLiveAgent,
} from '../liveAgents';

const THIS_MAC_CTX: LocalMachineContext = buildLocalMachineContext(
  {
    deviceId: 'wdv2-mac-this',
    cliDeviceId: 'cli-pop-mac-this',
    machineId: 'a1b2c3d4e5f64789abcd0123456789ef',
    hostname: 'Val-MacBook-Pro.local',
    deviceName: 'Val-MacBook-Pro',
  },
  ['local-tab-1']
);

describe('liveAgents — canonical categories & local-vs-cloud SSoT', () => {
  it('normalizes hostnames cleanly (lowercase, strips .local and trailing dots)', () => {
    expect(normalizeHostName('Val-MacBook-Pro.local.')).toBe('val-macbook-pro');
    expect(normalizeHostName('  My-Host.LOCAL  ')).toBe('my-host');
    expect(normalizeHostName('   ')).toBeNull();
    expect(normalizeHostName(null)).toBeNull();
  });

  it('resolves all 5 canonical categories deterministically', () => {
    expect(resolveAgentCategory({ id: 'mcp-123' })).toBe('mcp');
    expect(resolveAgentCategory({ id: 's1', device: { client: 'claude-desktop' } })).toBe('mcp');
    expect(resolveAgentCategory({ id: 's2', surface: 'terminal' })).toBe('terminal');
    expect(resolveAgentCategory({ id: 's3', device: { client: 'webbee-cli' } })).toBe('terminal');
    expect(resolveAgentCategory({ id: 's4', surface: 'desktop' })).toBe('desktop');
    expect(resolveAgentCategory({ id: 's5', access: { kind: 'shared' } })).toBe('shared');
    expect(resolveAgentCategory({ id: 's6', surface: 'telegram' })).toBe('cloud');
    // explicit category wins over heuristics
    expect(resolveAgentCategory({ id: 'mcp-override', category: 'shared' })).toBe('shared');
  });

  it('classifies sessions on THIS computer as local by session_id, desktop device_id, cli pop device_id, or hostname', () => {
    const byTabId: RichLiveAgent = { id: 'local-tab-1', state: 'work', surface: 'desktop' };
    const byDesktopId: RichLiveAgent = {
      id: 'desk-99',
      state: 'work',
      category: 'desktop',
      device: { id: 'wdv2-mac-this', name: 'OtherLabel' },
    };
    const byCliPopId: RichLiveAgent = {
      id: 'mcp-claude-1',
      state: 'work',
      category: 'mcp',
      device: { id: 'cli-pop-mac-this', host: 'different-alias' },
    };
    const byHostname: RichLiveAgent = {
      id: 'term-1',
      state: 'idle',
      category: 'terminal',
      device: { host: 'val-macbook-pro.local' },
    };

    expect(isSessionLocalToThisMachine(byTabId, THIS_MAC_CTX)).toBe(true);
    expect(isSessionLocalToThisMachine(byDesktopId, THIS_MAC_CTX)).toBe(true);
    expect(isSessionLocalToThisMachine(byCliPopId, THIS_MAC_CTX)).toBe(true);
    expect(isSessionLocalToThisMachine(byHostname, THIS_MAC_CTX)).toBe(true);

    const loc = classifyAgentLocation(byCliPopId, THIS_MAC_CTX);
    expect(loc.isLocal).toBe(true);
    expect(loc.isOtherMachine).toBe(false);
    expect(loc.category).toBe('mcp');
  });

  it('never marks another computer or true cloud/shared session as local, classifies 3 groups cleanly, and keeps same-machine CLI/MCP with another device_id local', () => {
    const foreignDesktop: RichLiveAgent = {
      id: 'desk-win',
      state: 'work',
      category: 'desktop',
      device: { id: 'wdv2-win-other', name: 'Windows-Workstation', host: 'win-box' },
    };
    const sameMachineDifferentCliDevice: RichLiveAgent = {
      id: 'mcp-same-mac-alt-profile',
      state: 'wait',
      category: 'mcp',
      // CLI/MCP session on THIS machine with matching host/machine_id must stay local even if device_id differs
      device: { id: 'cli-pop-alt-profile', host: 'Val-MacBook-Pro.local', name: 'Val-MacBook-Pro' },
    };
    const foreignDesktopSameHostname: RichLiveAgent = {
      id: 'desk-other-mac',
      state: 'wait',
      category: 'desktop',
      // A different wdv2-* Desktop installation ID is guaranteed to be another Desktop machine
      device: { id: 'wdv2-other-mac', host: 'Val-MacBook-Pro.local', name: 'Office-Mac' },
    };
    const cloudSession: RichLiveAgent = {
      id: 'cloud-1',
      state: 'work',
      category: 'cloud',
      surface: 'web',
    };
    const sharedSession: RichLiveAgent = {
      id: 'shared-1',
      state: 'idle',
      category: 'shared',
      owner_label: 'Alice',
      access: { kind: 'shared_in', right: 'view', role: 'viewer', owner_label: 'Alice' },
    };

    const foreignDesktopLoc = classifyAgentLocation(foreignDesktop, THIS_MAC_CTX);
    expect(foreignDesktopLoc.isLocal).toBe(false);
    expect(foreignDesktopLoc.isShared).toBe(false);
    expect(foreignDesktopLoc.group).toBe('cloud');
    expect(foreignDesktopLoc.isOtherMachine).toBe(true);
    expect(foreignDesktopLoc.machineLabel).toBe('Windows-Workstation');

    const sameMachineCliLoc = classifyAgentLocation(sameMachineDifferentCliDevice, THIS_MAC_CTX);
    expect(sameMachineCliLoc.isLocal).toBe(true);
    expect(sameMachineCliLoc.isShared).toBe(false);
    expect(sameMachineCliLoc.group).toBe('local');

    const foreignDeskSameHostLoc = classifyAgentLocation(foreignDesktopSameHostname, THIS_MAC_CTX);
    expect(foreignDeskSameHostLoc.isLocal).toBe(false);
    expect(foreignDeskSameHostLoc.group).toBe('cloud');
    expect(foreignDeskSameHostLoc.isOtherMachine).toBe(true);
    expect(foreignDeskSameHostLoc.machineLabel).toBe('Office-Mac');

    const cloudLoc = classifyAgentLocation(cloudSession, THIS_MAC_CTX);
    expect(cloudLoc.isLocal).toBe(false);
    expect(cloudLoc.isShared).toBe(false);
    expect(cloudLoc.group).toBe('cloud');
    expect(cloudLoc.isOtherMachine).toBe(false);
    expect(cloudLoc.machineLabel).toBeNull();

    const sharedLoc = classifyAgentLocation(sharedSession, THIS_MAC_CTX);
    expect(sharedLoc.isLocal).toBe(false);
    expect(sharedLoc.isShared).toBe(true);
    expect(sharedLoc.group).toBe('shared');
    expect(sharedLoc.isOtherMachine).toBe(false);
    expect(sharedLoc.category).toBe('shared');
  });

  it('deduplicates connectedSessions against live agents and localSessionIds', () => {
    const agents = [{ id: 'sess-a' }, { id: 'sess-b' }];
    const connected = [
      { id: 'sess-a', title: 'dup from live' },
      { id: 'local-tab-1', title: 'dup from local' },
      { id: 'cli-only-1', title: 'unique 1' },
      { id: 'cli-only-1', title: 'duplicate connected' },
    ];
    const unique = deduplicateConnectedSessions(agents, connected, THIS_MAC_CTX.localSessionIds);
    expect(unique.map((s) => s.id)).toEqual(['cli-only-1']);
  });

  it('builds a deduplicated, deterministically sorted tray payload with local first and zero local+cloud duplicates', () => {
    const agents: RichLiveAgent[] = [
      {
        id: 'cloud-work',
        name: 'Cloud Worker',
        state: 'work',
        category: 'cloud',
        task: 'Indexing',
      },
      {
        id: 'mcp-local',
        name: 'Claude Local',
        state: 'idle',
        needs_user: true,
        category: 'mcp',
        device: { id: 'cli-pop-mac-this', name: 'Val-MacBook-Pro' },
        projectInfo: { name: 'webbee-code-desktop' },
        step: 'Waiting for approval',
      },
      // duplicate id should be collapsed
      {
        id: 'mcp-local',
        name: 'Claude Local Duplicate',
        state: 'work',
        category: 'cloud',
      },
      {
        id: 'win-cli',
        name: 'Windows CLI',
        state: 'work',
        category: 'terminal',
        device: { id: 'cli-pop-win', name: 'Win11-Dev' },
        tandem: { room_name: 'Imperal Ecosystem' },
      },
    ];

    const payload = buildTrayAgentsPayload(agents, THIS_MAC_CTX);
    expect(payload).toHaveLength(3);
    // Local comes first, needs_user promotes state to 'wait', machine_label is null for local
    expect(payload[0]).toMatchObject({
      id: 'mcp-local',
      is_local: true,
      state: 'wait',
      category: 'mcp',
      machine_label: null,
      project: 'webbee-code-desktop',
      task: 'Waiting for approval',
    });
    // Non-local agents follow, with machine_label only for other machines
    const winRow = payload.find((r) => r.id === 'win-cli');
    expect(winRow).toMatchObject({
      is_local: false,
      category: 'terminal',
      machine_label: 'Win11-Dev',
      room_name: 'Imperal Ecosystem',
    });
    const cloudRow = payload.find((r) => r.id === 'cloud-work');
    expect(cloudRow).toMatchObject({
      is_local: false,
      category: 'cloud',
      machine_label: null,
    });
  });

  it('formats compact access & limits summary for MCP and Shared agents', () => {
    const agent: RichLiveAgent = {
      id: 'mcp-1',
      state: 'work',
      category: 'mcp',
      access: {
        right: 'edit',
        scopes: ['repo:read', 'repo:write', 'deploy:read'],
        restrictions: ['no-prod-deploy'],
        limits: { rpm: 60, max_cost: '$5' },
      },
    };
    const summary = formatAgentAccessSummary(agent);
    expect(summary).toContain('edit');
    expect(summary).toContain('repo:read, repo:write +1');
    expect(summary).toContain('no-prod-deploy');
    expect(summary).toContain('rpm: 60');
  });

  it('honors canonical machine_id and server-computed locality/is_local_device/activity_state from gateway', () => {
    const byMachineId: RichLiveAgent = {
      id: 'mcp-mid-1',
      state: 'idle',
      category: 'mcp',
      activity_state: 'working',
      current_activity: 'Running cargo test',
      device: { machine_id: 'A1B2C3D4E5F64789ABCD0123456789EF' },
    };
    expect(isSessionLocalToThisMachine(byMachineId, THIS_MAC_CTX)).toBe(true);

    const serverLocal: RichLiveAgent = {
      id: 'term-srv-local',
      state: 'work',
      category: 'terminal',
      locality: 'local',
      is_local_device: true,
    };
    expect(classifyAgentLocation(serverLocal, THIS_MAC_CTX)).toMatchObject({
      isLocal: true,
      isOtherMachine: false,
      category: 'terminal',
    });

    const serverRemote: RichLiveAgent = {
      id: 'term-srv-remote',
      state: 'work',
      category: 'terminal',
      locality: 'remote',
      is_local_device: false,
      location_label: 'Linux-Workstation',
      device: { id: 'cli-pop-linux' },
    };
    expect(classifyAgentLocation(serverRemote, THIS_MAC_CTX)).toMatchObject({
      isLocal: false,
      isOtherMachine: true,
      machineLabel: 'Linux-Workstation',
    });

    const serverCloud: RichLiveAgent = {
      id: 'cloud-srv-1',
      state: 'idle',
      category: 'cloud',
      locality: 'cloud',
      is_local_device: false,
      activity_state: 'waiting_user',
      current_activity: 'Needs confirmation',
    };
    expect(classifyAgentLocation(serverCloud, THIS_MAC_CTX)).toMatchObject({
      isLocal: false,
      isOtherMachine: false,
      machineLabel: null,
    });

    const tray = buildTrayAgentsPayload([byMachineId, serverCloud], THIS_MAC_CTX);
    expect(tray[0]).toMatchObject({
      id: 'mcp-mid-1',
      is_local: true,
      state: 'work',
      task: 'Running cargo test',
    });
    expect(tray[1]).toMatchObject({
      id: 'cloud-srv-1',
      is_local: false,
      state: 'wait',
      task: 'Needs confirmation',
    });
  });

  it('enforces §9.1 folder-bound agent invariant: plain conv_* chat without a local folder is NEVER a Cloud/Desktop Agent', () => {
    const plainDesktopChat: RichLiveAgent = {
      id: 'conv_plain_desktop_1',
      name: 'Webbee',
      state: 'work',
      category: 'desktop',
      surface: 'desktop',
      access: { kind: 'own', owner_id: 'imp_u_1', right: 'owner' },
    };
    expect(isPersonalWebbeeChat(plainDesktopChat)).toBe(true);

    const folderBoundDesktopAgent: RichLiveAgent = {
      id: 'conv_folder_agent_1',
      label: 'Desktop Code Agent',
      state: 'work',
      category: 'desktop',
      surface: 'desktop',
      device: { cwd: '/Users/val/projects/webbee-code-desktop' },
    };
    expect(isPersonalWebbeeChat(folderBoundDesktopAgent)).toBe(false);

    const sharedAgent: RichLiveAgent = {
      id: 'conv_shared_agent_1',
      label: 'Shared Reviewer',
      state: 'work',
      category: 'shared',
      access: { kind: 'shared_in', owner_id: 'imp_u_other', right: 'work' },
    };
    expect(isPersonalWebbeeChat(sharedAgent)).toBe(false);
  });

  it('enforces §6.1 OSIIF canonical agent display name priority (live label > name/title > conversation > share > id)', () => {
    expect(
      resolveCanonicalAgentName(
        {
          id: 'marathon-imp_u_1-s98a5fd',
          label: 'webbee-master',
          name: 'agent:marathon-imp_u_1-s98a5fd',
          title: 'Old Title',
        },
        {
          conversationTitle: 'Conversation Title',
          shareResourceLabel: 'Stale Share Label',
        }
      )
    ).toBe('webbee-master');

    expect(
      resolveCanonicalAgentName(
        {
          id: 'marathon-imp_u_1-s98a5fd',
          label: 'agent:marathon-imp_u_1-s98a5fd',
          name: 'marathon-imp_u_1-s98a5fd',
        },
        {
          conversationTitle: 'Desktop Release Lead',
          shareResourceLabel: 'Stale Share Label',
        }
      )
    ).toBe('Desktop Release Lead');

    const tray = buildTrayAgentsPayload(
      [
        {
          id: 'marathon-imp_u_1-s98a5fd',
          label: 'webbee-master',
          name: 'agent:marathon-imp_u_1-s98a5fd',
          state: 'work',
          category: 'terminal',
        },
      ],
      THIS_MAC_CTX
    );
    expect(tray[0].label).toBe('webbee-master');
  });

  it('classifies project-shared live agents (shared: true, shared_via: project, access.kind: shared_in) as shared and never as personal chats', () => {
    const projectSharedAgent: RichLiveAgent = {
      id: 'marathon-imp_u_owner-s1',
      name: 'Owner Desktop Agent',
      state: 'work',
      category: 'desktop',
      surface: 'desktop',
      project_id: 'proj_shared_1',
      owner_id: 'imp_u_owner',
      owner_label: 'Valentin',
      shared: true,
      shared_via: 'project',
      access: {
        kind: 'shared_in',
        via: 'project',
        right: 'operate',
        role: 'editor',
        owner_id: 'imp_u_owner',
        owner_label: 'Valentin',
        share_id: 'sh_proj_1',
        capabilities: ['read', 'write', 'poke'],
      },
    };
    expect(isSharedLiveAgent(projectSharedAgent)).toBe(true);
    expect(isPersonalWebbeeChat(projectSharedAgent)).toBe(false);
    expect(classifyAgentLocation(projectSharedAgent, THIS_MAC_CTX)).toMatchObject({
      isShared: true,
      isLocal: false,
    });

    const flagOnlyShared: RichLiveAgent = {
      id: 'coding-imp_u_owner-s2',
      name: 'Flagged Shared Agent',
      state: 'idle',
      category: 'cloud',
      surface: 'web',
      project_id: 'proj_shared_1',
      shared: true,
      shared_via: 'project',
    };
    expect(isSharedLiveAgent(flagOnlyShared)).toBe(true);
    expect(isPersonalWebbeeChat(flagOnlyShared)).toBe(false);
  });

  it('resolves canonical conversation title consistently across sidebar, header/breadcrumbs, remote agent and shared-user views', () => {
    // 1. Pending local rename always wins for instant local-first consistency
    expect(
      resolveCanonicalConversationTitle(
        { id: 'conv_abc', title: 'Old Server Title' },
        {
          pendingTitle: 'Fresh Local Title',
          observedAgentName: 'Remote Agent Label',
          shareResourceLabel: 'Shared Label',
        }
      )
    ).toBe('Fresh Local Title');

    // 2. Observed remote agent canonical name overrides raw technical conversation id/title
    expect(
      resolveCanonicalConversationTitle(
        { id: 'cli-u1-deadbeef', title: 'agent:cli-u1-deadbeef' },
        { observedAgentName: 'Gateway Release Runner' }
      )
    ).toBe('Gateway Release Runner');

    // 3. Incoming shared chat with generic/default title falls back to share resource_label
    expect(
      resolveCanonicalConversationTitle(
        { id: 'conv_shared_1', title: 'New chat' },
        { shareResourceLabel: 'Production Incident Thread', fallbackTitle: 'New chat' }
      )
    ).toBe('Production Incident Thread');

    // 4. Meaningful conversation title takes precedence over stale share resource_label
    expect(
      resolveCanonicalConversationTitle(
        { id: 'conv_shared_2', title: 'Renamed Production Thread' },
        { shareResourceLabel: 'Old Share Label', fallbackTitle: 'New chat' }
      )
    ).toBe('Renamed Production Thread');

    // 5. Technical weak title falls back to share label or clean fallback
    expect(
      resolveCanonicalConversationTitle(
        { id: 'conv_xyz12345', title: 'conversation:conv_xyz12345' },
        { fallbackTitle: 'New chat' }
      )
    ).toBe('New chat');
  });
});
