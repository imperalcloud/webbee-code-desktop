import React, { useState } from 'react';
import { KitButton } from '@imperal/ui-kit/shell';
import { DBadge, DEmpty, DTabs, DText, Grid, type UIAction, type UINode } from '@imperal/ui-kit';
import { HiveCell } from '@imperal/ui-kit/work';
import { Button } from '@imperal/ui-kit/controls';
import { Folder, FolderOpen, PanelLeftClose, PanelLeftOpen, UserPlus } from 'lucide-react';
import { WorkspaceBreadcrumb } from '../../components/WorkspaceBreadcrumb';
import { ProjectFiles } from '../coworking/ProjectFiles';
import { roleLabel, useProjectMembers, type ProjectMember } from '../coworking/projectMembers';
import { formatIsoShort } from '../../lib/ui-helpers';
import type { ChatProject } from './chatProjectsStore';
import { tx, txCount } from '../../lib/i18n';

type Tab = 'overview' | 'chats' | 'members' | 'files';

interface ProjectChat {
  id: string;
  title?: string;
  updated_at?: string;
}

/**
 * A project opened from the Chats sidebar is a whole co-working space at once (owner 12-16: "pressing the project's
 * folder turns the view into a full coworking - and a beautiful one"): who is in it, its chats, its files and the
 * two things to do (invite, start a chat). One header, the kit's tabs, the kit's cards, buttons and badges.
 * The members come from the cloud's one door (useProjectMembers), the same list Coworking shows.
 */
export const ProjectHome: React.FC<{
  project: ChatProject;
  chats: ProjectChat[];
  /** changes when a share is added, so the member list follows */
  sharesVersion: unknown;
  onOpenChat: (chatId: string) => void;
  onNewChat: () => void;
  onInvite: () => void;
  onAddAgent: () => void;
  /** close the project: back to all chats and agents (owner 12-16: a cross at the top right) */
  onClose: () => void;
  onOpenDrawer?: () => void;
  leftSidebarCollapsed?: boolean;
  onToggleLeftSidebar?: () => void;
  /** what can be added to the project: the chats and the agents in no project */
  addableChats: ProjectChat[];
  addableAgents: Array<{ id: string; name: string }>;
  onAddChat: (chatId: string) => void;
  onAddAgentById: (agentId: string) => void;
}> = ({
  project,
  chats,
  sharesVersion,
  onOpenChat,
  onNewChat: _onNewChat,
  onInvite,
  onAddAgent,
  onClose,
  onOpenDrawer,
  leftSidebarCollapsed = false,
  onToggleLeftSidebar,
  addableChats,
  addableAgents,
  onAddChat,
  onAddAgentById,
}) => {
  const [tab, setTab] = useState<Tab>('overview');
  const roster = useProjectMembers(project.id, sharesVersion);
  const members = roster?.members ?? [];
  const people = members.filter((m) => m.kind !== 'agent');
  const agents = members.filter((m) => m.kind === 'agent');
  const canInvite = !project.pending_cloud && (!roster || roster.myRole === 'owner' || roster.myRole === 'manager');
  const role = roleLabel;

  const words = {
    overview: tx('projectHome.overview'),
    chats: tx('projectHome.chats'),
    members: tx('projectHome.members'),
    files: tx('projectHome.files'),
  };
  const summary = [
    txCount('projectHome.count_people', people.length),
    txCount('projectHome.count_agents', agents.length),
    txCount('projectHome.count_chats', chats.length),
  ].join(' · ');

  // the kit renders cards from nodes; a click on a chat card comes back here as an action
  const onAction = (a: UIAction) => {
    if (a.function === 'open_chat' && typeof a.params?.id === 'string') onOpenChat(a.params.id);
  };
  const chatCard = (c: ProjectChat): UINode => ({
    id: `project-chat-${c.id}`,
    type: 'card',
    props: {
      title: c.title?.trim() || (tx('projectHome.untitled')),
      subtitle: c.updated_at ? formatIsoShort(c.updated_at) : undefined,
      on_click: { action: 'call', function: 'open_chat', params: { id: c.id } },
    },
  });

  const memberRow = (m: ProjectMember, i: number) => (
    <div key={`${m.share_id ?? 'owner'}:${i}`} className="flex items-center gap-3 py-1.5">
      <HiveCell resident={{ id: `${m.kind}${i}${m.label}`, name: m.label, kind: m.kind === 'agent' ? 'agent' : 'person', state: 'idle' }} size={28} />
      <span className="flex-1 min-w-0 truncate text-sm text-body">
        {m.label}
        {m.is_you && <span className="ml-1.5 text-2xs text-subtle">{tx('projectHome.you')}</span>}
      </span>
      {m.status === 'pending' && (
        <DBadge node={{ id: `m-pending-${i}`, type: 'badge', props: { label: tx('projectHome.invited'), color: 'yellow' } }} />
      )}
      <DBadge node={{ id: `m-role-${i}`, type: 'badge', props: { label: role(m.role), color: m.kind === 'agent' ? 'purple' : 'gray' } }} />
    </div>
  );

  const membersBlock = (limit?: number) => {
    if (roster?.error) {
      return <DEmpty node={{ id: 'project-members-error', type: 'empty', props: { message: (tx('projectHome.could_not_load_the_members')) + roster.error, icon: 'Users' } }} />;
    }
    const shown = typeof limit === 'number' ? members.slice(0, limit) : members;
    return (
      <div className="flex flex-col divide-y divide-hair">
        {shown.map(memberRow)}
        {typeof limit === 'number' && members.length > limit && (
          <Button variant="link" size="xs" onClick={() => setTab('members')} className="mt-2 justify-start text-left">
            {tx('projectHome.all_members', { membersCount: members.length })}
          </Button>
        )}
      </div>
    );
  };

  const chatsBlock = (limit?: number) =>
    chats.length === 0 ? (
      <DEmpty
        node={{ id: 'project-chats-empty', type: 'empty', props: { message: tx('projectHome.no_chats_in_this_project'), icon: 'MessageSquare' } }}
      />
    ) : (
      <Grid
        node={{ id: 'project-chats-grid', type: 'grid', props: { columns: '2', gap: '3', children: (typeof limit === 'number' ? chats.slice(0, limit) : chats).map(chatCard) } }}
        onAction={onAction}
      />
    );

  return (
    <div data-testid="project-home" className="flex flex-col min-h-full">
      <div
        data-testid="project-home-topbar"
        className="sticky top-0 z-20 min-h-14 px-3 sm:px-4 py-2 chat-dynamic-header flex flex-wrap items-center justify-between gap-2 shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          {onOpenDrawer && (
            <Button
              onClick={onOpenDrawer}
              size="xs"
              className="lg:hidden"
              aria-label={tx('conversationsView.projects')}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
          )}
          {onToggleLeftSidebar && (
            <Button
              size="xs"
              variant="ghost"
              data-testid="project-left-sidebar-toggle"
              aria-pressed={!leftSidebarCollapsed}
              onClick={onToggleLeftSidebar}
              className="hidden lg:inline-flex"
              title={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
              aria-label={leftSidebarCollapsed ? tx('sidebar.expand_sidebar') : tx('sidebar.collapse_sidebar')}
            >
              {leftSidebarCollapsed ? (
                <PanelLeftOpen className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <PanelLeftClose className="h-3.5 w-3.5 shrink-0" />
              )}
            </Button>
          )}
          <WorkspaceBreadcrumb
            testId="project-home-breadcrumb"
            ancestors={[
              {
                id: 'projects',
                label: tx('conversationsView.projects'),
                icon: <Folder className="h-3 w-3" />,
                onClick: onClose,
              },
            ]}
            currentLabel={project.name}
            currentIcon={<FolderOpen className="h-3.5 w-3.5" />}
          />
          {project.pending_cloud && (
            <DBadge node={{ id: 'project-local', type: 'badge', props: { label: tx('projectHome.this_device_only'), color: 'yellow' } }} />
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="project-home-summary hidden md:inline text-2xs text-muted truncate">
            {summary}
          </span>
          {canInvite && (
            <Button
              size="xs"
              data-testid="project-invite"
              onClick={onInvite}
              leading={<UserPlus className="h-3.5 w-3.5" />}
            >
              <span>{tx('projectHome.invite')}</span>
            </Button>
          )}
        </div>
      </div>

      <div className="px-5 pt-3">
        <DTabs
          node={{
            id: `project-tabs-${project.id}`,
            type: 'tabs',
            props: {
              active_tab: tab,
              on_change: { action: 'call', function: 'project_tab' },
              tabs: [
                { id: 'overview', label: words.overview },
                { id: 'chats', label: words.chats, badge: chats.length || undefined },
                { id: 'members', label: words.members, badge: members.length || undefined },
                { id: 'files', label: words.files },
              ],
            },
          }}
          onAction={(a: UIAction) => {
            const next = a.params?.tab_id;
            if (next === 'overview' || next === 'chats' || next === 'members' || next === 'files') setTab(next);
          }}
        />
      </div>

      <div className="flex-1 min-h-0 px-5 py-4">
        {tab === 'overview' && (
          <div className="mx-auto max-w-5xl grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <section className="flex flex-col gap-3 min-w-0">
              <DText node={{ id: 'project-overview-chats', type: 'text', props: { content: tx('projectHome.recent_chats'), variant: 'subheading' } }} />
              {chatsBlock(6)}
            </section>
            <section className="flex flex-col gap-3 min-w-0">
              <DText node={{ id: 'project-overview-members', type: 'text', props: { content: tx('projectHome.who_is_in'), variant: 'subheading' } }} />
              {membersBlock(6)}
              {canInvite && (
                <KitButton id="project-add-agent" label={tx('projectHome.add_an_agent')} icon="Bot" variant="ghost" onPress={onAddAgent} />
              )}
            </section>
            {/* what is in no project yet, one click to bring it in (owner 12-16: the unassigned agents and chats in the
                centre, not in the sidebar, while you are in a project) */}
            {(addableAgents.length > 0 || addableChats.length > 0) && (
              <section data-testid="project-addable" className="lg:col-span-2 flex flex-col gap-3 pt-2 border-t divide-hairline">
                <DText node={{ id: 'project-addable-title', type: 'text', props: { content: tx('projectHome.can_be_added_to_the'), variant: 'subheading' } }} />
                <div className="grid gap-6 lg:grid-cols-2">
                  <div className="flex flex-col gap-1 min-w-0">
                    <DText node={{ id: 'project-addable-agents', type: 'text', props: { content: tx('projectHome.unassigned_agents', { addableAgentsCount: addableAgents.length }), variant: 'caption' } }} />
                    {addableAgents.length === 0 ? (
                      <span className="text-xs text-subtle py-1">{tx('projectHome.every_agent_is_in_a')}</span>
                    ) : (
                      addableAgents.map((a) => (
                        <div key={a.id} className="flex items-center gap-2 py-1">
                          <HiveCell resident={{ id: a.id, name: a.name, kind: 'agent', state: 'idle' }} size={22} />
                          <span className="flex-1 min-w-0 truncate text-sm text-body">{a.name}</span>
                          {canInvite && (
                            <KitButton id={`project-addable-agent-${a.id}`} label={tx('projectHome.add')} icon="Plus" variant="ghost" onPress={() => onAddAgentById(a.id)} />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                  <div className="flex flex-col gap-1 min-w-0">
                    <DText node={{ id: 'project-addable-chats', type: 'text', props: { content: tx('projectHome.unassigned_chats', { addableChatsCount: addableChats.length }), variant: 'caption' } }} />
                    {addableChats.length === 0 ? (
                      <span className="text-xs text-subtle py-1">{tx('projectHome.every_chat_is_in_a')}</span>
                    ) : (
                      addableChats.slice(0, 12).map((c) => (
                        <div key={c.id} className="flex items-center gap-2 py-1">
                          <span className="flex-1 min-w-0 truncate text-sm text-body">{c.title?.trim() || (tx('projectHome.untitled'))}</span>
                          {c.updated_at && <span className="shrink-0 text-2xs text-subtle">{formatIsoShort(c.updated_at)}</span>}
                          <KitButton id={`project-addable-chat-${c.id}`} label={tx('projectHome.add')} icon="Plus" variant="ghost" onPress={() => onAddChat(c.id)} />
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
        {tab === 'chats' && <div className="mx-auto max-w-5xl">{chatsBlock()}</div>}
        {tab === 'members' && (
          <div className="mx-auto max-w-2xl flex flex-col gap-3">
            {membersBlock()}
            {canInvite && (
              <div className="flex gap-2">
                <KitButton id="project-invite-person" label={tx('projectHome.invite_a_person')} icon="UserPlus" variant="primary" onPress={onInvite} />
                <KitButton id="project-invite-agent" label={tx('projectHome.add_an_agent')} icon="Bot" onPress={onAddAgent} />
              </div>
            )}
          </div>
        )}
        {tab === 'files' && (
          <div className="flex min-h-[24rem]">
            <ProjectFiles projectId={project.id} projectName={project.name} disabled={project.pending_cloud} />
          </div>
        )}
      </div>
    </div>
  );
};
