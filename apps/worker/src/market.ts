import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { familyOf } from '@crawlfoundry/contracts/reasons'
import { nativeMarket, rereadMarket, type KeptAnswer } from '@crawlfoundry/core/dataforseo'
import { logError, logEvent, withLogContext } from '@crawlfoundry/core/log'
import { noticeOperator, reportOutage } from '@crawlfoundry/core/worker'
import { marketEntry, validateMarketPlan, unavailableMarket } from '@crawlfoundry/core/market-library'
import { MarketSupplier, purchaseMarket, supplierScope } from '@crawlfoundry/core/market-supplier'
import { purchasing, untilStop, type Purchase } from '@crawlfoundry/core/purchase-stop'
import type { Transport } from '@crawlfoundry/core/providers'
import { marketOrders, marketQueue, type Database } from '@crawlfoundry/database'
import { workJobs } from './job.ts'

type MarketSource = { config: MarketSupplier; send?: Transport }
// An installation account serves every workspace under one scope. Each order
// names its derived workspace grant, which selects the workspace profile.
export type MarketAccount = {
  scope: () => string | undefined
  resolve: (grantId: string) => Promise<MarketSupplier | undefined>
}
// A gateway without its own reason counts as a refusal of the supplier.
const reasonOf = (result: object): MarketFailure => {
  const reason = MarketFailure.safeParse('reason' in result ? result.reason : undefined)
  return reason.success ? reason.data : 'rejected'
}
const keptOf = (result: object) => ('kept' in result ? (result.kept as KeptAnswer) : undefined)
type Identity = { workspaceId: string; organizationId: string }
type Claimed = NonNullable<Awaited<ReturnType<typeof marketOrders.claim | typeof marketOrders.review>>>

export function marketProcessor(db: Database, stop: AbortSignal, input: MarketSource | MarketAccount) {
  const fixed = 'config' in input ? MarketSupplier.parse(input.config) : undefined
  const send = 'config' in input ? input.send : undefined
  if (fixed?.simulated && !send) throw new Error('Missing market simulation')
  const fixedScope = fixed && supplierScope(fixed)
  const current = () => fixedScope ?? (input as MarketAccount).scope()

  // Permits an order to leave, and tells whether it already counts as sent.
  function departure({ id, plan, generation, lookup }: Claimed, purchase: Purchase) {
    // The claim of an order without a supplier price already recorded it as sent.
    const sentByClaim = !lookup && !plan.pricing
    let left = sentByClaim
    const authorize = async () => {
      if (lookup) return !stop.aborted
      if (generation === null) return false
      if (!sentByClaim) {
        if (stop.aborted || !purchase.leave()) return false
        left = true
      }
      return marketOrders.authorizeDispatch(db, id, generation)
    }
    return { authorize, left: () => left }
  }

  const deliver = (id: string, late: boolean, expected?: Identity) =>
    purchasing(db, (purchase) => handle(id, late, purchase, expected))
  async function handle(id: string, late: boolean, purchase: Purchase, expected?: Identity) {
    const scope = current()
    if (stop.aborted || !scope) return
    // The claim itself may record the order as sent, so the service waits from here on.
    if (!late && !purchase.leave()) return
    const claim = late
      ? await marketOrders.review(db, id, scope)
      : await marketOrders.claim(db, id, scope)
    if (!claim) return
    const { plan, sentAt, generation, lookup } = claim
    const fail = async (reason: MarketFailure) => {
      if (generation === null) return
      if (await marketOrders.finish(db, id, generation, 'failed', undefined, reason))
        await reportFailure(reason)
    }
    // The reason is stored with the closed order. Its family decides who hears
    // of it: the operator for supplier account, balance, rates and tariff.
    const reportFailure = async (reason: MarketFailure) => {
      const family = familyOf('market', reason)
      logEvent(family === 'internal' ? 'error' : 'warn', 'market.failed', { code: reason, family })
      if (family === 'operator')
        await noticeOperator(db, id, reason).catch((error: unknown) =>
          logError('operator.notice_failed', error, { code: reason }),
        )
    }
    // Certainly not bought. After a fault of the supplier another try costs nothing
    // twice. An order that Crawl Foundry refused and closed ends without a charge.
    const release = async (state: 'unbilled' | 'unbought') => {
      if (generation === null) return
      if (state === 'unbilled') await marketOrders.retry(db, id, generation)
      else if (await marketOrders.unbought(db, id, generation)) await reportFailure('declined')
      else await marketOrders.finish(db, id, generation, 'pending')
    }
    const resolved = fixed ?? (await (input as MarketAccount).resolve(plan.grantId))
    if (!resolved) {
      // The workspace grant no longer exists. Like a changed tariff, it
      // cannot fund the order.
      if (!lookup && generation !== null) await fail('tariff')
      return
    }
    const config = fixed ?? MarketSupplier.parse(resolved)
    const { organizationId, workspaceId, customerId, grantId, keepCopy, validUntil } = config
    const grant = { organizationId, workspaceId, customerId, grantId, keepCopy, expiresAt: validUntil }
    if (claim.id !== id || plan.scope !== scope || plan.grantId !== grantId)
      throw new Error('Invalid market order')
    if (expected && (expected.workspaceId !== workspaceId || expected.organizationId !== organizationId))
      throw new Error('Unexpected market delivery identity')
    // A changed tariff cannot fund an old quote. It must not prevent a
    // read-only lookup against the same account and grant.
    if (!lookup && (!validateMarketPlan(plan, config) || unavailableMarket(plan.selection, config))) {
      if (generation !== null) await fail('tariff')
      return
    }
    const { authorize, left } = departure(claim, purchase)
    const answer = config.dataforseo
      ? nativeMarket(config, id, plan, sentAt, lookup, authorize, send, () =>
          marketOrders.supplierUp(db),
        )
      : purchaseMarket(config, id, plan, lookup, authorize, send)
    // Without a purchase on its way, a stopping service frees the order at once.
    const free = { state: 'pending' } as const
    const result = await untilStop<Awaited<typeof answer>, typeof free>(
      answer,
      purchase.stop,
      free,
      left,
    )
    // An outage of the supplier pauses all open orders. This one waits with them.
    if (reasonOf(result) === 'busy' && generation !== null) {
      await reportOutage(db, id)
      await marketOrders.finish(db, id, generation, 'pending')
      return
    }
    if (result.state === 'unbilled' || result.state === 'unbought') {
      await release(result.state)
      return
    }
    if (result.state === 'pending') {
      if (generation !== null) await marketOrders.finish(db, id, generation, 'pending')
      return
    }
    if (config.dataforseo && !('chargedCents' in result)) {
      if (generation !== null) await fail(reasonOf(result))
      return
    }
    const cost =
      'chargedCents' in result
        ? {
            chargedCents: result.chargedCents,
            externalUsd: result.externalUsd,
            taskId: result.taskId,
            backlinkRows: 'backlinkRows' in result ? result.backlinkRows : undefined,
          }
        : { chargedCents: 0 }
    const item =
      result.state === 'complete' ? marketEntry(grant, result.body, 'purchase').item : undefined
    const proof = item ? { ...cost, documentId: item.id, token: item.token, body: item.body } : cost
    const reason = result.state === 'failed' ? reasonOf(result) : undefined
    const closed =
      generation === null
        ? await marketOrders.reconcile(db, id, scope, proof, reason)
        : await marketOrders.finish(db, id, generation, result.state, proof, reason, keptOf(result))
    if (closed && reason) await reportFailure(reason)
  }

  const processOrder = (id: string, expected?: Identity) =>
    withLogContext({ operationId: id }, () => deliver(id, false, expected))
  const reviewOrder = (id: string) => withLogContext({ operationId: id }, () => deliver(id, true))
  // Every kept answer gets one try per start, since only an update changes how we read.
  const started = Date.now()
  async function reread(scope: string) {
    const kept = await marketOrders.keptAnswer(db, scope, started)
    if (!kept) return
    const { id, plan, day, answer } = kept
    const config = fixed ?? (await (input as MarketAccount).resolve(plan.grantId))
    const result = config && rereadMarket(id, plan, day, answer)
    if (!result) return
    const { organizationId, workspaceId, customerId, grantId, keepCopy, validUntil } = config
    const grant = { organizationId, workspaceId, customerId, grantId, keepCopy, expiresAt: validUntil }
    const { item } = marketEntry(grant, result.body, 'purchase')
    const { chargedCents, externalUsd, taskId, backlinkRows } = result
    const cost = { chargedCents, externalUsd, taskId, backlinkRows }
    const proof = { ...cost, documentId: item.id, token: item.token, body: item.body }
    if (await marketOrders.deliverAnswer(db, id, scope, proof))
      logEvent('info', 'market.reread', { operationId: id })
  }
  let nextReview = 0
  async function tick() {
    if (stop.aborted) return
    const profile = current()
    for (const { id } of await marketOrders.due(db, profile)) {
      if (stop.aborted) return
      if (profile) await processOrder(id)
      else await marketOrders.claim(db, id, null) // Expiry only, never dispatch or look up a receipt.
    }
    const scope = current()
    if (scope && Date.now() >= nextReview && !stop.aborted) {
      nextReview = Date.now() + 60000
      for (const { id } of await marketOrders.reviews(db, scope)) await reviewOrder(id)
      for (let i = 0; i < 4 && !stop.aborted; i++) await reread(scope)
    }
  }
  return { tick, processOrder, reviewOrder }
}

export async function marketWorker(
  db: Database,
  stop: AbortSignal,
  source: MarketSource | MarketAccount,
  startup: 'reconcile' | 'defer' = 'reconcile',
) {
  const { tick, processOrder } = marketProcessor(db, stop, source)
  const fixed = 'config' in source ? MarketSupplier.parse(source.config) : undefined
  if (startup === 'reconcile') await tick()
  await workJobs(
    db,
    marketQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (entry) => {
      const job = marketOrders.Message.parse(entry.data)
      if (
        entry.id !== job.id ||
        (fixed && (job.workspaceId !== fixed.workspaceId || job.organizationId !== fixed.organizationId))
      )
        throw new Error('Unexpected market delivery identity')
      await processOrder(job.id, job)
    },
  )
  return tick
}
