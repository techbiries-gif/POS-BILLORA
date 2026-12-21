import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    ignores: [
      'docs/**',
      'graphify-out/**',
      '.claude/**',
      'node_modules',
      'dist',
      '**/dist',
      '**/.cache',
      'coverage',
      '**/test-results*/**',
      '**/playwright-report/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    // Node scripts (db test harness, sync-pin)
    files: ['scripts/**/*.{js,mjs}'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': [
        'error',
        {
          fixToUnknown: false,
          ignoreRestArgs: false,
        },
      ],
    },
  },
  {
    files: ['apps/till/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  // Core purity rules: no I/O, clock, or randomness
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: ['node:*', 'fs', 'path', 'crypto', 'http'],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'window',
          message: 'Core has no DOM access',
        },
        {
          name: 'document',
          message: 'Core has no DOM access',
        },
        {
          name: 'fetch',
          message: 'Core has no I/O',
        },
        {
          name: 'localStorage',
          message: 'Core has no I/O',
        },
        {
          name: 'indexedDB',
          message: 'Core has no I/O',
        },
        {
          name: 'crypto',
          message:
            'Use globalThis.crypto.subtle only in src/auth/pin.ts; use @noble/hashes elsewhere',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression[callee.object.name="Date"][callee.property.name="now"]',
          message: 'Core has no clock; pass timestamps from callers',
        },
        {
          selector: 'NewExpression[callee.name="Date"][arguments.length=0]',
          message: 'Core has no clock; pass timestamps from callers',
        },
        {
          selector: 'CallExpression[callee.object.name="Math"][callee.property.name="random"]',
          message: 'Core has no randomness; pass nonces/salts from callers',
        },
        {
          selector:
            'CallExpression[callee.object.name="crypto"][callee.property.name="randomUUID"]',
          message: 'Core has no randomness; pass UUIDs from callers',
        },
        {
          selector: 'Literal[value=0.12]',
          message: 'Never use float literals for money; use (a * bp) / 10000 with basis points',
        },
        {
          selector: 'Literal[value=1.12]',
          message: 'Never use float literals for money; use (a * bp) / 10000 with basis points',
        },
        {
          selector: 'Literal[value=0.2]',
          message: 'Never use float literals for money; use (a * bp) / 10000 with basis points',
        },
      ],
    },
  },
  // Allow crypto.subtle only in src/auth/pin.ts
  {
    files: ['packages/core/src/auth/pin.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'window',
          message: 'Core has no DOM access',
        },
        {
          name: 'document',
          message: 'Core has no DOM access',
        },
        {
          name: 'fetch',
          message: 'Core has no I/O',
        },
        {
          name: 'localStorage',
          message: 'Core has no I/O',
        },
        {
          name: 'indexedDB',
          message: 'Core has no I/O',
        },
      ],
    },
  },
];
