import { z } from 'zod'
import type { MarketSupplier } from './market-supplier.ts'
import { transportFor, type Transport } from './provider-http.ts'
import { validNative } from './dataforseo-config.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { units } from '../amount.ts'
import { free, invoiceJson, taskId } from './dataforseo-protocol.ts'
import { reportKind } from '@crawlfoundry/contracts/market-reports'
import {
  apiRoot,
  discoveryProducts,
  products,
  receiptUrl,
  resultRoot,
  type DiscoveryProduct,
  type ProductKey,
} from './dataforseo-products.ts'

// user_data encodes small unit prices in scientific notation (e.g. 3.6e-5).
// Expand decimal tokens exactly for the rate card only. Invoice parsing stays strict.
const unitRate = z
  .string()
  .transform((token) => {
    const match = /^([1-9])(?:\.(\d{1,17}))?e-([1-9]|1\d)$/.exec(token)
    return match ? '0.' + '0'.repeat(Number(match[3]) - 1) + match[1] + (match[2] ?? '') : token
  })
  .pipe(DecimalAmount)
const rateList = z.object({
  priority_normal: z.array(z.object({ cost_type: z.string(), cost: unitRate })).min(1),
})

const account = z.object({
  money: z.object({ balance: DecimalAmount }),
  price: z.record(z.string(), z.unknown()),
})
const reply = z.object({ ...free, tasks: z.tuple([z.object({ ...free, result: z.tuple([account]) })]) })

// Inspect only the subscribed product. Optional paid modifiers are never requested.
// No account details or balance are returned, logged or cached.
function covers(raw: string, kind: ProductKey, maximumUsd: string) {
  const { money, price } = reply.parse(invoiceJson(raw)).tasks[0].result[0]
  if (units(money.balance) < units(DecimalAmount.parse(maximumUsd))) return false
  const { metadata, baseUsd, rowUsd } = products[kind]
  const api = z.record(z.string(), z.unknown()).parse(price[metadata.api])
  const live = z.object({ live: rateList })
  const rates = (
    metadata.api === 'serp' ? rateList.parse(api.task_post) : live.parse(api[metadata.function]).live
  ).priority_normal
  const matches = (name: string, value: string) =>
    rates.some((r) => r.cost_type === name && units(r.cost) === units(value))
  if (!matches('per_request', baseUsd)) return false
  if (rowUsd !== null) return rates.length === 2 && matches('per_result', rowUsd)
  const read = z.object({ advanced: rateList }).parse(api.task_get).advanced.priority_normal
  return (
    rates.length === 1 &&
    read.length === 1 &&
    read[0]?.cost_type === 'per_request' &&
    units(read[0].cost) === 0n
  )
}

const busy = z.object({ status_code: z.union([z.literal(40202), z.literal(50000), z.literal(50301)]) })

type Authorize = () => Promise<boolean>
const isDiscovery = (kind: ProductKey): kind is DiscoveryProduct =>
  (discoveryProducts as readonly string[]).includes(kind)

// Only a successful preflight can create a single-use paid transport.
// Reconciliation receives a different capability with no purchase endpoint.
export function dataAccount(config: MarketSupplier, override?: Transport) {
  const settings = config.dataforseo
  if (!settings || !validNative(config)) throw new Error('Invalid direct account')
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  const connect = (authorize: Authorize): Transport => {
    const send = transportFor(authorize)(override)
    return (req) => send({ ...req, headers: { ...req.headers, authorization } })
  }
  // A module needs the operator's tariff for its parent market kind.
  function entitled(kind: ProductKey) {
    if (kind === 'domainSnapshot' || kind === 'marketLinks') return !!config[kind]
    if (kind === 'metrics' || kind === 'serp' || kind === 'tracking') return !!settings?.keywords
    if (isDiscovery(kind)) return !!settings?.keywords
    return !!config[reportKind(kind)]
  }
  async function prepare(
    kind: ProductKey,
    maximumUsd: string,
    authorize: Authorize,
    canPreview = authorize,
  ): Promise<Transport | null | 'retry'> {
    const product = products[kind]
    if (!product || !entitled(kind)) return null
    // An account check that gets no answer, such as a rate limit during a burst of
    // parts, is retried later. An ambiguous tariff or a short balance ends the order.
    let raw: string
    try {
      raw = await connect(canPreview)({ method: 'GET', url: apiRoot + 'appendix/user_data' })
    } catch {
      return 'retry'
    }
    // The supplier answers a rate limit or an outage with its own status code in the body.
    try {
      if (busy.safeParse(JSON.parse(raw) as unknown).success) return 'retry'
      if (!covers(raw, kind, maximumUsd)) return null
    } catch {
      return null
    }
    const submit = connect(authorize)
    let used = false
    return async (request) => {
      if (used || request.method !== 'POST' || request.url !== apiRoot + product.path || !request.body)
        throw new Error('Invalid purchase request')
      used = true
      return submit(request)
    }
  }
  function review(kind: ProductKey, authorize: Authorize): Transport {
    const { metadata } = products[kind]
    const read = connect(authorize)
    return async (request) => {
      const receipts = request.method === 'POST' && request.url === receiptUrl(metadata.api)
      const result =
        metadata.api === 'serp' &&
        request.method === 'GET' &&
        request.body === undefined &&
        request.url.startsWith(resultRoot) &&
        taskId.safeParse(request.url.slice(resultRoot.length)).success
      if (!receipts && !result) throw new Error('Invalid receipt request')
      return read(request)
    }
  }
  return { prepare, review }
}
