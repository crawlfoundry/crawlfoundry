import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { connect } from '@crawlfoundry/database'
import { binding, exposure, metadata, settledStatus } from './connect-invoice.ts'
import { findReceipts } from './providers/dataforseo-lookup.ts'
import { products } from './providers/dataforseo-products.ts'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { Values, type MetricsRequest } from '@crawlfoundry/contracts/connect'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { basis } from './keyword-quote.ts'
import { prepareKeywordData } from './providers/keyword-data.ts'
import { recoverKeywords } from './providers/dataforseo-keywords.ts'
import type { connectMetricsAccount } from './providers/dataforseo-client.ts'
import { untilStop } from './purchase-stop.ts'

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

export async function reviewInvoice(
  account: ReturnType<typeof connectMetricsAccount>,
  rates: RateCard,
  pending: connect.Pending,
  authorized: () => Promise<boolean>,
  signal: AbortSignal,
) {
  const read = account.review(async () => (await authorized()) && rates.validUntil > Date.now())
  const receipts = await findReceipts(
    (request) => read({ ...request, signal }),
    products.metrics.path,
    [pending.tag],
    pending.sentAt,
  )
  const proof = receipts?.[0]
  // For a legacy grant the current candidate rate is usable only if the
  // original dispatch digest confirms it together with the supplier metadata.
  const original = { eurPerUsd: pending.eurPerUsd ?? rates.eurPerUsd }
  if (
    !proof ||
    !settledStatus.safeParse(proof.status).success ||
    !metadata.safeParse(proof.metadata).success ||
    binding(proof.metadata, original) !== pending.metadata
  )
    return null
  return {
    costUsd: proof.costUsd,
    actualCents: exposure(proof.costUsd, original),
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
  stop: AbortSignal,
) {
  const request = purchase(sale, call)
  // A stopping hub releases the order as long as only the free check is running.
  const submit = await untilStop(account.prepare(maximumUsd, authorized, stop), stop, 'busy' as const)
  if (typeof submit !== 'function' || stop.aborted) return { costUsd: '0', delivered: 0 }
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
