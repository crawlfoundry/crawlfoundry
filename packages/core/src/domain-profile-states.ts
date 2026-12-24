import {
  type FigureTrend,
  type ModuleReason,
  type ModuleState,
  type ProfileModule,
  type TrendFigure,
  type TrendGranularity,
  isFresh,
} from '@crawlfoundry/contracts/domain-profile'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'

// Pure rules of the domain overview states (docs/domain-profile.md): one clear
// state per module and the finest series of a figure for a period.

export type SavedCopy = {
  day: string
  fetchedAt: number
  partial?: boolean
  rows?: number
  total?: number | null
}
export type OrderState = {
  state: string
  failure: string | null
  createdAt: number
  acceptedAt: number
  expiresAt: number
  sentAt: number | null
  settledAt: number | null
}
export type Decided = {
  state: ModuleState
  since: number | null
  reason: ModuleReason | null
  fresh: boolean
}

const dayMs = 86400000
// One worker lease after the claim deadline before an open order counts as stalled.
const lease = 90000

// The newest order decides while it is open or failed after the newest copy. An
// open order past its deadline, a sent order whose receipt is still checked and
// an order closed without a recorded reason all end as failed. Nothing waits
// forever.
export function moduleState(
  module: ProfileModule,
  own: boolean,
  copy: SavedCopy | undefined,
  order: OrderState | undefined,
  today: string,
  now: number,
): Decided {
  const fresh = !!copy && isFresh(module, own, copy.day, today)
  const newer = (at: number) => !copy || copy.fetchedAt < at
  if (order && (order.state === 'queued' || order.state === 'checking')) {
    const deadline = order.sentAt === null ? order.expiresAt : order.sentAt + dayMs
    if (now < Math.max(deadline, order.acceptedAt) + lease)
      return { state: 'running', since: order.acceptedAt, reason: null, fresh }
    if (newer(order.createdAt)) return { state: 'failed', since: deadline, reason: 'stalled', fresh }
  }
  if (order?.state === 'unresolved' && newer(order.createdAt))
    return { state: 'failed', since: order.settledAt, reason: 'unconfirmed', fresh }
  // A person stopped it (paid_cancel.sql). Nothing of it was stored.
  if (order?.state === 'cancelled' && newer(order.createdAt))
    return { state: 'cancelled', since: order.settledAt, reason: null, fresh }
  if (order?.state === 'failed' && newer(order.createdAt)) {
    const reason = MarketFailure.safeParse(order.failure).data ?? 'unknown'
    return { state: 'failed', since: order.settledAt, reason, fresh }
  }
  if (copy) return { state: 'ready', since: null, reason: null, fresh }
  return { state: 'missing', since: null, reason: null, fresh: false }
}

// Metric names of each figure, finest series first. A plus adds metrics of one day.
export const trendSources: Record<TrendFigure, readonly (readonly [TrendGranularity, string])[]> = {
  authority: [
    ['day', 'linkDays.rank'],
    ['month', 'linkHistory.rank'],
    ['fetch', 'links.rank'],
  ],
  domains: [
    ['day', 'linkDays.domains'],
    ['month', 'linkHistory.domains'],
    ['fetch', 'links.domains'],
  ],
  backlinks: [
    ['day', 'linkDays.links'],
    ['month', 'linkHistory.links'],
    ['fetch', 'links.links'],
  ],
  newLinks: [['day', 'linkChanges.newLinks']],
  lostLinks: [['day', 'linkChanges.lostLinks']],
  newDomains: [['day', 'linkChanges.newDomains']],
  lostDomains: [['day', 'linkChanges.lostDomains']],
  keywords: [
    ['month', 'history.organic.keywords'],
    ['fetch', 'organic.keywords'],
  ],
  traffic: [
    ['month', 'history.organic.traffic'],
    ['fetch', 'organic.traffic'],
  ],
  trafficValue: [
    ['month', 'history.organic.trafficValueUsd'],
    ['fetch', 'organic.trafficValueUsd'],
  ],
  top3: [
    ['month', 'history.organic.pos1+history.organic.pos2_3'],
    ['fetch', 'organic.pos1+organic.pos2_3'],
  ],
  top10: [
    ['month', 'history.organic.pos1+history.organic.pos2_3+history.organic.pos4_10'],
    ['fetch', 'organic.pos1+organic.pos2_3+organic.pos4_10'],
  ],
  paidKeywords: [
    ['month', 'history.paid.keywords'],
    ['fetch', 'paid.keywords'],
  ],
  paidTraffic: [
    ['month', 'history.paid.traffic'],
    ['fetch', 'paid.traffic'],
  ],
}
export const linkFigures: ReadonlySet<TrendFigure> = new Set<TrendFigure>([
  'authority',
  'domains',
  'backlinks',
  'newLinks',
  'lostLinks',
  'newDomains',
  'lostDomains',
])
export function trendMetrics(figures: readonly TrendFigure[]) {
  return [...new Set(figures.flatMap((f) => trendSources[f].flatMap(([, name]) => name.split('+'))))]
}

type Point = { day: string; value: number }
export type MetricDays = Map<string, Map<string, number>>
// One value per day of a source: the sum of its metrics where all are known.
function sourcePoints(name: string, values: MetricDays): Point[] {
  const [first, ...rest] = name
    .split('+')
    .map((metric) => values.get(metric) ?? new Map<string, number>())
  if (!first) return []
  return [...first]
    .flatMap(([day, value]) => {
      let sum = value
      for (const part of rest) {
        const other = part.get(day)
        if (other === undefined) return []
        sum += other
      }
      return [{ day, value: sum }]
    })
    .sort((a, b) => a.day.localeCompare(b.day))
}

// The finest series with two values in the period. A period shorter than every
// series answers the last two values up to its end with coarse set, never a
// stretched axis. A single known value comes back alone without change.
export function pickTrend(
  figure: TrendFigure,
  values: MetricDays,
  from: string,
  to: string,
): FigureTrend {
  const sources = trendSources[figure].map(([granularity, name]) => ({
    granularity,
    all: sourcePoints(name, values).filter((p) => p.day <= to),
  }))
  for (const { granularity, all } of sources) {
    // A month belongs to the period when it overlaps it.
    const points = all.filter((p) =>
      granularity === 'month' ? p.day.slice(0, 7) >= from.slice(0, 7) : p.day >= from,
    )
    if (points.length >= 2) return trend(figure, granularity, false, points)
  }
  const fallback = sources.find((s) => s.all.length >= 2) ?? sources.find((s) => s.all.length > 0)
  if (!fallback) return { figure, granularity: null, coarse: false, points: [], change: null }
  return trend(figure, fallback.granularity, fallback.all.length >= 2, fallback.all.slice(-2))
}
function trend(
  figure: TrendFigure,
  granularity: TrendGranularity,
  coarse: boolean,
  points: Point[],
): FigureTrend {
  const kept = points.slice(-1100)
  const first = kept[0]
  const last = kept.at(-1)
  const change =
    first && last && kept.length >= 2
      ? {
          from: first,
          to: last,
          delta: last.value - first.value,
          ratio: first.value === 0 ? null : (last.value - first.value) / first.value,
        }
      : null
  return { figure, granularity, coarse, points: kept, change }
}
