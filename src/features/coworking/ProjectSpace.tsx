import { HiveCell } from '../../components/HiveResidents';
import React, { useEffect, useState } from 'react';
import { Bot, FolderOpen, MessageSquare, UserPlus, Users } from 'lucide-react';
import { ProjectFiles } from './ProjectFiles';
import { ShareStatusBadge } from '../../components/ShareStatusBadge';
import type { CloudShareRecord, ConversationInfo } from '../../types';
import { api } from '../../lib/api';
import { invokeCommand } from '../../lib/bridge';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { ConversationsView } from '../conversations/ConversationsView';
import { useOptionalDesktopShell } from '../../components/DesktopShellContext';
import { loadConversationProjectMap, type ChatProject } from '../conversations/chatProjectsStore';

type Tab = 'chats' | 'members' | 'files';

const ROLE_LABEL: Record<string, { ru: string; en: string }> = {
  owner: { ru: 'владелец', en: 'owner' },
  viewer: { ru: 'смотрит', en: 'views' },
  editor: { ru: 'работает', en: 'works' },
  decider: { ru: 'решает', en: 'decides' },
  manager: { ru: 'управляет', en: 'manages' },
};

/** One member of a project, as the cloud says it (GET /v1/chat/projects/{id}/members) */
interface ProjectMember {
  share_id: string | null;
  kind: 'user' | 'agent';
  label: string;
  role: string;
  status: 'active' | 'pending' | string;
  is_you: boolean;
}

/**
 * Who is in the project - the cloud's one door (owner 12-14: a recipient saw himself as the founder; the desktop
 * built the list from shares on its own). The owner first, each with a role and a status, the caller marked; pending
 * invitations only for the owner and managers. `refresh` changes when a share is added, so the list follows.
 */
function useProjectMembers(projectId: string, refresh: unknown) {
  const [state, setState] = useState<{ members: ProjectMember[]; myRole: string; error: string | null } | null>(null);
  useEffect(() => {
    if (isPreviewRuntime()) return;
    let on = true;
    api
      .gateway<{ my_role?: string; members?: ProjectMember[] }>(`/v1/chat/projects/${encodeURIComponent(projectId)}/members`, {
        method: 'GET',
        silent: true,
      })
      .then((r) => on && setState({ members: Array.isArray(r?.members) ? r.members : [], myRole: String(r?.my_role || ''), error: null }))
      .catch((e) => on && setState({ members: [], myRole: '', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      on = false;
    };
  }, [projectId, refresh]);
  return state;
}

/**
 * One project's shared space in Coworking (owner 12-12: "место, где очень удобно работать совместно над проектами -
 * маленькая или большая команда"): who is in it (people and agents together), its chats, and one Invite.
 * People and agents come from the project's shares; chats from the cloud list by project.
 */
export const ProjectSpace: React.FC<{
  project: ChatProject;
  shares: CloudShareRecord[];
  ownerLabel: string;
  isRu: boolean;
  onInvite: (grantee?: 'user' | 'agent') => void;
}> = ({ project, shares, ownerLabel, isRu, onInvite }) => {
  const shell = useOptionalDesktopShell();
  const [tab, setTab] = useState<Tab>('chats');
  const [chats, setChats] = useState<ConversationInfo[]>([]);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (isPreviewRuntime()) return;
    (async () => {
      try {
        const raw = await invokeCommand<{ conversations?: ConversationInfo[]; rooms?: Array<{ conversations?: ConversationInfo[] }> } | Array<{ conversations?: ConversationInfo[] }>>(
          'list_rooms_and_conversations'
        );
        const list = Array.isArray(raw) ? raw.flatMap((r) => r.conversations || []) : raw?.conversations || [];
        const localMap = loadConversationProjectMap();
        const seen = new Set<string>();
        const mine = list
          .filter((c) => c?.id && (c.project_id === project.id || localMap[c.id] === project.id))
          .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
          .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
        if (!cancelled) setChats(mine);
      } catch {
        // the count stays; the chat view below shows its own errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  const roster = useProjectMembers(project.id, shares.length);
  const members = roster?.members ?? [];
  const people = members.filter((m) => m.kind !== 'agent');
  const agents = members.filter((m) => m.kind === 'agent');
  // only the owner and managers invite (the cloud says the caller's role)
  const canInvite = !roster || roster.myRole === 'owner' || roster.myRole === 'manager';
  const q = filter.trim().toLowerCase();
  const match = (label: string) => !q || label.toLowerCase().includes(q);
  const role = (r: string) => ROLE_LABEL[r]?.[isRu ? 'ru' : 'en'] ?? r;
  void ownerLabel;

  // three views of one project (owner 12-14): the conversation, who is in it, its files - no counters
  const tabs: Array<{ id: Tab; text: string; icon: React.ReactNode }> = [
    { id: 'chats', text: isRu ? 'Разговор' : 'Conversation', icon: <MessageSquare className="h-3.5 w-3.5" /> },
    { id: 'members', text: isRu ? 'Участники' : 'Members', icon: <Users className="h-3.5 w-3.5" /> },
    { id: 'files', text: isRu ? 'Файлы' : 'Files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
  ];
  void chats;

  return (
    <div data-testid="coworking-project-space" className="flex-1 min-h-0 flex flex-col">
      <div className="px-5 h-14 border-b border-hair flex items-center gap-3 min-w-0">
        <h2 className="text-[15px] font-semibold text-body truncate min-w-0">{project.name}</h2>
        {project.pending_cloud && (
          <span className="text-2xs rounded px-1.5 py-0.5 bg-amber-500/15 text-amber-400 shrink-0">
            {isRu ? 'только на этом устройстве' : 'this device only'}
          </span>
        )}
        {/* who works here: people and agents as the hive's cells (owner 12-14), then one Invite */}
        <button
          type="button"
          onClick={() => setTab('members')}
          className="flex items-center gap-0.5 shrink-0"
          title={isRu ? `В проекте: ${people.length} чел. и ${agents.length} агент.` : `In the project: ${people.length} people and ${agents.length} agents`}
        >
          {people.slice(0, 5).map((m, i) => (
            <HiveCell key={`p${i}`} resident={{ id: `p${i}${m.label}`, name: m.label, kind: 'person', state: 'idle' }} size={22} />
          ))}
          {agents.slice(0, 3).map((m, i) => (
            <HiveCell key={`a${i}`} resident={{ id: `a${i}${m.label}`, name: m.label, kind: 'agent', state: 'idle' }} size={22} />
          ))}
        </button>
        <button
          type="button"
          data-testid="project-invite-btn"
          onClick={() => onInvite()}
          disabled={project.pending_cloud || !canInvite}
          title={
            project.pending_cloud
              ? isRu ? 'Сначала проект должен попасть в облако' : 'The project must reach the cloud first'
              : isRu ? 'Позвать в проект человека или агента' : 'Invite a person or an agent to this project'
          }
          className="h-7 inline-flex items-center gap-1 rounded-lg border border-hair px-2.5 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50 shrink-0"
        >
          <UserPlus className="h-3.5 w-3.5 text-primary" />
          {isRu ? 'Пригласить' : 'Invite'}
        </button>
        <span className="flex-1" />
        <div className="flex items-center gap-0.5 rounded-lg border border-hair bg-panel p-0.5 shrink-0">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`project-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-colors ${
                tab === t.id ? 'bg-card text-body font-semibold' : 'text-muted hover:text-body'
              }`}
            >
              {t.icon}
              {t.text}
            </button>
          ))}
        </div>
      </div>

      {tab === 'chats' && (
        <div data-testid="project-chats" className="flex-1 min-h-0 flex">
          {/* the same chat view as the Chats page, showing this project only: everything chats can do, here */}
          <ConversationsView
            key={project.id}
            lockedChatProjectId={project.id}
            settings={shell?.settings}
            resolvedTheme={shell?.resolvedTheme}
            onUpdateSettings={shell?.onPatchSettings}
            onNavigate={shell?.setActiveNav}
            enableLocalCoding={false}
          />
        </div>
      )}

      {tab === 'files' && (
        <ProjectFiles projectId={project.id} projectName={project.name} isRu={isRu} disabled={project.pending_cloud} />
      )}

      {tab === 'members' && (
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          <div className="mx-auto max-w-2xl flex flex-col gap-1.5">
            {people.length + agents.length > 8 && (
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={isRu ? 'Найти участника' : 'Find a member'}
                className="mb-1 rounded-lg border border-hair bg-app px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
            )}
            {roster?.error && (
              <div className="rounded-xl border border-hair bg-app/70 px-3 py-2 text-xs text-muted">
                {isRu ? 'Не удалось загрузить участников: ' : 'Could not load the members: '}
                {roster.error}
              </div>
            )}
            {members.filter((m) => match(m.label)).map((m, i) => (
              <div key={`${m.share_id ?? 'owner'}:${i}`} className="flex items-center gap-3 rounded-xl border border-hair bg-app/70 px-3 py-2">
                <HiveCell resident={{ id: `${m.kind}${i}${m.label}`, name: m.label, kind: m.kind === 'agent' ? 'agent' : 'person', state: 'idle' }} size={28} />
                <span className="text-sm text-body truncate flex-1">
                  {m.label}
                  {m.is_you && <span className="ml-1.5 text-2xs text-subtle">{isRu ? '(ты)' : '(you)'}</span>}
                </span>
                {m.status === 'pending' ? (
                  <span className="text-2xs text-[var(--imp-status-wait-ink)]">{isRu ? 'приглашён, ждёт ответа' : 'invited, waiting'}</span>
                ) : (
                  <ShareStatusBadge status={m.status} isRu={isRu} />
                )}
                <span className="text-xs text-muted">{role(m.role)}</span>
              </div>
            ))}
            {canInvite && (
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => onInvite('user')}
                disabled={project.pending_cloud}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-[var(--imp-color-text-on-primary)] hover:opacity-90 disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {isRu ? 'Пригласить человека' : 'Invite a person'}
              </button>
              <button
                type="button"
                onClick={() => onInvite('agent')}
                disabled={project.pending_cloud}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-hair px-3 py-2 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-50"
              >
                <Bot className="h-3.5 w-3.5 text-primary" />
                {isRu ? 'Добавить агента' : 'Add an agent'}
              </button>
            </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
