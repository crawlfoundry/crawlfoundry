import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { metricKeys } from './keyword-key.ts'
import { cloudInvoiceScope, connectInvoiceScope } from '@crawlfoundry/contracts/bank'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { directSettings } from './providers/dataforseo-config.ts'
import { products } from './providers/dataforseo-products.ts'
import { keywordTag, taskId } from './providers/dataforseo-protocol.ts'
import { digest } from './digest.ts'
import { usdCostCents } from './pricing.ts'

export const metadata = z.object({
  keywords: z.array(z.string()).min(1).max(100),
  location_code: z.int(),
  language_code: z.string(),
  include_clickstream_data: z.literal(false),
})
export const settledStatus = z.enum(['20000', '40102', '40106'])
export function binding(raw: unknown, rates: { eurPerUsd: string }) {
  return digest(JSON.stringify([rates.eurPerUsd, metadata.parse(raw)]))
}
export function exposure(costUsd: string, rates: { eurPerUsd: string }) {
  try {
    return usdCostCents(costUsd, rates.eurPerUsd)
  } catch {
    return 2147483647
  }
}

const metrics = products.metrics
const statement = z.strictObject({
  ...connectInvoiceScope,
  eurPerUsd: directSettings.shape.eurPerUsd,
  currency: z.literal('USD'),
  item: z.strictObject({
    id: taskId,
    url: z.literal('v3/' + metrics.path),
    status: settledStatus,
    cost: DecimalAmount,
    datetime_posted: z.string(),
    metadata: z.strictObject({
      ...metadata.shape,
      tag: keywordTag,
      api: z.literal(metrics.metadata.api),
      function: z.literal(metrics.metadata.function),
      se_type: z.literal(metrics.metadata.se_type),
    }),
  }),
})

// The exact terms and rate are bound at dispatch. Never put the original
// supplier metadata, including search terms, on the operator command.
export function connectReceipt(value: unknown) {
  const parsed = statement.parse(value)
  return {
    ...z.object(connectInvoiceScope).parse(parsed),
    ...posting(parsed),
    requestHash: binding(parsed.item.metadata, parsed),
  }
}

function posting({ item, eurPerUsd }: Pick<z.infer<typeof statement>, 'item' | 'eurPerUsd'>) {
  const postedAtMs = Date.parse(item.datetime_posted)
  if (
    new Date(postedAtMs).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00' !==
    item.datetime_posted
  )
    throw new Error('Expected the original UTC posting time')
  return {
    postedAtMs,
    supplierTask: item.id,
    supplierTag: item.metadata.tag,
    costUsd: item.cost,
    actualCents: exposure(item.cost, { eurPerUsd }),
  }
}

// Only a digest of sorted fixed-width purchase keys crosses into maintenance.
export function cloudReceipt(value: unknown) {
  const parsed = statement
    .omit({ agreement: true, accountHash: true })
    .extend(cloudInvoiceScope)
    .parse(value)
  const data = parsed.item.metadata
  const requests = metricKeys(WorkspaceId.parse(parsed.workspace), data, data.keywords).map((keys) =>
    digest(keys.sort().join('')),
  )
  return {
    ...z.object(cloudInvoiceScope).parse(parsed),
    ...posting(parsed),
    eurPerUsd: parsed.eurPerUsd,
    requests,
  }
}
