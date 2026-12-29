import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ServersQuickList as KitServersQuickList,
  type ServerQuickAddInput,
  type ServerQuickItem,
} from '@imperal/ui-kit/work';
import {
  addServerConnection,
  connectionErrorText,
  listServerConnections,
  loadCachedServerConnections,
  removeServerConnection,
  testServerConnection,
  type ServerConnection,
} from '../lib/serverConnections';
import { SERVER_CONNECTIONS_CHANGED } from './ServerConnections';
import { tx } from '../lib/i18n';

function announceChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(SERVER_CONNECTIONS_CHANGED));
  } catch {
    // no DOM events outside the app
  }
}

/**
 * Every SSH server at a glance in the app's own Sessions & Agents window (owner 12-13):
 * thin Desktop host adapter over canonical `@imperal/ui-kit/work` `ServersQuickList`.
 */
export const ServersQuickList: React.FC<{ onManage?: () => void }> = ({ onManage }) => {
  const [items, setItems] = useState<ServerConnection[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'not_on_plan' | 'error'>('loading');
  const [results, setResults] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await listServerConnections();
      if (res.state === 'not_on_plan') {
        setState('not_on_plan');
        setItems([]);
      } else {
        setItems(res.items);
        setState('ok');
      }
    } catch {
      const cached = await loadCachedServerConnections().catch(() => []);
      if (cached.length > 0) {
        setItems((prev) => (prev.length > 0 ? prev : cached));
        setState('ok');
      } else {
        setState('error');
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadCachedServerConnections()
      .then((cached) => {
        if (!cancelled && cached.length > 0) {
          setItems((prev) => (prev.length > 0 ? prev : cached));
          setState('ok');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(SERVER_CONNECTIONS_CHANGED, load);
    return () => window.removeEventListener(SERVER_CONNECTIONS_CHANGED, load);
  }, [load]);

  const kitItems: ServerQuickItem[] = useMemo(
    () =>
      items.map((c) => ({
        id: c.id,
        label: c.label,
        endpoint: c.endpoint,
        username: c.username,
        status: c.status,
        lastError:
          c.status === 'error' ? connectionErrorText(c.last_error_code, c.last_error) : null,
      })),
    [items]
  );

  const handleTest = useCallback(
    async (id: string) => {
      try {
        const r = await testServerConnection(id);
        const detail = r.ok ? tx('serversQuickList.answers') : connectionErrorText(r.code, r.detail);
        setResults((prev) => ({ ...prev, [id]: detail }));
        return { ok: r.ok, detail };
      } catch {
        const detail = tx('serversQuickList.does_not_answer');
        setResults((prev) => ({ ...prev, [id]: detail }));
        return { ok: false, detail };
      } finally {
        void load();
        announceChanged();
      }
    },
    [load]
  );

  const handleRemove = useCallback(
    async (id: string) => {
      try {
        await removeServerConnection(id);
        void load();
        announceChanged();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    [load]
  );

  const handleAdd = useCallback(
    async (input: ServerQuickAddInput) => {
      try {
        await addServerConnection({
          label: input.label,
          endpoint: input.endpoint || (input.port && input.port !== 22 ? `${input.host}:${input.port}` : input.host),
          username: input.username,
          auth_mode: input.authMode,
          signInSecret: input.secret,
        });
        void load();
        announceChanged();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    [load]
  );

  return (
    <KitServersQuickList
      items={kitItems}
      state={state}
      testResults={results}
      onTest={handleTest}
      onRemove={handleRemove}
      onAdd={handleAdd}
      onManage={onManage}
      onRetry={() => void load()}
      testId="servers-quick-list"
    />
  );
};
