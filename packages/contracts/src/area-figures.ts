// What a grid says about one domain. The browser and the server count with the same functions.
import {
  areaCompetitorLimit,
  coordinateKey,
  projectPoint,
  sameAreaScope,
  type AreaInfo,
  type AreaMeasurement,
  type Coordinate,
} from './area-measurement.ts'
import { belongsTo } from './market-snapshots.ts'

export type Band = 'all' | 'inner' | 'outer'
export type Share = { hits: number; eligible: number }
export type PointRank = Coordinate & {
  east: number
  north: number
  metres: number
  index: number
  key: string
  checked: number
  rank: number | null
  url: string | null
}

function normalizeHost(host: string) {
  return host.toLowerCase().replace(/^www\./, '')
}

function resolveResultHost(host: string, own: string, rivals: readonly string[]): string | null {
  if (belongsTo(host, own)) return null
  for (const rival of rivals) {
    if (belongsTo(host, rival)) return rival
  }
  return normalizeHost(host)
}

function pointHitsForDomain(
  body: AreaMeasurement,
  domain: string,
): { rank: number | null; url: string | null }[] {
  const isDeclaredRival = body.rivals.includes(domain)
  return body.points.map((point) => {
    if (!point.urls) return { rank: null, url: null }
    for (let i = 0; i < point.urls.length; i++) {
      const address = point.urls[i]
      if (!address) continue
      try {
        const host = new URL(address).hostname
        if (domain === body.domain || isDeclaredRival) {
          if (belongsTo(host, domain)) return { rank: i + 1, url: address }
        } else if (resolveResultHost(host, body.domain, body.rivals) === domain) {
          return { rank: i + 1, url: address }
        }
      } catch {
        continue
      }
    }
    return { rank: null, url: null }
  })
}

export function averageRank(points: readonly Pick<PointRank, 'checked' | 'rank'>[]) {
  const ranked = points.filter(
    (p): p is { checked: number; rank: number } => p.checked > 0 && p.rank !== null,
  )
  if (!ranked.length) return null
  return ranked.reduce((sum, p) => sum + p.rank, 0) / ranked.length
}

function summarizePoints(depth: number, points: PointRank[]) {
  const share = (target: number): Share => {
    const checked = points.filter((p) => p.checked >= target)
    return {
      eligible: checked.length,
      hits: checked.filter((p) => p.rank !== null && p.rank <= target).length,
    }
  }
  const planned = points.length
  const complete = points.filter((p) => p.checked === depth).length
  const missing = points.filter((p) => !p.checked).length
  return {
    complete,
    planned,
    missing,
    partial: planned - complete - missing,
    top3: share(3),
    top10: share(10),
    average: averageRank(points),
    points,
  }
}

export function areaStats(area: AreaInfo, domain: string, band: Band, body?: AreaMeasurement) {
  const column = [area.domain, ...area.rivals].indexOf(domain)
  const hits = column < 0 && body ? pointHitsForDomain(body, domain) : null
  if (column < 0 && !hits) return null
  const points: PointRank[] = area.points.flatMap((p, index) => {
    const position = projectPoint(area.center, p)
    const inner = position.metres <= area.radiusM / 2
    if (band !== 'all' && inner !== (band === 'inner')) return []
    const url = body?.points[index]?.urls
    const rank = column >= 0 ? (p.ranks[column] ?? null) : (hits?.[index]?.rank ?? null)
    const matchedUrl = rank !== null && url ? (url[rank - 1] ?? null) : (hits?.[index]?.url ?? null)
    return [
      {
        ...position,
        ...p,
        index,
        key: coordinateKey(p),
        rank,
        url: matchedUrl,
      },
    ]
  })
  return summarizePoints(area.depth, points)
}
export type AreaStats = NonNullable<ReturnType<typeof areaStats>>
export type Marker = AreaStats['points'][number]

type Leader = Pick<AreaStats, 'top3' | 'top10' | 'average'> & { domain: string }
const leading = (a: Leader, b: Leader) =>
  b.top10.hits - a.top10.hits ||
  b.top3.hits - a.top3.hits ||
  (a.average ?? Number.POSITIVE_INFINITY) - (b.average ?? Number.POSITIVE_INFINITY) ||
  a.domain.localeCompare(b.domain)

// The other domains of a grid, the declared ones always among them.
export function extractedCompetitors(body: AreaMeasurement) {
  const seen = new Set<string>(body.rivals)
  for (const point of body.points) {
    if (!point.urls) continue
    for (const address of point.urls) {
      try {
        const host = new URL(address).hostname
        const competitor = resolveResultHost(host, body.domain, body.rivals)
        if (competitor) seen.add(competitor)
      } catch {
        continue
      }
    }
  }
  const summaries = Array.from(seen, (name) => {
    const hits = pointHitsForDomain(body, name)
    const points: PointRank[] = body.points.map((p, index) => ({
      ...projectPoint(body.center, p),
      lat: p.lat,
      lon: p.lon,
      checked: p.urls?.length ?? 0,
      index,
      key: coordinateKey(p),
      rank: hits[index]?.rank ?? null,
      url: hits[index]?.url ?? null,
    }))
    return { domain: name, declared: body.rivals.includes(name), ...summarizePoints(body.depth, points) }
  })
  summaries.sort(leading)
  const declared = summaries.filter((s) => s.declared)
  const discovered = summaries.filter((s) => !s.declared)
  return [...declared, ...discovered]
    .slice(0, areaCompetitorLimit)
    .sort(leading)
    .map((c) => c.domain)
}

export const rankText = (point: Pick<Marker, 'checked' | 'rank'>) =>
  !point.checked ? '–' : point.rank === null ? '>' + point.checked : String(point.rank)
export const fraction = (s: Share) => (s.eligible ? s.hits + '/' + s.eligible : '–')

export type ComparisonPointRow = {
  key: string
  index: number
  lat: number
  lon: number
  metres: number
  previousChecked: number
  currentChecked: number
  previousRank: number | null
  currentRank: number | null
  delta: number | null
  status: 'improved' | 'declined' | 'same' | 'outside' | 'gap'
}

export type AreaComparison = {
  top3: { eligible: number; currentHits: number; previousHits: number }
  top10: { eligible: number; currentHits: number; previousHits: number }
  average: {
    matched: number
    currentAvg: number | null
    previousAvg: number | null
    delta: number | null
  }
  rows: ComparisonPointRow[]
}

// Compare the very same locations checked at both dates. A missing point
// or shallower search must never create a gain, a loss or a substitute rank.
export function compareAreaMeasurements(
  current: AreaInfo,
  baseline: AreaInfo,
  domain: string,
  band: Band,
  currentBody?: AreaMeasurement,
  baselineBody?: AreaMeasurement,
): AreaComparison | null {
  if (!sameAreaScope(current, baseline)) return null
  const now = areaStats(current, domain, band, currentBody)
  const before = areaStats(baseline, domain, band, baselineBody)
  if (!now || !before) return null
  const prior = new Map(before.points.map((p) => [p.key, p]))
  const compare = (depth: number) => {
    let eligible = 0,
      currentHits = 0,
      previousHits = 0
    for (const point of now.points) {
      const previous = prior.get(point.key)
      if (!previous || previous.checked < depth || point.checked < depth) continue
      eligible++
      if (previous.rank !== null && previous.rank <= depth) previousHits++
      if (point.rank !== null && point.rank <= depth) currentHits++
    }
    return { eligible, currentHits, previousHits }
  }

  let matched = 0
  let sumCurr = 0
  let sumPrev = 0
  const rows: ComparisonPointRow[] = now.points.map((point) => {
    const previous = prior.get(point.key)
    const previousChecked = previous?.checked ?? 0
    const previousRank = previous?.rank ?? null
    const baseRow = {
      key: point.key,
      index: point.index,
      lat: point.lat,
      lon: point.lon,
      metres: point.metres,
      previousChecked,
      currentChecked: point.checked,
      previousRank,
      currentRank: point.rank,
    }
    if (!previous || previousChecked === 0 || point.checked === 0) {
      return { ...baseRow, delta: null, status: 'gap' }
    }
    if (previousRank !== null && point.rank !== null) {
      matched++
      sumCurr += point.rank
      sumPrev += previousRank
      const delta = previousRank - point.rank
      return {
        ...baseRow,
        delta,
        status: delta > 0 ? 'improved' : delta < 0 ? 'declined' : 'same',
      }
    }
    if (previousRank !== null && point.rank === null) {
      if (point.checked < previousRank) return { ...baseRow, delta: null, status: 'gap' }
      return { ...baseRow, delta: null, status: 'declined' }
    }
    if (previousRank === null && point.rank !== null) {
      if (previousChecked < point.rank) return { ...baseRow, delta: null, status: 'gap' }
      return { ...baseRow, delta: null, status: 'improved' }
    }
    if (previousChecked !== point.checked) {
      return { ...baseRow, delta: null, status: 'gap' }
    }
    return { ...baseRow, delta: null, status: 'outside' }
  })

  const currentAvg = matched > 0 ? sumCurr / matched : null
  const previousAvg = matched > 0 ? sumPrev / matched : null
  return {
    top3: compare(3),
    top10: compare(10),
    average: {
      matched,
      currentAvg,
      previousAvg,
      delta: currentAvg !== null && previousAvg !== null ? previousAvg - currentAvg : null,
    },
    rows,
  }
}

export function pairedArea(current: AreaInfo, earlier: AreaInfo, domain: string, band: Band) {
  if (current.observedAt <= earlier.observedAt) return null
  const result = compareAreaMeasurements(current, earlier, domain, band)
  return result ? { top3: result.top3, top10: result.top10 } : null
}

export const areaCsvHeader = [
  'location',
  'phrase',
  'domain',
  'engine',
  'market',
  'language',
  'device',
  'observed_at',
  'depth',
  'point',
  'lat',
  'lon',
  'distance_m',
  'checked',
  'position',
  'url',
] as const

export function areaCsvFileName(body: AreaMeasurement, domain: string) {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}.-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'area'
  return `local-tracking-${slug(body.market.location)}-${slug(body.phrase)}-${slug(domain)}`
}

// One row per point in the selected band. A missing measurement stays empty and never counts as a loss.
export function areaCsvRows(
  body: AreaMeasurement,
  stats: AreaStats,
  domain: string,
  notFound: (depth: number) => string,
): (string | number | null)[][] {
  const observedAt = new Date(body.observedAt).toISOString()
  const rows: (string | number | null)[][] = [[...areaCsvHeader]]
  for (const point of stats.points) {
    const position =
      point.checked === 0 ? null : point.rank === null ? notFound(point.checked) : point.rank
    rows.push([
      body.market.location,
      body.phrase,
      domain,
      body.market.engine,
      body.market.market,
      body.market.language,
      body.market.device,
      observedAt,
      body.depth,
      point.index + 1,
      point.lat,
      point.lon,
      Math.round(point.metres),
      point.checked,
      position,
      point.url,
    ])
  }
  return rows
}
