import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Keyword, Results, sameFeatures } from '@crawlfoundry/contracts/keywords'
import { prepareKeywordData } from '@crawlfoundry/core/providers'
import { rankings } from '../keyword-supplier.ts'
import { featureResults } from '../rank-features-supplier.ts'

const keyword = Keyword.parse({
  id: randomUUID(),
  phrase: 'Rosen',
  topic: null,
  lists: [],
  market: 'DE',
  language: 'de',
  device: 'mobile',
  engine: 'google',
  location: null,
  tracked: true,
  version: 0,
  source: 'manual',
  createdAt: Date.now(),
  updatedAt: Date.now(),
})

async function observe(mock: ReturnType<typeof rankings>, domain: string | null = 'garten.example') {
  const plan = prepareKeywordData({ kind: 'serp', depth: 10, keywords: [keyword], tag: randomUUID() })
  const submitted = await plan.submit((request) => {
    assert.doesNotMatch(JSON.stringify(request), /garten\.example/)
    return mock.simulate(request)
  })
  const ticket = submitted.items[0]?.ticket
  assert.ok(ticket)
  const reply = await plan.poll(
    (request) => {
      assert.doesNotMatch(JSON.stringify(request), /garten\.example/)
      return mock.simulate(request)
    },
    ticket,
    domain,
  )
  assert.deepEqual(mock.calls, ['POST', 'GET'])
  // Page 1 keeps provider titles, snippets and public URLs as plain text.
  // Everything else never forwards raw provider data.
  const pages = reply.items.map((item) => item.serp?.page ?? [])
  const rest = reply.items.map((item) => ({
    ...item,
    serp: item.serp && { ...item.serp, page: undefined },
  }))
  assert.doesNotMatch(JSON.stringify(rest), /secret|private|references|html|item_types/)
  assert.doesNotMatch(JSON.stringify(pages), /references|html|item_types|\?key/)
  const value = Results.parse(reply.items[0]?.serp)
  assert.equal(value.results[2]?.organic, 3)
  return value
}

await test('features use verified references independently of organic ownership and never forward raw data', async () => {
  const full = await observe(featureResults(-60000))
  assert.deepEqual(full.features, { ai: 'own', snippet: 'other', local: 'present' })
  assert.equal(full.results[0]?.absolute, 4)
  const latest = await observe(featureResults())
  assert.deepEqual(latest.features, { snippet: 'own', local: 'absent' })
  assert.ok(!sameFeatures(latest.features, full.features))
  assert.deepEqual((await observe(featureResults(-60000), null)).features, {
    ai: 'present',
    snippet: 'present',
    local: 'present',
  })
})

await test('absence requires a consistent type list and asynchronous AI stays unknown', async () => {
  const old = await observe(rankings())
  assert.equal(old.features, undefined)
  assert.ok(sameFeatures(old.features, { ai: 'unknown', local: 'unknown' }))
  const values = await observe(rankings(0, { types: ['organic', 'local_pack'] }))
  assert.deepEqual(values.features, { snippet: 'absent', local: 'present' })
  const invalid = await observe(rankings(0, { types: ['local_pack'] }))
  assert.equal(invalid.features, undefined)
  for (const features of [{ snippet: true }, { ai: 'own', raw: 'private' }, { local: 'other.example' }])
    assert.ok(!Results.safeParse({ ...old, features }).success)
})

await test('unknown and conflicting sources cannot establish exclusive attribution', async () => {
  const mixed = await observe(
    rankings(0, {
      extra: [
        { type: 'featured_snippet', domain: 'garten.example', url: 'https://other.example/secret' },
        {
          type: 'ai_overview',
          references: [{ domain: 'other.example' }, { url: 'https://private@garten.example/' }],
        },
        { type: 'local_pack', domain: 'other.example' },
        { type: 'local_pack' },
      ],
    }),
  )
  assert.deepEqual(mixed.features, { ai: 'present', snippet: 'present', local: 'present' })
  const resolved = await observe(
    rankings(0, {
      extra: [
        {
          type: 'ai_overview',
          references: [{ domain: 'notgarten.example' }, { url: 'https://garten.example.org/?private' }],
        },
        { type: 'local_pack', domain: 'other.example' },
        { type: 'local_pack', domain: 'Shop.Garten.Example' },
      ],
    }),
  )
  assert.deepEqual(resolved.features, { ai: 'other', local: 'own' })
})
