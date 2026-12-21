import React, { useState } from 'react';
import { useAppUpdater } from '../lib/updater';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { AGENT_TOOL_PACKAGES, useAgentTools } from '../lib/agentTools';
import { tx } from '../lib/i18n';
import { Button } from '@imperal/ui-kit/controls';

/**
 * The app's version (owner 12-13: "the version must be seen, neat and handy"): a small mark next to the app name at
 * the top ("header") and an "About" block in Settings ("about"). One logic for both.
 * The number comes from the running binary (updater status), never from a copy in the web code.
 * Click: install a ready update, otherwise look for one now.
 */
/** One logic for every place the version shows (header mark, Settings "About", the account menu - owner 12-18). */
export function useAppVersionCheck() {
  const { updateStatus, isReady, restarting, restartToUpdate } = useAppUpdater();
  const [note, setNote] = useState<string | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const version = updateStatus.current_version;
  const downloading = updateStatus.status === 'downloading' || updateStatus.status === 'verifying';
  const busy = restarting || updateStatus.status === 'checking' || downloading;
  const pct = updateStatus.total_bytes
    ? Math.min(100, Math.round((updateStatus.downloaded_bytes / updateStatus.total_bytes) * 100))
    : null;
  const nextVersion = updateStatus.available_version ?? '';

  const onClick = async () => {
    if (isReady) {
      void restartToUpdate();
      return;
    }
    if (!isTauriEnvironment()) return;
    setNote(tx('appVersionChip.checking'));
    setMark('…');
    try {
      // every answer is said as it is: a download in progress was shown as "latest" before (owner 12-13)
      const st = await invokeCommand<{ status: string; available_version?: string | null; error?: string | null }>(
        'check_for_updates_now'
      );
      const v = st?.available_version ?? '';
      if (st?.status === 'ready') {
        setNote(tx('appVersionChip.update_is_ready_click_to', { v }));
        setMark(`↑${v}`);
      } else if (st?.status === 'downloading' || st?.status === 'verifying' || st?.status === 'checking') {
        setNote(tx('appVersionChip.found_downloading', { v }));
        setMark(`↓${v}`);
      } else if (st?.status === 'error') {
        setNote((tx('appVersionChip.could_not_check')) + (st.error ?? ''));
        setMark('!');
      } else {
        setNote(tx('appVersionChip.this_is_the_latest_version', { version }));
        setMark('✓');
      }
    } catch (err) {
      setNote((tx('appVersionChip.could_not_check')) + (err instanceof Error ? err.message : String(err)));
      setMark('!');
    }
    window.setTimeout(() => {
      setNote(null);
      setMark(null);
    }, 6000);
  };

  const title = isReady
    ? tx('appVersionChip.webbee_desktop_update_is_ready', { version, p: updateStatus.available_version ?? '' })
    : tx('appVersionChip.webbee_desktop_click_to_check', { version });

  const actionLabel = isReady
    ? tx('appVersionChip.restart_to_install', { p: updateStatus.available_version ?? '' })
    : downloading
      ? tx('appVersionChip.downloading', { nextVersion, p: pct != null ? ` · ${pct}%` : '' })
      : busy
        ? tx('appVersionChip.checking')
        : tx('appVersionChip.check_for_updates');

  const buttonLabel = versionButtonLabel({ isReady, downloading, busy, note, actionLabel });
  return { version, isReady, downloading, busy, pct, note, mark, title, actionLabel, buttonLabel, onClick };
}

/**
 * What the update button says. What is happening now wins over what an earlier click found: a ready update, a
 * download with its percent and a check in progress are always shown; the click's answer ("this is the latest", "could
 * not check") only while nothing happens (owner 12-21: the "Checking…" note hid the download's progress for 6 s).
 */
export function versionButtonLabel(p: {
  isReady: boolean;
  downloading: boolean;
  busy: boolean;
  note: string | null;
  actionLabel: string;
}): string {
  if (p.isReady || p.downloading || p.busy) return p.actionLabel;
  return p.note || p.actionLabel;
}

export const AppVersionChip: React.FC<{ variant?: 'header' | 'about' }> = ({ variant = 'header' }) => {
  const { version, isReady, downloading, busy, pct, note, mark, title, actionLabel, buttonLabel, onClick } = useAppVersionCheck();

  if (variant === 'about') {
    return (
      <div className="flex flex-col gap-3">
      <div data-testid="app-version-about" className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-semibold text-body">Webbee Desktop</span>
          <span className="text-xs text-muted tabular-nums">{version}</span>
        </div>
        <Button
          variant={isReady ? 'primary' : 'secondary'}
          size="sm"
          fullWidth
          onClick={() => void onClick()}
          disabled={busy}
        >
          {buttonLabel}
        </Button>
      </div>
      <AgentToolsVersion />
      </div>
    );
  }

  return (
    <Button
      variant="ghost"
      size="xs"
      data-testid="app-version-chip"
      onClick={() => void onClick()}
      disabled={busy}
      title={note || (downloading ? actionLabel : title)}
      aria-label={title}
      className={`relative hidden sm:inline-flex tabular-nums whitespace-nowrap ${isReady ? 'text-primary font-semibold' : 'text-subtle'}`}
    >
      {downloading ? `v${version} ↓${pct != null ? `${pct}%` : ''}` : mark ? `v${version} ${mark}` : `v${version}`}
      {isReady && (
        <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
      )}
    </Button>
  );
};

/**
 * The agent's tools (owner 12-14, 12-21): webbee with imperal-mcp and imperal-sdk, installed and updated by the app
 * itself - on launch and while it runs, taken in between the agent's steps; here their versions and the one button
 * that forces the update.
 */
const AgentToolsVersion: React.FC = () => {
  const { st, updating, update } = useAgentTools();
  const versions = st?.versions ?? {};
  return (
    <div data-testid="agent-tools-about" className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-body" title={tx('appVersionChip.every_agent_tool_the_same')}>
          {tx('appVersionChip.agent_tools')}
        </span>
        {(updating || st?.installed === false) && (
          <span className="text-xs text-muted">
            {updating ? tx('appVersionChip.updating') : tx('appVersionChip.they_install_themselves_at_launch')}
          </span>
        )}
      </div>
      {st?.installed !== false &&
        AGENT_TOOL_PACKAGES.map((name) => (
          <div key={name} data-testid={`agent-tools-version-${name}`} className="flex items-baseline justify-between gap-2">
            <span className="text-2xs text-muted">{name}</span>
            <span className="text-2xs text-muted tabular-nums">{versions[name] || '—'}</span>
          </div>
        ))}
      {st?.last_error && !updating && <div className="text-2xs text-danger break-words">{st.last_error}</div>}
      <Button size="sm" fullWidth onClick={() => void update()} disabled={updating || !isTauriEnvironment()}>
        {updating ? tx('appVersionChip.updating_the_tools') : tx('appVersionChip.update_the_agent_tools')}
      </Button>
    </div>
  );
};
