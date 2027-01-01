import { beforeEach, describe, expect, it, vi } from 'vitest';

const setSyncCursorMock = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
const getSyncCursorMock = vi.fn<(...args: unknown[]) => Promise<{ last_seq: number; last_event_id?: string | null } | null>>().mockResolvedValue(null);

vi.mock('../localDb', () => ({
  localDb: {
    setSyncCursor: (...args: unknown[]) => setSyncCursorMock(...args),
    getSyncCursor: (...args: unknown[]) => getSyncCursorMock(...args),
    kvGet: vi.fn().mockResolvedValue(null),
    kvSet: vi.fn().mockResolvedValue(undefined),
    kvDelete: vi.fn().mockResolvedValue(true),
    kvListPrefix: vi.fn().mockResolvedValue([]),
  },
}));

const fetchOrchestraRoomsMock = vi.fn();
const actOrchestraRoomWithRetryMock = vi.fn();

vi.mock('../orchestraRooms', () => ({
  fetchOrchestraRooms: (...args: unknown[]) => fetchOrchestraRoomsMock(...args),
  actOrchestraRoomWithRetry: (...args: unknown[]) => actOrchestraRoomWithRetryMock(...args),
  sanitizeOrchestraRoomId: (raw: string) =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64),
}));

import {
  applyComposerModeChange,
  applyComposerModelChange,
  hydrateComposerPrefsFromLocalDb,
  resetComposerPrefsCache,
  resolveComposerSessionSettings,
  syncComposerTandemWithRooms,
} from '../composerSync';
import {
  clearLocalMutations,
  listLocalMutations,
  setLocalMutationOwner,
} from '../localFirstSync';
import type { ResourceAccessLike } from '../accessContract';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('composerSync (localDb + cloud + shared permissions + rooms)', () => {
  beforeEach(() => {
    const store = new MemoryStorage();
    vi.stubGlobal('window', { localStorage: store });
    setSyncCursorMock.mockClear();
    getSyncCursorMock.mockReset().mockResolvedValue(null);
    fetchOrchestraRoomsMock.mockReset();
    actOrchestraRoomWithRetryMock.mockReset();
    clearLocalMutations();
    setLocalMutationOwner('user_alice');
    resetComposerPrefsCache();
  });

  it('persists mode and model locally (0ms + localDb mirror) and queues cloud local-first mutations', () => {
    const modeRes = applyComposerModeChange({
      scopeKey: 'agent:sess_123',
      mode: 'no_asking',
      cloudSessionId: 'sess_123',
    });
    expect(modeRes).toEqual({ agentMode: 'autopilot', noAsking: true, queuedCloudSync: true });

    const modelRes = applyComposerModelChange({
      scopeKey: 'agent:sess_123',
      model: 'ultra',
      cloudSessionId: 'sess_123',
    });
    expect(modelRes).toEqual({ modelTier: 'ultrasmart', queuedCloudSync: true });

    expect(setSyncCursorMock).toHaveBeenCalledWith(
      'composer_prefs:agent:sess_123',
      expect.any(Number),
      expect.stringContaining('"mode":"no_asking"')
    );
    expect(setSyncCursorMock).toHaveBeenCalledWith(
      'composer_prefs:agent:sess_123',
      expect.any(Number),
      expect.stringContaining('"model":"ultra"')
    );

    const queue = listLocalMutations();
    expect(queue.map((m) => m.payload.kind)).toEqual(['agent_mode', 'agent_tier']);

    // Pending mutation overrides stale cloud state and preserves Desktop no_asking submode over autopilot
    const resolved = resolveComposerSessionSettings({
      scopeKey: 'agent:sess_123',
      cloud: {
        sessionIds: ['sess_123'],
        mode: 'default',
        modelTier: 'webbeesmart',
      },
      defaults: { agentMode: 'default', modelTier: 'supersmart' },
    });
    expect(resolved.mode).toBe('no_asking');
    expect(resolved.agentMode).toBe('autopilot');
    expect(resolved.noAsking).toBe(true);
    expect(resolved.model).toBe('ultra');
    expect(resolved.modelTier).toBe('ultrasmart');
  });

  it('hydrates newer preferences from local SQLite cursor across desktop restarts', async () => {
    getSyncCursorMock.mockResolvedValueOnce({
      last_seq: 9999999999999,
      last_event_id: JSON.stringify({
        mode: 'plan',
        model: 'smart',
        updatedAt: 9999999999999,
      }),
    });

    const hydrated = await hydrateComposerPrefsFromLocalDb('chat:conv_77');
    expect(hydrated?.mode).toBe('plan');
    expect(hydrated?.model).toBe('smart');

    const resolved = resolveComposerSessionSettings({
      scopeKey: 'chat:conv_77',
      defaults: { agentMode: 'default', modelTier: 'supersmart' },
    });
    expect(resolved.mode).toBe('plan');
    expect(resolved.model).toBe('smart');
  });

  it('reflects cross-device cloud state (mode, working_model, room) when no local pending edit exists', () => {
    const resolved = resolveComposerSessionSettings({
      scopeKey: 'agent:remote_mac_2',
      cloud: {
        sessionIds: ['remote_mac_2'],
        mode: 'plan',
        workingModel: 'ultrasmart',
        roomId: 'room-release',
        roomName: 'Release Squad',
        roomRole: 'leads',
      },
      rooms: [{ id: 'room-release', name: 'Release Squad', goal: 'Ship v0.2.42', members: [] }],
      defaults: { agentMode: 'default', modelTier: 'supersmart' },
    });

    expect(resolved.mode).toBe('plan');
    expect(resolved.model).toBe('ultra');
    expect(resolved.tandem).toMatchObject({
      roomId: 'room-release',
      agentName: 'Release Squad',
      agentRole: 'Room · leads',
      task: 'Ship v0.2.42',
    });
  });

  it('enforces canonical share access permissions for shared-in collaborators (view vs work)', async () => {
    const viewAccess: ResourceAccessLike = {
      kind: 'shared_in',
      right: 'view',
      capabilities: ['read'],
    };
    const workAccess: ResourceAccessLike = {
      kind: 'shared_in',
      right: 'work',
      capabilities: ['read', 'write', 'run', 'steer', 'poke', 'invite_agent'],
    };

    const viewResolved = resolveComposerSessionSettings({
      scopeKey: 'agent:shared_view_1',
      cloud: { sessionIds: ['shared_view_1'], access: viewAccess, isSharedFromOther: true },
      defaults: { agentMode: 'default', modelTier: 'supersmart' },
    });
    expect(viewResolved.permissions).toEqual({
      canChangeMode: false,
      canChangeModel: false,
      canEditRoom: false,
      isReadOnly: true,
    });

    // View-only collaborator cannot enqueue mode/model changes
    const blockedMode = applyComposerModeChange({
      scopeKey: 'agent:shared_view_1',
      mode: 'autopilot',
      cloudSessionId: 'shared_view_1',
      access: viewAccess,
      isSharedFromOther: true,
    });
    expect(blockedMode.queuedCloudSync).toBe(false);
    expect(listLocalMutations()).toHaveLength(0);

    // Work collaborator can steer mode/model, but gateway restricts room edits to owner
    const workResolved = resolveComposerSessionSettings({
      scopeKey: 'agent:shared_work_2',
      cloud: { sessionIds: ['shared_work_2'], access: workAccess, isSharedFromOther: true },
      defaults: { agentMode: 'default', modelTier: 'supersmart' },
    });
    expect(workResolved.permissions).toEqual({
      canChangeMode: true,
      canChangeModel: true,
      canEditRoom: false,
      isReadOnly: false,
    });

    const roomBlocked = await syncComposerTandemWithRooms({
      scopeKey: 'agent:shared_work_2',
      tandem: {
        agentId: 'live-agent-peer_99',
        agentName: 'Peer Agent',
        agentRole: 'Cloud · Workspace agent',
        task: 'Review PR',
        primaryInstruction: '',
        pairedInstruction: '',
      },
      primarySessionId: 'shared_work_2',
      access: workAccess,
      isSharedFromOther: true,
    });
    expect(roomBlocked.syncedToCloud).toBe(false);
    expect(actOrchestraRoomWithRetryMock).not.toHaveBeenCalled();
  });

  it('syncs tandem pairing and leave operations with Orchestra rooms API for own sessions', async () => {
    fetchOrchestraRoomsMock.mockResolvedValue({ version: 5, rooms: [] });
    actOrchestraRoomWithRetryMock
      .mockResolvedValueOnce({ version: 6 })
      .mockResolvedValueOnce({ version: 7 })
      .mockResolvedValueOnce({ version: 8 });

    const synced = await syncComposerTandemWithRooms({
      scopeKey: 'agent:sess_alpha001',
      tandem: {
        agentId: 'live-agent-sess_beta002',
        agentName: 'QA Reviewer',
        agentRole: 'Cloud · Workspace agent',
        task: 'Verify regression tests',
        primaryInstruction: 'Write code',
        pairedInstruction: 'Audit diffs',
      },
      primarySessionId: 'sess_alpha001',
    });

    expect(synced.syncedToCloud).toBe(true);
    expect(synced.roomId).toBe('tandem-alpha001-_beta002');
    expect(actOrchestraRoomWithRetryMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ op: 'open', room: synced.roomId, version: 5 })
    );
    expect(actOrchestraRoomWithRetryMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ op: 'join', room: synced.roomId, session: 'sess_alpha001', role: 'leads' })
    );
    expect(actOrchestraRoomWithRetryMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ op: 'join', room: synced.roomId, session: 'sess_beta002', role: 'checks' })
    );

    // Clearing tandem leaves the Orchestra room
    fetchOrchestraRoomsMock.mockResolvedValueOnce({ version: 8, rooms: [] });
    actOrchestraRoomWithRetryMock.mockResolvedValueOnce({ version: 9 });
    const cleared = await syncComposerTandemWithRooms({
      scopeKey: 'agent:sess_alpha001',
      tandem: null,
      primarySessionId: 'sess_alpha001',
      previousRoomId: synced.roomId,
    });
    expect(cleared.syncedToCloud).toBe(true);
    expect(actOrchestraRoomWithRetryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'leave', room: synced.roomId, session: 'sess_alpha001', version: 8 })
    );
  });
});
