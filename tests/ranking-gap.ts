// A paid ranking order whose supplier refuses single keywords.
import { setTimeout as delay } from 'node:timers/promises'
import type { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { orderFixture } from './keyword-orders.ts'
import { envelope, posted, rankings } from './keyword-supplier.ts'

export const search = rankings()
// Accepts every keyword and refuses those that contain the word, unbilled.
export const refusing =
  (word: string, simulate: Transport = search.simulate): Transport =>
  async (request) => {
    const raw = await simulate(request)
    if (request.method !== 'POST') return raw
    const { tasks } = JSON.parse(raw) as { tasks: { cost: number; status_code: number }[] }
    const index = posted(request).findIndex((task) => task.keyword?.includes(word))
    return envelope(
      tasks.map((task, i) =>
        i === index ? { ...task, cost: 0, status_code: 40501, result: null } : task,
      ),
    )
  }
export async function deliver(
  t: Awaited<ReturnType<typeof orderFixture>>,
  worker: Awaited<ReturnType<typeof t.worker>>,
  id: OrderId,
  simulate: Transport = search.simulate,
) {
  const { a: workspaceId, org: organizationId } = t.site.fixture
  // The supplier reports whole seconds, so a result from the second of the order would look
  // older than the order. A timer may fire slightly early, so wait a little longer.
  await delay(1005 - (Date.now() % 1000))
  for (let i = 0; i < 4; i++) {
    await t.db.query(
      'UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1 AND settled_at IS NULL',
      [id],
    )
    await processKeywordOrder(
      worker,
      { v: 1, id, workspaceId, organizationId },
      { rates: t.rates, simulate },
    )
  }
}
