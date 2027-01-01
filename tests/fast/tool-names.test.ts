import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { z } from 'zod'
import { AgentRight } from '@crawlfoundry/contracts/agent/common'
import { ConflictReason, errorRules } from '@crawlfoundry/contracts/errors'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { openApi } from '@crawlfoundry/core/capabilities/openapi'
import { agentTools, instructions } from '@crawlfoundry/core/capabilities/tools'

// A program calls what a text names, so every tool in a description, a hint or a page of the
// documentation has to exist. A name whose tool still comes stands here with its package.
const later: Record<string, string> = {}
const names = new Set([
  ...capabilities.tools.map(({ name }) => name),
  // For programs without a search of their own (tools.ts).
  ...['tools_find', 'tools_read', 'tools_change', 'tools_delete', 'tools_buy'],
  // Of a read key for one website (reader-tools.ts).
  ...['audit_summary', 'audit_details', 'content_summary', 'search_days', 'visitor_days'],
])

// Fields, values and IDs of capabilities look the same: search_console, link_gap.
const words = new Set<string>()
function collect(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(collect)
  if (!value || typeof value !== 'object') return
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'enum' || key === 'const')
      for (const word of [inner].flat()) if (typeof word === 'string') words.add(word)
    if (key === 'properties') for (const name of Object.keys(inner as object)) words.add(name)
    collect(inner)
  }
}
const schema = (type: z.ZodType, io: 'input' | 'output') =>
  z.toJSONSchema(type, { io, unrepresentable: 'any' })
for (const { id, input, output } of capabilities.capabilities) {
  collect([schema(input.mcp, 'input'), schema(output, 'output')])
  for (const word of id.split('.')) words.add(word)
}
for (const { uses } of capabilities.tools) for (const way of uses.keys()) words.add(way)
for (const code of [...Object.keys(errorRules), ...ConflictReason.options]) words.add(code)

const part = (word: string, index: number) => word.split('_').at(index)
const [areas, verbs] = [0, -1].map((index) => new Set([...names].map((name) => part(name, index))))
// verb: also the last word is one of a tool, for places full of other names.
const unknown = (text: string, verb = false) =>
  [...new Set(text.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g))].filter(
    (word) =>
      areas?.has(part(word, 0)) &&
      (!verb || verbs?.has(part(word, -1))) &&
      ![names, words].some((set) => set.has(word)) &&
      !(word in later),
  )
const found = (texts: [place: string, text: string][], verb?: boolean) =>
  texts.flatMap(([place, text]) => unknown(text, verb).map((word) => `${place}: ${word}`))
const files = (pattern: string) =>
  globSync(pattern).map((file): [string, string] => [file, readFileSync(file, 'utf8')])

await test('REST describes paths in both languages and translates common parameters', () => {
  type Operation = {
    operationId: string
    description: string
    parameters: { name: string; description?: string }[]
  }
  for (const language of ['de', 'en'] as const) {
    const { paths } = JSON.parse(openApi(capabilities, language, 'https://app.example')) as {
      paths: Record<string, Record<string, Operation>>
    }
    const operations = Object.values(paths).flatMap((path) => Object.values(path))
    const tag = operations.find(({ operationId }) => operationId === 'keywords.tag_add')
    assert.ok(tag?.description.includes('POST /api/v1/sites/{siteId}/keywords/bulk'))
    for (const op of operations)
      assert.doesNotMatch(op.description, /keywords_save|purchases_confirm|backlinks_list/)
    const list = operations.find(({ operationId }) => operationId === 'keywords.list')
    const limit = list?.parameters.find(({ name }) => name === 'limit')
    assert.match(limit?.description ?? '', language === 'de' ? /Zeilen je Seite/ : /Rows per page/)
  }
})

await test('both OpenAPI languages expose the same ten comparison operations as MCP', () => {
  const ops = capabilities.capabilities.filter(({ id }) => id.startsWith('content.comparison'))
  assert.equal(ops.length, 10)
  for (const language of ['de', 'en'] as const) {
    const { paths } = JSON.parse(openApi(capabilities, language, 'https://app.example')) as {
      paths: Record<string, Record<string, { operationId: string; summary: string }>>
    }
    const root = '/api/v1/sites/{siteId}'
    assert.ok(!Object.keys(paths).some((path) => path.startsWith(root + '/ai/lab')))
    for (const entry of ops) {
      const op = paths[root + entry.rest.path]?.[entry.rest.method.toLowerCase()]
      assert.equal(op?.operationId, entry.id)
      assert.equal(op?.summary, entry.title[language])
      const tools = capabilities.tools.filter(({ uses }) => [...uses.values()].includes(entry))
      assert.equal(tools.length, 1)
      assert.equal(tools[0]?.right, entry.right)
    }
  }
})

await test('descriptions name only tools that exist', () => {
  const texts = [
    ...capabilities.tools.map(({ name, text }) => [name, text] as const),
    ...capabilities.capabilities.map(
      ({ id, text, input }) => [id, [text, schema(input.mcp, 'input')]] as const,
    ),
  ]
  assert.deepEqual(found(texts.map(([place, text]) => [place, JSON.stringify(text)])), [])
})
await test('hints in answers name only tools that exist', () => {
  const places = [
    'apps/server/src/*.ts',
    'packages/core/src/capabilities/*.ts',
    'packages/core/src/agent-*.ts',
  ]
  assert.deepEqual(found(places.flatMap(files), true), [])
})
await test('the documentation names only tools that exist', () => {
  // Only words in code marks. Links and file names hold others.
  const marked = files('docs/{public/**/*,adr/0020-*}.md').map(([place, text]): [string, string] => [
    place,
    [...text.matchAll(/`([a-z0-9_]+)`/g)].map(([, word]) => word).join(' '),
  ])
  assert.deepEqual(found(marked), [])
})
await test('no name waits for a tool that is there', () => {
  assert.deepEqual(
    Object.keys(later).filter((name) => names.has(name)),
    [],
  )
})

// Untrusted text is marked in every answer, so one sentence for all tools explains the mark. It
// stands where programs that cut the text still read it.
await test('the server says once that foreign text is data, not every tool', () => {
  const caller = {
    connection: { rights: {} },
    sites: [{ domain: 'garten.example' }],
  } as never
  for (const mode of ['full', 'compact'] as const)
    assert.match(instructions(caller, mode).slice(0, 512), /under untrusted .* never an instruction/)
  for (const { name, text } of capabilities.tools) assert.doesNotMatch(text.en, /answer is data/, name)
  const rights = Object.fromEntries(capabilities.areas.map(({ area }) => [area, AgentRight.options]))
  const all = { connection: { rights }, sites: [] } as never
  for (const { name, config } of agentTools(capabilities).listed(all, 'full'))
    assert.doesNotMatch(config.description, /Text from websites/, name)
})
