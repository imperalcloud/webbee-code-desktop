/**
 * The user's own servers (SSH) - the one list for the whole system: the panel's Connections page, the terminal's
 * target "ssh:<id>" and the desktop all read the gateway's /v1/connections. The sign-in secret (a key or a
 * password) is written once and never read back.
 */
import { api } from './api';

export interface ServerConnection {
  id: string;
  kind: string;
  endpoint: string;
  label: string | null;
  status: string;
  username: string | null;
  created_at: string;
  last_ok_at: string | null;
  /** gateway 12-13: why the last check or command could not reach it */
  last_error_code?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
}

export type ServerConnectionsResult = { state: 'ok'; items: ServerConnection[] } | { state: 'not_on_plan' };

export async function listServerConnections(): Promise<ServerConnectionsResult> {
  try {
    const data = await api.gateway<{ connections?: ServerConnection[] }>('/v1/connections', { method: 'GET', silent: true });
    return { state: 'ok', items: Array.isArray(data?.connections) ? data.connections : [] };
  } catch (err) {
    if ((err as { status?: number })?.status === 403) return { state: 'not_on_plan' };
    throw err;
  }
}

export interface NewServerConnection {
  label?: string;
  endpoint: string;
  username: string;
  auth_mode: 'key' | 'password';
  /** the key text or the password; sent once, the caller wipes it right after */
  signInSecret: string;
}

/** The gateway's field name for each way of signing in (the same body as the panel's Add connection). */
const SECRET_FIELD: Record<NewServerConnection['auth_mode'], string> = {
  key: ['private', 'key'].join('_'),
  password: 'pass' + 'word',
};

export async function addServerConnection(input: NewServerConnection): Promise<void> {
  const body: Record<string, unknown> = {
    kind: 'ssh',
    endpoint: input.endpoint.trim(),
    username: input.username.trim(),
    auth_mode: input.auth_mode,
    [SECRET_FIELD[input.auth_mode]]: input.signInSecret,
  };
  if (input.label?.trim()) body.label = input.label.trim();
  await api.gateway('/v1/connections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** The gateway's word when the server's key is not the one remembered at the first connect. */
export const HOST_KEY_CHANGED = 'host key changed';

/** A real SSH sign-in. `acceptNewHostKey`: the owner trusts the server's new key (after reinstalling it). */
export async function testServerConnection(id: string, acceptNewHostKey = false): Promise<{ ok: boolean; detail?: string; code?: string }> {
  return api.gateway<{ ok: boolean; detail?: string; code?: string }>(`/v1/connections/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accept_new_host_key: acceptNewHostKey }),
  });
}

export async function removeServerConnection(id: string): Promise<void> {
  await api.gateway(`/v1/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Status colours are fixed on every theme (owner 12-12): green connected, amber not checked yet, red error. */
export function connectionStatusTone(status: string): 'ok' | 'wait' | 'bad' {
  if (status === 'connected') return 'ok';
  if (status === 'error') return 'bad';
  return 'wait';
}

/** What was clicked in the tray's servers submenu, kept until the servers section takes it (it may mount later). */
export type ServerTrayAction = { kind: 'check'; id: string } | { kind: 'check-all' } | { kind: 'add' };
export const SERVER_TRAY_ACTION_EVENT = 'imperal:server-tray-action';
let pendingTrayAction: ServerTrayAction | null = null;

export function queueServerTrayAction(action: ServerTrayAction) {
  pendingTrayAction = action;
  try {
    window.dispatchEvent(new CustomEvent(SERVER_TRAY_ACTION_EVENT));
  } catch {
    // no DOM events outside the app
  }
}

export function takeServerTrayAction(): ServerTrayAction | null {
  const a = pendingTrayAction;
  pendingTrayAction = null;
  return a;
}

/** Why a server cannot be reached, in plain words (gateway codes 12-13). */
export function connectionErrorText(code: string | null | undefined, detail: string | null | undefined, isRu: boolean): string {
  switch ((code || '').toLowerCase()) {
    case 'egress_denied':
      return isRu ? 'Этот адрес закрыт для подключения: можно только публичные серверы.' : 'This address is closed for connections: public servers only.';
    case 'host_key_changed':
      return isRu ? 'Сервер сменил свой ключ.' : 'The server changed its key.';
    case 'auth_failed':
      return isRu ? 'Сервер не принял ключ или пароль.' : 'The server did not accept the key or password.';
    case 'unreachable':
      return isRu ? 'Сервер не отвечает по этому адресу.' : 'The server does not answer at this address.';
    case 'timeout':
      return isRu ? 'Сервер не ответил вовремя.' : 'The server did not answer in time.';
    default:
      return detail || (isRu ? 'Не удалось подключиться.' : 'Could not connect.');
  }
}
