/**
 * A tool step's time as the person reads it (owner 12-15: `ls -la` was shown as 1560.0s).
 *
 * The one place of truth is the executor that ran the call: it measures the call and sends `duration_ms` with
 * `local_tool_done`. The gap between the window receiving the request frame and the done frame is a fallback only,
 * for an older executor that sends no time -- it also holds every wait before the call, so it is never preferred.
 */
export function toolDurationMs(
  reported: unknown,
  startedAt: unknown,
  nowMs: number
): number | undefined {
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) return reported;
  return typeof startedAt === 'number' ? Math.max(0, nowMs - startedAt) : undefined;
}
