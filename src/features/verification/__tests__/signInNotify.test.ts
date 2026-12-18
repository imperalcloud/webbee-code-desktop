import { describe, expect, it } from 'vitest';
import { shortDeviceName } from '../useVerificationCenter';

describe('shortDeviceName - the name a new computer gives itself, as a notification may show it', () => {
  it('drops control and direction characters and cuts long names', () => {
    expect(shortDeviceName('MacBook\nPro‮')).toBe('MacBookPro');
    expect(shortDeviceName('x'.repeat(80))).toHaveLength(40);
    expect(shortDeviceName(undefined)).toBe('');
  });
});
