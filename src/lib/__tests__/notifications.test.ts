import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetNotificationDebounceForTests,
  formatNotificationPreview,
  notifyWebbeeAttention,
  WEBBEE_NOTIFICATION_SOUND_URL,
} from '../notifications';

describe('Webbee notifications (sound + OS notification)', () => {
  const originalAudio = globalThis.Audio;
  const originalNotification = globalThis.Notification;
  let audioInstances: Array<{ src: string; play: ReturnType<typeof vi.fn>; currentTime: number; volume: number }>;
  let osNotifications: Array<{ title: string; body?: string }>;

  beforeEach(() => {
    _resetNotificationDebounceForTests();
    audioInstances = [];
    osNotifications = [];

    class FakeAudio {
      src: string;
      preload = '';
      volume = 1;
      currentTime = 0;
      play = vi.fn().mockResolvedValue(undefined);
      constructor(src = '') {
        this.src = src;
        audioInstances.push(this);
      }
    }

    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn().mockResolvedValue('granted');
      constructor(title: string, options?: NotificationOptions) {
        osNotifications.push({ title, body: options?.body });
      }
    }

    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('Notification', FakeNotification);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalAudio) globalThis.Audio = originalAudio;
    if (originalNotification) globalThis.Notification = originalNotification;
  });

  it('strips markdown syntax and truncates notification previews cleanly', () => {
    expect(formatNotificationPreview('**Hello** `world` ```js\nconst a = 1;\n``` #done')).toBe(
      'Hello world done'
    );
    const long = 'a'.repeat(160);
    const short = formatNotificationPreview(long, 40);
    expect(short.length).toBeLessThanOrEqual(40);
    expect(short.endsWith('…')).toBe(true);
  });

  it('plays canonical webbee-uh-oh-playful-soft.wav and sends OS notification when enabled', async () => {
    const res = await notifyWebbeeAttention({
      kind: 'reply',
      preview: 'Ready for your review!',
      settings: {
        notifications_desktop: true,
        notifications_sound: true,
        language: 'en',
      },
      isRu: false,
      force: true,
    });

    expect(res.soundPlayed).toBe(true);
    expect(res.osNotified).toBe(true);
    expect(audioInstances.some((a) => a.src === WEBBEE_NOTIFICATION_SOUND_URL)).toBe(true);
    expect(osNotifications).toHaveLength(1);
    expect(osNotifications[0].title).toBe('Webbee replied');
    expect(osNotifications[0].body).toContain('Ready for your review!');
  });

  it('respects notifications_sound=false and notifications_desktop=false independently', async () => {
    const soundOff = await notifyWebbeeAttention({
      kind: 'waiting',
      settings: {
        notifications_desktop: true,
        notifications_sound: false,
        language: 'en',
      },
      isRu: false,
      force: true,
    });

    expect(soundOff.soundPlayed).toBe(false);
    expect(soundOff.osNotified).toBe(true);
    expect(osNotifications[0].body).toBe('Waiting for your reply');

    const desktopOff = await notifyWebbeeAttention({
      kind: 'confirm',
      preview: 'git push',
      settings: {
        notifications_desktop: false,
        notifications_sound: true,
        language: 'ru',
      },
      isRu: true,
      force: true,
    });

    expect(desktopOff.soundPlayed).toBe(true);
    expect(desktopOff.osNotified).toBe(false);
    expect(osNotifications).toHaveLength(1);
  });
});
