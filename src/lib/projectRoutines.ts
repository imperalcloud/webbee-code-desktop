/**
 * Project Routines (Automations) domain helpers:
 * - Curated, immediately useful templates for project hygiene, team reminders,
 *   emails & follow-ups, proactive improvements/ideas, and custom routines.
 * - Human-friendly schedule <-> cron conversion and formatting.
 * - Structured prompt encoding/parsing so routines carry their project scope
 *   and readable title across devices and sessions.
 * - Unified Tauri / Web / Preview backend creation and lifecycle helpers.
 */

import type { AutomationItem } from '@imperal/ui-kit/work';
import { api } from './api';
import { invokeCommand, isTauriRuntime } from './bridge';
import { localDb, type LocalAppCacheRow } from './localDb';
import { isPreviewRuntime } from './ui-helpers';
import { tx } from './i18n';

export type RoutinePresetId = 'hygiene' | 'reminders' | 'emails' | 'ideas' | 'custom';
export type RoutineFrequency = 'daily' | 'weekdays' | 'weekly' | 'every_6h' | 'custom';
export type RoutineNotifyMode = 'all' | 'failures' | 'off';

export interface RoutineScheduleDraft {
  frequency: RoutineFrequency;
  hour: number;
  minute: number;
  /** 0 = Sun, 1 = Mon .. 6 = Sat (cron DOW) */
  weekday: number;
  customCron: string;
}

export interface RoutinePresetDefinition {
  id: RoutinePresetId;
  defaultSchedule: RoutineScheduleDraft;
  defaultNotifyMode: RoutineNotifyMode;
}

export const ROUTINE_PRESETS: readonly RoutinePresetDefinition[] = [
  {
    id: 'hygiene',
    defaultSchedule: { frequency: 'weekly', hour: 9, minute: 0, weekday: 1, customCron: '0 9 * * 1' },
    defaultNotifyMode: 'all',
  },
  {
    id: 'reminders',
    defaultSchedule: { frequency: 'weekdays', hour: 9, minute: 30, weekday: 1, customCron: '30 9 * * 1-5' },
    defaultNotifyMode: 'all',
  },
  {
    id: 'emails',
    defaultSchedule: { frequency: 'daily', hour: 10, minute: 0, weekday: 1, customCron: '0 10 * * *' },
    defaultNotifyMode: 'all',
  },
  {
    id: 'ideas',
    defaultSchedule: { frequency: 'weekly', hour: 16, minute: 0, weekday: 5, customCron: '0 16 * * 5' },
    defaultNotifyMode: 'all',
  },
  {
    id: 'custom',
    defaultSchedule: { frequency: 'weekdays', hour: 9, minute: 0, weekday: 1, customCron: '0 9 * * 1-5' },
    defaultNotifyMode: 'all',
  },
] as const;

export function getPresetCopy(
  presetId: RoutinePresetId,
  projectName?: string | null
): {
  label: string;
  tagline: string;
  defaultTitle: string;
  defaultInstructions: string;
} {
  const scope = projectName?.trim() || tx('routines.scope_personal');
  return {
    label: tx(`routines.preset.${presetId}.label`),
    tagline: tx(`routines.preset.${presetId}.tagline`),
    defaultTitle: tx(`routines.preset.${presetId}.title`),
    defaultInstructions: tx(`routines.preset.${presetId}.instructions`, { project: scope }),
  };
}

function pad2(n: number): string {
  return String(Math.max(0, Math.min(59, Math.trunc(n)))).padStart(2, '0');
}

export function buildCronFromDraft(draft: RoutineScheduleDraft): string {
  const h = Math.max(0, Math.min(23, Math.trunc(draft.hour)));
  const m = Math.max(0, Math.min(59, Math.trunc(draft.minute)));
  const dow = Math.max(0, Math.min(6, Math.trunc(draft.weekday)));
  switch (draft.frequency) {
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekdays':
      return `${m} ${h} * * 1-5`;
    case 'weekly':
      return `${m} ${h} * * ${dow}`;
    case 'every_6h':
      return '0 */6 * * *';
    case 'custom':
      return draft.customCron.trim() || `${m} ${h} * * 1-5`;
  }
}

export function formatScheduleHuman(cronRaw?: string | null): string {
  const cron = String(cronRaw || '').trim();
  if (!cron) return tx('routines.schedule.event_driven');
  const parts = cron.split(/\s+/);
  if (parts.length !== 5) return cron;
  const [minStr, hourStr, dom, mon, dow] = parts;
  if (minStr === '0' && hourStr === '*/6' && dom === '*' && mon === '*' && dow === '*') {
    return tx('routines.schedule.every_6h');
  }
  const minute = Number(minStr);
  const hour = Number(hourStr);
  if (!Number.isInteger(minute) || !Number.isInteger(hour) || dom !== '*' || mon !== '*') {
    return cron;
  }
  const time = `${pad2(hour)}:${pad2(minute)}`;
  if (dow === '*') {
    return tx('routines.schedule.daily_at', { time });
  }
  if (dow === '1-5') {
    return tx('routines.schedule.weekdays_at', { time });
  }
  const dayKeyMap: Record<string, string> = {
    '0': 'routines.weekday.0',
    '7': 'routines.weekday.0',
    '1': 'routines.weekday.1',
    '2': 'routines.weekday.2',
    '3': 'routines.weekday.3',
    '4': 'routines.weekday.4',
    '5': 'routines.weekday.5',
    '6': 'routines.weekday.6',
  };
  if (dayKeyMap[dow]) {
    return tx('routines.schedule.weekly_at', { day: tx(dayKeyMap[dow]), time });
  }
  return cron;
}

const PROJECT_PREFIX_RE = /^\[Project:\s*([^\]]+)\]\s*(?:\(([^)]+)\)\s*(?:—|-|:)\s*)?([\s\S]*)$/i;
const TITLE_PREFIX_RE = /^\(([^)]+)\)\s*(?:—|-|:)\s*([\s\S]*)$/;

export function composeRoutinePrompt(input: {
  projectName?: string | null;
  title: string;
  instructions: string;
}): string {
  const cleanTitle = input.title.trim();
  const cleanBody = input.instructions.trim();
  const cleanProject = input.projectName?.trim() || '';
  if (cleanProject && cleanTitle) {
    return `[Project: ${cleanProject}] (${cleanTitle}) — ${cleanBody}`;
  }
  if (cleanProject) {
    return `[Project: ${cleanProject}] ${cleanBody}`;
  }
  if (cleanTitle) {
    return `(${cleanTitle}) — ${cleanBody}`;
  }
  return cleanBody;
}

export interface ParsedRoutineDisplay {
  title: string;
  description: string;
  embeddedProjectName: string | null;
  scheduleRaw: string;
  scheduleLabel: string;
  presetHint: RoutinePresetId;
}

function inferPresetHint(text: string): RoutinePresetId {
  const low = text.toLowerCase();
  if (/clean|hygiene|stale|audit|чистот|поряд|уборк|застоя/.test(low)) return 'hygiene';
  if (/remind|check-?in|standup|deadline|напомин|сводк|дедлайн|команд/.test(low)) return 'reminders';
  if (/email|mail|follow-?up|inbox|письм|почт|фоллоу/.test(low)) return 'emails';
  if (/improv|idea|suggest|optimiz|улучш|иде|предлож/.test(low)) return 'ideas';
  return 'custom';
}

function summarizeFallbackTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return tx('workspace.sidebar.type_automation');
  if (line.length <= 56) return line;
  return `${line.slice(0, 53).trimEnd()}…`;
}

export function extractAutomationsList(raw: unknown): AutomationItem[] {
  const rawArr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? (() => {
          const obj = raw as Record<string, unknown>;
          if (Array.isArray(obj.automations)) return obj.automations;
          if (Array.isArray(obj.rules)) return obj.rules;
          if (Array.isArray(obj.items)) return obj.items;
          if (Array.isArray(obj.data)) return obj.data;
          if (obj.result && typeof obj.result === 'object') {
            const inner = obj.result as Record<string, unknown>;
            if (Array.isArray(inner.automations)) return inner.automations;
            if (Array.isArray(inner.rules)) return inner.rules;
            if (Array.isArray(inner.items)) return inner.items;
          }
          return [];
        })()
      : [];

  return rawArr
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((rec) => {
      const rawId = rec.id ?? rec.rule_id ?? rec.automation_id;
      const id = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
      const rawPrompt =
        typeof rec.prompt === 'string' && rec.prompt.trim()
          ? rec.prompt.trim()
          : typeof rec.action_description === 'string' && rec.action_description.trim()
            ? rec.action_description.trim()
            : typeof rec.description === 'string' && rec.description.trim()
              ? rec.description.trim()
              : '';
      const status =
        typeof rec.status === 'string' && rec.status.trim()
          ? rec.status.trim()
          : rec.enabled === false || rec.paused === true
            ? 'paused'
            : 'active';
      return {
        ...rec,
        id,
        prompt: rawPrompt,
        status,
      } as unknown as AutomationItem;
    })
    .filter((item) => Boolean(item.id));
}

export function parseRoutineDisplay(auto: AutomationItem | Record<string, unknown>): ParsedRoutineDisplay {
  const rec = auto as Record<string, unknown>;
  const rawName = typeof rec.name === 'string' ? rec.name.trim() : typeof rec.title === 'string' ? rec.title.trim() : '';
  const rawPrompt =
    typeof rec.prompt === 'string' && rec.prompt.trim()
      ? rec.prompt.trim()
      : typeof rec.action_description === 'string' && rec.action_description.trim()
        ? rec.action_description.trim()
        : typeof rec.description === 'string' && rec.description.trim()
          ? rec.description.trim()
          : '';
  const scheduleRaw =
    typeof rec.schedule === 'string'
      ? rec.schedule.trim()
      : typeof rec.cron === 'string'
        ? rec.cron.trim()
        : '';

  let embeddedProjectName: string | null = null;
  let extractedTitle = rawName;
  let description = rawPrompt;

  if (rawPrompt) {
    const pm = PROJECT_PREFIX_RE.exec(rawPrompt);
    if (pm) {
      embeddedProjectName = pm[1].trim() || null;
      if (!extractedTitle && pm[2]) extractedTitle = pm[2].trim();
      description = (pm[3] || '').trim() || rawPrompt;
    } else {
      const tm = TITLE_PREFIX_RE.exec(rawPrompt);
      if (tm) {
        if (!extractedTitle && tm[1]) extractedTitle = tm[1].trim();
        description = (tm[2] || '').trim() || rawPrompt;
      }
    }
  }

  const title = extractedTitle || summarizeFallbackTitle(description || rawPrompt);
  const presetHint = inferPresetHint(`${title} ${description}`);

  return {
    title,
    description: description || title,
    embeddedProjectName,
    scheduleRaw,
    scheduleLabel: formatScheduleHuman(scheduleRaw),
    presetHint,
  };
}

export interface CreateRoutineRequest {
  projectId: string | null;
  projectName: string | null;
  title: string;
  instructions: string;
  scheduleCron: string;
  notifyMode: RoutineNotifyMode;
}

export interface CreateRoutineResult {
  item: AutomationItem;
  projectId: string | null;
}

export async function createRoutineOnBackend(req: CreateRoutineRequest): Promise<CreateRoutineResult> {
  const prompt = composeRoutinePrompt({
    projectName: req.projectName,
    title: req.title,
    instructions: req.instructions,
  });
  const nowIso = new Date().toISOString();

  if (isPreviewRuntime()) {
    const id = `preview_routine_${Date.now()}`;
    const item = {
      id,
      name: req.title.trim(),
      prompt,
      schedule: req.scheduleCron,
      event_type: 'system.scheduled',
      notify_mode: req.notifyMode,
      status: 'active',
      project_id: req.projectId ?? undefined,
      updated_at: nowIso,
    } as unknown as AutomationItem;
    return { item, projectId: req.projectId };
  }

  const params = {
    event_type: 'system.scheduled',
    schedule: req.scheduleCron,
    action_description: prompt,
    notify_mode: req.notifyMode,
    cooldown_seconds: 300,
  };

  const raw = isTauriRuntime()
    ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
        app_id: 'automations',
        function: 'create_automation',
        params,
      })
    : ((await api.callExtension('automations', 'create_automation', params)) as Record<string, unknown>);

  const inner =
    raw && typeof raw === 'object' && raw.result && typeof raw.result === 'object'
      ? (raw.result as Record<string, unknown>)
      : raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object'
        ? (raw.data as Record<string, unknown>)
        : raw || {};

  if (inner.ok === false && typeof inner.error === 'string') {
    throw new Error(inner.error);
  }
  if (raw && raw.ok === false && typeof raw.error === 'string') {
    throw new Error(raw.error);
  }

  const rawRuleId = inner.rule_id ?? inner.id ?? raw?.rule_id ?? raw?.id;
  const id = rawRuleId !== undefined && rawRuleId !== null && String(rawRuleId).trim()
    ? String(rawRuleId).trim()
    : `routine_${Date.now()}`;

  const item = {
    id,
    name: req.title.trim(),
    prompt,
    schedule: req.scheduleCron,
    event_type: 'system.scheduled',
    notify_mode: req.notifyMode,
    status: 'active',
    project_id: req.projectId ?? undefined,
    updated_at: nowIso,
  } as unknown as AutomationItem;

  await upsertCachedRoutine(item).catch(() => {});
  return { item, projectId: req.projectId };
}

export async function toggleRoutinePauseOnBackend(
  automationId: string,
  currentlyPaused: boolean
): Promise<'active' | 'paused'> {
  if (!isPreviewRuntime()) {
    if (isTauriRuntime()) {
      await invokeCommand(currentlyPaused ? 'resume_automation' : 'pause_automation', {
        automation_id: automationId,
      });
    } else if (currentlyPaused) {
      await api.resumeAutomation(automationId);
    } else {
      await api.pauseAutomation(automationId);
    }
  }
  const nextStatus = currentlyPaused ? 'active' : 'paused';
  await updateCachedRoutineStatus(automationId, nextStatus).catch(() => {});
  return nextStatus;
}

export async function deleteRoutineOnBackend(automationId: string): Promise<void> {
  if (!isPreviewRuntime()) {
    if (isTauriRuntime()) {
      await invokeCommand('delete_automation', { automation_id: automationId });
    } else {
      await api.deleteAutomation(automationId);
    }
  }
  await removeCachedRoutine(automationId).catch(() => {});
}

// ---------------------------------------------------------------------------
// Offline-first SQLite cache for Project Routines / Automations
// ---------------------------------------------------------------------------

const ROUTINES_CACHE_BUCKET = 'routines';
const ROUTINES_ID_PREFIX = 'routines:';

export async function loadCachedRoutines(): Promise<AutomationItem[]> {
  const rows = await localDb.getAppsCache(ROUTINES_CACHE_BUCKET).catch(() => []);
  const items: AutomationItem[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.data_json) as AutomationItem;
      if (parsed && typeof parsed.id === 'string' && parsed.id.trim()) {
        items.push(parsed);
      }
    } catch {
      // skip malformed cached row
    }
  }
  return items;
}

export async function saveCachedRoutines(items: readonly AutomationItem[]): Promise<number> {
  const now = new Date().toISOString();
  const rows: LocalAppCacheRow[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = String(item?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const updatedAt =
      typeof (item as unknown as { updated_at?: unknown }).updated_at === 'string'
        ? String((item as unknown as { updated_at?: unknown }).updated_at)
        : now;
    rows.push({
      id: `${ROUTINES_ID_PREFIX}${id}`,
      bucket: ROUTINES_CACHE_BUCKET,
      updated_at: updatedAt,
      data_json: JSON.stringify(item),
    });
  }
  return localDb.putAppsCache(ROUTINES_CACHE_BUCKET, rows).catch(() => 0);
}

export async function upsertCachedRoutine(item: AutomationItem): Promise<void> {
  const id = String(item?.id ?? '').trim();
  if (!id) return;
  const existing = await loadCachedRoutines();
  const next = [item, ...existing.filter((r) => r.id !== id)];
  await saveCachedRoutines(next);
}

export async function updateCachedRoutineStatus(
  automationId: string,
  status: 'active' | 'paused'
): Promise<void> {
  const id = automationId.trim();
  if (!id) return;
  const existing = await loadCachedRoutines();
  let found = false;
  const next = existing.map((r) => {
    if (r.id === id) {
      found = true;
      return { ...r, status };
    }
    return r;
  });
  if (found) {
    await saveCachedRoutines(next);
  }
}

export async function removeCachedRoutine(automationId: string): Promise<void> {
  const id = automationId.trim();
  if (!id) return;
  const existing = await loadCachedRoutines();
  const next = existing.filter((r) => r.id !== id);
  if (next.length !== existing.length) {
    await saveCachedRoutines(next);
  }
}
