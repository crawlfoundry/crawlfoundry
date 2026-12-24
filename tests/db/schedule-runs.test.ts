// Shared schedules after automation_end.sql: optional end date, ranking runs larger than one
// order, local keywords, "Run now" next to the planner, missed dates and checked time zones.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { automationService, Fault, importKeywords } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { sql } from 'drizzle-orm'
import { bind, keywordWork, listScopes, type Principal } from '@crawlfoundry/database'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { computeNextRunAt } from '@crawlfoundry/core/automation-schedule'
import { setup } from '../setup.ts'
import { exampleRates } from '../keyword-orders.ts'

const day = 86_400_000
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

await test('schedule end, ranking runs over 100 keywords, run now and missed dates', async (suite) => {
  await using t = await setup()
  const { a, c, org, owner, reader, other } = t.fixture
  const worker = await t.worker()
  // Close the worker queue before the database stops.
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  const manager = await stamped(owner, a)
  const viewer = await stamped(reader, a)
  const stranger = await stamped(other, c)
  const rates = exampleRates({ validUntil: Date.now() + 30 * day })
  const svc = automationService(t.app, () => rates)
  const today = isoDay(Date.now())
  const runs = async (id: string) =>
    (
      await t.admin.query<{ status: string; reason: string | null; slot_at: string; summary: unknown }>(
        'SELECT status,reason,slot_at,summary FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at',
        [id],
      )
    ).rows
  const due = (id: string, at: number) =>
    t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [at, id])
  const closeRuns = (id: string) =>
    t.admin.query(
      "UPDATE jobs.automation_run SET status='completed',finished_at=created_at WHERE schedule_id=$1 AND status IN ('claimed','started')",
      [id],
    )

  // 250 national keywords in two imports plus one local keyword and one mobile keyword.
  const phrases = Array.from({ length: 250 }, (_, i) => `gartenmoebel modell ${i + 1}`)
  const market = {
    market: 'DE',
    language: 'de',
    engine: 'google',
    source: 'manual',
    list: null,
  } as const
  const ids: string[] = []
  for (const part of [phrases.slice(0, 200), phrases.slice(200)]) {
    const imported = await importKeywords(t.app, manager, a, {
      ...market,
      device: 'desktop',
      location: null,
      tracked: true,
      maximumCents: 0,
      entries: part.map((phrase) => ({ phrase, topic: null })),
    })
    ids.push(...imported.ids)
  }
  await importKeywords(t.app, manager, a, {
    ...market,
    device: 'desktop',
    location: 'Berlin,Berlin,Germany',
    tracked: true,
    maximumCents: 0,
    entries: [{ phrase: 'gartenmoebel berlin', topic: null }],
  })
  await importKeywords(t.app, manager, a, {
    ...market,
    device: 'mobile',
    location: null,
    tracked: true,
    maximumCents: 0,
    entries: [{ phrase: 'gartenmoebel handy', topic: null }],
  })

  const tracking: CreateScheduleInput = {
    toolKind: 'tracking',
    name: 'Alle Rankings',
    scope: { kind: 'tracking', depth: 10, filter: 'all', device: 'desktop', protect: true },
    rhythm: { frequency: 'daily', timeOfDay: '07:00', timezone: 'Europe/Berlin', startDate: today },
    capPerRunCents: Cents.parse(1),
    capPerMonthCents: Cents.parse(100000),
  }

  await suite.test(
    'direct tracking applies the run and month caps without charging the wallet',
    async () => {
      // Only the local admission and settlement paths run. No delivery worker or supplier.
      const card = exampleRates({
        channel: 'selfhost',
        simulated: false,
        direct: {
          workspaceId: a,
          organizationId: org,
          customerId: t.fixture.customerA,
          grantId: randomUUID(),
        },
        // Measurement and protection of one keyword together cost 0.0015.
        serp10: '0.00075',
        eurPerUsd: '0.9',
      })
      const direct = automationService(t.app, () => card)
      const request = {
        ...tracking,
        scope: {
          kind: 'tracking',
          filter: 'selected',
          keywordIds: ids.slice(0, 101),
          depth: 10,
          protect: true,
        },
        capPerRunCents: Cents.parse(0),
        capPerMonthCents: Cents.parse(0),
      } satisfies CreateScheduleInput
      await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
      const preview = await direct.costPreview(manager, a, request)
      assert.partialDeepStrictEqual(preview, {
        mode: 'cents',
        itemCount: 101,
        pricePerRunCents: 15,
        exceedsRunCap: true,
        exceedsBalance: false,
      })
      const plan = await direct.createSchedule(manager, a, request)
      const orders = async () =>
        (
          await t.admin.query<{ id: string; exposure: number; price: number }>(
            'SELECT id,exposure,price FROM jobs.keyword_order WHERE automation_schedule_id=$1 ORDER BY exposure',
            [plan.id],
          )
        ).rows
      assert.equal(plan.estimatedRunCents, 15)
      // Old schedules stored an estimate of zero. Neither a stale estimate nor a zero cap authorizes a purchase.
      await t.admin.query('UPDATE jobs.automation_schedule SET estimated_run_cents=0 WHERE id=$1', [
        plan.id,
      ])
      await due(plan.id, Date.now() - 1000)
      await runAutomationPlannerTick(worker, () => card)
      assert.equal((await runs(plan.id)).at(-1)?.reason, 'run_cap_exceeded')
      assert.equal((await direct.getSchedule(manager, a, plan.id)).estimatedRunCents, 15)
      assert.equal((await direct.runNow(manager, a, plan.id)).reason, 'run_cap_exceeded')
      assert.deepEqual(await orders(), [])
      const cap = Cents.parse(15)
      await direct.updateSchedule(manager, a, plan.id, { capPerRunCents: cap, capPerMonthCents: cap })
      // The second order fails the separate direct-account allowance. The first must roll back.
      const limited = automationService(t.app, () => ({ ...card, riskLimitCents: 14 }))
      assert.equal((await limited.runNow(manager, a, plan.id)).status, 'blocked_budget')
      assert.deepEqual(await orders(), [])
      const start = () => direct.runNow(manager, a, plan.id)
      const attempts = await Promise.allSettled([start(), start()])
      const accepted = attempts.find((r) => r.status === 'fulfilled')
      assert.equal(accepted?.value.status, 'started')
      assert.equal(accepted?.value.costCents, 15)
      const failure: unknown = attempts.find((r) => r.status === 'rejected')?.reason
      assert.ok(failure instanceof Fault)
      assert.equal(failure.code, 'conflict')
      const dailyRemaining = async () =>
        (
          await t.admin.query<{ cents: number }>(
            `SELECT billing.direct_remaining($1,$2,$3,15,min(accepted_at))::integer AS cents
             FROM jobs.keyword_order WHERE automation_schedule_id=$4`,
            [a, org, t.fixture.customerA, plan.id],
          )
        ).rows[0]?.cents
      assert.equal(await dailyRemaining(), 0)
      const rows = await orders()
      assert.deepEqual(
        rows.map((r) => [r.exposure, r.price]),
        [
          [1, 0],
          [14, 0],
        ],
      )
      const claim = (id: string) =>
        keywordWork.claim(
          worker,
          {
            v: 1,
            id: OrderId.parse(id),
            workspaceId: a,
            organizationId: org,
          },
          card,
        )
      const [small, large] = rows
      assert.ok(small && large)
      assert.equal((await claim(small.id))?.allowed, true)
      // A queued order also checks the current cap at dispatch.
      await direct.updateSchedule(manager, a, plan.id, { capPerRunCents: Cents.parse(14) })
      assert.equal((await claim(large.id))?.allowed, false)
      await direct.updateSchedule(manager, a, plan.id, { capPerRunCents: cap })
      await t.admin.query(
        `UPDATE jobs.keyword_order SET state=CASE WHEN exposure=1 THEN 'completed' ELSE 'unresolved' END,
        sent_at=accepted_at,tags='[]',settled_at=$2,charged=0,lease_until=NULL,
        receipt=jsonb_build_object('costCents',least(exposure,3)) WHERE automation_schedule_id=$1`,
        [plan.id, Date.now()],
      )
      await reconcileAutomationCompletions(worker)
      const spent = async () => (await direct.getSchedule(manager, a, plan.id)).monthSpentCents
      assert.equal(await spent(), 15)
      assert.equal(await dailyRemaining(), 0)
      assert.equal((await direct.runNow(manager, a, plan.id)).reason, 'month_cap_exceeded')
      // Even a larger budget must not authorize the same unproven purchase.
      await direct.updateSchedule(manager, a, plan.id, { capPerMonthCents: Cents.parse(30) })
      assert.equal((await direct.runNow(manager, a, plan.id)).reason, 'conflict')
      const nextSlot = Date.now() + 1
      await due(plan.id, nextSlot)
      await runAutomationPlannerTick(
        worker,
        () => card,
        () => nextSlot,
      )
      assert.equal(
        (await runs(plan.id)).find((run) => Number(run.slot_at) === nextSlot)?.reason,
        'conflict',
      )
      assert.equal((await orders()).length, 2)
      await direct.updateSchedule(manager, a, plan.id, { capPerMonthCents: cap })
      await t.admin.query("UPDATE jobs.keyword_order SET state='failed' WHERE id=$1", [large.id])
      assert.equal(await spent(), 4)
      assert.equal(await dailyRemaining(), 11)
      const entry = (await direct.listWorkspaceSchedules(manager, a)).items.find(
        (row) => row.id === plan.id,
      )
      assert.equal(entry?.monthSpentCents, 4)
      const editing = await direct.costPreview(manager, a, { ...request, excludeScheduleId: plan.id })
      assert.partialDeepStrictEqual(editing, {
        mode: 'cents',
        monthSpentCents: 4,
        exceedsMonthCap: true,
      })
      // Replay the upgrade on a legacy run with a zero wallet price, including the idempotent retry.
      const migration = await readFile(
        new URL('../../packages/database/migrations/automation_exposure.sql', import.meta.url),
        'utf8',
      )
      const backfill = migration.slice(
        migration.indexOf('WITH costs AS'),
        migration.indexOf('-- A review'),
      )
      await t.admin.query(
        "UPDATE jobs.automation_run SET cost_cents=0 WHERE schedule_id=$1 AND status='failed'",
        [plan.id],
      )
      assert.equal((await t.admin.query(backfill)).rowCount, 1)
      assert.equal((await t.admin.query(backfill)).rowCount, 0)
      assert.equal(await spent(), 4)
      await direct.updateSchedule(manager, a, plan.id, { capPerMonthCents: Cents.parse(18) })
      assert.equal((await direct.runNow(manager, a, plan.id)).reason, 'month_cap_exceeded')
      assert.equal((await orders()).length, 2)
      assert.deepEqual(
        (
          await t.admin.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
            org,
          ])
        ).rows,
        [{ balance: 0, reserved: 0 }],
      )
      await direct.pauseSchedule(manager, a, plan.id)
    },
  )

  await t.admin.query('UPDATE billing.wallet SET balance=500000 WHERE organization_id=$1', [org])
  await suite.test('a run covers every keyword in orders of at most 100 under one ceiling', async () => {
    const preview = await svc.costPreview(manager, a, {
      toolKind: 'tracking',
      scope: tracking.scope,
      rhythm: tracking.rhythm,
    })
    assert.equal(preview.mode, 'cents')
    if (preview.mode !== 'cents') return
    // 250 national and one local desktop keyword. The mobile keyword is outside the scope.
    assert.equal(preview.itemCount, 251)
    assert.ok(preview.pricePerRunCents > 250)
    const plan = await svc.createSchedule(manager, a, tracking)
    // A ceiling below the price of all three orders blocks the whole run.
    const blocked = await svc.runNow(manager, a, plan.id)
    assert.equal(blocked.status, 'blocked_budget')
    assert.equal(blocked.reason, 'run_cap_exceeded')
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.keyword_order WHERE automation_schedule_id=$1', [plan.id]))
        .rowCount,
      0,
    )
    await svc.updateSchedule(manager, a, plan.id, {
      capPerRunCents: Cents.parse(preview.pricePerRunCents),
    })
    const started = await svc.runNow(manager, a, plan.id)
    assert.equal(started.status, 'started')
    const orders = await t.admin.query<{ items: number; price: number; location: boolean }>(
      `SELECT jsonb_array_length(plan#>'{quote,items}') AS items,price,
         EXISTS(SELECT FROM jsonb_array_elements(plan#>'{quote,items}') i JOIN data.keyword k ON k.id=(i->>'id')::uuid
           WHERE k.location<>'') AS location
       FROM jobs.keyword_order WHERE automation_schedule_id=$1 ORDER BY created_at,id`,
      [plan.id],
    )
    assert.deepEqual(
      orders.rows.map((r) => r.items).sort((x, y) => y - x),
      [100, 100, 51],
    )
    assert.ok(orders.rows.some((r) => r.location))
    const total = orders.rows.reduce((sum, r) => sum + r.price, 0)
    assert.equal(total, preview.pricePerRunCents)
    // The run books the price of all orders, and settles once all of them have settled.
    assert.equal(
      (
        await t.admin.query<{ cost: number }>(
          'SELECT cost_cents AS cost FROM jobs.automation_run WHERE id=$1',
          [started.id],
        )
      ).rows[0]?.cost,
      total,
    )
    await t.admin.query(
      `UPDATE jobs.keyword_order SET state='completed',charged=price,delivered=jsonb_array_length(plan#>'{quote,items}'),
         settled_at=$2 WHERE id=(SELECT id FROM jobs.keyword_order WHERE automation_schedule_id=$1 ORDER BY created_at,id LIMIT 1)`,
      [plan.id, Date.now()],
    )
    await reconcileAutomationCompletions(worker)
    assert.equal((await runs(plan.id)).at(-1)?.status, 'started')
    await t.admin.query(
      `UPDATE jobs.keyword_order SET state='completed',charged=price,delivered=jsonb_array_length(plan#>'{quote,items}'),
         settled_at=$2 WHERE automation_schedule_id=$1`,
      [plan.id, Date.now()],
    )
    await reconcileAutomationCompletions(worker)
    const done = (await runs(plan.id)).at(-1)
    assert.equal(done?.status, 'completed')
    assert.partialDeepStrictEqual(done?.summary, { delivered: 251, priceCents: total, orders: 3 })
  })

  await suite.test('readers and other organizations cannot plan or end a schedule', async () => {
    const plan = await svc.createSchedule(manager, a, {
      ...tracking,
      name: 'Rollen',
      capPerRunCents: Cents.parse(100000),
      state: 'paused',
    })
    await assert.rejects(svc.createSchedule(viewer, a, tracking), { code: 'forbidden' })
    await assert.rejects(
      svc.updateSchedule(viewer, a, plan.id, { rhythm: { ...tracking.rhythm, endDate: today } }),
      { code: 'forbidden' },
    )
    await assert.rejects(svc.createSchedule(stranger, a, tracking), { code: 'not_found' })
    await assert.rejects(
      svc.updateSchedule(stranger, a, plan.id, { rhythm: { ...tracking.rhythm, endDate: today } }),
      { code: 'not_found' },
    )
    await svc.deleteSchedule(manager, a, plan.id)
  })

  await suite.test('no run starts after the end date and a new end date reactivates', async () => {
    const audit: CreateScheduleInput = {
      toolKind: 'audit',
      name: 'Bis heute',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '07:00',
        timezone: 'UTC',
        startDate: today,
        endDate: today,
      },
    }
    // An end date in the past is refused by the service and by the database.
    await assert.rejects(
      svc.createSchedule(manager, a, {
        ...audit,
        rhythm: {
          ...audit.rhythm,
          startDate: isoDay(Date.now() - 3 * day),
          endDate: isoDay(Date.now() - day),
        },
      }),
      { code: 'invalid_request' },
    )
    const plan = await svc.createSchedule(manager, a, audit)
    assert.equal(plan.endsAt, Date.parse(today) + day)
    // Simulate the day after the end: the stored end date lies in the past now.
    await t.admin.query(
      `UPDATE jobs.automation_schedule SET rhythm=rhythm||jsonb_build_object('startDate',$2::text,'endDate',$2::text)
       WHERE id=$1`,
      [plan.id, isoDay(Date.now() - 2 * day)],
    )
    const ended = await svc.getSchedule(manager, a, plan.id)
    assert.equal(ended.state, 'ended')
    await assert.rejects(svc.runNow(manager, a, plan.id), { code: 'conflict' })
    await assert.rejects(svc.resumeSchedule(manager, a, plan.id), { code: 'conflict' })
    await due(plan.id, Date.now() - 60_000)
    await runAutomationPlannerTick(worker, undefined, () => Date.now())
    assert.deepEqual(await runs(plan.id), [])
    assert.equal(
      (
        await t.admin.query<{ next_run_at: string | null }>(
          'SELECT next_run_at FROM jobs.automation_schedule WHERE id=$1',
          [plan.id],
        )
      ).rows[0]?.next_run_at,
      null,
    )
    const unified = await svc.listWorkspaceSchedules(manager, a)
    assert.equal(unified.items.find((row) => row.id === plan.id)?.state, 'ended')
    // Renaming keeps the old end. A new end date or none reactivates the schedule.
    assert.equal((await svc.updateSchedule(manager, a, plan.id, { name: 'Umbenannt' })).state, 'ended')
    const again = await svc.updateSchedule(manager, a, plan.id, {
      rhythm: { ...audit.rhythm, startDate: today, endDate: isoDay(Date.now() + 7 * day) },
    })
    assert.equal(again.state, 'active')
    assert.ok(again.nextRunAt)
    const open = await svc.updateSchedule(manager, a, plan.id, {
      rhythm: { ...audit.rhythm, startDate: today, endDate: null },
    })
    assert.equal(open.endsAt, null)
    assert.equal(open.state, 'active')
    // The database refuses a past end date written through the app role as well.
    await assert.rejects(
      t.app.write(manager, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        const rhythm = { ...audit.rhythm, startDate: '2020-01-01', endDate: '2020-01-01' }
        await tx.execute(
          sql`SELECT jobs.update_automation_schedule(${a},${plan.id},${JSON.stringify({ rhythm })}::jsonb,NULL,NULL,false,'[]'::jsonb,0,1)`,
        )
      }),
    )
    await svc.deleteSchedule(manager, a, plan.id)
  })

  await suite.test('"Run now" never moves the planned date and a stale date moves on', async () => {
    const audit = await svc.createSchedule(manager, a, {
      toolKind: 'audit',
      name: 'Parallel',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm: { frequency: 'daily', timeOfDay: '07:00', timezone: 'UTC', startDate: today },
    })
    const planned = audit.nextRunAt
    assert.ok(planned)
    const now = await svc.runNow(manager, a, audit.id)
    assert.notEqual(now.status, 'failed')
    const after = await svc.getSchedule(manager, a, audit.id)
    assert.equal(after.nextRunAt, planned)
    await closeRuns(audit.id)
    // The planner already handled this date, but the schedule still names it.
    const slot = Date.now() - 60_000
    await t.admin.query(
      `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,created_at,finished_at)
       VALUES ($1,$2,$3,$4,'completed',0,$2,$2)`,
      [audit.id, slot, a, org],
    )
    await due(audit.id, slot)
    await runAutomationPlannerTick(worker, undefined, () => Date.now())
    const moved = await svc.getSchedule(manager, a, audit.id)
    assert.equal(moved.nextRunAt, computeNextRunAt(moved.rhythm, slot + 1, false))
    await svc.deleteSchedule(manager, a, audit.id)
  })

  await suite.test('missed dates show as one gap and the latest due date runs', async () => {
    const audit = await svc.createSchedule(manager, a, {
      toolKind: 'audit',
      name: 'Ausfall',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '07:00',
        timezone: 'UTC',
        startDate: isoDay(Date.now() - 10 * day),
      },
    })
    const old = Date.parse(isoDay(Date.now() - 5 * day) + 'T07:00:00Z')
    await due(audit.id, old)
    const now = Date.now()
    await runAutomationPlannerTick(worker, undefined, () => now)
    const [gap] = await runs(audit.id)
    assert.equal(gap?.status, 'skipped')
    assert.equal(gap?.reason, 'missed')
    const latest = (await svc.getSchedule(manager, a, audit.id)).nextRunAt
    assert.ok(latest && latest <= now && latest > now - day)
    assert.partialDeepStrictEqual(gap?.summary, { resumedAt: latest })
    await runAutomationPlannerTick(worker, undefined, () => now)
    const all = await runs(audit.id)
    assert.equal(all.length, 2)
    assert.equal(Number(all[1]?.slot_at), latest)
    assert.notEqual(all[1]?.reason, 'missed')
    await svc.deleteSchedule(manager, a, audit.id)
  })

  await suite.test('the database knows every stored time zone', async () => {
    const valid = async (timezone: string) =>
      (
        await t.admin.query<{ ok: boolean }>('SELECT jobs.valid_automation_rhythm($1) AS ok', [
          { frequency: 'daily', timeOfDay: '07:00', timezone, startDate: '2026-12-01' },
        ])
      ).rows[0]?.ok
    assert.equal(await valid('Europe/Berlin'), true)
    assert.equal(await valid('Mars/Olympus'), false)
    assert.equal(
      (
        await t.admin.query<{ ok: boolean }>('SELECT jobs.valid_automation_rhythm($1) AS ok', [
          {
            frequency: 'daily',
            timeOfDay: '07:00',
            timezone: 'UTC',
            startDate: '2026-12-10',
            endDate: '2026-12-01',
          },
        ])
      ).rows[0]?.ok,
      false,
    )
  })
})
