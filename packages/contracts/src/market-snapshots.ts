import { z } from 'zod'
import { Day } from './analytics.ts'
import { Description, Market, normalize, Phrase, PublicPage, Statistics } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'
import { SerpFeatures, SerpType } from './rank-features-schema.ts'
export { FeatureState } from './rank-features-schema.ts'

// These are user-supplied observations. They grant no supplier or tracking entitlement.
const depth = z.int().min(1).max(100)
// The imported estimate of organic traffic for the named domain. Neither
// the measurement interval nor a paid traffic estimate can be inferred.
const traffic = z.number().min(0).max(1e12)
export const SnapshotInfo = z.strictObject({
  domain: WebsiteDomain,
  date: Day,
  market: Market,
  source: Description,
  sourceVersion: Description.optional(),
  delivery: z.enum(['library', 'purchase']).optional(),
  globalLinks: z.literal(true).optional(),
  origin: z.enum(['snapshot', 'history']),
  partial: z.boolean(),
  total: z.int().nonnegative().optional(),
  depth: depth.optional(),
  // How the supplier chose the rows of an excerpt. Absent means by position.
  order: z.literal('traffic').optional(),
})
export type SnapshotInfo = z.infer<typeof SnapshotInfo>

export function sameMarket(a: Market, b: Market) {
  return (
    a.market === b.market &&
    a.language === b.language &&
    a.engine === b.engine &&
    a.location === b.location &&
    a.device === b.device
  )
}

// Coverage and the order of observation dates depend on the comparison.
export function sameSnapshotScope(a: SnapshotInfo, b: SnapshotInfo) {
  return (
    a.domain === b.domain &&
    sameMarket(a.market, b.market) &&
    a.depth === b.depth &&
    a.source === b.source &&
    a.sourceVersion === b.sourceVersion &&
    a.delivery === b.delivery &&
    a.globalLinks === b.globalLinks &&
    a.origin === b.origin &&
    a.order === b.order
  )
}

export const Authority = z
  .strictObject({ name: Description, value: z.number().nonnegative(), max: z.number().positive() })
  .refine(({ value, max }) => value <= max)
export type Authority = z.infer<typeof Authority>
// Movement the supplier saw since its previous check of the same result page.
// `previous` is the earlier absolute rank and is absent for a new result.
export const RankChange = z
  .strictObject({
    state: z.enum(['new', 'up', 'down', 'same']),
    previous: z.int().min(1).max(250).optional(),
  })
  .refine(({ state, previous }) => state !== 'new' || previous === undefined)
export type RankChange = z.infer<typeof RankChange>
// Link counts of a ranking page, or their average over the pages on a result
// page. Ranks use the supplier's 0 to 1000 scale. Averages may be fractional.
const amount = z.number().min(0).max(1e12)
const scale = z.number().min(0).max(1000)
export const LinkStrength = z.strictObject({
  links: amount,
  domains: amount,
  follow: amount.optional(),
  rank: scale.optional(),
  domainRank: scale.optional(),
})
export type LinkStrength = z.infer<typeof LinkStrength>
export const MarketHit = z
  .strictObject({
    position: depth,
    absolute: z.int().min(1).max(250).optional(),
    url: PublicPage.transform((value) => new URL(value).href).pipe(PublicPage),
    // The path may not be published: url names only the host and is no page.
    cut: z.literal(true).optional(),
    authority: Authority.optional(),
    change: RankChange.optional(),
    links: LinkStrength.optional(),
  })
  .refine(({ position, absolute }) => absolute === undefined || absolute >= position)
  // Also asked for an address that was already refused, so it must not throw.
  .refine(({ url, cut }) => !cut || URL.parse(url)?.pathname === '/')
export type MarketHit = z.infer<typeof MarketHit>

// Domain exports can contain sparse ranks for several hosts. Never turn these
// into a contiguous SERP, or infer a paid placement from an absolute rank.
const hits = z
  .array(MarketHit)
  .max(100)
  .refine((rows) => {
    let position = 0
    let absolute = 0
    for (const hit of rows) {
      if (hit.position <= position || (hit.absolute !== undefined && hit.absolute <= absolute))
        return false
      position = hit.position
      absolute = hit.absolute ?? absolute
    }
    return true
  })
export const DomainKeyword = z
  .strictObject({
    phrase: Phrase,
    organic: hits.optional(),
    paid: hits.optional(),
    stats: Statistics.optional(),
    traffic: traffic.optional(),
    branded: z.boolean().optional(),
    features: SerpFeatures.optional(),
    // Every element type seen on the result page, in supplier order. Unknown
    // types are dropped, so a missing type is not proof of absence.
    serpTypes: z
      .array(SerpType)
      .max(SerpType.options.length)
      .refine((types) => new Set(types).size === types.length)
      .optional(),
    // Average link strength of the pages that rank for the phrase.
    serpLinks: LinkStrength.optional(),
  })
  .refine((row) => row.organic !== undefined || row.paid !== undefined)
export type DomainKeyword = z.infer<typeof DomainKeyword>

export function belongsTo(host: string, domain: string) {
  return host === domain || host.endsWith('.' + domain)
}

// Exports are sparse. A missing list means unknown, while [] records a checked result with no hit.
export function bestHit(
  row: DomainKeyword,
  domain: string,
  channel: 'organic' | 'paid',
): MarketHit | null | undefined {
  const hits = row[channel]
  if (!hits) return undefined
  return hits.find((hit) => belongsTo(new URL(hit.url).hostname, domain)) ?? null
}

// A sparse list of other hosts cannot prove that the selected domain entered or dropped out.
export function comparableHit(
  hit: MarketHit | null | undefined,
  list: MarketHit[] | undefined,
  depth: number,
) {
  return !!hit || list?.length === 0 || list?.length === depth
}

export const DomainSnapshot = SnapshotInfo.extend({
  kind: z.literal('domainSnapshot'),
  depth,
  authority: Authority.optional(),
  traffic: traffic.optional(),
  // Value of the estimated organic traffic, expressed in currency minor units.
  trafficValue: Statistics.shape.cpc.unwrap().extend({ minor: z.int().nonnegative() }).optional(),
  rows: z.array(DomainKeyword).max(2000),
}).refine(
  ({ rows, date, depth, total, partial }) =>
    (rows.length > 0 || total === 0) &&
    (total === undefined || (partial ? total >= rows.length : total === rows.length)) &&
    new Set(rows.map((row) => normalize(row.phrase))).size === rows.length &&
    rows.every(
      (row) =>
        (row.organic?.at(-1)?.position ?? 0) <= depth &&
        (row.paid?.at(-1)?.position ?? 0) <= depth &&
        !row.stats?.trend.some(({ month }) => month > date),
    ),
)
export type DomainSnapshot = z.infer<typeof DomainSnapshot>
