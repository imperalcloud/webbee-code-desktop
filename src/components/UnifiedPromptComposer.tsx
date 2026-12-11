import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  Check,
  CornerDownLeft,
  Mic,
  Paperclip,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { VoiceEqualizer } from '../features/mobile/VoiceEqualizer';
import {
  VOICE_SPEED_OPTIONS,
  formatVoiceSpeed,
  type VoicePlaybackSpeed,
} from '../features/mobile/mobileVoice';

export type UnifiedComposerMode = 'chat' | 'agent';
export type UnifiedSendShortcut = 'enter' | 'mod_enter';
export type UnifiedTtsReplyMode = 'off' | 'when_spoken' | 'always';

export interface UnifiedComposerAttachment {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
}

export interface UnifiedComposerQueueItem {
  id: string;
  text: string;
}

export interface UnifiedComposerFeatures {
  voice?: boolean;
  liveVoice?: boolean;
  attachments?: boolean;
  queueWhileRunning?: boolean;
  settingsPopover?: boolean;
}

export interface UnifiedComposerVoiceState {
  recording: boolean;
  transcribing?: boolean;
  elapsedSec?: number;
  bands?: number[];
  autoSend?: boolean;
  onToggleRecord: () => void;
  /** Telegram-style send directly while recording (stops & sends recognized speech). */
  onFinishAndSend?: () => void;
  onCancelRecord?: () => void;
  onToggleAutoSend?: () => void;
  recordTitle?: string;
  stopTitle?: string;
  transcribingTitle?: string;
}

export interface UnifiedComposerPreferences {
  sendShortcut: UnifiedSendShortcut;
  onChangeSendShortcut: (mode: UnifiedSendShortcut) => void;
  ttsMode?: UnifiedTtsReplyMode;
  onChangeTtsMode?: (mode: UnifiedTtsReplyMode) => void;
  ttsSpeed?: VoicePlaybackSpeed;
  onChangeTtsSpeed?: (speed: VoicePlaybackSpeed) => void;
}

export interface UnifiedPromptComposerProps {
  /** Scenario mode: 'chat' for general conversations, 'agent' for Webbee Code / autonomous agents */
  mode?: UnifiedComposerMode;
  /** Feature flags for cross-surface reuse (Desktop, Panel, Mobile) */
  features?: UnifiedComposerFeatures;
  /** Controlled prompt text */
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder: string;
  disabled?: boolean;
  /** Whether an assistant/agent turn is currently running (shows Stop button + turns Send into Queue) */
  running?: boolean;
  onStop?: () => void;
  /** Optional external ref to the textarea */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  /** Custom keydown handler; call e.preventDefault() to override default submit */
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;

  /** Attachments strip & file pick/drop/paste support */
  attachments?: UnifiedComposerAttachment[];
  onRemoveAttachment?: (id: string) => void;
  onAttachFiles?: (files: FileList) => void;
  onAttachClick?: () => void;
  attachActive?: boolean;
  attachDisabled?: boolean;
  attachTitle?: string;
  removeAttachmentTitle?: string;

  /** Queued follow-up messages shown above the pill */
  queue?: UnifiedComposerQueueItem[];
  onRemoveQueued?: (id: string) => void;
  onClearQueue?: () => void;

  /** Voice recording & inline equalizer controls */
  voice?: UnifiedComposerVoiceState;

  /** Telegram-grade composer settings (Enter vs Cmd+Enter, TTS reply mode, TTS speed, voice mode) */
  preferences?: UnifiedComposerPreferences;
  /** Optional extra scenario items rendered at the bottom of the Composer Settings popover */
  settingsExtraSlot?: React.ReactNode;

  /** Optional slot rendered floating above the pill (e.g. slash suggestions or file dropzone) */
  aboveSlot?: React.ReactNode;
  /** Optional inline actions before Mic/Send */
  inlineActionsSlot?: React.ReactNode;
  /** Optional live voice action (rendered as canonical Live Voice button when empty on mobile or inline) */
  onOpenLiveVoice?: () => void;
  /** Optional slot rendered to the right outside the pill (overrides default liveVoice button) */
  rightOutsideSlot?: React.ReactNode;
  /** Scenario-specific bottom control strip (alias: bottomBarStart/bottomBarEnd or bottomBarLeft/bottomBarRight) */
  bottomBarStart?: React.ReactNode;
  bottomBarEnd?: React.ReactNode;
  bottomBarLeft?: React.ReactNode;
  bottomBarRight?: React.ReactNode;

  /** Hide send button when rightOutsideSlot / liveVoice replaces it while empty */
  hideSendWhenEmpty?: boolean;

  /** Localization & labels */
  isRu?: boolean;
  sendLabel?: string;
  queueLabel?: string;
  stopLabel?: string;
  /** Test ID prefix ('composer' for Chats, 'agent-composer' for Agents) */
  testIdPrefix?: string;
  fieldTestId?: string;
  queueTestId?: string;
}

function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimerMmSs(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${mm}:${ss < 10 ? '0' : ''}${ss}`;
}

/**
 * UnifiedPromptComposer — Purely presentational, Telegram-grade canonical prompt field
 * shared across Chats, Webbee Code Agents, Imperal Panel, and Mobile (`@imperal/ui-kit`-ready).
 *
 * Zero direct platform/Tauri calls, zero native `<select>`, 100% semantic `--imp-*` tokens,
 * mobile >= 44px touch targets, IME-safe keyboard handling, and seamless voice takeover mode.
 */
export const UnifiedPromptComposer: React.FC<UnifiedPromptComposerProps> = ({
  mode = 'chat',
  features,
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled = false,
  running = false,
  onStop,
  textareaRef: externalRef,
  onKeyDown,
  attachments = [],
  onRemoveAttachment,
  onAttachFiles,
  onAttachClick,
  attachActive = false,
  attachDisabled = false,
  attachTitle,
  removeAttachmentTitle,
  queue = [],
  onRemoveQueued,
  onClearQueue,
  voice,
  preferences,
  settingsExtraSlot,
  aboveSlot,
  inlineActionsSlot,
  onOpenLiveVoice,
  rightOutsideSlot,
  bottomBarStart,
  bottomBarEnd,
  bottomBarLeft,
  bottomBarRight,
  hideSendWhenEmpty = false,
  isRu = false,
  sendLabel,
  queueLabel,
  stopLabel,
  testIdPrefix = 'composer',
  fieldTestId = 'unified-composer-field',
  queueTestId = 'composer-message-queue',
}) => {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const allowVoice = features?.voice !== false && Boolean(voice);
  const allowAttachments = features?.attachments !== false && Boolean(onAttachFiles || onAttachClick);
  const allowQueue = features?.queueWhileRunning !== false;
  const allowSettings =
    features?.settingsPopover !== false && Boolean(preferences || settingsExtraSlot);
  const allowLiveVoice = features?.liveVoice !== false && Boolean(onOpenLiveVoice);

  const resolvedBottomStart = bottomBarStart ?? bottomBarLeft;
  const resolvedBottomEnd = bottomBarEnd ?? bottomBarRight;
  const hasBottomBar = Boolean(resolvedBottomStart || resolvedBottomEnd);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [textareaRef]);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [settingsOpen]);

  const isRecording = Boolean(allowVoice && voice?.recording);
  const isTranscribing = Boolean(allowVoice && voice?.transcribing);
  const hasContent = value.trim().length > 0 || attachments.length > 0;
  const sendShortcut: UnifiedSendShortcut = preferences?.sendShortcut ?? 'enter';

  // Telegram ergonomics: when empty & voice enabled, show prominent Mic (or Live Voice);
  // when typing or running, show Send/Queue arrow immediately.
  const showSendButton =
    isRecording || !hideSendWhenEmpty || hasContent || (running && allowQueue);

  const isMac =
    typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
  const modKeyLabel = isMac ? '⌘↵' : 'Ctrl+↵';

  const resolvedSendTitle = isRecording
    ? isRu
      ? 'Завершить и отправить голос'
      : 'Finish & send voice'
    : running && allowQueue
      ? queueLabel || (isRu ? 'Добавить в очередь' : 'Queue follow-up')
      : sendLabel ||
        (sendShortcut === 'mod_enter'
          ? isRu
            ? `Отправить (${modKeyLabel})`
            : `Send (${modKeyLabel})`
          : isRu
            ? 'Отправить (Enter)'
            : 'Send (Enter)');

  const resolvedStopTitle = stopLabel || (isRu ? 'Остановить' : 'Stop');

  const triggerAttach = () => {
    if (onAttachClick) {
      onAttachClick();
    } else if (onAttachFiles) {
      fileInputRef.current?.click();
    }
  };

  const handlePrimarySubmit = () => {
    if (isRecording && voice) {
      if (voice.onFinishAndSend) {
        voice.onFinishAndSend();
      } else {
        voice.onToggleRecord();
      }
      return;
    }
    onSubmit();
  };

  const renderedRightOutside =
    rightOutsideSlot ??
    (allowLiveVoice && onOpenLiveVoice ? (
      <button
        type="button"
        data-testid={`${testIdPrefix}-live-voice`}
        onClick={onOpenLiveVoice}
        aria-label={isRu ? 'Живой разговор' : 'Live Voice'}
        title={isRu ? 'Живой разговор' : 'Live Voice'}
        className="shrink-0 min-h-[44px] min-w-[44px] h-[44px] w-[44px] rounded-full flex items-center justify-center bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-sm active:scale-95 transition-transform"
      >
        <AudioLines className="h-5 w-5" />
      </button>
    ) : null);

  return (
    <div
      data-composer-mode={mode}
      className="relative shrink-0 bg-app px-3 pt-2 pb-3 sm:px-4 sm:pt-2.5 sm:pb-4 md:px-6
        before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6
        before:bg-gradient-to-t before:from-[var(--imp-color-surface-0)] before:to-transparent"
    >
      <div className="mx-auto max-w-3xl relative">
        {aboveSlot}

        {/* Attachment Chips Strip */}
        {attachments.length > 0 && (
          <div
            data-testid={`${testIdPrefix}-attachments`}
            className="mb-2 flex flex-wrap items-center gap-1.5"
            aria-label={attachTitle || (isRu ? 'Вложения' : 'Attachments')}
          >
            {attachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex items-center gap-1.5 rounded-xl border border-hair bg-panel px-2.5 py-1 text-xs text-body"
              >
                <Paperclip className="h-3 w-3 text-[var(--imp-color-primary)] shrink-0" />
                <span className="truncate max-w-[180px] font-medium">{att.name}</span>
                {typeof att.size === 'number' && att.size > 0 && (
                  <span className="text-[10px] text-muted tabular-nums">
                    ({formatFileSizeShort(att.size)})
                  </span>
                )}
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    className="p-0.5 text-muted hover:text-[var(--imp-color-danger)] rounded transition-colors"
                    title={removeAttachmentTitle || (isRu ? 'Убрать вложение' : 'Remove attachment')}
                    aria-label={`${removeAttachmentTitle || (isRu ? 'Убрать' : 'Remove')} ${att.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        {/* Queued Follow-Up Messages Strip */}
        {allowQueue && queue.length > 0 && (
          <div
            data-testid={queueTestId}
            className="mb-2 rounded-2xl border border-hair bg-panel/95 px-3 py-2 flex flex-col gap-1.5 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-body inline-flex items-center gap-1.5">
                <span className="status-dot status-dot-wait" />
                <span>
                  {isRu
                    ? `Очередь сообщений (${queue.length})`
                    : `Queued follow-ups (${queue.length})`}
                </span>
              </span>
              {queue.length > 1 && onClearQueue && (
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="text-[10px] text-muted hover:text-[var(--imp-color-danger)] transition-colors"
                >
                  {isRu ? 'Очистить всё' : 'Clear all'}
                </button>
              )}
            </div>
            <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
              {queue.map((q, idx) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-app border border-hair px-2.5 py-1 text-xs"
                >
                  <span className="min-w-0 truncate text-body">
                    <span className="font-mono text-[10px] text-[var(--imp-color-primary)] mr-1.5">
                      #{idx + 1}
                    </span>
                    {q.text}
                  </span>
                  {onRemoveQueued && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueued(q.id)}
                      className="p-0.5 rounded text-muted hover:text-[var(--imp-color-danger)] shrink-0"
                      aria-label={isRu ? 'Убрать из очереди' : 'Remove from queue'}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Canonical Telegram-Grade Unified Pill Composer */}
        <div className="flex items-end gap-2 min-w-0 max-w-full">
          <div
            data-testid={fieldTestId}
            onDragOver={
              onAttachFiles
                ? (e) => {
                    if (!e.dataTransfer?.types?.includes('Files')) return;
                    e.preventDefault();
                    setDragOver(true);
                  }
                : undefined
            }
            onDragLeave={onAttachFiles ? () => setDragOver(false) : undefined}
            onDrop={
              onAttachFiles
                ? (e) => {
                    if (!e.dataTransfer?.files?.length) return;
                    e.preventDefault();
                    setDragOver(false);
                    onAttachFiles(e.dataTransfer.files);
                  }
                : undefined
            }
            className={`composer-field relative flex-1 flex flex-col gap-1.5 rounded-[1.35rem] border px-2.5 sm:px-3.5 py-2 min-w-0 max-w-full ${
              dragOver ? 'is-drop-target' : ''
            } ${isRecording ? 'is-recording' : ''}`}
          >
            {onAttachFiles && (
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onAttachFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            )}

            {/* Main Row: EITHER Telegram-style Live Recording Takeover Bar OR Text Input Row */}
            {isRecording && voice ? (
              <div
                data-testid={`${testIdPrefix}-voice-equalizer`}
                className="flex items-center justify-between gap-2 min-h-[44px] sm:min-h-[36px] min-w-0 px-0.5"
              >
                {/* Cancel Recording (left, Telegram style) */}
                {voice.onCancelRecord && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-cancel`}
                    onClick={voice.onCancelRecord}
                    className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl inline-flex items-center justify-center text-muted hover:text-[var(--imp-color-danger)] hover:bg-card transition-colors"
                    title={isRu ? 'Отменить запись (Esc)' : 'Cancel recording (Esc)'}
                    aria-label={isRu ? 'Отменить запись' : 'Cancel recording'}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}

                {/* Pulsing Rec Dot + Live mm:ss Timer + Spectrum Equalizer */}
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--imp-color-danger)] animate-pulse shrink-0" />
                  <span
                    data-testid={`${testIdPrefix}-voice-timer`}
                    className="text-xs font-mono font-semibold tabular-nums text-[var(--imp-color-danger)] shrink-0"
                  >
                    {formatTimerMmSs(voice.elapsedSec ?? 0)}
                  </span>
                  <div className="min-w-0 flex-1 flex items-center overflow-hidden">
                    <VoiceEqualizer
                      bands={voice.bands || []}
                      mode="recording"
                      variant="inline"
                      className="shrink-0"
                    />
                  </div>
                </div>

                {/* Toggle Auto-send vs Insert into Draft */}
                {voice.onToggleAutoSend && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-autosend-toggle`}
                    onClick={voice.onToggleAutoSend}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      voice.autoSend
                        ? 'border-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/14 text-[var(--imp-color-primary)]'
                        : 'border-hair bg-app text-muted hover:text-body'
                    }`}
                    title={
                      voice.autoSend
                        ? isRu
                          ? 'Отправлять сразу после распознавания'
                          : 'Send immediately after transcription'
                        : isRu
                          ? 'Вставлять текст в поле ввода'
                          : 'Insert recognized text into input'
                    }
                  >
                    {voice.autoSend
                      ? isRu
                        ? 'Сразу'
                        : 'Auto-send'
                      : isRu
                        ? 'В текст'
                        : 'To draft'}
                  </button>
                )}

                {/* Stop-to-draft button (when user wants to transcribe into text without sending) */}
                {voice.onFinishAndSend && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-stop-draft`}
                    onClick={voice.onToggleRecord}
                    className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl inline-flex items-center justify-center border border-hair bg-app text-body hover:bg-card transition-colors"
                    title={isRu ? 'Остановить в текст' : 'Stop to draft'}
                    aria-label={isRu ? 'Остановить в текст' : 'Stop to draft'}
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                )}

                {/* Direct Send Voice Button */}
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-send`}
                  onClick={handlePrimarySubmit}
                  aria-label={resolvedSendTitle}
                  title={resolvedSendTitle}
                  className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center bg-[var(--imp-color-primary)] hover:opacity-90 text-[var(--imp-color-text-on-primary)] transition-all active:scale-95"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-end gap-1 sm:gap-1.5 min-w-0 w-full">
                {/* Leading Paperclip Attach (Telegram left-side ergonomics) */}
                {allowAttachments && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-attach`}
                    onClick={triggerAttach}
                    disabled={attachDisabled}
                    className={`shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center transition-colors ${
                      attachments.length > 0 || attachActive
                        ? 'text-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12'
                        : 'text-muted hover:text-body hover:bg-card'
                    } disabled:opacity-50`}
                    title={attachTitle || (isRu ? 'Прикрепить файл' : 'Attach file')}
                    aria-label={attachTitle || (isRu ? 'Прикрепить файл' : 'Attach file')}
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                )}

                {/* Auto-expanding Textarea with IME-safe Enter / Cmd+Enter handling */}
                <textarea
                  ref={textareaRef}
                  data-testid={`${testIdPrefix}-textarea`}
                  rows={1}
                  value={value}
                  disabled={disabled || isTranscribing}
                  onChange={(e) => {
                    onChange(e.target.value);
                    resizeTextarea();
                  }}
                  onKeyDown={(e) => {
                    const isComposing =
                      Boolean((e.nativeEvent as { isComposing?: boolean })?.isComposing) ||
                      e.keyCode === 229;
                    if (isComposing) return;
                    if (onKeyDown) {
                      onKeyDown(e);
                      if (e.defaultPrevented) return;
                    }
                    if (e.key === 'Enter') {
                      const modPressed = e.metaKey || e.ctrlKey;
                      if (sendShortcut === 'mod_enter') {
                        if (modPressed) {
                          e.preventDefault();
                          onSubmit();
                        }
                      } else if (!e.shiftKey) {
                        e.preventDefault();
                        onSubmit();
                      }
                    }
                  }}
                  onPaste={
                    onAttachFiles
                      ? (e) => {
                          const files = e.clipboardData?.files;
                          if (files && files.length > 0) {
                            e.preventDefault();
                            onAttachFiles(files);
                          }
                        }
                      : undefined
                  }
                  placeholder={
                    isTranscribing
                      ? voice?.transcribingTitle ||
                        (isRu ? 'Распознаём речь…' : 'Transcribing speech…')
                      : placeholder
                  }
                  className="flex-1 min-w-0 bg-transparent text-body text-sm leading-relaxed resize-none focus:outline-none min-h-[36px] sm:min-h-[34px] max-h-[160px] py-1.5 px-1 placeholder:text-subtle select-text"
                />

                {inlineActionsSlot}

                {/* Composer Settings Popover (Voice, TTS speed, Send Shortcut, Scenario Actions) */}
                {allowSettings && (
                  <div className="relative shrink-0" ref={settingsRef}>
                    <button
                      type="button"
                      data-testid={`${testIdPrefix}-settings-trigger`}
                      onClick={() => setSettingsOpen((v) => !v)}
                      aria-expanded={settingsOpen}
                      aria-label={isRu ? 'Настройки ввода и голоса' : 'Input & voice settings'}
                      title={isRu ? 'Настройки ввода и голоса' : 'Input & voice settings'}
                      className={`shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center transition-colors ${
                        settingsOpen
                          ? 'text-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12'
                          : 'text-muted hover:text-body hover:bg-card'
                      }`}
                    >
                      <SlidersHorizontal className="h-4 w-4" />
                    </button>

                    {settingsOpen && (
                      <div
                        data-testid={`${testIdPrefix}-settings-popover`}
                        className="absolute right-0 bottom-full mb-2 z-50 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-hair bg-panel shadow-2xl p-3 flex flex-col gap-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-body">
                            {isRu ? 'Настройки ввода' : 'Composer Settings'}
                          </span>
                          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-md bg-app border border-hair text-muted">
                            {mode === 'agent'
                              ? isRu
                                ? 'Агент'
                                : 'Agent'
                              : isRu
                                ? 'Чат'
                                : 'Chat'}
                          </span>
                        </div>

                        {/* Send Shortcut Toggle */}
                        {preferences && (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              <CornerDownLeft className="h-3 w-3 text-[var(--imp-color-primary)]" />
                              <span>{isRu ? 'Отправка сообщения' : 'Send shortcut'}</span>
                            </span>
                            <div className="grid grid-cols-2 gap-1 rounded-xl bg-app border border-hair p-1">
                              {(
                                [
                                  ['enter', 'Enter', isRu ? 'Shift+↵ перенос' : 'Shift+↵ newline'],
                                  ['mod_enter', modKeyLabel, isRu ? '↵ перенос' : '↵ newline'],
                                ] as const
                              ).map(([val, title, sub]) => {
                                const active = preferences.sendShortcut === val;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    data-testid={`${testIdPrefix}-shortcut-${val}`}
                                    onClick={() => preferences.onChangeSendShortcut(val)}
                                    className={`px-2 py-1.5 rounded-lg text-left transition-colors ${
                                      active
                                        ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                                        : 'text-muted hover:text-body hover:bg-card'
                                    }`}
                                  >
                                    <div className="font-semibold text-[11px] leading-tight">
                                      {title}
                                    </div>
                                    <div
                                      className={`text-[10px] leading-tight mt-0.5 ${
                                        active ? 'opacity-85' : 'text-subtle'
                                      }`}
                                    >
                                      {sub}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Voice Dictation Behavior */}
                        {allowVoice && voice?.onToggleAutoSend && (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              <Mic className="h-3 w-3 text-[var(--imp-color-primary)]" />
                              <span>{isRu ? 'Голосовой ввод' : 'Voice dictation'}</span>
                            </span>
                            <div className="grid grid-cols-2 gap-1 rounded-xl bg-app border border-hair p-1">
                              {(
                                [
                                  [false, isRu ? 'В поле ввода' : 'Insert to draft'],
                                  [true, isRu ? 'Отправлять сразу' : 'Send immediately'],
                                ] as const
                              ).map(([auto, label]) => {
                                const active = Boolean(voice.autoSend) === auto;
                                return (
                                  <button
                                    key={String(auto)}
                                    type="button"
                                    onClick={() => {
                                      if (Boolean(voice.autoSend) !== auto) {
                                        voice.onToggleAutoSend?.();
                                      }
                                    }}
                                    className={`px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors text-center ${
                                      active
                                        ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                                        : 'text-muted hover:text-body hover:bg-card'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Voice Reply Mode (TTS) */}
                        {preferences?.ttsMode && preferences.onChangeTtsMode && (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              {preferences.ttsMode === 'off' ? (
                                <VolumeX className="h-3 w-3 text-muted" />
                              ) : (
                                <Volume2 className="h-3 w-3 text-[var(--imp-color-primary)]" />
                              )}
                              <span>{isRu ? 'Озвучка ответов' : 'Voice replies (TTS)'}</span>
                            </span>
                            <div className="grid grid-cols-3 gap-1 rounded-xl bg-app border border-hair p-1">
                              {(
                                [
                                  ['off', isRu ? 'Выкл' : 'Off'],
                                  ['when_spoken', isRu ? 'На голос' : 'On voice'],
                                  ['always', isRu ? 'Всегда' : 'Always'],
                                ] as const
                              ).map(([val, label]) => {
                                const active = preferences.ttsMode === val;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    data-testid={`${testIdPrefix}-tts-mode-${val}`}
                                    onClick={() => preferences.onChangeTtsMode?.(val)}
                                    className={`px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                                      active
                                        ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                                        : 'text-muted hover:text-body hover:bg-card'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* TTS Speed Grid [1, 1.2, 1.5, 2, 2.5] with preservesPitch */}
                        {preferences?.ttsSpeed && preferences.onChangeTtsSpeed && (
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-subtle">
                              <span>{isRu ? 'Скорость голоса' : 'Voice speed'}</span>
                              <span className="font-mono text-[var(--imp-color-primary)]">
                                {formatVoiceSpeed(preferences.ttsSpeed)}
                              </span>
                            </div>
                            <div className="grid grid-cols-5 gap-1 rounded-xl bg-app border border-hair p-1">
                              {VOICE_SPEED_OPTIONS.map((spd) => {
                                const active = preferences.ttsSpeed === spd;
                                return (
                                  <button
                                    key={spd}
                                    type="button"
                                    data-testid={`${testIdPrefix}-tts-speed-${spd}`}
                                    onClick={() => preferences.onChangeTtsSpeed?.(spd)}
                                    className={`py-1 rounded-lg text-[11px] font-mono font-medium transition-colors ${
                                      active
                                        ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                                        : 'text-muted hover:text-body hover:bg-card'
                                    }`}
                                  >
                                    {formatVoiceSpeed(spd)}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Scenario-specific extra actions (e.g. Telegram link, workspace folder) */}
                        {settingsExtraSlot && (
                          <div
                            className="pt-2 border-t border-hair flex flex-col gap-1"
                            onClick={() => setSettingsOpen(false)}
                          >
                            {settingsExtraSlot}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Voice Input Mic */}
                {allowVoice && voice && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-btn`}
                    onClick={voice.onToggleRecord}
                    disabled={isTranscribing}
                    className={`shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center transition-colors ${
                      isTranscribing
                        ? 'text-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 animate-pulse'
                        : 'text-muted hover:text-body hover:bg-card'
                    } disabled:opacity-50`}
                    title={
                      isTranscribing
                        ? voice.transcribingTitle || (isRu ? 'Распознаём…' : 'Transcribing…')
                        : voice.recordTitle || (isRu ? 'Голосовой ввод' : 'Voice dictation')
                    }
                    aria-label={voice.recordTitle || (isRu ? 'Голосовой ввод' : 'Voice dictation')}
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                )}

                {/* Stop Button while running */}
                {running && onStop && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-stop`}
                    onClick={onStop}
                    aria-label={resolvedStopTitle}
                    title={resolvedStopTitle}
                    className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center bg-[var(--imp-color-danger)] hover:opacity-90 active:scale-95 text-[var(--imp-color-text-on-primary)] transition-all"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                )}

                {/* Canonical Send / Queue Arrow */}
                {showSendButton && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-send`}
                    onClick={handlePrimarySubmit}
                    disabled={!hasContent || disabled || isTranscribing}
                    aria-label={resolvedSendTitle}
                    title={resolvedSendTitle}
                    className="shrink-0 min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] rounded-xl flex items-center justify-center bg-[var(--imp-color-primary)] hover:opacity-90 text-[var(--imp-color-text-on-primary)] transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {running && allowQueue && hasContent ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <ArrowUp className="h-4 w-4" />
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Scenario-Specific Bottom Control Strip (e.g. Webbee Code Mode, Tier, Tandem/Share) */}
            {hasBottomBar && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-hair/70">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {resolvedBottomStart}
                </div>
                {resolvedBottomEnd && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {resolvedBottomEnd}
                  </div>
                )}
              </div>
            )}
          </div>

          {renderedRightOutside}
        </div>
      </div>
    </div>
  );
};
