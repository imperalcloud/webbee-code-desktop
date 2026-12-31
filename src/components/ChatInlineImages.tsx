import React, { useCallback, useEffect, useState } from 'react';
import { Download, Expand, Image as ImageIcon, Loader2, Sparkles } from 'lucide-react';
import { openExternalUrl } from '../lib/bridge';
import { createBusSignedUrl } from '../lib/files';
import type { DesktopFileItem } from '../lib/chatFilesPanel';
import {
  chatInlineImageToDesktopFile,
  resolveChatImageSrc,
  type ChatImagePlaceholderItem,
  type ChatInlineImageItem,
} from '../lib/chatImages';
import { tx } from '../lib/i18n';

export interface ChatInlineImagesProps {
  images: readonly ChatInlineImageItem[];
  onOpenViewer?: (file: DesktopFileItem) => void;
  onEditOrRegenerate?: (image: ChatInlineImageItem) => void;
}

interface SingleChatImageCardProps {
  image: ChatInlineImageItem;
  onOpenViewer?: (file: DesktopFileItem) => void;
  onEditOrRegenerate?: (image: ChatInlineImageItem) => void;
}

const SingleChatImageCard: React.FC<SingleChatImageCardProps> = ({
  image,
  onOpenViewer,
  onEditOrRegenerate,
}) => {
  const [src, setSrc] = useState<string | null>(() => image.url ?? null);
  const [loading, setLoading] = useState<boolean>(() => !image.url && Boolean(image.fileId));
  const [failed, setFailed] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [fallbackTried, setFallbackTried] = useState<boolean>(false);

  const imageUrl = image.url;
  const imageFileId = image.fileId;
  const imageMime = image.mime;

  useEffect(() => {
    let cancelled = false;
    setFallbackTried(false);
    if (imageUrl) {
      setSrc(imageUrl);
      setLoading(false);
      setFailed(false);
      return;
    }
    if (!imageFileId) {
      setLoading(false);
      setFailed(true);
      return;
    }
    setLoading(true);
    setFailed(false);
    void resolveChatImageSrc({ fileId: imageFileId, url: imageUrl, mime: imageMime }).then((resolved) => {
      if (cancelled) return;
      if (resolved) {
        setSrc(resolved);
        setFailed(false);
      } else {
        setFailed(true);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [imageUrl, imageFileId, imageMime]);

  const handleImgError = useCallback(() => {
    if (!fallbackTried && imageFileId) {
      setFallbackTried(true);
      setLoading(true);
      void resolveChatImageSrc(
        { fileId: imageFileId, url: undefined, mime: imageMime },
        { skipSignedUrl: true }
      ).then((resolved) => {
        if (resolved) {
          setSrc(resolved);
          setFailed(false);
        } else {
          setFailed(true);
        }
        setLoading(false);
      });
      return;
    }
    setFailed(true);
  }, [fallbackTried, imageFileId, imageMime]);

  const handleOpenFull = useCallback(() => {
    onOpenViewer?.(chatInlineImageToDesktopFile(image, src));
  }, [image, onOpenViewer, src]);

  const handleSave = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (saving) return;
      setSaving(true);
      try {
        if (image.fileId) {
          const signed = await createBusSignedUrl(image.fileId, 300);
          if (signed.ok && signed.url) {
            await openExternalUrl(signed.url);
            return;
          }
        }
        const downloadUrl = src || image.url;
        if (!downloadUrl) return;
        if (downloadUrl.startsWith('data:') || downloadUrl.startsWith('blob:')) {
          const a = document.createElement('a');
          a.href = downloadUrl;
          a.download = image.name || 'image.png';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return;
        }
        await openExternalUrl(downloadUrl);
      } finally {
        setSaving(false);
      }
    },
    [image.fileId, image.name, image.url, saving, src]
  );

  const handleRegenerate = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onEditOrRegenerate?.(image);
    },
    [image, onEditOrRegenerate]
  );

  return (
    <figure className="ws-4173-chat-img-card" data-testid="chat-inline-image-card">
      <button
        type="button"
        className="ws-4173-chat-img-trigger"
        data-testid="chat-inline-image-open"
        aria-label={`${tx('chatImages.view_full')}: ${image.name}`}
        title={tx('chatImages.view_full')}
        onClick={handleOpenFull}
      >
        {loading ? (
          <span className="ws-4173-chat-img-placeholder" data-testid="chat-inline-image-loading">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{tx('chatImages.loading')}</span>
          </span>
        ) : failed || !src ? (
          <span className="ws-4173-chat-img-placeholder" data-testid="chat-inline-image-error">
            <ImageIcon className="h-4 w-4" />
            <span className="truncate">{image.name}</span>
          </span>
        ) : (
          <img
            src={src}
            alt={image.alt || image.name}
            loading="lazy"
            className="ws-4173-chat-img-el"
            onError={handleImgError}
          />
        )}
      </button>

      <div className="ws-4173-chat-img-actions" role="toolbar" aria-label={tx('chatImages.actions_aria')}>
        <button
          type="button"
          className="ws-4173-chat-img-action-btn"
          data-testid="chat-inline-image-view-btn"
          title={tx('chatImages.view_full')}
          aria-label={tx('chatImages.view_full')}
          onClick={handleOpenFull}
        >
          <Expand className="h-3.5 w-3.5" />
          <span>{tx('chatImages.view_full')}</span>
        </button>

        <button
          type="button"
          className="ws-4173-chat-img-action-btn"
          data-testid="chat-inline-image-save-btn"
          title={tx('chatImages.save')}
          aria-label={tx('chatImages.save')}
          disabled={saving || (!src && !image.fileId)}
          onClick={(e) => void handleSave(e)}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          <span>{tx('chatImages.save')}</span>
        </button>

        {onEditOrRegenerate && (
          <button
            type="button"
            className="ws-4173-chat-img-action-btn ws-4173-chat-img-action-btn--primary"
            data-testid="chat-inline-image-edit-btn"
            title={tx('chatImages.edit_or_regenerate')}
            aria-label={tx('chatImages.edit_or_regenerate')}
            onClick={handleRegenerate}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{tx('chatImages.edit_or_regenerate')}</span>
          </button>
        )}
      </div>
    </figure>
  );
};

/**
 * Codex-style live render placeholder grid shown while `generate_image` is executing.
 * Supports multi-image requests (e.g. 3 cards simultaneously) and uses zero GPU blur/backdrop-filter.
 */
export interface ChatImagePlaceholdersProps {
  placeholders: readonly ChatImagePlaceholderItem[];
}

export const ChatImagePlaceholders: React.FC<ChatImagePlaceholdersProps> = ({ placeholders }) => {
  if (!placeholders || placeholders.length === 0) return null;
  const gridClass =
    placeholders.length === 1
      ? 'ws-4173-chat-img-grid ws-4173-chat-img-grid--single'
      : 'ws-4173-chat-img-grid ws-4173-chat-img-grid--multi';

  return (
    <div className={gridClass} data-testid="chat-image-placeholders" aria-busy="true">
      {placeholders.map((ph) => {
        const label =
          ph.total > 1
            ? tx('chatImages.rendering_count', { index: ph.index, total: ph.total })
            : tx('chatImages.rendering');
        return (
          <figure
            key={ph.id}
            className="ws-4173-chat-img-card ws-4173-chat-img-card--placeholder"
            data-testid="chat-image-placeholder-card"
          >
            <div className="ws-4173-chat-img-skeleton">
              <span className="ws-4173-chat-img-skeleton-badge">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{label}</span>
              </span>
              {ph.prompt && (
                <p className="ws-4173-chat-img-skeleton-prompt" title={ph.prompt}>
                  {ph.prompt}
                </p>
              )}
              <div className="ws-4173-chat-img-skeleton-bar" aria-hidden="true">
                <span className="ws-4173-chat-img-skeleton-bar-fill" />
              </div>
            </div>
          </figure>
        );
      })}
    </div>
  );
};

/**
 * Inline generated & attached image gallery rendered inside Desktop chat messages (#103).
 * Zero inline look classes (styleGuard clean): all styling lives in `workspace-4173.css`.
 */
export const ChatInlineImages: React.FC<ChatInlineImagesProps> = ({
  images,
  onOpenViewer,
  onEditOrRegenerate,
}) => {
  if (!images || images.length === 0) return null;
  const gridClass =
    images.length === 1
      ? 'ws-4173-chat-img-grid ws-4173-chat-img-grid--single'
      : 'ws-4173-chat-img-grid ws-4173-chat-img-grid--multi';

  return (
    <div className={gridClass} data-testid="chat-inline-images">
      {images.map((img) => (
        <SingleChatImageCard
          key={img.id}
          image={img}
          onOpenViewer={onOpenViewer}
          onEditOrRegenerate={onEditOrRegenerate}
        />
      ))}
    </div>
  );
};
