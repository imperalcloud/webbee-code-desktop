/**
 * Zero-Worker ViewSpec Host Adapter for Webbee Desktop (`@imperal/ui-kit/view-spec`).
 *
 * Bridges declarative `ViewSpec` manifests and dynamic `ViewSpec` responses to Desktop's
 * Gateway transport (Tauri IPC / HTTP proxy), Unified File Bus uploads, safe URL navigation,
 * and modular Billing payment flows — with zero custom forks of `ViewSpecRenderer`.
 */

import {
  sanitizeSafeNavigationUrl,
  type CommandResult,
  type OnExecuteViewCommandFn,
  type OnFetchViewSourceFn,
  type OnViewNavigateFn,
  type ViewSource,
  type ViewSpec,
} from '@imperal/ui-kit/view-spec';
import type { UploadFilesContext, UploadedFileRef } from '@imperal/ui-kit';
import { uploadDeclarativeFiles } from './extPanelCache';

export interface ResolvedExtensionViewSpecs {
  left?: ViewSpec;
  center?: ViewSpec;
  right?: ViewSpec;
  overlay?: ViewSpec;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Type-safe detector for a canonical Zero-Worker `ViewSpec` object (`imperal-sdk v6.21+`).
 * Distinguishes `ViewSpec` from legacy `UINode` (`{ id, type, props }`).
 */
export function isViewSpecObject(raw: unknown): raw is ViewSpec {
  const obj = asRecord(raw);
  if (!obj) return false;
  if (typeof obj.view_id !== 'string' || !obj.view_id.trim()) return false;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return false;
  // Exclude legacy DeclarativeRenderer UINode shapes
  if (typeof obj.type === 'string' && obj.props && typeof obj.props === 'object') {
    return false;
  }
  return Boolean(
    typeof obj.layout === 'string' ||
      Array.isArray(obj.blocks) ||
      (obj.source && typeof obj.source === 'object') ||
      Array.isArray(obj.columns) ||
      Array.isArray(obj.fields) ||
      Array.isArray(obj.actions)
  );
}

/**
 * Extracts a `ViewSpec` from an extension call response (`view_spec`, `spec`, `view`, `data.*`, or root).
 */
export function extractViewSpec(raw: unknown): ViewSpec | null {
  if (isViewSpecObject(raw)) return raw;
  const obj = asRecord(raw);
  if (!obj) return null;

  const candidates = [
    obj.view_spec,
    obj.spec,
    obj.view,
    asRecord(obj.data)?.view_spec,
    asRecord(obj.data)?.spec,
    asRecord(obj.data)?.view,
    asRecord(obj.result)?.view_spec,
    asRecord(obj.result)?.spec,
    asRecord(obj.result)?.view,
    obj.data,
    obj.result,
  ];
  for (const candidate of candidates) {
    if (isViewSpecObject(candidate)) return candidate;
  }
  return null;
}

/**
 * Resolves Zero-Worker `ViewSpec` slots (`left`, `center`, `right`, `overlay`) from an extension's
 * `ui` manifest (`ui.views` or `ui.view_specs`, either keyed by slot or as an array with `slot`).
 */
export function resolveManifestViewSpecs(ui: unknown): ResolvedExtensionViewSpecs {
  const out: ResolvedExtensionViewSpecs = {};
  const uiObj = asRecord(ui);
  if (!uiObj) return out;

  const rawViews = uiObj.views ?? uiObj.view_specs;
  const assignSlot = (slotKey: string, spec: ViewSpec) => {
    const slot = slotKey.trim().toLowerCase();
    if (slot === 'left' || slot === 'sidebar') out.left = spec;
    else if (slot === 'right' || slot === 'drawer' || slot === 'inspector') out.right = spec;
    else if (slot === 'overlay' || slot === 'modal') out.overlay = spec;
    else if (slot === 'center' || slot === 'main' || slot === 'dashboard' || slot === '') {
      if (!out.center) out.center = spec;
    }
  };

  if (Array.isArray(rawViews)) {
    for (const item of rawViews) {
      if (isViewSpecObject(item)) {
        assignSlot(typeof item.slot === 'string' ? item.slot : 'center', item);
      }
    }
    return out;
  }

  const viewsMap = asRecord(rawViews);
  if (viewsMap) {
    for (const [slotKey, val] of Object.entries(viewsMap)) {
      if (isViewSpecObject(val)) {
        assignSlot(typeof val.slot === 'string' && val.slot.trim() ? val.slot : slotKey, val);
      }
    }
  }
  return out;
}

export function hasAnyViewSpec(specs: ResolvedExtensionViewSpecs): boolean {
  return Boolean(specs.left || specs.center || specs.right || specs.overlay);
}

/**
 * Normalizes a ViewSpec command string (e.g. `@notes.create_note` or `notes.create_note` or `create_note`)
 * into the target extension function name for `callExtension`.
 */
export function normalizeViewCommandName(appId: string, rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) return '';
  const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  const prefix = `${appId.trim().toLowerCase()}.`;
  if (withoutAt.toLowerCase().startsWith(prefix)) {
    return withoutAt.slice(prefix.length);
  }
  return withoutAt;
}

/**
 * Normalizes an arbitrary extension response into the canonical `CommandResult` contract.
 */
export function normalizeCommandResult(raw: unknown): CommandResult {
  const obj = asRecord(raw);
  if (!obj) {
    return { ok: true, data: raw };
  }
  const dataObj = asRecord(obj.data);
  const ok =
    typeof obj.ok === 'boolean'
      ? obj.ok
      : obj.status === 'error'
        ? false
        : typeof obj.error === 'string' && obj.error.trim().length > 0
          ? false
          : true;

  const message =
    (typeof obj.message === 'string' && obj.message.trim()) ||
    (typeof dataObj?.message === 'string' && dataObj.message.trim()) ||
    (typeof obj.summary === 'string' && obj.summary.trim()) ||
    undefined;

  const error =
    !ok
      ? (typeof obj.error === 'string' && obj.error.trim()) ||
        (typeof obj.detail === 'string' && obj.detail.trim()) ||
        (typeof dataObj?.error === 'string' && dataObj.error.trim()) ||
        message ||
        'Action failed'
      : null;

  const refreshRaw = obj.refresh_views ?? dataObj?.refresh_views;
  const refresh_views = Array.isArray(refreshRaw)
    ? refreshRaw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;

  const navRaw =
    obj.navigate_to ??
    dataObj?.navigate_to ??
    obj.checkout_url ??
    dataObj?.checkout_url ??
    obj.redirect_url ??
    dataObj?.redirect_url;
  const navigate_to = typeof navRaw === 'string' && navRaw.trim() ? navRaw.trim() : null;

  const signalsRaw = asRecord(obj.emit_signals ?? dataObj?.emit_signals);
  const fileRefsRaw = obj.file_refs ?? dataObj?.file_refs;
  const file_refs = Array.isArray(fileRefsRaw)
    ? fileRefsRaw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;

  const effectsRaw = obj.effects ?? dataObj?.effects;
  const effects = Array.isArray(effectsRaw)
    ? (effectsRaw.filter((e) => Boolean(asRecord(e))) as CommandResult['effects'])
    : undefined;

  const result: CommandResult = { ok };
  if (message !== undefined) result.message = message;
  if (obj.data !== undefined) {
    result.data = obj.data;
  } else if (ok) {
    result.data = obj;
  }
  if (error) result.error = error;
  if (refresh_views && refresh_views.length > 0) result.refresh_views = refresh_views;
  if (navigate_to) result.navigate_to = navigate_to;
  if (signalsRaw) result.emit_signals = signalsRaw;
  if (file_refs && file_refs.length > 0) result.file_refs = file_refs;
  if (effects && effects.length > 0) result.effects = effects;
  return result;
}

export interface DesktopViewSpecHostDeps {
  appId: string;
  callExtension: (
    fnName: string,
    params: Record<string, unknown>,
    opts?: { signal?: AbortSignal; silent?: boolean }
  ) => Promise<Record<string, unknown>>;
  getExtensionSecrets?: (appId: string) => Promise<Record<string, unknown>>;
  openExternalUrl: (url: string) => Promise<void> | void;
  onInternalNavigate?: (path: string) => void;
  onSpecialAction?: (
    fnName: string,
    params: Record<string, unknown>
  ) => Promise<CommandResult | null>;
  getSignalValue?: (key: string) => unknown;
}

export interface DesktopViewSpecHostHandlers {
  onFetchSource: OnFetchViewSourceFn;
  onExecuteCommand: OnExecuteViewCommandFn;
  onNavigate: OnViewNavigateFn;
  onUploadFiles: (
    files: Array<{ client_id: string; file: File }>,
    context: UploadFilesContext
  ) => Promise<UploadedFileRef[]>;
}

/**
 * Builds canonical host callbacks for `<ViewSpecRenderer />` inside Webbee Desktop.
 */
export function createDesktopViewSpecHost(
  deps: DesktopViewSpecHostDeps
): DesktopViewSpecHostHandlers {
  const onFetchSource: OnFetchViewSourceFn = async (source: ViewSource, ctx) => {
    if (ctx.signal.aborted) return null;

    if (source.kind === 'static') {
      return source.data ?? null;
    }

    if (source.kind === 'signal') {
      const key = (source.signal_key || '').trim();
      return key && deps.getSignalValue ? deps.getSignalValue(key) : null;
    }

    if (source.kind === 'secret_status') {
      if (deps.getExtensionSecrets) {
        return deps.getExtensionSecrets(deps.appId);
      }
      return { configured: false, secrets: [] };
    }

    if (source.kind === 'command') {
      const fnName = normalizeViewCommandName(deps.appId, source.command || '');
      if (!fnName) return null;
      const params: Record<string, unknown> = {
        ...(source.filters ? { filters: source.filters, ...source.filters } : {}),
        ...(source.sort ? { sort: source.sort } : {}),
        ...(typeof source.limit === 'number' ? { limit: source.limit } : {}),
      };
      const res = await deps.callExtension(fnName, params, {
        signal: ctx.signal,
        silent: true,
      });
      return res && typeof res === 'object' && 'data' in res ? res.data : res;
    }

    // `store` / `query` sources route through the extension's query/command handler
    // until dedicated client store routes land in Gateway OpenAPI.
    const fallbackFn = normalizeViewCommandName(
      deps.appId,
      source.command || (source.collection ? `__store__${source.collection}` : '__panel__dashboard')
    );
    const params: Record<string, unknown> = {
      ...(source.collection ? { collection: source.collection } : {}),
      ...(source.filters ? { filters: source.filters, ...source.filters } : {}),
      ...(source.sort ? { sort: source.sort } : {}),
      ...(typeof source.limit === 'number' ? { limit: source.limit } : {}),
    };
    const res = await deps.callExtension(fallbackFn, params, {
      signal: ctx.signal,
      silent: true,
    });
    return res && typeof res === 'object' && 'data' in res ? res.data : res;
  };

  const onExecuteCommand: OnExecuteViewCommandFn = async (command, params, ctx) => {
    const fnName = normalizeViewCommandName(deps.appId, command);
    if (!fnName) {
      return { ok: false, error: 'Missing command name' };
    }
    const mergedParams: Record<string, unknown> = {
      ...(ctx.row ? { row: ctx.row } : {}),
      ...(ctx.selection && ctx.selection.length > 0 ? { selection: ctx.selection } : {}),
      ...(params || {}),
    };

    if (deps.onSpecialAction) {
      const handled = await deps.onSpecialAction(fnName, mergedParams);
      if (handled) return handled;
    }

    const res = await deps.callExtension(fnName, mergedParams);
    return normalizeCommandResult(res);
  };

  const onNavigate: OnViewNavigateFn = (rawUrl) => {
    const safeUrl = sanitizeSafeNavigationUrl(rawUrl);
    if (!safeUrl) return;
    if (safeUrl.startsWith('/')) {
      deps.onInternalNavigate?.(safeUrl);
      return;
    }
    void deps.openExternalUrl(safeUrl);
  };

  const onUploadFiles = (
    files: Array<{ client_id: string; file: File }>,
    context: UploadFilesContext
  ): Promise<UploadedFileRef[]> => {
    return uploadDeclarativeFiles(files, context, { appId: deps.appId });
  };

  return {
    onFetchSource,
    onExecuteCommand,
    onNavigate,
    onUploadFiles,
  };
}
