// A free schedule that looks at stored measurements and only reports (schedule_watch.sql,
// core/src/watch-alerts.ts): once per event, once per lasting state, nothing it cannot say.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import type { AutomationRunId } from '@crawlfoundry/contracts/automation'
import { shiftDay, windowDays, windowEnding } from '@crawlfoundry/contracts/monitoring'
import { automationService, scheduleService } from '@crawlfoundry/core'
import { askQuestion, claimWork, createTask, linkGapTask } from '@crawlfoundry/core/task-work'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, watch } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'

const day = 86_400_000

await test('watching reports what is stored and measures nothing', async (suite) => {
  await using t = await setup()
  const { a, c, org, owner, editor, reader, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const service = scheduleService(t.app, { automation: automationService(t.app) })
  const source = await connectSearch(t, a, owner.subject)

  // Clicks of the last seven days and of the days before, up to three days ago.
  // late: the newest day is that many days older than what was asked for.
  const store = (clicks: number, usual: number, late = 0) => {
    const { current, previous } = windowEnding(Date.now() - 3 * day, 30)
    const series = (period: typeof current, recent: number, late = 0) => {
      const days = Array.from({ length: windowDays(period) - late }, (_, i) => {
        const date = shiftDay(period.from, i)
        const value = date > shiftDay(period.to, -7) ? recent : usual
        return { date, clicks: value, impressions: 100, position: 6 }
      })
      const sum = days.reduce((all, row) => all + row.clicks, 0)
      const availableTo = shiftDay(period.to, -late)
      return {
        ...{ period, ...(late && { availableTo }), days },
        values: { clicks: sum, impressions: 3000, position: 6 },
      }
    }
    const report = {
      ...{ kind: 'search', totals: 'direct', partial: false, groups: {} },
      current: series(current, clicks, late),
      previous: series(previous, usual),
    }
    return t.admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
      source,
      report,
      Date.now(),
    ])
  }
  let slot = Date.now() - 60_000
  const look = async (id: string) => {
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [id, slot])
    await runAutomationPlannerTick(
      worker,
      () => undefined,
      () => slot,
    )
    await reconcileAutomationCompletions(worker)
    const { rows } = await t.admin.query<{ detail: { metric: string } & Record<string, unknown> }>(
      `DELETE FROM app.automation_notification WHERE schedule_id=$1 RETURNING detail`,
      [id],
    )
    return rows.map(({ detail }) => detail)
  }

  await store(10, 10)
  const plan = await service.save(owner, a, { tool: 'watch' })
  await suite.test('it is free, daily and starts with the usual limits', async () => {
    assert.deepEqual([plan.tool, plan.frequency, plan.estimatedRunCents], ['watch', 'daily', 0])
    assert.deepEqual(plan.limits, {
      ...{ perRunCents: null, perMonthCents: null, totalCents: null, maximumRuns: null },
    })
    assert.deepEqual(plan.alerts.map(({ event, threshold }) => threshold?.metric ?? event).sort(), [
      'clicks_drop',
      'failed',
      'measurement_stopped',
      'visits_drop',
    ])
    const unfit = { event: 'threshold_reached' as const, threshold: { metric: 'rank_drop', value: 3 } }
    await assert.rejects(
      service.save(owner, a, { tool: 'watch', alerts: [unfit as never] }),
      (error: Error & { code?: string }) => error.code === 'invalid_request',
    )
    await assert.rejects(service.save(reader, a, { tool: 'watch' }))
    await assert.rejects(service.save(other, a, { tool: 'watch' }))
  })

  await suite.test('a drop is told once, and again only after it was over', async () => {
    assert.deepEqual(await look(plan.id), [])
    await store(2, 10)
    const [hit, ...rest] = await look(plan.id)
    assert.partialDeepStrictEqual(hit, { metric: 'clicks_drop', threshold: 20, before: 70, now: 14 })
    assert.deepEqual(rest, [])
    assert.deepEqual(await look(plan.id), [])
    await store(10, 10)
    assert.deepEqual(await look(plan.id), [])
    await store(2, 10)
    assert.equal((await look(plan.id)).length, 1)
  })

  await suite.test('a source that brings no new days is told once', async () => {
    await store(10, 10, 9)
    const found = await look(plan.id)
    assert.deepEqual(
      found.map(({ metric, source, cause }) => [metric, source, cause]),
      [['measurement_stopped', 'search', 'late']],
    )
    assert.deepEqual(await look(plan.id), [])
    await store(10, 10)
    assert.deepEqual(await look(plan.id), [])
  })

  await suite.test('every new question of an agent is told exactly once', async () => {
    const saved = await service.saveAlert(owner, a, {
      scheduleId: plan.id,
      alert: { event: 'threshold_reached', threshold: { metric: 'tasks_waiting', value: 1 } },
    })
    assert.equal(saved.threshold?.metric, 'tasks_waiting')
    assert.deepEqual(await look(plan.id), [])
    const task = linkGapTask({ domain: 'magazin.example', reason: 'Links to three rivals' }, 'en')
    const { packageId } = await createTask(t.app, editor, a, task)
    await claimWork(t.app, editor, a, packageId, { key: randomUUID() })
    const question = 'Whom may I name as contact?'
    await askQuestion(t.app, editor, a, packageId, { question, key: randomUUID() })
    // What is younger than ten seconds waits for the next look.
    assert.deepEqual(await look(plan.id), [])
    await t.admin.query(
      `UPDATE jobs.automation_run SET summary=summary||jsonb_build_object('until',$2::bigint) WHERE schedule_id=$1`,
      [plan.id, Date.now() - 60_000],
    )
    await t.admin.query('ALTER TABLE data.task_step DISABLE TRIGGER USER')
    await t.admin.query('UPDATE data.task_step SET at=$2 WHERE package_id=$1', [
      packageId,
      Date.now() - 30_000,
    ])
    await t.admin.query('ALTER TABLE data.task_step ENABLE TRIGGER USER')
    const [hit, ...rest] = await look(plan.id)
    assert.partialDeepStrictEqual(hit, { metric: 'tasks_waiting', count: 1 })
    assert.deepEqual(
      (hit?.tasks as { kind: string }[]).map(({ kind }) => kind),
      ['question_open'],
    )
    assert.deepEqual(rest, [])
    await setTimeout(5)
    assert.deepEqual(await look(plan.id), [])
  })

  await suite.test('a module that is off has nothing to tell', async () => {
    await store(2, 10)
    const without = (modules: string[]) =>
      t.admin.query('UPDATE app.organization SET disabled_modules=$2 WHERE id=$1', [org, modules])
    await without(['googleSearch'])
    assert.deepEqual(await look(plan.id), [])
    await without([])
    assert.equal((await look(plan.id)).length, 1)
  })

  await suite.test('only the worker reads the facts of a run', async () => {
    const { rows } = await t.admin.query<{ id: AutomationRunId }>(
      'SELECT id FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at DESC LIMIT 1',
      [plan.id],
    )
    const { id } = rows[0] ?? assert.fail()
    assert.ok(await worker.process((tx) => watch.facts(tx, id)))
    await assert.rejects(t.app.read(owner, (tx) => watch.facts(tx, id)))
    await assert.rejects(
      t.app.write(owner, (tx) => tx.execute(sql`SELECT jobs.note_watch(${id},'[]'::jsonb)`)),
    )
    assert.deepEqual(await t.app.read(other, (tx) => listScopes(tx, a)), [])
    assert.deepEqual((await service.list(other, c)).items, [])
  })

  await suite.test('"Run now" looks once more and the trash keeps the runs', async () => {
    const run = await service.run(owner, a, plan.id)
    assert.deepEqual([run.status, run.costCents], ['completed', 0])
    const { trash } = await service.remove(owner, a, plan.id)
    assert.equal(trash?.kind, 'automation.schedule')
    assert.ok((await service.runs(owner, a, { scheduleId: plan.id })).items.length > 5)
  })
})
