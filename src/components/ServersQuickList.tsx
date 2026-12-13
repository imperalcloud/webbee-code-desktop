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

/**
 * Every SSH server at a glance in the app's own Sessions & Agents window (owner 12-13: "not only in the computer's
 * tray, in ours too"): status in fixed colours, address, check one / check all; managing them opens Settings.
 */
const DOT: Record<'ok' | 'wait' | 'bad', string> = {
  ok: 'bg-emerald-500',
  wait: 'bg-amber-500',
  bad: 'bg-red-500',
};

export const ServersQuickList: React.FC<{ isRu: boolean; onManage?: () => void }> = ({ isRu, onManage }) => {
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
      setResults((x) => ({ ...x, [id]: r.ok ? (isRu ? 'отвечает' : 'answers') : connectionErrorText(r.code, r.detail, isRu) }));
    } catch {
      setResults((x) => ({ ...x, [id]: isRu ? 'не отвечает' : 'does not answer' }));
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
      <div className="flex items-center gap-2 text-[11px] text-[var(--imp-color-text-muted)] px-1 py-3">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {isRu ? 'Загружаю серверы…' : 'Loading servers…'}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 min-w-0" data-testid="servers-quick-list">
      {state === 'not_on_plan' && (
        <div className="rounded-[var(--imp-radius-md)] border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-500">
          {isRu ? 'Свои серверы недоступны на твоём тарифе.' : 'Your own servers are not part of your plan.'}
        </div>
      )}
      {state === 'error' && (
        <div className="rounded-[var(--imp-radius-md)] border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] text-red-500">
          {isRu ? 'Не удалось загрузить список серверов.' : 'Could not load your servers.'}
        </div>
      )}
      {state === 'ok' && items.length === 0 && (
        <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] px-3 py-4 text-center text-[11px] text-[var(--imp-color-text-muted)]">
          {isRu ? 'Пока нет ни одного сервера. Добавь сервер по SSH - и Webbee сможет работать на нём, спрашивая тебя перед каждой командой.' : 'No servers yet. Add one over SSH and Webbee can work on it, asking you before every command.'}
        </div>
      )}
      <div className="flex flex-col gap-1.5 max-h-[300px] overflow-y-auto overflow-x-hidden pr-0.5 min-w-0">
        {items.map((c) => {
          const tone = connectionStatusTone(c.status);
          return (
            <div
              key={c.id}
              className="w-full min-w-0 shrink-0 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] px-3 py-2 flex items-center gap-2"
            >
              <span className={`h-2 w-2 rounded-full shrink-0 ${DOT[tone]}`} />
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-[var(--imp-color-text)] truncate">{c.label || c.endpoint}</div>
                <div className="text-[10px] font-mono text-[var(--imp-color-text-muted)] truncate">
                  {c.username ? `${c.username}@` : ''}
                  {c.endpoint}
                  {results[c.id] ? ` · ${results[c.id]}` : c.status === 'error' ? ` · ${connectionErrorText(c.last_error_code, c.last_error, isRu)}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void check(c.id)}
                disabled={testing[c.id]}
                title={isRu ? 'Проверить связь с этим сервером' : 'Check the connection to this server'}
                className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--imp-color-border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--imp-color-text)] hover:border-[var(--imp-color-primary)] disabled:opacity-50"
              >
                {testing[c.id] ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                {isRu ? 'Проверить' : 'Check'}
              </button>
            </div>
          );
        })}
      </div>
      {/* add right here - a short form, the key or password goes once to Imperal Vault */}
      {adding && (
        <AddServerForm
          isRu={isRu}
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
            className="min-h-[30px] rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:bg-[var(--imp-color-surface-2)] text-[11px] font-medium text-[var(--imp-color-text)] inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--imp-color-primary)]" />
            {isRu ? 'Добавить сервер' : 'Add a server'}
          </button>
          <button
            type="button"
            onClick={() => onManage?.()}
            className="min-h-[30px] rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)] hover:bg-[var(--imp-color-surface-2)] text-[11px] font-medium text-[var(--imp-color-text)] inline-flex items-center justify-center gap-1.5"
          >
            <Settings2 className="h-3.5 w-3.5 text-[var(--imp-color-primary)]" />
            {isRu ? 'Управлять серверами' : 'Manage servers'}
          </button>
        </div>
      )}
    </div>
  );
};
