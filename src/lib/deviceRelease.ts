/**
 * Money and person-only decisions released on this device (spec section 5.2): the person confirms with Touch ID
 * (or the Mac's password), this Mac signs exactly that decision with its own key (src-tauri/src/device_key.rs), the
 * gateway checks the signature against the public key it holds for this device's session. Agents, the terminal and
 * MCP have no such key.
 */
import { api } from './api';
import { invokeCommand, isTauriEnvironment } from './bridge';
import type { ConfirmationGate, DecisionRequestOptions } from '../features/verification/types';

/** This device can release: the desktop app on a Mac (Windows Hello / Linux and phones come later). */
export function canReleaseOnThisDevice(): boolean {
  return isTauriEnvironment() && typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
}

/** A decision only a person may make: money, or marked person-only by the kernel. */
export function needsDeviceRelease(gate: Pick<ConfirmationGate, 'requires_panel_release' | 'requires_device_assertion' | 'human_only'> | undefined): boolean {
  return Boolean(gate && (gate.requires_panel_release || gate.requires_device_assertion || gate.human_only));
}

/** What the system dialog says: the action in plain words. */
export function releaseReason(gate: ConfirmationGate, isRu: boolean): string {
  const what = String(gate.action || '').replace(/[._]/g, ' ').trim() || (isRu ? 'действие' : 'an action');
  return isRu ? `Webbee: разрешить «${what}»` : `Webbee: allow "${what}"`;
}

/** Touch ID, then this device's signature over exactly this decision. */
export async function signDecision(gate: ConfirmationGate, decision: string, isRu: boolean): Promise<DecisionRequestOptions> {
  const signed = await invokeCommand<{ device_assertion: string; nonce: string; ts: number; key_kind: string }>(
    'device_key_sign_decision',
    {
      account: gate.user_id || '',
      confirmation_id: gate.confirmation_id,
      action: gate.action || '',
      decision,
      reason: releaseReason(gate, isRu),
    }
  );
  return { deviceAssertion: signed.device_assertion, deviceNonce: signed.nonce, deviceTs: signed.ts, deviceKeyKind: signed.key_kind };
}

let registeredFor = '';

/**
 * Give the gateway this device's public key, once per account and run (door: POST
 * /v1/auth/sessions/current/device-key). A gateway without the door yet is no error: money then stays panel-only.
 */
export async function registerDeviceKey(account: string): Promise<boolean> {
  if (!canReleaseOnThisDevice() || !account || registeredFor === account) return false;
  try {
    const key = await invokeCommand<{ public_key: string; key_kind: string }>('device_key_public', { account });
    const info = await invokeCommand<{ device_name?: string | null }>('get_desktop_info').catch(() => null);
    const deviceName = info?.device_name || undefined;
    await api.gateway('/v1/auth/sessions/current/device-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ public_key: key.public_key, key_kind: key.key_kind, device_name: deviceName }),
      silent: true,
    });
    registeredFor = account;
    return true;
  } catch {
    return false;
  }
}
