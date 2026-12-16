import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, Settings2, Zap } from 'lucide-react';
import {
  connectionErrorText,
  connectionStatusTone,
  listServerConnections,
  testServerConnection,
  type ServerConnection,
} from '../lib/serverConnections';
import { AddServerForm, SERVER_CONNECTIONS_CHANGED } from './ServerConnections';
import { tx } from '../lib/i18n';

/**
 * Every SSH server at a glance in the app's own Sessions & Agents window (owner 12-13: "not only in the computer's
 * tray, in ours too"): status in fixed colours, address, check one / check all; managing them opens Settings.
 */
const DOT: Record<'ok' | 'wait' | 'bad', string> = {
  ok: 'bg-success',
  wait: 'bg-warning',
  bad: 'bg-danger-fill',
};

export const ServersQuickList: React.FC<{ onManage?: () => void }> = ({ onManage }) => {
  const [items, setItems] = useState<ServerConnection[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'not_on_plan' | 'error'>('loading');
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);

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
      setState('error');
    }
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(SERVER_CONNECTIONS_CHANGED, load);
    return () => window.removeEventListener(SERVER_CONNECTIONS_CHANGED, load);
  }, [load]);

  const check = async (id: string) => {
    setTesting((t) => ({ ...t, [id]: true }));
    try {
      const r = await testServerConnection(id);
      setResults((x) => ({ ...x, [id]: r.ok ? (tx('serversQuickList.answers')) : connectionErrorText(r.code, r.detail) }));
    } catch {
      setResults((x) => ({ ...x, [id]: tx('serversQuickList.does_not_answer') }));
    } finally {
      setTesting((t) => ({ ...t, [id]: false }));
      void load();
      try {
        window.dispatchEvent(new CustomEvent(SERVER_CONNECTIONS_CHANGED));
      } catch {
        // no DOM events outside the app
      }
    }
  };

  if (state === 'loading') {
    return (
      <div className="flex items-center gap-2 text-xs text-muted px-1 py-3">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {tx('serversQuickList.loading_servers')}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 min-w-0" data-testid="servers-quick-list">
      {state === 'not_on_plan' && (
        <div className="rounded-[var(--imp-radius-md)] border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
          {tx('serversQuickList.your_own_servers_are_not')}
        </div>
      )}
      {state === 'error' && (
        <div className="rounded-[var(--imp-radius-md)] border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {tx('serversQuickList.could_not_load_your_servers')}
        </div>
      )}
      {state === 'ok' && items.length === 0 && (
        <div className="rounded-[var(--imp-radius-md)] border border-dashed border-hair px-3 py-4 text-center text-xs text-muted">
          {tx('serversQuickList.no_servers_yet_add_one')}
        </div>
      )}
      <div className="flex flex-col gap-1.5 max-h-[300px] overflow-y-auto overflow-x-hidden pr-0.5 min-w-0">
        {items.map((c) => {
          const tone = connectionStatusTone(c.status);
          return (
            <div
              key={c.id}
              className="w-full min-w-0 shrink-0 surface border px-3 py-2 flex items-center gap-2"
            >
              <span className={`h-2 w-2 rounded-full shrink-0 ${DOT[tone]}`} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-body truncate">{c.label || c.endpoint}</div>
                <div className="text-2xs font-mono text-muted truncate">
                  {c.username ? `${c.username}@` : ''}
                  {c.endpoint}
                  {results[c.id] ? ` · ${results[c.id]}` : c.status === 'error' ? ` · ${connectionErrorText(c.last_error_code, c.last_error)}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void check(c.id)}
                disabled={testing[c.id]}
                title={tx('serversQuickList.check_the_connection_to_this')}
                data-size="xs" className="button-base button-secondary shrink-0"
              >
                {testing[c.id] ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                {tx('serversQuickList.check')}
              </button>
            </div>
          );
        })}
      </div>
      {/* add right here - a short form, the key or password goes once to Imperal Vault */}
      {adding && (
        <AddServerForm
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void load();
            try {
              window.dispatchEvent(new CustomEvent(SERVER_CONNECTIONS_CHANGED));
            } catch {
              // no DOM events outside the app
            }
          }}
        />
      )}
      {state !== 'not_on_plan' && (
        <div className="grid grid-cols-2 gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="min-h-[30px] rounded-[var(--imp-radius-md)] border border-hair bg-app hover:bg-card text-xs font-medium text-body inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5 text-primary" />
            {tx('serversQuickList.add_a_server')}
          </button>
          <button
            type="button"
            onClick={() => onManage?.()}
            className="min-h-[30px] rounded-[var(--imp-radius-md)] border border-hair bg-app hover:bg-card text-xs font-medium text-body inline-flex items-center justify-center gap-1.5"
          >
            <Settings2 className="h-3.5 w-3.5 text-primary" />
            {tx('serversQuickList.manage_servers')}
          </button>
        </div>
      )}
    </div>
  );
};
