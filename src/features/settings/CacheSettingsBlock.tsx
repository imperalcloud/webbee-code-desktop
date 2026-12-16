import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { tx } from '../../lib/i18n';
import { Slider } from '@imperal/ui-kit/controls';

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
  cacheDir: string;
  cacheMaxMb: number;
  onChange: (patch: { cache_dir?: string; cache_max_mb?: number }) => void;
}> = ({ cacheDir, cacheMaxMb, onChange }) => {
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
    <div data-testid="cache-settings" className="p-3.5 surface border flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-body inline-flex items-center gap-1.5">
          <HardDrive className="h-3.5 w-3.5 text-primary" />
          {tx('cacheSettingsBlock.disk_space_for_the_cache')}
        </span>
        <span className="text-xs font-mono text-primary font-semibold">
          {tx('cacheSettingsBlock.at_most')}
          {mbText(limit)}
        </span>
      </div>
      <p className="text-xs text-muted">
        {tx('cacheSettingsBlock.how_many_temporary_files_webbee')}
      </p>

      <div className="flex flex-wrap gap-1.5">
        {[500, 1024, 2048, 5120, 10240].map((mb) => (
          <button
            key={mb}
            type="button"
            onClick={() => onChange({ cache_max_mb: mb })}
            className={`px-2.5 py-1 rounded-lg border text-xs font-mono transition-colors ${
 limit === mb ? 'state-selected text-body font-semibold' : 'border-hair bg-panel text-muted hover:text-body'
 }`}
          >
            {mbText(mb)}
          </button>
        ))}
      </div>
      <Slider
        min={MIN_MB}
        max={MAX_MB}
        step={100}
        value={limit}
        onChange={(e) => onChange({ cache_max_mb: Number(e.target.value) })}
        aria-label={tx('cacheSettingsBlock.cache_limit')}
        className="w-full"
      />
      <div className="flex justify-between text-2xs text-subtle -mt-2">
        <span>{mbText(MIN_MB)}</span>
        <span>{mbText(MAX_MB)}</span>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted">{tx('cacheSettingsBlock.cache_folder')}</span>
        <div className="flex items-center gap-1.5">
          <span className="flex-1 min-w-0 truncate surface border px-2.5 py-1.5 text-xs font-mono text-body" title={usage?.root || cacheDir}>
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
            data-size="xs" className="button-base button-secondary"
            title={tx('cacheSettingsBlock.choose_another_folder_for_the')}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {tx('cacheSettingsBlock.choose_folder')}
          </button>
          {cacheDir && (
            <button type="button" onClick={() => onChange({ cache_dir: '' })} data-size="xs" className="button-base button-secondary">
              {tx('cacheSettingsBlock.default')}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted">
            {usage
              ? tx('cacheSettingsBlock.in_use_now_webbee_cache', { p: sizeText(used), p2: sizeText(usage.root_bytes), p3: sizeText(usage.webview_cache_bytes) })
              : native
                ? tx('cacheSettingsBlock.counting')
                : tx('cacheSettingsBlock.available_in_the_desktop_app')}
          </span>
          <span className="font-mono text-subtle">{usage ? `${pct}%` : ''}</span>
        </div>
        <div className="h-1.5 rounded-full bg-panel overflow-hidden border border-hair">
          <div className={`h-full ${pct >= 90 ? 'bg-warning' : 'bg-success'}`} style={{ width: `${pct}%` }} />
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
          data-size="xs" className="button-base button-secondary"
          title={tx('cacheSettingsBlock.delete_the_temporary_files_settings')}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {tx('cacheSettingsBlock.clear_the_cache')}
        </button>
        <button
          type="button"
          disabled={!native}
          onClick={() => void refresh()}
          data-size="xs" className="button-base button-secondary"
          title={tx('cacheSettingsBlock.count_the_used_space_again')}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {tx('cacheSettingsBlock.refresh')}
        </button>
      </div>
    </div>
  );
};
