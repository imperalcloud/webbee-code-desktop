import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import { cleanRemoteAgentMessage, coalesceConversationFeedMessages } from '../remoteAgentMessages';

function makeMsg(overrides: Partial<ConversationMessage>): ConversationMessage {
  return {
    id: 'm1',
    role: 'assistant',
    content: '',
    created_at: '2026-12-24T12:00:00Z',
    ...overrides,
  };
}

describe('cleanRemoteAgentMessage', () => {
  it('preserves regular prose and fenced code examples while uniformly cleaning bare transcript lines across all chats', () => {
    const fenced = cleanRemoteAgentMessage(
      makeMsg({
        content: 'Вот пример лога:\n```text\n[tool_use bash] {"command":"ls"}\n```\nВсё готово.',
      }),
      false
    );
    expect(fenced.technicalOnly).toBe(false);
    expect(fenced.steps).toEqual([]);
    expect(fenced.cleanText).toContain('[tool_use bash]');

    const uniform = cleanRemoteAgentMessage(
      makeMsg({ content: 'Привет! Всё готово.\n[tool_use bash] {"command":"ls"}' }),
      false
    );
    expect(uniform.technicalOnly).toBe(false);
    expect(uniform.cleanText).toBe('Привет! Всё готово.');
    expect(uniform.steps).toHaveLength(1);
    expect(uniform.steps[0]).toMatchObject({ kind: 'tool', tool: 'bash', ok: true });
  });

  it('extracts [tool_use] and [tool_result] transcript lines into steps and keeps clean prose', () => {
    const raw = [
      '[tool_use read_file] {"path":"src/App.tsx"}',
      '[tool_result] {"ok":true,"lines":120}',
      '',
      'Проверила src/App.tsx — сайдбар скрывается в настройках.',
    ].join('\n');

    const res = cleanRemoteAgentMessage(makeMsg({ id: 'm2', content: raw }), true);
    expect(res.technicalOnly).toBe(false);
    expect(res.cleanText).toBe('Проверила src/App.tsx — сайдбар скрывается в настройках.');
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0]).toMatchObject({
      kind: 'tool',
      tool: 'read_file',
      ok: true,
    });
    expect(res.steps[0].summary).toContain('src/App.tsx');
  });

  it('marks pure tool-role and raw JSON tool payloads as technicalOnly steps', () => {
    const toolRole = cleanRemoteAgentMessage(
      makeMsg({
        id: 'm3',
        role: 'tool',
        content: '{"exit_code":1,"error":"permission denied"}',
        raw: { name: 'bash', ok: false },
      }),
      true
    );
    expect(toolRole.technicalOnly).toBe(true);
    expect(toolRole.cleanText).toBe('');
    expect(toolRole.steps).toHaveLength(1);
    expect(toolRole.steps[0]).toMatchObject({ tool: 'bash', ok: false });

    const jsonBlob = cleanRemoteAgentMessage(
      makeMsg({
        id: 'm4',
        role: 'assistant',
        content: '{"tool":"grep_code","path":"src/lib/api.ts","ok":true}',
      }),
      true
    );
    expect(jsonBlob.technicalOnly).toBe(true);
    expect(jsonBlob.cleanText).toBe('');
    expect(jsonBlob.steps).toHaveLength(1);
    expect(jsonBlob.steps[0].summary).toContain('grep_code');
  });

  it('strips inline XML tool blocks into compact activity steps', () => {
    const res = cleanRemoteAgentMessage(
      makeMsg({
        id: 'm5',
        content: 'Запустила тесты.<tool_use name="vitest">{"ok":true}</tool_use>\nВсе 72 файла зелёные.',
      }),
      true
    );
    expect(res.technicalOnly).toBe(false);
    expect(res.cleanText).toBe('Запустила тесты.\nВсе 72 файла зелёные.');
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0]).toMatchObject({ kind: 'tool', tool: 'vitest', ok: true });
  });

  it('cleans terminal/cli/mcp surface transcripts even when not explicitly marked observedRemote', () => {
    const raw = [
      '[tool_use grep_code] {"pattern":"realtimeSync"}',
      '[tool_result] {"ok":true,"matches":4}',
      '',
      'Нашла 4 совпадения в клиенте.',
    ].join('\n');

    const res = cleanRemoteAgentMessage(
      makeMsg({ id: 'm6', surface: 'terminal', content: raw }),
      false
    );
    expect(res.technicalOnly).toBe(false);
    expect(res.cleanText).toBe('Нашла 4 совпадения в клиенте.');
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0]).toMatchObject({ kind: 'tool', tool: 'grep_code', ok: true });
  });
});

describe('coalesceConversationFeedMessages', () => {
  it('folds consecutive technicalOnly messages into the following assistant answer without separate bubbles', () => {
    const items = coalesceConversationFeedMessages([
      makeMsg({ id: 'u1', role: 'user', content: 'Проверь сборку' }),
      makeMsg({ id: 't1', role: 'tool', content: '{"path":"package.json"}', raw: { name: 'read_file', ok: true } }),
      makeMsg({ id: 't2', role: 'assistant', content: '{"tool":"bash","command":"pnpm test","ok":true}' }),
      makeMsg({ id: 'empty_ph', role: 'assistant', content: '' }),
      makeMsg({ id: 'a1', role: 'assistant', content: 'Сборка зелёная, все тесты прошли.' }),
    ]);

    expect(items.map((x) => x.id)).toEqual(['u1', 'empty_ph', 'a1']);
    const answer = items[2];
    expect(answer.technicalOnly).toBe(false);
    expect(answer.cleanText).toBe('Сборка зелёная, все тесты прошли.');
    expect(answer.precedingSteps).toHaveLength(2);
    expect(answer.precedingSteps[0]).toMatchObject({ tool: 'read_file', ok: true });
    expect(answer.precedingSteps[1].summary).toContain('bash');
  });

  it('collapses trailing or pre-user consecutive technicalOnly messages into one grouped block', () => {
    const items = coalesceConversationFeedMessages([
      makeMsg({ id: 't1', role: 'tool', content: '{"path":"a.ts"}', raw: { name: 'read_file', ok: true } }),
      makeMsg({ id: 't2', role: 'tool', content: '{"path":"b.ts"}', raw: { name: 'edit_file', ok: true } }),
      makeMsg({ id: 'u2', role: 'user', content: 'Продолжай' }),
      makeMsg({ id: 't3', role: 'tool', content: '{"command":"cargo test"}', raw: { name: 'bash', ok: true } }),
      makeMsg({ id: 't4', role: 'tool', content: '{"ok":true}', raw: { name: 'verify', ok: true } }),
    ]);

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ id: 't1', technicalOnly: true });
    expect(items[0].inlineSteps).toHaveLength(2);
    expect(items[1]).toMatchObject({ id: 'u2', technicalOnly: false });
    expect(items[2]).toMatchObject({ id: 't3', technicalOnly: true });
    expect(items[2].inlineSteps).toHaveLength(2);
  });
});
