import type { z } from 'zod'
import { SerpType } from '@crawlfoundry/contracts/keywords'
import { AheadMeasure, type PagesAhead, type RankingCourse } from '@crawlfoundry/contracts/rankings'
import { rankingDiagnosis, rankings, serpBenchmarks, type Scope, type Tx } from '@crawlfoundry/database'
import { compareResults } from './serp-benchmarks.ts'

// What was seen around a loss, day by day, for one keyword. Everything comes from stored
// measurements, website checks and Search Console, nothing is filled in between two of them.

type Point = rankingDiagnosis.Point
type Course = z.input<typeof RankingCourse>
const dayMs = 86400000
const { isoDay } = rankings
const place = ({ pos, depth }: Point) => pos ?? depth + 1

// Equal values in a row become one entry with its first and its last day.
function runs<T>(seen: readonly { day: number; value: T }[]) {
  const found: { value: T; from: number; to: number }[] = []
  for (const { day, value } of seen) {
    const last = found.at(-1)
    if (last && last.value === value) last.to = day
    else found.push({ value, from: day, to: day })
  }
  return found.slice(-60).map(({ value, from, to }) => ({ value, from: isoDay(from), to: isoDay(to) }))
}

function elementsOf(points: readonly Point[]): Course['elements'] {
  const stored = points.flatMap(({ day, serp }) => (serp === null ? [] : [{ day, serp }]))
  const [first, last] = [stored[0], stored.at(-1)]
  if (!first || !last) return null
  const has = (serp: bigint, i: number) => ((serp >> BigInt(i)) & 1n) === 1n
  const changes = SerpType.options.flatMap((type, i) => {
    const step = stored.findLastIndex(
      ({ serp }, k) => k > 0 && has(serp, i) !== has(stored[k - 1]!.serp, i),
    )
    if (step < 1) return []
    const [before, since] = [stored[step - 1]!, stored[step]!]
    return [
      {
        type,
        shown: has(since.serp, i),
        after: isoDay(before.day),
        since: isoDay(since.day),
        at: since.day,
      },
    ]
  })
  return {
    ...{ from: isoDay(first.day), to: isoDay(last.day) },
    always: SerpType.options.filter((_, i) => stored.every(({ serp }) => has(serp, i))),
    changes: changes
      .sort((a, b) => b.at - a.at)
      .map(({ type, shown, after, since }) => ({ type, shown, after, since })),
  }
}

type Asked = {
  id: string
  day: number | undefined
  url: string | undefined
  from: number
  to: number
  rivals: Readonly<Awaited<ReturnType<typeof rankingDiagnosis.passed>>>
  search: rankingDiagnosis.Search | null
}
export async function rankingCourse(tx: Tx, s: Scope, asked: Asked): Promise<Course | null> {
  const { id, day, url, search } = asked
  // The measurement before a loss can lie before the time that was asked for.
  const all = await rankingDiagnosis.points(tx, s, id, asked.from - 90, asked.to)
  const before = day === undefined ? undefined : all.findLast((point) => point.day < day)
  const after = day === undefined ? undefined : all.find((point) => point.day >= day)
  const fell = before && after && before.pos !== null && place(after) > before.pos
  const from = Math.min(asked.from, fell ? before.day - 1 : asked.from)
  const points = all.filter((point) => point.day >= from)
  const last = points.findLast(({ results }) => results > 0)
  // Fixed competitors first, then the websites that came up furthest.
  const outside = (before?.depth ?? 100) + 1
  const gain = (rival: Asked['rivals'][number]) => (rival.before ?? outside) - rival.after
  const passed = [...asked.rivals].sort(
    (a, b) => Number(b.fixed) - Number(a.fixed) || gain(b) - gain(a) || a.after - b.after,
  )
  const chosen = passed.slice(0, 3).map(({ host, fixed }) => ({ host, fixed, passed: true }))
  if (last && chosen.length < 3)
    for (const { host, fixed } of await rankingDiagnosis.leaders(tx, s, id, last, 6))
      if (chosen.length < 3 && !chosen.some((rival) => rival.host === host))
        chosen.push({ host, fixed, passed: false })
  const lists = points.filter(({ results }) => results > 0)
  const places = await rankingDiagnosis.places(
    tx,
    s,
    id,
    lists,
    chosen.map(({ host }) => host),
  )
  const start = fell ? before : lists[0]
  const { pages } = await rankingDiagnosis.checks(tx, s, url ? [{ url, from, to: asked.to }] : [], 500)
  // The last check before the time tells what the page looked like when it began.
  const { before: earlier = null, since = [] } = pages[0] ?? {}
  const checks = earlier ? [earlier, ...since] : since
  const readable = checks
    .filter(({ status }) => status === 200)
    .map((check) => ({ ...check, day: Math.floor(check.checked_at / dayMs) }))
  return {
    keywordId: id,
    ...{ from: isoDay(from), to: isoDay(asked.to) },
    fall: fell
      ? {
          ...{ from: isoDay(before.day), to: isoDay(after.day) },
          ...{ before: before.pos!, after: after.pos, depth: after.depth },
        }
      : null,
    points: points.map(({ day, pos, depth }) => ({ day: isoDay(day), position: pos, depth })),
    rivals: chosen.map((rival) => {
      const at = new Map(places.filter(({ host }) => host === rival.host).map((p) => [p.day, p.pos]))
      return {
        ...rival,
        before: (start && at.get(start.day)) ?? null,
        after: (last && at.get(last.day)) ?? null,
        points: lists.map(({ day }) => ({ day: isoDay(day), position: at.get(day) ?? null })),
      }
    }),
    url: url ?? null,
    titles: runs(readable.map(({ day, title }) => ({ day, value: title }))),
    words: runs(readable.flatMap(({ day, words }) => (words === null ? [] : [{ day, value: words }]))),
    elements: elementsOf(points),
    search: search
      ? [
          {
            ...{ from: search.previousFrom, to: search.previousTo },
            ...{ clicks: search.clicks.before, impressions: search.impressions.before },
          },
          {
            ...{ from: search.from, to: search.to },
            ...{ clicks: search.clicks.after, impressions: search.impressions.after },
          },
        ]
      : [],
  }
}

// The newest free comparison with the result page (serp-benchmarks.ts), only with the pages that
// rank ahead. Null while nobody asked for one.
export async function pagesAhead(
  tx: Tx,
  s: Scope,
  keyword: string,
): Promise<z.input<typeof PagesAhead> | null> {
  const { rows } = await serpBenchmarks.list(tx, s, { keyword, own: true }, { limit: 1, offset: 0 })
  const found = rows[0] && (await serpBenchmarks.get(tx, s, rows[0].id))
  if (!found) return null
  const own = found.pages.find(({ place }) => place === 0)
  const others = found.pages.filter(
    ({ place, position }) =>
      place > 0 && (found.position === null || (position ?? 101) < found.position),
  )
  if (!own) return null
  const { compared, measures, topics } = compareResults([own, ...others], new Map())
  return {
    ...{ state: found.state, startedAt: found.startedAt, pages: compared },
    measures: AheadMeasure.options.map((measure) => {
      const { own, median } = measures.find((entry) => entry.measure === measure)!
      return { measure, own, ahead: median }
    }),
    topics: topics.slice(0, 8).map(({ word }) => word),
  }
}
