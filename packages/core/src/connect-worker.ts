import type { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { completeStatistics } from '@crawlfoundry/contracts/keywords'
import { MetricsRequest, type ConnectReply } from '@crawlfoundry/contracts/connect'
import { keywordWork as work, type Database } from '@crawlfoundry/database'
import type { ConnectClient } from './connect.ts'
import { digest } from './access.ts'
import { pricedUnits } from './keyword-quote.ts'
import { update } from './keyword-receipt.ts'
import type { KeywordDataBatch } from './providers/keyword-data.ts'

export async function connectOrder(
  db: Database,
  job: KeywordDelivery,
  claim: work.Claim,
  peer: ConnectClient,
  signal: AbortSignal,
) {
  const { plan, targets, generation } = claim
  const q = plan.quote
  const save = (value: KeywordDataBatch | null, at = claim.sentAt) =>
    work.save(db, job, generation, update(claim, at, value))
  let tags = claim.tags
  let at = claim.sentAt
  let reply: ConnectReply
  if (!at) {
    const rows = new Map(targets.map((item) => [item.id, item]))
    const units = pricedUnits(q.items)
    const first = targets[0]
    if (!first || !claim.allowed || q.kind !== 'metrics' || signal.aborted) return save(null)
    const call = MetricsRequest.parse({
      action: 'metrics',
      operation: job.id,
      market: first.market,
      language: first.language,
      phrases: units.map((id) => rows.get(id)?.phrase),
      maximumCents: q.maximumCents,
      priceVersion: q.priceVersion,
    })
    const tag = digest(JSON.stringify(call))
    tags = units.map((id) => ({ id, tag }))
    at = await work.dispatch(db, job, generation, peer.rates, tags)
    if (!at) return save(null)
    try {
      reply = await peer.send(call, signal)
    } catch {
      return save(null, at)
    }
  } else {
    // Recovery uses the signed status endpoint only, never the terms again.
    try {
      reply = await peer.send({ action: 'status', operation: job.id }, signal)
    } catch {
      return save(null)
    }
  }
  if (!tags || reply.kind !== 'settled') return save(null, at)
  const { receipt, values } = reply
  const delivered = values?.filter((item) => item && completeStatistics(item)).length
  const units = receipt.delivered ?? tags.length
  if (
    receipt.operation !== job.id ||
    receipt.grantId !== peer.id ||
    tags.some((t) => t.tag !== receipt.fingerprint) ||
    (values && values.length !== tags.length) ||
    (values && receipt.state !== 'completed') ||
    (receipt.costUsd === null && receipt.state !== 'unresolved') ||
    (!peer.simulated &&
      receipt.state === 'completed' &&
      (!receipt.delivered || !receipt.supplierTask || (values && delivered !== receipt.delivered))) ||
    receipt.chargedCents !== (receipt.state === 'completed' ? plan.charges[units] : 0)
  )
    return save(null, at)
  if (receipt.state === 'unresolved' || receipt.costUsd === null) {
    return save(null, at)
  }
  const costUsd = receipt.costUsd
  const value: KeywordDataBatch = {
    costUsd,
    items: tags.map(({ id, tag }, index) => {
      const observation = values?.[index]
      const ticket = { id, tag, taskId: receipt.supplierTask ?? receipt.saleId, costUsd }
      if (!observation || !claim.allowed) return { id, ticket, state: 'failed' }
      const { observedAt, ...metrics } = observation
      return {
        id,
        ticket,
        metrics,
        observedAt: observedAt ?? receipt.settledAt,
        state: completeStatistics(metrics) ? 'complete' : 'partial',
      }
    }),
  }
  // Refused before anything was reserved, by either kind of limit.
  const reason = receipt.state === 'denied' ? 'declined' : undefined
  return work.save(db, job, generation, update(claim, at, value), receipt, reason)
}
