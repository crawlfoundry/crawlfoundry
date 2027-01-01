import { BlockList, isIP } from 'node:net'
import { z } from 'zod'
import {
  completeStatistics,
  normalize,
  PublicPage,
  Results,
  Statistics,
  type PageElement,
  type Searched,
} from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { googleRedirect } from './dataforseo-products.ts'
import { hundredths, type Target } from './keyword-data-protocol.ts'
import { storedOverview } from './visibility-dataforseo.ts'
import { readFeatures, readHosts, readTypes } from './rank-features-parser.ts'

export type Observation = {
  state: 'complete' | 'partial' | 'empty' | 'failed'
  metrics?: Statistics
  serp?: Results
  observedAt?: number
  urlsReduced?: true
}

// The supplier's clock can run ahead of ours, and a fast answer then seems to come from the future.
// Up to five minutes count as now. The answer is paid and must not be lost for that.
const clockDrift = 5 * 60_000
export const utc = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+00:00$/)
  .transform((s) => s.slice(0, 19).replace(' ', 'T') + '.000Z')
  .pipe(z.iso.datetime())
  .transform(Date.parse)
  .refine((n) => n >= 946684800000 && n <= Date.now() + clockDrift)
  .transform((n) => Math.min(n, Date.now()))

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
const overview = items.extend({ se_type: google, total_count: z.int().nonnegative().nullish() })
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
  const total = group.data.total_count
  if (
    rows.length !== group.data.items_count ||
    rows.length > targets.length ||
    (total != null && (rows.length > total || (!rows.length && total > 0)))
  )
    return failed()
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
  spell: z.unknown().optional(),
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
  return (
    text
      .slice(0, max)
      .replace(/\p{Cs}/gu, '')
      .trimEnd() || null
  )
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
    const found = resultPage(row.url, row.domain)
    const host = found && new URL(found.url).hostname
    const page =
      found && (found.cut || typeof row.domain !== 'string' || row.domain.toLowerCase() === host)
        ? found
        : null
    out.push({
      type: row.type,
      absolute: at,
      organic:
        row.type === 'organic' && typeof row.rank_group === 'number' && row.rank_group <= 100
          ? row.rank_group
          : null,
      title: line(row.title, 200),
      url: page && !page.cut ? page.url : null,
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

// url names the page, or with cut only the host because the path may not be
// published. A cut address is never the start page and never becomes a link.
export type ResultPage = { url: string; reduced: boolean; cut: boolean }
const authority = /^https?:\/\/([^/?#]+)/i
const bareHost = (host: string) => host.replace(/^www\./, '')

// The page of a search result. null: the owner of the place is unknown.
export function resultPage(raw: unknown, indexedDomain?: unknown): ResultPage | null {
  if (typeof raw !== 'string' || googleRedirect(raw)) return null
  const clean = publicUrl(raw, indexedDomain)
  if (clean && PublicPage.safeParse(clean.url).success) return { ...clean, cut: false }
  const host = authority.exec(raw)?.[1]
  if (!host || /[\\\s\p{Cc}@]/u.test(host)) return null
  // A path that no parser accepts must not hide a host that is fine.
  const parsed = URL.parse(raw) ?? URL.parse(raw.slice(0, raw.indexOf(host) + host.length))
  if (!parsed || parsed.username || parsed.password || !AllowedOrigin.safeParse(parsed.origin).success)
    return null
  if (typeof indexedDomain === 'string') {
    const indexed = URL.parse('https://' + indexedDomain.trim())?.hostname
    if (!indexed || bareHost(indexed) !== bareHost(parsed.hostname)) return null
  }
  const url = parsed.origin + '/'
  if (!PublicPage.safeParse(url).success) return null
  return { url, reduced: /[?#]/.test(raw), cut: true }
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

const spell = z.object({ type: z.unknown().optional(), keyword: z.unknown().optional() })
const spellKinds: Record<string, Searched['kind']> = {
  showing_results_for: 'replaced',
  including_results_for: 'included',
  no_results_found_for: 'none',
}

// null: the own phrase was searched, also when only a suggestion was shown or
// when it differs in letter case or character form.
export function readSpell(raw: unknown, own: string): Searched | null {
  if (raw === null || raw === undefined) return null
  const { type, keyword } = spell.safeParse(raw).data ?? {}
  if (type === 'did_you_mean') return null
  const phrase = serpPhrase.safeParse(keyword).data?.replace(/\s+/gu, ' ')
  const kind = typeof type === 'string' && Object.hasOwn(spellKinds, type) ? spellKinds[type] : undefined
  const same = phrase !== undefined && normalize(phrase) === normalize(own)
  // No results for the own phrase means that others were shown instead.
  if (same && kind !== 'none') return null
  return { kind: kind ?? 'adjusted', ...(phrase !== undefined && !same && { phrase }) }
}

// Keep the rejection local to the adapter. Never include a URL, phrase,
// provider message or untrusted value in a diagnostic or a receipt.
const reject = (code: string, count = 0, state: 'failed' | 'partial' = 'partial') =>
  ({ code, count, state }) as const

// Ten results on the last page can also be a list the supplier delivered short.
// Only a last page with clearly fewer results than every page before it ends the list.
function lastPageEnds(pages: readonly number[]) {
  const last = pages.at(-1) ?? 0
  return pages.length > 1 && last <= 7 && pages.slice(0, -1).every((hits) => hits > last)
}

function readOrganic(data: z.infer<typeof search>) {
  const rows = data.items ?? []
  if (rows.length !== data.items_count) return reject('item_count', rows.length)
  if (!rows.length) return { state: 'empty' } as const
  const results = []
  const verified = []
  const unknown: number[] = []
  // Organic results of each delivered page.
  const pages: number[] = []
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
      pages[lastPage - 1] ??= 0
    }
    verified.push(item)
    if (item.type !== 'organic') continue
    const place: number = results.length + unknown.length + 1
    if (item.rank_group !== place) return reject('rank_sequence', results.length)
    if (lastPage) pages[lastPage - 1] = (pages[lastPage - 1] ?? 0) + 1
    const page = resultPage(item.url, item.domain)
    if (!page) {
      // Keep the place without inventing its owner. Later results keep their numbers.
      unknown.push(place)
      reduced = true
      continue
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
      ...(page.cut && { cut: true as const }),
    })
  }
  return { results, unknown, verified, reduced, lastPage, pages }
}

type Asked = Omit<Target, 'id' | 'language'> & { language: string }
export function readResults(result: unknown, target: Asked, depth: number, domain?: string | null) {
  const group = search.safeParse(result)
  if (!group.success) return reject('invalid_response', 0, 'failed')
  const data = group.data
  if (
    normalize(data.keyword) !== normalize(target.phrase) ||
    data.language_code !== target.language ||
    // A local search resolves the named place to its own location code.
    (target.locationName === undefined && data.location_code !== target.locationCode) ||
    (data.device !== undefined && data.device !== target.device)
  )
    return reject('target_mismatch', 0, 'failed')
  const organic = readOrganic(data)
  if (organic.state) return organic
  const { results, unknown, verified, reduced, lastPage, pages } = organic
  const places = results.length + unknown.length
  // Page limits cap the charge. Features can leave fewer organic rows on a
  // fully delivered page. Never convert a gap or an unverified short list
  // into a negative ranking at the purchased depth.
  const short = places < depth
  // The end of the result list: the provider crawled fewer pages than ordered
  // every crawled page is present and the last one is clearly shorter. The worker also requires the lower
  // settled cost before it counts as a check to the ordered depth.
  const ended =
    short &&
    data.pages_count !== undefined &&
    lastPage === data.pages_count &&
    data.pages_count < depth / 10 &&
    lastPageEnds(pages)
  if (
    places > depth ||
    (short && !data.pages_count) ||
    (data.pages_count !== undefined && (lastPage !== data.pages_count || lastPage > depth / 10))
  )
    return reject('page_coverage', results.length)
  const whole = short && data.pages_count === depth / 10
  const features = readFeatures(verified, data.item_types, domain)
  const overview =
    features.ai && features.ai !== 'absent'
      ? Results.shape.overview.safeParse(storedOverview(result)).data
      : undefined
  const questions = serpPhrases(verified, 'people_also_ask')
  const related = serpPhrases(verified, 'related_searches')
  const types = readTypes(verified, data.item_types)
  const hosts = readHosts(verified)
  const page = firstPage(verified)
  const searched = readSpell(data.spell, target.phrase)
  const value = Results.safeParse({
    depth: ended ? depth : places,
    results,
    ...(ended && { ended: true as const }),
    ...(whole && { whole: true as const }),
    ...(unknown.length && { unknown }),
    ...(searched && { searched }),
    ...(Object.keys(features).length && { features }),
    ...(overview && { overview }),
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
