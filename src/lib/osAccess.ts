import { useCallback, useEffect, useState } from 'react';
import { invokeCommand, isTauriEnvironment } from './bridge';
import type { WorkspaceProject } from '@imperal/ui-kit/work';

export type WorkspaceScope = 'computer' | 'folder';

export type OsAccessLevel = 'full' | 'standard' | 'sandboxed' | 'restricted';

export type LinuxSandboxKind = 'native' | 'appimage' | 'flatpak' | 'snap';

export type OsAccessGuidanceCode =
  | 'macos_full_disk_access'
  | 'windows_controlled_folder_access'
  | 'linux_flatpak_sandbox'
  | 'linux_snap_sandbox'
  | 'linux_home_unreadable'
  | string;

/** Mirrors `src-tauri/src/os_access.rs::OsFileAccessStatus` 1-to-1. */
export interface OsFileAccessStatus {
  os: 'macos' | 'windows' | 'linux' | string;
  home_dir: string;
  home_label: string;
  access_level: OsAccessLevel;
  home_readable: boolean;
  full_disk_access?: boolean | null;
  sandbox?: LinuxSandboxKind | string | null;
  accessible_roots: string[];
  can_open_os_settings: boolean;
  guidance_code?: OsAccessGuidanceCode | null;
}

export interface StartAgentTurnRequestPayload {
  workspace_root: string;
  workspace_scope: WorkspaceScope;
  task: string;
  mode: string;
  model_tier: string | null;
  marathon: boolean;
  slot_id: string;
  session_id: string | null;
  project_id: string | null;
  conversation_id: string | null;
  kernel_notes: boolean;
  file_refs: Array<{ file_id: string; name: string }> | null;
  surface: string | null;
  steer_iid: string | null;
  label: string | null;
}

/**
 * Normalizes the payload passed to Tauri `start_agent_turn` so `workspace_root`
 * is always a string (`""` in computer-wide mode without a folder, never `null`).
 */
export function buildStartAgentTurnRequest(input: {
  workspace_root?: string | null;
  workspace_scope?: WorkspaceScope | null;
  task: string;
  mode: string;
  model_tier?: string | null;
  marathon: boolean;
  slot_id: string;
  session_id?: string | null;
  project_id?: string | null;
  conversation_id?: string | null;
  kernel_notes: boolean;
  file_refs?: Array<{ file_id: string; name?: string | null }> | null;
  surface?: string | null;
  steer_iid?: string | null;
  label?: string | null;
}): StartAgentTurnRequestPayload {
  const cleanRoot = typeof input.workspace_root === 'string' ? input.workspace_root.trim() : '';
  const scope: WorkspaceScope = cleanRoot
    ? input.workspace_scope === 'computer'
      ? 'computer'
      : 'folder'
    : input.workspace_scope === 'folder'
      ? 'folder'
      : 'computer';
  const normalizedRefs =
    input.file_refs && input.file_refs.length > 0
      ? input.file_refs.map((ref) => ({
          file_id: ref.file_id,
          name: typeof ref.name === 'string' ? ref.name : '',
        }))
      : null;

  return {
    workspace_root: cleanRoot,
    workspace_scope: scope,
    task: input.task,
    mode: input.mode,
    model_tier: input.model_tier?.trim() || null,
    marathon: Boolean(input.marathon),
    slot_id: input.slot_id,
    session_id: input.session_id?.trim() || null,
    project_id: input.project_id?.trim() || null,
    conversation_id: input.conversation_id?.trim() || null,
    kernel_notes: Boolean(input.kernel_notes),
    file_refs: normalizedRefs,
    surface: input.surface?.trim() || null,
    steer_iid: input.steer_iid?.trim() || null,
    label: input.label?.trim() || null,
  };
}

/**
 * Resolves the effective workspace scope for a Desktop agent session.
 * A bound local folder strictly confines the agent (`'folder'`);
 * otherwise on Desktop the agent starts at the user's home directory (`~`) with `'computer'` scope.
 */
export function resolveSessionWorkspaceScope(
  session?: {
    project?: WorkspaceProject | null;
    workspaceScope?: WorkspaceScope | null;
  } | null
): WorkspaceScope {
  if (session?.project?.path && session.project.path.trim().length > 0) {
    return 'folder';
  }
  return session?.workspaceScope === 'folder' ? 'folder' : 'computer';
}

/**
 * Detects whether a cloud conversation originated from a remote surface (Telegram, iOS, Web, etc.)
 * and should remain cloud-only until the user explicitly connects this computer or picks a folder.
 */
export function isRemoteCloudConversation(
  conv?: {
    surface?: string | null;
  } | null
): boolean {
  if (!conv) return false;
  const surface = String(conv.surface || '').trim().toLowerCase();
  if (!surface) return true;
  return !['desktop', 'local', 'agent', 'terminal', 'cli', 'webbee-code', 'webbee-desktop'].includes(surface);
}

/** Human-readable OS label for UI cards and indicators. */
export function osDisplayName(os?: string | null): string {
  const norm = String(os || '').trim().toLowerCase();
  if (norm === 'macos' || norm === 'darwin') return 'macOS';
  if (norm === 'windows' || norm === 'win32') return 'Windows';
  if (norm === 'linux') return 'Linux';
  return norm ? norm.toUpperCase() : 'Desktop';
}

let cachedStatus: OsFileAccessStatus | null = null;
let inflightStatus: Promise<OsFileAccessStatus> | null = null;

export async function getOsFileAccessStatus(force = false): Promise<OsFileAccessStatus> {
  if (!force && cachedStatus) return cachedStatus;
  if (!force && inflightStatus) return inflightStatus;
  const req = invokeCommand<OsFileAccessStatus>('get_os_file_access_status')
    .then((res) => {
      cachedStatus = res;
      return res;
    })
    .finally(() => {
      inflightStatus = null;
    });
  inflightStatus = req;
  return req;
}

export async function openOsFileAccessSettings(): Promise<boolean> {
  try {
    return await invokeCommand<boolean>('open_os_file_access_settings');
  } catch {
    return false;
  }
}

export function clearOsFileAccessCache(): void {
  cachedStatus = null;
  inflightStatus = null;
}

/**
 * React hook returning live OS file-access status on Desktop, automatically refreshing
 * when the window regains focus (e.g. after granting Full Disk Access in macOS System Settings).
 */
export function useOsFileAccessStatus(enabled = true): {
  status: OsFileAccessStatus | null;
  loading: boolean;
  refresh: () => Promise<void>;
  openSettings: () => Promise<boolean>;
} {
  const [status, setStatus] = useState<OsFileAccessStatus | null>(() =>
    enabled ? cachedStatus : null
  );
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const next = await getOsFileAccessStatus(true);
      setStatus(next);
    } catch {
      // Non-fatal in non-Tauri / restricted runtimes
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void getOsFileAccessStatus(false)
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {});

    if (typeof window === 'undefined' || !isTauriEnvironment()) {
      return () => {
        active = false;
      };
    }

    const onFocus = () => {
      void getOsFileAccessStatus(true)
        .then((res) => {
          if (active) setStatus(res);
        })
        .catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled]);

  const openSettings = useCallback(async () => {
    return openOsFileAccessSettings();
  }, []);

  return { status, loading, refresh, openSettings };
}
