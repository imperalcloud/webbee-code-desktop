import { MAX_FILE_BUS_UPLOAD_BYTES, MAX_FILE_MB } from '../../lib/fileLimits';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useStickToBottom } from '../../lib/stickToBottom';
import { agentCloudId } from '../conversations/agentSessionsStore';
import { SidebarSectionHeader, SidebarTop, sidebarEmptyClass, sidebarIconButtonClass, sidebarRowClass, sidebarSectionClass } from '../../components/SidebarSection';
import {
  Users,
  Bot,
  Radio,
  Shield,
  Share2,
  Folder,
  MessageSquare,
  Globe,
  RefreshCw,
  User,
  UserPlus,
  Terminal,
  ArrowUpRight,
  ArrowDownLeft,
  Clock,
  Check,
  Building2,
  Plus,
  FolderOpen,
} from 'lucide-react';
import {
  DButton,
  DBadge,
  DMessageFeed,
  type FeedMessage,
  type UINode,
} from '@imperal/ui-kit';
import type {
  AgentSession,
  CloudAgency,
  CloudRole,
  CloudShareRecord,
  NavSection,
  ShareResourceType,
  ShareRight,
} from '../../types';
import { api } from '../../lib/api';
import { uploadFileToBus } from '../../lib/files';
import { UiAlert, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import {
  UnifiedPromptComposer,
  type UnifiedComposerAttachment,
} from '../../components/UnifiedPromptComposer';
import { createAttachmentPreviewUrl } from '../../components/FileAttachmentStrip';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import {
  buildPreviewAgencies,
  buildPreviewRoles,
  buildPreviewShares,
  deleteCloudShare,
  answerCloudShare,
  getDefaultCentralShareTransport,
  loadLocalShares,
  saveLocalShares,
  syncCloudShares,
  updateCloudShare,
  type CloudSharesSyncMode,
} from './centralShareStore';
import { ShareModal, type ShareAgentOption, type ShareTarget } from './ShareModal';
import { CloudSyncBadge, combineSync } from '../../components/CloudSyncBadge';
import { ProjectSpace } from './ProjectSpace';
import { ProjectRow } from '../../components/ProjectRow';
import { ShareStatusBadge } from '../../components/ShareStatusBadge';
import { DangerButton } from '../../components/DangerButton';
import {
  createCloudChatProject,
  deleteCloudChatProject,
  loadChatProjects,
  saveChatProjects,
  syncCloudChatProjects,
  updateCloudChatProject,
  type ChatProject,
} from '../conversations/chatProjectsStore';
import { loadPersistedAgentSessions } from '../conversations/agentSessionsStore';

export interface CoworkingHubViewProps {
  onSessionSelect?: (sessionId: string) => void;
  onNavigate?: (nav: NavSection) => void;
  ownerEmail?: string;
  ownerNickname?: string;
  ownerId?: string;
}

interface CoworkingMessage {
  id: string;
  sender: string;
  isUser: boolean;
  text: string;
  time: string;
  error?: boolean;
}

type HubSection = 'workspace' | 'shares' | 'projects';

export const CoworkingHubView: React.FC<CoworkingHubViewProps> = ({
  onSessionSelect,
  onNavigate,
  ownerEmail,
  ownerNickname,
  ownerId,
}) => {
  const { t, locale } = useI18n();
  const isRu = locale === 'ru';

  const [section, setSection] = useState<HubSection>('workspace');
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [localAgents, setLocalAgents] = useState<ReturnType<typeof loadPersistedAgentSessions>>([]);
  const [activeSession, setActiveSession] = useState<AgentSession | null>(null);
  const [messagesBySession, setMessagesBySession] = useState<Record<string, CoworkingMessage[]>>({});
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const [shares, setShares] = useState<CloudShareRecord[]>(() =>
    isPreviewRuntime() ? buildPreviewShares(isRu) : loadLocalShares()
  );
  const [sharesSyncMode, setSharesSyncMode] = useState<CloudSharesSyncMode | null>(() =>
    isPreviewRuntime() ? 'cloud' : null
  );
  // the reasons the cloud gave, and the projects' own state: one badge shows the worst of both with its reason
  const [sharesSyncError, setSharesSyncError] = useState<string | null>(null);
  const [projectsSyncMode, setProjectsSyncMode] = useState<CloudSharesSyncMode | null>(() =>
    isPreviewRuntime() ? 'cloud' : null
  );
  const [projectsSyncError, setProjectsSyncError] = useState<string | null>(null);
  const [agencies, setAgencies] = useState<CloudAgency[]>([]);
  const [roles, setRoles] = useState<CloudRole[]>([]);
  const [projects, setProjects] = useState<ChatProject[]>(() => loadChatProjects());
  // the project open in the space (owner 12-12: projects live in Coworking's own left column)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectFilter, setProjectFilter] = useState('');

  const [shareTypeFilter, setShareTypeFilter] = useState<'all' | ShareResourceType>('all');
  const [shareDirectionFilter, setShareDirectionFilter] = useState<'all' | 'outgoing' | 'incoming'>('all');
  const [shareModalTarget, setShareModalTarget] = useState<ShareTarget | null>(null);
  const [busyShareId, setBusyShareId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [coworkingDraft, setCoworkingDraft] = useState('');
  const [coworkingAttachments, setCoworkingAttachments] = useState<
    Array<UnifiedComposerAttachment & { fileObj?: File }>
  >([]);
  const [coworkingQueue, setCoworkingQueue] = useState<Array<{ id: string; text: string }>>([]);
  const [coworkingDragOver, setCoworkingDragOver] = useState(false);

  const feedEndRef = useRef<HTMLDivElement>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setSessionsError(null);
    setLocalAgents(loadPersistedAgentSessions());

    if (isPreviewRuntime()) {
      const previewSessions: AgentSession[] = [
        {
          id: 'sess_preview_master',
          slot_id: 'slot-1',
          repo_key: 'imperal-cloud/gateway',
          title: isRu ? 'Агент шлюза (Cloud)' : 'Gateway Agent (Cloud)',
          status: 'running',
        },
        {
          id: 'sess_preview_desktop',
          slot_id: 'slot-2',
          repo_key: 'webbee-code-desktop',
          title: isRu ? 'Агент Desktop UI' : 'Desktop UI Agent',
          status: 'active',
        },
      ];
      setSessions(previewSessions);
      setActiveSession((prev) => prev || previewSessions[0]);
      setShares((prev) => (prev.length > 0 ? prev : buildPreviewShares(isRu)));
      setSharesSyncMode('cloud');
      setProjects((prev) =>
        prev.length > 0
          ? prev
          : [
              {
                id: 'proj_preview_product',
                name: 'Imperal Desktop',
                createdAt: new Date().toISOString(),
                role: 'owner',
                shared: true,
                member_count: 3,
              },
              {
                id: 'proj_preview_infra',
                name: 'Cloud Ops',
                createdAt: new Date().toISOString(),
                role: 'owner',
                shared: false,
                member_count: 1,
              },
            ]
      );
      setAgencies(buildPreviewAgencies());
      setRoles(buildPreviewRoles());
      setLoading(false);
      return;
    }

    try {
      const transport = getDefaultCentralShareTransport();
      const [sessRes, shareRes, projRes, agenciesRes, rolesRes] = await Promise.all([
        api.getActiveSessions({ silent: true }).catch((err) => {
          setSessionsError(err instanceof Error ? err.message : String(err));
          return [] as AgentSession[];
        }),
        syncCloudShares(),
        syncCloudChatProjects().catch(() => null),
        transport.listAgencies().catch(() => [] as CloudAgency[]),
        transport.listRoles().catch(() => [] as CloudRole[]),
      ]);

      setSessions(sessRes);
      if (sessRes.length > 0) {
        setActiveSession((prev) =>
          prev ? sessRes.find((s) => s.id === prev.id) || sessRes[0] : sessRes[0]
        );
      }

      setShares(shareRes.shares);
      setSharesSyncMode(shareRes.mode);
      setSharesSyncError(shareRes.mode === 'cloud' ? null : shareRes.error ?? null);
      setProjectsSyncMode(projRes ? projRes.mode : 'error');
      setProjectsSyncError(projRes ? (projRes.mode === 'cloud' ? projRes.error ?? null : projRes.error ?? null) : null);
      setAgencies(agenciesRes);
      setRoles(rolesRes);

      if (projRes) {
        setProjects(projRes.projects);
      }
    } finally {
      setLoading(false);
    }
  }, [isRu]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const availableAgents = useMemo<ShareAgentOption[]>(() => {
    const list: ShareAgentOption[] = [];
    const seen = new Set<string>();
    for (const s of sessions) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      list.push({
        id: s.id,
        label: s.title || s.repo_key || s.id,
        detail: s.repo_key || s.slot_id || 'cloud',
      });
    }
    for (const la of localAgents) {
      const id = agentCloudId(la);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push({
        id,
        label: la.title || la.project?.name || id,
        detail: la.project?.name || 'local',
      });
    }
    return list;
  }, [sessions, localAgents]);

  const activeMessages = activeSession ? messagesBySession[activeSession.id] || [] : [];

  const feedScrollRef = useRef<HTMLDivElement>(null);
  useStickToBottom(feedScrollRef, activeSession?.id ?? null);

  const handleSelectSession = (sess: AgentSession) => {
    setSelectedProjectId(null);
    setActiveSession(sess);
    onSessionSelect?.(sess.id);
  };

  const uploadCoworkingFile = useCallback(
    async (attId: string, file: File) => {
      const MAX_BYTES = MAX_FILE_BUS_UPLOAD_BYTES;
      if (file.size > MAX_BYTES) {
        setCoworkingAttachments((prev) =>
          prev.map((item) =>
            item.id === attId
              ? {
                  ...item,
                  status: 'error',
                  progress: undefined,
                  error: isRu ? `Превышен лимит ${MAX_FILE_MB} МБ` : `Exceeds ${MAX_FILE_MB} MB limit`,
                }
              : item
          )
        );
        return;
      }
      setCoworkingAttachments((prev) =>
        prev.map((item) =>
          item.id === attId
            ? { ...item, status: 'uploading', progress: 5, error: undefined }
            : item
        )
      );
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => reject(new Error(isRu ? 'Ошибка чтения файла' : 'Failed to read file'));
          reader.readAsDataURL(file);
        });
        const commaIdx = dataUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        const res = await uploadFileToBus({
          name: file.name || 'attachment',
          mime_type: file.type || 'application/octet-stream',
          size: file.size,
          data_base64: base64,
          scope: 'chat',
          conversation_id: activeSession?.id ?? null,
          source_app: 'coworking',
          onProgress: (pct) => {
            setCoworkingAttachments((prev) =>
              prev.map((item) =>
                item.id === attId ? { ...item, status: 'uploading', progress: pct } : item
              )
            );
          },
        });
        if (res.ok && res.file?.file_id) {
          setCoworkingAttachments((prev) =>
            prev.map((item) =>
              item.id === attId
                ? {
                    ...item,
                    status: 'ready',
                    progress: 100,
                    fileId: res.file!.file_id,
                    error: undefined,
                  }
                : item
            )
          );
        } else {
          setCoworkingAttachments((prev) =>
            prev.map((item) =>
              item.id === attId
                ? {
                    ...item,
                    status: 'error',
                    progress: undefined,
                    error: res.error || (isRu ? 'Ошибка загрузки' : 'Upload failed'),
                  }
                : item
            )
          );
        }
      } catch (err) {
        setCoworkingAttachments((prev) =>
          prev.map((item) =>
            item.id === attId
              ? {
                  ...item,
                  status: 'error',
                  progress: undefined,
                  error: err instanceof Error ? err.message : String(err),
                }
              : item
          )
        );
      }
    },
    [activeSession?.id, isRu]
  );

  const handleAttachCoworkingFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList).slice(0, 10);
      if (incoming.length === 0) return;
      const entries = await Promise.all(
        incoming.map(async (file) => {
          const id = `cw_att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const previewUrl = await createAttachmentPreviewUrl(file);
          return {
            id,
            name: file.name || 'attachment',
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            status: 'queued' as const,
            progress: 0,
            previewUrl,
            fileObj: file,
          };
        })
      );
      setCoworkingAttachments((prev) => [...prev, ...entries].slice(0, 20));
      for (const entry of entries) {
        void uploadCoworkingFile(entry.id, entry.fileObj);
      }
    },
    [uploadCoworkingFile]
  );

  const handleRetryCoworkingAttachment = useCallback(
    (id: string) => {
      const target = coworkingAttachments.find((a) => a.id === id);
      if (target?.fileObj) {
        void uploadCoworkingFile(id, target.fileObj);
      }
    },
    [coworkingAttachments, uploadCoworkingFile]
  );

  const handleSendText = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      const hasUploading = coworkingAttachments.some(
        (a) => a.status === 'uploading' || a.status === 'queued'
      );
      if (hasUploading) {
        setActionNotice(
          isRu ? 'Подождите завершения загрузки файлов…' : 'Wait for file uploads to finish…'
        );
        return;
      }
      const readyFiles = coworkingAttachments.filter((a) => a.status !== 'error');
      if ((!trimmed && readyFiles.length === 0) || !activeSession) return;

      if (sending) {
        if (trimmed) {
          setCoworkingQueue((prev) => [
            ...prev,
            { id: `cwq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, text: trimmed },
          ]);
          setCoworkingDraft('');
        }
        return;
      }

      const attachmentLines = readyFiles.map(
        (f) =>
          `📎 ${f.name}${f.fileId ? ` (file_id: ${f.fileId})` : ''}${
            typeof f.size === 'number' ? ` · ${Math.max(1, Math.round(f.size / 1024))} KB` : ''
          }`
      );
      const outboundText =
        attachmentLines.length > 0
          ? `${trimmed}${trimmed ? '\n\n' : ''}${attachmentLines.join('\n')}`
          : trimmed;

      const sessionId = activeSession.id;
      const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const userMsg: CoworkingMessage = {
        id: `user-${Date.now()}`,
        sender: ownerNickname || ownerEmail || (isRu ? 'Вы' : 'You'),
        isUser: true,
        text: outboundText,
        time: nowTime,
      };

      setMessagesBySession((prev) => ({
        ...prev,
        [sessionId]: [...(prev[sessionId] || []), userMsg],
      }));
      setCoworkingDraft('');
      if (readyFiles.length > 0) {
        setCoworkingAttachments((prev) => prev.filter((a) => a.status === 'error'));
      }
      if (composerTextareaRef.current) {
        composerTextareaRef.current.style.height = 'auto';
      }
      setSending(true);

      try {
        if (isPreviewRuntime()) {
          setMessagesBySession((prev) => ({
            ...prev,
            [sessionId]: [
              ...(prev[sessionId] || []),
              {
                id: `agent-${Date.now()}`,
                sender: activeSession.title || 'Webbee Agent',
                isUser: false,
                text: isRu
                  ? `Принято в совместной сессии «${activeSession.title}». Задача поставлена в параллельное выполнение для всей команды.`
                  : `Received in shared session "${activeSession.title}". Task queued in parallel for the team.`,
                time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              },
            ],
          }));
          return;
        }

        const agentMsgId = `agent-${Date.now()}`;
        setMessagesBySession((prev) => ({
          ...prev,
          [sessionId]: [
            ...(prev[sessionId] || []),
            {
              id: agentMsgId,
              sender: activeSession.title || 'Webbee Agent',
              isUser: false,
              text: '',
              time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            },
          ],
        }));

        await api.streamSessionMessage(sessionId, outboundText, {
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
      } catch (err) {
        setMessagesBySession((prev) => ({
          ...prev,
          [sessionId]: [
            ...(prev[sessionId] || []),
            {
              id: `err-${Date.now()}`,
              sender: 'System',
              isUser: false,
              text: err instanceof Error ? err.message : String(err),
              time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              error: true,
            },
          ],
        }));
      } finally {
        setSending(false);
      }
    },
    [activeSession, coworkingAttachments, isRu, ownerEmail, ownerNickname, sending]
  );

  useEffect(() => {
    if (sending || coworkingQueue.length === 0 || !activeSession) return;
    const [nextItem, ...rest] = coworkingQueue;
    setCoworkingQueue(rest);
    void handleSendText(nextItem.text);
  }, [sending, coworkingQueue, activeSession, handleSendText]);

  const coworkingVoice = useVoiceDictation({
    isRu,
    onAutoSend: (spoken) => handleSendText(spoken),
    onInsertText: (spoken) => {
      setCoworkingDraft((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
      window.requestAnimationFrame(() => {
        composerTextareaRef.current?.focus();
      });
    },
    onError: (msg) => setActionNotice(msg),
  });

  const handleShareCreated = (created: CloudShareRecord, mode: CloudSharesSyncMode) => {
    setSharesSyncMode(mode);
    setShares((prev) => {
      const next = [created, ...prev.filter((s) => s.id !== created.id)];
      if (!isPreviewRuntime()) saveLocalShares(next);
      return next;
    });
    setActionNotice(
      isRu
        ? `Доступ выдан: ${created.grantee_label || created.grantee_id}`
        : `Access granted to ${created.grantee_label || created.grantee_id}`
    );
  };

  const handleShareUpdated = (updated: CloudShareRecord, mode: CloudSharesSyncMode) => {
    setSharesSyncMode(mode);
    setShares((prev) => {
      const next = prev.map((s) => (s.id === updated.id ? updated : s));
      if (!isPreviewRuntime()) saveLocalShares(next);
      return next;
    });
  };

  const handleShareDeleted = (shareId: string, mode: CloudSharesSyncMode) => {
    setSharesSyncMode(mode);
    setShares((prev) => {
      const next = prev.filter((s) => s.id !== shareId);
      if (!isPreviewRuntime()) saveLocalShares(next);
      return next;
    });
  };

  const handleInlineRightChange = async (share: CloudShareRecord, right: ShareRight) => {
    if (share.right === right) return;
    setBusyShareId(share.id);
    try {
      if (isPreviewRuntime()) {
        handleShareUpdated({ ...share, right }, 'cloud');
        return;
      }
      const res = await updateCloudShare(share.id, { right });
      if (res.mode === 'error') {
        setActionNotice(
          res.error ||
            (isRu
              ? 'Не удалось обновить права на сервере'
              : 'Failed to update access rights on server')
        );
        return;
      }
      handleShareUpdated(res.share || { ...share, right }, res.mode);
    } finally {
      setBusyShareId(null);
    }
  };

  const answerIncoming = async (share: CloudShareRecord, answer: 'accept' | 'decline') => {
    setBusyShareId(share.id);
    try {
      const res = await answerCloudShare(share.id, answer);
      if (!res.ok) {
        setActionNotice(res.error || (isRu ? 'Не удалось ответить на доступ' : 'Could not answer the access'));
        return;
      }
      setShares((prev) => prev.map((x) => (x.id === share.id ? res.share ?? { ...x, status: answer === 'accept' ? 'active' : 'declined' } : x)));
      setActionNotice(
        answer === 'accept'
          ? isRu ? 'Доступ принят' : 'Access accepted'
          : isRu ? 'Доступ отклонён' : 'Access declined'
      );
      if (answer === 'accept') void fetchAll();
    } finally {
      setBusyShareId(null);
    }
  };

  const handleInlineRevoke = async (share: CloudShareRecord) => {
    setBusyShareId(share.id);
    try {
      if (isPreviewRuntime()) {
        handleShareDeleted(share.id, 'cloud');
        return;
      }
      const res = await deleteCloudShare(share.id);
      if (res.mode === 'error') {
        setActionNotice(
          res.error ||
            (isRu
              ? 'Не удалось отозвать доступ на сервере'
              : 'Failed to revoke access on server')
        );
        return;
      }
      handleShareDeleted(share.id, res.mode);
    } finally {
      setBusyShareId(null);
    }
  };

  const filteredShares = useMemo(() => {
    return shares.filter((s) => {
      if (s.status === 'revoked') return false;
      if (shareTypeFilter !== 'all' && s.resource_type !== shareTypeFilter) return false;
      if (shareDirectionFilter !== 'all' && (s.direction || 'outgoing') !== shareDirectionFilter) {
        return false;
      }
      return true;
    });
  }, [shares, shareTypeFilter, shareDirectionFilter]);

  const sharesCountByResource = useCallback(
    (type: ShareResourceType, id: string) =>
      shares.filter(
        (s) => s.status !== 'revoked' && s.resource_type === type && s.resource_id === id
      ),
    [shares]
  );

  const accountShares = useMemo(
    () => shares.filter((s) => s.status !== 'revoked' && s.resource_type === 'account'),
    [shares]
  );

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

  const feedNode: UINode = {
    id: 'coworking-feed',
    type: 'MessageFeed',
    props: {
      messages: feedMessages,
      empty_title: activeSession
        ? isRu
          ? `Коворкинг с «${activeSession.title}»`
          : `Coworking with "${activeSession.title}"`
        : t('coworking.title'),
      empty_subtitle: isRu
        ? 'Команда и агенты работают параллельно в едином облачном пространстве.'
        : 'Team members and agents work in parallel in one shared cloud space.',
    },
  };

  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectStartError, setProjectStartError] = useState<string | null>(null);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  const renameProject = async (projectId: string, name: string) => {
    setProjects((prev) => {
      const next = prev.map((p) => (p.id === projectId ? { ...p, name, updated_at: new Date().toISOString() } : p));
      saveChatProjects(next);
      return next;
    });
    if (isPreviewRuntime()) return;
    const res = await updateCloudChatProject(projectId, { name });
    if (res.mode === 'cloud' && res.project) {
      const updated = res.project;
      setProjects((prev) => {
        const next = prev.map((p) => (p.id === projectId ? updated : p));
        saveChatProjects(next);
        return next;
      });
    } else if (res.mode === 'error') {
      setProjectStartError(res.error ?? null);
    }
  };

  const removeProject = async (projectId: string) => {
    setProjects((prev) => {
      const next = prev.filter((p) => p.id !== projectId);
      saveChatProjects(next);
      return next;
    });
    if (selectedProjectId === projectId) setSelectedProjectId(null);
    if (isPreviewRuntime()) return;
    const res = await deleteCloudChatProject(projectId);
    if (res.mode === 'error') setProjectStartError(res.error ?? null);
  };

  const inviteToProject = (project: ChatProject, grantee?: 'user' | 'agent') => {
    setShareModalTarget({
      resource_type: 'project',
      resource_id: project.id,
      resource_label: project.name,
      subtitle:
        grantee === 'agent'
          ? isRu
            ? 'Агент увидит чаты и файлы проекта'
            : "The agent will see the project's chats and files"
          : grantee === 'user'
            ? isRu
              ? 'Человек получит проект на всех своих устройствах'
              : 'The person gets the project on all their devices'
            : isRu
              ? 'Позови людей и агентов в проект'
              : 'Invite people and agents to the project',
      ...(grantee ? { grantee } : {}),
    });
  };

  const startProject = async () => {
    const name = newProjectName.trim();
    if (!name || creatingProject) return;
    setCreatingProject(true);
    setProjectStartError(null);
    try {
      const res = await createCloudChatProject({ name });
      setProjects((prev) => {
        const next = [res.project, ...prev.filter((p) => p.id !== res.project.id)];
        saveChatProjects(next);
        return next;
      });
      setNewProjectName('');
      setSelectedProjectId(res.project.id);
      if (res.mode === 'cloud') {
        inviteToProject(res.project);
      } else {
        // kept on this device and pushed up on the next sync; inviting needs the cloud project first
        setProjectStartError(
          (isRu ? 'Проект сохранён на этом устройстве, облако его пока не приняло' : 'The project is kept on this device, the cloud did not save it yet') +
            (res.error ? `: ${res.error}` : '')
        );
      }
    } finally {
      setCreatingProject(false);
    }
  };

  const openAccountShare = () => {
    setShareModalTarget({
      resource_type: 'account',
      resource_id: ownerId || ownerEmail || 'account_self',
      resource_label: ownerEmail || ownerNickname || (isRu ? 'Мой аккаунт Imperal' : 'My Imperal Account'),
      subtitle: isRu
        ? 'Дай людям и агентам доступ к своему аккаунту - только нужные права'
        : 'Give people and agents access to your account - only the rights they need',
    });
  };

  const resourceIcon = (rt: ShareResourceType) => {
    switch (rt) {
      case 'conversation':
        return <MessageSquare className="h-3.5 w-3.5 text-primary shrink-0" />;
      case 'project':
        return <Folder className="h-3.5 w-3.5 text-primary shrink-0" />;
      case 'agent':
        return <Bot className="h-3.5 w-3.5 text-primary shrink-0" />;
      default:
        return <Shield className="h-3.5 w-3.5 text-primary shrink-0" />;
    }
  };

  const resourceLabel = (rt: ShareResourceType) => {
    switch (rt) {
      case 'conversation':
        return isRu ? 'История чата' : 'Chat history';
      case 'project':
        return isRu ? 'Проект' : 'Project';
      case 'agent':
        return isRu ? 'Агент' : 'Agent';
      default:
        return isRu ? 'Аккаунт' : 'Account';
    }
  };

  return (
    <div
      data-testid="coworking-hub-view"
      className="flex h-full min-h-0 w-full bg-app overflow-hidden"
    >
      {/* one layout with Chats and Agents: the sidebar from the top, the page bar right of it */}
      <aside className="w-72 shrink-0 border-r border-hair bg-panel flex flex-col min-h-0">
        <SidebarTop
          primary={{
            label: isRu ? 'Новый проект' : 'New project',
            icon: <Plus />,
            title: isRu ? 'Создать проект для людей и агентов' : 'Create a project for people and agents',
            testId: 'coworking-project-new-btn',
            onClick: () => {
              setSection('workspace');
              setSelectedProjectId(null);
              setActiveSession(null);
            },
          }}
        >
          <button
            type="button"
            onClick={() => void fetchAll()}
            disabled={loading}
            className={sidebarIconButtonClass}
            title={isRu ? 'Обновить проекты, агентов и доступы' : 'Refresh projects, agents and access'}
            aria-label={isRu ? 'Обновить' : 'Refresh'}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </SidebarTop>
        <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col">
            {/* the screen's sections as sidebar rows, like boards in Agents (owner 12-13: one layout) */}
            <div className={sidebarSectionClass}>
              {(
                [
                  { id: 'workspace', icon: <FolderOpen className="h-3.5 w-3.5 text-primary shrink-0" />, label: isRu ? 'Проекты и агенты' : 'Projects & agents', count: projects.length },
                  { id: 'shares', icon: <Users className="h-3.5 w-3.5 text-primary shrink-0" />, label: isRu ? 'Кто имеет доступ' : 'Who has access', count: shares.filter((s) => s.status !== 'revoked').length },
                  { id: 'projects', icon: <Share2 className="h-3.5 w-3.5 text-primary shrink-0" />, label: isRu ? 'Доступ к моему аккаунту' : 'Access to my account', count: undefined },
                ] as Array<{ id: HubSection; icon: React.ReactNode; label: string; count?: number }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`coworking-tab-${tab.id}`}
                  onClick={() => setSection(tab.id)}
                  className={`${sidebarRowClass(section === tab.id)} flex items-center gap-2 text-left text-xs ${section === tab.id ? 'font-semibold text-body' : 'text-muted hover:text-body'}`}
                >
                  {tab.icon}
                  <span className="flex-1 truncate">{tab.label}</span>
                  {typeof tab.count === 'number' && <span className="text-2xs text-muted tabular-nums">{tab.count}</span>}
                </button>
              ))}
            </div>
            <div data-testid="coworking-projects-sidebar" className={sidebarSectionClass}>
              {/* the same section header as every sidebar (components/SidebarSection); healthy cloud = quiet */}
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Users />}
                title={isRu ? 'Проекты' : 'Projects'}
                count={projects.length}
                badge={
                  projectsSyncMode && projectsSyncMode !== 'cloud' ? (
                    <CloudSyncBadge
                      mode={projectsSyncMode}
                      error={projectsSyncError}
                      isRu={isRu}
                      compact
                      what={{ ru: 'Проекты', en: 'Projects' }}
                      onRetry={() => void fetchAll()}
                    />
                  ) : undefined
                }
              />
              {projects.length > 6 && (
                <input
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  placeholder={isRu ? 'Найти проект' : 'Find a project'}
                  className="w-full mb-1.5 rounded-lg border border-hair bg-app px-2.5 py-1 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                />
              )}
              {projects.length === 0 ? (
                <div className={sidebarEmptyClass}>
                  {isRu ? 'Проектов пока нет - создай первый справа.' : 'No projects yet - create the first one on the right.'}
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {projects
                    .filter((p) => !p.archived)
                    .filter((p) => !projectFilter.trim() || p.name.toLowerCase().includes(projectFilter.trim().toLowerCase()))
                    .map((p) => {
                      const members = shares.filter(
                        (sh) => sh.resource_type === 'project' && sh.resource_id === p.id && sh.status !== 'revoked'
                      );
                      const selected = selectedProjectId === p.id;
                      const people = members.filter((m) => m.grantee_kind !== 'agent').length;
                      const agentsIn = members.filter((m) => m.grantee_kind === 'agent').length;
                      return (
                        <div
                          key={p.id}
                          data-testid={`coworking-project-row-${p.id}`}
                          className={`rounded-xl border transition-colors ${
                            selected ? 'border-[var(--imp-color-primary)]/35 bg-[var(--imp-color-primary)]/8' : 'border-hair/60 bg-app/40'
                          }`}
                        >
                          {/* the same project row as in Chats (components/ProjectRow) */}
                          <ProjectRow
                            id={p.id}
                            name={p.name}
                            isRu={isRu}
                            active={selected}
                            expanded={selected}
                            shared={members.length > 0}
                            sharedCount={members.length}
                            sharedTitle={
                              isRu
                                ? `В проекте: ${people + 1} чел. и ${agentsIn} агент.`
                                : `In the project: ${people + 1} people and ${agentsIn} agents`
                            }
                            pendingCloud={p.pending_cloud}
                            onSelect={() => {
                              setActiveSession(null);
                              setSelectedProjectId(p.id);
                            }}
                            onShare={p.pending_cloud ? undefined : () => inviteToProject(p)}
                            onRename={(name) => void renameProject(p.id, name)}
                            onDelete={() => void removeProject(p.id)}
                          />
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
            <div className={sidebarSectionClass}>
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Radio />}
                title={isRu ? 'Агенты в облаке' : 'Agents in the cloud'}
                hint={isRu ? 'Агенты, которые сейчас работают в облаке Imperal' : 'Agents working in the Imperal cloud right now'}
                count={sessions.length}
              />

              {sessionsError && (
                <div className="mb-2">
                  <UiAlert
                    variant="error"
                    title={isRu ? 'Ошибка сессий' : 'Sessions error'}
                    message={sessionsError}
                  />
                </div>
              )}

              {sessions.length === 0 ? (
                <div className={sidebarEmptyClass}>
                  {isRu
                    ? 'Нет активных облачных сессий. Запустите агента в разделе «Разговор» или «Агенты».'
                    : 'No active cloud sessions. Launch an agent in Chat or Agents.'}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {sessions.map((sess) => {
                    const isSelected = activeSession?.id === sess.id;
                    const sharedList = sharesCountByResource('agent', sess.id);
                    return (
                      <div
                        key={sess.id}
                        data-testid={`coworking-agent-row-${sess.id}`}
                        className={sidebarRowClass(isSelected)}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSelectSession(sess)}
                            className="flex-1 min-w-0 text-left"
                          >
                            {/* same grid as every sidebar row: icon, title, state dot; meta line under it */}
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Radio className="h-3.5 w-3.5 text-primary shrink-0" />
                              <span className="text-xs font-medium text-body truncate" title={sess.id}>
                                {sess.title || sess.id}
                              </span>
                              <span
                                title={sess.status === 'running' || sess.status === 'active' ? (isRu ? 'Работает' : 'Working') : isRu ? 'Свободен' : 'Idle'}
                                className={`status-dot shrink-0 ${
                                  sess.status === 'running' || sess.status === 'active'
                                    ? 'status-dot-work'
                                    : 'status-dot-idle'
                                }`}
                              />
                            </div>
                            <div className="text-2xs text-muted mt-0.5 truncate">
                              {sess.repo_key || sess.slot_id || 'cloud'}
                            </div>
                          </button>
                          <button
                            type="button"
                            data-testid={`coworking-share-agent-btn-${sess.id}`}
                            onClick={() =>
                              setShareModalTarget({
                                resource_type: 'agent',
                                grantee: 'user',
                                resource_id: sess.id,
                                resource_label: sess.title || sess.id,
                                subtitle: sess.repo_key || (isRu ? 'Облачный агент Webbee' : 'Cloud Webbee Agent'),
                              })
                            }
                            className="p-1.5 rounded-lg text-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-primary hover:bg-[var(--imp-color-primary)]/12 transition shrink-0"
                            title={isRu ? 'Дать людям доступ к этому агенту' : 'Give people access to this agent'}
                            aria-label={isRu ? 'Дать людям доступ к этому агенту' : 'Give people access to this agent'}
                          >
                            <Share2 className="h-3 w-3" />
                          </button>
                        </div>
                        {sharedList.length > 0 && (
                          <div className="mt-1.5 pt-1.5 border-t border-hair/60 flex items-center gap-1 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--imp-color-primary)]/12 text-2xs font-medium text-primary">
                              <Users className="h-2.5 w-2.5" />
                              <span>
                                {isRu ? `Shared · ${sharedList.length}` : `Shared · ${sharedList.length}`}
                              </span>
                            </span>
                            <span className="text-2xs text-muted truncate max-w-[140px]">
                              {sharedList
                                .slice(0, 2)
                                .map((s) => s.grantee_label || s.grantee_id)
                                .join(', ')}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Local Desktop Folder Agents (shareable with team!) */}
            <div className={sidebarSectionClass}>
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Terminal />}
                title={isRu ? 'Агенты на этом компьютере' : 'Agents on this computer'}
                count={localAgents.length}
              />

              {localAgents.length === 0 ? (
                <div className={sidebarEmptyClass}>
                  {isRu
                    ? 'Запустите локального агента в папке из раздела «Разговор» — его можно сразу расшарить команде.'
                    : 'Start a local folder agent in Chat to share it with your team.'}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {localAgents.map((la) => {
                    const targetId = agentCloudId(la) || la.id;
                    const sharedList = sharesCountByResource('agent', targetId);
                    return (
                      <div
                        key={la.id}
                        className={`${sidebarRowClass(false)} flex items-center justify-between gap-2`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span className="text-xs font-medium text-body truncate">{la.title}</span>
                            <span className={`status-dot shrink-0 ${la.running ? 'status-dot-work' : 'status-dot-idle'}`} />
                          </div>
                          <div className="text-2xs text-muted mt-0.5 truncate">
                            {la.project?.name || la.mode}
                            {sharedList.length > 0 ? ` · Shared (${sharedList.length})` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setShareModalTarget({
                              resource_type: 'agent',
                              grantee: 'user',
                              resource_id: targetId,
                              resource_label: la.title,
                              subtitle: la.project?.path || (isRu ? 'Локальный агент Webbee Code' : 'Local Webbee Code Agent'),
                            })
                          }
                          className="p-1.5 rounded-lg text-muted opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-primary hover:bg-[var(--imp-color-primary)]/12 transition shrink-0"
                          title={isRu ? 'Поделиться доступом к этому агенту' : 'Share access to this agent'}
                        >
                          <Share2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('agents')}
                className="mt-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-hair bg-app text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors"
              >
                <Bot className="h-3.5 w-3.5 text-primary" />
                <span>{isRu ? 'Смотреть всех агентов за работой' : 'See all agents at work'}</span>
              </button>
            )}
        </div>
      </aside>

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      <header className="h-14 px-4 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-sm font-semibold text-body truncate">{t('coworking.title')}</h1>
              {(() => {
                const sync = combineSync([
                  { mode: sharesSyncMode, error: sharesSyncError },
                  { mode: projectsSyncMode, error: projectsSyncError },
                ]);
                return (
                  <CloudSyncBadge
                    mode={sync.mode}
                    error={sync.error}
                    isRu={isRu}
                    onRetry={() => void fetchAll()}
                    testId={sync.mode === 'cloud' ? 'coworking-sync-badge-cloud' : sync.mode ? 'coworking-sync-badge-local' : undefined}
                  />
                );
              })()}
            </div>
            <p className="text-xs text-muted truncate">{t('coworking.subtitle')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="coworking-share-account-btn"
            onClick={openAccountShare}
            // the same quiet outline pill as "Invite to project" (owner 12-12: consistent, not a loud slab)
            title={isRu ? 'Дать людям или агентам доступ к моему аккаунту - с выбранными правами' : 'Give people or agents access to my account - with the rights you choose'}
            className="h-7 inline-flex items-center gap-1.5 rounded-full border border-dashed border-[var(--imp-color-primary)]/45 px-3 text-xs font-medium text-primary hover:bg-[var(--imp-color-primary)]/10 hover:border-solid transition-colors"
          >
            <Share2 className="h-3 w-3" />
            <span>{isRu ? 'Дать доступ к аккаунту' : 'Give access to my account'}</span>
          </button>
        </div>
      </header>

      {actionNotice && (
        <div className="mx-4 sm:mx-6 mt-2 px-3 py-1.5 rounded-xl border border-[var(--imp-color-success)]/35 bg-[var(--imp-color-success)]/10 text-xs text-body flex items-center justify-between gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 text-[var(--imp-color-success)]" />
            <span>{actionNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-xs text-muted hover:text-body"
          >
            ×
          </button>
        </div>
      )}

      {/* Main Content */}
      {section === 'workspace' && (
        <div className="flex-1 min-h-0 flex overflow-hidden">

          {/* Center Canvas: Live Tandem Session Feed & Canonical UnifiedPromptComposer */}
          <div
            className="flex-1 min-w-0 min-h-0 flex flex-col bg-app relative"
            onDragOver={(e) => {
              if (!activeSession) return;
              if (e.dataTransfer?.types?.includes('Files')) {
                e.preventDefault();
                setCoworkingDragOver(true);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setCoworkingDragOver(false);
              }
            }}
            onDrop={(e) => {
              if (!activeSession) return;
              if (e.dataTransfer?.files?.length) {
                e.preventDefault();
                setCoworkingDragOver(false);
                void handleAttachCoworkingFiles(e.dataTransfer.files);
              }
            }}
          >
            {coworkingDragOver && (
              <div
                data-testid="coworking-drop-overlay"
                className="pointer-events-none absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-[var(--imp-color-primary)] bg-app/88 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-center shadow-2xl"
              >
                <div className="text-sm font-semibold text-body">
                  {isRu ? 'Отпустите файлы для загрузки в коворкинг' : 'Drop files to attach in Coworking'}
                </div>
                <div className="text-xs text-muted">
                  {isRu ? 'Файлы загрузятся в Imperal File Bus с превью и прогрессом' : 'Files upload via Imperal File Bus with previews & progress'}
                </div>
              </div>
            )}
            {selectedProject ? (
              <ProjectSpace
                project={selectedProject}
                shares={shares}
                ownerLabel={ownerNickname || ownerEmail || (isRu ? 'Я' : 'Me')}
                isRu={isRu}
                onInvite={(grantee) => inviteToProject(selectedProject, grantee)}
              />
            ) : activeSession ? (
              <>
                <div className="px-4 py-2.5 border-b border-hair bg-panel/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <Bot className="h-4 w-4 text-primary shrink-0" />
                    <span className="text-xs font-semibold text-body truncate">
                      {activeSession.title || activeSession.id}
                    </span>
                    <DBadge
                      node={{
                        id: 'coworking-active-agent-badge',
                        type: 'Badge',
                        props: {
                          label: activeSession.status || 'active',
                          color: activeSession.status === 'running' ? 'green' : 'blue',
                          size: 'sm',
                          dot: true,
                        },
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setShareModalTarget({
                        resource_type: 'agent',
                        grantee: 'user',
                        resource_id: activeSession.id,
                        resource_label: activeSession.title || activeSession.id,
                        subtitle: activeSession.repo_key || undefined,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-hair bg-app text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors"
                  >
                    <UserPlus className="h-3.5 w-3.5 text-primary" />
                    <span>{isRu ? 'Поделиться агентом' : 'Share agent'}</span>
                  </button>
                </div>

                <div ref={feedScrollRef} className="flex-1 min-h-0 overflow-y-auto p-4">
                  <DMessageFeed node={feedNode} />
                  <div ref={feedEndRef} />
                </div>

                <UnifiedPromptComposer
                  mode="agent"
                  features={{
                    voice: true,
                    liveVoice: false,
                    attachments: true,
                    queueWhileRunning: true,
                    settingsPopover: true,
                  }}
                  value={coworkingDraft}
                  onChange={setCoworkingDraft}
                  onSubmit={() => void handleSendText(coworkingDraft)}
                  textareaRef={composerTextareaRef}
                  running={sending}
                  isRu={isRu}
                  testIdPrefix="coworking-composer"
                  fieldTestId="coworking-composer-field"
                  queueTestId="coworking-message-queue"
                  sendLabel={isRu ? 'Отправить' : 'Send'}
                  placeholder={
                    isRu
                      ? `Написать команде и агенту «${activeSession.title || activeSession.id}»...`
                      : `Message team & agent "${activeSession.title || activeSession.id}"...`
                  }
                  attachments={coworkingAttachments}
                  onRemoveAttachment={(id) =>
                    setCoworkingAttachments((prev) => prev.filter((item) => item.id !== id))
                  }
                  onRetryAttachment={handleRetryCoworkingAttachment}
                  onAttachFiles={(files) => void handleAttachCoworkingFiles(files)}
                  attachTitle={t('chat.attach_file')}
                  removeAttachmentTitle={t('chat.attach_remove')}
                  queue={coworkingQueue}
                  onRemoveQueued={(id) =>
                    setCoworkingQueue((prev) => prev.filter((item) => item.id !== id))
                  }
                  onClearQueue={() => setCoworkingQueue([])}
                  voice={{
                    recording: coworkingVoice.recording,
                    transcribing: coworkingVoice.transcribing,
                    elapsedSec: coworkingVoice.elapsedSec,
                    bands: coworkingVoice.bands,
                    autoSend: coworkingVoice.autoSend,
                    onToggleRecord: () => void coworkingVoice.toggleRecord(),
                    onFinishAndSend: () => void coworkingVoice.finishAndSend(),
                    onCancelRecord: coworkingVoice.cancelRecord,
                    onToggleAutoSend: coworkingVoice.toggleAutoSend,
                    recordTitle: t('chat.voice_record'),
                    stopTitle: t('chat.voice_stop'),
                    transcribingTitle: t('chat.voice_transcribing'),
                  }}
                  preferences={{
                    sendShortcut: coworkingVoice.sendShortcut,
                    onChangeSendShortcut: coworkingVoice.setSendShortcut,
                    ttsSpeed: coworkingVoice.ttsSpeed,
                    onChangeTtsSpeed: coworkingVoice.setTtsSpeed,
                  }}
                  bottomBarStart={
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted px-1">
                      <Users className="h-3 w-3 text-primary shrink-0" />
                      <span className="truncate max-w-[220px]">
                        {isRu
                          ? `Тандем: ${activeSession.title || activeSession.id}`
                          : `Tandem: ${activeSession.title || activeSession.id}`}
                      </span>
                    </span>
                  }
                />
              </>
            ) : (
              <div data-testid="coworking-project-start" className="flex-1 flex items-center justify-center p-6">
                {/* spec 2026-12-12 section 4: the project space starts here - a project, then people and agents */}
                <div className="w-full max-w-md flex flex-col gap-3 text-center">
                  <Users className="h-8 w-8 mx-auto text-primary" aria-hidden="true" />
                  <div className="text-base font-semibold text-body">
                    {isRu ? 'Проект для людей и агентов' : 'A project for people and agents'}
                  </div>
                  <div className="text-sm text-muted">
                    {isRu
                      ? 'Назови проект и позови людей и агентов: у всех появятся его чаты, файлы и лента.'
                      : 'Name a project and invite people and agents: everyone gets its chats, files and feed.'}
                  </div>
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void startProject();
                    }}
                  >
                    <input
                      data-testid="coworking-new-project-name"
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder={isRu ? 'Название проекта' : 'Project name'}
                      className="flex-1 min-w-0 rounded-lg border border-hair bg-app px-3 py-2 text-sm text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
                    />
                    <button
                      type="submit"
                      disabled={!newProjectName.trim() || creatingProject}
                      className="shrink-0 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                    >
                      {isRu ? 'Создать проект' : 'Create project'}
                    </button>
                  </form>
                  {projectStartError && <div className="text-xs text-red-400 text-left">{projectStartError}</div>}
                  <div className="flex items-center justify-center gap-2 text-xs">
                    {projects.length > 0 && (
                      <button
                        type="button"
                        onClick={() => inviteToProject(projects[0])}
                        className="rounded-lg border border-hair px-2.5 py-1.5 text-body hover:border-[var(--imp-color-primary)]/50"
                      >
                        {isRu ? `Пригласить в «${projects[0].name}»` : `Invite to “${projects[0].name}”`}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSection('shares')}
                      className="rounded-lg border border-hair px-2.5 py-1.5 text-muted hover:text-body"
                    >
                      {isRu ? 'Кто имеет доступ' : 'Who has access'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'shares' && (
        <div
          data-testid="coworking-share-center"
          className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 flex flex-col gap-4"
        >
          {/* Filters + Quick Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'all', label: isRu ? 'Все ресурсы' : 'All resources' },
                  { id: 'conversation', label: isRu ? 'История чатов' : 'Chat history' },
                  { id: 'project', label: isRu ? 'Проекты' : 'Projects' },
                  { id: 'agent', label: isRu ? 'Агенты' : 'Agents' },
                  { id: 'account', label: isRu ? 'Аккаунт' : 'Account' },
                ] as Array<{ id: 'all' | ShareResourceType; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setShareTypeFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                    shareTypeFilter === f.id
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-semibold'
                      : 'border-hair bg-panel text-muted hover:text-body'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: isRu ? 'Все' : 'All' },
                  { id: 'outgoing', label: isRu ? 'Я поделилась' : 'Shared by me' },
                  { id: 'incoming', label: isRu ? 'Со мной' : 'Shared with me' },
                ] as Array<{ id: 'all' | 'outgoing' | 'incoming'; label: string }>
              ).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setShareDirectionFilter(d.id)}
                  className={`px-2 py-1 rounded-lg text-xs border transition-colors ${
                    shareDirectionFilter === d.id
                      ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/12 text-body font-medium'
                      : 'border-hair bg-app text-muted hover:text-body'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          {filteredShares.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-hair bg-panel/40 p-8 text-center">
              <Share2 className="h-8 w-8 text-primary mx-auto mb-2 opacity-80" />
              <div className="text-sm font-semibold text-body">
                {isRu ? 'Пока нет общих доступов по этому фильтру' : 'No shared grants match this filter'}
              </div>
              <p className="text-xs text-muted mt-1 max-w-md mx-auto">
                {isRu
                  ? 'Поделись аккаунтом, агентом, проектом или чатом - с людьми и агентами, с нужными правами.'
                  : 'Share your account, an agent, a project or a chat - with people and agents, with the rights you choose.'}
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                <DButton
                  node={{
                    id: 'coworking-empty-share-account',
                    type: 'Button',
                    props: {
                      label: isRu ? 'Дать доступ к моему аккаунту' : 'Give access to my account',
                      variant: 'primary',
                      size: 'sm',
                      on_click: { action: 'call', function: 'share_account' },
                    },
                  }}
                  onAction={openAccountShare}
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              {filteredShares.map((share) => {
                const isIncoming = share.direction === 'incoming';
                return (
                  <div
                    key={share.id}
                    data-testid={`share-matrix-row-${share.id}`}
                    className="rounded-xl border border-hair bg-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="h-8 w-8 rounded-lg bg-app border border-hair flex items-center justify-center shrink-0">
                        {resourceIcon(share.resource_type)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-body truncate max-w-[240px]">
                            {share.resource_label || share.resource_id}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-app border border-hair text-2xs text-muted">
                            {resourceLabel(share.resource_type)}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-2xs text-muted">
                            {isIncoming ? (
                              <>
                                <ArrowDownLeft className="h-3 w-3 text-primary" />
                                <span>{isRu ? 'Входящий' : 'Incoming'}</span>
                              </>
                            ) : (
                              <>
                                <ArrowUpRight className="h-3 w-3 text-[var(--imp-color-success)]" />
                                <span>{isRu ? 'Исходящий' : 'Outgoing'}</span>
                              </>
                            )}
                          </span>
                        </div>
                        <div className="text-xs text-muted mt-0.5 flex items-center gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            {share.grantee_kind === 'agent' ? (
                              <Bot className="h-3 w-3 text-primary" />
                            ) : (
                              <User className="h-3 w-3 text-primary" />
                            )}
                            <span className="font-medium text-body">
                              {share.grantee_label || share.grantee_id}
                            </span>
                          </span>
                          <ShareStatusBadge status={share.status} isRu={isRu} />
                          {share.expires_at && (
                            <span className="inline-flex items-center gap-0.5 text-2xs">
                              <Clock className="h-2.5 w-2.5" />
                              {new Date(share.expires_at).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={share.right}
                        disabled={isIncoming || busyShareId === share.id}
                        onChange={(e) =>
                          void handleInlineRightChange(share, e.target.value as ShareRight)
                        }
                        className="rounded-lg border border-hair bg-app px-2 py-1 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)] disabled:opacity-60"
                      >
                        <option value="view">{t('coworking.right_view')}</option>
                        <option value="work">{t('coworking.right_work')}</option>
                        <option value="decide">{t('coworking.right_decide')}</option>
                        <option value="manage">{t('coworking.right_manage')}</option>
                      </select>

                      {/* a share to me that waits: I accept or decline it here (owner 12-12) */}
                      {isIncoming && (share.status || '').toLowerCase() === 'pending' && (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busyShareId === share.id}
                            onClick={() => void answerIncoming(share, 'accept')}
                            className="rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                            title={isRu ? 'Принять доступ - ресурс появится у тебя' : 'Accept the access - it appears in your space'}
                          >
                            {isRu ? 'Принять' : 'Accept'}
                          </button>
                          <DangerButton
                            disabled={busyShareId === share.id}
                            onConfirm={() => void answerIncoming(share, 'decline')}
                            title={isRu ? 'Отклонить доступ' : 'Decline the access'}
                            question={isRu ? 'Отклонить этот доступ?' : 'Decline this access?'}
                            confirmLabel={isRu ? 'Да, отклонить' : 'Yes, decline'}
                          />
                        </span>
                      )}
                      {!isIncoming && (
                        <DangerButton
                          disabled={busyShareId === share.id}
                          onConfirm={() => void handleInlineRevoke(share)}
                          title={isRu ? 'Отозвать доступ' : 'Revoke access'}
                          question={isRu ? `Отозвать доступ у ${share.grantee_label || share.grantee_id}?` : `Revoke access for ${share.grantee_label || share.grantee_id}?`}
                          confirmLabel={isRu ? 'Да, отозвать' : 'Yes, revoke'}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {section === 'projects' && (
        <div
          data-testid="coworking-projects-section"
          className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 flex flex-col gap-5"
        >
          {/* Account Granular Sharing Card */}
          <section className="rounded-2xl border border-hair bg-panel p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/30 flex items-center justify-center text-primary">
                  <Shield className="h-4.5 w-4.5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-body">
                    {isRu ? 'Гранулярный доступ к аккаунту Imperal' : 'Granular Imperal Account Access'}
                  </div>
                  <div className="text-xs text-muted">
                    {ownerEmail || ownerNickname || 'Imperal Account'} ·{' '}
                    {isRu
                      ? `активных доступов: ${accountShares.length}`
                      : `${accountShares.length} active grants`}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={openAccountShare}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/10 text-primary text-xs font-semibold hover:bg-[var(--imp-color-primary)]/18 transition-colors"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>{isRu ? 'Делегировать доступ' : 'Delegate access'}</span>
              </button>
            </div>

            {agencies.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                <span className="text-xs text-muted inline-flex items-center gap-1">
                  <Building2 className="h-3 w-3 text-primary" />
                  <span>{isRu ? 'Организации / Агентства:' : 'Agencies:'}</span>
                </span>
                {agencies.map((a) => (
                  <span
                    key={a.agency_id}
                    className="px-2 py-0.5 rounded-md border border-hair bg-app text-xs text-body"
                  >
                    {a.display_name || a.agency_id}
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* Projects Grid with People & Agent Invitations */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle flex items-center gap-1.5">
                <Folder className="h-3.5 w-3.5 text-primary" />
                <span>{isRu ? 'Проекты (люди и агенты)' : 'Projects (people & agents)'}</span>
              </h2>
              <span className="text-xs font-mono text-muted">{projects.length}</span>
            </div>

            {projects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-hair p-5 text-xs text-muted text-center">
                {isRu
                  ? 'Создайте проект в левой панели «Разговор», чтобы приглашать в него участников команды и агентов.'
                  : 'Create a project in the Chat sidebar to invite teammates and agents into it.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {projects.map((proj) => {
                  const projShares = sharesCountByResource('project', proj.id);
                  return (
                    <div
                      key={proj.id}
                      data-testid={`coworking-project-card-${proj.id}`}
                      className="rounded-xl border border-hair bg-panel p-3.5 flex flex-col gap-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <Folder className="h-4 w-4 text-primary shrink-0" />
                            <span className="text-xs font-semibold text-body truncate">
                              {proj.name}
                            </span>
                            {(proj.shared || projShares.length > 0) && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--imp-color-primary)]/12 text-2xs font-medium text-primary">
                                <Users className="h-2.5 w-2.5" />
                                <span>Shared · {Math.max(projShares.length, proj.member_count ? proj.member_count - 1 : 0)}</span>
                              </span>
                            )}
                          </div>
                          {proj.description && (
                            <p className="text-xs text-muted mt-0.5 line-clamp-2">
                              {proj.description}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          data-testid={`coworking-share-project-btn-${proj.id}`}
                          onClick={() =>
                            setShareModalTarget({
                              resource_type: 'project',
                              resource_id: proj.id,
                              resource_label: proj.name,
                              subtitle: isRu
                                ? 'Пригласите коллег и агентов в проект'
                                : 'Invite teammates and agents into this project',
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hair bg-app text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors shrink-0"
                        >
                          <Share2 className="h-3 w-3 text-primary" />
                          <span>{isRu ? 'Поделиться' : 'Share'}</span>
                        </button>
                      </div>

                      {projShares.length > 0 && (
                        <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-hair/60">
                          {projShares.map((s) => (
                            <span
                              key={s.id}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-hair bg-app text-2xs text-body"
                            >
                              {s.grantee_kind === 'agent' ? (
                                <Bot className="h-2.5 w-2.5 text-primary" />
                              ) : (
                                <User className="h-2.5 w-2.5 text-primary" />
                              )}
                              <span>{s.grantee_label || s.grantee_id}</span>
                              <span className="text-muted">({s.right})</span>
                              <ShareStatusBadge status={s.status} isRu={isRu} />
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="text-xs text-muted flex items-center gap-1.5">
            <Globe className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>
              {isRu
                ? 'Все права централизованы в Imperal Cloud (Tenant Vault) и едины для Desktop, iOS и веб-панели.'
                : 'All access grants are centralized in Imperal Cloud (Tenant Vault) across Desktop, iOS, and Web Panel.'}
            </span>
          </div>
        </div>
      )}

      </div>

      <ShareModal
        open={Boolean(shareModalTarget)}
        target={shareModalTarget}
        shares={shares}
        syncMode={sharesSyncMode}
        syncError={sharesSyncError}
        agencies={agencies}
        roles={roles}
        availableAgents={availableAgents}
        onClose={() => setShareModalTarget(null)}
        onShareCreated={handleShareCreated}
        onShareUpdated={handleShareUpdated}
        onShareDeleted={handleShareDeleted}
      />
    </div>
  );
};
