import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useExclusivePopover } from '../lib/popover';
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
  FileAttachmentStrip,
  type FileAttachmentStatus,
} from './FileAttachmentStrip';
import {
  VOICE_SPEED_OPTIONS,
  formatVoiceSpeed,
  type VoicePlaybackSpeed,
} from '../features/mobile/mobileVoice';
import { tx } from '../lib/i18n';

export type UnifiedComposerMode = 'chat' | 'agent';
export type UnifiedSendShortcut = 'enter' | 'mod_enter';
export type UnifiedTtsReplyMode = 'off' | 'when_spoken' | 'always';

export interface UnifiedComposerAttachment {
  id: string;
  name: string;
  size?: number;
  mimeType?: string;
  status?: FileAttachmentStatus;
  progress?: number;
  previewUrl?: string;
  error?: string;
  fileId?: string;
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
  onRetryAttachment?: (id: string) => void;
  onAttachFiles?: (files: FileList) => void;
  onAttachClick?: () => void;
  attachActive?: boolean;
  attachDisabled?: boolean;
  attachTitle?: string;
  removeAttachmentTitle?: string;
  retryAttachmentTitle?: string;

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
  sendLabel?: string;
  queueLabel?: string;
  stopLabel?: string;
  /** Test ID prefix ('composer' for Chats, 'agent-composer' for Agents) */
  testIdPrefix?: string;
  fieldTestId?: string;
  queueTestId?: string;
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
  onRetryAttachment,
  onAttachFiles,
  onAttachClick,
  attachActive = false,
  attachDisabled = false,
  attachTitle,
  removeAttachmentTitle,
  retryAttachmentTitle,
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
    // Fractional line heights round scrollHeight down by a pixel, which made an empty field scroll; round up and
    // allow scrolling only once the text is taller than the 160 px cap (spec 2026-12-12 section 2).
    el.style.height = 'auto';
    const full = Math.ceil(el.scrollHeight);
    el.style.height = `${Math.min(full, 160)}px`;
    el.style.overflowY = full > 160 ? 'auto' : 'hidden';
  }, [textareaRef]);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  useExclusivePopover('composer-settings', settingsOpen, () => setSettingsOpen(false), settingsRef);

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
    ? tx('unifiedPromptComposer.finish_send_voice')
    : running && allowQueue
      ? queueLabel || (tx('unifiedPromptComposer.queue_follow_up'))
      : sendLabel ||
        (sendShortcut === 'mod_enter'
          ? tx('unifiedPromptComposer.send', { modKeyLabel })
          : tx('unifiedPromptComposer.send_enter'));

  const resolvedStopTitle = stopLabel || (tx('unifiedPromptComposer.stop'));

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
        aria-label={tx('unifiedPromptComposer.live_voice')}
        title={tx('unifiedPromptComposer.live_voice')}
        className="icon-btn button-primary"
      >
        <AudioLines className="h-5 w-5" />
      </button>
    ) : null);

  return (
    <div
      data-composer-mode={mode}
      className="relative shrink-0 min-w-0 max-w-full overflow-x-clip bg-app px-3 pt-2 pb-3 sm:px-4 sm:pt-2.5 sm:pb-4 md:px-6
 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6
 before:bg-gradient-to-t before:from-app before:to-transparent"
    >
      <div className="mx-auto w-full max-w-3xl min-w-0 relative">
        {aboveSlot}

        {/* Cross-Surface Typed File Attachment Cards Strip */}
        {attachments.length > 0 && (
          <FileAttachmentStrip
            items={attachments}
            onRemove={onRemoveAttachment}
            onRetry={onRetryAttachment}
            onAddMore={allowAttachments && !attachDisabled ? triggerAttach : undefined}
            addMoreDisabled={attachDisabled}
            removeTitle={removeAttachmentTitle}
            retryTitle={retryAttachmentTitle}
            testIdPrefix={testIdPrefix}
          />
        )}

        {/* Queued Follow-Up Messages Strip */}
        {allowQueue && queue.length > 0 && (
          <div
            data-testid={queueTestId}
            className="mb-2 surface px-3 py-2 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-body inline-flex items-center gap-1.5">
                <span className="status-dot status-dot-wait" />
                <span>
                  {tx('unifiedPromptComposer.queued_follow_ups', { queueCount: queue.length })}
                </span>
              </span>
              {queue.length > 1 && onClearQueue && (
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="text-2xs text-muted hover:text-danger transition-colors"
                >
                  {tx('unifiedPromptComposer.clear_all')}
                </button>
              )}
            </div>
            <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
              {queue.map((q, idx) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-2 surface border px-2.5 py-1 text-xs"
                >
                  <span className="min-w-0 truncate text-body">
                    <span className="font-mono text-2xs text-primary mr-1.5">
                      #{idx + 1}
                    </span>
                    {q.text}
                  </span>
                  {onRemoveQueued && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueued(q.id)}
                      data-size="xs" className="icon-btn button-ghost-danger"
                      aria-label={tx('unifiedPromptComposer.remove_from_queue')}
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
            className={`composer-field relative flex-1 flex flex-col gap-1.5 p-1.5 min-w-0 max-w-full ${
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
                className="flex items-center justify-between gap-2 min-w-0 px-0.5"
              >
                {/* Cancel Recording (left, Telegram style) */}
                {voice.onCancelRecord && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-cancel`}
                    onClick={voice.onCancelRecord}
                    className="icon-btn button-ghost-danger"
                    title={tx('unifiedPromptComposer.cancel_recording_esc')}
                    aria-label={tx('unifiedPromptComposer.cancel_recording')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}

                {/* Pulsing Rec Dot + Live mm:ss Timer + Spectrum Equalizer */}
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="status-dot status-dot-fail animate-pulse shrink-0" />
                  <span
                    data-testid={`${testIdPrefix}-voice-timer`}
                    className="text-xs font-mono font-semibold tabular-nums text-danger shrink-0"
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
                    data-size="xs" className={`button-base button-secondary pill-shape shrink-0 ${voice.autoSend ? 'state-selected text-primary' : ''}`}
                    title={
                      voice.autoSend
                        ? tx('unifiedPromptComposer.send_immediately_after_transcription')
                        : tx('unifiedPromptComposer.insert_recognized_text_into_input')
                    }
                  >
                    {voice.autoSend
                      ? tx('unifiedPromptComposer.auto_send')
                      : tx('unifiedPromptComposer.to_draft')}
                  </button>
                )}

                {/* Stop-to-draft button (when user wants to transcribe into text without sending) */}
                {voice.onFinishAndSend && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-stop-draft`}
                    onClick={voice.onToggleRecord}
                    className="icon-btn button-secondary"
                    title={tx('unifiedPromptComposer.stop_to_draft')}
                    aria-label={tx('unifiedPromptComposer.stop_to_draft')}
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
                  className="icon-btn button-primary"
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
                    className={`icon-btn button-ghost ${
 attachments.length > 0 || attachActive ? 'text-primary' : ''
 }`}
                    title={attachTitle || (tx('unifiedPromptComposer.attach_file'))}
                    aria-label={attachTitle || (tx('unifiedPromptComposer.attach_file'))}
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                )}

                {/* Auto-expanding Textarea with IME-safe Enter / Cmd+Enter handling */}
                <textarea
                  ref={textareaRef}
                  data-prompt-field="true"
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
                        (tx('unifiedPromptComposer.transcribing_speech'))
                      : placeholder
                  }
                  className="flex-1 min-w-0 bg-transparent text-body text-sm leading-5 resize-none overflow-y-hidden overflow-x-hidden whitespace-pre-wrap break-words [overflow-wrap:anywhere] focus:outline-none min-h-9 max-h-[160px] py-2 px-1 placeholder:text-subtle select-text"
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
                      aria-label={tx('unifiedPromptComposer.input_voice_settings')}
                      title={tx('unifiedPromptComposer.input_voice_settings')}
                      className={`icon-btn button-ghost ${
 settingsOpen ? 'text-primary' : ''
 }`}
                    >
                      <SlidersHorizontal className="h-4 w-4" />
                    </button>

                    {settingsOpen && (
                      <div
                        data-testid={`${testIdPrefix}-settings-popover`}
                        className="absolute right-0 bottom-full mb-2 z-50 w-72 max-w-[calc(100vw-1.5rem)] surface-overlay border p-3 flex flex-col gap-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-body">
                            {tx('unifiedPromptComposer.composer_settings')}
                          </span>
                          <span className="text-2xs font-mono uppercase px-1.5 py-0.5 surface border text-muted">
                            {mode === 'agent'
                              ? tx('unifiedPromptComposer.agent')
                              : tx('unifiedPromptComposer.chat')}
                          </span>
                        </div>

                        {/* Send Shortcut Toggle */}
                        {preferences && (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              <CornerDownLeft className="h-3 w-3 text-primary" />
                              <span>{tx('unifiedPromptComposer.send_shortcut')}</span>
                            </span>
                            <div className="grid grid-cols-2 gap-1 surface border p-1">
                              {(
                                [
                                  ['enter', 'Enter', tx('unifiedPromptComposer.shift_newline')],
                                  ['mod_enter', modKeyLabel, tx('unifiedPromptComposer.newline')],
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
 ? 'bg-primary text-on-primary'
 : 'text-muted hover:text-body hover:bg-card'
 }`}
                                  >
                                    <div className="font-semibold text-xs leading-tight">
                                      {title}
                                    </div>
                                    <div
                                      className={`text-2xs leading-tight mt-0.5 ${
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
                            <span className="text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              <Mic className="h-3 w-3 text-primary" />
                              <span>{tx('unifiedPromptComposer.voice_dictation')}</span>
                            </span>
                            <div className="grid grid-cols-2 gap-1 surface border p-1">
                              {(
                                [
                                  [false, tx('unifiedPromptComposer.insert_to_draft')],
                                  [true, tx('unifiedPromptComposer.send_immediately')],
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
                                    className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors text-center ${
 active
 ? 'bg-primary text-on-primary'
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
                            <span className="text-2xs font-semibold uppercase tracking-wider text-subtle flex items-center gap-1">
                              {preferences.ttsMode === 'off' ? (
                                <VolumeX className="h-3 w-3 text-muted" />
                              ) : (
                                <Volume2 className="h-3 w-3 text-primary" />
                              )}
                              <span>{tx('unifiedPromptComposer.voice_replies_tts')}</span>
                            </span>
                            <div className="grid grid-cols-3 gap-1 surface border p-1">
                              {(
                                [
                                  ['off', tx('unifiedPromptComposer.off')],
                                  ['when_spoken', tx('unifiedPromptComposer.on_voice')],
                                  ['always', tx('unifiedPromptComposer.always')],
                                ] as const
                              ).map(([val, label]) => {
                                const active = preferences.ttsMode === val;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    data-testid={`${testIdPrefix}-tts-mode-${val}`}
                                    onClick={() => preferences.onChangeTtsMode?.(val)}
                                    className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors ${
 active
 ? 'bg-primary text-on-primary'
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
                            <div className="flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-subtle">
                              <span>{tx('unifiedPromptComposer.voice_speed')}</span>
                              <span className="font-mono text-primary">
                                {formatVoiceSpeed(preferences.ttsSpeed)}
                              </span>
                            </div>
                            <div className="grid grid-cols-5 gap-1 surface border p-1">
                              {VOICE_SPEED_OPTIONS.map((spd) => {
                                const active = preferences.ttsSpeed === spd;
                                return (
                                  <button
                                    key={spd}
                                    type="button"
                                    data-testid={`${testIdPrefix}-tts-speed-${spd}`}
                                    onClick={() => preferences.onChangeTtsSpeed?.(spd)}
                                    className={`py-1 rounded-lg text-xs font-mono font-medium transition-colors ${
 active
 ? 'bg-primary text-on-primary'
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
                            className="pt-2 border-t divide-hairline flex flex-col gap-1"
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
                    className={`icon-btn button-ghost ${
 isTranscribing ? 'text-primary animate-pulse' : ''
 }`}
                    title={
                      isTranscribing
                        ? voice.transcribingTitle || (tx('unifiedPromptComposer.transcribing'))
                        : voice.recordTitle || (tx('unifiedPromptComposer.voice_dictation'))
                    }
                    aria-label={voice.recordTitle || (tx('unifiedPromptComposer.voice_dictation'))}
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
                    className="icon-btn button-danger"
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
                    className="icon-btn button-primary"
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
              <div className="flex flex-wrap items-center justify-between gap-1.5 px-1 pt-1.5 border-t divide-hairline">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {resolvedBottomStart}
                </div>
                {resolvedBottomEnd && (
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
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
