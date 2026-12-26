import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { AgentArea, AgentRight, describedBy } from '@crawlfoundry/contracts/agent/common'
import { KeywordFilter } from '@crawlfoundry/contracts/agent/keywords'
import { Problem } from '@crawlfoundry/contracts/errors'
import { Fault } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/server/capabilities'
import {
  once,
  pointed,
  terse,
  toolSchema,
  type JsonSchema,
} from '../../apps/server/src/capabilities/schemas.ts'
import { agentTools } from '../../apps/server/src/capabilities/tools.ts'
import { toolFailure } from '../../apps/server/src/mcp-errors.ts'
import { input, programInput } from '../../apps/server/src/transport.ts'

const Shape = z.strictObject({
  view: z.enum(['list', 'one']).optional(),
  sort: z.enum(['volume', '-volume', 'position']).optional(),
  filter: z.strictObject({ search: z.string().optional(), market: z.string().optional() }).optional(),
  rows: z.array(z.strictObject({ phrase: z.string() })).optional(),
})
const refusal = (read: typeof programInput, raw: unknown, schema: z.ZodType = Shape) => {
  try {
    read(schema, raw)
  } catch (error) {
    assert.ok(error instanceof Fault)
    return error.details.fields
  }
  return assert.fail('accepted')
}

await test('a refusal names what a field takes and never what it held', () => {
  const secret = 'canary'
  const cases: [raw: object, path: string, issue: string, allowed?: string[]][] = [
    [{ view: secret }, 'view', 'invalid_value', ['list', 'one']],
    // A sort order and its reverse are one name.
    [{ sort: secret }, 'sort', 'invalid_value', ['volume', 'position']],
    [{ text: secret }, 'text', 'unrecognized_keys', ['view', 'sort', 'filter', 'rows']],
    [{ filter: { q: secret } }, 'filter.q', 'unrecognized_keys', ['search', 'market']],
    [{ rows: [{ phrase: 'a', q: secret }] }, 'rows.0.q', 'unrecognized_keys', ['phrase']],
    // Not a name anybody would give a field, so only its place is told.
    [{ filter: { [secret + ' ' + secret]: 1 } }, 'filter', 'unrecognized_keys', ['search', 'market']],
    [{ rows: secret }, 'rows', 'invalid_type'],
  ]
  for (const [raw, path, issue, allowed] of cases) {
    const fields = refusal(programInput, raw)
    assert.deepEqual(fields, [{ path, issue, ...(allowed && { allowed }) }])
    const said = toolFailure(new Fault('invalid_request', { fields: fields ?? [] }), 'keywords_list')
    assert.ok(!JSON.stringify(said).includes(secret))
    if (allowed) assert.ok(JSON.stringify(said.content).includes(allowed.join(', ')))
    Problem.parse(said.structuredContent)
    // The app gets what it always got.
    for (const field of refusal(input, raw) ?? []) assert.ok(!('allowed' in field))
  }
})
await test('a missing field is called required, whatever it takes', () => {
  const Wanted = z.strictObject({
    view: z.enum(['list', 'one']),
    phrases: z.array(z.string()),
    filter: z.strictObject({ market: z.string() }).optional(),
    rows: z.array(z.strictObject({ phrase: z.string() })).optional(),
  })
  const raw = { filter: {}, rows: [{}, { phrase: 7 }] }
  assert.deepEqual(refusal(programInput, raw, Wanted), [
    { path: 'view', issue: 'required', allowed: ['list', 'one'] },
    { path: 'phrases', issue: 'required' },
    { path: 'filter.market', issue: 'required' },
    { path: 'rows.0.phrase', issue: 'required' },
    { path: 'rows.1.phrase', issue: 'invalid_type' },
  ])
  // null is a value somebody sent.
  assert.equal(refusal(programInput, { view: null, phrases: [] }, Wanted)?.[0]?.issue, 'invalid_value')
})
await test('of many names the twenty most alike are told', () => {
  const names = Array.from({ length: 60 }, (_, i) => `column${String(i)}`)
  const Wide = z.strictObject(Object.fromEntries([...names, 'volume'].map((name) => [name, z.string()])))
  const [field] = refusal(programInput, { volumes: '1' }, Wide.partial()) ?? []
  assert.equal(field?.allowed?.length, 20)
  assert.equal(field.allowed[0], 'volume')
  // The search field has one name everywhere, so a wrong one always learns it.
  for (const name of ['text', 'q', 'phrase'])
    assert.ok(refusal(programInput, { [name]: 'a' }, KeywordFilter)?.[0]?.allowed?.includes('search'))
})

await test('a filter is described once and named elsewhere', () => {
  const Filter = describedBy(z.strictObject({ search: z.string() }), 'things_list', 'filter')
  const schema = toolSchema(z.strictObject({ filter: Filter.optional(), rows: z.array(Filter) }))
  const parts = (found: JsonSchema) => found.properties ?? {}
  const near = parts(pointed(schema, 'things_save', new Set(['things_list', 'things_save'])))
  assert.deepEqual(near.filter, { type: 'object', description: 'As in filter of things_list.' })
  assert.equal(near.rows?.items && near.rows.items.description, 'As in filter of things_list.')
  // Where that tool is not listed or is this one, the filter stands in full.
  for (const [own, seen] of [
    ['things_save', ['things_save']],
    ['things_list', ['things_list']],
  ] as const) {
    const full = pointed(schema, own, new Set(seen))
    assert.ok(parts(parts(full).filter ?? {}).search)
    assert.ok(!JSON.stringify(full).includes('describedBy'))
  }
  // A long part that stands twice in one tool.
  const long = { type: 'object', properties: { a: { type: 'string', enum: ['x'.repeat(300)] } } }
  const twice = once({ type: 'object', properties: { one: long, two: long } })
  assert.deepEqual(twice.properties, { one: long, two: { type: 'object', description: 'As in one.' } })
})

await test('many forms of one object are told as one', () => {
  const Change = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('add'), list: z.string().max(80) }),
    z.strictObject({ type: z.literal('remove'), list: z.string().max(80) }),
    z.strictObject({ type: z.literal('rank'), value: z.enum(['high', 'low']) }),
    z.strictObject({ type: z.literal('count'), value: z.int().optional() }),
  ])
  const told = (schema: z.ZodType) =>
    terse(toolSchema(z.strictObject({ change: schema })), false).properties
  const { change } = told(Change.describe('One step.')) ?? {}
  assert.deepEqual(change, {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['add', 'remove', 'rank', 'count'] },
      list: { type: 'string', maxLength: 80 },
      value: { type: ['string', 'integer'] },
    },
    required: ['type'],
    description: 'One step. add, remove: list. rank: value high|low. count: optional value.',
  })
  // Two or three forms stay what they are.
  const Two = z.discriminatedUnion('type', [Change.options[0], Change.options[2]])
  const few = told(Two)?.change
  assert.equal((few?.anyOf ?? few?.oneOf)?.length, 2)
})

type Caller = Parameters<ReturnType<typeof agentTools>['listed']>[0]
const caller = (areas: readonly AgentArea[], rights: AgentRight[]) =>
  ({ connection: { rights: Object.fromEntries(areas.map((area) => [area, rights])) } }) as Caller
await test('no tool points to one the connection does not have', () => {
  const tools = agentTools(capabilities)
  const every = AgentArea.options
  const callers = [
    caller(every, AgentRight.options),
    caller(every, ['read']),
    caller(every, ['write', 'buy']),
    ...every.map((area) => caller([area], AgentRight.options)),
    ...every.map((area) => caller([area], ['write'])),
  ]
  let pointing = 0
  for (const mode of ['full', 'compact'] as const)
    for (const [index, one] of callers.entries()) {
      const offers = tools.listed(one, mode)
      const present = new Set(offers.map(({ name }) => name))
      for (const { name, schema } of offers) {
        const text = JSON.stringify(schema)
        assert.ok(!text.includes('describedBy'), name)
        for (const [, tool = ''] of text.matchAll(/As in [\w.]+ of (\w+)\./g)) {
          assert.ok(present.has(tool), `${name} of caller ${String(index)} names ${tool}`)
          pointing++
        }
      }
    }
  assert.ok(pointing > 10)
})

await test('a bundled task is found by its own title', async () => {
  const all = caller(AgentArea.options, AgentRight.options)
  const find = agentTools(capabilities).named(all, 'compact', 'tools_find')
  const Found = z.object({
    tools: z.array(z.object({ name: z.string(), input: z.unknown().optional() })),
  })
  // The core tools are listed anyway, so the search leaves them out.
  for (const { name, core, uses } of capabilities.tools)
    for (const { title } of core ? [] : uses.values()) {
      const { tools } = Found.parse(await find?.run(all, { search: title.en }))
      const whole = tools.filter(({ input }) => input).map((tool) => tool.name)
      assert.ok(whole.includes(name), `${title.en}: ${name}`)
    }
})
