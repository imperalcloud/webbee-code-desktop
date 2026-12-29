import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationItem } from '@imperal/ui-kit/work';
import { localDb, setLocalDbFallbackUserId } from '../localDb';
import {
  fetchOrchestraRooms,
  loadCachedOrchestraRooms,
  loadCachedOrchestraRoomState,
  refreshOrchestraRoomState,
  resetOrchestraRoomsCache,
  type OrchestraRoomsTransport,
} from '../orchestraRooms';
import {
  loadCachedRoutines,
  removeCachedRoutine,
  saveCachedRoutines,
  updateCachedRoutineStatus,
  upsertCachedRoutine,
} from '../projectRoutines';
import {
  loadCachedServerConnections,
  saveCachedServerConnections,
  type ServerConnection,
} from '../serverConnections';

describe('Offline-first per-user SQLite persistence across routines, rooms, and server connections', () => {
  afterEach(async () => {
    resetOrchestraRoomsCache();
    await localDb.wipeCurrentUser().catch(() => false);
    setLocalDbFallbackUserId(null);
  });

  it('persists routines in localDb, updates status/deletions locally, and isolates per user', async () => {
    setLocalDbFallbackUserId('imp_u_offline_alice');

    const r1 = {
      id: 'auto_1',
      name: 'Daily backup check',
      status: 'active',
      schedule_cron: '0 9 * * *',
    } as unknown as AutomationItem;
    const r2 = {
      id: 'auto_2',
      name: 'Release digest',
      status: 'paused',
      schedule_cron: '0 18 * * 5',
    } as unknown as AutomationItem;

    await saveCachedRoutines([r1, r2]);
    let loaded = await loadCachedRoutines();
    expect(loaded.map((x) => x.id).sort()).toEqual(['auto_1', 'auto_2']);

    await updateCachedRoutineStatus('auto_1', 'paused');
    loaded = await loadCachedRoutines();
    expect(loaded.find((x) => x.id === 'auto_1')?.status).toBe('paused');

    const r3 = {
      id: 'auto_3',
      name: 'Security scan',
      status: 'active',
      schedule_cron: '0 3 * * *',
    } as unknown as AutomationItem;
    await upsertCachedRoutine(r3);
    expect((await loadCachedRoutines()).some((x) => x.id === 'auto_3')).toBe(true);

    await removeCachedRoutine('auto_2');
    expect((await loadCachedRoutines()).map((x) => x.id).sort()).toEqual(['auto_1', 'auto_3']);

    // Zero-Trust isolation for another user
    setLocalDbFallbackUserId('imp_u_offline_bob');
    expect(await loadCachedRoutines()).toEqual([]);
  });

  it('persists orchestra rooms and session memberships in localDb and rehydrates offline', async () => {
    setLocalDbFallbackUserId('imp_u_offline_alice');
    resetOrchestraRoomsCache();

    const transport: OrchestraRoomsTransport = {
      getRooms: vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        version: 7,
        rooms: [{ id: 'room-core', name: 'Imperal Core', members: [] }],
      }),
      getSessionRooms: vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        version: 7,
        in: [{ room: 'room-core', name: 'Imperal Core', role: 'leads' }],
      }),
      actRoom: vi.fn(),
    };

    const fetched = await fetchOrchestraRooms(transport);
    expect(fetched.version).toBe(7);

    const state = await refreshOrchestraRoomState('sess-alpha', undefined, transport);
    expect(state.inRooms).toEqual([{ room: 'room-core', name: 'Imperal Core', role: 'leads' }]);

    // Simulate cold app restart
    resetOrchestraRoomsCache();
    const cachedAll = await loadCachedOrchestraRooms();
    expect(cachedAll.version).toBe(7);
    expect(cachedAll.rooms).toHaveLength(1);
    expect(cachedAll.rooms[0].id).toBe('room-core');

    const cachedSession = await loadCachedOrchestraRoomState('sess-alpha');
    expect(cachedSession?.inRooms).toEqual([{ room: 'room-core', name: 'Imperal Core', role: 'leads' }]);

    // Zero-Trust isolation
    resetOrchestraRoomsCache();
    setLocalDbFallbackUserId('imp_u_offline_bob');
    expect((await loadCachedOrchestraRooms()).rooms).toEqual([]);
    expect(await loadCachedOrchestraRoomState('sess-alpha')).toBeNull();
  });

  it('persists SSH server connections in localDb and isolates per user', async () => {
    setLocalDbFallbackUserId('imp_u_offline_alice');

    const conns: ServerConnection[] = [
      {
        id: 'conn_1',
        kind: 'ssh',
        endpoint: '10.0.0.5:22',
        label: 'Prod Gateway',
        status: 'connected',
        username: 'root',
        created_at: '2026-12-29T10:00:00Z',
        last_ok_at: '2026-12-29T18:00:00Z',
      },
    ];

    await saveCachedServerConnections(conns);
    const loaded = await loadCachedServerConnections();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('conn_1');
    expect(loaded[0].label).toBe('Prod Gateway');

    setLocalDbFallbackUserId('imp_u_offline_bob');
    expect(await loadCachedServerConnections()).toEqual([]);
  });
});
