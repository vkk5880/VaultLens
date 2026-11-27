import { describe, expect, it } from 'vitest';
import config from '../../firebase.json';

describe('static hosting boundary', () => {
  it('publishes only the built static directory with restricted initial egress', () => {
    expect(config.hosting.public).toBe('dist');
    expect(config.hosting.headers[0]?.headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' });
    expect(config.hosting.headers[0]?.headers.find(h => h.key === 'Content-Security-Policy')?.value).toContain("connect-src 'none'");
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
