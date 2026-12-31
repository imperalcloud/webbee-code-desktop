/**
 * Lightweight Embedded Browser Controller & Agent Browser Control Protocol (#102).
 *
 * Provides:
 * - Safe URL normalization & scheme validation (blocks javascript:/data:/file:/vbscript:).
 * - Navigation history stack (back / forward / reload / viewport width modes).
 * - Live Agent Browser Control Protocol so Webbee (from local agent tools, cloud turn
 *   activity streams, or direct `webbee-desktop-browser-command` events) can open and
 *   navigate the right-panel browser while giving the user clear, live visual feedback
 *   that Webbee is actively using the browser (with one-click user takeover).
 */

import { DEFAULT_PANEL_URL } from './imperalConfig';
import { invokeCommand, isTauriEnvironment, listenEvent } from './bridge';

export type DesktopBrowserViewport = 'fit' | 'mobile' | 'tablet' | 'desktop';

export type AgentBrowserActionKind =
  | 'navigate'
  | 'inspect'
  | 'read'
  | 'search'
  | 'click'
  | 'type'
  | 'screenshot'
  | 'browsing';

export interface AgentBrowserControlState {
  active: boolean;
  agentName: string;
  action: AgentBrowserActionKind;
  actionLabel: string;
  url: string | null;
  sessionId: string | null;
  updatedAt: number;
  /** True when the user explicitly clicked "Take control" for the current turn. */
  userTookControl: boolean;
}

export interface DesktopBrowserState {
  /** Strictly closed by default so zero iframe / WebView resources run until explicitly invoked. */
  open: boolean;
  /** Resizable sidebar width in pixels (clamped between MIN_BROWSER_SIDEBAR_WIDTH and MAX_BROWSER_SIDEBAR_WIDTH). */
  width: number;
  url: string;
  history: string[];
  historyIndex: number;
  reloadNonce: number;
  viewport: DesktopBrowserViewport;
  agentControl: AgentBrowserControlState;
  /** True while the native child WebView is actively loading a page. */
  nativeLoading: boolean;
  /** Incremented whenever an agent requests opening the browser sidebar. */
  autoOpenRevision: number;
}

export interface AgentBrowserCommand {
  action: 'open' | 'close' | 'navigate' | 'back' | 'forward' | 'reload' | 'set_viewport' | 'release';
  url?: string;
  viewport?: DesktopBrowserViewport;
  agentName?: string;
  actionKind?: AgentBrowserActionKind;
  actionLabel?: string;
  sessionId?: string | null;
  autoOpen?: boolean;
}

export interface BrowserActivityInput {
  tool?: string | null;
  summary?: string | null;
  text?: string | null;
  details?: string | null;
  status?: string | null;
  kind?: string | null;
}

export interface DetectedAgentBrowserActivity {
  action: AgentBrowserActionKind;
  actionLabel: string;
  url: string | null;
  toolName: string;
}

export const DESKTOP_BROWSER_COMMAND_EVENT = 'webbee-desktop-browser-command';
export const DESKTOP_BROWSER_STORAGE_KEY = 'webbee_desktop_browser_url_v1';
export const DESKTOP_BROWSER_WIDTH_STORAGE_KEY = 'webbee_desktop_browser_width_v1';
export const MIN_BROWSER_SIDEBAR_WIDTH = 340;
export const MAX_BROWSER_SIDEBAR_WIDTH = 960;
export const DEFAULT_BROWSER_SIDEBAR_WIDTH = 520;

export function clampBrowserSidebarWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return DEFAULT_BROWSER_SIDEBAR_WIDTH;
  return Math.max(MIN_BROWSER_SIDEBAR_WIDTH, Math.min(MAX_BROWSER_SIDEBAR_WIDTH, Math.round(width)));
}

export const DEFAULT_BROWSER_BOOKMARKS: ReadonlyArray<{ label: string; url: string }> = [
  { label: 'Imperal Panel', url: DEFAULT_PANEL_URL },
  { label: 'Imperal Docs', url: 'https://docs.imperal.io' },
  { label: 'Localhost 3000', url: 'http://localhost:3000' },
  { label: 'Localhost 5173', url: 'http://localhost:5173' },
];

const BLOCKED_SCHEMES = /^(?:javascript|data|vbscript|file|blob|about|chrome|chrome-extension|tauri|ipc):/i;
const EXPLICIT_HTTP_RE = /^https?:\/\//i;
const LOCALHOST_PREFIX_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i;
const DOMAIN_LIKE_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d+)?(?:\/.*)?$/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>`)\]]+/i;

const BROWSER_TOOL_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  action: AgentBrowserActionKind;
  label: string;
}> = [
  { pattern: /^inspect_page$|^inspect_screen$|browser.*inspect/i, action: 'inspect', label: 'Inspecting page layout' },
  { pattern: /^read_url$|fetch_url|web_fetch|http_get/i, action: 'read', label: 'Reading web page' },
  { pattern: /^web_search$|browser.*search/i, action: 'search', label: 'Searching the web' },
  { pattern: /screenshot|capture_page/i, action: 'screenshot', label: 'Capturing page view' },
  { pattern: /browser.*click|playwright.*click/i, action: 'click', label: 'Interacting with page' },
  { pattern: /browser.*type|browser.*fill|playwright.*fill/i, action: 'type', label: 'Entering form input' },
  { pattern: /browser.*nav|browser.*open|browser.*goto|playwright|puppeteer|web_browser/i, action: 'navigate', label: 'Navigating browser' },
];

/**
 * Validates and normalizes any user-entered or agent-supplied browser URL.
 * Returns null for empty strings or unsafe schemes (javascript:, file:, data:, etc.).
 */
export function normalizeBrowserUrl(raw: string | null | undefined): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  if (BLOCKED_SCHEMES.test(trimmed)) return null;

  let candidate = trimmed;
  if (!EXPLICIT_HTTP_RE.test(candidate)) {
    if (LOCALHOST_PREFIX_RE.test(candidate)) {
      candidate = `http://${candidate}`;
    } else if (DOMAIN_LIKE_RE.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isSafeBrowserUrl(raw: string | null | undefined): boolean {
  return normalizeBrowserUrl(raw) !== null;
}

/** Extracts a concise hostname (plus port for localhost) for UI chrome and agent banners. */
export function formatBrowserHost(rawUrl: string | null | undefined): string {
  const normalized = normalizeBrowserUrl(rawUrl);
  if (!normalized) return '';
  try {
    const u = new URL(normalized);
    if (u.port) return `${u.hostname}:${u.port}`;
    return u.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** Extracts the first safe HTTP/HTTPS URL embedded inside tool arguments or summary text. */
export function extractUrlFromText(text: string | null | undefined): string | null {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(URL_IN_TEXT_RE);
  if (!match) return null;
  const cleaned = match[0].replace(/[.,;:!?]+$/, '');
  return normalizeBrowserUrl(cleaned);
}

/**
 * Inspects a live list of tool/activity entries from a running Webbee turn and detects
 * whether Webbee is actively using a browser/web inspection tool.
 */
export function detectAgentBrowserActivity(
  activities: readonly BrowserActivityInput[]
): DetectedAgentBrowserActivity | null {
  if (!Array.isArray(activities) || activities.length === 0) return null;

  for (let i = activities.length - 1; i >= 0; i -= 1) {
    const item = activities[i];
    if (!item) continue;
    const tool = (item.tool || '').trim();
    const rawText = [item.summary, item.details, item.text].filter(Boolean).join(' ');
    const toolCandidate = tool || (item.kind === 'tool' ? (item.text || '').trim() : '');
    if (!toolCandidate) continue;

    for (const rule of BROWSER_TOOL_PATTERNS) {
      if (rule.pattern.test(toolCandidate)) {
        const extractedUrl = extractUrlFromText(rawText);
        return {
          action: rule.action,
          actionLabel: rule.label,
          url: extractedUrl,
          toolName: toolCandidate,
        };
      }
    }
  }
  return null;
}

/** Resolves viewport container width in pixels (null = 100% fit). */
export function resolveBrowserViewportWidth(viewport: DesktopBrowserViewport): number | null {
  switch (viewport) {
    case 'mobile':
      return 375;
    case 'tablet':
      return 768;
    case 'desktop':
      return 1440;
    default:
      return null;
  }
}

function readStoredInitialUrl(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = normalizeBrowserUrl(window.localStorage.getItem(DESKTOP_BROWSER_STORAGE_KEY));
      if (saved) return saved;
    }
  } catch {
    // ignore storage errors
  }
  return '';
}

function persistUrl(url: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (url) {
        window.localStorage.setItem(DESKTOP_BROWSER_STORAGE_KEY, url);
      } else {
        window.localStorage.removeItem(DESKTOP_BROWSER_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function readStoredSidebarWidth(): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = Number(window.localStorage.getItem(DESKTOP_BROWSER_WIDTH_STORAGE_KEY));
      if (Number.isFinite(raw) && raw > 0) return clampBrowserSidebarWidth(raw);
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_BROWSER_SIDEBAR_WIDTH;
}

function persistSidebarWidth(width: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DESKTOP_BROWSER_WIDTH_STORAGE_KEY, String(clampBrowserSidebarWidth(width)));
    }
  } catch {
    // ignore storage errors
  }
}

function createInitialState(): DesktopBrowserState {
  const initialUrl = readStoredInitialUrl();
  return {
    open: false,
    width: readStoredSidebarWidth(),
    url: initialUrl,
    history: initialUrl ? [initialUrl] : [],
    historyIndex: initialUrl ? 0 : -1,
    reloadNonce: 0,
    viewport: 'fit',
    agentControl: {
      active: false,
      agentName: 'Webbee',
      action: 'browsing',
      actionLabel: '',
      url: null,
      sessionId: null,
      updatedAt: 0,
      userTookControl: false,
    },
    nativeLoading: false,
    autoOpenRevision: 0,
  };
}

let state: DesktopBrowserState = createInitialState();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch {
      // keep notifying other listeners
    }
  }
}

export function getDesktopBrowserState(): DesktopBrowserState {
  return state;
}

export function subscribeDesktopBrowser(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetDesktopBrowserForTests(): void {
  state = {
    open: false,
    width: DEFAULT_BROWSER_SIDEBAR_WIDTH,
    url: '',
    history: [],
    historyIndex: -1,
    reloadNonce: 0,
    viewport: 'fit',
    agentControl: {
      active: false,
      agentName: 'Webbee',
      action: 'browsing',
      actionLabel: '',
      url: null,
      sessionId: null,
      updatedAt: 0,
      userTookControl: false,
    },
    nativeLoading: false,
    autoOpenRevision: 0,
  };
  emitChange();
}

/** Opens the standalone browser sidebar on demand (optionally navigating to a safe URL). */
export function openDesktopBrowser(rawUrl?: string): void {
  const normalized = rawUrl ? normalizeBrowserUrl(rawUrl) : null;
  if (normalized) {
    navigateDesktopBrowser(normalized);
  }
  if (state.open) return;
  state = {
    ...state,
    open: true,
  };
  emitChange();
}

/** Closes the standalone browser sidebar and immediately tears down its iframe/WebView resources. */
export function closeDesktopBrowser(): void {
  if (isTauriEnvironment()) {
    void invokeCommand('desktop_browser_close').catch(() => {});
  }
  if (!state.open && !state.agentControl.active) return;
  state = {
    ...state,
    open: false,
    nativeLoading: false,
    agentControl: {
      ...state.agentControl,
      active: false,
      updatedAt: Date.now(),
    },
  };
  emitChange();
}

/** Toggles the standalone browser sidebar open/closed. */
export function toggleDesktopBrowser(): void {
  if (state.open) {
    closeDesktopBrowser();
  } else {
    openDesktopBrowser();
  }
}

/** Resizes the standalone browser sidebar width (clamped 340..960px, persisted when requested). */
export function setDesktopBrowserWidth(width: number, opts?: { persist?: boolean }): void {
  const nextWidth = clampBrowserSidebarWidth(width);
  if (opts?.persist !== false) {
    persistSidebarWidth(nextWidth);
  }
  if (state.width === nextWidth) return;
  state = {
    ...state,
    width: nextWidth,
  };
  emitChange();
}

export function navigateDesktopBrowser(
  rawUrl: string,
  options?: { fromAgent?: boolean; fromNative?: boolean }
): boolean {
  const normalized = normalizeBrowserUrl(rawUrl);
  if (!normalized) return false;

  const isSameAsCurrent = state.url === normalized;
  let nextHistory = state.history;
  let nextIndex = state.historyIndex;

  if (!isSameAsCurrent) {
    const truncated = state.historyIndex >= 0 ? state.history.slice(0, state.historyIndex + 1) : [];
    nextHistory = [...truncated, normalized].slice(-50);
    nextIndex = nextHistory.length - 1;
  }

  persistUrl(normalized);
  state = {
    ...state,
    url: normalized,
    history: nextHistory,
    historyIndex: nextIndex,
    reloadNonce: isSameAsCurrent && !options?.fromNative ? state.reloadNonce + 1 : state.reloadNonce,
    agentControl: options?.fromAgent || options?.fromNative
      ? state.agentControl
      : {
          ...state.agentControl,
          active: false,
          userTookControl: state.agentControl.active ? true : state.agentControl.userTookControl,
        },
  };
  emitChange();
  if (!options?.fromNative && isTauriEnvironment() && state.open) {
    void invokeCommand('desktop_browser_navigate', { url: normalized }).catch(() => {});
  }
  return true;
}

export function goBackDesktopBrowser(): boolean {
  if (isTauriEnvironment() && state.open && state.url) {
    void invokeCommand('desktop_browser_nav_action', { action: 'back' }).catch(() => {});
  }
  if (state.historyIndex <= 0) return false;
  const nextIndex = state.historyIndex - 1;
  const nextUrl = state.history[nextIndex] || '';
  persistUrl(nextUrl);
  state = {
    ...state,
    url: nextUrl,
    historyIndex: nextIndex,
  };
  emitChange();
  return true;
}

export function goForwardDesktopBrowser(): boolean {
  if (isTauriEnvironment() && state.open && state.url) {
    void invokeCommand('desktop_browser_nav_action', { action: 'forward' }).catch(() => {});
  }
  if (state.historyIndex < 0 || state.historyIndex >= state.history.length - 1) return false;
  const nextIndex = state.historyIndex + 1;
  const nextUrl = state.history[nextIndex] || '';
  persistUrl(nextUrl);
  state = {
    ...state,
    url: nextUrl,
    historyIndex: nextIndex,
  };
  emitChange();
  return true;
}

export function reloadDesktopBrowser(): void {
  if (!state.url) return;
  if (isTauriEnvironment() && state.open) {
    void invokeCommand('desktop_browser_nav_action', { action: 'reload' }).catch(() => {});
  }
  state = {
    ...state,
    reloadNonce: state.reloadNonce + 1,
  };
  emitChange();
}

export function setDesktopBrowserViewport(viewport: DesktopBrowserViewport): void {
  if (state.viewport === viewport) return;
  state = {
    ...state,
    viewport,
  };
  emitChange();
}

/** User explicitly takes over browser control from Webbee for the current session. */
export function takeOverDesktopBrowserControl(): void {
  if (!state.agentControl.active && state.agentControl.userTookControl) return;
  state = {
    ...state,
    agentControl: {
      ...state.agentControl,
      active: false,
      userTookControl: true,
      updatedAt: Date.now(),
    },
  };
  emitChange();
}

/** Releases agent browser control cleanly when a turn completes or stops. */
export function releaseAgentBrowserControl(sessionId?: string | null): void {
  if (sessionId && state.agentControl.sessionId && state.agentControl.sessionId !== sessionId) {
    return;
  }
  if (!state.agentControl.active && !state.agentControl.userTookControl) return;
  state = {
    ...state,
    agentControl: {
      ...state.agentControl,
      active: false,
      userTookControl: false,
      updatedAt: Date.now(),
    },
  };
  emitChange();
}

/**
 * Executes an Agent Browser Control Protocol command (callable directly from TypeScript
 * or triggered via `window.dispatchEvent(new CustomEvent('webbee-desktop-browser-command', { detail }))`).
 */
export function dispatchAgentBrowserCommand(cmd: AgentBrowserCommand): boolean {
  if (!cmd || !cmd.action) return false;
  const agentName = (cmd.agentName || 'Webbee').trim() || 'Webbee';
  const sessionId = cmd.sessionId ?? state.agentControl.sessionId ?? null;

  if (cmd.action === 'release') {
    releaseAgentBrowserControl(sessionId);
    return true;
  }
  if (cmd.action === 'close') {
    closeDesktopBrowser();
    return true;
  }

  if (cmd.action === 'back') {
    return goBackDesktopBrowser();
  }
  if (cmd.action === 'forward') {
    return goForwardDesktopBrowser();
  }
  if (cmd.action === 'reload') {
    reloadDesktopBrowser();
    return true;
  }
  if (cmd.action === 'set_viewport' && cmd.viewport) {
    setDesktopBrowserViewport(cmd.viewport);
    return true;
  }

  // Respect explicit user takeover within the same active session
  if (
    state.agentControl.userTookControl &&
    sessionId &&
    state.agentControl.sessionId === sessionId
  ) {
    return false;
  }

  const normalizedUrl = cmd.url ? normalizeBrowserUrl(cmd.url) : null;
  if (cmd.url && !normalizedUrl) {
    return false;
  }

  if (normalizedUrl) {
    navigateDesktopBrowser(normalizedUrl, { fromAgent: true });
  }

  const shouldOpen =
    cmd.autoOpen !== false && (cmd.action === 'open' || cmd.action === 'navigate');
  const nextAutoOpen = shouldOpen
    ? state.autoOpenRevision + 1
    : state.autoOpenRevision;

  state = {
    ...state,
    open: shouldOpen ? true : state.open,
    autoOpenRevision: nextAutoOpen,
    agentControl: {
      active: true,
      agentName,
      action: cmd.actionKind ?? 'browsing',
      actionLabel: (cmd.actionLabel || 'Webbee is browsing').trim(),
      url: normalizedUrl ?? state.url ?? null,
      sessionId,
      updatedAt: Date.now(),
      userTookControl: false,
    },
  };
  emitChange();
  return true;
}

/**
 * Synchronizes a live agent/chat turn's activity stream with the embedded browser controller.
 * Automatically activates the live "Webbee is using the browser" indicator when browser tools run,
 * and releases it when the turn ends.
 */
export function syncAgentBrowserFromActivities(params: {
  sessionId: string | null;
  running: boolean;
  activities: readonly BrowserActivityInput[];
  agentName?: string;
}): void {
  const { sessionId, running, activities, agentName = 'Webbee' } = params;
  if (!running) {
    releaseAgentBrowserControl(sessionId);
    return;
  }

  const detected = detectAgentBrowserActivity(activities);
  if (!detected) {
    return;
  }

  // Avoid redundant updates when same session, action, and URL are already active
  const current = state.agentControl;
  if (
    current.active &&
    current.sessionId === sessionId &&
    current.action === detected.action &&
    current.actionLabel === detected.actionLabel &&
    (detected.url === null || current.url === detected.url)
  ) {
    return;
  }

  dispatchAgentBrowserCommand({
    action: detected.url ? 'navigate' : 'open',
    url: detected.url ?? undefined,
    agentName,
    actionKind: detected.action,
    actionLabel: detected.actionLabel,
    sessionId,
    autoOpen: Boolean(detected.url),
  });
}

let bridgeInstalled = false;

/** Installs the window CustomEvent + Tauri native WebView listeners for the Agent Browser Control Protocol (idempotent). */
export function ensureDesktopBrowserEventBridge(): void {
  if (bridgeInstalled || typeof window === 'undefined') return;
  bridgeInstalled = true;
  window.addEventListener(DESKTOP_BROWSER_COMMAND_EVENT, (ev: Event) => {
    const custom = ev as CustomEvent<AgentBrowserCommand>;
    if (custom?.detail) {
      dispatchAgentBrowserCommand(custom.detail);
    }
  });

  if (isTauriEnvironment()) {
    void listenEvent<{ url?: string }>('desktop-browser-navigated', (payload) => {
      if (payload?.url) {
        navigateDesktopBrowser(payload.url, { fromNative: true });
      }
    }).catch(() => {});

    void listenEvent<{ phase?: string; url?: string }>('desktop-browser-page-load', (payload) => {
      const loading = payload?.phase === 'started';
      if (state.nativeLoading !== loading) {
        state = { ...state, nativeLoading: loading };
        emitChange();
      }
      if (payload?.url && payload.phase === 'finished') {
        navigateDesktopBrowser(payload.url, { fromNative: true });
      }
    }).catch(() => {});

    void listenEvent<AgentBrowserCommand>('desktop-browser-agent-command', (payload) => {
      if (payload?.action) {
        dispatchAgentBrowserCommand(payload);
      }
    }).catch(() => {});
  }
}
