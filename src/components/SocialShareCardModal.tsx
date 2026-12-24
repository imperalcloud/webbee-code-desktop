import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Moon,
  Send,
  Share2,
  Sun,
  X,
} from 'lucide-react';
import { Button, Chip, IconButton } from '@imperal/ui-kit/controls';
import type { SessionMetricsSnapshot } from '../lib/sessionMetrics';
import {
  SOCIAL_CARD_HEIGHT,
  SOCIAL_CARD_WIDTH,
  buildSocialCardFilename,
  buildSocialShareText,
  buildSocialShareUrls,
  canvasToPngBlob,
  drawSocialShareCard,
  type SocialCardTheme,
  type SocialSessionKind,
  type SocialShareCardLabels,
} from '../lib/socialShareCard';
import { openExternalUrl } from '../lib/bridge';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';

export interface SocialShareCardModalProps {
  open: boolean;
  onClose: () => void;
  kind: SocialSessionKind;
  title: string;
  projectName?: string | null;
  metrics: SessionMetricsSnapshot;
}

type FeedbackKind = 'png_copied' | 'png_downloaded' | 'text_copied' | 'png_error' | null;

/**
 * Interactive preview and export modal for Webbee / Imperal Cloud Social Share Cards.
 * Defaults to the signature obsidian dark theme with warm gold credit accents and lets
 * the user switch Dark / Light live, toggle task title privacy, copy/download a crisp
 * 1200x630 PNG, or launch X / LinkedIn / Telegram with prefilled copy.
 */
export const SocialShareCardModal: React.FC<SocialShareCardModalProps> = ({
  open,
  onClose,
  kind,
  title,
  projectName,
  metrics,
}) => {
  const { locale } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cardTheme, setCardTheme] = useState<SocialCardTheme>('dark');
  const [includeTitle, setIncludeTitle] = useState<boolean>(true);
  const [feedback, setFeedback] = useState<FeedbackKind>(null);
  const [busyAction, setBusyAction] = useState<'copy_png' | 'download' | null>(null);

  useEffect(() => {
    if (!open) return;
    setCardTheme('dark');
    setIncludeTitle(Boolean(title?.trim()));
    setFeedback(null);
  }, [open, title]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2600);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const cardLabels = useMemo<SocialShareCardLabels>(
    () => ({
      brandSub: tx('socialCard.canvas.brand_sub'),
      sessionBadge:
        kind === 'agent'
          ? tx('socialCard.canvas.badge_agent')
          : tx('socialCard.canvas.badge_chat'),
      genericHeadline:
        kind === 'agent'
          ? tx('socialCard.canvas.generic_agent')
          : tx('socialCard.canvas.generic_chat'),
      tagline: tx('socialCard.canvas.tagline'),
      worked: tx('workspace.metrics.worked'),
      steps: tx('workspace.metrics.steps'),
      tokensIn: tx('workspace.metrics.tokens_in'),
      cache: tx('workspace.metrics.cache'),
      tokensOut: tx('workspace.metrics.tokens_out'),
      credits: tx('workspace.metrics.credits'),
      cachedPct: tx('socialCard.canvas.cached_pct'),
      ctaUrlLabel: tx('socialCard.canvas.cta_url'),
    }),
    [kind, locale]
  );

  const shareText = useMemo(
    () =>
      buildSocialShareText({
        title,
        includeTitle,
        metrics,
        kind,
        locale: locale === 'ru' ? 'ru' : 'en',
      }),
    [title, includeTitle, metrics, kind, locale]
  );

  const shareLinks = useMemo(() => buildSocialShareUrls(shareText), [shareText]);

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawSocialShareCard(canvas, {
      kind,
      title,
      projectName,
      includeTitle,
      metrics,
      theme: cardTheme,
      labels: cardLabels,
    });
  }, [kind, title, projectName, includeTitle, metrics, cardTheme, cardLabels]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(renderCanvas);
    return () => window.cancelAnimationFrame(frame);
  }, [open, renderCanvas]);

  const handleDownloadPng = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusyAction('download');
    try {
      renderCanvas();
      const blob = await canvasToPngBlob(canvas);
      const filename = buildSocialCardFilename(includeTitle ? title : '');
      const url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      if (blob) {
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      setFeedback('png_downloaded');
    } finally {
      setBusyAction(null);
    }
  }, [includeTitle, renderCanvas, title]);

  const handleCopyPng = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusyAction('copy_png');
    try {
      renderCanvas();
      const blob = await canvasToPngBlob(canvas);
      const ClipboardItemCtor = (
        window as unknown as { ClipboardItem?: typeof ClipboardItem }
      ).ClipboardItem;
      if (blob && ClipboardItemCtor && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
        setFeedback('png_copied');
      } else {
        setFeedback('png_error');
      }
    } catch {
      setFeedback('png_error');
    } finally {
      setBusyAction(null);
    }
  }, [renderCanvas]);

  const handleCopyText = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setFeedback('text_copied');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = shareText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setFeedback('text_copied');
      } finally {
        document.body.removeChild(ta);
      }
    }
  }, [shareText]);

  const handleOpenSocial = useCallback(
    (url: string) => {
      void openExternalUrl(url);
    },
    []
  );

  if (!open) return null;

  return createPortal(
    <div
      className="ws-social-backdrop"
      role="presentation"
      data-testid="social-share-card-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ws-social-modal-title"
        data-testid="social-share-card-modal"
        className="ws-social-dialog flex flex-col"
      >
        <div className="ws-social-header flex items-start justify-between gap-3 px-5 pt-4 pb-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="ws-social-modal-title"
              className="flex items-center gap-2 text-base font-semibold text-body leading-snug"
            >
              <Share2 className="h-4 w-4 shrink-0" />
              <span>{tx('socialCard.modal.title')}</span>
            </h2>
            <p className="mt-0.5 text-xs text-muted">{tx('socialCard.modal.subtitle')}</p>
          </div>
          <IconButton
            size="xs"
            label={tx('localAgentPane.close')}
            icon={<X className="h-4 w-4" />}
            onClick={onClose}
          />
        </div>

        <div className="ws-social-body flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex items-center gap-1.5"
              role="group"
              aria-label={tx('socialCard.modal.title')}
            >
              <Chip
                data-testid="social-card-theme-dark"
                selected={cardTheme === 'dark'}
                onClick={() => setCardTheme('dark')}
              >
                <span className="inline-flex items-center gap-1">
                  <Moon className="h-3 w-3 shrink-0" />
                  <span>{tx('socialCard.theme.dark')}</span>
                </span>
              </Chip>
              <Chip
                data-testid="social-card-theme-light"
                selected={cardTheme === 'light'}
                onClick={() => setCardTheme('light')}
              >
                <span className="inline-flex items-center gap-1">
                  <Sun className="h-3 w-3 shrink-0" />
                  <span>{tx('socialCard.theme.light')}</span>
                </span>
              </Chip>
            </div>

            {Boolean(title?.trim()) && (
              <Chip
                data-testid="social-card-toggle-title"
                selected={includeTitle}
                onClick={() => setIncludeTitle((v) => !v)}
              >
                <span className="inline-flex items-center gap-1">
                  {includeTitle ? (
                    <Eye className="h-3 w-3 shrink-0" />
                  ) : (
                    <EyeOff className="h-3 w-3 shrink-0" />
                  )}
                  <span>{tx('socialCard.toggle.include_title')}</span>
                </span>
              </Chip>
            )}
          </div>

          <div
            className="ws-social-preview-frame"
            data-testid="social-card-preview-frame"
            data-card-theme={cardTheme}
          >
            <canvas
              ref={canvasRef}
              width={SOCIAL_CARD_WIDTH}
              height={SOCIAL_CARD_HEIGHT}
              className="ws-social-canvas"
              aria-label={tx('socialCard.modal.title')}
            />
          </div>

          <div className="ws-social-caption-box px-3 py-2 text-xs text-muted">
            {shareText}
          </div>

          {feedback === 'png_error' && (
            <div role="status" className="text-xs text-muted">
              {tx('socialCard.error.clipboard_image')}
            </div>
          )}
        </div>

        <div className="ws-social-footer flex flex-wrap items-center justify-between gap-2 px-5 py-3 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-2xs font-medium text-muted mr-1">
              {tx('socialCard.action.share_label')}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="social-share-x-btn"
              onClick={() => handleOpenSocial(shareLinks.x)}
              leading={<ExternalLink className="h-3.5 w-3.5" />}
            >
              {tx('socialCard.action.share_x')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="social-share-linkedin-btn"
              onClick={() => handleOpenSocial(shareLinks.linkedin)}
              leading={<ExternalLink className="h-3.5 w-3.5" />}
            >
              {tx('socialCard.action.share_linkedin')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="social-share-telegram-btn"
              onClick={() => handleOpenSocial(shareLinks.telegram)}
              leading={<Send className="h-3.5 w-3.5" />}
            >
              {tx('socialCard.action.share_telegram')}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="social-copy-text-btn"
              onClick={() => void handleCopyText()}
              leading={
                feedback === 'text_copied' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )
              }
            >
              {feedback === 'text_copied'
                ? tx('socialCard.action.copied_text')
                : tx('socialCard.action.copy_text')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="social-copy-png-btn"
              disabled={busyAction !== null}
              onClick={() => void handleCopyPng()}
              leading={
                feedback === 'png_copied' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )
              }
            >
              {feedback === 'png_copied'
                ? tx('socialCard.action.copied_png')
                : tx('socialCard.action.copy_png')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="primary"
              data-testid="social-download-png-btn"
              disabled={busyAction !== null}
              onClick={() => void handleDownloadPng()}
              leading={
                feedback === 'png_downloaded' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )
              }
            >
              {feedback === 'png_downloaded'
                ? tx('socialCard.action.downloaded_png')
                : tx('socialCard.action.download_png')}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
