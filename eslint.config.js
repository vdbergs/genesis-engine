import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['**/dist/', '**/node_modules/', 'coverage/', 'client/test-results/', 'client/playwright-report/'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  // Plain-JS Node helper scripts (e.g. tools/usage-statusline) run under
  // Node, so `process`, `console`, etc. are defined there.
  {
    files: ['tools/**/*.mjs'],
    languageOptions: {
      globals: globals.node,
    },
  },
  // The 3D client runs in the browser.
  {
    files: ['client/src/**/*.ts'],
    languageOptions: {
      globals: globals.browser,
    },
  },
  eslintConfigPrettier,
);
