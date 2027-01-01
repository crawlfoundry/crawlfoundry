import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import { builtinRules } from 'eslint/use-at-your-own-risk'
import ts from 'typescript-eslint'
import { translationRule } from './tools/translation-rule.mjs'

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
// Error rules of docs/adr/0013-errors.md under their own names. Files that
// predate a rule are listed below and may only leave the list.
const restrict = builtinRules.get('no-restricted-syntax')
const errorRules = { plugins: { errors: { rules: { messages: restrict, boundary: restrict } } } }
const source = ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}']
const constantMessage = {
  selector: "NewExpression[callee.name=/^(Error|TypeError|RangeError)$/][arguments.0.type!='Literal']",
  message: 'Use a constant error message. Put data into a Fault field or a log field.',
}
const faultAtBoundary = {
  selector: "ThrowStatement > NewExpression[callee.name='Error']",
  message: 'Refuse with Fault(code) at the boundary. See docs/adr/0013-errors.md.',
}
const toolResult = {
  selector: "Property[key.name='isError']",
  message: 'Answer MCP failures with toolFailure.',
}
// The server refuses a POST that does not say it is JSON, also one without a body.
const plainPost = {
  selector:
    "CallExpression[callee.property.name='$post']:not(:has(Property[key.name='json'])):not(:has(Identifier[name=/^(bare|action)$/]))",
  message: 'Send a command without a body with bare from api-response.ts.',
}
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
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': 'error',
      'no-restricted-syntax': ['error', ...syntax],
    },
  },
  {
    files: source,
    ...errorRules,
    rules: { 'errors/messages': ['error', constantMessage], complexity: ['error', 40] },
  },
  {
    files: source,
    ignores: ['packages/core/src/log.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['apps/server/src/**/*.ts', 'packages/core/src/capabilities/**/*.ts'],
    ignores: ['apps/server/src/mcp-errors.ts'],
    ...errorRules,
    rules: { 'errors/boundary': ['error', toolResult] },
  },
  {
    files: ['apps/server/src/routes/**/*.ts'],
    ...errorRules,
    rules: { 'errors/boundary': ['error', faultAtBoundary, toolResult] },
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
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ...errorRules,
    rules: { 'errors/boundary': ['error', plainPost] },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { texts: { rules: { values: translationRule } } },
    rules: { 'texts/values': 'error' },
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
