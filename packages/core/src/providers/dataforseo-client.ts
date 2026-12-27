import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { MarketSupplier } from './market-supplier.ts'
import { ProviderError } from '../fault.ts'
import { transportFor, type Transport } from './provider-http.ts'
import { validNative } from './dataforseo-config.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { decimal, units } from '../amount.ts'
import { free, invoiceJson, taskId } from './dataforseo-protocol.ts'
import { reportKind } from '@crawlfoundry/contracts/market-reports'
import { isLinkLogin, relayAccount, type Order } from '../connect-relay/account.ts'
import type { AppProvider } from '@crawlfoundry/contracts/visibility'
import {
  apiRoot,
  appProducts,
  bulkProducts,
  businessProducts,
  discoveryProducts,
  mapsResultRoot,
  products,
  receiptUrl,
  resultRoot,
  reviewsResultRoot,
  serpProducts,
  type BulkProduct,
  type BusinessProduct,
  type DiscoveryProduct,
  type ProductKey,
  type SerpProduct,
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

const only = (rates: z.infer<typeof rateList>['priority_normal'], usd: string) =>
  rates.length === 1 && rates[0]?.cost_type === 'per_request' && units(rates[0].cost) === units(usd)
const queued = z.object({
  task_post: z.object({ priority_high: rateList.shape.priority_normal }),
  task_get: rateList,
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
export type Refusal = 'balance' | 'rates' | 'tariff' | 'account' | 'busy' | 'declined'

// Inspect only the subscribed product. Optional paid modifiers are never requested.
// No account details or balance are returned, logged or cached here.
function covers(raw: string, kind: ProductKey, maximumUsd: string): Refusal | null {
  const { money, price } = reply.parse(invoiceJson(raw)).tasks[0].result[0]
  const { metadata, baseUsd, rowUsd } = products[kind]
  const api = z.record(z.string(), z.unknown()).parse(price[metadata.api])
  const live = z.object({ live: rateList })
  const short = () =>
    units(money.balance) < units(DecimalAmount.parse(maximumUsd)) ? ('balance' as const) : null
  // One price per task. An extra line, such as a price per keyword, would change the maximum.
  if (metadata.api === 'keywords_data') {
    const ads = z.object({ search_volume: live }).parse(api[metadata.se])
    const [only, ...more] = ads.search_volume.live.priority_normal
    const same = only?.cost_type === 'per_request' && units(only.cost) === units(baseUsd)
    return same && !more.length ? short() : 'rates'
  }
  // One price per page of ten results. Nothing is fetched later.
  if (metadata.function === 'live') {
    const [only, ...more] = z.object({ advanced: rateList }).parse(api.live).advanced.priority_normal
    const same = only?.cost_type === 'per_request' && units(only.cost) === units(baseUsd)
    return same && !more.length ? short() : 'rates'
  }
  // One price per listing, or per ten reviews of the fast queue. Fetching them later is free.
  if (metadata.api === 'business_data') {
    const entry = z.record(z.string(), z.unknown()).parse(api[metadata.se])[metadata.function]
    if (metadata.function === 'my_business_info')
      return only(live.parse(entry).live.priority_normal, baseUsd) ? short() : 'rates'
    const { task_post, task_get } = queued.parse(entry)
    return only(task_post.priority_high, baseUsd) && only(task_get.priority_normal, '0')
      ? short()
      : 'rates'
  }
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
  return short()
}

// Both queues of an app must cost what the catalogue says, and fetching must be free. An entry in
// any other form is no confirmation.
const appRates = z.object({
  llm_scraper: z.object({
    task_post: rateList.extend({ priority_high: rateList.shape.priority_normal }),
    task_get: z.object({ advanced: rateList }).optional(),
  }),
})
function coversApp(raw: string, provider: AppProvider, maximumUsd: string): Refusal | null {
  const { money, price } = reply.parse(invoiceJson(raw)).tasks[0].result[0]
  const { engine, standard, priority } = appProducts[provider]
  const api = z.record(z.string(), z.unknown()).parse(price.ai_optimization)
  const { task_post: post, task_get: get } = appRates.parse(api[engine]).llm_scraper
  if (
    !only(post.priority_normal, standard) ||
    !only(post.priority_high, priority) ||
    (get && !only(get.advanced.priority_normal, '0'))
  )
    return 'rates'
  return units(money.balance) < units(maximumUsd) ? 'balance' : null
}

// Status codes of the supplier, at the top or on the task. 20000 is success.
// Payment codes end the order as a short balance, login and suspension codes as
// a refused account. Every other code counts as a busy check that is tried again.
// The rate limit 40202 and the parallel limit 40209 only say that we asked too fast.
const statuses = z
  .object({
    status_code: z.int(),
    tasks: z.array(z.object({ status_code: z.int() }).loose()).nullish(),
  })
  .loose()
export function statusOf(raw: string): 'ok' | 'throttled' | 'limited' | Refusal {
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    // An error page of a gateway says nothing about the tariff.
    return 'throttled'
  }
  const value = statuses.safeParse(body).data
  // An answer without a status is unreadable, asking again would not help.
  if (!value) return 'busy'
  const codes = [value.status_code, ...(value.tasks ?? []).map((t) => t.status_code)]
  const failed = codes.find((code) => code !== 20000)
  if (failed === undefined) return 'ok'
  return refusalOf(failed)
}
export function refusalOf(failed: number): 'balance' | 'account' | 'limited' | 'throttled' {
  if (failed === 40200 || failed === 40210) return 'balance'
  if (failed === 40201 || (failed >= 40100 && failed < 40200)) return 'account'
  return failed === 40202 || failed === 40209 ? 'limited' : 'throttled'
}

// The supplier allows six account checks per minute and login. A burst of
// parts shares this budget per process: real checks wait for a free slot,
// a throttled answer waits and asks again. Only call times are kept.
export const accountPace = {
  perMinute: 5,
  retries: [10000, 20000],
  sleep: (ms: number, signal?: AbortSignal): Promise<void> =>
    delay(ms, undefined, { signal }).catch((error: unknown) => {
      if (!signal?.aborted) throw error
    }),
}
const recent = new Map<string, number[]>()
async function slot(key: string, signal?: AbortSignal) {
  while (!signal?.aborted) {
    const now = Date.now()
    const times = (recent.get(key) ?? []).filter((t) => t > now - 60000)
    if (times.length < accountPace.perMinute) {
      times.push(now)
      recent.set(key, times)
      return
    }
    await accountPace.sleep(Math.max(50, (times[0] ?? now) + 60000 - now + 50), signal)
  }
}

// The header shows what is left on the account. The supplier allows six checks per
// minute and purchases pace themselves to five, so this read neither waits for a
// slot nor takes one. During a full minute it gives way to them. Callers remember
// the amount and ask at most every few minutes. Nothing else leaves this function.
const balanceReply = z.object({
  ...free,
  tasks: z.tuple([z.object({ ...free, result: z.tuple([account.pick({ money: true })]) })]),
})
export const later = Symbol('later')
export async function accountBalance(
  settings: Credentials,
  override?: Transport,
): Promise<string | typeof later> {
  const times = recent.get(createHash('sha256').update(settings.login).digest('hex')) ?? []
  const lately = times.filter((t) => t > Date.now() - 60000)
  if (lately.length >= accountPace.perMinute) return later
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  const raw = await transportFor(() => Promise.resolve(true))(override)({
    method: 'GET',
    url: apiRoot + 'appendix/user_data',
    headers: { authorization },
  })
  return balanceReply.parse(invoiceJson(raw)).tasks[0].result[0].money.balance
}

// A Live answer is billed even if we stop listening, and it cannot be fetched again.
// 35 seconds is what our own leases of 90 leave for it (keyword-worker, dataforseo-market).
// A paired installation may give up before its hub and then reads the stored answer
// through status. Everything free or repeatable keeps the short default.
const liveTimeout = 35000
// A result page is fetched from the search engine while we wait, up to ten pages for one phrase.
// The lease of its order lasts 120 seconds from the moment it leaves (keyword-discovery-runner).
const liveSearchTimeout = 75000
const timeoutOf = (path: string) =>
  path.endsWith('/live') ? liveTimeout : path.endsWith('/live/advanced') ? liveSearchTimeout : undefined

// The AI tools have no price per row to compare, so their check covers the login and
// the prepaid balance. Their prices are fixed ceilings. Asked once per run of a check.
export async function accountFunds(
  settings: Credentials,
  maximumUsd: string,
  override?: Transport,
): Promise<Refusal | null> {
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  try {
    if (!override) await slot(createHash('sha256').update(settings.login).digest('hex'))
    const raw = await transportFor(() => Promise.resolve(true))(override)({
      method: 'GET',
      url: apiRoot + 'appendix/user_data',
      headers: { authorization },
    })
    const status = statusOf(raw)
    if (status === 'throttled' || status === 'limited') return 'busy'
    if (status !== 'ok') return status
    const { balance } = balanceReply.parse(invoiceJson(raw)).tasks[0].result[0].money
    return units(balance) < units(DecimalAmount.parse(maximumUsd)) ? 'balance' : null
  } catch {
    return 'busy'
  }
}

type Authorize = () => Promise<boolean>
const researched: readonly string[] = [
  ...discoveryProducts,
  ...serpProducts,
  ...businessProducts,
  'searchHistory',
]
const isDiscovery = (
  kind: ProductKey,
): kind is DiscoveryProduct | SerpProduct | BusinessProduct | 'searchHistory' =>
  researched.includes(kind)
const isBulk = (kind: ProductKey): kind is BulkProduct =>
  (bulkProducts as readonly string[]).includes(kind)

// Both live SERP modes use the advanced normal rate. The organic request
// allows one extra asynchronous overview. AI mode costs two base units.
// Only this fixed payload shape is priced, with one result page, no add-ons.
// Why the account cannot pay for it, null when it can.
export async function liveSearchRefusal(
  login: string,
  authorization: string,
  maximumUsd: string,
  authorize: Authorize,
  override?: Transport,
): Promise<'balance' | 'unavailable' | null> {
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
    const priced =
      normal.length === 1 &&
      normal[0]?.cost_type === 'per_request' &&
      units(normal[0].cost) === units('0.002') &&
      cap >= 2n * units(normal[0].cost)
    if (!priced) return 'unavailable'
    return units(money.balance) >= cap ? null : 'balance'
  } catch {
    return 'unavailable'
  }
}

// Only a successful preflight can create a single-use paid transport.
// Reconciliation receives a different capability with no purchase endpoint.
export type DataAccount = Pick<
  ReturnType<typeof authorizedAccount>,
  'prepare' | 'review' | 'limited' | 'repeats'
> &
  // Only an account that asks the supplier itself knows how long it has been silent.
  Partial<Pick<ReturnType<typeof authorizedAccount>, 'silentMs'>> & {
    for: (order?: Order) => DataAccount
  }
// checkValid: how long one account check covers further requests of this order.
export function dataAccount(config: MarketSupplier, override?: Transport, checkValid = 0): DataAccount {
  const settings = config.dataforseo
  if (!settings || !validNative(config)) throw new Error('Invalid direct account')
  // A module needs the operator's tariff for its parent market kind.
  const entitled = (kind: ProductKey) => {
    if (kind === 'domainSnapshot' || kind === 'marketLinks') return !!config[kind]
    if (kind === 'metrics' || kind === 'serp' || kind === 'tracking' || kind === 'maps')
      return settings.keywords
    if (isDiscovery(kind) || kind === 'localKeywordMetrics') return settings.keywords
    if (isBulk(kind)) return !!config[kind === 'bulkTraffic' ? 'domainSnapshot' : 'marketLinks']
    return !!config[reportKind(kind)]
  }
  return isLinkLogin(settings.login)
    ? relayAccount(settings, entitled)
    : authorizedAccount(settings, entitled, override, checkValid)
}

type Credentials = Pick<NonNullable<MarketSupplier['dataforseo']>, 'login' | 'password'>
export function hostedMetricsAccount(settings: Credentials, override?: Transport) {
  return authorizedAccount(settings, (kind) => kind === 'metrics', override)
}
// The Cloud account. Which of these products may be sold is decided in SQL.
export function hostedKeywordAccount(settings: Credentials, override?: Transport) {
  return authorizedAccount(
    settings,
    (kind) => kind === 'metrics' || kind === 'serp' || kind === 'tracking' || kind === 'maps',
    override,
  )
}
export function connectMetricsAccount(settings: Credentials, override?: Transport) {
  const service = hostedMetricsAccount(settings, override)
  return {
    prepare: (maximum: string, authorize: Authorize, stop?: AbortSignal) =>
      service.prepare('metrics', maximum, authorize, authorize, stop),
    review: (authorize: Authorize) => service.review('metrics', authorize),
  }
}

// Orders and fetches answers from the apps. Up to 100 questions leave in one request, which gets a
// minute. Nothing else can be bought with it.
export function appAnswerAccount(settings: Credentials, override?: Transport) {
  const { preflight, connect } = authorizedAccount(settings, () => false, override)
  return {
    covers: (provider: AppProvider, maximumUsd: string, authorize: Authorize) =>
      preflight((raw) => coversApp(raw, provider, maximumUsd), authorize),
    submit: (provider: AppProvider, body: string) =>
      connect(
        () => Promise.resolve(true),
        60000,
      )({
        method: 'POST',
        url: apiRoot + appProducts[provider].path + '/task_post',
        headers: { 'content-type': 'application/json' },
        body,
      }),
    read: (provider: AppProvider, id: string, authorize: Authorize) =>
      connect(authorize)({
        method: 'GET',
        url: apiRoot + appProducts[provider].path + '/task_get/advanced/' + taskId.parse(id),
      }),
    finished: (provider: AppProvider, authorize: Authorize) =>
      connect(authorize)({
        method: 'GET',
        url: apiRoot + appProducts[provider].path + '/tasks_ready',
      }),
  }
}

function authorizedAccount(
  settings: Credentials,
  entitled: (kind: ProductKey) => boolean,
  override?: Transport,
  checkValid = 0,
) {
  const pace = createHash('sha256').update(settings.login).digest('hex')
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  // The last refused check only met the supplier's speed limit.
  let limited = false
  // Since when the check waits for an answer. Our own pace and pauses do not count.
  let askedAt: number | undefined
  // The last accepted check of an order and the maximum approved since. Its
  // balance has to cover that sum, so a reused check never approves more than
  // a new one would have.
  let checked: { raw: string; at: number; approved: bigint } | undefined
  const connect = (authorize: Authorize, timeout?: number): Transport => {
    const send = transportFor(authorize, timeout)(override)
    return (req) => send({ ...req, headers: { ...req.headers, authorization } })
  }
  async function preflight(
    covered: (raw: string) => Refusal | null,
    canPreview: Authorize,
    signal?: AbortSignal,
  ): Promise<Refusal | null> {
    // A check without an answer, such as a rate limit during a burst of parts,
    // waits and asks again. An ambiguous tariff or a short balance ends the order.
    let refusal: Refusal | null = 'busy'
    limited = false
    askedAt = undefined
    for (let attempt = 0; attempt <= accountPace.retries.length; attempt++) {
      if (signal?.aborted) return 'busy'
      if (attempt > 0) await accountPace.sleep(accountPace.retries[attempt - 1] ?? 0, signal)
      if (!override) await slot(pace, signal)
      if (signal?.aborted) return 'busy'
      let raw: string
      try {
        // Kept over tries that failed, so a supplier that never answers shows as silent.
        askedAt ??= Date.now()
        raw = await connect(canPreview)({ method: 'GET', url: apiRoot + 'appendix/user_data', signal })
      } catch (error) {
        // Without the permission to look, such as after the day changed, stop.
        if (signal?.aborted || !(await canPreview())) return 'busy'
        limited = error instanceof ProviderError && error.issue === 'quota'
        if (limited) askedAt = undefined
        continue
      }
      askedAt = undefined
      try {
        const status = statusOf(raw)
        limited = status === 'limited'
        if (status === 'throttled' || status === 'limited') continue
        if (status !== 'ok') return status
        refusal = covered(raw)
      } catch {
        refusal = 'rates'
      }
      break
    }
    return refusal
  }
  async function prepare(
    kind: ProductKey,
    maximumUsd: string,
    authorize: Authorize,
    canPreview = authorize,
    stop?: AbortSignal,
  ): Promise<Transport | Refusal> {
    const product = products[kind]
    if (!product || !entitled(kind)) return 'tariff'
    const purchase = () => {
      // The time limit starts here, so the wait for the check never shortens the purchase.
      const submit = connect(authorize, timeoutOf(product.path))
      let used = false
      const send: Transport = async (request) => {
        if (used || request.method !== 'POST' || request.url !== apiRoot + product.path || !request.body)
          throw new Error('Invalid purchase request')
        used = true
        return submit(request)
      }
      return send
    }
    if (checked && Date.now() - checked.at < checkValid) {
      const approved = checked.approved + units(maximumUsd)
      if (covers(checked.raw, kind, decimal(approved)) === null) {
        checked.approved = approved
        return purchase()
      }
    }
    checked = undefined
    // Only this order is remembered. Answers from the apps check the account every time.
    const refusal = await preflight(
      (raw) => {
        const refused = covers(raw, kind, maximumUsd)
        if (!refused && checkValid) checked = { raw, at: Date.now(), approved: units(maximumUsd) }
        return refused
      },
      canPreview,
      stop,
    )
    if (refusal) return refusal
    return purchase()
  }
  function review(kind: ProductKey, authorize: Authorize): Transport {
    const { metadata } = products[kind]
    const reviews = kind === 'businessReviews'
    const root = reviews ? reviewsResultRoot : kind === 'maps' ? mapsResultRoot : resultRoot
    const read = connect(authorize)
    return async (request) => {
      const receipts = request.method === 'POST' && request.url === receiptUrl(metadata.api)
      const result =
        (metadata.api === 'serp' || reviews) &&
        request.method === 'GET' &&
        request.body === undefined &&
        request.url.startsWith(root) &&
        taskId.safeParse(request.url.slice(root.length)).success
      if (!receipts && !result) throw new Error('Invalid receipt request')
      return read(request)
    }
  }
  const account = {
    preflight,
    connect,
    prepare,
    review,
    limited: () => limited,
    silentMs: () => (askedAt === undefined ? 0 : Date.now() - askedAt),
    // A second request would be a second purchase. Only a receipt tells.
    repeats: false,
    // This account knows its purchases by their own tags.
    for: () => account as DataAccount,
  }
  return account
}
