import type { KeywordDelivery, OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import { metricKeys } from './keyword-key.ts'
import { keywordOrders, keywordWork, type Database } from '@crawlfoundry/database'
import { units } from './amount.ts'
import { cloudBinding, isCloudCard } from './cloud-metrics.ts'
import { basis, pricedUnits, rateScope } from './keyword-quote.ts'
import { proof } from './keyword-receipt.ts'
import type { KeywordSource } from './keyword-worker.ts'
import { keywordAccount, recoverKeywords } from './providers/dataforseo-keywords.ts'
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
function matches(plan: OrderPlan, tag: string, raw: unknown) {
  const data = overview.parse(raw)
  if (
    data.tag !== tag ||
    data.include_clickstream_data !== false ||
    data.keywords?.length !== plan.purchases.length
  )
    return false
  return metricKeys(plan.quote.workspaceId, data, data.keywords).some((keys) => {
    const found = new Set(keys)
    return found.size === plan.purchases.length && plan.purchases.every((key) => found.has(key))
  })
}

type Review = Pick<keywordWork.Claim, 'plan' | 'tags' | 'receipt' | 'sentAt'>

function consistent(claim: Review, recovered: KeywordDataBatch) {
  if (recovered.costUsd === null) return false
  const price = basis(claim.plan.rates, 'metrics', null, recovered.items.length)
  if (
    price.maximumCents !== claim.plan.quote.maximumCents ||
    units(recovered.costUsd) > units(price.purchase.total)
  )
    return false
  if (claim.receipt === null) return true
  const prior = proof.parse(claim.receipt)
  if (prior.costUsd !== null && units(prior.costUsd) !== units(recovered.costUsd)) return false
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
  const { generation, plan, allowed } = claim
  const q = plan.quote
  if (
    allowed ||
    (claim.receipt !== null && proof.safeParse(claim.receipt).data?.costCents !== null) ||
    q.id !== job.id ||
    q.organizationId !== job.organizationId ||
    q.workspaceId !== job.workspaceId
  )
    return null
  return invoice(
    claim,
    provider,
    async () => (await keywordOrders.cloudReview(db, job, generation, plan.scope)) === 'receipt_only',
    signal,
  )
}

// The hold is already released. Only supplier accounting can change here.
export async function reconcileReleasedCloudMetrics(
  db: Database,
  provider: KeywordSource,
  signal?: AbortSignal,
) {
  if (!cloudBinding(provider.rates, db) || !keywordAccount(provider) || signal?.aborted) return false
  const review = keywordWork.cloudReceiptReview(db, rateScope(provider.rates))
  const claim = await review.next()
  if (!claim) return false
  const recovered = await invoice(claim, provider, () => review.allowed(claim), signal)
  const ticket = recovered?.items[0]?.ticket
  return ticket && !signal?.aborted ? review.apply(claim, ticket) : false
}

async function invoice(
  claim: Review,
  provider: KeywordSource,
  allowed: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<KeywordDataBatch | null> {
  const { plan, tags, sentAt } = claim
  const q = plan.quote
  const account = keywordAccount(provider)
  if (
    signal?.aborted ||
    !sentAt ||
    !tags?.length ||
    !account ||
    !isCloudCard(provider.rates) ||
    q.kind !== 'metrics' ||
    q.channel !== 'cloud' ||
    q.simulated ||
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
  const read = account.review(
    'metrics',
    async () => !signal?.aborted && (await allowed()) && !signal?.aborted,
  )
  try {
    const recovered = await recoverKeywords(
      read,
      { tags, metrics: true, matchesReceipt: (tag, data) => matches(plan, tag, data) },
      sentAt,
    )
    return !signal?.aborted && recovered && consistent(claim, recovered) ? recovered : null
  } catch {
    return null
  }
}
