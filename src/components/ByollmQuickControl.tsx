import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  FlaskConical,
  Loader2,
  RefreshCw,
  Search,
  Shield,
} from 'lucide-react';
import { AiEngineSwitch } from './AiEngineSwitch';
import type { ProviderMeta } from '../features/byollm/byollmMeta';
import {
  IMPERAL_AI_LABEL,
  isOwnKeyActive, getProviderMeta } from '../features/byollm/byollmMeta';
import type {
  ByollmSlotKey,
  CloudByollmConfig,
  CloudByollmModelItem,
  FallbackMode,
  ReasoningEffort,
} from '../types';
import { tx } from '../lib/i18n';

export interface ByollmQuickTestResult {
  ok: boolean;
  latencyMs?: number | null;
  detail?: string | null;
  hint?: string | null;
  model?: string;
  provider?: string;
}

export interface ByollmQuickSlotUpdate {
  provider: string;
  model: string;
  /** Only supplied when the model explicitly supports reasoning; omitted otherwise. */
  reasoningEffort?: ReasoningEffort;
  /** For answer_checker slot: switch between platform and custom mode. */
  checkerMode?: 'platform' | 'custom';
}

/** What the person chose in the quick control and has not saved yet. */
export interface ByollmQuickChanges {
  enabled?: boolean;
  fallback?: FallbackMode;
  slots: Partial<Record<ByollmSlotKey, ByollmQuickSlotUpdate>>;
}

export interface ByollmQuickControlProps {
  config: CloudByollmConfig | null | undefined;
  /** 'popover' for Desktop/Panel header tray, 'sheet' for Mobile bottom sheet. */
  variant?: 'popover' | 'sheet';
  busy?: boolean;
  error?: string | null;
  errorHint?: string | null;
  /** ONE explicit save of everything chosen (owner 12-13: no option is saved by just clicking it); resolves true
   *  when saved, false when refused (then the choices stay as a draft) */
  onSaveChanges?: (changes: ByollmQuickChanges) => Promise<boolean>;
  onLoadSlotModels?: (
    slot: ByollmSlotKey,
    opts?: { refresh?: boolean }
  ) => Promise<CloudByollmModelItem[]>;
  onTestSlot?: (
    slot: ByollmSlotKey,
    provider: string,
    model: string
  ) => Promise<ByollmQuickTestResult>;
  onOpenFullSettings?: () => void;
  /** a provider was connected, changed or removed right here (the same ProviderConnectPanel as in Settings) */
  onProviderUpdated?: (next: CloudByollmConfig) => void;
  className?: string;
  /* --- what the host feeds in (the control never calls the cloud or the computer itself: kit-ready) --- */
  /** the providers shown first, and the rest behind "More providers" */
  primaryProviders?: ProviderMeta[];
  secondaryProviders?: ProviderMeta[];
  /** the connect form for a picked provider (the host's, with its own key and sign-in flow) */
  renderConnect?: (meta: ProviderMeta, onClose: () => void) => React.ReactNode;
}

// a slot's name on screen: tx(`byollmQuickControl.slot.${key}`)
interface SlotMeta {
  key: ByollmSlotKey;
  optional?: boolean;
}

const SLOT_ORDER: SlotMeta[] = [
  { key: 'main_model' },
  { key: 'fast_model', optional: true },
  { key: 'reasoning_model', optional: true },
  { key: 'answer_checker', optional: true },
];

const REASONING_LEVELS: ReasoningEffort[] = ['auto', 'off', 'low', 'medium', 'high'];

function shortModelName(modelId?: string | null): string {
  if (!modelId) return '';
  const parts = modelId.split('/');
  return parts[parts.length - 1] || modelId;
}

function formatContextCompact(ctx?: number | null): string {
  if (!ctx || !Number.isFinite(ctx) || ctx <= 0) return '';
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(ctx % 1_000_000 === 0 ? 0 : 1)}M`;
  if (ctx >= 1_000) return `${Math.round(ctx / 1_000)}k`;
  return String(ctx);
}

function formatPriceCompact(model: CloudByollmModelItem): string {
  const p = model.pricing_per_1m;
  if (!p) return '';
  const inp = p.prompt_per_1m ?? p.prompt;
  const out = p.completion_per_1m ?? p.completion;
  if (typeof inp !== 'number' && typeof out !== 'number') return '';
  const fmt = (v?: number | null) =>
    typeof v === 'number' && Number.isFinite(v) ? `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}` : '—';
  return `${fmt(inp)} / ${fmt(out)}`;
}

/**
 * Purely presentational, `@imperal/ui-kit`-ready BYOLLM Quick Control.
 * Zero direct platform/Tauri/API calls, 100% semantic `--imp-*` tokens,
 * zero native `<select>`, strict gateway `b866bf6` 4-slot + `capabilities.reasoning` compliance.
 */
export const ByollmQuickControl: React.FC<ByollmQuickControlProps> = ({
  config,
  variant = 'popover',
  busy = false,
  error = null,
  errorHint = null,
  onSaveChanges,
  onLoadSlotModels,
  onTestSlot,
  onOpenFullSettings,
  className = '',
  primaryProviders = [],
  secondaryProviders = [],
  renderConnect,
}) => {
  const isSheet = variant === 'sheet';

  const [expandedSlot, setExpandedSlot] = useState<ByollmSlotKey | null>(null);
  const [slotSearch, setSlotSearch] = useState('');
  const [slotModels, setSlotModels] = useState<Partial<Record<ByollmSlotKey, CloudByollmModelItem[]>>>({});
  const [loadingSlot, setLoadingSlot] = useState<ByollmSlotKey | null>(null);
  const [slotLoadError, setSlotLoadError] = useState<string | null>(null);
  const [testingSlot, setTestingSlot] = useState<ByollmSlotKey | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<ByollmSlotKey, ByollmQuickTestResult>>>({});
  // the draft: what is chosen but not saved (owner 12-13: only an explicit Save stores anything)
  const [draftSlots, setDraftSlots] = useState<Partial<Record<ByollmSlotKey, ByollmQuickSlotUpdate>>>({});
  const [draftFallback, setDraftFallback] = useState<FallbackMode | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [savingDraft, setSavingDraft] = useState(false);

  const connectedProviders = useMemo(
    () =>
      Object.entries(config?.providers || {}).filter(
        ([id, p]) => Boolean(p?.has_key || (id === 'openai_compatible' && p?.base_url))
      ),
    [config?.providers]
  );
  const connectedIds = useMemo(() => new Set(connectedProviders.map(([id]) => id)), [connectedProviders]);

  // one rule for every view (byollmMeta.isOwnKeyActive): on, a main model chosen, its provider has a key
  const isByollmActive = isOwnKeyActive(config);
  // the variant being looked at before Save: its settings are shown at once (owner 12-12), nothing is switched
  const [previewOwnKey, setPreviewOwnKey] = useState<boolean | null>(null);
  const showOwnKeySettings = previewOwnKey ?? isByollmActive;
  // the provider being set up right here (nothing is chosen until the person presses one)
  const [pickedProvider, setPickedProvider] = useState<string | null>(null);
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const pickedMeta = pickedProvider ? [...primaryProviders, ...secondaryProviders].find((m) => m.id === pickedProvider) : undefined;
  const savedFallback: FallbackMode = config?.fallback_mode === 'error' ? 'error' : 'platform';
  const fallbackMode: FallbackMode = draftFallback ?? savedFallback;
  const engineChanged = previewOwnKey !== null && previewOwnKey !== isByollmActive;
  const hasDraft = engineChanged || draftFallback !== null || Object.keys(draftSlots).length > 0;
  const dropDraft = () => {
    setDraftSlots({});
    setDraftFallback(null);
    setResetKey((k) => k + 1);
  };
  const saveDraft = async () => {
    if (!onSaveChanges || savingDraft) return;
    setSavingDraft(true);
    try {
      const ok = await onSaveChanges({
        ...(engineChanged ? { enabled: Boolean(previewOwnKey) } : {}),
        ...(draftFallback !== null ? { fallback: draftFallback } : {}),
        slots: draftSlots,
      });
      if (ok) dropDraft();
    } finally {
      setSavingDraft(false);
    }
  };

  const loadModelsForSlot = useCallback(
    async (slot: ByollmSlotKey, refresh = false) => {
      if (!onLoadSlotModels) return;
      setLoadingSlot(slot);
      setSlotLoadError(null);
      try {
        const list = await onLoadSlotModels(slot, { refresh });
        setSlotModels((prev) => ({ ...prev, [slot]: Array.isArray(list) ? list : [] }));
      } catch (err: unknown) {
        setSlotLoadError(
          err instanceof Error
            ? err.message
            : tx('byollmQuickControl.failed_to_load_model_catalog')
        );
      } finally {
        setLoadingSlot((curr) => (curr === slot ? null : curr));
      }
    },
    [onLoadSlotModels]
  );

  const handleToggleSlotExpand = (slot: ByollmSlotKey) => {
    if (expandedSlot === slot) {
      setExpandedSlot(null);
      setSlotSearch('');
      setSlotLoadError(null);
      return;
    }
    setExpandedSlot(slot);
    setSlotSearch('');
    setSlotLoadError(null);
    if (onLoadSlotModels && !slotModels[slot]) {
      void loadModelsForSlot(slot, false);
    }
  };

  useEffect(() => {
    // Clear stale test results if config switches off
    if (!config?.enabled) {
      setTestResults({});
    }
  }, [config?.enabled]);

  const handleRunTest = async (slot: ByollmSlotKey, provider: string, model: string) => {
    if (!onTestSlot || !provider || !model || testingSlot) return;
    setTestingSlot(slot);
    try {
      const res = await onTestSlot(slot, provider, model);
      setTestResults((prev) => ({ ...prev, [slot]: res }));
    } catch (err: unknown) {
      setTestResults((prev) => ({
        ...prev,
        [slot]: {
          ok: false,
          detail: err instanceof Error ? err.message : tx('byollmQuickControl.test_failed'),
        },
      }));
    } finally {
      setTestingSlot((curr) => (curr === slot ? null : curr));
    }
  };

  const handlePickModel = (slot: ByollmSlotKey, item: CloudByollmModelItem, effortOverride?: ReasoningEffort) => {
    const supportsReasoning = Boolean(item.capabilities?.reasoning);
    const update: ByollmQuickSlotUpdate = {
      provider: item.provider,
      model: item.id,
      ...(supportsReasoning ? { reasoningEffort: effortOverride ?? 'auto' } : {}),
      ...(slot === 'answer_checker' ? { checkerMode: 'custom' } : {}),
    };
    setDraftSlots((prev) => ({ ...prev, [slot]: update }));
    setTestResults((prev) => {
      const copy = { ...prev };
      delete copy[slot];
      return copy;
    });
  };

  const handleClearOrPlatformSlot = (slot: ByollmSlotKey) => {
    setDraftSlots((prev) => ({
      ...prev,
      [slot]: slot === 'answer_checker' ? { provider: '', model: '', checkerMode: 'platform' } : { provider: '', model: '' },
    }));
    setExpandedSlot(null);
  };

  return (
    <div
      data-testid="byollm-quick-control"
      className={`flex flex-col gap-3 min-w-0 max-w-full text-xs ${className}`}
    >
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-7 w-7 rounded-lg bg-primary/14 text-primary inline-flex items-center justify-center shrink-0">
            <Cpu className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="font-semibold text-body truncate">
              {tx('byollmQuickControl.who_answers_imperal_ai_or')}
            </div>
            <div className="text-2xs text-muted truncate">
              {isByollmActive
                ? tx('byollmQuickControl.routing_via_your_own_providers')
                : tx('byollmQuickControl.imperal_picks_the_models', { label: IMPERAL_AI_LABEL })}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-semibold ${
 isByollmActive
 ? 'bg-success/14 text-success'
 : 'bg-primary/14 text-primary'
 }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
 isByollmActive ? 'bg-success' : 'bg-primary'
 }`}
            />
            <span>{isByollmActive ? (tx('byollmQuickControl.own_key')) : IMPERAL_AI_LABEL}</span>
          </span>
        </div>
      </div>

      {/* one Save for everything chosen below, at the top where it is seen (owner 12-13): nothing is stored by a click alone */}
      {hasDraft && onSaveChanges && (
        <div
          data-testid="byollm-quick-draft"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--imp-radius-md)] border border-warning/40 bg-warning/10 px-2.5 py-2"
        >
          <span className="text-2xs text-body">
            {tx('byollmQuickControl.unsaved_changes_nothing_changes_until')}
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="byollm-quick-cancel"
              disabled={savingDraft}
              onClick={dropDraft}
              data-size="xs" className="button-base button-secondary"
            >
              {tx('byollmQuickControl.cancel')}
            </button>
            <button
              type="button"
              data-testid="byollm-quick-save"
              disabled={savingDraft || busy}
              onClick={() => void saveDraft()}
              data-size="xs" className="button-base button-primary border"
            >
              {savingDraft ? (tx('byollmQuickControl.saving')) : tx('byollmQuickControl.save')}
            </button>
          </span>
        </div>
      )}

      {/* the one switch: Imperal AI | own key (components/AiEngineSwitch, the same in Settings) */}
      <AiEngineSwitch
        compact
        active={isByollmActive}
        connectedCount={connectedProviders.length}
        busy={busy}
        onChooseImperal={() => {}}
        onChooseOwnKey={() => {}}
        onPreviewChange={setPreviewOwnKey}
        embedded
        resetKey={resetKey}
      />

      {/* The provider itself, right here (owner 12-13: "in the tray I want to see the provider, change and set it up,
          not only the settings"): choose one, then connect, change or remove its key - the same panel as Settings */}
      {showOwnKeySettings && (
        <div data-testid="byollm-quick-providers" className="flex flex-col gap-1.5 min-w-0">
          <span className="px-0.5 text-2xs font-semibold uppercase tracking-wider text-subtle">
            {tx('byollmQuickControl.provider')}
          </span>
          <div className="flex flex-wrap gap-1">
            {[
              ...primaryProviders,
              ...secondaryProviders.filter((m) => showMoreProviders || connectedIds.has(m.id)),
            ].map((m) => {
              const on = connectedIds.has(m.id);
              const picked = pickedProvider === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`byollm-quick-provider-${m.id}`}
                  aria-pressed={picked}
                  onClick={() => setPickedProvider(picked ? null : m.id)}
                  title={on ? (tx('byollmQuickControl.key_connected_press_to_change')) : tx('byollmQuickControl.press_to_connect')}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs transition-colors ${
 picked
 ? 'state-selected text-body'
 : 'border-hair bg-app text-muted hover:text-body'
 }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-success' : 'bg-hair'}`} />
                  <span className="font-medium">{m.label}</span>
                </button>
              );
            })}
            {secondaryProviders.some((m) => !connectedIds.has(m.id)) && (
              <button
                type="button"
                onClick={() => setShowMoreProviders((v) => !v)}
                className="rounded-full px-2 py-0.5 text-2xs text-primary hover:underline"
              >
                {showMoreProviders ? (tx('byollmQuickControl.fewer')) : tx('byollmQuickControl.more_providers')}
              </button>
            )}
          </div>
          {pickedMeta && (
            <div className="surface border p-2 min-w-0">
              {renderConnect?.(pickedMeta, () => setPickedProvider(null))}
            </div>
          )}
          {connectedProviders.length === 0 && !pickedMeta && (
            <span className="px-0.5 text-2xs text-muted">
              {tx('byollmQuickControl.no_keys_yet_choose_a')}
            </span>
          )}
        </div>
      )}

      {/* 4-Slot Routing Matrix (b866bf6 contract: main, fast, reasoning, answer_checker) - only while the own key is
          really in use: with Imperal AI the slots do nothing, so they are not shown (spec step 4) */}
      <div className={`${showOwnKeySettings ? 'flex' : 'hidden'} flex-col gap-1.5 min-w-0`}>
        <div className="flex items-center justify-between px-0.5">
          <span className="text-2xs font-semibold uppercase tracking-wider text-subtle">
            {tx('byollmQuickControl.model_routing_slots_4')}
          </span>
          {connectedProviders.length > 0 && onSaveChanges && (
            <span className="text-2xs text-subtle">
              {tx('byollmQuickControl.tap_to_switch')}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-1 min-w-0">
          {SLOT_ORDER.map((slotMeta) => {
            const isChecker = slotMeta.key === 'answer_checker';
            const draftSlot = draftSlots[slotMeta.key];
            // a chosen but unsaved model is shown as chosen
            const rawSlot = (draftSlot
              ? isChecker
                ? {
                    mode: draftSlot.checkerMode === 'platform' || (!draftSlot.provider && !draftSlot.model) ? 'platform' : 'custom',
                    provider: draftSlot.provider,
                    model: draftSlot.model,
                    reasoning_effort: draftSlot.reasoningEffort,
                  }
                : { provider: draftSlot.provider, model: draftSlot.model, reasoning_effort: draftSlot.reasoningEffort }
              : config?.models?.[slotMeta.key]) as
              | { provider?: string; model?: string; reasoning_effort?: string; mode?: string; verified?: boolean; verified_structured_output?: boolean }
              | undefined;
            const checkerIsPlatform =
              isChecker && (!rawSlot || (rawSlot as { mode?: string }).mode !== 'custom');
            const slotProvider = checkerIsPlatform ? '' : rawSlot?.provider || '';
            const slotModel = checkerIsPlatform ? '' : rawSlot?.model || '';
            const slotEffort = (rawSlot?.reasoning_effort || 'auto') as ReasoningEffort;
            const slotVerified = isChecker
              ? Boolean((rawSlot as { verified_structured_output?: boolean })?.verified_structured_output)
              : Boolean((rawSlot as { verified?: boolean })?.verified);

            const providerLabel = slotProvider
              ? getProviderMeta(slotProvider)?.shortLabel || slotProvider
              : '';
            const isExpanded = expandedSlot === slotMeta.key;
            const testRes = testResults[slotMeta.key];
            const isTesting = testingSlot === slotMeta.key;
            const isSaving = savingDraft;
            const canPick = Boolean(onSaveChanges && connectedProviders.length > 0);
            const catalogForSlot = slotModels[slotMeta.key] || [];
            const activeCatalogEntry = catalogForSlot.find(
              (m) => m.provider === slotProvider && m.id === slotModel
            );
            const activeSupportsReasoning = Boolean(activeCatalogEntry?.capabilities?.reasoning);

            const q = slotSearch.trim().toLowerCase();
            const filteredCatalog = q
              ? catalogForSlot.filter(
                  (m) =>
                    m.id.toLowerCase().includes(q) ||
                    m.name.toLowerCase().includes(q) ||
                    m.provider.toLowerCase().includes(q)
                )
              : catalogForSlot;

            return (
              <div
                key={slotMeta.key}
                data-testid={`byollm-slot-${slotMeta.key}`}
                className="rounded-[var(--imp-radius-md)] border border-hair bg-app/80 overflow-hidden"
              >
                <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 min-w-0">
                  <button
                    type="button"
                    disabled={!canPick}
                    onClick={() => canPick && handleToggleSlotExpand(slotMeta.key)}
                    className={`flex-1 min-w-0 flex items-center justify-between gap-2 text-left ${
 isSheet ? 'min-h-[38px]' : 'min-h-[28px]'
 } disabled:cursor-default`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-semibold text-body shrink-0">
                          {tx(`byollmQuickControl.slot.${slotMeta.key}`)}
                        </span>
                        {slotVerified && slotModel && (
                          <CheckCircle2
                            className="h-3 w-3 text-success shrink-0"
                            aria-label={tx('byollmQuickControl.verified')}
                          />
                        )}
                        {slotProvider && slotModel ? (
                          <span className="text-xs font-mono text-muted truncate">
                            {providerLabel} · {shortModelName(slotModel)}
                          </span>
                        ) : (
                          <span className="text-2xs text-subtle truncate">
                            {isChecker
                              ? tx('byollmQuickControl.recommended', { IMPERAL_AI_LABEL })
                              : slotMeta.optional
                                ? tx('byollmQuickControl.uses_main')
                                : tx('byollmQuickControl.not_set')}
                          </span>
                        )}
                      </div>
                    </div>
                    {canPick && (
                      <span className="text-subtle shrink-0">
                        {isSaving ? (
                          <Loader2 className="h-3 w-3 animate-spin text-primary" />
                        ) : isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </span>
                    )}
                  </button>

                  {/* 1-Click Live Slot Test Button */}
                  {onTestSlot && slotProvider && slotModel && (
                    <button
                      type="button"
                      data-testid={`byollm-test-${slotMeta.key}`}
                      disabled={Boolean(testingSlot) || busy}
                      onClick={() => void handleRunTest(slotMeta.key, slotProvider, slotModel)}
                      title={tx('byollmQuickControl.test_model_connection')}
                      aria-label={tx('byollmQuickControl.test_model_connection')}
                      className={`shrink-0 ${
 isSheet ? 'min-h-[38px] min-w-[38px] px-2.5' : 'h-6 px-2'
 } rounded-md border border-hair bg-surface-card text-2xs font-medium text-muted hover:text-body hover:border-primary/50 inline-flex items-center gap-1 transition-colors disabled:opacity-50`}
                    >
                      {isTesting ? (
                        <Loader2 className="h-3 w-3 animate-spin text-primary" />
                      ) : (
                        <FlaskConical className="h-3 w-3 text-primary" />
                      )}
                      <span className="hidden sm:inline">{tx('byollmQuickControl.test')}</span>
                    </button>
                  )}
                </div>

                {/* Inline Live Test Result (latency + 422 detail.hint) */}
                {testRes && (
                  <div
                    data-testid={`byollm-test-result-${slotMeta.key}`}
                    className={`mx-2.5 mb-2 rounded-lg border px-2.5 py-1.5 text-xs flex flex-col gap-0.5 ${
 testRes.ok
 ? 'border-success/35 bg-success/10 text-body'
 : 'border-danger/35 bg-danger/10 text-danger'
 }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium inline-flex items-center gap-1 min-w-0 truncate">
                        {testRes.ok ? (
                          <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
                        ) : (
                          <AlertCircle className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">
                          {testRes.ok
                            ? tx('byollmQuickControl.live_test_passed')
                            : testRes.detail || (tx('byollmQuickControl.test_failed'))}
                        </span>
                      </span>
                      {typeof testRes.latencyMs === 'number' && (
                        <span className="font-mono text-2xs opacity-85 shrink-0 tabular-nums">
                          {testRes.latencyMs}ms
                        </span>
                      )}
                    </div>
                    {!testRes.ok && testRes.hint && (
                      <div className="text-2xs text-muted leading-snug">
                        {testRes.hint}
                      </div>
                    )}
                  </div>
                )}

                {/* Expanded Custom Model Picker (zero native <select>) */}
                {isExpanded && (
                  <div className="border-t border-hair bg-surface-card/70 p-2 flex flex-col gap-2">
                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1 min-w-0">
                        <Search className="h-3 w-3 text-subtle absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={slotSearch}
                          onChange={(e) => setSlotSearch(e.target.value)}
                          placeholder={tx('byollmQuickControl.filter_models')}
                          data-size="sm" className={`control-base w-full pl-6 pr-2 ${
 isSheet ? 'min-h-[38px]' : 'h-7'
 }`}
                        />
                      </div>
                      {onLoadSlotModels && (
                        <button
                          type="button"
                          disabled={loadingSlot === slotMeta.key}
                          onClick={() => void loadModelsForSlot(slotMeta.key, true)}
                          className={`${
 isSheet ? 'min-h-[38px] min-w-[38px]' : 'h-7 w-7'
 } inline-flex items-center justify-center rounded-lg border border-hair bg-app text-muted hover:text-body shrink-0`}
                          title={tx('byollmQuickControl.refresh_catalog')}
                          aria-label={tx('byollmQuickControl.refresh_catalog')}
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${loadingSlot === slotMeta.key ? 'animate-spin' : ''}`}
                          />
                        </button>
                      )}
                    </div>

                    {/* Reasoning Effort Selector — STRICTLY shown ONLY when active model supports reasoning */}
                    {activeSupportsReasoning && activeCatalogEntry && (
                      <div className="flex flex-col gap-1">
                        <span className="text-2xs font-semibold uppercase tracking-wider text-subtle">
                          {tx('byollmQuickControl.reasoning_effort')}
                        </span>
                        <div className="grid grid-cols-5 gap-1 surface border p-0.5">
                          {REASONING_LEVELS.map((lvl) => {
                            const active = slotEffort === lvl;
                            return (
                              <button
                                key={lvl}
                                type="button"
                                disabled={isSaving}
                                onClick={() => handlePickModel(slotMeta.key, activeCatalogEntry, lvl)}
                                className={`py-1 rounded-md text-2xs font-medium transition-colors ${
 active
 ? 'bg-primary text-on-primary'
 : 'text-muted hover:text-body'
 }`}
                              >
                                {lvl}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Optional / Platform reset row */}
                    {slotMeta.optional && (slotModel || !checkerIsPlatform) && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleClearOrPlatformSlot(slotMeta.key)}
                        className="w-full text-left px-2 py-1.5 rounded-lg border border-dashed border-hair text-xs text-muted hover:text-body hover:border-primary/40 transition-colors"
                      >
                        {isChecker
                          ? tx('byollmQuickControl.use_platform_verifier_recommended')
                          : tx('byollmQuickControl.clear_override_inherit_main_model')}
                      </button>
                    )}

                    {slotLoadError && (
                      <div className="rounded-lg border border-danger/35 bg-danger/10 px-2 py-1.5 text-xs text-danger">
                        {slotLoadError}
                      </div>
                    )}

                    {loadingSlot === slotMeta.key ? (
                      <div className="py-4 flex items-center justify-center gap-2 text-xs text-muted">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                        <span>{tx('byollmQuickControl.loading_eligible_models')}</span>
                      </div>
                    ) : filteredCatalog.length === 0 ? (
                      <div className="py-3 text-center text-xs text-muted">
                        {tx('byollmQuickControl.no_matching_models_found')}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1 max-h-44 overflow-y-auto pr-0.5">
                        {filteredCatalog.slice(0, 40).map((m) => {
                          const selected = m.provider === slotProvider && m.id === slotModel;
                          const ctxLabel = formatContextCompact(m.context_length);
                          const priceLabel = formatPriceCompact(m);
                          return (
                            <button
                              key={`${m.provider}:${m.id}`}
                              type="button"
                              disabled={isSaving}
                              onClick={() => handlePickModel(slotMeta.key, m)}
                              className={`w-full text-left rounded-lg border px-2 py-1.5 transition-colors flex items-start justify-between gap-2 ${
 selected
 ? 'state-selected'
 : 'border-transparent bg-app/70 hover:border-border-strong'
 }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="font-medium text-xs text-body truncate">
                                    {m.name || shortModelName(m.id)}
                                  </span>
                                  {m.verified && (
                                    <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-2xs text-subtle">
                                  <span className="font-mono">
                                    {getProviderMeta(m.provider)?.shortLabel || m.provider}
                                  </span>
                                  {ctxLabel && <span>· {ctxLabel}</span>}
                                  {priceLabel && <span className="font-mono">· {priceLabel}</span>}
                                  {m.capabilities?.reasoning && (
                                    <span className="rounded px-1 bg-primary/14 text-primary">
                                      reason
                                    </span>
                                  )}
                                  {m.capabilities?.structured_output && (
                                    <span className="rounded px-1 bg-card text-muted">
                                      JSON
                                    </span>
                                  )}
                                </div>
                              </div>
                              {selected && (
                                <Check className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Failover Policy (Segmented 2-Way Toggle) - meaningful only with the own key on */}
      <div className={`rounded-[var(--imp-radius-md)] border border-hair bg-app/80 p-2.5 ${showOwnKeySettings ? 'flex' : 'hidden'} flex-col gap-1.5`}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs font-semibold uppercase tracking-wider text-subtle inline-flex items-center gap-1">
            <Shield className="h-3 w-3 text-primary" />
            <span>{tx('byollmQuickControl.failover_policy')}</span>
          </span>
          <span className="text-2xs text-muted">
            {fallbackMode === 'platform'
              ? tx('byollmQuickControl.fallback', { IMPERAL_AI_LABEL })
              : tx('byollmQuickControl.strict_error_on_failure')}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 surface border p-0.5">
          {(
            [
              ['platform', tx('byollmQuickControl.if_the_key_fails_answers', { IMPERAL_AI_LABEL })],
              ['error', tx('byollmQuickControl.only_my_key_no_replacement')],
            ] as const
          ).map(([modeVal, label]) => {
            const active = fallbackMode === modeVal;
            return (
              <button
                key={modeVal}
                type="button"
                data-testid={`byollm-failover-${modeVal}`}
                disabled={busy}
                onClick={() => setDraftFallback(modeVal === savedFallback ? null : modeVal)}
                className={`${
 isSheet ? 'min-h-[38px]' : 'py-1'
 } px-2 rounded-md text-xs font-medium transition-colors ${
 active
 ? 'bg-primary text-on-primary'
 : 'text-muted hover:text-body'
 }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Global Error & 422 Hint Banner */}
      {error && (
        <div
          data-testid="byollm-quick-error"
          role="alert"
          className="rounded-[var(--imp-radius-md)] border border-danger/40 bg-danger/10 px-2.5 py-2 text-xs text-danger flex flex-col gap-0.5"
        >
          <div className="flex items-start gap-1.5 font-medium">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          {errorHint && (
            <div className="pl-5 text-2xs text-muted leading-snug">
              {errorHint}
            </div>
          )}
        </div>
      )}

      {/* Manage Keys & Full Settings Action */}
      {onOpenFullSettings && (
        <button
          type="button"
          data-testid="byollm-manage-btn"
          onClick={onOpenFullSettings}
          className={`w-full ${
 isSheet ? 'min-h-[44px]' : 'min-h-[34px]'
 } px-3 rounded-[var(--imp-radius-md)] bg-primary text-on-primary text-xs font-semibold hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5`}
        >
          <span>{tx('byollmQuickControl.manage_providers_keys')}</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </button>
      )}
    </div>
  );
};
