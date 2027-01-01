import type { StudyPage, Topic } from '@crawlfoundry/contracts/competitor-study'

// Where the map of articles draws what: one row for each topic, further right means more
// estimated visits, a larger mark means more keywords.
export const foot = 26
const height = 512
const most = 13
const steps = [0, 5, -5, 9, -9, 13, -13, 18, -18, 23, -23, 29, -29, 36, -36, 44, -44]

export type MapRow = {
  id: string
  // Undefined: the row that collects what has no row of its own.
  topic: Topic | undefined
  pages: number
  listed: number
  visits: number | null
  top: number
  height: number
}
export type MapDot = { page: StudyPage; x: number; y: number; r: number }
export type Drawn = StudyPage & { visits: number }

export const drawable = (pages: readonly StudyPage[]) =>
  pages.filter((page): page is Drawn => page.article && page.visits !== null)

// Few topics fill the map with higher rows, many move together.
export function mapRows(topics: readonly Topic[]): MapRow[] {
  const own = topics.filter(({ id }) => id !== 'other').slice(0, most)
  const rest = topics.filter((topic) => !own.includes(topic))
  const collect = rest.length > 0
  const each = Math.max(34, Math.floor((height - foot - (collect ? 62 : 0)) / Math.max(1, own.length)))
  const rows = own.map((topic, i) => ({
    ...{ id: topic.id, topic, pages: topic.pages, listed: topic.listed, visits: topic.visits },
    ...{ top: i * each, height: own.length ? each : 0 },
  }))
  if (!collect) return rows
  const sum = (key: 'pages' | 'listed') => rest.reduce((all, topic) => all + topic[key], 0)
  // The last row holds many small topics and needs more room.
  return [
    ...rows,
    {
      ...{ id: '', topic: undefined, pages: sum('pages'), listed: sum('listed') },
      visits: rest.some(({ visits }) => visits !== null)
        ? rest.reduce((all, { visits }) => all + (visits ?? 0), 0)
        : null,
      ...{ top: own.length * each, height: own.length ? Math.max(62, each) : height - foot },
    },
  ]
}

const place = (visits: number) => Math.log10(Math.max(1, visits + 1))

export function layMap(rows: MapRow[], pages: Drawn[], width: number) {
  const narrow = width < 480
  const right = narrow ? 46 : 86
  const left = narrow ? 112 : width < 560 ? 118 : 168
  const end = width - right - 16
  const largest = Math.max(10, ...pages.map(({ visits }) => visits)) * 1.15
  const x = (visits: number) => left + 14 + (place(visits) / place(largest)) * (end - left - 14)
  const strong = pages.filter(({ standing }) => standing === 'strong').map(({ visits }) => visits)
  const last = rows.at(-1)
  const taken = new Map(rows.map(({ id }) => [id, [] as { x: number; shift: number; r: number }[]]))
  const words = Math.max(1, ...pages.map(({ keywords }) => keywords ?? 0))
  // Marks of one row make room for each other, the largest stays in the middle.
  const dots = [...pages]
    .sort((a, b) => (b.keywords ?? 0) - (a.keywords ?? 0))
    .flatMap((page): MapDot[] => {
      const row = rows.find(({ id }) => id === page.topic) ?? last
      const near = row && taken.get(row.id)
      if (!near) return []
      const r = 4 + 6.5 * Math.sqrt((page.keywords ?? 0) / words)
      const at = x(page.visits)
      let best = { shift: 0, hits: Infinity }
      for (const shift of steps) {
        if (Math.abs(shift) + r > row.height / 2 + 1) continue
        const hits = near.reduce(
          (all, other) =>
            all + Math.max(0, r + other.r + 1 - Math.hypot(at - other.x, shift - other.shift)),
          0,
        )
        if (hits < best.hits - 0.01) best = { shift, hits }
      }
      near.push({ x: at, shift: best.shift, r })
      return [{ page, x: at, y: row.top + row.height / 2 + best.shift, r }]
    })
  return {
    ...{ narrow, right, left, end, dots },
    height: (last ? last.top + last.height : 0) + foot,
    // The strongest third begins here.
    band: strong.length ? x(Math.min(...strong)) - 9 : undefined,
    ticks: (narrow ? [0, 30, 1000] : [0, 10, 100, 1000, 10000, 100000])
      .filter((value) => value <= largest)
      .map((value) => ({ value, x: x(value) })),
  }
}
