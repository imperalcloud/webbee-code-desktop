import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetNotificationDebounceForTests,
  consumePendingNotificationTarget,
  formatNotificationPreview,
  notifyWebbeeAttention,
  WEBBEE_NOTIFICATION_CLICK_EVENT,
  WEBBEE_NOTIFICATION_ICON_URL,
  WEBBEE_NOTIFICATION_SOUND_URL,
  type NotificationClickTarget,
} from '../notifications';

describe('Webbee notifications (sound + OS notification)', () => {
  const originalAudio = globalThis.Audio;
  const originalNotification = globalThis.Notification;
  let audioInstances: Array<{ src: string; play: ReturnType<typeof vi.fn>; currentTime: number; volume: number }>;
  let osNotifications: Array<{
    title: string;
    body?: string;
    icon?: string;
    badge?: string;
    onclick: (() => void) | null;
    close: ReturnType<typeof vi.fn>;
  }>;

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
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options?: NotificationOptions) {
        const record = {
          title,
          body: options?.body,
          icon: options?.icon,
          badge: options?.badge,
          onclick: null as (() => void) | null,
          close: this.close,
        };
        Object.defineProperty(this, 'onclick', {
          get: () => record.onclick,
          set: (fn: (() => void) | null) => {
            record.onclick = fn;
          },
        });
        osNotifications.push(record);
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
      force: true,
    });

    expect(desktopOff.soundPlayed).toBe(true);
    expect(desktopOff.osNotified).toBe(false);
    expect(osNotifications).toHaveLength(1);
  });

  it('attaches the Webbee icon and dispatches conversation/agent navigation on click', async () => {
    const bus = new EventTarget();
    const fakeWindow = {
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
      dispatchEvent: bus.dispatchEvent.bind(bus),
      focus: vi.fn(),
    };
    vi.stubGlobal('window', fakeWindow);

    const received: NotificationClickTarget[] = [];
    const onClickEvent = (evt: Event) => {
      received.push((evt as CustomEvent<NotificationClickTarget>).detail);
    };
    fakeWindow.addEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onClickEvent);
    try {
      const res = await notifyWebbeeAttention({
        kind: 'reply',
        preview: 'Deployment finished',
        conversationId: 'conv_abc123',
        settings: {
          notifications_desktop: true,
          notifications_sound: false,
          language: 'en',
        },
        force: true,
      });

      expect(res.osNotified).toBe(true);
      expect(osNotifications).toHaveLength(1);
      expect(osNotifications[0].icon).toBe(WEBBEE_NOTIFICATION_ICON_URL);
      expect(osNotifications[0].badge).toBe(WEBBEE_NOTIFICATION_ICON_URL);
      expect(typeof osNotifications[0].onclick).toBe('function');

      osNotifications[0].onclick?.();
      expect(osNotifications[0].close).toHaveBeenCalledTimes(1);
      expect(fakeWindow.focus).toHaveBeenCalledTimes(1);
      expect(received).toEqual([
        {
          conversation_id: 'conv_abc123',
          agent_id: null,
          kind: 'reply',
        },
      ]);
      expect(consumePendingNotificationTarget()).toEqual({
        conversation_id: 'conv_abc123',
        agent_id: null,
        kind: 'reply',
      });
      expect(consumePendingNotificationTarget()).toBeNull();
    } finally {
      fakeWindow.removeEventListener(WEBBEE_NOTIFICATION_CLICK_EVENT, onClickEvent);
    }
  });

  it('ships canonical Webbee v2 brand icons for web notifications, desktop bundles, and Linux shortcuts (never legacy logo)', () => {
    const repoRoot = resolve(process.cwd());
    const sha12 = (rel: string) => {
      const raw = readFileSync(resolve(repoRoot, rel));
      // Normalize CRLF -> LF for text SVG assets so Windows checkouts with core.autocrlf=true match canonical LF hashes.
      const normalized = rel.endsWith('.svg')
        ? Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
        : raw;
      return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
    };

    // Canonical Webbee v2 notification & bundle assets (rejects legacy pre-v2 hashes)
    const legacyHashes = new Set(['34e994bcd5ef', '161042c1a52d', '67b6d3353209', '4b5a6882e22c']);
    const canonicalAssets: Record<string, string> = {
      'public/icons/webbee.png': 'a675551f7df7',
      'public/icons/webbee.svg': '93aabc40be2e',
      'src-tauri/icons/32x32.png': 'b883ef7a6972',
      'src-tauri/icons/128x128.png': '64889decefec',
      'src-tauri/icons/128x128@2x.png': 'e1d343bc0433',
      'src-tauri/icons/icon.png': '74feee5ecda2',
      'src-tauri/icons/icon.ico': 'a90d86261750',
      'src-tauri/icons/icon.icns': 'a778edd277b3',
    };

    for (const [relPath, expectedPrefix] of Object.entries(canonicalAssets)) {
      const actual = sha12(relPath);
      expect(legacyHashes.has(actual), `${relPath} must not contain legacy Webbee logo`).toBe(false);
      expect(actual, `${relPath} must match canonical Webbee v2 asset`).toBe(expectedPrefix);
    }

    const svgText = readFileSync(resolve(repoRoot, 'public/icons/webbee.svg'), 'utf8');
    expect(svgText).toContain('<svg');
    expect(svgText).not.toContain('data:image/png;base64');

    const indexHtml = readFileSync(resolve(repoRoot, 'index.html'), 'utf8');
    expect(indexHtml).toContain('href="/icons/webbee.svg"');
    expect(indexHtml).toContain('href="/icons/webbee.png"');
    expect(WEBBEE_NOTIFICATION_ICON_URL).toBe('/icons/webbee.png');
  });
});
