import { nativeMarket } from '@crawlfoundry/core/dataforseo'
import { marketEntry, validateMarketPlan, unavailableMarket } from '@crawlfoundry/core/market-library'
import { MarketSupplier, purchaseMarket, supplierScope } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { marketOrders, marketQueue, type Database } from '@crawlfoundry/database'

type MarketSource = { config: MarketSupplier; send?: Transport }

export function marketProcessor(db: Database, stop: AbortSignal, source: MarketSource) {
  const config = MarketSupplier.parse(source.config)
  const { send } = source
  if (config.simulated && !send) throw new Error('Missing market simulation')
  const scope = supplierScope(config)
  const { organizationId, workspaceId, customerId, grantId, keepCopy, validUntil } = config
  const grant = { organizationId, workspaceId, customerId, grantId, keepCopy, expiresAt: validUntil }

  async function deliver(id: string, late: boolean) {
    if (stop.aborted) return
    const claim = late
      ? await marketOrders.review(db, id, scope)
      : await marketOrders.claim(db, id, scope)
    if (!claim) return
    const { plan, sentAt, generation, lookup } = claim
    if (claim.id !== id || plan.scope !== scope || plan.grantId !== grantId)
      throw new Error('Invalid market order')
    // A changed tariff cannot fund an old quote. It must not prevent a
    // read-only lookup against the same account and grant.
    if (!lookup && (!validateMarketPlan(plan, config) || unavailableMarket(plan.selection, config))) {
      if (generation !== null) await marketOrders.finish(db, id, generation, 'failed')
      return
    }
    const authorize = async () =>
      !stop.aborted &&
      (lookup || (generation !== null && (await marketOrders.authorizeDispatch(db, id, generation))))
    const result = config.dataforseo
      ? await nativeMarket(config, id, plan, sentAt, lookup, authorize, send)
      : await purchaseMarket(config, id, plan, lookup, authorize, send)
    if (result.state === 'pending') {
      if (generation !== null) await marketOrders.finish(db, id, generation, 'pending')
      return
    }
    if (config.dataforseo && !('chargedCents' in result)) {
      if (generation !== null) await marketOrders.finish(db, id, generation, 'failed')
      return
    }
    const cost =
      'chargedCents' in result
        ? {
            chargedCents: result.chargedCents,
            externalUsd: result.externalUsd,
            taskId: result.taskId,
          }
        : { chargedCents: 0 }
    const item =
      result.state === 'complete' ? marketEntry(grant, result.body, 'purchase').item : undefined
    const proof = item ? { ...cost, documentId: item.id, token: item.token, body: item.body } : cost
    if (generation === null) await marketOrders.reconcile(db, id, scope, proof)
    else await marketOrders.finish(db, id, generation, result.state, proof)
  }

  const processOrder = (id: string) => deliver(id, false)
  const reviewOrder = (id: string) => deliver(id, true)
  let nextReview = 0
  async function tick() {
    if (stop.aborted) return
    for (const { id } of await marketOrders.due(db)) await processOrder(id)
    if (Date.now() >= nextReview && !stop.aborted) {
      nextReview = Date.now() + 60000
      for (const { id } of await marketOrders.reviews(db, scope)) await reviewOrder(id)
    }
  }
  return { tick, processOrder, reviewOrder, workspaceId, organizationId }
}

export async function marketWorker(
  db: Database,
  stop: AbortSignal,
  source: MarketSource,
  startup: 'reconcile' | 'defer' = 'reconcile',
) {
  const { tick, processOrder, workspaceId, organizationId } = marketProcessor(db, stop, source)
  if (startup === 'reconcile') await tick()
  await db.queue.work(
    marketQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (jobs) => {
      for (const entry of jobs) {
        const job = marketOrders.Message.parse(entry.data)
        if (
          entry.id !== job.id ||
          job.workspaceId !== workspaceId ||
          job.organizationId !== organizationId
        )
          throw new Error('Unexpected market delivery identity')
        await processOrder(job.id)
      }
    },
  )
  return tick
}
