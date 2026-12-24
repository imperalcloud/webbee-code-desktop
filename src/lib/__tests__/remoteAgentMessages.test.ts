import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import { cleanRemoteAgentMessage } from '../remoteAgentMessages';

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
  it('leaves regular non-remote assistant prose untouched', () => {
    const res = cleanRemoteAgentMessage(
      makeMsg({ content: 'Привет! Всё готово.\n[tool_use bash] {"command":"ls"}' }),
      false
    );
    expect(res.technicalOnly).toBe(false);
    expect(res.steps).toEqual([]);
    expect(res.cleanText).toContain('[tool_use bash]');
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
});
