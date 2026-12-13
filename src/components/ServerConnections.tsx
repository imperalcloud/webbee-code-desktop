import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, Server, Unplug, X, Zap } from 'lucide-react';
import { DangerButton } from './DangerButton';
import {
  addServerConnection,
  connectionStatusTone,
  HOST_KEY_CHANGED,
  connectionErrorText,
  listServerConnections,
  SERVER_TRAY_ACTION_EVENT,
  takeServerTrayAction,
  removeServerConnection,
  testServerConnection,
  type ServerConnection,
} from '../lib/serverConnections';

/**
 * "My servers (SSH)" - the same list as the panel's Connections and the terminal's ssh:<id> targets (owner 12-12:
 * one canonical place for the whole system). Webbee can run commands on these servers from any surface; every
 * command asks first. The sign-in secret is sent once and wiped from memory at once, win or lose.
 */

const TONE_CLASS: Record<'ok' | 'wait' | 'bad', string> = {
  ok: 'border-emerald-500/40 bg-emerald-500/12 text-emerald-500',
  wait: 'border-amber-500/40 bg-amber-500/12 text-amber-500',
  bad: 'border-red-500/40 bg-red-500/12 text-red-500',
};

function statusText(status: string, isRu: boolean): string {
  if (status === 'connected') return isRu ? 'подключён' : 'connected';
  if (status === 'error') return isRu ? 'ошибка связи' : 'cannot reach';
  return isRu ? 'ещё не проверен' : 'not checked yet';
}

const FIELD =
  'w-full bg-app border border-hair rounded-lg px-3 py-1.5 text-sm text-body focus:outline-none focus:border-[var(--imp-color-primary)] transition-colors';

export const SERVER_CONNECTIONS_CHANGED = 'imperal:server-connections-changed';

export const ServerConnections: React.FC<{ isRu: boolean }> = ({ isRu }) => {
  const [items, setItems] = useState<ServerConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [notOnPlan, setNotOnPlan] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await listServerConnections();
      if (res.state === 'not_on_plan') {
        setNotOnPlan(true);
        setItems([]);
      } else {
        setNotOnPlan(false);
        setItems(res.items);
      }
    } catch {
      setError(isRu ? 'Не удалось загрузить список серверов.' : 'Could not load your servers.');
    } finally {
      setLoading(false);
    }
  }, [isRu]);

  useEffect(() => {
    void load();
  }, [load]);

  // what was clicked in the tray's servers submenu
  const itemsRef = React.useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    const run = () => {
      const a = takeServerTrayAction();
      if (!a) return;
      if (a.kind === 'add') setAdding(true);
      else if (a.kind === 'check') void test(a.id);
      else for (const c of itemsRef.current) void test(c.id);
    };
    if (!loading) run();
    window.addEventListener(SERVER_TRAY_ACTION_EVENT, run);
    return () => window.removeEventListener(SERVER_TRAY_ACTION_EVENT, run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const changed = () => {
    void load();
    try {
      window.dispatchEvent(new CustomEvent(SERVER_CONNECTIONS_CHANGED));
    } catch {
      // no DOM events outside the app
    }
  };

  const [keyChanged, setKeyChanged] = useState<Record<string, boolean>>({});

  const test = async (id: string, acceptNewKey = false) => {
    setTesting(id);
    setResults((r) => ({ ...r, [id]: '' }));
    try {
      const res = await testServerConnection(id, acceptNewKey);
      setKeyChanged((k) => ({ ...k, [id]: !res.ok && (res.code === 'host_key_changed' || String(res.detail || '').includes(HOST_KEY_CHANGED)) }));
      setResults((r) => ({
        ...r,
        [id]: res.ok ? (isRu ? 'Сервер отвечает' : 'The server answers') : connectionErrorText(res.code, res.detail, isRu),
      }));
    } catch {
      setResults((r) => ({ ...r, [id]: isRu ? 'Сервер не отвечает' : 'The server does not answer' }));
    } finally {
      setTesting(null);
      changed();
    }
  };

  const remove = async (id: string) => {
    try {
      await removeServerConnection(id);
    } finally {
      changed();
    }
  };

  return (
    <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4" data-testid="server-connections">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-body">{isRu ? 'Мои серверы (SSH)' : 'My servers (SSH)'}</h3>
          </div>
          <p className="text-xs text-muted mt-1">
            {isRu
              ? 'Серверы, на которых Webbee может выполнять команды - из чата, Telegram, терминала и этого приложения. Перед каждой командой Webbee спросит тебя. Это тот же список, что в панели.'
              : 'Servers Webbee can run commands on - from chat, Telegram, the terminal and this app. Webbee asks you before every command. The same list as in the panel.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={notOnPlan}
          data-testid="server-add-btn"
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-40 transition-opacity"
        >
          <Plus className="h-3.5 w-3.5" />
          {isRu ? 'Добавить сервер' : 'Add a server'}
        </button>
      </div>

      {notOnPlan && (
        <div className="px-3 py-2 rounded-lg text-xs border border-amber-500/40 bg-amber-500/12 text-amber-500">
          {isRu ? 'Свои серверы недоступны на твоём тарифе.' : 'Your own servers are not part of your plan.'}
        </div>
      )}
      {error && (
        <div className="px-3 py-2 rounded-lg text-xs border border-red-500/40 bg-red-500/12 text-red-500">{error}</div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {isRu ? 'Загружаю…' : 'Loading…'}
        </div>
      ) : !notOnPlan && !error && items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-hair p-5 text-center">
          <p className="text-sm text-body">{isRu ? 'Пока нет ни одного сервера.' : 'No servers yet.'}</p>
          <p className="text-xs text-muted mt-1">
            {isRu ? 'Добавь сервер по SSH - и Webbee сможет работать на нём, спрашивая тебя перед каждой командой.' : 'Add a server over SSH and Webbee can work on it, asking you before every command.'}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((c) => {
            const tone = connectionStatusTone(c.status);
            return (
              <li key={c.id} className="rounded-xl border border-hair bg-app px-3.5 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-medium text-body truncate">{c.label || c.endpoint}</span>
                    <span className={`shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${TONE_CLASS[tone]}`}>
                      {statusText(c.status, isRu)}
                    </span>
                  </div>
                  <p className="text-xs text-muted mt-0.5 truncate font-mono">
                    {c.username ? `${c.username}@` : ''}
                    {c.endpoint}
                  </p>
                  {results[c.id] && !keyChanged[c.id] && <p className="text-xs text-muted mt-1">{results[c.id]}</p>}
                  {!results[c.id] && c.status === 'error' && (
                    <p className="text-xs text-red-500 mt-1">{connectionErrorText(c.last_error_code, c.last_error, isRu)}</p>
                  )}
                  {keyChanged[c.id] && (
                    <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 flex flex-col gap-1.5">
                      <p className="text-xs text-amber-500 font-medium">
                        {isRu ? 'Сервер сменил свой ключ - Webbee сейчас туда не заходит.' : 'The server changed its key - Webbee does not sign in there now.'}
                      </p>
                      <p className="text-[11px] text-muted">
                        {isRu
                          ? 'Если ты сам переустановил или пересобрал этот сервер - доверься новому ключу. Если нет - это может быть подмена: не подтверждай и проверь сервер.'
                          : 'If you reinstalled or rebuilt this server yourself, trust its new key. If not, it may be someone else answering: do not confirm, check the server.'}
                      </p>
                      <div>
                        <DangerButton
                          onConfirm={() => void test(c.id, true)}
                          title={isRu ? 'Доверять новому ключу этого сервера' : 'Trust this server’s new key'}
                          question={isRu ? 'Точно доверять новому ключу?' : 'Really trust the new key?'}
                          confirmLabel={isRu ? 'Доверять' : 'Trust'}
                          icon={<span className="text-[11px] px-0.5">{isRu ? 'Доверять новому ключу' : 'Trust the new key'}</span>}
                        />
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void test(c.id)}
                    disabled={testing === c.id}
                    title={isRu ? 'Проверить связь с этим сервером' : 'Check the connection to this server'}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair text-xs text-muted hover:text-body hover:border-default transition-colors disabled:opacity-50"
                  >
                    {testing === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    {isRu ? 'Проверить связь' : 'Check connection'}
                  </button>
                  <DangerButton
                    onConfirm={() => void remove(c.id)}
                    title={isRu ? 'Отключить этот сервер от Webbee' : 'Disconnect this server from Webbee'}
                    question={isRu ? `Отключить ${c.label || c.endpoint}? Webbee больше не сможет туда зайти.` : `Disconnect ${c.label || c.endpoint}? Webbee will no longer reach it.`}
                    confirmLabel={isRu ? 'Отключить' : 'Disconnect'}
                    icon={<Unplug className="h-3.5 w-3.5" />}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {adding && (
        <AddServerForm
          isRu={isRu}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            changed();
          }}
        />
      )}
    </div>
  );
};

export const AddServerForm: React.FC<{ isRu: boolean; onClose: () => void; onAdded: () => void }> = ({ isRu, onClose, onAdded }) => {
  const [label, setLabel] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [username, setUsername] = useState('');
  const [mode, setMode] = useState<'key' | 'password'>('key');
  const [signInSecret, setSignInSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const sent = signInSecret;
    // the secret leaves the form state at once, win or lose
    setSignInSecret('');
    try {
      await addServerConnection({ label, endpoint, username, auth_mode: mode, signInSecret: sent });
      onAdded();
    } catch (err) {
      const detail = (err as { detail?: string })?.detail;
      setError(detail || (isRu ? 'Не удалось добавить сервер.' : 'Could not add this server.'));
    } finally {
      setBusy(false);
    }
  };

  const tab = (active: boolean) =>
    `px-3 py-1.5 text-xs rounded-lg border transition-colors ${
      active ? 'border-[var(--imp-color-primary)]/50 bg-[var(--imp-color-primary)]/15 text-primary' : 'border-hair text-muted hover:text-body'
    }`;

  return (
    <form onSubmit={submit} className="rounded-xl border border-hair bg-app p-4 flex flex-col gap-3" data-testid="server-add-form">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold text-body">{isRu ? 'Новый сервер' : 'New server'}</h4>
        <button type="button" onClick={onClose} title={isRu ? 'Закрыть' : 'Close'} className="p-1 rounded-md text-muted hover:text-body">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{isRu ? 'Название (необязательно)' : 'Name (optional)'}</span>
          <input className={FIELD} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={isRu ? 'боевой сервер' : 'prod box'} maxLength={100} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{isRu ? 'Адрес (хост или хост:порт)' : 'Address (host or host:port)'}</span>
          <input className={FIELD} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="1.2.3.4:22" required />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{isRu ? 'Пользователь' : 'User'}</span>
          <input className={FIELD} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root" required />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-muted">{isRu ? 'Как входить' : 'How to sign in'}</span>
          <div className="flex gap-1.5">
            <button type="button" className={tab(mode === 'key')} onClick={() => setMode('key')}>
              {isRu ? 'SSH-ключ' : 'SSH key'}
            </button>
            <button type="button" className={tab(mode === 'password')} onClick={() => setMode('password')}>
              {isRu ? 'Пароль' : 'Password'}
            </button>
          </div>
        </div>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-muted">{mode === 'key' ? (isRu ? 'Закрытый SSH-ключ' : 'Private SSH key') : isRu ? 'Пароль' : 'Password'}</span>
        {mode === 'key' ? (
          <textarea
            className={`${FIELD} text-xs font-mono resize-none`}
            rows={4}
            spellCheck={false}
            autoComplete="off"
            value={signInSecret}
            onChange={(e) => setSignInSecret(e.target.value)}
            placeholder="-----BEGIN OPENSSH ..."
            required
          />
        ) : (
          <input className={FIELD} type="password" autoComplete="new-password" value={signInSecret} onChange={(e) => setSignInSecret(e.target.value)} required />
        )}
        <span className="text-[11px] text-muted">
          {isRu ? 'Хранится зашифрованным в Imperal Vault. Записывается один раз и больше нигде не показывается.' : 'Kept encrypted in Imperal Vault. Written once and never shown again.'}
        </span>
      </label>
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} disabled={busy} className="px-3 py-1.5 rounded-lg border border-hair text-xs text-muted hover:text-body">
          {isRu ? 'Отмена' : 'Cancel'}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 disabled:opacity-40"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {isRu ? 'Добавить сервер' : 'Add the server'}
        </button>
      </div>
    </form>
  );
};
