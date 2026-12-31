import { isLiveConfirmation } from '@imperal/ui-kit/work';
import { canReleaseOnThisDevice, needsDeviceRelease, signDecision, signWaitingKeyApproval } from '../../lib/deviceRelease';
import { isTauriEnvironment, listenEvent } from '../../lib/bridge';
import { playWebbeeNotificationSound, sendWebbeeOsNotification } from '../../lib/notifications';
import { answerCloudShare, fetchIncomingPendingShares } from '../coworking/centralShareStore';
import type { CloudShareRecord } from '@imperal/ui-kit/work';

/** the kind a sign-in request's system notification carries: its click opens Security */
export const SIGN_IN_NOTIFICATION_KIND = 'sign_in_request';
const SIGN_IN_NOTIFY_GAP_MS = 30_000;

/** The name a new computer gives itself, as it may be shown: printable characters only, 40 at most. */
export function shortDeviceName(raw: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  const clean = (raw || '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean;
}

/** Why the cloud did not take a decision, in plain words (spec 5.4) - never a bare "HTTP 403". */
export function decisionErrorText(err: { status: number; detail: string; code?: string }): string {
  const human = err.detail && !/^HTTP \d+$/.test(err.detail) && !/^[A-Za-z_]+$/.test(err.detail) ? err.detail : '';
  const code = (err.code || '').toLowerCase();
  if (err.status === 401) return tx('useVerificationCenter.your_sign_in_expired_sign');
  if (err.status === 404) return tx('useVerificationCenter.this_confirmation_is_no_longer');
  if (err.status === 410 || code.includes('expired')) return tx('useVerificationCenter.the_time_to_decide_has');
  if (err.status === 429) return tx('useVerificationCenter.too_many_tries_try_again');
  if (code.includes('device') || code.includes('assertion'))
    return tx('useVerificationCenter.the_cloud_did_not_accept_this_computer') + (human ? ` ${human}` : '');
  if (err.status === 403) return human || (tx('useVerificationCenter.you_may_not_decide_this'));
  if (err.status === 422) return tx('useVerificationCenter.the_cloud_did_not_take', { p: human ? `: ${human}` : '.' });
  if (err.status >= 500) return tx('useVerificationCenter.the_cloud_does_not_answer');
  return human || (tx('useVerificationCenter.it_did_not_work_code', { status: err.status }));
}
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildPreviewVerificationSnapshot,
  mergeLiveAgentUsage,
  normalizeSignInRequest,
  parseLiveAgentActivity,
  parseLiveAgentUsage,
  VerificationApiClient,
  VerificationApiError,
} from './verificationApi';
import type { SignInRequest } from '@imperal/ui-kit/work';
import type { ActiveSession, CanonicalAgentState, ConfirmationGate, DecisionRequestOptions, DeviceApproveResponse, DeviceDenyResponse, GateDecision, OrchestraRoomSummary, VerificationSnapshot } from '@imperal/ui-kit/work';
import { isSharedLiveAgent, type RichLiveAgent } from '../../lib/liveAgents';
import { localDb, type LocalAgentRow } from '../../lib/localDb';
import { tx } from '../../lib/i18n';

function liveAgentToLocalRow(a: RichLiveAgent, fallbackOwnerId: string): LocalAgentRow {
  const shared = isSharedLiveAgent(a);
  const sid = (a.id || '').trim();
  const ownerId = (a.owner_id || a.access?.owner_id || (shared ? '' : fallbackOwnerId) || '').trim();
  const projectId =
    (typeof a.project_id === 'string' && a.project_id.trim()) ||
    null;
  const rawUpdated = (a as { updatedAt?: number | string; updated_at?: number | string }).updatedAt
    ?? (a as { updated_at?: number | string }).updated_at;
  const updatedAt =
    typeof rawUpdated === 'number' && Number.isFinite(rawUpdated)
      ? new Date(rawUpdated > 1e12 ? rawUpdated : rawUpdated * 1000).toISOString()
      : typeof rawUpdated === 'string' && rawUpdated.trim()
        ? rawUpdated.trim()
        : new Date().toISOString();
  return {
    id: sid,
    session_id: sid,
    owner_id: ownerId,
    project_id: projectId,
    category: shared ? 'shared' : 'cloud',
    updated_at: updatedAt,
    data_json: JSON.stringify(a),
  };
}

function hydrateCachedCloudAgents(rows: LocalAgentRow[]): RichLiveAgent[] {
  const out: RichLiveAgent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.category !== 'cloud' && row.category !== 'shared') continue;
    try {
      const parsed = JSON.parse(row.data_json) as RichLiveAgent;
      const sid = (parsed?.id || row.session_id || row.id || '').trim();
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      out.push({ ...parsed, id: sid });
    } catch {
      // skip malformed cached row
    }
  }
  return out;
}

function normalizeLiveAgentStateDelta(raw: unknown): CanonicalAgentState | undefined {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return undefined;
  if (s === 'work' || s === 'working' || s === 'running' || s === 'active' || s === 'busy' || s === 'streaming') return 'work';
  if (s === 'wait' || s === 'waiting' || s === 'waiting_user' || s === 'needs_input' || s === 'confirm' || s === 'paused' || s === 'parked') return 'wait';
  if (s === 'fail' || s === 'failed' || s === 'error') return 'fail';
  if (s === 'idle' || s === 'ready' || s === 'done' || s === 'completed' || s === 'finished' || s === 'stopped' || s === 'closed' || s === 'ended') return 'idle';
  return undefined;
}

function applyLiveAgentDelta(
  prevAgents: RichLiveAgent[],
  action: string,
  data: Record<string, unknown>
): RichLiveAgent[] | null {
  const sid = String(data.session_id || data.agent_id || data.id || '').trim();
  if (!sid) return null;
  const act = action.trim().toLowerCase();

  if (
    act === 'agent.ended' ||
    act === 'agent.closed' ||
    act === 'agent.deleted' ||
    act === 'agent.disconnected' ||
    act === 'session.ended' ||
    act === 'session.closed' ||
    act === 'session_removed' ||
    act === 'session_ended'
  ) {
    const filtered = prevAgents.filter((a) => a.id !== sid);
    return filtered.length !== prevAgents.length ? filtered : null;
  }

  const inferredActionState =
    act === 'poke' ||
    act === 'turn_started' ||
    act === 'live_activity' ||
    act === 'tool_activity' ||
    act === 'thought' ||
    act === 'thinking' ||
    act === 'reasoning' ||
    act === 'thought_delta'
      ? 'work'
      : act === 'pending_question'
        ? 'wait'
        : act === 'turn_completed'
          ? 'idle'
          : undefined;
  const nextState = normalizeLiveAgentStateDelta(
    data.state ?? data.status ?? data.activity_state ?? inferredActionState
  );
  const nextLabel = typeof data.label === 'string' && data.label.trim()
    ? data.label.trim()
    : typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : undefined;
  const nextMode = typeof data.mode === 'string' && data.mode.trim()
    ? data.mode.trim()
    : undefined;
  const nextModelTier = typeof data.model_tier === 'string'
    ? data.model_tier.trim()
    : typeof data.tier === 'string'
      ? data.tier.trim()
      : undefined;
  const nextWorkingModel = typeof data.working_model === 'string' && data.working_model.trim()
    ? data.working_model.trim()
    : typeof data.model === 'string' && data.model.trim()
      ? data.model.trim()
      : undefined;
  const nextStep = typeof data.step === 'string' ? data.step : undefined;
  const nextSummary = typeof data.summary === 'string' ? data.summary : undefined;
  const nextActivity =
    typeof data.current_activity === 'string'
      ? data.current_activity
      : typeof data.activity === 'string'
        ? data.activity
        : undefined;
  const incomingUsage = parseLiveAgentUsage(data);
  const incomingLiveActivity = parseLiveAgentActivity(data);
  const nextBusy = typeof data.busy === 'boolean'
    ? data.busy
    : nextState === 'work'
      ? true
      : nextState === 'idle' || nextState === 'fail'
        ? false
        : undefined;
  const nextNeedsUser = typeof data.needs_user === 'boolean'
    ? data.needs_user
    : nextState === 'wait'
      ? true
      : nextState === 'work' || nextState === 'idle'
        ? false
        : undefined;
  const nextActivityState: RichLiveAgent['activity_state'] | undefined =
    nextState === 'work'
      ? 'working'
      : nextState === 'wait'
        ? 'waiting_user'
        : nextState === 'idle'
          ? 'idle'
          : undefined;

  const nextOwnerId = typeof data.owner_id === 'string' && data.owner_id.trim()
    ? data.owner_id.trim()
    : undefined;
  const nextProjectId = typeof data.project_id === 'string' && data.project_id.trim()
    ? data.project_id.trim()
    : undefined;
  const nextCategory =
    data.category === 'shared' || data.acting_as === 'member'
      ? ('shared' as const)
      : undefined;

  const idx = prevAgents.findIndex((a) => a.id === sid);
  if (idx < 0) return null;

  const prev = prevAgents[idx];
  const mergedUsage = incomingUsage ? mergeLiveAgentUsage(prev.usage, incomingUsage) : prev.usage;
  const mergedLiveActivity = incomingLiveActivity
    ? { ...(prev.live_activity ?? {}), ...incomingLiveActivity }
    : nextState === 'work' && prev.live_activity?.pending_question
      ? { ...prev.live_activity, pending_question: null }
      : prev.live_activity;
  const nextQuestion =
    typeof data.question === 'string' && data.question.trim()
      ? data.question.trim()
      : incomingLiveActivity?.pending_question?.question ??
        incomingLiveActivity?.pending_question?.summary ??
        undefined;
  const nextNeed =
    typeof data.need === 'string'
      ? data.need.trim()
      : nextState === 'work' && !nextQuestion
        ? ''
        : undefined;
  const nextOptions = Array.isArray(data.options)
    ? data.options
        .map((o) => (typeof o === 'string' ? o.trim() : ''))
        .filter(Boolean)
    : incomingLiveActivity?.pending_question?.options;
  const updated: RichLiveAgent = {
    ...prev,
    ...(nextState ? { state: nextState } : {}),
    ...(nextActivityState ? { activity_state: nextActivityState } : {}),
    ...(nextBusy !== undefined ? { busy: nextBusy } : {}),
    ...(nextNeedsUser !== undefined ? { needs_user: nextNeedsUser } : {}),
    ...(nextLabel ? { name: nextLabel, title: nextLabel } : {}),
    ...(nextMode ? { mode: nextMode } : {}),
    ...(nextModelTier !== undefined ? { model_tier: nextModelTier } : {}),
    ...(nextWorkingModel ? { working_model: nextWorkingModel } : {}),
    ...(nextStep !== undefined ? { step: nextStep } : {}),
    ...(nextSummary !== undefined ? { summary: nextSummary } : {}),
    ...(nextActivity !== undefined ? { current_activity: nextActivity } : {}),
    ...(nextQuestion !== undefined ? { question: nextQuestion } : {}),
    ...(nextNeed !== undefined ? { need: nextNeed } : {}),
    ...(nextOptions && nextOptions.length > 0 ? { options: nextOptions } : {}),
    ...(nextOwnerId && !prev.owner_id ? { owner_id: nextOwnerId } : {}),
    ...(nextProjectId && !prev.project_id ? { project_id: nextProjectId } : {}),
    ...(nextCategory && prev.category !== 'shared' ? { category: nextCategory } : {}),
    ...(mergedUsage ? { usage: mergedUsage } : {}),
    ...(mergedLiveActivity ? { live_activity: mergedLiveActivity } : {}),
  };
  const next = [...prevAgents];
  next[idx] = updated;
  return next;
}

export interface UseVerificationCenterOptions {
  /** Whether the user is signed in (Rust gateway attaches auth headers automatically). */
  signedIn?: boolean;
  /** Current signed-in user id for device-key approval signing. */
  userId?: string | null;
  /** Optional legacy token flag for tests/previews; never attached as a header in TS. */
  token?: string | null;
  gatewayUrl?: string;
  /** Render deterministic mock snapshot (e.g. local visual preview / Storybook). */
  previewMode?: boolean;
  /** Auto-refresh interval in milliseconds (default 15s; 0 disables polling). */
  pollIntervalMs?: number;
  /** Pause polling when view is hidden or backgrounded. */
  enabled?: boolean;
}

export interface VerificationActionFeedback {
  kind: 'success' | 'error' | 'info';
  message: string;
  code?: string;
}

export interface UseVerificationCenterResult {
  snapshot: VerificationSnapshot;
  confirmations: ConfirmationGate[];
  pendingConfirmations: ConfirmationGate[];
  sessions: ActiveSession[];
  agents: RichLiveAgent[];
  rooms: OrchestraRoomSummary[];
  loading: boolean;
  refreshing: boolean;
  /** Number of pending confirmations + agents waiting on user input. */
  attentionCount: number;
  pendingGateId: string | null;
  pendingSessionId: string | null;
  revokingOthers: boolean;
  approvingDevice: boolean;
  denyingDevice: boolean;
  refresh: () => Promise<void>;
  approveDeviceCode: (rawCode: string) => Promise<DeviceApproveResponse>;
  denyDeviceCode: (rawCode: string) => Promise<DeviceDenyResponse>;
  decideConfirmation: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  revokeSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  revokeOtherSessions: () => Promise<{ ok: boolean; revokedCount?: number; error?: string }>;
  /** Approve another device's waiting key here (Touch ID, this Mac's signature); undefined where it cannot sign. */
  approvePendingDeviceKey?: (pendingId: string) => Promise<void>;
  denyPendingDeviceKey: (pendingId: string) => Promise<void>;
  /** new computers' sign-ins addressed to this account, still open (gateway contract v1.1) */
  signInRequests: SignInRequest[];
  approveSignInRequest: (requestId: string, userCode: string) => Promise<void>;
  denySignInRequest: (requestId: string) => Promise<void>;
  /** incoming pending share invitations addressed to this account (GET /v1/shares?direction=incoming) */
  incomingShares: CloudShareRecord[];
  pendingShareId: string | null;
  acceptIncomingShare: (shareId: string) => Promise<{ ok: boolean; error?: string }>;
  declineIncomingShare: (shareId: string) => Promise<{ ok: boolean; error?: string }>;
}

const EMPTY_SNAPSHOT: VerificationSnapshot = {
  confirmations: [],
  sessions: [],
  agents: [],
  rooms: [],
  fetchedAt: 0,
  errors: {},
};

export function useVerificationCenter(
  options: UseVerificationCenterOptions
): UseVerificationCenterResult {
  const {
    signedIn,
    userId = null,
    token = null,
    gatewayUrl,
    previewMode = false,
    pollIntervalMs = 15_000,
    enabled = true,
  } = options;

  const isSignedIn = signedIn ?? Boolean(token && token.trim());

  const client = useMemo(
    () => new VerificationApiClient({ gatewayUrl }),
    [gatewayUrl]
  );

  const [snapshot, setSnapshot] = useState<VerificationSnapshot>(() =>
    previewMode ? buildPreviewVerificationSnapshot() : EMPTY_SNAPSHOT
  );
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const [loading, setLoading] = useState<boolean>(!previewMode && isSignedIn);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [pendingGateId, setPendingGateId] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState<boolean>(false);
  const [approvingDevice, setApprovingDevice] = useState<boolean>(false);
  const [denyingDevice, setDenyingDevice] = useState<boolean>(false);
  const [signInRequests, setSignInRequests] = useState<SignInRequest[]>([]);
  const [incomingShares, setIncomingShares] = useState<CloudShareRecord[]>([]);
  const [pendingShareId, setPendingShareId] = useState<string | null>(null);
  const notifiedRequestsRef = useRef<Set<string>>(new Set());
  const lastSignInNotifyRef = useRef(0);
  const decidedRequestsRef = useRef<Set<string>>(new Set());

  // a notification of the system, not only a card inside Security (owner 12-18): a click opens Security. Raised
  // for a request first seen on the live stream OR in the list read every 15 s (owner 12-18: the stream was
  // reconnecting after a gateway restart and nothing sounded). Anyone who knows the address can start a sign-in,
  // so (security review 12-18): once per request and at most once per 30 s, the name the computer gives itself
  // cut short, neutral words and the address it comes from - never a push towards approving.
  const notifySignInRequest = useCallback((req: SignInRequest) => {
    if (!isTauriEnvironment() || previewMode) return;
    if (notifiedRequestsRef.current.has(req.request_id)) return;
    notifiedRequestsRef.current.add(req.request_id);
    const now = Date.now();
    if (now - lastSignInNotifyRef.current < SIGN_IN_NOTIFY_GAP_MS) return;
    lastSignInNotifyRef.current = now;
    const device = shortDeviceName(req.device_name);
    const who = device
      ? tx('unifiedSecurityCenter.sign_in_request', { device })
      : tx('unifiedSecurityCenter.sign_in_request_unnamed');
    const body = req.ip ? `${who} · ${tx('unifiedSecurityCenter.sign_in_address', { ip: req.ip })}` : who;
    void sendWebbeeOsNotification(tx('useVerificationCenter.sign_in_notification_title'), body, {
      force: true,
      kind: SIGN_IN_NOTIFICATION_KIND,
    });
    void playWebbeeNotificationSound({ force: true });
  }, [previewMode]);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Hydrate cached cloud & shared agents from local SQLite in 0 ms on mount
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn) return;
    let alive = true;
    void localDb
      .listAgents()
      .then((rows) => {
        if (!alive || !rows.length) return;
        const cached = hydrateCachedCloudAgents(rows);
        if (!cached.length) return;
        setSnapshot((prev) => (prev.agents.length > 0 ? prev : { ...prev, agents: cached }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, isSignedIn, previewMode]);

  const refresh = useCallback(async () => {
    if (previewMode) {
      setSnapshot(buildPreviewVerificationSnapshot());
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!isSignedIn) {
      setSnapshot(EMPTY_SNAPSHOT);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      // the open sign-in requests and incoming share invitations beside the snapshot
      const [next, requests, pendingShares] = await Promise.all([
        client.loadSnapshot(),
        client.listSignInRequests().catch(() => null),
        fetchIncomingPendingShares().catch(() => null),
      ]);
      if (mountedRef.current) {
        setSnapshot(next);
        // Persist cloud & shared live agents into isolated per-category SQLite buckets
        // without clobbering local coding sessions stored under category='local'.
        const fallbackOwner = (userId || '').trim();
        const cloudRows: LocalAgentRow[] = [];
        const sharedRows: LocalAgentRow[] = [];
        for (const a of next.agents as RichLiveAgent[]) {
          if (!(a.id || '').trim()) continue;
          const row = liveAgentToLocalRow(a, fallbackOwner);
          if (row.category === 'shared') sharedRows.push(row);
          else cloudRows.push(row);
        }
        void localDb.replaceAgentsForCategory('cloud', cloudRows).catch(() => {});
        void localDb.replaceAgentsForCategory('shared', sharedRows).catch(() => {});
        if (requests) {
          // a request decided here stays gone: the list can still carry it for a few seconds after the
          // approve (owner 12-18: the card came back and approve went twice)
          const open = requests.filter((r) => !decidedRequestsRef.current.has(r.request_id));
          setSignInRequests(open);
          open.forEach(notifySignInRequest);
        }
        if (pendingShares) {
          setIncomingShares(pendingShares);
        }
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [client, isSignedIn, notifySignInRequest, previewMode, userId]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  const sseHealthyRef = useRef<boolean>(false);
  const lastPollAtRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || pollIntervalMs <= 0) return;
    // Smart SSE-aware reconciliation: while live hub SSE is healthy, all agent/confirmation/collab/notification
    // deltas arrive in real time, so avoid redundant high-frequency polling and only reconcile every >=120s.
    const sseReconcileMs = Math.max(pollIntervalMs * 6, 120_000);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (sseHealthyRef.current && now - lastPollAtRef.current < sseReconcileMs) {
        return;
      }
      lastPollAtRef.current = now;
      void refresh();
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, isSignedIn, pollIntervalMs, previewMode, refresh]);

  const approveDeviceCode = useCallback(
    async (rawCode: string): Promise<DeviceApproveResponse> => {
      setApprovingDevice(true);
      try {
        if (previewMode) {
          const normalized = rawCode.trim().toUpperCase();
          return {
            ok: true,
            status: 'approved',
            user_code: normalized,
            client_name: 'Webbee CLI Preview',
          };
        }
        const res = await client.approveDeviceCode(rawCode);
        void refresh();
        return res;
      } finally {
        if (mountedRef.current) setApprovingDevice(false);
      }
    },
    [client, previewMode, refresh]
  );

  const denyDeviceCode = useCallback(
    async (rawCode: string): Promise<DeviceDenyResponse> => {
      setDenyingDevice(true);
      try {
        if (previewMode) {
          const normalized = rawCode.trim().toUpperCase();
          return {
            ok: true,
            status: 'denied',
            user_code: normalized,
          };
        }
        const res = await client.denyDeviceCode(rawCode);
        if (res.ok) {
          void refresh();
        }
        return res;
      } finally {
        if (mountedRef.current) setDenyingDevice(false);
      }
    },
    [client, previewMode, refresh]
  );

  const decideConfirmation = useCallback(
    async (
      confirmationId: string,
      decision: GateDecision,
      options?: DecisionRequestOptions
    ) => {
      setPendingGateId(confirmationId);
      try {
        if (previewMode) {
          const nextStatus =
            decision === 'approve' || decision === 'confirm' || decision === 'accept'
              ? 'confirmed'
              : decision === 'answer'
                ? 'answered'
                : 'cancelled';
          setSnapshot((prev) => ({
            ...prev,
            confirmations: prev.confirmations.map((g) =>
              g.confirmation_id === confirmationId
                ? {
                    ...g,
                    status: nextStatus,
                    released_via: 'mobile-preview',
                    released_at: Math.floor(Date.now() / 1000),
                  }
                : g
            ),
          }));
          return { ok: true };
        }

        // money / person-only "allow" on this Mac: Touch ID, then this device signs exactly this decision
        let opts: (DecisionRequestOptions & { ownerId?: string }) | undefined = options;
        const gate = snapshotRef.current.confirmations.find((g) => g.confirmation_id === confirmationId);
        const sharedGateOwnerId =
          gate && typeof (gate as { owner_id?: unknown }).owner_id === 'string'
            ? String((gate as { owner_id?: string }).owner_id || '').trim()
            : '';
        if (sharedGateOwnerId && !opts?.ownerId) {
          opts = { ...(opts ?? {}), ownerId: sharedGateOwnerId };
        }
        const approving = decision === 'approve' || decision === 'confirm' || decision === 'accept';
        if (approving && needsDeviceRelease(gate) && canReleaseOnThisDevice() && gate && !options?.deviceAssertion) {
          try {
            opts = { ...(opts ?? {}), ...(await signDecision(gate, 'approve')) };
          } catch (err) {
            return {
              ok: false,
              error:
                tx('useVerificationCenter.not_confirmed_on_this_computer') +
                (err instanceof Error ? err.message : String(err)),
            };
          }
        }
        const res = await client.decideConfirmation(confirmationId, decision, opts);
        if (mountedRef.current) {
          setSnapshot((prev) => ({
            ...prev,
            confirmations: prev.confirmations.map((g) =>
              g.confirmation_id === confirmationId
                ? {
                    ...g,
                    status:
                      res.status ||
                      (decision === 'approve' || decision === 'confirm'
                        ? 'confirmed'
                        : decision === 'answer'
                          ? 'answered'
                          : 'cancelled'),
                    released_via: res.released_via ?? g.released_via,
                    released_at: res.released_at ?? Math.floor(Date.now() / 1000),
                  }
                : g
            ),
          }));
        }
        void refresh();
        return { ok: true };
      } catch (err) {
        if (err instanceof VerificationApiError) {
          if (err.isPanelOnlyMoneyGate) {
            return { ok: false, panelOnly: true, error: err.detail };
          }
          if (err.isAlreadyResolved) {
            void refresh();
            return { ok: false, alreadyResolved: true, error: err.detail };
          }
          return { ok: false, error: decisionErrorText(err) };
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (mountedRef.current) setPendingGateId(null);
      }
    },
    [client, previewMode, refresh]
  );

  const revokeSession = useCallback(
    async (sessionId: string) => {
      setPendingSessionId(sessionId);
      try {
        if (previewMode) {
          setSnapshot((prev) => ({
            ...prev,
            sessions: prev.sessions.filter((s) => s.session_id !== sessionId),
          }));
          return { ok: true };
        }
        await client.revokeSession(sessionId);
        if (mountedRef.current) {
          setSnapshot((prev) => ({
            ...prev,
            sessions: prev.sessions.filter((s) => s.session_id !== sessionId),
          }));
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (mountedRef.current) setPendingSessionId(null);
      }
    },
    [client, previewMode]
  );

  const revokeOtherSessions = useCallback(async () => {
    setRevokingOthers(true);
    try {
      if (previewMode) {
        let removed = 0;
        setSnapshot((prev) => {
          removed = prev.sessions.filter((s) => !s.is_current).length;
          return {
            ...prev,
            sessions: prev.sessions.filter((s) => s.is_current),
          };
        });
        return { ok: true, revokedCount: removed };
      }
      const res = await client.revokeOtherSessions();
      if (mountedRef.current) {
        setSnapshot((prev) => ({
          ...prev,
          sessions: prev.sessions.filter((s) => s.is_current),
        }));
      }
      return { ok: true, revokedCount: res.revoked_count };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (mountedRef.current) setRevokingOthers(false);
    }
  }, [client, previewMode]);

  // another device's key asks or stopped asking, agent poked/updated, or incoming share notification arrived
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || !isTauriEnvironment()) return;
    let offKey: (() => void) | null = null;
    let offStatus: (() => void) | null = null;
    let offReconnect: (() => void) | null = null;
    let offPoke: (() => void) | null = null;
    let offLabel: (() => void) | null = null;
    let offUsage: (() => void) | null = null;
    let offCharged: (() => void) | null = null;
    let offAgent: (() => void) | null = null;
    let offNotif: (() => void) | null = null;
    let offConfirm: (() => void) | null = null;
    let offCollab: (() => void) | null = null;
    let gone = false;
    let refreshDebounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (delayMs = 350) => {
      if (gone) return;
      if (refreshDebounce) clearTimeout(refreshDebounce);
      refreshDebounce = setTimeout(() => {
        refreshDebounce = null;
        if (!gone) {
          lastPollAtRef.current = Date.now();
          void refresh();
        }
      }, delayMs);
    };
    void listenEvent<{ state?: string }>('hub_events_status', (ev) => {
      sseHealthyRef.current = String(ev?.state || '') === 'connected';
    }).then((u) => {
      if (gone) u();
      else offStatus = u;
    });
    void listenEvent<void>('hub_events_reconnect', () => {
      sseHealthyRef.current = true;
      scheduleRefresh(250);
    }).then((u) => {
      if (gone) u();
      else offReconnect = u;
    });
    const handleAgentDelta = (action: string, data: Record<string, unknown>) => {
      let applied = false;
      setSnapshot((prev) => {
        const nextAgents = applyLiveAgentDelta(prev.agents as RichLiveAgent[], action, data);
        if (!nextAgents) return prev;
        applied = true;
        return { ...prev, agents: nextAgents };
      });
      // Immediately reconcile via snapshot refresh if an unknown agent appeared or lifecycle changed,
      // debounced to avoid redundant full reloads during rapid step bursts.
      const act = action.trim().toLowerCase();
      if (
        act !== 'usage_updated' &&
        act !== 'usage_charged' &&
        (!applied || act.includes('created') || act.includes('started') || act.includes('closed') || act.includes('deleted') || act.includes('ended') || act.includes('removed'))
      ) {
        scheduleRefresh(applied ? 800 : 250);
      }
    };
    void listenEvent('hub_device_key', () => void refresh()).then((u) => {
      if (gone) u();
      else offKey = u;
    });
    void listenEvent<Record<string, unknown>>('hub_agent_poke', (ev) => {
      handleAgentDelta('poke', ev && typeof ev === 'object' ? ev : {});
    }).then((u) => {
      if (gone) u();
      else offPoke = u;
    });
    void listenEvent<Record<string, unknown>>('hub_agent_label_updated', (ev) => {
      handleAgentDelta('label_updated', ev && typeof ev === 'object' ? ev : {});
    }).then((u) => {
      if (gone) u();
      else offLabel = u;
    });
    void listenEvent<Record<string, unknown>>('hub_agent_usage_updated', (ev) => {
      handleAgentDelta('usage_updated', ev && typeof ev === 'object' ? ev : {});
    }).then((u) => {
      if (gone) u();
      else offUsage = u;
    });
    void listenEvent<Record<string, unknown>>('hub_usage_charged', (ev) => {
      if (ev && typeof ev === 'object' && (ev.session_id || ev.conversation_id)) {
        handleAgentDelta('usage_charged', ev);
      }
    }).then((u) => {
      if (gone) u();
      else offCharged = u;
    });
    void listenEvent<{ action?: string; data?: Record<string, unknown> }>('hub_agent_event', (ev) => {
      const action = String(ev?.action || '').trim();
      const data = ev?.data && typeof ev.data === 'object' ? ev.data : {};
      handleAgentDelta(action, data);
    }).then((u) => {
      if (gone) u();
      else offAgent = u;
    });
    void listenEvent('hub_notifications', () => void refresh()).then((u) => {
      if (gone) u();
      else offNotif = u;
    });
    void listenEvent<{ action?: string; data?: Record<string, unknown> }>('hub_confirmation_event', (ev) => {
      const action = String(ev?.action || '').trim();
      const data = ev?.data && typeof ev.data === 'object' ? ev.data : {};
      const cid = String(data.confirmation_id || data.id || '').trim();
      if (cid && (action === 'confirmation.confirmed' || action === 'confirmation.cancelled')) {
        const nextStatus = action === 'confirmation.confirmed' ? 'confirmed' : 'cancelled';
        setSnapshot((prev) => ({
          ...prev,
          confirmations: prev.confirmations.map((g) =>
            g.confirmation_id === cid ? { ...g, status: nextStatus } : g
          ),
        }));
      }
      scheduleRefresh(150);
    }).then((u) => {
      if (gone) u();
      else offConfirm = u;
    });
    void listenEvent<{ action?: string; data?: Record<string, unknown> }>('hub_collab_event', (ev) => {
      const action = String(ev?.action || '').trim();
      void refresh();
      if (action === 'presence.updated') {
        window.dispatchEvent(new CustomEvent('webbee:presence-updated', { detail: ev?.data ?? {} }));
      } else if (action.startsWith('share.')) {
        window.dispatchEvent(new CustomEvent('webbee:shares-changed', { detail: { action, data: ev?.data ?? {} } }));
      }
    }).then((u) => {
      if (gone) u();
      else offCollab = u;
    });
    return () => {
      gone = true;
      if (refreshDebounce) clearTimeout(refreshDebounce);
      offStatus?.();
      offReconnect?.();
      offKey?.();
      offPoke?.();
      offLabel?.();
      offUsage?.();
      offCharged?.();
      offAgent?.();
      offNotif?.();
      offConfirm?.();
      offCollab?.();
    };
  }, [enabled, isSignedIn, previewMode, refresh]);

  // a new computer asks to sign in, or its request closed: the card appears or goes at once; a finished sign-in
  // re-reads the sessions (the new computer is one of them now)
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || !isTauriEnvironment()) return;
    let off: (() => void) | null = null;
    let gone = false;
    void listenEvent<{ action?: string; data?: unknown }>('hub_sign_in_request', (ev) => {
      const req = normalizeSignInRequest(ev?.data);
      if (!req) return;
      if (ev?.action === 'sign_in_request') {
        setSignInRequests((prev) => [req, ...prev.filter((r) => r.request_id !== req.request_id)]);
        notifySignInRequest(req);
        return;
      }
      setSignInRequests((prev) => prev.filter((r) => r.request_id !== req.request_id));
      const status = (ev?.data as { status?: string } | undefined)?.status;
      if (status === 'signed_in' || status === 'approved') void refresh();
    }).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [enabled, isSignedIn, notifySignInRequest, previewMode, refresh]);

  const approveSignInRequest = useCallback(
    async (requestId: string, userCode: string) => {
      try {
        await client.approveDeviceCode(userCode, requestId);
      } catch (err) {
        // the gateway's own words on the card (409 code_for_another_request, not_yours, an expired code)
        if (err instanceof VerificationApiError) throw new Error(err.detail && !/^HTTP \d+$/.test(err.detail) ? err.detail : decisionErrorText(err));
        throw err;
      }
      decidedRequestsRef.current.add(requestId);
      if (mountedRef.current) setSignInRequests((prev) => prev.filter((r) => r.request_id !== requestId));
      void refresh();
    },
    [client, refresh]
  );

  const denySignInRequest = useCallback(
    async (requestId: string) => {
      try {
        await client.denySignInRequest(requestId);
      } catch (err) {
        if (!(err instanceof VerificationApiError && err.status === 404)) {
          if (err instanceof VerificationApiError) throw new Error(decisionErrorText(err));
          throw err;
        }
        // 404 request_not_found: it is already over, so the card goes as well
      }
      decidedRequestsRef.current.add(requestId);
      if (mountedRef.current) setSignInRequests((prev) => prev.filter((r) => r.request_id !== requestId));
    },
    [client]
  );

  const dropPending = useCallback((pendingId: string) => {
    setSnapshot((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.device_key?.pending_id === pendingId ? { ...s, device_key: { ...s.device_key, pending_id: null } } : s
      ),
    }));
  }, []);

  const signingAccount = userId?.trim() || null;
  const approvePendingDeviceKey = useCallback(
    async (pendingId: string) => {
      if (!signingAccount) throw new Error(tx('unifiedSecurityCenter.approve_device_key_failed'));
      try {
        const view = await client.getPendingDeviceKey(pendingId);
        if (!view?.public_key) throw new Error(tx('unifiedSecurityCenter.approve_device_key_failed'));
        const signed = await signWaitingKeyApproval(signingAccount, pendingId, view.public_key);
        await client.approvePendingDeviceKey(pendingId, signed);
      } catch (err) {
        if (err instanceof VerificationApiError) throw new Error(decisionErrorText(err));
        throw err;
      }
      if (mountedRef.current) dropPending(pendingId);
      void refresh();
    },
    [client, dropPending, refresh, signingAccount]
  );

  const denyPendingDeviceKey = useCallback(
    async (pendingId: string) => {
      try {
        await client.denyPendingDeviceKey(pendingId);
      } catch (err) {
        if (err instanceof VerificationApiError) throw new Error(decisionErrorText(err));
        throw err;
      }
      if (mountedRef.current) dropPending(pendingId);
      void refresh();
    },
    [client, dropPending, refresh]
  );

  const respondToIncomingShare = useCallback(
    async (shareId: string, action: 'accept' | 'decline'): Promise<{ ok: boolean; error?: string }> => {
      setPendingShareId(shareId);
      try {
        if (previewMode) {
          setIncomingShares((prev) => prev.filter((s) => s.id !== shareId));
          return { ok: true };
        }
        const res = await answerCloudShare(shareId, action);
        if (!res.ok) {
          return { ok: false, error: res.error || tx('securityShares.action_failed') };
        }
        if (mountedRef.current) {
          setIncomingShares((prev) => prev.filter((s) => s.id !== shareId));
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('webbee:shares-changed', { detail: { shareId, action } }));
        }
        void refresh();
        return { ok: true };
      } finally {
        if (mountedRef.current) setPendingShareId(null);
      }
    },
    [previewMode, refresh]
  );

  const acceptIncomingShare = useCallback(
    (shareId: string) => respondToIncomingShare(shareId, 'accept'),
    [respondToIncomingShare]
  );

  const declineIncomingShare = useCallback(
    (shareId: string) => respondToIncomingShare(shareId, 'decline'),
    [respondToIncomingShare]
  );

  const pendingConfirmations = useMemo(
    () =>
      snapshot.confirmations.filter((g) => isLiveConfirmation(g)),
    [snapshot.confirmations]
  );

  const waitingAgentsCount = useMemo(
    () => snapshot.agents.filter((a) => a.state === 'wait' || a.state === 'fail').length,
    [snapshot.agents]
  );

  const attentionCount = pendingConfirmations.length + waitingAgentsCount + incomingShares.length;

  return {
    snapshot,
    confirmations: snapshot.confirmations,
    pendingConfirmations,
    incomingShares,
    pendingShareId,
    sessions: snapshot.sessions,
    agents: snapshot.agents as RichLiveAgent[],
    rooms: snapshot.rooms,
    loading,
    refreshing,
    attentionCount,
    pendingGateId,
    pendingSessionId,
    revokingOthers,
    approvingDevice,
    denyingDevice,
    refresh,
    approveDeviceCode,
    denyDeviceCode,
    decideConfirmation,
    acceptIncomingShare,
    declineIncomingShare,
    revokeSession,
    revokeOtherSessions,
    approvePendingDeviceKey: canReleaseOnThisDevice() && !previewMode ? approvePendingDeviceKey : undefined,
    denyPendingDeviceKey,
    signInRequests,
    approveSignInRequest,
    denySignInRequest,
  };
}
