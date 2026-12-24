import { describe, expect, it } from 'vitest';
import type { SessionMetricsSnapshot } from '../sessionMetrics';
import {
  buildSocialCardFilename,
  buildSocialShareText,
  buildSocialShareUrls,
  computeCacheHitPercent,
} from '../socialShareCard';

const sampleMetrics: SessionMetricsSnapshot = {
  workedMs: 872_000,
  workedLabel: '14m 32s',
  steps: 42,
  tokensIn: 48_000,
  cache: 96_000,
  tokensOut: 18_200,
  totalTokens: 162_200,
  credits: 184.6,
  creditsLabel: '184.6',
  hasData: true,
};

describe('socialShareCard', () => {
  it('computes cache hit percentage cleanly', () => {
    expect(computeCacheHitPercent(sampleMetrics)).toBe(67);
    expect(
      computeCacheHitPercent({
        ...sampleMetrics,
        tokensIn: 0,
        cache: 0,
      })
    ).toBeNull();
  });

  it('builds localized share copy with or without task title', () => {
    const enWithTitle = buildSocialShareText({
      title: 'Workspace v4 polish',
      includeTitle: true,
      metrics: sampleMetrics,
      kind: 'agent',
      locale: 'en',
    });
    expect(enWithTitle).toContain('Workspace v4 polish');
    expect(enWithTitle).toContain('42 steps');
    expect(enWithTitle).toContain('184.6 credits');
    expect(enWithTitle).toContain('https://imperal.io');

    const ruNoTitle = buildSocialShareText({
      title: 'Secret Client Deal',
      includeTitle: false,
      metrics: sampleMetrics,
      kind: 'agent',
      locale: 'ru',
    });
    expect(ruNoTitle).not.toContain('Secret Client Deal');
    expect(ruNoTitle).toContain('42 шага');
    expect(ruNoTitle).toContain('184.6 кред.');

    const singleEn = buildSocialShareText({
      title: 'Quick fix',
      includeTitle: true,
      metrics: { ...sampleMetrics, steps: 1 },
      kind: 'agent',
      locale: 'en',
    });
    expect(singleEn).toContain('1 step');
    expect(singleEn).not.toContain('1 steps');

    const singleRu = buildSocialShareText({
      title: 'Быстрый фикс',
      includeTitle: true,
      metrics: { ...sampleMetrics, steps: 1 },
      kind: 'agent',
      locale: 'ru',
    });
    expect(singleRu).toContain('1 шаг');
    expect(singleRu).not.toContain('1 шагов');
  });

  it('builds valid intent URLs for X, LinkedIn, and Telegram', () => {
    const urls = buildSocialShareUrls('Shipped with Webbee https://imperal.io');
    expect(urls.x).toContain('twitter.com/intent/tweet?text=');
    expect(urls.linkedin).toContain('linkedin.com/feed/');
    expect(urls.telegram).toContain('t.me/share/url?');
  });

  it('produces safe PNG filenames', () => {
    expect(buildSocialCardFilename('Release v0.2.30 / macOS!')).toBe(
      'webbee-release-v0-2-30-macos-card.png'
    );
    expect(buildSocialCardFilename('')).toBe('webbee-session-card.png');
  });
});
