import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Square, Volume2, X } from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { invokeCommand, isTauriEnvironment } from '../../lib/bridge';
import { api } from '../../lib/api';
import {
  FullDuplexLiveMic,
  MobileVoiceRecorder,
  base64ToArrayBuffer,
  isValidRecordedClip,
  mobileAudioPlayer,
  sanitizeSpeakText,
  type RecordedAudioClip,
} from './mobileVoice';
import { VoiceEqualizer } from './VoiceEqualizer';
import {
  SentenceStreamChunker,
  StreamingVoiceSpeaker,
  type LiveVoiceTurnHooks,
  type LiveVoiceTurnSignal,
  type SynthesizedAudioChunk,
} from './liveVoicePipeline';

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
  onSendVoiceMessage: (transcript: string, hooks?: LiveVoiceTurnHooks) => Promise<string | null | void>;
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
  const fullDuplexMicRef = useRef<FullDuplexLiveMic | null>(null);
  const speakerRef = useRef<StreamingVoiceSpeaker | null>(null);
  const turnSignalRef = useRef<LiveVoiceTurnSignal | null>(null);
  const turnIdRef = useRef<string | null>(null);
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
    if (turnSignalRef.current) {
      turnSignalRef.current.aborted = true;
      turnSignalRef.current = null;
    }
    fullDuplexMicRef.current?.stop();
    fullDuplexMicRef.current = null;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    speakerRef.current?.interrupt();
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

  const synthesizeChunk = useCallback(
    async (text: string): Promise<SynthesizedAudioChunk | null> => {
      const clean = sanitizeSpeakText(text);
      if (!clean) return null;
      if (isTauriEnvironment()) {
        const res = await invokeCommand<{ audio_base64?: string; content_type?: string }>(
          'voice_speak',
          {
            text: clean,
            voice: voiceId,
            mode: 'live',
            stream: true,
            turn_id: turnIdRef.current || undefined,
          }
        );
        if (!res?.audio_base64) return null;
        return {
          base64: res.audio_base64,
          contentType: res.content_type || 'audio/mpeg',
        };
      }
      const res = await api.speakText({
        text: clean,
        voice: voiceId,
        mode: 'live',
        stream: true,
        turn_id: turnIdRef.current || undefined,
      });
      const buf = await res.audio_blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      }
      return {
        base64: btoa(bin),
        contentType: res.content_type || 'audio/mpeg',
      };
    },
    [voiceId]
  );

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  const resumeLiveCapture = useCallback((delayMs = 0) => {
    const resume = () => {
      if (!openRef.current || modeRef.current !== 'live' || processingRef.current) return;
      const duplex = fullDuplexMicRef.current;
      if (duplex && duplex.isRunning) {
        duplex.enterCaptureMode(false);
        setPhase('listening');
      } else {
        void startListeningRef.current();
      }
    };
    if (delayMs > 0) {
      window.setTimeout(resume, delayMs);
    } else {
      resume();
    }
  }, []);

  const processRecordedClip = useCallback(
    async (clip: RecordedAudioClip) => {
      if (processingRef.current || !openRef.current) return;
      processingRef.current = true;
      setLevel(0);
      setBands(new Array(12).fill(0.08));
      setPhase('transcribing');
      setErrorMsg(null);

      const signal: LiveVoiceTurnSignal = { aborted: false };
      turnSignalRef.current = signal;
      turnIdRef.current = null;

      try {
        const transcript = await transcribeClip(clip);
        if (!openRef.current || signal.aborted) return;

        if (!transcript) {
          setErrorMsg(c.noSpeech);
          processingRef.current = false;
          if (modeRef.current === 'live' && openRef.current && !signal.aborted) {
            resumeLiveCapture(350);
          } else {
            setPhase('idle');
          }
          return;
        }

        setLastUserText(transcript);
        setLastReplyText('');
        setPhase('thinking');

        const chunker = new SentenceStreamChunker();
        const speaker = new StreamingVoiceSpeaker(
          {
            synthesize: synthesizeChunk,
            decode: (audio) => mobileAudioPlayer.decodeBase64(audio.base64),
            play: async (audio) => {
              if (!openRef.current || signal.aborted) return;
              if (audio.decoded) {
                await mobileAudioPlayer.playDecodedBuffer(audio.decoded);
              } else {
                await mobileAudioPlayer.playBase64(audio.base64, audio.contentType);
              }
            },
            stopPlayback: () => mobileAudioPlayer.stop(),
            onSpeakingStart: () => {
              if (openRef.current && !signal.aborted) {
                setPhase('speaking');
              }
            },
            onError: (ttsErr) => {
              if (openRef.current && !signal.aborted) {
                setErrorMsg(ttsErr.message);
              }
            },
          },
          2
        );
        speakerRef.current?.interrupt();
        speakerRef.current = speaker;

        let sawStreamDelta = false;
        const reply = await onSendVoiceMessage(transcript, {
          signal,
          onTurnId: (id) => {
            turnIdRef.current = id;
          },
          onDelta: (delta, accumulated) => {
            if (!openRef.current || signal.aborted) return;
            sawStreamDelta = true;
            setLastReplyText(accumulated);
            const ready = chunker.push(delta);
            for (const sentence of ready) {
              speaker.enqueue(sentence);
            }
          },
        });
        if (!openRef.current || signal.aborted) {
          speaker.interrupt();
          return;
        }

        const finalText = typeof reply === 'string' ? reply.trim() : '';
        if (finalText) {
          setLastReplyText(finalText);
          if (!sawStreamDelta) {
            for (const sentence of chunker.push(finalText)) {
              speaker.enqueue(sentence);
            }
          }
          for (const tail of chunker.flush()) {
            speaker.enqueue(tail);
          }
          await speaker.waitForIdle();
        }

        if (!openRef.current || signal.aborted) return;
        processingRef.current = false;
        if (openRef.current && modeRef.current === 'live') {
          resumeLiveCapture(0);
        } else {
          setPhase('idle');
        }
      } catch (err) {
        if (signal.aborted) return;
        processingRef.current = false;
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setPhase('error');
      } finally {
        if (turnSignalRef.current === signal) {
          turnSignalRef.current = null;
        }
      }
    },
    [c.noSpeech, onSendVoiceMessage, resumeLiveCapture, synthesizeChunk, transcribeClip]
  );

  const commitRecording = useCallback(async () => {
    if (processingRef.current) return;
    if (modeRef.current === 'live' && fullDuplexMicRef.current?.isRunning) {
      const clip = fullDuplexMicRef.current.commitNow();
      if (!clip) {
        setPhase('idle');
      }
      return;
    }
    if (!recorderRef.current) return;
    const rec = recorderRef.current;
    recorderRef.current = null;
    try {
      const clip = await rec.stop();
      await processRecordedClip(clip);
    } catch (err) {
      processingRef.current = false;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [processRecordedClip]);

  const startListening = useCallback(async () => {
    if (!openRef.current) return;
    // Unlock iOS AudioContext synchronously on user tap before async getUserMedia
    mobileAudioPlayer.unlock();
    speakerRef.current?.interrupt();
    mobileAudioPlayer.stop();
    setErrorMsg(null);

    if (modeRef.current === 'live') {
      const existing = fullDuplexMicRef.current;
      if (existing && existing.isRunning) {
        existing.enterCaptureMode(false);
        setPhase('listening');
        return;
      }
      recorderRef.current?.cancel();
      recorderRef.current = null;

      try {
        const duplex = new FullDuplexLiveMic();
        fullDuplexMicRef.current = duplex;
        setPhase('listening');
        await duplex.start({
          callbacks: {
            onLevel: (rms) => {
              if (duplex.currentMode === 'capture') {
                setLevel(Math.min(1, rms * 8));
              }
            },
            onBands: (nextBands) => {
              if (duplex.currentMode === 'capture') {
                setBands(nextBands);
              }
            },
            onUtteranceReady: (clip) => {
              void processRecordedClip(clip);
            },
            onBargeIn: () => {
              if (!openRef.current) return;
              // Full-duplex voice barge-in: abort active LLM/TTS turn immediately;
              // FullDuplexLiveMic is already capturing with 600ms pre-roll.
              if (turnSignalRef.current) {
                turnSignalRef.current.aborted = true;
                turnSignalRef.current = null;
              }
              speakerRef.current?.interrupt();
              mobileAudioPlayer.stop();
              processingRef.current = false;
              setErrorMsg(null);
              setPhase('listening');
            },
          },
        });
      } catch (err) {
        fullDuplexMicRef.current = null;
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setPhase('error');
      }
      return;
    }

    // Push-to-talk mode: single-shot MobileVoiceRecorder
    fullDuplexMicRef.current?.stop();
    fullDuplexMicRef.current = null;

    try {
      const rec = new MobileVoiceRecorder();
      recorderRef.current = rec;
      setPhase('listening');
      await rec.start({
        vadEnabled: false,
        callbacks: {
          onLevel: (rms) => setLevel(Math.min(1, rms * 8)),
          onBands: (nextBands) => setBands(nextBands),
        },
      });
    } catch (err) {
      recorderRef.current = null;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [processRecordedClip]);

  startListeningRef.current = startListening;

  const handleOrbPress = useCallback(() => {
    mobileAudioPlayer.unlock();
    if (phase === 'speaking' || phase === 'thinking') {
      // Instant tap barge-in: abort in-flight SSE/TTS and immediately listen again
      if (turnSignalRef.current) {
        turnSignalRef.current.aborted = true;
        turnSignalRef.current = null;
      }
      speakerRef.current?.interrupt();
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
              if (modeRef.current !== 'live') {
                stopAll();
                modeRef.current = 'live';
                setMode('live');
                window.setTimeout(() => {
                  if (openRef.current && modeRef.current === 'live') {
                    void startListeningRef.current();
                  }
                }, 60);
              }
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
              if (modeRef.current !== 'push') {
                stopAll();
                modeRef.current = 'push';
                setMode('push');
              }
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
          disabled={phase === 'transcribing'}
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
