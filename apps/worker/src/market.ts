import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { familyOf } from '@crawlfoundry/contracts/reasons'
import { nativeMarket } from '@crawlfoundry/core/dataforseo'
import { logError, logEvent, withLogContext } from '@crawlfoundry/core/log'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { marketEntry, validateMarketPlan, unavailableMarket } from '@crawlfoundry/core/market-library'
import { MarketSupplier, purchaseMarket, supplierScope } from '@crawlfoundry/core/market-supplier'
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
type Identity = { workspaceId: string; organizationId: string }

export function marketProcessor(db: Database, stop: AbortSignal, input: MarketSource | MarketAccount) {
  const fixed = 'config' in input ? MarketSupplier.parse(input.config) : undefined
  const send = 'config' in input ? input.send : undefined
  if (fixed?.simulated && !send) throw new Error('Missing market simulation')
  const fixedScope = fixed && supplierScope(fixed)
  const current = () => fixedScope ?? (input as MarketAccount).scope()

  async function deliver(id: string, late: boolean, expected?: Identity) {
    const scope = current()
    if (stop.aborted || !scope) return
    const claim = late
      ? await marketOrders.review(db, id, scope)
      : await marketOrders.claim(db, id, scope)
    if (!claim) return
    const { plan, sentAt, generation, lookup } = claim
    const fail = async (reason: MarketFailure) => {
      if (generation === null) return
      if (await marketOrders.finish(db, id, generation, 'failed')) await recordFailure(reason)
    }
    // The reason is stored once. Its family decides who hears of it: the
    // operator for supplier account, balance, rates and tariff.
    const recordFailure = async (reason: MarketFailure) => {
      if (!(await marketOrders.failure(db, id, reason))) return
      const family = familyOf('market', reason)
      logEvent(family === 'internal' ? 'error' : 'warn', 'market.failed', { code: reason, family })
      if (family === 'operator')
        await noticeOperator(db, id, reason).catch((error: unknown) =>
          logError('operator.notice_failed', error, { code: reason }),
        )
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
      if (generation !== null) await fail(reasonOf(result))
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
    if (result.state === 'failed') await recordFailure(reasonOf(result))
  }

  const processOrder = (id: string, expected?: Identity) =>
    withLogContext({ operationId: id }, () => deliver(id, false, expected))
  const reviewOrder = (id: string) => withLogContext({ operationId: id }, () => deliver(id, true))
  let nextReview = 0
  async function tick() {
    if (stop.aborted) return
    for (const { id } of await marketOrders.due(db)) await processOrder(id)
    const scope = current()
    if (scope && Date.now() >= nextReview && !stop.aborted) {
      nextReview = Date.now() + 60000
      for (const { id } of await marketOrders.reviews(db, scope)) await reviewOrder(id)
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
