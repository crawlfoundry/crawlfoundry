import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { connect } from '@crawlfoundry/database'
import { digest } from './digest.ts'
import { findReceipts } from './providers/dataforseo-lookup.ts'
import { products } from './providers/dataforseo-products.ts'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { Values, type MetricsRequest } from '@crawlfoundry/contracts/connect'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { basis } from './keyword-quote.ts'
import { usdCostCents } from './pricing.ts'
import { prepareKeywordData } from './providers/keyword-data.ts'
import { recoverKeywords } from './providers/dataforseo-keywords.ts'
import type { connectMetricsAccount } from './providers/dataforseo-client.ts'

// The supplier receives a distinct Cloud operation ID. Neither local row IDs,
// the local organization nor the payer are part of the outbound payload.
function purchase(sale: string, call: MetricsRequest) {
  const { market, language } = call
  const now = Date.now()
  return prepareKeywordData({
    kind: 'metrics',
    tag: sale,
    keywords: call.phrases.map((phrase) =>
      Keyword.parse({
        id: randomUUID(),
        phrase,
        market,
        language,
        engine: 'google',
        device: 'desktop',
        location: null,
        topic: null,
        source: 'manual',
        lists: [],
        tracked: false,
        createdAt: now,
        updatedAt: now,
        version: 0,
      }),
    ),
  })
}

const metadata = z.object({
  keywords: z.array(z.string()).min(1).max(100),
  location_code: z.int(),
  language_code: z.string(),
  include_clickstream_data: z.literal(false),
})
function binding(raw: unknown, rates: RateCard) {
  return digest(JSON.stringify([rates.eurPerUsd, metadata.parse(raw)]))
}
function exposure(costUsd: string, rates: RateCard) {
  try {
    return usdCostCents(costUsd, rates.eurPerUsd)
  } catch {
    return 2147483647
  }
}

export async function reviewInvoice(
  account: ReturnType<typeof connectMetricsAccount>,
  rates: RateCard,
  pending: connect.Pending,
) {
  const read = account.review(() => Promise.resolve(rates.validUntil > Date.now()))
  const receipts = await findReceipts(read, products.metrics.path, [pending.tag], pending.sentAt)
  const proof = receipts?.[0]
  if (
    !proof ||
    !['20000', '40102', '40106'].includes(proof.status) ||
    !metadata.safeParse(proof.metadata).success ||
    binding(proof.metadata, rates) !== pending.metadata
  )
    return null
  return {
    costUsd: proof.costUsd,
    actualCents: exposure(proof.costUsd, rates),
    supplierTask: proof.id,
    supplierTag: pending.tag,
    chargedCents: 0,
    delivered: 0,
  }
}

export async function connectInvoice(
  account: ReturnType<typeof connectMetricsAccount>,
  sale: string,
  call: MetricsRequest,
  rates: RateCard,
  maximumUsd: string,
  authorized: () => Promise<boolean>,
  mark: (tag: string, metadata: string, charges: number[]) => Promise<boolean>,
) {
  const request = purchase(sale, call)
  const submit = await account.prepare(maximumUsd, authorized)
  if (typeof submit !== 'function') return { costUsd: '0', delivered: 0 }
  const sentAt = Date.now()
  const tag = request.tags[0]?.tag
  if (!tag) return null
  const charges = [0, ...call.phrases.map((_, i) => basis(rates, 'metrics', null, i + 1).maximumCents)]
  let marked = false
  const response = await request.submit(async (req) => {
    const [post] = z.tuple([metadata]).parse(JSON.parse(req.body ?? '[]'))
    marked = await mark(tag, binding(post, rates), charges)
    if (!marked) throw new Error('Unconfirmed supplier dispatch')
    return submit(req)
  })
  if (!marked) return null
  // A read-only supplier receipt proves the operator's cost. Without
  // observations the payer still owes nothing. Never repeat the paid POST.
  const result =
    response.costUsd === null
      ? await recoverKeywords(account.review(authorized), request, sentAt)
      : response
  if (!result || result.costUsd === null) return null
  const delivered = result.items.filter((row) => row.state === 'complete').length
  const values = Values.parse(
    result.items.map((row) =>
      row.metrics && row.observedAt ? { ...row.metrics, observedAt: row.observedAt } : null,
    ),
  )
  return {
    costUsd: result.costUsd,
    actualCents: exposure(result.costUsd, rates),
    supplierTag: tag,
    supplierTask: result.items[0]?.ticket?.taskId,
    delivered,
    chargedCents: delivered ? basis(rates, 'metrics', null, delivered).maximumCents : 0,
    values,
  }
}
