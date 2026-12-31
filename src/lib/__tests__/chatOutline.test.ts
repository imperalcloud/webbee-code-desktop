import { describe, expect, it } from 'vitest';
import {
  buildAgentTimelineOutlineSections,
  buildChatOutlineSections,
  computeActiveOutlinePosition,
  computeOutlineAutoScrollTop,
  isNoiseOutlineTitle,
} from '../chatOutline';

describe('buildChatOutlineSections', () => {
  it('maps user prompts as level-1 sections and assistant markdown headings as level-2 sub-sections with sequential messageNumber', () => {
    const sections = buildChatOutlineSections(
      [
        { id: 'm1', role: 'user', content: 'Deploy gateway workers safely', created_at: '2026-12-29T01:00:00Z' },
        { id: 'm2', role: 'assistant', content: '## Rollout Plan\nStep 1...', created_at: '2026-12-29T01:01:00Z' },
        { id: 'm3', role: 'assistant', content: 'Plain follow-up without heading', created_at: '2026-12-29T01:02:00Z' },
        { id: 'm4', role: 'user', content: 'Verify metrics and outline sync', created_at: '2026-12-29T01:03:00Z' },
      ],
      (iso) => iso.slice(11, 16)
    );

    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({
      id: 'sec_m1',
      level: 1,
      messageId: 'm1',
      messageNumber: 1,
      title: 'Deploy gateway workers safely',
      time: '01:00',
    });
    expect(sections[1]).toMatchObject({
      id: 'sub_m2',
      level: 2,
      messageId: 'm2',
      messageNumber: 2,
      title: 'Rollout Plan',
      time: '01:01',
    });
    expect(sections[2]).toMatchObject({
      id: 'sec_m4',
      level: 1,
      messageId: 'm4',
      messageNumber: 4,
      title: 'Verify metrics and outline sync',
      time: '01:03',
    });
  });

  it('falls back to assistant messages when a thread has no user prompts (e.g. remote/shared agent stream)', () => {
    const sections = buildChatOutlineSections([
      { id: 'a1', role: 'assistant', content: 'Started background marathon verification.' },
      { id: 'a2', role: 'assistant', content: 'All 12 checks passed on staging.' },
    ]);

    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatchObject({
      id: 'sec_a1',
      level: 1,
      messageId: 'a1',
      messageNumber: 1,
      title: 'Started background marathon verification.',
    });
    expect(sections[1]).toMatchObject({
      id: 'sec_a2',
      level: 1,
      messageId: 'a2',
      messageNumber: 2,
    });
  });

  it('never emits tool calling, [tool_use], raw JSON, or role=tool noise as outline titles (#92)', () => {
    expect(isNoiseOutlineTitle('tool calling')).toBe(true);
    expect(isNoiseOutlineTitle('Tool Call')).toBe(true);
    expect(isNoiseOutlineTitle('Calling tools...')).toBe(true);
    expect(isNoiseOutlineTitle('[tool_use bash] {"command":"ls"}')).toBe(true);
    expect(isNoiseOutlineTitle('{"tool":"bash","ok":true}')).toBe(true);
    expect(isNoiseOutlineTitle('Deploy gateway safely')).toBe(false);

    const sections = buildChatOutlineSections([
      { id: 't1', role: 'tool', content: '{"tool":"bash","stdout":"ok"}' },
      { id: 't2', role: 'assistant', content: '[tool_use read_file] {"path":"src/App.tsx"}\n[tool_result] {"ok":true}' },
      { id: 'a_noise', role: 'assistant', content: '## Tool Calling\nRunning tools...' },
      { id: 'u1', role: 'user', content: 'Fix outline overlap and cloud pins' },
      {
        id: 'a_real',
        role: 'assistant',
        content: '[tool_use edit_file] {"path":"src/lib/chatOutline.ts"}\n## Clean Outline Titles\nFiltered all tool noise.',
      },
    ]);

    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatchObject({
      messageId: 'u1',
      level: 1,
      title: 'Fix outline overlap and cloud pins',
    });
    expect(sections[1]).toMatchObject({
      messageId: 'a_real',
      level: 2,
      title: 'Clean Outline Titles',
    });
  });
});

describe('buildAgentTimelineOutlineSections', () => {
  it('builds outline sections for local/folder agent timelines while skipping tool/thinking/status noise', () => {
    const sections = buildAgentTimelineOutlineSections(
      [
        { id: 'u1', kind: 'user', text: 'Inspect src/lib/chatOutline.ts', timestamp: 1700000000000 },
        { id: 'th1', kind: 'thinking', text: 'Checking files...' },
        { id: 'tl1', kind: 'tool', text: 'read_file' },
        { id: 'st1', kind: 'status', text: 'Working...' },
        { id: 'a1', kind: 'assistant', text: '### Summary\nUpdated outline dock.', timestamp: 1700000060000 },
        { id: 'err1', kind: 'error', text: 'Transient timeout' },
        { id: 'u2', kind: 'user', text: 'Run vitest now', timestamp: 1700000120000 },
      ],
      {
        isAgentMessage: () => false,
        formatTime: (ts) => `t:${ts}`,
      }
    );

    expect(sections).toHaveLength(3);
    expect(sections.map((s) => [s.messageId, s.level, s.messageNumber, s.title])).toEqual([
      ['u1', 1, 1, 'Inspect src/lib/chatOutline.ts'],
      ['a1', 2, 2, 'Summary'],
      ['u2', 1, 3, 'Run vitest now'],
    ]);
    expect(sections[0].time).toBe('t:1700000000000');
  });

  it('falls back to assistant answers if local agent timeline has only answers', () => {
    const sections = buildAgentTimelineOutlineSections([
      { id: 't1', kind: 'tool', text: 'bash' },
      { id: 'a1', kind: 'assistant', text: 'Completed workspace setup.' },
    ]);

    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({
      id: 'sec_a1',
      level: 1,
      messageId: 'a1',
      messageNumber: 1,
      title: 'Completed workspace setup.',
    });
  });
});

describe('computeActiveOutlinePosition & computeOutlineAutoScrollTop', () => {
  it('binds active section deterministically to visible message top and locks to last message at bottom', () => {
    const mid = computeActiveOutlinePosition([-420, -40, 180, 620], 100, false);
    expect(mid.activeIdx).toBe(1);
    expect(mid.activeFloatIdx).toBeGreaterThan(1);
    expect(mid.activeFloatIdx).toBeLessThan(2);

    const bottom = computeActiveOutlinePosition([-800, -400, -100, 160], 100, true);
    expect(bottom).toEqual({ activeIdx: 3, activeFloatIdx: 3 });
  });

  it('auto-scrolls the outline container to keep the active item centered and locks to bottom for the final message', () => {
    // Already comfortably visible -> no scroll needed
    expect(
      computeOutlineAutoScrollTop({
        containerScrollTop: 100,
        containerClientHeight: 300,
        containerScrollHeight: 1200,
        itemOffsetTop: 200,
        itemOffsetHeight: 24,
      })
    ).toBeNull();

    // Active item scrolled out below viewport -> centers it
    expect(
      computeOutlineAutoScrollTop({
        containerScrollTop: 0,
        containerClientHeight: 300,
        containerScrollHeight: 1200,
        itemOffsetTop: 600,
        itemOffsetHeight: 24,
      })
    ).toBe(462);

    // Final message at bottom -> jumps cleanly to maxScroll
    expect(
      computeOutlineAutoScrollTop({
        containerScrollTop: 200,
        containerClientHeight: 300,
        containerScrollHeight: 1200,
        itemOffsetTop: 1170,
        itemOffsetHeight: 24,
        isLastItem: true,
      })
    ).toBe(900);
  });
});
