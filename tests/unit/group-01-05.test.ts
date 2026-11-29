import { describe, expect, it } from 'vitest';
import config from '../../firebase.json';

describe('static hosting boundary', () => {
  it('publishes only the built static directory with restricted initial egress', () => {
    expect(config.hosting.public).toBe('dist');
    const headers = config.hosting.headers[0]?.headers ?? [];
    expect(headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' });
    expect(headers).toContainEqual({ key: 'Referrer-Policy', value: 'no-referrer' });
    const csp = headers.find(h => h.key === 'Content-Security-Policy')?.value ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/connect-src 'self'(?:\s+https:\/\/[a-z0-9.-]+|\s+wss:\/\/[a-z0-9.-]+)*;/);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/(?:^|\s)https:(?:\s|;|$)/);
    expect(csp).not.toContain('*');
    const assetsHeader = config.hosting.headers.find(rule => rule.source === '/assets/**')?.headers ?? [];
    expect(assetsHeader.find(h => h.key === 'Cache-Control')?.value).toContain('immutable');
  });
  it('limits SPA rewrites to navigation paths, not missing assets', () => {
    const rewrite = config.hosting.rewrites[0];
    expect(rewrite).toBeDefined();
    if (!rewrite) throw new Error('Missing rewrite');
    const regex = new RegExp(rewrite.regex);
    expect(regex.test('/workspace/note')).toBe(true);
    for (const path of ['/assets/missing.js', '/manifest.json', '/sw.js', '/chat/missing.wasm'])
      expect(regex.test(path)).toBe(false);
  });
});
