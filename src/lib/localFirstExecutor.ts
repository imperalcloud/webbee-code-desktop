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
  isLocalRoutineId,
  type LocalMutationEntry,
  type LocalMutationExecResult,
} from './localFirstSync';
import { isDraftConversationId, localDb } from './localDb';

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function classifyError(
  err: unknown,
  opts?: { treat404AsDone?: boolean }
): LocalMutationExecResult {
  if (opts?.treat404AsDone && isHttpNotFoundError(err)) {
    return { status: 'done' };
  }
  const msg = errMsg(err);
  if (isHttpForbiddenError(err)) {
    return { status: 'reject', error: msg, forbidden: true };
  }
  if (isNetworkFailure(msg)) {
    return { status: 'retry', error: msg };
  }
  if (/\bHTTP\s*5\d\d\b|\b50[0234]\b/i.test(msg)) {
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
        let realId = '';
        let createdTitle: string | null = p.title;
        let createdEntity: unknown = null;

        if (isTauriEnvironment()) {
          const created = await invokeCommand<{
            id?: string;
            conversation_id?: string;
            title?: string;
            project_id?: string | null;
          }>('create_conversation', {
            title: p.title,
            project_id: cleanPid ?? undefined,
          });
          realId = String(created?.id || created?.conversation_id || '').trim();
          createdTitle = created?.title?.trim() || p.title;
          createdEntity = created;
        } else {
          const raw = await api.createConversation(p.title, undefined, cleanPid);
          realId = String(raw?.id || raw?.conversation_id || '').trim();
          createdTitle = (typeof raw?.title === 'string' && raw.title.trim()) || p.title;
          createdEntity = raw;
        }

        if (!realId) {
          return { status: 'retry', error: 'Server did not return conversation id' };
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
        return classifyError(err);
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
