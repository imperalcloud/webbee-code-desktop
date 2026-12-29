import React, { useMemo } from 'react';
import {
  RemoteControlPanel as KitRemoteControlPanel,
  type RemoteControlPlaceOption,
  type RemoteControlSavePayload,
} from '@imperal/ui-kit/work';
import {
  REMOTE_PLACES,
  placeAvailable,
  placeName,
  saveRemoteRoute,
  turnOffEverywhere,
  useRemoteStatus,
  type RemotePlace,
  type RemoteRoute,
} from '../lib/remoteControl';
import { tx } from '../lib/i18n';

function toKitPlaceId(place: RemotePlace): string {
  return place === 'panel' ? 'web' : place;
}

function fromKitPlaceId(id: string): RemotePlace | null {
  if (id === 'web' || id === 'panel') return 'panel';
  if (id === 'tg' || id === 'ios' || id === 'desktop') return id;
  return null;
}

/**
 * "Control from afar" - one control for a session or the whole account (owner 12-13):
 * thin Desktop host adapter over canonical `@imperal/ui-kit/work` `RemoteControlPanel`.
 */
export const RemoteControlPanel: React.FC<{
  /** a session's own control; without it - the whole account */
  sessionId?: string;
  sessionTitle?: string;
  /** inside a row that already says what it is: no own heading */
  compact?: boolean;
  onDone?: () => void;
}> = ({ sessionId, sessionTitle, compact = false, onDone }) => {
  const { status, error, reload } = useRemoteStatus(true, true);
  const tab = useMemo(
    () => (sessionId ? status?.tabs.find((t) => t.session_id === sessionId) : undefined),
    [status, sessionId]
  );

  const inheritAccount = Boolean(sessionId) && !tab?.route;
  const activeRoute = sessionId ? tab?.route ?? status?.account : status?.account;
  const selectedPlaces = useMemo(
    () => (activeRoute?.enabled ? activeRoute.places.map(toKitPlaceId) : []),
    [activeRoute]
  );
  const accountPlaces = useMemo(
    () => (status?.account.enabled ? status.account.places.map(toKitPlaceId) : []),
    [status]
  );

  const places: RemoteControlPlaceOption[] = useMemo(() => {
    return REMOTE_PLACES.map((p) => {
      const missing = status ? (p === 'tg' && status.telegramLinked === false) || !placeAvailable(p, status) : false;
      const reason =
        p === 'tg' && status?.telegramLinked === false
          ? tx('remoteControlPanel.not_linked_link_it_in')
          : tx('remoteControlPanel.when_the_cloud_starts_delivering');
      return {
        id: toKitPlaceId(p),
        label: placeName(p),
        description: tx('remoteControlPanel.see_what_the_session_does'),
        available: !missing,
        unavailableReason: missing ? reason : undefined,
      };
    });
  }, [status]);

  const handleSave = async (payload: RemoteControlSavePayload) => {
    try {
      if (sessionId && payload.inheritAccount) {
        await saveRemoteRoute(null, sessionId);
      } else {
        const mapped = payload.places
          .map(fromKitPlaceId)
          .filter((x): x is RemotePlace => x !== null);
        await saveRemoteRoute({ enabled: payload.enabled && mapped.length > 0, places: mapped }, sessionId);
      }
      reload();
      onDone?.();
      return { ok: true, message: tx('remoteControlPanel.saved') };
    } catch (e) {
      return {
        ok: false,
        error: tx('remoteControlPanel.not_saved') + (e instanceof Error ? e.message : String(e)),
      };
    }
  };

  const handleTurnOffEverywhere = async () => {
    try {
      await turnOffEverywhere();
      reload();
      return { ok: true, message: tx('remoteControlPanel.turned_off_everywhere') };
    } catch (e) {
      return {
        ok: false,
        error: tx('remoteControlPanel.not_turned_off') + (e instanceof Error ? e.message : String(e)),
      };
    }
  };

  return (
    <KitRemoteControlPanel
      sessionId={sessionId}
      sessionTitle={sessionTitle}
      compact={compact}
      loading={!status && !error}
      error={error ? `${tx('remoteControlPanel.could_not_read_the_setting')}${error}` : null}
      enabled={Boolean(activeRoute?.enabled && activeRoute.places.length > 0)}
      selectedPlaces={selectedPlaces}
      accountPlaces={accountPlaces}
      inheritAccount={inheritAccount}
      places={places}
      viaLabel={status?.via === 'app' ? tx('remoteControlPanel.the_cloud_answers_through_the') : null}
      onSave={handleSave}
      onTurnOffEverywhere={handleTurnOffEverywhere}
      onRetry={reload}
      onDone={onDone}
      testId="remote-control-panel"
    />
  );
};

/** A short line for the current state: "Telegram, Web panel" / "off". */
export function remoteSummary(route: RemoteRoute | null | undefined): string {
  if (!route || !route.enabled || route.places.length === 0) return tx('remoteControlPanel.off');
  return route.places.map((p) => placeName(p)).join(', ');
}
