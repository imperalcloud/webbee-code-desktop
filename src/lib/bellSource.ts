import { api } from './api';
import { listenEvent } from './bridge';
import { playWebbeeNotificationSound } from './notifications';
import { setBellUnseenForBadge } from './appBadge';
import { isPreviewRuntime } from './ui-helpers';
import type { BellSource } from '@imperal/ui-kit/shell';

/** the bell on this desktop: the gateway's records (the panel's own), the Webbee sound, the count on the app's icon */
function subscribeBell(onChange: () => void): () => void {
  let off: Array<() => void> = [];
  let gone = false;
  for (const name of ['hub_notifications', 'hub_events_reconnect']) {
    void listenEvent<unknown>(name, () => onChange()).then((fn) => {
      if (gone) fn();
      else off.push(fn);
    });
  }
  return () => {
    gone = true;
    off.forEach((fn) => fn());
    off = [];
  };
}

export const desktopBellSource: BellSource = {
  list: (limit, options) => api.listMyNotifications(limit, options),
  markSeen: () => api.markMyNotificationsSeen(),
  onNewArrived: () => void playWebbeeNotificationSound(),
  onUnseenChange: (n) => setBellUnseenForBadge(n),
  // the one bell (owner 12-18): a record added or seen on any device re-reads this bell at once (the stream reader's
  // hub_notifications); after a reconnect too, since frames may have been missed
  subscribe: subscribeBell,
  get enabled() {
    return !isPreviewRuntime();
  },
};

/** The home feed (kit 0.14.0): the same records as the bell, live, paged with before -- but quiet: no sound, no badge
 * and never marking anything seen (the bell does that). One object for the app's life, so the feed subscribes once. */
export const desktopFeedSource: BellSource = {
  list: (limit, options) => api.listMyNotifications(limit, options),
  markSeen: async () => undefined,
  subscribe: subscribeBell,
  get enabled() {
    return !isPreviewRuntime();
  },
};
