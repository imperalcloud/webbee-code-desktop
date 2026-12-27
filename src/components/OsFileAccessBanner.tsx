import React from 'react';
import { ExternalLink, Laptop, RefreshCw, ShieldCheck, ShieldAlert } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';
import {
  osDisplayName,
  useOsFileAccessStatus,
  type OsAccessGuidanceCode,
  type OsAccessLevel,
} from '../lib/osAccess';

export interface OsFileAccessBannerProps {
  /** 'compact' for topbar popovers / right sidebar; 'card' for SettingsTab Machine section. */
  variant?: 'compact' | 'card';
  enabled?: boolean;
}

function statusLabelKey(level: OsAccessLevel): string {
  switch (level) {
    case 'full':
      return 'osAccess.status_full';
    case 'sandboxed':
      return 'osAccess.status_sandboxed';
    case 'restricted':
      return 'osAccess.status_restricted';
    default:
      return 'osAccess.status_standard';
  }
}

function guidanceTextKey(code: OsAccessGuidanceCode | null | undefined): string | null {
  switch (code) {
    case 'macos_full_disk_access':
      return 'osAccess.macos_fda_hint';
    case 'windows_controlled_folder_access':
      return 'osAccess.windows_cfa_hint';
    case 'linux_flatpak_sandbox':
      return 'osAccess.linux_flatpak_hint';
    case 'linux_snap_sandbox':
      return 'osAccess.linux_snap_hint';
    case 'linux_home_unreadable':
      return 'osAccess.linux_home_hint';
    default:
      return null;
  }
}

export const OsFileAccessBanner: React.FC<OsFileAccessBannerProps> = ({
  variant = 'compact',
  enabled = true,
}) => {
  const { status, loading, refresh, openSettings } = useOsFileAccessStatus(enabled);

  if (!enabled || !status) return null;

  const isHealthy = status.access_level === 'full';
  const guidanceKey = guidanceTextKey(status.guidance_code);
  const osName = osDisplayName(status.os);
  const rootsPreview = status.accessible_roots.slice(0, 6);

  if (variant === 'compact') {
    return (
      <div
        data-testid="os-file-access-compact"
        className="surface-raised border p-2.5 flex flex-col gap-2 text-2xs"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-body min-w-0">
            {isHealthy ? (
              <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 text-warning shrink-0" />
            )}
            <span className="truncate">
              {osName} · {tx(statusLabelKey(status.access_level))}
            </span>
          </span>
          <span className="font-mono text-subtle shrink-0" title={status.home_dir}>
            {status.home_label}
          </span>
        </div>

        <div className="font-mono text-subtle truncate" title={status.home_dir}>
          {status.home_dir}
        </div>

        {guidanceKey && (
          <p className="text-muted leading-relaxed">{tx(guidanceKey)}</p>
        )}

        {status.can_open_os_settings && !isHealthy && (
          <Button
            size="xs"
            fullWidth
            data-testid="os-file-access-open-settings-btn"
            onClick={() => void openSettings()}
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span>{tx('osAccess.open_os_settings')}</span>
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="os-file-access-settings-card"
      className="surface border p-5 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Laptop className="h-4 w-4 text-primary shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-body">
              {tx('osAccess.settings_title')}
            </h3>
            <p className="text-xs text-muted">
              {tx('osAccess.settings_desc')}
            </p>
          </div>
        </div>
        <Button
          size="xs"
          loading={loading}
          onClick={() => void refresh()}
          data-testid="os-file-access-refresh-btn"
        >
          <RefreshCw className="h-3 w-3" />
          <span>{tx('chat.refresh')}</span>
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div className="p-3 surface border">
          <span className="text-xs text-muted block mb-0.5">{osName}</span>
          <span className="inline-flex items-center gap-1.5 font-semibold text-body">
            {isHealthy ? (
              <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 text-warning shrink-0" />
            )}
            <span>{tx(statusLabelKey(status.access_level))}</span>
          </span>
        </div>

        <div className="p-3 surface border">
          <span className="text-xs text-muted block mb-0.5">
            {tx('osAccess.home_dir_label')}
          </span>
          <span
            className="font-mono font-semibold text-body block truncate"
            title={status.home_dir}
          >
            {status.home_dir}
          </span>
        </div>

        <div className="p-3 surface border">
          <span className="text-xs text-muted block mb-0.5">
            {tx('osAccess.roots_label')}
          </span>
          <span
            className="font-mono text-body block truncate"
            title={status.accessible_roots.join(', ')}
          >
            {rootsPreview.join(' · ')}
          </span>
        </div>
      </div>

      {guidanceKey && (
        <div className="p-3.5 surface-raised border flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted leading-relaxed flex-1 min-w-52">
            {tx(guidanceKey)}
          </p>
          {status.can_open_os_settings && (
            <Button
              size="xs"
              variant="primary"
              data-testid="os-file-access-settings-open-btn"
              onClick={() => void openSettings()}
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>{tx('osAccess.open_os_settings')}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
