import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Coins,
  KeyRound,
  PanelLeft,
  RefreshCw,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import {
  DeclarativeRenderer,
  ViewSkeleton,
  type OnLoadDeferredFn,
  type UIAction,
  type UINode,
  type UploadFilesContext,
  type UploadedFileRef,
} from '@imperal/ui-kit';
import {
  ViewSpecRenderer,
  type CommandResult,
  type ViewAction,
  type ViewSpec,
} from '@imperal/ui-kit/view-spec';
import {
  PaymentMethodPicker,
  type PaymentProviderDescriptor as UiKitPaymentProviderDescriptor,
} from '@imperal/ui-kit/workspace';
import { api } from '../../lib/api';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { invokeCommand, isTauriRuntime, listenEvent, openExternalUrl } from '../../lib/bridge';
import {
  extractActionRedirectUrl,
  resolveExtensionPanels,
  resolveExtensionRuntimeMeta,
  type ExtensionRuntimeMeta,
  type ResolvedExtensionPanels,
} from '../../lib/extensionPanels';
import {
  createDesktopViewSpecHost,
  extractViewSpec,
  hasAnyViewSpec,
  resolveManifestViewSpecs,
} from '../../lib/viewSpecHost';
import {
  extractBatchCallResponses,
  getCachedExtPanel,
  invalidateExtPanelCache,
  mergeDeclarativeActionParams,
  normalizeExtensionBatchStreamFrame,
  resolveSlotSkeletonHint,
  setCachedExtPanel,
  setExtPanelCacheOwner,
  uploadDeclarativeFiles,
} from '../../lib/extPanelCache';
import {
  DEFAULT_BILLING_SECTION,
  WEBBEE_OPEN_BILLING_EVENT,
  buildBillingDashboardParams,
  consumePendingBillingSection,
  executeDesktopBillingCheckout,
  executeDesktopBillingTopUp,
  isBillingClientPaymentAction,
  normalizeBillingSection,
  type BillingDashboardSection,
  type PaymentMethodDescriptor,
  type PaymentProviderCatalog,
} from '../../lib/billingPayments';
import { beginGlobalLoading } from '../../lib/globalLoading';
import { buildExtensionFileTransferParams, normalizeFileRef } from '../../lib/files';
import { extractDeclarativeUiNode } from '@imperal/ui-kit/shell';
import { UiAlert, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { useOptionalDesktopShell } from '@imperal/ui-kit/shell';
import { useGlobalLoadingWhile } from '../../lib/globalLoading';
import type { ExtensionApp } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, Chip, IconButton, SegmentedControl } from '@imperal/ui-kit/controls';

export interface ExtAppViewProps {
  appId: string;
  apps: ExtensionApp[];
  userId?: string;
  onBack: () => void;
  onSelectApp?: (appId: string) => void;
}

type PanelSlotKey = 'left' | 'center' | 'right' | 'overlay';

interface LastPanelCall {
  fn: string;
  params: Record<string, unknown>;
}

function extractResponseError(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  if (res.status === 'error' || res.ok === false) {
    const err = res.error ?? res.detail ?? res.message;
    if (typeof err === 'string' && err.trim()) return err.trim();
  }
  return null;
}

function extractResponseMessage(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  const candidates = [
    res.message,
    res.summary,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).message : undefined,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).summary : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

export const ExtAppView: React.FC<ExtAppViewProps> = ({
  appId,
  apps,
  userId,
  onBack,
  onSelectApp,
}) => {
  const { locale } = useI18n();
  const shell = useOptionalDesktopShell();

  const appMeta = apps.find((a) => a.app_id.toLowerCase() === appId.toLowerCase());
  const [runtimeMeta, setRuntimeMeta] = useState<ExtensionRuntimeMeta | null>(null);
  const [panels, setPanels] = useState<ResolvedExtensionPanels>(() =>
    resolveExtensionPanels(appId, appMeta?.ui)
  );

  const title =
    runtimeMeta?.name ||
    appMeta?.display_name ||
    appMeta?.title ||
    appMeta?.name ||
    (appId === 'billing' ? (tx('extAppView.billing')) : appId);

  const description =
    runtimeMeta?.description || appMeta?.short_description || appMeta?.description || '';

  const [leftUi, setLeftUi] = useState<UINode | null>(null);
  const [centerUi, setCenterUi] = useState<UINode | null>(null);
  const [rightUi, setRightUi] = useState<UINode | null>(null);
  const [leftViewSpec, setLeftViewSpec] = useState<ViewSpec | null>(null);
  const [centerViewSpec, setCenterViewSpec] = useState<ViewSpec | null>(null);
  const [rightViewSpec, setRightViewSpec] = useState<ViewSpec | null>(null);
  const [viewSignals, setViewSignals] = useState<Record<string, unknown>>({});
  const [viewRefreshEpoch, setViewRefreshEpoch] = useState(0);
  const [rightOpen, setRightOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);

  const [loading, setLoading] = useState(true);
  const [streamingCenter, setStreamingCenter] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [rightLoading, setRightLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [billingSection, setBillingSection] = useState<BillingDashboardSection>(DEFAULT_BILLING_SECTION);
  const [liveWallet, setLiveWallet] = useState<{
    balance?: number;
    plan?: string;
    status?: string;
  } | null>(null);
  const [paymentCatalog, setPaymentCatalog] = useState<PaymentProviderCatalog | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodDescriptor[]>([]);
  const [selectedPaymentProvider, setSelectedPaymentProvider] = useState<string | null>(null);
  const [activeCryptoInvoice, setActiveCryptoInvoice] = useState<{
    provider: string;
    address?: string;
    network?: string;
    amount?: string;
    currency?: string;
    expiresAt?: string;
    url?: string;
    message?: string;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    message: string;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const panelsRef = useRef<ResolvedExtensionPanels>(panels);
  panelsRef.current = panels;

  const lastCenterCallRef = useRef<LastPanelCall>({
    fn: appId === 'billing' ? '__panel__dashboard' : '__panel__center',
    params: appId === 'billing' ? buildBillingDashboardParams(DEFAULT_BILLING_SECTION) : {},
  });
  const lastLeftCallRef = useRef<LastPanelCall | null>(null);
  const loadSeqRef = useRef(0);

  const cacheOwnerId =
    userId?.trim() ||
    shell?.user?.imperal_id?.trim() ||
    shell?.user?.id?.trim() ||
    null;

  useEffect(() => {
    setExtPanelCacheOwner(cacheOwnerId);
  }, [cacheOwnerId]);

  const handleDeclarativeConfirm = useCallback((message: string): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({
        message: message || (tx('extAppView.confirm_this_action')),
        resolve,
      });
    });
  }, [locale]);

  const settleConfirm = useCallback((accepted: boolean) => {
    setPendingConfirm((current) => {
      if (current) {
        current.resolve(accepted);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        settleConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, settleConfirm]);

  const callExtensionRaw = useCallback(
    async (
      fnName: string,
      params: Record<string, unknown> = {},
      opts?: { signal?: AbortSignal; silent?: boolean }
    ) => {
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      try {
        return (isTauriRuntime()
          ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
              app_id: appId,
              function: fnName,
              params,
            })
          : await api.callExtension(appId, fnName, params, userId, opts)) as Record<string, unknown>;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const callExtensionBatchRaw = useCallback(
    async (
      calls: Array<{ function: string; params: Record<string, unknown> }>,
      opts?: { silent?: boolean }
    ): Promise<Array<Record<string, unknown>> | null> => {
      if (calls.length === 0) return [];
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      try {
        const raw = isTauriRuntime()
          ? await invokeCommand<unknown>('call_extension_batch', {
              app_id: appId,
              calls,
            })
          : await api.callExtensionBatch(appId, calls, userId, { silent: true });
        return extractBatchCallResponses(raw, calls.length);
      } catch {
        return null;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const callExtensionBatchStreamRaw = useCallback(
    async (
      calls: Array<{ function: string; params: Record<string, unknown> }>,
      onFrame: (frame: NonNullable<ReturnType<typeof normalizeExtensionBatchStreamFrame>>) => void,
      opts?: { silent?: boolean }
    ): Promise<boolean> => {
      if (calls.length === 0) return true;
      const endLoading = opts?.silent ? () => {} : beginGlobalLoading();
      let receivedAny = false;
      let fallbackIdx = 0;
      const dispatchRaw = (rawFrame: Record<string, unknown>) => {
        const frame = normalizeExtensionBatchStreamFrame(rawFrame, fallbackIdx);
        if (!frame) return;
        fallbackIdx += 1;
        receivedAny = true;
        onFrame(frame);
      };
      try {
        if (isTauriRuntime()) {
          const streamId = `ext_stream_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
          const unlisten = await listenEvent<{ stream_id?: string; frame?: Record<string, unknown> }>(
            'ext_batch_stream_frame',
            (payload) => {
              if (payload?.stream_id !== streamId || !payload.frame) return;
              dispatchRaw(payload.frame);
            }
          );
          try {
            await invokeCommand<unknown>('call_extension_batch_stream', {
              stream_id: streamId,
              app_id: appId,
              calls,
            });
            return receivedAny;
          } finally {
            unlisten();
          }
        }
        await api.callExtensionBatchStream(appId, calls, dispatchRaw, userId, { silent: true });
        return receivedAny;
      } catch {
        return receivedAny;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const refreshBillingWallet = useCallback(async () => {
    if (appId !== 'billing' || isPreviewRuntime()) return;
    try {
      const [w, catalog, methods] = await Promise.all([
        api.getWallet({ silent: true }),
        api.getBillingPaymentProviders().catch(() => null),
        api.getBillingPaymentMethods({ silent: true }).catch(() => [] as PaymentMethodDescriptor[]),
      ]);
      setLiveWallet({
        balance: w.balance,
        plan: w.plan,
        status: w.status,
      });
      if (catalog && Array.isArray(catalog.providers) && catalog.providers.length > 0) {
        setPaymentCatalog(catalog);
        setSelectedPaymentProvider((prev) => {
          if (prev && catalog.providers.some((p) => p.id === prev && p.enabled && p.configured)) {
            return prev;
          }
          return catalog.default_provider || catalog.providers[0]?.id || null;
        });
      }
      if (Array.isArray(methods)) {
        setPaymentMethods(methods);
      }
    } catch {
      // keep shell wallet summary if available
    }
  }, [appId]);

  const loadRightPanel = useCallback(
    async (fnOverride?: string, params: Record<string, unknown> = {}, opts?: { bypassCache?: boolean }) => {
      const rightSlot = panelsRef.current.right;
      const fnName = fnOverride || rightSlot?.fnName;
      if (!fnName) return;
      const cached = opts?.bypassCache
        ? null
        : getCachedExtPanel(appId, fnName, params, { ownerId: cacheOwnerId });
      if (cached) {
        setRightUi(cached.node);
        if (cached.fresh) {
          setRightLoading(false);
          return;
        }
      } else {
        setRightLoading(true);
      }
      try {
        const res = await callExtensionRaw(fnName, params, { silent: Boolean(cached) });
        const spec = extractViewSpec(res);
        if (spec) {
          setRightViewSpec(spec);
          setRightUi(null);
        } else {
          const ui = extractDeclarativeUiNode(res);
          if (ui) {
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setRightViewSpec(null);
            setRightUi(ui);
          } else if (!cached) {
            const errMsg = extractResponseError(res);
            if (errMsg) setError(errMsg);
          }
        }
      } catch (err) {
        if (!cached) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setRightLoading(false);
      }
    },
    [appId, cacheOwnerId, callExtensionRaw]
  );

  // the app list is re-read every few seconds and hands a new object each time: the view reloads only when the
  // app itself changes (owner 12-18: "Billing reloads every 10-15 seconds while I touch nothing")
  const appMetaRef = useRef(appMeta);
  appMetaRef.current = appMeta;
  const titleRef = useRef(title);
  titleRef.current = title;
  const appUiKey = JSON.stringify(appMeta?.ui ?? null);
  const loadInitialView = useCallback(async (opts?: { bypassCache?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const bypassCache = Boolean(opts?.bypassCache);
    if (bypassCache) {
      invalidateExtPanelCache(appId, cacheOwnerId);
    }

    const initialBillingSection: BillingDashboardSection =
      appId === 'billing' ? consumePendingBillingSection() : DEFAULT_BILLING_SECTION;
    setError(null);
    setNotice(null);
    setRightUi(null);
    setLeftViewSpec(null);
    setCenterViewSpec(null);
    setRightViewSpec(null);
    setRightOpen(false);
    setStreamingCenter(false);
    setBillingSection(initialBillingSection);

    if (isPreviewRuntime()) {
      setLeftUi(null);
      setCenterUi({
        id: `preview-${appId}`,
        type: 'Card',
        props: {
          title: titleRef.current,
          subtitle: appId,
          content: {
            id: 'preview-text',
            type: 'Text',
            props: {
              text: tx('extAppView.native_desktop_screen_for_rendered', { title: titleRef.current }),
            },
          },
        },
      } as UINode);
      setLoading(false);
      return;
    }

    // Fast SWR pre-check using already-known panel manifest so cached apps render in 0 ms
    const optimisticPanels = resolveExtensionPanels(appId, appMetaRef.current?.ui);
    const optimisticPrimary =
      optimisticPanels.center ||
      optimisticPanels.overlay ||
      (!optimisticPanels.left && optimisticPanels.right ? optimisticPanels.right : undefined);
    const optimisticPrimaryParams =
      appId === 'billing' && optimisticPrimary?.fnName === '__panel__dashboard'
        ? buildBillingDashboardParams(initialBillingSection)
        : {};
    const optimisticLeftHit =
      !bypassCache && optimisticPanels.left
        ? getCachedExtPanel(appId, optimisticPanels.left.fnName, {}, { ownerId: cacheOwnerId })
        : null;
    const optimisticPrimaryHit =
      !bypassCache && optimisticPrimary
        ? getCachedExtPanel(appId, optimisticPrimary.fnName, optimisticPrimaryParams, { ownerId: cacheOwnerId })
        : null;

    if (optimisticLeftHit || optimisticPrimaryHit) {
      if (optimisticLeftHit) {
        if (optimisticPanels.center || optimisticPanels.overlay) {
          setLeftUi(optimisticLeftHit.node);
        } else {
          setCenterUi(optimisticLeftHit.node);
        }
      } else {
        setLeftUi(null);
      }
      if (optimisticPrimaryHit) {
        setCenterUi(optimisticPrimaryHit.node);
      } else if (!optimisticLeftHit || optimisticPanels.center || optimisticPanels.overlay) {
        setCenterUi(null);
      }
      setLoading(false);
    } else {
      setLeftUi(null);
      setCenterUi(null);
      setLoading(true);
    }

    try {
      const meta = await resolveExtensionRuntimeMeta(appId, apps);
      if (loadSeqRef.current !== seq) return;
      setRuntimeMeta(meta);
      const resolved = resolveExtensionPanels(appId, meta?.ui || appMetaRef.current?.ui);
      setPanels(resolved);
      panelsRef.current = resolved;

      if (appId === 'billing') {
        void refreshBillingWallet();
      }

      // Zero-Worker ViewSpec path (Master Spec v1.1 §5.3 / @imperal/ui-kit/view-spec):
      // when an extension declares canonical ViewSpec slots in its manifest, render them
      // natively with ViewSpecRenderer (0 ms skeletons, priority hydration, fail-closed URLs).
      const manifestViewSpecs = resolveManifestViewSpecs(meta?.ui || appMetaRef.current?.ui);
      if (hasAnyViewSpec(manifestViewSpecs)) {
        const primarySpec =
          manifestViewSpecs.center ||
          manifestViewSpecs.overlay ||
          (!manifestViewSpecs.left && manifestViewSpecs.right ? manifestViewSpecs.right : undefined) ||
          null;
        if (manifestViewSpecs.left) {
          if (primarySpec) {
            setLeftViewSpec(manifestViewSpecs.left);
            setCenterViewSpec(primarySpec);
          } else {
            setLeftViewSpec(null);
            setCenterViewSpec(manifestViewSpecs.left);
          }
        } else {
          setLeftViewSpec(null);
          setCenterViewSpec(primarySpec);
        }
        setRightViewSpec(
          manifestViewSpecs.right && (manifestViewSpecs.left || manifestViewSpecs.center || manifestViewSpecs.overlay)
            ? manifestViewSpecs.right
            : null
        );
        setLeftUi(null);
        setCenterUi(null);
        setRightUi(null);
        setLoading(false);
        setStreamingCenter(false);
        return;
      }

      const hasLeft = Boolean(resolved.left);
      const hasCenter = Boolean(resolved.center);
      const hasOverlay = Boolean(resolved.overlay);
      const hasRightOnly = !hasLeft && !hasCenter && !hasOverlay && Boolean(resolved.right);

      if (hasLeft || hasCenter || hasOverlay || hasRightOnly) {
        interface SlotTarget {
          slot: 'left' | 'primary';
          fnName: string;
          params: Record<string, unknown>;
          cached: ReturnType<typeof getCachedExtPanel>;
        }
        const targets: SlotTarget[] = [];
        if (resolved.left) {
          const leftFn = resolved.left.fnName;
          lastLeftCallRef.current = { fn: leftFn, params: {} };
          if (!hasCenter && !hasOverlay) {
            lastCenterCallRef.current = { fn: leftFn, params: {} };
          }
          targets.push({
            slot: 'left',
            fnName: leftFn,
            params: {},
            cached: bypassCache
              ? null
              : getCachedExtPanel(appId, leftFn, {}, { ownerId: cacheOwnerId }),
          });
        }
        const primarySlot =
          resolved.center || resolved.overlay || (hasRightOnly ? resolved.right : undefined);
        if (primarySlot) {
          const primaryFn = primarySlot.fnName;
          const primaryParams =
            appId === 'billing' && primaryFn === '__panel__dashboard'
              ? buildBillingDashboardParams(initialBillingSection)
              : {};
          lastCenterCallRef.current = { fn: primaryFn, params: primaryParams };
          targets.push({
            slot: 'primary',
            fnName: primaryFn,
            params: primaryParams,
            cached: bypassCache
              ? null
              : getCachedExtPanel(appId, primaryFn, primaryParams, { ownerId: cacheOwnerId }),
          });
        }

        let loadedAnyUi = false;
        let lastErr: string | null = null;
        const applySlotNode = (target: SlotTarget, ui: UINode) => {
          loadedAnyUi = true;
          if (target.slot === 'left') {
            if (hasCenter || hasOverlay) {
              setLeftUi(ui);
            } else {
              setCenterUi(ui);
              lastCenterCallRef.current = { fn: target.fnName, params: target.params };
            }
          } else {
            setCenterUi(ui);
          }
        };

        for (const t of targets) {
          if (t.cached) {
            applySlotNode(t, t.cached.node);
          }
        }
        if (loadedAnyUi) {
          setLoading(false);
        }

        const toFetch = targets.filter((t) => !t.cached || !t.cached.fresh);
        if (toFetch.length === 0) {
          return;
        }

        const silentRevalidate = toFetch.every((t) => Boolean(t.cached));
        const applySlotResponse = (target: SlotTarget, res: Record<string, unknown>) => {
          if (loadSeqRef.current !== seq) return;
          const spec = extractViewSpec(res);
          if (spec) {
            loadedAnyUi = true;
            if (target.slot === 'left') {
              if (hasCenter || hasOverlay) {
                setLeftViewSpec(spec);
                setLeftUi(null);
              } else {
                setCenterViewSpec(spec);
                setCenterUi(null);
                lastCenterCallRef.current = { fn: target.fnName, params: target.params };
              }
            } else {
              setCenterViewSpec(spec);
              setCenterUi(null);
            }
            return;
          }
          const ui = extractDeclarativeUiNode(res);
          if (ui) {
            setCachedExtPanel(appId, target.fnName, target.params, ui, { ownerId: cacheOwnerId });
            applySlotNode(target, ui);
          } else {
            const errMsg = extractResponseError(res);
            if (errMsg) lastErr = errMsg;
          }
        };

        // Prefer progressive NDJSON Gateway POST /v1/extensions/{app_id}/batch/stream for 2+ slots
        // so fast slots (e.g. sidebar) render immediately while slower slots stream in.
        const handledIndices = new Set<number>();
        if (toFetch.length > 1) {
          const primaryUnloaded = toFetch.some((t) => t.slot === 'primary' && !t.cached);
          if (primaryUnloaded) {
            setStreamingCenter(true);
          }
          await callExtensionBatchStreamRaw(
            toFetch.map((t) => ({ function: t.fnName, params: t.params })),
            (frame) => {
              if (loadSeqRef.current !== seq) return;
              const idx =
                frame.index >= 0 && frame.index < toFetch.length
                  ? frame.index
                  : frame.function
                    ? toFetch.findIndex((t, i) => !handledIndices.has(i) && t.fnName === frame.function)
                    : -1;
              if (idx < 0 || handledIndices.has(idx)) return;
              handledIndices.add(idx);
              const target = toFetch[idx];
              applySlotResponse(target, frame.result);
              if (target.slot === 'primary') {
                setStreamingCenter(false);
              }
              setLoading(false);
            },
            { silent: silentRevalidate }
          );
          if (loadSeqRef.current !== seq) return;
        }

        const remaining = toFetch.filter((_, i) => !handledIndices.has(i));
        let batchHandled = remaining.length === 0;
        if (remaining.length > 1) {
          const batchRes = await callExtensionBatchRaw(
            remaining.map((t) => ({ function: t.fnName, params: t.params })),
            { silent: silentRevalidate }
          );
          if (loadSeqRef.current !== seq) return;
          if (batchRes && batchRes.length === remaining.length) {
            batchHandled = true;
            for (let i = 0; i < remaining.length; i += 1) {
              applySlotResponse(remaining[i], batchRes[i]);
            }
          }
        }

        if (!batchHandled && remaining.length > 0) {
          await Promise.all(
            remaining.map((target) =>
              callExtensionRaw(target.fnName, target.params, { silent: Boolean(target.cached) })
                .then((res) => applySlotResponse(target, res))
                .catch((err) => {
                  lastErr = err instanceof Error ? err.message : String(err);
                })
            )
          );
        }

        if (loadSeqRef.current === seq) {
          setStreamingCenter(false);
        }
        if (loadSeqRef.current === seq && !loadedAnyUi && lastErr) {
          setError(lastErr);
        }
        return;
      }

      // Extension declares no ui.panels (e.g. thoughts or headless tool extension):
      // probe standard __panel__dashboard once silently; if none, show clean Tools overview card.
      const cachedDash = bypassCache
        ? null
        : getCachedExtPanel(appId, '__panel__dashboard', {}, { ownerId: cacheOwnerId });
      if (cachedDash) {
        lastCenterCallRef.current = { fn: '__panel__dashboard', params: {} };
        setCenterUi(cachedDash.node);
        setLoading(false);
        if (cachedDash.fresh) return;
      }
      try {
        const res = await callExtensionRaw('__panel__dashboard', {}, { silent: Boolean(cachedDash) });
        if (loadSeqRef.current !== seq) return;
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          setCachedExtPanel(appId, '__panel__dashboard', {}, ui, { ownerId: cacheOwnerId });
          lastCenterCallRef.current = { fn: '__panel__dashboard', params: {} };
          setCenterUi(ui);
        }
      } catch {
        // Fallback overview card handles tool-only extensions cleanly
      }
    } catch (err) {
      if (loadSeqRef.current === seq && !optimisticLeftHit && !optimisticPrimaryHit) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
        setStreamingCenter(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- appMeta and title are read through refs; appUiKey says
    // when the app really changed
  }, [
    appId,
    appUiKey,
    cacheOwnerId,
    callExtensionBatchRaw,
    callExtensionBatchStreamRaw,
    callExtensionRaw,
    locale,
    refreshBillingWallet,
  ]);

  useEffect(() => {
    void loadInitialView();
  }, [loadInitialView]);

  const classifyTargetSlot = (fnName: string): PanelSlotKey | 'tool' => {
    const p = panelsRef.current;
    if (p.left && fnName === p.left.fnName) {
      return p.center || p.overlay ? 'left' : 'center';
    }
    if (p.center && fnName === p.center.fnName) return 'center';
    if (p.overlay && fnName === p.overlay.fnName) return 'overlay';
    if (p.right && fnName === p.right.fnName) return 'right';
    if (fnName.startsWith('__panel__')) return 'center';
    return 'tool';
  };

  const invokeAction = useCallback(
    async (fnName: string, params: Record<string, unknown> = {}) => {
      if (isPreviewRuntime()) return;
      setActionBusy(true);
      setError(null);
      setNotice(null);

      try {
        // Intercept Billing's native modular client actions (__topup__, __checkout__)
        // so they route through Gateway /v1/billing/* endpoints instead of /v1/extensions/billing/call.
        if (isBillingClientPaymentAction(fnName)) {
          const panelBaseUrl = shell?.settings?.panel_url || DEFAULT_PANEL_URL;
          const effectiveParams =
            !params.provider && selectedPaymentProvider
              ? { ...params, provider: selectedPaymentProvider }
              : params;
          const paymentDeps = {
            panelBaseUrl,
            getProviders: () => api.getBillingPaymentProviders(),
            createTopUp: (req: Parameters<typeof api.createBillingTopUp>[0]) =>
              api.createBillingTopUp(req),
            createCheckout: (
              plan: string,
              period: string,
              opts?: { provider?: string; purchaseKey?: string }
            ) => api.createBillingCheckoutSession(plan, period, opts),
            openExternalUrl,
          };
          const paymentResult =
            fnName === '__topup__'
              ? await executeDesktopBillingTopUp(effectiveParams, paymentDeps)
              : await executeDesktopBillingCheckout(effectiveParams, paymentDeps);

          if (paymentResult.kind === 'error') {
            setError(paymentResult.error || tx('extAppView.action_failed'));
            return;
          }
          if (paymentResult.kind === 'crypto_invoice') {
            setActiveCryptoInvoice({
              provider: paymentResult.provider || 'cryptomus',
              address: paymentResult.crypto_address,
              network: paymentResult.crypto_network,
              amount: paymentResult.crypto_amount,
              currency: paymentResult.crypto_currency,
              expiresAt: paymentResult.expires_at,
              url: paymentResult.url,
              message: paymentResult.message,
            });
            const detail = [
              paymentResult.crypto_amount && paymentResult.crypto_currency
                ? `${paymentResult.crypto_amount} ${paymentResult.crypto_currency}`
                : paymentResult.crypto_amount || paymentResult.crypto_currency || '',
              paymentResult.crypto_address ? `-> ${paymentResult.crypto_address}` : '',
            ]
              .filter(Boolean)
              .join(' ');
            setNotice(
              detail
                ? `${paymentResult.provider || 'Crypto'}: ${detail}`
                : paymentResult.message || tx('extAppView.action_completed')
            );
            return;
          }
          setActiveCryptoInvoice(null);
          if (paymentResult.kind === 'redirected') {
            setNotice(tx('extAppView.opened_secure_checkout_authorization_page'));
            return;
          }
          if (paymentResult.kind === 'panel_checkout') {
            setNotice(tx('extAppView.opened_imperal_web_panel_subscription'));
            return;
          }
          setNotice(paymentResult.message || tx('extAppView.action_completed'));
          invalidateExtPanelCache(appId, cacheOwnerId);
          const refreshes: Array<Promise<void>> = [];
          if (lastCenterCallRef.current.fn) {
            const centerCall = lastCenterCallRef.current;
            refreshes.push(
              callExtensionRaw(centerCall.fn, centerCall.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, centerCall.fn, centerCall.params, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setCenterUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (lastLeftCallRef.current && (panelsRef.current.center || panelsRef.current.overlay)) {
            const leftCall = lastLeftCallRef.current;
            refreshes.push(
              callExtensionRaw(leftCall.fn, leftCall.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, leftCall.fn, leftCall.params, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setLeftUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (rightOpen && panelsRef.current.right) {
            refreshes.push(loadRightPanel(undefined, {}, { bypassCache: true }));
          }
          await Promise.all(refreshes);
          return;
        }

        if (
          appId === 'billing' &&
          fnName === '__panel__dashboard' &&
          typeof params.section === 'string'
        ) {
          setBillingSection(normalizeBillingSection(params.section));
        }

        const slot = classifyTargetSlot(fnName);
        const res = await callExtensionRaw(fnName, params);

        const redirectUrl = extractActionRedirectUrl(res);
        if (redirectUrl) {
          void openExternalUrl(redirectUrl);
          setNotice(
            tx('extAppView.opened_secure_checkout_authorization_page')
          );
        }

        const errMsg = extractResponseError(res);
        if (errMsg) {
          setError(errMsg);
          return;
        }

        // Surface 2-step confirmation gates clearly if a money/destructive action returns one
        const dataObj =
          res?.data && typeof res.data === 'object'
            ? (res.data as Record<string, unknown>)
            : res;
        const gateId =
          typeof dataObj?.confirmation_id === 'string'
            ? dataObj.confirmation_id
            : typeof res?.confirmation_id === 'string'
              ? res.confirmation_id
              : '';
        const requiresPanelRelease = Boolean(
          dataObj?.requires_panel_release || res?.requires_panel_release
        );
        if (gateId) {
          setNotice(
            requiresPanelRelease
              ? tx('extAppView.this_payment_operation_requires_2')
              : tx('extAppView.a_2_step_confirmation_request')
          );
        }

        const ui = extractDeclarativeUiNode(res);
        if (slot === 'left') {
          lastLeftCallRef.current = { fn: fnName, params };
          if (ui) {
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setLeftUi(ui);
          }
          return;
        }
        if (slot === 'right') {
          if (ui) {
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setRightUi(ui);
            setRightOpen(true);
          }
          return;
        }
        if (slot === 'center' || slot === 'overlay') {
          lastCenterCallRef.current = { fn: fnName, params };
          if (ui) {
            setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
            setCenterUi(ui);
          }
          return;
        }

        // Mutating tool call (e.g. buy_tokens, change_plan, create_note, save_secret)
        invalidateExtPanelCache(appId, cacheOwnerId);
        const msg = extractResponseMessage(res);
        if (msg) {
          setNotice(msg);
        } else if (!redirectUrl && !gateId) {
          setNotice(tx('extAppView.action_completed'));
        }

        if (ui) {
          setCenterUi(ui);
        } else {
          // Refresh active panels to reflect the mutation
          const refreshes: Array<Promise<void>> = [];
          if (lastCenterCallRef.current.fn) {
            const centerCall = lastCenterCallRef.current;
            refreshes.push(
              callExtensionRaw(centerCall.fn, centerCall.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, centerCall.fn, centerCall.params, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setCenterUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (lastLeftCallRef.current && (panelsRef.current.center || panelsRef.current.overlay)) {
            const leftCall = lastLeftCallRef.current;
            refreshes.push(
              callExtensionRaw(leftCall.fn, leftCall.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) {
                    setCachedExtPanel(appId, leftCall.fn, leftCall.params, nextUi, {
                      ownerId: cacheOwnerId,
                    });
                    setLeftUi(nextUi);
                  }
                })
                .catch(() => {})
            );
          }
          if (rightOpen && panelsRef.current.right) {
            refreshes.push(loadRightPanel(undefined, {}, { bypassCache: true }));
          }
          await Promise.all(refreshes);
        }

        if (appId === 'billing') {
          void refreshBillingWallet();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [
      appId,
      cacheOwnerId,
      callExtensionRaw,
      locale,
      loadRightPanel,
      refreshBillingWallet,
      rightOpen,
      shell?.settings?.panel_url,
    ]
  );

  const handleLoadDeferred = useCallback(
    async (action: UIAction, context: Parameters<OnLoadDeferredFn>[1]): Promise<UINode | null> => {
      if (isPreviewRuntime() || context.signal.aborted) return null;
      const fnName = (action.function || action.action || '').trim();
      if (!fnName) return null;
      const params = mergeDeclarativeActionParams(action);
      const cached = getCachedExtPanel(appId, fnName, params, { ownerId: cacheOwnerId });
      if (cached?.fresh) {
        return cached.node;
      }
      const res = await callExtensionRaw(fnName, params, {
        signal: context.signal,
        silent: true,
      });
      if (context.signal.aborted) return null;
      const errMsg = extractResponseError(res);
      if (errMsg) {
        throw new Error(errMsg);
      }
      const ui = extractDeclarativeUiNode(res);
      if (ui) {
        setCachedExtPanel(appId, fnName, params, ui, { ownerId: cacheOwnerId });
        return ui;
      }
      return cached?.node ?? null;
    },
    [appId, cacheOwnerId, callExtensionRaw]
  );

  const handleUploadFiles = useCallback(
    async (
      files: Array<{ client_id: string; file: File }>,
      context: UploadFilesContext
    ): Promise<UploadedFileRef[]> => {
      return uploadDeclarativeFiles(files, context, { appId });
    },
    [appId]
  );

  const handleAction = useCallback(
    (action: UIAction) => {
      if (action.action === 'open' || action.action === 'navigate') {
        const target =
          (typeof action.params?.url === 'string' && action.params.url) ||
          (typeof action.params?.path === 'string' && action.params.path) ||
          (action as { url?: string }).url ||
          (action as { path?: string }).path;
        if (target) {
          try {
            const parsed = new URL(target, window.location.href);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
              void openExternalUrl(parsed.href);
            }
          } catch {
            // ignore invalid url
          }
        }
        return;
      }

      const fnName = action.function || action.action || lastCenterCallRef.current.fn;
      if (!fnName) return;
      const mergedParams = mergeDeclarativeActionParams(action);
      if (mergedParams.file_ref && typeof mergedParams.file_ref === 'object') {
        const normalizedFile = normalizeFileRef(mergedParams.file_ref);
        if (normalizedFile) {
          Object.assign(
            mergedParams,
            buildExtensionFileTransferParams(normalizedFile, mergedParams)
          );
        }
      }
      void invokeAction(fnName, mergedParams);
    },
    [invokeAction]
  );

  useEffect(() => {
    if (appId !== 'billing' || typeof window === 'undefined') return;
    const onOpenBilling = (ev: Event) => {
      const detail = (ev as CustomEvent<{ section?: string }>).detail;
      const targetSection = normalizeBillingSection(detail?.section);
      consumePendingBillingSection();
      setBillingSection(targetSection);
      void invokeAction('__panel__dashboard', buildBillingDashboardParams(targetSection));
    };
    window.addEventListener(WEBBEE_OPEN_BILLING_EVENT, onOpenBilling);
    return () => window.removeEventListener(WEBBEE_OPEN_BILLING_EVENT, onOpenBilling);
  }, [appId, invokeAction]);

  const viewSignalsRef = useRef(viewSignals);
  viewSignalsRef.current = viewSignals;

  const viewSpecHost = useMemo(
    () =>
      createDesktopViewSpecHost({
        appId,
        callExtension: callExtensionRaw,
        getExtensionSecrets: (id) => api.getExtensionSecrets(id, { silent: true }),
        openExternalUrl,
        onInternalNavigate: (path) => {
          const appMatch = /^\/apps\/([^/?#]+)/i.exec(path);
          if (appMatch?.[1]) {
            onSelectApp?.(decodeURIComponent(appMatch[1]));
            return;
          }
          if (path.startsWith('/chat') || path.startsWith('/conversation')) {
            shell?.setActiveNav('conversation');
          }
        },
        onSpecialAction: async (fnName, params): Promise<CommandResult | null> => {
          if (!isBillingClientPaymentAction(fnName)) return null;
          const panelBaseUrl = shell?.settings?.panel_url || DEFAULT_PANEL_URL;
          const effectiveParams =
            !params.provider && selectedPaymentProvider
              ? { ...params, provider: selectedPaymentProvider }
              : params;
          const paymentDeps = {
            panelBaseUrl,
            getProviders: () => api.getBillingPaymentProviders(),
            createTopUp: (req: Parameters<typeof api.createBillingTopUp>[0]) =>
              api.createBillingTopUp(req),
            createCheckout: (
              plan: string,
              period: string,
              opts?: { provider?: string; purchaseKey?: string }
            ) => api.createBillingCheckoutSession(plan, period, opts),
            openExternalUrl,
          };
          const paymentResult =
            fnName === '__topup__'
              ? await executeDesktopBillingTopUp(effectiveParams, paymentDeps)
              : await executeDesktopBillingCheckout(effectiveParams, paymentDeps);
          if (paymentResult.kind === 'error') {
            setError(paymentResult.error || tx('extAppView.action_failed'));
            return { ok: false, error: paymentResult.error || tx('extAppView.action_failed') };
          }
          if (paymentResult.kind === 'crypto_invoice') {
            setActiveCryptoInvoice({
              provider: paymentResult.provider || 'cryptomus',
              address: paymentResult.crypto_address,
              network: paymentResult.crypto_network,
              amount: paymentResult.crypto_amount,
              currency: paymentResult.crypto_currency,
              expiresAt: paymentResult.expires_at,
              url: paymentResult.url,
              message: paymentResult.message,
            });
          } else {
            setActiveCryptoInvoice(null);
          }
          const cryptoDetail =
            paymentResult.kind === 'crypto_invoice'
              ? [
                  paymentResult.crypto_amount && paymentResult.crypto_currency
                    ? `${paymentResult.crypto_amount} ${paymentResult.crypto_currency}`
                    : paymentResult.crypto_amount || paymentResult.crypto_currency || '',
                  paymentResult.crypto_address ? `-> ${paymentResult.crypto_address}` : '',
                ]
                  .filter(Boolean)
                  .join(' ')
              : '';
          const msg =
            paymentResult.kind === 'crypto_invoice'
              ? cryptoDetail
                ? `${paymentResult.provider || 'Crypto'}: ${cryptoDetail}`
                : paymentResult.message || tx('extAppView.action_completed')
              : paymentResult.kind === 'redirected'
                ? tx('extAppView.opened_secure_checkout_authorization_page')
                : paymentResult.kind === 'panel_checkout'
                  ? tx('extAppView.opened_imperal_web_panel_subscription')
                  : paymentResult.message || tx('extAppView.action_completed');
          setNotice(msg);
          if (appId === 'billing') {
            void refreshBillingWallet();
          }
          return { ok: true, message: msg };
        },
        getSignalValue: (key) => viewSignalsRef.current[key],
      }),
    [appId, callExtensionRaw, onSelectApp, refreshBillingWallet, selectedPaymentProvider, shell]
  );

  const uiKitPaymentProviders = useMemo<UiKitPaymentProviderDescriptor[]>(() => {
    if (!paymentCatalog?.providers?.length) return [];
    return paymentCatalog.providers.map((p) => ({
      provider_id: p.provider_id || p.id,
      id: p.id,
      display_name: p.display_name,
      kind: p.kind,
      flow_type: p.flow,
      flow: p.flow,
      enabled: p.enabled,
      configured: p.configured,
      capabilities: Object.entries(p.capabilities || {})
        .filter(([, enabled]) => Boolean(enabled))
        .map(([cap]) => cap),
    }));
  }, [paymentCatalog]);

  const handleViewSpecConfirm = useCallback(
    (message: string, _action: ViewAction) => handleDeclarativeConfirm(message),
    [handleDeclarativeConfirm]
  );

  const handleViewSpecRefreshViews = useCallback(
    (_viewIds: string[]) => {
      invalidateExtPanelCache(appId, cacheOwnerId);
      setViewRefreshEpoch((n) => n + 1);
      if (appId === 'billing') {
        void refreshBillingWallet();
      }
    },
    [appId, cacheOwnerId, refreshBillingWallet]
  );

  const handleViewSpecEmitSignals = useCallback((signals: Record<string, unknown>) => {
    setViewSignals((prev) => ({ ...prev, ...signals }));
  }, []);

  const walletBalance = liveWallet?.balance ?? shell?.wallet?.balance ?? shell?.user.balance_tokens ?? shell?.user.balance;
  const walletPlan = liveWallet?.plan ?? shell?.wallet?.plan ?? shell?.user.plan;
  const hasSplitSidebar = Boolean(
    (leftUi || leftViewSpec) && (panels.center || panels.overlay || centerViewSpec)
  );
  const hasRightDrawer = Boolean(
    (panels.right || rightViewSpec) &&
      (panels.left || panels.center || panels.overlay || leftViewSpec || centerViewSpec)
  );
  const tools = runtimeMeta?.tools || appMeta?.tools || [];
  useGlobalLoadingWhile(Boolean(loading || actionBusy || rightLoading));

  return (
    <div data-testid="ext-app-view" className="relative flex flex-col h-full w-full pane-app overflow-hidden">
      <header className="px-4 sm:px-6 py-3 border-b divide-hairline pane-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            onClick={onBack}
            size="xs" className="shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{tx('extAppView.apps')}</span>
          </Button>

          {hasSplitSidebar && (
            <IconButton
              onClick={() => setLeftOpen((v) => !v)}
              variant="secondary"
              size="sm"
              pressed={leftOpen}
              className="shrink-0"
              title={panels.left?.title || (tx('extAppView.sidebar'))}
              label={tx('extAppView.toggle_sidebar')}
              icon={<PanelLeft className="h-3.5 w-3.5" />}
            />
          )}

          <DeclarativeRenderer
            node={{
              id: `ext-header-icon-${appId}`,
              type: 'appicon',
              props: { app_id: appId, display_name: title },
            }}
          />

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1
                className="text-sm font-semibold text-body truncate"
                title={appId}
                data-app-id={appId}
              >
                {title}
              </h1>
              {appId === 'billing' && typeof walletBalance === 'number' && (
                <span className="hidden sm:inline-flex items-center gap-1 badge badge-primary py-0.5 text-xs font-mono">
                  <Coins className="h-3 w-3 text-primary" />
                  <span>{walletBalance.toLocaleString()}</span>
                  {walletPlan && <span className="text-muted uppercase">· {walletPlan}</span>}
                </span>
              )}
            </div>
            {description && (
              <p className="text-xs text-muted truncate">{description}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {appId === 'billing' && (
            <div className="hidden md:flex">
              <SegmentedControl<BillingDashboardSection>
                size="xs"
                options={[
                  { value: 'topup', label: tx('extAppView.buy_credits') },
                  { value: 'plan', label: tx('extAppView.overview_plan') },
                  { value: 'invoices', label: tx('extAppView.invoices') },
                  { value: 'analytics', label: tx('extAppView.analytics') },
                ]}
                value={billingSection}
                onValueChange={(sec) => {
                  setBillingSection(sec);
                  void invokeAction('__panel__dashboard', buildBillingDashboardParams(sec));
                }}
              />
            </div>
          )}

          {hasRightDrawer && (
            <Chip
              selected={rightOpen}
              onClick={() => {
                const next = !rightOpen;
                setRightOpen(next);
                if (next && !rightUi && !rightViewSpec) {
                  void loadRightPanel();
                }
              }}
              leading={<KeyRound className="h-3.5 w-3.5" />}
            >
              <span className="hidden sm:inline">
                {rightViewSpec?.title || panels.right?.title || (tx('extAppView.secrets'))}
              </span>
            </Chip>
          )}

          <Button
            onClick={() => void loadInitialView({ bypassCache: true })}
            disabled={loading || actionBusy}
            size="xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || actionBusy ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{tx('extAppView.refresh')}</span>
          </Button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {hasSplitSidebar && leftOpen && (leftViewSpec || leftUi) && (
          <aside className="w-[260px] lg:w-[290px] shrink-0 border-r divide-hairline bg-panel/70 overflow-y-auto p-3">
            {(leftViewSpec?.title || panels.left?.title) && (
              <div className="text-2xs font-semibold uppercase tracking-wider text-subtle px-1 pb-2 mb-2 border-b divide-hairline">
                {leftViewSpec?.title || panels.left?.title}
              </div>
            )}
            {leftViewSpec ? (
              <ViewSpecRenderer
                key={`left-${leftViewSpec.view_id}-${viewRefreshEpoch}`}
                spec={leftViewSpec}
                responsiveTables="auto"
                onFetchSource={viewSpecHost.onFetchSource}
                onExecuteCommand={viewSpecHost.onExecuteCommand}
                onNavigate={viewSpecHost.onNavigate}
                onRefreshViews={handleViewSpecRefreshViews}
                onEmitSignals={handleViewSpecEmitSignals}
                onUploadFiles={viewSpecHost.onUploadFiles}
                onConfirm={handleViewSpecConfirm}
                signalValues={viewSignals}
              />
            ) : leftUi ? (
              <DeclarativeRenderer
                node={leftUi}
                onAction={handleAction}
                onConfirm={handleDeclarativeConfirm}
                onLoadDeferred={handleLoadDeferred}
                onUploadFiles={handleUploadFiles}
              />
            ) : null}
          </aside>
        )}

        <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-5xl mx-auto flex flex-col gap-4">
            {notice && (
              <UiAlert variant="info" title={tx('extAppView.done')} message={notice} />
            )}

            {error && (
              <UiAlert
                variant="warning"
                title={tx('extAppView.extension_notice')}
                message={error}
              />
            )}

            {appId === 'billing' &&
              (billingSection === 'topup' || billingSection === 'plan') &&
              uiKitPaymentProviders.length > 0 && (
                <div className="surface border p-3.5" data-testid="billing-payment-method-picker">
                  <PaymentMethodPicker
                    providers={uiKitPaymentProviders}
                    defaultProviderId={paymentCatalog?.default_provider}
                    selectedProviderId={selectedPaymentProvider}
                    onSelectProvider={(providerId) => setSelectedPaymentProvider(providerId)}
                    methods={paymentMethods}
                    disabled={actionBusy}
                  />
                </div>
              )}

            {appId === 'billing' && activeCryptoInvoice && (
              <div
                data-testid="billing-crypto-invoice-card"
                className="surface border p-4 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-body">
                    {activeCryptoInvoice.provider}
                    {activeCryptoInvoice.network ? ` · ${activeCryptoInvoice.network}` : ''}
                  </span>
                  <IconButton
                    label={tx('extAppView.close')}
                    icon={<X className="h-3.5 w-3.5" />}
                    onClick={() => setActiveCryptoInvoice(null)}
                    size="xs"
                  />
                </div>
                {(activeCryptoInvoice.amount || activeCryptoInvoice.currency) && (
                  <div className="text-sm font-mono font-semibold text-body">
                    {[activeCryptoInvoice.amount, activeCryptoInvoice.currency]
                      .filter(Boolean)
                      .join(' ')}
                  </div>
                )}
                {activeCryptoInvoice.address && (
                  <div className="text-xs font-mono text-muted break-all select-all">
                    {activeCryptoInvoice.address}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {activeCryptoInvoice.address && (
                    <Button
                      size="xs"
                      onClick={() => {
                        void navigator.clipboard?.writeText(activeCryptoInvoice.address || '');
                      }}
                    >
                      Copy address
                    </Button>
                  )}
                  {activeCryptoInvoice.url && (
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={() => void openExternalUrl(activeCryptoInvoice.url!)}
                    >
                      Open invoice
                    </Button>
                  )}
                  {activeCryptoInvoice.expiresAt && (
                    <span className="text-2xs text-subtle">
                      Expires: {activeCryptoInvoice.expiresAt}
                    </span>
                  )}
                </div>
              </div>
            )}

            {loading || (streamingCenter && !centerUi && !centerViewSpec) ? (
              <div className="surface border p-5" data-testid="ext-app-loading-skeleton">
                <ViewSkeleton
                  hint={resolveSlotSkeletonHint(appId, 'center', lastCenterCallRef.current.params)}
                  title={title}
                />
              </div>
            ) : centerViewSpec ? (
              <div
                data-testid="ext-app-view-spec"
                className={`surface p-4 sm:p-5 transition-opacity ${
                  actionBusy ? 'opacity-75' : 'opacity-100'
                }`}
              >
                <ViewSpecRenderer
                  key={`center-${centerViewSpec.view_id}-${viewRefreshEpoch}`}
                  spec={centerViewSpec}
                  responsiveTables="auto"
                  onFetchSource={viewSpecHost.onFetchSource}
                  onExecuteCommand={viewSpecHost.onExecuteCommand}
                  onNavigate={viewSpecHost.onNavigate}
                  onRefreshViews={handleViewSpecRefreshViews}
                  onEmitSignals={handleViewSpecEmitSignals}
                  onUploadFiles={viewSpecHost.onUploadFiles}
                  onConfirm={handleViewSpecConfirm}
                  signalValues={viewSignals}
                />
              </div>
            ) : centerUi ? (
              <div
                className={`surface p-4 sm:p-5 transition-opacity ${
 actionBusy ? 'opacity-75' : 'opacity-100'
 }`}
              >
                <DeclarativeRenderer
                  node={centerUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                  onLoadDeferred={handleLoadDeferred}
                  onUploadFiles={handleUploadFiles}
                />
              </div>
            ) : (
              <div className="surface border p-5 flex flex-col gap-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-body">{title}</h2>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {description ||
                        (tx('extAppView.this_extension_operates_via_webbee'))}
                    </p>
                  </div>
                  <Button variant="primary"
                    onClick={() => shell?.setActiveNav('conversation')}
                    size="xs" className="border shrink-0"
                  >
                    {tx('extAppView.use_in_chat')}
                  </Button>
                </div>

                {tools.length > 0 && (
                  <div className="flex flex-col gap-2 pt-3 border-t divide-hairline">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">
                      <Wrench className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {tx('extAppView.available_tools', { toolsCount: tools.length })}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {tools.slice(0, 24).map((tool) => (
                        <div
                          key={tool.name}
                          className="surface-raised p-2.5 flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-body truncate">
                              {tool.name}
                            </span>
                            {typeof tool.price === 'number' && (
                              <span className="text-2xs font-mono text-muted shrink-0">
                                {tool.price === 0 ? 'free' : `${tool.price} cr`}
                              </span>
                            )}
                          </div>
                          {tool.description && (
                            <p className="text-xs text-muted line-clamp-2 leading-snug">
                              {tool.description}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {hasRightDrawer && rightOpen && (
          <aside className="w-[300px] lg:w-[340px] shrink-0 border-l divide-hairline pane-panel flex flex-col overflow-hidden">
            <div className="px-3.5 py-2.5 border-b divide-hairline flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body truncate">
                {panels.right?.title || (tx('extAppView.settings_secrets'))}
              </span>
              <IconButton label={tx('extAppView.close')} icon={<X className="h-3.5 w-3.5" />}
                onClick={() => setRightOpen(false)}
                size="xs" className="h-7 w-7" />
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {rightLoading ? (
                <div className="py-2" data-testid="ext-right-loading-skeleton">
                  <ViewSkeleton hint={resolveSlotSkeletonHint(appId, 'right')} />
                </div>
              ) : rightViewSpec ? (
                <ViewSpecRenderer
                  key={`right-${rightViewSpec.view_id}-${viewRefreshEpoch}`}
                  spec={rightViewSpec}
                  responsiveTables="auto"
                  onFetchSource={viewSpecHost.onFetchSource}
                  onExecuteCommand={viewSpecHost.onExecuteCommand}
                  onNavigate={viewSpecHost.onNavigate}
                  onRefreshViews={handleViewSpecRefreshViews}
                  onEmitSignals={handleViewSpecEmitSignals}
                  onUploadFiles={viewSpecHost.onUploadFiles}
                  onConfirm={handleViewSpecConfirm}
                  signalValues={viewSignals}
                />
              ) : rightUi ? (
                <DeclarativeRenderer
                  node={rightUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                  onLoadDeferred={handleLoadDeferred}
                  onUploadFiles={handleUploadFiles}
                />
              ) : (
                <div className="text-xs text-muted">
                  {tx('extAppView.nothing_to_display')}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="ext-confirm-dialog"
          className="fixed inset-0 z-[90] flex items-center justify-center scrim backdrop-blur-[2px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settleConfirm(false);
          }}
        >
          <div className="w-full max-w-md surface-overlay border p-5 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="h-9 w-9 card-shape state-selected inline-flex items-center justify-center text-primary shrink-0">
                <ShieldCheck className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-body">
                  {tx('extAppView.confirm_action')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted whitespace-pre-wrap">
                  {pendingConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                data-testid="ext-confirm-cancel"
                onClick={() => settleConfirm(false)}
                className="text-sm"
              >
                {tx('extAppView.cancel')}
              </Button>
              <Button variant="primary"
                data-testid="ext-confirm-accept"
                onClick={() => settleConfirm(true)}
                className="border text-sm transition-opacity"
              >
                {tx('extAppView.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
