import { describe, expect, it } from 'vitest';
import {
  buildCronFromDraft,
  composeRoutinePrompt,
  formatScheduleHuman,
  parseRoutineDisplay,
} from '../projectRoutines';

describe('projectRoutines', () => {
  it('builds valid cron expressions from friendly schedule drafts', () => {
    expect(
      buildCronFromDraft({ frequency: 'daily', hour: 9, minute: 5, weekday: 1, customCron: '' })
    ).toBe('5 9 * * *');
    expect(
      buildCronFromDraft({ frequency: 'weekdays', hour: 10, minute: 30, weekday: 1, customCron: '' })
    ).toBe('30 10 * * 1-5');
    expect(
      buildCronFromDraft({ frequency: 'weekly', hour: 16, minute: 0, weekday: 5, customCron: '' })
    ).toBe('0 16 * * 5');
    expect(
      buildCronFromDraft({ frequency: 'every_6h', hour: 0, minute: 0, weekday: 1, customCron: '' })
    ).toBe('0 */6 * * *');
    expect(
      buildCronFromDraft({
        frequency: 'custom',
        hour: 8,
        minute: 0,
        weekday: 1,
        customCron: '15 14 * * 2,4',
      })
    ).toBe('15 14 * * 2,4');
  });

  it('formats standard crons into human labels and preserves custom crons', () => {
    expect(formatScheduleHuman('0 9 * * *')).toContain('09:00');
    expect(formatScheduleHuman('30 9 * * 1-5')).toContain('09:30');
    expect(formatScheduleHuman('0 16 * * 5')).toContain('16:00');
    expect(formatScheduleHuman('0 */6 * * *')).toBeTruthy();
    expect(formatScheduleHuman('15 14 1 * *')).toBe('15 14 1 * *');
    expect(formatScheduleHuman('')).toBeTruthy();
  });

  it('encodes and parses project scope, title, instructions and preset hint', () => {
    const prompt = composeRoutinePrompt({
      projectName: 'Imperal Cloud',
      title: 'Weekly hygiene check',
      instructions: 'Audit stale chats and files in the project.',
    });
    expect(prompt).toBe(
      '[Project: Imperal Cloud] (Weekly hygiene check) — Audit stale chats and files in the project.'
    );

    const parsed = parseRoutineDisplay({
      id: 'r1',
      prompt,
      schedule: '0 9 * * 1',
      status: 'active',
    } as any);

    expect(parsed.embeddedProjectName).toBe('Imperal Cloud');
    expect(parsed.title).toBe('Weekly hygiene check');
    expect(parsed.description).toBe('Audit stale chats and files in the project.');
    expect(parsed.presetHint).toBe('hygiene');
    expect(parsed.scheduleLabel).toContain('09:00');
  });
});
