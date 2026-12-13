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

type Tab = 'chats' | 'files' | 'people' | 'agents';

const RIGHT_LABEL: Record<string, { ru: string; en: string }> = {
  view: { ru: 'смотрит', en: 'view' },
  comment: { ru: 'комментирует', en: 'comment' },
  edit: { ru: 'редактирует', en: 'edit' },
  admin: { ru: 'управляет', en: 'admin' },
  owner: { ru: 'владелец', en: 'owner' },
};

function initials(label: string): string {
  const parts = label.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

function hue(label: string): string {
  let h = 0;
  for (const ch of label) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 50%)`;
}

const Avatar: React.FC<{ label: string; agent?: boolean; size?: number }> = ({ label, agent, size = 28 }) => (
  <span
    title={label}
    className={`inline-flex items-center justify-center text-white font-bold shrink-0 ring-2 ring-[var(--imp-color-bg-panel,#111)] ${
      agent ? 'rounded-lg' : 'rounded-full'
    }`}
    style={{ width: size, height: size, fontSize: size * 0.38, background: agent ? 'var(--imp-color-primary)' : hue(label) }}
  >
    {agent ? <Bot style={{ width: size * 0.55, height: size * 0.55 }} /> : initials(label)}
  </span>
);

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

  const tabs: Array<{ id: Tab; text: string; count: number; icon: React.ReactNode }> = [
    { id: 'chats', text: isRu ? 'Чаты проекта' : 'Project chats', count: chats.length, icon: <MessageSquare className="h-3.5 w-3.5" /> },
    { id: 'files', text: isRu ? 'Файлы проекта' : 'Project files', count: -1, icon: <FolderOpen className="h-3.5 w-3.5" /> },
    { id: 'people', text: isRu ? 'Люди в проекте' : 'People in project', count: people.length + 1, icon: <Users className="h-3.5 w-3.5" /> },
    { id: 'agents', text: isRu ? 'Агенты в проекте' : 'Agents in project', count: agents.length, icon: <Bot className="h-3.5 w-3.5" /> },
  ];

  return (
    <div data-testid="coworking-project-space" className="flex-1 min-h-0 flex flex-col">
      <div className="px-5 pt-4 pb-3 border-b border-hair flex flex-col gap-3">
        {/* name, then who is in it and how to invite - one quiet group (owner 12-12: "красиво, не наляписто") */}
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          <h2 className="text-lg font-semibold text-body truncate min-w-0">{project.name}</h2>
          {project.pending_cloud && (
            <span className="text-[10px] rounded px-1.5 py-0.5 bg-amber-500/15 text-amber-400 shrink-0">
              {isRu ? 'только на этом устройстве' : 'this device only'}
            </span>
          )}
          <div className="flex items-center gap-2 shrink-0">
            <div
              className="flex -space-x-1.5"
              aria-label={isRu ? 'Кто в проекте' : 'Who is in the project'}
              title={
                isRu
                  ? `В проекте: ${people.length + 1} чел. и ${agents.length} агент.`
                  : `In the project: ${people.length + 1} people and ${agents.length} agents`
              }
            >
              <Avatar label={ownerLabel} size={24} />
              {people.slice(0, 5).map((s) => (
                <Avatar key={s.id} label={label(s)} size={24} />
              ))}
              {agents.slice(0, 3).map((s) => (
                <Avatar key={s.id} label={label(s)} agent size={24} />
              ))}
              {people.length + agents.length > 8 && (
                <span className="h-6 min-w-6 px-1 rounded-full bg-card text-[10px] text-muted inline-flex items-center justify-center ring-2 ring-[var(--imp-color-bg-panel,#111)]">
                  +{people.length + agents.length - 8}
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="project-invite-btn"
              onClick={() => onInvite()}
              disabled={project.pending_cloud}
              title={
                project.pending_cloud
                  ? isRu ? 'Сначала проект должен попасть в облако' : 'The project must reach the cloud first'
                  : isRu ? 'Пригласить людей и агентов в этот проект' : 'Invite people and agents to this project'
              }
              className="h-6 inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--imp-color-primary)]/45 px-2.5 text-[11px] font-medium text-primary hover:bg-[var(--imp-color-primary)]/10 hover:border-solid transition-colors disabled:opacity-50"
            >
              <UserPlus className="h-3 w-3" />
              {isRu ? 'Пригласить в проект' : 'Invite to project'}
            </button>
          </div>
        </div>
        {project.description && <div className="text-xs text-muted truncate -mt-2">{project.description}</div>}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                data-testid={`project-tab-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                  tab === t.id ? 'bg-[var(--imp-color-primary)]/14 text-body font-semibold' : 'text-muted hover:text-body'
                }`}
              >
                {t.icon}
                {t.text}
                {t.count >= 0 && <span className="text-[10px] font-mono opacity-70">{t.count}</span>}
              </button>
            ))}
          </div>
          <input
            hidden={tab === 'chats' || tab === 'files'}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={tab === 'agents' ? (isRu ? 'Найти агента в этом проекте' : 'Find an agent in this project') : isRu ? 'Найти человека в этом проекте' : 'Find a person in this project'}
            className="w-48 rounded-lg border border-hair bg-app px-2.5 py-1 text-xs text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
          />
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

      <div className={`${tab === 'chats' || tab === 'files' ? 'hidden' : 'flex-1 min-h-0 overflow-y-auto p-4'}`}>
        {tab === 'people' && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2.5 rounded-xl border border-hair bg-app/70 px-3 py-2">
              <Avatar label={ownerLabel} />
              <span className="text-sm text-body truncate flex-1">{ownerLabel}</span>
              <span className="text-[11px] text-muted">{right('owner')}</span>
            </div>
            {people.filter((s) => match(label(s))).map((s) => (
              <div key={s.id} className="flex items-center gap-2.5 rounded-xl border border-hair bg-app/70 px-3 py-2">
                <Avatar label={label(s)} />
                <span className="text-sm text-body truncate flex-1">{label(s)}</span>
                <ShareStatusBadge status={s.status} isRu={isRu} />
                <span className="text-[11px] text-muted">{right(s.right)}</span>
              </div>
            ))}
            <button
              type="button"
              onClick={() => onInvite('user')}
              disabled={project.pending_cloud}
              className="self-start mt-1 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-hair px-3 py-1.5 text-xs text-muted hover:text-body disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {isRu ? 'Пригласить человека в этот проект' : 'Invite a person to this project'}
            </button>
          </div>
        )}

        {tab === 'agents' && (
          <div className="flex flex-col gap-1.5">
            {agents.filter((s) => match(label(s))).length === 0 ? (
              <div className="text-xs text-muted p-3">
                {isRu
                  ? 'Агентов в проекте пока нет. Позови облачного или локального агента - он увидит чаты и файлы проекта.'
                  : "No agents yet. Invite a cloud or local agent - it will see the project's chats and files."}
              </div>
            ) : (
              agents.filter((s) => match(label(s))).map((s) => (
                <div key={s.id} className="flex items-center gap-2.5 rounded-xl border border-hair bg-app/70 px-3 py-2">
                  <Avatar label={label(s)} agent />
                  <span className="text-sm text-body truncate flex-1">{label(s)}</span>
                  <ShareStatusBadge status={s.status} isRu={isRu} />
                  <span className="text-[11px] text-muted">{right(s.right)}</span>
                </div>
              ))
            )}
            <button
              type="button"
              onClick={() => onInvite('agent')}
              disabled={project.pending_cloud}
              className="self-start mt-1 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-hair px-3 py-1.5 text-xs text-muted hover:text-body disabled:opacity-50"
            >
              <Bot className="h-3.5 w-3.5" />
              {isRu ? 'Добавить агента в этот проект' : 'Add an agent to this project'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
