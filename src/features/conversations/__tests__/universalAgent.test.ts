import { beforeEach, describe, expect, it } from 'vitest';
import type { ConversationMessage, WorkspaceProject } from '@imperal/ui-kit/work';
import {
  cloudMessagesToTimeline,
  createLocalAgentSession,
  findLocalAgentByConversationId,
  loadPersistedAgentSessions,
  savePersistedAgentSessions,
} from '../agentSessionsStore';

function makeProject(name: string, path: string): WorkspaceProject {
  return {
    id: `proj_${name}`,
    name,
    path,
    repo_key: `local/${name}`,
    last_opened: 1766365200000,
  };
}

describe('universal Agent contract (cloud <-> local folder)', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as unknown as {
      window: {
        localStorage: Pick<Storage, 'getItem' | 'setItem'>;
        dispatchEvent: (e: Event) => boolean;
      };
    }).window = {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, String(v)),
      },
      dispatchEvent: () => true,
    };
  });

  it('converts cloud messages into timeline items and strips legacy local folder prefixes', () => {
    const cloudMessages: ConversationMessage[] = [
      {
        id: 'm1',
        role: 'user',
        content: '[Active local folder: demo (/Users/dev/demo)]\nПроверь билд',
        created_at: '2026-12-22T01:00:00Z',
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Готово, билд зелёный.',
        created_at: '2026-12-22T01:00:05Z',
      },
      {
        id: 'm3',
        role: 'system',
        content: 'ignored system message',
        created_at: '2026-12-22T01:00:06Z',
      },
      {
        id: 'm4',
        role: 'user',
        content: '   ',
        created_at: '2026-12-22T01:00:07Z',
      },
    ];

    const timeline = cloudMessagesToTimeline(cloudMessages);
    expect(timeline).toHaveLength(2);
    expect(timeline[0]).toMatchObject({
      id: 'm1',
      kind: 'user',
      text: 'Проверь билд',
      streaming: false,
      serverId: 'm1',
    });
    expect(timeline[1]).toMatchObject({
      id: 'm2',
      kind: 'assistant',
      text: 'Готово, билд зелёный.',
      streaming: false,
      serverId: 'm2',
    });
  });

  it('links a local agent session to a cloud conversationId and finds it without duplication', () => {
    const timeline = cloudMessagesToTimeline([
      { id: 'm1', role: 'user', content: 'Привет', created_at: '2026-12-22T01:00:00Z' },
    ]);
    const session = createLocalAgentSession(
      1,
      null,
      makeProject('demo', '/Users/dev/demo'),
      'Demo Agent',
      { conversationId: 'conv_abc123', timeline }
    );

    expect(session.conversationId).toBe('conv_abc123');
    expect(session.timeline).toHaveLength(1);

    expect(findLocalAgentByConversationId([session], 'conv_abc123')?.id).toBe(session.id);
    expect(findLocalAgentByConversationId([session], '  conv_abc123  ')?.id).toBe(session.id);
    expect(findLocalAgentByConversationId([session], 'conv_other')).toBeNull();
    expect(findLocalAgentByConversationId([session], null)).toBeNull();
  });

  it('persists conversationId across restarts and normalizes missing values to null', () => {
    const linked = createLocalAgentSession(1, null, makeProject('demo', '/Users/dev/demo'), 'Linked', {
      conversationId: 'conv_persist_1',
    });
    const standalone = createLocalAgentSession(2, null, makeProject('other', '/Users/dev/other'), 'Standalone');

    savePersistedAgentSessions([linked, standalone]);
    const restored = loadPersistedAgentSessions();

    expect(restored).toHaveLength(2);
    expect(restored[0].conversationId).toBe('conv_persist_1');
    expect(restored[1].conversationId).toBeNull();
  });
});
