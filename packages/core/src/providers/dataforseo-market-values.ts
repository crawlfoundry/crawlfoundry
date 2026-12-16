import { z } from 'zod'
import { belongsTo, DomainSnapshot, MarketLink, MarketLinks } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { reportSource } from '@crawlfoundry/contracts/market-reports'
import { locationCodes } from './dataforseo-products.ts'
import { metrics, publicUrl, utc } from './keyword-data-values.ts'

const google = z.literal('google')
const desktop = z.literal('desktop').optional()
const date = utc.transform((time) => new Date(time).toISOString().slice(0, 10))
const resultPage = z.object({
  target: z.string(),
  total_count: z.int().nonnegative(),
  items_count: z.int().nonnegative(),
  items: z.array(z.unknown()).max(1000).nullable(),
  offset: z.literal(0).optional(),
})
const national = z.object({
  se_type: google,
  location_code: z.int(),
  language_code: z.string(),
  device: desktop,
})
// The keyword parser expects decimal tokens preserved by the JSON reader.
const decimal = z.union([z.string(), z.number().transform(String)]).nullish()
const ranked = z.object({
  se_type: google,
  keyword_data: national.extend({
    keyword: z.string(),
    keyword_info: z.looseObject({ cpc: decimal, competition: decimal }).nullish(),
    keyword_properties: z.unknown().optional(),
    search_intent_info: z.unknown().optional(),
  }),
  ranked_serp_element: z.object({
    se_type: google,
    is_lost: z.literal(false),
    last_updated_time: date.optional(),
    serp_item: z.object({
      se_type: google,
      type: z.enum(['organic', 'paid']),
      is_malicious: z.literal(false).nullish(),
      domain: z.string(),
      url: z.string(),
      rank_group: z.int(),
      rank_absolute: z.int().nullish(),
      etv: z.number().nullish(),
    }),
  }),
})

const globalLinks = z.object({ mode: z.literal('as_is'), custom_mode: z.null().optional() })
const backlink = z.object({
  type: z.literal('backlink'),
  domain_from: z.string(),
  domain_to: z.string(),
  url_from: z.string(),
  url_to: z.string(),
  is_lost: z.literal(false),
  first_seen: date.nullish(),
  last_seen: date.nullish(),
  dofollow: z.boolean().nullish(),
  anchor: z.string().nullish(),
  page_from_rank: z.int().min(0).max(1000).nullish(),
  url_to_status_code: z.int().nullish(),
})

function page(raw: string, host: string) {
  const clean = publicUrl(raw)
  if (!clean || new URL(clean.url).hostname !== host) throw new Error('Invalid public page')
  return clean
}

function readLink(raw: unknown, domain: string, day: string) {
  const link = backlink.parse(raw)
  if (
    belongsTo(link.domain_from, domain) ||
    !belongsTo(link.domain_to, domain) ||
    (link.last_seen && (link.last_seen > day || (link.first_seen && link.first_seen > link.last_seen)))
  )
    throw new Error('Invalid backlink')
  const anchor = MarketLink.shape.anchor.safeParse(link.anchor)
  return {
    from: page(link.url_from, link.domain_from).url,
    to: page(link.url_to, link.domain_to).url,
    first: link.first_seen ?? null,
    lost: null,
    follow: link.dofollow ?? null,
    anchor: anchor.success ? anchor.data : null,
    ...(link.page_from_rank != null && {
      authority: { name: 'Page rank', value: link.page_from_rank, max: 1000 },
    }),
    ...(link.url_to_status_code && { status: link.url_to_status_code }),
  }
}

export function readMarketValues(
  selection: MarketSelection,
  result: unknown,
  day: string,
  limit: number,
  channel: 'organic' | 'paid' = 'organic',
): DomainSnapshot | MarketLinks {
  const { kind, domain, market, from, to, page: pageNumber } = MarketSelection.parse(selection)
  const data = resultPage.parse(result)
  const items = data.items ?? []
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
    items.length > data.total_count
  )
    throw new Error('Invalid market result')
  const snapshot = { domain, market, date: day, origin: 'snapshot', total: data.total_count }
  if (channel === 'paid' && kind !== 'domainSnapshot') throw new Error('Invalid paid scope')
  if (kind === 'marketLinks') {
    globalLinks.parse(result)
    // Only the highest-ranked link per referring page is returned, even in as_is mode.
    // The selected market binds the order. The link index itself is global.
    return MarketLinks.parse({
      ...snapshot,
      kind,
      source: 'Backlinks · global',
      globalLinks: true,
      partial: true,
      links: items.map((item) => readLink(item, domain, day)),
    })
  }
  const scope = national.parse(result)
  if (
    market.location !== null ||
    market.device !== 'desktop' ||
    scope.location_code !== locationCodes[market.market] ||
    scope.language_code !== market.language
  )
    throw new Error('Invalid ranking scope')
  let partial = items.length < data.total_count
  const rows = items.map((item) => {
    const { keyword_data: keyword, ranked_serp_element: ranking } = ranked.parse(item)
    const hit = ranking.serp_item
    if (
      keyword.location_code !== scope.location_code ||
      keyword.language_code !== scope.language_code ||
      hit.type !== channel ||
      !belongsTo(hit.domain, domain) ||
      (ranking.last_updated_time && ranking.last_updated_time > day)
    )
      throw new Error('Invalid ranking')
    const address = page(hit.url, hit.domain)
    partial ||= address.reduced
    const { metrics: stats } = metrics(keyword)
    const placement = {
      position: hit.rank_group,
      url: address.url,
      ...(hit.rank_absolute != null && { absolute: hit.rank_absolute }),
    }
    // Paid rows never carry an organic traffic estimate.
    if (channel === 'paid')
      return { phrase: keyword.keyword, paid: [placement], ...(stats && { stats }) }
    return {
      phrase: keyword.keyword,
      organic: [placement],
      ...(stats && { stats }),
      ...(hit.etv != null && { traffic: hit.etv }),
    }
  })
  return DomainSnapshot.parse({
    ...snapshot,
    kind,
    source: channel === 'paid' ? reportSource.paid : 'Ranked keywords',
    depth: 100,
    partial,
    rows,
  })
}
