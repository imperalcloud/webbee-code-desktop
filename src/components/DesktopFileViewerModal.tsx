import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  Loader2,
  Pencil,
  Save,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { invokeCommand, isTauriEnvironment, openExternalUrl } from '../lib/bridge';
import { createBusSignedUrl, getBusFileContent } from '../lib/files';
import { resolveChatAudioSrc } from '../lib/chatAudio';
import {
  decodeBase64Utf8,
  formatDesktopFileSize,
  isEditableDesktopFile,
  sanitizeEmbedFileUrl,
  type DesktopFileItem,
} from '../lib/chatFilesPanel';
import { UiMarkdown } from '../lib/ui-helpers';
import { tx } from '../lib/i18n';

export interface DesktopFileViewerModalProps {
  file: DesktopFileItem | null;
  onClose: () => void;
  /** Optional callback invoked after a local workspace file is saved. */
  onSaved?: (file: DesktopFileItem, nextContent: string) => void;
  /** Optional quick action to ask Webbee to edit/regenerate this file or image in the chat. */
  onAskWebbeeToEdit?: (file: DesktopFileItem) => void;
}

interface FsReadResult {
  path: string;
  rel_path: string;
  content: string;
  size: number;
  line_count: number;
  is_binary: boolean;
  truncated: boolean;
  language?: string;
}

function kindIcon(kind: DesktopFileItem['kind']): React.ReactNode {
  switch (kind) {
    case 'pdf':
      return <FileText className="h-4 w-4 shrink-0" />;
    case 'image':
      return <FileImage className="h-4 w-4 shrink-0" />;
    case 'audio':
      return <FileAudio className="h-4 w-4 shrink-0" />;
    case 'markdown':
      return <FileText className="h-4 w-4 shrink-0" />;
    case 'code':
      return <FileCode className="h-4 w-4 shrink-0" />;
    default:
      return <FileText className="h-4 w-4 shrink-0" />;
  }
}

/**
 * Built-in lightweight File Viewer & Editor for Webbee Desktop (#101).
 * Supports PDF, Images, Markdown (preview/edit), Code & Text (view/edit/save),
 * and Binary files with zero external editor required.
 */
export const DesktopFileViewerModal: React.FC<DesktopFileViewerModalProps> = ({
  file,
  onClose,
  onSaved,
  onAskWebbeeToEdit,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copied, setCopied] = useState(false);
  const [imageZoomed, setImageZoomed] = useState(false);

  const canEdit = useMemo(() => (file ? isEditableDesktopFile(file) : false), [file]);
  const isDirty = canEdit && content !== originalContent;
  const lineCount = useMemo(() => (content ? content.split('\n').length : 0), [content]);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent('');
    setOriginalContent('');
    setEmbedUrl(null);
    setTruncated(false);
    setSavedNotice(false);
    setCopied(false);
    setImageZoomed(false);
    setMode(file.kind === 'markdown' ? 'preview' : isEditableDesktopFile(file) ? 'edit' : 'preview');

    async function load() {
      if (!file) return;
      try {
        // 1. Inline text already available in memory
        if (typeof file.inlineText === 'string') {
          if (cancelled) return;
          setContent(file.inlineText);
          setOriginalContent(file.inlineText);
          setLoading(false);
          return;
        }

        // 2. Local workspace file via Tauri fs_read_file
        if (file.source === 'workspace' && file.workspaceRoot && file.relPath && isTauriEnvironment()) {
          const res = await invokeCommand<FsReadResult>('fs_read_file', {
            workspace_root: file.workspaceRoot,
            rel_path: file.relPath,
          });
          if (cancelled) return;
          if (res.is_binary) {
            if (file.url) {
              setEmbedUrl(sanitizeEmbedFileUrl(file.url));
            }
          } else {
            setContent(res.content || '');
            setOriginalContent(res.content || '');
            setTruncated(Boolean(res.truncated));
          }
          setLoading(false);
          return;
        }

        // 3. Unified File Bus file (generated Webbee PDF, image, audio, report, attachment)
        if (file.fileId) {
          if (file.kind === 'audio') {
            const audioUrl = await resolveChatAudioSrc({
              fileId: file.fileId,
              url: file.url,
              mime: file.mime,
            });
            if (cancelled) return;
            if (audioUrl) {
              setEmbedUrl(audioUrl);
              setLoading(false);
              return;
            }
            setError(tx('chatAudio.error'));
            setLoading(false);
            return;
          }

          if (file.kind === 'pdf' || file.kind === 'image') {
            // Prefer authenticated /v1/files/{id}/content bytes -> reusable data URL
            // so images and PDFs never fail with 410 when reopened (signed links are one-time nonces).
            const raw = await getBusFileContent(file.fileId);
            if (cancelled) return;
            if (raw.ok && raw.data_base64) {
              const fallbackMime =
                raw.mime ||
                file.mime ||
                (file.kind === 'pdf' ? 'application/pdf' : 'image/png');
              setEmbedUrl(
                sanitizeEmbedFileUrl(`data:${fallbackMime};base64,${raw.data_base64}`)
              );
              setLoading(false);
              return;
            }
            const signed = await createBusSignedUrl(file.fileId, 600);
            if (cancelled) return;
            const safeSigned = sanitizeEmbedFileUrl(signed.ok ? signed.url : null);
            if (safeSigned) {
              setEmbedUrl(safeSigned);
              setLoading(false);
              return;
            }
            setError(raw.error || signed.error || tx('fileViewer.load_failed'));
            setLoading(false);
            return;
          }

          if (file.kind === 'markdown' || file.kind === 'code' || file.kind === 'text') {
            const raw = await getBusFileContent(file.fileId);
            if (cancelled) return;
            if (raw.ok && raw.data_base64) {
              const decoded = decodeBase64Utf8(raw.data_base64);
              setContent(decoded);
              setOriginalContent(decoded);
              setLoading(false);
              return;
            }
            // Fallback to signed URL when content endpoint is unavailable
            const signed = await createBusSignedUrl(file.fileId, 600);
            if (cancelled) return;
            const safeSigned = sanitizeEmbedFileUrl(signed.ok ? signed.url : null);
            if (safeSigned) {
              setEmbedUrl(safeSigned);
              setLoading(false);
              return;
            }
            setError(raw.error || signed.error || tx('fileViewer.load_failed'));
            setLoading(false);
            return;
          }

          // Binary file on File Bus -> signed URL for download/open
          const signed = await createBusSignedUrl(file.fileId, 600);
          if (cancelled) return;
          if (signed.ok && signed.url) {
            setEmbedUrl(sanitizeEmbedFileUrl(signed.url));
          } else {
            setError(signed.error || tx('fileViewer.load_failed'));
          }
          setLoading(false);
          return;
        }

        // 4. Direct URL fallback (e.g. generated image URL or signed link)
        if (file.url) {
          const safe = sanitizeEmbedFileUrl(file.url);
          if (safe) {
            setEmbedUrl(safe);
            setLoading(false);
            return;
          }
        }

        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [file]);

  const handleSave = useCallback(async () => {
    if (!file || !canEdit || !file.workspaceRoot || !file.relPath || saving) return;
    setSaving(true);
    setError(null);
    try {
      await invokeCommand('fs_write_file', {
        workspace_root: file.workspaceRoot,
        rel_path: file.relPath,
        content,
      });
      setOriginalContent(content);
      setSavedNotice(true);
      onSaved?.(file, content);
      window.setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [canEdit, content, file, onSaved, saving]);

  const handleCopy = useCallback(async () => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  }, [content]);

  const handleOpenExternal = useCallback(async () => {
    if (!file) return;
    try {
      if (embedUrl && /^https?:\/\//i.test(embedUrl)) {
        await openExternalUrl(embedUrl);
        return;
      }
      if (file.fileId) {
        const signed = await createBusSignedUrl(file.fileId, 600);
        if (signed.ok && signed.url) {
          await openExternalUrl(signed.url);
          return;
        }
        setError(signed.error || tx('conversationsView.download_failed'));
        return;
      }
      if (file.url && /^https?:\/\//i.test(file.url)) {
        await openExternalUrl(file.url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [embedUrl, file]);

  useEffect(() => {
    if (!file) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && canEdit && isDirty) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canEdit, file, handleSave, isDirty, onClose]);

  if (!file) return null;

  const isTextLike = file.kind === 'markdown' || file.kind === 'code' || file.kind === 'text';
  const sizeLabel = formatDesktopFileSize(file.size);
  const metaParts = [
    file.language || file.kind.toUpperCase(),
    sizeLabel,
    isTextLike && lineCount > 0 ? tx('fileViewer.lines_count', { count: lineCount }) : '',
    file.relPath || '',
  ].filter(Boolean);

  const modal = (
    <div
      className="ws-4173-file-viewer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      data-testid="desktop-file-viewer-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ws-4173-file-viewer-shell">
        <header className="ws-4173-file-viewer-header">
          <div className="ws-4173-file-viewer-title-wrap">
            <span className="ws-4173-file-viewer-icon">{kindIcon(file.kind)}</span>
            <div className="min-w-0 flex flex-col">
              <div className="flex items-center gap-2 min-w-0">
                <span className="ws-4173-file-viewer-name truncate" data-testid="file-viewer-name">
                  {file.name}
                </span>
                {isDirty && (
                  <span className="ws-4173-file-viewer-badge-dirty">
                    {tx('fileViewer.unsaved')}
                  </span>
                )}
                {savedNotice && (
                  <span className="ws-4173-file-viewer-badge-saved">
                    {tx('fileViewer.saved')}
                  </span>
                )}
              </div>
              {metaParts.length > 0 && (
                <span className="ws-4173-file-viewer-meta truncate">
                  {metaParts.join(' · ')}
                </span>
              )}
            </div>
          </div>

          <div className="ws-4173-file-viewer-actions">
            {file.kind === 'markdown' && !loading && !error && (
              <div className="ws-4173-file-viewer-seg" role="group">
                <button
                  type="button"
                  data-testid="file-viewer-mode-preview"
                  className={`ws-4173-file-viewer-seg-btn${mode === 'preview' ? ' is-active' : ''}`}
                  onClick={() => setMode('preview')}
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{tx('fileViewer.preview')}</span>
                </button>
                <button
                  type="button"
                  data-testid="file-viewer-mode-edit"
                  className={`ws-4173-file-viewer-seg-btn${mode === 'edit' ? ' is-active' : ''}`}
                  onClick={() => setMode('edit')}
                >
                  {canEdit ? <Pencil className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
                  <span>{canEdit ? tx('fileViewer.edit') : tx('fileViewer.source')}</span>
                </button>
              </div>
            )}

            {file.kind === 'image' && embedUrl && (
              <Button
                size="xs"
                variant="secondary"
                data-testid="file-viewer-zoom-btn"
                onClick={() => setImageZoomed((z) => !z)}
              >
                {imageZoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
                <span>{imageZoomed ? tx('fileViewer.zoom_fit') : tx('fileViewer.zoom_full')}</span>
              </Button>
            )}

            {isTextLike && content && (
              <Button
                size="xs"
                variant="secondary"
                data-testid="file-viewer-copy-btn"
                onClick={() => void handleCopy()}
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? tx('workspace.selection.copied') : tx('workspace.selection.copy')}</span>
              </Button>
            )}

            {canEdit && (
              <Button
                size="xs"
                variant="primary"
                data-testid="file-viewer-save-btn"
                disabled={!isDirty || saving}
                onClick={() => void handleSave()}
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                <span>{tx('fileViewer.save')}</span>
              </Button>
            )}

            {onAskWebbeeToEdit && (
              <Button
                size="xs"
                variant="secondary"
                data-testid="file-viewer-ask-webbee-btn"
                onClick={() => {
                  onAskWebbeeToEdit(file);
                  onClose();
                }}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{tx('fileViewer.ask_webbee_edit')}</span>
              </Button>
            )}

            {(file.fileId || (file.url && /^https?:\/\//i.test(file.url))) && (
              <Button
                size="xs"
                variant="secondary"
                data-testid="file-viewer-download-btn"
                onClick={() => void handleOpenExternal()}
              >
                <Download className="h-3.5 w-3.5" />
                <span>{tx('conversationsView.download_file')}</span>
              </Button>
            )}

            <IconButton
              data-testid="file-viewer-close-btn"
              label={tx('localAgentPane.close')}
              icon={<X className="h-4 w-4" />}
              size="xs"
              onClick={onClose}
            />
          </div>
        </header>

        <div className="ws-4173-file-viewer-body">
          {loading ? (
            <div className="ws-4173-file-viewer-state" data-testid="file-viewer-loading">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>{tx('fileViewer.loading')}</span>
            </div>
          ) : error ? (
            <div className="ws-4173-file-viewer-state ws-4173-file-viewer-error" role="alert">
              <p className="text-sm">{error}</p>
              {(file.fileId || file.url) && (
                <Button size="xs" variant="secondary" onClick={() => void handleOpenExternal()}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{tx('fileViewer.open_external')}</span>
                </Button>
              )}
            </div>
          ) : file.kind === 'pdf' && embedUrl ? (
            <iframe
              data-testid="file-viewer-pdf-frame"
              className="ws-4173-file-viewer-pdf"
              src={embedUrl}
              title={file.name}
            />
          ) : file.kind === 'image' && embedUrl ? (
            <div className="ws-4173-file-viewer-image-stage">
              <img
                data-testid="file-viewer-image"
                src={embedUrl}
                alt={file.name}
                className={
                  imageZoomed
                    ? 'ws-4173-file-viewer-image is-zoomed'
                    : 'ws-4173-file-viewer-image'
                }
                onClick={() => setImageZoomed((z) => !z)}
              />
            </div>
          ) : file.kind === 'audio' && embedUrl ? (
            <div className="ws-4173-file-viewer-state" data-testid="file-viewer-audio-stage">
              <FileAudio className="h-8 w-8 opacity-75" />
              <p className="text-sm font-medium text-body">{file.name}</p>
              <audio
                data-testid="file-viewer-audio"
                controls
                preload="metadata"
                src={embedUrl}
                className="ws-4173-file-viewer-audio"
              />
            </div>
          ) : file.kind === 'markdown' && mode === 'preview' ? (
            <div className="ws-4173-file-viewer-markdown" data-testid="file-viewer-markdown">
              <UiMarkdown content={content} />
            </div>
          ) : isTextLike ? (
            <div className="ws-4173-file-viewer-editor-wrap">
              {truncated && (
                <div className="ws-4173-file-viewer-notice">
                  {tx('fileViewer.truncated_notice')}
                </div>
              )}
              <textarea
                data-testid="file-viewer-editor"
                className="ws-4173-file-viewer-textarea"
                value={content}
                readOnly={!canEdit}
                spellCheck={false}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && canEdit) {
                    e.preventDefault();
                    const el = e.currentTarget;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const next = `${content.slice(0, start)}  ${content.slice(end)}`;
                    setContent(next);
                    window.requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                  }
                }}
              />
            </div>
          ) : (
            <div className="ws-4173-file-viewer-state" data-testid="file-viewer-binary">
              <FileText className="h-8 w-8 opacity-60" />
              <p className="text-sm text-body">{file.name}</p>
              <p className="text-xs text-muted">{tx('fileViewer.binary_preview_hint')}</p>
              {(file.fileId || file.url) && (
                <Button size="sm" variant="primary" onClick={() => void handleOpenExternal()}>
                  <Download className="h-4 w-4" />
                  <span>{tx('conversationsView.download_file')}</span>
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modal, document.body);
  }
  return modal;
};
