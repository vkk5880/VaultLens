import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const extensionRoot = dirname(fileURLToPath(import.meta.url));
const webSrcDir = resolve(extensionRoot, '../src');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@web': webSrcDir,
    },
  },
  test: {
    environment: 'jsdom',
    include: [
      'extension/tests/unit/**/*.test.ts',
      'extension/tests/unit/**/*.test.tsx',
    ],
    passWithNoTests: false,
  },
});
