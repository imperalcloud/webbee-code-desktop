import { describe, expect, it } from 'vitest';
import { DEFAULT_PINNED, MAX_PINNED, parsePinned, resolvePinned, togglePinned } from '../pinnedApps';

describe('pinnedApps (the Panel rules)', () => {
  it('parses the attribute: trimmed, no blanks, no repeats, order kept, capped', () => {
    expect(parsePinned(' notes, mail,notes,, tasks ')).toEqual(['notes', 'mail', 'tasks']);
    expect(parsePinned(undefined)).toEqual([]);
    expect(parsePinned(42)).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => `a${i}`).join(',');
    expect(parsePinned(many)).toHaveLength(MAX_PINNED);
  });

  it('shows only installed pins, in the user order: an uninstalled app drops off', () => {
    expect(resolvePinned(['mail', 'gone', 'notes'], ['notes', 'mail', 'x'])).toEqual(['mail', 'notes']);
  });

  it('toggles like the Panel: unpin removes, pin appends, at the cap nothing changes', () => {
    expect(togglePinned(['a', 'b'], 'a')).toEqual(['b']);
    expect(togglePinned(['a'], 'b')).toEqual(['a', 'b']);
    const full = Array.from({ length: MAX_PINNED }, (_, i) => `a${i}`);
    expect(togglePinned(full, 'new')).toEqual(full);
  });

  it('falls back to the installed defaults when no pin survives', () => {
    expect(resolvePinned(['gone'], ['tasks', 'notes', 'x'])).toEqual(DEFAULT_PINNED.filter((id) => ['tasks', 'notes'].includes(id)));
    expect(resolvePinned([], [])).toEqual([]);
  });
});
