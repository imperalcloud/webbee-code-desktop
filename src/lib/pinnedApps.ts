/**
 * The apps pinned to the narrow rail - the Panel's rules 1:1 (imperal-panel src/lib/pinned-apps.ts), so the desktop
 * and the Panel show the same rail (owner 12-16: "exactly as in the Panel, through the same endpoints, no second
 * logic"). The pins live in one account attribute, `pinned_apps`: app ids joined by commas, in the user's order
 * (GET /v1/auth/me -> attributes.pinned_apps). The server keeps a pin when the app is uninstalled; like the Panel,
 * the rail shows only pins whose app is installed (GET /v1/me/extensions), so an uninstalled app drops off.
 */

export const MAX_PINNED = 12;
/** Built-in marketplace apps permanently anchored in the left rail (cannot be removed) */
export const PERMANENT_RAIL_APPS = ['mail', 'notes'] as const;
/** shown when nothing pinned is installed (the Panel's DEFAULT_PINNED), only those that are installed */
export const DEFAULT_PINNED = ['mail', 'notes', 'automations', 'tasks'];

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

/** pin or unpin (the Panel's toggle): permanent rail apps (notes, mail) cannot be removed */
export function togglePinned(pinned: string[], appId: string): string[] {
  if ((PERMANENT_RAIL_APPS as readonly string[]).includes(appId)) {
    return pinned.includes(appId) ? pinned : [appId, ...pinned].slice(0, MAX_PINNED);
  }
  if (pinned.includes(appId)) return pinned.filter((id) => id !== appId);
  if (pinned.length >= MAX_PINNED) return pinned;
  return [...pinned, appId];
}

/** the pins to show: permanent apps (mail, notes) always kept, plus user-pinned installed apps */
export function resolvePinned(pinned: string[], installedIds: Iterable<string>): string[] {
  const installed = new Set(installedIds);
  const kept = pinned.filter((id) => installed.has(id));
  const base = kept.length > 0 ? kept : DEFAULT_PINNED.filter((id) => installed.has(id));
  const merged = [...base];
  for (const perm of [...PERMANENT_RAIL_APPS].reverse()) {
    if (installed.has(perm) && !merged.includes(perm)) {
      merged.unshift(perm);
    }
  }
  return merged.slice(0, MAX_PINNED);
}
