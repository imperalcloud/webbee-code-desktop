import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Headphones,
  Loader2,
  RotateCcw,
  Send as SendIcon,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  WorkspaceComposerIsland,
  type WorkspaceModeOption,
  type WorkspaceModelOption,
} from '@imperal/ui-kit/workspace';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import type { UnifiedTtsReplyMode } from '@imperal/ui-kit/work';
import {
  ComposerPairAgentButton,
  ComposerTandemBar,
  useChatTandem,
  type PairableAgentOption,
} from './ComposerPairAgentControl';
import { PortalPopover } from './PortalPopover';
import { tx } from '../lib/i18n';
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
  /** Extra slots */
  aboveSlot?: React.ReactNode;
  leftExtras?: React.ReactNode;
  rightExtras?: React.ReactNode;
  /** Pair another agent (unified chat/agent tandem from port 4173) */
  pairChatKey?: string;
  pairChatName?: string;
  pairableAgents?: readonly PairableAgentOption[];
  /** Labels & test ids */
  sendLabel?: string;
  stopLabel?: string;
  testId?: string;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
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
  aboveSlot,
  leftExtras,
  rightExtras,
  pairChatKey,
  pairChatName,
  pairableAgents,
  sendLabel,
  stopLabel,
  testId = 'ws-composer-island',
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const settingsAnchorRef = useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const { activeTandem, setTandem } = useChatTandem(pairChatKey || 'default');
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
      },
      {
        id: 'smart',
        label: tx('workspace.composer.model_smart'),
      },
      {
        id: 'super',
        label: tx('workspace.composer.model_super'),
      },
      {
        id: 'ultra',
        label: tx('workspace.composer.model_ultra'),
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

  const handleKeyDown = useCallback<React.KeyboardEventHandler<HTMLTextAreaElement>>(
    (e) => {
      onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        const modOnly = preferences?.sendShortcut === 'mod_enter';
        const shouldSend = modOnly ? e.metaKey || e.ctrlKey : !e.shiftKey && !e.altKey;
        if (shouldSend) {
          e.preventDefault();
          onSubmit();
        }
      }
    },
    [onKeyDown, onSubmit, preferences?.sendShortcut]
  );

  const hasReadyAttachment = attachments.some((a) => !a.status || a.status === 'ready');
  const hasUploadingAttachment = attachments.some(
    (a) => a.status === 'uploading' || a.status === 'queued'
  );
  const canSend =
    !disabled &&
    !hasUploadingAttachment &&
    (value.trim().length > 0 || hasReadyAttachment);

  const hasSettings = Boolean(settingsExtraSlot || preferences);

  const topSlot =
    aboveSlot ||
    (showPairControl && activeTandem) ||
    queue.length > 0 ||
    attachments.length > 0 ||
    voice?.recording ||
    voice?.transcribing ? (
      <div className="flex flex-col gap-1.5 w-full">
        {aboveSlot}

        {showPairControl && activeTandem && (
          <ComposerTandemBar
            tandem={activeTandem}
            onEdit={() => setPairOpen(true)}
            onClear={() => {
              setPairOpen(false);
              setTandem(null);
            }}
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

        {(voice?.recording || voice?.transcribing) && (
          <div className="ws-composer-voice-bar flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {voice.transcribing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  <span className="truncate">{voice.transcribingTitle || tx('chat.voice_transcribing')}</span>
                </>
              ) : (
                <>
                  <span className="status-dot status-dot-err shrink-0" />
                  <span className="font-mono text-xs">{formatDuration(voice.elapsedSec)}</span>
                </>
              )}
            </div>
            {voice.recording && !voice.transcribing && (
              <div className="flex items-center gap-1 shrink-0">
                <Button size="xs" variant="ghost" onClick={voice.onCancelRecord}>
                  <Trash2 className="h-3 w-3" />
                </Button>
                <Button size="xs" variant="ghost" onClick={voice.onToggleRecord}>
                  <Square className="h-3 w-3" />
                </Button>
                <Button size="xs" variant="primary" onClick={voice.onFinishAndSend}>
                  <SendIcon className="h-3 w-3" />
                </Button>
              </div>
            )}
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
        voiceActive={Boolean(voice?.recording)}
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
        onOpenSettings={
          hasSettings
            ? (e) => {
                settingsAnchorRef.current = e.currentTarget;
                setSettingsOpen((v) => !v);
              }
            : undefined
        }
        settingsOpen={settingsOpen}
        leftExtras={
          <>
            {showPairControl && (
              <ComposerPairAgentButton
                chatName={pairChatName || 'Current chat'}
                activeTandem={activeTandem}
                onSaveTandem={(cfg) => setTandem(cfg)}
                onClearTandem={() => setTandem(null)}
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
                label={tx('chat.voice_record')}
                icon={<Headphones className="h-3.5 w-3.5" />}
                onClick={onOpenLiveVoice}
              />
            )}
          </>
        }
        attachLabel={attachTitle || tx('chat.attach_file')}
        voiceLabel={
          voice?.recording
            ? voice.stopTitle || tx('chat.voice_stop')
            : voice?.recordTitle || tx('chat.voice_record')
        }
        sendLabel={sendLabel || tx('chat.send')}
        stopLabel={stopLabel || tx('chat.stop')}
        settingsLabel={tx('workspace.composer.settings')}
        data-testid={testId}
      />

      {hasSettings && (
        <PortalPopover
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          anchorRef={settingsAnchorRef}
          side="top"
          align="end"
          widthClass="w-64"
          label={tx('workspace.composer.settings')}
          testId="ws-composer-settings-popover"
        >
          <div className="p-2 flex flex-col gap-2">
            {settingsExtraSlot}

            {preferences && (
              <div className="flex flex-col gap-1.5 pt-1.5 border-t divide-hairline">
                <div className="flex items-center justify-between gap-2 px-1 text-xs">
                  <span className="text-muted">Enter</span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="xs"
                      variant={preferences.sendShortcut === 'enter' ? 'primary' : 'ghost'}
                      onClick={() => preferences.onChangeSendShortcut('enter')}
                    >
                      Enter
                    </Button>
                    <Button
                      size="xs"
                      variant={preferences.sendShortcut === 'mod_enter' ? 'primary' : 'ghost'}
                      onClick={() => preferences.onChangeSendShortcut('mod_enter')}
                    >
                      ⌘↵
                    </Button>
                  </div>
                </div>

                {preferences.onChangeTtsMode && (
                  <div className="flex items-center justify-between gap-2 px-1 text-xs">
                    <span className="text-muted">TTS</span>
                    <div className="flex items-center gap-1">
                      {(['off', 'auto', 'always'] as UnifiedTtsReplyMode[]).map((modeOpt) => (
                        <Button
                          key={modeOpt}
                          size="xs"
                          variant={preferences.ttsMode === modeOpt ? 'primary' : 'ghost'}
                          onClick={() => preferences.onChangeTtsMode?.(modeOpt)}
                        >
                          {modeOpt}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </PortalPopover>
      )}
    </div>
  );
};
