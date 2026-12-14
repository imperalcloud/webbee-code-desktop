import { describe, expect, it } from 'vitest';
import { formatMessageTime } from '../ui-helpers';

describe('the time under a message is short', () => {
  const now = new Date(2026, 11, 14, 12, 0);
  it('today: only the time, no date and no year', () => {
    const s = formatMessageTime(new Date(2026, 11, 14, 2, 41).toISOString(), now);
    expect(s).not.toMatch(/2026/);
    expect(s).toMatch(/41/);
  });
  it('earlier this year: day and time, no year', () => {
    const s = formatMessageTime(new Date(2026, 10, 3, 9, 5).toISOString(), now);
    expect(s).not.toMatch(/2026/);
    expect(s).toMatch(/3/);
  });
  it('another year: with the year', () => {
    expect(formatMessageTime(new Date(2025, 0, 2, 9, 5).toISOString(), now)).toMatch(/2025/);
  });
  it('nothing for no time', () => {
    expect(formatMessageTime('')).toBe('');
  });
});
