import { describe, expect, it } from 'vitest';
import { isProbeOrigin } from '../capability/origin';

describe('isolated proof origin', () => {
  it('requires explicit opt-in, exact loopback or exact approved HTTPS origin', () => {
    const env = { VITE_CAPABILITY_PROBE: '1' };
    expect(isProbeOrigin({}, 'http://127.0.0.1:4174')).toBe(false);
    expect(isProbeOrigin(env, 'http://127.0.0.1:4174')).toBe(true);
    expect(isProbeOrigin(env, 'http://127.0.0.1:4173')).toBe(false);
    expect(isProbeOrigin(env, 'https://example.test')).toBe(false);
    const approved = { ...env, VITE_CAPABILITY_HOST_ORIGIN: 'https://proof.example.test' };
    expect(isProbeOrigin(approved, 'https://proof.example.test')).toBe(true);
    expect(isProbeOrigin(approved, 'https://example.test')).toBe(false);
    expect(isProbeOrigin({ ...env, VITE_CAPABILITY_HOST_ORIGIN: 'http://example.test' }, 'http://example.test')).toBe(false);
  });
});
