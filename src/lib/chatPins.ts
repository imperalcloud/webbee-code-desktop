/**
 * Cloud-synchronized Pinned Chat Messages & Pinned Excerpts store (Local-First + Gateway Attributes).
 *
 * Sync contract (aligned with `imperal-panel` and Auth Gateway `PATCH /v1/me/attributes`):
 * - Uses canonical account attribute keys `webbee_chat_pins_v1` and `webbee_chat_pin_excerpts_v1`
 *   so pins created in Desktop immediately sync with Web Panel and other devices.
 * - Supports merging dedicated per-conversation `pins[]` arrays when Gateway returns them
 *   in `GET /v1/conversations/{id}/messages` or SSE `pins_updated` events.
 * - Zero-Trust owner isolation: switching accounts or logging out isolates per-user state cleanly.
 */

import { isTauriEnvironment } from './bridge';
import {
  loadOrMigrateKvJson,
  scrubLegacyLocalStorageKeys,
  writeKvJson,
} from './kvState';

export interface ChatPinExcerpt {
  id: string;
  messageId: string;
  author: string;
  text: string;
}

export type ChatPinsMap = Record<string, string[]>;
export type ChatPinExcerptsMap = Record<string, ChatPinExcerpt[]>;

export interface ChatPinsSyncPatch {
  webbee_chat_pins_v1?: string;
  webbee_chat_pin_excerpts_v1?: string;
}

export interface ServerConversationPin {
  id?: string;
  message_id?: string;
  messageId?: string;
  label?: string;
  role?: string;
}

export type ChatPinsCloudWriter = (patch: ChatPinsSyncPatch) => Promise<unknown>;

export const CHAT_PINS_ATTR_KEY = 'webbee_chat_pins_v1';
export const CHAT_PIN_EXCERPTS_ATTR_KEY = 'webbee_chat_pin_excerpts_v1';

const MAX_CONVS = 200;
const MAX_PINS_PER_CONV = 60;
const MAX_EXCERPTS_PER_CONV = 40;
const MAX_EXCERPT_LEN = 240;
const CLOUD_DEBOUNCE_MS = 350;

let activeOwner = 'anon';
let hydratedOwner: string | null = null;
let pinsByConv: ChatPinsMap = {};
let excerptsByConv: ChatPinExcerptsMap = {};
let revision = 0;
let cloudWriter: ChatPinsCloudWriter | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPins = false;
let pendingExcerpts = false;
const listeners = new Set<() => void>();

function normalizeOwner(ownerId: string | null | undefined): string {
  const clean = typeof ownerId === 'string' ? ownerId.trim() : '';
  return clean || 'anon';
}

function normalizeConvId(convId: string | null | undefined): string {
  return typeof convId === 'string' ? convId.trim() : '';
}

function pinsKey(owner: string): string {
  return owner === 'anon' ? CHAT_PINS_ATTR_KEY : `${CHAT_PINS_ATTR_KEY}:${owner}`;
}

function excerptsKey(owner: string): string {
  return owner === 'anon' ? CHAT_PIN_EXCERPTS_ATTR_KEY : `${CHAT_PIN_EXCERPTS_ATTR_KEY}:${owner}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function notify(): void {
  revision += 1;
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch {
      // keep notifying listeners
    }
  }
}

export function parseChatPinsMap(raw: unknown): ChatPinsMap {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: ChatPinsMap = {};
  let convCount = 0;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (convCount >= MAX_CONVS) break;
    const cid = normalizeConvId(k);
    if (!cid || !Array.isArray(v)) continue;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of v) {
      if (unique.length >= MAX_PINS_PER_CONV) break;
      const mid = typeof item === 'string' ? item.trim() : '';
      if (!mid || seen.has(mid)) continue;
      seen.add(mid);
      unique.push(mid);
    }
    if (unique.length > 0) {
      out[cid] = unique;
      convCount += 1;
    }
  }
  return out;
}

export function parseChatPinExcerptsMap(raw: unknown): ChatPinExcerptsMap {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: ChatPinExcerptsMap = {};
  let convCount = 0;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (convCount >= MAX_CONVS) break;
    const cid = normalizeConvId(k);
    if (!cid || !Array.isArray(v)) continue;
    const list: ChatPinExcerpt[] = [];
    const seen = new Set<string>();
    for (const entry of v) {
      if (list.length >= MAX_EXCERPTS_PER_CONV) break;
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const messageId = typeof rec.messageId === 'string' ? rec.messageId.trim() : '';
      const author = typeof rec.author === 'string' ? rec.author.trim() : 'Webbee';
      const text = typeof rec.text === 'string' ? rec.text.trim().slice(0, MAX_EXCERPT_LEN) : '';
      if (!id || !text || seen.has(id)) continue;
      seen.add(id);
      list.push({ id, messageId, author: author || 'Webbee', text });
    }
    if (list.length > 0) {
      out[cid] = list;
      convCount += 1;
    }
  }
  return out;
}

function ensureHydrated(): void {
  if (hydratedOwner === activeOwner) return;
  hydratedOwner = activeOwner;
  pinsByConv = {};
  excerptsByConv = {};
  const ls = getStorage();
  if (!ls) return;
  try {
    const scopedPins = ls.getItem(pinsKey(activeOwner));
    const legacyPins = activeOwner !== 'anon' ? ls.getItem(CHAT_PINS_ATTR_KEY) : null;
    if (scopedPins) pinsByConv = parseChatPinsMap(scopedPins);
    else if (legacyPins) pinsByConv = parseChatPinsMap(legacyPins);

    const scopedEx = ls.getItem(excerptsKey(activeOwner));
    const legacyEx = activeOwner !== 'anon' ? ls.getItem(CHAT_PIN_EXCERPTS_ATTR_KEY) : null;
    if (scopedEx) excerptsByConv = parseChatPinExcerptsMap(scopedEx);
    else if (legacyEx) excerptsByConv = parseChatPinExcerptsMap(legacyEx);
  } catch {
    // ignore storage errors
  }
}

function writeLocalStorage(): void {
  if (activeOwner !== 'anon') {
    void writeKvJson(CHAT_PINS_ATTR_KEY, pinsByConv).catch(() => {});
    void writeKvJson(CHAT_PIN_EXCERPTS_ATTR_KEY, excerptsByConv).catch(() => {});
  }
  // Zero-Trust: in Tauri Desktop runtime, business data lives strictly in per-user SQLite kv_state, never localStorage.
  if (isTauriEnvironment()) {
    scrubLegacyLocalStorageKeys([
      pinsKey(activeOwner),
      excerptsKey(activeOwner),
      CHAT_PINS_ATTR_KEY,
      CHAT_PIN_EXCERPTS_ATTR_KEY,
    ]);
    return;
  }
  const ls = getStorage();
  if (!ls) return;
  try {
    ls.setItem(pinsKey(activeOwner), JSON.stringify(pinsByConv));
    ls.setItem(excerptsKey(activeOwner), JSON.stringify(excerptsByConv));
  } catch {
    // ignore quota errors
  }
}

/**
 * Hydrates pinned messages & excerpts from per-user SQLite `kv_state`
 * (migrating once and scrubbing legacy `localStorage` keys for Zero-Trust isolation).
 */
export async function hydrateChatPinsFromKvState(): Promise<boolean> {
  if (activeOwner === 'anon') return false;
  const ownerAtStart = activeOwner;
  try {
    const [kvPins, kvExcerpts] = await Promise.all([
      loadOrMigrateKvJson<ChatPinsMap>(
        CHAT_PINS_ATTR_KEY,
        [pinsKey(ownerAtStart), CHAT_PINS_ATTR_KEY],
        (raw) => parseChatPinsMap(raw)
      ),
      loadOrMigrateKvJson<ChatPinExcerptsMap>(
        CHAT_PIN_EXCERPTS_ATTR_KEY,
        [excerptsKey(ownerAtStart), CHAT_PIN_EXCERPTS_ATTR_KEY],
        (raw) => parseChatPinExcerptsMap(raw)
      ),
    ]);
    if (activeOwner !== ownerAtStart) return false;
    const attrs: Record<string, unknown> = {};
    if (kvPins && Object.keys(kvPins).length > 0) attrs[CHAT_PINS_ATTR_KEY] = kvPins;
    if (kvExcerpts && Object.keys(kvExcerpts).length > 0) attrs[CHAT_PIN_EXCERPTS_ATTR_KEY] = kvExcerpts;
    if (Object.keys(attrs).length === 0) return false;
    return hydrateChatPinsFromCloudAttributes(attrs);
  } catch {
    return false;
  }
}

export async function flushChatPinsToCloud(): Promise<void> {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  const writer = cloudWriter;
  if (!writer || activeOwner === 'anon') {
    pendingPins = false;
    pendingExcerpts = false;
    return;
  }
  const patch: ChatPinsSyncPatch = {};
  if (pendingPins) {
    patch.webbee_chat_pins_v1 = JSON.stringify(pinsByConv);
    pendingPins = false;
  }
  if (pendingExcerpts) {
    patch.webbee_chat_pin_excerpts_v1 = JSON.stringify(excerptsByConv);
    pendingExcerpts = false;
  }
  if (!patch.webbee_chat_pins_v1 && !patch.webbee_chat_pin_excerpts_v1) return;
  try {
    await writer(patch);
  } catch {
    // keep local-first state; next mutation or reconnect retries
  }
}

function scheduleCloudPush(kind: 'pins' | 'excerpts'): void {
  if (kind === 'pins') pendingPins = true;
  else pendingExcerpts = true;
  if (!cloudWriter || activeOwner === 'anon') return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void flushChatPinsToCloud();
  }, CLOUD_DEBOUNCE_MS);
}

export function setChatPinsCloudWriter(writer: ChatPinsCloudWriter | null): void {
  cloudWriter = writer;
  if (writer && activeOwner !== 'anon' && (pendingPins || pendingExcerpts)) {
    scheduleCloudPush(pendingPins ? 'pins' : 'excerpts');
  }
}

export function setChatPinsOwner(ownerId: string | null | undefined): void {
  const next = normalizeOwner(ownerId);
  if (next === activeOwner && hydratedOwner === next) return;
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  pendingPins = false;
  pendingExcerpts = false;
  activeOwner = next;
  hydratedOwner = null;
  pinsByConv = {};
  excerptsByConv = {};
  ensureHydrated();
  notify();
  if (isTauriEnvironment() && next !== 'anon') {
    void hydrateChatPinsFromKvState();
  }
}

export function subscribeChatPins(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getChatPinsRevision(): number {
  return revision;
}

export function getPinnedMessageIds(convId: string | null | undefined): string[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  if (!cid) return [];
  return pinsByConv[cid] ? [...pinsByConv[cid]] : [];
}

export function getPinnedExcerpts(convId: string | null | undefined): ChatPinExcerpt[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  if (!cid) return [];
  return excerptsByConv[cid] ? excerptsByConv[cid].map((e) => ({ ...e })) : [];
}

export function togglePinnedMessage(
  convId: string | null | undefined,
  messageId: string
): string[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  const mid = String(messageId || '').trim();
  if (!cid || !mid) return getPinnedMessageIds(convId);

  if (mid.startsWith('excerpt:')) {
    removePinnedExcerpt(cid, mid);
    return getPinnedMessageIds(cid);
  }

  const cur = pinsByConv[cid] || [];
  const nextList = cur.includes(mid)
    ? cur.filter((id) => id !== mid)
    : [...cur, mid].slice(-MAX_PINS_PER_CONV);

  if (nextList.length === 0) {
    const copy = { ...pinsByConv };
    delete copy[cid];
    pinsByConv = copy;
  } else {
    pinsByConv = { ...pinsByConv, [cid]: nextList };
  }
  writeLocalStorage();
  scheduleCloudPush('pins');
  notify();
  return [...nextList];
}

export function addPinnedExcerpt(
  convId: string | null | undefined,
  input: { messageId: string; author: string; text: string; id?: string }
): ChatPinExcerpt[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  const cleanText = String(input.text || '').trim().slice(0, MAX_EXCERPT_LEN);
  if (!cid || !cleanText) return getPinnedExcerpts(convId);

  const messageId = String(input.messageId || '').trim();
  const author = String(input.author || '').trim() || 'Webbee';
  const cur = excerptsByConv[cid] || [];
  if (cur.some((item) => item.messageId === messageId && item.text === cleanText)) {
    return cur.map((e) => ({ ...e }));
  }

  const id =
    typeof input.id === 'string' && input.id.trim()
      ? input.id.trim()
      : `excerpt:${messageId || 'msg'}:${Date.now()}`;
  const nextList = [...cur, { id, messageId, author, text: cleanText }].slice(
    -MAX_EXCERPTS_PER_CONV
  );
  excerptsByConv = { ...excerptsByConv, [cid]: nextList };
  writeLocalStorage();
  scheduleCloudPush('excerpts');
  notify();
  return nextList.map((e) => ({ ...e }));
}

export function removePinnedExcerpt(
  convId: string | null | undefined,
  excerptId: string
): ChatPinExcerpt[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  const eid = String(excerptId || '').trim();
  if (!cid || !eid) return getPinnedExcerpts(convId);

  const cur = excerptsByConv[cid] || [];
  const nextList = cur.filter((item) => item.id !== eid);
  if (nextList.length === cur.length) return cur.map((e) => ({ ...e }));

  if (nextList.length === 0) {
    const copy = { ...excerptsByConv };
    delete copy[cid];
    excerptsByConv = copy;
  } else {
    excerptsByConv = { ...excerptsByConv, [cid]: nextList };
  }
  writeLocalStorage();
  scheduleCloudPush('excerpts');
  notify();
  return nextList.map((e) => ({ ...e }));
}

export function removePinnedExcerptByMatch(
  convId: string | null | undefined,
  messageId: string,
  text: string
): ChatPinExcerpt[] {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  const cleanText = String(text || '').trim().slice(0, MAX_EXCERPT_LEN);
  if (!cid || !cleanText) return getPinnedExcerpts(convId);
  const cur = excerptsByConv[cid] || [];
  const match = cur.find((item) => item.messageId === messageId && item.text === cleanText);
  if (!match) return cur.map((e) => ({ ...e }));
  return removePinnedExcerpt(cid, match.id);
}

/**
 * Merges cloud account attributes (`webbee_chat_pins_v1` & `webbee_chat_pin_excerpts_v1`
 * from `/v1/auth/me` or `/v1/me/attributes`) into the local-first store without losing
 * local pins that have not been pushed yet.
 */
export function hydrateChatPinsFromCloudAttributes(
  attrs: Record<string, unknown> | null | undefined
): boolean {
  ensureHydrated();
  if (!attrs || typeof attrs !== 'object') return false;
  let changed = false;

  if (CHAT_PINS_ATTR_KEY in attrs && attrs[CHAT_PINS_ATTR_KEY] != null) {
    const cloudPins = parseChatPinsMap(attrs[CHAT_PINS_ATTR_KEY]);
    const merged: ChatPinsMap = { ...pinsByConv };
    for (const [cid, cloudIds] of Object.entries(cloudPins)) {
      const localIds = merged[cid] || [];
      const union = Array.from(new Set([...cloudIds, ...localIds])).slice(-MAX_PINS_PER_CONV);
      if (
        union.length !== localIds.length ||
        union.some((id, idx) => id !== localIds[idx])
      ) {
        merged[cid] = union;
        changed = true;
      }
    }
    if (changed) {
      pinsByConv = merged;
    }
  }

  let excerptsChanged = false;
  if (CHAT_PIN_EXCERPTS_ATTR_KEY in attrs && attrs[CHAT_PIN_EXCERPTS_ATTR_KEY] != null) {
    const cloudEx = parseChatPinExcerptsMap(attrs[CHAT_PIN_EXCERPTS_ATTR_KEY]);
    const mergedEx: ChatPinExcerptsMap = { ...excerptsByConv };
    for (const [cid, cloudItems] of Object.entries(cloudEx)) {
      const localItems = mergedEx[cid] || [];
      const seen = new Set(localItems.map((i) => `${i.messageId}::${i.text}`));
      const next = [...localItems];
      for (const item of cloudItems) {
        const sig = `${item.messageId}::${item.text}`;
        if (!seen.has(sig)) {
          seen.add(sig);
          next.push(item);
          excerptsChanged = true;
        }
      }
      if (excerptsChanged) {
        mergedEx[cid] = next.slice(-MAX_EXCERPTS_PER_CONV);
      }
    }
    if (excerptsChanged) {
      excerptsByConv = mergedEx;
      changed = true;
    }
  }

  if (changed) {
    writeLocalStorage();
    notify();
  }
  return changed;
}

/**
 * Merges dedicated Gateway conversation pins (`GET /v1/conversations/{id}/messages` `pins[]`
 * or SSE `pins_updated`) into the local-first store.
 */
export function mergeServerConversationPins(
  convId: string | null | undefined,
  serverPins: readonly ServerConversationPin[] | null | undefined
): boolean {
  ensureHydrated();
  const cid = normalizeConvId(convId);
  if (!cid || !Array.isArray(serverPins)) return false;

  const incomingIds: string[] = [];
  const seen = new Set<string>();
  for (const pin of serverPins) {
    if (!pin || typeof pin !== 'object') continue;
    const mid = String(pin.message_id ?? pin.messageId ?? pin.id ?? '').trim();
    if (!mid || seen.has(mid)) continue;
    seen.add(mid);
    incomingIds.push(mid);
    if (incomingIds.length >= MAX_PINS_PER_CONV) break;
  }

  const localIds = pinsByConv[cid] || [];
  const merged = Array.from(new Set([...incomingIds, ...localIds])).slice(-MAX_PINS_PER_CONV);
  if (
    merged.length === localIds.length &&
    merged.every((id, idx) => id === localIds[idx])
  ) {
    return false;
  }

  if (merged.length === 0) {
    const copy = { ...pinsByConv };
    delete copy[cid];
    pinsByConv = copy;
  } else {
    pinsByConv = { ...pinsByConv, [cid]: merged };
  }
  writeLocalStorage();
  notify();
  return true;
}

export function resetChatPinsForTests(): void {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  activeOwner = 'anon';
  hydratedOwner = null;
  pinsByConv = {};
  excerptsByConv = {};
  pendingPins = false;
  pendingExcerpts = false;
  cloudWriter = null;
  listeners.clear();
  revision = 0;
}
