/**
 * The unread number on the app's icon (owner 12-12): replies and questions of Webbee and the agents that came
 * while the window was not in front, plus the bell's unseen notifications. Shown on the Dock icon and beside the
 * menu-bar icon (Rust set_app_badge; over 99 -> "99+"). Bringing the window forward reads the replies; opening the
 * bell clears its part.
 */
import { invokeCommand, isTauriEnvironment } from './bridge';

let replies = 0;
let bell = 0;
let shown = -1;
let listening = false;

export function badgeCount(repliesUnread: number, bellUnseen: number): number {
  return Math.max(0, repliesUnread) + Math.max(0, bellUnseen);
}

function push() {
  const n = badgeCount(replies, bell);
  if (n === shown) return;
  shown = n;
  if (isTauriEnvironment()) invokeCommand('set_app_badge', { count: n }).catch(() => {});
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('focus', () => {
    replies = 0;
    push();
  });
}

/** A reply or question arrived: counted only while the window is not in front. */
export function noteIncomingForBadge() {
  listen();
  if (typeof document !== 'undefined' && document.hasFocus()) return;
  replies += 1;
  push();
}

export function setBellUnseenForBadge(n: number) {
  listen();
  bell = Math.max(0, n);
  push();
}
