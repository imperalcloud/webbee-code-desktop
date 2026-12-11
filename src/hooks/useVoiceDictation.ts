import { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { api } from '../lib/api';
import {
  MobileVoiceRecorder,
  mobileAudioPlayer,
  isValidRecordedClip,
  loadSavedVoiceSpeed,
  normalizeVoiceSpeed,
  VOICE_SPEED_STORAGE_KEY,
  type VoicePlaybackSpeed,
} from '../features/mobile/mobileVoice';

export type ComposerSendShortcut = 'enter' | 'mod_enter';

const SEND_SHORTCUT_KEY = 'webbee_composer_send_shortcut';
const VOICE_AUTOSEND_KEY = 'webbee_voice_autosend';

export function loadComposerSendShortcut(): ComposerSendShortcut {
  if (typeof window === 'undefined') return 'enter';
  try {
    return window.localStorage.getItem(SEND_SHORTCUT_KEY) === 'mod_enter' ? 'mod_enter' : 'enter';
  } catch {
    return 'enter';
  }
}

export function saveComposerSendShortcut(mode: ComposerSendShortcut): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SEND_SHORTCUT_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function loadVoiceAutoSendPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(VOICE_AUTOSEND_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveVoiceAutoSendPref(next: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_AUTOSEND_KEY, next ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export interface UseVoiceDictationOptions {
  isRu: boolean;
  /** Called when speech is recognized and user chose auto-send (or tapped Send while recording). */
  onAutoSend: (text: string) => void | Promise<void>;
  /** Called when speech is recognized and should be inserted into the prompt input. */
  onInsertText: (text: string) => void;
  /** Optional error callback. */
  onError?: (message: string) => void;
}

export interface UseVoiceDictationResult {
  recording: boolean;
  transcribing: boolean;
  elapsedSec: number;
  bands: number[];
  autoSend: boolean;
  sendShortcut: ComposerSendShortcut;
  ttsSpeed: VoicePlaybackSpeed;
  toggleRecord: () => Promise<void>;
  finishAndSend: () => Promise<void>;
  cancelRecord: () => void;
  toggleAutoSend: () => void;
  setSendShortcut: (mode: ComposerSendShortcut) => void;
  setTtsSpeed: (speed: VoicePlaybackSpeed) => void;
}

const IDLE_BANDS = new Array<number>(14).fill(0.08);

/**
 * Shared Telegram-grade voice dictation & composer preference controller.
 * Keeps WebAudio recording, live timer, spectrum bands, STT transcription,
 * Enter vs Cmd/Ctrl+Enter preference, and TTS speed synchronized across
 * Chats and Webbee Code Agents.
 */
export function useVoiceDictation({
  isRu,
  onAutoSend,
  onInsertText,
  onError,
}: UseVoiceDictationOptions): UseVoiceDictationResult {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bands, setBands] = useState<number[]>(IDLE_BANDS);
  const [autoSend, setAutoSend] = useState<boolean>(() => loadVoiceAutoSendPref());
  const [sendShortcut, setSendShortcutState] = useState<ComposerSendShortcut>(() =>
    loadComposerSendShortcut()
  );
  const [ttsSpeed, setTtsSpeedState] = useState<VoicePlaybackSpeed>(() => loadSavedVoiceSpeed());

  const recorderRef = useRef<MobileVoiceRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoSendRef = useRef(autoSend);
  autoSendRef.current = autoSend;

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSpeedChanged = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setTtsSpeedState(normalizeVoiceSpeed(detail ?? loadSavedVoiceSpeed()));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === VOICE_SPEED_STORAGE_KEY) {
        setTtsSpeedState(loadSavedVoiceSpeed());
      }
    };
    window.addEventListener('webbee-voice-speed-changed', onSpeedChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('webbee-voice-speed-changed', onSpeedChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    return () => {
      stopTimer();
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, [stopTimer]);

  const setSendShortcut = useCallback((mode: ComposerSendShortcut) => {
    setSendShortcutState(mode);
    saveComposerSendShortcut(mode);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSpeedChanged = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setTtsSpeedState(normalizeVoiceSpeed(detail ?? loadSavedVoiceSpeed()));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === VOICE_SPEED_STORAGE_KEY) {
        setTtsSpeedState(loadSavedVoiceSpeed());
      }
    };
    window.addEventListener('webbee-voice-speed-changed', onSpeedChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('webbee-voice-speed-changed', onSpeedChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setTtsSpeed = useCallback((speed: VoicePlaybackSpeed) => {
    const applied = mobileAudioPlayer.setPlaybackRate(speed);
    setTtsSpeedState(applied);
  }, []);

  const toggleAutoSend = useCallback(() => {
    setAutoSend((prev) => {
      const next = !prev;
      saveVoiceAutoSendPref(next);
      return next;
    });
  }, []);

  const cancelRecord = useCallback(() => {
    stopTimer();
    const rec = recorderRef.current;
    recorderRef.current = null;
    rec?.cancel();
    setRecording(false);
    setElapsedSec(0);
    setBands(IDLE_BANDS);
    if (isTauriEnvironment()) {
      void invokeCommand('end_live_activity').catch(() => {});
    }
  }, [stopTimer]);

  const stopAndTranscribe = useCallback(
    async (forceAutoSend: boolean) => {
      const rec = recorderRef.current;
      if (!rec) return;
      recorderRef.current = null;
      stopTimer();
      setRecording(false);
      setElapsedSec(0);
      setBands(IDLE_BANDS);
      setTranscribing(true);

      if (isTauriEnvironment()) {
        void invokeCommand('update_live_activity', {
          phase: 'transcribing',
          mode: 'push',
          subtitle: isRu ? 'Распознаю голос…' : 'Transcribing…',
          transcript: '',
          reply: '',
        }).catch(() => {});
      }

      try {
        const clip = await rec.stop();
        if (!isValidRecordedClip(clip)) {
          onError?.(
            isRu
              ? 'Слишком короткая или пустая запись — говорите чуть дольше.'
              : 'Recording too short or empty — please speak a bit longer.'
          );
          return;
        }

        let stt: { text?: string; transcript?: string };
        if (isTauriEnvironment()) {
          stt = await invokeCommand<{ text?: string; transcript?: string }>(
            'voice_transcribe_audio',
            {
              audio_base64: clip.base64,
              mime_type: clip.mimeType,
              filename: clip.filename,
            }
          );
        } else {
          const bin = atob(clip.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: clip.mimeType });
          stt = await api.transcribeAudio(blob, clip.filename);
        }

        const spoken = (stt?.text || stt?.transcript || '').trim();
        if (spoken) {
          if (forceAutoSend || autoSendRef.current) {
            await onAutoSend(spoken);
          } else {
            onInsertText(spoken);
          }
        } else {
          onError?.(
            isRu
              ? 'Не удалось распознать речь — попробуйте говорить чуть ближе к микрофону.'
              : 'No speech detected — please try speaking a bit closer to the microphone.'
          );
        }
      } catch (err) {
        onError?.(err instanceof Error ? err.message : String(err));
      } finally {
        setTranscribing(false);
        if (isTauriEnvironment()) {
          void invokeCommand('end_live_activity').catch(() => {});
        }
      }
    },
    [isRu, onAutoSend, onError, onInsertText, stopTimer]
  );

  const toggleRecord = useCallback(async () => {
    mobileAudioPlayer.unlock();
    if (recording && recorderRef.current) {
      await stopAndTranscribe(false);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError?.(
        isRu
          ? 'Запись с микрофона недоступна в этой среде.'
          : 'Microphone recording is unavailable in this runtime.'
      );
      return;
    }

    try {
      const rec = new MobileVoiceRecorder();
      recorderRef.current = rec;
      setBands(new Array(14).fill(0.14));
      await rec.start({
        vadEnabled: false,
        callbacks: {
          onBands: (nextBands) => setBands(nextBands),
        },
      });
      setRecording(true);
      setElapsedSec(0);
      const startedAt = Date.now();
      stopTimer();
      timerRef.current = setInterval(() => {
        setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 250);

      if (isTauriEnvironment()) {
        void invokeCommand('update_live_activity', {
          phase: 'listening',
          mode: 'push',
          subtitle: isRu ? 'Диктовка голосом…' : 'Voice dictation…',
          transcript: '',
          reply: '',
        }).catch(() => {});
      }
    } catch (err) {
      recorderRef.current = null;
      stopTimer();
      setRecording(false);
      setElapsedSec(0);
      setBands(IDLE_BANDS);
      onError?.(err instanceof Error ? err.message : String(err));
    }
  }, [isRu, onError, recording, stopAndTranscribe, stopTimer]);

  const finishAndSend = useCallback(async () => {
    if (recording && recorderRef.current) {
      await stopAndTranscribe(true);
    }
  }, [recording, stopAndTranscribe]);

  return {
    recording,
    transcribing,
    elapsedSec,
    bands,
    autoSend,
    sendShortcut,
    ttsSpeed,
    toggleRecord,
    finishAndSend,
    cancelRecord,
    toggleAutoSend,
    setSendShortcut,
    setTtsSpeed,
  };
}
