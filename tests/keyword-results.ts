import assert from 'node:assert/strict'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { orderFixture } from './keyword-orders.ts'
import { rankings } from './keyword-supplier.ts'

// Both orders can finish within the same second. Give the first supplier reply
// an earlier measurement time so tracking creates a separate, shallower point.
export async function savedResults(t: Awaited<ReturnType<typeof orderFixture>>, supplier = rankings) {
  const [term] = await t.add(['Rosen'])
  assert.ok(term)
  const worker = await t.worker()
  for (const [version, kind, depth, offset] of [
    [0, 'serp', 100, -60000],
    [1, 'tracking', 10, 0],
  ] as const) {
    const quote = await t.offer([{ ...term, version }], { kind, depth, fresh: kind === 'tracking' })
    assert.ok(quote.maximumCents > 0)
    assert.equal((await t.order(quote)).status, 202)
    const { id, workspaceId, organizationId } = quote
    const job = { v: 1 as const, id, workspaceId, organizationId }
    const provider = { rates: t.rates, ...supplier(offset) }
    assert.equal(await processKeywordOrder(worker, job, provider), 'waiting')
    await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [id])
    assert.equal(await processKeywordOrder(worker, job, provider), 'completed')
    assert.deepEqual(provider.calls, ['POST', 'GET'])
  }
  return { ...term, version: 2 }
}
