import React, { useEffect, useMemo, useState } from 'react';
import { Check, Eye, Loader2, Plus, Search, SlidersHorizontal, Wrench, X } from 'lucide-react';
import { HiveCell, type Resident } from '@imperal/ui-kit/work';
import { agentDisplayName, agentStateWord, agentWhatLine } from '@imperal/ui-kit/work';
import { IdChip } from '@imperal/ui-kit/work';
import { createCloudShare } from '../features/coworking/centralShareStore';
import type { CloudShareRecord, ShareRight } from '@imperal/ui-kit/work';
import type { CloudSharesSyncMode } from '../features/coworking/centralShareStore';
import {
  agentCloudId,
  isLocalOnlyAgentId,
  loadPersistedAgentSessions,
  type AgentSessionRuntimeState,
} from '../features/conversations/agentSessionsStore';
import { useLiveCenterOptional } from '../features/verification/LiveCenter';
import {
  classifyAgentLocation,
  isPersonalWebbeeChat,
  useLocalMachineContext,
  type LocalMachineContext,
  type RichLiveAgent,
} from '../lib/liveAgents';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';
import { Button, IconButton, Input, ListRow, RadioGroup } from '@imperal/ui-kit/controls';

export interface UseAllAgentsOptions {
  /** Live React state of Desktop local agent sessions (avoids stale localStorage reads). */
  localAgents?: readonly AgentSessionRuntimeState[];
  /** Live gateway agent sessions from LiveCenter / parent state. */
  liveAgents?: readonly RichLiveAgent[];
  /** Canonical machine context for deterministic Local vs Cloud/Other-Machine vs Shared classification. */
  localMachineCtx?: LocalMachineContext;
}

/** Every own agent of the person, one list for every screen: this computer's agents and the cloud/other-machine ones.
 * Uses React state when provided + unified `classifyAgentLocation` SSoT so local CLI/MCP agents stay under Local
 * and incoming shared agents are never offered as "your own agent" to re-share. */
export function useAllAgents(opts?: UseAllAgentsOptions): AgentChoice[] {
  const live = useLiveCenterOptional();
  // the words follow the language on screen
  const { locale } = useI18n();
  const localSessions = opts?.localAgents ?? loadPersistedAgentSessions();
  const liveList = (opts?.liveAgents ?? live?.agents ?? []) as readonly RichLiveAgent[];
  const localIdsForFallback = useMemo(() => {
    const ids: string[] = [];
    for (const s of localSessions) {
      if (s.id) ids.push(s.id);
      if (s.remoteSessionId) ids.push(s.remoteSessionId);
      if (s.activeRunId) ids.push(s.activeRunId);
      const cid = agentCloudId(s);
      if (cid) ids.push(cid);
    }
    return ids;
  }, [localSessions]);
  const fallbackMachineCtx = useLocalMachineContext(localIdsForFallback);
  const machineCtx = opts?.localMachineCtx ?? fallbackMachineCtx;

  return useMemo(() => {
    const out: AgentChoice[] = [];
    const seen = new Set<string>();
    const remember = (raw?: string | null) => {
      const t = (raw || '').trim();
      if (t) seen.add(t);
    };
    for (const a of localSessions) {
      const cloudId = agentCloudId(a);
      const id = cloudId || a.id;
      remember(a.id);
      remember(a.remoteSessionId);
      remember(a.activeRunId);
      remember(cloudId);
      const st = a.pendingConfirm ? 'wait' : a.running ? 'work' : 'idle';
      out.push({
        id,
        name: a.title || (tx('addAgentToProjectDialog.agent')),
        where: 'local',
        state: st,
        line: [a.project?.path ? `${tx('addAgentToProjectDialog.folder')} ${a.project.path.replace(/^\/Users\/[^/]+/, '~')}` : '', tx('addAgentToProjectDialog.on_this_computer')].filter(Boolean).join(' · '),
        stateWord: agentStateWord(st, undefined),
      });
    }
    const remote: AgentChoice[] = [];
    for (const g of liveList) {
      const gid = (g.id || '').trim();
      if (!gid || seen.has(gid) || isPersonalWebbeeChat(g)) continue;
      const loc = classifyAgentLocation(g, machineCtx);
      // Only your own agents can be invited into a project (shared_in agents belong to another owner).
      if (loc.isShared) continue;
      seen.add(gid);
      const st = g.state === 'work' || g.state === 'wait' || g.state === 'fail' ? g.state : 'idle';
      const where: AgentChoice['where'] = loc.isLocal ? 'local' : loc.category === 'mcp' ? 'mcp' : 'cloud';
      const choice: AgentChoice = {
        id: gid,
        name: (g.name || g.title || agentDisplayName(g) || gid).trim(),
        where,
        state: st,
        line:
          [
            loc.isLocal ? tx('addAgentToProjectDialog.on_this_computer') : loc.machineLabel ? `@${loc.machineLabel}` : '',
            agentWhatLine(g),
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
        stateWord: agentStateWord(st, g.moved_at || g.updatedAt),
        movedAt: g.moved_at || g.updatedAt || 0,
      };
      if (where === 'local') out.push(choice);
      else remote.push(choice);
    }
    // the ones at work and the freshest first
    const rank: Record<string, number> = { wait: 0, work: 1, fail: 2, idle: 3 };
    remote.sort((x, y) => rank[x.state] - rank[y.state] || (y.movedAt || 0) - (x.movedAt || 0));
    return [...out, ...remote];
  }, [localSessions, liveList, machineCtx, locale]);
}

export interface AgentChoice {
  id: string;
  name: string;
  where: 'local' | 'cloud' | 'mcp';
  state: Resident['state'];
  /** what it does and where - one line under the name */
  line?: string;
  /** its state in a word: working / waits for you / seen 3 h */
  stateWord?: string;
  movedAt?: number;
}

/**
 * "Add an agent to this project" (owner 12-14: a popup that is logical and obvious): pick one of YOUR agents - every
 * one of them, grouped by where it lives - choose what it may do (sees / works) and add. The grant is written by the
 * one share door (createCloudShare -> POST /v1/shares), the same as the Share window; exact rights and an expiry are
 * that window's job, one link away - no second logic.
 */
export const AddAgentToProjectDialog: React.FC<{
  open: boolean;
  project: { id: string; name: string; owner_id?: string | null } | null;
  alreadyIn: Set<string>;
  /** Live React state of Desktop local agents (so newly created/registered agents appear immediately). */
  localAgents?: readonly AgentSessionRuntimeState[];
  /** Live gateway agents from LiveCenter. */
  liveAgents?: readonly RichLiveAgent[];
  /** Canonical local machine context for Local vs Cloud vs Shared classification. */
  localMachineCtx?: LocalMachineContext;
  /** the agent already picked when the window opens (an agent dragged onto the project) */
  preselect?: string | null;
  onClose: () => void;
  onAdded: (share: CloudShareRecord, mode: CloudSharesSyncMode) => void;
  onAdvanced: () => void;
  /** "New agent in the project folder" first, above the search (owner 12-18: a person expects to make one, not to
   *  scroll a long list); left out where agents cannot be made (web) */
  onNewAgent?: () => void;
  /** an agent of this computer the cloud does not know yet (it has not worked once): it is put in the project here
   *  and its grant is written at its first turn (owner 12-18). True when it was taken that way. */
  joinLater?: (agentId: string, right: ShareRight) => boolean;
  /** the OTHER project an agent is in, or null (owner 12-18: one agent, one project at most - such an agent is
   *  shown with its project's name and cannot be picked) */
  projectOf?: (agentId: string) => { id: string; name: string } | null;
}> = ({
  open,
  project,
  alreadyIn,
  localAgents,
  liveAgents,
  localMachineCtx,
  preselect = null,
  onClose,
  onAdded,
  onAdvanced,
  onNewAgent,
  joinLater,
  projectOf,
}) => {
  const agents = useAllAgents({ localAgents, liveAgents, localMachineCtx });
  const [picked, setPicked] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [query, setQuery] = useState('');
  const [right, setRight] = useState<ShareRight>('work');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      const elsewhere = preselect ? projectOf?.(preselect) : null;
      setPicked(preselect && !alreadyIn.has(preselect) && !(elsewhere && elsewhere.id !== project?.id) ? preselect : null);
      setQuery('');
      setShowOld(false);
      setRight('work');
      setError(null);
    }
    // alreadyIn is a fresh Set each render: the pick is taken once, when the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselect]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !project) return null;

  const groups: Array<{ where: AgentChoice['where']; label: string }> = [
    { where: 'local', label: tx('addAgentToProjectDialog.on_this_computer_2') },
    { where: 'cloud', label: tx('addAgentToProjectDialog.in_the_cloud') },
    { where: 'mcp', label: tx('addAgentToProjectDialog.outside_agents_mcp') },
  ];

  // an idle cloud or MCP session not seen for a day is history, not a teammate to pick (owner 12-14: "Тут?",
  // "CONFIRM ...", "дальше" in the list) - it waits behind "show older"
  const DAY_MS = 24 * 3600 * 1000;
  const isOld = (a: AgentChoice) => {
    if (a.where === 'local' || a.state !== 'idle') return false;
    const ms = (a.movedAt || 0) > 1e12 ? a.movedAt || 0 : (a.movedAt || 0) * 1000;
    return !ms || Date.now() - ms > DAY_MS;
  };
  // short by default (owner 12-18: the long list confused): this computer's agents and the cloud's at work; outside
  // (MCP) sessions and old ones come with a search or "show all"
  const q = query.trim().toLowerCase();
  const matches = (a: AgentChoice) => !q || `${a.name} ${a.line || ''}`.toLowerCase().includes(q);
  const quiet = (a: AgentChoice) => !q && !showOld && (isOld(a) || a.where === 'mcp');
  const oldCount = q ? 0 : agents.filter((a) => isOld(a) || a.where === 'mcp').length;
  const shown = agents.filter((a) => matches(a) && (!quiet(a) || a.id === picked));
  const pickedAgent = agents.find((a) => a.id === picked) || null;

  const add = async () => {
    const agent = agents.find((a) => a.id === picked);
    if (!agent || busy) return;
    if (joinLater?.(agent.id, right)) {
      onClose();
      return;
    }
    if (isLocalOnlyAgentId(agent.id)) {
      setError(tx('conversationsView.agent_sync_required_for_share'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await createCloudShare({
        resource_type: 'project',
        resource_id: project.id,
        resource_label: project.name,
        grantee_kind: 'agent',
        grantee_id: agent.id,
        grantee_label: agent.name,
        right,
        ...(project.owner_id ? { owner_id: project.owner_id } : {}),
      });
      if (res.mode === 'error') {
        setError(res.error || (tx('addAgentToProjectDialog.the_cloud_did_not_take')));
        return;
      }
      onAdded(res.share, res.mode);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center scrim p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="add-agent-to-project"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-md surface-overlay border flex flex-col max-h-[80vh]"
      >
        <div className="px-5 pt-4 pb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-body">
              {tx('addAgentToProjectDialog.add_an_agent_to', { name: project.name })}
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {tx('addAgentToProjectDialog.the_agent_sees_the_project')}
            </div>
          </div>
          <IconButton label={tx('addAgentToProjectDialog.close')} icon={<X className="h-4 w-4" />} onClick={onClose} size="xs" />
        </div>

        {onNewAgent && (
          <div className="px-5 pb-3">
            <Button
              variant="primary"
              fullWidth
              data-testid="add-agent-new"
              leading={<Plus className="h-4 w-4" />}
              onClick={() => {
                onClose();
                onNewAgent();
              }}
            >
              {tx('addAgentToProjectDialog.new_agent_in_project_folder')}
            </Button>
          </div>
        )}
        <div className="px-5 pb-1.5 text-xs font-semibold text-body">
          {onNewAgent ? tx('addAgentToProjectDialog.or_add_existing') : tx('addAgentToProjectDialog.1_which_agent_to_add')}
        </div>
        <div className="px-5 pb-1">
          <Input
            size="sm"
            data-testid="add-agent-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx('addAgentToProjectDialog.search_agents')}
            aria-label={tx('addAgentToProjectDialog.search_agents')}
            leading={<Search className="h-3.5 w-3.5 text-muted" />}
          />
        </div>
        <div className="px-3 pb-2 overflow-y-auto flex flex-col gap-0.5">
          {agents.length === 0 && (
            <div className="px-2 py-4 text-center text-xs text-muted">
              {tx('addAgentToProjectDialog.you_have_no_agents_yet')}
            </div>
          )}
          {groups.map((g) => {
            const rows = shown.filter((a) => a.where === g.where);
            if (!rows.length) return null;
            return (
              <React.Fragment key={g.where}>
                <div className="mt-2 mb-0.5 px-2 text-2xs text-subtle">{g.label}</div>
                {rows.map((a) => {
                  const inAlready = alreadyIn.has(a.id);
                  const found = projectOf?.(a.id) ?? null;
                  const elsewhere = found && found.id !== project.id ? found : null;
                  const on = picked === a.id;
                  return (
                    <ListRow
                      key={a.id}
                      size="sm"
                      disabled={inAlready || Boolean(elsewhere)}
                      selected={on}
                      onClick={() => setPicked(a.id)}
                      leading={<HiveCell resident={{ id: a.id, name: a.name, kind: 'agent', state: a.state }} size={22} />}
                      /* who it is: its name, what it does and where; its state on the right */
                      title={<span title={elsewhere ? tx('addAgentToProjectDialog.in_other_project_hint', { name: elsewhere.name }) : a.id}>{a.name}</span>}
                      description={a.line || undefined}
                      meta={
                        <span className="shrink-0 flex flex-col items-end gap-0.5">
                          {inAlready ? (
                            <span className="text-2xs text-subtle">{tx('addAgentToProjectDialog.already_in')}</span>
                          ) : elsewhere ? (
                            <span className="text-2xs text-subtle" data-testid={`add-agent-elsewhere-${a.id}`}>
                              {tx('addAgentToProjectDialog.in_other_project', { name: elsewhere.name })}
                            </span>
                          ) : on ? (
                            <Check className="h-3.5 w-3.5 text-primary" />
                          ) : (
                            <span className={`text-2xs ${a.state === 'work' ? 'text-success' : a.state === 'wait' ? 'text-warning' : 'text-subtle'}`}>{a.stateWord}</span>
                          )}
                          {on && <IdChip id={a.id} />}
                        </span>
                      }
                    />
                  );
                })}
              </React.Fragment>
            );
          })}
          {oldCount > 0 && (
            <Button variant="link" size="xs" onClick={() => setShowOld((v) => !v)} className="mt-1 justify-start text-left text-muted">
              {showOld
                ? tx('addAgentToProjectDialog.hide_older_sessions')
                : tx('addAgentToProjectDialog.show_all_agents', { oldCount })}
            </Button>
          )}
        </div>

        <div className="px-5 pt-3 pb-4 border-t divide-hairline flex flex-col gap-2.5">
          <div className="text-xs font-semibold text-body">
            {pickedAgent
              ? tx('addAgentToProjectDialog.2_what_may_do_in', { name: pickedAgent.name })
              : tx('addAgentToProjectDialog.2_what_the_agent_may')}
          </div>
          {/* two plain choices, as radio rows: an icon, what it means in full words */}
          <RadioGroup
            options={(
              [
                ['view', Eye, tx('addAgentToProjectDialog.only_look'), tx('addAgentToProjectDialog.reads_the_project_s_chats')],
                ['work', Wrench, tx('addAgentToProjectDialog.work_together_with_everyone'), tx('addAgentToProjectDialog.writes_in_the_project_s')],
              ] as const
            ).map(([key, Icon, label, hint]) => ({
              value: key,
              label: (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
                  {label}
                </span>
              ),
              description: hint,
            }))}
            value={right}
            onValueChange={(v) => setRight(v as ShareRight)}
          />
          {error && <div className="text-xs text-danger">{error}</div>}
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="xs"
              onClick={onAdvanced}
              title={tx('addAgentToProjectDialog.the_decides_and_manages_rights')}
              className="text-muted"
              leading={<SlidersHorizontal className="h-3 w-3" />}
            >
              {tx('addAgentToProjectDialog.other_rights_and_expiry')}
            </Button>
            <span className="flex-1" />
            <Button variant="primary"
              data-testid="add-agent-confirm"
              disabled={!picked || busy}
              onClick={() => void add()}
              className="border text-sm"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {pickedAgent ? (tx('addAgentToProjectDialog.add_to_the_project')) : tx('addAgentToProjectDialog.pick_an_agent')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
