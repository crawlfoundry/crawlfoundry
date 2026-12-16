import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import ts from 'typescript-eslint'

const boundaries = (patterns) => [
  'error',
  {
    patterns: patterns.map((group) => ({
      group,
      message: 'Use the owning package and public exports.',
    })),
  },
]
const noResponses = [
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(json|jsonT|text|body|html|newResponse|redirect)$/]",
    message: 'Use the checked response adapter.',
  },
  { selector: "NewExpression[callee.name='Response']", message: 'Use the checked response adapter.' },
]
const noRawDatabase = [
  'pg',
  'pg-boss',
  'drizzle-orm',
  'drizzle-orm/*',
  '@crawlfoundry/database',
  '@crawlfoundry/database/*',
]
const syntax = [{ selector: 'TSAsExpression > TSAsExpression', message: 'Avoid double assertions.' }]
export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/dist/**',
    '**/.build/**',
    '.agent-work/**',
    '.local/**',
    '**/coverage/**',
  ]),
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [js.configs.recommended, ...ts.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-restricted-syntax': ['error', ...syntax],
    },
  },
  {
    files: [
      'apps/web/src/**/*.{ts,tsx}',
      'packages/ui/src/**/*.{ts,tsx}',
      'packages/contracts/src/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...noRawDatabase,
                '@crawlfoundry/core',
                '@crawlfoundry/core/*',
                'node:*',
                'better-auth',
                'better-auth/*',
                '@crawlfoundry/worker/*',
              ],
            },
            { group: ['@crawlfoundry/server/*'], allowTypeImports: true },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...syntax,
        {
          selector: 'JSXOpeningElement[name.name=/^(button|input|table|select|textarea|dialog)$/]',
          message: 'Use the UI component layer.',
        },
        { selector: "JSXAttribute[name.name='style']", message: 'Use theme tokens in the UI library.' },
      ],
    },
  },
  {
    files: ['apps/server/src/routes/**/*.ts', 'apps/worker/src/**/*.ts', 'packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...syntax, ...noResponses],
    },
  },
  {
    files: ['apps/server/src/routes/**/*.ts'],
    rules: { 'no-restricted-imports': boundaries([noRawDatabase]) },
  },
  {
    files: ['packages/database/src/**/*.ts'],
    rules: {
      'no-restricted-imports': boundaries([
        [
          '@crawlfoundry/core',
          '@crawlfoundry/core/*',
          '@crawlfoundry/server/*',
          '@crawlfoundry/worker/*',
        ],
      ]),
    },
  },
])
