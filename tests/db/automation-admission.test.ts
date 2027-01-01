import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { automationService, cancelOrder, importKeywords, scheduleService } from '@crawlfoundry/core'
import { processAutomationDelivery, reconcileAutomationCompletions } from '@crawlfoundry/core/worker'
import { listScopes, type Database } from '@crawlfoundry/database'
import { exampleRates } from '../keyword-orders.ts'
import { setup, type TestSystem } from '../setup.ts'

const day = 86_400_000

async function plansFor(t: TestSystem, worker: Database) {
  const { a, owner, editor, org } = t.fixture
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [org])
  const actor = async (principal: typeof owner) => {
    const [scope] = await t.app.read(principal, (tx) => listScopes(tx, a))
    assert.ok(scope)
    return { ...principal, expectedAccess: scope.stamp }
  }
  const creator = await actor(owner)
  const buyer = await actor(editor)
  const { ids } = await importKeywords(t.app, creator, a, {
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
    source: 'manual',
    list: null,
    tracked: true,
    maximumCents: 0,
    entries: Array.from({ length: 8 }, (_, i) => ({ phrase: 'rosen feld ' + i, topic: null })),
  })
  const tomorrow = new Date(Date.now() + day).toISOString().slice(0, 10)
  const end = Date.parse(tomorrow) + day
  const rates = exampleRates({ validUntil: end + day })
  const svc = automationService(t.app, () => rates)
  const plan = async (index: number, cap = 100) => {
    const input: CreateScheduleInput = {
      name: 'Rosen ' + index,
      toolKind: 'tracking',
      scope: {
        kind: 'tracking',
        filter: 'selected',
        keywordIds: [ids[index]!],
        depth: 10,
        protect: true,
      },
      rhythm: {
        frequency: 'daily',
        timezone: 'UTC',
        startDate: tomorrow,
        endDate: tomorrow,
        timeOfDay: '08:00',
      },
      capPerRunCents: Cents.parse(cap),
      capPerMonthCents: Cents.parse(1000),
    }
    const schedule = await svc.createSchedule(creator, a, input)
    const slotAt = schedule.nextRunAt
    assert.ok(slotAt)
    const job = {
      v: 1,
      scheduleId: schedule.id,
      slotAt,
      toolKind: schedule.toolKind,
      estimatedRunCents: schedule.estimatedRunCents,
    } as const
    const deliver = (now = slotAt, payload = job, card = rates) =>
      processAutomationDelivery(
        worker,
        payload,
        () => card,
        () => now,
      )
    const orders = async () =>
      (
        await t.admin.query<{ id: string; state: string; actor: string }>(
          'SELECT id,state,actor FROM jobs.keyword_order WHERE automation_schedule_id=$1',
          [schedule.id],
        )
      ).rows
    const read = () => svc.getSchedule(creator, a, schedule.id)
    const completed = (at: number) =>
      t.admin.query(
        `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,created_at,finished_at)
      VALUES ($1,$2,$3,$4,'completed',7,$2,$2)`,
        [schedule.id, at, a, org],
      )
    return { schedule, slotAt, job, deliver, orders, read, completed }
  }
  return { creator, buyer, plan, rates, svc, tomorrow, end }
}

// Only the planner claims local, simulated orders. No supplier worker is running.
await test('automation checks the live slot, caller and remaining authorization', async (suite) => {
  await using t = await setup()
  const { a, owner, editor, org } = t.fixture
  const worker = await t.worker()
  await using close = new AsyncDisposableStack()
  close.defer(() => worker.close())
  const { creator, buyer, plan, rates, svc, tomorrow, end } = await plansFor(t, worker)
  await suite.test('an early or mismatched delivery leaves the original slot untouched', async () => {
    const p = await plan(0)
    await p.deliver(p.slotAt - 1)
    assert.deepEqual(await p.orders(), [])
    await p.deliver(p.slotAt, { ...p.job, toolKind: 'audit' })
    assert.equal((await p.read()).nextRunAt, p.slotAt)
    assert.deepEqual(await p.orders(), [])
    await p.deliver()
    const [order] = await p.orders()
    assert.ok(order)
    assert.equal((await cancelOrder(t.app, creator, a, 'keywords', order.id)).cancelled, true)
    await reconcileAutomationCompletions(worker)
    await p.deliver()
    assert.equal((await p.orders()).length, 1)
    assert.partialDeepStrictEqual((await p.read()).recentRuns, [
      { status: 'failed', reason: 'cancelled', costCents: 0 },
    ])
  })
  await suite.test('the last pending slot cannot start after the exclusive end', async () => {
    const p = await plan(1)
    await p.deliver(end)
    await p.deliver(end + 1)
    assert.deepEqual(await p.orders(), [])
    assert.equal((await p.read()).nextRunAt, null)
  })
  await suite.test('a restored epoch and an expired price cannot admit an order', async () => {
    const stale = await plan(2)
    await t.admin.query('UPDATE jobs.automation_schedule SET epoch=$1 WHERE id=$2', [
      randomUUID(),
      stale.schedule.id,
    ])
    await stale.deliver()
    assert.deepEqual(await stale.orders(), [])
    assert.equal((await stale.read()).state, 'paused')
    const expired = await plan(3)
    await expired.deliver(expired.slotAt, expired.job, { ...rates, validUntil: expired.slotAt })
    assert.deepEqual(await expired.orders(), [])
    assert.equal((await expired.read()).recentRuns[0]?.reason, 'no_quote')
  })
  await suite.test('partial updates must keep both spending limits consistent', async () => {
    const p = await plan(4)
    await assert.rejects(
      svc.updateSchedule(creator, a, p.schedule.id, { capPerMonthCents: Cents.parse(99) }),
      { code: 'invalid_request' },
    )
    await assert.rejects(
      svc.updateSchedule(creator, a, p.schedule.id, { capPerRunCents: Cents.parse(1001) }),
      { code: 'invalid_request' },
    )
    await assert.rejects(svc.updateSchedule(creator, a, p.schedule.id, { capPerRunCents: null }), {
      code: 'invalid_request',
    })
    assert.partialDeepStrictEqual(await p.read(), { capPerMonthCents: 1000, capPerRunCents: 100 })
  })
  await suite.test('a second buyer starts a paid schedule without becoming its payer', async () => {
    const p = await plan(4)
    const run = await svc.runNow(buyer, a, p.schedule.id)
    assert.equal(run.status, 'started')
    assert.equal(run.requestedBy, editor.subject)
    assert.equal((await p.orders())[0]?.actor, owner.subject)
  })
  await suite.test('duplicate IDs in a bulk command consume one decision per schedule', async () => {
    const p = await plan(5, 0)
    const cmd = { action: 'run_now' as const, ids: [p.schedule.id, p.schedule.id] }
    for (const result of [
      await svc.bulkWorkspaceAction(creator, a, cmd),
      await svc.bulkOrganizationAction(creator, org, cmd),
    ]) {
      assert.equal(result.affected, 1)
      assert.deepEqual(result.failed, [])
      assert.deepEqual(
        result.started.map((r) => r.reason),
        ['run_cap_exceeded'],
      )
    }
    assert.equal((await p.read()).runCount, 2)
    assert.deepEqual(await p.orders(), [])
  })
  await suite.test(
    'run now returns the stored receipt even if the connection ends after commit',
    async () => {
      const p = await plan(6)
      let committed = false
      const interrupted = automationService(
        {
          ...t.app,
          read: (user, fn) =>
            committed ? Promise.reject(new Error('read after commit')) : t.app.read(user, fn),
          write: async (user, fn) => {
            const result = await t.app.write(user, fn)
            committed = true
            return result
          },
        },
        () => rates,
      )
      const receipt = await interrupted.runNow(creator, a, p.schedule.id)
      assert.ok(committed)
      assert.equal(receipt.status, 'started')
      assert.deepEqual(receipt, (await p.read()).recentRuns[0])
      assert.equal((await p.orders()).length, 1)
    },
  )
  await suite.test('a client budget blocks one slot once, even on redelivery', async () => {
    const p = await plan(3)
    const client = t.fixture.customerA
    await t.admin.query(
      "INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'customer',$1,'cents','monthly',0)",
      [client],
    )
    try {
      await p.deliver()
      await p.deliver()
      assert.deepEqual(await p.orders(), [])
      const { recentRuns } = await p.read()
      assert.equal(recentRuns.length, 1)
      assert.partialDeepStrictEqual(recentRuns[0], {
        status: 'blocked_budget',
        reason: 'denied',
        costCents: 0,
      })
    } finally {
      await t.admin.query(
        "UPDATE billing.budget SET maximum=2147483647 WHERE kind='customer' AND subject=$1 AND unit='cents'",
        [client],
      )
    }
  })
  await suite.test('a used up organization limit declines the run instead of failing it', async () => {
    const p = await plan(3)
    const { rows } = await t.admin.query<{ id: string; maximum: number }>(
      "SELECT id,maximum FROM billing.budget WHERE kind='organization' AND subject=$1 AND unit='cents'",
      [org],
    )
    assert.ok(rows.length)
    const limit = (cents: number | null) =>
      Promise.all(
        rows.map((b) =>
          t.admin.query('UPDATE billing.budget SET maximum=$2 WHERE id=$1', [b.id, cents ?? b.maximum]),
        ),
      )
    await limit(0)
    await p.deliver().finally(() => limit(null))
    assert.deepEqual(await p.orders(), [])
    assert.partialDeepStrictEqual((await p.read()).recentRuns, [
      { status: 'blocked_budget', reason: 'denied', costCents: 0 },
    ])
  })
  await suite.test('a schedule stops buying when its creator may not spend any more', async () => {
    const p = await plan(3)
    const limit = (cents: number) =>
      t.admin.query("UPDATE billing.budget SET maximum=$2 WHERE kind='member' AND subject=$1", [
        org + ':' + owner.subject,
        cents,
      ])
    await limit(0)
    const run = await svc.runNow(buyer, a, p.schedule.id).finally(() => limit(2147483647))
    assert.deepEqual([run.status, run.reason], ['blocked_budget', 'denied'])
    assert.deepEqual(await p.orders(), [])
    assert.equal((await svc.runNow(buyer, a, p.schedule.id)).status, 'started')
    assert.equal((await p.orders()).length, 1)
  })
  await suite.test('a historical calendar shows the actual charge in the selected window', async () => {
    const p = await plan(7)
    const slot = Date.now() - 90 * day
    await p.completed(slot)
    const startDate = new Date(slot).toISOString().slice(0, 10)
    for (const options of [{ workspaceId: a }, { organizationId: org }]) {
      const { days } = await svc.getCalendar(creator, { ...options, startDate })
      const charged = days.flatMap((d) => d.items).find((item) => item.slotAt === slot)
      assert.equal(charged?.estimatedCostCents, 7)
    }
  })
  await suite.test('a separate run on the same day does not hide a scheduled charge', async () => {
    const p = await plan(7)
    const prior = p.slotAt - 3_600_000
    await p.completed(prior)
    const events = async () =>
      (await svc.getCalendar(creator, { workspaceId: a, startDate: tomorrow })).days
        .flatMap((day) => day.items)
        .filter((item) => item.scheduleId === p.schedule.id)
        .map((item) => [item.slotAt, item.estimatedCostCents])
    assert.deepEqual(await events(), [
      [prior, 7],
      [p.slotAt, p.schedule.estimatedRunCents],
    ])
    await p.deliver()
    assert.deepEqual(await events(), [
      [prior, 7],
      [p.slotAt, p.schedule.estimatedRunCents],
    ])
  })
  await suite.test(
    'the preview includes existing audit reservations and replaces the edited plan',
    async () => {
      await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      const { version } = await svc.policy(creator)
      await svc.savePolicy(creator, { version, siteRuns: 1, accountRuns: 1 })
      const date = new Date()
      const input: CreateScheduleInput = {
        name: 'Audit',
        toolKind: 'audit',
        scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
        rhythm: {
          frequency: 'once',
          startDate: date.toISOString().slice(0, 10),
          timeOfDay: '23:55',
          timezone: date.getUTCHours() >= 22 ? 'America/New_York' : 'UTC',
        },
      }
      const existing = await svc.createSchedule(creator, a, input)
      const plans = scheduleService(t.app, { automation: svc })
      const { scope, rhythm } = input
      const second = await plans.preview(creator, a, { tool: 'audit', scope, rhythm })
      assert.partialDeepStrictEqual(second, {
        previewId: null,
        problems: ['quota'],
        quota: { sitePlanned: 2, siteLimit: 1, accountPlanned: 2, accountLimit: 1, exceeded: true },
      })
      assert.deepEqual(second.quota?.conflict, { scope: 'site', runs: 2, limit: 1 })
      const daily = await plans.preview(creator, a, {
        scheduleId: existing.id,
        scope,
        rhythm: { ...rhythm, frequency: 'daily' },
      })
      assert.ok(daily.quota?.conflict && daily.quota.conflict.runs > daily.quota.conflict.limit)
      assert.equal(daily.previewId, null)
      const edited = await plans.preview(creator, a, { scheduleId: existing.id, scope, rhythm })
      assert.partialDeepStrictEqual(edited, {
        problems: [],
        quota: { sitePlanned: 1, accountPlanned: 1, exceeded: false },
      })
    },
  )
})
