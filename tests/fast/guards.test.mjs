import assert from 'node:assert/strict'
import { test } from 'node:test'
import { globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { ESLint } from 'eslint'
import { browserBoundary } from '../../tools/boundary.mjs'
import { inspectFile, verifyImports } from '../../tools/imports.mjs'

await test('source files stay within 1,000 nonblank lines', () => {
  // Existing installations verify the checksums of these two migrations.
  const immutable = ['action_agents.sql', 'automation.sql'].map((name) =>
    join('packages/database/migrations', name),
  )
  const files = globSync([
    '{apps,packages}/*/src/**/*.{ts,tsx,mts,css}',
    '{tests,tools,deploy,packages/knowledge/test}/**/*.{ts,tsx,mjs}',
    'packages/database/migrations/*.sql',
  ])
  const oversized = files.filter(
    (file) =>
      !immutable.includes(file) &&
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim()).length > 1000,
  )
  assert.deepEqual(oversized, [], 'Split by responsibility or document a justified exception')
})

await test('type queries and import aliases respect ownership and static initialization', () => {
  const inspect = (code) => inspectFile(resolve('apps/web/src/probe.ts'), code)
  for (const code of [
    "type Secret = import('node:fs').Stats",
    "import fs = require('node:fs')",
    "import type fs = require('node:fs')",
    "void import('node:fs')",
  ])
    assert.throws(() => inspect(code), /Forbidden browser import: node:fs/)
  assert.deepEqual(
    inspect(`
    import paths = require('./paths.ts')
    type Paths = typeof import('./paths.ts')
    import type More = require('./paths.ts')
    void import('./paths.ts')
  `),
    ['apps/web/src/paths.ts'],
  )
})

await test('web stylesheets must exist inside the web source tree', () => {
  const file = resolve('apps/web/src/probe.ts')
  for (const path of ['./missing.css', '../../../packages/ui/src/theme.css'])
    assert.throws(() => inspectFile(file, `import '${path}'`), /Invalid stylesheet/)
})

await test('runtime packages use their public owners', () => {
  verifyImports()
})
await test('a dynamic import via a re-export cannot smuggle a database driver into a web chunk', async () => {
  const load = createRequire(resolve('apps/web/package.json'))
  const { build } = await import('node:url').then(
    ({ pathToFileURL }) => import(pathToFileURL(load.resolve('vite')).href),
  )
  const driver = resolve('node_modules/pg/lib/index.js')
  await assert.rejects(
    build({
      configFile: false,
      logLevel: 'silent',
      build: { write: false, rolldownOptions: { input: 'virtual:probe' } },
      plugins: [
        browserBoundary(),
        {
          name: 'leaking-helper',
          resolveId(id) {
            if (id === 'pg') return driver
            if (id.startsWith('virtual:')) return id
          },
          load(id) {
            if (id === 'virtual:probe') return "import('virtual:helper').then(m=>m.read())"
            if (id === 'virtual:helper') return "export { read } from 'pg'"
            if (id.replaceAll('\\', '/') === driver.replaceAll('\\', '/'))
              return 'export function read() {}'
          },
        },
      ],
    }),
    /Forbidden browser import.*pg/,
  )
})
await test('typed lint rejects direct output, unsafe callbacks, unhandled work and a missing state', async () => {
  const eslint = new ESLint()
  const snippets = [
    [`export function crowded(n:number){${'if (n) n--;'.repeat(40)}return n}`, 'complexity'],
    ["import {Pool} from 'pg'; export const pool=Pool", 'no-restricted-imports'],
    [
      "import type {Context} from 'hono'; export const leak=(c:Context)=>c.json({internalTrace:'secret'})",
      'no-restricted-syntax',
    ],
    ["export const leak=()=>new Response('private')", 'no-restricted-syntax'],
    ["export function send(){ Promise.resolve('lost') }", '@typescript-eslint/no-floating-promises'],
    [
      'export function submit(){ [1].forEach(async()=>{ await Promise.resolve() }) }',
      '@typescript-eslint/no-misused-promises',
    ],
    [
      "export function state(s:'blocked'|'done'){switch(s){case 'done':return true}}",
      '@typescript-eslint/switch-exhaustiveness-check',
    ],
  ]
  for (const [code, rule] of snippets) {
    const [result] = await eslint.lintText(code, {
      filePath: resolve('apps/server/src/routes/audit.ts'),
    })
    assert.deepEqual(
      result.messages.map((m) => m.ruleId),
      [rule],
      JSON.stringify(result.messages),
    )
  }
})
await test('the actual compiler rejects interchanged IDs, unapproved fields, unsafe indexing, undefined and wrong column types', () => {
  const path = resolve('tests/invalid.ts')
  const source = [
    "import type { WorkspaceId,AuditId } from '@crawlfoundry/contracts/access'",
    "import type { AuditSummary } from '@crawlfoundry/contracts/audit'",
    "import type { results } from '../packages/database/src/schema.ts'",
    'declare const audit:AuditId, summary:AuditSummary, array:AuditSummary[]',
    'export const wrong:WorkspaceId=audit',
    'summary.internalTrace',
    'array[0].warningCount',
    'export const option:{requested?:boolean}={requested:undefined}',
    "export const count:typeof results.$inferSelect.warningCount='1'",
  ].join('\n')
  const config = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile)
  const options = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, process.cwd()).options
  const host = ts.createCompilerHost(options)
  const actual = host.readFile
  host.readFile = (file) => (resolve(file) === path ? source : actual(file))
  const program = ts.createProgram([path, resolve('packages/database/src/schema.ts')], options, host)
  const file = program.getSourceFile(path)
  assert.ok(file)
  const diagnostics = program
    .getSemanticDiagnostics(file)
    .map((d) => [file.getLineAndCharacterOfPosition(d.start).line + 1, d.code])
  assert.deepEqual(diagnostics, [
    [5, 2322],
    [6, 2339],
    [7, 2532],
    [8, 2375],
    [9, 2322],
  ])
})
