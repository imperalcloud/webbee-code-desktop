import { HiveCell } from '../../components/HiveResidents';
import React, { useEffect, useState } from 'react';
import { Bot, FolderOpen, MessageSquare, UserPlus, Users } from 'lucide-react';
import { ProjectFiles } from './ProjectFiles';
import { ShareStatusBadge } from '../../components/ShareStatusBadge';
import type { CloudShareRecord, ConversationInfo } from '../../types';
import { invokeCommand } from '../../lib/bridge';
import { isPreviewRuntime } from '../../lib/ui-helpers';
import { ConversationsView } from '../conversations/ConversationsView';
import { useOptionalDesktopShell } from '../../components/DesktopShellContext';
import { loadConversationProjectMap, type ChatProject } from '../conversations/chatProjectsStore';

type Tab = 'chats' | 'members' | 'files';

const RIGHT_LABEL: Record<string, { ru: string; en: string }> = {
  view: { ru: 'смотрит', en: 'view' },
  comment: { ru: 'комментирует', en: 'comment' },
  edit: { ru: 'редактирует', en: 'edit' },
  admin: { ru: 'управляет', en: 'admin' },
  owner: { ru: 'владелец', en: 'owner' },
};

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

  const live = shares.filter(
    (s) => s.resource_type === 'project' && s.resource_id === project.id && s.status !== 'revoked' && s.status !== 'expired'
  );
  const people = live.filter((s) => s.grantee_kind !== 'agent');
  const agents = live.filter((s) => s.grantee_kind === 'agent');
  const q = filter.trim().toLowerCase();
  const match = (label: string) => !q || label.toLowerCase().includes(q);
  const label = (s: CloudShareRecord) => s.grantee_label || s.grantee_id;
  const right = (r: string) => RIGHT_LABEL[r]?.[isRu ? 'ru' : 'en'] ?? r;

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
          title={isRu ? `В проекте: ${people.length + 1} чел. и ${agents.length} агент.` : `In the project: ${people.length + 1} people and ${agents.length} agents`}
        >
          <HiveCell resident={{ id: 'owner', name: ownerLabel, kind: 'person', state: 'idle' }} size={22} />
          {people.slice(0, 4).map((m) => (
            <HiveCell key={m.id} resident={{ id: m.id, name: label(m), kind: 'person', state: 'idle' }} size={22} />
          ))}
          {agents.slice(0, 3).map((m) => (
            <HiveCell key={m.id} resident={{ id: m.id, name: label(m), kind: 'agent', state: 'idle' }} size={22} />
          ))}
        </button>
        <button
          type="button"
          data-testid="project-invite-btn"
          onClick={() => onInvite()}
          disabled={project.pending_cloud}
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
            <div className="flex items-center gap-3 rounded-xl border border-hair bg-app/70 px-3 py-2">
              <HiveCell resident={{ id: 'owner', name: ownerLabel, kind: 'person', state: 'idle' }} size={28} />
              <span className="text-sm text-body truncate flex-1">{ownerLabel}</span>
              <span className="text-xs text-muted">{right('owner')}</span>
            </div>
            {[...people, ...agents].filter((m) => match(label(m))).map((m) => (
              <div key={m.id} className="flex items-center gap-3 rounded-xl border border-hair bg-app/70 px-3 py-2">
                <HiveCell resident={{ id: m.id, name: label(m), kind: m.grantee_kind === 'agent' ? 'agent' : 'person', state: 'idle' }} size={28} />
                <span className="text-sm text-body truncate flex-1">{label(m)}</span>
                <ShareStatusBadge status={m.status} isRu={isRu} />
                <span className="text-xs text-muted">{right(m.right)}</span>
              </div>
            ))}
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
          </div>
        </div>
      )}
    </div>
  );
};
