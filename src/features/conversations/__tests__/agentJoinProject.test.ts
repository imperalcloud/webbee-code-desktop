import { beforeEach, describe, expect, it } from 'vitest';
import { resetKvStateCache } from '../../../lib/kvState';
import { resetLocalDbMemoryStores } from '../../../lib/localDb';
import {
  agentCloudId,
  createLocalAgentSession,
  loadPersistedAgentSessions,
  savePersistedAgentSessions,
} from '../agentSessionsStore';

// owner 12-18: an agent made from a project's "+" stayed "unassigned" - the cloud does not know an agent before its
// first turn, so its project is kept on the agent until then
describe('an agent put in a project before the cloud knows it', () => {
  beforeEach(() => {
    resetKvStateCache();
    resetLocalDbMemoryStores();
    // a storage in memory, as the other store tests use
    const data = new Map<string, string>();
    (globalThis as unknown as { window: { localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> } }).window = {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, String(v)),
        removeItem: (k: string) => void data.delete(k),
      },
    };
  });

  it('has no cloud id before its first turn', () => {
    const a = createLocalAgentSession(1);
    expect(agentCloudId(a)).toBeNull();
  });

  it('keeps its project across a restart', () => {
    const a = createLocalAgentSession(1);
    a.joinProject = { id: 'proj_1', name: 'Site', right: 'work' };
    savePersistedAgentSessions([a]);
    const [back] = loadPersistedAgentSessions();
    expect(back.joinProject).toEqual({ id: 'proj_1', name: 'Site', right: 'work' });
  });

  it('drops a broken saved project', () => {
    window.localStorage.setItem(
      'webbee_desktop_agent_sessions_v1',
      JSON.stringify([{ id: 'agent_x', title: 'A', joinProject: { name: 'no id' } }])
    );
    const [back] = loadPersistedAgentSessions();
    expect(back.joinProject).toBeNull();
  });
});
