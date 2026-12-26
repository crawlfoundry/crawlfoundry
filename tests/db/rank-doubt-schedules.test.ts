// The possible second measurement in schedules: preview, "Run now" and the planner name one price.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AutomationSchedule } from '@crawlfoundry/contracts/automation'
import { KeywordId, MutationResult } from '@crawlfoundry/contracts/keywords'
import { SchedulePreview } from '@crawlfoundry/contracts/schedules'
import { addReading, automationService, importKeywords } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { bind, keywordOrders, listScopes, type Principal } from '@crawlfoundry/database'
import { ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { doubtSuite } from '../rank-doubt.ts'
import { setup } from '../setup.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  source: 'manual',
  list: null,
  tracked: true,
  maximumCents: 0,
} as const
const entry = (phrase: string) => ({ phrase, topic: null })
// An entered position. No order of this website exists yet.
const known = (id: KeywordId) => ({
  id,
  reading: {
    kind: 'serp' as const,
    source: 'manual' as const,
    costCents: 0 as const,
    observedAt: Date.now() - 86400000,
    value: {
      depth: 10 as const,
      results: Array.from({ length: 10 }, (_, i) => ({
        organic: i + 1,
        absolute: i + 1,
        url: i === 2 ? 'https://garten.example/seite' : 'https://other.example/' + String(i + 1),
        title: null,
      })),
    },
  },
})

for (const channel of ['cloud', 'selfhost'] as const)
  await test('preview, run now and planner name the same maximum · ' + channel, async () => {
    const rates = exampleRates({ channel })
    await using t = await doubtSuite(rates)
    const { ids } = MutationResult.parse(
      await ok(
        await t.user.call('keywords/import', {
          ...market,
          entries: ['Ahorn', 'Buche', 'Eiche'].map(entry),
        }),
      ),
    )
    for (const id of ids) await ok(await t.user.call('keywords/readings', known(id)))
    const [first, second, old] = ids
    const [plain] = (await t.add(['Linde'])).map((k) => k.id)
    assert.ok(first && second && old && plain)
    const without = await t.schedule([plain], 100)
    const manual = await t.schedule([first], 100)
    const planned = await t.schedule([second], 100)
    assert.ok(manual.estimatedRunCents > without.estimatedRunCents)
    const { scope, rhythm } = manual
    const { expected: price } = SchedulePreview.parse(
      await ok(await t.user.call('automation/preview', { tool: 'tracking', scope, rhythm })),
    )
    assert.equal(price.perRunCents, manual.estimatedRunCents)
    // Every item is named and they add up to the price of the run.
    assert.ok(price.lines)
    assert.deepEqual(
      price.lines.map((line) => [line.id, line.quantity]),
      [
        ['measurement', 1],
        ['protection', 1],
        ['recheck', 1],
      ],
    )
    assert.equal(
      price.lines.reduce((sum, line) => sum + line.cents, 0),
      price.perRunCents,
    )
    const stored = async (schedule: string) =>
      (
        await t.db.query<{ cents: number; rechecks: number | null; protect: boolean | null }>(
          `SELECT r.cost_cents AS cents,(o.plan#>>'{quote,recheck,quantity}')::integer AS rechecks,
             (o.plan#>>'{quote,protect}')::boolean AS protect
           FROM jobs.automation_run r JOIN jobs.keyword_order o ON o.automation_schedule_id=r.schedule_id
             AND o.scheduled_at=r.slot_at WHERE r.schedule_id=$1`,
          [schedule],
        )
      ).rows
    const expected = [{ cents: manual.estimatedRunCents, rechecks: 1, protect: true }]

    const run = await t.runSchedule(manual.id)
    assert.deepEqual([run.status, run.costCents], ['started', manual.estimatedRunCents])
    assert.deepEqual(await stored(manual.id), expected)

    await t.db.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      planned.id,
      Date.now() - 1000,
    ])
    await runAutomationPlannerTick(await t.worker(), () => rates)
    assert.equal(planned.estimatedRunCents, manual.estimatedRunCents)
    assert.deepEqual(await stored(planned.id), expected)

    // A schedule from before the protection keeps its scope, price and single measurement.
    const former = AutomationSchedule.parse(
      await ok(
        await t.user.call('automation/schedules', {
          toolKind: 'tracking',
          name: 'Alt',
          scope: { kind: 'tracking', depth: 10, filter: 'selected', keywordIds: [old], fresh: true },
          rhythm: manual.rhythm,
          capPerRunCents: 100,
          capPerMonthCents: 500,
        }),
      ),
    )
    assert.ok(former.estimatedRunCents < manual.estimatedRunCents)
    const before = await t.runSchedule(former.id)
    assert.equal(before.costCents, former.estimatedRunCents)
    assert.deepEqual(await stored(former.id), [
      { cents: former.estimatedRunCents, rechecks: null, protect: null },
    ])
  })

await test('the number of possible second measurements stays with the own website and module', async () => {
  await using t = await setup()
  const { a, c, org, owner, other } = t.fixture
  const { ids } = await importKeywords(t.app, owner, a, { ...market, entries: [entry('Ahorn')] })
  const term = KeywordId.parse(ids[0])
  await addReading(t.app, owner, a, known(term))
  const ask = (who: Principal, own: typeof a, site: typeof a, depth = 10) =>
    t.app.read(who, async (tx) => {
      const [scope] = await listScopes(tx, own)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return [...(await keywordOrders.vulnerable(tx, site, [term], 'f'.repeat(64), 'cloud', depth))]
    })
  assert.deepEqual(await ask(owner, a, a), [term])
  // The known position lies below the depth of the new measurement.
  assert.deepEqual(await ask(owner, a, a, 2), [])
  assert.deepEqual(await ask(other, c, a), [])
  assert.deepEqual(await ask(other, c, c), [])
  await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [
    org,
  ])
  assert.deepEqual(await ask(owner, a, a), [])
})

// A schedule run whose only keyword vanished, with its second measurement ordered.
async function lost(t: Awaited<ReturnType<typeof doubtSuite>>) {
  const [term] = (await t.add(['Esche'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  const plan = await t.schedule([term], 100)
  const { keywordOrderId: first } = await t.runSchedule(plan.id)
  assert.ok(first)
  t.source.next({ position: null })
  return { term, plan, first }
}

for (const sent of [true, false])
  await test(
    'a run ends after six hours and books the second measurement exactly · ' +
      (sent ? 'sent' : 'not sent'),
    async () => {
      await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
      const { term, plan, first } = await lost(t)
      assert.equal(await t.run(first), 'completed')
      const [recheck] = await t.second(first)
      assert.ok(recheck)
      if (sent) await t.send(recheck.id)
      const worker = await t.worker()
      const run = async () =>
        (
          await t.db.query<{ status: string; cents: number }>(
            'SELECT status,cost_cents AS cents FROM jobs.automation_run WHERE schedule_id=$1',
            [plan.id],
          )
        ).rows[0]
      const amount = async (id: string) =>
        (
          await t.db.query<{ price: number; charged: number | null }>(
            'SELECT price,charged FROM jobs.keyword_order WHERE id=$1',
            [id],
          )
        ).rows[0]!
      await reconcileAutomationCompletions(worker)
      assert.equal((await run())?.status, 'started')
      await reconcileAutomationCompletions(worker, () => Date.now() + 21660000)
      const paid = (await amount(first)).charged ?? 0
      // Until the second one ends, its full reserved price counts.
      assert.deepEqual(await run(), {
        status: 'completed',
        cents: paid + (await amount(recheck.id)).price,
      })

      const posts = () => t.source.calls.filter((method) => method === 'POST').length
      const before = posts()
      // An unsent order may still be measured until its offer expires.
      if (!sent)
        await t.db.query('UPDATE jobs.keyword_order SET expires_at=created_at+1 WHERE id=$1', [
          recheck.id,
        ])
      await t.run(recheck.id)
      await t.run(recheck.id)
      assert.equal(posts(), before)
      const { charged } = await amount(recheck.id)
      assert.equal(!!charged, sent)
      assert.deepEqual(await run(), { status: 'completed', cents: paid + (charged ?? 0) })
      // The alert of this run is out, so the case waits for the next regular measurement.
      assert.deepEqual(await t.doubts(term), [['open', 3]])
      assert.deepEqual(await t.readings(term), [3])
      assert.equal((await t.wallet()).reserved, 0)
    },
  )

await test('only deleting a schedule stops its second measurement', async (suites) => {
  for (const [name, deleted] of [
    ['deleted', true],
    ['paused', false],
    ['ended sessions', false],
  ] as const)
    await suites.test(name, async () => {
      await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
      const { term, plan, first } = await lost(t)
      await t.send(first)
      if (name !== 'ended sessions')
        await t.db.query(
          "UPDATE jobs.automation_schedule SET state='paused',deleted_at=CASE WHEN $2 THEN 1 END WHERE id=$1",
          [plan.id, deleted],
        )
      else {
        const { subject } = t.site.fixture.owner
        await t.db.query('DELETE FROM auth.session WHERE "userId"=$1', [subject])
        await t.db.query('SELECT app.withdraw_orders($1)', [subject])
      }
      assert.equal(await t.run(first), 'completed')
      const [recheck] = await t.second(first)
      const posts = () => t.source.calls.filter((method) => method === 'POST').length
      const before = posts()
      if (recheck) await t.run(recheck.id)
      assert.equal(posts(), before + (deleted ? 0 : 1))
      assert.deepEqual(await t.doubts(term), [[deleted ? 'open' : 'confirmed', 3]])
      assert.equal((await t.wallet()).reserved, 0)
    })
})

// What runs_get and the list of schedules say after an order was stopped before it was sent.
await test('a run that was stopped costs nothing and makes room for the next one', async () => {
  await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
  const { plan, first } = await lost(t)
  const reach = (level: string) =>
    t.db.query('UPDATE jobs.automation_schedule SET created_by=$2 WHERE id=$1', [plan.id, level])
  const { subject } = t.site.fixture.owner
  await reach(t.site.fixture.editor.subject)
  assert.equal(await t.send(first), 'blocked')
  await reach(subject)
  assert.equal((await t.wallet()).reserved, 0)
  await reconcileAutomationCompletions(await t.worker())
  const { rows } = await t.db.query(
    'SELECT status,cost_cents::int AS cents FROM jobs.automation_run WHERE schedule_id=$1',
    [plan.id],
  )
  assert.deepEqual(rows, [{ status: 'failed', cents: 0 }])
  assert.equal((await t.runSchedule(plan.id)).status, 'started')
})

await test('the limits of a schedule leave out the second measurement before the run itself', async () => {
  const rates = exampleRates({ channel: 'cloud' })
  await using t = await doubtSuite(rates)
  const terms = (await t.add(['Erle', 'Fichte', 'Kiefer', 'Lärche', 'Tanne'])).map((k) => k.id)
  await t.measure(terms, { position: 3 })
  const [fresh] = (await t.add(['Weide'])).map((k) => k.id)
  assert.ok(fresh)
  const plain = (await t.schedule([fresh], 100)).estimatedRunCents
  const worker = await t.worker()
  let slot = Date.now() - 60000
  const start = async (id: string, perRun: number, perMonth: number) => {
    slot += 1000
    await t.db.query(
      `UPDATE jobs.automation_schedule SET next_run_at=$2,cap_per_run_cents=least($3::integer,$4::integer),
         cap_per_month_cents=$4
       WHERE id=$1`,
      [id, slot, perRun, perMonth],
    )
    await runAutomationPlannerTick(
      worker,
      () => rates,
      () => slot,
    )
    const { rows } = await t.db.query<{
      status: string
      reason: string | null
      cents: number | null
      first: string | null
      rechecks: number | null
    }>(
      `SELECT r.status,r.reason,r.cost_cents AS cents,o.id AS first,
         (o.plan#>>'{quote,recheck,quantity}')::integer AS rechecks
       FROM jobs.automation_run r LEFT JOIN jobs.keyword_order o ON o.id=r.keyword_order_id
       WHERE r.schedule_id=$1 AND r.slot_at=$2`,
      [id, slot],
    )
    assert.ok(rows[0])
    return rows[0]
  }
  const schedules = []
  for (const id of terms) schedules.push(await t.schedule([id], 100))
  const [whole, month, run, poor, twice] = schedules.map((s) => s.id)
  const full = schedules[0]?.estimatedRunCents
  assert.ok(whole && month && run && poor && twice && full)
  assert.ok(full > plain)
  const started = { status: 'started', reason: null }
  assert.partialDeepStrictEqual(await start(whole, full, full), { ...started, cents: full, rechecks: 1 })
  const single = { ...started, cents: plain, rechecks: null }
  assert.partialDeepStrictEqual(await start(month, 100, full - 1), single)
  assert.partialDeepStrictEqual(await start(run, full - 1, 100), single)

  // What the month has already cost counts, the unused second measurement does not.
  const spend = async (id: string) => {
    const { first } = await start(id, 100, 100)
    assert.ok(first)
    t.source.next({ position: 3 })
    assert.equal(await t.run(first), 'completed')
    await reconcileAutomationCompletions(worker)
    const { rows } = await t.db.query<{ cents: number }>(
      'SELECT cost_cents AS cents FROM jobs.automation_run WHERE schedule_id=$1',
      [id],
    )
    const spent = rows[0]?.cents
    assert.ok(spent && spent < full)
    return spent
  }
  assert.partialDeepStrictEqual(await start(twice, 100, (await spend(twice)) + full - 1), single)
  assert.partialDeepStrictEqual(await start(poor, 100, (await spend(poor)) + plain - 1), {
    status: 'blocked_budget',
    reason: 'month_cap_exceeded',
    first: null,
  })
})

for (const limit of ['balance', 'daily limit', 'risk limit'] as const)
  await test(
    'money for the measurement only starts the run without a second one · ' + limit,
    async () => {
      const rates = exampleRates({ channel: 'cloud' })
      await using t = await doubtSuite(rates)
      const { a, org, owner } = t.site.fixture
      const terms = (await t.add(['Erle', 'Fichte', 'Kiefer'])).map((k) => k.id)
      let plain = 0
      for (const id of terms) plain = (await t.measure([id], { position: 3 })).quote.maximumCents
      const schedules = []
      for (const id of terms) schedules.push(await t.schedule([id], 100))
      const [planned, manual, poor] = schedules.map((s) => s.id)
      assert.ok(planned && manual && poor && plain > 1)
      assert.ok(schedules.every((s) => s.estimatedRunCents > plain))
      const { exposure } = (
        await t.db.query<{ exposure: number }>(
          'SELECT min(exposure) AS exposure FROM jobs.keyword_order',
        )
      ).rows[0]!
      let card = rates
      let parked = { id: '', cents: 0 }
      const reserved = async () => (await t.wallet()).reserved - parked.cents
      // What is left covers exactly one measurement, less missing cents.
      const leave = async (missing = 0) => {
        if (limit === 'balance') {
          // Another purchase holds the rest. A changed wallet row alone would not match its ledger.
          if (parked.cents)
            await t.db.query("SELECT billing.purchase_settle($1,'audit',$2,0,$3)", [
              org,
              parked.id,
              Date.now(),
            ])
          const wallet = await t.wallet()
          parked = { id: randomUUID(), cents: wallet.balance - wallet.reserved - (plain - missing) }
          const { rows } = await t.db.query<{ state: string }>(
            "SELECT billing.purchase_reserve($1,'audit',$2,$3,$4,1,$5) AS state",
            [org, parked.id, owner.subject, parked.cents, Date.now()],
          )
          assert.equal(rows[0]?.state, 'ok')
        } else if (limit === 'daily limit') {
          const { rowCount } = await t.db.query(
            `UPDATE billing.budget b SET maximum=billing.used(b,$2)+$3
           WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='daily'`,
            [org, Date.now(), plain - missing],
          )
          if (!rowCount)
            await t.db.query(
              "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'cents','daily',$2)",
              [org, plain - missing],
            )
        } else {
          const { rows } = await t.db.query<{ risk: number }>(
            `SELECT billing.keyword_risk(scope_key,$1)::integer AS risk FROM jobs.keyword_order LIMIT 1`,
            [Date.now()],
          )
          card = { ...rates, riskLimitCents: rows[0]!.risk + exposure - missing }
        }
      }
      const runs = async (schedule: string) =>
        (
          await t.db.query<Record<string, unknown>>(
            `SELECT r.status,r.reason,r.cost_cents AS cents,o.plan#>'{quote,recheck}' AS recheck,
             (SELECT count(*)::integer FROM jobs.keyword_order x WHERE x.automation_schedule_id=r.schedule_id) AS orders
           FROM jobs.automation_run r LEFT JOIN jobs.keyword_order o ON o.id=r.keyword_order_id
           WHERE r.schedule_id=$1`,
            [schedule],
          )
        ).rows
      const plan = async (schedule: string) => {
        await t.db.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
          schedule,
          Date.now() - 1000,
        ])
        await runAutomationPlannerTick(await t.worker(), () => card)
      }
      const single = [{ status: 'started', reason: null, cents: plain, recheck: null, orders: 1 }]

      await leave()
      await plan(planned)
      assert.deepEqual(await runs(planned), single)
      assert.equal(await reserved(), plain)
      // The reservation of the first run ends, so the next one starts from the same state.
      const { rows } = await t.db.query<{ id: string }>(
        'SELECT id FROM jobs.keyword_order WHERE automation_schedule_id=$1',
        [planned],
      )
      t.source.next({ position: 3 })
      assert.equal(await t.run(rows[0]!.id, card), 'completed')
      assert.equal(await reserved(), 0)

      await leave()
      const [scope] = await t.site.db.read(owner, (tx) => listScopes(tx, a))
      assert.ok(scope)
      const actor = { ...owner, expectedAccess: scope.stamp }
      const receipt = await automationService(t.site.db, () => card).runNow(actor, a, manual)
      assert.deepEqual([receipt.status, receipt.costCents], ['started', plain])
      assert.deepEqual(await runs(manual), single)
      assert.equal(await reserved(), plain)

      // Below the price of one measurement the date is refused once, as before.
      await leave(1)
      await plan(poor)
      assert.deepEqual(await runs(poor), [
        {
          status: 'blocked_budget',
          reason: limit === 'balance' ? 'insufficient_balance' : 'denied',
          cents: 0,
          recheck: null,
          orders: 0,
        },
      ])
      assert.equal(await reserved(), plain)
    },
  )
