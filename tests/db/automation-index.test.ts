// Alerts for pages that left the Google index (index_alerts.sql). A date reads stored checks, is
// finished in the same step and costs nothing. Only a confirmed loss alerts, exactly once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput, NotificationRuleInput } from '@crawlfoundry/contracts/automation'
import { automationService, Fault } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, type Principal } from '@crawlfoundry/database'
import { answer, connectSearch, watchPages } from './index-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'
import { setup } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'

const day = 86_400_000

await test('index alerts', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, reader: guest, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  // Editing is enough. Nothing is bought.
  const member = await stamped(editor, a)
  const svc = automationService(t.app)
  const fault = (code: string) => (error: unknown) => error instanceof Fault && error.code === code

  const watch = async (site: WorkspaceId, paths: string[]) =>
    watchPages(t, site, await connectSearch(t, site, owner.subject), paths)
  const read = (monitor: number, states: Record<string, number | null>) => answer(t, monitor, states)
  const nextDay = () =>
    t.admin.query('UPDATE data.index_page SET suspect_at=suspect_at-$1 WHERE suspect_at IS NOT NULL', [
      day,
    ])
  // Two answers on two days.
  const drop = async (monitor: number, states: Record<string, number>) => {
    await read(monitor, states)
    await nextDay()
    await read(monitor, states)
  }

  const rule = (value = 1): NotificationRuleInput => ({
    event: 'threshold_reached',
    enabled: true,
    threshold: { metric: 'index_dropped', value },
    channels: ['in_app'],
    recipients: [editor.subject],
    bundling: 'immediate',
  })
  const input = (change: Partial<CreateScheduleInput> = {}): CreateScheduleInput => ({
    toolKind: 'index',
    name: 'Google-Index',
    scope: { kind: 'index' },
    rhythm: {
      frequency: 'daily',
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
    },
    rules: [rule(), { ...rule(), event: 'finished', enabled: false, threshold: null }],
    ...change,
  })
  type Run = {
    status: string
    reason: string | null
    cost_cents: number
    summary: Record<string, unknown>
  }
  let slot = Date.now() - 600_000
  const run = async (id: string) => {
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [id, slot])
    await runAutomationPlannerTick(worker)
    await runAutomationPlannerTick(worker)
    const { rows } = await t.admin.query<Run>(
      'SELECT status,reason,cost_cents,summary FROM jobs.automation_run WHERE schedule_id=$1 AND slot_at=$2',
      [id, slot],
    )
    // The date is finished before any message is written.
    await reconcileAutomationCompletions(worker)
    await reconcileAutomationCompletions(worker)
    return rows[0]
  }
  const alerts = async (id: string) =>
    (
      await t.admin.query<{ recipient_user_id: string; detail: object; message: string }>(
        `SELECT recipient_user_id,detail,message FROM app.automation_notification
         WHERE schedule_id=$1 AND event='threshold_reached' ORDER BY created_at,id`,
        [id],
      )
    ).rows

  await suite.test('new functions keep their rights', () => checkFunctionAccess(t.admin))

  const paths = ['/a/', '/b/', '/c/', '/d/', '/e/', '/f/']
  const monitor = await watch(a, paths)
  await read(monitor, Object.fromEntries(paths.map((path) => [path, 1])))
  // Lost before anybody asked for alerts.
  await drop(monitor, { '/f/': 8 })
  const plan = await svc.createSchedule(member, a, input())

  await suite.test('one free schedule per website for members who may edit', async () => {
    assert.partialDeepStrictEqual(plan, {
      capPerRunCents: null,
      capPerMonthCents: null,
      estimatedRunCents: 0,
    })
    await assert.rejects(svc.createSchedule(member, a, input()), fault('conflict'))
    await assert.rejects(svc.createSchedule(other, a, input()), Fault)
    await assert.rejects(
      svc.createSchedule(
        member,
        a,
        input({ rules: [{ ...rule(), threshold: { metric: 'links_lost', value: 1 } }] }),
      ),
      fault('invalid_request'),
    )
    await assert.rejects(
      t.admin.query(`UPDATE jobs.automation_schedule SET scope='{"kind":"index","x":1}' WHERE id=$1`, [
        plan.id,
      ]),
      /automation_schedule_scope/,
    )
  })

  await suite.test('whoever may edit evaluates at once, everybody else is refused', async () => {
    const done = await svc.runNow(member, a, plan.id)
    assert.partialDeepStrictEqual(done, {
      status: 'completed',
      costCents: 0,
      summary: { checked: 0, dropped: 0 },
      requestedBy: editor.subject,
    })
    const viewer = await stamped(guest, a)
    await assert.rejects(svc.runNow(viewer, a, plan.id), { code: 'forbidden' })
    await assert.rejects(svc.runNow(other, a, plan.id), { code: 'not_found' })
  })

  await suite.test('nothing checked is no measurement', async () => {
    const result = await run(plan.id)
    assert.partialDeepStrictEqual(result, { status: 'completed', cost_cents: 0, reason: null })
    assert.partialDeepStrictEqual(result?.summary, { checked: 0, dropped: 0, pages: [] })
    assert.equal((await alerts(plan.id)).length, 0)
  })

  await suite.test('a first finding and a failed request are silent', async () => {
    await read(monitor, { '/a/': 2, '/b/': null })
    const result = await run(plan.id)
    assert.partialDeepStrictEqual(result?.summary, { checked: 1, dropped: 0 })
    assert.equal((await alerts(plan.id)).length, 0)
  })

  await suite.test('a confirmed loss alerts exactly once', async () => {
    await nextDay()
    await read(monitor, { '/a/': 2 })
    const result = await run(plan.id)
    assert.partialDeepStrictEqual(result?.summary, { dropped: 1, pages: [{ path: '/a/', reason: 2 }] })
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0], {
      recipient_user_id: editor.subject,
      message: 'Eine Seite ist nicht mehr im Google-Index: /a/.',
      detail: { metric: 'index_dropped', count: 1, pages: [{ path: '/a/', reason: 2 }] },
    })
    await read(monitor, { '/a/': 2, '/b/': 1 })
    await run(plan.id)
    assert.equal((await alerts(plan.id)).length, 1, 'the same loss is no new event')
  })

  await suite.test('a page that is back before the date is no loss', async () => {
    await drop(monitor, { '/b/': 5 })
    await read(monitor, { '/b/': 1 })
    assert.partialDeepStrictEqual((await run(plan.id))?.summary, { dropped: 0 })
    assert.equal((await alerts(plan.id)).length, 1)
  })

  await suite.test('the limit counts and only three pages are named', async () => {
    await svc.updateSchedule(member, a, plan.id, { rules: [rule(4)] })
    await drop(monitor, { '/b/': 6, '/c/': 8 })
    await run(plan.id)
    assert.equal((await alerts(plan.id)).length, 1, 'two are fewer than four')
    await read(monitor, { '/a/': 1, '/b/': 1, '/c/': 1 })
    await drop(monitor, { '/a/': 2, '/b/': 6, '/c/': 8, '/d/': 11 })
    await run(plan.id)
    const [, fired] = await alerts(plan.id)
    assert.equal(
      fired?.message,
      '4 Seiten sind nicht mehr im Google-Index: /a/, /b/, /c/ und 1 weitere.',
    )
  })

  await suite.test(
    'another website stays out and a website without a watch skips the date',
    async () => {
      const manager = await stamped(owner, b)
      const second = await svc.createSchedule(
        manager,
        b,
        input({ rules: [{ ...rule(), recipients: [] }] }),
      )
      assert.partialDeepStrictEqual(await run(second.id), { status: 'skipped', reason: 'index_off' })
      const foreign = await watch(b, ['/fremd/'])
      await read(foreign, { '/fremd/': 1 })
      await drop(foreign, { '/fremd/': 8 })
      const before = (await alerts(plan.id)).length
      assert.partialDeepStrictEqual((await run(plan.id))?.summary, { checked: 0, dropped: 0 })
      assert.equal((await alerts(plan.id)).length, before)
      assert.partialDeepStrictEqual((await run(second.id))?.summary, { dropped: 1 })
      assert.equal((await alerts(second.id)).length, 1)
    },
  )
})
