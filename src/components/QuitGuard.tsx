import React, { useEffect, useMemo, useState } from 'react';
import { LogOut, Moon, Power, X } from 'lucide-react';
import { DangerButton } from './DangerButton';
import { invokeCommand, isTauriEnvironment, listenEvent } from '../lib/bridge';
import { cancelJob, heldCommands, scanJobs, sendToBackground, stopHeld, type HeldCommand, type LocalJob } from '../lib/localJobs';
import { listOutbox } from '../lib/outbox';
import { sendWebbeeOsNotification } from '../lib/notifications';

/**
 * Closing and quitting, safely (owner 12-13). Closing the window only hides it - Webbee keeps working in the menu
 * bar (told once). Quitting asks first and says what runs now: commands an agent waits for, background jobs,
 * messages waiting to be sent. "Keep in the background" is the default; "Quit, jobs go on" first sends the waited
 * commands to the background (jobs live apart from the app and are found again at the next start); "Quit and stop
 * everything" is two-step. With nothing running it only asks "Quit?", and can be told not to ask again.
 */
const NO_ASK_KEY = 'webbee_quit_no_ask_when_idle';
const HIDDEN_TOLD_KEY = 'webbee_window_hidden_told';

export const QuitGuard: React.FC<{ isRu: boolean }> = ({ isRu }) => {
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
      if (idle && localStorage.getItem(NO_ASK_KEY) === '1') {
        void invokeCommand('app_quit_now');
        return;
      }
      setNoAsk(false);
      setOpen(true);
    });
    const hidden = listenEvent<void>('app-window-hidden', () => {
      if (localStorage.getItem(HIDDEN_TOLD_KEY) === '1') return;
      localStorage.setItem(HIDDEN_TOLD_KEY, '1');
      void sendWebbeeOsNotification(
        isRu ? 'Webbee продолжает работать' : 'Webbee keeps working',
        isRu
          ? 'Окно закрыто, но агенты и задачи идут дальше. Webbee - в строке меню наверху. Выйти совсем: ⌘Q.'
          : 'The window is closed, agents and jobs go on. Webbee is in the menu bar. To quit: Cmd+Q.',
        { force: true }
      );
    });
    return () => {
      void quit.then((fn) => fn());
      void hidden.then((fn) => fn());
    };
  }, [isRu]);

  const idle = held.length === 0 && jobs.length === 0 && waiting === 0;
  const lines = useMemo(() => {
    const out: string[] = [];
    if (held.length) out.push(isRu ? `Агент ждёт команду: ${held.length} (${held.map((h) => h.title).slice(0, 2).join(', ')})` : `An agent waits for a command: ${held.length} (${held.map((h) => h.title).slice(0, 2).join(', ')})`);
    if (jobs.length) out.push(isRu ? `Фоновые задачи: ${jobs.length}` : `Background jobs: ${jobs.length}`);
    if (waiting) out.push(isRu ? `Сообщения ждут отправки: ${waiting}` : `Messages waiting to be sent: ${waiting}`);
    return out;
  }, [held, jobs, waiting, isRu]);

  if (!open) return null;

  const keep = async () => {
    setOpen(false);
    await invokeCommand('app_hide_main').catch(() => {});
  };
  const quitKeepWork = async () => {
    setBusy(true);
    // the commands agents wait for become jobs first, so quitting does not stop them
    for (const sid of new Set(held.map((h) => h.session_id))) await sendToBackground(sid, isRu).catch(() => []);
    if (idle && noAsk) localStorage.setItem(NO_ASK_KEY, '1');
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
      <div className="absolute inset-0 bg-black/55 backdrop-blur-sm" onClick={() => !busy && setOpen(false)} />
      <div role="dialog" aria-modal="true" className="relative w-full max-w-md rounded-2xl border border-hair bg-panel shadow-2xl p-5 flex flex-col gap-4">
        <button
          type="button"
          onClick={() => setOpen(false)}
          disabled={busy}
          className="absolute top-3 right-3 p-1 rounded-md text-muted hover:text-body"
          title={isRu ? 'Отмена - не выходить' : 'Cancel - do not quit'}
        >
          <X className="h-4 w-4" />
        </button>
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-[var(--imp-color-primary)]/15 flex items-center justify-center shrink-0">
            <LogOut className="h-4 w-4 text-primary" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-body">{isRu ? 'Выйти из Webbee?' : 'Quit Webbee?'}</h3>
            <p className="text-xs text-muted mt-0.5">
              {idle
                ? isRu
                  ? 'Сейчас ничего не выполняется.'
                  : 'Nothing is running now.'
                : isRu
                  ? 'Сейчас на этом компьютере идёт работа:'
                  : 'Work is running on this computer:'}
            </p>
          </div>
        </div>

        {!idle && (
          <ul className="rounded-xl border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs text-body flex flex-col gap-1">
            {lines.map((l) => (
              <li key={l} className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />
                <span className="truncate">{l}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-2">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={() => void keep()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
          >
            <Moon className="h-3.5 w-3.5" />
            {isRu ? 'Оставить работать в фоне' : 'Keep working in the background'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void quitKeepWork()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-hair bg-app px-3 py-2 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
            title={
              isRu
                ? 'Команды агентов уйдут в фон, фоновые задачи продолжат, облачные агенты работают в облаке. После запуска всё найдётся снова.'
                : 'Agent commands go to the background, background jobs go on, cloud agents work in the cloud. Everything is found again at the next start.'
            }
          >
            <LogOut className="h-3.5 w-3.5" />
            {idle ? (isRu ? 'Выйти' : 'Quit') : isRu ? 'Выйти, работа продолжится' : 'Quit, work goes on'}
          </button>
          {!idle && (
            <div className="self-center">
              <DangerButton
                onConfirm={() => void quitStopAll()}
                disabled={busy}
                title={isRu ? 'Остановить команды и фоновые задачи этого приложения и выйти' : 'Stop this app’s commands and background jobs, then quit'}
                question={isRu ? 'Остановить всё и выйти?' : 'Stop everything and quit?'}
                confirmLabel={isRu ? 'Остановить и выйти' : 'Stop and quit'}
                icon={
                  <span className="inline-flex items-center gap-1 text-[11px] px-1">
                    <Power className="h-3 w-3" />
                    {isRu ? 'Выйти и остановить всё' : 'Quit and stop everything'}
                  </span>
                }
              />
            </div>
          )}
        </div>

        {idle && (
          <label className="flex items-center gap-2 text-[11px] text-muted cursor-pointer select-none">
            <input type="checkbox" checked={noAsk} onChange={(e) => setNoAsk(e.target.checked)} className="accent-[var(--imp-color-primary)]" />
            {isRu ? 'Не спрашивать, когда ничего не выполняется' : 'Do not ask when nothing is running'}
          </label>
        )}
        <p className="text-[10px] text-subtle">
          {isRu
            ? 'Закрыть окно (красная кнопка) - не выход: Webbee остаётся в строке меню и работает дальше.'
            : 'Closing the window (red button) is not quitting: Webbee stays in the menu bar and keeps working.'}
        </p>
      </div>
    </div>
  );
};
