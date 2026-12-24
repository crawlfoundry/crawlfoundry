import { z } from 'zod'
import { AreaDepth } from '@crawlfoundry/contracts/documents'
import { areaUnitPrice } from '../area-price.ts'
import { Market, Phrase, PublicPage, normalize } from '@crawlfoundry/contracts/keywords'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { decimal, units } from '../amount.ts'
import type { KeywordSource } from '../keyword-worker.ts'
import type { Order } from '../connect-relay/account.ts'
import { Unbought, Unsettled, type PartReason } from '../fault.ts'
import type { Refusal } from './dataforseo-client.ts'
import { keywordAccount } from './dataforseo-keywords.ts'
import { searchReceipts } from './dataforseo-lookup.ts'
import { apiRoot, products, resultRoot } from './dataforseo-products.ts'
import { keywordTag, taskId } from './dataforseo-protocol.ts'
import { areaData, areaResponse, encodePhrase, hasOperator } from './keyword-data-protocol.ts'
import { publicUrl, utc } from './keyword-data-values.ts'
import { asJson, type Transport } from './provider-http.ts'

const point = z
  .strictObject({
    lat: z.number().gt(-90).lt(90),
    lon: z.number().min(-180).lt(180),
    phrase: Phrase.refine((value) => !hasOperator(normalize(value))),
    language: Market.shape.language,
    device: Market.shape.device,
    depth: AreaDepth,
    tag: keywordTag,
  })
  .refine(({ lat, lon }) => [lat, lon].every((value) => Number(value.toFixed(7)) === value))
const batch = z
  .array(point)
  .min(1)
  .max(100)
  .refine((rows) => new Set(rows.map((r) => r.tag)).size === rows.length)
  .refine((rows) => {
    const keys = rows.map((r) =>
      JSON.stringify([r.lat, r.lon, normalize(r.phrase), r.language, r.device]),
    )
    return new Set(keys).size === rows.length
  })
const ticket = z.strictObject({ tag: keywordTag, taskId, costUsd: DecimalAmount })
export type AreaTarget = Omit<z.infer<typeof point>, 'language'> & { language: string }
export type AreaTicket = z.infer<typeof ticket>
type Authorized = () => Promise<boolean>
type Acceptance =
  | { state: 'submitted'; tickets: AreaTicket[]; costUsd: string }
  // `unbought` is proven, `unknown` is not. Only Connect can name a reason.
  | { state: 'unknown'; reason?: PartReason }
  | { state: 'unbought' }
  // A readable answer or a list read to its end. Asking again brings the same.
  | { state: 'missing' }
  | { state: 'conflict' }
type Reading =
  { state: 'pending' } | { state: 'complete'; urls: string[] | null; costUsd: string | null }
const unknown = { state: 'unknown' } as const
const conflict = { state: 'conflict' } as const
const failed = (error: unknown): Acceptance => {
  if (error instanceof Unbought) return { state: 'unbought' }
  return error instanceof Unsettled ? { state: 'unknown', reason: error.reason } : unknown
}

// The third coordinate is the provider's point precision in millimetres.
// The radius of the whole customer grid is never a search radius.
function coordinate(target: AreaTarget) {
  const part = (n: number) => n.toFixed(7).replace(/\.?0+$/u, '')
  return [part(target.lat), part(target.lon), 200].join(',')
}

function request(target: AreaTarget) {
  return {
    keyword: encodePhrase(target.phrase),
    location_coordinate: coordinate(target),
    language_code: target.language,
    device: target.device,
    depth: target.depth,
    max_crawl_pages: target.depth / 10,
    tag: target.tag,
    priority: 1,
    resolve_poisoned_results: false,
    load_async_ai_overview: false,
  }
}

function matches(target: AreaTarget, data: z.infer<typeof areaData>, stage: 'task_post' | 'task_get') {
  const phrase = data.keyword && normalize(data.keyword)
  return (
    data.api === 'serp' &&
    data.function === stage &&
    data.se === 'google' &&
    data.se_type === 'organic' &&
    data.tag === target.tag &&
    data.location_coordinate === coordinate(target) &&
    data.location_name === undefined &&
    data.location_code === undefined &&
    data.keywords === undefined &&
    (phrase === normalize(target.phrase) || phrase === normalize(encodePhrase(target.phrase))) &&
    data.language_code === target.language &&
    data.device === target.device &&
    (!data.os || data.os === (target.device === 'desktop' ? 'windows' : 'android')) &&
    data.depth === target.depth &&
    data.max_crawl_pages === target.depth / 10
  )
}

// What was sent is collected at the price of its approval, not at today's.
function maximum(source: KeywordSource, target: AreaTarget, unitUsd?: string) {
  return units(unitUsd ?? areaUnitPrice(source.rates, target.depth))
}
function accepted(
  targets: readonly AreaTarget[],
  tickets: AreaTicket[],
  cap: (target: AreaTarget) => bigint,
): Acceptance {
  let total = 0n
  for (const [i, target] of targets.entries()) {
    const item = tickets[i]
    if (!item || item.tag !== target.tag || units(item.costUsd) > cap(target)) return conflict
    total += units(item.costUsd)
  }
  return { state: 'submitted', tickets, costUsd: decimal(total) }
}

// The scheduler persists the tags and marks the batch sent in authorize.
// A transport error after that point can only lead to a receipt lookup.
export async function submitArea(
  source: KeywordSource,
  targets: readonly AreaTarget[],
  maximumUsd: string,
  authorize: Authorized,
  canPreview = authorize,
  order?: Order,
): Promise<Acceptance | { state: 'refused'; reason: Refusal | 'invalid' }> {
  const account = keywordAccount(source, order)
  const rows = batch.safeParse(targets).data
  if (
    !account ||
    !rows ||
    !DecimalAmount.safeParse(maximumUsd).success ||
    rows.reduce((sum, row) => sum + maximum(source, row), 0n) !== units(maximumUsd)
  )
    return { state: 'refused', reason: 'invalid' }
  const valid = () => source.rates.validUntil > Date.now()
  if (!valid()) return { state: 'refused', reason: 'tariff' }
  let permitted = false
  const send = await account.prepare(
    'tracking',
    maximumUsd,
    async () => {
      permitted = valid() && (await authorize())
      return permitted
    },
    canPreview,
  )
  if (typeof send === 'string') return { state: 'refused', reason: send }
  try {
    return await post(rows, send, (row) => maximum(source, row))
  } catch (error) {
    return permitted ? failed(error) : { state: 'refused', reason: 'busy' }
  }
}
async function post(
  rows: readonly AreaTarget[],
  send: Transport,
  cap: (target: AreaTarget) => bigint,
): Promise<Acceptance> {
  const raw = await send({
    method: 'POST',
    url: apiRoot + products.tracking.path,
    ...asJson(rows.map(request)),
  })
  const result = areaResponse(raw)
  if (result.costUsd === null || result.tasks.size !== rows.length) return conflict
  const tickets: AreaTicket[] = []
  for (const row of rows) {
    const task = result.tasks.get(row.tag)
    if (
      !task ||
      task.status_code !== 20100 ||
      task.result_count !== 0 ||
      !matches(row, task.data, 'task_post')
    )
      return conflict
    tickets.push({ tag: row.tag, taskId: task.id, costUsd: task.cost })
  }
  return accepted(rows, tickets, cap)
}

export async function recoverArea(
  source: KeywordSource,
  targets: readonly AreaTarget[],
  sentAt: number,
  authorize: Authorized,
  order?: Order,
  terms: { unitUsd?: string; after?: number } = {},
): Promise<Acceptance> {
  const account = keywordAccount(source, order)
  const rows = batch.safeParse(targets).data
  if (!account || !rows) return unknown
  const cap = (row: AreaTarget) => maximum(source, row, terms.unitUsd)
  if (account.repeats) return post(rows, account.review('tracking', authorize), cap).catch(failed)
  const search = await searchReceipts(
    account.review('tracking', authorize),
    products.tracking.path,
    rows.map((row) => row.tag),
    sentAt,
    { account: source.rates.accountId, after: terms.after ?? 0 },
  )
  if (search.state === 'unread') return unknown
  if (search.state !== 'found') return search
  const { receipts } = search
  const tickets: AreaTicket[] = []
  for (const [i, row] of rows.entries()) {
    const receipt = receipts[i]
    if (!receipt || !['20100', '20000', '40601', '40602', '40102', '40106'].includes(receipt.status))
      return conflict
    const data = areaData.safeParse(receipt.metadata).data
    if (
      !data ||
      !matches(row, data, 'task_post') ||
      data.priority !== 1 ||
      data.resolve_poisoned_results !== false ||
      data.load_async_ai_overview !== false
    )
      return conflict
    tickets.push({ tag: row.tag, taskId: receipt.id, costUsd: receipt.costUsd })
  }
  return accepted(rows, tickets, cap)
}

const result = z.object({
  type: z.literal('organic'),
  keyword: z.string(),
  language_code: z.string(),
  device: Market.shape.device.optional(),
  datetime: utc,
  spell: z.null().optional(),
  pages_count: z.int().positive().max(10).optional(),
  items_count: z.int().positive(),
  items: z
    .array(
      z.object({
        type: z.string().min(1),
        page: z.int().positive().optional(),
        rank_group: z.unknown().optional(),
        domain: z.unknown().optional(),
        url: z.unknown().optional(),
      }),
    )
    .max(250),
})

// Array positions are ranks. A collision caused by removing private parameters
// ends the representable prefix. Still validate the rest of the response.
function urlsOf(raw: unknown, target: AreaTarget) {
  const found = result.safeParse(raw).data
  if (
    !found ||
    normalize(found.keyword) !== normalize(target.phrase) ||
    found.language_code !== target.language ||
    (found.device && found.device !== target.device) ||
    found.items.length !== found.items_count
  )
    return null
  const urls: string[] = []
  const positions = new Map<string, number>()
  let rank = 0
  let page = 0
  for (const [index, row] of found.items.entries()) {
    if (found.pages_count !== undefined) {
      if (!row.page || row.page < page || row.page > page + 1 || row.page > found.pages_count)
        return null
      page = row.page
    }
    if (row.type !== 'organic') continue
    const safe = publicUrl(row.url, row.domain)
    if (
      !safe ||
      !PublicPage.safeParse(safe.url).success ||
      row.rank_group !== ++rank ||
      (row.domain !== undefined && row.domain !== new URL(safe.url).hostname)
    )
      return null
    const first = positions.get(safe.url)
    if (first !== undefined) {
      const previous = found.items[first]?.url
      if (
        previous === row.url ||
        (!safe.reduced && !(typeof previous === 'string' && /[?#]/.test(previous)))
      )
        return null
    } else positions.set(safe.url, index)
    if (first === undefined && urls.length === rank - 1) urls.push(safe.url)
  }
  if (
    !urls.length ||
    rank > target.depth ||
    (found.pages_count !== undefined && (page !== found.pages_count || page > target.depth / 10))
  )
    return null
  return urls
}

// GET may repeat the price of POST. It never represents a second purchase.
export async function pollArea(
  source: KeywordSource,
  target: AreaTarget,
  saved: AreaTicket,
  authorize: Authorized,
  sentAt?: number,
  order?: Order,
  unitUsd?: string,
): Promise<Reading> {
  const account = keywordAccount(source, order)
  const row = point.safeParse(target).data
  const proof = ticket.safeParse(saved).data
  const pending = { state: 'pending' } as const
  if (
    !account ||
    !row ||
    !proof ||
    row.tag !== proof.tag ||
    units(proof.costUsd) > maximum(source, row, unitUsd)
  )
    return pending
  try {
    const read = account.review('tracking', authorize)
    const result = areaResponse(await read({ method: 'GET', url: resultRoot + proof.taskId }))
    const task = result.tasks.get(row.tag)
    if (
      !task ||
      task.id !== proof.taskId ||
      result.tasks.size !== 1 ||
      result.costUsd === null ||
      !matches(row, task.data, 'task_get') ||
      units(task.cost) > units(proof.costUsd) ||
      task.status_code === 20100 ||
      task.status_code === 40601 ||
      task.status_code === 40602
    )
      return pending
    const raw = task.result?.[0]
    if (sentAt !== undefined && task.status_code === 20000) {
      const observed = z.object({ datetime: utc }).safeParse(raw).data?.datetime
      if (!observed || observed < sentAt - 60_000 || observed > sentAt + 86_460_000) return pending
    }
    return {
      state: 'complete',
      urls: task.status_code === 20000 ? urlsOf(raw, row) : null,
      costUsd: task.status_code === 20000 && units(task.cost) > 0n ? task.cost : null,
    }
  } catch {
    return pending
  }
}
