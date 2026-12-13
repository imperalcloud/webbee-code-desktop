import { describe, expect, it } from 'vitest';
import { splitShortcut } from '../../components/KeyCaps';

describe('a shortcut as separate keys (owner 12-12)', () => {
  it('splits mac symbols and plus-joined keys', () => {
    expect(splitShortcut('⌘K')).toEqual(['⌘', 'K']);
    expect(splitShortcut('Ctrl+K')).toEqual(['Ctrl', 'K']);
    expect(splitShortcut('⌘⇧P')).toEqual(['⌘', '⇧', 'P']);
    expect(splitShortcut('⌘,')).toEqual(['⌘', ',']);
    expect(splitShortcut('Shift+Tab')).toEqual(['Shift', 'Tab']);
  });
});
