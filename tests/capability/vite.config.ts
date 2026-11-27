import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { isProbeOrigin } from './origin';

const root = fileURLToPath(new URL('../../', import.meta.url));
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, root, 'VITE_'), ...process.env };
  const origin = env.VITE_CAPABILITY_HOST_ORIGIN;
  if (!origin || !isProbeOrigin(env, origin) || env.VITE_FIREBASE_ENV !== 'dev' ||
      !env.VITE_CAPABILITY_DEV_PROJECT || env.VITE_CAPABILITY_DEV_PROJECT !== env.VITE_FIREBASE_DEV_PROJECT ||
      env.VITE_FIREBASE_DEV_PROJECT === env.VITE_FIREBASE_PROD_PROJECT)
    throw new Error('Explicit isolated HTTPS origin and matching development project required');
  return {
    root,
    envDir: root,
    build: {
      outDir: 'tests/capability/dist', emptyOutDir: true, manifest: 'manifest.json', sourcemap: false,
      rollupOptions: { input: fileURLToPath(new URL('./index.html', import.meta.url)) },
    },
  };
});
