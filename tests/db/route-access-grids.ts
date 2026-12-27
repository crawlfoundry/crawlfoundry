import { randomUUID } from 'node:crypto'
import { areaFixture } from '../area-fixture.ts'
import { part, text, type Json } from './route-access-objects.ts'
import type { TestSystem } from '../setup.ts'

// A measured search on Google Maps, a grid nobody has measured yet and a saved measurement.
export async function gridObjects(
  t: TestSystem,
  post: (path: string, body: unknown) => Promise<Json>,
  at: number,
) {
  // A finished search on Google Maps. Its schedule is saved as usual, only the run is stored
  // directly, because every service that sells one is closed here.
  const maps = await post('site/documents/change-area-schedule', {
    action: 'save',
    config: {
      surface: 'maps',
      grid: 'point',
      place: { code: 1004234, name: 'Teststadt' },
      market: 'DE',
      language: 'de',
      engine: 'google',
      keywords: ['hochbeet'],
      devices: ['mobile'],
      depth: 20,
    },
    cadence: 'weekly',
    maximumRuns: 1,
    firstAt: null,
    capPerRunCents: null,
    capTotalCents: null,
  })
  const mapsScheduleId = text(part(maps.item).id)
  await t.admin.query(
    `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
       slot_at,accepted_at,maximum_cents,cost_cents,state,next_check,surface,found)
     SELECT id,workspace_id,organization_id,customer_id,epoch,$2,$3::bigint,$3::bigint,1,1,'ready',$3::bigint,'maps',
       '{"checked":0,"rank":null,"places":[]}' FROM jobs.area_schedule WHERE id=$1`,
    [mapsScheduleId, 'a'.repeat(64), at],
  )

  // A stored grid nobody has measured yet.
  const grid = await post('site/documents/change-area-schedule', {
    centerConfirmed: true,
    action: 'save',
    config: {
      ...{ location: 'Köln', market: 'DE', language: 'de', engine: 'google', depth: 10 },
      ...{ center: { lat: 50.9, lon: 6.9 }, radiusM: 1000, grid: '3x3' },
      ...{ keywords: ['hochbeet'], devices: ['mobile'] },
    },
    cadence: 'weekly',
    maximumRuns: 2,
    firstAt: null,
    capPerRunCents: null,
    capTotalCents: null,
  })
  const areaGridId = text(part(grid.item).id)
  const measurementId = randomUUID()
  await post('site/documents/save', {
    ...{ id: measurementId, title: 'Mitte', version: null, maximumCents: 0, body: areaFixture() },
  })
  return { mapsScheduleId, areaGridId, measurementId }
}
