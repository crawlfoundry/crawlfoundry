import { z } from 'zod'
import { KeywordId, Results, Statistics, Reading } from '@crawlfoundry/contracts/keywords'
import type { OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import type { keywordWork } from '@crawlfoundry/database'
import { ticket } from './providers/keyword-data-protocol.ts'
import type { KeywordDataBatch, KeywordDataOutcome } from './providers/keyword-data.ts'
import { usdCostCents } from './pricing.ts'
import { bestOrganic } from './keywords.ts'

const observation = z.strictObject({
  id: KeywordId,
  ticket: ticket.optional(),
  state: z.enum(['complete', 'partial', 'empty', 'failed', 'pending', 'acceptance_unknown']),
  observedAt: z.int().positive().optional(),
  metrics: Statistics.optional(),
  serp: Results.optional(),
  urlsReduced: z.literal(true).optional(),
})
const results = z.array(observation).min(1).max(100)
export const proof = z.strictObject({
  costUsd: ticket.shape.costUsd.nullable(),
  costCents: z.int().nonnegative().nullable(),
  tickets: z.array(ticket).max(100),
  statuses: z.array(z.strictObject({ id: KeywordId, state: observation.shape.state })).max(100),
})

export function resume(claim: keywordWork.Claim): KeywordDataBatch | null {
  if (!claim.result || !claim.receipt) return null
  const original = proof.parse(claim.receipt)
  const items = results
    .parse(claim.result)
    .map(({ id, state, ticket, observedAt, metrics, serp, urlsReduced }): KeywordDataOutcome => ({
      id,
      state,
      ...(ticket ? { ticket } : {}),
      ...(observedAt ? { observedAt } : {}),
      ...(metrics ? { metrics } : {}),
      ...(serp ? { serp } : {}),
      ...(urlsReduced ? { urlsReduced } : {}),
    }))
  return { items, costUsd: original.costUsd }
}

function costs(plan: OrderPlan, { costUsd, items }: KeywordDataBatch) {
  let costCents = null
  if (costUsd !== null) {
    try {
      costCents = usdCostCents(costUsd, plan.rates.eurPerUsd)
    } catch {
      // Keep the original amount for manual review instead of rounding or
      // treating an out-of-range invoice as payment confirmation.
    }
  }
  return proof.parse({
    costUsd,
    costCents,
    tickets: items.flatMap((item) => (item.ticket ? [item.ticket] : [])),
    statuses: items.map(({ id, state }) => ({ id, state })),
  })
}

export function observations(
  claim: Pick<keywordWork.Claim, 'domain' | 'plan'>,
  sentAt: number,
  items: KeywordDataOutcome[],
) {
  const {
    domain,
    plan: { quote },
  } = claim
  if (!domain) return []
  const units = new Map(items.map((item) => [item.id, item]))
  return quote.items.flatMap(({ id, unit }) => {
    const item = unit && units.get(unit)
    if (!item?.ticket || (item.state !== 'complete' && item.state !== 'partial')) return []
    const kind = quote.kind === 'metrics' ? 'metrics' : 'serp'
    const value = kind === 'metrics' ? item.metrics : item.serp
    if (!value) return []
    const reading = Reading.parse({
      source: 'provider',
      costCents: null,
      observedAt: item.observedAt ?? sentAt,
      kind,
      value,
    })
    const hit = bestOrganic(domain, reading)
    return [
      {
        id,
        kind,
        observedAt: reading.observedAt,
        complete: item.state === 'complete',
        value: reading.value,
        position: hit?.organic ?? null,
        absolute: hit?.absolute ?? null,
        // Only a complete address is a page of the website.
        landing: hit && !hit.cut ? hit.url : null,
        reduced: !!item.urlsReduced,
      },
    ]
  })
}

export function update(
  claim: keywordWork.Claim,
  sentAt: number | null,
  reply: KeywordDataBatch | null,
): keywordWork.Update {
  if (!sentAt) return { action: 'blocked', proof: null, progress: null, readings: [] }
  if (!reply) {
    const evidence = claim.receipt ? proof.parse(claim.receipt) : null
    return {
      action: evidence?.costCents == null ? 'acceptance_unknown' : 'blocked',
      proof: evidence,
      progress: null,
      readings: [],
    }
  }
  const evidence = costs(claim.plan, reply)
  const disputed =
    evidence.costCents === null || reply.items.some((item) => item.state === 'acceptance_unknown')
  const pending = reply.items.some((item) => item.state === 'pending')
  const action = disputed ? 'acceptance_unknown' : pending ? 'waiting' : 'ready'
  const closing = action === 'ready' || claim.now >= sentAt + 86400000
  return {
    action,
    proof: evidence,
    progress: closing ? null : reply.items,
    // The database clock can cross the deadline during a GET.
    readings: observations(claim, sentAt, reply.items),
  }
}
