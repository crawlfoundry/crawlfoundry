import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Detail, KeywordResults } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService, keywordResults } from '@crawlfoundry/core'
import { expectProblem } from '../client.ts'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'

await test('an older deep result stays readable at its exact quoted time after fresh tracking', async () => {
  await using t = await orderFixture()
  const term = await savedResults(t)
  const { offer, user, rates, site, db } = t
  const deep = await offer([term], { kind: 'serp', depth: 100 })
  const observedAt = deep.items[0]?.measuredAt
  assert.ok(observedAt)
  assert.equal(deep.maximumCents, 0)
  const detail = Detail.parse(await ok(await user.call('keywords/' + term.id)))
  const current = detail.results
  assert.ok(current && current.observedAt > observedAt)
  assert.equal(current.value.depth, 10)
  assert.equal(detail.history[1]?.observedAt, observedAt)
  assert.equal(
    (await offer([term], { kind: 'serp', depth: 10 })).items[0]?.measuredAt,
    current.observedAt,
  )
  assert.ok((await offer([term], { kind: 'tracking', depth: 100, fresh: true })).maximumCents > 0)
  const path = 'keywords/results'
  const query = { ...term, observedAt, source: 'provider' as const, minimumDepth: 100 }
  const before = await db.query('SELECT FROM billing.keyword_journal')
  const saved = KeywordResults.parse(await ok(await user.call(path, query)))
  assert.equal(saved.costCents, 0)
  assert.deepEqual(saved.position, detail.history[1])
  assert.equal(saved.results.value.results.length, 100)
  assert.equal(saved.results.value.results.at(-1)?.url, 'https://other.example/100')
  assert.deepEqual(await ok(await user.call(path, { ...query, minimumDepth: 10 })), saved)
  for (const patch of [
    { observedAt: observedAt + 1 },
    { observedAt: current.observedAt },
    { source: 'manual' },
    { version: 1 },
  ])
    await expectProblem(await user.call(path, { ...query, ...patch }), 404)
  await expectProblem(await user.call(path, { ...query, profile: 'other' }), 400)
  await expectProblem(await user.call(path, { ...query, minimumDepth: 0 }), 400)
  await expectProblem(await user.call(path, query, site.fixture.b), 404)
  const hidden = keywordOrderService(site.db, { ...rates, channel: 'connect' })
  await assert.rejects(keywordResults(hidden.db, site.fixture.owner, site.fixture.a, query), {
    code: 'not_found',
  })
  await ok(
    await user.call('keywords/readings', {
      id: term.id,
      reading: {
        kind: 'serp',
        observedAt,
        source: 'manual',
        costCents: 0,
        value: {
          depth: 1,
          results: [{ absolute: 1, organic: 1, url: 'https://manual.example/', title: null }],
        },
      },
    }),
  )
  await expectProblem(await user.call(path, query), 404)
  const updated = { ...query, version: 3, minimumDepth: 1 }
  const paid = KeywordResults.parse(await ok(await user.call(path, updated)))
  assert.deepEqual(paid.results, saved.results)
  const manual = KeywordResults.parse(await ok(await user.call(path, { ...updated, source: 'manual' })))
  assert.equal(manual.results.value.results[0]?.url, 'https://manual.example/')
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, before.rowCount)
})
