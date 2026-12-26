// A paid schedule for rankings may read only starred keywords or those of one group. Whoever puts a
// watched keyword there makes every run dearer, so a program needs the right to buy for that too.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import type { TrackingScopeConfig } from '@crawlfoundry/contracts/automation'
import { automationService, importKeywords, modifyKeywords } from '@crawlfoundry/core'
import { processAutomationDelivery } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { keywords } from './rankings-fixture.ts'

const day = 86400000
type Scope = Pick<TrackingScopeConfig, 'filter' | 'tag'>

// Three watched keywords. The schedule reads "rosen" only.
async function rig(use: AsyncDisposableStack, scope: Scope) {
  const t = use.use(await setup())
  const worker = await t.worker()
  use.defer(() => worker.close())
  const rates = exampleRates({ validUntil: Date.now() + 9 * day })
  const server = use.use(await agentServer(t, { providers: { keywordRates: rates } }))
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [org])
  const [found] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(found)
  const person = { ...owner, expectedAccess: found.stamp }
  const { ids } = await importKeywords(t.app, person, a, {
    ...keywords(['rosen', 'hecke', 'zaun'].map((phrase) => ({ phrase, topic: null }))),
    ...{ tracked: true, list: null },
  })
  const [rosen, hecke, zaun] = ids
  assert.ok(rosen && hecke && zaun)
  await modifyKeywords(t.app, person, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [rosen] },
      change:
        scope.filter === 'starred'
          ? { type: 'priority', priority: 'high' }
          : { type: 'topic', topic: 'Beet' },
    },
  })
  const start = new Date(Date.now() + day).toISOString().slice(0, 10)
  const service = automationService(t.app, () => rates)
  const schedule = await service.createSchedule(person, a, {
    ...{ name: 'Rankings täglich', toolKind: 'tracking' },
    scope: { kind: 'tracking', depth: 10, protect: true, ...scope },
    rhythm: {
      ...{ frequency: 'daily', timezone: 'UTC', timeOfDay: '08:00' },
      ...{ startDate: start, endDate: start },
    },
    capPerRunCents: Cents.parse(100),
    capPerMonthCents: Cents.parse(1000),
  })
  const slotAt = schedule.nextRunAt
  assert.ok(slotAt)
  // What the next run really orders.
  const run = async () => {
    await processAutomationDelivery(
      worker,
      {
        ...{ v: 1, scheduleId: schedule.id, slotAt, toolKind: schedule.toolKind },
        estimatedRunCents: schedule.estimatedRunCents,
      },
      () => rates,
      () => slotAt,
    )
    const { rows } = await t.admin.query<{ phrase: string }>(
      `SELECT k.phrase FROM jobs.keyword_order o CROSS JOIN LATERAL jsonb_array_elements(o.plan#>'{quote,items}') i
       JOIN data.keyword k ON k.id=(i->>'id')::uuid WHERE o.automation_schedule_id=$1 ORDER BY 1`,
      [schedule.id],
    )
    return rows.map(({ phrase }) => phrase)
  }
  return { t, a, person, server, run, ids: { rosen, hecke, zaun }, site: `/api/v1/sites/${a}` }
}

await test('a star needs the right to buy where a paid schedule reads starred keywords', async () => {
  await using use = new AsyncDisposableStack()
  const { server, site, ids, run } = await rig(use, { filter: 'starred' })
  const program = await server.connect('api', {
    rights: { sites: ['read'], keywords: ['read', 'write'], rankings: ['read', 'write'] },
  })
  const bulk = (area: string, id: string, change: object) =>
    server.rest(program, 'POST', `${site}/${area}/bulk`, { keywordIds: [id], change })
  const tried = [
    await bulk('keywords', ids.hecke, { type: 'priority', priority: 'high' }),
    await bulk('keywords', ids.zaun, { type: 'add', list: 'important' }),
    await bulk('rankings/keywords', ids.hecke, { type: 'priority', priority: 'high' }),
  ]
  assert.deepEqual(await run(), ['rosen'])
  assert.deepEqual(
    tried.map(({ status }) => status),
    [403, 403, 403],
  )
  // With the right to buy only the tools of rankings do it, because they hold the limit of the run.
  const buyer = await server.connect('api', {
    rights: { sites: ['read'], keywords: ['read', 'write'], rankings: ['read', 'write', 'buy'] },
  })
  const star = (area: string) =>
    server.rest(buyer, 'POST', `${site}/${area}/bulk`, {
      ...{ keywordIds: [ids.hecke], change: { type: 'priority', priority: 'high' } },
    })
  assert.equal((await star('keywords')).status, 403)
  const { status, text } = await star('rankings/keywords')
  assert.equal(status, 200, text)
})

await test('a group needs the right to buy where a paid schedule reads it', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { server, site, ids, run, t, a, person } = await rig(use, { filter: 'tag', tag: 'Beet' })
  const rights = { sites: ['read'], keywords: ['read', 'write', 'delete'] } as const
  const program = await server.connect('api', {
    rights: { sites: [...rights.sites], keywords: [...rights.keywords] },
  })
  const bulk = (id: string, change: object, by = program) =>
    server.rest(by, 'POST', `${site}/keywords/bulk`, { keywordIds: [id], change })

  await suite.test('through topic, list, renaming and adding again', async () => {
    const free = await bulk(ids.zaun, { type: 'topic', topic: 'Holz' })
    assert.equal(free.status, 200, free.text)
    const tried = [
      await bulk(ids.hecke, { type: 'topic', topic: 'Beet' }),
      await bulk(ids.hecke, { type: 'add', list: 'Beet' }),
      await server.rest(program, 'PATCH', `${site}/keywords/topics`, { topic: 'Holz', to: 'Beet' }),
      await server.rest(program, 'POST', `${site}/keywords`, {
        ...{ market: 'DE', language: 'de', list: 'Beet', keywords: [{ phrase: 'zaun' }] },
      }),
    ]
    assert.deepEqual(
      tried.map(({ status }) => status),
      [403, 403, 403, 403],
    )
    const { rows } = await t.admin.query<{ phrase: string }>(
      `SELECT phrase FROM data.keyword WHERE workspace_id=$1 AND (topic='Beet' OR 'Beet'=ANY(lists)) ORDER BY 1`,
      [a],
    )
    assert.deepEqual(rows, [{ phrase: 'rosen' }])
  })
  await suite.test('names the schedule', async () => {
    const { status, body } = await bulk(ids.hecke, { type: 'topic', topic: 'Beet' })
    assert.equal(status, 403)
    assert.deepEqual(body.watching, { by: 'schedule', schedule: 'Rankings täglich' })
  })
  await suite.test('everything else stays free', async () => {
    for (const change of [
      { type: 'topic', topic: 'Hof' },
      { type: 'priority', priority: 'high' },
      { type: 'add', list: 'Frühjahr' },
      { type: 'status', status: 'researched' },
    ]) {
      const { status, text } = await bulk(ids.hecke, change)
      assert.equal(status, 200, text)
    }
    // Another field of a keyword the schedule reads already.
    const { status, text } = await bulk(ids.rosen, { type: 'priority', priority: 'high' })
    assert.equal(status, 200, text)
  })
  assert.deepEqual(await run(), ['rosen'])
  await suite.test('a person still decides freely', async () => {
    const { changed } = await modifyKeywords(t.app, person, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: [ids.hecke] },
        change: { type: 'topic', topic: 'Beet' },
      },
    })
    assert.equal(changed, 1)
  })
})
