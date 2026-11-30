import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'extension/dist/**', 'extension/dist-zip/**', 'node_modules/**', 'coverage/**', 'test-results/**', 'playwright-report/**'] },
  ...tseslint.configs.recommended,
  { files: ['**/*.ts', '**/*.tsx'], rules: { '@typescript-eslint/no-explicit-any': 'error' } },
);
