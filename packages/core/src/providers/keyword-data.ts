import { createHash } from 'node:crypto'
import { z } from 'zod'
import { Keyword, normalize, type KeywordId } from '@crawlfoundry/contracts/keywords'
import { apiRoot, locationCodes, products, resultRoot } from './dataforseo-products.ts'
import { ProviderError } from '../fault.ts'
import { asJson, type Transport } from './provider-http.ts'
import {
  encodePhrase,
  matches,
  receiptData,
  rejected,
  response,
  ticket,
  type Task,
  type Target,
} from './keyword-data-protocol.ts'
import { readOverview, readResults, type Observation } from './keyword-data-values.ts'

const batch = z.strictObject({
  kind: z.enum(['metrics', 'serp', 'tracking']),
  tag: z.uuid(),
  keywords: z.array(Keyword).min(1).max(100).readonly(),
  depth: z.union([z.literal(10), z.literal(100)]).optional(),
})
export type KeywordDataRequest = z.infer<typeof batch>
export type KeywordDataTicket = z.infer<typeof ticket>
export type KeywordDataOutcome = Omit<Observation, 'state'> & {
  id: KeywordId
  state: Observation['state'] | 'pending' | 'acceptance_unknown'
  ticket?: KeywordDataTicket
}
// A single overview task can fund multiple items. A GET can echo the original
// POST price. Reconcile by task ID, never by summing tickets or repeated reads.
// A null total always requires reconciliation and never means a free call.
export type KeywordDataBatch = { costUsd: string | null; items: KeywordDataOutcome[] }

// Search operators can change the purchase price. This adapter only orders
// standard keyword searches without optional paid extensions.
const operator =
  /(?:allinanchor|allintext|allintitle|allinurl|cache|define|filetype|id|inanchor|info|intext|intitle|inurl|link|site)\s*:/iu

function hasOperator(key: string) {
  // Check encoded ASCII as well. A literal percent is escaped separately for transmission.
  const clean = key.replace(/\p{Cf}/gu, '')
  if (operator.test(clean)) return true
  const decoded = clean.replace(/%(?:25)*([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
  return operator.test(decoded)
}

// DataForSEO location names list the place, its region and its country,
// separated by commas, for example "Munich,Bavaria,Germany".
export const locationName = z
  .string()
  .regex(/^[^,]+(?:,[^,]+){1,4}$/u)
  .refine((value) => !/\p{Cc}/u.test(value) && value.split(',').every((part) => /\p{L}/u.test(part)))

function invalid(): never {
  throw new ProviderError('invalid')
}
function targetsFor(request: KeywordDataRequest) {
  const first = request.keywords[0]
  if (!first || (request.kind === 'metrics' && request.depth !== undefined)) invalid()
  const phrases = new Set<string>()
  const ids = new Set<KeywordId>()
  return request.keywords.map((keyword) => {
    const { id, phrase, language, market, device, location, tracked } = keyword
    // Keyword data is national. Search results and rankings can be local.
    if (
      (location !== null && (request.kind === 'metrics' || !locationName.safeParse(location).success)) ||
      ids.has(id) ||
      (request.kind === 'tracking' && !tracked)
    )
      invalid()
    const key = normalize(phrase)
    const metrics = request.kind === 'metrics'
    if (metrics) {
      if (
        first.market !== market ||
        first.language !== language ||
        Array.from(encodePhrase(phrase)).length > 80 ||
        phrase.split(' ').length > 10
      )
        invalid()
    } else if (hasOperator(key)) invalid()
    const identity = metrics ? key : JSON.stringify([key, market, language, device, location])
    if (phrases.has(identity)) invalid()
    phrases.add(identity)
    ids.add(id)
    return {
      id,
      phrase,
      language,
      device,
      locationCode: locationCodes[market],
      ...(location !== null && { locationName: location }),
    }
  })
}

function metadata(target: Target, t: Task): KeywordDataTicket {
  return { id: target.id, tag: t.data.tag, taskId: t.id, costUsd: t.cost }
}

function overview(t: Task, targets: readonly Target[]): KeywordDataOutcome[] {
  const values = t.status_code === 20000 && t.result_count ? readOverview(t.result?.[0], targets) : []
  return targets.map((target, i) => {
    const item = { id: target.id, ticket: metadata(target, t) }
    if (t.status_code === 20000) return { ...item, ...(values[i] ?? { state: 'empty' }) }
    if (t.status_code === 40102) return { ...item, state: 'empty' }
    if (t.status_code === 40106) return { ...item, state: 'partial' }
    return { ...item, state: rejected(t) ? 'failed' : 'acceptance_unknown' }
  })
}

function submission(t: Task, target: Target): KeywordDataOutcome {
  const item = { id: target.id, ticket: metadata(target, t) }
  if (t.status_code === 20100 && t.result_count === 0) return { ...item, state: 'pending' }
  return { ...item, state: rejected(t) ? 'failed' : 'acceptance_unknown' }
}

function fetched(
  t: Task,
  target: Target,
  depth: number,
  domain?: string | null,
): Observation | { state: 'pending' } {
  switch (t.status_code) {
    case 40601:
    case 40602:
      return { state: 'pending' }
    case 40102:
      return { state: 'empty' }
    case 40106:
      return { state: 'partial' }
    case 20000:
      return t.result_count ? readResults(t.result?.[0], target, depth, domain) : { state: 'empty' }
    default:
      return { state: 'failed' }
  }
}

// The caller owns authorization, credentials and durable acceptance records.
// Preparation and resumption are pure. Only an explicit submit/poll uses I/O.
export function prepareKeywordData(input: KeywordDataRequest) {
  const parsed = batch.safeParse(input)
  if (!parsed.success) invalid()
  const request = parsed.data
  const targets = targetsFor(request)
  const first = targets[0] ?? invalid()
  const { kind, depth = 10 } = request
  const metrics = kind === 'metrics'
  function tagFor(target: Target) {
    return createHash('sha256')
      .update(JSON.stringify([request.tag, kind, depth, metrics ? targets : target]))
      .digest('hex')
  }
  const groupTag = tagFor(first)
  // Even when a response is lost, the caller can reconcile the purchase by
  // the opaque task tag persisted before the POST.
  const tags = targets.map((target) => ({ id: target.id, tag: metrics ? groupTag : tagFor(target) }))
  const body = metrics
    ? [
        {
          keywords: targets.map((t) => encodePhrase(t.phrase)),
          location_code: first.locationCode,
          language_code: first.language,
          tag: groupTag,
          include_clickstream_data: false,
        },
      ]
    : targets.map((t) => ({
        keyword: encodePhrase(t.phrase),
        ...(t.locationName === undefined
          ? { location_code: t.locationCode }
          : { location_name: t.locationName }),
        language_code: t.language,
        device: t.device,
        depth,
        max_crawl_pages: depth / 10,
        tag: tagFor(t),
        priority: 1,
        resolve_poisoned_results: false,
        load_async_ai_overview: false,
      }))
  const unknown = ({ id }: Target): KeywordDataOutcome => ({ id, state: 'acceptance_unknown' })
  function matchesReceipt(tag: string, raw: unknown) {
    const parsed = receiptData.safeParse(raw)
    if (!parsed.success || parsed.data.tag !== tag) return false
    const data = parsed.data
    if (metrics)
      return (
        tag === groupTag &&
        data.include_clickstream_data === false &&
        data.keyword === undefined &&
        data.device === undefined &&
        data.depth === undefined &&
        data.max_crawl_pages === undefined &&
        matches({ data }, targets, 'metrics', depth)
      )
    const target = targets[tags.findIndex((entry) => entry.tag === tag)]
    return (
      !!target &&
      data.keywords === undefined &&
      data.priority === 1 &&
      data.max_crawl_pages === depth / 10 &&
      data.load_async_ai_overview === false &&
      data.resolve_poisoned_results === false &&
      (!data.os || data.os === (target.device === 'desktop' ? 'windows' : 'android')) &&
      matches({ data }, [target], 'post', depth)
    )
  }
  function recover(raw: string): KeywordDataBatch {
    try {
      const result = response(raw)
      let items: KeywordDataOutcome[]
      if (metrics) {
        const t = result.tasks.get(groupTag)
        items = t && matches(t, targets, 'metrics', depth) ? overview(t, targets) : targets.map(unknown)
      } else {
        items = targets.map((target) => {
          const t = result.tasks.get(tagFor(target))
          return t && matches(t, [target], 'post', depth) ? submission(t, target) : unknown(target)
        })
      }
      const reconciled =
        result.tasks.size === body.length && items.every((i) => i.state !== 'acceptance_unknown')
      return { costUsd: reconciled ? result.costUsd : null, items }
    } catch {
      return { costUsd: null, items: targets.map(unknown) }
    }
  }

  let submitted = false
  async function submit(send: Transport): Promise<KeywordDataBatch> {
    if (submitted) invalid()
    submitted = true
    try {
      return recover(await send({ method: 'POST', url: apiRoot + products[kind].path, ...asJson(body) }))
    } catch {
      return { costUsd: null, items: targets.map(unknown) }
    }
  }

  async function poll(
    send: Transport,
    supplied: KeywordDataTicket,
    domain?: string | null,
  ): Promise<KeywordDataBatch> {
    const checked = ticket.safeParse(supplied)
    if (metrics || !checked.success) invalid()
    const saved = checked.data
    const target = targets.find((t) => t.id === saved.id)
    if (!target || tagFor(target) !== saved.tag) invalid()
    const base = { id: target.id, ticket: saved }
    try {
      const result = response(await send({ method: 'GET', url: resultRoot + saved.taskId }))
      const t = result.tasks.get(saved.tag)
      if (!t || t.id !== saved.taskId || result.tasks.size !== 1 || !matches(t, [target], 'get', depth))
        return { costUsd: null, items: [{ ...base, state: 'failed' }] }
      return { costUsd: result.costUsd, items: [{ ...base, ...fetched(t, target, depth, domain) }] }
    } catch {
      return { costUsd: null, items: [{ ...base, state: 'pending' }] }
    }
  }
  return { tags, submit, poll, recover, matchesReceipt, metrics }
}
