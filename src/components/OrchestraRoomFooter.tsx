import React, { useCallback, useEffect, useState } from 'react';
import { TierLabel } from './TierLabel';
import { AGENT_MODE_LOOK, agentModelTierLook } from '../features/code/codeCommands';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Cpu,
  Layers,
  LogOut,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import type {
  AgentMode,
  LanguageMode,
  ModelTier,
  OrchestraRole,
  OrchestraRoom,
  OrchestraRoomState,
} from '../types';
import {
  ORCHESTRA_ROLES,
  OrchestraRoomError,
  actOrchestraRoomWithRetry,
  createInitialOrchestraRoomState,
  formatOrchestraRoomChip,
  orchestraRoleLabel,
  orchestraStrings,
  refreshOrchestraRoomState,
  sanitizeOrchestraRoomId,
} from '../lib/orchestraRooms';

export interface OrchestraRoomFooterProps {
  sessionId: string;
  language?: LanguageMode;
  modelTier?: ModelTier;
  agentMode?: AgentMode;
  projectName?: string | null;
  /** Optional controlled/override state for deterministic tests & preview snapshots. */
  initialState?: OrchestraRoomState;
  /** Disable automatic mount fetch (used in static visual state previews). */
  disableAutoLoad?: boolean;
  /** Layout variant: 'footer' (full-width bottom bar) or 'slot' (sidebar rail slot). */
  variant?: 'footer' | 'slot';
  /** Compact icon-only mode when sidebar rail is collapsed. */
  compact?: boolean;
  /** Optional click handler for model chip (e.g. open settings). */
  onOpenModels?: () => void;
}

export const OrchestraRoomFooter: React.FC<OrchestraRoomFooterProps> = ({
  sessionId,
  language = 'ru',
  modelTier = '',
  agentMode = 'default',
  projectName,
  initialState,
  disableAutoLoad = false,
  variant = 'footer',
  compact = false,
  onOpenModels,
}) => {
  const strings = orchestraStrings(language);
  const [state, setState] = useState<OrchestraRoomState>(
    () => initialState ?? createInitialOrchestraRoomState(sessionId)
  );
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [createMode, setCreateMode] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomGoal, setNewRoomGoal] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<Record<string, OrchestraRole>>({});
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (initialState) {
      setState(initialState);
    }
  }, [initialState]);

  // Keep state.sessionId immediately aligned with the active full sessionId prop
  // so join / leave never send a stale fallback id before reload() completes.
  useEffect(() => {
    if (initialState) return;
    setState((prev) => (prev.sessionId === sessionId ? prev : { ...prev, sessionId }));
  }, [sessionId, initialState]);

  const reload = useCallback(async () => {
    if (disableAutoLoad) return;
    setLoading(true);
    try {
      const next = await refreshOrchestraRoomState(sessionId, undefined);
      setState(next);
      if (next.available === false && next.error) {
        setActionError(next.error);
      } else {
        setActionError(null);
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId, disableAutoLoad]);

  // Initial load on mount / sessionId change only — NO polling timer (matches terminal s1c01bf).
  useEffect(() => {
    if (disableAutoLoad || initialState) return;
    void reload();
  }, [reload, disableAutoLoad, initialState]);

  const chip = formatOrchestraRoomChip(state, language);

  const handleOpenDialog = () => {
    setActionError(state.available === false && state.error ? state.error : null);
    setCreateMode(false);
    setDialogOpen(true);
    if (!disableAutoLoad) {
      void reload();
    }
  };

  // Human-only UI mutation: POST /v1/agents/rooms/act {op: "join"}
  const handleJoinRoom = async (room: OrchestraRoom) => {
    const role: OrchestraRole = selectedRoles[room.id] || 'leads';
    const effectiveSessionId = sessionId || state.sessionId;
    setActionBusy(`join:${room.id}`);
    setActionError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'join',
        room: room.id,
        version: state.version,
        session: effectiveSessionId,
        role,
      });
      await reload();
    } catch (err) {
      if (err instanceof OrchestraRoomError) {
        setActionError(err.message);
        if (err.statusCode === 403 || err.statusCode === 502 || err.statusCode === 0) {
          setState((prev) => ({ ...prev, available: false, error: err.message }));
        }
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setActionBusy(null);
    }
  };

  // Human-only UI mutation: POST /v1/agents/rooms/act {op: "leave"}
  const handleLeaveRoom = async (roomId: string) => {
    const effectiveSessionId = sessionId || state.sessionId;
    setActionBusy(`leave:${roomId}`);
    setActionError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'leave',
        room: roomId,
        version: state.version,
        session: effectiveSessionId,
      });
      await reload();
    } catch (err) {
      if (err instanceof OrchestraRoomError) {
        setActionError(err.message);
        if (err.statusCode === 403 || err.statusCode === 502 || err.statusCode === 0) {
          setState((prev) => ({ ...prev, available: false, error: err.message }));
        }
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setActionBusy(null);
    }
  };

  // Human-only UI mutation: POST /v1/agents/rooms/act {op: "open"}
  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newRoomName.trim();
    const roomId = sanitizeOrchestraRoomId(trimmedName);
    if (!trimmedName || !roomId) {
      setActionError(
        language === 'en'
          ? 'Enter a valid room name (Latin letters, digits, or hyphens).'
          : 'Введите корректное название комнаты (латиница, цифры или дефис).'
      );
      return;
    }
    setActionBusy('open');
    setActionError(null);
    try {
      await actOrchestraRoomWithRetry({
        op: 'open',
        room: roomId,
        version: state.version,
        name: trimmedName,
        goal: newRoomGoal.trim() || undefined,
      });
      setNewRoomName('');
      setNewRoomGoal('');
      setCreateMode(false);
      await reload();
    } catch (err) {
      if (err instanceof OrchestraRoomError) {
        setActionError(err.message);
        if (err.statusCode === 403 || err.statusCode === 502 || err.statusCode === 0) {
          setState((prev) => ({ ...prev, available: false, error: err.message }));
        }
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setActionBusy(null);
    }
  };

  const membershipByRoom = new Map(state.inRooms.map((entry) => [entry.room, entry]));

  const chipClasses =
    chip.kind === 'active'
      ? 'bg-emerald-500/16 border-emerald-400/45 text-emerald-200 hover:border-emerald-300/70'
      : chip.kind === 'unavailable'
        ? 'bg-amber-500/16 border-amber-400/45 text-amber-200 hover:border-amber-300/70'
        : 'bg-app border-hair text-body hover:border-primary/60';

  const modelLabel = agentModelTierLook(modelTier).label;
  const modeLook = AGENT_MODE_LOOK[agentMode] ?? AGENT_MODE_LOOK.default;

  return (
    <>
      {variant === 'slot' ? (
        <div
          data-testid="desktop-footer"
          className={`flex flex-col gap-1.5 w-full select-none text-xs ${compact ? 'items-center' : ''}`}
        >
          <button
            type="button"
            data-testid="orchestra-room-chip"
            data-room-kind={chip.kind}
            onClick={handleOpenDialog}
            className={
              compact
                ? `h-10 w-10 inline-flex items-center justify-center rounded-xl border font-medium transition-colors ${chipClasses}`
                : `w-full inline-flex items-center justify-between gap-2 min-h-[38px] px-2.5 py-1.5 rounded-xl border font-medium transition-colors min-w-0 ${chipClasses}`
            }
            title={
              chip.kind === 'unavailable' && state.error
                ? `${chip.text}: ${state.error}`
                : `${chip.text} · ${strings.modalTitle}`
            }
            aria-label={chip.text}
          >
            {compact ? (
              chip.kind === 'unavailable' ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <Layers className="h-4 w-4 text-primary shrink-0" />
              )
            ) : (
              <>
                <span className="flex items-center gap-2 min-w-0">
                  {chip.kind === 'unavailable' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                  )}
                  <span className="truncate text-[11px]">{chip.text}</span>
                </span>
                <ChevronDown className="h-3.5 w-3.5 opacity-80 shrink-0" />
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenModels}
            className={
              compact
                ? 'h-10 w-10 inline-flex items-center justify-center rounded-xl bg-app border border-hair text-body hover:border-primary/50 transition-colors'
                : 'w-full inline-flex items-center justify-between gap-2 min-h-[36px] px-2.5 py-1.5 rounded-xl bg-app border border-hair text-body hover:border-primary/50 transition-colors min-w-0'
            }
            title={`${modelLabel} · ${agentMode}${projectName ? ` · ${projectName}` : ''} (${strings.sessionLabel}: ${sessionId})`}
            aria-label={`${modelLabel} · ${agentMode}`}
          >
            {compact ? (
              <SlidersHorizontal className="h-4 w-4 text-primary shrink-0" />
            ) : (
              <>
                <span className="flex items-center gap-1.5 min-w-0">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="text-[11px] truncate">
                    <TierLabel tier={modelTier} /> <span className="text-muted">·</span>{' '}
                    <span style={{ color: modeLook.color, fontWeight: modeLook.bold ? 700 : 500 }}>{agentMode}</span>
                  </span>
                </span>
                {projectName && (
                  <span className="text-[10px] text-muted truncate max-w-[72px] shrink-0">
                    {projectName}
                  </span>
                )}
              </>
            )}
          </button>
        </div>
      ) : (
        <footer
          data-testid="desktop-footer"
          className="min-h-[52px] border-t border-hair bg-panel px-3 py-1 flex items-center justify-between gap-3 shrink-0 select-none text-xs"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1 md:flex-initial md:shrink-0">
            {/* Model chip — mirrors terminal footer layout (room chip sits right next to model) */}
            <button
              type="button"
              onClick={onOpenModels}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-2.5 rounded-lg bg-app border border-hair text-body hover:border-primary/50 transition-colors whitespace-nowrap shrink-0"
              title="Модель / режим агента"
            >
              <Cpu className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-mono text-[11px] text-body">model: {modelLabel}</span>
              <span className="hidden sm:inline text-[11px] text-body/80">· {agentMode}</span>
            </button>

            {/* Tandem room button (exact terminal wording) */}
            <button
              type="button"
              data-testid="orchestra-room-chip"
              data-room-kind={chip.kind}
              onClick={handleOpenDialog}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border font-medium transition-colors min-w-0 md:shrink-0 max-w-full sm:max-w-[340px] ${chipClasses}`}
              title={
                chip.kind === 'unavailable' && state.error
                  ? `${chip.text}: ${state.error}`
                  : strings.modalTitle
              }
            >
              {chip.kind === 'unavailable' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Users className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate whitespace-nowrap text-xs">{chip.text}</span>
              <ChevronDown className="h-3.5 w-3.5 opacity-80 shrink-0" />
            </button>
          </div>

          <div className="hidden md:flex items-center gap-3 text-[11px] min-w-0 shrink overflow-hidden">
            {projectName && (
              <span className="hidden lg:inline truncate max-w-[180px] text-body font-medium">
                {projectName}
              </span>
            )}
            <span
              className="font-mono text-body/80 truncate max-w-[200px] lg:max-w-[240px]"
              title={sessionId}
            >
              {strings.sessionLabel}: {sessionId}
            </span>
          </div>
        </footer>
      )}

      {dialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label={strings.modalTitle}
        >
          <div className="w-full max-w-lg rounded-2xl bg-panel border border-hair shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
            <div className="px-4 py-3 border-b border-hair flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="h-4 w-4 text-primary shrink-0" />
                <h2 className="text-sm font-semibold text-body truncate">
                  {createMode ? strings.createTitle : strings.modalTitle}
                </h2>
                <span className="text-[10px] font-mono text-subtle">v{state.version}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void reload()}
                  disabled={loading}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-app border border-hair text-[11px] text-muted hover:text-body disabled:opacity-50"
                  title={strings.refreshBtn}
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                </button>
                {!createMode && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionError(null);
                      setCreateMode(true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--imp-color-primary)]/16 border border-[var(--imp-color-primary)]/35 text-[11px] font-medium text-primary hover:bg-[var(--imp-color-primary)]/24"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{strings.newRoomBtn}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDialogOpen(false)}
                  className="p-1 rounded-lg text-muted hover:text-body hover:bg-app"
                  aria-label={strings.closeBtn}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {actionError && (
              <div
                data-testid="orchestra-room-error"
                className="mx-4 mt-3 px-3 py-2 rounded-xl bg-amber-500/12 border border-amber-500/35 text-xs text-amber-200 flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                <span className="break-words">{actionError}</span>
              </div>
            )}

            <div className="p-4 overflow-y-auto space-y-3">
              {createMode ? (
                <form onSubmit={handleCreateRoom} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-body mb-1">
                      {strings.nameLabel}
                    </label>
                    <input
                      type="text"
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      placeholder="desktop-team"
                      className="w-full px-3 py-2 rounded-xl bg-app border border-hair text-xs text-body focus:outline-none focus:border-primary"
                      autoFocus
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-body mb-1">
                      {strings.goalLabel}
                    </label>
                    <input
                      type="text"
                      value={newRoomGoal}
                      onChange={(e) => setNewRoomGoal(e.target.value)}
                      placeholder=""
                      className="w-full px-3 py-2 rounded-xl bg-app border border-hair text-xs text-body focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setCreateMode(false)}
                      className="px-3 py-1.5 rounded-lg bg-app border border-hair text-xs text-muted hover:text-body"
                    >
                      {strings.backBtn}
                    </button>
                    <button
                      type="submit"
                      disabled={actionBusy === 'open'}
                      className="px-3.5 py-1.5 rounded-lg bg-[var(--imp-color-primary)] text-white text-xs font-medium disabled:opacity-50"
                    >
                      {strings.createBtn}
                    </button>
                  </div>
                </form>
              ) : state.rooms.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted">
                  {state.available === false ? strings.chipUnavailable : strings.emptyRooms}
                </div>
              ) : (
                state.rooms.map((room) => {
                  const membership = membershipByRoom.get(room.id);
                  const chosenRole: OrchestraRole = selectedRoles[room.id] || 'leads';
                  const roomLabel = room.name || room.id;
                  return (
                    <div
                      key={room.id}
                      className="p-3 rounded-xl bg-app border border-hair flex flex-col gap-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-body flex items-center gap-2">
                            <span className="truncate">{roomLabel}</span>
                            {membership && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
                                <Check className="h-2.5 w-2.5" />
                                {orchestraRoleLabel(membership.role, language)}
                              </span>
                            )}
                          </div>
                          {room.goal && (
                            <p className="text-[11px] text-muted mt-0.5 break-words">{room.goal}</p>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-subtle shrink-0">{room.id}</span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1">
                          {ORCHESTRA_ROLES.map((r) => {
                            const active = chosenRole === r;
                            return (
                              <button
                                key={r}
                                type="button"
                                onClick={() =>
                                  setSelectedRoles((prev) => ({ ...prev, [room.id]: r }))
                                }
                                className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                                  active
                                    ? 'bg-[var(--imp-color-primary)]/18 border-[var(--imp-color-primary)]/45 text-body font-medium'
                                    : 'bg-panel border-hair text-muted hover:text-body'
                                }`}
                              >
                                {orchestraRoleLabel(r, language)}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => void handleJoinRoom(room)}
                            className="px-2.5 py-1 rounded-lg bg-[var(--imp-color-primary)] text-white text-[11px] font-medium disabled:opacity-50"
                          >
                            {strings.joinBtn}
                          </button>
                          {membership && (
                            <button
                              type="button"
                              disabled={actionBusy !== null}
                              onClick={() => void handleLeaveRoom(room.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/14 border border-rose-500/35 text-rose-300 text-[11px] font-medium hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              <LogOut className="h-3 w-3" />
                              {strings.leaveBtn}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-4 py-2.5 border-t border-hair flex items-center justify-between text-[10px] text-subtle">
              <span className="font-mono truncate">
                {strings.sessionLabel}: {sessionId || state.sessionId}
              </span>
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                className="px-2.5 py-1 rounded-lg bg-app border border-hair text-[11px] text-body hover:border-primary/40"
              >
                {strings.closeBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
