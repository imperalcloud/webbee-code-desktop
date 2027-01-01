/**
 * Modular Files & Voice/Media Transport Gateway API module
 * (`/v1/files*` via Unified File Bus v1 + `/v1/voice/*` audio STT/TTS/limits/prefs).
 *
 * Extracted from `src/lib/api.ts` for clean domain boundaries while preserving
 * 100% contract compatibility with `ApiClient` and OpenAPI gates.
 */

import { getClientSurface } from '../../features/mobile/platform';
import { gatewayFetch, invokeCommand, isTauriEnvironment } from '../bridge';
import type { ApiRequester } from './types';

export {
  MAX_FILE_BUS_BASE64_LEN,
  MAX_FILE_BUS_UPLOAD_BYTES,
  buildExtensionFileTransferParams,
  createBusSignedUrl,
  createHttpFileBusTransport,
  deleteBusFile,
  extractFileRefsFromExtensionResponse,
  getBusFile,
  getBusFileContent,
  getDefaultFileBusTransport,
  hydrateCachedBusFiles,
  isUnsupportedStatus,
  isValidFileId,
  listBusFiles,
  normalizeFileRef,
  toChatAttachmentPayload,
  transferFileToExtension,
  uploadFileToBus,
  uploadLocalPathToBus,
  type FileBusTransport,
  type FileRef,
  type HttpFileBusTransportOptions,
  type TransferFileToExtensionOptions,
  type UploadFileInput,
} from '../files';

export interface VoiceReplyPrefResponse {
  reply_mode: string;
  voice_reply_mode?: 'off' | 'always' | 'when_spoken' | string;
  voice?: string;
}

export interface VoiceMediaHttpContext {
  baseUrl: string;
  composeTimeoutSignal: (callerSignal?: AbortSignal | null, timeoutMs?: number) => AbortSignal | undefined;
  createApiError: (status: number, detail: string, path?: string) => Error;
  voiceTimeoutMs: number;
}

export async function fetchVoices(request: ApiRequester): Promise<unknown> {
  return request('/v1/voice/voices');
}

export async function fetchVoiceReplyPref(
  request: ApiRequester
): Promise<VoiceReplyPrefResponse> {
  return request<VoiceReplyPrefResponse>('/v1/voice/reply-pref');
}

export async function putVoiceReplyPref(
  request: ApiRequester,
  replyMode: string,
  _voice?: string
): Promise<VoiceReplyPrefResponse> {
  // Gateway PUT /v1/voice/reply-pref accepts on | off | always | when_spoken ("on" aliases "always").
  const normalized = replyMode.trim().toLowerCase();
  const gatewayMode =
    normalized === 'off' || normalized === 'on' || normalized === 'always' || normalized === 'when_spoken'
      ? normalized
      : 'off';
  return request<VoiceReplyPrefResponse>('/v1/voice/reply-pref', {
    method: 'PUT',
    body: JSON.stringify({ mode: gatewayMode }),
  });
}

export async function postTranscribeAudio(
  ctx: VoiceMediaHttpContext,
  blob: Blob,
  filename = 'voice.webm'
): Promise<{ text?: string; transcript?: string }> {
  if (isTauriEnvironment()) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return invokeCommand<{ text?: string; transcript?: string }>('voice_transcribe_audio', {
      audio_base64: btoa(binary),
      mime_type: blob.type || 'audio/webm',
      filename,
      gateway_url: ctx.baseUrl,
    });
  }
  const form = new FormData();
  form.append('audio', blob, filename);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Imperal-Surface': getClientSurface(),
  };
  const response = await gatewayFetch(`${ctx.baseUrl}/v1/voice/stt`, {
    method: 'POST',
    headers,
    body: form,
    signal: ctx.composeTimeoutSignal(undefined, ctx.voiceTimeoutMs),
  });
  if (!response.ok) {
    const txt = await response.text().catch(() => '');
    // the gateway's own words (413 audio_too_long / audio_too_large: "a recording is at most 10 min 0 s")
    let said = '';
    try {
      const detail = (JSON.parse(txt) as { detail?: unknown })?.detail;
      said = typeof detail === 'string' ? detail : String((detail as { message?: unknown })?.message ?? '');
    } catch {
      /* not JSON */
    }
    throw ctx.createApiError(response.status, said || txt || `HTTP ${response.status}`);
  }
  return (await response.json()) as { text?: string; transcript?: string };
}

/**
 * How long one recording may be: the admin's setting on the gateway (owner 12-18: up to 10 min, on every
 * surface) - read, never written into the app.
 */
export async function fetchVoiceLimits(
  request: ApiRequester
): Promise<{ max_seconds: number; max_bytes: number }> {
  const body = await request<{ max_seconds?: unknown; max_bytes?: unknown }>('/v1/voice/limits', {
    silent: true,
  });
  const seconds = Number(body?.max_seconds);
  const bytes = Number(body?.max_bytes);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('voice limits missing');
  return { max_seconds: seconds, max_bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0 };
}

export async function postSpeakText(
  ctx: VoiceMediaHttpContext,
  params: {
    text?: string;
    message_id?: string;
    voice?: string;
    mode?: 'live' | 'standard';
    stream?: boolean;
    turn_id?: string;
  }
): Promise<{ audio_blob: Blob; content_type: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Imperal-Surface': getClientSurface(),
  };

  const isLive = params.mode === 'live';
  const basePayload: Record<string, unknown> = {};
  if (params.text !== undefined) basePayload.text = params.text;
  if (params.message_id !== undefined) basePayload.message_id = params.message_id;
  if (params.voice !== undefined) basePayload.voice = params.voice;

  const livePayload: Record<string, unknown> = { ...basePayload };
  if (isLive) {
    livePayload.mode = 'live';
    livePayload.stream = params.stream ?? true;
    const tid = typeof params.turn_id === 'string' ? params.turn_id.trim() : '';
    if (tid) livePayload.turn_id = tid;
  }

  const primaryUrl = isLive
    ? `${ctx.baseUrl}/v1/voice/speak/live`
    : `${ctx.baseUrl}/v1/voice/speak`;

  let response = await gatewayFetch(primaryUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(isLive ? livePayload : basePayload),
    responseBase64: true,
    signal: ctx.composeTimeoutSignal(undefined, ctx.voiceTimeoutMs),
  });

  if (isLive && (response.status === 404 || response.status === 405)) {
    response = await gatewayFetch(`${ctx.baseUrl}/v1/voice/speak`, {
      method: 'POST',
      headers,
      body: JSON.stringify(basePayload),
      responseBase64: true,
      signal: ctx.composeTimeoutSignal(undefined, ctx.voiceTimeoutMs),
    });
  }

  if (!response.ok) {
    const txt = await response.text().catch(() => '');
    throw ctx.createApiError(response.status, txt || `HTTP ${response.status}`);
  }
  const contentType = response.headers.get('content-type') || 'audio/mpeg';
  const blob = await response.blob();
  return { audio_blob: blob, content_type: contentType };
}
