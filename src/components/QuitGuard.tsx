import React, { useEffect, useMemo, useState } from 'react';
import { LogOut, Moon, Power, X } from 'lucide-react';
import { DangerButton } from './DangerButton';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../lib/bridge';
import { cancelJob, heldCommands, scanJobs, sendToBackground, stopHeld, type HeldCommand, type LocalJob } from '../lib/localJobs';
import { listOutbox } from '../lib/outbox';
import { sendWebbeeOsNotification } from '../lib/notifications';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';
import { getKvStringSync, setKvStringSync } from '../lib/kvState';
import { Button, Checkbox, IconButton } from '@imperal/ui-kit/controls';

/**
 * Closing and quitting, safely (owner 12-13). Closing the window only hides it - Webbee keeps working in the menu
 * bar (told once). Quitting asks first and says what runs now: commands an agent waits for, background jobs,
 * messages waiting to be sent. "Keep in the background" is the default; "Quit, jobs go on" first sends the waited
 * commands to the background (jobs live apart from the app and are found again at the next start); "Quit and stop
 * everything" is two-step. With nothing running it only asks "Quit?", and can be told not to ask again.
 */
const NO_ASK_KEY = 'webbee_quit_no_ask_when_idle';
const HIDDEN_TOLD_KEY = 'webbee_window_hidden_told';

export const QuitGuard: React.FC = () => {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState<HeldCommand[]>([]);
  const [jobs, setJobs] = useState<LocalJob[]>([]);
  const [waiting, setWaiting] = useState(0);
  const [busy, setBusy] = useState(false);
  const [noAsk, setNoAsk] = useState(false);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const quit = listenEvent<void>('app-quit-requested', async () => {
      // tell the app at once that the question is shown (else it quits by itself after 2 s)
      void invokeCommand('app_quit_seen').catch(() => {});
      const [h, j] = await Promise.all([heldCommands(), scanJobs()]);
      const running = j.filter((x) => x.state === 'running');
      const outbox = listOutbox().length;
      setHeld(h);
      setJobs(running);
      setWaiting(outbox);
      const idle = h.length === 0 && running.length === 0 && outbox === 0;
      if (idle && getKvStringSync(NO_ASK_KEY, [NO_ASK_KEY]) === '1') {
        void invokeCommand('app_quit_now');
        return;
      }
      setNoAsk(false);
      setOpen(true);
    });
    const hidden = listenEvent<void>('app-window-hidden', () => {
      if (getKvStringSync(HIDDEN_TOLD_KEY, [HIDDEN_TOLD_KEY]) === '1') return;
      setKvStringSync(HIDDEN_TOLD_KEY, '1', [HIDDEN_TOLD_KEY]);
      void sendWebbeeOsNotification(
        tx('quitGuard.webbee_keeps_working'),
        tx('quitGuard.the_window_is_closed_agents'),
        { force: true }
      );
    });
    return () => {
      void quit.then((fn) => fn());
      void hidden.then((fn) => fn());
    };
  }, []);

  const idle = held.length === 0 && jobs.length === 0 && waiting === 0;
  const lines = useMemo(() => {
    const out: string[] = [];
    if (held.length) out.push(tx('quitGuard.an_agent_waits_for_a', { heldCount: held.length, p: held.map((h) => h.title).slice(0, 2).join(', ') }));
    if (jobs.length) out.push(tx('quitGuard.background_jobs', { jobsCount: jobs.length }));
    if (waiting) out.push(tx('quitGuard.messages_waiting_to_be_sent', { waiting }));
    return out;
  }, [held, jobs, waiting, locale]);

  if (!open) return null;

  const keep = async () => {
    setOpen(false);
    await invokeCommand('app_hide_main').catch(() => {});
  };
  const quitKeepWork = async () => {
    setBusy(true);
    // the commands agents wait for become jobs first, so quitting does not stop them
    for (const sid of new Set(held.map((h) => h.session_id))) await sendToBackground(sid).catch(() => []);
    if (idle && noAsk) setKvStringSync(NO_ASK_KEY, '1', [NO_ASK_KEY]);
    await invokeCommand('app_quit_now');
  };
  const quitStopAll = async () => {
    setBusy(true);
    for (const h of held) await stopHeld(h.req_id).catch(() => {});
    for (const j of jobs.filter((x) => x.session_id)) await cancelJob(j.name).catch(() => {});
    await invokeCommand('app_quit_now');
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" data-testid="quit-guard">
      <div className="absolute inset-0 z-0 scrim backdrop-blur-sm" onClick={() => !busy && setOpen(false)} />
      <div role="dialog" aria-modal="true" className="relative w-full max-w-md surface-overlay border p-5 flex flex-col gap-4">
        <IconButton label={tx('quitGuard.cancel_do_not_quit')} icon={<X className="h-4 w-4" />}
          onClick={() => setOpen(false)}
          disabled={busy}
          size="xs" className="absolute top-3 right-3" />
        <div className="flex items-start gap-3">
          <div className="icon-tile icon-tile-primary">
            <LogOut className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-body">{tx('quitGuard.quit_webbee')}</h3>
            <p className="text-xs text-muted mt-0.5">
              {idle
                ? tx('quitGuard.nothing_is_running_now')
                : tx('quitGuard.work_is_running_on_this')}
            </p>
          </div>
        </div>

        {!idle && (
          <ul className="notice notice-warning px-3 py-2 text-xs text-body flex flex-col gap-1">
            {lines.map((l) => (
              <li key={l} className="flex items-center gap-2">
                <span className="status-dot status-dot-wait shrink-0" />
                <span className="truncate">{l}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-2">
          <Button variant="primary"
            autoFocus
            disabled={busy}
            onClick={() => void keep()}
            className="border text-sm w-full"
          >
            <Moon className="h-3.5 w-3.5" />
            {tx('quitGuard.keep_working_in_the_background')}
          </Button>
          <Button
            disabled={busy}
            onClick={() => void quitKeepWork()}
            className="text-sm w-full"
            title={
              tx('quitGuard.agent_commands_go_to_the')
            }
          >
            <LogOut className="h-3.5 w-3.5" />
            {idle ? (tx('quitGuard.quit')) : tx('quitGuard.quit_work_goes_on')}
          </Button>
          {!idle && (
            <div className="self-center">
              <DangerButton
                onConfirm={() => void quitStopAll()}
                disabled={busy}
                title={tx('quitGuard.stop_this_app_s_commands')}
                question={tx('quitGuard.stop_everything_and_quit')}
                confirmLabel={tx('quitGuard.stop_and_quit')}
                icon={
                  <span className="inline-flex items-center gap-1 text-xs px-1">
                    <Power className="h-3 w-3" />
                    {tx('quitGuard.quit_and_stop_everything')}
                  </span>
                }
              />
            </div>
          )}
        </div>

        {idle && (
          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
            <Checkbox checked={noAsk} onChange={(e) => setNoAsk(e.target.checked)} />
            {tx('quitGuard.do_not_ask_when_nothing')}
          </label>
        )}
        <p className="text-2xs text-subtle">
          {tx('quitGuard.closing_the_window_red_button')}
        </p>
      </div>
    </div>
  );
};
