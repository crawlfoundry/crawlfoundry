import { z } from 'zod'
import { AreaDepth, type MapsPlace } from '@crawlfoundry/contracts/documents'
import { areaUnitPrice, mapsUnitUsd } from '../area-price.ts'
import { Market, Phrase, PublicPage, normalize } from '@crawlfoundry/contracts/keywords'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { decimal, units } from '../amount.ts'
import type { KeywordSource } from '../keyword-worker.ts'
import type { Order } from '../connect-relay/account.ts'
import { Unbought, Unsettled, type PartReason } from '../fault.ts'
import type { Refusal } from './dataforseo-client.ts'
import { keywordAccount } from './dataforseo-keywords.ts'
import { searchReceipts } from './dataforseo-lookup.ts'
import { mapsListings, mapsPoint, mapsPrice, mapsRequest, matchesMaps } from './dataforseo-maps.ts'
import { apiRoot, googleRedirect, mapsResultRoot, products, resultRoot } from './dataforseo-products.ts'
import { keywordTag, taskId } from './dataforseo-protocol.ts'
import {
  areaData,
  areaResponse,
  encodePhrase,
  hasOperator,
  mapsData,
  mapsResponse,
  type Task,
} from './keyword-data-protocol.ts'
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
const ticket = z.strictObject({
  tag: keywordTag,
  taskId,
  costUsd: DecimalAmount,
  // Turned down on arrival and never billed. There is no result to wait for.
  refused: z.literal(true).optional(),
})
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
type Reading<R> = { state: 'pending' } | { state: 'complete'; value: R | null; costUsd: string | null }
type Terms = { unitUsd?: string; after?: number }

// What sets one kind of measurement apart. Sending, the search for a receipt and
// collecting are the same for organic results and Google Maps.
type Surface<Row extends { tag: string }, Reply extends Task, R> = {
  product: 'tracking' | 'maps'
  root: string
  row: z.ZodType<Row>
  // Two equal rows would be one purchase paid twice.
  same: (row: Row) => unknown[]
  price: (source: KeywordSource, row: Row) => string
  request: (row: Row) => object
  response: (raw: string) => { tasks: Map<string, Reply>; costUsd: string | null }
  matches: (row: Row, data: Reply['data'], stage: 'task_post' | 'task_get') => boolean
  // The answer to a purchase that proves it was received.
  received: (task: Reply) => boolean
  // Turned down on arrival. Only a free one ends without waiting for its result.
  refused?: string
  // The states a receipt can have, and whether its stored request is ours.
  statuses: readonly string[]
  receipt: (row: Row, metadata: unknown) => boolean
  // null is a point without a usable result. The price counts only when it is stated.
  read: (task: Reply, row: Row) => { value: R | null; costUsd: string | null }
}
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
    resolve_goto_urls: true,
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

function surface<Row extends { tag: string }, Reply extends Task, R>(kind: Surface<Row, Reply, R>) {
  const batch = z
    .array(kind.row)
    .min(1)
    .max(100)
    .refine((rows) => new Set(rows.map((r) => r.tag)).size === rows.length)
    .refine((rows) => new Set(rows.map((r) => JSON.stringify(kind.same(r)))).size === rows.length)
  // What was sent is collected at the price of its approval, not at today's.
  const maximum = (source: KeywordSource, row: Row, unitUsd?: string) =>
    units(unitUsd ?? kind.price(source, row))

  const ticketOf = (row: Row, id: string, costUsd: string, status: string): AreaTicket => ({
    tag: row.tag,
    taskId: id,
    costUsd,
    ...(status === kind.refused && units(costUsd) === 0n && { refused: true as const }),
  })

  function accepted(rows: readonly Row[], tickets: AreaTicket[], cap: (row: Row) => bigint): Acceptance {
    let total = 0n
    for (const [i, row] of rows.entries()) {
      const item = tickets[i]
      if (!item || item.tag !== row.tag || units(item.costUsd) > cap(row)) return conflict
      total += units(item.costUsd)
    }
    return { state: 'submitted', tickets, costUsd: decimal(total) }
  }

  async function post(
    rows: readonly Row[],
    send: Transport,
    cap: (row: Row) => bigint,
  ): Promise<Acceptance> {
    const raw = await send({
      method: 'POST',
      url: apiRoot + products[kind.product].path,
      ...asJson(rows.map(kind.request)),
    })
    const result = kind.response(raw)
    if (result.costUsd === null || result.tasks.size !== rows.length) return conflict
    const tickets: AreaTicket[] = []
    for (const row of rows) {
      const task = result.tasks.get(row.tag)
      if (
        !task ||
        !kind.received(task) ||
        task.result_count !== 0 ||
        !kind.matches(row, task.data, 'task_post')
      )
        return conflict
      tickets.push(ticketOf(row, task.id, task.cost, String(task.status_code)))
    }
    return accepted(rows, tickets, cap)
  }

  // The scheduler persists the tags and marks the batch sent in authorize.
  // A transport error after that point can only lead to a receipt lookup.
  async function submit(
    source: KeywordSource,
    targets: readonly unknown[],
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
      kind.product,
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

  async function recover(
    source: KeywordSource,
    targets: readonly unknown[],
    sentAt: number,
    authorize: Authorized,
    order?: Order,
    terms: Terms = {},
  ): Promise<Acceptance> {
    const account = keywordAccount(source, order)
    const rows = batch.safeParse(targets).data
    if (!account || !rows) return unknown
    const cap = (row: Row) => maximum(source, row, terms.unitUsd)
    const review = account.review(kind.product, authorize)
    if (account.repeats) return post(rows, review, cap).catch(failed)
    const search = await searchReceipts(
      review,
      products[kind.product].path,
      rows.map((row) => row.tag),
      sentAt,
      { account: source.rates.accountId, after: terms.after ?? 0 },
    )
    if (search.state === 'unread') return unknown
    if (search.state !== 'found') return search
    const tickets: AreaTicket[] = []
    for (const [i, row] of rows.entries()) {
      const receipt = search.receipts[i]
      if (!receipt || !kind.statuses.includes(receipt.status) || !kind.receipt(row, receipt.metadata))
        return conflict
      tickets.push(ticketOf(row, receipt.id, receipt.costUsd, receipt.status))
    }
    return accepted(rows, tickets, cap)
  }

  // GET may repeat the price of POST. It never represents a second purchase.
  async function poll(
    source: KeywordSource,
    target: unknown,
    saved: AreaTicket,
    authorize: Authorized,
    sentAt?: number,
    order?: Order,
    unitUsd?: string,
  ): Promise<Reading<R>> {
    const account = keywordAccount(source, order)
    const row = kind.row.safeParse(target).data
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
    if (proof.refused) return { state: 'complete', value: null, costUsd: null }
    try {
      const read = account.review(kind.product, authorize)
      const result = kind.response(await read({ method: 'GET', url: kind.root + proof.taskId }))
      const task = result.tasks.get(row.tag)
      if (
        !task ||
        task.id !== proof.taskId ||
        result.tasks.size !== 1 ||
        result.costUsd === null ||
        !kind.matches(row, task.data, 'task_get') ||
        units(task.cost) > units(proof.costUsd) ||
        task.status_code === 20100 ||
        task.status_code === 40601 ||
        task.status_code === 40602
      )
        return pending
      if (sentAt !== undefined && task.status_code === 20000) {
        const observed = z.object({ datetime: utc }).safeParse(task.result?.[0]).data?.datetime
        if (!observed || observed < sentAt - 60_000 || observed > sentAt + 86_460_000) return pending
      }
      return { state: 'complete', ...kind.read(task, row) }
    } catch {
      return pending
    }
  }
  return { submit, recover, poll }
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
    if (row.rank_group !== ++rank) return null
    if (googleRedirect(row.url)) continue
    const safe = publicUrl(row.url, row.domain)
    if (
      !safe ||
      !PublicPage.safeParse(safe.url).success ||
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

const receivedStatuses = ['20100', '20000', '40601', '40602', '40102', '40106'] as const

// The positions of a domain in the organic results around each point.
export const organicArea = surface({
  product: 'tracking',
  root: resultRoot,
  row: point,
  same: (r) => [r.lat, r.lon, normalize(r.phrase), r.language, r.device],
  price: (source, row) => areaUnitPrice(source.rates, row.depth),
  request,
  response: areaResponse,
  matches,
  received: (task) => task.status_code === 20100,
  statuses: receivedStatuses,
  receipt: (row, metadata) => {
    const data = areaData.safeParse(metadata).data
    return (
      !!data &&
      matches(row, data, 'task_post') &&
      data.priority === 1 &&
      data.resolve_poisoned_results === false &&
      data.load_async_ai_overview === false
    )
  },
  read: (task, row) => ({
    value: task.status_code === 20000 ? urlsOf(task.result?.[0], row) : null,
    costUsd: task.status_code === 20000 && units(task.cost) > 0n ? task.cost : null,
  }),
})

// The listings Google Maps shows around a point, or for a name in a town. A field
// the supplier refuses is answered at once. The order was received all the same,
// and collecting it tells an empty search from a failed point.
export const mapsArea = surface({
  product: 'maps',
  root: mapsResultRoot,
  row: mapsPoint,
  same: (r) => [r.at, normalize(r.phrase), r.language, r.device],
  price: () => mapsUnitUsd,
  request: mapsRequest,
  response: mapsResponse,
  matches: matchesMaps,
  received: (task) => task.status_code === 20100 || task.status_code === 40501,
  refused: '40501',
  statuses: [...receivedStatuses, '40501'],
  receipt: (row, metadata) => {
    const data = mapsData.safeParse(metadata).data
    return !!data && matchesMaps(row, data, 'task_post') && data.priority === 1
  },
  read: (task, row): { value: MapsPlace[] | null; costUsd: string | null } => ({
    value: mapsListings(task, row),
    costUsd: mapsPrice(task),
  }),
})
