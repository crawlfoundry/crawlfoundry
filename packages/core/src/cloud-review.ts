import type { KeywordDelivery, OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import { Market } from '@crawlfoundry/contracts/keywords'
import { keywordOrders, type Database, type keywordWork } from '@crawlfoundry/database'
import { units } from './amount.ts'
import { isCloudCard } from './cloud-metrics.ts'
import { basis, pricedUnits, purchaseKey, rateScope } from './keyword-quote.ts'
import { proof } from './keyword-receipt.ts'
import type { KeywordSource } from './keyword-worker.ts'
import { keywordAccount, recoverKeywords } from './providers/dataforseo-keywords.ts'
import { locationCodes } from './providers/dataforseo-products.ts'
import type { KeywordDataBatch } from './providers/keyword-data.ts'
import { receiptData } from './providers/keyword-data-protocol.ts'

const overview = receiptData.pick({
  api: true,
  function: true,
  se_type: true,
  tag: true,
  keywords: true,
  language_code: true,
  location_code: true,
  include_clickstream_data: true,
})

// The original rows are no longer available after revocation. Match the
// supplier's national overview against the persisted purchase fingerprints.
// A receipt may echo literal or escaped percent and plus signs.
function matches(plan: OrderPlan, tag: string, raw: unknown) {
  const data = overview.parse(raw)
  if (
    data.tag !== tag ||
    data.include_clickstream_data !== false ||
    data.keywords?.length !== plan.purchases.length
  )
    return false
  const market = Object.entries(locationCodes).find(([, code]) => code === data.location_code)?.[0]
  const target = Market.parse({
    market,
    language: data.language_code,
    location: null,
    engine: 'google',
    device: 'desktop',
  })
  const fingerprints = (phrases: string[]) => {
    const found = new Set(
      phrases.map((phrase) => purchaseKey(plan.quote.workspaceId, 'metrics', { ...target, phrase })),
    )
    return found.size === plan.purchases.length && plan.purchases.every((key) => found.has(key))
  }
  return (
    fingerprints(data.keywords) ||
    fingerprints(data.keywords.map((phrase) => phrase.replaceAll('%2B', '+').replaceAll('%25', '%')))
  )
}

function consistent(claim: keywordWork.Claim, recovered: KeywordDataBatch) {
  if (recovered.costUsd === null) return false
  const price = basis(claim.plan.rates, 'metrics', null, recovered.items.length)
  if (
    price.maximumCents !== claim.plan.quote.maximumCents ||
    units(recovered.costUsd) > units(price.purchase.total)
  )
    return false
  if (claim.receipt === null) return true
  const prior = proof.parse(claim.receipt)
  if (
    prior.costCents !== null ||
    (prior.costUsd !== null && units(prior.costUsd) !== units(recovered.costUsd))
  )
    return false
  return prior.tickets.every((ticket) => {
    const item = recovered.items.find((row) => row.id === ticket.id)?.ticket
    return (
      item &&
      item.tag === ticket.tag &&
      item.taskId === ticket.taskId &&
      units(item.costUsd) === units(ticket.costUsd)
    )
  })
}

// This account transport can only read the invoice list. No live request,
// re-delivery or customer measurement is reconstructed on this path.
export async function cloudReview(
  db: Database,
  job: KeywordDelivery,
  claim: keywordWork.Claim,
  provider: KeywordSource,
  signal: AbortSignal,
): Promise<KeywordDataBatch | null> {
  const { plan, tags, sentAt, generation } = claim
  const q = plan.quote
  const account = keywordAccount(provider)
  if (
    signal.aborted ||
    claim.allowed ||
    !sentAt ||
    !tags?.length ||
    !account ||
    !isCloudCard(provider.rates) ||
    q.kind !== 'metrics' ||
    q.channel !== 'cloud' ||
    q.simulated ||
    q.id !== job.id ||
    q.organizationId !== job.organizationId ||
    q.workspaceId !== job.workspaceId ||
    plan.scope !== rateScope(provider.rates) ||
    plan.scope !== rateScope(plan.rates)
  )
    return null
  const ids = pricedUnits(q.items)
  if (
    ids.length !== tags.length ||
    plan.purchases.length !== ids.length ||
    tags.some((row, i) => row.id !== ids[i] || row.tag !== tags[0]?.tag)
  )
    return null
  const read = account.review('metrics', async () => {
    if (signal.aborted) return false
    const status = await keywordOrders.cloudReview(db, job, generation, plan.scope)
    return status === 'receipt_only' && !signal.aborted
  })
  try {
    const recovered = await recoverKeywords(
      read,
      { tags, metrics: true, matchesReceipt: (tag, data) => matches(plan, tag, data) },
      sentAt,
    )
    return !signal.aborted && recovered && consistent(claim, recovered) ? recovered : null
  } catch {
    return null
  }
}
