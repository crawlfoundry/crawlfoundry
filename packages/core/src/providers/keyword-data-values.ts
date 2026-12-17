import { BlockList, isIP } from 'node:net'
import { z } from 'zod'
import { completeStatistics, normalize, Results, Statistics } from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { hundredths, type Target } from './keyword-data-protocol.ts'
import { readFeatures } from './rank-features-parser.ts'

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
})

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

export function readResults(
  result: unknown,
  target: Target,
  depth: number,
  domain?: string | null,
): Observation {
  const group = search.safeParse(result)
  if (!group.success) return { state: 'failed' }
  const data = group.data
  if (
    normalize(data.keyword) !== normalize(target.phrase) ||
    data.language_code !== target.language ||
    // A local search resolves the named place to its own location code.
    (target.locationName === undefined && data.location_code !== target.locationCode) ||
    (data.device !== undefined && data.device !== target.device)
  )
    return { state: 'failed' }
  const rows = data.items ?? []
  if (rows.length !== data.items_count) return { state: 'partial' }
  if (!rows.length) return { state: 'empty' }
  const results = []
  const verified = []
  let reduced = false
  let lastPage = 0
  for (const row of rows) {
    const parsed = entry.safeParse(row)
    if (!parsed.success) return { state: 'partial' }
    const item = parsed.data
    if (data.pages_count !== undefined) {
      if (!item.page || item.page < lastPage || item.page > lastPage + 1 || item.page > data.pages_count)
        return { state: 'partial' }
      lastPage = item.page
    }
    verified.push(item)
    if (item.type !== 'organic') continue
    const page = publicUrl(item.url, item.domain)
    if (!page || item.rank_group !== results.length + 1) return { state: 'partial' }
    reduced ||= page.reduced
    // Keep absolute positions even when a non-organic feature precedes them.
    // Never project untrusted snippets, titles or provider tracking links.
    results.push({ organic: item.rank_group, absolute: item.rank_absolute, url: page.url, title: null })
  }
  // Page limits cap the charge. Features can leave fewer organic rows on a
  // fully delivered page. Never convert a gap or an unverified short list
  // into a negative ranking at the purchased depth.
  const short = results.length < depth
  if (
    results.length > depth ||
    (short && !data.pages_count) ||
    (data.pages_count !== undefined && (lastPage !== data.pages_count || lastPage > depth / 10))
  )
    return { state: 'partial' }
  const features = readFeatures(verified, data.item_types, domain)
  const value = Results.safeParse({
    depth: results.length,
    results,
    ...(Object.keys(features).length && { features }),
  })
  if (!value.success) return { state: 'partial' }
  return {
    state: short ? 'partial' : 'complete',
    serp: value.data,
    observedAt: data.datetime,
    ...(reduced ? { urlsReduced: true } : {}),
  }
}
