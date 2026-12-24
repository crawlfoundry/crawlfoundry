// Scheduled reports on the shared schedule system, the member who pressed "Run now" and the
// automation quota of the installation. Attacks: a foreign schedule, a self-issued run
// context, a forged requester, a creator who lost the right, a double click and a schedule
// that would issue the same report twice. No paid provider is called.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, sharedReports, storeDocument } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { sql } from 'drizzle-orm'
import { automation, bind, listScopes, type Principal, type Tx } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

await test('scheduled reports run on the shared schedule system', async (suite) => {
  await using t = await setup()
  const { a, c, owner, editor, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    type Session = Extract<Principal, { kind: 'session' }>
    const stamped = async (who: Session, site: WorkspaceId) => {
      const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
      assert.ok(scope)
      return { ...who, expectedAccess: scope.stamp }
    }
    // Raw SQL with the context a route binds for this member and website.
    const asMember = <T>(who: Session, site: WorkspaceId, run: (tx: Tx) => Promise<T>) =>
      t.app.write(who, async (tx) => {
        const [scope] = await listScopes(tx, site)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        return run(tx)
      })
    const manager = await stamped(owner, a)
    const editorA = await stamped(editor, a)
    const viewer = await stamped(reader, a)
    const stranger = await stamped(other, c)
    const svc = automationService(t.app)
    const report = async (site: WorkspaceId, who: Session, title: string) => {
      const id = DocumentId.parse(randomUUID())
      await storeDocument(t.app, who, site, {
        id,
        title,
        version: null,
        maximumCents: 0,
        body: {
          kind: 'report',
          language: 'de',
          layout: 'ledger',
          period: { from: '2026-01-01', to: '2026-01-31' },
          intro: 'Bericht',
          sections: [{ heading: 'Audit', date: '2026-01-31', source: 'Audit', text: 'OK' }],
        },
      })
      return id
    }
    const reportId = await report(a, manager, 'Kundenbericht')
    const foreignReport = await report(c, stranger, 'Fremder Bericht')
    const input = (id: string, rhythm?: CreateScheduleInput['rhythm']): CreateScheduleInput => ({
      toolKind: 'reports',
      name: 'Kundenbericht wöchentlich',
      scope: { kind: 'reports', reportId: id },
      rhythm: rhythm ?? {
        frequency: 'weekly',
        weekdays: [1],
        timeOfDay: '06:00',
        timezone: 'UTC',
        startDate: '2026-01-01',
      },
      rules: [
        {
          event: 'finished',
          enabled: true,
          channels: ['in_app'],
          recipients: [owner.subject],
          bundling: 'immediate',
        },
      ],
    })
    const runs = (scheduleId: string) =>
      t.admin.query<{
        id: string
        status: string
        reason: string | null
        report_delivery: string | null
        requested_by: string | null
        cost_cents: number | null
      }>(
        'SELECT id,status,reason,report_delivery,requested_by,cost_cents FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY created_at,id',
        [scheduleId],
      )
    const editions = () =>
      t.admin.query<{ delivery: string; state: string }>(
        'SELECT delivery,state FROM app.report_edition WHERE workspace_id=$1 ORDER BY created_at',
        [a],
      )

    await suite.test('invalid, foreign and duplicate report schedules are refused', async () => {
      await assert.rejects(
        svc.createSchedule(manager, a, { ...input(reportId), scope: { kind: 'reports' } }),
        { code: 'invalid_request' },
      )
      await assert.rejects(
        svc.createSchedule(
          manager,
          a,
          input(reportId, {
            frequency: 'daily',
            timeOfDay: '06:00',
            timezone: 'UTC',
            startDate: '2026-01-01',
          }),
        ),
        { code: 'invalid_request' },
      )
      // A report of another organization does not resolve in this website.
      await assert.rejects(svc.createSchedule(manager, a, input(foreignReport)), { code: 'not_found' })
      await assert.rejects(svc.createSchedule(stranger, a, input(reportId)), { code: 'not_found' })
      await assert.rejects(svc.createSchedule(viewer, a, input(reportId)), { code: 'forbidden' })
    })

    const schedule = await svc.createSchedule(manager, a, input(reportId))
    assert.equal(schedule.toolKind, 'reports')
    assert.equal(schedule.capPerRunCents, null)

    await suite.test('one report has one schedule', async () => {
      await assert.rejects(svc.createSchedule(manager, a, input(reportId)), { code: 'conflict' })
      // The report's own schedule dialog shows the same shared schedule.
      const view = await sharedReports.schedule(t.app, manager, a, reportId)
      assert.equal(view.schedule?.state, 'active')
      assert.equal(view.schedule?.cadence, 'weekly')
      assert.equal(view.schedule?.day, 1)
    })

    await suite.test('run now records who pressed it and issues one free edition', async () => {
      // The edition goes to its recipients at once, so the edit level does not send it.
      await assert.rejects(svc.runNow(editorA, a, schedule.id), { code: 'forbidden' })
      assert.deepEqual(
        await svc.bulkWorkspaceAction(editorA, a, { action: 'run_now', ids: [schedule.id] }),
        { affected: 0, started: [], failed: [{ id: schedule.id, reason: 'forbidden' }] },
      )
      assert.equal((await editions()).rowCount, 0)
      // Another manager presses the button. The schedule's author stays the creator.
      await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
      const colleague = await stamped(editor, a)
      const run = await svc.runNow(colleague, a, schedule.id)
      assert.equal(run.status, 'started')
      assert.equal(run.requestedBy, editor.subject)
      assert.ok(run.reportDocumentId)
      const [row] = (await runs(schedule.id)).rows
      assert.equal(row?.requested_by, editor.subject)
      assert.equal(row?.cost_cents, 0)
      const job = await t.admin.query(
        "SELECT id FROM pgboss.job WHERE name='report-edition-v1' AND id=$1",
        [row?.report_delivery],
      )
      assert.equal(job.rowCount, 1)

      // A double click finds the first run still open and starts nothing.
      await assert.rejects(svc.runNow(colleague, a, schedule.id), { code: 'conflict' })
      assert.equal((await editions()).rowCount, 1)

      // Without stored measurements the edition is empty. It still closes the run.
      assert.equal(await sharedReports.processEdition(worker, row?.report_delivery ?? ''), 'empty')
      await reconcileAutomationCompletions(worker)
      const done = await svc.getSchedule(viewer, a, schedule.id)
      const finished = done.recentRuns.find((r) => r.id === row?.id)
      assert.equal(finished?.status, 'completed')
      assert.equal(finished?.requestedByName, editor.name)
      assert.equal(finished?.summary?.reportState, 'empty')
      // The edition links back to its schedule and to the member who started it.
      const backref = await svc.jobBackref(viewer, a, row?.report_delivery ?? '')
      assert.equal(backref?.jobKind, 'report')
      assert.equal(backref?.scheduleId, schedule.id)
      assert.equal(backref?.requestedBy, editor.subject)
      const notices = await svc.listNotifications(manager, a, true)
      assert.ok(notices.items.some((n) => n.event === 'finished' && n.scheduleId === schedule.id))
      await t.admin.query("UPDATE app.membership SET level='edit' WHERE user_id=$1", [editor.subject])
    })

    await suite.test('a planned run has no requester', async () => {
      await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [
        Date.now() - 60_000,
        schedule.id,
      ])
      assert.equal(await runAutomationPlannerTick(worker), 1)
      const last = (await runs(schedule.id)).rows.at(-1)
      assert.equal(last?.status, 'started')
      assert.equal(last?.requested_by, null)
      assert.equal(await sharedReports.processEdition(worker, last?.report_delivery ?? ''), 'empty')
      await reconcileAutomationCompletions(worker)
    })

    await suite.test('a requester cannot be forged or set from outside the claim', async () => {
      const [first] = (await runs(schedule.id)).rows
      assert.ok(first)
      // An earlier run of another transaction keeps its requester.
      await assert.rejects(
        asMember(manager, a, (tx) => automation.recordRequester(tx, first.id as never)),
        /forbidden|insufficient_privilege|permission denied/,
      )
      const planned = (await runs(schedule.id)).rows.at(-1)
      await assert.rejects(
        asMember(manager, a, (tx) => automation.recordRequester(tx, planned?.id as never)),
        /forbidden|insufficient_privilege|permission denied/,
      )
      // The report helper of the claim has no grant. A request cannot issue an edition.
      await assert.rejects(
        asMember(manager, a, (tx) =>
          tx.execute(
            sql`SELECT jobs.admit_automation_report(s,gen_random_uuid(),1,1) FROM jobs.automation_schedule s`,
          ),
        ),
        /forbidden|permission denied|insufficient_privilege/,
      )
      assert.equal((await runs(schedule.id)).rows.at(-1)?.requested_by, null)
    })

    await suite.test('a foreign organization neither sees nor starts the schedule', async () => {
      await assert.rejects(svc.runNow(stranger, a, schedule.id), { code: 'not_found' })
      await assert.rejects(svc.jobBackref(stranger, a, randomUUID()), { code: 'not_found' })
      await assert.rejects(svc.runNow(viewer, a, schedule.id), { code: 'forbidden' })
    })

    await suite.test('a creator without the right pauses the schedule', async () => {
      const author = await stamped(editor, a)
      const own = await svc.createSchedule(author, a, input(await report(a, author, 'Editor-Bericht')))
      await t.admin.query(`UPDATE app.membership SET level='read' WHERE user_id=$1`, [editor.subject])
      try {
        await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [
          Date.now() - 60_000,
          own.id,
        ])
        await runAutomationPlannerTick(worker)
        const last = (await runs(own.id)).rows.at(-1)
        assert.equal(last?.status, 'failed')
        assert.equal(last?.reason, 'creator_permission')
        assert.equal((await svc.getSchedule(viewer, a, own.id)).state, 'paused')
      } finally {
        await t.admin.query(`UPDATE app.membership SET level='edit' WHERE user_id=$1`, [editor.subject])
      }
    })

    await suite.test('pausing in the report dialog stops the shared schedule', async () => {
      const view = await sharedReports.schedule(t.app, manager, a, reportId)
      assert.ok(view.schedule)
      const paused = await sharedReports.changeSchedule(t.app, manager, a, {
        id: reportId,
        version: view.schedule.version,
        action: 'pause',
      })
      assert.equal(paused.schedule?.state, 'paused')
      assert.equal((await svc.getSchedule(viewer, a, schedule.id)).state, 'paused')
      // The old dispatcher never takes the series back.
      assert.equal(
        (await t.admin.query("SELECT FROM app.report_schedule WHERE state='active'")).rowCount,
        0,
      )
    })

    await suite.test('only the installation operator changes the automation quota', async () => {
      const seen = await svc.policy(viewer)
      assert.deepEqual([seen.siteRuns, seen.accountRuns, seen.canChange], [5, 30, false])
      await assert.rejects(
        svc.savePolicy(editorA, { version: seen.version, siteRuns: 50, accountRuns: 500 }),
        { code: 'forbidden' },
      )
      await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      const mine = await svc.policy(manager)
      assert.equal(mine.canChange, true)
      await assert.rejects(
        svc.savePolicy(manager, { version: mine.version, siteRuns: 9, accountRuns: 3 }),
      )
      const saved = await svc.savePolicy(manager, {
        version: mine.version,
        siteRuns: 8,
        accountRuns: 40,
      })
      assert.deepEqual([saved.siteRuns, saved.accountRuns], [8, 40])
      // A stale form does not overwrite a newer value.
      await assert.rejects(
        svc.savePolicy(manager, { version: mine.version, siteRuns: 2, accountRuns: 2 }),
        { code: 'conflict' },
      )
      const limits = await t.admin.query<{ site_limit: number; account_limit: number }>(
        'SELECT * FROM jobs.automation_limits()',
      )
      assert.deepEqual(limits.rows[0], { site_limit: 8, account_limit: 40 })
      // The operator of another installation is not the operator here.
      await assert.rejects(
        svc.savePolicy(stranger, { version: saved.version, siteRuns: 1, accountRuns: 1 }),
        {
          code: 'forbidden',
        },
      )
    })
  } finally {
    await worker.close()
  }
})
