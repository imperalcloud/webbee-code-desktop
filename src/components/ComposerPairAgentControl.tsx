import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronUp,
  LayoutDashboard,
  MessageSquare,
  Mic,
  Search,
  Shield,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import { PortalPopover } from './PortalPopover';

export interface PairableAgentOption {
  id: string;
  name: string;
  role: string;
  icon?: 'agent' | 'search' | 'review' | 'qa' | 'research';
}

export interface ChatTandemConfig {
  agentId: string;
  agentName: string;
  agentRole: string;
  agentIcon?: PairableAgentOption['icon'];
  task: string;
  primaryInstruction: string;
  pairedInstruction: string;
}

const STORAGE_KEY = 'webbee_desktop_chat_tandems_v1';

const EXTRA_PAIR_AGENTS: readonly PairableAgentOption[] = [
  {
    id: 'agent-seo',
    name: 'SEO Architect',
    role: 'Technical SEO, redirects & schema',
    icon: 'search',
  },
  {
    id: 'agent-review',
    name: 'Code Reviewer',
    role: 'Architecture, perf & regression checks',
    icon: 'review',
  },
  {
    id: 'agent-qa',
    name: 'QA Inspector',
    role: 'Visual audits, responsive & WCAG checks',
    icon: 'qa',
  },
  {
    id: 'agent-research',
    name: 'Research Analyst',
    role: 'Competitor benchmarks & references',
    icon: 'research',
  },
];

const VOICE_SAMPLES = {
  task: 'Согласуйте финальную структуру главной страницы и проверьте контраст типографики перед передачей в разработку.',
  primary: 'Сфокусируйся на UX-структуре, текстах и пользовательских сценариях на первом экране.',
  paired: 'Проверяй технические ограничения, SEO-метаданные и производительность всех предлагаемых решений.',
} as const;

type VoiceFieldKey = keyof typeof VOICE_SAMPLES;

function loadTandemsMap(): Record<string, ChatTandemConfig> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, ChatTandemConfig>)
      : {};
  } catch {
    return {};
  }
}

function saveTandemsMap(map: Record<string, ChatTandemConfig>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function useChatTandem(chatKey: string) {
  const [tandems, setTandems] = useState<Record<string, ChatTandemConfig>>(() => loadTandemsMap());

  const activeTandem = tandems[chatKey] ?? null;

  const setTandem = useCallback(
    (next: ChatTandemConfig | null) => {
      setTandems((prev) => {
        const updated = { ...prev };
        if (next) updated[chatKey] = next;
        else delete updated[chatKey];
        saveTandemsMap(updated);
        return updated;
      });
    },
    [chatKey]
  );

  return { activeTandem, setTandem };
}

function renderAgentIcon(icon?: PairableAgentOption['icon']) {
  switch (icon) {
    case 'search':
      return <Search className="h-3.5 w-3.5 shrink-0" />;
    case 'qa':
      return <Shield className="h-3.5 w-3.5 shrink-0" />;
    case 'research':
      return <LayoutDashboard className="h-3.5 w-3.5 shrink-0" />;
    case 'review':
      return <Sparkles className="h-3.5 w-3.5 shrink-0" />;
    case 'agent':
    default:
      return <Users className="h-3.5 w-3.5 shrink-0" />;
  }
}

export interface ComposerPairAgentButtonProps {
  chatName: string;
  activeTandem: ChatTandemConfig | null;
  onSaveTandem: (config: ChatTandemConfig) => void;
  onClearTandem: () => void;
  workspaceAgents?: readonly PairableAgentOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testIdPrefix?: string;
}

export const ComposerPairAgentButton: React.FC<ComposerPairAgentButtonProps> = ({
  chatName,
  activeTandem,
  onSaveTandem,
  onClearTandem,
  workspaceAgents = [],
  open,
  onOpenChange,
  testIdPrefix = 'composer',
}) => {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const agents = useMemo<PairableAgentOption[]>(() => {
    const seen = new Set<string>();
    const out: PairableAgentOption[] = [];
    for (const ag of workspaceAgents) {
      if (!seen.has(ag.id)) {
        seen.add(ag.id);
        out.push(ag);
      }
    }
    for (const ag of EXTRA_PAIR_AGENTS) {
      if (!seen.has(ag.id)) {
        seen.add(ag.id);
        out.push(ag);
      }
    }
    return out;
  }, [workspaceAgents]);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [draftTask, setDraftTask] = useState('');
  const [draftPrimaryInstr, setDraftPrimaryInstr] = useState('');
  const [draftPairedInstr, setDraftPairedInstr] = useState('');
  const [recordingField, setRecordingField] = useState<VoiceFieldKey | null>(null);

  const voiceStopRef = useRef<(() => void) | null>(null);

  const stopVoice = useCallback(() => {
    if (voiceStopRef.current) {
      const fn = voiceStopRef.current;
      voiceStopRef.current = null;
      fn();
    }
    setRecordingField(null);
  }, []);

  useEffect(() => {
    if (!open) {
      stopVoice();
      return;
    }
    setSearchQuery('');
    setSelectedId(activeTandem?.agentId || agents[0]?.id || '');
    setDraftTask(activeTandem?.task || '');
    setDraftPrimaryInstr(activeTandem?.primaryInstruction || '');
    setDraftPairedInstr(activeTandem?.pairedInstruction || '');
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }, [open, activeTandem, agents, stopVoice]);

  useEffect(() => () => stopVoice(), [stopVoice]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedId) || agents[0] || null,
    [agents, selectedId]
  );

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (a) => a.name.toLowerCase().includes(q) || a.role.toLowerCase().includes(q)
    );
  }, [agents, searchQuery]);

  const toggleVoiceFor = useCallback(
    (field: VoiceFieldKey, currentValue: string, setValue: (v: string) => void) => {
      if (recordingField === field) {
        stopVoice();
        return;
      }
      stopVoice();
      setRecordingField(field);

      const baseText = currentValue.trim();
      const words = VOICE_SAMPLES[field].split(/\s+/);
      let cursor = 0;
      let gotSpeech = false;
      let speech: { stop: () => void } | null = null;

      const applyFragment = (frag: string) => {
        const clean = frag.trim();
        setValue(baseText ? (clean ? `${baseText} ${clean}` : baseText) : clean);
      };

      const timer = window.setInterval(() => {
        if (gotSpeech) return;
        if (cursor < words.length) {
          cursor += 1;
          applyFragment(words.slice(0, cursor).join(' '));
        } else {
          stopVoice();
        }
      }, 280);

      const cleanup = () => {
        window.clearInterval(timer);
        try {
          speech?.stop();
        } catch {
          // ignore
        }
        speech = null;
        if (!gotSpeech && words.length > 0 && cursor > 0) {
          applyFragment(words.slice(0, cursor).join(' '));
        }
      };

      voiceStopRef.current = cleanup;

      try {
        const w = window as unknown as {
          SpeechRecognition?: new () => {
            lang: string;
            interimResults: boolean;
            continuous: boolean;
            onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
            onerror: (() => void) | null;
            start: () => void;
            stop: () => void;
          };
          webkitSpeechRecognition?: new () => {
            lang: string;
            interimResults: boolean;
            continuous: boolean;
            onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
            onerror: (() => void) | null;
            start: () => void;
            stop: () => void;
          };
        };
        const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
        if (SR) {
          const rec = new SR();
          rec.lang = 'ru-RU';
          rec.interimResults = true;
          rec.continuous = true;
          rec.onresult = (ev) => {
            let txt = '';
            for (let i = 0; i < ev.results.length; i += 1) {
              txt += ev.results[i][0].transcript;
            }
            if (txt.trim()) {
              gotSpeech = true;
              applyFragment(txt);
            }
          };
          rec.onerror = () => {};
          rec.start();
          speech = rec;
        }
      } catch {
        // fallback demo transcription timer handles it
      }
    },
    [recordingField, stopVoice]
  );

  const handleSave = () => {
    if (!selectedAgent) return;
    stopVoice();
    onSaveTandem({
      agentId: selectedAgent.id,
      agentName: selectedAgent.name,
      agentRole: selectedAgent.role,
      agentIcon: selectedAgent.icon || 'agent',
      task: draftTask.trim(),
      primaryInstruction: draftPrimaryInstr.trim(),
      pairedInstruction: draftPairedInstr.trim(),
    });
    onOpenChange(false);
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        data-testid={`${testIdPrefix}-pair-btn`}
        aria-label={
          activeTandem ? `Paired agent: ${activeTandem.agentName}` : 'Pair another agent'
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`imp-ws-select-btn ws-pair-select-btn${activeTandem ? ' is-paired' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onOpenChange(!open);
        }}
      >
        {activeTandem ? (
          <>
            <span className="imp-ws-select-prefix">Pair</span>
            <span className="imp-ws-select-value">{activeTandem.agentName}</span>
          </>
        ) : (
          <span className="imp-ws-select-prefix">Pair another agent</span>
        )}
        <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-85" />
      </button>

      <PortalPopover
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        side="top"
        align="start"
        widthClass="w-[min(400px,calc(100vw-16px))]"
        label="Pair another agent"
        testId={`${testIdPrefix}-pair-popover`}
      >
        <div className="ws-pair-popover-inner">
          <div className="ws-pair-head">
            <div className="ws-pair-title-wrap">
              <Users className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="ws-pair-title">Pair another agent</span>
            </div>
            {activeTandem && (
              <button
                type="button"
                className="ws-pair-unpair-btn"
                data-testid={`${testIdPrefix}-pair-unpair`}
                onClick={() => {
                  stopVoice();
                  onClearTandem();
                  onOpenChange(false);
                }}
              >
                Unpair
              </button>
            )}
          </div>

          <div className="ws-pair-search-wrap">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
            <input
              ref={searchInputRef}
              type="search"
              className="ws-pair-search-input"
              placeholder="Search agents by name or role..."
              aria-label="Search agents"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="ws-pair-scroll">
            <div className="ws-pair-agent-list" role="listbox" aria-label="Available agents">
              {filteredAgents.length === 0 ? (
                <div className="ws-pair-empty">No matching agents</div>
              ) : (
                filteredAgents.map((ag) => {
                  const isSel = ag.id === selectedAgent?.id;
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      data-testid={`${testIdPrefix}-pair-option-${ag.id}`}
                      className={`ws-pair-agent-item${isSel ? ' is-selected' : ''}`}
                      onClick={() => setSelectedId(ag.id)}
                    >
                      <span className="ws-pair-agent-left">
                        {renderAgentIcon(ag.icon)}
                        <span className="ws-pair-agent-meta">
                          <span className="ws-pair-agent-name">{ag.name}</span>
                          <span className="ws-pair-agent-role">{ag.role}</span>
                        </span>
                      </span>
                      {isSel && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                    </button>
                  );
                })
              )}
            </div>

            <div className="ws-pair-divider" />

            <div className="ws-pair-config">
              <div className="ws-pair-field">
                <div className="ws-pair-field-head">
                  <span className="ws-pair-field-label">
                    <Users className="h-3 w-3 shrink-0" />
                    <span>Tandem task / brief</span>
                  </span>
                  <button
                    type="button"
                    className={`ws-pair-voice-btn${recordingField === 'task' ? ' is-recording' : ''}`}
                    onClick={() => toggleVoiceFor('task', draftTask, setDraftTask)}
                  >
                    {recordingField === 'task' ? (
                      <>
                        <Square className="h-3 w-3 shrink-0" />
                        <span>Стоп</span>
                      </>
                    ) : (
                      <>
                        <Mic className="h-3 w-3 shrink-0" />
                        <span>Голосом</span>
                      </>
                    )}
                  </button>
                </div>
                <textarea
                  rows={2}
                  className="ws-pair-textarea"
                  placeholder="Общее описание или задача для тандема..."
                  value={draftTask}
                  onChange={(e) => setDraftTask(e.target.value)}
                />
              </div>

              <div className="ws-pair-members-grid">
                <div className="ws-pair-member-card">
                  <div className="ws-pair-field-head">
                    <span className="ws-pair-field-label">
                      <MessageSquare className="h-3 w-3 shrink-0" />
                      <span className="truncate">Instruction · {chatName}</span>
                    </span>
                    <button
                      type="button"
                      className={`ws-pair-voice-btn${recordingField === 'primary' ? ' is-recording' : ''}`}
                      onClick={() =>
                        toggleVoiceFor('primary', draftPrimaryInstr, setDraftPrimaryInstr)
                      }
                    >
                      {recordingField === 'primary' ? (
                        <>
                          <Square className="h-3 w-3 shrink-0" />
                          <span>Стоп</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-3 w-3 shrink-0" />
                          <span>Голосом</span>
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    className="ws-pair-textarea"
                    placeholder={`Индивидуальная инструкция для чата «${chatName}»...`}
                    value={draftPrimaryInstr}
                    onChange={(e) => setDraftPrimaryInstr(e.target.value)}
                  />
                </div>

                <div className="ws-pair-member-card">
                  <div className="ws-pair-field-head">
                    <span className="ws-pair-field-label">
                      <Users className="h-3 w-3 shrink-0" />
                      <span className="truncate">
                        Instruction · {selectedAgent?.name || 'Agent'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={`ws-pair-voice-btn${recordingField === 'paired' ? ' is-recording' : ''}`}
                      onClick={() =>
                        toggleVoiceFor('paired', draftPairedInstr, setDraftPairedInstr)
                      }
                    >
                      {recordingField === 'paired' ? (
                        <>
                          <Square className="h-3 w-3 shrink-0" />
                          <span>Стоп</span>
                        </>
                      ) : (
                        <>
                          <Mic className="h-3 w-3 shrink-0" />
                          <span>Голосом</span>
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    className="ws-pair-textarea"
                    placeholder={`Индивидуальная инструкция для агента «${selectedAgent?.name || 'Agent'}»...`}
                    value={draftPairedInstr}
                    onChange={(e) => setDraftPairedInstr(e.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="ws-pair-foot">
            <button
              type="button"
              className="ws-pair-cancel-btn"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="ws-pair-save-btn"
              data-testid={`${testIdPrefix}-pair-save`}
              onClick={handleSave}
            >
              {activeTandem ? 'Save tandem' : 'Pair agent'}
            </button>
          </div>
        </div>
      </PortalPopover>
    </>
  );
};

export interface ComposerTandemBarProps {
  tandem: ChatTandemConfig;
  onEdit: () => void;
  onClear: () => void;
  testIdPrefix?: string;
}

export const ComposerTandemBar: React.FC<ComposerTandemBarProps> = ({
  tandem,
  onEdit,
  onClear,
  testIdPrefix = 'composer',
}) => {
  const parts: string[] = [];
  if (tandem.task) parts.push(tandem.task);
  const instrCount =
    (tandem.primaryInstruction ? 1 : 0) + (tandem.pairedInstruction ? 1 : 0);
  if (instrCount > 0) {
    parts.push(
      instrCount === 1 ? '1 individual instruction' : `${instrCount} individual instructions`
    );
  }

  return (
    <div className="ws-composer-tandem-bar" data-testid={`${testIdPrefix}-tandem-bar`}>
      <button
        type="button"
        className="ws-composer-tandem-info"
        onClick={onEdit}
      >
        <Users className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="ws-composer-tandem-text">
          <strong>{tandem.agentName}</strong>
          {parts.length > 0 && (
            <span className="ws-composer-tandem-meta"> · {parts.join(' · ')}</span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="ws-composer-tandem-clear"
        title="Unpair agent"
        aria-label="Unpair agent"
        data-testid={`${testIdPrefix}-tandem-clear`}
        onClick={(e) => {
          e.stopPropagation();
          onClear();
        }}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
