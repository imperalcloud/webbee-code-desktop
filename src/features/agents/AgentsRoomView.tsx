import { AgentAccessPanel } from '../../components/AgentAccessPanel';
import { SidebarSectionHeader, SidebarTop, sidebarIconButtonClass, sidebarSectionClass, useSectionOpen } from '../../components/SidebarSection';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { AgentReplyBox } from '../../components/AgentReplyBox';
import { IdChip } from '../../components/IdChip';
import { OPEN_AGENTS_TARGET_EVENT, takePendingAgentsTarget, type AgentsTarget } from '../../lib/agentsNavigation';
import {
  AlertTriangle,
  RefreshCw,
  LayoutGrid,
  Network,
  Plus,
  ArrowRight,
  Layers,
  Pencil,
  Check,
  X,
  FolderGit2,
  Terminal,
  Globe,
  Send as SendIcon,
  Clock,
  Sparkles,
  PanelLeft,
  Users,
  Activity,
  GitBranch,
} from 'lucide-react';
import {
  DCanvas,
  DAgentPresence,
  DAlert,
  DBadge,
  type UIAction,
} from '@imperal/ui-kit';
import { invokeCommand } from '../../lib/bridge';
import {
  ORCHESTRA_ROLES,
  OrchestraRoomError,
  actOrchestraRoomWithRetry,
  fetchOrchestraRooms,
  orchestraRoleLabel,
  orchestraStrings,
  sanitizeOrchestraRoomId,
} from '../../lib/orchestraRooms';
import type {
  AgentBoard,
  AgentLink,
  AgentNode,
  AgentsBoardsResponse,
  AgentsRoomResponse,
  OrchestraRole,
  OrchestraRoom,
  SaveAgentsBoardsResponse,
} from '../../types';
import { useI18n, formatUnixRelative, isPreviewRuntime, UiEmpty } from '../../lib/ui-helpers';

type CanonicalState = 'work' | 'wait' | 'fail' | 'idle';

const BOARD_COLORS: Array<{
  id: AgentBoard['color'];
  labelEn: string;
  labelRu: string;
  token: string;
}> = [
  { id: 'blue', labelEn: 'Blue', labelRu: 'Синий', token: 'var(--imp-color-primary)' },
  {
    id: 'violet',
    labelEn: 'Violet',
    labelRu: 'Фиолетовый',
    token: 'var(--imp-color-accent, var(--imp-color-primary))',
  },
  { id: 'green', labelEn: 'Green', labelRu: 'Зелёный', token: 'var(--imp-color-success)' },
  { id: 'amber', labelEn: 'Amber', labelRu: 'Янтарный', token: 'var(--imp-color-warning)' },
  { id: 'red', labelEn: 'Red', labelRu: 'Красный', token: 'var(--imp-color-danger)' },
  { id: 'gray', labelEn: 'Gray', labelRu: 'Серый', token: 'var(--imp-color-text-muted)' },
];

function canonicalState(state: string | undefined): CanonicalState {
  if (state === 'work' || state === 'wait' || state === 'fail' || state === 'idle') {
    return state;
  }
  return 'idle';
}

function stateDotClass(state: CanonicalState): string {
  switch (state) {
    case 'work':
      return 'status-dot-work';
    case 'wait':
      return 'status-dot-wait';
    case 'fail':
      return 'status-dot-fail';
    default:
      return 'status-dot-idle';
  }
}

function surfaceIcon(surface: string) {
  switch (surface) {
    case 'terminal':
      return <Terminal className="h-3 w-3 text-muted" />;
    case 'panel':
      return <Globe className="h-3 w-3 text-muted" />;
    case 'telegram':
      return <SendIcon className="h-3 w-3 text-muted" />;
    default:
      return <FolderGit2 className="h-3 w-3 text-muted" />;
  }
}

interface AgentsRoomViewProps {
  onDeployLocal?: () => void;
}

export const AgentsRoomView: React.FC<AgentsRoomViewProps> = ({ onDeployLocal }) => {
  const { locale, t } = useI18n();
  const isRu = locale === 'ru';

  const [room, setRoom] = useState<AgentsRoomResponse | null>(null);
  const [boardsVersion, setBoardsVersion] = useState<number>(0);
  const [boards, setBoards] = useState<AgentBoard[]>([]);
  const [customNames, setCustomNames] = useState<Record<string, string>>({});

  const [selectedBoardId, setSelectedBoardId] = useState<string>('all');
  const [stateFilter, setStateFilter] = useState<'all' | CanonicalState>('all');
  const [viewMode, setViewMode] = useState<'canvas' | 'grid'>('canvas');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [boardsOpen, toggleBoards] = useSectionOpen('agents.boards');
  const [roomsOpen, toggleRooms] = useSectionOpen('agents.rooms');
  const [stateOpen, toggleState] = useSectionOpen('agents.state');
  const [linksOpen, toggleLinks] = useSectionOpen('agents.links');

  const [loading, setLoading] = useState(true);
  const [savingBoards, setSavingBoards] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  // Create board inline form
  const [showCreateBoard, setShowCreateBoard] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardGoal, setNewBoardGoal] = useState('');
  const [newBoardColor, setNewBoardColor] = useState<AgentBoard['color']>('blue');

  // Rename node inline
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameValue, setEditingNameValue] = useState('');

  // Orchestra Rooms (Tandem Rooms) live state — belongs in Agents section
  const orchestraStringsObj = orchestraStrings(isRu ? 'ru' : 'en');
  const [orchestraRooms, setOrchestraRooms] = useState<OrchestraRoom[]>([]);
  const [orchestraVersion, setOrchestraVersion] = useState<number>(0);
  const [orchestraError, setOrchestraError] = useState<string | null>(null);
  const [selectedOrchestraRoomId, setSelectedOrchestraRoomId] = useState<string | null>(null);
  // a card in Sessions & Agents (tray / header) or elsewhere opens this page with its agent or room chosen
  useEffect(() => {
    const apply = (t: AgentsTarget | null) => {
      if (!t) return;
      takePendingAgentsTarget();
      if (t.kind === 'agent') setSelectedNodeId(t.id);
      else setSelectedOrchestraRoomId(t.id);
    };
    apply(takePendingAgentsTarget());
    const onOpen = (e: Event) => apply((e as CustomEvent<AgentsTarget>).detail ?? null);
    window.addEventListener(OPEN_AGENTS_TARGET_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_AGENTS_TARGET_EVENT, onOpen);
  }, []);
  const [showCreateOrchestraRoom, setShowCreateOrchestraRoom] = useState(false);
  const [newOrchestraRoomName, setNewOrchestraRoomName] = useState('');
  const [newOrchestraRoomGoal, setNewOrchestraRoomGoal] = useState('');
  const [selectedNodeRoles, setSelectedNodeRoles] = useState<Record<string, OrchestraRole>>({});
  const [orchestraBusy, setOrchestraBusy] = useState<string | null>(null);

  const stateLabel = useCallback(
    (state: CanonicalState): string => {
      switch (state) {
        case 'work':
          return t('agents.status_work');
        case 'wait':
          return t('agents.status_wait');
        case 'fail':
          return t('agents.status_fail');
        default:
          return t('agents.status_idle');
      }
    },
    [t]
  );

  const reloadOrchestraRooms = useCallback(async () => {
    if (isPreviewRuntime()) {
      setOrchestraRooms([]);
      setOrchestraVersion(1);
      setOrchestraError(null);
      return;
    }
    try {
      const res = await fetchOrchestraRooms();
      setOrchestraRooms(res.rooms);
      setOrchestraVersion(res.version);
      setOrchestraError(null);
    } catch (err) {
      setOrchestraError(
        err instanceof Error ? err.message : String(err)
      );
    }
  }, []);

  const loadAll = useCallback(async () => {
    if (isPreviewRuntime()) {
      setRoom({
        ok: true,
        building: false,
        version: 1,
        built_at: Math.floor(Date.now() / 1000),
        age_s: 0,
        fresh: true,
        nodes: [],
        links: [],
        counts: { work: 0, wait: 0, fail: 0, idle: 0 },
      });
      setBoardsVersion(1);
      setBoards([]);
      setCustomNames({});
      setOrchestraRooms([]);
      setOrchestraVersion(1);
      setRoomError(null);
      setBoardsError(null);
      setOrchestraError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setRoomError(null);
    setBoardsError(null);
    setOrchestraError(null);

    const [roomRes, boardsRes, orchestraRes] = await Promise.allSettled([
      invokeCommand<AgentsRoomResponse>('get_agents_room'),
      invokeCommand<AgentsBoardsResponse>('get_agents_boards'),
      fetchOrchestraRooms(),
    ]);

    if (roomRes.status === 'fulfilled' && roomRes.value) {
      setRoom(roomRes.value);
    } else {
      setRoom(null);
      const msg =
        roomRes.status === 'rejected'
          ? roomRes.reason instanceof Error
            ? roomRes.reason.message
            : String(roomRes.reason)
          : isRu
            ? 'Неизвестная ошибка'
            : 'Unknown error';
      setRoomError(
        isRu
          ? `Данные агентов сейчас недоступны (${msg})`
          : `Agents snapshot unavailable (${msg})`
      );
    }

    if (boardsRes.status === 'fulfilled' && boardsRes.value) {
      setBoardsVersion(boardsRes.value.version ?? 0);
      setBoards(boardsRes.value.boards ?? []);
      setCustomNames(boardsRes.value.names ?? {});
    } else {
      const msg =
        boardsRes.status === 'rejected'
          ? boardsRes.reason instanceof Error
            ? boardsRes.reason.message
            : String(boardsRes.reason)
          : isRu
            ? 'Неизвестная ошибка'
            : 'Unknown error';
      setBoardsError(
        isRu ? `Доски агентов недоступны (${msg})` : `Agent boards unavailable (${msg})`
      );
    }

    if (orchestraRes.status === 'fulfilled' && orchestraRes.value) {
      setOrchestraRooms(orchestraRes.value.rooms || []);
      setOrchestraVersion(orchestraRes.value.version ?? 0);
    } else if (orchestraRes.status === 'rejected') {
      setOrchestraError(
        orchestraRes.reason instanceof Error
          ? orchestraRes.reason.message
          : String(orchestraRes.reason)
      );
    }

    setLoading(false);
  }, [isRu]);

  const handleCreateOrchestraRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newOrchestraRoomName.trim();
    const roomId = sanitizeOrchestraRoomId(trimmedName);
    if (!trimmedName || !roomId) {
      setOrchestraError(
        isRu
          ? 'Введите корректное название комнаты (латиница, цифры или дефис).'
          : 'Enter a valid room name (Latin letters, digits, or hyphens).'
      );
      return;
    }
    setOrchestraBusy('open');
    setOrchestraError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'open',
        room: roomId,
        version: orchestraVersion,
        name: trimmedName,
        goal: newOrchestraRoomGoal.trim() || undefined,
      });
      setNewOrchestraRoomName('');
      setNewOrchestraRoomGoal('');
      setShowCreateOrchestraRoom(false);
      await reloadOrchestraRooms();
    } catch (err) {
      setOrchestraError(
        err instanceof OrchestraRoomError || err instanceof Error ? err.message : String(err)
      );
    } finally {
      setOrchestraBusy(null);
    }
  };

  const handleJoinNodeToOrchestraRoom = async (
    roomId: string,
    nodeId: string,
    role: OrchestraRole
  ) => {
    setOrchestraBusy(`join:${roomId}:${nodeId}`);
    setOrchestraError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'join',
        room: roomId,
        version: orchestraVersion,
        session: nodeId,
        role,
      });
      await reloadOrchestraRooms();
    } catch (err) {
      setOrchestraError(
        err instanceof OrchestraRoomError || err instanceof Error ? err.message : String(err)
      );
    } finally {
      setOrchestraBusy(null);
    }
  };

  const handleLeaveNodeFromOrchestraRoom = async (roomId: string, nodeId: string) => {
    setOrchestraBusy(`leave:${roomId}:${nodeId}`);
    setOrchestraError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'leave',
        room: roomId,
        version: orchestraVersion,
        session: nodeId,
      });
      await reloadOrchestraRooms();
    } catch (err) {
      setOrchestraError(
        err instanceof OrchestraRoomError || err instanceof Error ? err.message : String(err)
      );
    } finally {
      setOrchestraBusy(null);
    }
  };

  const getNodeOrchestraMemberships = useCallback(
    (nodeId: string): Array<{ room: OrchestraRoom; role: string }> => {
      const list: Array<{ room: OrchestraRoom; role: string }> = [];
      for (const r of orchestraRooms) {
        const hit = (r.members || []).find((m) => m.session === nodeId);
        if (hit) {
          list.push({ room: r, role: String(hit.role || 'helps') });
        }
      }
      return list;
    },
    [orchestraRooms]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const persistBoardsDoc = useCallback(
    async (nextBoards: AgentBoard[], nextNames: Record<string, string>) => {
      setSavingBoards(true);
      setBoardsError(null);
      setConflictNotice(null);
      try {
        const res = await invokeCommand<SaveAgentsBoardsResponse>('save_agents_boards', {
          version: boardsVersion,
          doc: { boards: nextBoards, names: nextNames },
        });
        if (res.conflict) {
          setBoardsVersion(res.version ?? boardsVersion);
          setBoards(res.boards || []);
          setCustomNames(res.names || {});
          setConflictNotice(
            isRu
              ? `Доска изменена на другом устройстве (версия аккаунта: v${res.version ?? boardsVersion}). Показана актуальная версия.`
              : `Board updated from another device (account version: v${res.version ?? boardsVersion}). Showing latest state.`
          );
        } else {
          setBoardsVersion(res.version ?? boardsVersion);
          setBoards(res.boards || nextBoards);
          setCustomNames(res.names || nextNames);
        }
      } catch (err) {
        setBoardsError(
          isRu
            ? `Не удалось сохранить доски: ${err instanceof Error ? err.message : String(err)}`
            : `Failed to save boards: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setSavingBoards(false);
      }
    },
    [boardsVersion, isRu]
  );

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBoardName.trim() || savingBoards) return;
    const id = `board_${Date.now().toString(36)}`;
    const nextBoard: AgentBoard = {
      id,
      name: newBoardName.trim(),
      goal: newBoardGoal.trim(),
      color: newBoardColor,
      agents: {},
      pairs: [],
    };
    const nextBoards = [...boards, nextBoard];
    await persistBoardsDoc(nextBoards, customNames);
    setNewBoardName('');
    setNewBoardGoal('');
    setShowCreateBoard(false);
    setSelectedBoardId(id);
  };

  const handleToggleAgentOnBoard = async (boardId: string, nodeId: string) => {
    const nextBoards = boards.map((b) => {
      if (b.id !== boardId) return b;
      const agents = { ...(b.agents || {}) };
      if (agents[nodeId]) {
        delete agents[nodeId];
      } else {
        const idx = Object.keys(agents).length;
        agents[nodeId] = { x: 40 + (idx % 3) * 260, y: 40 + Math.floor(idx / 3) * 145 };
      }
      return { ...b, agents };
    });
    await persistBoardsDoc(nextBoards, customNames);
  };

  const handleSaveCustomName = async (nodeId: string) => {
    const trimmed = editingNameValue.trim();
    const nextNames = { ...customNames };
    if (trimmed) {
      nextNames[nodeId] = trimmed;
    } else {
      delete nextNames[nodeId];
    }
    setEditingNameId(null);
    await persistBoardsDoc(boards, nextNames);
  };

  const activeBoard = useMemo(
    () => boards.find((b) => b.id === selectedBoardId) || null,
    [boards, selectedBoardId]
  );

  const activeOrchestraRoom = useMemo(
    () => orchestraRooms.find((r) => r.id === selectedOrchestraRoomId) || null,
    [orchestraRooms, selectedOrchestraRoomId]
  );

  // owner 12-13: the room showed dozens of finished agents and a web of old threads nobody can read.
  // By default only agents that live now: working, waiting for you, failed recently, or moved in the last hours.
  const [showAllAgents, setShowAllAgents] = useState<boolean>(() => {
    try {
      return localStorage.getItem('webbee.agents.showAll') === '1';
    } catch {
      return false;
    }
  });
  const toggleShowAllAgents = useCallback(() => {
    setShowAllAgents((v) => {
      try {
        localStorage.setItem('webbee.agents.showAll', v ? '0' : '1');
      } catch {
        /* not remembered */
      }
      return !v;
    });
  }, []);
  const liveNodeIds = useMemo(() => {
    const now = Date.now();
    const ms = (v?: number) => (typeof v === 'number' && v > 0 ? (v > 1e12 ? v : v * 1000) : 0);
    const ids = new Set<string>();
    for (const n of room?.nodes || []) {
      const st = canonicalState(n.state);
      const age = now - ms(n.moved_at);
      const recent = ms(n.moved_at) > 0 && age < (n.kind === 'automation' ? 60 * 60_000 : 6 * 60 * 60_000);
      if (st === 'work' || st === 'wait' || (st === 'fail' && age < 24 * 60 * 60_000) || recent) ids.add(n.id);
    }
    return ids;
  }, [room]);

  const boardNodes: AgentNode[] = useMemo(() => {
    const all = (room?.nodes || []).filter((n) => showAllAgents || liveNodeIds.has(n.id));
    if (activeOrchestraRoom) {
      const memberIds = new Set((activeOrchestraRoom.members || []).map((m) => m.session));
      return all.filter((n) => memberIds.has(n.id));
    }
    if (!activeBoard) return all;
    const memberIds = new Set(Object.keys(activeBoard.agents || {}));
    return all.filter((n) => memberIds.has(n.id));
  }, [room, activeBoard, activeOrchestraRoom, showAllAgents, liveNodeIds]);
  const hiddenAgentsCount = showAllAgents ? 0 : (room?.nodes?.length || 0) - liveNodeIds.size;

  const computedCounts = useMemo(() => {
    const c = { work: 0, wait: 0, fail: 0, idle: 0 };
    for (const n of boardNodes) {
      const st = canonicalState(n.state);
      c[st] += 1;
    }
    return c;
  }, [boardNodes]);

  const visibleNodes = useMemo(() => {
    if (stateFilter === 'all') return boardNodes;
    return boardNodes.filter((n) => canonicalState(n.state) === stateFilter);
  }, [boardNodes, stateFilter]);

  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const visibleLinks: AgentLink[] = useMemo(() => {
    const all = room?.links || [];
    if (!activeBoard && stateFilter === 'all') return all;
    return all.filter((l) => visibleNodeIds.has(l.from) || visibleNodeIds.has(l.to));
  }, [room, activeBoard, stateFilter, visibleNodeIds]);

  const canvasNodes = useMemo(
    () =>
      visibleNodes.map((n) => ({
        id: n.id,
        kind: (n.kind === 'automation' ? 'automation' : 'session') as 'session' | 'automation',
        surface: n.surface,
        name: n.name,
        title: n.title,
        state: canonicalState(n.state),
        task: n.task,
        done: n.done,
        all: n.all,
        need: n.need,
        needs: Array.isArray(n.needs)
          ? n.needs.length
          : typeof n.needs === 'number'
            ? n.needs
            : undefined,
        error: n.error,
        project: n.project,
        moved_at: n.moved_at,
        online: n.online,
        mode: n.mode,
        control: Boolean(n.control),
        label: n.label,
      })),
    [visibleNodes]
  );

  const canvasLinks = useMemo(
    () =>
      (() => {
        const shown = visibleLinks.filter((l) => visibleNodeIds.has(l.from) && visibleNodeIds.has(l.to));
        if (selectedNodeId) return shown.filter((l) => l.from === selectedNodeId || l.to === selectedNodeId);
        const latest = new Map<string, AgentLink>();
        for (const l of shown) {
          const key = [l.from, l.to].sort().join('|');
          const prev = latest.get(key);
          if (!prev || (l.at ?? 0) > (prev.at ?? 0)) latest.set(key, l);
        }
        return [...latest.values()];
      })().map((l) => ({
        id: l.id,
        from: l.from,
        to: l.to,
        about: l.about || '',
        expects: l.expects,
        at: l.at ?? 0,
      })),
    [visibleLinks, visibleNodeIds, selectedNodeId]
  );

  const canvasBoard = useMemo(() => {
    if (!activeBoard) return undefined;
    const allowedColors = ['blue', 'violet', 'green', 'amber', 'red', 'gray'] as const;
    const color = allowedColors.includes(activeBoard.color as (typeof allowedColors)[number])
      ? (activeBoard.color as (typeof allowedColors)[number])
      : 'blue';
    return {
      id: activeBoard.id,
      name: activeBoard.name,
      goal: activeBoard.goal || '',
      color,
      agents: activeBoard.agents || {},
      pairs: (activeBoard.pairs || []).map((p) => ({
        id: p.id,
        a: p.a,
        b: p.b,
        name: p.name || '',
        goal: p.goal || '',
      })),
    };
  }, [activeBoard]);

  const handleCanvasAction = useCallback(
    async (action: UIAction) => {
      const fn = action.function || '';
      const params = (action.params || {}) as Record<string, unknown>;

      if (fn === 'select_node') {
        const nodeId =
          (params.node_id as string | undefined) ||
          (params.id as string | undefined) ||
          ((params.node as { id?: string } | undefined)?.id ?? undefined);
        if (nodeId) {
          setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId));
        }
        return;
      }

      if (fn === 'move_node' && activeBoard) {
        const nodeId =
          (params.node_id as string | undefined) || (params.id as string | undefined);
        const x = typeof params.x === 'number' ? params.x : undefined;
        const y = typeof params.y === 'number' ? params.y : undefined;
        const positions = params.positions as
          | Record<string, { x: number; y: number }>
          | undefined;

        const nextBoards = boards.map((b) => {
          if (b.id !== activeBoard.id) return b;
          const nextAgents = { ...(b.agents || {}) };
          if (positions) {
            for (const [id, pos] of Object.entries(positions)) {
              if (id in nextAgents && pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
                nextAgents[id] = { x: Math.round(pos.x), y: Math.round(pos.y) };
              }
            }
          } else if (nodeId && x !== undefined && y !== undefined) {
            nextAgents[nodeId] = { x: Math.round(x), y: Math.round(y) };
          }
          return { ...b, agents: nextAgents };
        });
        await persistBoardsDoc(nextBoards, customNames);
        return;
      }

      if (fn === 'auto_layout' && activeBoard) {
        const positions = params.positions as
          | Record<string, { x: number; y: number }>
          | undefined;
        if (positions) {
          const nextBoards = boards.map((b) => {
            if (b.id !== activeBoard.id) return b;
            const nextAgents = { ...(b.agents || {}) };
            for (const [id, pos] of Object.entries(positions)) {
              if (id in nextAgents && pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
                nextAgents[id] = { x: Math.round(pos.x), y: Math.round(pos.y) };
              }
            }
            return { ...b, agents: nextAgents };
          });
          await persistBoardsDoc(nextBoards, customNames);
        }
        return;
      }

      if (fn === 'delete_pair' && activeBoard) {
        const pairId = params.pair_id as string | undefined;
        if (!pairId) return;
        const nextBoards = boards.map((b) =>
          b.id === activeBoard.id
            ? { ...b, pairs: (b.pairs || []).filter((p) => p.id !== pairId) }
            : b
        );
        await persistBoardsDoc(nextBoards, customNames);
      }
    },
    [activeBoard, boards, customNames, persistBoardsDoc]
  );

  const selectedNode = useMemo(
    () => (room?.nodes || []).find((n) => n.id === selectedNodeId) || null,
    [room, selectedNodeId]
  );

  const displayName = (node: AgentNode) =>
    customNames[node.id] || node.title || node.name || node.id;

  const overallPresenceStatus: CanonicalState =
    computedCounts.fail > 0
      ? 'fail'
      : computedCounts.wait > 0
        ? 'wait'
        : computedCounts.work > 0
          ? 'work'
          : 'idle';

  return (
    <div className="flex h-full w-full bg-app overflow-hidden relative">
      {/* Left sidebar: Boards & Status Filters */}
      {sidebarOpen && (
        <aside className="w-72 shrink-0 bg-panel border-r border-hair flex flex-col overflow-hidden z-20 max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:shadow-2xl">
          <SidebarTop
            primary={
              onDeployLocal
                ? {
                    label: isRu ? 'Новый агент' : 'New agent',
                    icon: <Plus />,
                    title: isRu ? 'Запустить агента Webbee Code в папке на этом компьютере' : 'Start a Webbee Code agent in a folder on this computer',
                    onClick: onDeployLocal,
                  }
                : undefined
            }
          >
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className={sidebarIconButtonClass}
              title={isRu ? 'Обновить агентов' : 'Refresh agents'}
              aria-label={t('chat.refresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="md:hidden p-1.5 rounded-md text-muted hover:text-body hover:bg-card transition-colors"
                aria-label="Close"
              >
                <X className="h-3.5 w-3.5" />
              </button>
          </SidebarTop>

          {showCreateBoard && (
            <form
              onSubmit={handleCreateBoard}
              className="p-3 border-b border-hair bg-app/70 flex flex-col gap-2"
            >
              <input
                type="text"
                value={newBoardName}
                onChange={(e) => setNewBoardName(e.target.value)}
                placeholder={isRu ? 'Название доски...' : 'Board name...'}
                className="bg-panel border border-hair rounded-md px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-primary"
                autoFocus
              />
              <input
                type="text"
                value={newBoardGoal}
                onChange={(e) => setNewBoardGoal(e.target.value)}
                placeholder={isRu ? 'Цель доски (опционально)...' : 'Board goal (optional)...'}
                className="bg-panel border border-hair rounded-md px-2.5 py-1.5 text-xs text-body focus:outline-none focus:border-primary"
              />
              <div className="flex items-center gap-1.5">
                {BOARD_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setNewBoardColor(c.id)}
                    className={`h-5 w-5 rounded-full flex items-center justify-center border transition-transform ${
                      newBoardColor === c.id
                        ? 'border-[var(--imp-color-text)] scale-110'
                        : 'border-transparent opacity-75 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c.token }}
                    title={isRu ? c.labelRu : c.labelEn}
                    aria-label={isRu ? c.labelRu : c.labelEn}
                  />
                ))}
              </div>
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateBoard(false)}
                  className="px-2 py-1 rounded text-xs text-muted hover:text-body"
                >
                  {isRu ? 'Отмена' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={savingBoards || !newBoardName.trim()}
                  className="px-2.5 py-1 rounded bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold disabled:opacity-50"
                >
                  {isRu ? 'Создать' : 'Create'}
                </button>
              </div>
            </form>
          )}

          <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col">
            {/* Boards list */}
            <div className={sidebarSectionClass}>
              {/* the one sidebar section of the app (components/SidebarSection) */}
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Layers />}
                title={t('agents.boards')}
                hint={isRu ? 'Доски: свои группы агентов' : 'Boards: your own groups of agents'}
                count={boards.length}
                open={boardsOpen}
                onToggle={toggleBoards}
                action={{
                  label: isRu ? 'Новая' : 'New',
                  icon: <Plus />,
                  title: isRu ? 'Создать доску для группы агентов' : 'Create a board for a group of agents',
                  onClick: () => setShowCreateBoard(true),
                }}
              />
              {boardsOpen && (<>

              <button
                type="button"
                onClick={() => {
                  setSelectedBoardId('all');
                  setSelectedOrchestraRoomId(null);
                }}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                  selectedBoardId === 'all' && !selectedOrchestraRoomId
                    ? 'bg-[var(--imp-color-primary)]/15 text-body font-semibold'
                    : 'text-muted hover:bg-card hover:text-body'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="truncate">{t('agents.all')}</span>
                </span>
                <span className="text-2xs font-mono text-muted">
                  {(room?.nodes || []).length}
                </span>
              </button>

              {boards.map((board) => {
                const colorObj = BOARD_COLORS.find((c) => c.id === board.color) || BOARD_COLORS[0];
                const count = Object.keys(board.agents || {}).length;
                return (
                  <button
                    key={board.id}
                    type="button"
                    onClick={() => {
                      setSelectedOrchestraRoomId(null);
                      setSelectedBoardId(board.id);
                    }}
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      selectedBoardId === board.id && !selectedOrchestraRoomId
                        ? 'bg-[var(--imp-color-primary)]/15 text-body font-semibold'
                        : 'text-muted hover:bg-card hover:text-body'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: colorObj.token }}
                      />
                      <span className="truncate">{board.name}</span>
                    </span>
                    <span className="text-2xs font-mono text-muted">{count}</span>
                  </button>
                );
              })}
              </>)}
            </div>

            {/* Tandem / Orchestra Rooms section (moved here from left sidebar) */}
            <div className={sidebarSectionClass} data-testid="agents-orchestra-rooms-section">
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Users />}
                title={isRu ? 'Комнаты' : 'Rooms'}
                hint={isRu ? 'Комнаты, где агенты работают вместе' : 'Rooms where agents work together'}
                count={orchestraRooms.length}
                open={roomsOpen}
                onToggle={toggleRooms}
                action={{
                  label: isRu ? 'Новая' : 'New',
                  icon: <Plus />,
                  title: orchestraStringsObj.createTitle,
                  onClick: () => setShowCreateOrchestraRoom((v) => !v),
                }}
              />
              {roomsOpen && (<>
              {showCreateOrchestraRoom && (
                <form
                  onSubmit={(e) => void handleCreateOrchestraRoom(e)}
                  className="p-2 rounded-lg border border-hair bg-app/80 flex flex-col gap-1.5"
                >
                  <input
                    type="text"
                    value={newOrchestraRoomName}
                    onChange={(e) => setNewOrchestraRoomName(e.target.value)}
                    placeholder={isRu ? 'Имя комнаты (напр. release)...' : 'Room name (e.g. release)...'}
                    className="bg-panel border border-hair rounded px-2 py-1 text-xs text-body focus:outline-none focus:border-primary"
                    autoFocus
                  />
                  <input
                    type="text"
                    value={newOrchestraRoomGoal}
                    onChange={(e) => setNewOrchestraRoomGoal(e.target.value)}
                    placeholder={isRu ? 'Цель (опционально)...' : 'Goal (optional)...'}
                    className="bg-panel border border-hair rounded px-2 py-1 text-xs text-body focus:outline-none focus:border-primary"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setShowCreateOrchestraRoom(false)}
                      className="px-2 py-0.5 rounded text-2xs text-muted hover:text-body"
                    >
                      {isRu ? 'Отмена' : 'Cancel'}
                    </button>
                    <button
                      type="submit"
                      disabled={orchestraBusy === 'open' || !newOrchestraRoomName.trim()}
                      className="px-2 py-0.5 rounded bg-primary text-[var(--imp-color-text-on-primary)] text-2xs font-semibold disabled:opacity-50"
                    >
                      {orchestraBusy === 'open' ? '...' : orchestraStringsObj.createBtn}
                    </button>
                  </div>
                </form>
              )}

              {orchestraError && (
                <div className="mx-1 px-2 py-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 text-2xs text-amber-200 flex items-start gap-1.5">
                  <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                  <span className="break-words">{orchestraError}</span>
                </div>
              )}

              {orchestraRooms.length === 0 ? (
                <div className="px-2 py-1 text-xs text-subtle">
                  {orchestraStringsObj.emptyRooms}
                </div>
              ) : (
                orchestraRooms.map((r) => {
                  const isActive = selectedOrchestraRoomId === r.id;
                  const membersCount = (r.members || []).length;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() =>
                        setSelectedOrchestraRoomId((prev) => (prev === r.id ? null : r.id))
                      }
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                        isActive
                          ? 'bg-emerald-500/15 text-body font-semibold border border-emerald-400/35'
                          : 'text-muted hover:bg-card hover:text-body border border-transparent'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 truncate">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            membersCount > 0 ? 'bg-emerald-400' : 'bg-muted/40'
                          }`}
                        />
                        <span className="truncate">{r.name || r.id}</span>
                      </span>
                      <span className="text-2xs font-mono text-muted">{membersCount}</span>
                    </button>
                  );
                })
              )}
              </>)}
            </div>

            {/* Computed state filter */}
            <div className={sidebarSectionClass}>
              <SidebarSectionHeader
                isRu={isRu}
                icon={<Activity />}
                title={isRu ? 'Что делают' : 'What they do'}
                hint={isRu ? 'Показать агентов по состоянию' : 'Show agents by state'}
                open={stateOpen}
                onToggle={toggleState}
              />
              {stateOpen && (<>
              {(
                [
                  ['all', isRu ? 'Все статусы' : 'All states', boardNodes.length, ''],
                  ['work', t('agents.status_work'), computedCounts.work, 'status-dot-work'],
                  ['wait', t('agents.status_wait'), computedCounts.wait, 'status-dot-wait'],
                  ['fail', t('agents.status_fail'), computedCounts.fail, 'status-dot-fail'],
                  ['idle', t('agents.status_idle'), computedCounts.idle, 'status-dot-idle'],
                ] as const
              ).map(([key, label, count, dot]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStateFilter(key)}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                    stateFilter === key
                      ? 'bg-card text-body font-semibold'
                      : 'text-muted hover:bg-card/60 hover:text-body'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    {dot ? (
                      <span className={`status-dot ${dot}`} />
                    ) : (
                      <Sparkles className="h-3 w-3 text-primary" />
                    )}
                    <span>{label}</span>
                  </span>
                  <span className="font-mono text-2xs text-muted">{count}</span>
                </button>
              ))}
              </>)}
            </div>

            {/* Open threads between agents */}
            <div className={sidebarSectionClass}>
              <SidebarSectionHeader
                isRu={isRu}
                icon={<GitBranch />}
                title={isRu ? 'Разговоры агентов' : 'Agent threads'}
                hint={isRu ? 'Вопросы и ответы между агентами, которые ещё открыты' : 'Questions and answers between agents that are still open'}
                count={visibleLinks.length}
                open={linksOpen}
                onToggle={toggleLinks}
              />
              {linksOpen && (<>
              {visibleLinks.length === 0 ? (
                <div className="px-2 text-xs text-subtle">
                  {isRu ? 'Нет активных нитей' : 'No active links'}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {visibleLinks.slice(0, 8).map((link) => (
                    <div
                      key={link.id}
                      className="p-2 rounded-lg bg-app/70 border border-hair text-xs flex flex-col gap-1"
                    >
                      <div className="flex items-center gap-1 text-muted font-mono text-2xs truncate">
                        <span className="truncate">{link.from.slice(-10)}</span>
                        <ArrowRight className="h-2.5 w-2.5 shrink-0 text-primary" />
                        <span className="truncate">{link.to.slice(-10)}</span>
                      </div>
                      <div className="text-body line-clamp-2">
                        {link.about || (isRu ? 'Обмен контекстом' : 'Context handoff')}
                      </div>
                      <div className="flex items-center justify-between text-2xs text-muted">
                        <span>
                          {link.expects === 'check'
                            ? isRu
                              ? 'ждёт проверку'
                              : 'expects check'
                            : isRu
                              ? 'ждёт ответ'
                              : 'expects answer'}
                        </span>
                        <span>{formatUnixRelative(link.at, locale)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              </>)}
            </div>
          </div>
        </aside>
      )}

      {/* Main Room area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top bar: the same height as every page bar (components/SidebarSection PAGE_BAR_H) */}
        <div className="min-h-14 px-4 py-2 border-b border-hair bg-panel flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="p-1.5 rounded-lg border border-hair bg-app text-muted hover:text-body transition-colors shrink-0"
              title={t('agents.boards')}
              aria-label={t('agents.boards')}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-body truncate">
                  {activeOrchestraRoom
                    ? activeOrchestraRoom.name || activeOrchestraRoom.id
                    : activeBoard
                      ? activeBoard.name
                      : t('agents.all')}
                </h2>
              </div>
              <p className="text-xs text-muted truncate mt-0.5">
                {activeOrchestraRoom?.goal
                  ? activeOrchestraRoom.goal
                  : activeBoard?.goal
                    ? activeBoard.goal
                    : t('agents.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {room && (
              <DAgentPresence
                node={{
                  id: 'agents-room-presence',
                  type: 'agent_presence',
                  props: {
                    status: overallPresenceStatus,
                    action: `${computedCounts.work} ${t('agents.status_work')}`,
                    need:
                      computedCounts.wait > 0
                        ? `${computedCounts.wait} ${t('agents.status_wait')}`
                        : undefined,
                    needs: computedCounts.wait,
                  },
                }}
              />
            )}


            {(hiddenAgentsCount > 0 || showAllAgents) && (
              <button
                type="button"
                data-testid="agents-show-all-toggle"
                onClick={toggleShowAllAgents}
                title={
                  showAllAgents
                    ? isRu ? 'Оставить только тех, кто работает сейчас' : 'Keep only the agents working now'
                    : isRu ? 'Показать и завершённых агентов, которые сейчас ничего не делают' : 'Also show finished agents that do nothing now'
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-body transition-colors"
              >
                {showAllAgents
                  ? isRu ? 'Только активные' : 'Active only'
                  : isRu ? `Показать все (+${hiddenAgentsCount})` : `Show all (+${hiddenAgentsCount})`}
              </button>
            )}

            <div className="flex items-center rounded-lg bg-app p-0.5 border border-hair">
              <button
                type="button"
                onClick={() => setViewMode('canvas')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-colors ${
                  viewMode === 'canvas'
                    ? 'bg-card text-body font-semibold'
                    : 'text-muted hover:text-body'
                }`}
              >
                <Network className="h-3.5 w-3.5" />
                <span>{t('agents.view_canvas')}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-card text-body font-semibold'
                    : 'text-muted hover:text-body'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>{t('agents.view_grid')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Notices: building, conflict, errors */}
        {(room?.building || conflictNotice || roomError || boardsError) && (
          <div className="px-4 pt-3 flex flex-col gap-2 shrink-0">
            {room?.building && (
              <DAlert
                node={{
                  id: 'agents-building-alert',
                  type: 'alert',
                  props: {
                    variant: 'warn',
                    title: t('agents.building'),
                  },
                }}
              />
            )}

            {conflictNotice && (
              <DAlert
                node={{
                  id: 'agents-conflict-alert',
                  type: 'alert',
                  props: {
                    variant: 'warn',
                    title: conflictNotice,
                  },
                }}
              />
            )}

            {(roomError || boardsError) && (
              <div className="flex items-center justify-between gap-2">
                <div className="flex-1">
                  <DAlert
                    node={{
                      id: 'agents-error-alert',
                      type: 'alert',
                      props: {
                        variant: 'error',
                        title: roomError || boardsError || '',
                      },
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={loadAll}
                  className="px-3 py-2 rounded-lg bg-panel border border-hair text-xs font-medium text-body hover:border-primary shrink-0"
                >
                  {isRu ? 'Повторить' : 'Retry'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-hidden p-4">
          {loading && !room ? (
            <div className="h-full flex items-center justify-center text-xs text-muted">
              {t('agents.building')}
            </div>
          ) : !room ? (
            <div className="h-full flex items-center justify-center">
              <UiEmpty
                title={isRu ? 'Агенты временно недоступны' : 'Agents unavailable'}
                description={
                  isRu
                    ? 'Не удалось получить снимок агентов от Imperal Cloud. Проверьте авторизацию и сеть.'
                    : 'Failed to load agents snapshot from Imperal Cloud. Check auth and network.'
                }
              />
            </div>
          ) : viewMode === 'canvas' ? (
            visibleNodes.length === 0 && !room.building ? (
              <div className="h-full flex items-center justify-center">
                <UiEmpty
                  title={t('agents.empty_title')}
                  description={t('agents.empty_desc')}
                />
              </div>
            ) : (
              <div className="h-full w-full min-h-[360px] rounded-2xl border border-hair overflow-hidden bg-panel">
                <DCanvas
                  node={{
                    id: `agents-dcanvas-${selectedBoardId}`,
                    type: 'canvas',
                    props: {
                      building: Boolean(room.building),
                      version: room.version,
                      built_at: room.built_at,
                      age_s: room.age_s,
                      fresh: room.fresh,
                      counts: computedCounts,
                      first: [],
                      nodes: canvasNodes,
                      links: canvasLinks,
                      board: canvasBoard,
                      board_version: boardsVersion,
                      board_names: customNames,
                      selected_node_id: selectedNodeId ?? undefined,
                      interactive: true,
                      show_controls: true,
                      height: '100%',
                      on_node_click: { action: 'call', function: 'select_node' },
                      on_node_move: { action: 'call', function: 'move_node' },
                      on_pair_delete: { action: 'call', function: 'delete_pair' },
                      on_auto_layout: { action: 'call', function: 'auto_layout' },
                    },
                  }}
                  onAction={handleCanvasAction}
                />
              </div>
            )
          ) : visibleNodes.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <UiEmpty
                title={t('agents.empty_title')}
                description={t('agents.empty_desc')}
              />
            </div>
          ) : (
            <div className="h-full overflow-y-auto pr-1">
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3.5">
                {visibleNodes.map((node) => {
                  const st = canonicalState(node.state);
                  const isSelected = selectedNodeId === node.id;
                  const totalSteps = node.all ?? 0;
                  const doneSteps = node.done ?? 0;
                  const progress =
                    totalSteps > 0
                      ? Math.min(100, Math.round((doneSteps / totalSteps) * 100))
                      : null;

                  return (
                    <div
                      key={node.id}
                      onClick={() => setSelectedNodeId(node.id)}
                      className={`rounded-xl border p-4 bg-panel flex flex-col gap-3 cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-primary bg-[var(--imp-color-surface-2)]/70'
                          : 'border-hair hover:border-[var(--imp-color-border-strong)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {editingNameId === node.id ? (
                            <div
                              className="flex items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={editingNameValue}
                                onChange={(e) => setEditingNameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleSaveCustomName(node.id);
                                  if (e.key === 'Escape') setEditingNameId(null);
                                }}
                                className="flex-1 min-w-0 bg-app border border-primary rounded px-2 py-0.5 text-xs text-body focus:outline-none"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveCustomName(node.id)}
                                className="p-1 text-[var(--imp-color-success)]"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 group">
                              <span className="text-xs font-semibold text-body truncate">
                                {displayName(node)}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingNameId(node.id);
                                  setEditingNameValue(
                                    customNames[node.id] || node.title || node.name || node.id
                                  );
                                }}
                                className="opacity-0 group-hover:opacity-100 p-0.5 text-muted hover:text-body transition-opacity"
                                title={t('agents.rename')}
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                          <div className="flex items-center gap-2 mt-1 text-xs text-muted">
                            {surfaceIcon(node.surface || 'unknown')}
                            <span>{node.surface || 'unknown'}</span>
                            {node.project && (
                              <>
                                <span>·</span>
                                <span className="truncate font-mono text-2xs">
                                  {node.project}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <DBadge
                          node={{
                            id: `node-kind-${node.id}`,
                            type: 'badge',
                            props: {
                              label: node.kind || 'session',
                              tone: node.kind === 'automation' ? 'info' : 'neutral',
                            },
                          }}
                        />
                      </div>

                      <DAgentPresence
                        node={{
                          id: `grid-presence-${node.id}`,
                          type: 'agent_presence',
                          props: {
                            status: st,
                            action: node.task || undefined,
                            need: node.need || undefined,
                            needs: Array.isArray(node.needs) ? node.needs.length : undefined,
                            progress,
                          },
                        }}
                      />

                      {(() => {
                        const nodeRooms = getNodeOrchestraMemberships(node.id);
                        if (nodeRooms.length === 0) return null;
                        return (
                          <div className="flex flex-wrap gap-1">
                            {nodeRooms.map(({ room: r, role }) => (
                              <span
                                key={r.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-400/35 text-emerald-300 text-2xs font-medium"
                              >
                                <Users className="h-2.5 w-2.5 shrink-0" />
                                <span className="truncate max-w-[120px]">{r.name || r.id}</span>
                                <span className="opacity-75">
                                  · {orchestraRoleLabel(role, isRu ? 'ru' : 'en')}
                                </span>
                              </span>
                            ))}
                          </div>
                        );
                      })()}

                      {node.error && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-[var(--imp-color-danger)]/10 border border-[var(--imp-color-danger)]/30 text-xs text-body">
                          {node.error}
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-2 border-t border-hair text-2xs text-muted gap-2">
                        <span className="inline-flex items-center gap-1 shrink-0">
                          <Clock className="h-3 w-3" />
                          <span>{formatUnixRelative(node.moved_at, locale)}</span>
                        </span>
                        {boards.length > 0 && (
                          <div
                            className="flex items-center gap-1 flex-wrap justify-end"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {boards.slice(0, 3).map((b) => {
                              const onBoard = Boolean(b.agents?.[node.id]);
                              return (
                                <button
                                  key={b.id}
                                  type="button"
                                  disabled={savingBoards}
                                  onClick={() => handleToggleAgentOnBoard(b.id, node.id)}
                                  className={`px-1.5 py-0.5 rounded border text-2xs transition-colors ${
                                    onBoard
                                      ? 'border-primary bg-[var(--imp-color-primary)]/15 text-body'
                                      : 'border-hair text-muted hover:text-body'
                                  }`}
                                >
                                  {onBoard ? '✓ ' : '+ '}
                                  {b.name}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Detail Inspector drawer when a node is selected */}
      {selectedNode && (
        <aside className="w-[300px] shrink-0 bg-panel border-l border-hair flex flex-col overflow-hidden z-20 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:shadow-2xl">
          <div className="px-4 py-3 border-b border-hair flex items-center justify-between">
            <span className="text-xs font-semibold text-body truncate">
              {t('agents.inspector')}
            </span>
            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              className="p-1 rounded text-muted hover:text-body"
              aria-label="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 text-xs">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-body text-sm truncate">
                  {displayName(selectedNode)}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingNameId(selectedNode.id);
                    setEditingNameValue(
                      customNames[selectedNode.id] ||
                        selectedNode.title ||
                        selectedNode.name ||
                        selectedNode.id
                    );
                  }}
                  className="p-1 rounded text-muted hover:text-body"
                  title={t('agents.rename')}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
              <IdChip id={selectedNode.id} isRu={locale === 'ru'} className="mt-1.5" />
              {editingNameId === selectedNode.id && (
                <div className="mt-2 flex items-center gap-1">
                  <input
                    type="text"
                    value={editingNameValue}
                    onChange={(e) => setEditingNameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveCustomName(selectedNode.id);
                      if (e.key === 'Escape') setEditingNameId(null);
                    }}
                    className="flex-1 min-w-0 bg-app border border-primary rounded px-2 py-1 text-xs text-body focus:outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveCustomName(selectedNode.id)}
                    className="p-1 text-[var(--imp-color-success)]"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="font-mono text-2xs text-muted mt-0.5 break-all">
                {selectedNode.id}
              </div>
            </div>

            <DAgentPresence
              node={{
                id: `inspector-presence-${selectedNode.id}`,
                type: 'agent_presence',
                props: {
                  status: canonicalState(selectedNode.state),
                  action: selectedNode.task || undefined,
                  need: selectedNode.need || undefined,
                  needs: Array.isArray(selectedNode.needs) ? selectedNode.needs.length : undefined,
                  progress:
                    (selectedNode.all ?? 0) > 0
                      ? Math.min(
                          100,
                          Math.round(((selectedNode.done ?? 0) / (selectedNode.all ?? 1)) * 100)
                        )
                      : null,
                },
              }}
            />

            <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-app border border-hair text-xs">
              <div>
                <div className="text-muted">{isRu ? 'Статус' : 'Status'}</div>
                <div className="inline-flex items-center gap-1.5 text-body font-medium mt-0.5">
                  <span
                    className={`status-dot ${stateDotClass(canonicalState(selectedNode.state))}`}
                  />
                  <span>{stateLabel(canonicalState(selectedNode.state))}</span>
                </div>
              </div>
              <div>
                <div className="text-muted">{isRu ? 'Поверхность' : 'Surface'}</div>
                <div className="text-body font-medium mt-0.5">
                  {selectedNode.surface || 'unknown'}
                </div>
              </div>
              <div>
                <div className="text-muted">{isRu ? 'Тип' : 'Kind'}</div>
                <div className="text-body font-medium mt-0.5">{selectedNode.kind}</div>
              </div>
              <div>
                <div className="text-muted">{isRu ? 'Активность' : 'Updated'}</div>
                <div className="text-body font-medium mt-0.5">
                  {formatUnixRelative(selectedNode.moved_at, locale)}
                </div>
              </div>
            </div>

            {selectedNode.task && (
              <div>
                <div className="text-2xs font-semibold uppercase tracking-wider text-muted mb-1">
                  {isRu ? 'Текущая задача' : 'Current task'}
                </div>
                <div className="p-2.5 rounded-lg bg-app border border-hair text-body leading-relaxed">
                  {selectedNode.task}
                </div>
              </div>
            )}

            {selectedNode.need && (
              <div>
                <div className="text-2xs font-semibold uppercase tracking-wider text-muted mb-1">
                  {isRu ? 'Что нужно от человека' : 'Waiting on you'}
                </div>
                <div className="p-2.5 rounded-lg bg-app border border-hair text-body leading-relaxed">
                  {selectedNode.need}
                </div>
                {/* answer the agent right here, as in the tray (owner 12-13) */}
                <div className="mt-2">
                  <AgentReplyBox sessionId={selectedNode.id} isRu={isRu} />
                </div>
              </div>
            )}

            {/* what this agent may touch: its shares and its OSIIF passport (owner 12-13) */}
            <AgentAccessPanel agentId={selectedNode.id} agentIds={[selectedNode.id]} isRu={isRu} />

            {/* Orchestra Rooms (Tandem Rooms) membership & role assignment for selected agent */}
            <div data-testid="inspector-orchestra-rooms" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-2xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1">
                  <Layers className="h-3 w-3 text-primary" />
                  <span>{orchestraStringsObj.modalTitle}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void reloadOrchestraRooms()}
                  className="text-2xs text-muted hover:text-body transition-colors"
                  title={orchestraStringsObj.refreshBtn}
                >
                  {orchestraStringsObj.refreshBtn}
                </button>
              </div>

              {orchestraError && (
                <div className="px-2 py-1.5 rounded-lg bg-[var(--imp-color-danger)]/10 border border-[var(--imp-color-danger)]/30 text-xs text-[var(--imp-color-danger)]">
                  {orchestraError}
                </div>
              )}

              {orchestraRooms.length === 0 ? (
                <div className="p-2.5 rounded-lg bg-app border border-hair text-xs text-muted flex items-center justify-between gap-2">
                  <span>{orchestraStringsObj.emptyRooms}</span>
                  <button
                    type="button"
                    onClick={() => setShowCreateOrchestraRoom(true)}
                    className="text-primary hover:underline shrink-0 font-medium"
                  >
                    {orchestraStringsObj.newRoomBtn}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {orchestraRooms.map((r) => {
                    const member = (r.members || []).find((m) => m.session === selectedNode.id);
                    const roleKey = `${r.id}:${selectedNode.id}`;
                    const currentRole: OrchestraRole =
                      selectedNodeRoles[roleKey] ||
                      ((member?.role as OrchestraRole) &&
                      ORCHESTRA_ROLES.includes(member?.role as OrchestraRole)
                        ? (member?.role as OrchestraRole)
                        : 'leads');
                    const busyJoin = orchestraBusy === `join:${r.id}:${selectedNode.id}`;
                    const busyLeave = orchestraBusy === `leave:${r.id}:${selectedNode.id}`;
                    const roleChanged = Boolean(member && member.role !== currentRole);
                    return (
                      <div
                        key={r.id}
                        className={`p-2 rounded-lg border flex flex-col gap-1.5 ${
                          member
                            ? 'border-emerald-400/40 bg-emerald-500/8'
                            : 'border-hair bg-app'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <span className="text-xs font-semibold text-body truncate">
                            {r.name || r.id}
                          </span>
                          {member && (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-2xs font-medium text-emerald-300 shrink-0">
                              {orchestraRoleLabel(member.role, isRu ? 'ru' : 'en')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`${r.name || r.id} role`}
                            value={currentRole}
                            onChange={(e) =>
                              setSelectedNodeRoles((prev) => ({
                                ...prev,
                                [roleKey]: e.target.value as OrchestraRole,
                              }))
                            }
                            disabled={Boolean(orchestraBusy)}
                            className="flex-1 min-w-0 rounded-md border border-hair bg-panel px-1.5 py-1 text-xs text-body focus:outline-none focus:border-primary"
                          >
                            {ORCHESTRA_ROLES.map((roleOpt) => (
                              <option key={roleOpt} value={roleOpt}>
                                {orchestraRoleLabel(roleOpt, isRu ? 'ru' : 'en')}
                              </option>
                            ))}
                          </select>
                          {(!member || roleChanged) && (
                            <button
                              type="button"
                              disabled={Boolean(orchestraBusy)}
                              onClick={() =>
                                void handleJoinNodeToOrchestraRoom(r.id, selectedNode.id, currentRole)
                              }
                              className="px-2 py-1 rounded-md bg-primary text-[var(--imp-color-text-on-primary)] text-2xs font-semibold hover:opacity-90 disabled:opacity-50 shrink-0"
                            >
                              {busyJoin
                                ? '...'
                                : member
                                  ? isRu
                                    ? 'Сменить'
                                    : 'Update'
                                  : orchestraStringsObj.joinBtn}
                            </button>
                          )}
                          {member && (
                            <button
                              type="button"
                              disabled={Boolean(orchestraBusy)}
                              onClick={() =>
                                void handleLeaveNodeFromOrchestraRoom(r.id, selectedNode.id)
                              }
                              className="px-2 py-1 rounded-md border border-hair bg-panel text-2xs text-muted hover:text-[var(--imp-color-danger)] hover:border-[var(--imp-color-danger)]/50 disabled:opacity-50 shrink-0"
                            >
                              {busyLeave ? '...' : orchestraStringsObj.leaveBtn}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {boards.length > 0 && (
              <div>
                <div className="text-2xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                  {t('agents.boards')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {boards.map((b) => {
                    const onBoard = Boolean(b.agents?.[selectedNode.id]);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        disabled={savingBoards}
                        onClick={() => handleToggleAgentOnBoard(b.id, selectedNode.id)}
                        className={`px-2 py-1 rounded-md border text-xs transition-colors ${
                          onBoard
                            ? 'border-primary bg-[var(--imp-color-primary)]/15 text-body font-medium'
                            : 'border-hair bg-app text-muted hover:text-body'
                        }`}
                      >
                        {onBoard ? '✓ ' : '+ '}
                        {b.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
