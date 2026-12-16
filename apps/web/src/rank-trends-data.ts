import { rankGroups } from './domain-overview-data.ts'
import { rankingDays, rankingSummary, type Ranking } from './ranking-data.ts'

// Keep the same dates as the matrix. Never carry a position or a later volume across a gap.
export function dailyRankings(rows: Ranking[]) {
  return rankingDays(rows).map((date) => {
    const observations = rows.flatMap(({ row, daily }) => {
      const position = daily.get(date)
      return position ? [{ row, position }] : []
    })
    const result = rankingSummary(observations, true)
    const { eligible, counts, found, volumes, rankedVolumes, measured } = result
    return {
      date,
      measured,
      rnVisibility: { value: result.visibility, count: eligible },
      rnClicks: { value: result.clicks, count: volumes },
      rnMean: { value: result.average, count: found },
      rnTop: { value: eligible ? counts.top3 + counts.top10 : null, count: eligible },
      rnDemand: { value: result.demand, count: rankedVolumes },
    }
  })
}

export type RankMetric = Exclude<keyof ReturnType<typeof dailyRankings>[number], 'date' | 'measured'>

// The shared reporting period is at most sixteen months. TimeChart uses equally spaced days.
export function rankSeries(days: ReturnType<typeof dailyRankings>, metric: RankMetric) {
  const first = days[0]
  const last = days.at(-1)
  if (!first || !last) return []
  const start = Date.parse(first.date)
  const values = new Map(days.map((day) => [day.date, day[metric].value]))
  const length = (Date.parse(last.date) - start) / 86400000 + 1
  return Array.from({ length }, (_, i) => {
    const date = new Date(start + i * 86400000).toISOString().slice(0, 10)
    return { date, value: values.get(date) ?? null }
  })
}

export function rankDemand(rows: Ranking[]) {
  const ranked = rows.flatMap((entry) => {
    const rank = entry.position?.organic
    return rank == null ? [] : [{ entry, rank, volume: entry.row.metrics?.value.volume ?? null }]
  })
  return rankGroups.map(({ id, label, from, to }) => {
    const entries = ranked.filter(({ rank }) => rank >= from && rank <= to)
    const points = entries.flatMap(({ entry, rank, volume }) =>
      volume == null ? [] : [{ entry, rank, volume }],
    )
    const volume = points.length ? points.reduce((total, point) => total + point.volume, 0) : null
    return { id, label, entries, points, volume }
  })
}
