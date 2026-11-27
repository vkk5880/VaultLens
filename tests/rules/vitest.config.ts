import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/rules/**/*.test.ts'],
    setupFiles: ['tests/rules/emulator-guard.ts'],
    fileParallelism: false,
    passWithNoTests: false,
    ...(process.env.VAULTLENS_RULES_REPORT ? { reporters: ['json' as const], outputFile: process.env.VAULTLENS_RULES_REPORT } : {}),
  },
});
