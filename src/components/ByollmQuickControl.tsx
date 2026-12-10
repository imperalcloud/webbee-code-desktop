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
  Sparkles,
  Zap,
} from 'lucide-react';
import { getProviderMeta } from '../features/byollm/byollmMeta';
import type {
  ByollmConfig,
  ByollmSlotKey,
  CloudByollmConfig,
  CloudByollmModelItem,
  FallbackMode,
  ReasoningEffort,
} from '../types';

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

export interface ByollmQuickControlProps {
  config: CloudByollmConfig | null | undefined;
  /** Optional local endpoint probe info (Desktop only). */
  localByollm?: ByollmConfig | null;
  locale?: 'en' | 'ru';
  /** 'popover' for Desktop/Panel header tray, 'sheet' for Mobile bottom sheet. */
  variant?: 'popover' | 'sheet';
  busy?: boolean;
  error?: string | null;
  errorHint?: string | null;
  onToggleEnabled: (nextEnabled: boolean) => Promise<void> | void;
  onToggleFallback: (nextFallback: FallbackMode) => Promise<void> | void;
  onSelectSlotModel?: (slot: ByollmSlotKey, next: ByollmQuickSlotUpdate) => Promise<void> | void;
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
  className?: string;
}

interface SlotMeta {
  key: ByollmSlotKey;
  labelEn: string;
  labelRu: string;
  descEn: string;
  descRu: string;
  optional?: boolean;
}

const SLOT_ORDER: SlotMeta[] = [
  {
    key: 'main_model',
    labelEn: 'Main',
    labelRu: 'Основная',
    descEn: 'Primary brain & tools',
    descRu: 'Основной мозг и инструменты',
  },
  {
    key: 'fast_model',
    labelEn: 'Fast',
    labelRu: 'Быстрая',
    descEn: 'Summaries & light ops',
    descRu: 'Сводки и лёгкие задачи',
    optional: true,
  },
  {
    key: 'reasoning_model',
    labelEn: 'Reasoning',
    labelRu: 'Анализ',
    descEn: 'Deep planning & code',
    descRu: 'Глубокий анализ и код',
    optional: true,
  },
  {
    key: 'answer_checker',
    labelEn: 'Checker',
    labelRu: 'Проверка',
    descEn: 'Structured output verifier',
    descRu: 'Проверка структуры ответа',
    optional: true,
  },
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
  localByollm,
  locale = 'en',
  variant = 'popover',
  busy = false,
  error = null,
  errorHint = null,
  onToggleEnabled,
  onToggleFallback,
  onSelectSlotModel,
  onLoadSlotModels,
  onTestSlot,
  onOpenFullSettings,
  className = '',
}) => {
  const isRu = locale === 'ru';
  const isSheet = variant === 'sheet';

  const [expandedSlot, setExpandedSlot] = useState<ByollmSlotKey | null>(null);
  const [slotSearch, setSlotSearch] = useState('');
  const [slotModels, setSlotModels] = useState<Partial<Record<ByollmSlotKey, CloudByollmModelItem[]>>>({});
  const [loadingSlot, setLoadingSlot] = useState<ByollmSlotKey | null>(null);
  const [slotLoadError, setSlotLoadError] = useState<string | null>(null);
  const [testingSlot, setTestingSlot] = useState<ByollmSlotKey | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<ByollmSlotKey, ByollmQuickTestResult>>>({});
  const [savingSlot, setSavingSlot] = useState<ByollmSlotKey | null>(null);

  const connectedProviders = useMemo(
    () =>
      Object.entries(config?.providers || {}).filter(
        ([id, p]) => Boolean(p?.has_key || (id === 'openai_compatible' && p?.base_url))
      ),
    [config?.providers]
  );

  const isByollmActive = Boolean(config?.enabled && connectedProviders.length > 0);
  const fallbackMode: FallbackMode = config?.fallback_mode === 'error' ? 'error' : 'platform';
  const hasLocalConfigured = Boolean(localByollm?.enabled && localByollm.is_local);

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
            : isRu
              ? 'Не удалось загрузить каталог моделей'
              : 'Failed to load model catalog'
        );
      } finally {
        setLoadingSlot((curr) => (curr === slot ? null : curr));
      }
    },
    [onLoadSlotModels, isRu]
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
          detail: err instanceof Error ? err.message : isRu ? 'Ошибка проверки' : 'Test failed',
        },
      }));
    } finally {
      setTestingSlot((curr) => (curr === slot ? null : curr));
    }
  };

  const handlePickModel = async (
    slot: ByollmSlotKey,
    item: CloudByollmModelItem,
    effortOverride?: ReasoningEffort
  ) => {
    if (!onSelectSlotModel) return;
    setSavingSlot(slot);
    try {
      const supportsReasoning = Boolean(item.capabilities?.reasoning);
      const update: ByollmQuickSlotUpdate = {
        provider: item.provider,
        model: item.id,
        ...(supportsReasoning ? { reasoningEffort: effortOverride ?? 'auto' } : {}),
        ...(slot === 'answer_checker' ? { checkerMode: 'custom' } : {}),
      };
      await onSelectSlotModel(slot, update);
      setTestResults((prev) => {
        const copy = { ...prev };
        delete copy[slot];
        return copy;
      });
    } finally {
      setSavingSlot((curr) => (curr === slot ? null : curr));
    }
  };

  const handleClearOrPlatformSlot = async (slot: ByollmSlotKey) => {
    if (!onSelectSlotModel) return;
    setSavingSlot(slot);
    try {
      if (slot === 'answer_checker') {
        await onSelectSlotModel(slot, { provider: '', model: '', checkerMode: 'platform' });
      } else {
        await onSelectSlotModel(slot, { provider: '', model: '' });
      }
      setExpandedSlot(null);
    } finally {
      setSavingSlot((curr) => (curr === slot ? null : curr));
    }
  };

  const touchBtnClass = isSheet ? 'min-h-[44px]' : 'min-h-[34px]';

  return (
    <div
      data-testid="byollm-quick-control"
      className={`flex flex-col gap-3 min-w-0 max-w-full text-xs ${className}`}
    >
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-7 w-7 rounded-lg bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)] inline-flex items-center justify-center shrink-0">
            <Cpu className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="font-semibold text-[var(--imp-color-text)] truncate">
              {isRu ? 'AI-движок и BYOLLM' : 'AI Engine & BYOLLM'}
            </div>
            <div className="text-[10px] text-[var(--imp-color-text-muted)] truncate">
              {isByollmActive
                ? isRu
                  ? 'Запросы идут через ваши ключи'
                  : 'Routing via your own providers'
                : isRu
                  ? 'Управляемое облако Imperal'
                  : 'Managed Imperal Cloud routing'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--imp-color-primary)]" />}
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              isByollmActive
                ? 'bg-[var(--imp-color-success)]/14 text-[var(--imp-color-success)]'
                : 'bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isByollmActive ? 'bg-[var(--imp-color-success)]' : 'bg-[var(--imp-color-primary)]'
              }`}
            />
            <span>{isByollmActive ? 'BYOLLM' : 'Cloud'}</span>
          </span>
        </div>
      </div>

      {/* Primary 1-Click Mode Switcher */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-testid="byollm-mode-cloud"
          disabled={busy}
          onClick={() => void onToggleEnabled(false)}
          className={`${touchBtnClass} rounded-[var(--imp-radius-md)] border px-2.5 py-2 text-left transition-colors ${
            !isByollmActive
              ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-[var(--imp-color-text)]'
              : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold text-[11px] inline-flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-[var(--imp-color-primary)] shrink-0" />
              <span>Imperal Cloud</span>
            </span>
            {!isByollmActive && <Check className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />}
          </div>
          <div className="text-[10px] text-[var(--imp-color-text-muted)] mt-0.5 truncate">
            {isRu ? 'Автоподбор моделей' : 'Managed routing'}
          </div>
        </button>

        <button
          type="button"
          data-testid="byollm-mode-byollm"
          disabled={busy}
          onClick={() => void onToggleEnabled(true)}
          className={`${touchBtnClass} rounded-[var(--imp-radius-md)] border px-2.5 py-2 text-left transition-colors ${
            isByollmActive
              ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-[var(--imp-color-text)]'
              : 'border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold text-[11px] inline-flex items-center gap-1">
              <Zap className="h-3 w-3 text-[var(--imp-color-success)] shrink-0" />
              <span>BYOLLM</span>
            </span>
            {isByollmActive && <Check className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0" />}
          </div>
          <div className="text-[10px] text-[var(--imp-color-text-muted)] mt-0.5 truncate">
            {connectedProviders.length > 0
              ? isRu
                ? `${connectedProviders.length} провайдер(а)`
                : `${connectedProviders.length} connected`
              : isRu
                ? 'Подключить ключ →'
                : 'Connect key →'}
          </div>
        </button>
      </div>

      {/* 4-Slot Routing Matrix (b866bf6 contract: main, fast, reasoning, answer_checker) */}
      <div className="flex flex-col gap-1.5 min-w-0">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--imp-color-text-subtle)]">
            {isRu ? 'Слоты моделей (4)' : 'Model Routing Slots (4)'}
          </span>
          {connectedProviders.length > 0 && onSelectSlotModel && (
            <span className="text-[10px] text-[var(--imp-color-text-subtle)]">
              {isRu ? 'Нажмите для смены' : 'Tap to switch'}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-1 min-w-0">
          {SLOT_ORDER.map((slotMeta) => {
            const isChecker = slotMeta.key === 'answer_checker';
            const rawSlot = config?.models?.[slotMeta.key];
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
            const isSaving = savingSlot === slotMeta.key;
            const canPick = Boolean(onSelectSlotModel && connectedProviders.length > 0);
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
                className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/80 overflow-hidden"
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
                        <span className="text-[11px] font-semibold text-[var(--imp-color-text)] shrink-0">
                          {isRu ? slotMeta.labelRu : slotMeta.labelEn}
                        </span>
                        {slotVerified && slotModel && (
                          <CheckCircle2
                            className="h-3 w-3 text-[var(--imp-color-success)] shrink-0"
                            aria-label={isRu ? 'Проверено' : 'Verified'}
                          />
                        )}
                        {slotProvider && slotModel ? (
                          <span className="text-[11px] font-mono text-[var(--imp-color-text-muted)] truncate">
                            {providerLabel} · {shortModelName(slotModel)}
                          </span>
                        ) : (
                          <span className="text-[10px] text-[var(--imp-color-text-subtle)] truncate">
                            {isChecker
                              ? isRu
                                ? 'Платформа (рек.)'
                                : 'Platform (rec.)'
                              : slotMeta.optional
                                ? isRu
                                  ? 'Как основная'
                                  : 'Uses Main'
                                : isRu
                                  ? 'Не выбрана'
                                  : 'Not set'}
                          </span>
                        )}
                      </div>
                    </div>
                    {canPick && (
                      <span className="text-[var(--imp-color-text-subtle)] shrink-0">
                        {isSaving ? (
                          <Loader2 className="h-3 w-3 animate-spin text-[var(--imp-color-primary)]" />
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
                      title={isRu ? 'Проверить модель' : 'Test model connection'}
                      aria-label={isRu ? 'Проверить модель' : 'Test model connection'}
                      className={`shrink-0 ${
                        isSheet ? 'min-h-[38px] min-w-[38px] px-2.5' : 'h-6 px-2'
                      } rounded-md border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] text-[10px] font-medium text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)]/50 inline-flex items-center gap-1 transition-colors disabled:opacity-50`}
                    >
                      {isTesting ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[var(--imp-color-primary)]" />
                      ) : (
                        <FlaskConical className="h-3 w-3 text-[var(--imp-color-primary)]" />
                      )}
                      <span className="hidden sm:inline">{isRu ? 'Тест' : 'Test'}</span>
                    </button>
                  )}
                </div>

                {/* Inline Live Test Result (latency + 422 detail.hint) */}
                {testRes && (
                  <div
                    data-testid={`byollm-test-result-${slotMeta.key}`}
                    className={`mx-2.5 mb-2 rounded-lg border px-2.5 py-1.5 text-[11px] flex flex-col gap-0.5 ${
                      testRes.ok
                        ? 'border-[var(--imp-color-success)]/35 bg-[var(--imp-color-success)]/10 text-[var(--imp-color-text)]'
                        : 'border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 text-[var(--imp-color-danger)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium inline-flex items-center gap-1 min-w-0 truncate">
                        {testRes.ok ? (
                          <CheckCircle2 className="h-3 w-3 text-[var(--imp-color-success)] shrink-0" />
                        ) : (
                          <AlertCircle className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">
                          {testRes.ok
                            ? isRu
                              ? 'Проверка пройдена'
                              : 'Live test passed'
                            : testRes.detail || (isRu ? 'Ошибка проверки' : 'Test failed')}
                        </span>
                      </span>
                      {typeof testRes.latencyMs === 'number' && (
                        <span className="font-mono text-[10px] opacity-85 shrink-0 tabular-nums">
                          {testRes.latencyMs}ms
                        </span>
                      )}
                    </div>
                    {!testRes.ok && testRes.hint && (
                      <div className="text-[10px] text-[var(--imp-color-text-muted)] leading-snug">
                        {testRes.hint}
                      </div>
                    )}
                  </div>
                )}

                {/* Expanded Custom Model Picker (zero native <select>) */}
                {isExpanded && (
                  <div className="border-t border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)]/70 p-2 flex flex-col gap-2">
                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1 min-w-0">
                        <Search className="h-3 w-3 text-[var(--imp-color-text-subtle)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={slotSearch}
                          onChange={(e) => setSlotSearch(e.target.value)}
                          placeholder={isRu ? 'Фильтр моделей…' : 'Filter models…'}
                          className={`w-full rounded-lg border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-input)] pl-6 pr-2 text-[11px] text-[var(--imp-color-text)] placeholder:text-[var(--imp-color-text-subtle)] focus:border-[var(--imp-color-primary)] focus:outline-none ${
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
                          } inline-flex items-center justify-center rounded-lg border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)] shrink-0`}
                          title={isRu ? 'Обновить каталог' : 'Refresh catalog'}
                          aria-label={isRu ? 'Обновить каталог' : 'Refresh catalog'}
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
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--imp-color-text-subtle)]">
                          {isRu ? 'Уровень рассуждений' : 'Reasoning effort'}
                        </span>
                        <div className="grid grid-cols-5 gap-1 rounded-lg bg-[var(--imp-color-surface-0)] border border-[var(--imp-color-border-subtle)] p-0.5">
                          {REASONING_LEVELS.map((lvl) => {
                            const active = slotEffort === lvl;
                            return (
                              <button
                                key={lvl}
                                type="button"
                                disabled={isSaving}
                                onClick={() => void handlePickModel(slotMeta.key, activeCatalogEntry, lvl)}
                                className={`py-1 rounded-md text-[10px] font-medium transition-colors ${
                                  active
                                    ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                                    : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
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
                        onClick={() => void handleClearOrPlatformSlot(slotMeta.key)}
                        className="w-full text-left px-2 py-1.5 rounded-lg border border-dashed border-[var(--imp-color-border-subtle)] text-[11px] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)]/40 transition-colors"
                      >
                        {isChecker
                          ? isRu
                            ? '↩ Использовать проверку платформы (рекомендуется)'
                            : '↩ Use platform verifier (recommended)'
                          : isRu
                            ? '↩ Сбросить (использовать основную модель)'
                            : '↩ Clear override (inherit Main model)'}
                      </button>
                    )}

                    {slotLoadError && (
                      <div className="rounded-lg border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 px-2 py-1.5 text-[11px] text-[var(--imp-color-danger)]">
                        {slotLoadError}
                      </div>
                    )}

                    {loadingSlot === slotMeta.key ? (
                      <div className="py-4 flex items-center justify-center gap-2 text-[11px] text-[var(--imp-color-text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--imp-color-primary)]" />
                        <span>{isRu ? 'Загружаем совместимые модели…' : 'Loading eligible models…'}</span>
                      </div>
                    ) : filteredCatalog.length === 0 ? (
                      <div className="py-3 text-center text-[11px] text-[var(--imp-color-text-muted)]">
                        {isRu ? 'Нет подходящих моделей' : 'No matching models found'}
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
                              onClick={() => void handlePickModel(slotMeta.key, m)}
                              className={`w-full text-left rounded-lg border px-2 py-1.5 transition-colors flex items-start justify-between gap-2 ${
                                selected
                                  ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12'
                                  : 'border-transparent bg-[var(--imp-color-surface-0)]/70 hover:border-[var(--imp-color-border-strong)]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span className="font-medium text-[11px] text-[var(--imp-color-text)] truncate">
                                    {m.name || shortModelName(m.id)}
                                  </span>
                                  {m.verified && (
                                    <CheckCircle2 className="h-3 w-3 text-[var(--imp-color-success)] shrink-0" />
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--imp-color-text-subtle)]">
                                  <span className="font-mono">
                                    {getProviderMeta(m.provider)?.shortLabel || m.provider}
                                  </span>
                                  {ctxLabel && <span>· {ctxLabel}</span>}
                                  {priceLabel && <span className="font-mono">· {priceLabel}</span>}
                                  {m.capabilities?.reasoning && (
                                    <span className="rounded px-1 bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)]">
                                      reason
                                    </span>
                                  )}
                                  {m.capabilities?.structured_output && (
                                    <span className="rounded px-1 bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text-muted)]">
                                      JSON
                                    </span>
                                  )}
                                </div>
                              </div>
                              {selected && (
                                <Check className="h-3.5 w-3.5 text-[var(--imp-color-primary)] shrink-0 mt-0.5" />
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

      {/* Failover Policy (Segmented 2-Way Toggle) */}
      <div className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/80 p-2.5 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--imp-color-text-subtle)] inline-flex items-center gap-1">
            <Shield className="h-3 w-3 text-[var(--imp-color-primary)]" />
            <span>{isRu ? 'Политика failover' : 'Failover policy'}</span>
          </span>
          <span className="text-[10px] text-[var(--imp-color-text-muted)]">
            {fallbackMode === 'platform'
              ? isRu
                ? 'Резерв: облако Imperal'
                : 'Fallback: Imperal Cloud'
              : isRu
                ? 'Строго: только ваши ключи'
                : 'Strict: error on failure'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--imp-color-surface-card)] border border-[var(--imp-color-border-subtle)] p-0.5">
          {(
            [
              ['platform', isRu ? 'Резерв Imperal' : 'Platform failover'],
              ['error', isRu ? 'Строгий BYOLLM' : 'Strict (no fallback)'],
            ] as const
          ).map(([modeVal, label]) => {
            const active = fallbackMode === modeVal;
            return (
              <button
                key={modeVal}
                type="button"
                data-testid={`byollm-failover-${modeVal}`}
                disabled={busy}
                onClick={() => {
                  if (!active) void onToggleFallback(modeVal);
                }}
                className={`${
                  isSheet ? 'min-h-[38px]' : 'py-1'
                } px-2 rounded-md text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                    : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Connected Providers Pills */}
      <div className="flex flex-col gap-1.5">
        {connectedProviders.length === 0 ? (
          <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/50 px-3 py-2.5 text-[11px] text-[var(--imp-color-text-muted)]">
            {isRu
              ? 'Ключи провайдеров ещё не добавлены. Подключите OpenRouter (1-клик OAuth), Claude, GPT или Gemini.'
              : 'No provider keys connected yet. Connect OpenRouter (1-click OAuth), Claude, GPT, or Gemini.'}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {connectedProviders.map(([id, info]) => {
              const meta = getProviderMeta(id);
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-2 py-0.5 text-[10px] text-[var(--imp-color-text)]"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--imp-color-success)]" />
                  <span className="font-medium">{meta?.label || id}</span>
                  {info?.key_hint && (
                    <span className="font-mono text-[var(--imp-color-text-subtle)]">
                      · {info.key_hint.slice(-4)}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {hasLocalConfigured && localByollm && (
          <div className="rounded-lg border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/70 px-2.5 py-1.5 text-[10px] text-[var(--imp-color-text-muted)] flex items-center justify-between gap-2">
            <span>
              {isRu ? 'Local · проверка локального узла' : 'Local · endpoint probe active'}
            </span>
            <span className="font-mono text-[var(--imp-color-text-subtle)] truncate max-w-[120px]">
              {localByollm.provider}
            </span>
          </div>
        )}
      </div>

      {/* Global Error & 422 Hint Banner */}
      {error && (
        <div
          data-testid="byollm-quick-error"
          role="alert"
          className="rounded-[var(--imp-radius-md)] border border-[var(--imp-color-danger)]/40 bg-[var(--imp-color-danger)]/10 px-2.5 py-2 text-[11px] text-[var(--imp-color-danger)] flex flex-col gap-0.5"
        >
          <div className="flex items-start gap-1.5 font-medium">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          {errorHint && (
            <div className="pl-5 text-[10px] text-[var(--imp-color-text-muted)] leading-snug">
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
          } px-3 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] text-[11px] font-semibold hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5`}
        >
          <span>{isRu ? 'Управление провайдерами и ключами' : 'Manage Providers & Keys'}</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </button>
      )}
    </div>
  );
};
