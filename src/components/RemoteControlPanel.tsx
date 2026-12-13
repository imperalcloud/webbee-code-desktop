import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Loader2, Monitor, Radio, Send, ShieldCheck, Smartphone, Power } from 'lucide-react';
import { DangerButton } from './DangerButton';
import {
  REMOTE_PLACES,
  placeAvailable,
  placeName,
  saveRemoteRoute,
  turnOffEverywhere,
  useRemoteStatus,
  type RemotePlace,
  type RemoteRoute,
} from '../lib/remoteControl';

/**
 * "Control from afar" - one control for a session or the whole account (owner 12-13): pick the places the session is
 * seen and steered from (Telegram, the web panel), Save applies it (nothing switches by itself), "Turn off
 * everywhere" is one click. What steering from afar may and may not do is said right here.
 */
export const RemoteControlPanel: React.FC<{
  isRu: boolean;
  /** a session's own control; without it - the whole account */
  sessionId?: string;
  sessionTitle?: string;
  /** inside a row that already says what it is: no own heading */
  compact?: boolean;
  onDone?: () => void;
}> = ({ isRu, sessionId, sessionTitle, compact = false, onDone }) => {
  const { status, error, reload } = useRemoteStatus(true, true);
  const tab = useMemo(() => (sessionId ? status?.tabs.find((t) => t.session_id === sessionId) : undefined), [status, sessionId]);
  // a session: its own places, or "as the account"
  const [asAccount, setAsAccount] = useState(true);
  const [places, setPlaces] = useState<RemotePlace[]>([]);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!status) return;
    setAsAccount(Boolean(sessionId) && !tab?.route);
    const base = sessionId ? tab?.route ?? status.account : status.account;
    setPlaces(base.enabled ? base.places : []);
  }, [status, sessionId, tab]);

  const effective = sessionId && asAccount ? status?.account.places ?? [] : places;
  const dirty =
    !!status &&
    (sessionId
      ? asAccount !== !tab?.route || (!asAccount && places.join() !== (tab?.route?.enabled ? tab.route.places : []).join())
      : places.join() !== (status.account.enabled ? status.account.places : []).join());

  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      await saveRemoteRoute(sessionId && asAccount ? null : { enabled: places.length > 0, places }, sessionId);
      setNote(isRu ? 'Сохранено.' : 'Saved.');
      reload();
      onDone?.();
    } catch (e) {
      setNote((isRu ? 'Не сохранилось: ' : 'Not saved: ') + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  };

  const icon = (p: RemotePlace) =>
    p === 'tg' ? <Send className="h-3.5 w-3.5" /> : p === 'ios' ? <Smartphone className="h-3.5 w-3.5" /> : p === 'desktop' ? <Monitor className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />;

  return (
    <div className="flex flex-col gap-2.5 min-w-0 text-[11px]" data-testid="remote-control-panel">
      {!compact && (
      <div className="flex items-start gap-2">
        <Radio className="h-4 w-4 text-[var(--imp-color-primary)] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[var(--imp-color-text)]">
            {sessionId
              ? isRu ? 'Удалённое управление этой сессией' : 'Remote control of this session'
              : isRu ? 'Удалённое управление всеми сессиями' : 'Remote control of all sessions'}
          </div>
          <div className="text-[10px] text-[var(--imp-color-text-muted)] truncate">
            {sessionId ? sessionTitle || sessionId : isRu ? 'Действует для каждой сессии и новых, если у сессии нет своей настройки' : 'Applies to every session and new ones, unless a session has its own'}
          </div>
        </div>
      </div>
      )}

      {/* what remote control is, in one plain paragraph (owner 12-13) */}
      <p className="text-[11px] leading-snug text-[var(--imp-color-text-muted)]">
        {isRu
          ? 'Удалённое управление - защищённый канал между твоими устройствами. Сессию, которая идёт в терминале или в этом приложении, видно в Telegram, веб-панели, телефоне или на этом десктопе - и оттуда же ей можно писать, останавливать её, отвечать на её вопросы. Канал только твой: вход по твоему аккаунту, каждое действие видно в ленте сессии.'
          : 'Remote control is a protected channel between your own devices. A session running in the terminal or in this app can be seen in Telegram, the web panel, your phone or this desktop - and written to, stopped and answered from there. The channel is yours only: your own account signs in, and every action shows in the session’s feed.'}
      </p>

      {!status && !error && (
        <div className="flex items-center gap-2 text-[var(--imp-color-text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {isRu ? 'Загружаю…' : 'Loading…'}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-red-500">
          {isRu ? 'Не удалось прочитать настройку: ' : 'Could not read the setting: '}
          {error}
        </div>
      )}

      {status && (
        <>
          {sessionId && (
            <div className="inline-flex rounded-lg bg-[var(--imp-color-surface-0)] border border-[var(--imp-color-border-subtle)] p-0.5 self-start">
              {[true, false].map((v) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setAsAccount(v)}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                    asAccount === v ? 'bg-[var(--imp-color-surface-card)] text-[var(--imp-color-text)] shadow-xs' : 'text-[var(--imp-color-text-muted)]'
                  }`}
                >
                  {v ? (isRu ? 'Как для всех' : 'As for all') : isRu ? 'Своя настройка' : 'Its own'}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            {REMOTE_PLACES.map((p) => {
              const on = effective.includes(p);
              const locked = Boolean(sessionId && asAccount);
              const tgMissing = (p === 'tg' && status.telegramLinked === false) || !placeAvailable(p, status);
              const whyMissing =
                p === 'tg' && status.telegramLinked === false
                  ? isRu ? 'не привязан - привяжи в панели' : 'not linked - link it in the panel'
                  : isRu ? 'будет, когда облако начнёт туда транслировать' : 'when the cloud starts delivering there';
              return (
                <label
                  key={p}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${
                    on ? 'border-[var(--imp-color-primary)]/50 bg-[var(--imp-color-primary)]/10' : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]'
                  } ${locked || tgMissing ? 'opacity-60' : 'cursor-pointer'}`}
                  title={tgMissing ? whyMissing : undefined}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={locked || tgMissing}
                    onChange={(e) => setPlaces((cur) => (e.target.checked ? [...new Set([...cur, p])] : cur.filter((x) => x !== p)))}
                    className="accent-[var(--imp-color-primary)]"
                  />
                  <span className="text-[var(--imp-color-primary)]">{icon(p)}</span>
                  <span className="flex-1 min-w-0">
                    <span className="font-medium text-[var(--imp-color-text)]">{placeName(p, isRu)}</span>
                    <span className="block text-[10px] text-[var(--imp-color-text-muted)]">
                      {tgMissing
                        ? whyMissing
                        : isRu ? 'видно, что делает сессия, и можно писать ей оттуда' : 'see what the session does and write to it from there'}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          <div className="flex items-start gap-1.5 rounded-lg border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-2.5 py-2 text-[10px] text-[var(--imp-color-text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
            <span>
              {/* the note says what is chosen now, in plain words (owner 12-13: "the text must be right") */}
              {effective.length === 0
                ? isRu
                  ? 'Сейчас выключено: сессию не видно с других устройств и ей нельзя писать оттуда.'
                  : 'Off now: the session is not seen from other devices and cannot be written to from there.'
                : isRu
                  ? `Сейчас включено: ${effective.map((p) => placeName(p, true)).join(', ')}. Включить автопилот издалека нельзя - об этом всегда спросят здесь.`
                  : `On now: ${effective.map((p) => placeName(p, false)).join(', ')}. Autopilot can never be switched on from afar - it is always asked here.`}
              {dirty && (isRu ? ' Изменения применятся после «Сохранить».' : ' Changes apply on Save.')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold disabled:opacity-40"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isRu ? 'Сохранить' : 'Save'}
            </button>
            <div className="ml-auto">
              <DangerButton
                onConfirm={async () => {
                  try {
                    await turnOffEverywhere();
                    setNote(isRu ? 'Выключено везде.' : 'Turned off everywhere.');
                    reload();
                  } catch (e) {
                    setNote((isRu ? 'Не выключилось: ' : 'Not turned off: ') + (e instanceof Error ? e.message : String(e)));
                  }
                }}
                title={isRu ? 'Выключить удалённое управление везде - для всех сессий' : 'Turn off remote control everywhere - every session'}
                question={isRu ? 'Выключить везде?' : 'Turn off everywhere?'}
                confirmLabel={isRu ? 'Выключить' : 'Turn off'}
                icon={
                  <span className="inline-flex items-center gap-1 text-[10px] px-0.5">
                    <Power className="h-3 w-3" />
                    {isRu ? 'Выключить везде' : 'Turn off everywhere'}
                  </span>
                }
              />
            </div>
          </div>
          {note && <div className="text-[10px] text-[var(--imp-color-text-muted)]">{note}</div>}
          {status.via === 'app' && (
            <div className="text-[10px] text-[var(--imp-color-text-subtle)]">
              {isRu ? 'Облако сейчас отвечает через приложение Coding Remote: каждое действие здесь стоит 10 кредитов.' : 'The cloud answers through the Coding Remote app right now: each action here costs 10 credits.'}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/** A short line for the current state: "Telegram, Web panel" / "off". */
export function remoteSummary(route: RemoteRoute | null | undefined, isRu: boolean): string {
  if (!route || !route.enabled || route.places.length === 0) return isRu ? 'выключено' : 'off';
  return route.places.map((p) => placeName(p, isRu)).join(', ');
}
