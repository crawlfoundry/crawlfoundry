// Scheduled backlink orders, holds and alerts with the simulated supplier.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput, NotificationRuleInput } from '@crawlfoundry/contracts/automation'
import { automationService, Fault, runService, scheduleService } from '@crawlfoundry/core'
import { MarketSupplier, simulatedMarket, type SupplierScope } from '@crawlfoundry/core/market-supplier'
import { providerHub } from '@crawlfoundry/core/provider-settings'
import type { Transport } from '@crawlfoundry/core/providers'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, marketOrders, type Principal } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { marketSupplier } from './market-channel-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'
import { setSetupModules, setup } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'

const day = 86_400_000
const price = 7
type Row = { domain: string; links: number; rank?: number; nofollow?: number; spam?: number }

await test('scheduled backlink checks', async (suite) => {
  await using t = await setup()
  const { a, b, org, customerA, owner, editor, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  const manager = await stamped(owner, a)
  const supplier = MarketSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    priceVersion: 1,
    origin: 'https://supplier.example',
    bearer: 'simulated-only-'.repeat(4),
    simulated: true,
    validUntil: Date.now() + 90 * day,
    dailyBudgetCents: 100_000,
    marketLinks: { maximumCents: price, rows: 1000 },
  })
  let offer: MarketSupplier | undefined = supplier
  const getMarket = (s: SupplierScope) => (offer && s.site === offer.workspaceId ? offer : undefined)
  const svc = automationService(t.app, undefined, undefined, getMarket)
  const plans = scheduleService(t.app, { automation: svc, getMarket })
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])

  const lost = (value = 1): NotificationRuleInput => ({
    event: 'threshold_reached',
    enabled: true,
    threshold: { metric: 'links_lost', value },
    channels: ['in_app'],
    recipients: [editor.subject],
    bundling: 'immediate',
  })
  const input = (change: Partial<CreateScheduleInput> = {}): CreateScheduleInput => ({
    toolKind: 'links',
    name: 'Backlinks',
    scope: { kind: 'links' },
    rhythm: {
      frequency: 'weekly',
      weekdays: [1],
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
    },
    capPerRunCents: Cents.parse(50),
    capPerMonthCents: Cents.parse(1000),
    rules: [lost(), { ...lost(), event: 'finished', enabled: false, threshold: null }],
    ...change,
  })
  const alerts = async (id: string) =>
    (
      await t.admin.query<{ recipient_user_id: string; workspace_id: string; detail: object }>(
        `SELECT recipient_user_id,workspace_id,detail FROM app.automation_notification
         WHERE schedule_id=$1 AND event='threshold_reached' ORDER BY created_at,id`,
        [id],
      )
    ).rows
  type Run = {
    id: string
    status: string
    reason: string | null
    cost_cents: number
    market_order_id: string | null
    lost_order_id: string | null
    summary: Record<string, unknown> | null
  }
  const runAt = async (id: string, at: number) => {
    const { rows } = await t.admin.query<Run>(
      `SELECT id,status,reason,cost_cents,market_order_id,lost_order_id,summary FROM jobs.automation_run
       WHERE schedule_id=$1 AND slot_at=$2`,
      [id, at],
    )
    assert.equal(rows.length, 1)
    return rows[0]!
  }
  const orders = async () =>
    (await t.admin.query<{ n: number }>('SELECT count(*)::integer n FROM jobs.market_order')).rows[0]!.n
  let slot = Date.now() - 600_000
  const start = async (id: string) => {
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [id, slot])
    const tick = () => runAutomationPlannerTick(worker, undefined, Date.now, getMarket)
    await tick()
    await tick()
    return slot
  }
  // What the simulated supplier answers. It counts every order that reaches it.
  let answer: {
    rows: Row[]
    partial?: boolean
    total?: number
    state?: 'failed'
    extra?: 'failed' | 'late' | 'cut' | 'gap'
  } = { rows: [] }
  let sent = 0
  let week = 0
  let onDispatch: (() => Promise<unknown>) | undefined
  let lostOrder = false
  const base = simulatedMarket(supplier, () =>
    lostOrder && answer.extra === 'failed' ? 'failed' : (answer.state ?? 'complete'),
  )
  const send: Transport = async (request) => {
    if (request.method === 'POST') {
      lostOrder = (JSON.parse(request.body ?? '{}') as { lost?: boolean }).lost === true
      sent++
      await onDispatch?.()
    }
    const reply = JSON.parse(await base(request)) as { body?: Record<string, unknown> }
    if (reply.body?.lostOnly) {
      const body = reply.body
      const [link, old] = body.links as { lost: string }[]
      assert.ok(link && old)
      assert.equal(Date.parse(body.date as string) - Date.parse(link.lost), 2 * day)
      assert.ok(Date.parse(body.date as string) - Date.parse(old.lost) > 7 * day)
      const example = { ...link, domainRank: 620, follow: true, first: null }
      const losses: Record<string, unknown>[] = [
        example,
        { ...example, from: 'https://journal1.example/second' },
        { ...example, from: 'https://zeitung.example/old' },
        { ...example, from: 'https://unknown.example/moved' },
        { ...example, from: 'https://old.example/', lost: '2020-01-01' },
        // Distinguish weekly documents without changing any qualifying link.
        { ...example, from: `https://ad.example/${week}`, follow: false },
        { ...example, from: 'https://spam.example/', spam: 95 },
      ]
      if (answer.extra === 'late')
        losses.push({ ...example, from: 'https://late.example/article', lost: old.lost })
      if (answer.extra === 'gap')
        losses.push({
          ...example,
          from: 'https://gap.example/article',
          lost: new Date(Date.parse(link.lost) - 7 * day).toISOString().slice(0, 10),
        })
      body.links = losses
      body.partial = answer.extra === 'cut' || answer.extra === 'gap'
      body.total = body.partial ? 5000 : losses.length
    } else if (reply.body)
      Object.assign(reply.body, {
        report: { type: 'referrers', rows: answer.rows },
        partial: answer.partial ?? false,
        total: answer.total ?? answer.rows.length,
      })
    return JSON.stringify(reply)
  }
  const deliver = async () => {
    await marketProcessor(worker, new AbortController().signal, { config: supplier, send }).tick()
    await reconcileAutomationCompletions(worker)
    await reconcileAutomationCompletions(worker)
  }
  // Moves everything stored a week back, as if the next date had come.
  const weekLater = async () => {
    week++
    await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER USER')
    await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
    await t.admin.query(`UPDATE data.document SET body=jsonb_set(body,'{date}',
      to_jsonb(to_char((body->>'date')::date-7,'YYYY-MM-DD'))),fingerprint=md5(random()::text)||md5(random()::text)
      WHERE kind='linkReport' OR (kind='marketLinks' AND body->'lostOnly'='true')`)
    // Keep each last sighting in the same interval as its original report.
    await t.admin.query(`UPDATE data.document SET body=jsonb_set(body,'{links}',(
      SELECT jsonb_agg(link || jsonb_build_object('lost',(link->>'lost')::date-7) ORDER BY pos)
      FROM jsonb_array_elements(body->'links') WITH ORDINALITY AS entries(link,pos)))
      WHERE kind='marketLinks' AND body->'lostOnly'='true'`)
    await t.admin.query(`UPDATE data.domain_observation SET
      observed_day=to_char(observed_day::date-7,'YYYY-MM-DD') WHERE module IN ('referrers','lostLinks')`)
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER USER')
    await t.admin.query('ALTER TABLE data.domain_observation ENABLE TRIGGER USER')
  }
  const check = async (id: string, rows: Row[], change: Omit<typeof answer, 'rows'> = {}) => {
    await weekLater()
    // A list names its day. All test weeks share today, so a new weak domain tells them apart.
    const filler = { domain: `woche-${week}.example`, links: 1, rank: 5 }
    answer = { rows: rows.length ? [...rows, filler] : rows, ...change }
    const at = await start(id)
    await deliver()
    return runAt(id, at)
  }
  const complete = async (id: string, rows: Row[]) => {
    const run = await check(id, rows)
    assert.equal(run.status, 'completed', JSON.stringify(run))
    return run
  }
  const strong = { domain: 'zeitung.example', links: 4, rank: 620, nofollow: 0, spam: 2 }
  const second = { domain: 'verband.example', links: 2, rank: 410 }
  const weak = { domain: 'klein.example', links: 1, rank: 90 }
  const ads = { domain: 'anzeige.example', links: 3, rank: 700, nofollow: 3 }
  const spam = { domain: 'spam.example', links: 9, rank: 500, spam: 80 }
  const all = [strong, second, weak, ads, spam]
  const fault = (code: string) => (error: unknown) => error instanceof Fault && error.code === code

  await suite.test('new functions keep their rights', () => checkFunctionAccess(t.admin))

  await suite.test('only weekly or monthly with a price, a limit and write access', async () => {
    const rhythm = input().rhythm
    for (const change of [
      { frequency: 'daily' as const, weekdays: undefined },
      { weekdays: [1, 4] },
      { frequency: 'monthly' as const, weekdays: undefined, monthDay: 31 },
    ])
      await assert.rejects(
        svc.createSchedule(manager, a, input({ rhythm: { ...rhythm, ...change } })),
        fault('invalid_request'),
      )
    offer = undefined
    await assert.rejects(svc.createSchedule(manager, a, input()), fault('not_configured'))
    offer = supplier
    await assert.rejects(svc.createSchedule(other, a, input()), Fault)
    const { expected, problems } = await plans.preview(manager, a, { tool: 'backlinks', rhythm })
    assert.deepEqual([expected.perRunCents, expected.items, problems], [price, 1000, []])
    assert.equal(await orders(), 0)
  })

  const plan = await svc.createSchedule(manager, a, input())

  await suite.test('a website has one check', async () => {
    await assert.rejects(svc.createSchedule(manager, a, input()), fault('conflict'))
  })

  await suite.test('one date buys once and the first list has nothing to compare with', async () => {
    const run = await complete(plan.id, all)
    assert.partialDeepStrictEqual(run, { reason: null, cost_cents: price })
    assert.partialDeepStrictEqual(run.summary, { rows: 6, complete: true, priceCents: price })
    assert.equal(await orders(), 1)
    assert.equal(sent, 1)
    // The run list names the schedule, so its runs can be listed.
    const { items } = await runService(t.app).list(manager, a, { scheduleId: plan.id })
    assert.partialDeepStrictEqual(items, [
      { kind: 'marketLinks', origin: 'schedule', scheduleId: plan.id },
    ])
    // Neither a loss nor the message about finished runs that the plan switched off.
    const { rowCount } = await t.admin.query(
      'SELECT FROM app.automation_notification WHERE schedule_id=$1',
      [plan.id],
    )
    assert.equal(rowCount, 0)
    const [link] = await svc.jobLinks(manager, a, [run.market_order_id!])
    assert.partialDeepStrictEqual(link, { scheduleId: plan.id, toolKind: 'links' })
    const back = await svc.jobBackref(manager, a, run.market_order_id!)
    assert.partialDeepStrictEqual(back, { jobKind: 'market' })
  })

  await suite.test('the same day is never bought twice', async () => {
    const at = await start(plan.id)
    await deliver()
    const run = await runAt(plan.id, at)
    assert.partialDeepStrictEqual(run, { status: 'completed', cost_cents: 0, market_order_id: null })
    assert.equal(sent, 1)
    assert.equal((await alerts(plan.id)).length, 0)
  })

  await suite.test('weak, nofollow and spam domains are no important loss', async () => {
    await complete(plan.id, [strong, second])
    assert.equal((await alerts(plan.id)).length, 0)
  })

  await suite.test('a cut, empty or failed list never claims a loss', async () => {
    const before = sent
    const cut = await check(plan.id, [second], { partial: true, total: 5000 })
    assert.equal(sent, before + 1, 'a legacy schedule has no approval for the lost list')
    assert.equal(cut.summary?.complete, false)
    await complete(plan.id, [])
    const failed = await check(plan.id, [], { state: 'failed' })
    assert.partialDeepStrictEqual(failed, { status: 'failed', cost_cents: 0 })
    assert.equal((await alerts(plan.id)).length, 0)
  })

  await suite.test('a lost strong domain fires once, against the last complete list', async () => {
    await complete(plan.id, [second])
    await reconcileAutomationCompletions(worker)
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0], {
      recipient_user_id: editor.subject,
      workspace_id: a,
      detail: { metric: 'links_lost', count: 1, domains: [{ domain: strong.domain, authority: 62 }] },
    })
    await complete(plan.id, [second])
    assert.equal((await alerts(plan.id)).length, 1, 'the unchanged list is no new event')
    await complete(plan.id, [second, strong])
    assert.equal((await alerts(plan.id)).length, 1, 'a return is no loss')
  })

  await suite.test('erased lists are silent', async () => {
    await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
    await t.admin.query(
      "UPDATE data.domain_observation SET erased_at=1 WHERE module='referrers' AND erased_at IS NULL",
    )
    await t.admin.query('ALTER TABLE data.domain_observation ENABLE TRIGGER USER')
    await complete(plan.id, [second])
    assert.equal((await alerts(plan.id)).length, 1)
  })

  await suite.test('limits stop the order before it is placed', async () => {
    const before = sent
    await svc.updateSchedule(manager, a, plan.id, { capPerRunCents: Cents.parse(price - 1) })
    assert.partialDeepStrictEqual(await check(plan.id, all), {
      status: 'blocked_budget',
      reason: 'run_cap_exceeded',
    })
    await svc.updateSchedule(manager, a, plan.id, {
      capPerRunCents: Cents.parse(price),
      capPerMonthCents: Cents.parse(price),
    })
    assert.partialDeepStrictEqual(await check(plan.id, all), {
      status: 'blocked_budget',
      reason: 'month_cap_exceeded',
    })
    await svc.updateSchedule(manager, a, plan.id, { capPerMonthCents: Cents.parse(10_000) })
    // The ledger only releases money while it matches the wallet, so the exact amount returns.
    const wallet = await t.admin.query<{ balance: number }>(
      'SELECT balance FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    await t.admin.query('UPDATE billing.wallet SET balance=reserved WHERE organization_id=$1', [org])
    assert.partialDeepStrictEqual(await check(plan.id, all), {
      status: 'blocked_budget',
      reason: 'insufficient_balance',
    })
    await t.admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
      org,
      wallet.rows[0]!.balance,
    ])
    offer = undefined
    assert.partialDeepStrictEqual(await check(plan.id, all), { status: 'failed', reason: 'no_price' })
    offer = supplier
    assert.equal(sent, before)
  })

  await suite.test('a pause or deletion blocks an unsent order and releases its hold', async () => {
    const before = sent
    const paused = async (deleted: number | null) => {
      await weekLater()
      answer = { rows: [...all, { domain: `woche-${week}.example`, links: 1, rank: 5 }] }
      const at = await start(plan.id)
      assert.partialDeepStrictEqual(await runAt(plan.id, at), { status: 'started', reason: null })
      await svc.pauseSchedule(manager, a, plan.id)
      const mark = (value: number | null) =>
        t.admin.query('UPDATE jobs.automation_schedule SET deleted_at=$2 WHERE id=$1', [plan.id, value])
      await mark(deleted)
      await deliver()
      await mark(null)
      return runAt(plan.id, at)
    }
    assert.partialDeepStrictEqual(await paused(null), { status: 'failed', cost_cents: 0 })
    assert.equal(sent, before)
    await svc.resumeSchedule(manager, a, plan.id)
    assert.partialDeepStrictEqual(await paused(1), { status: 'failed', cost_cents: 0 })
    assert.equal(sent, before)
    const { rows } = await t.admin.query(
      'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    assert.deepEqual(rows, [{ reserved: 0 }])
    await svc.resumeSchedule(manager, a, plan.id)
  })

  await suite.test('a list already ordered is kept, whatever happens to its schedule', async () => {
    const withdrawals = [
      () => svc.pauseSchedule(manager, a, plan.id),
      () => svc.updateSchedule(manager, a, plan.id, { capPerRunCents: Cents.parse(price - 1) }),
      async () => svc.updateSchedule(await stamped(editor, a), a, plan.id, { name: 'Neuer Name' }),
    ]
    for (const withdraw of withdrawals) {
      onDispatch = withdraw
      const run = await complete(plan.id, all)
      onDispatch = undefined
      assert.ok(run.summary?.documentId)
      await svc.updateSchedule(manager, a, plan.id, {
        state: 'active',
        capPerRunCents: Cents.parse(price),
      })
    }
  })

  await suite.test('without a spending allowance of its creator nothing is bought', async () => {
    const allow = (cents: number) =>
      t.admin.query(
        `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
         VALUES(gen_random_uuid(),'person',$1,'cents','monthly',$2)
         ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=excluded.maximum`,
        [owner.subject, cents],
      )
    const before = { sent, orders: await orders() }
    for (const cents of [0, price - 1]) {
      await allow(cents)
      const run = await check(plan.id, all)
      assert.partialDeepStrictEqual(run, {
        status: 'blocked_budget',
        reason: 'denied',
        market_order_id: null,
      })
    }
    assert.deepEqual({ sent, orders: await orders() }, before)
    // Withdrawn between the reservation and the dispatch.
    await allow(10_000)
    await weekLater()
    const at = await start(plan.id)
    assert.equal((await runAt(plan.id, at)).status, 'started')
    await allow(0)
    await deliver()
    assert.equal(sent, before.sent)
    assert.equal((await runAt(plan.id, at)).status, 'failed')
    await allow(10_000)
    await complete(plan.id, all)
    assert.equal(sent, before.sent + 1)
  })

  await suite.test('only an offer the planner can read allows a schedule', () => {
    const scope = { org, site: a, customer: customerA }
    const own = marketSupplier(t, a)
    assert.equal(
      providerHub(t.app, randomBytes(32), { marketSupplier: own }).lookupMarket(scope),
      undefined,
    )
    assert.equal(providerHub(t.app, randomBytes(32)).lookupMarket(scope), undefined)
    const simulated = providerHub(t.app, randomBytes(32), { marketSupplier: supplier })
    assert.equal(simulated.lookupMarket(scope), supplier)
  })

  await suite.test('only a new preview can authorize the conditional list', async () => {
    const scope = { kind: 'links', lostLinks: true } as const
    await assert.rejects(svc.updateSchedule(manager, a, plan.id, { scope }), fault('invalid_request'))
    const limits = { perRunCents: 2 * price, perMonthCents: 10_000 }
    const shown = await plans.preview(manager, a, { scheduleId: plan.id, scope, limits })
    assert.equal(shown.expected.perRunCents, 2 * price)
    assert.deepEqual(shown.expected.linkLists, [
      { list: 'referrers', rows: 1000, maximumCents: price },
      { list: 'lostLinks', rows: 1000, maximumCents: price },
    ])
    const previewId = shown.previewId ?? assert.fail()
    await assert.rejects(plans.save(other, a, { previewId }), Fault)
    await plans.save(manager, a, { previewId })
    await svc.updateSchedule(manager, a, plan.id, {
      rules: [lost(), { ...lost(), threshold: { metric: 'links_gained', value: 1 } }],
    })
  })

  await suite.test('room for one purchase cannot start a pair or leave a hold', async () => {
    const before = { sent, orders: await orders() }
    await svc.updateSchedule(manager, a, plan.id, { capPerRunCents: Cents.parse(price) })
    assert.equal((await check(plan.id, all)).reason, 'run_cap_exceeded')
    const spent = await t.admin.query<{ cents: number }>(
      `SELECT jobs.automation_month_spent(s,0,9223372036854775807)::int cents
       FROM jobs.automation_schedule s WHERE id=$1`,
      [plan.id],
    )
    await svc.updateSchedule(manager, a, plan.id, {
      capPerRunCents: Cents.parse(2 * price),
      capPerMonthCents: Cents.parse(spent.rows[0]!.cents + price),
    })
    assert.equal((await check(plan.id, all)).reason, 'month_cap_exceeded')
    await svc.updateSchedule(manager, a, plan.id, { capPerMonthCents: Cents.parse(10_000) })
    const wallet = await t.admin.query<{ balance: number }>(
      'SELECT balance FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    try {
      await t.admin.query('UPDATE billing.wallet SET balance=reserved+$2 WHERE organization_id=$1', [
        org,
        price,
      ])
      assert.equal((await check(plan.id, all)).status, 'blocked_budget')
    } finally {
      await t.admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
        org,
        wallet.rows[0]!.balance,
      ])
    }
    assert.deepEqual({ sent, orders: await orders() }, before)
  })

  const cutRows = [{ ...strong, domain: 'unknown.example' }]
  const weeklyCut = async (extra: 'cut' | 'failed' | 'gap') => {
    await check(plan.id, cutRows, { partial: true, total: 5000, extra })
    await deliver()
    const run = await runAt(plan.id, slot)
    assert.equal(run.status, 'completed')
    return run.summary
  }
  await suite.test('the first cut loss list counts only losses since the full domain list', async () => {
    await complete(plan.id, [second, strong])
    const before = (await alerts(plan.id)).length
    assert.equal((await weeklyCut('gap'))?.lostPartial, true)
    const fired = await alerts(plan.id)
    assert.equal(fired.length, before + 1)
    assert.partialDeepStrictEqual(fired.at(-1)?.detail, {
      metric: 'links_lost',
      count: 2,
      lostLinkCount: 3,
      domains: [{ domain: 'journal1.example' }, { domain: strong.domain }],
    })
    await complete(plan.id, [second])
    assert.equal((await alerts(plan.id)).length, fired.length)
  })

  await suite.test(
    'complete lists release the second hold and only a cut triggers a second buy',
    async () => {
      const before = sent
      const reserved = async () =>
        (
          await t.admin.query<{ reserved: number }>(
            'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
            [org],
          )
        ).rows[0]!.reserved
      await weekLater()
      answer = { rows: [second, strong] }
      const full = await start(plan.id)
      assert.equal((await runAt(plan.id, full)).cost_cents, 2 * price)
      assert.equal(await reserved(), 2 * price)
      await deliver()
      assert.equal(await reserved(), 0)
      assert.equal((await runAt(plan.id, full)).cost_cents, price)
      assert.equal(sent, before + 1)
      const fullRun = await runAt(plan.id, full)
      const unused = fullRun.lost_order_id
      assert.ok(unused)
      const page = await runService(t.app).list(manager, a, { scheduleId: plan.id })
      assert.ok(page.items.some((item) => item.id === fullRun.market_order_id))
      assert.ok(!page.items.some((item) => item.id === unused))
      const previous = (await alerts(plan.id)).length
      await complete(plan.id, [second, strong, { ...strong, domain: 'new.example' }])
      const gained = await alerts(plan.id)
      assert.equal(gained.length, previous + 1)
      assert.partialDeepStrictEqual(gained.at(-1)?.detail, { metric: 'links_gained', count: 1 })
      const cut = await check(plan.id, [{ ...strong, domain: 'unknown.example' }], {
        partial: true,
        total: 5000,
      })
      await deliver()
      const result = await runAt(plan.id, slot)
      assert.partialDeepStrictEqual(result, { status: 'completed', cost_cents: 2 * price })
      assert.equal(sent, before + 4)
      assert.equal(await reserved(), 0)
      const fired = await alerts(plan.id)
      assert.equal(fired.length, gained.length + 1)
      assert.partialDeepStrictEqual(fired.at(-1)?.detail, {
        metric: 'links_lost',
        count: 2,
        domains: [{ domain: strong.domain, authority: 62 }],
      })
      const { rows } = await t.admin.query<{ id: string }>(
        'SELECT lost_order_id id FROM jobs.automation_run WHERE id=$1',
        [cut.id],
      )
      const order = rows[0]!.id
      assert.partialDeepStrictEqual(await svc.jobBackref(manager, a, order), { jobKind: 'market' })
      await assert.rejects(svc.jobBackref(other, a, order), Fault)
      const reused = await start(plan.id)
      await deliver()
      assert.partialDeepStrictEqual(await runAt(plan.id, reused), { status: 'completed', cost_cents: 0 })
      assert.equal(sent, before + 4)
      assert.equal((await alerts(plan.id)).length, fired.length)
    },
  )

  const cutAnswer = { rows: cutRows, partial: true, total: 5000 }
  const lastMessage = async () => {
    const { rows } = await t.admin.query<{ message: string }>(
      `SELECT message FROM app.automation_notification WHERE schedule_id=$1 AND event='finished'
       ORDER BY created_at DESC LIMIT 1`,
      [plan.id],
    )
    return rows[0]?.message ?? ''
  }

  await suite.test(
    'recovery wakes only the main order, then reports a newly discovered old loss',
    async () => {
      const before = sent
      const count = (await alerts(plan.id)).length
      await weekLater()
      answer = { ...cutAnswer, extra: 'late' }
      const at = await start(plan.id)
      const run = await runAt(plan.id, at)
      assert.ok(run.market_order_id && run.lost_order_id)
      const main = run.market_order_id
      await worker.process((tx) => marketOrders.supplierDown(tx, main))
      assert.ok(await marketOrders.supplierUp(worker))
      const due = await t.admin.query(
        'SELECT next_check_at>$2 AS waiting FROM jobs.market_order WHERE id=$1',
        [run.lost_order_id, Date.now()],
      )
      assert.deepEqual(due.rows, [{ waiting: true }])
      await deliver()
      assert.equal(sent, before + 1)
      assert.equal((await runAt(plan.id, at)).status, 'started')
      await deliver()
      assert.equal(sent, before + 2)
      assert.partialDeepStrictEqual(await runAt(plan.id, at), {
        status: 'completed',
        cost_cents: price * 2,
      })
      const fired = await alerts(plan.id)
      assert.equal(fired.length, count + 1)
      assert.partialDeepStrictEqual(fired.at(-1)?.detail, {
        metric: 'links_lost',
        count: 1,
        domains: [{ domain: 'late.example', authority: 62 }],
      })
      await t.admin.query('BEGIN')
      try {
        await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
        const doc = (await runAt(plan.id, at)).summary?.lostDocumentId
        const losses = async () =>
          (
            await t.admin.query<{ lost: { domain: string }[] | null }>(
              "SELECT jobs.automation_link_losses(r)->'lost' AS lost FROM jobs.automation_run r WHERE id=$1",
              [run.id],
            )
          ).rows[0]!.lost
        assert.ok((await losses())?.some((x) => x.domain === 'late.example'))
        for (const current of [true, false]) {
          await t.admin.query(
            "UPDATE data.domain_observation SET partial=((document_id=$1)=$2::boolean) WHERE module='lostLinks'",
            [doc, current],
          )
          assert.equal(
            (await losses())?.some((x) => x.domain === 'late.example'),
            false,
          )
        }
        await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER USER')
        await t.admin.query(
          `UPDATE data.document SET body=jsonb_set(body,'{links}',(
          SELECT jsonb_agg(CASE WHEN x->>'from'='https://late.example/article'
            THEN x||jsonb_build_object('lost',body->'date') ELSE x END)
          FROM jsonb_array_elements(body->'links') x)) WHERE id=$1 AND kind='marketLinks'`,
          [doc],
        )
        assert.ok((await losses())?.some((x) => x.domain === 'late.example'))
        await t.admin.query(
          "UPDATE data.domain_observation SET row_limit=100 WHERE document_id<>$1 AND module='lostLinks'",
          [doc],
        )
        assert.equal(await losses(), null)
      } finally {
        await t.admin.query('ROLLBACK')
      }
      await complete(plan.id, [second, { ...strong, domain: 'new.example' }])
      assert.equal(
        (await alerts(plan.id)).length,
        fired.length,
        'the full list must not repeat zeitung.example',
      )
    },
  )

  await suite.test('a missing week keeps the last loss date as the baseline', async () => {
    await weeklyCut('cut')
    const before = (await alerts(plan.id)).length
    assert.equal((await weeklyCut('failed'))?.lostMissing, true)
    await weeklyCut('gap')
    const fired = await alerts(plan.id)
    assert.equal(fired.length, before + 1)
    assert.partialDeepStrictEqual(fired.at(-1)?.detail, {
      metric: 'links_lost',
      count: 1,
      domains: [{ domain: 'gap.example' }],
    })
    await weeklyCut('gap')
    assert.equal((await alerts(plan.id)).length, fired.length)
  })

  await suite.test('cut, full and cut weeks never repeat a loss from the full comparison', async () => {
    await complete(plan.id, [second, { ...strong, domain: 'gap.example' }])
    await weeklyCut('cut')
    const before = (await alerts(plan.id)).length
    await complete(plan.id, [second])
    const fired = await alerts(plan.id)
    assert.equal(fired.length, before + 1)
    assert.partialDeepStrictEqual(fired.at(-1)?.detail, {
      metric: 'links_lost',
      count: 1,
      domains: [{ domain: 'gap.example' }],
    })
    await weeklyCut('gap')
    const latest = await alerts(plan.id)
    assert.equal(latest.length, fired.length + 1)
    assert.partialDeepStrictEqual(latest.at(-1)?.detail, {
      metric: 'links_lost',
      count: 2,
      domains: [{ domain: 'journal1.example' }, { domain: strong.domain }],
    })
  })

  await suite.test(
    'the loss list can arrive after midnight and discloses a cut even without comparison',
    async () => {
      await svc.updateSchedule(manager, a, plan.id, {
        rules: [lost(), { ...lost(), event: 'finished', threshold: null }],
      })
      await check(plan.id, cutRows, { partial: true, total: 5000, extra: 'cut' })
      await deliver()
      const run = await runAt(plan.id, slot)
      assert.partialDeepStrictEqual(run.summary, { complete: false, lostPartial: true })
      assert.match(await lastMessage(), /Verlustliste ist nur ein Auszug|loss list is only an excerpt/)
      await t.admin.query('BEGIN')
      try {
        await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
        await t.admin.query(
          `UPDATE data.domain_observation SET observed_day=to_char(observed_day::date-1,'YYYY-MM-DD')
         WHERE module='referrers' AND document_id=$1`,
          [run.summary?.documentId],
        )
        const result = await t.admin.query(
          'SELECT jobs.automation_link_losses(r) IS NOT NULL AS compared FROM jobs.automation_run r WHERE id=$1',
          [run.id],
        )
        assert.deepEqual(result.rows, [{ compared: true }])
      } finally {
        await t.admin.query('ROLLBACK')
      }
      await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
      await t.admin.query(
        "UPDATE data.domain_observation SET erased_at=1 WHERE module='referrers' AND erased_at IS NULL",
      )
      await t.admin.query('ALTER TABLE data.domain_observation ENABLE TRIGGER USER')
      await check(plan.id, cutRows, { partial: true, total: 5000, extra: 'cut' })
      await deliver()
      assert.match(
        await lastMessage(),
        /Verlustliste.*Vergleich war nicht möglich|loss list.*comparison was not possible/,
      )
    },
  )

  await suite.test(
    'a shorter same-day loss list is neither bought again nor saved for comparison',
    async () => {
      const run = await runAt(plan.id, slot)
      assert.ok(run.summary?.lostDocumentId)
      await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
      await t.admin.query(
        "UPDATE data.domain_observation SET row_limit=100 WHERE document_id=$1 AND module='lostLinks'",
        [run.summary.lostDocumentId],
      )
      await t.admin.query('ALTER TABLE data.domain_observation ENABLE TRIGGER USER')
      const before = sent
      const alertsBefore = await alerts(plan.id)
      const at = await start(plan.id)
      await deliver()
      const result = await runAt(plan.id, at)
      assert.partialDeepStrictEqual(result, {
        status: 'completed',
        cost_cents: 0,
        lost_order_id: null,
        summary: { lostMissing: true },
      })
      assert.equal(result.summary?.lostDocumentId, undefined)
      assert.equal(sent, before)
      assert.deepEqual(await alerts(plan.id), alertsBefore)
    },
  )

  await suite.test(
    'a failed extra order leaves the main delivery and explains the missing list',
    async () => {
      const before = sent
      await check(plan.id, cutRows, { partial: true, total: 5000, extra: 'failed' })
      await deliver()
      const run = await runAt(plan.id, slot)
      assert.equal(sent, before + 2)
      assert.partialDeepStrictEqual(run, {
        status: 'completed',
        cost_cents: price,
        summary: { complete: false, lostMissing: true },
      })
      assert.ok(run.summary?.documentId)
      assert.match(await lastMessage(), /Verlustliste fehlt|loss list is missing/)
    },
  )

  await suite.test('a shorter same-day purchase cannot trigger the extra order', async () => {
    const run = await runAt(plan.id, slot)
    await t.admin.query('ALTER TABLE data.domain_observation DISABLE TRIGGER USER')
    await t.admin.query(
      "UPDATE data.domain_observation SET row_limit=100 WHERE document_id=$1 AND module='referrers'",
      [run.summary?.documentId],
    )
    await t.admin.query('ALTER TABLE data.domain_observation ENABLE TRIGGER USER')
    const before = sent
    const at = await start(plan.id)
    await deliver()
    assert.equal(sent, before)
    assert.partialDeepStrictEqual(await runAt(plan.id, at), {
      status: 'completed',
      lost_order_id: null,
      cost_cents: 0,
      summary: { complete: false, reused: true },
    })
  })

  await suite.test('an unresolved extra receipt blocks only a repeat of that purchase', async () => {
    const run = await check(plan.id, cutRows, { partial: true, total: 5000 })
    assert.ok(run.lost_order_id)
    await t.admin.query(
      "UPDATE jobs.market_order SET state='checking',sent_at=accepted_at WHERE id=$1 AND state='queued'",
      [run.lost_order_id],
    )
    await t.admin.query(
      "SELECT jobs.close_market_order(m,'unresolved',m.sent_at) FROM jobs.market_order m WHERE id=$1",
      [run.lost_order_id],
    )
    await reconcileAutomationCompletions(worker)
    assert.partialDeepStrictEqual(await runAt(plan.id, slot), {
      status: 'completed',
      summary: { complete: false, lostMissing: true },
    })
    const before = sent
    const next = await check(plan.id, cutRows, { partial: true, total: 5000 })
    assert.equal(sent, before + 1)
    assert.partialDeepStrictEqual(next, {
      status: 'completed',
      cost_cents: price,
      lost_order_id: null,
      summary: { lostMissing: true },
    })
    await t.admin.query(
      "UPDATE jobs.market_order SET state='failed' WHERE id=$1 AND state='unresolved'",
      [run.lost_order_id],
    )
  })

  await suite.test('a pause, a lower cap or switching off losses keeps the sent list only', async () => {
    for (const change of [
      () => svc.pauseSchedule(manager, a, plan.id),
      () => svc.updateSchedule(manager, a, plan.id, { capPerRunCents: Cents.parse(price) }),
      () => svc.updateSchedule(manager, a, plan.id, { scope: { kind: 'links' } }),
    ]) {
      const before = sent
      onDispatch = change
      await check(plan.id, cutRows, { partial: true, total: 5000 })
      onDispatch = undefined
      await deliver()
      const run = await runAt(plan.id, slot)
      assert.equal(sent, before + 1)
      assert.ok(run.summary?.documentId)
      assert.partialDeepStrictEqual(run, {
        status: 'completed',
        cost_cents: price,
        summary: { complete: false, lostMissing: true },
      })
      await svc.updateSchedule(manager, a, plan.id, {
        state: 'active',
        capPerRunCents: Cents.parse(2 * price),
      })
    }
  })

  await suite.test('switching off during the second purchase keeps both paid lists', async () => {
    const scope = { kind: 'links', lostLinks: true } as const
    const shown = await plans.preview(manager, a, { scheduleId: plan.id, scope })
    await plans.save(manager, a, { previewId: shown.previewId ?? assert.fail() })
    const sentBefore = sent
    const run = await check(plan.id, cutRows, { partial: true, total: 5000 })
    assert.equal(run.status, 'started')
    assert.equal(sent, sentBefore + 1)
    onDispatch = () => svc.updateSchedule(manager, a, plan.id, { scope: { kind: 'links' } })
    await deliver()
    onDispatch = undefined
    assert.equal(sent, sentBefore + 2)
    assert.equal(lostOrder, true)
    const done = await runAt(plan.id, slot)
    assert.partialDeepStrictEqual(done, { status: 'completed', cost_cents: price * 2 })
    assert.ok(done.summary?.documentId && done.summary.lostDocumentId)
    assert.notEqual(done.summary.documentId, done.summary.lostDocumentId)
    assert.equal(done.summary.lostMissing, undefined)
    assert.equal(done.summary.priceCents, price * 2)
    const { items } = await runService(t.app).list(manager, a, { scheduleId: plan.id })
    for (const [id, documentId] of [
      [done.market_order_id, done.summary.documentId],
      [done.lost_order_id, done.summary.lostDocumentId],
    ] as const) {
      assert.partialDeepStrictEqual(
        items.find((item) => item.id === id),
        {
          cost: { chargedCents: price, reservedCents: 0 },
          result: { documentId },
        },
      )
    }
    const before = sent
    await check(plan.id, cutRows, { partial: true, total: 5000 })
    assert.equal(sent, before + 1)
    assert.equal((await runAt(plan.id, slot)).lost_order_id, null)
  })

  await suite.test('an own supplier account is priced and held without the wallet', async () => {
    await weekLater()
    offer = marketSupplier(t, a)
    const { expected, paidFrom, availableCents, problems } = await plans.preview(manager, a, {
      scheduleId: plan.id,
    })
    const { perRunCents } = expected
    assert.ok(perRunCents > 0)
    assert.deepEqual([paidFrom, availableCents, problems], ['supplier', null, []])
    const at = await start(plan.id)
    const run = await runAt(plan.id, at)
    assert.partialDeepStrictEqual(run, { status: 'started', cost_cents: perRunCents })
    const { rows } = await t.admin.query<{ price: number; direct: boolean; reserved: number }>(
      `SELECT o.price,o.plan ? 'pricing' direct,w.reserved FROM jobs.market_order o
       JOIN billing.wallet w ON w.organization_id=o.organization_id WHERE o.id=$1`,
      [run.market_order_id],
    )
    assert.deepEqual(rows, [{ price: perRunCents, direct: true, reserved: 0 }])
    // Unclear at first it counts in full, after the review only what was charged.
    await t.admin.query('BEGIN')
    const settle = (state: string, charged: number | null) =>
      t.admin.query(
        `UPDATE jobs.market_order SET state=$2,sent_at=coalesce(sent_at,accepted_at),
           settled_at=coalesce(settled_at,accepted_at),charged=0,next_check_at=NULL,
           receipt=CASE WHEN $3::int IS NULL THEN NULL ELSE jsonb_build_object('chargedCents',$3::int) END
         WHERE id=$1`,
        [run.market_order_id, state, charged],
      )
    await settle('unresolved', null)
    await t.admin.query(
      `UPDATE jobs.automation_run SET status='failed',summary=jsonb_build_object('priceCents',cost_cents)
       WHERE id=$1`,
      [run.id],
    )
    await settle('failed', 0)
    assert.partialDeepStrictEqual(await runAt(plan.id, at), {
      status: 'failed',
      cost_cents: 0,
      summary: { priceCents: 0 },
    })
    await t.admin.query('ROLLBACK')
    // The next date waits for the open run, and for an open purchase a person made.
    const next = await runAt(plan.id, await start(plan.id))
    assert.partialDeepStrictEqual(next, { status: 'skipped', reason: 'previous_running' })
    await t.admin.query(
      "UPDATE jobs.automation_run SET status='failed',market_order_id=NULL,finished_at=1 WHERE id=$1",
      [run.id],
    )
    const open = await runAt(plan.id, await start(plan.id))
    assert.partialDeepStrictEqual(open, { status: 'skipped', reason: 'order_open' })
    offer = supplier
  })

  await suite.test('another website sees neither run nor order', async () => {
    const { rows } = await t.admin.query<{ id: string }>(
      'SELECT market_order_id id FROM jobs.automation_run WHERE market_order_id IS NOT NULL LIMIT 1',
    )
    const elsewhere = await stamped(owner, b)
    assert.deepEqual(await svc.jobLinks(elsewhere, b, [rows[0]!.id]), [])
    assert.equal(await svc.jobBackref(elsewhere, b, rows[0]!.id), null)
  })
  await suite.test('applying setup to all sites leaves the active schedule waiting', async () => {
    await setSetupModules(t, owner, ['backlinks'])
    const before = await orders()
    const at = await start(plan.id)
    assert.equal(await orders(), before)
    const result = await t.admin.query(
      'SELECT state,next_run_at=$2 AS waiting FROM jobs.automation_schedule WHERE id=$1',
      [plan.id, at],
    )
    assert.deepEqual(result.rows, [{ state: 'active', waiting: true }])
    await setSetupModules(t, owner, [])
  })

  await suite.test('without the backlinks module nothing is ordered', async () => {
    await t.admin.query("UPDATE app.organization SET disabled_modules='{backlinks}' WHERE id=$1", [org])
    await weekLater()
    const before = await orders()
    const at = await start(plan.id)
    assert.equal(await orders(), before)
    const schedule = await t.admin.query(
      'SELECT state,next_run_at=$2 AS waiting FROM jobs.automation_schedule WHERE id=$1',
      [plan.id, at],
    )
    assert.deepEqual(schedule.rows, [{ state: 'active', waiting: true }])
    await t.admin.query(
      "UPDATE app.organization SET disabled_modules='{content}',modules_version=modules_version+1 WHERE id=$1",
      [org],
    )
    await runAutomationPlannerTick(worker, undefined, Date.now, getMarket)
    const resumed = await runAt(plan.id, at)
    assert.notEqual(resumed.reason, 'creator_permission')
    assert.notEqual(resumed.reason, 'permission')
  })
})
