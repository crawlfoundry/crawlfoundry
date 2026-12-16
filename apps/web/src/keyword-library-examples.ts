import type { Filter, Statistics } from '@crawlfoundry/contracts/keywords'
import { sampleRows, sample } from './keyword-research-examples.ts'
import type { Translate } from './messages.ts'
import type { Entry, Summary } from './keyword-library-data.ts'

// Fixed, isolated Alpenrad example records from the interface reference.
const additional = [
  ['fahrradladen bad tölz', 880, 18, 80, 'navigational', 1, 'klLocal'],
  ['e-bike akku reparatur', 4400, 29, 160, 'commercial', 3, 'klService'],
  ['e-bike kaufen', 74000, 71, 190, 'transactional', 4, 'klGap'],
  ['gravelbike test', 12100, 44, 70, 'commercial', 4, 'klMagazine'],
  ['fahrrad inspektion kosten', 5400, 26, 120, 'informational', 11, 'klService'],
  ['kinderfahrrad 20 zoll', 18100, 48, 90, 'transactional', 13, 'klGap'],
  ['rennrad einsteiger', 3600, 35, 60, 'informational', 16, 'klMagazine'],
  ['trekkingrad damen', 9900, 52, 110, 'transactional', 8, 'klGap'],
  ['fahrradträger anhängerkupplung test', 14800, 57, 140, 'commercial', 22, 'klMagazine'],
  ['e-bike probefahrt tölzer land', 210, 12, 50, 'navigational', null, 'klLocal'],
] as const
export const exampleLists = [...new Set(['klLeasing' as const, ...additional.map((row) => row[6])])]
const demand = [
  [45, 42, 39, 41, 42, 42, 39, 33, 37, 37, 34, 35],
  [58, 55, 57, 60, 64, 60, 57, 64, 70, 66, 65, 61],
  [56, 64, 69, 72, 76, 79, 74, 79, 84, 88, 87, 92],
  [52, 55, 61, 61, 64, 58, 64, 63, 66, 63, 60, 57],
  [51, 54, 51, 52, 58, 62, 67, 66, 71, 78, 77, 84],
  [49, 48, 49, 49, 56, 53, 57, 53, 57, 58, 58, 59],
  [45, 39, 41, 38, 44, 47, 46, 51, 54, 47, 45, 38],
  [58, 66, 72, 71, 66, 64, 64, 68, 72, 76, 76, 79],
  [56, 61, 56, 54, 50, 55, 53, 55, 59, 56, 56, 54],
  [52, 52, 48, 43, 38, 35, 28, 25, 27, 31, 29, 32],
  [53, 58, 63, 60, 65, 64, 64, 63, 55, 61, 65, 71],
  [52, 56, 51, 48, 56, 64, 63, 60, 68, 69, 75, 77],
  [48, 48, 44, 40, 33, 33, 29, 22, 28, 22, 27, 21],
  [47, 46, 47, 42, 38, 32, 28, 34, 41, 45, 51, 55],
  [44, 38, 40, 34, 29, 29, 36, 37, 43, 39, 44, 41],
  [57, 63, 70, 65, 62, 57, 63, 63, 70, 76, 83, 88],
  [53, 55, 50, 56, 53, 54, 57, 53, 58, 56, 62, 60],
  [52, 53, 52, 59, 58, 54, 56, 51, 57, 65, 72, 80],
  [49, 45, 46, 50, 49, 51, 50, 54, 59, 60, 66, 66],
  [48, 43, 48, 53, 54, 51, 49, 52, 58, 54, 62, 58],
] as const
const movement = [0, 22, -8, 0, 50, 23, 0, -12, 49, 0]
const ranking = [
  ['d0', '/', 0, [32, 31, 31, 32, 34, 32, 32, 30, 30, 29, 29, 27]],
  ['d1', '/werkstatt/akku/', 1, [30, 27, 28, 27, 28, 28, 27, 29, 27, 28, 28, 27]],
  ['d2', '/e-bikes/', 2, [28, 28, 24, 23, 23, 20, 17, 17, 14, 12, 11, 8]],
  ['d3', '/magazin/gravelbike-test-2026/', 1, [28, 28, 26, 25, 22, 22, 20, 19, 18, 19, 19, 19]],
  ['k6', '/leasing/rechner/', 3, [26, 23, 20, 17, 12, 8, 4, 4, 4, 4, 4, 4]],
  ['r5', '/gebraucht/mountainbike/', 0, [28, 26, 28, 27, 25, 26, 28, 27, 26, 24, 25, 27]],
  ['d7', '/fahrraeder/trekking/damen/', -2, [34, 33, 37, 38, 38, 39, 42, 46, 47, 50, 53, 55]],
  ['r7', '/leasing/lastenrad/', 1, [30, 31, 28, 26, 24, 25, 24, 25, 23, 21, 22, 19]],
  ['d4', '/werkstatt/inspektion/', -4, [34, 38, 41, 43, 46, 49, 52, 56, 59, 64, 69, 74]],
  ['d5', '/fahrraeder/kinder/20-zoll/', 5, [25, 20, 16, 10, 5, 4, 4, 4, 4, 4, 4, 4]],
  ['d6', '/magazin/rennrad-einsteiger/', -3, [31, 33, 37, 37, 40, 42, 43, 45, 46, 47, 51, 55]],
  ['d8', '/zubehoer/fahrradtraeger/', 'new', [28, 25, 23, 20, 21, 23, 21, 23, 22, 23, 24, 23]],
] as const
function sampleMonths(index: number, volume: number): Statistics['trend'] {
  const values = demand[index]
  if (!values) return []
  const mean = values.reduce<number>((s, n) => s + n, 0) / values.length
  return values.map((value, i) => ({
    month: new Date(Date.UTC(2025, 11 + i)).toISOString().slice(0, 10),
    volume: Math.round(((value / mean) * volume) / 10) * 10,
  }))
}
export function exampleEntries(t: Translate, tracking = false) {
  const first = sampleRows(sample, false, t)
    .toSorted((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .slice(0, 10)
    .map((row) => ({ ...row, list: t('klLeasing') }))
  const extra = additional.map(([phrase, volume, difficulty, minor, intent, position, label], i) => ({
    id: 'd' + i,
    phrase,
    volume,
    difficulty,
    cpc: { minor, currency: 'EUR' as const },
    intent,
    position,
    list: t(label),
  }))
  const entries = [...first, ...extra].map((r, i): Entry => ({
    id: 'example-' + r.id,
    phrase: r.phrase,
    lists: [r.list],
    position: r.position ?? null,
    url: null,
    delta: null,
    ranks: [],
    change: movement[i % 10] ?? null,
    status: r.id === 'k2' ? 'work' : r.position != null ? 'live' : r.id === 'k1' ? 'plan' : 'open',
    metrics: {
      volume: r.volume ?? null,
      difficulty: r.difficulty ?? null,
      intent: r.intent ?? null,
      cpc: r.cpc ?? null,
      competition: null,
      trend: r.volume == null ? [] : sampleMonths(i, r.volume),
    },
  }))
  const tracked = ranking.map(([id, url, delta, history]): Entry => {
    const row = entries.find((entry) => entry.id === 'example-' + id)
    const outside = id === 'r5'
    return {
      ...(row ?? {
        id: 'example-' + id,
        phrase: outside ? 'mountainbike fully gebraucht' : 'lastenrad leasing',
        lists: [],
        change: null,
        metrics: {
          volume: outside ? 3200 : 2900,
          difficulty: null,
          intent: null,
          cpc: null,
          competition: null,
          trend: [],
        },
      }),
      position: row?.position ?? (outside ? 7 : 9),
      url,
      ranks: [...history],
      delta,
    }
  })
  return tracking ? tracked : entries.map((row) => tracked.find((entry) => entry.id === row.id) ?? row)
}
export function exampleSummary(rows: Entry[]): Summary {
  const difficulty = rows.flatMap((r) => (r.metrics?.difficulty == null ? [] : [r.metrics.difficulty]))
  const volumes = rows.flatMap((r) => (r.metrics?.volume == null ? [] : [r.metrics.volume]))
  return {
    total: rows.length,
    lists: [...new Set(rows.flatMap((r) => r.lists))],
    withSerp: rows.length,
    topTen: rows.filter((r) => r.position !== null && r.position <= 10).length,
    summary: {
      volume: volumes.length ? volumes.reduce((a, b) => a + b, 0) : null,
      volumeCount: volumes.length,
      difficulty: difficulty.length
        ? Math.round(difficulty.reduce((a, b) => a + b, 0) / difficulty.length)
        : null,
      difficultyCount: difficulty.length,
      topThree: rows.filter((r) => r.position !== null && r.position <= 3).length,
      up: rows.filter((r) => typeof r.delta === 'number' && r.delta > 0).length,
      down: rows.filter((r) => typeof r.delta === 'number' && r.delta < 0).length,
      new: rows.filter((r) => r.delta === 'new').length,
    },
  }
}
export type ExampleState = 'live' | 'open' | 'plan'
export function filterExamples(rows: Entry[], q: Filter, status?: ExampleState) {
  function eligible(r: Entry) {
    if (q.list && !r.lists.includes(q.list)) return false
    if (status && status !== r.status && !(status === 'plan' && r.status === 'work')) return false
    if (
      q.text &&
      !(r.phrase + ' ' + (q.tracked ? (r.url ?? '') : ''))
        .toLowerCase()
        .includes(q.text.trim().toLowerCase())
    )
      return false
    if (!q.focus) return true
    switch (q.focus) {
      case 'easy':
        return r.metrics?.difficulty != null && r.metrics.difficulty <= 40
      case 'top3':
        return r.position !== null && r.position <= 3
      case 'top10':
        return r.position !== null && r.position <= 10
      case 'up':
        return typeof r.delta === 'number' && r.delta > 0
      case 'down':
        return typeof r.delta === 'number' && r.delta < 0
      case 'new':
        return r.delta === 'new'
      case 'tracked':
        return r.url !== null
      case 'untracked':
        return r.url === null
      case 'missing':
        return r.metrics?.volume == null
    }
  }
  function value(r: Entry) {
    return q.order === 'phrase'
      ? r.phrase
      : q.order === 'position'
        ? r.position
        : q.order === 'difficulty'
          ? r.metrics?.difficulty
          : r.metrics?.volume
  }
  return rows.filter(eligible).sort((a, b) => {
    const x = value(a),
      y = value(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (q.desc ? -1 : 1) * (x > y ? 1 : x < y ? -1 : 0)
  })
}
