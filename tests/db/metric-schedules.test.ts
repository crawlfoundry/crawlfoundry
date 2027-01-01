// The schedule that buys keyword figures again. It decides by age alone which keywords it takes,
// so nobody who only sorts or adds keywords decides what is paid for. No paid provider is called.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  areaScheduleService,
  automationService,
  importKeywords,
  marketSeriesService,
  modifyKeywords,
  scheduleService,
  trashService,
} from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { automation, keywordWork, listScopes, type Principal } from '@crawlfoundry/database'
import { exampleRates } from '../keyword-orders.ts'
import { setup, type TestSystem } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'

const day = 86_400_000

async function start(t: TestSystem) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  // The bought figures below name no order.
  const { rows } = await t.admin.query<{ name: string }>(`SELECT conname AS name FROM pg_constraint
    WHERE conrelid='data.keyword_reading'::regclass AND contype='f' AND confrelid='jobs.keyword_order'::regclass`)
  await t.admin.query(`ALTER TABLE data.keyword_reading DROP CONSTRAINT "${rows[0]?.name}",
    DISABLE TRIGGER reading_bound`)
  const rates = exampleRates({ validUntil: Date.now() + 90 * day })
  const getRates = () => rates
  const base = automationService(t.app, getRates)
  const service = scheduleService(t.app, {
    automation: base,
    areas: areaScheduleService(t.app, getRates),
    series: marketSeriesService(t.app),
    getRates,
  })
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope && owner.kind === 'session')
  const manager: Principal = { ...owner, expectedAccess: scope.stamp }
  const add = async (phrase: string, device: 'desktop' | 'mobile' = 'desktop', market = 'DE') => {
    const { ids } = await importKeywords(t.app, manager, a, {
      ...{
        market: market as 'DE',
        language: 'de',
        engine: 'google',
        source: 'manual',
        list: null,
        device,
      },
      ...{ location: null, tracked: false, maximumCents: 0, entries: [{ phrase, topic: null }] },
    })
    return ids[0]!
  }
  const measured = (id: string, days: number, source: 'provider' | 'manual' = 'provider') =>
    t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value)
       VALUES ($1,$2,'metrics',$3,$4,$5,'{"volume":90,"difficulty":5,"competition":null,"cpc":null,"intent":null,"trend":[]}')`,
      [a, id, Date.now() - days * day, source, source === 'provider' ? randomUUID() : null],
    )
  // The keywords of the newest orders of a schedule.
  const ordered = async (id: string) => {
    const { rows } = await t.admin.query<{ phrases: string[]; cents: number }>(
      `SELECT ARRAY(SELECT k.phrase||' '||k.device FROM jobs.keyword_order o,jsonb_array_elements(o.plan#>'{quote,items}') i
         JOIN data.keyword k ON k.id=(i->>'id')::uuid WHERE o.automation_schedule_id=$1 AND o.scheduled_at=r.slot_at ORDER BY 1) AS phrases,
         r.cost_cents AS cents FROM jobs.automation_run r WHERE r.schedule_id=$1 ORDER BY r.created_at DESC,r.slot_at DESC LIMIT 1`,
      [id],
    )
    return rows[0]
  }
  const agreed = async (input: Parameters<typeof service.preview>[2]) => {
    const { previewId, problems, expected } = await service.preview(manager, a, input)
    assert.ok(previewId, JSON.stringify({ problems, expected }))
    return service.save(manager, a, { previewId })
  }
  return { a, org, manager, base, service, add, measured, ordered, agreed, rates, getRates }
}

await test('only one of two concurrent confirmations can buy the same figures', async () => {
  await using t = await setup()
  const { a, manager, service, add, measured, agreed } = await start(t)
  await measured(await add('rosen kaufen'), 100)
  const preview = () => service.preview(manager, a, { tool: 'metrics' })
  const offers = await Promise.all([preview(), preview()])
  const saved = await Promise.all(
    offers.map(({ previewId }) => {
      assert.ok(previewId)
      return code(() => service.save(manager, a, { previewId }))
    }),
  )
  assert.deepEqual(saved.sort(), ['conflict', 'ok'])
  await assert.rejects(preview, { code: 'conflict' })
  await agreed({ tool: 'metrics', scope: { kind: 'metrics', olderThanDays: 90 } })
  await agreed({ tool: 'metrics', scope: { kind: 'metrics', olderThanDays: 27, market: 'DE' } })
})

await test('a schedule takes bought figures by their age and nothing else', async (suite) => {
  await using t = await setup()
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const s = await start(t)
  const { a, manager, service, base, add, measured, ordered } = s
  const old = await add('rosen kaufen')
  await measured(old, 40)
  const older = await add('tulpen kaufen')
  await measured(older, 50)
  const fresh = await add('nelken kaufen')
  await measured(fresh, 45)
  await t.admin.query('UPDATE data.keyword_reading SET fetched_at=$2 WHERE keyword_id=$1', [
    fresh,
    Date.now() - 5 * day,
  ])
  await add('astern kaufen') // never measured
  await measured(await add('lilien kaufen'), 60, 'manual') // entered by hand
  const twin = await add('dahlien kaufen') // measured again for its other device
  await measured(twin, 45)
  const phone = await add('dahlien kaufen', 'mobile')
  await measured(phone, 2)
  const swiss = await add('veilchen kaufen', 'desktop', 'CH')
  await measured(swiss, 70)
  const gone = await add('primeln kaufen')
  await measured(gone, 80)
  const trash = trashService(t.app)
  await trash.put(manager, a, { kind: 'keywords.keyword', items: [gone] })

  const preview = await service.preview(manager, a, { tool: 'metrics' })
  await suite.test('the preview prices everything it keeps up to date', () => {
    // Six keywords with bought figures, two of them share theirs.
    assert.equal(preview.frequency, 'monthly')
    assert.deepEqual(preview.scope, { kind: 'metrics', olderThanDays: 27 })
    assert.equal(preview.name, 'Kennzahlen')
    assert.deepEqual([preview.expected.items, preview.expected.reusedItems], [6, 1])
    assert.ok(preview.expected.perRunCents > 0 && preview.previewId)
  })
  // Both runs of this test fall into the same month.
  const { id } = await s.agreed({
    tool: 'metrics',
    limits: { perRunCents: 8, perMonthCents: 30 },
  })

  await suite.test('a run buys the old ones, the same for the member and the planner', async () => {
    const run = await service.run(manager, a, id)
    assert.equal(run.status, 'started')
    const wanted = ['rosen kaufen desktop', 'tulpen kaufen desktop', 'veilchen kaufen desktop']
    assert.deepEqual((await ordered(id))?.phrases, wanted)
    const { rows } = await t.admin.query<{ id: string; kind: string }>(
      "SELECT id,plan#>>'{quote,kind}' AS kind FROM jobs.keyword_order WHERE automation_schedule_id=$1",
      [id],
    )
    // Germany and Switzerland are two orders. The worker may send both.
    assert.deepEqual(
      rows.map(({ kind }) => kind),
      ['metrics', 'metrics'],
    )
    for (const row of rows) {
      const claim = await keywordWork.claim(
        worker,
        { v: 1, id: OrderId.parse(row.id), workspaceId: a, organizationId: s.org },
        s.rates,
      )
      assert.equal(claim?.allowed, true)
    }
    await t.admin.query(
      `UPDATE jobs.keyword_order SET state='completed',sent_at=accepted_at,tags='[]',settled_at=accepted_at+1,charged=price,
        delivered=jsonb_array_length(plan#>'{quote,items}'),lease_until=NULL,receipt='{"costCents":1}' WHERE automation_schedule_id=$1`,
      [id],
    )
    await reconcileAutomationCompletions(worker)
    const [last] = (await service.runs(manager, a, { scheduleId: id })).items
    assert.equal(last?.status, 'completed')
    for (const [term, days] of [
      [old, 0],
      [older, 0],
      [swiss, 0],
    ] as const)
      await measured(term, days)
  })

  await suite.test('with nothing old enough a run ends free of charge', async () => {
    const run = await service.run(manager, a, id)
    assert.deepEqual([run.status, run.costCents], ['completed', 0])
    assert.deepEqual(await ordered(id), { phrases: [], cents: 0 })
  })

  await suite.test('a month later the figures of the last date are old again', async () => {
    await t.admin.query(
      'UPDATE data.keyword_reading SET observed_at=observed_at-$1::bigint,fetched_at=fetched_at-$1::bigint',
      [28 * day],
    )
    // Sorting, marking and adding change nothing about it.
    for (const change of [
      { type: 'priority' as const, priority: 'high' as const },
      { type: 'track' as const, enabled: true },
    ])
      await modifyKeywords(t.app, manager, a, {
        kind: 'bulk',
        input: { selection: { kind: 'ids', ids: [fresh] }, change },
      })
    await add('krokusse kaufen')
    const slotAt = Date.now() - 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [slotAt, id])
    await runAutomationPlannerTick(worker, s.getRates)
    assert.deepEqual((await ordered(id))?.phrases, [
      'dahlien kaufen desktop',
      'dahlien kaufen mobile',
      'nelken kaufen desktop',
      'rosen kaufen desktop',
      'tulpen kaufen desktop',
      'veilchen kaufen desktop',
    ])
    // Pausing holds back the coming dates only. Deleting withdraws what was not sent yet.
    await service.pause(manager, a, id)
    const { rows } = await t.admin.query<{ id: string }>(
      "SELECT id FROM jobs.keyword_order WHERE automation_schedule_id=$1 AND state='queued'",
      [id],
    )
    assert.equal(rows.length, 2)
    const deleted = (at: number | null) =>
      t.admin.query('UPDATE jobs.automation_schedule SET deleted_at=$2 WHERE id=$1', [id, at])
    for (const [n, row] of rows.entries()) {
      if (n) await deleted(1)
      const claim = await keywordWork.claim(
        worker,
        { v: 1, id: OrderId.parse(row.id), workspaceId: a, organizationId: s.org },
        s.rates,
      )
      assert.equal(claim?.allowed, n === 0)
    }
    await deleted(null)
  })

  await suite.test('its own page and the calendar name the kind', async () => {
    const page = await service.list(manager, a, { tools: ['metrics'] })
    assert.deepEqual(
      page.items.map(({ tool, scope }) => [tool, scope?.kind]),
      [['metrics', 'metrics']],
    )
    const { toolKind } = await base.getSchedule(manager, a, id)
    assert.equal(toolKind, 'metrics')
  })
})

await test('the limits hold and only the oldest figures are bought within them', async () => {
  await using t = await setup()
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const s = await start(t)
  const { a, manager, service, base } = s
  const phrases = ['eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs'].map((word) => word + ' kaufen')
  for (const [i, phrase] of phrases.entries()) await s.measured(await s.add(phrase), 100 - i)
  // Six keywords cost 6 cents, four of them 5.
  const { id } = await s.agreed({
    tool: 'metrics',
    scope: { kind: 'metrics', olderThanDays: 90, market: 'DE' },
    limits: { perRunCents: 6, perMonthCents: 12 },
  })
  await t.admin.query('UPDATE jobs.automation_schedule SET cap_per_run_cents=5 WHERE id=$1', [id])
  assert.equal((await service.run(manager, a, id)).status, 'started')
  const bought = await s.ordered(id)
  assert.deepEqual(bought, {
    phrases: phrases
      .slice(0, 4)
      .map((p) => p + ' desktop')
      .sort(),
    cents: 5,
  })

  // Too little for a single keyword: the run names the limit and buys nothing.
  await t.admin.query("UPDATE jobs.automation_run SET status='completed',finished_at=created_at")
  await t.admin.query('UPDATE jobs.automation_schedule SET cap_per_run_cents=1 WHERE id=$1', [id])
  assert.partialDeepStrictEqual(await service.run(manager, a, id), {
    status: 'blocked_budget',
    reason: 'run_cap_exceeded',
  })

  // The database takes no keyword the schedule does not name, whoever asks.
  const [other] = [await s.add('sieben kaufen')]
  await t.admin.query(
    'UPDATE jobs.automation_schedule SET cap_per_run_cents=6,next_run_at=$2 WHERE id=$1',
    [id, Date.now() - 1000],
  )
  const { rows } = await t.admin.query<{ plan: { quote: { id: string; items: { id: string }[] } } }>(
    'SELECT plan FROM jobs.keyword_order WHERE automation_schedule_id=$1 LIMIT 1',
    [id],
  )
  const plan = rows[0]!.plan
  plan.quote.id = randomUUID()
  plan.quote.items[0]!.id = other!
  const { rows: slot } = await t.admin.query<{ at: string }>(
    'SELECT next_run_at AS at FROM jobs.automation_schedule WHERE id=$1',
    [id],
  )
  const forged = await worker.process((tx) =>
    automation.claimAndAdmitSlot(tx, worker.queue, id, Number(slot[0]!.at), [plan as never]),
  )
  assert.partialDeepStrictEqual(forged, { decision: 'failed', reason: 'no_quote' })

  // A larger selection or a shorter age needs a new preview.
  const { version } = await base.getSchedule(manager, a, id)
  const change = (olderThanDays: number) =>
    code(() =>
      service.save(manager, a, {
        scheduleId: id,
        version,
        scope: { kind: 'metrics', olderThanDays, market: 'DE' },
      }),
    )
  assert.equal(await change(27), 'invalid_request')
  assert.equal(await change(120), 'ok')
})
