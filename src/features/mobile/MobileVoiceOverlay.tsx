import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Square, Volume2, X } from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  MobileVoiceRecorder,
  base64ToArrayBuffer,
  isValidRecordedClip,
  mobileAudioPlayer,
  sanitizeSpeakText,
  type RecordedAudioClip,
} from './mobileVoice';
import { VoiceEqualizer } from './VoiceEqualizer';

export type MobileVoicePhase =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error';

export type MobileVoiceMode = 'live' | 'push';

export interface MobileVoiceOverlayProps {
  open: boolean;
  onClose: () => void;
  locale?: ResolvedLocale;
  /** Sends transcribed text to the active Webbee conversation and returns the assistant reply text. */
  onSendVoiceMessage: (transcript: string) => Promise<string | null | void>;
  /** Optional voice id for TTS playback. */
  voiceId?: string;
  initialMode?: MobileVoiceMode;
}

const COPY = {
  en: {
    title: 'Webbee Voice',
    live: 'Live',
    push: 'Tap to Talk',
    idle: 'Tap the orb to speak',
    listeningLive: 'Listening… pause when done',
    listeningPush: 'Listening… tap to send',
    transcribing: 'Understanding…',
    thinking: 'Webbee is thinking…',
    speaking: 'Webbee is speaking…',
    tapInterrupt: 'Tap to interrupt',
    noSpeech: 'Didn’t catch that — try speaking a bit closer.',
    end: 'End',
    you: 'You',
    webbee: 'Webbee',
  },
  ru: {
    title: 'Голос Webbee',
    live: 'Live',
    push: 'По кнопке',
    idle: 'Нажми на сферу и говори',
    listeningLive: 'Слушаю… сделай паузу для отправки',
    listeningPush: 'Слушаю… нажми, чтобы отправить',
    transcribing: 'Распознаю речь…',
    thinking: 'Webbee думает…',
    speaking: 'Webbee говорит…',
    tapInterrupt: 'Нажми, чтобы перебить',
    noSpeech: 'Речь не распознана — попробуй чуть ближе к микрофону.',
    end: 'Завершить',
    you: 'Ты',
    webbee: 'Webbee',
  },
} as const;

export const MobileVoiceOverlay: React.FC<MobileVoiceOverlayProps> = ({
  open,
  onClose,
  locale = 'en',
  onSendVoiceMessage,
  voiceId,
  initialMode = 'live',
}) => {
  const c = COPY[locale] ?? COPY.en;
  const [mode, setMode] = useState<MobileVoiceMode>(initialMode);
  const [phase, setPhase] = useState<MobileVoicePhase>('idle');
  const [level, setLevel] = useState(0);
  const [bands, setBands] = useState<number[]>(() => new Array(12).fill(0.08));
  const [lastUserText, setLastUserText] = useState('');
  const [lastReplyText, setLastReplyText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recorderRef = useRef<MobileVoiceRecorder | null>(null);
  const openRef = useRef(open);
  const modeRef = useRef(mode);
  const processingRef = useRef(false);

  openRef.current = open;
  modeRef.current = mode;

  const endLiveActivity = useCallback(() => {
    if (!isTauriEnvironment()) return;
    void invokeCommand('end_live_activity').catch(() => {});
  }, []);

  const stopAll = useCallback(() => {
    processingRef.current = false;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    mobileAudioPlayer.stop();
    setLevel(0);
    setBands(new Array(12).fill(0.08));
    setPhase('idle');
    endLiveActivity();
  }, [endLiveActivity]);

  // Sync Live Conversation state to iOS Dynamic Island (ActivityKit) via native Tauri bridge
  useEffect(() => {
    if (!open || !isTauriEnvironment()) return;
    const subtitleMap: Record<MobileVoicePhase, string> = {
      idle: c.idle,
      listening: mode === 'live' ? c.listeningLive : c.listeningPush,
      transcribing: c.transcribing,
      thinking: c.thinking,
      speaking: c.speaking,
      error: errorMsg || c.noSpeech,
    };
    void invokeCommand('update_live_activity', {
      phase,
      mode,
      subtitle: (subtitleMap[phase] || c.title).slice(0, 120),
      transcript: lastUserText ? lastUserText.slice(0, 180) : '',
      reply: lastReplyText ? lastReplyText.slice(0, 180) : '',
    }).catch(() => {});
  }, [
    c.idle,
    c.listeningLive,
    c.listeningPush,
    c.noSpeech,
    c.speaking,
    c.thinking,
    c.title,
    c.transcribing,
    errorMsg,
    lastReplyText,
    lastUserText,
    mode,
    open,
    phase,
  ]);

  useEffect(() => {
    if (!open) {
      stopAll();
      setErrorMsg(null);
      return;
    }
    // Auto-start Live Conversation when overlay opens in live mode
    if (modeRef.current === 'live') {
      const timer = window.setTimeout(() => {
        if (openRef.current && !processingRef.current && !recorderRef.current) {
          void startListeningRef.current();
        }
      }, 120);
      return () => {
        window.clearTimeout(timer);
      };
    }
    return undefined;
  }, [open, stopAll]);

  useEffect(() => {
    return () => {
      stopAll();
    };
  }, [stopAll]);

  const transcribeClip = useCallback(async (clip: RecordedAudioClip): Promise<string> => {
    if (!isValidRecordedClip(clip)) return '';
    if (isTauriEnvironment()) {
      const res = await invokeCommand<{ text?: string; transcript?: string }>(
        'voice_transcribe_audio',
        {
          audio_base64: clip.base64,
          mime_type: clip.mimeType,
          filename: clip.filename,
        }
      );
      return (res?.text || res?.transcript || '').trim();
    }
    const blob = new Blob([base64ToArrayBuffer(clip.base64)], { type: clip.mimeType });
    const res = await api.transcribeAudio(blob, clip.filename);
    return (res?.text || res?.transcript || '').trim();
  }, []);

  const speakReply = useCallback(
    async (text: string): Promise<void> => {
      const clean = sanitizeSpeakText(text);
      if (!clean) return;
      if (isTauriEnvironment()) {
        const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
          'voice_speak',
          {
            text: clean,
            voice: voiceId,
          }
        );
        if (res?.audio_base64 && openRef.current) {
          await mobileAudioPlayer.playBase64(
            res.audio_base64,
            res.content_type || 'audio/mpeg'
          );
        }
        return;
      }
      const res = await api.speakText({ text: clean, voice: voiceId });
      const buf = await res.audio_blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      }
      if (openRef.current) {
        await mobileAudioPlayer.playBase64(btoa(bin), res.content_type || 'audio/mpeg');
      }
    },
    [voiceId]
  );

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  const commitRecording = useCallback(async () => {
    if (processingRef.current || !recorderRef.current) return;
    processingRef.current = true;
    setLevel(0);
    setBands(new Array(12).fill(0.08));
    setPhase('transcribing');
    setErrorMsg(null);

    try {
      const clip = await recorderRef.current.stop();
      recorderRef.current = null;

      const transcript = await transcribeClip(clip);
      if (!openRef.current) return;

      if (!transcript) {
        setErrorMsg(c.noSpeech);
        processingRef.current = false;
        if (modeRef.current === 'live' && openRef.current) {
          setTimeout(() => {
            if (openRef.current && modeRef.current === 'live') {
              void startListeningRef.current();
            }
          }, 900);
        } else {
          setPhase('idle');
        }
        return;
      }

      setLastUserText(transcript);
      setPhase('thinking');

      const reply = await onSendVoiceMessage(transcript);
      if (!openRef.current) return;

      if (typeof reply === 'string' && reply.trim()) {
        setLastReplyText(reply.trim());
        setPhase('speaking');
        try {
          await speakReply(reply.trim());
        } catch (ttsErr) {
          setErrorMsg(ttsErr instanceof Error ? ttsErr.message : String(ttsErr));
        }
      }

      processingRef.current = false;
      if (openRef.current && modeRef.current === 'live') {
        void startListeningRef.current();
      } else {
        setPhase('idle');
      }
    } catch (err) {
      processingRef.current = false;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [c.noSpeech, onSendVoiceMessage, speakReply, transcribeClip]);

  const startListening = useCallback(async () => {
    if (!openRef.current) return;
    // Unlock iOS AudioContext synchronously on user tap before async getUserMedia
    mobileAudioPlayer.unlock();
    mobileAudioPlayer.stop();
    setErrorMsg(null);

    try {
      const rec = new MobileVoiceRecorder();
      recorderRef.current = rec;
      setPhase('listening');
      await rec.start({
        vadEnabled: modeRef.current === 'live',
        callbacks: {
          onLevel: (rms) => setLevel(Math.min(1, rms * 8)),
          onBands: (nextBands) => setBands(nextBands),
          onVadAutoStop: () => {
            void commitRecording();
          },
        },
      });
    } catch (err) {
      recorderRef.current = null;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [commitRecording]);

  startListeningRef.current = startListening;

  const handleOrbPress = useCallback(() => {
    mobileAudioPlayer.unlock();
    if (phase === 'speaking') {
      // Interrupt Webbee and immediately start listening again
      mobileAudioPlayer.stop();
      processingRef.current = false;
      void startListening();
      return;
    }
    if (phase === 'listening') {
      void commitRecording();
      return;
    }
    if (phase === 'idle' || phase === 'error') {
      void startListening();
    }
  }, [commitRecording, phase, startListening]);

  if (!open) return null;

  const statusLabel =
    phase === 'listening'
      ? mode === 'live'
        ? c.listeningLive
        : c.listeningPush
      : phase === 'transcribing'
      ? c.transcribing
      : phase === 'thinking'
      ? c.thinking
      : phase === 'speaking'
      ? c.speaking
      : c.idle;

  const orbScale =
    phase === 'listening'
      ? 1 + level * 0.24
      : phase === 'speaking'
      ? 1.08
      : 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={c.title}
      data-testid="mobile-voice-overlay"
      className="imp-voice-overlay"
    >
      {/* Minimalist Top Row: Mode Switcher + Close */}
      <div className="imp-voice-header">
        <div className="inline-flex items-center rounded-full border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-0.5">
          <button
            type="button"
            data-testid="voice-mode-live"
            onClick={() => {
              mobileAudioPlayer.unlock();
              setMode('live');
            }}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors ${
              mode === 'live'
                ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                : 'text-[var(--imp-color-text-muted)]'
            }`}
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{c.live}</span>
          </button>
          <button
            type="button"
            data-testid="voice-mode-push"
            onClick={() => {
              mobileAudioPlayer.unlock();
              setMode('push');
            }}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors ${
              mode === 'push'
                ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                : 'text-[var(--imp-color-text-muted)]'
            }`}
          >
            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{c.push}</span>
          </button>
        </div>

        <button
          type="button"
          data-testid="voice-overlay-close"
          onClick={() => {
            stopAll();
            onClose();
          }}
          aria-label={c.end}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Center Interactive Orb */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <button
          type="button"
          data-testid="voice-orb-btn"
          onClick={handleOrbPress}
          disabled={phase === 'transcribing' || phase === 'thinking'}
          aria-label={statusLabel}
          className={`imp-voice-orb ${
            phase === 'listening'
              ? 'imp-voice-orb--listening'
              : phase === 'speaking'
              ? 'imp-voice-orb--speaking'
              : phase === 'thinking' || phase === 'transcribing'
              ? 'imp-voice-orb--working'
              : ''
          }`}
          style={{ transform: `scale(${orbScale.toFixed(3)})` }}
        >
          <img
            src="/icons/webbee.png"
            alt="Webbee"
            className="h-20 w-20 rounded-full object-cover shadow-md"
          />
          <span className="imp-voice-orb-badge">
            {phase === 'listening' ? (
              <Square className="h-4 w-4 fill-current" />
            ) : phase === 'speaking' ? (
              <Volume2 className="h-4 w-4" />
            ) : phase === 'error' ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </span>
        </button>

        {(phase === 'listening' || phase === 'speaking') && (
          <VoiceEqualizer
            bands={bands}
            mode={phase === 'listening' ? 'recording' : 'speaking'}
            variant="overlay"
            className="mt-6"
          />
        )}

        <p className={`${phase === 'listening' || phase === 'speaking' ? 'mt-4' : 'mt-8'} text-base font-medium text-[var(--imp-color-text)]`}>
          {statusLabel}
        </p>
        {phase === 'speaking' && (
          <p className="mt-1 text-xs text-[var(--imp-color-text-muted)]">
            {c.tapInterrupt}
          </p>
        )}

        {errorMsg && (
          <p className="mt-3 max-w-xs rounded-xl border border-[var(--imp-color-danger)]/30 bg-[var(--imp-color-danger)]/10 px-3 py-2 text-xs text-[var(--imp-color-danger)]">
            {errorMsg}
          </p>
        )}

        {/* Minimalist live transcript preview */}
        {(lastUserText || lastReplyText) && (
          <div className="mt-6 w-full max-w-sm space-y-2 text-left">
            {lastUserText && (
              <div className="rounded-2xl bg-[var(--imp-color-surface-card)] px-3.5 py-2.5 text-xs text-[var(--imp-color-text-muted)]">
                <span className="font-semibold text-[var(--imp-color-text)]">{c.you}: </span>
                <span className="line-clamp-2">{lastUserText}</span>
              </div>
            )}
            {lastReplyText && (
              <div className="rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-1)] px-3.5 py-2.5 text-xs text-[var(--imp-color-text)]">
                <span className="font-semibold text-[var(--imp-color-primary)]">{c.webbee}: </span>
                <span className="line-clamp-3">{lastReplyText}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Hang-Up Pill */}
      <div className="imp-voice-footer">
        <button
          type="button"
          data-testid="voice-end-btn"
          onClick={() => {
            stopAll();
            onClose();
          }}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[var(--imp-color-danger)] px-6 text-sm font-semibold text-white shadow-sm active:scale-95"
        >
          <PhoneOff className="h-4 w-4" aria-hidden="true" />
          <span>{c.end}</span>
        </button>
      </div>
    </div>
  );
};
