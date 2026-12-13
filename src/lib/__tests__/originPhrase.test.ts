import { describe, expect, it } from 'vitest';
import { messageOriginPhrase, originPhrase } from '../channelGroups';

describe('where a chat or a message came from, in words (owner 12-12)', () => {
  it('says the source plainly and nothing for a chat without one', () => {
    expect(originPhrase('telegram', true)).toBe('из Telegram');
    expect(originPhrase('desktop', false)).toBe('from the desktop');
    expect(originPhrase('ios', true)).toBe('с iPhone');
    expect(originPhrase('general', true)).toBe('');
    expect(originPhrase('room', false, 'Release')).toBe('room “Release”');
  });
  it('names a message source only where it changes', () => {
    expect(messageOriginPhrase('telegram', null, true)).toBe('из Telegram');
    expect(messageOriginPhrase('desktop', 'telegram', true)).toBe('с десктопа');
    expect(messageOriginPhrase('desktop', 'macos', true)).toBe('');
  });
});
