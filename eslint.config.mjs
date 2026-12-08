import Module from 'node:module';
import js from '@eslint/js';
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';

// TypeScript 7.0 runs tsc natively, while typescript-eslint@8 targets the TS 6 API.
// Route typescript-eslint's require('typescript') to side-by-side typescript-6 cleanly.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveTs6ForEslint(request, parent, isMain, options) {
  if (request === 'typescript') {
    try {
      return originalResolve.call(this, 'typescript-6', parent, isMain, options);
    } catch {
      // Fall back to default typescript resolution if typescript-6 is absent
    }
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

const { default: tseslint } = await import('typescript-eslint');

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      '.coverage-shards/**',
      'node_modules/**',
      'src/archive/**',
      'schemas/**',
      'reports/**',
      'projects_store/**',
      'data/**',
      '.collab/**',
      '.collab-workspace/**',
      'tools/**',
      '*.py',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-require-imports': 'off',
      'no-console': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'jsx-a11y': jsxA11y,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      'jsx-a11y/no-noninteractive-tabindex': [
        'error',
        {
          tags: [],
          roles: ['separator', 'tabpanel'],
          allowExpressionValues: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'express',
                'ws',
                'node:fs',
                'node:path',
                'node:http',
                'node:https',
                'node:child_process',
                'node:os',
                'node:net',
                '**/server/src/middleware/*',
                '**/server/src/routes/*',
                '**/server/src/app*',
                '**/server/src/services/auth/*',
                '**/server/src/services/workspace/*',
                '**/server/src/services/collaboration/hocuspocus-server*',
                '**/server/src/services/lean-tooling/lspec-ci-template-generator*',
                '**/server/src/services/lean-project-runner*',
                '**/server/src/services/session-manager*',
                '**/server/src/services/kimina-client-proxy*',
              ],
              message:
                'Client modules in src/ must never import Node-only server runtime modules, Express/fs APIs, or server routes.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['shared/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'express',
                'ws',
                'react',
                'react-dom',
                '@monaco-editor/react',
                '**/src/*',
                '**/server/*',
              ],
              message: 'Isomorphic shared/ modules must stay pure without src/, server/, Express, or UI dependencies.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['server.ts', 'server/**/*.{ts,tsx}', 'scripts/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'react',
                'react-dom',
                '@monaco-editor/react',
                '**/src/components/*',
                '**/src/hooks/*',
                '**/src/context/*',
              ],
              message: 'Backend server and script modules must never import React UI components, hooks, or contexts.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['tests/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
);
