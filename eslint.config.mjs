// ESLint flat config — root.
// Type-aware: uses TS project service for `no-unsafe-*` rules.
// Per-package configs extend this via `import baseConfig from '../../eslint.config.mjs'`.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/*.generated.*',
      'packages/db/src/generated/**',
      '**/*.config.{js,mjs,cjs,ts}',
      '**/vitest.workspace.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      // `any` is banned. Use a precise type, a generic, or `unknown` + narrowing.
      // If `any` is genuinely required (e.g. interop with an untyped lib), suppress per-line with an explanation.
      '@typescript-eslint/no-explicit-any': 'error',
      // `unknown` is allowed, but only at typeless boundaries (error.cause, JSON.parse output,
      // log meta, plugin payloads). Narrow before use. The unsafe-* rules below force narrowing.
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-empty-function': 'off',
    },
  },
  prettierConfig,
);
