import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Volume2, VolumeX } from 'lucide-react';
import type { BellNotification } from '../lib/api';
import { tx } from '../lib/i18n';

const POLL_MS = 30_000;

/** "just now", "5 min ago", "2 h ago", "3 d ago", else the date (the panel's bell wording). */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (!iso || Number.isNaN(then)) return iso || '';
  const secs = Math.max(0, Math.floor((now - then) / 1000));
  if (secs < 60) return tx('notificationBell.just_now');
  const mins = Math.floor(secs / 60);
  if (mins < 60) return tx('notificationBell.min_ago', { mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return tx('notificationBell.h_ago', { hrs });
  const days = Math.floor(hrs / 24);
  if (days < 7) return tx('notificationBell.d_ago', { days });
  return new Date(then).toLocaleDateString();
}

function exactTime(iso: string): string {
  const then = Date.parse(iso);
  if (!iso || Number.isNaN(then)) return '';
  return new Intl.DateTimeFormat(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(then));
}

const CHIP_STYLES: Record<string, string> = {
  credits: 'bg-success/15 text-success ring-1 ring-success/30',
  byollm: 'bg-info/15 text-info ring-1 ring-info/30',
};

/**
 * The bell, as in the panel (owner 12-12): the same records and the same "seen" mark as the panel, a badge with the
 * unseen count, polled every 30 s and on open; a new record plays the Webbee sound when sound is on. The sound
 * switch sits in the bell's own header, where notifications are (owner: "в удобном месте").
 */
/** where the bell's records come from (the host: the desktop's gateway client, the panel's) */
export interface BellSource {
  list: (limit: number) => Promise<{ available: boolean; items: BellNotification[]; unseen: number }>;
  markSeen: () => Promise<unknown>;
  /** a new record arrived while the sound is on */
  onNewArrived?: () => void;
  /** the unseen count changed (the desktop puts it on the app's icon) */
  onUnseenChange?: (unseen: number) => void;
  /** false: show nothing from a server (preview) */
  enabled?: boolean;
}

export const NotificationBell: React.FC<{
  source: BellSource;
  soundOn: boolean;
  onToggleSound: (next: boolean) => void;
  /** owned by the header: one card of the header is open at a time (owner 12-12) */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}> = ({ source, soundOn, onToggleSound, open: openProp, onOpenChange }) => {
  const [openLocal, setOpenLocal] = useState(false);
  const open = openProp ?? openLocal;
  const setOpen = (next: boolean | ((v: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(open) : next;
    if (onOpenChange) onOpenChange(value);
    else setOpenLocal(value);
  };
  const [items, setItems] = useState<BellNotification[]>([]);
  const [unseen, setUnseen] = useState(0);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lastTopRef = useRef<string | null>(null);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const boxRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (source.enabled === false) return;
    try {
      const res = await source.list(30);
      setAvailable(res.available);
      setItems(res.items);
      setUnseen(res.unseen);
      source.onUnseenChange?.(res.unseen);
      setError(null);
      const top = res.items[0] ? `${res.items[0].timestamp}|${res.items[0].message}` : null;
      if (lastTopRef.current !== null && top && top !== lastTopRef.current && soundRef.current) {
        source.onNewArrived?.();
      }
      lastTopRef.current = top ?? '';
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [source]);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    void load().then(() => {
      void source.markSeen().then(() => {
        setUnseen(0);
        source.onUnseenChange?.(0);
      }).catch(() => {});
    });
  }, [open, load, source]);
  // open/close is the header's (open + onOpenChange): the header's popover rule covers the bell too

  const label = tx('notificationBell.notifications');
  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        data-testid="desktop-bell-btn"
        aria-label={unseen > 0 ? `${label}: ${unseen}` : label}
        aria-expanded={open}
        title={soundOn ? label : `${label} · ${tx('notificationBell.sound_off')}`}
        onClick={() => setOpen((v) => !v)}
        data-size="xs" className="button-ghost icon-btn relative h-8 w-8"
      >
        {soundOn ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        {unseen > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-danger-fill text-on-danger-fill text-2xs font-bold leading-4 text-center">
            {unseen > 99 ? '99+' : unseen}
          </span>
        )}
      </button>
      {open && (
        <div
          data-testid="desktop-bell-panel"
          className="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-24px)] surface-overlay border z-50 overflow-hidden"
        >
          <div className="flex items-center justify-between px-3 py-2 border-b divide-hairline">
            <span className="text-sm font-semibold text-body">{label}</span>
            <button
              type="button"
              data-testid="desktop-bell-sound"
              role="switch"
              aria-checked={soundOn}
              aria-label={soundOn ? (tx('notificationBell.mute_notification_sound')) : tx('notificationBell.unmute_notification_sound')}
              title={soundOn ? (tx('notificationBell.notification_sound_on')) : tx('notificationBell.notification_sound_off')}
              onClick={() => onToggleSound(!soundOn)}
              className={`h-7 w-7 inline-flex items-center justify-center rounded-lg transition-colors hover:bg-card ${
 soundOn ? 'text-primary' : 'text-muted'
 }`}
            >
              {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            </button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {!available ? (
              <div className="p-4 text-xs text-muted">
                {tx('notificationBell.notifications_will_appear_here_after')}
              </div>
            ) : error ? (
              <div className="p-4 text-xs text-danger">{error}</div>
            ) : items.length === 0 ? (
              <div className="p-4 text-xs text-muted">{tx('notificationBell.nothing_new_yet')}</div>
            ) : (
              items.map((n, i) => (
                <div key={`${n.timestamp}_${i}`} className="px-3 py-2.5 border-b divide-hairline last:border-b-0">
                  <div className="text-[13px] text-body whitespace-pre-wrap break-words">{n.message}</div>
                  {n.chips.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {n.chips.map((c, ci) => (
                        <span
                          key={ci}
                          className={`rounded px-1.5 py-0.5 text-2xs ${CHIP_STYLES[c.kind] ?? 'bg-card text-subtle'}`}
                        >
                          {c.label}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="mt-1 text-2xs text-subtle" title={exactTime(n.timestamp)}>
                    {relativeTime(n.timestamp)}
                    {exactTime(n.timestamp) ? ` · ${exactTime(n.timestamp)}` : ''}
                    {n.extension_id ? ` · ${n.extension_id}` : ''}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
