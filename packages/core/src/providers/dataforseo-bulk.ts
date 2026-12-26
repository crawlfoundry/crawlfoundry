import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  bulkKinds,
  bulkLimit,
  BulkTarget,
  type BulkKind,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { decimal, scale, units } from '../amount.ts'
import { bulkProducts, products, type BulkProduct } from './dataforseo-products.ts'
import type { Call } from './dataforseo-call.ts'

// One figure for up to a thousand domains and pages in a single request.
// https://docs.dataforseo.com/v3/dataforseo_labs/google/bulk_traffic_estimation/live/
// https://docs.dataforseo.com/v3/backlinks/bulk_ranks/live/
// https://docs.dataforseo.com/v3/backlinks/bulk_referring_domains/live/
// https://docs.dataforseo.com/v3/backlinks/bulk_backlinks/live/
// https://docs.dataforseo.com/v3/backlinks/bulk_spam_score/live/

const targets = z.array(BulkTarget).min(1).max(bulkLimit)
export const BulkRequest = z.strictObject({ product: z.enum(bulkProducts), targets })
export type BulkRequest = z.infer<typeof BulkRequest>
export const asksFigures = <T extends { product: string }>(request: T): request is T & BulkRequest =>
  (bulkProducts as readonly string[]).includes(request.product)

export const bulkProductOf = {
  search: 'bulkTraffic',
  authority: 'bulkRanks',
  domains: 'bulkReferrers',
  links: 'bulkLinks',
  spam: 'bulkSpam',
} as const satisfies Record<BulkKind, BulkProduct>

// extra: rankings beside the traffic. Null: nothing is known about the target.
export type Figure = { target: string; value: number | null; extra: number | null }
export type Figures = { kind: 'figures'; figure: BulkKind; rows: Figure[] }

const count = z.int().nonnegative()
const share = z.int().min(0).max(100)
const target = z.string().min(1).max(2100)
const readers = {
  bulkTraffic: z
    .object({
      target,
      metrics: z
        .object({ organic: z.object({ etv: z.number().nonnegative(), count }).nullish() })
        .nullish(),
    })
    .transform(({ target, metrics }) => ({
      target,
      value: metrics?.organic?.etv ?? null,
      extra: metrics?.organic?.count ?? null,
    })),
  bulkRanks: z.object({ target, rank: share }).transform((r) => plain(r.target, r.rank)),
  bulkReferrers: z
    .object({ target, referring_main_domains: count })
    .transform((r) => plain(r.target, r.referring_main_domains)),
  bulkLinks: z.object({ target, backlinks: count }).transform((r) => plain(r.target, r.backlinks)),
  bulkSpam: z.object({ target, spam_score: share }).transform((r) => plain(r.target, r.spam_score)),
} satisfies Record<BulkProduct, z.ZodType<Figure>>
function plain(target: string, value: number): Figure {
  return { target, value, extra: null }
}
const group = z.object({
  location_code: z.int().nullish(),
  language_code: z.string().nullish(),
  items_count: count,
  items: z.array(z.unknown()).max(bulkLimit).nullable(),
})
// The supplier answers in its own order and may write an address with www or a slash more.
const key = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '')

export function bulkCall({ product, targets }: BulkRequest): Call {
  const { baseUsd, rowUsd, metadata, path } = products[product]
  const figure = bulkKinds.find((kind) => bulkProductOf[kind] === product)!
  const labs = product === 'bulkTraffic'
  return {
    maximumUsd: decimal(units(baseUsd) + units(rowUsd) * BigInt(targets.length), scale),
    payload: (where) => ({
      targets,
      ...(labs && { ...where, item_types: ['organic'] }),
      ...(product === 'bulkRanks' && { rank_scale: 'one_hundred' }),
    }),
    matches: (sent, data) =>
      Object.entries({ ...metadata, ...sent }).every(([name, value]) =>
        isDeepStrictEqual(data[name], value),
      ),
    paths: ['v3/' + path],
    read(result, where) {
      const wanted = new Map(targets.map((target) => [key(target), target]))
      const rows = new Map<string, Figure>()
      if (result !== null) {
        const found = group.safeParse(result).data
        if (
          !found ||
          found.items_count !== (found.items?.length ?? 0) ||
          (labs && found.location_code != null && found.location_code !== where.location_code) ||
          (labs && found.language_code != null && found.language_code !== where.language_code)
        )
          return
        for (const item of found.items ?? []) {
          const row = readers[product].safeParse(item).data
          const target = row && wanted.get(key(row.target))
          // One address nobody asked for says that the answer belongs to another request.
          if (!row || !target || rows.has(target)) return
          rows.set(target, { ...row, target })
        }
      }
      // A target without an entry is stored as asked, so it is not bought again.
      const all = targets.map((target) => rows.get(target) ?? { target, value: null, extra: null })
      return { kind: 'figures', figure, rows: all }
    },
  }
}
