import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BARGE_IN_CONFIG,
  DEFAULT_VAD_CONFIG,
  createInitialBargeInState,
  stepBargeInState,
  arrayBufferToBase64,
  base64ToArrayBuffer,
  computeRms,
  createInitialVadState,
  encodePcmToWav,
  pickMobileAudioFormat,
  DEFAULT_VOICE_SPEED,
  VOICE_SPEED_OPTIONS,
  formatVoiceSpeed,
  isLikelyAssistantEcho,
  isValidRecordedClip,
  nextVoiceSpeed,
  normalizeVoiceSpeed,
  normalizeAudioMimeType,
  sanitizeSpeakText,
  stepVadState,
  isConstraintRefusal,
  microphoneErrorKind,
} from '../mobileVoice';

describe('microphone errors in plain words', () => {
  it('names a missing, refused or busy microphone', () => {
    expect(microphoneErrorKind(new Error('Invalid constraint'))).toBe('none');
    expect(microphoneErrorKind({ name: 'NotFoundError', message: 'Requested device not found' })).toBe('none');
    expect(microphoneErrorKind({ name: 'NotAllowedError', message: 'Permission denied' })).toBe('denied');
    expect(microphoneErrorKind({ name: 'NotReadableError', message: 'Could not start audio source' })).toBe('busy');
    expect(microphoneErrorKind(new Error('something else'))).toBe(null);
  });
});

describe('microphone settings refused (Linux WebKitGTK)', () => {
  it('a refusal of the settings is retried plain, a refusal of the microphone is not', () => {
    expect(isConstraintRefusal(new Error('Invalid constraint'))).toBe(true);
    expect(isConstraintRefusal({ name: 'OverconstrainedError', message: '' })).toBe(true);
    expect(isConstraintRefusal(new TypeError('bad'))).toBe(true);
    expect(isConstraintRefusal({ name: 'NotAllowedError', message: 'Permission denied' })).toBe(false);
    expect(isConstraintRefusal({ name: 'NotFoundError', message: 'Requested device not found' })).toBe(false);
  });
});

describe('mobileVoice iOS audio engine', () => {
  it('prefers audio/mp4 on iOS WebKit and audio/webm on Chromium/Android', () => {
    const iosChoice = pickMobileAudioFormat({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15',
      hasMediaRecorder: true,
      isTypeSupported: (mime) => mime === 'audio/mp4' || mime === 'audio/webm',
    });
    expect(iosChoice).toEqual({
      mimeType: 'audio/mp4',
      filename: 'voice.m4a',
      useWavFallback: false,
    });

    const androidChoice = pickMobileAudioFormat({
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0',
      hasMediaRecorder: true,
      isTypeSupported: (mime) =>
        mime === 'audio/webm;codecs=opus' || mime === 'audio/mp4',
    });
    expect(androidChoice).toEqual({
      mimeType: 'audio/webm;codecs=opus',
      filename: 'voice.webm',
      useWavFallback: false,
    });
  });

  it('falls back to PCM WAV recording when MediaRecorder is unavailable', () => {
    const choice = pickMobileAudioFormat({
      userAgent: 'iPhone',
      hasMediaRecorder: false,
    });
    expect(choice.useWavFallback).toBe(true);
    expect(choice.mimeType).toBe('audio/wav');
    expect(choice.filename).toBe('voice.wav');
  });

  it('encodes valid RIFF/WAVE 16-bit mono PCM audio and round-trips base64', () => {
    const samples = new Float32Array(4800);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const wav = encodePcmToWav([samples], 48_000, 16_000);
    const view = new DataView(wav);
    const riff = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3)
    );
    const wave = String.fromCharCode(
      view.getUint8(8),
      view.getUint8(9),
      view.getUint8(10),
      view.getUint8(11)
    );
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000); // downsampled to 16kHz
    expect(view.getUint16(34, true)).toBe(16); // 16-bit

    const b64 = arrayBufferToBase64(wav);
    const decoded = base64ToArrayBuffer(b64);
    expect(decoded.byteLength).toBe(wav.byteLength);
  });

  it('computes RMS and triggers VAD commit only after speech + silence window', () => {
    const silence = new Float32Array(256);
    expect(computeRms(silence)).toBe(0);

    const loud = new Float32Array(256).fill(0.5);
    expect(computeRms(loud)).toBeCloseTo(0.5, 4);

    let state = createInitialVadState(1000);
    // Initial silence must not commit
    let step = stepVadState(state, 0.001, 3000, DEFAULT_VAD_CONFIG);
    expect(step.shouldCommit).toBe(false);
    state = step.next;

    // Speech starts at t=3100 and continues to t=3600 (500ms >= minSpeechMs)
    step = stepVadState(state, 0.08, 3100, DEFAULT_VAD_CONFIG);
    expect(step.shouldCommit).toBe(false);
    state = step.next;
    step = stepVadState(state, 0.09, 3600, DEFAULT_VAD_CONFIG);
    expect(step.shouldCommit).toBe(false);
    state = step.next;

    // Short pause (600ms) must not commit yet
    step = stepVadState(state, 0.002, 4200, DEFAULT_VAD_CONFIG);
    expect(step.shouldCommit).toBe(false);
    state = step.next;

    // Silence exceeds silenceCommitMs (1550ms) -> commits!
    step = stepVadState(state, 0.002, 5200, DEFAULT_VAD_CONFIG);
    expect(step.shouldCommit).toBe(true);
  });
  it('rejects empty or header-only audio clips that trigger gateway STT 502', () => {
    expect(isValidRecordedClip(null)).toBe(false);
    expect(
      isValidRecordedClip({
        base64: 'UklGRg==',
        mimeType: 'audio/wav',
        filename: 'voice.wav',
        durationMs: 120,
        byteLength: 44,
      })
    ).toBe(false);
    expect(
      isValidRecordedClip({
        base64: 'AAAAIGZ0eXA=',
        mimeType: 'audio/mp4',
        filename: 'voice.m4a',
        durationMs: 150,
        byteLength: 12,
      })
    ).toBe(false);
    expect(
      isValidRecordedClip({
        base64: 'A'.repeat(2048),
        mimeType: 'audio/wav',
        filename: 'voice.wav',
        durationMs: 900,
        byteLength: 16000,
      })
    ).toBe(true);
  });

  it('normalizes codec-suffixed MIME types and sanitizes TTS text against 422', () => {
    expect(normalizeAudioMimeType('audio/mp4;codecs=mp4a.40.2')).toBe('audio/mp4');
    expect(normalizeAudioMimeType('audio/x-m4a')).toBe('audio/mp4');
    expect(sanitizeSpeakText('   ```ts\nconst x = 1;\n```   ')).toBe('');
    expect(sanitizeSpeakText('**Привет**, мир [L3 checked] `ok`')).toBe('Привет , мир ok');
  });


  it('triggers voice barge-in only on sustained speech above threshold, ignoring brief clicks', () => {
    let state = createInitialBargeInState(1000);
    // Quiet echo / background below barge-in threshold
    let res = stepBargeInState(state, 0.02, 1100, DEFAULT_BARGE_IN_CONFIG);
    state = res.next;
    expect(res.shouldInterrupt).toBe(false);

    // Brief 80ms loud click/tap -> should NOT interrupt
    res = stepBargeInState(state, 0.08, 1200, DEFAULT_BARGE_IN_CONFIG);
    state = res.next;
    expect(res.shouldInterrupt).toBe(false);
    res = stepBargeInState(state, 0.01, 1280, DEFAULT_BARGE_IN_CONFIG);
    state = res.next;
    expect(res.shouldInterrupt).toBe(false);

    // Sustained human speech >= 220ms -> MUST interrupt immediately
    res = stepBargeInState(state, 0.07, 1400, DEFAULT_BARGE_IN_CONFIG);
    state = res.next;
    expect(res.shouldInterrupt).toBe(false);
    res = stepBargeInState(state, 0.07, 1520, DEFAULT_BARGE_IN_CONFIG);
    state = res.next;
    expect(res.shouldInterrupt).toBe(false);
    res = stepBargeInState(state, 0.07, 1630, DEFAULT_BARGE_IN_CONFIG);
    expect(res.shouldInterrupt).toBe(true);
  });

  it('supports Live Voice playback speed grid [1, 1.2, 1.5, 2, 2.5] with 1.2x default', () => {
    expect(VOICE_SPEED_OPTIONS).toEqual([1, 1.2, 1.5, 2, 2.5]);
    expect(DEFAULT_VOICE_SPEED).toBe(1.2);
    expect(normalizeVoiceSpeed(undefined)).toBe(1.2);
    expect(normalizeVoiceSpeed(1.24)).toBe(1.2);
    expect(normalizeVoiceSpeed(2.45)).toBe(2.5);
    expect(formatVoiceSpeed(1)).toBe('1x');
    expect(formatVoiceSpeed(1.2)).toBe('1.2x');
    expect(formatVoiceSpeed(2.5)).toBe('2.5x');
    expect(nextVoiceSpeed(1.2)).toBe(1.5);
    expect(nextVoiceSpeed(1.5)).toBe(2);
    expect(nextVoiceSpeed(2)).toBe(2.5);
    expect(nextVoiceSpeed(2.5)).toBe(1);
    expect(nextVoiceSpeed(1)).toBe(1.2);
  });

  it('detects speakerphone echo of Webbee own immediately preceding reply without blocking normal follow-ups', () => {
    const reply = 'Привет! Всё хорошо, связь работает, я тебя слышу и готова продолжить.';
    expect(isLikelyAssistantEcho('Связь работает, я тебя слышу', reply)).toBe(true);
    expect(isLikelyAssistantEcho('Всё хорошо связь работает я тебя слышу', reply)).toBe(true);
    expect(isLikelyAssistantEcho('Какая сегодня погода в Киеве?', reply)).toBe(false);
    expect(isLikelyAssistantEcho('Да', reply)).toBe(false);
  });

  it('syncs voice playback speed across Settings, Composer, and mobileAudioPlayer', async () => {
    const { mobileAudioPlayer, VOICE_SPEED_STORAGE_KEY } = await import('../mobileVoice');
    const { getKvStringSync, resetKvStateCache } = await import('../../../lib/kvState');
    resetKvStateCache();
    const storage = new Map<string, string>();
    const dispatched: number[] = [];
    const origWindow = globalThis.window;
    const origCustomEvent = globalThis.CustomEvent;
    try {
      (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent = class MockCustomEvent {
        type: string;
        detail: unknown;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail;
        }
      };
      (globalThis as unknown as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
          removeItem: (k: string) => storage.delete(k),
        },
        dispatchEvent: (e: { type?: string; detail?: unknown }) => {
          if (e?.type === 'webbee-voice-speed-changed' && typeof e.detail === 'number') {
            dispatched.push(e.detail);
          }
          return true;
        },
      };
      const applied = mobileAudioPlayer.setPlaybackRate(1.5);
      expect(applied).toBe(1.5);
      expect(mobileAudioPlayer.getPlaybackRate()).toBe(1.5);
      expect(getKvStringSync(VOICE_SPEED_STORAGE_KEY)).toBe('1.5');
      expect(storage.get(VOICE_SPEED_STORAGE_KEY)).toBeUndefined();
      expect(dispatched).toEqual([1.5]);
      // Reset back to default 1.2x
      mobileAudioPlayer.setPlaybackRate(1.2);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = origWindow;
      (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent = origCustomEvent;
    }
  });
});
