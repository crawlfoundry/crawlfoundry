import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import {
  AreaScheduleResult,
  buildAreaPoints,
  gridPointCount,
  type AreaGridConfig,
  type AreaMeasurement,
  type MapsMeasurement,
} from '@crawlfoundry/contracts/documents'
import type { Local } from '../tools/local.ts'
import { featureClient, ok } from './features.ts'
import { mapsFixture, ownPlace, rivalPlace } from './maps-fixture.ts'
import { storeMaps } from './maps-store.ts'

export const day = 86_400_000
const market = { market: 'DE', language: 'de', engine: 'google' } as const
export const altona = { center: { lat: 53.55, lon: 9.935 }, radiusM: 2500, grid: '5x5' } as const
const altonaName = 'Hamburg-Altona'

// A position for each point. The later the seed, the better the ranking, by a place at a time.
export const ranksOf =
  (seed: number, limit = 10) =>
  (index: number) => {
    const value = ((index * 7) % (limit + 4)) + 2 - Math.floor((seed + (index % 3)) / 2)
    return value > limit ? null : Math.max(1, value)
  }

type WebOptions = {
  spot?: Pick<AreaGridConfig, 'center' | 'radiusM' | 'grid'>
  location?: string
  device?: 'mobile' | 'desktop'
  depth?: AreaMeasurement['depth']
  gaps?: readonly number[]
}
export function webGrid(
  phrase: string,
  observedAt: number,
  rank: (index: number) => number | null,
  options: WebOptions = {},
): AreaMeasurement {
  const { spot = altona, location = altonaName, device = 'mobile', depth = 10, gaps = [] } = options
  return {
    ...{ kind: 'areaMeasurement', domain: 'garten.example', rivals: ['beet.example'], phrase },
    market: { ...market, device, location },
    ...{ observedAt, source: 'Local Tracking', sourceVersion: '1', depth },
    ...{ center: spot.center, radiusM: spot.radiusM },
    points: buildAreaPoints(spot.center, spot.radiusM, spot.grid).map((point, index) => ({
      ...point,
      urls: gaps.includes(index) ? null : resultsOf(rank(index), depth),
    })),
  }
}
// The own page at its rank, a rival right behind it and others around them.
export const resultsOf = (rank: number | null, depth = 10) =>
  Array.from({ length: depth }, (_, n) =>
    n + 1 === rank
      ? 'https://garten.example/pflanzen/'
      : n === (rank === null ? 0 : rank)
        ? 'https://beet.example/'
        : `https://seite-${n + 1}.example/ergebnis`,
  )

export type Business = { id: string; cid: string | null; placeId: string | null; name: string }
export function mapsGrid(
  phrase: string,
  observedAt: number,
  rank: (index: number) => number | null,
  business: Business,
  spot: Pick<AreaGridConfig, 'center' | 'radiusM' | 'grid'> = altona,
): MapsMeasurement {
  const base = mapsFixture(observedAt)
  return {
    ...base,
    ...{ phrase, places: [ownPlace, rivalPlace] },
    ...{ center: spot.center, radiusM: spot.radiusM, grid: spot.grid },
    business: { ...base.business, ...business } as MapsMeasurement['business'],
    market: { ...base.market, location: altonaName },
    points: buildAreaPoints(spot.center, spot.radiusM, spot.grid).map((point, index) => ({
      ...point,
      result: { checked: 20, rank: rank(index), places: rank(index) === 1 ? [0, 1] : [1] },
    })),
  }
}

// Stored grids, measurements and runs, as the server and the worker leave them behind.
export async function localRecords(site: Local) {
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const owner = await featureClient(site, 'owner')

  async function keep(body: AreaMeasurement) {
    const id = randomUUID()
    const save = { id, version: null, maximumCents: 0, title: body.market.location, body }
    await ok(await owner.call('documents/save', save))
    return id
  }
  async function keepMaps(bodies: MapsMeasurement[]) {
    await storeMaps(site.urls, site.fixture.a, bodies)
    const { rows } = await admin.query<{ id: string; phrase: string; at: string }>(
      `SELECT id,body->>'phrase' AS phrase,body->>'observedAt' AS at FROM data.document WHERE kind='mapsMeasurement'`,
    )
    return bodies.map(({ phrase, observedAt }) => {
      const row = rows.find((entry) => entry.phrase === phrase && Number(entry.at) === observedAt)
      assert.ok(row)
      return row.id
    })
  }
  async function grid(config: object = {}, cadence = 'weekly') {
    const { item } = AreaScheduleResult.parse(
      await ok(
        await owner.call('documents/change-area-schedule', {
          ...{ action: 'save', centerConfirmed: true, cadence, maximumRuns: 12, firstAt: null },
          ...{ capPerRunCents: null, capTotalCents: null },
          config: {
            ...{ location: altonaName, ...market, ...altona, depth: 10 },
            ...{ keywords: ['gartencenter'], devices: ['mobile'], ...config },
          },
        }),
      ),
    )
    assert.ok(item && item.config.grid !== 'point')
    return item
  }
  // Without a purchase, as if it had been confirmed before.
  const activate = (id: string, nextAt: number) =>
    admin.query(`UPDATE jobs.area_schedule SET state='active',next_at=$2,first_at=$2 WHERE id=$1`, [
      id,
      nextAt,
    ])
  // One purchase of a part of a grid, as jobs.area_measure() stores it.
  async function part(id: string, keywords: string[], state = 'complete') {
    const points = gridPointCount(altona.grid)
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO jobs.area_schedule(workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
         config,points_count,units_per_run,cadence,maximum_runs,source,created_at,updated_at,state,admitted)
       SELECT workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
         config||jsonb_build_object('keywords',$2::jsonb),points_count,$3,cadence,1,id,$4,$4,$5,1
       FROM jobs.area_schedule WHERE id=$1 RETURNING id`,
      [id, JSON.stringify(keywords), keywords.length * points, Date.now(), state],
    )
    return rows[0]!.id
  }
  type Run = {
    state?: string
    at?: number
    documents?: string[]
    // Checks that are settled, and the answers of the batch on its way.
    done?: number
    polled?: unknown[]
    cents?: number
  }
  async function run(schedule: string, options: Run = {}) {
    const { state = 'ready', at = Date.now(), documents = [], done = 0, polled = [] } = options
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,slot_at,
         accepted_at,maximum_cents,cost_cents,state,next_check,surface,documents,position_index,sent_index,polled,settled_at)
       SELECT id,workspace_id,organization_id,customer_id,epoch,$2,$3::bigint,$3::bigint,50,
         CASE WHEN $4='running' THEN NULL ELSE $8::int END,$4,$3::bigint,coalesce(config->>'surface','organic'),
         $5::uuid[],$6::int,$6::int,$7::jsonb,CASE WHEN $4='running' THEN NULL ELSE $3::bigint+60000 END
       FROM jobs.area_schedule WHERE id=$1 RETURNING id`,
      [
        schedule,
        'a'.repeat(64),
        at,
        state,
        documents,
        done,
        JSON.stringify(polled),
        options.cents ?? 31,
      ],
    )
    return rows[0]!.id
  }
  const settle = (id: string, documents: string[], cents = 31) =>
    admin.query(
      `UPDATE jobs.area_run SET state='ready',cost_cents=$3,polled='[]',position_index=$4,sent_index=$4,
         documents=$2,settled_at=$5 WHERE id=$1`,
      [id, documents, cents, documents.length * gridPointCount(altona.grid), Date.now()],
    )
  const balance = (cents: number) =>
    admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
      site.fixture.org,
      cents,
    ])
  async function business(place: typeof ownPlace = ownPlace): Promise<Business> {
    const { cid, placeId, name, address, position } = place
    const saved = await ok(
      await owner.call('keywords/businesses', {
        ...{ action: 'save', cid, placeId, name, address, position },
      }),
    )
    const item = (saved as { items: Business[] }).items.find((entry) => entry.cid === cid)
    assert.ok(item)
    return { id: item.id, cid, placeId, name }
  }
  // A term of the keyword database, tracked in the rankings or in a list, with its volume.
  async function keyword(phrase: string, { tracked = false, list = '', volume = 0 } = {}) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,source,market,language,device,location,engine,lists,
         tracked,created_at,updated_at)
       VALUES($1,gen_random_uuid(),$2,$2,'manual','DE','de','mobile','','google',$3,$4,$5,$5) RETURNING id`,
      [site.fixture.a, phrase, list ? [list] : [], tracked, Date.now()],
    )
    if (volume)
      await admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
         VALUES($1,$2,'metrics',$3,'file',$4)`,
        [site.fixture.a, rows[0]!.id, Date.now(), JSON.stringify({ volume })],
      )
  }
  return {
    ...{ keyword, admin, owner, keep, keepMaps, grid, activate, part, run, settle, balance, business },
    [Symbol.asyncDispose]: () => admin.end(),
  }
}
