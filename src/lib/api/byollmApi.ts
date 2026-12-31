/**
 * Cloud Account-Synced BYOLLM & OpenRouter OAuth Gateway API module (`/v1/me/llm*`).
 */

import type {
  CloudByollmConfig,
  CloudByollmModelsResponse,
  CloudByollmTestRequest,
  CloudByollmTestResponse,
  CloudByollmUpdatePayload,
  OpenRouterOAuthExchangeResponse,
  OpenRouterOAuthStartResponse,
} from '@imperal/ui-kit/work';
import type { ApiRequester } from './types';

export async function fetchMyLlmConfig(request: ApiRequester): Promise<CloudByollmConfig> {
  return request<CloudByollmConfig>('/v1/me/llm', { method: 'GET' });
}

export async function putMyLlmConfig(
  request: ApiRequester,
  payload: CloudByollmUpdatePayload
): Promise<CloudByollmConfig> {
  return request<CloudByollmConfig>('/v1/me/llm', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function removeMyLlmProviderKey(
  request: ApiRequester,
  provider: string
): Promise<{ ok: boolean; provider: string; config: CloudByollmConfig }> {
  return request<{ ok: boolean; provider: string; config: CloudByollmConfig }>(
    `/v1/me/llm/keys/${encodeURIComponent(provider)}`,
    { method: 'DELETE' }
  );
}

export async function removeMyLlmConfig(
  request: ApiRequester
): Promise<{ ok: boolean; config: CloudByollmConfig }> {
  return request<{ ok: boolean; config: CloudByollmConfig }>('/v1/me/llm', {
    method: 'DELETE',
  });
}

export async function fetchMyLlmModels(
  request: ApiRequester,
  params?: {
    provider?: string;
    slot?: string;
    refresh?: boolean;
  }
): Promise<CloudByollmModelsResponse> {
  const qs = new URLSearchParams();
  if (params?.provider) qs.set('provider', params.provider);
  if (params?.slot) qs.set('slot', params.slot);
  if (params?.refresh) qs.set('refresh', '1');
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request<CloudByollmModelsResponse>(`/v1/me/llm/models${suffix}`, {
    method: 'GET',
  });
}

export async function postTestMyLlm(
  request: ApiRequester,
  payload: CloudByollmTestRequest
): Promise<CloudByollmTestResponse> {
  return request<CloudByollmTestResponse>('/v1/me/llm/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function postStartOpenRouterOAuth(
  request: ApiRequester,
  callbackUrl: string
): Promise<OpenRouterOAuthStartResponse> {
  const res = await request<OpenRouterOAuthStartResponse>('/v1/me/llm/oauth/openrouter/start', {
    method: 'POST',
    body: JSON.stringify({ callback_url: callbackUrl }),
  });
  const resolvedUrl = (res.authorize_url || res.auth_url || '').trim();
  if (resolvedUrl) {
    let parsed: URL;
    try {
      parsed = new URL(resolvedUrl);
    } catch {
      throw new Error('Invalid OpenRouter authorization URL returned by gateway');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('OpenRouter authorization URL must use HTTPS');
    }
  }
  return {
    ...res,
    authorize_url: resolvedUrl,
    auth_url: res.auth_url || resolvedUrl,
  };
}

export async function postExchangeOpenRouterOAuth(
  request: ApiRequester,
  code: string,
  state: string
): Promise<OpenRouterOAuthExchangeResponse> {
  return request<OpenRouterOAuthExchangeResponse>('/v1/me/llm/oauth/openrouter/exchange', {
    method: 'POST',
    body: JSON.stringify({ code, state }),
  });
}
