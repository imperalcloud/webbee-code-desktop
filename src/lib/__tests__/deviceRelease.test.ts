import { describe, expect, it } from 'vitest';
import { needsDeviceRelease, releaseReason } from '../deviceRelease';
import { decisionErrorText } from '../../features/verification/useVerificationCenter';

describe('device release (spec 5.2) and reasons in words (5.4)', () => {
  it('asks the device only for money and person-only decisions', () => {
    expect(needsDeviceRelease({ requires_panel_release: true, human_only: true })).toBe(true);
    expect(needsDeviceRelease({ requires_panel_release: false, human_only: false, requires_device_assertion: true })).toBe(true);
    expect(needsDeviceRelease({ requires_panel_release: false, human_only: false })).toBe(false);
    expect(needsDeviceRelease(undefined)).toBe(false);
  });
  it('names the action in the system dialog', () => {
    expect(releaseReason({ action: 'billing.pay_invoice' } as never, true)).toBe('Webbee: разрешить «billing pay invoice»');
  });
  it('never shows a bare HTTP code', () => {
    expect(decisionErrorText({ status: 403, detail: 'HTTP 403' }, true)).toBe('У тебя нет права решать это.');
    expect(decisionErrorText({ status: 422, detail: 'answer too long' }, false)).toBe('The cloud did not take the answer: answer too long');
    expect(decisionErrorText({ status: 503, detail: 'Service Unavailable' }, true)).toBe('Облако сейчас не отвечает - попробуй ещё раз.');
    expect(decisionErrorText({ status: 400, detail: 'bad_device_assertion', code: 'bad_device_assertion' }, false)).toMatch(/this computer/);
  });
});
