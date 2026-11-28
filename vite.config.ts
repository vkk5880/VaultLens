import { resolve } from 'node:path';
import { offlineBuild } from './src/sw/build-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(),offlineBuild()],
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  server: process.env.VAULTLENS_STORAGE_ISOLATION === '1' ? {
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  } : {},
  build: { manifest: 'manifest.json', sourcemap: false, target: 'es2022',
    rollupOptions: { preserveEntrySignatures: 'exports-only', input: {
      app: resolve('index.html'), 'service-worker': resolve('src/sw/service-worker.ts'),
      'offline-setup': resolve('src/sw/register.ts'),
    } },
  },
  test: { environment: 'jsdom', include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'] },
});
