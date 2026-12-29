/**
 * Background Executor for Local-First Optimistic Mutations (`src/lib/localFirstSync.ts`).
 *
 * Runs asynchronously in the background worker started by `App.tsx`.
 * Every action has ALREADY been applied to UI state and local persistence in 0 ms;
 * this executor solely pushes each queued mutation to the Imperal Gateway
 * (via Tauri Rust IPC or browser API client) and reports promotion / retry / rejection.
 */

import { api } from './api';
import { invokeCommand, isTauriEnvironment } from './bridge';
import {
  createCloudChatProject,
  deleteCloudChatProject,
  loadChatProjects,
  loadConversationProjectMap,
  persistProjectsToLocalDb,
  saveChatProjects,
  saveConversationProjectMap,
  updateCloudChatProject,
} from '../features/conversations/chatProjectsStore';
import { getProjectFolder, setProjectFolder } from './projectFolders';
import { isNetworkFailure } from './outbox';
import {
  createRoutineOnBackend,
  deleteRoutineOnBackend,
  toggleRoutinePauseOnBackend,
} from './projectRoutines';
import { realtimeSync } from './realtimeSync';
import { isHttpForbiddenError, isHttpNotFoundError } from './scopedDeletion';
import {
  isConversationCreateTracked,
  isLocalRoutineId,
  recordExternalPromotion,
  resolvePromotedId,
  waitForConversationPromoted,
  type LocalMutationEntry,
  type LocalMutationExecResult,
} from './localFirstSync';
import { isDraftConversationId, localDb } from './localDb';

const singleFlightDraftPromotions = new Map<string, Promise<string | null>>();

/**
 * Single-flight, idempotent draft -> canonical conversation promoter shared by
 * `ConversationsView.handleSendText` and `App.tsx` outbox worker.
 *
 * Guarantees at most ONE `POST /v1/conversations` per `draft-*` ID even under
 * concurrent calls from the UI send path, outbox drain, and localFirstSync worker.
 */
export async function promoteDraftConversationOnce(
  draftId: string,
  opts: {
    title: string;
    projectId?: string | null;
    waitTimeoutMs?: number;
  }
): Promise<string | null> {
  const cleanDraft = draftId.trim();
  if (!cleanDraft) return null;
  if (!isDraftConversationId(cleanDraft)) return cleanDraft;

  const alreadyResolved = resolvePromotedId(cleanDraft);
  if (alreadyResolved && !isDraftConversationId(alreadyResolved)) {
    return alreadyResolved;
  }

  const existingPromise = singleFlightDraftPromotions.get(cleanDraft);
  if (existingPromise) return existingPromise;

  const run = (async (): Promise<string | null> => {
    try {
      const waited = await waitForConversationPromoted(cleanDraft, opts.waitTimeoutMs ?? 20_000);
      if (waited && !isDraftConversationId(waited)) {
        return waited;
      }

      const resolvedAfterWait = resolvePromotedId(cleanDraft);
      if (resolvedAfterWait && !isDraftConversationId(resolvedAfterWait)) {
        return resolvedAfterWait;
      }

      // If localFirstSync already owns or settled this draft's conv_create, NEVER issue a second POST.
      if (isConversationCreateTracked(cleanDraft)) {
        return null;
      }

      const cleanPid = opts.projectId?.trim() || null;
      const cleanTitle = opts.title.trim() || 'Webbee Desktop Chat';
      const rawResp = isTauriEnvironment()
        ? await invokeCommand<unknown>('create_conversation', {
            title: cleanTitle,
            project_id: cleanPid ?? undefined,
          })
        : await api.createConversation(cleanTitle, undefined, cleanPid);

      const extracted = extractCreatedConversation(rawResp);
      if (!extracted.id) {
        return null;
      }
      const createdTitle = extracted.title || cleanTitle;
      await realtimeSync.promoteDraftToReal(cleanDraft, extracted.id, createdTitle).catch(() => null);
      if (cleanPid) {
        await localDb.patchConversation(extracted.id, { project_id: cleanPid }).catch(() => {});
      }
      remapLocalConvProjectMapForConv(cleanDraft, extracted.id, cleanPid);
      recordExternalPromotion('conversation', cleanDraft, extracted.id, createdTitle);
      return extracted.id;
    } finally {
      singleFlightDraftPromotions.delete(cleanDraft);
    }
  })();

  singleFlightDraftPromotions.set(cleanDraft, run);
  return run;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Extract canonical conversation metadata from any gateway `POST /v1/conversations` shape:
 * `{ active_id, conversation: { id, title, project_id, ... } }`, `{ data: { id, ... } }`, or flat `{ id, ... }`.
 */
export function extractCreatedConversation(raw: unknown): {
  id: string;
  title: string | null;
  projectId: string | null;
  surface: string | null;
  entity: Record<string, unknown> | null;
} {
  if (!raw || typeof raw !== 'object') {
    return { id: '', title: null, projectId: null, surface: null, entity: null };
  }
  const obj = raw as Record<string, unknown>;
  const nestedConv =
    obj.conversation && typeof obj.conversation === 'object'
      ? (obj.conversation as Record<string, unknown>)
      : obj.data && typeof obj.data === 'object'
        ? (obj.data as Record<string, unknown>)
        : obj;
  const pickStr = (...vals: unknown[]): string => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const id = pickStr(
    nestedConv.id,
    nestedConv.conversation_id,
    obj.id,
    obj.conversation_id,
    obj.active_id
  );
  const title = pickStr(nestedConv.title, nestedConv.name, obj.title, obj.name) || null;
  const projectId = pickStr(nestedConv.project_id, obj.project_id) || null;
  const surface =
    pickStr(
      nestedConv.primary_surface,
      nestedConv.surface,
      obj.primary_surface,
      obj.surface
    ) || null;
  return { id, title, projectId, surface, entity: nestedConv };
}

function extractRetryAfterMs(err: unknown, msg: string): number | undefined {
  if (err && typeof err === 'object' && 'retryAfterMs' in err) {
    const v = (err as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      return Math.min(Math.round(v), 120_000);
    }
  }
  const matchMs = msg.match(/retry_after_ms\s*=\s*(\d+)/i);
  if (matchMs) {
    const n = Number(matchMs[1]);
    if (Number.isFinite(n) && n > 0) return Math.min(n, 120_000);
  }
  const matchSec = msg.match(/retry[_-]?after\s*[=:]\s*(\d+(?:\.\d+)?)/i);
  if (matchSec) {
    const n = Number(matchSec[1]);
    if (Number.isFinite(n) && n > 0) return Math.min(Math.round(n * 1000), 120_000);
  }
  return undefined;
}

function isHttpRateLimitError(err: unknown, msg: string): boolean {
  if (err && typeof err === 'object' && 'status' in err && (err as { status?: unknown }).status === 429) {
    return true;
  }
  return /\bHTTP\s*429\b|\b429\b|too\s+many\s+requests|rate[\s_-]*limit/i.test(msg);
}

function classifyError(
  err: unknown,
  opts?: { treat404AsDone?: boolean; nonIdempotentCreate?: boolean }
): LocalMutationExecResult {
  if (opts?.treat404AsDone && isHttpNotFoundError(err)) {
    return { status: 'done' };
  }
  const msg = errMsg(err);
  if (isHttpForbiddenError(err)) {
    return { status: 'reject', error: msg, forbidden: true };
  }
  if (isHttpRateLimitError(err, msg)) {
    const retryAfterMs = extractRetryAfterMs(err, msg) ?? 2_500;
    return { status: 'retry', error: msg, retryAfterMs };
  }
  if (isNetworkFailure(msg)) {
    return { status: 'retry', error: msg };
  }
  if (/\bHTTP\s*5\d\d\b|\b50[0234]\b/i.test(msg)) {
    // Non-idempotent POST creates (e.g. POST /v1/conversations) must NOT infinite-retry on 500
    // if the gateway already persisted the row before failing; allow localFirstSync's bounded cap only for 502/503/504.
    if (opts?.nonIdempotentCreate && /\bHTTP\s*500\b|\b500\b/i.test(msg)) {
      return { status: 'reject', error: msg, forbidden: false };
    }
    return { status: 'retry', error: msg };
  }
  return { status: 'reject', error: msg, forbidden: false };
}

function classifyProjectError(
  errorText: string | null | undefined,
  opts?: { treat404AsDone?: boolean }
): LocalMutationExecResult {
  const msg = (errorText || '').trim() || 'Gateway request failed';
  if (opts?.treat404AsDone && /\b404\b|not\s+found/i.test(msg)) {
    return { status: 'done' };
  }
  if (/\b403\b|forbidden|permission\s+denied/i.test(msg)) {
    return { status: 'reject', error: msg, forbidden: true };
  }
  if (isHttpRateLimitError(null, msg)) {
    const retryAfterMs = extractRetryAfterMs(null, msg) ?? 2_500;
    return { status: 'retry', error: msg, retryAfterMs };
  }
  if (isNetworkFailure(msg) || /\bHTTP\s*5\d\d\b|\b50[0234]\b/i.test(msg)) {
    return { status: 'retry', error: msg };
  }
  return { status: 'reject', error: msg, forbidden: false };
}

function remapLocalConvProjectMapForConv(tempId: string, realId: string, projectId: string | null): void {
  try {
    const map = loadConversationProjectMap();
    let changed = false;
    const inherited = map[tempId] ?? null;
    if (tempId in map) {
      delete map[tempId];
      changed = true;
    }
    const targetPid = projectId ?? inherited;
    if (targetPid && map[realId] !== targetPid) {
      map[realId] = targetPid;
      changed = true;
    }
    if (changed) saveConversationProjectMap(map);
  } catch {
    // non-fatal
  }
}

async function remapLocalStorageForPromotedProject(
  tempId: string,
  realProject: { id: string; name: string } & Record<string, unknown>
): Promise<void> {
  try {
    const folder = getProjectFolder(tempId);
    if (folder) {
      setProjectFolder(realProject.id, folder);
      setProjectFolder(tempId, null);
    }
  } catch {
    // non-fatal
  }

  try {
    const existing = loadChatProjects();
    const next = existing.map((proj) =>
      proj.id === tempId ? ({ ...proj, ...realProject, pending_cloud: undefined } as typeof proj) : proj
    );
    if (!next.some((proj) => proj.id === realProject.id)) {
      next.unshift(realProject as unknown as (typeof existing)[number]);
    }
    saveChatProjects(next);
    persistProjectsToLocalDb(next);
  } catch {
    // non-fatal
  }

  try {
    const map = loadConversationProjectMap();
    let changed = false;
    for (const [cid, pid] of Object.entries(map)) {
      if (pid === tempId) {
        map[cid] = realProject.id;
        changed = true;
      }
    }
    if (changed) saveConversationProjectMap(map);
  } catch {
    // non-fatal
  }

  try {
    const convs = await localDb.listConversations(true);
    for (const row of convs) {
      if ((row.project_id || '').trim() === tempId) {
        await localDb.patchConversation(row.id, { project_id: realProject.id }).catch(() => {});
      }
    }
  } catch {
    // non-fatal
  }
}

export async function executeLocalMutation(
  entry: LocalMutationEntry
): Promise<LocalMutationExecResult> {
  const p = entry.payload;

  switch (p.kind) {
    case 'conv_create': {
      try {
        const cleanPid = p.projectId?.trim() || null;
        let rawResp: unknown;

        if (isTauriEnvironment()) {
          rawResp = await invokeCommand<unknown>('create_conversation', {
            title: p.title,
            project_id: cleanPid ?? undefined,
          });
        } else {
          rawResp = await api.createConversation(p.title, undefined, cleanPid);
        }

        const extracted = extractCreatedConversation(rawResp);
        const realId = extracted.id;
        const createdTitle = extracted.title || p.title;
        const createdEntity = extracted.entity ?? rawResp;

        if (!realId) {
          // Server accepted the request (2xx) without returning a parseable ID:
          // NEVER return 'retry' here — retrying a 2xx POST every 15s replicates chats infinitely!
          return { status: 'reject', error: 'Server did not return conversation id', forbidden: false };
        }

        await realtimeSync
          .promoteDraftToReal(p.tempId, realId, createdTitle)
          .catch(() => null);
        if (cleanPid) {
          await localDb.patchConversation(realId, { project_id: cleanPid }).catch(() => {});
        }
        remapLocalConvProjectMapForConv(p.tempId, realId, cleanPid);

        return {
          status: 'done',
          promotedId: realId,
          promotedTitle: createdTitle,
          promotedEntity: createdEntity,
        };
      } catch (err) {
        return classifyError(err, { nonIdempotentCreate: true });
      }
    }

    case 'conv_rename': {
      if (isDraftConversationId(p.convId)) {
        return { status: 'done' };
      }
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('rename_conversation', {
            conversation_id: p.convId,
            title: p.title,
          });
        } else {
          await api.renameConversation(p.convId, p.title);
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'conv_pin': {
      if (isDraftConversationId(p.convId)) {
        return { status: 'done' };
      }
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('update_conversation', {
            conversation_id: p.convId,
            pinned: p.pinned,
          });
        } else {
          await api.updateConversation(p.convId, { pinned: p.pinned });
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'conv_assign_project': {
      if (isDraftConversationId(p.convId)) {
        return { status: 'done' };
      }
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('update_conversation', {
            conversation_id: p.convId,
            project_id: p.projectId,
            clear_project: p.projectId === null,
          });
        } else {
          await api.updateConversation(p.convId, { project_id: p.projectId ?? '' });
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'conv_delete': {
      if (isDraftConversationId(p.convId)) {
        return { status: 'done' };
      }
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('delete_conversation', {
            conversation_id: p.convId,
          });
        } else {
          await api.deleteConversation(p.convId);
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'project_create': {
      try {
        const res = await createCloudChatProject({
          name: p.name,
          description: p.description ?? null,
          icon: p.icon ?? null,
          color: p.color ?? null,
        });
        if (res.mode === 'cloud' && res.project) {
          await remapLocalStorageForPromotedProject(
            p.tempId,
            res.project as unknown as { id: string; name: string } & Record<string, unknown>
          );
          return {
            status: 'done',
            promotedId: res.project.id,
            promotedTitle: res.project.name,
            promotedEntity: res.project,
          };
        }
        if (res.mode === 'fallback') {
          return { status: 'done' };
        }
        return classifyProjectError(res.error);
      } catch (err) {
        return classifyError(err);
      }
    }

    case 'project_rename': {
      try {
        const res = await updateCloudChatProject(p.projectId, { name: p.name });
        if (res.mode === 'cloud' || res.mode === 'fallback') {
          return { status: 'done', promotedEntity: res.project ?? undefined };
        }
        return classifyProjectError(res.error, { treat404AsDone: true });
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'project_delete': {
      try {
        const res = await deleteCloudChatProject(p.projectId);
        if (res.mode === 'cloud' || res.mode === 'fallback') {
          return { status: 'done' };
        }
        return classifyProjectError(res.error, { treat404AsDone: true });
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'agent_rename': {
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('set_agent_session_label', {
            session_id: p.sessionId,
            label: p.label,
          });
        } else {
          await api.setAgentSessionLabel(p.sessionId, p.label);
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'agent_mode': {
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('set_agent_mode', {
            session_id: p.sessionId,
            mode: p.mode,
          });
        } else {
          await api.setAgentSessionMode(p.sessionId, p.mode);
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'agent_tier': {
      try {
        if (isTauriEnvironment()) {
          await invokeCommand('set_agent_tier', {
            session_id: p.sessionId,
            tier: p.tier,
          });
        } else {
          await api.setAgentSessionTier(p.sessionId, p.tier);
        }
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'routine_create': {
      try {
        const created = await createRoutineOnBackend(p.request);
        const realId = String((created.item as unknown as Record<string, unknown>)?.id || '').trim();
        return {
          status: 'done',
          promotedId: realId || undefined,
          promotedEntity: created.item,
        };
      } catch (err) {
        return classifyError(err);
      }
    }

    case 'routine_pause': {
      if (isLocalRoutineId(p.automationId)) {
        return { status: 'done' };
      }
      try {
        await toggleRoutinePauseOnBackend(p.automationId, p.currentlyPaused);
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }

    case 'routine_delete': {
      if (isLocalRoutineId(p.automationId)) {
        return { status: 'done' };
      }
      try {
        await deleteRoutineOnBackend(p.automationId);
        return { status: 'done' };
      } catch (err) {
        return classifyError(err, { treat404AsDone: true });
      }
    }
  }
}
