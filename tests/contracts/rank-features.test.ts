import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Detail, KeywordResults, Library } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService, keywordResults } from '@crawlfoundry/core'
import { expectProblem } from '../client.ts'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'
import { featureResults } from '../rank-features-supplier.ts'

await test('keyword evidence, position history and daily projections preserve each authorized SERP feature set', async () => {
  await using t = await orderFixture()
  const term = await savedResults(t, featureResults)
  const { user, site, db } = t
  const detail = Detail.parse(await ok(await user.call('keywords/' + term.id)))
  const [latest, prior] = detail.history
  assert.ok(latest && prior)
  assert.deepEqual(latest.features, { snippet: 'own', local: 'absent' })
  assert.deepEqual(prior.features, { ai: 'own', snippet: 'other', local: 'present' })
  assert.deepEqual(detail.results?.value.features, latest.features)
  const before = await db.query('SELECT FROM billing.keyword_journal')
  const rows = async (rankDepth?: number) =>
    Library.parse(
      await ok(
        await user.call('keywords/search', {
          page: 1,
          order: 'phrase',
          desc: false,
          tracked: true,
          ...(rankDepth && { daily: true }),
          since: prior.observedAt,
          rankDepth,
        }),
      ),
    ).items[0]
  const row = await rows()
  assert.deepEqual(row?.position, latest)
  assert.deepEqual(row?.previous, prior)
  assert.deepEqual(row?.history, detail.history)
  assert.deepEqual(row?.dailyHistory?.[0], latest)
  assert.deepEqual((await rows(100))?.dailyHistory, [prior])
  const query = { ...term, observedAt: prior.observedAt, source: 'provider' as const, minimumDepth: 100 }
  const saved = KeywordResults.parse(await ok(await user.call('keywords/results', query)))
  assert.deepEqual(saved.position, prior)
  assert.deepEqual(saved.results.value.features, prior.features)
  assert.doesNotMatch(
    JSON.stringify({ detail, row, saved }),
    /secret|private|references|html|item_types/,
  )
  assert.equal(
    KeywordResults.safeParse({ ...saved, position: { ...prior, features: latest.features } }).success,
    false,
  )
  const hidden = keywordOrderService(site.db, { ...t.rates, channel: 'connect' })
  await assert.rejects(keywordResults(hidden.db, site.fixture.owner, site.fixture.a, query), {
    code: 'not_found',
  })
  await expectProblem(await user.call('keywords/results', query, site.fixture.b), 404)
  const manual = {
    kind: 'serp',
    observedAt: prior.observedAt,
    source: 'manual',
    costCents: 0,
    value: {
      depth: 1,
      results: [{ absolute: 1, organic: 1, url: 'https://manual.example/', title: null }],
      features: { ai: 'absent' },
    },
  }
  await expectProblem(
    await user.call('keywords/readings', {
      id: term.id,
      reading: { ...manual, value: { ...manual.value, features: { raw: 'private' } } },
    }),
    400,
  )
  await ok(await user.call('keywords/readings', { id: term.id, reading: manual }))
  const read = KeywordResults.parse(
    await ok(
      await user.call('keywords/results', { ...query, version: 3, source: 'manual', minimumDepth: 1 }),
    ),
  )
  assert.deepEqual(read.position.features, { ai: 'absent' })
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, before.rowCount)
})
