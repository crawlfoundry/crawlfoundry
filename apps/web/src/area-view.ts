import {
  areaInfo,
  areaStats,
  coordinateKey,
  listingKey,
  localHoldDays,
  mapsInfo,
  mapsStats,
  projectPoint,
  type AreaGridSize,
  type AreaInfo,
  type AreaMeasurement,
  type AreaRunNow,
  type AreaSchedule,
  type Coordinate,
  type LocalClicks,
  type LocalDay,
  type LocalFigures,
  type LocalOverviewPlace,
  type LocalOverviewRow,
  type LocalSurface,
  type MapsMeasurement,
} from '@crawlfoundry/contracts/documents'

// What the local rankings say about a grid. Every view counts with the same functions.

// The beginning of its key names a place, so no address carries a whole UUID.
export const placeCode = (key: string) => key.slice(0, 8)

export type Device = AreaSchedule['config']['devices'][number]
export type LocalBody = AreaMeasurement | MapsMeasurement
// checked is null where no result came back. waiting: this point is being measured right now.
export type Reading = { checked: number | null; rank: number | null; waiting?: boolean }
type PointTone = 'first' | 'ten' | 'low' | 'out' | 'gap' | 'wait'

export function toneOf({ checked, rank, waiting }: Reading): PointTone {
  if (waiting) return 'wait'
  if (checked === null) return 'gap'
  if (rank === null) return 'out'
  return rank <= 3 ? 'first' : rank <= 10 ? 'ten' : 'low'
}

// Page one of the organic results or any place on the list of Google Maps. A first page with fewer
// than ten organic results is still the whole page.
const pageOne = 10
export const outsideFront = (point: Reading, whole: boolean) =>
  point.checked !== null && !point.waiting && (point.rank === null || (!whole && point.rank > pageOne))
export type Counts = {
  planned: number
  measured: number
  front: number
  top3: number
  average: number | null
}
export function countPoints(points: readonly Reading[], surface: LocalSurface): Counts {
  const measured = points.filter((point) => point.checked !== null && !point.waiting)
  const ranks = measured.flatMap(({ rank }) => rank ?? [])
  const within = (limit: number) => ranks.filter((rank) => rank <= limit).length
  return {
    planned: points.length,
    measured: measured.length,
    front: measured.filter((point) => !outsideFront(point, surface === 'maps')).length,
    top3: within(3),
    average: ranks.length ? ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length : null,
  }
}
// The same number from figures without their points.
export function frontOf(figures: LocalFigures, surface: LocalSurface, depth: number) {
  const { found, measured, top10 } = figures
  return surface === 'maps' || (depth <= pageOne && top10.eligible < measured) ? found : top10.hits
}

export type Level = 'good' | 'info' | 'warn' | 'bad'
export const averageLevel = (average: number): Level =>
  average <= 3.5 ? 'good' : average <= 10 ? 'info' : 'warn'
export const partLevel = (hits: number, of: number, enough = 1): Level =>
  !hits ? 'bad' : hits >= of * enough ? 'good' : 'info'
export type Verdict = 'none' | 'patchy' | 'strong' | 'fair' | 'weak'
export function verdictOf({ average, front, measured }: Counts): Verdict {
  if (average === null) return 'none'
  if (front < measured * 0.7) return 'patchy'
  return average <= 3.5 ? 'strong' : average <= 7 ? 'fair' : 'weak'
}

// What to do next, from the points alone.
export type NextStep = 'repeat' | 'reviews' | 'page' | 'gaps' | 'widen' | 'links'
export function nextStepOf(counts: Counts, surface: LocalSurface): NextStep {
  if (counts.measured < counts.planned) return 'repeat'
  const strong = counts.average !== null && counts.average <= 3.5
  if (surface === 'maps') return strong && counts.front === counts.measured ? 'widen' : 'reviews'
  if (counts.average === null) return 'page'
  if (counts.front < counts.measured) return 'gaps'
  return strong ? 'widen' : 'links'
}

export type Move =
  { kind: 'up' | 'down' | 'same'; by: number } | { kind: 'new' | 'lost' | 'out' | 'gap'; by: null }
// Against an earlier reading of the same point. A gap, or a list too short to tell, is never a loss.
export function moveOf(now: Reading, before: Reading | undefined, whole: boolean): Move {
  if (now.waiting || now.checked === null || !before || before.checked === null)
    return { kind: 'gap', by: null }
  if (now.rank !== null && before.rank !== null) {
    const by = before.rank - now.rank
    return { kind: by > 0 ? 'up' : by < 0 ? 'down' : 'same', by }
  }
  if (now.rank !== null) return { kind: !whole && before.checked < now.rank ? 'gap' : 'new', by: null }
  if (before.rank !== null)
    return { kind: !whole && now.checked < before.rank ? 'gap' : 'lost', by: null }
  return { kind: 'out', by: null }
}
export const wholeList = (surface: LocalSurface, depth: number) => surface === 'maps' || depth <= pageOne

// Better or worse: the average as it is shown, and only if that stays the same the points.
export function trendOf({ change }: Pick<LocalOverviewRow, 'change'>) {
  if (!change) return null
  const { current, previous, points } = change
  const average =
    current !== null && previous !== null ? Math.round((previous - current) * 10) / 10 : null
  return { average, points, way: Math.sign(average || points) }
}
export type RowFilter = 'all' | 'better' | 'worse' | 'nowhere'
export const rowFits = {
  all: () => true,
  better: (row) => (trendOf(row)?.way ?? 0) > 0,
  worse: (row) => (trendOf(row)?.way ?? 0) < 0,
  nowhere: ({ figures }) => !!figures && figures.measured > 0 && !figures.found,
} satisfies Record<RowFilter, (row: LocalOverviewRow) => boolean>

// The points of a keyword while it is being measured.
export function liveReadings(run: AreaRunNow | null | undefined, phrase: string, device: Device) {
  if (!run?.open || !run.points) return null
  const keyword = run.keywords.findIndex((value) => value === phrase)
  const column = run.devices.indexOf(device)
  if (keyword < 0 || column < 0) return null
  return run.points
    .filter((point) => point.keyword === keyword && point.device === column)
    .sort((a, b) => a.index - b.index)
    .map(({ checked, rank, state }): Reading => ({ checked, rank, waiting: state === 'pending' }))
}

// Sixteen directions keep the neighbours of a large grid apart.
const compass = [
  ...(['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE'] as const),
  ...(['S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'] as const),
] as const
export type Direction = 'Middle' | (typeof compass)[number]
export type GridPoint = Coordinate & { index: number; metres: number; direction: Direction }
export function gridPoint(center: Coordinate, point: Coordinate, index: number): GridPoint {
  const { east, north, metres } = projectPoint(center, point)
  const turn = Math.round(Math.atan2(east, north) / (Math.PI / 8))
  return {
    ...{ lat: point.lat, lon: point.lon, index, metres },
    direction: metres < 1 ? 'Middle' : (compass[(turn + 16) % 16] ?? 'N'),
  }
}

// The readings of a stored measurement, in the order of its grid.
export type Spot = Coordinate & Reading
export const areaSpots = ({ points }: Pick<AreaInfo, 'points'>): Spot[] =>
  points.map(({ lat, lon, checked, ranks }) => ({
    ...{ lat, lon },
    checked: checked || null,
    rank: ranks[0] ?? null,
  }))
export const spotsOf = (body: LocalBody): Spot[] =>
  body.kind === 'mapsMeasurement' ? mapsInfo(body).points : areaSpots(areaInfo(body))
// The same for somebody else, as far as the stored results tell.
export function rivalSpots(body: LocalBody, rival: string): Reading[] | undefined {
  if (body.kind === 'mapsMeasurement') {
    const place = body.places.find((entry) => listingKey(entry) === rival)
    return place && mapsStats(mapsInfo(body), 'all', { place, body }).points
  }
  return areaStats(areaInfo(body), rival, 'all', body)?.points.map(({ checked, rank }) => ({
    ...{ checked: checked || null, rank },
  }))
}

// Another measurement of the same grid, in the order of this one.
export function alignSpots(points: readonly Coordinate[], other: readonly Spot[]): Reading[] {
  const known = new Map(other.map((spot) => [coordinateKey(spot), spot]))
  return points.map((point) => known.get(coordinateKey(point)) ?? { checked: null, rank: null })
}

// Average and points of two readings of one grid, over what both of them tell.
export function comparePoints(now: readonly Reading[], before: readonly Reading[], whole: boolean) {
  const moves = now.map((point, i) => moveOf(point, before[i], whole))
  const both = now.flatMap((point, i) => {
    const old = before[i]
    return !point.waiting && point.rank !== null && old && old.rank !== null
      ? [{ now: point.rank, before: old.rank }]
      : []
  })
  const known = now.flatMap((point, i) => {
    const old = before[i]
    return moves[i]?.kind !== 'gap' && old ? [{ now: point.rank, before: old.rank }] : []
  })
  const mean = (key: 'now' | 'before') => both.reduce((sum, pair) => sum + pair[key], 0) / both.length
  const gained = (limit: number) => {
    const hits = (key: 'now' | 'before') => known.filter((pair) => (pair[key] ?? 1000) <= limit).length
    return known.length ? hits('now') - hits('before') : null
  }
  return {
    moves,
    average: both.length ? Math.round((mean('before') - mean('now')) * 10) / 10 : null,
    front: gained(whole ? 999 : pageOne),
    top3: gained(3),
  }
}

// Nine points stand on a ring unless the grid says otherwise.
export const squareGrid = (grid: AreaGridSize | undefined, points: number) =>
  grid === '3x3' || points !== 9
type Mini = { x: number; y: number; r: number }
const ring = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4)
// A grid as dots on a field of 100 by 100.
export function miniDots(count: number, square: boolean): Mini[] {
  if (!square)
    return [
      { x: 50, y: 50, r: 9.5 },
      ...ring.map((turn) => ({ x: 50 + 38 * Math.sin(turn), y: 50 - 38 * Math.cos(turn), r: 9.5 })),
    ]
  const side = Math.max(1, Math.ceil(Math.sqrt(count)))
  const step = 100 / side
  return Array.from({ length: count }, (_, i) => ({
    x: step * ((i % side) + 0.5),
    y: step * (Math.floor(i / side) + 0.5),
    r: step * 0.36,
  }))
}

// The measured place of an overview. Several schedules can share its name.
export const placeOf = (places: readonly LocalOverviewPlace[], key: string | null) =>
  places.find((place) => place.key === key)
export const shortList = <T>(rows: readonly T[], page: number, size: number) =>
  rows.slice((page - 1) * size, page * size)

const oneDay = 86_400_000
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)

export type CourseDay = {
  day: string
  // The measured day whose state still stands, and whether it is this one.
  state: LocalDay | null
  fresh: boolean
  clicks: number | null
}
// Every day of the window. A measurement stands until the next one, but not for ever.
export function courseDays(
  { from, to }: { from: string; to: string },
  items: readonly LocalDay[],
  clicks: Pick<LocalClicks, 'days'>,
): CourseDay[] {
  const measured = new Map(items.map((item) => [item.day, item]))
  const clicked = new Map(clicks.days.map((item) => [item.day, item.clicks]))
  const days: CourseDay[] = []
  let state: LocalDay | null = null
  for (let at = Date.parse(from); at <= Date.parse(to); at += oneDay) {
    const day = dayOf(at)
    const fresh = measured.get(day)
    if (fresh) state = fresh
    else if (
      state &&
      (state.validThrough
        ? day > state.validThrough
        : at - Date.parse(state.day) >= localHoldDays * oneDay)
    )
      state = null
    days.push({ day, state, fresh: !!fresh?.renewed, clicks: clicked.get(day) ?? null })
  }
  return days
}

export const comparableStart = (items: readonly LocalDay[]) =>
  items.findLast((item) => item.keywordsChanged || item.gridChanged) ?? items[0]
