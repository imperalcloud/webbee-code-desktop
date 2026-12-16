import { describe, expect, it } from 'vitest';
import { setCurrentLocale } from '../i18n';
import { messageOriginPhrase, originPhrase } from '../channelGroups';

describe('where a chat or a message came from, in words (owner 12-12)', () => {
  it('says the source plainly and nothing for a chat without one', () => {
    setCurrentLocale('ru'); expect(originPhrase('telegram')).toBe('из Telegram');
    setCurrentLocale('en'); expect(originPhrase('desktop')).toBe('from the desktop');
    setCurrentLocale('ru'); expect(originPhrase('ios')).toBe('с iPhone');
    setCurrentLocale('ru'); expect(originPhrase('general')).toBe('');
    setCurrentLocale('en'); expect(originPhrase('room', 'Release')).toBe('room “Release”');
  });
  it('names a message source only where it changes', () => {
    setCurrentLocale('ru'); expect(messageOriginPhrase('telegram', null)).toBe('из Telegram');
    setCurrentLocale('ru'); expect(messageOriginPhrase('desktop', 'telegram')).toBe('с десктопа');
    setCurrentLocale('ru'); expect(messageOriginPhrase('desktop', 'macos')).toBe('');
  });
});
