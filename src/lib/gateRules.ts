import type { ConfirmationGate } from '../features/verification/types';

/** A decision only a person may make: money, or marked person-only by the kernel (pure: kit-ready). */
export function needsDeviceRelease(gate: Pick<ConfirmationGate, 'requires_panel_release' | 'requires_device_assertion' | 'human_only'> | undefined): boolean {
  return Boolean(gate && (gate.requires_panel_release || gate.requires_device_assertion || gate.human_only));
}
