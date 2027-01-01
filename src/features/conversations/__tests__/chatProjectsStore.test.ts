import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKvStringSync, resetKvStateCache } from '../../../lib/kvState';
import { resetLocalDbMemoryStores } from '../../../lib/localDb';
import {
  CHAT_PROJECTS_MIGRATED_V1_KEY,
  createCloudChatProject,
  deleteCloudChatProject,
  isChatProjectsMigratedV1,
  loadChatProjects,
  loadConversationProjectMap,
  loadPinnedConversationMap,
  makeChatProjectId,
  saveChatProjects,
  saveConversationProjectMap,
  savePinnedConversationMap,
  syncCloudChatProjects,
  updateCloudChatProject,
  type ChatProject,
  type ChatProjectsTransport,
} from '../chatProjectsStore';

describe('chatProjectsStore — cloud sync, one-time migration, fallback & local cache', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    storage.clear();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('generates unique project ids and round-trips chat projects cleanly', () => {
    const idA = makeChatProjectId();
    const idB = makeChatProjectId();
    expect(idA.startsWith('proj_')).toBe(true);
    expect(idB.startsWith('proj_')).toBe(true);

    const projects: ChatProject[] = [
      { id: idA, name: '  Imperal Cloud  ', createdAt: '2026-12-10T10:00:00Z' },
      { id: idB, name: 'Desktop UX', createdAt: '2026-12-10T11:00:00Z' },
    ];
    saveChatProjects(projects);

    const loaded = loadChatProjects();
    expect(loaded).toHaveLength(2);
    expect(loaded[0]).toMatchObject({
      id: idA,
      name: 'Imperal Cloud',
      createdAt: '2026-12-10T10:00:00Z',
      created_at: '2026-12-10T10:00:00Z',
      role: 'owner',
      shared: false,
      member_count: 1,
    });
    expect(loaded[1]).toMatchObject({
      id: idB,
      name: 'Desktop UX',
      createdAt: '2026-12-10T11:00:00Z',
    });
  });

  it('persists conversation-to-project assignments and unassignments', () => {
    saveConversationProjectMap({
      conv_1: 'proj_alpha',
      conv_2: 'proj_beta',
    });
    expect(loadConversationProjectMap()).toEqual({
      conv_1: 'proj_alpha',
      conv_2: 'proj_beta',
    });

    const nextMap = { ...loadConversationProjectMap() };
    delete nextMap.conv_1;
    nextMap.conv_2 = 'proj_alpha';
    saveConversationProjectMap(nextMap);

    expect(loadConversationProjectMap()).toEqual({
      conv_2: 'proj_alpha',
    });
  });

  it('persists pinned conversations and ignores malformed storage payloads', () => {
    savePinnedConversationMap({ conv_1: true, conv_2: false });
    expect(loadPinnedConversationMap()).toEqual({ conv_1: true, conv_2: false });

    // Simulate cold boot with corrupted legacy localStorage payloads
    resetKvStateCache();
    resetLocalDbMemoryStores();
    storage.set('webbee_desktop_chat_projects_v1', '{broken-json');
    storage.set('webbee_desktop_conv_project_map_v1', '[]');
    storage.set('webbee_desktop_pinned_convs_v1', 'null');

    expect(loadChatProjects()).toEqual([]);
    expect(loadConversationProjectMap()).toEqual({});
    expect(loadPinnedConversationMap()).toEqual({});
  });

  it('falls back softly to localStorage when gateway returns 404/405/501 without losing local projects', async () => {
    saveChatProjects([
      { id: 'proj_local1', name: 'Local Draft', createdAt: '2026-12-10T09:00:00Z' },
    ]);
    saveConversationProjectMap({ conv_a: 'proj_local1' });

    const transport: ChatProjectsTransport = {
      listProjects: vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        unsupported: true,
        version: 0,
        projects: [],
        error: 'Not Found',
      }),
      createProject: vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        unsupported: true,
        project: null,
        error: 'Not Found',
      }),
      updateProject: vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        unsupported: true,
        project: null,
      }),
      deleteProject: vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        unsupported: true,
        deleted_id: null,
        unassigned_conversations: 0,
      }),
      assignConversationProject: vi.fn().mockResolvedValue(undefined),
    };

    const synced = await syncCloudChatProjects(transport);
    expect(synced.mode).toBe('fallback');
    expect(synced.projects).toHaveLength(1);
    expect(synced.projects[0].id).toBe('proj_local1');
    expect(synced.convProjectMap).toEqual({ conv_a: 'proj_local1' });
    expect(isChatProjectsMigratedV1()).toBe(false);

    const created = await createCloudChatProject({ name: 'Offline Folder' }, transport);
    expect(created.mode).toBe('fallback');
    expect(created.project.name).toBe('Offline Folder');
  });

  it('migrates local projects once on first 200 response, remaps conversations, and deduplicates by name', async () => {
    saveChatProjects([
      { id: 'proj_local_new', name: 'Release Ops', createdAt: '2026-12-10T09:00:00Z' },
      { id: 'proj_local_dup', name: 'imperal cloud', createdAt: '2026-12-10T09:05:00Z' },
    ]);
    saveConversationProjectMap({
      conv_1: 'proj_local_new',
      conv_2: 'proj_local_dup',
    });

    const createSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      unsupported: false,
      project: {
        id: 'proj_cloud_new001',
        name: 'Release Ops',
        description: null,
        icon: null,
        color: null,
        archived: false,
        owner_id: 'imp_u_1',
        role: 'owner',
        shared: false,
        member_count: 1,
        created_at: '2026-12-11T09:00:00Z',
        updated_at: '2026-12-11T09:00:00Z',
      },
    });
    const assignSpy = vi.fn().mockResolvedValue(undefined);

    const transport: ChatProjectsTransport = {
      listProjects: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        version: 1,
        projects: [
          {
            id: 'proj_cloud_existing',
            name: 'Imperal Cloud',
            description: null,
            icon: null,
            color: null,
            archived: false,
            owner_id: 'imp_u_1',
            role: 'owner',
            shared: false,
            member_count: 1,
            created_at: '2026-12-10T00:00:00Z',
            updated_at: '2026-12-10T00:00:00Z',
          },
        ],
      }),
      createProject: createSpy,
      updateProject: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        project: {
          id: 'proj_cloud_new001',
          name: 'Release Ops v2',
          created_at: '2026-12-11T09:00:00Z',
          updated_at: '2026-12-11T09:10:00Z',
        },
      }),
      deleteProject: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        unsupported: false,
        deleted_id: 'proj_cloud_new001',
        unassigned_conversations: 1,
      }),
      assignConversationProject: assignSpy,
    };

    const synced = await syncCloudChatProjects(transport);
    expect(synced.mode).toBe('cloud');
    expect(synced.migratedCount).toBe(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(assignSpy).toHaveBeenCalledWith('conv_1', 'proj_cloud_new001');
    expect(assignSpy).toHaveBeenCalledWith('conv_2', 'proj_cloud_existing');
    expect(synced.convProjectMap).toEqual({
      conv_1: 'proj_cloud_new001',
      conv_2: 'proj_cloud_existing',
    });
    expect(getKvStringSync(CHAT_PROJECTS_MIGRATED_V1_KEY)).toBe('1');
    expect(storage.get(CHAT_PROJECTS_MIGRATED_V1_KEY)).toBeUndefined();
    expect(isChatProjectsMigratedV1()).toBe(true);

    const syncedAgain = await syncCloudChatProjects(transport);
    expect(syncedAgain.mode).toBe('cloud');
    expect(syncedAgain.migratedCount).toBe(0);
    expect(createSpy).toHaveBeenCalledTimes(1);

    const updated = await updateCloudChatProject(
      'proj_cloud_new001',
      { name: 'Release Ops v2' },
      transport
    );
    expect(updated.mode).toBe('cloud');
    expect(updated.project?.name).toBe('Release Ops v2');

    const deleted = await deleteCloudChatProject('proj_cloud_new001', transport);
    expect(deleted.mode).toBe('cloud');
    expect(deleted.unassignedConversations).toBe(1);
  });

  it('a project the cloud refused stays with its chats and is pushed up on the next sync (spec 2026-12-12 s.4)', async () => {
    storage.set(CHAT_PROJECTS_MIGRATED_V1_KEY, '1');
    saveChatProjects([{ id: 'proj_local_p', name: 'Launch', createdAt: '2026-12-12T09:00:00Z', pending_cloud: true }]);
    saveConversationProjectMap({ conv_9: 'proj_local_p' });
    const list = vi.fn().mockResolvedValue({ ok: true, status: 200, unsupported: false, version: 1, projects: [] });
    const assign = vi.fn().mockResolvedValue(undefined);
    const base = {
      listProjects: list,
      updateProject: vi.fn(),
      deleteProject: vi.fn(),
      assignConversationProject: assign,
    } as unknown as ChatProjectsTransport;

    // the cloud still refuses: the project and its chat stay, the error is returned to be shown
    const refused = await syncCloudChatProjects({
      ...base,
      createProject: vi.fn().mockResolvedValue({ ok: false, status: 500, unsupported: false, error: 'boom' }),
    });
    expect(refused.projects.map((p) => p.id)).toEqual(['proj_local_p']);
    expect(refused.convProjectMap).toEqual({ conv_9: 'proj_local_p' });
    expect(refused.error).toBe('boom');

    // the cloud takes it: the chat moves to the cloud id, nothing is lost
    const taken = await syncCloudChatProjects({
      ...base,
      createProject: vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        unsupported: false,
        project: { id: 'proj_cloud_l', name: 'Launch', created_at: '2026-12-12T09:01:00Z', updated_at: '2026-12-12T09:01:00Z' },
      }),
    });
    expect(taken.projects.map((p) => p.id)).toEqual(['proj_cloud_l']);
    expect(taken.convProjectMap).toEqual({ conv_9: 'proj_cloud_l' });
    expect(assign).toHaveBeenCalledWith('conv_9', 'proj_cloud_l');
    expect(taken.error).toBeNull();
  });
});
