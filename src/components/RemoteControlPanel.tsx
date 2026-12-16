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
import { tx } from '../lib/i18n';
import { Checkbox } from '@imperal/ui-kit/controls';

/**
 * "Control from afar" - one control for a session or the whole account (owner 12-13): pick the places the session is
 * seen and steered from (Telegram, the web panel), Save applies it (nothing switches by itself), "Turn off
 * everywhere" is one click. What steering from afar may and may not do is said right here.
 */
export const RemoteControlPanel: React.FC<{
  /** a session's own control; without it - the whole account */
  sessionId?: string;
  sessionTitle?: string;
  /** inside a row that already says what it is: no own heading */
  compact?: boolean;
  onDone?: () => void;
}> = ({ sessionId, sessionTitle, compact = false, onDone }) => {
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
      setNote(tx('remoteControlPanel.saved'));
      reload();
      onDone?.();
    } catch (e) {
      setNote((tx('remoteControlPanel.not_saved')) + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  };

  const icon = (p: RemotePlace) =>
    p === 'tg' ? <Send className="h-3.5 w-3.5" /> : p === 'ios' ? <Smartphone className="h-3.5 w-3.5" /> : p === 'desktop' ? <Monitor className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />;

  return (
    <div className="flex flex-col gap-2.5 min-w-0 text-xs" data-testid="remote-control-panel">
      {!compact && (
      <div className="flex items-start gap-2">
        <Radio className="h-4 w-4 text-primary shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-body">
            {sessionId
              ? tx('remoteControlPanel.remote_control_of_this_session')
              : tx('remoteControlPanel.remote_control_of_all_sessions')}
          </div>
          <div className="text-2xs text-muted truncate">
            {sessionId ? sessionTitle || sessionId : tx('remoteControlPanel.applies_to_every_session_and')}
          </div>
        </div>
      </div>
      )}

      {/* what remote control is, in one plain paragraph (owner 12-13) */}
      <p className="text-xs leading-snug text-muted">
        {tx('remoteControlPanel.remote_control_is_a_protected')}
      </p>

      {!status && !error && (
        <div className="flex items-center gap-2 text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {tx('remoteControlPanel.loading')}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-danger/40 bg-danger/10 px-2 py-1.5 text-danger">
          {tx('remoteControlPanel.could_not_read_the_setting')}
          {error}
        </div>
      )}

      {status && (
        <>
          {sessionId && (
            <div className="inline-flex surface border p-0.5 self-start">
              {[true, false].map((v) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setAsAccount(v)}
                  className={`px-2 py-0.5 rounded-md text-2xs font-medium ${
 asAccount === v ? 'bg-surface-card text-body shadow-xs' : 'text-muted'
 }`}
                >
                  {v ? (tx('remoteControlPanel.as_for_all')) : tx('remoteControlPanel.its_own')}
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
                  ? tx('remoteControlPanel.not_linked_link_it_in')
                  : tx('remoteControlPanel.when_the_cloud_starts_delivering');
              return (
                <label
                  key={p}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${
 on ? 'border-primary/50 bg-primary/10' : 'border-hair bg-app'
 } ${locked || tgMissing ? 'opacity-60' : 'cursor-pointer'}`}
                  title={tgMissing ? whyMissing : undefined}
                >
                  <Checkbox
                    checked={on}
                    disabled={locked || tgMissing}
                    onChange={(e) => setPlaces((cur) => (e.target.checked ? [...new Set([...cur, p])] : cur.filter((x) => x !== p)))}
                   
                  />
                  <span className="text-primary">{icon(p)}</span>
                  <span className="flex-1 min-w-0">
                    <span className="font-medium text-body">{placeName(p)}</span>
                    <span className="block text-2xs text-muted">
                      {tgMissing
                        ? whyMissing
                        : tx('remoteControlPanel.see_what_the_session_does')}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          <div className="flex items-start gap-1.5 surface border px-2.5 py-2 text-2xs text-muted">
            <ShieldCheck className="h-3.5 w-3.5 text-success shrink-0 mt-0.5" />
            <span>
              {/* the note says what is chosen now, in plain words (owner 12-13: "the text must be right") */}
              {effective.length === 0
                ? tx('remoteControlPanel.off_now_the_session_is')
                : tx('remoteControlPanel.on_now_autopilot_never_from_afar', { places: effective.map((p) => placeName(p)).join(', ') })}
              {dirty && (tx('remoteControlPanel.changes_apply_on_save'))}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              data-size="xs" className="button-base button-primary border"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {tx('remoteControlPanel.save')}
            </button>
            <div className="ml-auto">
              <DangerButton
                onConfirm={async () => {
                  try {
                    await turnOffEverywhere();
                    setNote(tx('remoteControlPanel.turned_off_everywhere'));
                    reload();
                  } catch (e) {
                    setNote((tx('remoteControlPanel.not_turned_off')) + (e instanceof Error ? e.message : String(e)));
                  }
                }}
                title={tx('remoteControlPanel.turn_off_remote_control_everywhere')}
                question={tx('remoteControlPanel.turn_off_everywhere')}
                confirmLabel={tx('remoteControlPanel.turn_off')}
                icon={
                  <span className="inline-flex items-center gap-1 text-2xs px-0.5">
                    <Power className="h-3 w-3" />
                    {tx('remoteControlPanel.turn_off_everywhere_2')}
                  </span>
                }
              />
            </div>
          </div>
          {note && <div className="text-2xs text-muted">{note}</div>}
          {status.via === 'app' && (
            <div className="text-2xs text-subtle">
              {tx('remoteControlPanel.the_cloud_answers_through_the')}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/** A short line for the current state: "Telegram, Web panel" / "off". */
export function remoteSummary(route: RemoteRoute | null | undefined): string {
  if (!route || !route.enabled || route.places.length === 0) return tx('remoteControlPanel.off');
  return route.places.map((p) => placeName(p)).join(', ');
}
