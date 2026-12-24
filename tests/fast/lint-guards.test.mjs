import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { ESLint } from 'eslint'

await test('typed lint rejects direct output, unsafe callbacks, unhandled work and a missing state', async () => {
  const eslint = new ESLint()
  const snippets = [
    [`export function crowded(n:number){${'if (n) n--;'.repeat(40)}return n}`, 'complexity'],
    ["import {Pool} from 'pg'; export const pool=Pool", 'no-restricted-imports'],
    [
      "import type {Context} from 'hono'; export const leak=(c:Context)=>c.json({internalTrace:'secret'})",
      'no-restricted-syntax',
    ],
    ["export const reply=()=>new Response('private')", 'no-restricted-syntax'],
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
  // One line for each snippet, so the types load once and every line has only its own finding.
  const [result] = await eslint.lintText(snippets.map(([code]) => code).join('\n'), {
    filePath: resolve('apps/server/src/routes/audit.ts'),
  })
  assert.deepEqual(
    result.messages.map((m) => [m.line, m.ruleId]),
    snippets.map(([, rule], index) => [index + 1, rule]),
    JSON.stringify(result.messages),
  )
})
