import { api } from './api';
import { playWebbeeNotificationSound } from './notifications';
import { setBellUnseenForBadge } from './appBadge';
import { isPreviewRuntime } from './ui-helpers';
import type { BellSource } from '../components/NotificationBell';

/** the bell on this desktop: the gateway's records (the panel's own), the Webbee sound, the count on the app's icon */
export const desktopBellSource: BellSource = {
  list: (limit) => api.listMyNotifications(limit),
  markSeen: () => api.markMyNotificationsSeen(),
  onNewArrived: () => void playWebbeeNotificationSound(),
  onUnseenChange: (n) => setBellUnseenForBadge(n),
  get enabled() {
    return !isPreviewRuntime();
  },
};
