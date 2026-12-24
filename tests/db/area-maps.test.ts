// Google Maps in the local grid: the followed place, the price, the run and the search.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AreaGridConfig,
  BusinessSearchConfig,
  type LocalBusinessCommand,
} from '@crawlfoundry/contracts/documents'
import { mapsUnitUsd } from '../../packages/core/src/area-price.ts'
import { changeBusiness, lastAreaRun, readBusinesses } from '@crawlfoundry/core/local-businesses'
import { activate, areaSpending, listing, selfhost, single } from './area-run-fixture.ts'

type Installation = Awaited<ReturnType<typeof selfhost>>
const own: LocalBusinessCommand = {
  action: 'save',
  cid: '1001',
  placeId: null,
  name: 'Own shop',
  address: null,
  position: { lat: 52.51, lon: 13.4 },
}
async function follow(t: Installation) {
  const page = await changeBusiness(t.app, t.owner, t.a, own)
  const [item] = page.items
  assert.ok(item)
  return item
}
const measured = ({ id, cid, placeId, name }: Awaited<ReturnType<typeof follow>>) =>
  AreaGridConfig.parse({
    ...single,
    depth: 20,
    surface: 'maps',
    business: { id, cid, placeId, name },
  })

await test('the database charges the same price for a Maps point as the preview', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { rows } = await t.admin.query<{ usd: string }>(
    `SELECT jobs.area_unit_usd('{"surface":"maps","depth":20}','{"serp20":"0.0011"}')::text AS usd`,
  )
  assert.equal(rows[0]?.usd, mapsUnitUsd)
})

await test('a place keeps its ID through a new name and cannot be removed while it is measured', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const item = await follow(t)
  const renamed = await changeBusiness(t.app, t.owner, t.a, { ...own, name: 'New name' })
  assert.deepEqual(
    renamed.items.map((row) => [row.id, row.name, row.version]),
    [[item.id, 'New name', 2]],
  )
  await t.start(measured(item), 1)
  const remove = { action: 'remove', id: item.id, version: 2 } as const
  await assert.rejects(changeBusiness(t.app, t.owner, t.a, remove), { code: 'conflict' })
  // Another website sees nothing of it, a reader changes nothing.
  assert.deepEqual((await readBusinesses(t.app, t.owner, t.b)).items, [])
  await assert.rejects(changeBusiness(t.app, t.owner, t.b, remove), { code: 'not_found' })
  await assert.rejects(changeBusiness(t.app, t.reader, t.a, own), { code: 'forbidden' })
  await assert.rejects(async () => changeBusiness(t.app, t.apiKey.identity, t.a, own), {
    code: 'forbidden',
  })
})

await test('a renamed place can still be planned, and a phrase with a command never gets a price', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const config = measured(await follow(t))
  await changeBusiness(t.app, t.owner, t.a, { ...own, name: 'New name' })
  // The form still holds the former name. Preview and approval both use the stored one.
  const id = await activate(t.service, t.owner, t.a, config, { maximumRuns: 1 })
  assert.equal((await t.plan(id)).state, 'active')
  const plans = (await t.service.list(t.owner, t.a, 1)).items
  assert.deepEqual(
    plans.map((row) => row.config.business?.name),
    ['New name'],
  )
  const terms = { cadence: 'weekly', maximumRuns: 1, firstAt: null } as const
  for (const surface of [config, single])
    await assert.rejects(
      async () =>
        t.service.preview(t.owner, t.a, {
          config: { ...surface, keywords: ['site:example.org'] },
          ...terms,
        }),
      { code: 'invalid_request' },
    )
})

await test('plans of a former installation or customer no longer hold a place', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const item = await follow(t)
  const remove = { action: 'remove', id: item.id, version: item.version } as const
  const removable = () => changeBusiness(t.app, t.owner, t.a, remove)
  t.supplier.ready = true
  const id = await t.start(measured(item), 2)
  await t.tick(3)
  await t.change('pause', id)
  assert.equal((await t.plan(id)).admitted, 1)
  await assert.rejects(removable(), { code: 'conflict' })
  await t.admin.query('UPDATE jobs.area_schedule SET epoch=gen_random_uuid() WHERE id=$1', [id])
  // A draft of the former customer.
  await t.service.change(t.owner, t.a, {
    action: 'save',
    config: measured(item),
    cadence: 'weekly',
    maximumRuns: 1,
    firstAt: null,
    capPerRunCents: null,
    capTotalCents: null,
  })
  await assert.rejects(removable(), { code: 'conflict' })
  await t.admin.query("UPDATE jobs.area_schedule SET customer_id=gen_random_uuid() WHERE state='draft'")
  assert.deepEqual((await removable()).items, [])
})

await test('a Maps run stores its listings, and an empty point counts as measured', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const item = await follow(t)
  // The first point lists the place second, the next one and the last one list nobody.
  Object.assign(t.supplier, {
    ready: true,
    found: 8,
    listings: (place: number) =>
      place === 1 ? [] : [listing(1, { cid: '5' }), listing(2, { cid: '1001' })],
  })
  const id = await t.start(measured(item), 1)
  await t.tick(3)
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.run(id), [
    { state: 'ready', cost: 1, maximum: 1, documents: 1, usd: '0.0054' },
  ])
  const { rows } = await t.admin.query<{ body: { points: { result: unknown }[] } }>(
    "SELECT body FROM data.document WHERE kind='mapsMeasurement'",
  )
  const results = rows[0]?.body.points.map((point) => point.result)
  assert.deepEqual(results?.slice(0, 2), [
    { checked: 2, rank: 2, places: [0, 1] },
    { checked: 0, rank: null, places: [] },
  ])
  // The supplier ends an empty search as 40102. That is a result and no failed point.
  assert.deepEqual(results?.at(-1), { checked: 0, rank: null, places: [] })
  const report = await lastAreaRun(t.app, t.owner, t.a, id)
  assert.deepEqual([report.state, report.reason, report.chargedUsd], ['ready', null, '0.0054'])
  await assert.rejects(lastAreaRun(t.app, t.owner, t.b, id), { code: 'not_found' })
  await assert.rejects(lastAreaRun(t.app, t.reader, t.a, id), { code: 'forbidden' })
})

await test('a search buys one lookup, proposes listings and is no schedule', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const search = BusinessSearchConfig.parse({
    surface: 'maps',
    grid: 'point',
    place: { code: 1, name: 'Berlin' },
    market: 'DE',
    language: 'de',
    engine: 'google',
    keywords: ['garden'],
    devices: ['mobile'],
    depth: 20,
  })
  const plan = { config: search, cadence: 'weekly', maximumRuns: 1, firstAt: null } as const
  const caps = { capPerRunCents: null, capTotalCents: null }
  // Only a town of the stored list can be searched.
  const unknown = await t.service.change(t.owner, t.a, { action: 'save', ...plan, ...caps }).then(
    (result) => result.item,
    () => null,
  )
  assert.equal(unknown, null)
  await t.admin.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     VALUES(1,'DE','Berlin,Berlin,Germany','City','berlin',true,true,'2026-12-01')`,
  )
  await t.start(search, 1)
  // The same search under way is never bought twice, whatever its spelling or label.
  const again = { ...search, keywords: ['Garden'], place: { code: 1, name: 'Berlin, Germany' } }
  await assert.rejects(t.start(again, 1), { code: 'conflict' })
  await t.tick()
  await assert.rejects(t.start(again, 1), { code: 'conflict' })
  t.supplier.ready = true
  await t.tick(3)
  assert.equal(t.supplier.posts, 1)
  assert.equal((await t.service.list(t.owner, t.a, 1)).total, 0)
  const page = await readBusinesses(t.app, t.owner, t.a)
  assert.deepEqual(page.items, [])
  assert.deepEqual(
    page.searches.map((row) => [row.run.state, row.place, row.places.map((place) => place.cid)]),
    [['ready', 'Berlin', ['1001', '1002']]],
  )
  // Bought by hand, so the report names the person and no schedule.
  const { rows } = await areaSpending(t)
  assert.deepEqual(
    rows.map((row) => row.tool),
    ['area'],
  )
  assert.ok(rows[0]?.trigger && rows[0].trigger.by !== 'schedule')
  // Searches cost money, so a reader does not see them.
  assert.deepEqual((await readBusinesses(t.app, t.reader, t.a)).searches, [])
})

await test('a plan of organic rankings never buys Google Maps without a new approval', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const item = await follow(t)
  const id = await t.start()
  await t.change('pause', id)
  const paused = await t.plan(id)
  const { item: changed } = await t.service.change(t.owner, t.a, {
    action: 'save',
    id,
    version: paused.version,
    config: measured(item),
    cadence: 'daily',
    maximumRuns: 1,
    firstAt: null,
    capPerRunCents: null,
    capTotalCents: null,
  })
  assert.equal(changed?.state, 'draft')
  await t.tick(3)
  assert.equal(t.supplier.posts, 0)
})
