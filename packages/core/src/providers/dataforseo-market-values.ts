import { z } from 'zod'
import {
  belongsTo,
  type DomainKeyword,
  DomainSnapshot,
  LinkAttribute,
  MarketLink,
  MarketLinks,
} from '@crawlfoundry/contracts/documents'
import { inTarget, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { TargetLink } from '@crawlfoundry/contracts/target-report'
import { SerpType, type SerpFeatures } from '@crawlfoundry/contracts/keywords'
import {
  MarketSelection,
  type BacklinkRows,
  type MarketPlan,
} from '@crawlfoundry/contracts/market-library'
import { reportSource } from '@crawlfoundry/contracts/market-reports'
import { locationCodes } from './dataforseo-products.ts'
import { metrics, publicUrl, resultPage, utc, WithheldRows } from './keyword-data-values.ts'

const google = z.literal('google')
const desktop = z.literal('desktop').optional()
const date = utc.transform((time) => new Date(time).toISOString().slice(0, 10))
const answerPage = z.object({
  target: z.string(),
  total_count: z.int().nonnegative().nullish(),
  items_count: z.int().nonnegative(),
  items: z.array(z.unknown()).max(1000).nullable(),
  offset: z.int().nonnegative().optional(),
})
const national = z.object({
  se_type: google,
  location_code: z.int(),
  language_code: z.string(),
  device: desktop,
})
// The keyword parser expects decimal tokens preserved by the JSON reader.
const decimal = z.union([z.string(), z.number().transform(String)]).nullish()
// Optional facts never reject a delivery. An unreadable value counts as absent.
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().catch(null)
const count = optional(z.number().min(0).max(1e12))
const rankScale = optional(z.number().min(0).max(1000))
export const strength = optional(
  z.object({
    backlinks: count,
    referring_domains: count,
    dofollow: count,
    rank: rankScale,
    main_domain_rank: rankScale,
  }),
)
// What a row repeats from its answer or its order may be missing. A stated value has to match.
const ranked = z.object({
  se_type: google.nullish(),
  keyword_data: z.object({
    se_type: google.nullish(),
    location_code: z.int().nullish(),
    language_code: z.string().nullish(),
    device: z.literal('desktop').nullish(),
    keyword: z.string(),
    keyword_info: z.looseObject({ cpc: decimal, competition: decimal }).nullish(),
    keyword_properties: z.unknown().optional(),
    search_intent_info: z.unknown().optional(),
    avg_backlinks_info: strength,
  }),
  ranked_serp_element: z.object({
    se_type: google.nullish(),
    is_lost: z.literal(false).nullish(),
    last_updated_time: date.nullish(),
    serp_item_types: optional(z.array(z.string()).max(250)),
    serp_item: z.object({
      se_type: google.nullish(),
      type: z.enum(['organic', 'paid']).nullish(),
      is_malicious: z.literal(false).nullish(),
      domain: z.string(),
      url: z.string(),
      rank_group: z.int(),
      rank_absolute: z.int().nullish(),
      etv: z.number().nullish(),
      rank_changes: optional(
        z.object({
          previous_rank_absolute: z.int().min(1).max(250).nullish(),
          is_new: z.boolean().nullish(),
          is_up: z.boolean().nullish(),
          is_down: z.boolean().nullish(),
        }),
      ),
      rank_info: optional(z.object({ page_rank: rankScale, main_domain_rank: rankScale })),
      backlinks_info: strength,
    }),
  }),
})

// One decimal keeps supplier averages readable and the stored document small.
const tenth = (value: number) => Math.round(value * 10) / 10
export function linkStrength(
  raw: z.infer<typeof strength>,
  rank?: number | null,
  domainRank?: number | null,
) {
  if (raw?.backlinks == null || raw.referring_domains == null) return undefined
  const page = rank ?? raw.rank
  const site = domainRank ?? raw.main_domain_rank
  return {
    links: tenth(raw.backlinks),
    domains: tenth(raw.referring_domains),
    ...(raw.dofollow != null && { follow: tenth(raw.dofollow) }),
    ...(page != null && { rank: tenth(page) }),
    ...(site != null && { domainRank: tenth(site) }),
  }
}

function rankChange(raw: z.infer<typeof ranked>['ranked_serp_element']['serp_item']['rank_changes']) {
  if (!raw) return undefined
  if (raw.is_new) return { state: 'new' as const }
  const state = raw.is_up ? 'up' : raw.is_down ? 'down' : 'same'
  return {
    state,
    ...(raw.previous_rank_absolute != null && { previous: raw.previous_rank_absolute }),
  } as const
}

// Same reading as the rank feature parser. A missing AI answer is not proof of absence.
const featureTypes = { ai: 'ai_overview', snippet: 'featured_snippet', local: 'local_pack' } as const
function serpLayout(raw: string[] | null | undefined) {
  if (!raw) return undefined
  const serpTypes = [...new Set(raw)].filter((type) => SerpType.safeParse(type).success) as SerpType[]
  const features: SerpFeatures = {}
  for (const [key, type] of Object.entries(featureTypes) as [keyof SerpFeatures, SerpType][]) {
    if (raw.includes(type)) features[key] = 'present'
    else if (key !== 'ai') features[key] = 'absent'
  }
  return { features, ...(serpTypes.length > 0 && { serpTypes }) }
}

const globalLinks = z.object({ mode: z.string().nullish(), custom_mode: z.null().optional() })
const backlink = z.object({
  type: z.literal('backlink').nullish(),
  domain_from: z.string(),
  domain_to: z.string(),
  url_from: z.string(),
  url_to: z.string(),
  is_lost: z.boolean().nullish(),
  first_seen: date.nullish(),
  last_seen: date.nullish(),
  dofollow: z.boolean().nullish(),
  anchor: z.string().nullish(),
  page_from_rank: z.int().min(0).max(1000).nullish(),
  url_to_status_code: z.int().nullish(),
  // Optional facts never reject a delivery. An unreadable value counts as absent.
  domain_from_rank: z.int().min(0).max(1000).nullish().catch(null),
  domain_from_country: z.string().nullish().catch(null),
  page_from_title: z.string().nullish().catch(null),
  page_from_external_links: z.int().nonnegative().nullish().catch(null),
  text_pre: z.string().nullish().catch(null),
  text_post: z.string().nullish().catch(null),
  semantic_location: z.string().nullish().catch(null),
  item_type: z.string().nullish().catch(null),
  attributes: z.array(z.string()).nullish().catch(null),
  backlink_spam_score: z.int().min(0).max(100).nullish().catch(null),
})

// Supplier names of a document's sections, read as one of the product's places.
const places: Record<string, MarketLink['position']> = {
  article: 'content',
  main: 'content',
  section: 'content',
  aside: 'sidebar',
  footer: 'footer',
  nav: 'navigation',
  header: 'header',
}
const kinds: Record<string, MarketLink['type']> = {
  anchor: 'text',
  image: 'image',
  redirect: 'redirect',
}
// An optional text keeps only a valid trimmed form. Longer text is cut at the edge
// that lies away from the link.
function text(raw: string | null | undefined, max: number, keep: 'start' | 'end' = 'start') {
  const clean = raw
    ?.replace(/[\p{Cc}\p{Cs}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return undefined
  if (clean.length <= max) return clean
  const clipped = keep === 'start' ? clean.slice(0, max) : clean.slice(-max)
  // The text contract counts UTF-16 units. Drop a split surrogate at the cut.
  return clipped.replace(/\p{Cs}/gu, '').trim()
}

function page(raw: string, host: string) {
  const parsed = URL.parse(raw)
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.hostname !== host)
    throw new Error('Invalid public page')
  return publicUrl(raw)
}
// The same address without failing over a path we may not publish: cut names only its host.
// Null when the address contradicts the stated host or may not be shown at all.
export function place(raw: string, host: string) {
  const found = resultPage(raw, host)
  return found && new URL(found.url).hostname === host ? found : null
}

// Kept answers write an address we may not publish as its host and "/..", so its path is
// gone and proves no folder and no page.
const pathGone = /\/(?:\.|%2e){1,2}(?:\/|[?#]|$)/i
// The delivered address decides about the target, before its path is cut.
export const reaches = (raw: string, domain: string, target: MarketTarget) =>
  inTarget(raw, domain, target) && (target.scope === 'host' || !pathGone.test(raw))

function readLink(
  raw: unknown,
  domain: string,
  day: string,
  lost: boolean,
  addresses: (link: z.infer<typeof backlink>) => object,
) {
  const link = backlink.parse(raw)
  if (
    (link.is_lost ?? lost) !== lost ||
    // The day a link was last seen is the only date of its loss.
    (lost && !link.last_seen) ||
    belongsTo(link.domain_from, domain) ||
    !belongsTo(link.domain_to, domain) ||
    (link.first_seen && link.first_seen > day) ||
    (link.last_seen && (link.last_seen > day || (link.first_seen && link.first_seen > link.last_seen)))
  )
    throw new Error('Invalid backlink')
  const anchor = MarketLink.shape.anchor.safeParse(link.anchor)
  return {
    ...addresses(link),
    first: link.first_seen ?? null,
    lost: lost ? (link.last_seen ?? null) : null,
    follow: link.dofollow ?? null,
    anchor: anchor.success ? anchor.data : null,
    ...(link.page_from_rank != null && {
      authority: { name: 'Page rank', value: link.page_from_rank, max: 1000 },
    }),
    ...(link.url_to_status_code && { status: link.url_to_status_code }),
    ...details(link),
  }
}
const wholeLink = (raw: unknown, domain: string, day: string, lost: boolean) =>
  MarketLink.parse(
    readLink(raw, domain, day, lost, (link) => ({
      from: page(link.url_from, link.domain_from)?.url,
      to: page(link.url_to, link.domain_to)?.url,
    })),
  )
// A link of a folder or page keeps its row when one of its paths may not be published.
const targetLink = (raw: unknown, domain: string, day: string) =>
  TargetLink.parse(
    readLink(raw, domain, day, false, (link) => {
      const from = place(link.url_from, link.domain_from)
      const to = place(link.url_to, link.domain_to)
      return {
        from: from?.url,
        to: to?.url,
        ...(from?.cut && { fromCut: true }),
        ...(to?.cut && { toCut: true }),
      }
    }),
  )

function details(link: z.infer<typeof backlink>) {
  const attributes = LinkAttribute.options.filter((name) => link.attributes?.includes(name))
  const type = link.item_type ? (kinds[link.item_type] ?? 'other') : undefined
  const position = link.semantic_location ? (places[link.semantic_location] ?? 'other') : undefined
  const title = text(link.page_from_title, 300)
  const before = text(link.text_pre, 200, 'end')
  const after = text(link.text_post, 200)
  const country = link.domain_from_country?.toUpperCase()
  return {
    ...(attributes.length > 0 && { attributes }),
    ...(type && { type }),
    ...(position && { position }),
    ...(title && { title }),
    ...(before && { before }),
    ...(after && { after }),
    ...(link.domain_from_rank != null && { domainRank: link.domain_from_rank }),
    ...(country && /^[A-Z]{2}$/.test(country) && { country }),
    ...(link.page_from_external_links != null && { outbound: link.page_from_external_links }),
    ...(link.last_seen && { seen: link.last_seen }),
    ...(link.backlink_spam_score != null && { spam: link.backlink_spam_score }),
  }
}

function opened(selection: MarketSelection, result: unknown, day: string, limit: number, offset = 0) {
  const parsed = MarketSelection.parse(selection)
  const { domain, from, to, page: pageNumber } = parsed
  const data = answerPage.parse(result)
  const items = data.items ?? []
  // Empty snapshots require a confirmed zero. A page of hits cannot prove a total.
  const total = data.total_count ?? (items.length ? undefined : 0)
  if (
    pageNumber !== 1 ||
    day < from ||
    day > to ||
    data.target !== domain ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000 ||
    items.length !== data.items_count ||
    items.length > limit ||
    (data.offset ?? offset) !== offset ||
    (total !== undefined && items.length > 0 && offset + items.length > total)
  )
    throw new Error('Invalid market result')
  return { ...parsed, data: { ...data, total }, items }
}

// Even without an index size, count withheld rows before deciding what may be kept.
export type LinkCounts = Pick<BacklinkRows, 'received' | 'valid'> & { index: number | undefined }

// One unpublishable source address, such as a spam page with an odd path, leaves out
// that link and never the paid page. A page without a single readable link fails.
function readLinks<T>(
  items: readonly unknown[],
  data: { total: number | undefined; items_count: number },
  read: (item: unknown) => T,
  lost: boolean,
  onLinks?: (rows: LinkCounts) => void,
) {
  const links = items.flatMap((item) => {
    try {
      return [read(item)]
    } catch {
      return []
    }
  })
  // The billable page includes rejected links, even if none can be published.
  if (items.length || data.total === 0)
    onLinks?.({ index: data.total, received: data.items_count, valid: links.length })
  if (items.length > 0 && links.length === 0) {
    // A row with the known shape was refused by our rules, not by a new format.
    const known = (item: unknown) => {
      const row = backlink.safeParse(item).data
      return !!row && (row.is_lost ?? lost) === lost
    }
    if (items.some(known)) throw new WithheldRows('No publishable backlinks')
    throw new Error('Invalid backlinks')
  }
  return links
}

// Keywords of one folder, page or host name. Rows outside are left out, so a paid answer
// without a single row inside is an empty excerpt and not an unreadable one.
export function readTargetKeywords(
  selection: MarketSelection,
  result: unknown,
  day: string,
  limit: number,
  target: MarketTarget,
) {
  const { rows, partial } = readRankings(selection, result, day, limit, 'organic', 0, target)
  if (rows.some((row) => (row.organic?.[0]?.position ?? 0) > 100)) throw new Error('Invalid ranking')
  return { rows, partial }
}

// Links to one folder, page or host name. Those outside are left out.
export function readTargetLinks(
  selection: MarketSelection,
  result: unknown,
  day: string,
  limit: number,
  target: MarketTarget,
  mode: MarketPlan['mode'],
  onLinks: (rows: LinkCounts) => void,
) {
  const { domain, data, items } = opened(selection, result, day, limit)
  if ((globalLinks.parse(result).mode ?? mode) !== mode) throw new Error('Invalid link mode')
  const inside = (item: unknown) => reaches(backlink.parse(item).url_to, domain, target)
  const read = (item: unknown) => ({ link: targetLink(item, domain, day), inside: inside(item) })
  return readLinks(items, data, read, false, onLinks).flatMap((row) => (row.inside ? [row.link] : []))
}

export function readMarketValues(
  selection: MarketSelection,
  result: unknown,
  day: string,
  limit: number,
  channel: 'organic' | 'paid' = 'organic',
  onLinks?: (rows: LinkCounts) => void,
  // The row a link list continues from, and whether it holds lost links.
  {
    offset = 0,
    lost = false,
    linkScope,
  }: {
    offset?: number
    lost?: boolean
    linkScope?: string
  } = {},
): DomainSnapshot | MarketLinks {
  const { kind, domain, market } = selection
  if (kind === 'domainSnapshot') {
    const { rows, partial, total } = readRankings(selection, result, day, limit, channel, offset)
    return DomainSnapshot.parse({
      domain,
      market,
      date: day,
      origin: 'snapshot',
      ...(total !== undefined && { total }),
      kind,
      source: channel === 'paid' ? reportSource.paid : 'Ranked keywords',
      depth: 100,
      partial,
      rows,
    })
  }
  const { data, items } = opened(selection, result, day, limit, offset)
  const snapshot = { domain, market, date: day, origin: 'snapshot' }
  if (channel === 'paid') throw new Error('Invalid paid scope')
  const mode = linkScope === 'one_per_domain' ? linkScope : 'as_is'
  if ((globalLinks.parse(result).mode ?? mode) !== mode) throw new Error('Invalid link mode')
  const links = readLinks(items, data, (item) => wholeLink(item, domain, day, lost), lost, onLinks)
  // Only the highest-ranked link per referring page is returned, even in as_is mode.
  // The selected market binds the order. The link index itself is global.
  return MarketLinks.parse({
    ...snapshot,
    ...(data.total !== undefined && { total: data.total }),
    kind,
    source: 'Backlinks · global',
    ...(lost && { lostOnly: true }),
    ...(linkScope && { linkScope }),
    globalLinks: true,
    partial: true,
    links,
  })
}

// The ranked keywords of an answer, checked row by row.
function readRankings(
  selection: MarketSelection,
  result: unknown,
  day: string,
  limit: number,
  channel: 'organic' | 'paid',
  offset: number,
  // The folder, page or host name the list was asked for.
  target?: MarketTarget,
) {
  const { domain, market, data, items } = opened(selection, result, day, limit, offset)
  const scope = national.parse(result)
  if (
    market.location !== null ||
    market.device !== 'desktop' ||
    scope.location_code !== locationCodes[market.market] ||
    scope.language_code !== market.language
  )
    throw new Error('Invalid ranking scope')
  let partial = data.total === undefined || items.length < data.total
  let outside = 0
  const rows = items.map((item): DomainKeyword | null => {
    const { keyword_data: keyword, ranked_serp_element: ranking } = ranked.parse(item)
    const hit = ranking.serp_item
    if (
      (keyword.location_code ?? scope.location_code) !== scope.location_code ||
      (keyword.language_code ?? scope.language_code) !== scope.language_code ||
      (hit.type ?? channel) !== channel ||
      !belongsTo(hit.domain, domain) ||
      (ranking.last_updated_time && ranking.last_updated_time > day)
    )
      throw new Error('Invalid ranking')
    // A path we may not publish costs only the address. The keyword is there, so the list
    // stays complete. Without a usable host the row is missing.
    const address = place(hit.url, hit.domain)
    if (!address || (target && !reaches(hit.url, domain, target))) {
      partial = true
      if (address) outside++
      return null
    }
    partial ||= address.reduced && !address.cut
    const { metrics: stats } = metrics(keyword)
    const change = rankChange(hit.rank_changes)
    const pageRank = hit.rank_info?.page_rank
    const links = linkStrength(hit.backlinks_info, null, hit.rank_info?.main_domain_rank)
    const placement = {
      position: hit.rank_group,
      url: address.url,
      ...(address.cut && { cut: true as const }),
      ...(hit.rank_absolute != null && { absolute: hit.rank_absolute }),
      ...(pageRank != null && { authority: { name: 'Page rank', value: tenth(pageRank), max: 1000 } }),
      ...(change && { change }),
      ...(links && { links }),
    }
    const layout = serpLayout(ranking.serp_item_types)
    const serpLinks = linkStrength(keyword.avg_backlinks_info)
    const context = { ...layout, ...(serpLinks && { serpLinks }) }
    // Paid rows never carry an organic traffic estimate.
    if (channel === 'paid')
      return { phrase: keyword.keyword, paid: [placement], ...(stats && { stats }), ...context }
    return {
      phrase: keyword.keyword,
      organic: [placement],
      ...(stats && { stats }),
      ...(hit.etv != null && { traffic: hit.etv }),
      ...context,
    }
  })
  const published = rows.filter((row) => row !== null)
  if (rows.length && !published.length && !outside) throw new WithheldRows('No publishable rankings')
  return { rows: published, partial, total: data.total }
}
