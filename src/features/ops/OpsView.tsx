import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { DTimeline, type UIAction } from '@imperal/ui-kit';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { UiAlert, UiEmpty, formatIsoShort, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import type {
  AgentRoomNode,
  AgentsRoomSnapshot,
  AgentSession,
  AutomationItem,
} from '../../types';

interface OpsViewProps {
  onNavigate?: (nav: 'conversation' | 'agents' | 'automations') => void;
}

interface TimelineItemData {
  title: string;
  description?: string;
  time?: string;
  icon?: string;
  color?: string;
}

interface TimelineTaskData {
  task_id: string;
  app_id: string;
  message_preview: string;
  status: string;
  progress: number;
  progress_message: string;
  created_at: number;
  completed_at: number | null;
  duration_ms: number | null;
  visible: boolean;
  automation_rule_id?: string;
}

interface TimelineProcessData {
  name: string;
  app_id?: string;
  status: string;
  last_run: string | null;
  interval: string | null;
  interval_s?: number;
  started_at?: string | null;
  description?: string;
}

function mapNodeStateToTaskStatus(state: string): string {
  switch (state) {
    case 'work':
      return 'running';
    case 'fail':
      return 'failed';
    case 'wait':
      return 'running';
    default:
      return 'completed';
  }
}

function mapNodeStateToColor(state: string): string {
  switch (state) {
    case 'work':
      return 'green';
    case 'wait':
      return 'amber';
    case 'fail':
      return 'red';
    default:
      return 'gray';
  }
}

function extractAutomationsArray(raw: unknown): AutomationItem[] {
  if (Array.isArray(raw)) return raw as AutomationItem[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.automations)) return obj.automations as AutomationItem[];
    if (Array.isArray(obj.items)) return obj.items as AutomationItem[];
    if (Array.isArray(obj.data)) return obj.data as AutomationItem[];
  }
  return [];
}

export const OpsView: React.FC<OpsViewProps> = ({ onNavigate }) => {
  const { t, locale } = useI18n();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<AgentRoomNode[]>([]);
  const [automations, setAutomations] = useState<AutomationItem[]>([]);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [recentMessages, setRecentMessages] = useState<
    Array<{ id: string; role?: string; content?: string; text?: string; created_at?: string; surface?: string }>
  >([]);

  const loadOpsSnapshot = useCallback(async () => {
    if (isPreviewRuntime()) {
      setNodes([]);
      setAutomations([]);
      setSessions([]);
      setRecentMessages([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const errors: string[] = [];

    const tauri = isTauriRuntime();

    const [roomRes, autoRes, sessRes, msgRes] = await Promise.allSettled([
      tauri
        ? invokeCommand<AgentsRoomSnapshot>('get_agents_room')
        : (api.getAgentsRoom() as Promise<AgentsRoomSnapshot>),
      tauri
        ? invokeCommand<unknown>('list_automations')
        : api.listAutomations(),
      api.getActiveSessions(),
      tauri
        ? invokeCommand<Record<string, unknown>>('chat_get_messages', { limit: 15 })
        : api.getChatMessages(15),
    ]);

    if (roomRes.status === 'fulfilled' && roomRes.value) {
      const val = roomRes.value as AgentsRoomSnapshot & { error?: string };
      if (Array.isArray(val.nodes)) {
        setNodes(val.nodes);
      } else {
        setNodes([]);
      }
      if (val.error && val.ok === false) {
        errors.push(val.error);
      }
    } else if (roomRes.status === 'rejected') {
      errors.push(roomRes.reason instanceof Error ? roomRes.reason.message : String(roomRes.reason));
    }

    if (autoRes.status === 'fulfilled') {
      setAutomations(extractAutomationsArray(autoRes.value));
    } else if (autoRes.status === 'rejected') {
      errors.push(autoRes.reason instanceof Error ? autoRes.reason.message : String(autoRes.reason));
    }

    if (sessRes.status === 'fulfilled' && Array.isArray(sessRes.value)) {
      setSessions(sessRes.value as AgentSession[]);
    }

    if (msgRes.status === 'fulfilled' && msgRes.value && typeof msgRes.value === 'object') {
      const mObj = msgRes.value as Record<string, unknown>;
      const list = Array.isArray(mObj.messages)
        ? mObj.messages
        : Array.isArray(mObj.items)
          ? mObj.items
          : [];
      setRecentMessages(
        list as Array<{
          id: string;
          role?: string;
          content?: string;
          text?: string;
          created_at?: string;
          surface?: string;
        }>
      );
    }

    if (errors.length > 0 && nodes.length === 0 && automations.length === 0) {
      setError(errors[0]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadOpsSnapshot();
  }, [loadOpsSnapshot]);

  const activeTasks = useMemo<TimelineTaskData[]>(() => {
    const tasks: TimelineTaskData[] = [];
    for (const node of nodes) {
      if (node.kind === 'automation') continue;
      if (node.state !== 'work' && node.state !== 'wait' && node.state !== 'fail') continue;
      const done = typeof node.done === 'number' ? node.done : 0;
      const all = typeof node.all === 'number' && node.all > 0 ? node.all : 0;
      const progress = all > 0 ? Math.min(100, Math.round((done / all) * 100)) : node.state === 'work' ? 50 : 0;
      tasks.push({
        task_id: node.id,
        app_id: node.surface || 'agent',
        message_preview: node.task || node.title || node.name || node.id,
        status: mapNodeStateToTaskStatus(node.state),
        progress,
        progress_message:
          node.need ||
          node.error ||
          (node.state === 'wait'
            ? t('agents.status_wait')
            : node.state === 'fail'
              ? t('agents.status_fail')
              : t('agents.status_work')),
        created_at: node.moved_at || Math.floor(Date.now() / 1000),
        completed_at: null,
        duration_ms: null,
        visible: true,
      });
    }
    for (const sess of sessions) {
      if (tasks.some((tk) => tk.task_id === sess.id)) continue;
      if (sess.status === 'active' || sess.status === 'running') {
        tasks.push({
          task_id: sess.id,
          app_id: sess.surface || 'desktop',
          message_preview: sess.title || sess.repo_key || sess.id,
          status: 'running',
          progress: 50,
          progress_message: t('agents.status_work'),
          created_at: Math.floor(Date.now() / 1000),
          completed_at: null,
          duration_ms: null,
          visible: true,
        });
      }
    }
    return tasks;
  }, [nodes, sessions, t]);

  const processes = useMemo<TimelineProcessData[]>(() => {
    const out: TimelineProcessData[] = [];
    for (const rule of automations) {
      out.push({
        name: rule.id,
        app_id: 'automation',
        status: rule.status === 'active' ? 'running' : rule.status === 'paused' ? 'idle' : String(rule.status || 'idle'),
        last_run: rule.updated_at ? formatIsoShort(rule.updated_at) : null,
        interval: rule.cooldown_seconds ? `${rule.cooldown_seconds}s` : null,
        interval_s: rule.cooldown_seconds,
        started_at: rule.created_at || null,
        description: rule.prompt,
      });
    }
    for (const node of nodes) {
      if (node.kind !== 'automation') continue;
      if (out.some((p) => p.name === node.id)) continue;
      out.push({
        name: node.title || node.name || node.id,
        app_id: node.surface || 'automation',
        status: node.state === 'work' ? 'running' : node.state === 'fail' ? 'error' : 'idle',
        last_run: null,
        interval: null,
        description: node.task || node.error || undefined,
      });
    }
    return out;
  }, [automations, nodes]);

  const timelineItems = useMemo<TimelineItemData[]>(() => {
    const items: TimelineItemData[] = [];
    for (const node of nodes) {
      items.push({
        title: node.title || node.name || node.id,
        description: node.task || node.need || node.error || node.project || node.surface || '',
        time: node.surface ? `${node.surface} · ${node.state}` : node.state,
        color: mapNodeStateToColor(node.state),
      });
    }
    for (const m of recentMessages.slice(-8).reverse()) {
      const text = (m.content || m.text || '').trim();
      if (!text) continue;
      items.push({
        title: m.role === 'user' ? t('chat.you') : 'Webbee',
        description: text.length > 160 ? `${text.slice(0, 160)}…` : text,
        time: [m.surface, m.created_at ? formatIsoShort(m.created_at) : ''].filter(Boolean).join(' · '),
        color: m.role === 'user' ? 'blue' : 'purple',
      });
    }
    return items;
  }, [nodes, recentMessages, t]);

  const handleTimelineAction = (action: UIAction) => {
    if (action.action === 'navigate' && onNavigate) {
      const target = String((action.params as Record<string, unknown> | undefined)?.nav || '');
      if (target === 'conversation' || target === 'agents' || target === 'automations') {
        onNavigate(target);
      }
    }
  };

  const hasAnyData = activeTasks.length > 0 || processes.length > 0 || timelineItems.length > 0;

  return (
    <div className="h-full w-full overflow-y-auto bg-app p-4 md:p-6">
      <div className="max-w-5xl mx-auto flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-body flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              <span>{t('ops.title')}</span>
            </h1>
            <p className="text-xs text-muted mt-0.5">{t('ops.subtitle')}</p>
          </div>

          <div className="flex items-center gap-2">
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('agents')}
                  className="px-3 py-1.5 rounded-lg border border-hair bg-panel text-xs text-body hover:border-[var(--imp-color-primary)] transition-colors"
                >
                  {t('nav.agents')}
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('automations')}
                  className="px-3 py-1.5 rounded-lg border border-hair bg-panel text-xs text-body hover:border-[var(--imp-color-primary)] transition-colors"
                >
                  {t('nav.automations')}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void loadOpsSnapshot()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hair bg-panel text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('ops.refresh')}</span>
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-hair bg-panel p-3.5">
            <div className="text-[11px] text-muted">{t('ops.active_tasks')}</div>
            <div className="text-xl font-bold font-mono text-body mt-1">{activeTasks.length}</div>
          </div>
          <div className="rounded-xl border border-hair bg-panel p-3.5">
            <div className="text-[11px] text-muted">{t('ops.processes')}</div>
            <div className="text-xl font-bold font-mono text-body mt-1">{processes.length}</div>
          </div>
          <div className="rounded-xl border border-hair bg-panel p-3.5">
            <div className="text-[11px] text-muted">{t('ops.recent_activity')}</div>
            <div className="text-xl font-bold font-mono text-body mt-1">{timelineItems.length}</div>
          </div>
        </div>

        {error && (
          <UiAlert
            variant="warning"
            title={locale === 'ru' ? 'Часть данных облака недоступна' : 'Cloud telemetry unavailable'}
            message={error}
          />
        )}

        {hasAnyData ? (
          <DTimeline
            node={{
              id: 'desktop-ops-timeline',
              type: 'timeline',
              props: {
                active_tasks: activeTasks,
                processes,
                items: timelineItems,
              },
            }}
            onAction={handleTimelineAction}
          />
        ) : (
          <UiEmpty
            title={t('ops.empty_title')}
            description={t('ops.empty_desc')}
          />
        )}
      </div>
    </div>
  );
};
