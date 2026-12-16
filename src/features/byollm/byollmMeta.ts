import type {
  CloudByollmConfig,
  CloudByollmModel,
  CloudByollmModelsConfig,
  CloudByollmProviderId,
  CloudByollmUpdatePayload,
  FallbackMode,
  ReasoningEffort,
} from '../../types';
import { tx } from '../../lib/i18n';

export type ProviderAvatarId = CloudByollmProviderId;

export interface ProviderMeta {
  id: ProviderAvatarId;
  label: string;
  shortLabel: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  primary: boolean;
  recommended?: boolean;
  supportsOAuth?: boolean;
  requiresBaseUrl?: boolean;
  keyPlaceholder?: string;
  consoleUrl?: string;
}

/** a provider's one-line description, in the language on screen */
export function providerDescription(id: ProviderAvatarId): string {
  return tx(`byollmMeta.provider_description.${id}`);
}

/** the label of the link to a provider's key console, in the language on screen */
export function providerConsoleLabel(id: ProviderAvatarId): string {
  return tx(`byollmMeta.provider_console.${id}`);
}

export const PRIMARY_PROVIDERS: ProviderMeta[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    monogram: 'OR',
    accentBg: 'color-mix(in srgb, var(--imp-color-primary) 18%, transparent)',
    accentText: 'var(--imp-color-primary)',
    primary: true,
    recommended: true,
    supportsOAuth: true,
    keyPlaceholder: 'sk-or-v1-...',
    consoleUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'anthropic',
    label: 'Claude',
    shortLabel: 'Claude',
    monogram: 'CL',
    accentBg: 'color-mix(in srgb, #d97757 18%, transparent)',
    accentText: '#d97757',
    primary: true,
    keyPlaceholder: 'sk-ant-api03-...',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'openai',
    label: 'GPT',
    shortLabel: 'GPT',
    monogram: 'AI',
    accentBg: 'color-mix(in srgb, #10a37f 18%, transparent)',
    accentText: '#10a37f',
    primary: true,
    keyPlaceholder: 'sk-proj-...',
    consoleUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'google',
    label: 'Gemini',
    shortLabel: 'Gemini',
    monogram: 'GM',
    accentBg: 'color-mix(in srgb, #4285f4 18%, transparent)',
    accentText: '#4285f4',
    primary: true,
    keyPlaceholder: 'Google AI Studio API key',
    consoleUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    monogram: 'GQ',
    accentBg: 'color-mix(in srgb, #f55036 18%, transparent)',
    accentText: '#f55036',
    primary: true,
    keyPlaceholder: 'gsk_...',
    consoleUrl: 'https://console.groq.com/keys',
  },
];

export const SECONDARY_PROVIDERS: ProviderMeta[] = [
  {
    id: 'qwen',
    label: 'Qwen',
    shortLabel: 'Qwen',
    monogram: 'QW',
    accentBg: 'color-mix(in srgb, #6366f1 18%, transparent)',
    accentText: '#6366f1',
    primary: false,
    keyPlaceholder: 'sk-...',
    consoleUrl: 'https://dashscope.console.aliyun.com/apiKey',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    shortLabel: 'Kimi',
    monogram: 'KM',
    accentBg: 'color-mix(in srgb, #0ea5e9 18%, transparent)',
    accentText: '#0ea5e9',
    primary: false,
    keyPlaceholder: 'sk-...',
    consoleUrl: 'https://platform.moonshot.ai/console/api-keys',
  },
  {
    id: 'zhipu',
    label: 'Zhipu',
    shortLabel: 'Zhipu',
    monogram: 'ZP',
    accentBg: 'color-mix(in srgb, #8b5cf6 18%, transparent)',
    accentText: '#8b5cf6',
    primary: false,
    keyPlaceholder: 'Paste Zhipu API key...',
    consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'openai_compatible',
    label: 'Custom HTTPS',
    shortLabel: 'Custom',
    monogram: 'CU',
    accentBg: 'color-mix(in srgb, var(--imp-color-text-muted) 18%, transparent)',
    accentText: 'var(--imp-color-text-secondary)',
    primary: false,
    requiresBaseUrl: true,
    keyPlaceholder: 'Optional API key (sk-...)',
  },
];

export const ALL_PROVIDERS: ProviderMeta[] = [...PRIMARY_PROVIDERS, ...SECONDARY_PROVIDERS];

export function getProviderMeta(id: string): ProviderMeta | undefined {
  return ALL_PROVIDERS.find((p) => p.id === id);
}

export const EMPTY_CLOUD_CONFIG: CloudByollmConfig = {
  enabled: false,
  fallback_mode: 'platform',
  providers: {},
  models: {
    main_model: { provider: '', model: '', reasoning_effort: 'auto' },
    fast_model: { provider: '', model: '', reasoning_effort: 'off' },
    reasoning_model: { provider: '', model: '', reasoning_effort: 'high' },
    answer_checker: {
      mode: 'platform',
      provider: '',
      model: '',
      reasoning_effort: 'auto',
      verified_structured_output: false,
    },
  },
};

export function defaultCloudByollmConfig(): CloudByollmConfig {
  return {
    enabled: false,
    fallback_mode: 'platform',
    providers: {},
    models: {
      main_model: { provider: '', model: '', reasoning_effort: 'auto' },
      fast_model: { provider: '', model: '', reasoning_effort: 'off' },
      reasoning_model: { provider: '', model: '', reasoning_effort: 'high' },
      answer_checker: {
        mode: 'platform',
        provider: '',
        model: '',
        reasoning_effort: 'auto',
        verified_structured_output: false,
      },
    },
  };
}

/**
 * Safely normalize a raw `/v1/me/llm` payload from the gateway.
 * The server returns `null` for unset optional slots (`fast_model`, `reasoning_model`)
 * and may omit nested keys on fresh accounts; normalizing once prevents UI crashes.
 */
export function normalizeCloudByollmConfig(
  raw?: Partial<CloudByollmConfig> | Record<string, unknown> | null
): CloudByollmConfig {
  const base = defaultCloudByollmConfig();
  if (!raw || typeof raw !== 'object') return base;
  type RawModels = {
    main_model?: Partial<CloudByollmModelsConfig['main_model']> | null;
    fast_model?: Partial<CloudByollmModelsConfig['fast_model']> | null;
    reasoning_model?: Partial<CloudByollmModelsConfig['reasoning_model']> | null;
    answer_checker?: Partial<CloudByollmModelsConfig['answer_checker']> | null;
  };
  const r = raw as Omit<Partial<CloudByollmConfig>, 'models'> & {
    models?: RawModels | null;
  };

  const fallbackMode: FallbackMode = r.fallback_mode === 'error' ? 'error' : 'platform';
  const rawModels: RawModels =
    r.models && typeof r.models === 'object' ? r.models : {};

  return {
    enabled: Boolean(r.enabled),
    fallback_mode: fallbackMode,
    providers: r.providers && typeof r.providers === 'object' ? { ...r.providers } : {},
    models: {
      main_model: {
        ...base.models.main_model,
        ...(rawModels.main_model && typeof rawModels.main_model === 'object'
          ? rawModels.main_model
          : {}),
      },
      fast_model: {
        ...base.models.fast_model,
        ...(rawModels.fast_model && typeof rawModels.fast_model === 'object'
          ? rawModels.fast_model
          : {}),
      },
      reasoning_model: {
        ...base.models.reasoning_model,
        ...(rawModels.reasoning_model && typeof rawModels.reasoning_model === 'object'
          ? rawModels.reasoning_model
          : {}),
      },
      answer_checker: {
        ...base.models.answer_checker,
        ...(rawModels.answer_checker && typeof rawModels.answer_checker === 'object'
          ? rawModels.answer_checker
          : {}),
      },
    },
    updated_at: r.updated_at ?? null,
  };
}

/**
 * Build a clean `models` payload for `PUT /v1/me/llm`:
 * unset optional slots send `{ provider: '', model: '', reasoning_effort: 'auto' }`
 * (the gateway skips `null` as "keep existing", so explicit empty strings are required to clear a slot),
 * and platform answer_checker sends only `{ mode: 'platform' }`.
 */
export function buildCloudByollmModelsPayload(
  models: CloudByollmModelsConfig
): NonNullable<CloudByollmUpdatePayload['models']> {
  const payload: NonNullable<CloudByollmUpdatePayload['models']> = {
    fast_model:
      models.fast_model?.provider && models.fast_model?.model
        ? {
            provider: models.fast_model.provider,
            model: models.fast_model.model,
            reasoning_effort: models.fast_model.reasoning_effort || 'off',
          }
        : {
            provider: '',
            model: '',
            reasoning_effort: 'auto',
          },
    reasoning_model:
      models.reasoning_model?.provider && models.reasoning_model?.model
        ? {
            provider: models.reasoning_model.provider,
            model: models.reasoning_model.model,
            reasoning_effort: models.reasoning_model.reasoning_effort || 'high',
          }
        : {
            provider: '',
            model: '',
            reasoning_effort: 'auto',
          },
    answer_checker:
      models.answer_checker?.mode === 'custom'
        ? {
            mode: 'custom',
            provider: models.answer_checker.provider || '',
            model: models.answer_checker.model || '',
            reasoning_effort: models.answer_checker.reasoning_effort || 'auto',
          }
        : { mode: 'platform' },
  };

  if (models.main_model?.provider && models.main_model?.model) {
    payload.main_model = {
      provider: models.main_model.provider,
      model: models.main_model.model,
      reasoning_effort: models.main_model.reasoning_effort || 'auto',
    };
  }

  return payload;
}

export interface ClientKeyValidation {
  valid: boolean;
  warning?: string;
  error?: string;
}

export interface KeyFormatValidationResult {
  ok: boolean;
  cleaned: string;
  message?: string;
  hint?: string;
}

export function sanitizeCandidateKey(raw: string): string {
  let clean = raw.trim();
  if (/^bearer\s+/i.test(clean)) {
    clean = clean.replace(/^bearer\s+/i, '').trim();
  }
  return clean;
}

export function validateKeyFormat(
  provider: CloudByollmProviderId,
  rawKey: string
): KeyFormatValidationResult {
  const key = sanitizeCandidateKey(rawKey);
  if (!key) {
    if (provider === 'openai_compatible') return { ok: true, cleaned: '' };
    return {
      ok: false,
      cleaned: '',
      message: tx('byollmMeta.enter_an_api_key_for'),
    };
  }
  if (/\s/.test(key)) {
    return {
      ok: false,
      cleaned: key,
      message: tx('byollmMeta.api_key_contains_whitespace_or'),
      hint: tx('byollmMeta.check_that_you_copied_the'),
    };
  }

  // no prefix rules (owner 12-13: a fresh Gemini key in Google's new AQ. format was turned away here): providers
  // change their key formats, only the live check at the provider says whether a key works
  // the same rule as the gateway (byollm_ssrf: empty, spaces or shorter than 8 are refused, nothing else)
  if (provider !== 'openai_compatible' && key.length < 8) {
    return {
      ok: false,
      cleaned: key,
      message: tx('byollmMeta.this_api_key_looks_too'),
      hint: tx('byollmMeta.check_that_you_copied_the_2'),
    };
  }
  return { ok: true, cleaned: key };
}

export function validateClientKeyFormat(
  provider: CloudByollmProviderId,
  rawKey: string
): ClientKeyValidation {
  const res = validateKeyFormat(provider, rawKey);
  if (res.ok) return { valid: true };
  return { valid: false, error: res.message, warning: res.hint };
}

export function validateCustomEndpointUrl(
  url: string
): string | null {
  return validateCustomHttpsUrl(url);
}

export function validateCustomHttpsUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return tx('byollmMeta.enter_a_public_https_endpoint');
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return tx('byollmMeta.custom_cloud_endpoints_must_use');
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.')
    ) {
      return tx('byollmMeta.local_and_private_addresses_are');
    }
    return null;
  } catch {
    return tx('byollmMeta.invalid_url_format');
  }
}

export function formatContextTokens(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}k`;
}

export function formatModelPrice(model: CloudByollmModel): string {
  const p = model.pricing_per_1m;
  if (!p) return '';
  const prompt = p.prompt ?? p.prompt_per_1m;
  const completion = p.completion ?? p.completion_per_1m;
  if (prompt == null || completion == null) return '';
  if (prompt === 0 && completion === 0) return 'Free';
  const fmt = (v: number) => (v < 0.1 ? v.toFixed(3) : v < 1 ? v.toFixed(2) : v.toFixed(1));
  return `$${fmt(prompt)}/$${fmt(completion)} /1M`;
}

export const REASONING_EFFORT_OPTIONS: Array<{ value: ReasoningEffort }> = [
  { value: 'auto' },
  { value: 'off' },
  { value: 'low' },
  { value: 'medium' },
  { value: 'high' },
];

/** a reasoning effort's name, in the language on screen */
export function reasoningEffortLabel(value: ReasoningEffort): string {
  return tx(`byollmMeta.reasoning_effort.${value}`);
}

/** The platform's one name on every surface (spec step 4: it had seven - "Imperal Cloud", "Platform AI", ...). */
export const IMPERAL_AI_LABEL = 'Imperal AI';

/**
 * Is the person's own key really in use? One rule for every view (header, quick control, settings, tray, phone):
 * switched on, a main model chosen, and that model's provider holds a key. Before, three views each had their own.
 */
export function isOwnKeyActive(config: CloudByollmConfig | null | undefined): boolean {
  if (!config || !config.enabled) return false;
  const main = config.models?.main_model;
  if (!main || !main.provider || !main.model) return false;
  return Boolean(config.providers?.[main.provider as keyof typeof config.providers]?.has_key);
}
