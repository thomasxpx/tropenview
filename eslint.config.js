// ESLint for OpenView: `npm run lint`, part of the ship step (see the Ship loop of the openview-development skill).
//
// The linter is installed apart from the app, in tools/lint (`npm install --ignore-scripts --prefix tools/lint`):
// typescript-eslint parses with the classic TypeScript compiler (< 6.1), the app is compiled with TypeScript 7, and
// one node_modules cannot hold both under the name "typescript".
import { createRequire } from 'node:module';

const require = createRequire(new URL('./tools/lint/package.json', import.meta.url));
const tseslint = require('typescript-eslint');
const reactHooks = require('eslint-plugin-react-hooks');
const globals = require('globals');

/** A function with more branches than this is reported, as a warning: a hint where to split, never a reason to. */
const COMPLEXITY = ['warn', 20];
const UNUSED = ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }];

export default [
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'tools/lint/node_modules/**',
      'ref/**',
      // Generated tables (scripts/gen-*): regenerate, never edit.
      'src/tv/shortcutsDialog.ts',
      'src/tv/icons.ts',
      'src/tv/authIcons.ts',
      'src/tv/panelIcons.ts',
      'src/tv/seriesMenu.ts',
      // Out of scope for OpenView's chart work (AI Copilot, trading arena, Price Action Gym, Electron, Kronos).
      'src/components/AICopilotDrawer.tsx',
      'src/components/TradingArena.tsx',
      'src/services/aiTrader.ts',
      'src/services/aiSnapshots.ts',
      'src/services/scenarioGenerator.ts',
      'src/gym/**',
      'electron/**',
      'kronos-service/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}', 'server/**/*.ts', 'tests/**/*.ts', 'vite.config.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, 'react-hooks': reactHooks },
    rules: {
      '@typescript-eslint/no-unused-vars': UNUSED,
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
      'react-hooks/rules-of-hooks': 'error',
      // A warning: a dependency list that is changed changes when its effect runs, which is a change of behaviour
      // to be made with the feature it belongs to, not by the linter.
      'react-hooks/exhaustive-deps': 'warn',
      complexity: COMPLEXITY,
    },
  },
  {
    // The check scripts are plain JavaScript that nothing compiles: a name that is not defined shows here only.
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': UNUSED,
      'no-undef': 'error',
      'no-duplicate-imports': 'error',
      complexity: COMPLEXITY,
    },
  },
];
