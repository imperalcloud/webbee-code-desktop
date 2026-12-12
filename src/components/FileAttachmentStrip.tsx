import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Image as ImageIcon,
  Loader2,
  Plus,
  RotateCw,
  X,
} from 'lucide-react';

export type FileAttachmentStatus = 'queued' | 'uploading' | 'ready' | 'error';

export type FileCategory =
  | 'image'
  | 'code'
  | 'document'
  | 'spreadsheet'
  | 'archive'
  | 'audio'
  | 'video'
  | 'text'
  | 'other';

export interface FileAttachmentItem {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
  status?: FileAttachmentStatus;
  progress?: number;
  previewUrl?: string;
  error?: string;
  fileId?: string;
}

export interface FileAttachmentStripProps {
  items: FileAttachmentItem[];
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  onAddMore?: () => void;
  addMoreDisabled?: boolean;
  isRu?: boolean;
  removeTitle?: string;
  retryTitle?: string;
  testIdPrefix?: string;
  compact?: boolean;
}

export function formatAttachmentSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getFileExtensionLabel(name: string, mimeType?: string): string {
  const clean = (name || '').trim();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < clean.length - 1) {
    const ext = clean.slice(dotIdx + 1).toUpperCase();
    if (ext.length <= 6) return ext;
  }
  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('png')) return 'PNG';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'JPG';
  if (mime.includes('webp')) return 'WEBP';
  if (mime.includes('svg')) return 'SVG';
  if (mime.includes('json')) return 'JSON';
  if (mime.includes('markdown')) return 'MD';
  if (mime.includes('csv')) return 'CSV';
  if (mime.startsWith('text/')) return 'TXT';
  return 'FILE';
}

export function classifyFileCategory(name: string, mimeType?: string): FileCategory {
  const lower = (name || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (
    mime.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|avif)$/i.test(lower)
  ) {
    return 'image';
  }
  if (
    mime.startsWith('audio/') ||
    /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i.test(lower)
  ) {
    return 'audio';
  }
  if (
    mime.startsWith('video/') ||
    /\.(mp4|mov|mkv|avi|webm|m4v)$/i.test(lower)
  ) {
    return 'video';
  }
  if (
    /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i.test(lower) ||
    mime.includes('zip') ||
    mime.includes('archive') ||
    mime.includes('compressed')
  ) {
    return 'archive';
  }
  if (
    /\.(xlsx?|ods|csv|tsv|numbers)$/i.test(lower) ||
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime.includes('csv')
  ) {
    return 'spreadsheet';
  }
  if (
    /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cpp|h|hpp|cs|rb|php|sh|bash|zsh|sql|json|ya?ml|toml|xml|html|css|scss|vue|svelte)$/i.test(
      lower
    ) ||
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('xml')
  ) {
    return 'code';
  }
  if (
    /\.(pdf|docx?|odt|rtf|pptx?|odp|pages|key)$/i.test(lower) ||
    mime.includes('pdf') ||
    mime.includes('wordprocessing') ||
    mime.includes('msword') ||
    mime.includes('presentation')
  ) {
    return 'document';
  }
  if (mime.startsWith('text/') || /\.(txt|md|markdown|log|ini|conf|env)$/i.test(lower)) {
    return 'text';
  }
  return 'other';
}

export function getCategoryVisualMeta(category: FileCategory): {
  accentVar: string;
  Icon: React.FC<{ className?: string }>;
} {
  switch (category) {
    case 'image':
      return { accentVar: 'var(--imp-color-primary)', Icon: ImageIcon };
    case 'code':
      return { accentVar: 'var(--imp-color-info, var(--imp-color-primary))', Icon: FileCode2 };
    case 'document':
      return { accentVar: 'var(--imp-color-warning)', Icon: FileText };
    case 'spreadsheet':
      return { accentVar: 'var(--imp-color-success)', Icon: FileSpreadsheet };
    case 'archive':
      return { accentVar: 'var(--imp-color-warning)', Icon: FileArchive };
    case 'audio':
      return { accentVar: 'var(--imp-color-primary)', Icon: FileAudio };
    case 'video':
      return { accentVar: 'var(--imp-color-danger)', Icon: FileVideo };
    case 'text':
      return { accentVar: 'var(--imp-color-text-muted)', Icon: FileText };
    default:
      return { accentVar: 'var(--imp-color-text-muted)', Icon: File };
  }
}

/**
 * Pure browser-safe image thumbnail builder (data URL or object URL fallback).
 * Works across Desktop, Web Panel, and Mobile WebView without platform-specific APIs.
 */
export async function createAttachmentPreviewUrl(file: Blob & { name?: string }): Promise<string | undefined> {
  const mime = (file.type || '').toLowerCase();
  const isImg =
    mime.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(file.name || '');
  if (!isImg || file.size > 12 * 1024 * 1024) return undefined;

  if (typeof FileReader !== 'undefined') {
    try {
      return await new Promise<string | undefined>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          resolve(typeof reader.result === 'string' ? reader.result : undefined);
        };
        reader.onerror = () => resolve(undefined);
        reader.readAsDataURL(file);
      });
    } catch {
      return undefined;
    }
  }
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      return URL.createObjectURL(file);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Cross-surface canonical attachment cards strip for UnifiedPromptComposer
 * (Desktop, Web Panel, Coworking, Webbee Code Agents, and Mobile).
 *
 * Purely presentational, 100% `--imp-*` semantic tokens, responsive mobile/desktop layout,
 * typed file badges, image thumbnails, per-file upload progress bars, and retry/remove controls.
 */
export const FileAttachmentStrip: React.FC<FileAttachmentStripProps> = ({
  items,
  onRemove,
  onRetry,
  onAddMore,
  addMoreDisabled = false,
  isRu = false,
  removeTitle,
  retryTitle,
  testIdPrefix = 'composer',
  compact = false,
}) => {
  if (!items || items.length === 0) return null;

  const uploadingCount = items.filter(
    (item) => item.status === 'uploading' || item.status === 'queued'
  ).length;
  const errorCount = items.filter((item) => item.status === 'error').length;
  const totalBytes = items.reduce(
    (acc, item) => acc + (typeof item.size === 'number' && item.size > 0 ? item.size : 0),
    0
  );

  return (
    <div
      data-testid={`${testIdPrefix}-attachments`}
      className="mb-2 flex flex-col gap-1.5"
      aria-label={isRu ? 'Прикреплённые файлы' : 'Attached files'}
    >
      {/* Summary Header when multiple files or active upload/error */}
      {(items.length > 1 || uploadingCount > 0 || errorCount > 0) && (
        <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-muted">
          <div className="flex items-center gap-2 min-w-0">
            {uploadingCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-[var(--imp-color-primary)] font-medium">
                <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                <span>
                  {isRu
                    ? `Загрузка ${uploadingCount} из ${items.length}…`
                    : `Uploading ${uploadingCount} of ${items.length}…`}
                </span>
              </span>
            ) : errorCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-[var(--imp-color-danger)] font-medium">
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span>
                  {isRu
                    ? `Ошибок загрузки: ${errorCount}`
                    : `${errorCount} upload error${errorCount > 1 ? 's' : ''}`}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-medium text-body">
                <CheckCircle2 className="h-3 w-3 text-[var(--imp-color-success)] shrink-0" />
                <span>
                  {isRu
                    ? `Файлов: ${items.length}`
                    : `${items.length} file${items.length > 1 ? 's' : ''} ready`}
                </span>
              </span>
            )}
            {totalBytes > 0 && (
              <span className="text-[10px] font-mono text-subtle tabular-nums">
                · {formatAttachmentSize(totalBytes)}
              </span>
            )}
          </div>

          {onAddMore && (
            <button
              type="button"
              disabled={addMoreDisabled}
              onClick={onAddMore}
              className="inline-flex items-center gap-1 rounded-lg border border-hair bg-panel px-2 py-0.5 text-[10px] font-medium text-body hover:border-[var(--imp-color-primary)]/60 transition-colors disabled:opacity-45"
            >
              <Plus className="h-2.5 w-2.5 text-[var(--imp-color-primary)]" />
              <span>{isRu ? 'Ещё' : 'Add'}</span>
            </button>
          )}
        </div>
      )}

      {/* Adaptive Attachment Cards Grid/Strip */}
      <div
        className={`grid gap-1.5 ${
          compact
            ? 'grid-cols-1 sm:grid-cols-2'
            : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
        }`}
      >
        {items.map((att) => {
          const status: FileAttachmentStatus = att.status ?? 'ready';
          const category = classifyFileCategory(att.name, att.mimeType);
          const extLabel = getFileExtensionLabel(att.name, att.mimeType);
          const { accentVar, Icon } = getCategoryVisualMeta(category);
          const sizeLabel = formatAttachmentSize(att.size);
          const pct =
            typeof att.progress === 'number' && Number.isFinite(att.progress)
              ? Math.max(0, Math.min(100, Math.round(att.progress)))
              : undefined;
          const isUploading = status === 'uploading' || status === 'queued';
          const isError = status === 'error';

          return (
            <div
              key={att.id}
              data-testid={`${testIdPrefix}-attachment-card-${att.id}`}
              data-file-category={category}
              data-upload-status={status}
              className={`group relative flex items-center gap-2.5 rounded-2xl border p-2 min-w-0 transition-all overflow-hidden ${
                isError
                  ? 'border-[var(--imp-color-danger)]/55 bg-[var(--imp-color-danger)]/8'
                  : isUploading
                    ? 'border-[var(--imp-color-primary)]/45 bg-panel shadow-xs'
                    : 'border-hair bg-panel hover:border-[var(--imp-color-primary)]/45'
              }`}
            >
              {/* Typed Visual Thumbnail / Icon Box */}
              <div
                className="relative h-10 w-10 rounded-xl border border-hair shrink-0 flex items-center justify-center overflow-hidden"
                style={{
                  backgroundColor: `color-mix(in srgb, ${accentVar} 12%, var(--imp-color-surface-0))`,
                }}
              >
                {category === 'image' && att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span style={{ color: accentVar }} className="flex items-center justify-center">
                    <Icon className="h-4.5 w-4.5" />
                  </span>
                )}

                {isUploading && (
                  <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                    <Loader2 className="h-4 w-4 text-white animate-spin" />
                  </div>
                )}

                {!isUploading && category !== 'image' && (
                  <span
                    className="absolute bottom-0.5 right-0.5 rounded px-1 py-[1px] text-[8px] font-mono font-bold leading-none tracking-tight bg-app/90 text-body border border-hair/70"
                  >
                    {extLabel}
                  </span>
                )}
              </div>

              {/* File Details & Upload Status */}
              <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="text-xs font-medium text-body truncate"
                    title={att.name}
                  >
                    {att.name}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 text-[10px] leading-tight min-w-0">
                  <span
                    className="inline-flex items-center rounded px-1 py-[1px] font-mono font-semibold uppercase shrink-0"
                    style={{
                      backgroundColor: `color-mix(in srgb, ${accentVar} 14%, transparent)`,
                      color: accentVar,
                    }}
                  >
                    {extLabel}
                  </span>
                  {sizeLabel && (
                    <span className="text-muted tabular-nums shrink-0">{sizeLabel}</span>
                  )}
                  {isUploading && (
                    <span className="text-[var(--imp-color-primary)] font-medium truncate tabular-nums">
                      {pct !== undefined
                        ? `${pct}%`
                        : status === 'queued'
                          ? isRu
                            ? 'В очереди…'
                            : 'Queued…'
                          : isRu
                            ? 'Загрузка…'
                            : 'Uploading…'}
                    </span>
                  )}
                  {status === 'ready' && (
                    <span className="inline-flex items-center gap-0.5 text-[var(--imp-color-success)] font-medium shrink-0">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      <span>{isRu ? 'Готово' : 'Ready'}</span>
                    </span>
                  )}
                  {isError && (
                    <span
                      className="text-[var(--imp-color-danger)] font-medium truncate"
                      title={att.error || (isRu ? 'Ошибка загрузки' : 'Upload failed')}
                    >
                      {att.error || (isRu ? 'Ошибка' : 'Failed')}
                    </span>
                  )}
                </div>

                {/* Live Upload Progress Track */}
                {isUploading && (
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct ?? 0}
                    className="mt-1 h-1 w-full rounded-full bg-app overflow-hidden border border-hair/40"
                  >
                    {pct !== undefined ? (
                      <div
                        className="h-full rounded-full bg-[var(--imp-color-primary)] transition-[width] duration-200 ease-out"
                        style={{ width: `${Math.max(8, pct)}%` }}
                      />
                    ) : (
                      <div className="h-full w-1/2 rounded-full bg-[var(--imp-color-primary)] imp-top-progress-shimmer" />
                    )}
                  </div>
                )}
              </div>

              {/* Action Controls (Retry / Remove) with >= 32px desktop / 40px mobile comfortable tap targets */}
              <div className="flex items-center gap-0.5 shrink-0">
                {isError && onRetry && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-attachment-retry-${att.id}`}
                    onClick={() => onRetry(att.id)}
                    className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px] inline-flex items-center justify-center rounded-lg text-[var(--imp-color-primary)] hover:bg-card transition-colors"
                    title={retryTitle || (isRu ? 'Повторить загрузку' : 'Retry upload')}
                    aria-label={`${retryTitle || (isRu ? 'Повторить' : 'Retry')} ${att.name}`}
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                )}
                {onRemove && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-attachment-remove-${att.id}`}
                    onClick={() => onRemove(att.id)}
                    className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px] inline-flex items-center justify-center rounded-lg text-muted hover:text-[var(--imp-color-danger)] hover:bg-card transition-colors"
                    title={removeTitle || (isRu ? 'Убрать файл' : 'Remove file')}
                    aria-label={`${removeTitle || (isRu ? 'Убрать' : 'Remove')} ${att.name}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
