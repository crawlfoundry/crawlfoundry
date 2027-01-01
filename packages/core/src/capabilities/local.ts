import { answer } from './model-orders.ts'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  LocalCompared,
  LocalDayRows,
  LocalDaysInput,
  LocalSuggestionRows,
  LocalCompareInput,
  LocalOne,
  LocalOneInput,
  LocalPlaces,
  LocalPoints,
  LocalPointsInput,
  LocalRivalRows,
  LocalRivalsInput,
  LocalRows,
  LocalSpan,
  LocalTimeline,
  LocalTimelineInput,
  sample,
} from '@crawlfoundry/contracts/agent/local'
import {
  LocalSuggestionFilter,
  localPlacePage,
  localSeriesPage,
  type LocalComparison,
} from '@crawlfoundry/contracts/documents'
import {
  compareLocal,
  dataDays,
  listLocalMeasurements,
  readLocalCourse,
  readLocalDays,
  suggestLocalKeywords,
  readLocalMeasurement,
  readLocalRivals,
  readLocalSummary,
} from '../index.ts'
import { grid, grids, progress, runs } from './local-grids.ts'
import {
  directionOf,
  headOf,
  linkOf,
  localGaps,
  measuredOf,
  numbers,
  oneOf,
  opened,
  rounded,
} from './local-query.ts'
import { localPurchases } from './local-purchases.ts'
import { localWork } from './local-work.ts'
import { fitting, omit, place, spanOf } from './measuring.ts'
import { offset, nextPage, pages, reach, slice } from './paging.ts'
import { area, capability, tool, type Call } from './registry.ts'

type Span = ReturnType<typeof LocalSpan.parse>
function chosen(call: Call, { businessId, surface, search, location, device, ...period }: Span) {
  const span = spanOf(call, period, '3m', reach.open)
  const query = {
    ...span.period,
    ...(surface && { surface }),
    ...(search && { phrase: search }),
    ...(location && { location }),
    ...(device && { device }),
    ...(businessId && { business: businessId }),
  }
  return { span, query }
}
const newest = (times: number[]) => (times.length ? Math.max(...times) : null)

// ------------------------------------------------------------ many measurements

const summary = capability({
  id: 'local.summary',
  right: 'read',
  paged: true,
  title: { de: 'Lokale Sichtbarkeit je Ort', en: 'Local visibility per place' },
  text: {
    de: 'Je Ort die neueste Messung aller Keywords: gefundene Punkte, Top 3, Top 10 und die Veränderung zur Messung davor.',
    en: 'For each place the newest measurement of every keyword: points where it was found, top 3, top 10 and the change against the measurement before.',
  },
  input: LocalSpan,
  output: LocalPlaces,
  rest: { method: 'GET', path: '/local/summary' },
  untrusted: ['items.business.name', 'items.location'],
  example: { period: '3m' },
  async run(call, input) {
    const { span, query } = chosen(call, input)
    const { items, ...rest } = await pages(
      call.page,
      localPlacePage,
      (page) => readLocalSummary(call.db, call.actor, call.site.id, { ...query, page }),
      localPlacePage,
    )
    return {
      ...rest,
      data: {
        items: items.map((row) => ({
          ...headOf(row),
          ...{ keywords: row.keywords, devices: row.devices, radiusM: row.radiusM },
          measuredAt: instant(row.observedAt),
          ...{ figures: numbers(row.figures), change: row.change },
        })),
      },
      period: { period: span.period },
      asOf: newest(items.map(({ observedAt }) => observedAt)),
      source: 'mixed',
      missing: await localGaps(call, { any: items.length > 0, fields: ['items'] }),
      link: linkOf(input.surface),
    }
  },
})
const days = capability({
  id: 'local.days',
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Verlauf je Messtag', en: 'Daily local rankings' },
  text: {
    de: 'Stand aller Keywords je Messtag, wahlweise für einen Ort. Klicks gelten für die ganze Website, nie für den Ort.',
    en: 'State of all keywords per measurement day, optionally for one place. Clicks cover the whole website, never the place.',
  },
  input: LocalDaysInput,
  output: LocalDayRows,
  rest: { method: 'GET', path: '/local/days' },
  example: { surface: 'organic', period: '3m' },
  async run(call, { surface, location, device, businessId, market, ...asked }) {
    const { period } = spanOf(call, asked, '3m', { days: 366 })
    const found = await readLocalDays(call.db, call.actor, call.site.id, {
      ...period,
      surface,
      location,
      device,
      businessId,
      market,
    })
    const { items, ...rest } = slice(call.page, found.items)
    const { scope, reason, keywords, loaded, issue, loadedAt } = found.clicks
    const byDay = new Map(found.clicks.days.map((row) => [row.day, row]))
    return {
      ...rest,
      data: {
        surface,
        items: items.map((row) => {
          const { clicks = null, impressions = null } = byDay.get(row.day) ?? {}
          return { ...row, clicks, impressions }
        }),
        clicks: {
          ...{ scope, reason, keywords, loaded, issue },
          loadedAt: loadedAt === null ? null : instant(loadedAt),
        },
      },
      period: { period, interval: 'day' },
      source: 'mixed',
      missing: await localGaps(call, { any: found.items.length > 0, fields: ['items'] }),
      link: linkOf(surface),
    }
  },
})

const suggestions = capability({
  id: 'local.suggestions',
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Suchbegriffe vorschlagen', en: 'Suggest keywords' },
  text: {
    de: 'Findet gespeicherte Suchbegriffe aus Rankings, Listen und der Domain-Übersicht. Kostenlos.',
    en: 'Find saved keywords from rankings, lists and the domain overview. Free of charge.',
  },
  input: LocalSuggestionFilter,
  output: LocalSuggestionRows,
  rest: { method: 'GET', path: '/local/suggestions' },
  untrusted: ['items.phrase'],
  example: { search: 'garten' },
  async run(call, input) {
    const { items, total } = await suggestLocalKeywords(call.db, call.actor, call.site.id, {
      ...input,
      offset: offset(call.page),
      limit: call.page.limit,
    })
    return {
      data: { items },
      total,
      next: nextPage(call.page, total),
      source: 'mixed',
      link: linkOf(input.surface),
    }
  },
})

const timeline = capability({
  id: 'local.timeline',
  right: 'read',
  paged: true,
  title: { de: 'Verlauf je Keyword und Ort', en: 'Course per keyword and place' },
  text: {
    de: 'Wie sich gefundene Punkte, Top 3 und mittlere Position je Keyword, Ort und Gerät entwickelt haben. Schritte ohne Messung fehlen.',
    en: 'How points found, top 3 and average position developed per keyword, place and device. Steps without a measurement are left out.',
  },
  input: LocalTimelineInput,
  output: LocalTimeline,
  rest: { method: 'GET', path: '/local/timeline' },
  untrusted: ['items.phrase', 'items.business.name', 'items.location'],
  example: { period: '3m', interval: 'month' },
  async run(call, { measurementId, domain, interval: step, ...input }) {
    const { span, query } = chosen(call, input)
    const interval = step ?? span.interval
    const found = await pages(
      call.page,
      localSeriesPage,
      (page) =>
        readLocalCourse(call.db, call.actor, call.site.id, {
          ...{ ...query, page, interval },
          ...(measurementId && { series: measurementId }),
          ...(domain && { domain }),
        }),
      localSeriesPage,
    )
    const { items, ...rest } = fitting(call, found, ({ points }) => points.length + 2)
    return {
      ...rest,
      data: {
        interval,
        items: items.map((row) => ({
          ...{ ...headOf(row), phrase: row.phrase, device: row.device },
          points: row.points.map(({ from, id, figures }) => ({
            ...{ from, measurementId: id, measured: figures.measured, found: figures.found },
            notFound: figures.measured - figures.found,
            ...{ top3: figures.top3.hits, top10: figures.top10.hits },
            averagePosition: rounded(figures.average),
          })),
        })),
      },
      period: { period: span.period, interval },
      asOf: newest(items.flatMap(({ points }) => points.map(({ observedAt }) => observedAt))),
      source: 'mixed',
      missing: await localGaps(call, { any: items.length > 0, fields: ['items'] }),
      link: linkOf(input.surface),
    }
  },
})
const measurements = capability({
  id: 'local.measurements',
  right: 'read',
  paged: true,
  title: { de: 'Lokale Messungen', en: 'Local measurements' },
  text: {
    de: 'Jede Messung des Zeitraums mit ihren Kennzahlen, neueste zuerst. Ihre Kennung öffnet Punkte, Wettbewerber und Vergleich.',
    en: 'Every measurement of the period with its figures, newest first. Its ID opens points, competitors and comparison.',
  },
  input: LocalSpan,
  output: LocalRows,
  rest: { method: 'GET', path: '/local/measurements' },
  untrusted: ['items.phrase', 'items.business.name', 'items.location'],
  example: { period: '3m', surface: 'organic' },
  async run(call, input) {
    const { span, query } = chosen(call, input)
    const { limit } = call.page
    const { items, total } = await listLocalMeasurements(call.db, call.actor, call.site.id, {
      ...{ ...query, limit, offset: offset(call.page) },
    })
    return {
      data: {
        items: items.map((row) => ({
          ...{ id: row.id, ...measuredOf(row), figures: numbers(row.figures) },
        })),
      },
      ...{ total, next: nextPage(call.page, total) },
      period: { period: span.period },
      asOf: newest(items.map(({ observedAt }) => observedAt)),
      source: 'mixed',
      missing: await localGaps(call, { any: total > 0, fields: ['items'] }),
      link: linkOf(input.surface),
    }
  },
})

// ------------------------------------------------------------ one measurement

const measurement = capability({
  id: 'local.measurement',
  right: 'read',
  title: { de: 'Eine lokale Messung', en: 'One local measurement' },
  text: {
    de: 'Eine Messung mit Urteil, Kennzahlen und der Lage je Himmelsrichtung, für die eigene Website oder einen Wettbewerber.',
    en: 'One measurement with a verdict, its figures and how it looks in each direction from the centre, for the own website or a competitor.',
  },
  input: LocalOneInput,
  output: LocalOne,
  rest: { method: 'GET', path: '/local/measurements/{measurementId}' },
  untrusted: ['phrase', 'subject.name', 'verdict', 'business.name', 'location'],
  example: { measurementId: sample.measurement },
  run: oneOf,
})
const points = capability({
  id: 'local.points',
  right: 'read',
  paged: true,
  title: { de: 'Punkte einer Messung', en: 'Points of a measurement' },
  text: {
    de: 'Jeder Punkt des Rasters mit Richtung, Entfernung und Position, auf Wunsch mit den ersten Treffern dort.',
    en: 'Every point of the grid with direction, distance and position, if wanted with the first results there. Point 0 is the first one, not always the centre.',
  },
  input: LocalPointsInput,
  output: LocalPoints,
  rest: { method: 'GET', path: '/local/measurements/{measurementId}/points' },
  untrusted: ['items.url', 'items.results.name', 'items.results.url', 'subject.name'],
  example: { measurementId: sample.measurement, top: 3 },
  async run(call, { measurementId: id, subject, band, direction, top = 0 }) {
    const found = await opened(
      call,
      id,
      readLocalMeasurement(call.db, call.actor, call.site.id, {
        ...{ id, results: top },
        ...(subject && { subject }),
        ...(band && { band }),
      }),
    )
    const { measurement: head } = found
    const rows = found.points
      .map((point) => ({ ...point, direction: directionOf(head.center, point) }))
      .filter((point) => !direction || point.direction === direction)
    const { items, ...rest } = fitting(call, slice(call.page, rows), ({ results }) => results.length + 1)
    return {
      ...rest,
      data: {
        subject: found.subject,
        items: items.map(({ index, lat, lon, metres, rank, checked, url, results, ...row }) => ({
          ...{ point: index, direction: row.direction, metres: Math.round(metres), lat, lon },
          ...{ position: place(rank, checked), url },
          results: results.map(({ rank: position, name, url: page, rating, reviews }) => ({
            ...{ position, name, url: page, rating, reviews },
          })),
        })),
      },
      asOf: head.observedAt,
      source: 'mixed',
      coverage: { known: found.figures.measured, total: found.figures.planned },
      link: linkOf(head.surface),
    }
  },
})
const competitors = capability({
  id: 'local.competitors',
  right: 'read',
  title: { de: 'Wer im Raster vorne steht', en: 'Who leads in the grid' },
  text: {
    de: 'Die eigene Website oder das eigene Unternehmen neben den bis zu 20 anderen, die im Raster am häufigsten vorne stehen.',
    en: 'The own website or business next to up to 20 others that appear near the front most often.',
  },
  input: LocalRivalsInput,
  output: LocalRivalRows,
  rest: { method: 'GET', path: '/local/measurements/{measurementId}/competitors' },
  untrusted: ['items.name'],
  example: { measurementId: sample.measurement, band: 'outer' },
  async run(call, { measurementId: id, band }) {
    const read = readLocalRivals(call.db, call.actor, call.site.id, { id, ...(band && { band }) })
    const { own, rivals, measurement: head } = await opened(call, id, read)
    return {
      data: {
        items: [{ ...own, declared: true, portal: false }, ...rivals].map(({ figures, ...row }) => ({
          ...row,
          ...omit(numbers(figures), 'planned'),
        })),
      },
      asOf: head.observedAt,
      source: 'mixed',
      link: linkOf(head.surface),
    }
  },
})

function moved({ base, points: rows, subject }: LocalComparison) {
  if (!base) return 'There is no earlier measurement of this keyword, place and grid to compare with.'
  const of = (status: string) => rows.filter((row) => row.status === status).length
  const gaps = of('gap')
  const lost = rows.filter(
    (row) => row.status === 'declined' && row.current.rank === null && row.previous.rank !== null,
  ).length
  const outside = `At ${lost} of them it is no longer found, averagePosition leaves those out.`
  return `${subject.name} improved at ${of('improved')} and declined at ${of('declined')} of ${rows.length - gaps} points measured both times.${lost ? ' ' + outside : ''}`
}
const compare = capability({
  id: 'local.compare',
  right: 'read',
  paged: true,
  title: { de: 'Zwei Messungen vergleichen', en: 'Compare two measurements' },
  text: {
    de: 'Zwei Messungen derselben Reihe Punkt für Punkt, größte Veränderungen zuerst.',
    en: 'Two measurements of the same series point by point, largest changes first.',
  },
  input: LocalCompareInput,
  output: LocalCompared,
  rest: { method: 'GET', path: '/local/measurements/compare' },
  untrusted: ['subject.name', 'verdict'],
  example: { measurementId: sample.measurement, baseId: sample.earlier },
  async run(call, { measurementId: id, baseId, subject, band }) {
    const read = compareLocal(call.db, call.actor, call.site.id, {
      id,
      ...(baseId && { base: baseId }),
      ...(subject && { subject }),
      ...(band && { band }),
    })
    const found = await opened(call, id, read)
    const { measurement: head, base, average } = found
    const size = ({ delta, status }: (typeof found.points)[number]) =>
      delta === null ? (status === 'improved' || status === 'declined' ? 100 : -1) : Math.abs(delta)
    const { items, ...rest } = slice(
      call.page,
      found.points.toSorted((a, b) => size(b) - size(a)),
    )
    return {
      ...rest,
      data: {
        verdict: moved(found),
        measuredAt: instant(head.observedAt),
        base: base && { id: base.id, measuredAt: instant(base.observedAt) },
        ...{ subject: found.subject, top3: found.top3, top10: found.top10 },
        averagePosition: {
          matched: average.matched,
          ...{ current: rounded(average.current), previous: rounded(average.previous) },
        },
        items: items.map(({ index, metres, current, previous, delta, status, lat, lon }) => ({
          ...{ point: index, direction: directionOf(head.center, { lat, lon }) },
          ...{ metres: Math.round(metres), position: place(current.rank, current.checked) },
          previousPosition: place(previous.rank, previous.checked),
          ...{ change: delta, status },
        })),
      },
      asOf: head.observedAt,
      source: 'mixed',
      missing: base ? [] : [{ fields: ['base'], reason: 'not_measured' }],
      link: linkOf(head.surface),
    }
  },
})

const { tools, rest } = localWork
export const local = area(
  'local',
  { de: 'Lokale Rankings', en: 'Local rankings' },
  {
    tools: [
      tool(
        {
          name: 'local_get',
          title: { de: 'Lokale Rankings lesen', en: 'Read local rankings' },
          text: {
            de: 'Liest Rasterungen eines Orts, in denen an jedem Punkt die Google-Suche oder Google Maps abgefragt wurde. Kostet nichts. summary Stand je Ort, timeline Verlauf, measurements einzelne Messungen. Mit measurementId: measurement Urteil und Himmelsrichtungen, points jeder Punkt, competitors wer vorne steht, compare gegen eine ältere Messung. grids gespeicherte Raster, grid eines davon ganz, runs seine Läufe, progress offene Punkte, days Tageswerte, suggestions Suchbegriffe. averagePosition zählt nur Punkte mit Treffer, notFound die ohne. Eine neue Messung beginnt mit local_preview.',
            en: 'Reads grids laid over a town, where Google Search or Google Maps was asked at every point. Free of charge. Start with summary, one row per place. timeline: the course. measurements: single measurements with their IDs. With measurementId: measurement gives the verdict and each direction, points every point, competitors who leads there, compare the change against an older one. grids: saved grids and their schedules, grid one in full, runs what it measured and what it cost, progress pending points, days daily figures, suggestions saved keywords. averagePosition covers only points where it was found, notFound counts the others, so read both. To measure now use local_preview.',
          },
        },
        {
          view: {
            ...{ summary, timeline, compare, measurements, measurement, points, competitors },
            ...{ grids, grid, runs, progress, days, suggestions },
          },
        },
      ),
      ...localPurchases,
      ...tools,
    ],
    rest: [...rest, answer],
    through: ({ db, actor, site }) => dataDays.lastMeasured(db, actor, site.id, 'local'),
  },
)
