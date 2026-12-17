import { DEFAULT_PANEL_URL } from '@imperal/ui-kit/work';

/**
 * The panel's Security section, where a waiting device key is approved until the desktop can sign the approval
 * itself (gateway: public_key in the pending view). The panel's settings page anchors it as #security.
 */
export function securitySettingsUrl(panelUrl?: string | null): string {
  const base = (panelUrl || DEFAULT_PANEL_URL).trim().replace(/\/+$/, '');
  return `${base}/settings#security`;
}
