// Rankings a paid order did not deliver, over the HTTP route of the order list.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrderAttention } from '@crawlfoundry/contracts/order-attention'
import { expectProblem, login, readHeaders } from '../client.ts'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { deliver, refusing } from '../ranking-gap.ts'

await test('a keyword without a ranking is offered again until a result arrives', async () => {
  const rates = exampleRates()
  await using t = await orderFixture(rates)
  const { site } = t
  const { c, apiKey } = site.fixture
  const feed = async (person: string) => {
    const cookie = await login(site, person)
    const root = site.origin + '/api/v1/dashboard'
    const data = Dashboard.parse(await ok(await fetch(root, { headers: { cookie } })))
    const post = (filter: object = {}, patch: Record<string, string> = {}) =>
      fetch(root + '/orders/attention', {
        method: 'POST',
        headers: {
          cookie,
          origin: site.origin,
          'Content-Type': 'application/json',
          'X-Crawl-Session': data.identity.session,
          ...patch,
        },
        body: JSON.stringify({ view: data.view, ...filter }),
      })
    const read = async () => OrderAttention.parse(await ok(await post())).groups
    return { post, read }
  }
  assert.deepEqual(await (await feed('owner')).read(), [])

  const worker = await t.worker()
  const targets = await t.add(['beete pflegen', 'hecke schneiden'])
  const measure = { kind: 'tracking', depth: 10, fresh: true } as const
  const first = await t.offer(targets, measure)
  assert.equal((await t.order(first)).status, 202)
  assert.deepEqual(await (await feed('owner')).read(), [])

  // The supplier accepts both keywords and refuses the second one.
  await deliver(t, worker, first.id, refusing('hecke'))
  const state = await t.db.query('SELECT state FROM jobs.keyword_order WHERE id=$1', [first.id])
  assert.deepEqual(state.rows, [{ state: 'partial' }])

  const owner = await feed('owner')
  const [group, ...others] = await owner.read()
  assert.deepEqual(others, [])
  assert.partialDeepStrictEqual(group, { cause: 'rankings', open: 1, running: 0, reports: [] })
  const missing = group?.rankings[0]
  assert.deepEqual(missing?.phrases, ['hecke schneiden'])
  assert.equal(missing.ordered, 2)
  assert.partialDeepStrictEqual(missing.request, { ...measure, targets: [{ id: targets[1]?.id }] })

  // Readers and strangers learn nothing, other sites and callers are refused.
  assert.deepEqual(await (await feed('reader')).read(), [])
  assert.deepEqual(await (await feed('other')).read(), [])
  await expectProblem(await owner.post({ workspaceId: c }), 404)
  await expectProblem(await owner.post({}, readHeaders(apiKey)), 403)
  await expectProblem(await owner.post({}, { 'X-Crawl-Session': 'missing' }), 403)
  await expectProblem(await owner.post({ cause: 'crawl' }), 400)

  const again = await t.offer(missing.request.targets, measure)
  assert.equal(again.items.length, 1)
  assert.equal((await t.order(again)).status, 202)
  assert.partialDeepStrictEqual((await (await feed('owner')).read())[0], { open: 0, running: 1 })
  await deliver(t, worker, again.id)
  assert.deepEqual(await (await feed('owner')).read(), [])
})
