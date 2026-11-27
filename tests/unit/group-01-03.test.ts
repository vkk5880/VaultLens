import { describe, expect, it, vi } from 'vitest';
import { validateFirebaseConfig } from '../../src/firebase/config';
import { bootstrapFirebase } from '../../src/firebase/bootstrap';

const input = {
  mode: 'dev', devProject: 'vaultlens-dev', prodProject: 'vaultlens-prod',
  config: { apiKey: 'AIza' + 'A'.repeat(35), appId: '1:123:web:abcdef', projectId: 'vaultlens-dev', authDomain: 'vaultlens-dev.firebaseapp.com' },
};
const init = vi.hoisted(() => vi.fn(() => ({ name: 'vaultlens-capability' })));
vi.mock('firebase/app', () => ({ initializeApp: init }));

describe('Firebase config', () => {
  it('fails closed on missing or wrong project', () => {
    expect(validateFirebaseConfig({})).toEqual({ state: 'disabled', reason: 'INVALID_CONFIG' });
    expect(validateFirebaseConfig({ ...input, mode: 'prod' })).toEqual({ state: 'disabled', reason: 'PROJECT_MISMATCH' });
    expect(validateFirebaseConfig({ ...input, config: { ...input.config, secret: 'private' } }).state).toBe('disabled');
  });
  it('requires explicit action and initializes only once', async () => {
    const config = validateFirebaseConfig(input);
    expect(config.state).toBe('configured');
    expect(init).not.toHaveBeenCalled();
    expect(await bootstrapFirebase(config, 'denied')).toEqual({ state: 'disabled', reason: 'NOT_AUTHORIZED' });
    await Promise.all([bootstrapFirebase(config, 'explicit-capability-probe'), bootstrapFirebase(config, 'explicit-capability-probe')]);
    expect(init).toHaveBeenCalledTimes(1);
  });
});
