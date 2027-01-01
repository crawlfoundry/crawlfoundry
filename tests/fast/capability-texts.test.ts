import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import { z } from 'zod'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { auditDownload, exceptions, inventory } from './program-calls.ts'
import '../capabilities/untrusted.test.ts'

await test('each web call has a registered capability or a reason to keep it personal', () => {
  const ids = new Set<string>(capabilities.capabilities.map((use) => use.id))
  const remaining = new Set(Object.keys(inventory))
  const problems: string[] = []
  const root = new URL('../../apps/web/src/', import.meta.url)
  for (const path of globSync('**/*.{ts,tsx}', { cwd: root })) {
    const file = path.replaceAll('\\', '/')
    const text = readFileSync(new URL(file, root), 'utf8')
    const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const counts = new Map<string, number>()
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const method = node.expression.getText(src)
        if (/(?:^|\.)(?:\$\w+|send|fetch)$/.test(method)) {
          const arg = method.includes('$')
            ? ''
            : ':' + (node.arguments[0]?.getText(src) ?? '').replace(/\s+/g, ' ').slice(0, 100)
          const name = file.replace(/\.tsx?$/, '') + ' ' + method + arg
          const n = (counts.get(name) ?? 0) + 1
          counts.set(name, n)
          const key = n === 1 ? name : name + ' #' + n
          const target = inventory[key]
          const ok = target?.startsWith('@')
            ? Object.hasOwn(exceptions, target.slice(1))
            : target && ids.has(target)
          if (!ok || !remaining.delete(key)) {
            const { line } = src.getLineAndCharacterOfPosition(node.getStart(src))
            problems.push(file + ':' + (line + 1) + ' ' + key + ' -> ' + (target ?? 'missing'))
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(src)
  }
  assert.deepEqual(problems, [])
  assert.deepEqual([...remaining], [])
})

await test('ranking actions point to the matching REST operation and an MCP tool', () => {
  for (const [call, path] of [
    ["api businesses.runs[':schedule'].$get", '/local/grids/{gridId}/runs'],
    ["area-client records['area-now'].$post", '/local/grids/{gridId}/progress'],
    ["area-client records['preview-area-now'].$post", '/local/measurements/preview'],
    ["area-client records['preview-area-schedule'].$post", '/local/grids/{gridId}/preview'],
    ["rankings-api route.keywords[':keywordId'].ahead.$post", '/serp-benchmarks'],
  ] as const) {
    const use = capabilities.capabilities.find(({ id }) => id === inventory[call])
    assert.ok(use, call)
    assert.equal(use.rest.path, path)
    assert.ok(
      capabilities.tools.some((tool) => [...tool.uses.values()].includes(use)),
      call,
    )
  }
})

await test('backlink file instructions refer to the second source without naming a supplier', () => {
  for (const language of ['', 'de/']) {
    const url = new URL('../../docs/public/' + language + 'mcp-backlinks.md', import.meta.url)
    const instructions = readFileSync(url, 'utf8')
      .split(/^## /m)
      .find((part) => part.includes('`listId`'))
    assert.ok(instructions && instructions.includes('`second_source`'))
    assert.doesNotMatch(instructions, /SE Ranking|DataForSEO/i)
  }
})

await test('the web audit report has a REST download and an MCP file with read access', () => {
  const rest = capabilities.capabilities.find(({ id }) => id === inventory[auditDownload])
  const tool = capabilities.tools.find(({ name }) => name === 'exports_create')
  const file = [...(tool?.uses.values() ?? [])].find(({ id }) => id === 'exports.create')
  assert.ok(rest && file)
  assert.equal(rest.rest.path, '/audits/{auditId}/export')
  assert.equal(rest.right, 'read')
  assert.ok(
    capabilities.tools.some(
      (entry) => entry.name === 'audit_site_read' && [...entry.uses.values()].includes(rest),
    ),
  )
  assert.equal(file.right, 'read')
  const format = 'markdown'
  assert.ok(rest.input.api.safeParse({ auditId: 'latest', format }).success)
  assert.ok(file.input.mcp.safeParse({ kind: 'audit.findings', format }).success)
  assert.ok(!file.input.mcp.safeParse({ kind: 'audit.findings', format: 'text' }).success)
})

// The server describes every capability when it starts. One that has no JSON Schema stops it.
await test('every capability can be described for programs', () => {
  const problems = capabilities.capabilities.flatMap(({ id, input, output }) =>
    [[input.mcp, 'input'] as const, [input.api, 'input'] as const, [output, 'output'] as const].flatMap(
      ([schema, io]) => {
        try {
          z.toJSONSchema(schema, { io })
          return []
        } catch {
          return [id + ' ' + io]
        }
      },
    ),
  )
  assert.deepEqual(problems, [])
})
