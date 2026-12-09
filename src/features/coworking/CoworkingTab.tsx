import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Users,
  Bot,
  Radio,
  Shield,
  Eye,
  Wrench,
  CheckSquare,
  Crown,
} from 'lucide-react';
import {
  DButton,
  DBadge,
  DCard,
  DMessageFeed,
  DMessageComposer,
  type FeedMessage,
  type UIAction,
  type UINode,
} from '@imperal/ui-kit';
import { AgentSession } from '../../types';
import { api } from '../../lib/api';
import { UiAlert, UiEmpty, useI18n } from '../../lib/ui-helpers';

interface CoworkingTabProps {
  onSessionSelect?: (sessionId: string) => void;
  ownerEmail?: string;
  ownerNickname?: string;
}

interface CoworkingMessage {
  id: string;
  sender: string;
  isUser: boolean;
  text: string;
  time: string;
  error?: boolean;
}

type HumanRight = 'view' | 'work' | 'decide' | 'manage';

interface TeamMemberPreview {
  id: string;
  email: string;
  right: HumanRight;
  status: 'active' | 'pending';
}

export function CoworkingTab({
  onSessionSelect,
  ownerEmail,
  ownerNickname,
}: CoworkingTabProps) {
  const { t, locale } = useI18n();
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeSession, setActiveSession] = useState<AgentSession | null>(null);
  const [messagesBySession, setMessagesBySession] = useState<Record<string, CoworkingMessage[]>>({});
  const [loading, setLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);

  // Team & SDK Share dialog state
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRight, setInviteRight] = useState<HumanRight>('work');
  const [teamMembers, setTeamMembers] = useState<TeamMemberPreview[]>([]);
  const [copiedLink, setCopiedLink] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchSessions = useCallback(async () => {
    if (ownerEmail === 'preview@imperal.io') {
      setSessions([]);
      setActiveSession(null);
      setSessionsError(null);
      return;
    }
    setLoading(true);
    setSessionsError(null);
    try {
      const active = await api.getActiveSessions();
      const list = Array.isArray(active) ? active : [];
      setSessions(list);
      setActiveSession((prev) => {
        if (prev && list.some((s) => s.id === prev.id)) return prev;
        return list.length > 0 ? list[0] : null;
      });
    } catch (err: unknown) {
      setSessions([]);
      setActiveSession(null);
      setSessionsError(
        err instanceof Error
          ? err.message
          : locale === 'ru'
            ? 'Не удалось загрузить активные сессии из облака'
            : 'Failed to load active sessions from cloud'
      );
    } finally {
      setLoading(false);
    }
  }, [locale, ownerEmail]);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [activeSession?.id]);

  const handleStopStream = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsStreaming(false);
    }
  };

  const activeMessages = activeSession ? messagesBySession[activeSession.id] || [] : [];

  const handleSendText = async (rawText: string) => {
    const userText = rawText.trim();
    if (!activeSession || !userText || isStreaming) return;
    const sessionId = activeSession.id;
    const sessionLabel = activeSession.title || activeSession.id;
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const userMsg: CoworkingMessage = {
      id: `u_${Date.now()}`,
      sender: t('chat.you'),
      isUser: true,
      text: userText,
      time: nowTime,
    };
    const agentMsgId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const initialAgentMsg: CoworkingMessage = {
      id: agentMsgId,
      sender: sessionLabel,
      isUser: false,
      text: '',
      time: nowTime,
    };

    setMessagesBySession((prev) => ({
      ...prev,
      [sessionId]: [...(prev[sessionId] || []), userMsg, initialAgentMsg],
    }));
    setIsStreaming(true);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      await api.streamSessionMessage(sessionId, userText, {
        signal: controller.signal,
        onChunk: (chunk: string) => {
          setMessagesBySession((prev) => {
            const list = prev[sessionId] || [];
            return {
              ...prev,
              [sessionId]: list.map((m) =>
                m.id === agentMsgId ? { ...m, text: m.text + chunk } : m
              ),
            };
          });
        },
      });
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        return;
      }
      const errText = err instanceof Error ? err.message : String(err);
      setMessagesBySession((prev) => {
        const list = prev[sessionId] || [];
        return {
          ...prev,
          [sessionId]: list.map((m) =>
            m.id === agentMsgId ? { ...m, text: m.text || errText, error: !m.text } : m
          ),
        };
      });
    } finally {
      if (abortControllerRef.current === controller) {
        setIsStreaming(false);
        abortControllerRef.current = null;
      }
    }
  };

  const handleComposerAction = async (action: UIAction) => {
    const content = typeof action.params?.content === 'string' ? action.params.content : '';
    await handleSendText(content);
  };

  const handleInviteTeammate = () => {
    const email = inviteEmail.trim();
    if (!email || !email.includes('@')) return;
    setTeamMembers((prev) => {
      if (prev.some((m) => m.email.toLowerCase() === email.toLowerCase())) {
        return prev.map((m) =>
          m.email.toLowerCase() === email.toLowerCase() ? { ...m, right: inviteRight } : m
        );
      }
      return [
        ...prev,
        {
          id: `tm_${Date.now()}`,
          email,
          right: inviteRight,
          status: 'pending',
        },
      ];
    });
    setInviteEmail('');
  };

  const handleCopyShareLink = async () => {
    const url = activeSession
      ? `https://panel.imperal.io/workspace/coworking?session=${encodeURIComponent(activeSession.id)}`
      : 'https://panel.imperal.io/workspace/coworking';
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setCopiedLink(false);
    }
  };

  const humanRights: Array<{
    id: HumanRight;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'view',
      label: t('coworking.right_view'),
      desc: t('coworking.right_view_desc'),
      icon: <Eye className="h-3.5 w-3.5 text-muted shrink-0" />,
    },
    {
      id: 'work',
      label: t('coworking.right_work'),
      desc: t('coworking.right_work_desc'),
      icon: <Wrench className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
    {
      id: 'decide',
      label: t('coworking.right_decide'),
      desc: t('coworking.right_decide_desc'),
      icon: <CheckSquare className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
    {
      id: 'manage',
      label: t('coworking.right_manage'),
      desc: t('coworking.right_manage_desc'),
      icon: <Crown className="h-3.5 w-3.5 text-primary shrink-0" />,
    },
  ];

  const ownerDisplay = ownerNickname || ownerEmail || t('coworking.owner');

  const teamMemberNodes: UINode[] =
    teamMembers.length === 0
      ? [
          {
            id: 'coworking-team-empty',
            type: 'text',
            props: {
              text: t('coworking.team_empty'),
              variant: 'caption',
            },
          },
        ]
      : teamMembers.map((member) => ({
          id: `coworking-member-${member.id}`,
          type: 'stack',
          props: {
            direction: 'horizontal',
            justify: 'between',
            align: 'center',
            wrap: false,
            gap: '2',
            className: 'rounded-lg border border-hair bg-app px-3 py-2',
            children: [
              {
                id: `coworking-member-email-${member.id}`,
                type: 'text',
                props: {
                  text: member.email,
                  variant: 'body',
                  truncate: true,
                },
              },
              {
                id: `coworking-member-actions-${member.id}`,
                type: 'stack',
                props: {
                  direction: 'horizontal',
                  align: 'center',
                  wrap: false,
                  gap: '1',
                  children: [
                    {
                      id: `tm-badge-${member.id}`,
                      type: 'badge',
                      props: {
                        label: t(`coworking.right_${member.right}`),
                        color: 'blue',
                        size: 'sm',
                      },
                    },
                    {
                      id: `tm-remove-${member.id}`,
                      type: 'button',
                      props: {
                        label: '×',
                        variant: 'ghost',
                        size: 'sm',
                        on_click: {
                          action: 'call',
                          function: 'remove_member',
                          params: { id: member.id },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        }));

  const teamCardContentNode: UINode = {
    id: 'coworking-team-list',
    type: 'stack',
    props: {
      direction: 'vertical',
      gap: '2',
      children: [
        {
          id: 'coworking-owner-row',
          type: 'stack',
          props: {
            direction: 'horizontal',
            justify: 'between',
            align: 'center',
            wrap: false,
            gap: '2',
            className: 'rounded-lg border border-hair bg-app px-3 py-2',
            children: [
              {
                id: 'coworking-owner-name',
                type: 'text',
                props: {
                  text: ownerDisplay,
                  variant: 'body',
                  truncate: true,
                },
              },
              {
                id: 'coworking-owner-badge',
                type: 'badge',
                props: {
                  label: t('coworking.right_manage'),
                  color: 'purple',
                  size: 'sm',
                },
              },
            ],
          },
        },
        ...teamMemberNodes,
      ],
    },
  };

  const teamCardFooterNode: UINode = {
    id: 'coworking-invite-open-btn',
    type: 'button',
    props: {
      label: t('coworking.invite'),
      variant: 'secondary',
      size: 'sm',
      icon: 'UserPlus',
      full_width: true,
      on_click: { action: 'call', function: 'open_share' },
    },
  };

  const feedMessages: FeedMessage[] = activeMessages.map((m, idx) => ({
    id: m.id,
    seq: idx + 1,
    role: m.isUser ? 'user' : 'assistant',
    kind: m.isUser ? 'request' : 'final',
    surface: activeSession?.surface || 'desktop',
    author_name: m.sender,
    content: m.text || '…',
    ts: m.time,
  }));

  return (
    <div className="h-full flex flex-col gap-5 overflow-hidden p-4 sm:p-6 bg-app">
      {/* Header + SDK Share Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 space-y-1">
          <h1 className="text-lg font-semibold text-body flex items-center gap-2.5">
            <Users className="h-5 w-5 text-primary shrink-0" />
            <span className="truncate">{t('coworking.title')}</span>
            <DBadge
              node={{
                id: 'coworking-team-agents-badge',
                type: 'Badge',
                props: {
                  label: `${t('coworking.team')} + ${t('coworking.agent')}`,
                  color: 'blue',
                  size: 'sm',
                },
              }}
            />
          </h1>
          <p className="text-xs text-muted leading-relaxed">{t('coworking.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <DButton
            node={{
              id: 'coworking-share-btn',
              type: 'Button',
              props: {
                label: t('coworking.share'),
                variant: 'primary',
                size: 'sm',
                icon: 'Share2',
                on_click: { action: 'call', function: 'open_share' },
              },
            }}
            onAction={() => setShareModalOpen(true)}
          />
          <DButton
            node={{
              id: 'coworking-copy-link-btn',
              type: 'Button',
              props: {
                label: copiedLink ? t('coworking.copied') : t('coworking.copy_link'),
                variant: 'secondary',
                size: 'sm',
                icon: copiedLink ? 'Check' : 'Link',
                on_click: { action: 'call', function: 'copy_link' },
              },
            }}
            onAction={() => void handleCopyShareLink()}
          />
          <DButton
            node={{
              id: 'coworking-refresh-btn',
              type: 'Button',
              props: {
                label: t('chat.refresh'),
                variant: 'ghost',
                size: 'sm',
                icon: 'RefreshCw',
                loading,
                loading_label: t('chat.refresh'),
                on_click: { action: 'call', function: 'refresh_sessions' },
              },
            }}
            onAction={() => void fetchSessions()}
          />
        </div>
      </div>

      {sessionsError && (
        <div className="shrink-0">
          <UiAlert message={sessionsError} variant="warning" />
        </div>
      )}

      {/* Main Split: Left Column (Team + Live Agents), Right Column (Collaboration Stream) */}
      <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-3 gap-5 overflow-y-auto md:overflow-hidden">
        {/* Left Column: Team & Live Agent Sessions */}
        <div className="flex flex-col gap-4 min-h-0 overflow-y-auto pr-0.5">
          {/* Team Card (Humans + 4-rights model + SDK Share CTA) */}
          <DCard
            node={{
              id: 'coworking-team-card',
              type: 'card',
              props: {
                title: t('coworking.team'),
                subtitle: `${1 + teamMembers.length} · ${t('coworking.human')}`,
                content: teamCardContentNode,
                footer: teamCardFooterNode,
              },
            }}
            onAction={(act) => {
              if (act.function === 'open_share') {
                setShareModalOpen(true);
              } else if (act.function === 'remove_member' && typeof act.params?.id === 'string') {
                const memberId = act.params.id;
                setTeamMembers((prev) => prev.filter((m) => m.id !== memberId));
              }
            }}
          />

          {/* Live Agent Sessions Card */}
          <div className="flex-1 flex flex-col gap-3 rounded-xl border border-hair bg-panel p-4 min-h-[220px] overflow-hidden">
            <div className="flex items-center justify-between border-b border-hair pb-2.5 shrink-0">
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-primary shrink-0" />
                <h2 className="text-xs font-semibold text-body uppercase tracking-wide">
                  {t('coworking.live_tandem')}
                </h2>
              </div>
              <span className="text-[11px] font-mono text-muted">{sessions.length}</span>
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-2">
              {sessions.length === 0 ? (
                <UiEmpty
                  title={
                    locale === 'ru'
                      ? 'Нет активных сессий в аккаунте'
                      : 'No active sessions in account'
                  }
                  description={
                    locale === 'ru'
                      ? 'Запустите агента в разделе «Машина» или терминале, чтобы координироваться в реальном времени.'
                      : 'Start an agent in Machine or terminal to collaborate live.'
                  }
                />
              ) : (
                sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setActiveSession(s);
                      onSessionSelect?.(s.id);
                    }}
                    className={`w-full text-left p-3 rounded-lg border transition-colors ${
                      activeSession?.id === s.id
                        ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
                        : 'border-hair bg-app hover:border-[var(--imp-color-primary)]/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-body truncate">
                        {s.title || s.id}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[10px] text-[var(--imp-color-success)] shrink-0">
                        <Radio className="h-2.5 w-2.5" />
                        <span>{s.status || 'live'}</span>
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 text-[10px] text-muted font-mono truncate">
                      <span>{s.surface || 'terminal'}</span>
                      {s.repo_key && (
                        <>
                          <span>•</span>
                          <span className="truncate">{s.repo_key}</span>
                        </>
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Live Tandem & Team Collaboration Feed */}
        <div className="md:col-span-2 flex flex-col rounded-xl border border-hair bg-panel min-h-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair px-4 sm:px-5 py-3 bg-app shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Bot className="h-4 w-4 text-primary shrink-0" />
              <span className="text-sm font-semibold text-body truncate">
                {activeSession
                  ? activeSession.title || activeSession.id
                  : t('coworking.live_tandem')}
              </span>
              {activeSession && (
                <DBadge
                  node={{
                    id: 'coworking-active-surface',
                    type: 'Badge',
                    props: {
                      label: activeSession.surface || 'session',
                      color: 'green',
                      size: 'sm',
                      dot: true,
                    },
                  }}
                />
              )}
            </div>

            {isStreaming && (
              <DButton
                node={{
                  id: 'coworking-stop-stream-btn',
                  type: 'Button',
                  props: {
                    label: t('chat.stop'),
                    variant: 'danger',
                    size: 'sm',
                    icon: 'Square',
                    on_click: { action: 'call', function: 'stop_stream' },
                  },
                }}
                onAction={() => handleStopStream()}
              />
            )}
          </div>

          <div className="flex-1 min-h-0 p-4 sm:p-5 overflow-y-auto flex flex-col gap-3">
            {!activeSession ? (
              <div className="my-auto">
                <UiEmpty
                  title={
                    locale === 'ru'
                      ? 'Выберите активную сессию слева'
                      : 'Select an active session on the left'
                  }
                  description={
                    locale === 'ru'
                      ? 'Здесь отображаются реальные сессии вашего аккаунта Imperal и участники команды.'
                      : 'Live sessions and team collaborators in your Imperal account appear here.'
                  }
                />
              </div>
            ) : feedMessages.length === 0 ? (
              <div className="my-auto">
                <UiEmpty
                  title={
                    locale === 'ru'
                      ? 'Напишите сообщение выбранной сессии'
                      : 'Send a message to this session'
                  }
                  description={
                    locale === 'ru'
                      ? 'Запрос уйдёт напрямую в поток активной сессии через Imperal Cloud.'
                      : 'Messages stream directly into the selected live session via Imperal Cloud.'
                  }
                />
              </div>
            ) : (
              <DMessageFeed
                node={{
                  id: `coworking-feed-${activeSession.id}`,
                  type: 'message_feed',
                  props: {
                    conversation_id: activeSession.id,
                    messages: feedMessages,
                    has_more: false,
                    loading_more: false,
                  },
                }}
              />
            )}
          </div>

          <div className="p-3.5 sm:p-4 border-t border-hair bg-app shrink-0">
            <DMessageComposer
              node={{
                id: 'coworking-message-composer',
                type: 'message_composer',
                props: {
                  placeholder: activeSession
                    ? locale === 'ru'
                      ? 'Написать в совместную сессию…'
                      : 'Message shared session…'
                    : locale === 'ru'
                      ? 'Выберите сессию слева…'
                      : 'Select a session on the left…',
                  disabled: !activeSession,
                  sending: isStreaming,
                  allow_attachments: false,
                  on_send: {
                    action: 'send',
                    function: 'send_coworking_message',
                    params: {},
                  },
                },
              }}
              onAction={handleComposerAction}
            />
          </div>
        </div>
      </div>

      {/* Interactive Share & 4-Rights Modal when shareModalOpen */}
      {shareModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t('coworking.share_access')}
        >
          <div className="w-full max-w-xl rounded-2xl border border-hair bg-panel p-5 shadow-2xl flex flex-col gap-4 max-h-[88vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3 border-b border-hair pb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Shield className="h-4 w-4 text-primary shrink-0" />
                <h2 className="text-sm font-semibold text-body truncate">
                  {t('coworking.share_access')}
                </h2>
                <DBadge
                  node={{
                    id: 'share-gateway-status',
                    type: 'Badge',
                    props: {
                      label: locale === 'ru' ? '4 права · предпросмотр' : '4 rights · preview',
                      color: 'blue',
                      size: 'sm',
                    },
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => setShareModalOpen(false)}
                className="px-2 py-1 rounded-lg text-xs text-muted hover:text-body hover:bg-app"
                aria-label={t('coworking.close')}
              >
                ✕
              </button>
            </div>

            <UiAlert message={t('coworking.pending_banner')} variant="info" />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {humanRights.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setInviteRight(r.id)}
                  className={`text-left rounded-xl border p-3 flex flex-col gap-1 transition-colors ${
                    inviteRight === r.id
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10'
                      : 'border-hair bg-app hover:border-[var(--imp-color-primary)]/40'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-body">
                    {r.icon}
                    <span>{r.label}</span>
                  </div>
                  <p className="text-[11px] text-muted leading-snug">{r.desc}</p>
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleInviteTeammate();
                  }
                }}
                placeholder={
                  locale === 'ru' ? 'Email коллеги в Imperal…' : 'Teammate Imperal email…'
                }
                className="flex-1 min-w-0 rounded-lg border border-hair bg-app px-3 py-2 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
              <DButton
                node={{
                  id: 'coworking-send-invite-btn',
                  type: 'Button',
                  props: {
                    label: t('coworking.invite'),
                    variant: 'primary',
                    size: 'sm',
                    icon: 'UserPlus',
                    disabled: !inviteEmail.trim().includes('@'),
                    on_click: { action: 'call', function: 'invite_member' },
                  },
                }}
                onAction={() => handleInviteTeammate()}
              />
            </div>

            <div className="pt-3 border-t border-hair flex flex-wrap items-center justify-between gap-2">
              <DButton
                node={{
                  id: 'coworking-modal-copy-link',
                  type: 'Button',
                  props: {
                    label: copiedLink ? t('coworking.copied') : t('coworking.copy_link'),
                    variant: 'secondary',
                    size: 'sm',
                    icon: copiedLink ? 'Check' : 'Link',
                    on_click: { action: 'call', function: 'copy_link' },
                  },
                }}
                onAction={() => void handleCopyShareLink()}
              />
              <DButton
                node={{
                  id: 'coworking-modal-close',
                  type: 'Button',
                  props: {
                    label: t('coworking.close'),
                    variant: 'ghost',
                    size: 'sm',
                    on_click: { action: 'call', function: 'close_share' },
                  },
                }}
                onAction={() => setShareModalOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
