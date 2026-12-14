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

export async function heldCommands(sessionId?: string): Promise<HeldCommand[]> {
  if (!isTauriEnvironment()) return [];
  return invokeCommand<HeldCommand[]>('jobs_held', { session_id: sessionId ?? null }).catch(() => []);
}

/**
 * Ctrl+Shift+B / ⌘⇧B: every command the agent of `sessionId` waits for becomes a job of the session - the kernel gives its
 * number (door .../jobs/adopt), the folder takes the job's name, the wait ends; the process is not touched. Returns
 * one line per command saying what happened. A command the kernel did not take stays in front, with the reason.
 */
export async function sendToBackground(sessionId: string, isRu: boolean): Promise<string[]> {
  const held = await heldCommands(sessionId);
  const lines: string[] = [];
  for (const h of held) {
    let got: { ok?: boolean; n?: number; dir?: string; error?: string } | null = null;
    try {
      got = await api.gateway(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/jobs/adopt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: h.command.slice(0, 2000), title: h.title, started_ts: h.started }),
        silent: true,
      });
    } catch (err) {
      got = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const n = Number(got?.n || 0);
    // the folder is the one the SDK names for this session and number - what the answer says of it is compared,
    // never used
    if (!got?.ok || n < 1 || got.dir !== jobDir(sessionId, n)) {
      lines.push(
        isRu
          ? `Не ушло в фон: ${got?.error || 'ядро не дало номер задачи'} - «${h.title}» продолжает выполняться здесь`
          : `Not sent to the background: ${got?.error || 'the kernel gave it no job number'} - "${h.title}" stays in front`
      );
      continue;
    }
    try {
      const id = await invokeCommand<string>('jobs_release', { req_id: h.req_id, n });
      lines.push(isRu ? `${id} в фоне: «${h.title}» - смотри «Задачи»` : `${id} in the background: "${h.title}" - see Tasks`);
    } catch (err) {
      lines.push(isRu ? `Не ушло в фон: ${String(err)}` : `Not sent to the background: ${String(err)}`);
    }
  }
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
export async function stopHeld(reqId: string): Promise<void> {
  await invokeCommand('jobs_stop_held', { req_id: reqId });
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
  const timer = setInterval(() => void tick(), 5000);
  void tick();
  return () => {
    clearInterval(timer);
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

/** Everything that runs on this computer now, refreshed every 2 s and at once when it changed. */
export function useLocalWork(enabled = true): LocalWork {
  const [work, setWork] = useState<LocalWork>(() => (isPreviewRuntime() ? previewWork() : { held: [], jobs: [], tools: [] }));
  useEffect(() => {
    if (!enabled || !isTauriEnvironment()) return;
    let stop = false;
    const load = async () => {
      const [held, jobs, tools] = await Promise.all([heldCommands(), scanJobs(), runningTools()]);
      if (!stop) setWork({ held, jobs, tools });
    };
    void load();
    const timer = setInterval(() => void load(), 2000);
    window.addEventListener(JOBS_CHANGED_EVENT, load);
    return () => {
      stop = true;
      clearInterval(timer);
      window.removeEventListener(JOBS_CHANGED_EVENT, load);
    };
  }, [enabled]);
  return work;
}

/** "3 min 12 s" / "45 s" */
export function sinceText(startedSecs: number, isRu: boolean, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.floor(nowMs / 1000 - startedSecs));
  if (secs >= 3600) return isRu ? `${Math.floor(secs / 3600)} ч ${Math.floor((secs % 3600) / 60)} мин` : `${Math.floor(secs / 3600)} h ${Math.floor((secs % 3600) / 60)} min`;
  if (secs >= 60) return isRu ? `${Math.floor(secs / 60)} мин ${secs % 60} с` : `${Math.floor(secs / 60)} min ${secs % 60} s`;
  return isRu ? `${secs} с` : `${secs} s`;
}
