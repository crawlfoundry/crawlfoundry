import { BlockList, isIP } from 'node:net'
import { z } from 'zod'
import {
  completeStatistics,
  normalize,
  Results,
  Statistics,
  type PageElement,
} from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { hundredths, type Target } from './keyword-data-protocol.ts'
import { readFeatures, readHosts, readTypes } from './rank-features-parser.ts'

export type Observation = {
  state: 'complete' | 'partial' | 'empty' | 'failed'
  metrics?: Statistics
  serp?: Results
  observedAt?: number
  urlsReduced?: true
}

export const utc = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+00:00$/)
  .transform((s) => s.slice(0, 19).replace(' ', 'T') + '.000Z')
  .pipe(z.iso.datetime())
  .transform(Date.parse)
  .refine((n) => n >= 946684800000 && n <= Date.now())

const google = z.literal('google')
const count = Statistics.shape.volume.unwrap()
const month = z
  .object({
    year: z.int().min(2000).max(9999),
    month: z.int().min(1).max(12),
    search_volume: count,
  })
  .transform((row) => ({
    month: String(row.year) + '-' + String(row.month).padStart(2, '0') + '-01',
    volume: row.search_volume,
  }))

const values = z.object({
  keyword_info: z
    .object({
      se_type: google.optional(),
      last_updated_time: utc.nullish(),
      search_volume: count.nullish(),
      competition: hundredths(1n).nullish(),
      cpc: hundredths(1000000n).nullish(),
      monthly_searches: z.array(month).max(120).nullish(),
    })
    .nullish(),
  keyword_properties: z
    .object({
      se_type: google.optional(),
      keyword_difficulty: Statistics.shape.difficulty.optional(),
    })
    .nullish(),
  search_intent_info: z
    .object({
      se_type: google.optional(),
      main_intent: Statistics.shape.intent.optional(),
    })
    .nullish(),
})

export function metrics(raw: unknown): Observation {
  const parsed = values.safeParse(raw)
  if (!parsed.success) return { state: 'partial' }
  const { keyword_info: info, keyword_properties, search_intent_info } = parsed.data
  const observedAt = info?.last_updated_time ?? undefined
  const trend = (info?.monthly_searches ?? []).sort((a, b) => a.month.localeCompare(b.month))
  if (
    trend.some(
      ({ month }, index) =>
        Date.parse(month) > (observedAt ?? Date.now()) || month === trend[index - 1]?.month,
    )
  )
    return { state: 'partial' }
  const stats: Statistics = {
    volume: info?.search_volume ?? null,
    difficulty: keyword_properties?.keyword_difficulty ?? null,
    competition: info?.competition ?? null,
    cpc: info?.cpc == null ? null : { currency: 'USD', minor: info.cpc },
    intent: search_intent_info?.main_intent ?? null,
    trend: trend.slice(-24),
  }
  if (!Statistics.safeParse(stats).success) return { state: 'empty' }
  return {
    state: observedAt !== undefined && completeStatistics(stats) ? 'complete' : 'partial',
    metrics: stats,
    ...(observedAt === undefined ? {} : { observedAt }),
  }
}

const items = z.object({
  location_code: z.int(),
  language_code: z.string(),
  items_count: z.int().nonnegative(),
  items: z.array(z.unknown()).max(250).nullable(),
})
const overview = items.extend({ se_type: google })
const identity = z.object({
  se_type: google,
  keyword: z.string().max(512),
  location_code: z.int().nullable(),
  language_code: z.string(),
})

// Batches are keyed by keyword, never by provider ordering. Omitted terms are
// no-data only when the entire returned list can be accounted for.
export function readOverview(result: unknown, targets: readonly Target[]): Observation[] {
  const group = overview.safeParse(result)
  const first = targets[0]
  const failed = (): Observation[] => targets.map(() => ({ state: 'failed' }))
  if (
    !first ||
    !group.success ||
    group.data.location_code !== first.locationCode ||
    group.data.language_code !== first.language
  )
    return failed()
  const rows = group.data.items ?? []
  if (rows.length !== group.data.items_count || rows.length > targets.length) return failed()
  const requested = new Set(targets.map((t) => normalize(t.phrase)))
  const found = new Map<string, Observation>()
  for (const row of rows) {
    const parsed = identity.safeParse(row)
    if (!parsed.success) return failed()
    const { keyword, location_code, language_code } = parsed.data
    const key = normalize(keyword)
    if (!requested.has(key) || found.has(key)) return failed()
    const reading = metrics(row)
    found.set(
      key,
      language_code === first.language &&
        (location_code === first.locationCode || (location_code === null && reading.state === 'empty'))
        ? reading
        : { state: 'failed' },
    )
  }
  return targets.map((t) => found.get(normalize(t.phrase)) ?? { state: 'empty' })
}

const { AllowedOrigin } = outboundPolicy({ BlockList, isIP })
const search = items.extend({
  pages_count: z.int().positive().max(10).optional(),
  item_types: z.unknown().optional(),
  keyword: z.string().max(512),
  type: z.literal('organic'),
  datetime: utc,
  spell: z.null().optional(),
  device: z.enum(['desktop', 'mobile']).optional(),
})
const entry = z.object({
  type: z.string().min(1),
  domain: z.unknown().optional(),
  references: z.unknown().optional(),
  items: z.unknown().optional(),
  page: z.int().positive().optional(),
  rank_group: z.unknown().optional(),
  rank_absolute: z.unknown().optional(),
  url: z.unknown().optional(),
  title: z.unknown().optional(),
  description: z.unknown().optional(),
  text: z.unknown().optional(),
  links: z.unknown().optional(),
})
// Provider text, one line, at most max characters. Shown as plain text only.
function line(value: unknown, max: number) {
  if (typeof value !== 'string') return null
  const text = value
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return text ? text.slice(0, max) : null
}
// Titles of the first organic results (provider data).
const titled = 20
// Page 1 in order, compact, for a later Google view.
function firstPage(rows: z.infer<typeof entry>[]): PageElement[] {
  const out: PageElement[] = []
  let absolute = 0
  for (const row of rows) {
    if ((row.page ?? 1) !== 1 || !/^[a-z][a-z0-9_]{0,39}$/.test(row.type)) continue
    const at =
      typeof row.rank_absolute === 'number' && row.rank_absolute > absolute
        ? row.rank_absolute
        : absolute + 1
    if (at > 200) break
    absolute = at
    // A URL whose host contradicts the stated domain is not attributed.
    const found = publicUrl(row.url, row.domain)
    const host = found && new URL(found.url).hostname
    const page =
      found && (typeof row.domain !== 'string' || row.domain.toLowerCase() === host) ? found : null
    out.push({
      type: row.type,
      absolute: at,
      organic:
        row.type === 'organic' && typeof row.rank_group === 'number' && row.rank_group <= 100
          ? row.rank_group
          : null,
      title: line(row.title, 200),
      url: page?.url ?? null,
      host: page ? (host ?? null) : null,
      text: line(row.description ?? row.text, 300),
    })
    if (out.length === 60) break
  }
  return out
}

export function publicUrl(raw: unknown, indexedDomain?: unknown) {
  if (
    typeof raw !== 'string' ||
    raw.length > 8192 ||
    !/^https?:\/\/[^/]/i.test(raw) ||
    /[\\\s\p{Cc}]/u.test(raw) ||
    /\/(?:\.|%2e){1,2}(?:\/|[?#]|$)/i.test(raw)
  )
    return
  const parsed = URL.parse(raw)
  if (!parsed || parsed.username || parsed.password || !AllowedOrigin.safeParse(parsed.origin).success)
    return
  if (!PagePath.safeParse(parsed.pathname).success) {
    // Public search results can use a numeric resource ID. Require the exact
    // indexed host, a single clean collection and one decimal key. This does
    // not grant permission to crawl it or to store arbitrary opaque paths.
    const resource = /^\/([a-z][a-z-]{1,28})\/[1-9]\d{11,18}\/?$/.exec(parsed.pathname)
    if (
      !resource ||
      indexedDomain !== parsed.hostname ||
      parsed.protocol !== 'https:' ||
      !PagePath.safeParse('/' + resource[1] + '/1').success
    )
      return
  }
  return { url: parsed.origin + parsed.pathname, reduced: /[?#]/.test(raw) }
}

// The supplier's rows are readable, but our own rules publish none of them. Reading
// the answer again changes nothing, so it is never kept.
export class WithheldRows extends Error {}

// A kept answer holds no address we would not publish. A query is cut and an
// unpublishable path becomes one publicUrl refuses, so the row stays withheld.
export function withoutPrivateUrls(value: unknown): unknown {
  const json = JSON.stringify(value, (key, raw: unknown) => {
    if (typeof raw !== 'string' || key === 'anchor' || !/^\s*https?:/i.test(raw)) return raw
    const parsed = URL.parse(raw)
    const clean = publicUrl(raw, parsed?.hostname)
    if (clean) return clean.url + (clean.reduced ? '?' : '')
    return parsed ? parsed.origin + '/..' : ''
  })
  return JSON.parse(json)
}

// "People also ask" elements carry the question as title. Related searches
// are plain strings. Only short single-line phrases are kept, never answers.
const serpPhrase = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
const serpElement = z.union([serpPhrase, z.object({ title: serpPhrase })])
export function serpPhrases(rows: readonly { type: string; items?: unknown }[], type: string) {
  const out: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.type !== type || !Array.isArray(row.items)) continue
    for (const item of row.items.slice(0, 50)) {
      const parsed = serpElement.safeParse(item).data
      const phrase = (typeof parsed === 'string' ? parsed : parsed?.title)?.replace(/\s+/gu, ' ')
      if (!phrase || seen.has(phrase.toLowerCase())) continue
      seen.add(phrase.toLowerCase())
      out.push(phrase)
      if (out.length === 20) return out
    }
  }
  return out
}

// Keep the rejection local to the adapter. Never include a URL, phrase,
// provider message or untrusted value in a diagnostic or a receipt.
const reject = (code: string, count = 0, state: 'failed' | 'partial' = 'partial') =>
  ({ code, count, state }) as const

function readOrganic(data: z.infer<typeof search>, depth: number) {
  const rows = data.items ?? []
  if (rows.length !== data.items_count) return reject('item_count', rows.length)
  if (!rows.length) return { state: 'empty' } as const
  const results = []
  const verified = []
  let reduced = false
  let lastPage = 0
  for (const row of rows) {
    const parsed = entry.safeParse(row)
    if (!parsed.success) return reject('item_shape', verified.length)
    const item = parsed.data
    if (data.pages_count !== undefined) {
      if (!item.page || item.page < lastPage || item.page > lastPage + 1 || item.page > data.pages_count)
        return reject('page_sequence', verified.length)
      lastPage = item.page
    }
    verified.push(item)
    if (item.type !== 'organic') continue
    if (item.rank_group !== results.length + 1) return reject('rank_sequence', results.length)
    const page = publicUrl(item.url, item.domain)
    if (!page) {
      // Only a contiguous, verified prefix counts. Never renumber later hits,
      // infer the end of the list, or publish features from an incomplete page.
      if (
        data.pages_count &&
        data.pages_count <= depth / 10 &&
        results.length > 0 &&
        results.length < depth
      ) {
        const prefix = Results.safeParse({ depth: results.length, results })
        if (prefix.success)
          return {
            state: 'partial',
            serp: prefix.data,
            observedAt: data.datetime,
            urlsReduced: true,
          } satisfies Observation
      }
      return reject('result_url', results.length)
    }
    reduced ||= page.reduced
    // Keep absolute positions even when a non-organic feature precedes them.
    // Never project untrusted snippets, titles or provider tracking links.
    // Titles of the first results are kept as provider data, never as HTML.
    results.push({
      organic: item.rank_group,
      absolute: item.rank_absolute,
      url: page.url,
      title: item.rank_group <= titled ? line(item.title, 200) : null,
    })
  }
  return { results, verified, reduced, lastPage }
}

export function readResults(result: unknown, target: Target, depth: number, domain?: string | null) {
  const group = search.safeParse(result)
  if (!group.success)
    return reject(
      group.error.issues[0]?.path[0] === 'spell' ? 'corrected_query' : 'invalid_response',
      0,
      'failed',
    )
  const data = group.data
  if (
    normalize(data.keyword) !== normalize(target.phrase) ||
    data.language_code !== target.language ||
    // A local search resolves the named place to its own location code.
    (target.locationName === undefined && data.location_code !== target.locationCode) ||
    (data.device !== undefined && data.device !== target.device)
  )
    return reject('target_mismatch', 0, 'failed')
  const organic = readOrganic(data, depth)
  if ('state' in organic) return organic
  const { results, verified, reduced, lastPage } = organic
  // Page limits cap the charge. Features can leave fewer organic rows on a
  // fully delivered page. Never convert a gap or an unverified short list
  // into a negative ranking at the purchased depth.
  const short = results.length < depth
  // The end of the result list: the provider crawled fewer pages than ordered
  // and every crawled page is present. The worker also requires the lower
  // settled cost before it counts as a check to the ordered depth.
  const ended =
    short &&
    data.pages_count !== undefined &&
    lastPage === data.pages_count &&
    data.pages_count < depth / 10
  if (
    results.length > depth ||
    (short && !data.pages_count) ||
    (data.pages_count !== undefined && (lastPage !== data.pages_count || lastPage > depth / 10))
  )
    return reject('page_coverage', results.length)
  const features = readFeatures(verified, data.item_types, domain)
  const questions = serpPhrases(verified, 'people_also_ask')
  const related = serpPhrases(verified, 'related_searches')
  const types = readTypes(verified, data.item_types)
  const hosts = readHosts(verified)
  const page = firstPage(verified)
  const value = Results.safeParse({
    depth: ended ? depth : results.length,
    results,
    ...(ended && { ended: true as const }),
    ...(Object.keys(features).length && { features }),
    ...(questions.length && { questions }),
    ...(related.length && { related }),
    ...(types && { types }),
    ...(Object.keys(hosts).length && { hosts }),
    ...(page.length && { page }),
  })
  if (!value.success) return reject('result_shape', results.length)
  return {
    state: short && !ended ? 'partial' : 'complete',
    serp: value.data,
    observedAt: data.datetime,
    ...(reduced ? { urlsReduced: true } : {}),
  } satisfies Observation
}
