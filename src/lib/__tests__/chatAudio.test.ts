import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimActiveChatAudio,
  extractChatInlineAudio,
  formatAudioTime,
  isInlineAudioAttachment,
  releaseActiveChatAudio,
  resetChatAudioCacheForTests,
  resolveChatAudioSrc,
} from '../chatAudio';

describe('chatAudio - Canonical Inline Chat Audio Player & Authorized File Bus Resolver', () => {
  beforeEach(() => {
    resetChatAudioCacheForTests();
  });

  it('extracts and deduplicates audio clips from attachments and metadata while filtering non-audio', () => {
    const items = extractChatInlineAudio({
      id: 'msg_1',
      role: 'assistant',
      content: 'Voice summary ready.',
      created_at: '2026-12-31T04:00:00Z',
      attachments: [
        {
          file_id: 'fil_audio_1',
          name: 'voice-summary.mp3',
          mime_type: 'audio/mpeg',
          size: 48120,
          duration_seconds: 14.2,
          voice: 'alloy',
          url: '/v1/files/fil_audio_1/content',
        },
        {
          file_id: 'fil_img_1',
          name: 'hero.png',
          mime_type: 'image/png',
        },
      ],
      metadata: {
        generated_audio: [
          {
            file_id: 'fil_audio_1',
            name: 'voice-summary.mp3',
            mime_type: 'audio/mpeg',
          },
          {
            file_id: 'fil_audio_2',
            name: 'memo.wav',
            mime_type: 'audio/wav',
          },
        ],
      },
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'bus:fil_audio_1',
      fileId: 'fil_audio_1',
      name: 'voice-summary.mp3',
      mime: 'audio/mpeg',
      durationSeconds: 14.2,
      voice: 'alloy',
      source: 'generated',
    });
    // Auth-gated /v1/files/{id}/content URL must not be used directly as <audio src>
    expect(items[0].url).toBeUndefined();
    expect(items[1]).toMatchObject({
      id: 'bus:fil_audio_2',
      fileId: 'fil_audio_2',
      name: 'memo.wav',
      mime: 'audio/wav',
    });

    expect(
      isInlineAudioAttachment({
        file_id: 'fil_audio_1',
        name: 'voice-summary.mp3',
        mime_type: 'audio/mpeg',
      })
    ).toBe(true);
    expect(
      isInlineAudioAttachment({
        file_id: 'fil_pdf_1',
        name: 'report.pdf',
        mime_type: 'application/pdf',
      })
    ).toBe(false);
  });

  it('resolves File Bus audio via authorized content endpoint and caches the result', async () => {
    const getFileContent = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      unsupported: false,
      file_id: 'fil_audio_cache',
      mime: 'audio/mpeg',
      size: 4,
      data_base64: 'SUQzAw==',
      error: null,
    });
    const createSignedUrl = vi.fn();

    const first = await resolveChatAudioSrc(
      { fileId: 'fil_audio_cache', mime: 'audio/mpeg' },
      { getFileContent, createSignedUrl }
    );
    const second = await resolveChatAudioSrc(
      { fileId: 'fil_audio_cache', mime: 'audio/mpeg' },
      { getFileContent, createSignedUrl }
    );

    expect(first).toBeTruthy();
    expect(first?.startsWith('blob:') || first?.startsWith('data:audio/mpeg;base64,')).toBe(true);
    expect(second).toBe(first);
    expect(getFileContent).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it('falls back to signed URL when content fetch fails and rejects auth-gated raw URLs', async () => {
    const getFileContent = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      unsupported: false,
      file_id: 'fil_audio_signed',
      mime: 'audio/mpeg',
      size: 0,
      data_base64: '',
      error: 'failed',
    });
    const createSignedUrl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      unsupported: false,
      file_id: 'fil_audio_signed',
      url: 'https://auth.imperal.io/v1/files/fil_audio_signed/content?sig=ok&expires=9999999',
      error: null,
    });

    const resolved = await resolveChatAudioSrc(
      {
        fileId: 'fil_audio_signed',
        url: 'https://auth.imperal.io/v1/files/fil_audio_signed/content',
        mime: 'audio/mpeg',
      },
      { getFileContent, createSignedUrl }
    );

    expect(resolved).toBe(
      'https://auth.imperal.io/v1/files/fil_audio_signed/content?sig=ok&expires=9999999'
    );
    expect(getFileContent).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('formats audio durations and coordinates single active audio playback cleanly', () => {
    expect(formatAudioTime(0)).toBe('0:00');
    expect(formatAudioTime(5)).toBe('0:05');
    expect(formatAudioTime(125.9)).toBe('2:05');
    expect(formatAudioTime(3661)).toBe('1:01:01');
    expect(formatAudioTime(Number.NaN)).toBe('0:00');

    const el1 = { pause: vi.fn() } as unknown as HTMLAudioElement;
    const el2 = { pause: vi.fn() } as unknown as HTMLAudioElement;

    claimActiveChatAudio(el1);
    expect(el1.pause).not.toHaveBeenCalled();

    claimActiveChatAudio(el2);
    expect(el1.pause).toHaveBeenCalledTimes(1);
    expect(el2.pause).not.toHaveBeenCalled();

    releaseActiveChatAudio(el2);
    claimActiveChatAudio(el1);
    expect(el2.pause).not.toHaveBeenCalled();
  });
});
