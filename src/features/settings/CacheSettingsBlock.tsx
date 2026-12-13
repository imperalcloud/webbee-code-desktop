import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';

interface CacheUsage {
  root: string;
  root_bytes: number;
  webview_cache_bytes: number;
  limit_mb: number;
  min_mb: number;
  max_mb: number;
}

const MIN_MB = 200;
const MAX_MB = 20480;

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function mbText(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`;
}

/**
 * Disk space of the app (owner 12-12): which folder the cache uses, how much it may take (200 MB - 20 GB), how
 * much it takes now, and "Clear". The oldest files go first once the limit is reached (src-tauri cache_store.rs).
 * Clearing never touches settings or sign-in. Folder and limit are saved with the other settings (Save).
 */
export const CacheSettingsBlock: React.FC<{
  isRu: boolean;
  cacheDir: string;
  cacheMaxMb: number;
  onChange: (patch: { cache_dir?: string; cache_max_mb?: number }) => void;
}> = ({ isRu, cacheDir, cacheMaxMb, onChange }) => {
  const [usage, setUsage] = useState<CacheUsage | null>(null);
  const [busy, setBusy] = useState(false);
  const native = isTauriEnvironment();
  const limit = Math.min(MAX_MB, Math.max(MIN_MB, cacheMaxMb || 2048));

  const refresh = useCallback(async () => {
    if (!native) return;
    try {
      setUsage(await invokeCommand<CacheUsage>('cache_usage'));
    } catch {
      setUsage(null);
    }
  }, [native]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const used = usage ? usage.root_bytes + usage.webview_cache_bytes : 0;
  const pct = Math.min(100, Math.round((used / (limit * 1024 * 1024)) * 100));

  return (
    <div data-testid="cache-settings" className="p-3.5 rounded-xl bg-app border border-hair flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-body inline-flex items-center gap-1.5">
          <HardDrive className="h-3.5 w-3.5 text-primary" />
          {isRu ? 'Место на диске для кэша' : 'Disk space for the cache'}
        </span>
        <span className="text-xs font-mono text-primary font-semibold">
          {isRu ? 'не больше ' : 'at most '}
          {mbText(limit)}
        </span>
      </div>
      <p className="text-[11px] text-muted">
        {isRu
          ? 'Сколько временных файлов Webbee может держать на этом компьютере. Когда предел достигнут, самое старое удаляется само - диск не переполнится. Настройки и вход не затрагиваются.'
          : 'How many temporary files Webbee may keep on this computer. Once the limit is reached, the oldest go first by themselves - the disk never fills up. Settings and sign-in are never touched.'}
      </p>

      <div className="flex flex-wrap gap-1.5">
        {[500, 1024, 2048, 5120, 10240].map((mb) => (
          <button
            key={mb}
            type="button"
            onClick={() => onChange({ cache_max_mb: mb })}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono transition-colors ${
              limit === mb ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-semibold' : 'border-hair bg-panel text-muted hover:text-body'
            }`}
          >
            {mbText(mb)}
          </button>
        ))}
      </div>
      <input
        type="range"
        min={MIN_MB}
        max={MAX_MB}
        step={100}
        value={limit}
        onChange={(e) => onChange({ cache_max_mb: Number(e.target.value) })}
        aria-label={isRu ? 'Предел кэша' : 'Cache limit'}
        className="w-full accent-[var(--imp-color-primary)]"
      />
      <div className="flex justify-between text-[10px] text-subtle -mt-2">
        <span>{mbText(MIN_MB)}</span>
        <span>{mbText(MAX_MB)}</span>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] text-muted">{isRu ? 'Папка кэша' : 'Cache folder'}</span>
        <div className="flex items-center gap-1.5">
          <span className="flex-1 min-w-0 truncate rounded-lg border border-hair bg-panel px-2.5 py-1.5 text-[11px] font-mono text-body" title={usage?.root || cacheDir}>
            {usage?.root || (cacheDir ? `${cacheDir}/webbee-cache` : '~/.imperal/cache')}
          </span>
          <button
            type="button"
            disabled={!native}
            onClick={async () => {
              const picked = await invokeCommand<string | { path?: string } | null>('workspace_pick_folder').catch(() => null);
              const path = typeof picked === 'string' ? picked : picked?.path;
              if (path) onChange({ cache_dir: path });
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-hair px-2.5 py-1.5 text-[11px] text-muted hover:text-body disabled:opacity-50"
            title={isRu ? 'Выбрать другую папку для кэша' : 'Choose another folder for the cache'}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {isRu ? 'Выбрать папку' : 'Choose folder'}
          </button>
          {cacheDir && (
            <button type="button" onClick={() => onChange({ cache_dir: '' })} className="rounded-lg border border-hair px-2.5 py-1.5 text-[11px] text-muted hover:text-body">
              {isRu ? 'По умолчанию' : 'Default'}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-muted">
            {usage
              ? isRu
                ? `Занято сейчас: ${sizeText(used)} (кэш Webbee ${sizeText(usage.root_bytes)}, встроенный браузер ${sizeText(usage.webview_cache_bytes)})`
                : `In use now: ${sizeText(used)} (Webbee cache ${sizeText(usage.root_bytes)}, built-in browser ${sizeText(usage.webview_cache_bytes)})`
              : native
                ? isRu ? 'Считаю…' : 'Counting…'
                : isRu ? 'Доступно в приложении для компьютера' : 'Available in the desktop app'}
          </span>
          <span className="font-mono text-subtle">{usage ? `${pct}%` : ''}</span>
        </div>
        <div className="h-1.5 rounded-full bg-panel overflow-hidden border border-hair">
          <div className={`h-full ${pct >= 90 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={!native || busy}
          onClick={async () => {
            setBusy(true);
            try {
              setUsage(await invokeCommand<CacheUsage>('cache_clear'));
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-hair px-2.5 py-1.5 text-[11px] text-muted hover:text-red-400 disabled:opacity-50"
          title={isRu ? 'Удалить временные файлы. Настройки и вход останутся.' : 'Delete the temporary files. Settings and sign-in stay.'}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {isRu ? 'Очистить кэш' : 'Clear the cache'}
        </button>
        <button
          type="button"
          disabled={!native}
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1 rounded-lg border border-hair px-2.5 py-1.5 text-[11px] text-muted hover:text-body disabled:opacity-50"
          title={isRu ? 'Посчитать занятое место заново' : 'Count the used space again'}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {isRu ? 'Обновить' : 'Refresh'}
        </button>
      </div>
    </div>
  );
};
