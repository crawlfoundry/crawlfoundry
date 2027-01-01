import { z } from 'zod'
import { Day } from './analytics.ts'
import { normalize, Phrase, Statistics } from './keywords.ts'
import { belongsTo, MarketHit } from './market-snapshots.ts'
import { WebsiteDomain } from './settings.ts'

const count = z.int().nonnegative().optional()
const estimate = z.number().min(0).max(1e12).optional()
export const DomainSegment = z
  .strictObject({
    keywords: count,
    traffic: estimate,
    trafficValueUsd: estimate,
    pos1: count,
    pos2_3: count,
    pos4_10: count,
    pos11_20: count,
    pos21_30: count,
    pos31_40: count,
    pos41_50: count,
    pos51_100: count,
    new: count,
    up: count,
    down: count,
    lost: count,
  })
  .refine((segment) => Object.values(segment).some((value) => value !== undefined))
export type DomainSegment = z.infer<typeof DomainSegment>

export const segmentKeys = [
  'pos1',
  'pos2_3',
  'pos4_10',
  'pos11_20',
  'pos21_30',
  'pos31_40',
  'pos41_50',
  'pos51_100',
] as const
export type SegmentKey = (typeof segmentKeys)[number]
export function strictSum(segment: DomainSegment | undefined, keys: readonly SegmentKey[]) {
  let total = 0
  for (const key of keys) {
    const value = segment?.[key]
    if (value === undefined) return undefined
    total += value
  }
  return total
}

export const DomainMetrics = z
  .strictObject({
    organic: DomainSegment.optional(),
    paid: DomainSegment.optional(),
  })
  .refine((row) => !!(row.organic || row.paid))
export type DomainMetrics = z.infer<typeof DomainMetrics>

const { url, position, absolute } = MarketHit.shape
const history = DomainMetrics.safeExtend({ month: Day.refine((day) => day.endsWith('-01')) })
const rival = z.strictObject({
  domain: WebsiteDomain,
  intersections: count,
  averagePosition: z.number().min(1).max(100).optional(),
  ownShared: DomainMetrics.optional(),
  shared: DomainMetrics.optional(),
  full: DomainMetrics.optional(),
})
const gap = z
  .strictObject({
    phrase: Phrase,
    position,
    absolute,
    url,
    traffic: estimate,
    stats: Statistics.optional(),
  })
  .refine((row) => row.absolute === undefined || row.absolute >= row.position)

export const DomainReport = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('lostKeywords'),
    rows: z
      .array(z.strictObject({ phrase: Phrase, position: position.nullable(), url: url.nullable() }))
      .max(1000),
  }),
  z.strictObject({ type: z.literal('totals'), rows: z.array(DomainMetrics).max(1) }),
  z.strictObject({
    type: z.literal('history'),
    rows: z
      .array(history)
      .max(120)
      .refine((rows) => rows.every(({ month }, i) => month > (rows[i - 1]?.month ?? ''))),
  }),
  z.strictObject({
    type: z.literal('pages'),
    rows: z.array(DomainMetrics.safeExtend({ url })).max(1000),
  }),
  z
    .strictObject({
      type: z.literal('rivals'),
      // Present when the purchase asked only for named domains of the pool.
      domains: z.array(WebsiteDomain).min(1).max(10).optional(),
      rows: z
        .array(rival)
        .max(1000)
        .refine((rows) => new Set(rows.map((row) => row.domain)).size === rows.length),
    })
    .refine(({ domains, rows }) => !domains || rows.every((row) => domains.includes(row.domain))),
  z
    .strictObject({
      type: z.literal('gap'),
      rival: WebsiteDomain,
      rows: z.array(gap).max(1000),
    })
    .refine(
      ({ rival, rows }) =>
        rows.every((row) => belongsTo(new URL(row.url).hostname, rival)) &&
        new Set(rows.map((row) => normalize(row.phrase))).size === rows.length,
    ),
])
export type DomainReport = z.infer<typeof DomainReport>
