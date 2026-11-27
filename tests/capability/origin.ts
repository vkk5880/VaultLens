/** Only loopback or an explicitly configured exact HTTPS disposable proof origin. */
export function isProbeOrigin(env: Readonly<Record<string, unknown>>, origin: string): boolean {
  if (env.VITE_CAPABILITY_PROBE !== '1') return false;
  if (origin === 'http://127.0.0.1:4174' && !env.VITE_CAPABILITY_HOST_ORIGIN) return true;
  if (typeof env.VITE_CAPABILITY_HOST_ORIGIN !== 'string' || env.VITE_CAPABILITY_HOST_ORIGIN !== origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.origin === origin && !url.username && !url.password;
  } catch { return false; }
}
