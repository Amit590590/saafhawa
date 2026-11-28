'use strict';

const js = require('@eslint/js');
const globals = require('globals');

/** @type {import('eslint').Linter.Config[]} */
module.exports = [
  { ignores: ['node_modules/', 'coverage/', '.vercel/'] },
  js.configs.recommended,
  {
    // Shared rules for all first-party code.
    rules: {
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'always'],
      curly: ['error', 'multi-line'],
      'no-console': 'warn',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'object-shorthand': 'error',
      'prefer-template': 'error',
      // Maintainability budget: small, shallow, single-purpose functions.
      complexity: ['error', 10],
      'max-depth': ['error', 3],
      'max-params': ['error', 5],
      'max-nested-callbacks': ['error', 3],
      'max-lines-per-function': ['error', { max: 40, skipBlankLines: true, skipComments: true }],
      'no-else-return': 'error',
      'no-param-reassign': 'error',
      'no-shadow': 'error',
      'no-nested-ternary': 'error',
      'consistent-return': 'error',
      'default-param-last': 'error',
      'prefer-arrow-callback': 'error',
      'no-implicit-coercion': 'error',
      'no-useless-return': 'error',
      'no-return-await': 'off',
      'require-await': 'error',
      'no-throw-literal': 'error',
      'prefer-promise-reject-errors': 'error',
      'no-warning-comments': ['error', { terms: ['todo', 'fixme', 'xxx', 'hack'] }],
    },
  },
  {
    // Server, serverless entry, tests and tooling: CommonJS on Node.
    files: ['**/*.js'],
    ignores: ['public/**'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: { strict: ['error', 'global'] },
  },
  {
    // Tests: long table-driven test bodies and nested callbacks are expected.
    files: ['test/**/*.js'],
    rules: { 'max-lines-per-function': 'off', 'max-nested-callbacks': 'off', 'require-await': 'off' },
  },
  {
    // Deliberate operator log on startup.
    files: ['server.js'],
    rules: { 'no-console': 'off' },
  },
  {
    // Browser frontend: native ES modules.
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
  },
];
