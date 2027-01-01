import { localVolumeSigns, type LocalVolumeOrder } from '@crawlfoundry/contracts/local-volume'
import { isLinkLogin } from '../connect-relay/account.ts'
import { checkRelay } from '../connect-relay/checks.ts'
import { untilStop, type Purchase } from '../purchase-stop.ts'
import { dataAccount } from './dataforseo-client.ts'
import { nativeConfig } from './dataforseo-config.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import { apiRoot, products } from './dataforseo-products.ts'
import {
  localVolumeBody,
  localVolumeReceipt,
  readLocalVolume,
  type LocalVolumeAnswer,
  type LocalVolumeReceipt,
  type LocalVolumeRequest,
} from './local-volume-protocol.ts'
import type { MarketSupplier } from './market-supplier.ts'
import { asJson, type Transport } from './provider-http.ts'

const product = 'localKeywordMetrics'
const { path } = products[product]
// Together shorter than the lease of 90 seconds, so the answer can still be stored.
export const localVolumeWindow = { check: 45_000, send: 40_000 }
// Without an answer for this long the supplier is down. A shorter wait began too late to tell.
const silent = 10_000
// Processed, so the listed amount is what it cost: complete, nothing found, or in part. Every
// other status is still running or names a refused try, which is no receipt of this order.
const billed = ['20000', '40102', '40106']

async function within<T, R>(work: Promise<T>, ms: number, late: R): Promise<T | R> {
  let timer: NodeJS.Timeout | undefined
  const over = new Promise<R>((done) => {
    timer = setTimeout(() => done(late), ms)
  })
  try {
    return await Promise.race([work, over])
  } finally {
    clearTimeout(timer)
  }
}

// The played supplier answers in the real format, so a demo and the tests take the same
// way as a purchase. It needs an account in that format, which never leaves the process.
export function playedAccount(config: MarketSupplier, eurPerUsd: string): MarketSupplier {
  const { organizationId, workspaceId, customerId, grantId, keepCopy } = config
  const { validUntil, priceVersion, dailyBudgetCents } = config
  return nativeConfig.parse({
    provider: 'dataforseo',
    ...{ organizationId, workspaceId, customerId, grantId, keepCopy },
    ...{ validUntil, priceVersion, dailyBudgetCents, eurPerUsd },
    login: 'simulation',
    password: 'simulation',
    keywords: true,
  })
}

type Refused = NonNullable<LocalVolumeOrder['failure']>
export type LocalVolumeResult =
  // Nothing left. outage: the supplier did not even answer the free account check.
  | { state: 'unsent'; outage: boolean }
  | { state: 'refused'; reason: Refused }
  // raw is kept when the values or the costs could not be read.
  | (Exclude<LocalVolumeAnswer, { state: 'refused' }> & { raw?: string })

// Checks the account for free, then sends once. dispatch records the order as sent and
// permits the call, so nothing leaves without it.
export async function buyLocalVolume(
  config: MarketSupplier,
  request: LocalVolumeRequest,
  maximumUsd: string,
  purchase: Purchase,
  hooks: { dispatch: () => Promise<boolean>; reached: () => Promise<unknown> },
  send?: Transport,
): Promise<LocalVolumeResult> {
  const client = dataAccount(config, send).for({ operation: request.id, product, once: true })
  let sentAt: number | undefined
  const valid = () => Date.now() < config.validUntil
  const authorize = async () => {
    if (sentAt !== undefined || !valid() || !purchase.leave()) return false
    if (!(await hooks.dispatch())) return false
    sentAt = Date.now()
    return true
  }
  const checked = await untilStop(
    within(
      client.prepare(product, maximumUsd, authorize, () =>
        Promise.resolve(valid() && !purchase.stop.aborted),
      ),
      localVolumeWindow.check,
      'late' as const,
    ),
    purchase.stop,
    'stopped' as const,
  )
  if (checked === 'stopped') return { state: 'unsent', outage: false }
  // A supplier that never answers is an outage. Waiting for our own pace is none.
  if (checked === 'late') return { state: 'unsent', outage: (client.silentMs?.() ?? 0) >= silent }
  if (checked !== 'busy' || client.limited()) await hooks.reached()
  // Our own speed is no outage. An ended tariff is, for this order, a missing one.
  if (checked === 'busy')
    return valid()
      ? { state: 'unsent', outage: !client.limited() }
      : { state: 'refused', reason: 'tariff' }
  if (typeof checked !== 'function')
    return { state: 'refused', reason: checked === 'declined' ? 'rejected' : checked }
  let raw: string | undefined
  try {
    raw = await within(
      checked({ url: apiRoot + path, method: 'POST', ...asJson(localVolumeBody(request)) }),
      localVolumeWindow.send,
      undefined,
    )
  } catch {
    // Lost on the way. Whether it was billed shows only the receipt.
  }
  if (sentAt === undefined) return { state: 'unsent', outage: false }
  if (raw === undefined) return { state: 'unclear' }
  const answer = readLocalVolume(raw, { ...request, sentAt })
  return answer.state === 'unreadable' || answer.state === 'unclear' ? { ...answer, raw } : answer
}

// A dispatched Connect order may only be fetched, even when the relay has no record of it.
export async function collectLocalVolume(
  config: MarketSupplier,
  request: LocalVolumeRequest & { sentAt: number },
): Promise<LocalVolumeResult | null> {
  const account = config.dataforseo
  if (!account || !isLinkLogin(account.login)) return null
  const reply = await checkRelay(account.password)
    .part({ action: 'fetch', operation: request.id, part: 1 })
    .catch(() => null)
  if (reply?.state === 'failed' && reply.free) return { state: 'refused', reason: 'rejected' }
  if (reply?.state !== 'answered') return { state: 'unclear' }
  const answer = readLocalVolume(reply.answer, request)
  return answer.state === 'unreadable' ? { ...answer, raw: reply.answer } : answer
}

// Free. The receipt proves the costs, never the values.
export async function findLocalVolume(
  config: MarketSupplier,
  order: Omit<LocalVolumeRequest, 'phrases'> & { ordered: number; sentAt: number },
  stop: AbortSignal,
  send?: Transport,
): Promise<LocalVolumeReceipt | null> {
  const client = dataAccount(config, send)
  const read = client.review(product, () => Promise.resolve(!stop.aborted))
  const [row] = (await findReceipts(read, path, [order.id], order.sentAt)) ?? []
  if (!row || !billed.includes(row.status)) return null
  return localVolumeReceipt(row.metadata, order) ? { taskId: row.id, externalUsd: row.costUsd } : null
}

const seed = (text: string) =>
  [...text].reduce((value, char) => (value * 31 + char.codePointAt(0)!) % 1_000_003, 7)
export function simulateLocalVolume(): Transport {
  let count = 0
  const reply = (at: string, data: object, cost: number, result: unknown[] | null, status = 20000) => {
    const id = `0000${String(++count).padStart(4, '0')}-0000-4000-8000-${String(Date.now()).padStart(12, '0').slice(-12)}`
    const task = {
      id,
      status_code: status,
      path: ['v3', ...at.split('/')],
      data: { ...products[product].metadata, ...data },
      cost,
      result_count: result?.length ?? 0,
      result,
    }
    return JSON.stringify({
      status_code: 20000,
      cost,
      tasks_count: 1,
      tasks_error: Number(!result),
      tasks: [task],
    })
  }
  const live = { priority_normal: [{ cost_type: 'per_request', cost: 0.09 }] }
  const account = {
    money: { balance: 1000 },
    price: { keywords_data: { google_ads: { search_volume: { live } } } },
  }
  return ({ url, body }) => {
    const at = url.slice(apiRoot.length)
    if (at === 'appendix/user_data') return Promise.resolve(reply(at, {}, 0, [account]))
    // Nothing is ever lost here, so no receipt has to be found.
    if (at.endsWith('/id_list')) return Promise.resolve(reply(at, {}, 0, []))
    if (at !== path || !body) return Promise.reject(new Error('Unexpected simulation request'))
    const [sent] = JSON.parse(body) as ReturnType<typeof localVolumeBody>
    if (!sent) return Promise.reject(new Error('Unexpected simulation request'))
    // As the real one: a single refused sign fails the whole task, free of charge.
    if (sent.keywords.some((keyword) => localVolumeSigns.test(keyword)))
      return Promise.resolve(reply(at, sent, 0, null, 40501))
    const now = new Date()
    const rows = sent.keywords.map((keyword) => {
      const value = seed(keyword + String(sent.location_code))
      const volume = value % 9 === 0 ? null : (value % 90) * 10
      return {
        keyword,
        spell: null,
        location_code: sent.location_code,
        language_code: sent.language_code,
        search_volume: volume,
        competition_index: volume === null ? null : value % 101,
        cpc: volume === null ? null : (value % 400) / 100,
        monthly_searches:
          volume === null
            ? null
            : Array.from({ length: 12 }, (_, index) => {
                const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1 - index, 1))
                return {
                  year: day.getUTCFullYear(),
                  month: day.getUTCMonth() + 1,
                  search_volume: Math.max(0, volume + (((value + index * 7) % 5) - 2) * 10),
                }
              }),
      }
    })
    return Promise.resolve(reply(at, sent, 0.09, rows))
  }
}
