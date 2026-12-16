import React, { useState } from 'react';
import { useAppUpdater } from '../lib/updater';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { tx } from '../lib/i18n';

/**
 * The app's version (owner 12-13: "the version must be seen, neat and handy"): a small mark next to the app name at
 * the top ("header") and an "About" block in Settings ("about"). One logic for both.
 * The number comes from the running binary (updater status), never from a copy in the web code.
 * Click: install a ready update, otherwise look for one now.
 */
export const AppVersionChip: React.FC<{ variant?: 'header' | 'about' }> = ({ variant = 'header' }) => {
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

  if (variant === 'about') {
    return (
      <div className="flex flex-col gap-3">
      <div data-testid="app-version-about" className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-semibold text-body">Webbee Desktop</span>
          <span className="text-xs text-muted tabular-nums">{version}</span>
        </div>
        <button
          type="button"
          onClick={() => void onClick()}
          disabled={busy}
          className={`w-full h-8 inline-flex items-center justify-center rounded-lg border text-xs font-medium transition-colors disabled:opacity-60 ${
 isReady
 ? 'border-transparent bg-primary text-on-primary hover:opacity-90'
 : 'border-hair bg-app text-body hover:border-primary'
 }`}
        >
          {note || actionLabel}
        </button>
      </div>
      <AgentToolsVersion />
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid="app-version-chip"
      onClick={() => void onClick()}
      disabled={busy}
      title={note || (downloading ? actionLabel : title)}
      aria-label={title}
      className={`relative hidden sm:inline-flex items-center h-5 px-1.5 rounded-md border text-2xs tabular-nums transition-colors whitespace-nowrap ${
 isReady
 ? 'border-primary/45 text-primary font-semibold'
 : 'divide-hairline text-subtle hover:text-body hover:border-border-strong'
 }`}
    >
      {downloading ? `v${version} ↓${pct != null ? `${pct}%` : ''}` : mark ? `v${version} ${mark}` : `v${version}`}
      {isReady && (
        <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
      )}
    </button>
  );
};

/**
 * The agent's tools (owner 12-14): the terminal's own executor (webbee) the desktop installs and updates by itself
 * - on launch and while it runs, taken in between the agent's steps; here its version and a button that forces it.
 */
const AgentToolsVersion: React.FC = () => {
  const [st, setSt] = useState<{ version: string; updating: boolean; last_error: string; installed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  React.useEffect(() => {
    if (!isTauriEnvironment()) return;
    let on = true;
    const load = () =>
      invokeCommand<{ version: string; updating: boolean; last_error: string; installed: boolean }>('agent_tools_status')
        .then((v) => on && setSt(v))
        .catch(() => undefined);
    void load();
    const t = window.setInterval(load, 5000);
    return () => {
      on = false;
      window.clearInterval(t);
    };
  }, []);
  const updating = busy || Boolean(st?.updating);
  const update = async () => {
    setBusy(true);
    try {
      setSt(await invokeCommand('agent_tools_update'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="agent-tools-about" className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span
          className="text-xs font-semibold text-body"
          title={
            tx('appVersionChip.every_agent_tool_the_same')
          }
        >
          {tx('appVersionChip.agent_tools')}
        </span>
        <span className="text-xs text-muted tabular-nums">
          {updating
            ? tx('appVersionChip.updating')
            : st?.version || (st?.installed === false ? (tx('appVersionChip.they_install_themselves_at_launch')) : '—')}
        </span>
      </div>
      {st?.last_error && !updating && <div className="text-2xs text-danger break-words">{st.last_error}</div>}
      <button
        type="button"
        onClick={() => void update()}
        disabled={updating || !isTauriEnvironment()}
        className="w-full h-8 inline-flex items-center justify-center rounded-lg border border-hair bg-app text-xs font-medium text-body hover:border-primary disabled:opacity-60"
      >
        {updating ? (tx('appVersionChip.updating_the_tools')) : tx('appVersionChip.update_the_agent_tools')}
      </button>
    </div>
  );
};
