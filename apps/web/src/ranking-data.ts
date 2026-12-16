import {
  sameFeatures,
  type Detail,
  type Filter,
  type KeywordRow,
  type Position,
  type Result,
} from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'
import { overlaps } from './domains-data.ts'
import { periodStart } from './period.ts'
import { clickRates, rankChange, rankingDefaults } from './keyword-library-data.ts'

export function rankingFilter(search: Pick<Search, 'zeit' | 'rnDepth'>, now = Date.now()): Filter {
  const since = periodStart(search.zeit ?? '30', now)
  return { ...rankingDefaults, daily: true, since: since || undefined, rankDepth: search.rnDepth }
}

export function inPeriod(history: Position[], span: Search['zeit'], now: number) {
  const start = periodStart(span, now)
  return history.filter((p) => p.observedAt >= start && p.observedAt <= now)
}

function comparable(prior: Position | undefined, latest: Position | undefined) {
  return prior &&
    latest &&
    prior.observedAt < latest.observedAt &&
    prior.source === latest.source &&
    prior.depth === latest.depth
    ? prior
    : null
}

function urlChanged(prior: Position | null, latest: Position | null) {
  return !!(
    prior?.url &&
    latest?.url &&
    prior.organic != null &&
    latest.organic != null &&
    prior.url !== latest.url
  )
}

export function rankingRow(row: KeywordRow, span: Search['zeit'], now: number, depth?: number) {
  const source =
    row.dailyHistory ?? row.history ?? [row.position, row.previous].filter((p): p is Position => !!p)
  const daily = new Map<string, Position>()
  for (const point of inPeriod(source, span, now)) {
    if (depth && point.depth !== depth) continue
    const day = new Date(point.observedAt).toISOString().slice(0, 10)
    if (!daily.has(day)) daily.set(day, point)
  }
  const history = [...daily.values()]
  const [latest, prior] = history
  const position = latest ?? null
  const previous = comparable(prior, latest)
  const delta = rankChange({ position, previous })
  const switched = urlChanged(previous, position)
  const rank = position?.organic ?? null
  // Shallow results cannot establish absence from the top ten.
  const lost =
    previous?.organic != null &&
    previous.organic <= 10 &&
    (rank === null ? (position?.depth ?? 0) >= 10 : rank > 10)
  const otherDepth = !!(depth && row.rankDepths?.length && !row.rankDepths.includes(depth))
  return { row, position, previous, history, daily, delta, switched, lost, otherDepth } as const
}
export type Ranking = ReturnType<typeof rankingRow>

export function rankingDays(rows: Ranking[]) {
  return [...new Set(rows.flatMap(({ daily }) => [...daily.keys()]))].sort().slice(-12)
}

export function rankingSummary(rows: Pick<Ranking, 'row' | 'position'>[], historical = false) {
  let found = 0,
    sum = 0,
    measured = 0,
    eligible = 0,
    weight = 0,
    clicks = 0,
    volumes = 0,
    rankedVolumes = 0,
    demand = 0
  const counts = { top3: 0, top10: 0, top20: 0, further: 0, outside: 0, missing: 0 }
  for (const { position, row } of rows) {
    if (!position) {
      counts.missing++
      continue
    }
    measured++
    const rank = position.organic
    if (rank == null) {
      counts.outside++
      if (position.depth < 10) continue
    } else {
      found++
      sum += rank
      counts[rank <= 3 ? 'top3' : rank <= 10 ? 'top10' : rank <= 20 ? 'top20' : 'further']++
    }
    eligible++
    const rate = rank === null ? 0 : (clickRates[rank - 1] ?? 0)
    weight += rate
    const volume = historical
      ? row.rankVolumes?.find((metric) => metric.observedAt <= position.observedAt)?.volume
      : row.metrics?.value.volume
    if (volume != null) {
      clicks += (volume * rate) / 100
      volumes++
      if (rank != null) {
        demand += volume
        rankedVolumes++
      }
    }
  }
  return {
    measured,
    found,
    eligible,
    volumes,
    rankedVolumes,
    demand: rankedVolumes ? demand : null,
    counts,
    visibility: eligible ? Math.min(100, (100 * weight) / (eligible * clickRates[0])) : null,
    average: found ? sum / found : null,
    clicks: volumes ? Math.round(clicks) : null,
  }
}

export function nextStep({ row, position, previous, lost, switched, delta, otherDepth }: Ranking) {
  if (lost) return 'rnLost'
  if (switched) return 'rnSwitch'
  if (!position && otherDepth) return 'rnOtherDepth'
  if (position == null) return row.position || row.rankDepths?.length ? 'rnStale' : 'rnFirst'
  if (position.organic == null) return position.depth < 10 ? 'rnShallow' : 'rnOutside'
  if (typeof delta === 'number' && delta < 0) return 'rnDrop'
  if (position.organic > 10 && position.organic <= 20) return 'rnReach'
  if (!previous) return 'rnRepeat'
  return null
}

export function landingPages(rows: Ranking[], by: 'url' | 'topic' | 'directory' = 'url') {
  const pages = new Map<string | null, Ranking[]>()
  for (const reading of rows) {
    let group = reading.row.topic
    if (by !== 'topic') {
      const url = reading.position?.url
      if (!url || reading.position?.organic == null) continue
      group = url
      if (by === 'directory') {
        const { origin, pathname } = new URL(url)
        const boundary = pathname.indexOf('/', 1)
        group = origin + (boundary < 0 ? '/' : pathname.slice(0, boundary + 1))
      }
    }
    const entries = pages.get(group) ?? []
    entries.push(reading)
    pages.set(group, entries)
  }
  return [...pages]
    .map(([group, keywords]) => ({
      group,
      keywords,
      ...rankingSummary(keywords),
    }))
    .sort((a, b) => b.keywords.length - a.keywords.length)
}

export function pageSwitches(rows: Ranking[], depth?: number) {
  return rows
    .flatMap((entry) =>
      entry.history.flatMap((after, i, history) => {
        if (depth && after.depth !== depth) return []
        const before = comparable(history[i + 1], after)
        return before && urlChanged(before, after) ? [{ entry, before, after }] : []
      }),
    )
    .sort((a, b) => b.after.observedAt - a.after.observedAt)
}

export function samePosition(a: Position | null, b: Position | null) {
  return !!(
    a &&
    b &&
    a.observedAt === b.observedAt &&
    a.source === b.source &&
    a.depth === b.depth &&
    sameFeatures(a.features, b.features) &&
    a.absolute === b.absolute &&
    a.organic === b.organic &&
    a.url === b.url
  )
}

export function matchesResults({ row, position }: Ranking, detail: Detail) {
  const { entry, results } = detail
  if (
    !position ||
    !results ||
    !samePosition(position, row.position) ||
    row.id !== entry.id ||
    row.version !== entry.version ||
    row.phrase !== entry.phrase ||
    row.market !== entry.market ||
    row.language !== entry.language ||
    row.location !== entry.location ||
    row.device !== entry.device ||
    row.engine !== entry.engine ||
    !samePosition(position, entry.position) ||
    position.observedAt !== results.observedAt ||
    position.source !== results.source ||
    !sameFeatures(position.features, results.value.features) ||
    position.depth !== results.value.depth
  )
    return false
  const hits = results.value.results.filter((hit) => hit.organic !== null)
  return (
    !row.organicResults ||
    (hits.length === row.organicResults.length &&
      row.organicResults.every(
        ({ url, organic }, i) => hits[i]?.url === url && hits[i]?.organic === organic,
      ))
  )
}

// The library projects only the latest SERP. Never attach it to an older point.
export function organicSample(rows: Ranking[], domain: string) {
  return rows.flatMap((entry) => {
    const { position, row } = entry
    const hits = row.organicResults
    if (
      !position ||
      !samePosition(row.position, position) ||
      !hits ||
      hits.length !== position.depth ||
      hits.some(({ organic }, i) => organic !== i + 1)
    )
      return []
    const own = hits.find(({ url }) => belongsTo(url, domain))
    if ((own?.organic ?? null) !== position.organic || (own?.url ?? null) !== position.url) return []
    return [{ entry, hits }]
  })
}

function belongsTo(url: string, domain: string) {
  const host = new URL(url).hostname
  return host === domain || host.endsWith('.' + domain)
}

// Only simultaneous organic hits can support a multiple-URL warning.
export function multiplePages(results: Pick<Result, 'url' | 'organic'>[], domain: string) {
  const pages = new Map<string, number>()
  for (const { url, organic } of results) {
    if (organic == null || pages.has(url)) continue
    if (belongsTo(url, domain)) pages.set(url, organic)
  }
  return pages.size > 1 ? [...pages] : []
}

export function rankingRivals(sample: ReturnType<typeof organicSample>, domain: string) {
  const scopes = Map.groupBy(sample, ({ entry: { row } }) =>
    JSON.stringify([row.market, row.language, row.device, row.location]),
  )
  return [...scopes]
    .flatMap(([scope, readings]) => {
      const candidates = new Map<string, { entry: Ranking; url: string; organic: number }[]>()
      for (const { hits } of readings)
        for (const { url } of hits) {
          const host = new URL(url).hostname
          if (!overlaps(host, [domain])) candidates.set(host, [])
        }
      // Match the comparison view's subdomain rule, counting the best hit only once per term.
      for (const { entry, hits } of readings) {
        for (const hit of hits) {
          let host = new URL(hit.url).hostname
          while (host.includes('.')) {
            const matches = candidates.get(host)
            if (matches && matches.at(-1)?.entry !== entry) matches.push({ entry, ...hit })
            host = host.slice(host.indexOf('.') + 1)
          }
        }
      }
      return [...candidates].flatMap(([host, matches]) => {
        const first = matches[0]
        if (!first || matches.length < 2) return []
        const shared = matches.filter(({ entry }) => entry.position?.organic != null).length
        return [
          { id: scope + host, host, row: first.entry.row, matches, shared, total: readings.length },
        ]
      })
    })
    .sort(
      (a, b) =>
        b.shared - a.shared || b.matches.length - a.matches.length || a.host.localeCompare(b.host),
    )
}
