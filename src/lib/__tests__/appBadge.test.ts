import { describe, expect, it } from 'vitest';
import { badgeCount } from '../appBadge';

describe('the number on the app icon', () => {
  it('adds unread replies and unseen bell notifications', () => {
    expect(badgeCount(3, 2)).toBe(5);
    expect(badgeCount(0, 0)).toBe(0);
    expect(badgeCount(-1, 4)).toBe(4);
  });
});
