import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, Server, Unplug, X, Zap } from 'lucide-react';
import { DangerButton } from './DangerButton';
import {
  addServerConnection,
  connectionStatusTone,
  HOST_KEY_CHANGED,
  connectionErrorText,
  listServerConnections,
  loadCachedServerConnections,
  SERVER_TRAY_ACTION_EVENT,
  takeServerTrayAction,
  removeServerConnection,
  testServerConnection,
  type ServerConnection,
} from '../lib/serverConnections';
import { tx } from '../lib/i18n';
import { Button, IconButton, Input, SegmentedControl, Textarea } from '@imperal/ui-kit/controls';

/**
 * "Cloud SSH" - the same list as the panel's Connections and the terminal's ssh:<id> targets (owner 12-12:
 * one canonical place for the whole system). Webbee can run commands on these servers from any surface; every
 * command asks first. The sign-in secret is sent once and wiped from memory at once, win or lose.
 */

const TONE_CLASS: Record<'ok' | 'wait' | 'bad', string> = {
  ok: 'badge-success',
  wait: 'badge-warning',
  bad: 'badge-danger',
};

function statusText(status: string): string {
  if (status === 'connected') return tx('serverConnections.connected');
  if (status === 'error') return tx('serverConnections.cannot_reach');
  return tx('serverConnections.not_checked_yet');
}

const FIELD = 'w-full';

export const SERVER_CONNECTIONS_CHANGED = 'imperal:server-connections-changed';

export const ServerConnections: React.FC = () => {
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
      const cached = await loadCachedServerConnections().catch(() => []);
      if (cached.length > 0) {
        setItems((prev) => (prev.length > 0 ? prev : cached));
      }
      setError(tx('serverConnections.could_not_load_your_servers'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadCachedServerConnections()
      .then((cached) => {
        if (!cancelled && cached.length > 0) {
          setItems((prev) => (prev.length > 0 ? prev : cached));
          setLoading(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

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
        [id]: res.ok ? (tx('serverConnections.the_server_answers')) : connectionErrorText(res.code, res.detail),
      }));
    } catch {
      setResults((r) => ({ ...r, [id]: tx('serverConnections.the_server_does_not_answer') }));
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
    <div className="surface border p-5 flex flex-col gap-4" data-testid="server-connections">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-body">Cloud SSH</h3>
          </div>
          <p className="text-xs text-muted mt-1">
            {tx('serverConnections.servers_webbee_can_run_commands')}
          </p>
        </div>
        <Button variant="primary"
          onClick={() => setAdding(true)}
          disabled={notOnPlan}
          data-testid="server-add-btn"
          size="xs" className="border shrink-0 transition-opacity"
        >
          <Plus className="h-3.5 w-3.5" />
          {tx('serverConnections.add_a_server')}
        </Button>
      </div>

      {notOnPlan && (
        <div className="notice notice-warning px-3 py-2 text-xs text-warning">
          {tx('serverConnections.your_own_servers_are_not')}
        </div>
      )}
      {error && (
        <div className="notice notice-danger px-3 py-2 text-xs text-danger">{error}</div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {tx('serverConnections.loading')}
        </div>
      ) : !notOnPlan && !error && items.length === 0 ? (
        <div className="card-shape border-dashed divide-hairline p-5 text-center">
          <p className="text-sm text-body">{tx('serverConnections.no_servers_yet')}</p>
          <p className="text-xs text-muted mt-1">
            {tx('serverConnections.add_a_server_over_ssh')}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((c) => {
            const tone = connectionStatusTone(c.status);
            return (
              <li key={c.id} className="surface border px-3.5 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-medium text-body truncate">{c.label || c.endpoint}</span>
                    <span className={`shrink-0 badge text-2xs font-medium py-0.5 ${TONE_CLASS[tone]}`}>
                      {statusText(c.status)}
                    </span>
                  </div>
                  <p className="text-xs text-muted mt-0.5 truncate font-mono">
                    {c.username ? `${c.username}@` : ''}
                    {c.endpoint}
                  </p>
                  {results[c.id] && !keyChanged[c.id] && <p className="text-xs text-muted mt-1">{results[c.id]}</p>}
                  {!results[c.id] && c.status === 'error' && (
                    <p className="text-xs text-danger mt-1">{connectionErrorText(c.last_error_code, c.last_error)}</p>
                  )}
                  {keyChanged[c.id] && (
                    <div className="mt-2 notice notice-warning px-3 py-2 flex flex-col gap-1.5">
                      <p className="text-xs text-warning font-medium">
                        {tx('serverConnections.the_server_changed_its_key')}
                      </p>
                      <p className="text-xs text-muted">
                        {tx('serverConnections.if_you_reinstalled_or_rebuilt')}
                      </p>
                      <div>
                        <DangerButton
                          onConfirm={() => void test(c.id, true)}
                          title={tx('serverConnections.trust_this_server_s_new')}
                          question={tx('serverConnections.really_trust_the_new_key')}
                          confirmLabel={tx('serverConnections.trust')}
                          icon={<span className="text-xs px-0.5">{tx('serverConnections.trust_the_new_key')}</span>}
                        />
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    onClick={() => void test(c.id)}
                    disabled={testing === c.id}
                    title={tx('serverConnections.check_the_connection_to_this')}
                    size="xs"
                  >
                    {testing === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    {tx('serverConnections.check_connection')}
                  </Button>
                  <DangerButton
                    onConfirm={() => void remove(c.id)}
                    title={tx('serverConnections.disconnect_this_server_from_webbee')}
                    question={tx('serverConnections.disconnect_webbee_will_no_longer', { p: c.label || c.endpoint })}
                    confirmLabel={tx('serverConnections.disconnect')}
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

export const AddServerForm: React.FC<{ onClose: () => void; onAdded: () => void }> = ({ onClose, onAdded }) => {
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
      setError(detail || (tx('serverConnections.could_not_add_this_server')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="surface border p-4 flex flex-col gap-3" data-testid="server-add-form">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold text-body">{tx('serverConnections.new_server')}</h4>
        <IconButton label={tx('serverConnections.close')} icon={<X className="h-3.5 w-3.5" />} onClick={onClose} size="xs" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{tx('serverConnections.name_optional')}</span>
          <Input className={FIELD} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={tx('serverConnections.prod_box')} maxLength={100} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{tx('serverConnections.address_host_or_host_port')}</span>
          <Input className={FIELD} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="1.2.3.4:22" required />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{tx('serverConnections.user')}</span>
          <Input className={FIELD} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="root" required />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">{tx('serverConnections.how_to_sign_in')}</span>
          <SegmentedControl<typeof mode>
            size="sm"
            aria-label={tx('serverConnections.how_to_sign_in')}
            options={[
              { value: 'key', label: tx('serverConnections.ssh_key') },
              { value: 'password', label: tx('serverConnections.password') },
            ]}
            value={mode}
            onValueChange={setMode}
          />
        </div>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">{mode === 'key' ? (tx('serverConnections.private_ssh_key')) : tx('serverConnections.password')}</span>
        {mode === 'key' ? (
          <Textarea
            className={`${FIELD} font-mono resize-none`}
            rows={4}
            spellCheck={false}
            autoComplete="off"
            value={signInSecret}
            onChange={(e) => setSignInSecret(e.target.value)}
            placeholder="-----BEGIN OPENSSH ..."
            required />
        ) : (
          <Input className={FIELD} type="password" autoComplete="new-password" value={signInSecret} onChange={(e) => setSignInSecret(e.target.value)} required />
        )}
        <span className="text-xs text-muted">
          {tx('serverConnections.kept_encrypted_in_imperal_vault')}
        </span>
      </label>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy} size="xs" >
          {tx('serverConnections.cancel')}
        </Button>
        <Button variant="primary"
          type="submit"
          disabled={busy}
          size="xs" className="border"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {tx('serverConnections.add_the_server')}
        </Button>
      </div>
    </form>
  );
};
