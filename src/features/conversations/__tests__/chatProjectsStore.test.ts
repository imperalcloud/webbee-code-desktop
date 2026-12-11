import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadChatProjects,
  loadConversationProjectMap,
  loadPinnedConversationMap,
  makeChatProjectId,
  saveChatProjects,
  saveConversationProjectMap,
  savePinnedConversationMap,
  type ChatProject,
} from '../chatProjectsStore';

describe('chatProjectsStore — project tree, thread assignment (drag-and-drop) & pins', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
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

    expect(loadChatProjects()).toEqual([
      { id: idA, name: 'Imperal Cloud', createdAt: '2026-12-10T10:00:00Z' },
      { id: idB, name: 'Desktop UX', createdAt: '2026-12-10T11:00:00Z' },
    ]);
  });

  it('persists conversation-to-project drag-and-drop assignments and unassignments', () => {
    saveConversationProjectMap({
      conv_1: 'proj_alpha',
      conv_2: 'proj_beta',
    });
    expect(loadConversationProjectMap()).toEqual({
      conv_1: 'proj_alpha',
      conv_2: 'proj_beta',
    });

    // Simulate dragging conv_1 out of proj_alpha (removing from project) and moving conv_2 to proj_alpha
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

    storage.set('webbee_desktop_chat_projects_v1', '{broken-json');
    storage.set('webbee_desktop_conv_project_map_v1', '[]');
    storage.set('webbee_desktop_pinned_convs_v1', 'null');

    expect(loadChatProjects()).toEqual([]);
    expect(loadConversationProjectMap()).toEqual({});
    expect(loadPinnedConversationMap()).toEqual({});
  });
});
