// Shared schedules after automation_end.sql: optional end date, ranking runs larger than one
// order, local keywords, "Run now" next to the planner, missed dates and checked time zones.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { automationService, importKeywords } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { sql } from 'drizzle-orm'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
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
  await t.admin.query('UPDATE billing.wallet SET balance=500000 WHERE organization_id=$1', [org])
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
  for (const part of [phrases.slice(0, 200), phrases.slice(200)])
    await importKeywords(t.app, manager, a, {
      ...market,
      device: 'desktop',
      location: null,
      tracked: true,
      maximumCents: 0,
      entries: part.map((phrase) => ({ phrase, topic: null })),
    })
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
    scope: { kind: 'tracking', depth: 10, filter: 'all', device: 'desktop' },
    rhythm: { frequency: 'daily', timeOfDay: '07:00', timezone: 'Europe/Berlin', startDate: today },
    capPerRunCents: Cents.parse(1),
    capPerMonthCents: Cents.parse(100000),
  }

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
