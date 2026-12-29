import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Headphones,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  WorkspaceComposerIsland,
  type WorkspaceComposerSettingsPreferences,
  type WorkspaceComposerVoiceState,
  type WorkspaceModeOption,
  type WorkspaceModelOption,
} from '@imperal/ui-kit/workspace';
import { IconButton } from '@imperal/ui-kit/controls';
import { VOICE_SPEED_OPTIONS, type UnifiedTtsReplyMode } from '@imperal/ui-kit/work';
import {
  ComposerPairAgentButton,
  ComposerTandemBar,
  useChatTandem,
  type ChatTandemConfig,
  type PairableAgentOption,
} from './ComposerPairAgentControl';
import { tx } from '../lib/i18n';
import { isPreviewRuntime } from '../lib/ui-helpers';
import type {
  WorkspaceComposerMode,
  WorkspaceComposerModel,
} from '../lib/workspaceSidebarState';

export interface DesktopComposerAttachment {
  id: string;
  fileId?: string;
  name: string;
  size?: number;
  mimeType?: string;
  status?: 'queued' | 'uploading' | 'ready' | 'error';
  progress?: number;
  previewUrl?: string;
  error?: string;
}

export interface DesktopComposerQueuedItem {
  id: string;
  text: string;
  createdAt?: string | number;
}

export interface DesktopComposerVoiceControls {
  recording: boolean;
  transcribing: boolean;
  elapsedSec: number;
  bands?: number[];
  autoSend: boolean;
  onToggleRecord: () => void;
  onFinishAndSend: () => void;
  onCancelRecord: () => void;
  onToggleAutoSend: () => void;
  recordTitle?: string;
  stopTitle?: string;
  transcribingTitle?: string;
}

export interface DesktopComposerPreferences {
  sendShortcut: 'enter' | 'mod_enter';
  onChangeSendShortcut: (next: 'enter' | 'mod_enter') => void;
  ttsMode?: UnifiedTtsReplyMode;
  onChangeTtsMode?: (next: UnifiedTtsReplyMode) => void;
  ttsSpeed?: number;
  onChangeTtsSpeed?: (next: 1 | 1.2 | 1.5 | 2 | 2.5) => void;
}

export interface DesktopComposerIslandProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  running?: boolean;
  disabled?: boolean;
  placeholder?: string;
  textareaRef?: React.Ref<HTMLTextAreaElement>;
  autoFocus?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>;
  /** Mode selector (Default, Plan, Autopilot, No Asking). Omit onModeChange to hide. */
  composerMode?: WorkspaceComposerMode;
  onComposerModeChange?: (mode: WorkspaceComposerMode) => void;
  /** Model selector (Auto, Smart, Super, Ultra). Omit onComposerModelChange to hide. */
  composerModel?: WorkspaceComposerModel;
  onComposerModelChange?: (model: WorkspaceComposerModel) => void;
  /** Attachments & file picker */
  attachments?: DesktopComposerAttachment[];
  attachmentsUploading?: boolean;
  onAttachFiles?: (files: FileList | File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (id: string) => void;
  attachDisabled?: boolean;
  attachTitle?: string;
  removeAttachmentTitle?: string;
  /** Queued messages while streaming */
  queue?: DesktopComposerQueuedItem[];
  onRemoveQueued?: (id: string) => void;
  onClearQueue?: () => void;
  /** Voice dictation & live voice */
  voice?: DesktopComposerVoiceControls;
  onOpenLiveVoice?: () => void;
  /** Composer settings popover */
  preferences?: DesktopComposerPreferences;
  settingsExtraSlot?: React.ReactNode;
  settingsModeBadge?: string;
  /** Extra slots */
  aboveSlot?: React.ReactNode;
  leftExtras?: React.ReactNode;
  rightExtras?: React.ReactNode;
  /** Pair another agent (unified chat/agent tandem from port 4173) */
  pairChatKey?: string;
  pairChatName?: string;
  pairableAgents?: readonly PairableAgentOption[];
  /** Synced tandem/room state managed via composerSync (localDb + cloud rooms). */
  tandem?: ChatTandemConfig | null;
  onSaveTandem?: (config: ChatTandemConfig) => void;
  onClearTandem?: () => void;
  /** False for incoming shared views where gateway restricts room mutations to owner sign-in. */
  canEditTandem?: boolean;
  /** Labels & test ids */
  sendLabel?: string;
  stopLabel?: string;
  testId?: string;
}

const PREVIEW_VOICE_BANDS: readonly number[] = [
  0.18, 0.34, 0.56, 0.78, 0.62, 0.88, 0.94, 0.72, 0.48, 0.82, 0.91, 0.66, 0.42, 0.28,
];

function getPreviewComposerMode(): '' | 'settings' | 'voice' {
  if (typeof window === 'undefined' || !isPreviewRuntime()) return '';
  const raw = (new URLSearchParams(window.location.search).get('composer') || '').trim().toLowerCase();
  if (raw === 'settings' || raw === 'voice') return raw;
  return '';
}

export const DesktopComposerIsland: React.FC<DesktopComposerIslandProps> = ({
  value,
  onChange,
  onSubmit,
  onStop,
  running = false,
  disabled = false,
  placeholder,
  textareaRef,
  autoFocus = true,
  onKeyDown,
  composerMode,
  onComposerModeChange,
  composerModel,
  onComposerModelChange,
  attachments = [],
  attachmentsUploading = false,
  onAttachFiles,
  onRemoveAttachment,
  onRetryAttachment,
  attachDisabled = false,
  attachTitle,
  removeAttachmentTitle,
  queue = [],
  onRemoveQueued,
  onClearQueue,
  voice,
  onOpenLiveVoice,
  preferences,
  settingsExtraSlot,
  settingsModeBadge,
  aboveSlot,
  leftExtras,
  rightExtras,
  pairChatKey,
  pairChatName,
  pairableAgents,
  tandem,
  onSaveTandem,
  onClearTandem,
  canEditTandem = true,
  sendLabel,
  stopLabel,
  testId = 'ws-composer-island',
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewComposerMode = useMemo(() => getPreviewComposerMode(), []);
  const [pairOpen, setPairOpen] = useState(false);
  const localTandemState = useChatTandem(pairChatKey || 'default');
  const isControlledTandem = tandem !== undefined || Boolean(onSaveTandem);
  const activeTandem = isControlledTandem ? (tandem ?? null) : localTandemState.activeTandem;
  const handleSaveTandem = useCallback(
    (cfg: ChatTandemConfig) => {
      if (onSaveTandem) {
        onSaveTandem(cfg);
      } else {
        localTandemState.setTandem(cfg);
      }
    },
    [onSaveTandem, localTandemState]
  );
  const handleClearTandem = useCallback(() => {
    if (onClearTandem) {
      onClearTandem();
    } else if (!isControlledTandem) {
      localTandemState.setTandem(null);
    }
  }, [onClearTandem, isControlledTandem, localTandemState]);
  const showPairControl = Boolean(pairChatKey);

  const modes = useMemo<WorkspaceModeOption[] | undefined>(() => {
    if (!onComposerModeChange) return undefined;
    return [
      {
        id: 'default',
        label: tx('workspace.composer.mode_default'),
        description: tx('workspace.composer.mode_default_desc'),
      },
      {
        id: 'plan',
        label: tx('workspace.composer.mode_plan'),
        description: tx('workspace.composer.mode_plan_desc'),
      },
      {
        id: 'autopilot',
        label: tx('workspace.composer.mode_autopilot'),
        description: tx('workspace.composer.mode_autopilot_desc'),
      },
      {
        id: 'no_asking',
        label: tx('workspace.composer.mode_no_asking'),
        description: tx('workspace.composer.mode_no_asking_desc'),
        danger: true,
      },
    ];
  }, [onComposerModeChange]);

  const models = useMemo<WorkspaceModelOption[] | undefined>(() => {
    if (!onComposerModelChange) return undefined;
    return [
      {
        id: 'auto',
        label: tx('workspace.composer.model_auto'),
        description: tx('workspace.composer.model_auto_desc'),
      },
      {
        id: 'smart',
        label: tx('workspace.composer.model_smart'),
        description: tx('workspace.composer.model_smart_desc'),
      },
      {
        id: 'super',
        label: tx('workspace.composer.model_super'),
        description: tx('workspace.composer.model_super_desc'),
      },
      {
        id: 'ultra',
        label: tx('workspace.composer.model_ultra'),
        description: tx('workspace.composer.model_ultra_desc'),
      },
    ];
  }, [onComposerModelChange]);

  const handleAttachClick = useCallback(() => {
    if (attachDisabled || !onAttachFiles) return;
    fileInputRef.current?.click();
  }, [attachDisabled, onAttachFiles]);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files && files.length > 0 && onAttachFiles) {
        onAttachFiles(files);
      }
      e.target.value = '';
    },
    [onAttachFiles]
  );

  const handlePaste = useCallback<React.ClipboardEventHandler<HTMLTextAreaElement>>(
    (e) => {
      if (!onAttachFiles) return;
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length > 0) {
        e.preventDefault();
        onAttachFiles(files);
      }
    },
    [onAttachFiles]
  );

  const hasReadyAttachment = attachments.some((a) => !a.status || a.status === 'ready');
  const hasUploadingAttachment =
    attachmentsUploading ||
    attachments.some((a) => a.status === 'uploading' || a.status === 'queued');
  const canSend =
    !disabled &&
    !hasUploadingAttachment &&
    (value.trim().length > 0 || hasReadyAttachment);

  const handleKeyDown = useCallback<React.KeyboardEventHandler<HTMLTextAreaElement>>(
    (e) => {
      onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        const modOnly = preferences?.sendShortcut === 'mod_enter';
        const shouldSend = modOnly ? e.metaKey || e.ctrlKey : !e.shiftKey && !e.altKey;
        if (shouldSend) {
          e.preventDefault();
          if (canSend) {
            onSubmit();
          }
        }
      }
    },
    [canSend, onKeyDown, onSubmit, preferences?.sendShortcut]
  );

  const voiceState = useMemo<WorkspaceComposerVoiceState | undefined>(() => {
    if (!voice) return undefined;
    const forcePreviewVoice = previewComposerMode === 'voice' && !voice.recording && !voice.transcribing;
    return {
      recording: forcePreviewVoice ? true : voice.recording,
      transcribing: voice.transcribing,
      elapsedSec: forcePreviewVoice ? 14 : voice.elapsedSec,
      bands: forcePreviewVoice ? PREVIEW_VOICE_BANDS : voice.bands,
      autoSend: voice.autoSend,
      onCancel: voice.onCancelRecord,
      onStop: voice.onToggleRecord,
      onFinishAndSend: voice.onFinishAndSend,
      onToggleAutoSend: voice.onToggleAutoSend,
      statusText: voice.transcribingTitle || tx('chat.voice_transcribing'),
      labels: {
        cancel: tx('unifiedPromptComposer.cancel_recording'),
        stopToDraft: tx('unifiedPromptComposer.stop_to_draft'),
        finishAndSend: tx('unifiedPromptComposer.finish_send_voice'),
        transcribing: tx('unifiedPromptComposer.transcribing'),
        autoSend: tx('unifiedPromptComposer.auto_send'),
        toDraft: tx('unifiedPromptComposer.to_draft'),
      },
    };
  }, [voice, previewComposerMode]);

  const settingsPreferences = useMemo<WorkspaceComposerSettingsPreferences | undefined>(() => {
    if (!preferences && !voice) return undefined;
    return {
      sendShortcut: preferences?.sendShortcut,
      onChangeSendShortcut: preferences?.onChangeSendShortcut,
      voiceAutoSend: voice?.autoSend,
      onChangeVoiceAutoSend: voice
        ? (nextAutoSend) => {
            if (nextAutoSend !== voice.autoSend) {
              voice.onToggleAutoSend();
            }
          }
        : undefined,
      ttsMode: preferences?.ttsMode,
      onChangeTtsMode: preferences?.onChangeTtsMode
        ? (nextMode) => preferences.onChangeTtsMode?.(nextMode as UnifiedTtsReplyMode)
        : undefined,
      ttsSpeed: preferences?.ttsSpeed,
      onChangeTtsSpeed: preferences?.onChangeTtsSpeed
        ? (speed) => preferences.onChangeTtsSpeed?.(speed as 1 | 1.2 | 1.5 | 2 | 2.5)
        : undefined,
      speedOptions: VOICE_SPEED_OPTIONS,
      labels: {
        title: tx('unifiedPromptComposer.composer_settings'),
        sendShortcut: tx('unifiedPromptComposer.send_shortcut'),
        enterSub: tx('unifiedPromptComposer.shift_newline'),
        modEnterSub: tx('unifiedPromptComposer.newline'),
        voiceDictation: tx('unifiedPromptComposer.voice_dictation'),
        insertToDraft: tx('unifiedPromptComposer.insert_to_draft'),
        sendImmediately: tx('unifiedPromptComposer.send_immediately'),
        voiceReplies: tx('unifiedPromptComposer.voice_replies_tts'),
        ttsOff: tx('unifiedPromptComposer.off'),
        ttsOnVoice: tx('unifiedPromptComposer.on_voice'),
        ttsAlways: tx('unifiedPromptComposer.always'),
        voiceSpeed: tx('unifiedPromptComposer.voice_speed'),
      },
    };
  }, [preferences, voice]);

  const topSlot =
    aboveSlot ||
    (showPairControl && activeTandem) ||
    queue.length > 0 ||
    attachments.length > 0 ? (
      <div className="flex flex-col gap-1.5 w-full">
        {aboveSlot}

        {showPairControl && activeTandem && (
          <ComposerTandemBar
            tandem={activeTandem}
            readOnly={!canEditTandem}
            onEdit={canEditTandem ? () => setPairOpen(true) : undefined}
            onClear={
              canEditTandem
                ? () => {
                    setPairOpen(false);
                    handleClearTandem();
                  }
                : undefined
            }
            testIdPrefix={testId}
          />
        )}

        {queue.length > 0 && (
          <div
            data-testid="ws-composer-queue"
            className="ws-composer-queue flex flex-col gap-1 px-2 py-1.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-2xs text-muted">
              <span>{tx('conversationsView.queued_messages', { count: queue.length })}</span>
              {onClearQueue && (
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="text-2xs text-muted hover:text-body cursor-pointer"
                >
                  {tx('conversationsView.clear')}
                </button>
              )}
            </div>
            {queue.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 text-xs text-body">
                <span className="truncate">{item.text}</span>
                {onRemoveQueued && (
                  <button
                    type="button"
                    aria-label={tx('auto.delete')}
                    onClick={() => onRemoveQueued(item.id)}
                    className="text-muted hover:text-body shrink-0 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="ws-composer-attachment inline-flex items-center gap-1.5 px-2 py-1 text-xs text-body"
                title={att.error || att.name}
              >
                {att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    className="ws-composer-attachment-thumb h-4 w-4 object-cover shrink-0"
                  />
                ) : att.status === 'uploading' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-muted" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                )}
                <span className="truncate">{att.name}</span>
                {att.status === 'error' && onRetryAttachment && (
                  <button
                    type="button"
                    onClick={() => onRetryAttachment(att.id)}
                    className="text-danger hover:opacity-80 shrink-0 cursor-pointer"
                    title={tx('conversationsView.retry')}
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    aria-label={removeAttachmentTitle || tx('auto.delete')}
                    className="text-muted hover:text-body shrink-0 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    ) : null;

  const isDefaultMode = !composerMode || composerMode === 'default';
  const isDefaultModel = !composerModel || composerModel === 'auto';

  return (
    <div
      className="relative w-full ws-composer-4173"
      data-mode-default={isDefaultMode ? 'true' : 'false'}
      data-model-default={isDefaultModel ? 'true' : 'false'}
    >
      {onAttachFiles && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFileInputChange}
        />
      )}

      <WorkspaceComposerIsland
        placement="docked"
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        onStop={onStop}
        isStreaming={running}
        disabled={disabled}
        canSend={canSend}
        placeholder={placeholder || tx('conversationsView.ask_anything')}
        textareaRef={textareaRef}
        autoFocus={autoFocus}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        topSlot={topSlot}
        onAttach={onAttachFiles ? handleAttachClick : undefined}
        onVoice={voice ? voice.onToggleRecord : undefined}
        voiceActive={Boolean(voiceState?.recording)}
        voice={voiceState}
        modes={modes}
        mode={composerMode}
        onModeChange={
          onComposerModeChange
            ? (nextId) => onComposerModeChange(nextId as WorkspaceComposerMode)
            : undefined
        }
        modePrefix={tx('workspace.composer.mode_prefix')}
        models={models}
        model={composerModel}
        onModelChange={
          onComposerModelChange
            ? (nextId) => onComposerModelChange(nextId as WorkspaceComposerModel)
            : undefined
        }
        modelPrefix={tx('workspace.composer.model_prefix')}
        defaultSettingsOpen={previewComposerMode === 'settings'}
        settingsPreferences={settingsPreferences}
        settingsExtraSlot={settingsExtraSlot}
        settingsModeBadge={settingsModeBadge}
        leftExtras={
          <>
            {showPairControl && canEditTandem && (
              <ComposerPairAgentButton
                chatName={pairChatName || 'Current chat'}
                activeTandem={activeTandem}
                onSaveTandem={handleSaveTandem}
                onClearTandem={handleClearTandem}
                workspaceAgents={pairableAgents}
                open={pairOpen}
                onOpenChange={setPairOpen}
                testIdPrefix={testId}
              />
            )}
            {leftExtras}
          </>
        }
        rightExtras={
          <>
            {rightExtras}
            {onOpenLiveVoice && (
              <IconButton
                size="xs"
                variant="ghost"
                label={tx('unifiedPromptComposer.live_voice')}
                icon={<Headphones className="h-3.5 w-3.5" />}
                onClick={onOpenLiveVoice}
              />
            )}
          </>
        }
        attachLabel={attachTitle || tx('chat.attach_file')}
        voiceLabel={
          voiceState?.recording
            ? voice?.stopTitle || tx('chat.voice_stop')
            : voice?.recordTitle || tx('chat.voice_record')
        }
        sendLabel={sendLabel || tx('chat.send')}
        stopLabel={stopLabel || tx('chat.stop')}
        settingsLabel={tx('workspace.composer.settings')}
        data-testid={testId}
      />
    </div>
  );
};
