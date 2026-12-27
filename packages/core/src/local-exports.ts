import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  localSeriesPage,
  LocalComparisonQuery,
  LocalCourseQuery,
  LocalQuery,
  type LocalComparison,
  type LocalCourse,
  type LocalFigures,
  type LocalMeasurement,
  type LocalMeasurementHead,
  type LocalResult,
  type LocalRivals,
  type LocalSubject,
} from '@crawlfoundry/contracts/documents'
import { localResults, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { columnsOf, devices, flag, flags, iso, pagesOf, type Words } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { compareLocal, readLocalCourse, readLocalMeasurement, readLocalRivals } from './local-results.ts'
import { moduleQuery } from './modules.ts'

// Grids of the local rankings as files: points, everything found at them, two dates, the course and
// the others in the grid. An empty position with checked results means not found, without them it was
// not measured.

const surfaces = {
  organic: ['Google-Suche', 'Google Search'],
  maps: ['Google Maps', 'Google Maps'],
} as const satisfies Record<string, Words>
const changes = {
  improved: ['Verbessert', 'Improved'],
  declined: ['Verschlechtert', 'Declined'],
  same: ['Unverändert', 'Unchanged'],
  outside: ['Beide Male nicht gefunden', 'Not found both times'],
  gap: ['Nicht vergleichbar', 'Not comparable'],
} as const satisfies Record<string, Words>

type Head = Pick<
  LocalMeasurementHead,
  'surface' | 'location' | 'phrase' | 'market' | 'language' | 'device'
>
const head = columnsOf<Head>()
const measured = [
  head('surface', ['Ergebnisart', 'Kind of results'], 'text', (r) => r.surface, surfaces),
  head('location', ['Ort', 'Location'], 'text', (r) => r.location),
  head('phrase', ['Keyword', 'Keyword'], 'text', (r) => r.phrase),
  head('market', ['Land', 'Country'], 'text', (r) => r.market),
  head('language', ['Sprache', 'Language'], 'text', (r) => r.language),
  head('device', ['Gerät', 'Device'], 'text', (r) => r.device, devices),
]
type Point = Head &
  Pick<LocalMeasurementHead, 'observedAt'> & { subject: LocalSubject } & Omit<
    LocalMeasurement['points'][number],
    'results'
  >
const spot = columnsOf<Pick<Point, 'index' | 'lat' | 'lon' | 'metres' | 'subject' | 'observedAt'>>()
const spots = [
  spot('subject', ['Website oder Unternehmen', 'Website or business'], 'text', (r) => r.subject.name),
  spot('observed_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.observedAt)),
  spot('point', ['Punkt', 'Point'], 'number', (r) => r.index + 1),
  spot('lat', ['Breitengrad', 'Latitude'], 'number', (r) => r.lat),
  spot('lon', ['Längengrad', 'Longitude'], 'number', (r) => r.lon),
  spot('distance_m', ['Entfernung in Metern', 'Distance in metres'], 'number', (r) =>
    Math.round(r.metres),
  ),
]
const point = columnsOf<Point>()
const points = [
  ...measured,
  ...spots,
  point('checked', ['Geprüfte Ergebnisse', 'Results checked'], 'number', (r) => r.checked),
  point('position', ['Position', 'Position'], 'number', (r) => r.rank),
  point('url', ['Gefundene Seite', 'Page found'], 'text', (r) => r.url),
]
type Found = Point & { result: LocalResult }
const found = columnsOf<Found>()
const results = [
  ...measured,
  ...spots.slice(1),
  found('result_position', ['Position', 'Position'], 'number', (r) => r.result.rank),
  found('result_name', ['Name', 'Name'], 'text', (r) => r.result.name),
  found('result_url', ['Seite', 'Page'], 'text', (r) => r.result.url),
  found('result_category', ['Kategorie', 'Category'], 'text', (r) => r.result.category),
  found('result_rating', ['Bewertung', 'Rating'], 'number', (r) => r.result.rating),
  found('result_reviews', ['Rezensionen', 'Reviews'], 'number', (r) => r.result.reviews),
]
type Pair = Omit<Point, 'checked' | 'rank' | 'url'> &
  LocalComparison['points'][number] & { base: number | null }
const pair = columnsOf<Pair>()
const pairs = [
  ...measured,
  ...spots,
  pair('compared_with', ['Verglichen mit', 'Compared with'], 'date', (r) => iso(r.base)),
  pair('position', ['Position', 'Position'], 'number', (r) => r.current.rank),
  pair('checked', ['Geprüfte Ergebnisse', 'Results checked'], 'number', (r) => r.current.checked),
  pair('previous_position', ['Position vorher', 'Position before'], 'number', (r) => r.previous.rank),
  pair(
    'previous_checked',
    ['Geprüfte Ergebnisse vorher', 'Results checked before'],
    'number',
    (r) => r.previous.checked,
  ),
  pair('change', ['Veränderung', 'Change'], 'number', (r) => r.delta),
  pair('status', ['Entwicklung', 'Trend'], 'text', (r) => r.status, changes),
]
const figure = columnsOf<{ figures: LocalFigures }>()
const figures = [
  figure('points', ['Punkte', 'Points'], 'number', (r) => r.figures.planned),
  figure('measured', ['Gemessene Punkte', 'Points measured'], 'number', (r) => r.figures.measured),
  figure('found', ['Punkte mit Treffer', 'Points found'], 'number', (r) => r.figures.found),
  figure('top_3', ['Punkte in den Top 3', 'Points in the top 3'], 'number', (r) => r.figures.top3.hits),
  figure(
    'top_3_of',
    ['Top 3 prüfbar an', 'Top 3 checkable at'],
    'number',
    (r) => r.figures.top3.eligible,
  ),
  figure(
    'top_10',
    ['Punkte in den Top 10', 'Points in the top 10'],
    'number',
    (r) => r.figures.top10.hits,
  ),
  figure(
    'top_10_of',
    ['Top 10 prüfbar an', 'Top 10 checkable at'],
    'number',
    (r) => r.figures.top10.eligible,
  ),
  figure('average_position', ['Mittlere Position', 'Average position'], 'number', (r) =>
    r.figures.average === null ? null : Math.round(r.figures.average * 10) / 10,
  ),
]
type Step = Head & { business: string | null } & LocalCourse['items'][number]['points'][number]
const step = columnsOf<Step>()
const course = [
  ...measured,
  step('business', ['Unternehmen', 'Business'], 'text', (r) => r.business),
  step('from', ['Zeitraum ab', 'Interval from'], 'date', (r) => r.from),
  step('observed_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.observedAt)),
  ...figures,
]
type Rival = Head & Pick<LocalMeasurementHead, 'observedAt'> & LocalRivals['rivals'][number]
const rival = columnsOf<Rival>()
const rivals = [
  ...measured,
  rival('observed_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.observedAt)),
  rival('name', ['Website oder Unternehmen', 'Website or business'], 'text', (r) => r.name),
  rival('own', ['Eigene Website', 'Own website'], 'text', (r) => flag(r.own), flags),
  ...figures,
]

// Up to 100 measurements in one file.
const ids = z.array(LocalQuery.shape.id).min(1).max(100)
const { band, subject } = LocalQuery.shape
export function localExports(db: Database): ExportSource[] {
  const permit = (actor: Principal, site: WorkspaceId, list: string[]) =>
    moduleQuery('keywords', db, actor, site, z.null(), async (tx, s) => {
      if (list.length && !(await localResults.exportable(tx, s, list))) throw new Fault('forbidden')
      return null
    })
  return [
    exportSource({
      kind: 'local.points',
      filter: z.strictObject({ ids, band, subject }),
      open: ({ actor, owner, filter: { ids, ...query } }) => ({
        file: 'local-points',
        columns: points,
        pages: pagesOf(async function* () {
          for (const id of ids) {
            const read = await readLocalMeasurement(db, actor, siteOf(owner), { ...query, id })
            await permit(actor, siteOf(owner), [id])
            yield read.points.map((point) => ({
              ...read.measurement,
              ...{ ...point, subject: read.subject },
            }))
          }
        }),
      }),
    }),
    exportSource({
      kind: 'local.results',
      filter: z.strictObject({ ids, band }),
      open: ({ actor, owner, filter: { ids, band } }) => ({
        file: 'local-results',
        columns: results,
        pages: pagesOf(async function* () {
          for (const id of ids) {
            const read = await readLocalMeasurement(db, actor, siteOf(owner), { id, band, results: 20 })
            await permit(actor, siteOf(owner), [id])
            yield read.points.flatMap(({ results, ...point }) =>
              results.map((result) => ({
                ...read.measurement,
                ...{ ...point, subject: read.subject, result },
              })),
            )
          }
        }),
      }),
    }),
    exportSource({
      kind: 'local.comparison',
      filter: LocalComparisonQuery,
      open: ({ actor, owner, filter }) => ({
        file: 'local-comparison',
        columns: pairs,
        pages: pagesOf(async function* () {
          const read = await compareLocal(db, actor, siteOf(owner), filter)
          await permit(actor, siteOf(owner), [filter.id, ...(read.base ? [read.base.id] : [])])
          yield read.points.map((point) => ({
            ...read.measurement,
            ...{ ...point, subject: read.subject, base: read.base?.observedAt ?? null },
          }))
        }),
      }),
    }),
    exportSource({
      kind: 'local.history',
      filter: LocalCourseQuery,
      open: ({ actor, owner, filter }) => ({
        file: 'local-history',
        columns: course,
        pages: pagesOf(async function* () {
          for (let page = 1; ; page++) {
            const read = await readLocalCourse(db, actor, siteOf(owner), { ...filter, page })
            await permit(
              actor,
              siteOf(owner),
              read.items.flatMap((item) => item.points.map((point) => point.id)),
            )
            yield read.items.flatMap(({ points, business, ...item }) =>
              points.map((point) => ({ ...item, ...point, business: business?.name ?? null })),
            )
            if (page * localSeriesPage >= read.total) return
          }
        }),
      }),
    }),
    exportSource({
      kind: 'local.competitors',
      filter: z.strictObject({ ids, band }),
      open: ({ actor, owner, filter: { ids, band } }) => ({
        file: 'local-competitors',
        columns: rivals,
        pages: pagesOf(async function* () {
          for (const id of ids) {
            const read = await readLocalRivals(db, actor, siteOf(owner), { id, band })
            await permit(actor, siteOf(owner), [id])
            yield [{ ...read.own, declared: false, portal: false }, ...read.rivals].map((row) => ({
              ...read.measurement,
              ...row,
            }))
          }
        }),
      }),
    }),
  ]
}
