/**
 * Money and person-only decisions released on this device (spec section 5.2): the person confirms with Touch ID
 * (or the Mac's password), this Mac signs exactly that decision with its own key (src-tauri/src/device_key.rs), the
 * gateway checks the signature against the public key it holds for this device's session. Agents, the terminal and
 * MCP have no such key.
 */
import { api } from './api';
import { invokeCommand, isTauriEnvironment } from './bridge';
import type { ConfirmationGate, DecisionRequestOptions } from '@imperal/ui-kit/work';
import { currentLocale, tx } from './i18n';

/** This device can release: the desktop app on a Mac (Windows Hello / Linux and phones come later). */
export function canReleaseOnThisDevice(): boolean {
  return isTauriEnvironment() && typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
}

export { needsDeviceRelease } from '@imperal/ui-kit/work';

/** Touch ID, then this device's signature over exactly this decision (the dialog text is built natively). */
export async function signDecision(gate: ConfirmationGate, decision: string): Promise<DecisionRequestOptions> {
  // the key is linked to this session only when it is first needed (owner 12-13: reading it at every start made
  // macOS ask for the keychain password before anything happened)
  if (gate.user_id) await registerDeviceKey(gate.user_id);
  const signed = await invokeCommand<{ device_assertion: string; nonce: string; ts: number; key_kind: string }>(
    'device_key_sign_decision',
    {
      account: gate.user_id || '',
      confirmation_id: gate.confirmation_id,
      action: gate.action || '',
      decision,
      lang: currentLocale(),
    }
  );
  return { deviceAssertion: signed.device_assertion, deviceNonce: signed.nonce, deviceTs: signed.ts, deviceKeyKind: signed.key_kind };
}

/**
 * Approving another device's waiting key from this Mac (gateway 3675742): this Mac must have its own live key
 * first (linked once, with Touch ID), then Touch ID again and its key signs the waiting key's id and public key.
 */
export async function signWaitingKeyApproval(
  account: string,
  pendingId: string,
  publicKey: string
): Promise<{ device_assertion: string; nonce: string; ts: number }> {
  await registerDeviceKey(account);
  return invokeCommand<{ device_assertion: string; nonce: string; ts: number }>('device_key_sign_approve', {
    account,
    pending_id: pendingId,
    public_key: publicKey,
    lang: currentLocale(),
  });
}

/**
 * Right after a fresh sign-in on a Mac (owner 12-18): link this Mac's key at once, so it is approved once, early,
 * and can approve other devices and release money later. Never at a plain start (owner 12-13: that asked for the
 * keychain before anything happened). A key that waits for approval is no error: the person's other devices and
 * the panel show the card; a refused Touch ID only leaves the key for later.
 */
export async function linkThisMacAfterSignIn(account: string): Promise<void> {
  if (!canReleaseOnThisDevice() || !account) return;
  try {
    await registerDeviceKey(account);
  } catch {
    // waiting for approval, or declined now: asked again the first time it is needed
  }
}

let registeredFor = '';

const DEVICE_NAME_MAX_LEN = 100;
const DEFAULT_DEVICE_NAME = 'Webbee Desktop';

export interface DeviceKeyRegisterBody {
  public_key: string;
  key_kind: 'keychain' | 'secure_enclave';
  challenge: string;
  proof: string;
  device_name: string;
}

/**
 * Normalize `device_name` to match gateway `RegisterIn` (`^[^\x00-\x1f\x7f]{1,100}$`).
 */
export function normalizeDeviceKeyName(raw?: string | null): string {
  const cleaned = (raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned) return DEFAULT_DEVICE_NAME;
  return cleaned.slice(0, DEVICE_NAME_MAX_LEN);
}

/**
 * Build the strict 5-field payload for `POST /v1/auth/sessions/current/device-key`.
 * Gateway `RegisterIn` uses `ConfigDict(extra="forbid")` and rejects any extra fields
 * (such as hybrid PQ metadata) or a missing `device_name` with HTTP 422.
 */
export function buildDeviceKeyRegisterBody(params: {
  public_key: string;
  key_kind: string;
  challenge: string;
  proof: string;
  device_name?: string | null;
}): DeviceKeyRegisterBody {
  const key_kind: 'keychain' | 'secure_enclave' =
    params.key_kind === 'secure_enclave' ? 'secure_enclave' : 'keychain';
  return {
    public_key: params.public_key,
    key_kind,
    challenge: params.challenge,
    proof: params.proof,
    device_name: normalizeDeviceKeyName(params.device_name),
  };
}

/**
 * Link this Mac for approvals, once per account (security review 12-13: a bare sign-in must not attach a key):
 * the gateway gives a one-time challenge, the person confirms with Touch ID, the key signs the challenge and its
 * own public key; the gateway keeps the key only with that proof. Already linked -> nothing asked.
 * Doors: GET /v1/auth/sessions/current/device-key, POST .../device-key/challenge, POST .../device-key.
 * A gateway without them yet is no error: money then stays in the web panel.
 */
export async function registerDeviceKey(account: string): Promise<boolean> {
  if (!canReleaseOnThisDevice() || !account || registeredFor === account) return false;
  try {
    const mine = await invokeCommand<{ public_key: string }>('device_key_public', { account });
    const have = await api
      .gateway<{ has_device_key?: boolean; public_key?: string }>('/v1/auth/sessions/current/device-key', { method: 'GET', silent: true })
      .catch(() => null);
    if (have?.has_device_key && have.public_key === mine.public_key) {
      registeredFor = account;
      return true;
    }
    const ch = await api.gateway<{ challenge?: string }>('/v1/auth/sessions/current/device-key/challenge', { method: 'POST', silent: true });
    if (!ch?.challenge) return false;
    const proof = await invokeCommand<{
      public_key: string;
      key_kind: string;
      proof: string;
      alg?: string;
      p256_pk_b64?: string;
      mldsa65_pk_b64?: string;
      sig_p256_b64?: string;
      sig_mldsa65_b64?: string;
    }>('device_key_register_proof', {
      account,
      challenge: ch.challenge,
      lang: currentLocale(),
    });
    const info = await invokeCommand<{ device_name?: string | null }>('get_desktop_info').catch(() => null);
    const body = buildDeviceKeyRegisterBody({
      public_key: proof.public_key,
      key_kind: proof.key_kind,
      challenge: ch.challenge,
      proof: proof.proof,
      device_name: info?.device_name,
    });
    const linked = await api.gateway<{ status?: string; needs_approval?: boolean; pending_id?: string }>(
      '/v1/auth/sessions/current/device-key',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        silent: true,
      }
    );
    // the account already has a key on another device (gateway: HTTP 202 needs_approval): this Mac signs nothing
    // until the person approves it where they are already trusted (panel e0c1281, gateway c233dfd)
    if (isPendingApproval(linked)) throw new DeviceKeyPendingError();
    registeredFor = account;
    return true;
  } catch (err) {
    if (err instanceof DeviceKeyPendingError) throw err;
    return false;
  }
}

export function isPendingApproval(res: { status?: string; needs_approval?: boolean; pending_id?: string } | null | undefined): boolean {
  return Boolean(res && (res.needs_approval || res.status === 'needs_approval' || res.status === 'pending'));
}

/** This Mac's key waits for the person's approval on a trusted device; the decision is not signed meanwhile. */
export class DeviceKeyPendingError extends Error {
  constructor() {
    super(
      tx('deviceRelease.this_mac_is_not_approved')
    );
    this.name = 'DeviceKeyPendingError';
  }
}
