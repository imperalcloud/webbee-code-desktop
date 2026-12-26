import { describe, expect, it } from 'vitest';
import type { ActivityGroupEntry } from '@imperal/ui-kit/work';
import type { ConversationMessage } from '@imperal/ui-kit/work';
import {
  appendChatStreamStep,
  completePendingSteps,
  extractPersistedMessageSteps,
  formatChatPhaseLabel,
  splitActivitySegments,
} from '../chatStreamSteps';
import { setCurrentLocale } from '../../../lib/i18n';

describe('chatStreamSteps — Imperal Gateway SSE & persisted steps contract', () => {
  it('formats canonical gateway phases in RU and EN', () => {
    setCurrentLocale('ru');
    expect(formatChatPhaseLabel('context')).toBe('Загрузка контекста');
    setCurrentLocale('en');
    expect(formatChatPhaseLabel('brain')).toBe('Thinking');
    expect(formatChatPhaseLabel('render')).toBe('Rendering response');
  });

  it('reduces all canonical gateway SSE step events and deduplicates dual-emit tool_call + step_started', () => {
    const steps: ActivityGroupEntry[] = [];

    // 1. status (both bare phase and explicit gateway label)
    let res = appendChatStreamStep(steps, 'status', { phase: 'context' });
    expect(res.changed).toBe(true);
    expect(res.phase).toBe('context');
    expect(steps).toHaveLength(1);
    expect(steps[0].kind).toBe('status');

    res = appendChatStreamStep(
      steps,
      'status',
      { phase: 'brain', label: 'Analyzing Imperal cluster' }
    );
    expect(res.changed).toBe(true);
    expect(steps[1]).toMatchObject({
      kind: 'status',
      phase: 'brain',
      text: 'Analyzing Imperal cluster',
    });

    // 2. thinking delta streaming appends into single thinking block
    appendChatStreamStep(steps, 'thinking', { delta: 'Checking ' });
    appendChatStreamStep(steps, 'thinking', { delta: 'wallet balance.' });
    expect(steps).toHaveLength(3);
    expect(steps[2].kind).toBe('thinking');
    expect(steps[2].text).toBe('Checking wallet balance.');

    // 3. guide opening/beat
    appendChatStreamStep(steps, 'guide', { phase: 'opening', text: 'Inspecting cloud wallet' });
    expect(steps[3].kind).toBe('guide');
    expect(steps[3].text).toBe('Inspecting cloud wallet');

    // 4. progress
    appendChatStreamStep(steps, 'progress', { step_id: 's1', llm_text: 'Calling billing tool' });
    expect(steps[4].kind).toBe('status');
    expect(steps[4].text).toBe('Calling billing tool');

    // 5. dual-emit: tool_call (v1) followed by step_started (v2) with args -> merged into ONE tool row
    appendChatStreamStep(
      steps,
      'tool_call',
      { call_id: 'c_1', app_id: 'billing', tool: 'get_wallet', intent: 'Fetch live credits' }
    );
    const countAfterToolCall = steps.length;
    appendChatStreamStep(
      steps,
      'step_started',
      {
        step_id: 'st_1',
        kind: 'tool',
        app_id: 'billing',
        tool: 'get_wallet',
        intent: 'Fetch live credits',
        args: { currency: 'credits' },
      }
    );
    expect(steps).toHaveLength(countAfterToolCall);
    const toolRow = steps[steps.length - 1];
    expect(toolRow.kind).toBe('tool');
    expect(toolRow.tool).toBe('billing.get_wallet');
    expect(toolRow.args).toEqual({ currency: 'credits' });
    expect(toolRow.reasoning).toBe('Fetch live credits');

    // 6. dual-emit: tool_result (v1) followed by step_finished (v2) -> merged into the SAME tool row
    appendChatStreamStep(
      steps,
      'tool_result',
      { call_id: 'c_1', ok: true, duration_ms: 145, summary: 'Balance: 38876 credits' }
    );
    appendChatStreamStep(
      steps,
      'step_finished',
      {
        step_id: 'st_1',
        ok: true,
        duration_ms: 148,
        summary_facts: { ok: true, entity_kind: 'wallet', count: 1 },
      }
    );
    expect(steps).toHaveLength(countAfterToolCall);
    const finishedRow = steps[steps.length - 1];
    expect(finishedRow.ok).toBe(true);
    expect(finishedRow.durationMs).toBe(148);
    expect(finishedRow.summary).toBe('Balance: 38876 credits');

    completePendingSteps(steps, Date.now(), true);
    expect(steps.every((s) => s.kind !== 'status' || s.ok === true)).toBe(true);
  });

  it('extracts persisted guide lines and steps from saved conversation message metadata', () => {
    const msg: ConversationMessage = {
      id: 'm_1',
      role: 'assistant',
      content: 'Done.',
      created_at: new Date().toISOString(),
      metadata: {
        guide: ['Checked cluster health'],
        steps: [
          {
            call_id: 'c_9',
            app_id: 'billing',
            tool: 'get_wallet',
            intent: 'Read balance',
            ok: true,
            duration_ms: 92,
            summary_facts: { entity_kind: 'wallet', count: 1 },
          },
        ],
      },
    };
    const extracted = extractPersistedMessageSteps(msg);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]).toMatchObject({ kind: 'guide', text: 'Checked cluster health' });
    expect(extracted[1]).toMatchObject({
      kind: 'tool',
      tool: 'billing.get_wallet',
      ok: true,
      durationMs: 92,
      reasoning: 'Read balance',
      summary: 'wallet · 1',
    });
  });

  it('extracts flattened gateway to_bubble steps, thinking, guide and _action_meta fields from msg.raw', () => {
    const msg: ConversationMessage = {
      id: 'm_flat_1',
      role: 'assistant',
      content: 'Ready.',
      created_at: new Date().toISOString(),
      raw: {
        guide: [{ text: 'Checking live cluster' }],
        thinking: 'Verifying node status',
        steps: [
          {
            id: 'st_flat_1',
            kind: 'tool',
            app_id: 'conn-ssh',
            tool_name: 'run_command',
            arguments: { command: 'uptime' },
            ok: true,
            duration_ms: 42,
            result: 'up 12 days',
          },
        ],
        _functions_called: ['conn-ssh.run_command', 'notes.list'],
      },
    };
    const extracted = extractPersistedMessageSteps(msg);
    expect(extracted.map((e) => e.kind)).toEqual(['guide', 'thinking', 'tool', 'tool']);
    expect(extracted[0]).toMatchObject({ kind: 'guide', text: 'Checking live cluster' });
    expect(extracted[1]).toMatchObject({ kind: 'thinking', text: 'Verifying node status' });
    expect(extracted[2]).toMatchObject({
      kind: 'tool',
      tool: 'conn-ssh.run_command',
      args: { command: 'uptime' },
      output: 'up 12 days',
      durationMs: 42,
      ok: true,
    });
    expect(extracted[3]).toMatchObject({ kind: 'tool', tool: 'notes.list', ok: true });
  });

  it('splits guide lines into standalone dialogue segments while keeping actions and thoughts grouped chronologically', () => {
    const entries: ActivityGroupEntry[] = [
      { id: 's1', kind: 'status', phase: 'context', text: 'Loading context', ok: true },
      { id: 'g1', kind: 'guide', text: 'Checking live wallet and approvals now.', ok: true },
      { id: 'g1_dup', kind: 'guide', text: 'Checking live wallet and approvals now.', ok: true },
      { id: 'th1', kind: 'thinking', text: 'Need to inspect wallet first.' },
      { id: 't1', kind: 'tool', tool: 'billing.get_wallet', ok: true },
      { id: 'g2', kind: 'guide', text: 'Wallet looks healthy, checking pending gates next.', ok: true },
      { id: 't2', kind: 'tool', tool: 'verification.list_pending', ok: true },
    ];

    const segments = splitActivitySegments(entries);
    expect(segments).toHaveLength(5);
    expect(segments[0]).toMatchObject({ kind: 'activity' });
    expect(segments[0].kind === 'activity' ? segments[0].entries.map((e) => e.id) : []).toEqual(['s1']);
    expect(segments[1]).toEqual({
      kind: 'guide',
      id: 'g1',
      text: 'Checking live wallet and approvals now.',
      timestamp: undefined,
    });
    expect(segments[2]).toMatchObject({ kind: 'activity' });
    expect(segments[2].kind === 'activity' ? segments[2].entries.map((e) => e.id) : []).toEqual(['th1', 't1']);
    expect(segments[3]).toEqual({
      kind: 'guide',
      id: 'g2',
      text: 'Wallet looks healthy, checking pending gates next.',
      timestamp: undefined,
    });
    expect(segments[4]).toMatchObject({ kind: 'activity' });
    expect(segments[4].kind === 'activity' ? segments[4].entries.map((e) => e.id) : []).toEqual(['t2']);
  });
});

describe('every call in the actions card (owner 12-13)', () => {
  it('two calls of the same extension tool are two rows; dual-emit of one call stays one row', async () => {
    const { appendChatStreamStep } = await import('../chatStreamSteps');
    const steps: ActivityGroupEntry[] = [];
    appendChatStreamStep(steps, 'tool_call', { call_id: 'c1', app_id: 'notes', tool: 'create' }, 1);
    appendChatStreamStep(steps, 'step_started', { step_id: 's1', app_id: 'notes', tool: 'create' }, 2);
    appendChatStreamStep(steps, 'tool_call', { call_id: 'c2', app_id: 'notes', tool: 'create' }, 3);
    appendChatStreamStep(steps, 'step_started', { step_id: 's2', app_id: 'notes', tool: 'create' }, 4);
    const tools = steps.filter((s) => s.kind === 'tool');
    expect(tools).toHaveLength(2);
    appendChatStreamStep(steps, 'tool_result', { call_id: 'c2', ok: true }, 5);
    appendChatStreamStep(steps, 'step_finished', { step_id: 's1', ok: false }, 6);
    expect(tools.map((t) => steps.find((s) => s.id === t.id)?.ok)).toEqual([false, true]);
  });
  it('the final functions list adds the calls the stream missed, by count', async () => {
    const { mergeFunctionsCalled } = await import('../chatStreamSteps');
    const steps: ActivityGroupEntry[] = [
      { id: 'a', kind: 'tool', tool: 'notes.create', ok: true },
    ];
    expect(mergeFunctionsCalled(steps, ['create', 'create', { name: 'web.search' }])).toBe(true);
    expect(steps.filter((s) => s.kind === 'tool').map((s) => s.tool)).toEqual(['notes.create', 'create', 'web.search']);
    expect(mergeFunctionsCalled(steps, ['create'])).toBe(false);
  });
});
