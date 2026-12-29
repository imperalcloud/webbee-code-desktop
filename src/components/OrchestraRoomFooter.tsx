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
import type { AgentMode, LanguageMode, ModelTier, OrchestraRole, OrchestraRoom, OrchestraRoomState } from '@imperal/ui-kit/work';
import {
  ORCHESTRA_ROLES,
  OrchestraRoomError,
  actOrchestraRoomWithRetry,
  createInitialOrchestraRoomState,
  formatOrchestraRoomChip,
  loadCachedOrchestraRoomState,
  orchestraRoleLabel,
  orchestraStrings,
  refreshOrchestraRoomState,
  sanitizeOrchestraRoomId,
} from '../lib/orchestraRooms';
import { resolveLocaleCode, translate } from '../lib/i18n';
import { Button, IconButton, Input, SegmentedControl } from '@imperal/ui-kit/controls';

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
  // Hydrate immediately from per-user SQLite cache before network refresh completes.
  useEffect(() => {
    if (disableAutoLoad || initialState) return;
    let cancelled = false;
    void loadCachedOrchestraRoomState(sessionId)
      .then((cached) => {
        if (cancelled || !cached) return;
        setState((prev) =>
          prev.available === null && prev.rooms.length === 0 && prev.inRooms.length === 0
            ? { ...cached, sessionId }
            : prev
        );
      })
      .catch(() => {});
    void reload();
    return () => {
      cancelled = true;
    };
  }, [reload, sessionId, disableAutoLoad, initialState]);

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
        translate(resolveLocaleCode(language), 'orchestraRoomFooter.invalid_room_name')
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

  const chipInk = chip.kind === 'active' ? 'text-success' : chip.kind === 'unavailable' ? 'text-warning' : 'text-body';

  const modelLabel = agentModelTierLook(modelTier).label;
  const modeLook = AGENT_MODE_LOOK[agentMode] ?? AGENT_MODE_LOOK.default;

  return (
    <>
      {variant === 'slot' ? (
        <div
          data-testid="desktop-footer"
          className={`flex flex-col gap-1.5 w-full select-none text-xs ${compact ? 'items-center' : ''}`}
        >
          {compact ? (
            <IconButton
              data-testid="orchestra-room-chip"
              data-room-kind={chip.kind}
              onClick={handleOpenDialog}
              variant="secondary"
              className={chipInk}
              title={
                chip.kind === 'unavailable' && state.error
                  ? `${chip.text}: ${state.error}`
                  : `${chip.text} · ${strings.modalTitle}`
              }
              label={chip.text}
              icon={
                chip.kind === 'unavailable' ? (
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                ) : (
                  <Layers className="h-4 w-4 text-primary shrink-0" />
                )
              }
            />
          ) : (
            <Button
              data-testid="orchestra-room-chip"
              data-room-kind={chip.kind}
              onClick={handleOpenDialog}
              fullWidth
              className={`justify-between min-w-0 ${chipInk}`}
              title={
                chip.kind === 'unavailable' && state.error
                  ? `${chip.text}: ${state.error}`
                  : `${chip.text} · ${strings.modalTitle}`
              }
              aria-label={chip.text}
              trailing={<ChevronDown className="h-3.5 w-3.5 opacity-80 shrink-0" />}
            >
              <span className="flex items-center gap-2 min-w-0">
                {chip.kind === 'unavailable' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
                )}
                <span className="truncate text-xs">{chip.text}</span>
              </span>
            </Button>
          )}

          {compact ? (
            <IconButton
              onClick={onOpenModels}
              variant="secondary"
              title={`${modelLabel} · ${agentMode}${projectName ? ` · ${projectName}` : ''} (${strings.sessionLabel}: ${sessionId})`}
              label={`${modelLabel} · ${agentMode}`}
              icon={<SlidersHorizontal className="h-4 w-4 text-primary shrink-0" />}
            />
          ) : (
            <Button
              onClick={onOpenModels}
              fullWidth
              className="justify-between min-w-0"
              title={`${modelLabel} · ${agentMode}${projectName ? ` · ${projectName}` : ''} (${strings.sessionLabel}: ${sessionId})`}
              aria-label={`${modelLabel} · ${agentMode}`}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <SlidersHorizontal className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="text-xs truncate">
                  <TierLabel tier={modelTier} /> <span className="text-muted">·</span>{' '}
                  <span style={{ color: modeLook.color, fontWeight: modeLook.bold ? 700 : 500 }}>{agentMode}</span>
                </span>
              </span>
              {projectName && (
                <span className="text-2xs text-muted truncate max-w-18 shrink-0">
                  {projectName}
                </span>
              )}
            </Button>
          )}
        </div>
      ) : (
        <footer
          data-testid="desktop-footer"
          className="min-h-[52px] border-t divide-hairline pane-panel px-3 py-1 flex items-center justify-between gap-3 shrink-0 select-none text-xs"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1 md:flex-initial md:shrink-0">
            {/* Model chip — mirrors terminal footer layout (room chip sits right next to model) */}
            <Button
              onClick={onOpenModels}
              className="text-sm whitespace-nowrap shrink-0"
              title={translate(resolveLocaleCode(language), 'orchestraRoomFooter.model_mode')}
            >
              <Cpu className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-mono text-xs text-body">model: {modelLabel}</span>
              <span className="hidden sm:inline text-xs text-body/80">· {agentMode}</span>
            </Button>

            {/* Tandem room button (exact terminal wording) */}
            <Button
              data-testid="orchestra-room-chip"
              data-room-kind={chip.kind}
              onClick={handleOpenDialog}
              className={`min-w-0 md:shrink-0 max-w-full sm:max-w-sm ${chipInk}`}
              title={
                chip.kind === 'unavailable' && state.error
                  ? `${chip.text}: ${state.error}`
                  : strings.modalTitle
              }
              leading={
                chip.kind === 'unavailable' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Users className="h-3.5 w-3.5 shrink-0" />
                )
              }
              trailing={<ChevronDown className="h-3.5 w-3.5 opacity-80 shrink-0" />}
            >
              <span className="truncate whitespace-nowrap text-xs">{chip.text}</span>
            </Button>
          </div>

          <div className="hidden md:flex items-center gap-3 text-xs min-w-0 shrink overflow-hidden">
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
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center scrim backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label={strings.modalTitle}
        >
          <div className="w-full max-w-lg surface-overlay border overflow-hidden flex flex-col max-h-[80vh]">
            <div className="px-4 py-3 border-b divide-hairline flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="h-4 w-4 text-primary shrink-0" />
                <h2 className="text-sm font-semibold text-body truncate">
                  {createMode ? strings.createTitle : strings.modalTitle}
                </h2>
                <span className="text-2xs font-mono text-subtle">v{state.version}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  onClick={() => void reload()}
                  disabled={loading}
                  size="xs"
                  title={strings.refreshBtn}
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                </Button>
                {!createMode && (
                  <Button
                    onClick={() => {
                      setActionError(null);
                      setCreateMode(true);
                    }}
                    size="xs" className="text-primary"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{strings.newRoomBtn}</span>
                  </Button>
                )}
                <IconButton label={strings.closeBtn} icon={<X className="h-4 w-4" />}
                  onClick={() => setDialogOpen(false)}
                  size="xs" />
              </div>
            </div>

            {actionError && (
              <div
                data-testid="orchestra-room-error"
                className="mx-4 mt-3 px-3 py-2 notice notice-warning text-xs text-warning flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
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
                    <Input
                      type="text"
                      value={newRoomName}
                      onChange={(e) => setNewRoomName(e.target.value)}
                      placeholder="desktop-team"
                      size="sm" className="w-full"
                      autoFocus />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-body mb-1">
                      {strings.goalLabel}
                    </label>
                    <Input
                      type="text"
                      value={newRoomGoal}
                      onChange={(e) => setNewRoomGoal(e.target.value)}
                      placeholder=""
                      size="sm" className="w-full" />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      onClick={() => setCreateMode(false)}
                      size="xs"
                    >
                      {strings.backBtn}
                    </Button>
                    <Button variant="primary"
                      type="submit"
                      disabled={actionBusy === 'open'}
                      size="xs" className="border"
                    >
                      {strings.createBtn}
                    </Button>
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
                      className="p-3 surface border flex flex-col gap-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-body flex items-center gap-2">
                            <span className="truncate">{roomLabel}</span>
                            {membership && (
                              <span className="badge badge-success py-0.5 text-2xs font-medium">
                                <Check className="h-2.5 w-2.5" />
                                {orchestraRoleLabel(membership.role, language)}
                              </span>
                            )}
                          </div>
                          {room.goal && (
                            <p className="text-xs text-muted mt-0.5 break-words">{room.goal}</p>
                          )}
                        </div>
                        <span className="text-2xs font-mono text-subtle shrink-0">{room.id}</span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <SegmentedControl<OrchestraRole>
                          size="xs"
                          options={ORCHESTRA_ROLES.map((r) => ({ value: r, label: orchestraRoleLabel(r, language) }))}
                          value={chosenRole}
                          onValueChange={(r) => setSelectedRoles((prev) => ({ ...prev, [room.id]: r }))}
                        />

                        <div className="flex items-center gap-1.5">
                          <Button variant="primary"
                            disabled={actionBusy !== null}
                            onClick={() => void handleJoinRoom(room)}
                            size="xs" className="border"
                          >
                            {strings.joinBtn}
                          </Button>
                          {membership && (
                            <Button variant="danger"
                              disabled={actionBusy !== null}
                              onClick={() => void handleLeaveRoom(room.id)}
                              size="xs"
                            >
                              <LogOut className="h-3 w-3" />
                              {strings.leaveBtn}
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-4 py-2.5 border-t divide-hairline flex items-center justify-between text-2xs text-subtle">
              <span className="font-mono truncate">
                {strings.sessionLabel}: {sessionId || state.sessionId}
              </span>
              <Button
                onClick={() => setDialogOpen(false)}
                size="xs"
              >
                {strings.closeBtn}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
