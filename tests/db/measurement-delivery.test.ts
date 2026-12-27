import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordDelivery, KeywordOrders } from '@crawlfoundry/contracts/keyword-orders'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'

await test('sent rankings survive module changes, pending purchases still need approval', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { org, a } = t.site.fixture
  const worker = await t.worker()
  const source = { rates: t.rates, ...rankings() }
  const modules = (disabled: string[]) =>
    t.db.query(
      'UPDATE app.organization SET disabled_modules=$2,modules_version=modules_version+1 WHERE id=$1',
      [org, disabled],
    )
  const buy = async (term: string) => {
    const quote = await t.offer(await t.add([term]), { kind: 'tracking', depth: 10, fresh: true })
    assert.equal((await t.order(quote)).status, 202)
    return KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
  }
  const first = await buy('Rose')
  assert.equal(await processKeywordOrder(worker, first, source), 'waiting')
  const second = await buy('Tulpe')
  assert.equal(await processKeywordOrder(worker, second, source), 'waiting')
  const queued = await buy('Lilie')
  await t.db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE sent_at IS NOT NULL')
  await modules(['content'])
  await modules([])
  assert.equal(await processKeywordOrder(worker, first, source), 'completed')
  await modules(['keywords'])
  assert.equal(await processKeywordOrder(worker, second, source), 'completed')
  assert.equal(await processKeywordOrder(worker, queued, source), 'blocked')
  assert.equal((await t.user.call('keywords/orders')).status, 403)
  await modules([])
  const { orders } = KeywordOrders.parse(await ok(await t.user.call('keywords/orders')))
  assert.equal(orders.filter((o) => o.delivered === 1).length, 2)
  assert.partialDeepStrictEqual(
    orders.find((o) => o.state === 'blocked'),
    { failure: 'revoked', delivered: 0 },
  )
  assert.deepEqual(source.calls, ['POST', 'POST', 'GET', 'GET'])
})

// An order that was sent and one that still waits, both by the same person.
async function pair(t: Awaited<ReturnType<typeof orderFixture>>) {
  const { org, a } = t.site.fixture
  const worker = await t.worker()
  const source = { rates: t.rates, ...rankings() }
  const buy = async (term: string) => {
    const quote = await t.offer(await t.add([term]), { kind: 'tracking', depth: 10, fresh: true })
    assert.equal((await t.order(quote)).status, 202)
    return KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
  }
  const sent = await buy('Nelke')
  assert.equal(await processKeywordOrder(worker, sent, source), 'waiting')
  const queued = await buy('Aster')
  await t.db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE sent_at IS NOT NULL')
  const outcome = async ({ id }: KeywordDelivery) =>
    (
      await t.db.query<{ state: string; failure: string | null; delivered: number }>(
        'SELECT state,failure,delivered FROM jobs.keyword_order WHERE id=$1',
        [id],
      )
    ).rows[0]
  return {
    calls: source.calls,
    outcome,
    async run() {
      await processKeywordOrder(worker, sent, source)
      await processKeywordOrder(worker, queued, source)
      return [await outcome(sent), await outcome(queued)]
    },
  }
}
const revoked = { state: 'blocked', failure: 'revoked', delivered: 0 }

await test('changed settings hold back the next purchase, not a paid result', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const orders = await pair(t)
  const { org, a } = t.site.fixture
  await t.db.query('UPDATE app.membership SET revision=revision+1 WHERE organization_id=$1', [org])
  await t.db.query('UPDATE app.workspace SET access_revision=access_revision+1 WHERE id=$1', [a])
  assert.deepEqual(await orders.run(), [{ state: 'completed', failure: null, delivered: 1 }, revoked])
  assert.deepEqual(orders.calls, ['POST', 'GET'])
})

await test('a buyer without access leaves a reason and no reading', async (suite) => {
  for (const [name, change] of [
    ['left the organization', 'active=false'],
    ['may only read', "role='member',level='read'"],
  ] as const)
    await suite.test(name, async () => {
      await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
      const orders = await pair(t)
      await t.db.query(
        `UPDATE app.membership SET ${change} WHERE organization_id=$1
         AND user_id IN (SELECT actor FROM jobs.keyword_order)`,
        [t.site.fixture.org],
      )
      assert.deepEqual(await orders.run(), [revoked, revoked])
      assert.deepEqual(orders.calls, ['POST'])
      assert.equal((await t.db.query('SELECT FROM data.keyword_reading')).rowCount, 0)
    })
})
