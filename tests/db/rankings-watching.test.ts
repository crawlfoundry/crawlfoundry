// Who watches a keyword decides what a running paid schedule spends. A program needs the right to buy
// for that, never exceeds the limit a person confirmed and always hears what the next run costs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { Cents } from '@crawlfoundry/contracts/access'
import type { AgentArea, AgentRight } from '@crawlfoundry/contracts/agent/common'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import type { Watching } from '@crawlfoundry/contracts/agent/rankings'
import { automationService, digest, importKeywords, modifyKeywords } from '@crawlfoundry/core'
import { processAutomationDelivery } from '@crawlfoundry/core/worker'
import { bind, listScopes, type Database, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, type AgentServer, type Program, type Reply } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup, type TestSystem } from '../setup.ts'
import { keywords } from './rankings-fixture.ts'

const day = 86400000
// A program in the middle of a call, as the register of capabilities announces it.
const programOf = (
  { token, channel, address }: Program,
  area: AgentArea,
  right: AgentRight,
): Principal => ({
  ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
  ...{ area, right },
})
const refused = ({ status, body }: Reply) => ({ status, error: body.error, watching: body.watching })
const answer = ({ status, body, text }: Reply) => {
  assert.equal(status, 200, text)
  return body.data as Watching & { ids: string[]; changed: number; note: string | null }
}

// One website with two watched keywords, one saved keyword and a schedule for all watched ones.
async function world(t: TestSystem, server: AgentServer, worker: Database, capPerRunCents: number) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [org])
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const person = { ...owner, expectedAccess: scope.stamp }
  const add = (phrases: string[], tracked: boolean) =>
    importKeywords(t.app, person, a, {
      ...keywords(phrases.map((phrase) => ({ phrase, topic: null }))),
      ...{ tracked, list: null },
    })
  const { ids: watched } = await add(['rosen', 'hecke'], true)
  const { ids: saved } = await add(['zaun'], false)
  const start = new Date(Date.now() + day).toISOString().slice(0, 10)
  const rates = exampleRates({ validUntil: Date.now() + 9 * day })
  const service = automationService(t.app, () => rates)
  const schedule = await service.createSchedule(person, a, {
    name: 'Rankings täglich',
    toolKind: 'tracking',
    scope: { kind: 'tracking', filter: 'all', depth: 10, protect: true },
    rhythm: {
      frequency: 'daily',
      timezone: 'UTC',
      startDate: start,
      endDate: start,
      timeOfDay: '08:00',
    },
    capPerRunCents: Cents.parse(capPerRunCents),
    capPerMonthCents: Cents.parse(1000),
  })
  const slotAt = schedule.nextRunAt
  assert.ok(slotAt)
  const run = () =>
    processAutomationDelivery(
      worker,
      {
        ...{ v: 1, scheduleId: schedule.id, slotAt, toolKind: schedule.toolKind },
        estimatedRunCents: schedule.estimatedRunCents,
      },
      () => rates,
      () => slotAt,
    )
  const ordered = async () => {
    const { rows } = await t.admin.query<{ phrase: string }>(
      `SELECT k.phrase FROM jobs.keyword_order o CROSS JOIN LATERAL jsonb_array_elements(o.plan#>'{quote,items}') i
       JOIN data.keyword k ON k.id=(i->>'id')::uuid WHERE o.automation_schedule_id=$1 ORDER BY 1`,
      [schedule.id],
    )
    return rows.map(({ phrase }) => phrase)
  }
  const tracked = async () => {
    const { rows } = await t.admin.query<{ phrase: string }>(
      'SELECT phrase FROM data.keyword WHERE workspace_id=$1 AND tracked ORDER BY 1',
      [a],
    )
    return rows.map(({ phrase }) => phrase)
  }
  const connect = (rights: ConnectionRights, channel: 'api' | 'mcp' = 'api') =>
    server.connect(channel, { rights })
  const track = (program: Program, phrases: string[]) =>
    server.rest(program, 'POST', `/api/v1/sites/${a}/rankings/keywords`, {
      ...{ market: 'DE', language: 'de', phrases },
    })
  return { a, person, rates, schedule, watched, saved, run, ordered, tracked, connect, track, add }
}
async function rig(use: AsyncDisposableStack, capPerRunCents = 100) {
  const t = use.use(await setup())
  const worker = await t.worker()
  use.defer(() => worker.close())
  const rates = exampleRates({ validUntil: Date.now() + 9 * day })
  const server = use.use(await agentServer(t, { providers: { keywordRates: rates } }))
  return { t, server, ...(await world(t, server, worker, capPerRunCents)) }
}

await test('a program without rankings cannot change what a schedule measures', async () => {
  await using use = new AsyncDisposableStack()
  const w = await rig(use)
  const site = `/api/v1/sites/${w.a}`
  const program = await w.connect({ sites: ['read'], keywords: ['read', 'write'] })
  // Both once took the watching along.
  await w.server.rest(program, 'POST', site + '/keywords', {
    ...{ market: 'DE', language: 'de', track: true },
    keywords: [{ phrase: 'laube' }],
  })
  await w.server.rest(program, 'POST', site + '/keywords/bulk', {
    ...{ keywordIds: w.saved, change: { type: 'track', enabled: true } },
  })
  assert.deepEqual(await w.tracked(), ['hecke', 'rosen'])
  await w.run()
  assert.deepEqual(await w.ordered(), ['hecke', 'rosen'])
})

await test('watching through rankings_track', async (suite) => {
  await using use = new AsyncDisposableStack()
  const w = await rig(use, 6)
  const { a, server, t } = w
  const { b, customerB } = t.fixture
  const writer = await w.connect({ sites: ['read'], rankings: ['read', 'write'] })
  const buyer = await w.connect({ sites: ['read'], rankings: ['read', 'write', 'buy'] })
  const path = `/api/v1/sites/${a}/rankings/keywords`

  await suite.test('needs only the right to write where no paid schedule runs', async () => {
    const other = await server.connect('api', {
      ...{ sites: [b], customer: customerB, rights: { sites: ['read'], rankings: ['read', 'write'] } },
    })
    const reply = await server.rest(other, 'POST', `/api/v1/sites/${b}/rankings/keywords`, {
      ...{ market: 'DE', language: 'de', phrases: ['pumpe', 'filter'] },
    })
    const { ids, note, ...rest } = answer(reply)
    assert.equal(ids.length, 2)
    assert.deepEqual(rest, { watched: 2, schedules: [], changed: 2, refused: [] })
    assert.match(note ?? '', /^Nothing measures the watched keywords yet\./)
  })
  await suite.test('needs the right to buy where a schedule reads the keyword', async () => {
    const no = { by: 'schedule', schedule: 'Rankings täglich' }
    const [rosen = ''] = w.watched
    for (const reply of [
      await w.track(writer, ['laube']),
      await server.rest(writer, 'DELETE', `${path}/${rosen}`),
      await server.rest(writer, 'POST', `${path}/bulk`, {
        ...{ keywordIds: w.saved, change: { type: 'track', enabled: true } },
      }),
    ])
      assert.deepEqual(refused(reply), { status: 403, error: 'forbidden', watching: no })
    const agent = await w.connect({ sites: ['read'], rankings: ['read', 'write'] }, 'mcp')
    const told = await server.call(agent, 'rankings_track', {
      ...{ site: a, action: 'stop', keywordId: rosen },
    })
    assert.equal(told.status, 403)
    assert.match(told.text, /schedule named in watching.*right to buy.*A person can.*Rankings täglich/s)
    assert.deepEqual(await w.tracked(), ['hecke', 'rosen'])
  })
  await suite.test('other fields of a watched keyword stay free', async () => {
    const [rosen = ''] = w.watched
    const reply = await server.rest(writer, 'POST', `${path}/bulk`, {
      ...{ keywordIds: [rosen], change: { type: 'topic', topic: 'Beet' } },
    })
    assert.equal(answer(reply).watched, 2)
  })
  await suite.test('says what the next run costs before and after', async () => {
    const { watched, schedules, note } = answer(await w.track(buyer, ['laube']))
    assert.equal(note, null)
    assert.equal(watched, 3)
    const [schedule] = schedules
    assert.deepEqual(schedule, {
      ...{ name: 'Rankings täglich', keywords: 3, limitCents: 6, payer: 'wallet' },
      perRunCents: { before: w.schedule.estimatedRunCents, after: 6 },
    })
  })
  await suite.test('never exceeds the confirmed limit of a run', async () => {
    const reply = await w.track(buyer, ['kies', 'mulch', 'torf'])
    assert.deepEqual(refused(reply), {
      ...{ status: 409, error: 'limit_reached' },
      watching: { by: 'schedule', schedule: 'Rankings täglich', room: 0 },
    })
    assert.deepEqual(await w.tracked(), ['hecke', 'laube', 'rosen'])
    const { rows } = await t.admin.query("SELECT 1 FROM data.keyword WHERE phrase='kies'")
    assert.equal(rows.length, 0)
    const [laube = ''] = answer(await w.track(buyer, ['laube'])).ids
    const { schedules } = answer(await server.rest(buyer, 'DELETE', `${path}/${laube}`))
    assert.deepEqual(schedules[0]?.keywords, 2)
    const many = refused(await w.track(buyer, ['kies', 'mulch', 'torf']))
    assert.deepEqual(many.watching, { by: 'schedule', schedule: 'Rankings täglich', room: 1 })
  })
  await suite.test('a program that may delete keywords also deletes a watched one', async () => {
    const [laube = ''] = answer(await w.track(buyer, ['laube'])).ids
    // Stands for data.remove_keywords (keyword_trash.sql). Both open for programs with the tools of keywords.
    await t.admin.query(
      "INSERT INTO app.grant_opening(area,need,feature) VALUES('keywords','delete','keywords') ON CONFLICT DO NOTHING",
    )
    await t.admin.query(`CREATE FUNCTION data.probe(word uuid,park boolean) RETURNS SETOF boolean
      LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
        UPDATE data.keyword SET tracked=false,removal=CASE WHEN park THEN id END,
          removed_tracked=CASE WHEN park THEN tracked END WHERE id=word RETURNING tracked $$;
      GRANT EXECUTE ON FUNCTION data.probe(uuid,boolean) TO cf_app`)
    const cleaner = await w.connect({ sites: ['read'], keywords: ['read', 'write', 'delete'] })
    const change = (right: AgentRight, park: boolean) =>
      t.app.write(programOf(cleaner, 'keywords', right), async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        const { rows } = await tx.execute(sql`SELECT data.probe(${laube},${park})`)
        assert.equal(rows.length, 1)
      })
    // Deleting measures less and can be taken back. Unwatching alone stays with the rankings.
    for (const [right, park] of [
      ['delete', false],
      ['write', true],
    ] as const)
      await assert.rejects(change(right, park), { code: 'forbidden' })
    await change('delete', true)
    assert.deepEqual(await w.tracked(), ['hecke', 'rosen'])
    await t.admin.query('DELETE FROM data.keyword WHERE id=$1', [laube])
  })
  await suite.test('leaves the keywords of a running campaign alone', async () => {
    const [rosen = ''] = w.watched
    const now = Date.now()
    const campaign = randomUUID()
    await t.admin.query(
      `INSERT INTO jobs.rank_campaign(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,
         modules_stamp,title,plan,approval_hash,cadence,first_at,next_at,created_at,maximum_runs)
       VALUES ($1,$2,$3,$4,$5,$6,'stamp','modules','Kampagne',$7,repeat('d',64),'weekly',$8,$8,$9,4)`,
      [
        campaign,
        a,
        t.fixture.org,
        t.fixture.customerA,
        t.epoch,
        t.fixture.owner.subject,
        { quote: { kind: 'tracking', maximumCents: 5, items: [{ id: rosen, version: 0 }] } },
        now + day,
        now,
      ],
    )
    const reply = await server.rest(buyer, 'DELETE', `${path}/${rosen}`)
    assert.deepEqual(refused(reply), {
      ...{ status: 403, error: 'forbidden', watching: { by: 'campaign' } },
    })
    await t.admin.query('DELETE FROM jobs.rank_campaign WHERE id=$1', [campaign])
  })
  await suite.test('so the next run is never blocked by its own limit', async () => {
    const [laube = ''] = answer(await w.track(buyer, ['laube'])).ids
    await w.run()
    assert.deepEqual(await w.ordered(), ['hecke', 'laube', 'rosen'])
    answer(await server.rest(buyer, 'DELETE', `${path}/${laube}`))
  })
  await suite.test('the app itself behaves as before', async () => {
    const { ids } = await w.add(['kies', 'mulch', 'torf'], true)
    assert.equal((await w.tracked()).length, 5)
    await modifyKeywords(t.app, w.person, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: ids.slice(-1) },
        change: { type: 'track', enabled: false },
      },
    })
    assert.deepEqual(await w.tracked(), ['hecke', 'kies', 'mulch', 'rosen'])
  })
})
