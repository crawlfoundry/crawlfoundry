import { createHash } from 'node:crypto'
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

// Why the account check refuses a purchase. balance: the prepaid supplier balance
// is below the maximum. rates: the supplier rate card differs from the catalogue.
// tariff: the operator did not enable the area. account: the supplier refuses the
// login or suspended the account. busy: the check stayed throttled or unanswered.
export type Refusal = 'balance' | 'rates' | 'tariff' | 'account' | 'busy'

// Inspect only the subscribed product. Optional paid modifiers are never requested.
// No account details or balance are returned, logged or cached.
function covers(raw: string, kind: ProductKey, maximumUsd: string): Refusal | null {
  const { money, price } = reply.parse(invoiceJson(raw)).tasks[0].result[0]
  const { metadata, baseUsd, rowUsd } = products[kind]
  const api = z.record(z.string(), z.unknown()).parse(price[metadata.api])
  const live = z.object({ live: rateList })
  const rates = (
    metadata.api === 'serp' ? rateList.parse(api.task_post) : live.parse(api[metadata.function]).live
  ).priority_normal
  const matches = (name: string, value: string) =>
    rates.some((r) => r.cost_type === name && units(r.cost) === units(value))
  if (!matches('per_request', baseUsd)) return 'rates'
  if (rowUsd !== null) {
    if (rates.length !== 2 || !matches('per_result', rowUsd)) return 'rates'
  } else {
    const read = z.object({ advanced: rateList }).parse(api.task_get).advanced.priority_normal
    if (
      rates.length !== 1 ||
      read.length !== 1 ||
      read[0]?.cost_type !== 'per_request' ||
      units(read[0].cost) !== 0n
    )
      return 'rates'
  }
  return units(money.balance) < units(DecimalAmount.parse(maximumUsd)) ? 'balance' : null
}

// Status codes of the supplier, at the top or on the task. 20000 is success.
// Payment codes end the order as a short balance, login and suspension codes as
// a refused account. Every other code, such as the rate limit 40202, a parallel
// limit or an outage, counts as a busy check that is tried again.
const statuses = z
  .object({
    status_code: z.int(),
    tasks: z.array(z.object({ status_code: z.int() }).loose()).nullish(),
  })
  .loose()
function statusOf(raw: string): 'ok' | 'throttled' | Refusal {
  const value = statuses.safeParse(JSON.parse(raw) as unknown).data
  // An answer without a status is unreadable, asking again would not help.
  if (!value) return 'busy'
  const codes = [value.status_code, ...(value.tasks ?? []).map((t) => t.status_code)]
  const failed = codes.find((code) => code !== 20000)
  if (failed === undefined) return 'ok'
  if (failed === 40200 || failed === 40210) return 'balance'
  if (failed === 40201 || (failed >= 40100 && failed < 40200)) return 'account'
  return 'throttled'
}

// The supplier allows six account checks per minute and login. A burst of
// parts shares this budget per process: real checks wait for a free slot,
// a throttled answer waits and asks again. Only call times are kept.
export const accountPace = {
  perMinute: 5,
  retries: [10000, 20000],
  sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
}
const recent = new Map<string, number[]>()
async function slot(key: string) {
  for (;;) {
    const now = Date.now()
    const times = (recent.get(key) ?? []).filter((t) => t > now - 60000)
    if (times.length < accountPace.perMinute) {
      times.push(now)
      recent.set(key, times)
      return
    }
    await accountPace.sleep(Math.max(50, (times[0] ?? now) + 60000 - now + 50))
  }
}

type Authorize = () => Promise<boolean>
const isDiscovery = (kind: ProductKey): kind is DiscoveryProduct =>
  (discoveryProducts as readonly string[]).includes(kind)

// Both live SERP modes use the advanced normal rate. The organic request
// allows one extra asynchronous overview. AI mode costs two base units.
// Only this fixed payload shape is priced, with one result page, no add-ons.
export async function coversLiveSearch(
  login: string,
  authorization: string,
  maximumUsd: string,
  authorize: Authorize,
  override?: Transport,
): Promise<boolean> {
  try {
    if (!override) await slot(createHash('sha256').update(login).digest('hex'))
    const raw = await transportFor(authorize)(override)({
      method: 'GET',
      url: apiRoot + 'appendix/user_data',
      headers: { authorization },
    })
    const { money, price } = reply.parse(invoiceJson(raw)).tasks[0].result[0]
    const { priority_normal: normal } = z
      .object({
        live: z.object({ advanced: rateList }),
      })
      .parse(price.serp).live.advanced
    const cap = units(DecimalAmount.parse(maximumUsd))
    return (
      normal.length === 1 &&
      normal[0]?.cost_type === 'per_request' &&
      units(normal[0].cost) === units('0.002') &&
      cap >= 2n * units(normal[0].cost) &&
      units(money.balance) >= cap
    )
  } catch {
    return false
  }
}

// Only a successful preflight can create a single-use paid transport.
// Reconciliation receives a different capability with no purchase endpoint.
export function dataAccount(config: MarketSupplier, override?: Transport) {
  const settings = config.dataforseo
  if (!settings || !validNative(config)) throw new Error('Invalid direct account')
  // A module needs the operator's tariff for its parent market kind.
  return authorizedAccount(
    settings,
    (kind) => {
      if (kind === 'domainSnapshot' || kind === 'marketLinks') return !!config[kind]
      if (kind === 'metrics' || kind === 'serp' || kind === 'tracking') return settings.keywords
      if (isDiscovery(kind)) return settings.keywords
      return !!config[reportKind(kind)]
    },
    override,
  )
}

type Credentials = Pick<NonNullable<MarketSupplier['dataforseo']>, 'login' | 'password'>
export function hostedMetricsAccount(settings: Credentials, override?: Transport) {
  return authorizedAccount(settings, (kind) => kind === 'metrics', override)
}
export function connectMetricsAccount(settings: Credentials, override?: Transport) {
  const service = hostedMetricsAccount(settings, override)
  return {
    prepare: (maximum: string, authorize: Authorize) => service.prepare('metrics', maximum, authorize),
    review: (authorize: Authorize) => service.review('metrics', authorize),
  }
}

function authorizedAccount(
  settings: Credentials,
  entitled: (kind: ProductKey) => boolean,
  override?: Transport,
) {
  const pace = createHash('sha256').update(settings.login).digest('hex')
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  const connect = (authorize: Authorize): Transport => {
    const send = transportFor(authorize)(override)
    return (req) => send({ ...req, headers: { ...req.headers, authorization } })
  }
  async function prepare(
    kind: ProductKey,
    maximumUsd: string,
    authorize: Authorize,
    canPreview = authorize,
  ): Promise<Transport | Refusal> {
    const product = products[kind]
    if (!product || !entitled(kind)) return 'tariff'
    // A check without an answer, such as a rate limit during a burst of parts,
    // waits and asks again. An ambiguous tariff or a short balance ends the order.
    let refusal: Refusal | null = 'busy'
    for (let attempt = 0; attempt <= accountPace.retries.length; attempt++) {
      if (attempt > 0) await accountPace.sleep(accountPace.retries[attempt - 1] ?? 0)
      if (!override) await slot(pace)
      let raw: string
      try {
        raw = await connect(canPreview)({ method: 'GET', url: apiRoot + 'appendix/user_data' })
      } catch {
        // Without the permission to look, such as after the day changed, stop.
        if (!(await canPreview())) return 'busy'
        continue
      }
      try {
        const status = statusOf(raw)
        if (status === 'throttled') continue
        if (status !== 'ok') return status
        refusal = covers(raw, kind, maximumUsd)
      } catch {
        refusal = 'rates'
      }
      break
    }
    if (refusal) return refusal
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
