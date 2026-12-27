/**
 * Social Share Card generator for Webbee / Imperal Cloud session metrics.
 *
 * Produces a 1200x630 (OpenGraph / X / LinkedIn / Telegram optimal 1.91:1)
 * promotional PNG card via HTML5 Canvas 2D — zero external image fetches so
 * canvas export (`toBlob` / `toDataURL`) never taints in Tauri WebViews or browsers.
 *
 * Themes:
 *  - `dark` (default): obsidian canvas with warm gold credit highlights
 *  - `light`: alabaster canvas with champagne-gold highlights
 */

import type { SessionMetricsSnapshot } from './sessionMetrics';
import { formatCompactTokens } from './sessionMetrics';

export type SocialCardTheme = 'dark' | 'light';
export type SocialSessionKind = 'agent' | 'chat';

export const SOCIAL_CARD_WIDTH = 1200;
export const SOCIAL_CARD_HEIGHT = 630;
export const SOCIAL_SHARE_BRAND_URL = 'https://imperal.io';

export interface SocialShareCardLabels {
  brandSub: string;
  sessionBadge: string;
  genericHeadline: string;
  tagline: string;
  worked: string;
  steps: string;
  tokensIn: string;
  cache: string;
  tokensOut: string;
  credits: string;
  cachedPct: string;
  ctaUrlLabel: string;
}

export interface SocialShareCardData {
  kind: SocialSessionKind;
  title: string;
  projectName?: string | null;
  includeTitle: boolean;
  metrics: SessionMetricsSnapshot;
  theme: SocialCardTheme;
  labels: SocialShareCardLabels;
}

export interface SocialShareLinks {
  x: string;
  linkedin: string;
  telegram: string;
}

export interface SocialShareTextInput {
  title: string;
  includeTitle: boolean;
  metrics: SessionMetricsSnapshot;
  kind: SocialSessionKind;
  locale: 'en' | 'ru';
}

/** Cache hit ratio percentage (1..99), or null when there are no cached tokens. */
export function computeCacheHitPercent(metrics: SessionMetricsSnapshot): number | null {
  const denom = Math.max(0, metrics.tokensIn) + Math.max(0, metrics.cache);
  if (denom <= 0 || metrics.cache <= 0) return null;
  return Math.min(99, Math.max(1, Math.round((metrics.cache / denom) * 100)));
}

function formatStepsLabel(steps: number, locale: 'en' | 'ru'): string {
  const n = Math.max(0, Math.trunc(steps));
  if (locale === 'ru') {
    const mod10 = n % 10;
    const mod100 = n % 100;
    const word =
      mod10 === 1 && mod100 !== 11
        ? 'шаг'
        : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
          ? 'шага'
          : 'шагов';
    return `${n} ${word}`;
  }
  return n === 1 ? '1 step' : `${n} steps`;
}

/** Builds a ready-to-paste social media caption with real session results. */
export function buildSocialShareText(input: SocialShareTextInput): string {
  const { title, includeTitle, metrics, kind, locale } = input;
  const safeTitle = typeof title === 'string' ? title : '';
  const cleanTitle = includeTitle ? safeTitle.trim() : '';
  const cacheHit = computeCacheHitPercent(metrics);
  const totalTok = formatCompactTokens(metrics.totalTokens);

  if (locale === 'ru') {
    const header = cleanTitle
      ? `🐝 Закрыл задачу с Webbee: «${cleanTitle}»`
      : kind === 'agent'
        ? '🐝 Автономная сессия агента в Webbee / Imperal Cloud'
        : '🐝 Рабочая сессия в Webbee / Imperal Cloud';
    const parts = [
      `⏱ ${metrics.workedLabel}`,
      `⚡ ${formatStepsLabel(metrics.steps, 'ru')}`,
      `🪙 ${metrics.creditsLabel} кред.`,
      metrics.totalTokens > 0 ? `📊 ${totalTok} токенов` : null,
      cacheHit ? `♻️ ${cacheHit}% кэш` : null,
    ].filter(Boolean);
    return `${header}\n${parts.join(' · ')}\n\nПопробуй AI-агента на ${SOCIAL_SHARE_BRAND_URL}`;
  }

  const header = cleanTitle
    ? `🐝 Shipped with Webbee: "${cleanTitle}"`
    : kind === 'agent'
      ? '🐝 Autonomous AI agent run on Webbee / Imperal Cloud'
      : '🐝 Powered by Webbee / Imperal Cloud';
  const parts = [
    `⏱ ${metrics.workedLabel}`,
    `⚡ ${formatStepsLabel(metrics.steps, 'en')}`,
    `🪙 ${metrics.creditsLabel} credits`,
    metrics.totalTokens > 0 ? `📊 ${totalTok} tokens` : null,
    cacheHit ? `♻️ ${cacheHit}% cache hit` : null,
  ].filter(Boolean);
  return `${header}\n${parts.join(' · ')}\n\nBuild faster with your AI brain extension: ${SOCIAL_SHARE_BRAND_URL}`;
}

/** Builds direct share intent URLs for X, LinkedIn, and Telegram. */
export function buildSocialShareUrls(text: string): SocialShareLinks {
  const encodedText = encodeURIComponent(text);
  const encodedUrl = encodeURIComponent(SOCIAL_SHARE_BRAND_URL);
  return {
    x: `https://twitter.com/intent/tweet?text=${encodedText}`,
    linkedin: `https://www.linkedin.com/feed/?shareActive=true&text=${encodedText}`,
    telegram: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
  };
}

/** Produces a clean, filesystem-safe PNG download filename. */
export function buildSocialCardFilename(title: string): string {
  const slug = (typeof title === 'string' ? title : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug ? `webbee-${slug}-card.png` : 'webbee-session-card.png';
}

interface ThemePalette {
  bgStart: string;
  bgEnd: string;
  glowGold: string;
  glowSecondary: string;
  gridDot: string;
  cardBg: string;
  cardBorder: string;
  heroBgStart: string;
  heroBgEnd: string;
  heroBorder: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  goldBright: string;
  goldSoftBg: string;
  goldSoftBorder: string;
  divider: string;
  ctaBg: string;
  ctaText: string;
}

const DARK_PALETTE: ThemePalette = {
  bgStart: '#0b0c10',
  bgEnd: '#12141c',
  glowGold: 'rgba(244, 196, 78, 0.16)',
  glowSecondary: 'rgba(139, 152, 255, 0.10)',
  gridDot: 'rgba(255, 255, 255, 0.045)',
  cardBg: 'rgba(255, 255, 255, 0.042)',
  cardBorder: 'rgba(255, 255, 255, 0.09)',
  heroBgStart: 'rgba(244, 196, 78, 0.15)',
  heroBgEnd: 'rgba(244, 196, 78, 0.04)',
  heroBorder: 'rgba(244, 196, 78, 0.38)',
  badgeBg: 'rgba(255, 255, 255, 0.06)',
  badgeBorder: 'rgba(255, 255, 255, 0.12)',
  badgeText: '#e6e8ef',
  textPrimary: '#f7f8fb',
  textSecondary: '#b7bccb',
  textMuted: '#868d9f',
  gold: '#f4c44e',
  goldBright: '#ffd978',
  goldSoftBg: 'rgba(244, 196, 78, 0.14)',
  goldSoftBorder: 'rgba(244, 196, 78, 0.34)',
  divider: 'rgba(255, 255, 255, 0.09)',
  ctaBg: 'rgba(244, 196, 78, 0.16)',
  ctaText: '#ffd978',
};

const LIGHT_PALETTE: ThemePalette = {
  bgStart: '#fbfaf7',
  bgEnd: '#f1efe8',
  glowGold: 'rgba(217, 155, 38, 0.16)',
  glowSecondary: 'rgba(79, 98, 212, 0.07)',
  gridDot: 'rgba(18, 20, 28, 0.055)',
  cardBg: 'rgba(255, 255, 255, 0.84)',
  cardBorder: 'rgba(18, 20, 28, 0.09)',
  heroBgStart: 'rgba(244, 196, 78, 0.20)',
  heroBgEnd: 'rgba(255, 250, 236, 0.92)',
  heroBorder: 'rgba(191, 132, 18, 0.38)',
  badgeBg: 'rgba(18, 20, 28, 0.05)',
  badgeBorder: 'rgba(18, 20, 28, 0.11)',
  badgeText: '#232632',
  textPrimary: '#13151d',
  textSecondary: '#474c5c',
  textMuted: '#6d7385',
  gold: '#b87609',
  goldBright: '#965d03',
  goldSoftBg: 'rgba(217, 155, 38, 0.14)',
  goldSoftBorder: 'rgba(184, 118, 9, 0.32)',
  divider: 'rgba(18, 20, 28, 0.09)',
  ctaBg: '#161822',
  ctaText: '#f7d370',
};

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif';

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawHexEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  palette: ThemePalette
) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const angle = ((60 * i - 30) * Math.PI) / 180;
    const px = cx + radius * Math.cos(angle);
    const py = cy + radius * Math.sin(angle);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  const grad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
  grad.addColorStop(0, '#ffd978');
  grad.addColorStop(1, '#d49017');
  ctx.fillStyle = grad;
  ctx.fill();

  // Inner stylized W / honeycomb spark
  ctx.strokeStyle = '#121319';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - radius * 0.44, cy - radius * 0.2);
  ctx.lineTo(cx - radius * 0.22, cy + radius * 0.28);
  ctx.lineTo(cx, cy - radius * 0.1);
  ctx.lineTo(cx + radius * 0.22, cy + radius * 0.28);
  ctx.lineTo(cx + radius * 0.44, cy - radius * 0.2);
  ctx.stroke();

  // Subtle outer glow ring
  ctx.strokeStyle = palette.goldSoftBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawCoinEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  palette: ThemePalette
) {
  ctx.save();
  const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  grad.addColorStop(0, '#ffe18c');
  grad.addColorStop(1, '#cf8b14');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.72, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(18, 20, 28, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.fillStyle = '#151720';
  ctx.font = `700 ${Math.round(r * 0.95)}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('C', cx, cy + 1);
  ctx.restore();
  void palette;
}

function wrapHeadline(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length === maxLines) {
          let last = lines[maxLines - 1];
          while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
            last = last.slice(0, -1).trimEnd();
          }
          lines[maxLines - 1] = `${last}…`;
          return lines;
        }
      }
      current = word;
    }
  }
  if (current) {
    if (lines.length === maxLines) {
      let last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
        last = last.slice(0, -1).trimEnd();
      }
      lines[maxLines - 1] = `${last}…`;
    } else {
      lines.push(current);
    }
  }
  return lines.slice(0, maxLines);
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bg: string,
  border: string,
  textColor: string,
  fontSize = 15,
  alignRight = false
): number {
  ctx.save();
  ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
  const tw = ctx.measureText(text).width;
  const padX = 16;
  const w = tw + padX * 2;
  const h = 34;
  const left = alignRight ? x - w : x;

  fillRoundedRect(ctx, left, y, w, h, 999);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + padX, y + h / 2 + 0.5);
  ctx.restore();
  return w;
}

/**
 * Draws the 1200x630 promotional Social Share Card onto the provided canvas.
 */
export function drawSocialShareCard(
  canvas: HTMLCanvasElement,
  data: SocialShareCardData
): void {
  canvas.width = SOCIAL_CARD_WIDTH;
  canvas.height = SOCIAL_CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const p = data.theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
  const W = SOCIAL_CARD_WIDTH;
  const H = SOCIAL_CARD_HEIGHT;
  const PAD = 56;

  // 1. Background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, p.bgStart);
  bgGrad.addColorStop(1, p.bgEnd);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // 2. Ambient radial glows
  const glow1 = ctx.createRadialGradient(W - 140, 90, 20, W - 140, 90, 520);
  glow1.addColorStop(0, p.glowGold);
  glow1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);

  const glow2 = ctx.createRadialGradient(130, H - 60, 10, 130, H - 60, 460);
  glow2.addColorStop(0, p.glowSecondary);
  glow2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  // 3. Subtle architectural dot grid
  ctx.fillStyle = p.gridDot;
  for (let gx = 32; gx < W; gx += 32) {
    for (let gy = 32; gy < H; gy += 32) {
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }
  }

  // Outer frame accent hairline
  fillRoundedRect(ctx, 18, 18, W - 36, H - 36, 28);
  ctx.strokeStyle = p.divider;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 4. Header Row: Brand emblem + title (left) & session/project pills (right)
  drawHexEmblem(ctx, PAD + 22, PAD + 20, 22, p);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 22px ${FONT_STACK}`;
  ctx.fillText('Webbee', PAD + 56, PAD + 18);

  ctx.fillStyle = p.textMuted;
  ctx.font = `600 12px ${FONT_STACK}`;
  ctx.fillText(data.labels.brandSub.toUpperCase(), PAD + 56, PAD + 36);

  let rightCursor = W - PAD;
  const badgeW = drawPill(
    ctx,
    rightCursor,
    PAD + 3,
    data.labels.sessionBadge,
    p.goldSoftBg,
    p.goldSoftBorder,
    p.goldBright,
    14,
    true
  );
  rightCursor -= badgeW + 10;

  if (data.includeTitle && data.projectName?.trim()) {
    const trimmedProj =
      data.projectName.trim().length > 26
        ? `${data.projectName.trim().slice(0, 25)}…`
        : data.projectName.trim();
    drawPill(
      ctx,
      rightCursor,
      PAD + 3,
      trimmedProj,
      p.badgeBg,
      p.badgeBorder,
      p.badgeText,
      14,
      true
    );
  }

  // 5. Hero Headline
  const safeHeadlineTitle = typeof data.title === 'string' ? data.title.trim() : '';
  const headlineText =
    data.includeTitle && safeHeadlineTitle ? safeHeadlineTitle : data.labels.genericHeadline;
  ctx.fillStyle = p.textPrimary;
  ctx.font = `700 42px ${FONT_STACK}`;
  const headlineLines = wrapHeadline(ctx, headlineText, W - PAD * 2, 2);
  let headlineY = PAD + 108;
  for (const line of headlineLines) {
    ctx.fillText(line, PAD, headlineY);
    headlineY += 50;
  }

  ctx.fillStyle = p.textSecondary;
  ctx.font = `400 18px ${FONT_STACK}`;
  ctx.fillText(data.labels.tagline, PAD, headlineY + 2);

  // 6. Main Metrics Showcase (Hero Credits Tile on left + 5-stat grid on right)
  const gridTop = 294;
  const gridHeight = 232;
  const heroWidth = 340;
  const gap = 16;

  // Hero Credits Card
  fillRoundedRect(ctx, PAD, gridTop, heroWidth, gridHeight, 22);
  const heroGrad = ctx.createLinearGradient(PAD, gridTop, PAD + heroWidth, gridTop + gridHeight);
  heroGrad.addColorStop(0, p.heroBgStart);
  heroGrad.addColorStop(1, p.heroBgEnd);
  ctx.fillStyle = heroGrad;
  ctx.fill();
  ctx.strokeStyle = p.heroBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  drawCoinEmblem(ctx, PAD + 36, gridTop + 38, 16, p);
  ctx.fillStyle = p.gold;
  ctx.font = `600 15px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(data.labels.credits.toUpperCase(), PAD + 62, gridTop + 39);

  ctx.fillStyle = p.goldBright;
  ctx.font = `800 62px ${FONT_STACK}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(data.metrics.creditsLabel, PAD + 24, gridTop + 138);

  const cacheHit = computeCacheHitPercent(data.metrics);
  if (cacheHit !== null) {
    drawPill(
      ctx,
      PAD + 24,
      gridTop + gridHeight - 56,
      data.labels.cachedPct.replace('{pct}', String(cacheHit)),
      p.goldSoftBg,
      p.goldSoftBorder,
      p.goldBright,
      14,
      false
    );
  } else {
    ctx.fillStyle = p.textMuted;
    ctx.font = `500 15px ${FONT_STACK}`;
    ctx.fillText(data.labels.ctaUrlLabel, PAD + 24, gridTop + gridHeight - 30);
  }

  // Right metrics grid (2 rows: top 2 wide tiles Worked & Steps, bottom 3 token tiles In / Cache / Out)
  const rightX = PAD + heroWidth + gap;
  const rightW = W - PAD - rightX;
  const row1H = 112;
  const row2H = gridHeight - row1H - gap;

  const topStats = [
    { label: data.labels.worked, value: data.metrics.workedLabel },
    { label: data.labels.steps, value: String(data.metrics.steps) },
  ];
  const topTileW = (rightW - gap) / 2;
  topStats.forEach((stat, idx) => {
    const tx = rightX + idx * (topTileW + gap);
    fillRoundedRect(ctx, tx, gridTop, topTileW, row1H, 18);
    ctx.fillStyle = p.cardBg;
    ctx.fill();
    ctx.strokeStyle = p.cardBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = p.textMuted;
    ctx.font = `600 13px ${FONT_STACK}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(stat.label.toUpperCase(), tx + 22, gridTop + 36);

    ctx.fillStyle = p.textPrimary;
    ctx.font = `700 36px ${FONT_STACK}`;
    ctx.fillText(stat.value, tx + 22, gridTop + 86);
  });

  const bottomStats = [
    { label: data.labels.tokensIn, value: formatCompactTokens(data.metrics.tokensIn) },
    { label: data.labels.cache, value: formatCompactTokens(data.metrics.cache) },
    { label: data.labels.tokensOut, value: formatCompactTokens(data.metrics.tokensOut) },
  ];
  const botTileW = (rightW - gap * 2) / 3;
  const row2Y = gridTop + row1H + gap;
  bottomStats.forEach((stat, idx) => {
    const tx = rightX + idx * (botTileW + gap);
    fillRoundedRect(ctx, tx, row2Y, botTileW, row2H, 18);
    ctx.fillStyle = p.cardBg;
    ctx.fill();
    ctx.strokeStyle = p.cardBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = p.textMuted;
    ctx.font = `600 12px ${FONT_STACK}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(stat.label.toUpperCase(), tx + 20, row2Y + 34);

    ctx.fillStyle = p.textPrimary;
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillText(stat.value, tx + 20, row2Y + 80);
  });

  // 7. Footer bar
  const footerY = H - 56;
  ctx.beginPath();
  ctx.moveTo(PAD, footerY - 24);
  ctx.lineTo(W - PAD, footerY - 24);
  ctx.strokeStyle = p.divider;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = p.textMuted;
  ctx.font = `500 15px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Imperal Cloud · ICNLI AI Cloud OS', PAD, footerY + 2);

  drawPill(
    ctx,
    W - PAD,
    footerY - 15,
    data.labels.ctaUrlLabel,
    p.ctaBg,
    p.goldSoftBorder,
    p.ctaText,
    14,
    true
  );
}

/** Converts a rendered social card canvas into a PNG Blob. */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } else {
      resolve(null);
    }
  });
}
