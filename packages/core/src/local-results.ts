import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  areaInfo,
  areaStats,
  type AreaMeasurement,
  compareAreaMeasurements,
  compareMaps,
  DocumentId,
  extractedCompetitors,
  listedAt,
  listingKey,
  LocalComparison,
  LocalComparisonQuery,
  LocalCourse,
  LocalCourseQuery,
  type LocalFigures,
  LocalListQuery,
  LocalMeasurement,
  type LocalMeasurementHead,
  LocalMeasurements,
  LocalQuery,
  type LocalResult,
  LocalRivals,
  LocalSummary,
  LocalSummaryQuery,
  mapsInfo,
  type MapsMeasurement,
  mapsRivals,
  mapsStats,
  type AreaStats,
  type Band,
  type MapsStats,
} from '@crawlfoundry/contracts/documents'
import {
  documents,
  localResults,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleQuery } from './modules.ts'

// Grids over organic results and over Google Maps in one form. All figures come from the functions the
// browser counts with (contracts/area-figures.ts, contracts/maps-figures.ts).

type Body = AreaMeasurement | MapsMeasurement
type Stored = { id: DocumentId; version: number; body: Body }

async function open(tx: Tx, s: Scope, id: string): Promise<Stored | undefined> {
  const key = DocumentId.parse(id)
  const record =
    (await documents.find(tx, s, 'areaMeasurement', key)) ??
    (await documents.find(tx, s, 'mapsMeasurement', key))
  if (record?.body.kind !== 'areaMeasurement' && record?.body.kind !== 'mapsMeasurement')
    return undefined
  return { id: key, version: record.version, body: record.body }
}

function head({ id, version, body }: Stored): LocalMeasurementHead {
  const { phrase, market, observedAt, center, radiusM, depth } = body
  return {
    id,
    version,
    surface: body.kind === 'mapsMeasurement' ? 'maps' : 'organic',
    market: market.market,
    language: market.language,
    location: market.location,
    device: market.device,
    business: body.kind === 'mapsMeasurement' ? body.business : null,
    ...{ phrase, observedAt, center, radiusM, depth },
  }
}

const areaFigures = (stats: AreaStats): LocalFigures => ({
  planned: stats.planned,
  measured: stats.planned - stats.missing,
  found: stats.points.filter((point) => point.rank !== null).length,
  top3: stats.top3,
  top10: stats.top10,
  average: stats.average,
})
const mapsFigures = ({ planned, measured, found, top3, top10, average }: MapsStats): LocalFigures => ({
  ...{ planned, measured, found, top3, top10, average },
})

// The view of one domain or listing, the own one without a key.
function view(body: Body, band: Band, key?: string) {
  if (body.kind === 'areaMeasurement') {
    const name = key ?? body.domain
    const stats = areaStats(areaInfo(body), name, band, body)
    if (!stats) throw new Error('missing area figures')
    const points = stats.points.map(({ index, lat, lon, metres, checked, rank, url }) => ({
      ...{ index, lat, lon, metres, rank, url },
      checked: checked || null,
    }))
    const subject = { key: name, name, own: name === body.domain }
    return { subject, figures: areaFigures(stats), points }
  }
  const { business } = body
  const own = listingKey(business)
  const place = body.places.find((other) => listingKey(other) === key)
  const other = key !== undefined && key !== own
  if (other && !place) throw new Fault('not_found')
  const stats = mapsStats(mapsInfo(body), band, other && place ? { place, body } : undefined)
  const points = stats.points.map(({ index, lat, lon, metres, checked, rank }) => ({
    ...{ index, lat, lon, metres, checked, rank },
    url: null,
  }))
  const name = other ? (place?.name ?? key) : business.name
  return {
    subject: { key: other ? key : (own ?? business.id), name, own: !other },
    figures: mapsFigures(stats),
    points,
  }
}

// What a visitor sees first at one point.
function resultsAt(body: Body, index: number, most: number): LocalResult[] {
  if (body.kind === 'mapsMeasurement')
    return listedAt(body, index)
      .slice(0, most)
      .map((place, i) => ({
        rank: i + 1,
        key: listingKey(place),
        url: null,
        ...{ name: place.name, category: place.category, rating: place.rating, reviews: place.reviews },
      }))
  return (body.points[index]?.urls ?? []).slice(0, most).map((url, i) => {
    const host = new URL(url).hostname
    return { rank: i + 1, key: host, name: host, url, category: null, rating: null, reviews: null }
  })
}

// One grid with the figures of one domain or listing, and its points.
export function readLocalMeasurement(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LocalQuery,
) {
  const { id, subject: key, band, results } = LocalQuery.parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalMeasurement, async (tx, s) => {
    const stored = await open(tx, s, id)
    if (!stored) return undefined
    const { subject, figures, points } = view(stored.body, band, key)
    return {
      workspaceId: s.site,
      measurement: head(stored),
      subject,
      figures,
      points: points.map((point) => ({
        ...point,
        results: results ? resultsAt(stored.body, point.index, results) : [],
      })),
    }
  })
}

export function readLocalRivals(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: Pick<LocalQuery, 'id' | 'band'>,
) {
  const { id, band } = LocalQuery.pick({ id: true, band: true }).parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalRivals, async (tx, s) => {
    const stored = await open(tx, s, id)
    if (!stored) return undefined
    const { body } = stored
    const keys =
      body.kind === 'areaMeasurement'
        ? extractedCompetitors(body)
        : mapsRivals(mapsInfo(body), body).map((rival) => rival.key)
    const read = (key?: string) => {
      const { subject, figures } = view(body, band, key)
      return { ...subject, figures }
    }
    return {
      workspaceId: s.site,
      measurement: head(stored),
      own: read(),
      rivals: keys.map((key) => ({
        ...read(key),
        declared: body.kind === 'areaMeasurement' && body.rivals.includes(key),
      })),
    }
  })
}

function compared(now: Body, before: Body, band: Band, key?: string) {
  if (now.kind === 'areaMeasurement' && before.kind === 'areaMeasurement') {
    const domain = key ?? now.domain
    const found = compareAreaMeasurements(areaInfo(now), areaInfo(before), domain, band, now, before)
    return (
      found && {
        top3: found.top3,
        top10: found.top10,
        average: {
          matched: found.average.matched,
          current: found.average.currentAvg,
          previous: found.average.previousAvg,
        },
        rows: found.rows.map((row) => ({
          ...{ index: row.index, delta: row.delta, status: row.status },
          current: { checked: row.currentChecked || null, rank: row.currentRank },
          previous: { checked: row.previousChecked || null, rank: row.previousRank },
        })),
      }
    )
  }
  if (now.kind !== 'mapsMeasurement' || before.kind !== 'mapsMeasurement') return null
  const own = listingKey(now.business)
  const place = now.places.find((other) => listingKey(other) === key)
  const stats = (body: MapsMeasurement) =>
    mapsStats(
      mapsInfo(body),
      band,
      key !== undefined && key !== own && place ? { place, body } : undefined,
    )
  const found = compareMaps(mapsInfo(now), mapsInfo(before), stats(now), stats(before))
  return (
    found && {
      ...found,
      rows: found.rows.map(({ index, delta, status, current, previous }) => ({
        ...{ index, delta, status },
        current: { checked: current.checked, rank: current.rank },
        previous: { checked: previous.checked, rank: previous.rank },
      })),
    }
  )
}

// Two measurements of one series, point by point.
export function compareLocal(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LocalComparisonQuery,
) {
  const query = LocalComparisonQuery.parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalComparison, async (tx, s) => {
    const now = await open(tx, s, query.id)
    if (!now) return undefined
    const { subject, points } = view(now.body, query.band, query.subject)
    const earlier = query.base ?? (await localResults.before(tx, s, now.id))
    const base = earlier ? await open(tx, s, earlier) : undefined
    if (query.base && !base) throw new Fault('not_found')
    const answer = { workspaceId: s.site, measurement: head(now), subject }
    if (!base) {
      const none = { eligible: 0, current: 0, previous: 0 }
      return {
        ...answer,
        base: null,
        top3: none,
        top10: none,
        average: { matched: 0, current: null, previous: null },
        points: [],
      }
    }
    const found = compared(now.body, base.body, query.band, query.subject)
    // Another keyword, device, grid or place has nothing to compare.
    if (!found || base.body.observedAt >= now.body.observedAt)
      throw new Fault('invalid_request', { fields: [{ path: 'base', issue: 'not_comparable' }] })
    const pair = ({ eligible, currentHits, previousHits }: typeof found.top3) => ({
      eligible,
      current: currentHits,
      previous: previousHits,
    })
    const rows = new Map(found.rows.map(({ index, ...row }) => [index, row]))
    return {
      ...answer,
      base: { id: base.id, observedAt: base.body.observedAt },
      top3: pair(found.top3),
      top10: pair(found.top10),
      average: found.average,
      points: points.flatMap(({ index, lat, lon, metres }) => {
        const row = rows.get(index)
        return row ? [{ index, lat, lon, metres, ...row }] : []
      }),
    }
  })
}

// The course of every keyword, place and device within the days.
export function readLocalCourse(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LocalCourseQuery,
) {
  const query = LocalCourseQuery.parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalCourse, async (tx, s) => ({
    workspaceId: s.site,
    from: query.from,
    to: query.to,
    interval: query.interval,
    ...(await localResults.course(tx, s, query)),
  }))
}

export function listLocalMeasurements(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LocalListQuery,
) {
  const query = LocalListQuery.parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalMeasurements, async (tx, s) => ({
    workspaceId: s.site,
    ...(await localResults.list(tx, s, query)),
  }))
}
// How many stored measurements a connection may not see, or whether it is this one.
export function withheldLocalMeasurements(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  id: string | null = null,
) {
  return moduleQuery('keywords', db, actor, workspace, z.int(), (tx, s) =>
    localResults.withheld(tx, s, id),
  )
}

// All places at a glance.
export function readLocalSummary(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LocalSummaryQuery,
) {
  const query = LocalSummaryQuery.parse(input)
  return moduleQuery('keywords', db, actor, workspace, LocalSummary, async (tx, s) => ({
    workspaceId: s.site,
    from: query.from,
    to: query.to,
    ...(await localResults.summary(tx, s, query)),
  }))
}
