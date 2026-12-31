/**
 * Agent work on this computer (owner 12-12): the commands the agents wait for right now (Ctrl+Shift+B / ⌘⇧B sends them to the
 * background), the jobs on this machine (the desktop's and the terminal's - one folder ~/.imperal-jobs), the tools
 * running now. The machine side is Rust (src-tauri/src/jobs.rs); this file calls the gateway's job doors the terminal
 * uses (webbee session._job_door): adopt a waited command as a job of its session, report a job's state.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import { invokeCommand, isTauriEnvironment } from './bridge';
import { isPreviewRuntime } from './ui-helpers';
import { tx } from './i18n';

export interface HeldCommand {
  req_id: string;
  session_id: string;
  command: string;
  title: string;
  started: number;
}

export interface LocalJob {
  name: string;
  id: string;
  n: number;
  session_part: string;
  session_id: string;
  title: string;
  command: string;
  state: string;
  exit_code: number | null;
  started: number;
  reported: string;
  poll: string;
}

export interface RunningTool {
  req_id: string;
  session_id: string;
  tool: string;
  what: string;
  started: number;
}

/** imperal_sdk.session_jobs.job_dir: the job folder the kernel names for a session and number */
export function jobDir(sessionId: string, n: number): string {
  let part = String(sessionId).replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!part || part.endsWith('.') || part.endsWith('-')) part += '_';
  return `$HOME/.imperal-jobs/${part}-${Math.trunc(n)}`;
}

export const JOBS_CHANGED_EVENT = 'imperal:local-jobs-changed';

function changed() {
  try {
    window.dispatchEvent(new CustomEvent(JOBS_CHANGED_EVENT));
  } catch {
    // no DOM events outside the app
  }
}

export interface RawHeldCommand {
  req_id?: string;
  session_id?: string;
  command: string;
  started: number;
}

/** PURE. Normalizes held commands from Rust `agent_held`, preserving server/runner `session_id` and `req_id`. */
export function normalizeHeldCommands(
  rows: readonly RawHeldCommand[],
  fallbackSessionId?: string
): HeldCommand[] {
  const fallback = typeof fallbackSessionId === 'string' ? fallbackSessionId.trim() : '';
  return rows.map((r, i) => {
    const sid =
      typeof r.session_id === 'string' && r.session_id.trim()
        ? r.session_id.trim()
        : fallback;
    const reqId =
      typeof r.req_id === 'string' && r.req_id.trim()
        ? r.req_id.trim()
        : `held-${sid || 'local'}-${i}`;
    return {
      req_id: reqId,
      session_id: sid,
      command: r.command,
      title: r.command.replace(/\s+/g, ' ').slice(0, 80),
      started: r.started,
    };
  });
}

/** PURE. Matches held commands belonging to a specific agent session (by any of its known IDs). */
export function filterHeldForSession(
  held: readonly HeldCommand[],
  sessionIds: ReadonlySet<string>
): HeldCommand[] {
  if (sessionIds.size === 0) return [];
  const parts = new Set<string>();
  for (const id of sessionIds) {
    if (!id) continue;
    parts.add(id);
    parts.add(jobSessionPart(id));
  }
  return held.filter((h) => {
    const sid = (h.session_id || '').trim();
    if (!sid) return false;
    return parts.has(sid) || parts.has(jobSessionPart(sid));
  });
}

/** PURE. Matches local background jobs (`~/.imperal-jobs`) belonging to a specific agent session. */
export function filterJobsForSession(
  jobs: readonly LocalJob[],
  sessionIds: ReadonlySet<string>
): LocalJob[] {
  if (sessionIds.size === 0) return [];
  const parts = new Set<string>();
  for (const id of sessionIds) {
    if (!id) continue;
    parts.add(id);
    parts.add(jobSessionPart(id));
  }
  return jobs.filter((j) => {
    const sid = (j.session_id || '').trim();
    const spart = (j.session_part || '').trim();
    return (Boolean(sid) && (parts.has(sid) || parts.has(jobSessionPart(sid)))) || (Boolean(spart) && parts.has(spart));
  });
}

/** imperal_sdk.session_jobs.session_part: canonical folder-safe session prefix. */
export function jobSessionPart(sessionId: string): string {
  let part = String(sessionId).replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!part || part.endsWith('.') || part.endsWith('-')) part += '_';
  return part;
}

export async function heldCommands(sessionId?: string): Promise<HeldCommand[]> {
  if (!isTauriEnvironment()) return [];
  // the terminal's executor runs the agents' commands (owner 12-14: one executor): it says what is waited for
  const rows = await invokeCommand<RawHeldCommand[]>('agent_held', { session_id: sessionId ?? null }).catch(() => []);
  return normalizeHeldCommands(Array.isArray(rows) ? rows : [], sessionId);
}

/**
 * Ctrl+Shift+B / ⌘⇧B: every command the agent of `sessionId` waits for becomes a job of the session - the
 * terminal's own code does it in its executor (the kernel gives the number, the folder takes the job's name, the
 * wait ends; the process is not touched). One line per command says what happened.
 */
export async function sendToBackground(sessionId: string): Promise<string[]> {
  const lines = await invokeCommand<string[]>('agent_to_background', { session_id: sessionId }).catch((err) => [String(err)]);
  changed();
  return lines;
}

export async function scanJobs(): Promise<LocalJob[]> {
  if (!isTauriEnvironment()) return [];
  return invokeCommand<LocalJob[]>('jobs_scan').catch(() => []);
}

export async function runningTools(): Promise<RunningTool[]> {
  if (!isTauriEnvironment()) return [];
  return invokeCommand<RunningTool[]>('jobs_running_tools').catch(() => []);
}

export async function cancelJob(name: string): Promise<void> {
  await invokeCommand('jobs_cancel', { name });
  changed();
}

/** Stop a command an agent waits for: its call returns, saying the person stopped it. */
export async function stopHeld(_reqId: string): Promise<void> {
  await invokeCommand('agent_stop_held');
  changed();
}

/** Take an ended job off this computer (its folder and log go). */
export async function forgetJob(name: string): Promise<void> {
  await invokeCommand('jobs_forget', { name });
  changed();
}

export async function jobLog(name: string): Promise<string> {
  return invokeCommand<string>('jobs_log', { name });
}

/** PURE. Whether a job's state is told now: never told, changed since, or a heartbeat (60 s) has passed. */
export function reportDue(prev: { state: string; at: number } | undefined, state: string, now: number, heartbeatMs = 60_000): boolean {
  return !prev || prev.state !== state || now - prev.at >= heartbeatMs;
}

let reporterStarted = false;

/**
 * The desktop's watch over the jobs it adopted (webbee jobwatch.watch): every 5 s each unfinished one's poll output
 * goes to the kernel (door .../jobs/{n}/report) when its state changed or a minute passed; the kernel reads it with
 * its own reader and, at the end, tells the session. The terminal reports its own jobs.
 */
export function startJobReporter(): () => void {
  if (reporterStarted || !isTauriEnvironment()) return () => {};
  reporterStarted = true;
  const told = new Map<string, { state: string; at: number }>();
  const retryAt = new Map<string, number>();
  const misses = new Map<string, number>();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const job of await scanJobs()) {
        if (!job.session_id || job.reported || !job.poll) continue;
        const key = job.name;
        const now = Date.now();
        if ((retryAt.get(key) ?? 0) > now || !reportDue(told.get(key), job.state, now)) continue;
        let answer: { ok?: boolean; ended?: boolean; state?: string } | null = null;
        try {
          answer = await api.gateway(
            `/v1/agent/sessions/${encodeURIComponent(job.session_id)}/jobs/${job.n}/report`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stdout: job.poll }), silent: true }
          );
        } catch {
          answer = null;
        }
        if (!answer || typeof answer !== 'object') {
          retryAt.set(key, now + 15_000);
          continue;
        }
        told.set(key, { state: job.state, at: now });
        if (answer.ok) {
          misses.delete(key);
          if (answer.ended) {
            await invokeCommand('jobs_mark_reported', { name: job.name, state: String(answer.state || job.state) }).catch(() => {});
            changed();
          }
          continue;
        }
        const m = (misses.get(key) ?? 0) + 1;
        misses.set(key, m);
        if (m >= 3 && !['running', ''].includes(job.state)) {
          // the kernel holds no such job of this session: nothing more to tell
          await invokeCommand('jobs_mark_reported', { name: job.name, state: 'unknown' }).catch(() => {});
        }
      }
    } finally {
      busy = false;
    }
  };
  // Adaptive reporting loop: 5s when jobs exist on this machine, 30s when idle; wakes immediately on JOBS_CHANGED_EVENT.
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const schedule = async () => {
    if (stopped) return;
    await tick();
    if (stopped) return;
    const jobs = await scanJobs().catch(() => []);
    const hasPending = jobs.some((j) => j.session_id && (!j.reported || j.state === 'running'));
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const nextDelay = hasPending ? (hidden ? 15_000 : 5_000) : 30_000;
    timerId = setTimeout(() => void schedule(), nextDelay);
  };
  const wake = () => {
    if (stopped) return;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    void schedule();
  };
  window.addEventListener(JOBS_CHANGED_EVENT, wake);
  void schedule();
  return () => {
    stopped = true;
    if (timerId !== null) clearTimeout(timerId);
    window.removeEventListener(JOBS_CHANGED_EVENT, wake);
    reporterStarted = false;
  };
}

export interface LocalWork {
  held: HeldCommand[];
  jobs: LocalJob[];
  tools: RunningTool[];
}

/** Sample work for the browser preview (no machine behind it), so the Tasks list can be seen and checked. */
function previewWork(): LocalWork {
  const now = Date.now() / 1000;
  const job = (n: number, title: string, state: string, ago: number, code: number | null, sid = 'ses_desktop_demo'): LocalJob => ({
    name: `${sid}-${n}`, id: `j${n}`, n, session_part: sid, session_id: sid === 'ses_desktop_demo' ? sid : '',
    title, command: title, state, exit_code: code, started: now - ago, reported: state === 'running' ? '' : state, poll: '',
  });
  return {
    held: [{ req_id: 'r1', session_id: 'ses_desktop_demo', command: 'pnpm test --run', title: 'pnpm test --run', started: now - 72 }],
    tools: [{ req_id: 'r2', session_id: 'ses_desktop_demo', tool: 'grep_code', what: 'useLocalWork', started: now - 2 }],
    jobs: [
      job(4, 'Vite preview on 127.0.0.1:1421 for visual QA of the Coworking hub', 'running', 3 * 3600, null, 'ses_terminal_demo'),
      job(3, 'cargo test --lib jobs', 'done', 1800, 0),
      job(2, 'set -euo pipefail; ssh -o BatchMode=yes build-host make release', 'failed', 5400, 2, 'ses_terminal_demo'),
      job(1, 'Wazuh 30d password-auth scan', 'done', 3 * 86400, 0, 'ses_terminal_demo'),
    ],
  };
}

const EMPTY_LOCAL_WORK: LocalWork = { held: [], jobs: [], tools: [] };

function localWorkSignature(work: LocalWork): string {
  const heldSig = work.held.map((h) => `${h.req_id}:${h.session_id}:${h.started}`).join('|');
  const jobsSig = work.jobs
    .map((j) => `${j.name}:${j.state}:${j.exit_code ?? ''}:${j.reported}:${j.started}`)
    .join('|');
  const toolsSig = work.tools.map((t) => `${t.req_id}:${t.session_id}:${t.tool}:${t.started}`).join('|');
  return `${heldSig}#${jobsSig}#${toolsSig}`;
}

let sharedLocalWork: LocalWork = EMPTY_LOCAL_WORK;
let sharedLocalWorkSig = localWorkSignature(EMPTY_LOCAL_WORK);
const localWorkListeners = new Set<() => void>();
let localWorkPollerStop: (() => void) | null = null;
let localWorkInFlight = false;

function notifyLocalWorkListeners(): void {
  for (const listener of localWorkListeners) {
    try {
      listener();
    } catch {
      // isolate listener errors
    }
  }
}

async function pollSharedLocalWork(): Promise<LocalWork> {
  if (!isTauriEnvironment()) return sharedLocalWork;
  if (localWorkInFlight) return sharedLocalWork;
  localWorkInFlight = true;
  try {
    const [held, jobs, tools] = await Promise.all([heldCommands(), scanJobs(), runningTools()]);
    const next: LocalWork = { held, jobs, tools };
    const nextSig = localWorkSignature(next);
    if (nextSig !== sharedLocalWorkSig) {
      sharedLocalWork = next;
      sharedLocalWorkSig = nextSig;
      notifyLocalWorkListeners();
    }
    return sharedLocalWork;
  } finally {
    localWorkInFlight = false;
  }
}

function ensureLocalWorkPoller(): void {
  if (localWorkPollerStop || !isTauriEnvironment()) return;
  let stop = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const scheduleNext = (delayMs: number) => {
    if (stop) return;
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(() => {
      timerId = null;
      void tick();
    }, delayMs);
  };

  const tick = async () => {
    if (stop) return;
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (hidden) {
      scheduleNext(15_000);
      return;
    }
    const latest = await pollSharedLocalWork();
    if (stop) return;
    const active =
      latest.held.length > 0 ||
      latest.tools.length > 0 ||
      latest.jobs.some((j) => j.state === 'running');
    scheduleNext(active ? 2_000 : 15_000);
  };

  const wake = () => {
    if (stop) return;
    scheduleNext(0);
  };

  // Defer the initial scan by one animation frame so opening Agent/Tasks tabs paints immediately without IPC stall.
  scheduleNext(80);
  window.addEventListener(JOBS_CHANGED_EVENT, wake);
  document.addEventListener('visibilitychange', wake);

  localWorkPollerStop = () => {
    stop = true;
    if (timerId !== null) clearTimeout(timerId);
    window.removeEventListener(JOBS_CHANGED_EVENT, wake);
    document.removeEventListener('visibilitychange', wake);
    localWorkPollerStop = null;
  };
}

/** Staged startup pre-warm: populates local jobs/held state in background once the app frame is interactive. */
export function prewarmLocalWork(): void {
  if (!isTauriEnvironment()) return;
  void pollSharedLocalWork();
}

/** Everything that runs on this computer now: single shared poller, structural dedup (0 redundant renders). */
export function useLocalWork(enabled = true): LocalWork {
  const [work, setWork] = useState<LocalWork>(() =>
    isPreviewRuntime() ? previewWork() : sharedLocalWork
  );
  useEffect(() => {
    if (!enabled || !isTauriEnvironment()) return;
    const onUpdate = () => setWork(sharedLocalWork);
    localWorkListeners.add(onUpdate);
    setWork(sharedLocalWork);
    ensureLocalWorkPoller();
    return () => {
      localWorkListeners.delete(onUpdate);
      if (localWorkListeners.size === 0 && localWorkPollerStop) {
        localWorkPollerStop();
      }
    };
  }, [enabled]);
  return work;
}

/** "3 min 12 s" / "45 s" */
export function sinceText(startedSecs: number, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.floor(nowMs / 1000 - startedSecs));
  if (secs >= 3600) return tx('localJobs.h_min', { p: Math.floor(secs / 3600), p2: Math.floor((secs % 3600) / 60) });
  if (secs >= 60) return tx('localJobs.min_s', { p: Math.floor(secs / 60), p2: secs % 60 });
  return tx('localJobs.s', { secs });
}
