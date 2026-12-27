// The list of towns (market_place.sql) on a real RLS database: one delivery per country,
// states and intervals, who may ask, and the order of the search.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { PlaceQuery, PlaceRow, PlaceService } from '@crawlfoundry/contracts/market-places'
import * as core from '@crawlfoundry/core/market-places'
import { providerHub, providerKey, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { marketPlaces, type Database, type Principal } from '@crawlfoundry/database'
import { freshAccount, loadPlaces, renewPlaces } from '@crawlfoundry/worker/places'
import { sql } from 'drizzle-orm'
import { setup, type TestSystem } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'

const town = (id: number, name: string, kind = 'City', label: string | null = null): PlaceRow => ({
  code: id,
  parent: null,
  name,
  kind,
  label,
})
const list = [
  town(1, 'Munich,Bavaria,Germany', 'City', 'München'),
  town(2, 'Dusseldorf,North Rhine-Westphalia,Germany', 'City', 'Düsseldorf'),
  town(3, 'Augsburg,Bavaria,Germany'),
  town(4, 'Augsburg,Bavaria,Germany', 'County'),
  // More towns than one answer holds carry the searched word in their region.
  ...Array.from({ length: 30 }, (_, i) => town(100 + i, `Aort ${i},Neustadt,Germany`)),
  town(200, 'Neustadt,Germany', 'State'),
  town(201, 'Neustadt,Neustadt,Germany'),
]
const yes = () => true
const findPlaces = (
  db: Database,
  who: Principal,
  site: WorkspaceId,
  query: PlaceQuery,
  hasAccount: core.HasAccount = yes,
) => core.findPlaces(db, who, site, query, hasAccount)
const requestPlaces = (
  db: Database,
  who: Principal,
  site: WorkspaceId,
  query: Pick<PlaceQuery, 'market'>,
  hasAccount: core.HasAccount = yes,
) => core.requestPlaces(db, who, site, query, hasAccount)
const queued = async (t: TestSystem) =>
  (
    await t.admin.query<{ data: { market: string; services: string[] } }>(
      "SELECT data FROM pgboss.job WHERE name='market-places-v1' ORDER BY created_on",
    )
  ).rows.map((row) => row.data)
const states = async (t: TestSystem) =>
  Object.fromEntries(
    (
      await t.admin.query<{ service: PlaceService; state: string; reason: string | null }>(
        "SELECT service,state,reason FROM data.market_place_load WHERE country='DE'",
      )
    ).rows.map((row) => [row.service, row.reason ?? row.state]),
  )
const age = (t: TestSystem, column: string, ms: number) =>
  t.admin.query(`UPDATE data.market_place_load SET ${column}=${column}-$1`, [ms])
const account = {
  config: { dataforseo: { login: 'test@example.org', password: 'test' } },
  simulated: false,
}
const answer = (rows: PlaceRow[]) =>
  JSON.stringify({
    status_code: 20000,
    cost: 0,
    tasks: [
      {
        status_code: 20000,
        cost: 0,
        result: rows.map((row) => ({
          location_code: row.code,
          location_name: row.name,
          location_code_parent: null,
          country_iso_code: 'DE',
          location_type: row.kind,
        })),
      },
    ],
  })

await test('one delivery loads both services and a retry skips what is stored', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const before = await findPlaces(t.app, owner, a, { market: 'DE', for: 'results' })
    assert.deepEqual([before.lists.results.state, before.canLoad], ['none', true])
    assert.equal((await queued(t)).length, 0, 'reading writes nothing')

    const [first, second] = await Promise.all([
      requestPlaces(t.app, owner, a, { market: 'DE' }),
      requestPlaces(t.app, owner, a, { market: 'DE' }),
    ])
    assert.equal(first.lists.results.state, 'requested')
    assert.equal(second.lists.volume.state, 'requested')
    assert.deepEqual(await queued(t), [{ v: 1, market: 'DE', services: ['results', 'volume'] }])

    const data = { v: 1, market: 'DE', services: ['results', 'volume'] }
    const asked: string[] = []
    let broken = true
    const run = (attempt: number) =>
      loadPlaces(
        worker,
        () => account,
        new AbortController().signal,
        { id: randomUUID(), attempt, data },
        (request) => {
          asked.push(request.url)
          return Promise.resolve(broken && request.url.includes('google_ads') ? '<html>' : answer(list))
        },
      )
    await assert.rejects(run(0), /Retry later/)
    assert.deepEqual(await states(t), { results: 'ready', volume: 'requested' })
    broken = false
    await run(1)
    assert.deepEqual(await states(t), { results: 'ready', volume: 'ready' })
    assert.equal(asked.filter((url) => url.includes('serp/google')).length, 1)

    const find = async (q: string, service: PlaceService = 'results') =>
      (await findPlaces(t.app, owner, a, { market: 'DE', for: service, q })).places
    for (const q of ['münchen', 'MÜNCHEN', 'munich', 'muenchen'])
      assert.equal((await find(q))[0]?.code, 1, q)
    for (const q of ['düsseldorf', 'duesseldorf', 'Dusseldorf'])
      assert.equal((await find(q))[0]?.code, 2, q)
    assert.deepEqual(
      (await find('Augsburg')).map((p) => p.kind),
      ['City', 'County'],
    )
    const hits = await find('neustadt')
    assert.equal(hits.length, 20)
    assert.deepEqual(
      hits.slice(0, 2).map((p) => p.code),
      [201, 200],
    )
    assert.deepEqual(await find('%'), [])
    assert.deepEqual(
      (await findPlaces(t.app, owner, a, { market: 'AT', for: 'results', q: 'M' })).places,
      [],
    )
  } finally {
    await worker.close()
  }
})

await test('a failure keeps the older list and names the earliest next attempt', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    const data = { v: 1, market: 'DE', services: ['results', 'volume'] }
    const run = (rows: PlaceRow[] | undefined, attempt = 0) =>
      loadPlaces(
        worker,
        () => (rows ? account : undefined),
        new AbortController().signal,
        { id: randomUUID(), attempt, data },
        () => Promise.resolve(answer(rows ?? [])),
      )
    const request = () => requestPlaces(t.app, owner, a, { market: 'DE' })
    await request()
    await run(list)
    await request()
    assert.equal((await queued(t)).length, 1, 'a fresh list is not loaded again')
    await age(t, 'loaded_at', 29 * 86400000)
    await renewPlaces(worker, () => account)
    assert.equal((await queued(t)).length, 1)
    await age(t, 'loaded_at', 86400000)
    await renewPlaces(worker, () => account)
    await renewPlaces(worker, () => account)
    assert.equal((await queued(t)).length, 2)

    // Less than half of the towns is an error of the source and changes nothing.
    await run(list.slice(0, 5))
    assert.deepEqual(await states(t), { results: 'incomplete', volume: 'incomplete' })
    const failed = await findPlaces(t.app, owner, a, { market: 'DE', for: 'results', q: 'Neustadt' })
    assert.equal(failed.places.length, 20)
    assert.equal(failed.lists.results.usable, true)
    assert.ok((failed.lists.results.retryAt ?? 0) > Date.now())
    await request()
    assert.equal((await queued(t)).length, 2, 'not before five minutes')
    await age(t, 'attempted_at', 300000)
    await renewPlaces(worker, () => account)
    assert.equal((await queued(t)).length, 2, 'the worker waits a day')
    await request()
    assert.equal((await queued(t)).length, 3)

    // Without an account nothing is asked, and nobody hears of a refusal that never was.
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const mails = async () =>
      (await t.admin.query("SELECT FROM pgboss.job WHERE name='mail-v1'")).rowCount
    await assert.rejects(run(undefined), /Retry later/)
    await run(undefined, 9)
    assert.deepEqual(await states(t), { results: 'unavailable', volume: 'unavailable' })
    assert.equal(await mails(), 0)
    await age(t, 'attempted_at', 86400000)
    await renewPlaces(worker, () => undefined)
    assert.equal((await queued(t)).length, 3, 'nothing is renewed without an account')
    // A late report never replaces a result.
    await age(t, 'attempted_at', 300000)
    await request()
    await run(list)
    assert.equal(await marketPlaces.fail(worker, 'DE', 'results', 'unavailable'), false)
    assert.deepEqual(await states(t), { results: 'ready', volume: 'ready' })

    // A newer list without a town retires it. Its row stays readable.
    await age(t, 'loaded_at', 30 * 86400000)
    await request()
    await run(list.slice(1))
    const gone = await findPlaces(t.app, owner, a, { market: 'DE', for: 'results', q: 'München' })
    assert.equal(gone.places.length, 0)
    const { rows } = await t.admin.query(
      'SELECT retired_at IS NOT NULL AS retired FROM data.market_place WHERE code=1',
    )
    assert.deepEqual(rows, [{ retired: true }])

    // A delivery that never reported back counts as failed after 15 minutes.
    await age(t, 'loaded_at', 30 * 86400000)
    await request()
    await age(t, 'requested_at', 900000)
    const lost = await findPlaces(t.app, owner, a, { market: 'DE', for: 'results' })
    assert.deepEqual([lost.lists.results.state, lost.lists.results.retryAt], ['failed', null])
  } finally {
    await worker.close()
  }
})

await test('only people who may edit the website ask for a list, Connect receives none', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const ask = (site: typeof a, who = owner) => requestPlaces(t.app, who, site, { market: 'DE' })
  assert.notEqual(await code(() => ask(a, other)), 'ok')
  const worker = await t.worker()
  try {
    // The worker only renews what somebody asked for once.
    await assert.rejects(worker.process((tx) => marketPlaces.request(tx, worker.queue, 'DE')))
    // The web server may neither store a list nor report a failure, not even with a person.
    for (const statement of [
      sql`SELECT data.load_places('DE','results','2026-12-01',${JSON.stringify(list)}::jsonb,1)`,
      sql`SELECT data.fail_places('DE','results','account')`,
      sql`SELECT data.place_notice('DE','account')`,
      sql`INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
        VALUES(9,'DE','Town','City','town',true,true,'2026-12-01')`,
      sql`INSERT INTO data.market_place_load(country,service,state,requested_at)
        VALUES('DE','results','requested',1)`,
    ])
      assert.equal(await code(() => t.app.write(owner, (tx) => tx.execute(statement))), 'forbidden')
  } finally {
    await worker.close()
  }
  const stopped = { ...t.app, marketService: 'configured' as const }
  assert.equal(await code(() => requestPlaces(stopped, owner, a, { market: 'DE' })), 'service_stopped')
  assert.equal(
    (await findPlaces(stopped, owner, a, { market: 'DE', for: 'results' })).service,
    'stopped',
  )
  const bare = await requestPlaces(t.app, owner, a, { market: 'DE' }, () => false)
  assert.deepEqual([bare.blocked, bare.canLoad, bare.lists.results.state], ['account', false, 'none'])
  const reading = await findPlaces(t.app, reader, a, { market: 'DE', for: 'results' })
  assert.equal(reading.blocked, 'permission')
  await t.admin.query("INSERT INTO app.supply_setting VALUES('data','connect',1,'test',1)")
  const page = await ask(b)
  assert.deepEqual([page.blocked, page.canLoad, page.lists.results.state], ['connect', false, 'none'])
  assert.deepEqual(await queued(t), [])
})

await test('an account saved after the start of the worker loads the list at once', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const worker = await t.worker()
  try {
    const known = providerHub(worker, { providerKey: providerKey(key) })
    await known.refresh()
    assert.equal(known.checkAccount(), undefined)
    const saved = await providerSettingsService(t.app, key, providerHub(t.app, key), modelProbe).save(
      owner,
      {
        kind: 'dataforseo',
        version: 0,
        secret: randomUUID(),
        settings: {
          login: 'test@studio.example',
          eurPerUsd: '1',
          keywords: true,
          domainRows: 100,
          linkRows: 100,
          aiSearch: false,
          dailyLimitCents: 500,
          monthlyLimitCents: 1000,
        },
      },
    )
    assert.ok(saved.ok)
    await requestPlaces(t.app, owner, a, { market: 'DE' })
    await loadPlaces(
      worker,
      freshAccount(known),
      new AbortController().signal,
      { id: randomUUID(), attempt: 0, data: { v: 1, market: 'DE', services: ['results', 'volume'] } },
      () => Promise.resolve(answer(list)),
    )
    assert.deepEqual(await states(t), { results: 'ready', volume: 'ready' })
  } finally {
    await worker.close()
  }
})
