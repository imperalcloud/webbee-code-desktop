import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { openExternalUrl } from '../lib/bridge';
import { createBusSignedUrl } from '../lib/files';
import {
  claimActiveChatAudio,
  formatAudioTime,
  releaseActiveChatAudio,
  resolveChatAudioSrc,
  type ChatInlineAudioItem,
} from '../lib/chatAudio';
import { tx } from '../lib/i18n';

export interface ChatInlineAudioProps {
  items: readonly ChatInlineAudioItem[];
}

const SPEED_STEPS: readonly number[] = [1, 1.25, 1.5, 2];

interface SingleChatAudioCardProps {
  item: ChatInlineAudioItem;
}

const SingleChatAudioCard: React.FC<SingleChatAudioCardProps> = ({ item }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [src, setSrc] = useState<string | null>(() => item.url ?? null);
  const [loading, setLoading] = useState<boolean>(false);
  const [failed, setFailed] = useState<boolean>(false);
  const [playing, setPlaying] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [speedIdx, setSpeedIdx] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(() =>
    typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds)
      ? item.durationSeconds
      : 0
  );
  const [saving, setSaving] = useState<boolean>(false);
  const [pendingPlay, setPendingPlay] = useState<boolean>(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (audioRef.current) {
        releaseActiveChatAudio(audioRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setSrc(item.url ?? null);
    setFailed(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(
      typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds)
        ? item.durationSeconds
        : 0
    );
  }, [item.id, item.url, item.durationSeconds]);

  const ensureSrcLoaded = useCallback(async (): Promise<string | null> => {
    if (src) return src;
    if (!item.fileId) {
      setFailed(true);
      return null;
    }
    setLoading(true);
    setFailed(false);
    try {
      const resolved = await resolveChatAudioSrc({
        fileId: item.fileId,
        url: item.url,
        mime: item.mime,
      });
      if (!mountedRef.current) return null;
      if (resolved) {
        setSrc(resolved);
        setFailed(false);
        return resolved;
      }
      setFailed(true);
      return null;
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [item.fileId, item.mime, item.url, src]);

  useEffect(() => {
    if (!pendingPlay || !src || !audioRef.current) return;
    setPendingPlay(false);
    const el = audioRef.current;
    claimActiveChatAudio(el);
    el.playbackRate = SPEED_STEPS[speedIdx];
    void el.play().catch(() => {
      if (mountedRef.current) {
        setPlaying(false);
      }
    });
  }, [pendingPlay, speedIdx, src]);

  const handleTogglePlay = useCallback(async () => {
    const el = audioRef.current;
    if (playing && el) {
      el.pause();
      return;
    }
    if (!src) {
      setPendingPlay(true);
      const resolved = await ensureSrcLoaded();
      if (!resolved && mountedRef.current) {
        setPendingPlay(false);
      }
      return;
    }
    if (!el) return;
    claimActiveChatAudio(el);
    el.playbackRate = SPEED_STEPS[speedIdx];
    try {
      await el.play();
    } catch {
      if (mountedRef.current) setFailed(true);
    }
  }, [ensureSrcLoaded, playing, speedIdx, src]);

  const handleRetry = useCallback(async () => {
    setSrc(null);
    setFailed(false);
    setPendingPlay(true);
    const resolved = await resolveChatAudioSrc({
      fileId: item.fileId,
      url: undefined,
      mime: item.mime,
    });
    if (!mountedRef.current) return;
    if (resolved) {
      setSrc(resolved);
    } else {
      setPendingPlay(false);
      setFailed(true);
    }
  }, [item.fileId, item.mime]);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    if (!Number.isFinite(next)) return;
    setCurrentTime(next);
    if (audioRef.current) {
      audioRef.current.currentTime = next;
    }
  }, []);

  const handleCycleSpeed = useCallback(() => {
    setSpeedIdx((prev) => {
      const next = (prev + 1) % SPEED_STEPS.length;
      if (audioRef.current) {
        audioRef.current.playbackRate = SPEED_STEPS[next];
      }
      return next;
    });
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (audioRef.current) {
        audioRef.current.muted = next;
      }
      return next;
    });
  }, []);

  const handleDownload = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (src && (src.startsWith('blob:') || src.startsWith('data:'))) {
        const a = document.createElement('a');
        a.href = src;
        a.download = item.name || 'voice.mp3';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }
      if (item.fileId) {
        const signed = await createBusSignedUrl(item.fileId, 300);
        if (signed.ok && signed.url) {
          await openExternalUrl(signed.url);
          return;
        }
        const resolved = await ensureSrcLoaded();
        if (resolved && (resolved.startsWith('blob:') || resolved.startsWith('data:'))) {
          const a = document.createElement('a');
          a.href = resolved;
          a.download = item.name || 'voice.mp3';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return;
        }
      }
      if (item.url) {
        await openExternalUrl(item.url);
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [ensureSrcLoaded, item.fileId, item.name, item.url, saving, src]);

  const safeDuration = duration > 0 ? duration : 0;
  const progressPct = safeDuration > 0 ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100)) : 0;
  const speedLabel = `${SPEED_STEPS[speedIdx]}x`;
  const titleLabel = item.name || tx('chatAudio.voice_clip');

  return (
    <div
      className="ws-4173-chat-audio-card"
      data-testid="chat-inline-audio-card"
      role="region"
      aria-label={titleLabel}
    >
      {src && (
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          muted={muted}
          onPlay={() => {
            if (audioRef.current) claimActiveChatAudio(audioRef.current);
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCurrentTime(0);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime || 0);
          }}
          onError={() => {
            setPlaying(false);
            setFailed(true);
          }}
        />
      )}

      <button
        type="button"
        className={`ws-4173-chat-audio-play${playing ? ' is-playing' : ''}`}
        data-testid="chat-inline-audio-play-btn"
        aria-label={playing ? tx('chatAudio.pause') : tx('chatAudio.play')}
        title={playing ? tx('chatAudio.pause') : tx('chatAudio.play')}
        disabled={loading}
        onClick={() => void (failed ? handleRetry() : handleTogglePlay())}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : failed ? (
          <RotateCcw className="h-3.5 w-3.5" />
        ) : playing ? (
          <Pause className="h-4 w-4" />
        ) : (
          <Play className="h-4 w-4 ws-4173-chat-audio-play-icon" />
        )}
      </button>

      <div className="ws-4173-chat-audio-main">
        <div className="ws-4173-chat-audio-top">
          <span className="ws-4173-chat-audio-title" title={titleLabel}>
            {titleLabel}
          </span>
          {item.voice && (
            <span className="ws-4173-chat-audio-voice">{item.voice}</span>
          )}
          <span className="ws-4173-chat-audio-time tabular-nums" data-testid="chat-inline-audio-time">
            {loading
              ? tx('chatAudio.loading')
              : failed
                ? tx('chatAudio.error')
                : `${formatAudioTime(currentTime)} / ${formatAudioTime(safeDuration)}`}
          </span>
        </div>

        <div className="ws-4173-chat-audio-scrub-wrap">
          <div className="ws-4173-chat-audio-track" aria-hidden="true">
            <div
              className="ws-4173-chat-audio-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={safeDuration || 1}
            step={0.1}
            value={Math.min(currentTime, safeDuration || 1)}
            disabled={!src || safeDuration <= 0}
            onChange={handleSeek}
            className="ws-4173-chat-audio-range"
            aria-label={tx('chatAudio.seek')}
            data-testid="chat-inline-audio-seek"
          />
        </div>
      </div>

      <div className="ws-4173-chat-audio-controls">
        <button
          type="button"
          className="ws-4173-chat-audio-ctrl-btn ws-4173-chat-audio-speed"
          data-testid="chat-inline-audio-speed-btn"
          title={tx('chatAudio.speed')}
          aria-label={`${tx('chatAudio.speed')}: ${speedLabel}`}
          onClick={handleCycleSpeed}
        >
          {speedLabel}
        </button>

        <button
          type="button"
          className="ws-4173-chat-audio-ctrl-btn"
          data-testid="chat-inline-audio-mute-btn"
          title={muted ? tx('chatAudio.unmute') : tx('chatAudio.mute')}
          aria-label={muted ? tx('chatAudio.unmute') : tx('chatAudio.mute')}
          onClick={handleToggleMute}
        >
          {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          className="ws-4173-chat-audio-ctrl-btn"
          data-testid="chat-inline-audio-download-btn"
          title={tx('chatAudio.download')}
          aria-label={tx('chatAudio.download')}
          disabled={saving || (!src && !item.fileId && !item.url)}
          onClick={() => void handleDownload()}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
};

export const ChatInlineAudio: React.FC<ChatInlineAudioProps> = ({ items }) => {
  if (!items || items.length === 0) return null;
  return (
    <div className="ws-4173-chat-audio-list" data-testid="chat-inline-audio-list">
      {items.map((item) => (
        <SingleChatAudioCard key={item.id} item={item} />
      ))}
    </div>
  );
};
