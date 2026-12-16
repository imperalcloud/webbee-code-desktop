/**
 * The apps pinned to the narrow rail - the Panel's rules 1:1 (imperal-panel src/lib/pinned-apps.ts), so the desktop
 * and the Panel show the same rail (owner 12-16: "exactly as in the Panel, through the same endpoints, no second
 * logic"). The pins live in one account attribute, `pinned_apps`: app ids joined by commas, in the user's order
 * (GET /v1/auth/me -> attributes.pinned_apps). The server keeps a pin when the app is uninstalled; like the Panel,
 * the rail shows only pins whose app is installed (GET /v1/me/extensions), so an uninstalled app drops off.
 */

export const MAX_PINNED = 12;
/** shown when nothing pinned is installed (the Panel's DEFAULT_PINNED), only those that are installed */
export const DEFAULT_PINNED = ['automations', 'notes', 'tasks', 'mail'];

/** "a, b,a,,c" -> ['a','b','c']: trimmed, no blanks, no repeats, at most MAX_PINNED, order kept */
export function parsePinned(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= MAX_PINNED) break;
  }
  return out;
}

/** pin or unpin (the Panel's toggle): a pinned app leaves; a new one goes to the end; at the cap nothing changes */
export function togglePinned(pinned: string[], appId: string): string[] {
  if (pinned.includes(appId)) return pinned.filter((id) => id !== appId);
  if (pinned.length >= MAX_PINNED) return pinned;
  return [...pinned, appId];
}

/** the pins to show: in the user's order, only installed apps; none left -> the defaults that are installed */
export function resolvePinned(pinned: string[], installedIds: Iterable<string>): string[] {
  const installed = new Set(installedIds);
  const kept = pinned.filter((id) => installed.has(id));
  if (kept.length > 0) return kept;
  return DEFAULT_PINNED.filter((id) => installed.has(id));
}
