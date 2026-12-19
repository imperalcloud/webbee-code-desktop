import { describe, it, expect } from 'vitest';
import { invokeCommand } from '../bridge';
import { APP_VERSION } from '../imperalConfig';
import { isUpdateReadyToRestart, type AppUpdateStatus } from '../updater';

describe('Portable mandatory updater helpers & bridge', () => {
  it('only surfaces Restart to update button for ready/applying phases', () => {
    const base: AppUpdateStatus = {
      status: 'idle',
      current_version: '0.2.0',
      available_version: null,
      notes: null,
      downloaded_bytes: 0,
      total_bytes: null,
      error: null,
    };

    expect(isUpdateReadyToRestart(null)).toBe(false);
    expect(isUpdateReadyToRestart(base)).toBe(false);
    expect(isUpdateReadyToRestart({ ...base, status: 'checking' })).toBe(false);
    expect(isUpdateReadyToRestart({ ...base, status: 'downloading' })).toBe(false);
    expect(isUpdateReadyToRestart({ ...base, status: 'verifying' })).toBe(false);
    expect(isUpdateReadyToRestart({ ...base, status: 'error', error: 'net' })).toBe(false);
    expect(
      isUpdateReadyToRestart({ ...base, status: 'ready', available_version: '0.2.1' })
    ).toBe(true);
    expect(
      isUpdateReadyToRestart({ ...base, status: 'applying', available_version: '0.2.1' })
    ).toBe(true);
  });

  it('provides safe browser/vitest fallbacks for updater Tauri commands', async () => {
    const snap = await invokeCommand<AppUpdateStatus>('get_update_status');
    expect(snap.status).toBe('idle');
    expect(snap.current_version).toBe(APP_VERSION);

    const checked = await invokeCommand<AppUpdateStatus>('check_for_updates_now');
    expect(checked.status).toBe('idle');

    const res = await invokeCommand<{ ok: boolean }>('restart_to_update');
    expect(res.ok).toBe(true);
  });
});
