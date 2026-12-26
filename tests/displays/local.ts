import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const measuredAt = '2026-12-21T04:20:00.000Z'
const answered = (data: object, more?: object) => ({
  ...frame,
  data,
  asOf: measuredAt,
  source: 'mixed',
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/local',
  ...more,
})
const business = { id: id(1), name: 'Laufschuhe Profi Altona' }
const head = { surface: 'maps', location: 'Hamburg-Altona', business }
const measured = { ...head, phrase: 'laufschuhe kaufen', device: 'mobile', measuredAt }
const figures = {
  ...{ planned: 49, measured: 48, found: 41, notFound: 7, averagePosition: 7.4 },
  top3: { hits: 15, eligible: 48 },
  top10: { hits: 31, eligible: 48 },
}
const own = { key: 'own', name: business.name, own: true }

// Seven rows of seven points. The shop is in the middle and is found well to the west of it.
const side = 7
const centre = { lat: 53.5503, lon: 9.9354 }
const directionOf = (x: number, y: number) =>
  x || y
    ? (['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'] as const)[
        (Math.round((Math.atan2(y, x) / Math.PI) * 4) + 8) % 8
      ]
    : 'centre'
const cells = Array.from({ length: side * side }, (_, index) => {
  const x = (index % side) - 3
  const y = 3 - Math.floor(index / side)
  const far = Math.hypot(x, y)
  const rank = Math.round(1 + far * far * 0.9 + Math.max(0, x) * 2.4 + ((index * 7) % 3))
  const position = index === 6 ? null : rank > 20 ? '>20' : rank
  return {
    point: index + 1,
    direction: directionOf(x, y),
    metres: Math.round(far * 1180),
    lat: centre.lat + y * 0.0106,
    lon: centre.lon + x * 0.01786,
    position,
  }
})
const points = cells.map((cell, index) => ({
  ...cell,
  url: null,
  results:
    index === 0
      ? [
          ['Sportwelt Eimsbüttel', 4.6, 812],
          ['Lauf & Berg Ausrüstung für Wandern und Trailrunning', 4.8, 1290],
          ['Schuhhaus am Markt', null, null],
        ].map(([name, rating, reviews], n) => ({ position: n + 1, name, url: null, rating, reviews }))
      : [],
}))
const changed = cells
  .map(({ point, direction, metres, position }, index) => {
    const cell = { point, direction, metres, position }
    const step = [3, 0, -2, 1, 0, 0, -5][index % 7] ?? 0
    if (typeof position !== 'number')
      return { ...cell, previousPosition: '>20', change: null, status: position ? 'outside' : 'gap' }
    const previousPosition = Math.max(1, position + step)
    const change = previousPosition - position
    return {
      ...cell,
      previousPosition,
      change,
      status: change > 0 ? 'improved' : change < 0 ? 'declined' : 'same',
    }
  })
  .sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0))
const pair = (current: number, previous: number) => ({ eligible: 48, current, previous })
const total = { page: { next: null, total: 49 } }
const tool = 'local_get'
const measurementId = id(10)
export const gridId = id(60)
const grid = {
  ...{ id: gridId, version: 3, ...head, radiusM: 5000 },
  ...{ state: 'complete', reason: null, cadence: 'monthly', nextRunAt: null },
  ...{ grid: '7x7', keywords: 2, devices: ['mobile'], checks: 98 },
}

export const cases: Record<string, Sample> = {
  karte: {
    tool,
    input: { view: 'points', measurementId },
    answered: answered({ subject: own, items: points }, total),
  },
  teil: {
    tool,
    input: { view: 'points', measurementId, subject: 'sportwelt' },
    answered: answered(
      {
        subject: { key: 'sportwelt', name: 'Sportwelt Eimsbüttel', own: false },
        items: points.slice(0, 25),
      },
      { page: { next: 'cursor-2-abcdef', total: 49 } },
    ),
  },
  messung: {
    tool,
    input: { view: 'measurement', measurementId },
    answered: answered({
      verdict: 'Found at 41 of 48 points.',
      id: measurementId,
      ...measured,
      ...{
        market: 'DE',
        language: 'de',
        center: centre,
        radiusM: 5000,
        depth: 20,
        subject: own,
        figures,
      },
      directions: [
        ['centre', 1],
        ['N', 6.2],
        ['NE', 14.1],
        ['E', 12.3],
        ['SE', null],
        ['S', 8.8],
        ['SW', 4.5],
        ['W', 2.9],
        ['NW', 5.7],
      ].map(([direction, averagePosition]) => ({
        ...{ direction, averagePosition, measured: 6, found: averagePosition ? 5 : 0 },
      })),
    }),
  },
  orte: {
    tool,
    input: { view: 'summary', period: '3m' },
    answered: answered({
      items: [
        {
          ...head,
          ...{ keywords: 4, devices: 1, radiusM: 5000, measuredAt, figures },
          change: { found: pair(41, 38), top3: pair(15, 11), top10: pair(31, 33) },
        },
        {
          ...{ surface: 'organic', location: 'Hamburg', business: null },
          ...{ keywords: 1, devices: 2, radiusM: null, measuredAt, change: null },
          figures: { ...figures, averagePosition: null, top3: { hits: 0, eligible: 0 } },
        },
      ],
    }),
  },
  messungen: {
    tool,
    input: { view: 'measurements' },
    answered: answered(
      {
        items: ['laufschuhe kaufen', 'laufanalyse in der nähe mit termin am selben tag'].map(
          (phrase, n) => ({
            ...{ ...measured, id: id(10 + n), phrase, figures },
          }),
        ),
      },
      { page: { next: null, total: 2 } },
    ),
  },
  andere: {
    tool,
    input: { view: 'competitors', measurementId },
    answered: answered(
      {
        items: [
          ['sportwelt', 'Sportwelt Eimsbüttel', 47, 33, 3.1],
          ['own', business.name, 41, 15, 7.4],
          ['markt', 'Schuhhaus am Markt', 12, 0, null],
        ].map(([key, name, found, hits, averagePosition]) => ({
          ...{ key, name, own: key === 'own', declared: false },
          ...{ measured: 48, found, notFound: 48 - Number(found), averagePosition },
          ...{ top3: { hits, eligible: 48 }, top10: { hits, eligible: 48 } },
        })),
      },
      { page: { next: null, total: 3 } },
    ),
  },
  aenderung: {
    tool,
    input: { view: 'compare', measurementId },
    answered: answered(
      {
        ...{ verdict: 'Improved.', measuredAt, subject: own },
        base: { id: id(9), measuredAt: '2026-11-21T04:20:00.000Z' },
        ...{ top3: pair(15, 11), top10: pair(31, 33) },
        averagePosition: { matched: 41, current: 7.4, previous: 8.9 },
        items: changed,
      },
      total,
    ),
  },
  verlauf: {
    tool,
    input: { view: 'timeline', period: '12m' },
    answered: answered({
      interval: 'month',
      items: ['laufschuhe kaufen', 'laufanalyse'].map((phrase, n) => ({
        ...{ ...head, phrase, device: 'mobile' },
        points: [4, 6, 5, 9, 11, 15].map((top3, month) => ({
          from: `2026-${String(7 + month).padStart(2, '0')}-01`,
          measurementId: id(20 + n * 10 + month),
          ...{ measured: 48, found: 41, notFound: 7, top3, top10: top3 + 14 + n },
          averagePosition: 7.4,
        })),
      })),
    }),
  },
  raster: {
    tool,
    input: { view: 'grids', surface: 'maps' },
    answered: answered({ items: [grid] }, { page: { next: null, total: 1 } }),
  },
  einRaster: {
    tool,
    input: { view: 'grid', gridId },
    answered: answered({
      ...grid,
      ...{ market: 'DE', language: 'de', center: centre, depth: 20, maximumRuns: 1, runs: 1 },
      phrases: ['laufschuhe kaufen', 'laufanalyse in der nähe mit termin am selben tag'],
      ...{ approvedPerRunCents: null, approvedTotalCents: null },
      lastRun: { state: 'ready', reason: null, at: measuredAt, chargedCents: 22 },
    }),
  },
  leer: { tool, input: { view: 'summary' }, answered: answered({ items: [] }, { asOf: null }) },
}
export const answers = ({ view }: Record<string, unknown>) =>
  Object.values(cases).find(({ input }) => input?.view === view)?.answered ?? {}
