import { randomUUID } from 'node:crypto'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { OrderId, type OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import { sqlState, type keywordWork } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { purchaseKey } from './keyword-key.ts'
import { preparePlan } from './keyword-quote.ts'
import { logError } from './log.ts'

// The second measurement of sudden losses: same kind, depth and tariff as the
// first order, current keyword versions, never more keywords than confirmed.
// The database returns the best old positions first, the rest stays unconfirmed.
export function recheckPlan({ rates, quote }: OrderPlan, targets: Keyword[], now = Date.now()) {
  const paid = new Set<string>()
  const chosen = targets.filter((term) => {
    const key = purchaseKey(quote.workspaceId, quote.kind, term)
    if (!paid.has(key) && paid.size >= (quote.recheck?.quantity ?? 0)) return false
    paid.add(key)
    return true
  })
  if (!chosen.length) return null
  return preparePlan(
    { site: quote.workspaceId, org: quote.organizationId },
    OrderId.parse(randomUUID()),
    rates,
    {
      kind: quote.kind,
      depth: quote.depth,
      // The first order just measured them. That measurement is the one in question.
      fresh: true,
      targets: chosen.map(({ id, version }) => ({ id, version })),
    },
    chosen,
    new Map(),
    now,
    undefined,
    { protect: true, rechecks: 0 },
  )
}

// Refusals the design expects: no budget, withdrawn rights, an expired tariff or
// another purchase in between. The loss then waits for the next measurement.
const expected = new Set(['CF0RS', 'CF409', '42501', '40001'])

export function recheckFor(plan: OrderPlan): keywordWork.Recheck | undefined {
  if (!plan.quote.recheck) return undefined
  return {
    plan: (targets) => recheckPlan(plan, targets),
    failed(error) {
      if (error instanceof Fault || expected.has(sqlState(error) ?? '')) return
      logError('keyword_recheck_failed', error, { operationId: plan.quote.id })
    },
  }
}
