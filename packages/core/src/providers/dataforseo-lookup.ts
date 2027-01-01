import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { free, invoiceJson, keywordTag, taskId } from './dataforseo-protocol.ts'
import { asJson, type Transport } from './provider-http.ts'

import { mapsResponse, response } from './keyword-data-protocol.ts'
import { units } from '../amount.ts'
import {
  apiRoot,
  appPosts,
  mapsResultRoot,
  products,
  type receiptUrl,
  resultRoot,
  type PurchasePath,
} from './dataforseo-products.ts'

export const toolPaths = {
  storedAnswers: 'ai_optimization/llm_mentions/search_mentions/live',
  brandJudgement: 'ai_optimization/chat_gpt/llm_responses/live',
  perplexity: 'ai_optimization/perplexity/llm_responses/live',
  claude: 'ai_optimization/claude/llm_responses/live',
  chatgpt: 'ai_optimization/chat_gpt/llm_scraper/live/advanced',
  gemini: 'ai_optimization/gemini/llm_scraper/live/advanced',
  webMood: 'content_analysis/summary/live',
  aiMode: 'serp/google/ai_mode/live/advanced',
} as const
type ToolPath = (typeof toolPaths)[keyof typeof toolPaths]
type ReceiptPath = PurchasePath | (typeof appPosts)[number]['post'] | ToolPath
type Api = Parameters<typeof receiptUrl>[0] | 'ai_optimization' | 'content_analysis'
function expectedTool(path: ToolPath) {
  switch (path) {
    case toolPaths.aiMode:
      return { ...products.liveSerp.metadata, se_type: 'ai_mode' }
    case toolPaths.webMood:
      return { api: 'content_analysis', function: 'summary' } as const
    case toolPaths.storedAnswers:
      return { api: 'ai_optimization', function: 'search_mentions' } as const
    case toolPaths.brandJudgement:
    case toolPaths.perplexity:
    case toolPaths.claude:
      return { api: 'ai_optimization', function: 'llm_responses' } as const
    case toolPaths.chatgpt:
    case toolPaths.gemini:
      return { api: 'ai_optimization', function: 'llm_scraper' } as const
  }
}
const isToolPath = (path: ReceiptPath): path is ToolPath =>
  Object.values(toolPaths).some((tool) => tool === path)

function expectedFor(path: ReceiptPath) {
  if (isToolPath(path)) return expectedTool(path)
  switch (path) {
    case 'ai_optimization/chat_gpt/llm_scraper/task_post':
    case 'ai_optimization/gemini/llm_scraper/task_post':
      return { api: 'ai_optimization', function: 'llm_scraper' } as const
    case products.domainSnapshot.path:
    case products.marketLinks.path:
    case products.metrics.path:
    case products.serp.path:
    case products.maps.path:
    case products.totals.path:
    case products.history.path:
    case products.pages.path:
    case products.rivals.path:
    case products.gap.path:
    case products.linkTotals.path:
    case products.anchors.path:
    case products.referrers.path:
    case products.linkPages.path:
    case products.linkHistory.path:
    case products.linkChanges.path:
    case products.linkGap.path:
    case products.relatedKeywords.path:
    case products.keywordSuggestions.path:
    case products.keywordIdeas.path:
    case products.liveSerp.path:
    case products.historicalSerps.path:
    case products.bulkTraffic.path:
    case products.bulkRanks.path:
    case products.bulkReferrers.path:
    case products.bulkLinks.path:
    case products.bulkSpam.path:
    case products.searchHistory.path:
    case products.businessProfile.path:
    case products.businessReviews.path:
    case products.localKeywordMetrics.path:
      return Object.values(products).find((p) => p.path === path)?.metadata
  }
}
const limit = 1000
const tagSchema = z.union([keywordTag, z.uuid()])
const listed = z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,24})?$/)
// id_list documents strings and returns integers on live accounts.
// Do not coerce whitespace, null, booleans or out-of-range numbers.
export const listedStatus = z.union([
  z.string().regex(/^[1-5]\d{4}$/),
  z.int().min(10000).max(59999).transform(String),
])
const row = z.object({
  id: taskId,
  url: z.string(),
  status: listedStatus,
  cost: listed,
  datetime_posted: z.string(),
  metadata: z.record(z.string(), z.unknown()),
})
const list = z.object({
  ...free,
  tasks_count: z.literal(1),
  tasks_error: z.literal(0),
  tasks: z.tuple([
    z.object({
      ...free,
      path: z.tuple([z.literal('v3'), z.string(), z.literal('id_list')]),
      result_count: z.int().nonnegative().max(limit),
      result: z
        .array(row)
        .max(limit)
        .nullable()
        .transform((rows) => rows ?? []),
    }),
  ]),
})
type Line = z.infer<typeof row>
type Receipt = {
  id: string
  tag: string
  costUsd: string
  status: string
  metadata: Record<string, unknown>
}

export function listedAmountMatches(value: string, confirmed: string) {
  if (!listed.safeParse(value).success || !DecimalAmount.safeParse(confirmed).success) return false
  if (DecimalAmount.safeParse(value).success) return units(value) === units(confirmed)
  if (units(confirmed) === 0n) return false
  const factor = 10n ** BigInt(value.split('.')[1]!.length - 18)
  const difference = BigInt(value.replace('.', '')) - units(confirmed) * factor
  return difference >= -factor && difference <= factor
}

// Some finished organic tasks have >18 fractional places in id_list. The
// listing can identify a task, but never round it into a bill. Require the
// exact, matching task_get receipt for this case. No other paid endpoint.
async function amount(send: Transport, line: Receipt) {
  const valid = DecimalAmount.safeParse(line.costUsd)
  if (valid.success) return valid.data
  if (line.metadata.api !== 'serp' || line.metadata.function !== 'task_post' || line.status !== '20000')
    return null
  const maps = line.metadata.se_type === 'maps'
  const raw = await send({ method: 'GET', url: (maps ? mapsResultRoot : resultRoot) + line.id })
  const bill = maps ? mapsResponse(raw) : response(raw)
  const task = bill.tasks.get(line.tag)
  if (
    !bill.costUsd ||
    bill.tasks.size !== 1 ||
    task?.id !== line.id ||
    task.status_code !== 20000 ||
    task.data.api !== 'serp' ||
    task.data.function !== 'task_get' ||
    task.data.se !== 'google' ||
    task.data.se_type !== (maps ? 'maps' : 'organic') ||
    units(bill.costUsd) === 0n
  )
    return null
  return listedAmountMatches(line.costUsd, bill.costUsd) ? bill.costUsd : null
}

// Local guard per endpoint, including failed attempts. A throttled lookup
// leaves the original purchase unresolved for a later read.
const attempts = new Map<string, number[]>()
function admit(api: string, now: number) {
  const recent = attempts.get(api)?.filter((at) => at > now - 60_000) ?? []
  if (recent.length >= 10) return false
  attempts.set(api, [...recent, now])
  return true
}

function utc(ms: number) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
}

// After retrieval, id_list may show the result path instead of task_post.
// It must still be a successful order with the full POST identity.
function listedPath(path: ReceiptPath, url: string, status: string) {
  const app = appPosts.find((entry) => entry.post === path)
  if (app)
    return (
      (url === 'v3/' + path || url === 'v3/' + app.path + '/task_get/advanced') &&
      ['20100', '20000', '40601', '40602', '40102', '40106'].includes(status)
    )
  if (path.startsWith('ai_optimization/') || path === toolPaths.webMood)
    return url === 'v3/' + path && ['20000', '40102'].includes(status)
  if (path === products.localKeywordMetrics.path && !['20000', '40102', '40106'].includes(status))
    return false
  return (
    url === 'v3/' + path ||
    (path === products.liveSerp.path && url === 'v3/serp/google/organic/advanced/live') ||
    (path === products.tracking.path &&
      status === '20000' &&
      url === 'v3/serp/google/organic/task_get/advanced') ||
    (path === products.maps.path &&
      status === '20000' &&
      url === 'v3/serp/google/maps/task_get/advanced') ||
    (path === products.businessReviews.path && url === 'v3/business_data/google/reviews/task_get')
  )
}

// One page of the list. A full page cannot prove that a tag is missing or unique.
async function readPage(send: Transport, api: Api, datetime_from: string, datetime_to: string) {
  const raw = await send({
    method: 'POST',
    url: apiRoot + api + '/id_list',
    ...asJson([{ datetime_from, datetime_to, limit, include_metadata: true }]),
  }).catch(() => null)
  if (raw === null) return 'unavailable'
  const task = list.parse(invoiceJson(raw)).tasks[0]
  if (task.path[1] !== api || task.result_count !== task.result.length)
    throw new Error('Invalid receipt list')
  return task.result.length < limit ? task.result : 'full'
}

// Null when a row contradicts the order or a task or tag appears twice.
function assign(
  lines: readonly (Line | Pick<Line, 'id'>)[],
  path: ReceiptPath,
  wanted: ReadonlySet<string>,
  from: string,
  until: string,
) {
  const expected = expectedFor(path)
  if (!expected) return null
  const ids = new Set<string>()
  const found = new Map<string, Receipt>()
  for (const line of lines) {
    if (ids.has(line.id)) return null
    ids.add(line.id)
    if (!('metadata' in line)) continue
    const { id, url, status, metadata, datetime_posted } = line
    const tag = metadata.tag
    if (typeof tag !== 'string' || !wanted.has(tag)) continue
    if (
      found.has(tag) ||
      !listedPath(path, url, status) ||
      !matchesMetadata(path, expected, metadata) ||
      datetime_posted < from ||
      datetime_posted > until ||
      datetime_posted !== utc(Date.parse(datetime_posted))
    )
      return null
    found.set(tag, { id, tag, status, costUsd: line.cost, metadata })
  }
  return found
}

function matchesMetadata(
  path: ReceiptPath,
  expected: Record<string, string>,
  metadata: Record<string, unknown>,
) {
  // The queue and the finished review task use different names.
  if (path === products.businessReviews.path && metadata.api === 'reviews')
    return metadata.function === 'task_post' && metadata.se === 'google'
  if (appPosts.some((app) => app.post === path) && metadata.se === undefined) return false
  if (expected.api === 'ai_optimization' && metadata.se !== undefined) {
    const engine = path.split('/')[1]
    if (metadata.se !== engine && !(engine === 'chat_gpt' && metadata.se === 'chatgpt')) return false
  }
  return Object.entries(expected).every(([key, value]) => metadata[key] === value)
}

async function priced(send: Transport, receipts: Receipt[]) {
  for (const receipt of receipts) {
    const cost = await amount(send, receipt)
    if (!cost) return null
    receipt.costUsd = cost
  }
  return receipts
}

const wantedTags = (tags: readonly string[], sentAt: number) => {
  const wanted = new Set(tags)
  return Number.isSafeInteger(sentAt) &&
    sentAt > 0 &&
    tags.length > 0 &&
    tags.length < limit &&
    tags.every((tag) => tagSchema.safeParse(tag).success) &&
    wanted.size === tags.length
    ? wanted
    : null
}

// id_list is a free POST. It recovers evidence of a purchase, never the lost
// Labs/Backlinks Live payload. A full page cannot prove uniqueness.
export async function findReceipts(
  send: Transport,
  path: ReceiptPath,
  tags: readonly string[],
  sentAt: number,
  purpose: 'delivery' | 'settlement' = 'delivery',
  missing?: () => void,
): Promise<Receipt[] | null> {
  try {
    const wanted = wantedTags(tags, sentAt)
    const expected = expectedFor(path)
    if (!wanted || !expected) return null
    const now = Date.now()
    const datetime_from = utc(sentAt - 120_000)
    const postedUntil = utc(Math.min(now, sentAt + 600_000))
    // The list can still quote the submission price when the period ends
    // before retrieval. Widen only the settlement read, never the order match.
    const datetime_to =
      purpose === 'settlement' && expected.api === 'serp'
        ? utc(Math.min(now, sentAt + 86_400_000))
        : postedUntil
    if (datetime_from >= datetime_to) return null
    // Distinguish an unavailable listing or no matching tag from an
    // ambiguous or contradictory row. Only the former permits a later read.
    const lines = admit(expected.api, now)
      ? await readPage(send, expected.api, datetime_from, datetime_to)
      : 'unavailable'
    if (lines === 'unavailable') missing?.()
    if (typeof lines === 'string') return null
    const found = assign(lines, path, wanted, datetime_from, postedUntil)
    if (!found) return null
    if (!found.size) missing?.()
    if (found.size !== wanted.size) return null
    return await priced(
      send,
      tags.map((tag) => found.get(tag)!),
    )
  } catch {
    return null
  }
}

// Parts of a list that were read completely, kept for the next try. The guard of ten
// reads a minute would otherwise never let a large list be read to its end.
type Part = { readAt: number; lines: (Line | Pick<Line, 'id'>)[] | 'full' }
const parts = new Map<string, Part>()
const hour = 3_600_000

export type ReceiptSearch =
  | { state: 'found'; receipts: Receipt[] }
  // Read to its end: a tag is not listed, or its row does not fit the order.
  | { state: 'missing' }
  | { state: 'conflict' }
  // The list or a price cannot be read now. Says nothing about the purchase.
  | { state: 'unread' }

// Splits a full period until each answer is complete. `after` refuses parts that were
// read before this time, `account` keeps the lists of two accounts apart.
export async function searchReceipts(
  send: Transport,
  path: PurchasePath,
  tags: readonly string[],
  sentAt: number,
  { account, after = 0 }: { account: string; after?: number },
): Promise<ReceiptSearch> {
  const unread = { state: 'unread' } as const
  const wanted = wantedTags(tags, sentAt)
  const api = Object.values(products).find((p) => p.path === path)?.metadata.api
  if (!wanted || !api) return unread
  const second = (ms: number) => Math.floor(ms / 1000) * 1000
  const first = second(sentAt - 120_000)
  const last = second(sentAt + 600_000)
  for (const [key, part] of parts)
    if (part.readAt <= Date.now() - (part.lines === 'full' ? 24 * hour : hour)) parts.delete(key)
  const read = async (from: number, to: number): Promise<Exclude<Part['lines'], 'full'> | null> => {
    const now = Date.now()
    if (from > now) return []
    const key = [account, path, tags[0], sentAt, from, to].join('|')
    let part = parts.get(key)
    if (!part || (part.lines !== 'full' && part.readAt < after)) {
      if (!admit(api, now)) return null
      // A period of one second is asked for with the next one, whose rows do not count.
      const until = from === to ? to + 1000 : Math.min(to, now)
      const lines = await readPage(send, api, utc(from), utc(until)).catch(() => 'unavailable' as const)
      if (lines === 'unavailable') return null
      part = {
        readAt: now,
        lines:
          lines === 'full'
            ? lines
            : lines
                .filter((line) => from !== to || line.datetime_posted <= utc(to))
                .map((line) => (wanted.has(String(line.metadata.tag)) ? line : { id: line.id })),
      }
      // New rows can still appear in a period that has only just ended.
      if (lines === 'full' || to + 60_000 <= now) parts.set(key, part)
    }
    if (part.lines !== 'full') return part.lines
    if (from === to) return null
    const middle = from + Math.floor((to - from) / 2000) * 1000
    const left = await read(from, middle)
    const right = left && (await read(middle + 1000, to))
    return right && [...left, ...right]
  }
  const lines = await read(first, last)
  if (!lines) return unread
  const found = assign(lines, path, wanted, utc(first), utc(last))
  if (!found) return { state: 'conflict' }
  if (found.size !== wanted.size) return { state: 'missing' }
  const receipts = await priced(
    send,
    // A copy, because the price is written into the receipt.
    tags.map((tag) => ({ ...found.get(tag)! })),
  ).catch(() => null)
  return receipts ? { state: 'found', receipts } : unread
}
