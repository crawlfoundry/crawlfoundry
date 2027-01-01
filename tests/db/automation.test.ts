import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import {
  automationService,
  digest,
  Fault,
  importKeywords,
  sharedReports,
  storeDocument,
} from '@crawlfoundry/core'
import {
  enqueueDueAutomationDeliveries,
  processAutomationDelivery,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { sql } from 'drizzle-orm'
import {
  automation,
  bind,
  keywordWork,
  listScopes,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { createApp } from '@crawlfoundry/server/app'
import type { Sessions } from '@crawlfoundry/server/auth'
import { fakeSmtp } from '../smtp.ts'
import { saveMailSettings } from '@crawlfoundry/core/mail'
import { setSetupModules, setup } from '../setup.ts'
import { exampleRates } from '../keyword-orders.ts'

const origin = 'http://127.0.0.1:3100'

await test('automation schedules enforce tenancy, reader role, unified read model, quota, cost ceilings, idempotency, and notifications', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, owner, editor, reader, other } = t.fixture
  const workerDb = await t.worker()
  const workerDb2 = await t.worker()
  try {
    async function stamped(who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) {
      const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
      assert.ok(scope)
      return { ...who, expectedAccess: scope.stamp }
    }

    // Runs raw SQL with the session context a route would bind for this member and website.
    async function asMember<T>(
      who: Extract<Principal, { kind: 'session' }>,
      site: WorkspaceId,
      action: 'read' | 'start',
      run: (tx: Tx) => Promise<T>,
    ) {
      return t.app.write(who, async (tx) => {
        const [scope] = await listScopes(tx, site)
        assert.ok(scope)
        await bind(tx, scope, action)
        return run(tx)
      })
    }
    const closeOpenRuns = (scheduleId: string) =>
      t.admin.query(
        "UPDATE jobs.automation_run SET status='completed',finished_at=created_at WHERE schedule_id=$1 AND status IN ('claimed','started')",
        [scheduleId],
      )

    const manager = await stamped(owner, a)
    const editorA = await stamped(editor, a)
    const viewer = await stamped(reader, a)
    const stranger = await stamped(other, c)
    const rates: RateCard = exampleRates({ validUntil: Date.now() + 86_400_000 })
    const svc = automationService(t.app, () => rates)

    await t.admin.query('UPDATE billing.wallet SET balance=50000 WHERE organization_id=$1', [org])
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await using smtp = await fakeSmtp()
    await saveMailSettings(
      t.app,
      owner,
      Buffer.from('0123456789abcdef0123456789abcdef'),
      {
        version: 0,
        host: '127.0.0.1',
        port: smtp.port,
        security: 'starttls',
        username: 'user',
        password: 'pw',
        sender: 'noreply@crawlfoundry.test',
      },
      { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
    )

    const auditInput: CreateScheduleInput = {
      toolKind: 'audit',
      name: 'Wöchentlicher Site Audit',
      scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
      rhythm: {
        frequency: 'weekly',
        weekdays: [1],
        timeOfDay: '07:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-01-01',
      },
      rules: [
        {
          event: 'failed',
          enabled: true,
          channels: ['in_app', 'email'],
          recipients: [owner.subject],
          bundling: 'immediate',
        },
        {
          event: 'threshold_reached',
          enabled: true,
          threshold: { metric: 'errors_min', value: 1 },
          channels: ['in_app', 'email'],
          recipients: [owner.subject],
          bundling: 'immediate',
        },
        {
          event: 'finished',
          enabled: true,
          channels: ['in_app'],
          recipients: [owner.subject],
          bundling: 'immediate',
        },
      ],
    }

    const created = await svc.createSchedule(manager, a, auditInput)
    assert.equal(created.toolKind, 'audit')
    assert.equal(created.state, 'active')
    assert.ok(created.quotaRef)
    assert.equal(created.quotaRef.siteLimit, 5)
    assert.equal(created.quotaRef.accountLimit, 30)

    await suite.test(
      'reader role may read every automation view but cannot mutate anything',
      async () => {
        const wsList = await svc.listWorkspaceSchedules(viewer, a)
        assert.ok(wsList.items.some((x) => x.id === created.id))
        const orgList = await svc.listOrganizationSchedules(viewer, org)
        assert.ok(orgList.items.some((x) => x.id === created.id))
        const single = await svc.getSchedule(viewer, a, created.id)
        assert.equal(single.id, created.id)
        const rules = await svc.listRules(viewer, a, created.id)
        assert.equal(rules.length, 3)
        const cal = await svc.getCalendar(viewer, { workspaceId: a })
        assert.equal(cal.days.length, 28)
        const members = await svc.listMembers(viewer, a)
        assert.ok(members.length >= 2)
        const notifs = await svc.listNotifications(viewer, a, true)
        assert.equal(Array.isArray(notifs.items), true)

        await assert.rejects(svc.createSchedule(viewer, a, auditInput), { code: 'forbidden' })
        await assert.rejects(svc.updateSchedule(viewer, a, created.id, { name: 'Hacked' }), {
          code: 'forbidden',
        })
        await assert.rejects(svc.pauseSchedule(viewer, a, created.id), { code: 'forbidden' })
        await assert.rejects(svc.resumeSchedule(viewer, a, created.id), { code: 'forbidden' })
        await assert.rejects(svc.runNow(viewer, a, created.id), { code: 'forbidden' })
        await assert.rejects(svc.deleteSchedule(viewer, a, created.id), { code: 'forbidden' })
        await assert.rejects(svc.saveRules(viewer, a, created.id, []), { code: 'forbidden' })
        // Readers mark their own notifications. Nobody else's change.
        assert.equal(typeof (await svc.markNotificationsRead(viewer, a, [])).marked, 'number')
        await assert.rejects(
          svc.bulkWorkspaceAction(viewer, a, { action: 'pause', ids: [created.id] }),
          { code: 'forbidden' },
        )
      },
    )

    await suite.test('the planned jobs filter uses ownership within the authorized sites', async () => {
      const mine = { siteFilter: 'mine', organizationId: org }
      const own = await svc.getCalendar(owner, mine)
      assert.ok(own.schedules.some((row) => row.id === created.id))
      const shared = await svc.getCalendar(reader, mine)
      assert.deepEqual(shared.schedules, [])
      assert.equal(shared.summary.totalRunsInWindow, 0)
      assert.deepEqual(shared.byWebsite, [])
      await assert.rejects(svc.getCalendar(other, mine), { code: 'not_found' })
      await assert.rejects(svc.getCalendar(owner, { ...mine, workspaceId: a }), {
        code: 'invalid_request',
      })
    })

    await suite.test('foreign organization/workspace denied identically to unknown IDs', async () => {
      const missingId = randomUUID()
      await assert.rejects(svc.listWorkspaceSchedules(stranger, a), { code: 'not_found' })
      await assert.rejects(svc.getSchedule(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.getSchedule(stranger, a, missingId), { code: 'not_found' })
      await assert.rejects(svc.listOrganizationSchedules(stranger, org), { code: 'not_found' })
      await assert.rejects(svc.createSchedule(stranger, a, auditInput), { code: 'not_found' })
      await assert.rejects(svc.updateSchedule(stranger, a, created.id, { name: 'CrossOrg' }), {
        code: 'not_found',
      })
      await assert.rejects(svc.pauseSchedule(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.resumeSchedule(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.runNow(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.deleteSchedule(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.listRules(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.saveRules(stranger, a, created.id, []), { code: 'not_found' })
      await assert.rejects(svc.listNotifications(stranger, a, true), { code: 'not_found' })
      await assert.rejects(svc.markNotificationsRead(stranger, a, []), { code: 'not_found' })
      await assert.rejects(svc.listMembers(stranger, a), { code: 'not_found' })
      await assert.rejects(svc.jobBackref(stranger, a, created.id), { code: 'not_found' })
      await assert.rejects(svc.jobLinks(stranger, a, [created.id]), { code: 'not_found' })

      const foreignInput = { ...auditInput, rules: [] }
      const foreignSched = await svc.createSchedule(stranger, c, foreignInput)
      await assert.rejects(svc.getSchedule(manager, a, foreignSched.id), { code: 'not_found' })
      await assert.rejects(svc.getSchedule(manager, a, missingId), { code: 'not_found' })

      const bySession = new Map<string, Principal>([
        [digest(manager.sessionId), manager],
        [digest(viewer.sessionId), viewer],
        [digest(stranger.sessionId), stranger],
      ])
      const auth: Sessions = {
        login: () => Promise.resolve([]),
        logout: () => Promise.resolve([]),
        renewed: () => [],
        close: () => Promise.resolve(),
        actor: (headers) => {
          const key = headers.get('x-crawl-session') ?? ''
          const found = bySession.get(key)
          if (!found) throw new Fault('forbidden')
          return Promise.resolve(found)
        },
      }
      const srv = await createApp({
        db: t.app,
        auth,
        origin,
        providers: { keywordRates: rates },
      })
      try {
        const mkReq = (path: string, s: Extract<Principal, { kind: 'session' }>) =>
          srv.app.request(
            new Request(origin + path, {
              headers: {
                host: '127.0.0.1:3100',
                'X-Crawl-Session': digest(s.sessionId),
                ...(s.expectedAccess ? { 'X-Crawl-Access': s.expectedAccess } : {}),
              },
            }),
          )
        const rUnknown = await mkReq(
          `/api/v1/workspaces/${a}/automation/schedules/${missingId}`,
          manager,
        )
        const rForeign = await mkReq(
          `/api/v1/workspaces/${a}/automation/schedules/${foreignSched.id}`,
          manager,
        )
        assert.equal(rUnknown.status, 404)
        assert.equal(rForeign.status, 404)
        const b1 = (await rUnknown.json()) as { error: string }
        const b2 = (await rForeign.json()) as { error: string }
        assert.equal(b1.error, 'not_found')
        assert.equal(b2.error, 'not_found')

        const rReaderPost = await srv.app.request(
          new Request(origin + `/api/v1/workspaces/${a}/automation/schedules/${created.id}/pause`, {
            method: 'POST',
            headers: {
              host: '127.0.0.1:3100',
              origin,
              'content-type': 'application/json',
              'X-Crawl-Session': digest(viewer.sessionId),
              'X-Crawl-Access': viewer.expectedAccess,
            },
            body: '{}',
          }),
        )
        assert.equal(rReaderPost.status, 403)
      } finally {
        await srv.close()
      }
    })

    await suite.test('unified read model returns report schedules as shared schedules', async () => {
      const docId = DocumentId.parse(randomUUID())
      await storeDocument(t.app, manager, a, {
        id: docId,
        title: 'Legacy Bericht',
        version: null,
        maximumCents: 0,
        body: {
          kind: 'report',
          language: 'de',
          layout: 'ledger',
          period: { from: '2026-01-01', to: '2026-01-31' },
          intro: 'Monatsbericht',
          sections: [{ heading: 'Audit', date: '2026-01-31', source: 'Audit', text: 'OK' }],
        },
      })
      await sharedReports.changeSchedule(t.app, manager, a, {
        id: docId,
        version: null,
        action: 'save',
        cadence: 'weekly',
        day: 2,
      })

      const combined = await svc.listWorkspaceSchedules(viewer, a)
      assert.ok(combined.items.some((i) => i.source === 'automation' && i.id === created.id))
      // A report schedule is a shared schedule now (automation_legacy.sql).
      assert.ok(
        combined.items.some((i) => i.source === 'automation' && i.toolKind === 'reports' && !i.isLegacy),
      )
      assert.ok(!combined.items.some((i) => i.source === 'legacy_report_schedule'))
    })

    await suite.test(
      'planner idempotency never starts two runs for one due slot and advances month-end dates',
      async () => {
        const jan31Utc = Date.UTC(2026, 0, 31, 8, 0, 0)
        await svc.updateSchedule(editorA, a, created.id, {
          rhythm: {
            frequency: 'monthly',
            monthDay: 31,
            timeOfDay: '09:00',
            timezone: 'Europe/Berlin',
            startDate: '2026-01-31',
          },
        })
        await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [
          jan31Utc,
          created.id,
        ])

        const queued1 = await enqueueDueAutomationDeliveries(workerDb, () => jan31Utc + 1000)
        assert.equal(queued1, 1)

        // Two planners tick at the same moment on separate connections.
        await Promise.all([
          runAutomationPlannerTick(
            workerDb,
            () => rates,
            () => jan31Utc + 1000,
          ),
          runAutomationPlannerTick(
            workerDb2,
            () => rates,
            () => jan31Utc + 1000,
          ),
        ])
        await runAutomationPlannerTick(
          workerDb,
          () => rates,
          () => jan31Utc + 1000,
        )
        await processAutomationDelivery(
          workerDb,
          {
            v: 1,
            scheduleId: created.id,
            slotAt: jan31Utc,
            toolKind: 'audit',
            estimatedRunCents: 0,
          },
          () => rates,
          () => jan31Utc + 1000,
        )

        const runs = (
          await t.admin.query<{ id: string; operation_id: string | null }>(
            'SELECT id, operation_id FROM jobs.automation_run WHERE schedule_id=$1 AND slot_at=$2',
            [created.id, jan31Utc],
          )
        ).rows
        assert.equal(runs.length, 1)
        assert.ok(runs[0]?.operation_id)

        const schedRow = (
          await t.admin.query<{ next_run_at: string }>(
            'SELECT next_run_at FROM jobs.automation_schedule WHERE id=$1',
            [created.id],
          )
        ).rows[0]
        assert.equal(Number(schedRow?.next_run_at), Date.UTC(2026, 1, 28, 8, 0, 0))

        const backref = await svc.jobBackref(viewer, a, runs[0].operation_id)
        assert.ok(backref)
        assert.equal(backref.scheduleId, created.id)
        assert.equal(backref.runNumber, 1)
        assert.equal(backref.recentRuns.length, 1)
        const links = await svc.jobLinks(viewer, a, [runs[0].operation_id])
        assert.equal(links.length, 1)
        assert.equal(links[0]?.scheduleName, 'Wöchentlicher Site Audit')
      },
    )

    await suite.test(
      'site audit enforces 5 runs per website per month and 30 per cloud account per month',
      async () => {
        const extraWs = WorkspaceId.parse(randomUUID())
        await t.admin.query(
          "INSERT INTO app.workspace(id,organization_id,customer_id,domain) SELECT $1,organization_id,customer_id,'extra.example' FROM app.workspace WHERE id=$2",
          [extraWs, b],
        )
        const [extraScope] = await t.app.read(owner, (tx) => listScopes(tx, extraWs))
        assert.ok(extraScope)
        const mgrExtra = { ...owner, expectedAccess: extraScope.stamp }

        const quotaSchedA = await svc.createSchedule(mgrExtra, extraWs, {
          ...auditInput,
          name: 'Quota Extra Site',
        })
        const results: string[] = []
        for (let i = 0; i < 6; i++) {
          const run = await svc.runNow(mgrExtra, extraWs, quotaSchedA.id)
          results.push(run.status)
          if (i === 0) {
            // A second manual start while the first run is open would overlap.
            await assert.rejects(svc.runNow(mgrExtra, extraWs, quotaSchedA.id), { code: 'conflict' })
          }
          await closeOpenRuns(quotaSchedA.id)
        }
        assert.deepEqual(results.slice(0, 5), ['started', 'started', 'started', 'started', 'started'])
        assert.equal(results[5], 'blocked_quota')

        const notifs = await svc.listNotifications(mgrExtra, extraWs, true)
        assert.ok(notifs.items.some((n) => n.event === 'budget_low'))

        // Only scheduled runs count. With the 5 runs above, 25 more fill the account.
        const nowMs = Date.now()
        for (let i = 0; i < 25; i++) {
          await t.admin.query(
            `INSERT INTO jobs.automation_run(schedule_id, slot_at, workspace_id, organization_id, status, cost_cents, created_at)
         VALUES ($1, $2, $3, $4, 'started', 0, $5)`,
            [quotaSchedA.id, nowMs + 1000 + i, extraWs, org, nowMs],
          )
        }
        const [scopeB] = await t.app.read(owner, (tx) => listScopes(tx, b))
        assert.ok(scopeB)
        const managerB = { ...owner, expectedAccess: scopeB.stamp }
        const schedB = await svc.createSchedule(managerB, b, { ...auditInput, name: 'Site B Audit' })
        const blockedOrg = await svc.runNow(managerB, b, schedB.id)
        assert.equal(blockedOrg.status, 'blocked_quota')
        assert.equal(blockedOrg.reason, 'account_quota_exceeded')

        const schedC = await svc.createSchedule(stranger, c, {
          ...auditInput,
          rules: [],
          name: 'Tenant C Audit',
        })
        const okC = await svc.runNow(stranger, c, schedC.id)
        assert.equal(okC.status, 'started')
      },
    )

    await suite.test(
      'cost ceilings block exceeding run/month caps and mark notifications read',
      async (context) => {
        const imp = await importKeywords(t.app, manager, a, {
          market: 'DE',
          language: 'de',
          device: 'desktop',
          location: null,
          engine: 'google',
          source: 'manual',
          list: null,
          tracked: true,
          maximumCents: 0,
          entries: [
            { phrase: 'wanderschuhe damen', topic: null },
            { phrase: 'wanderschuhe herren', topic: null },
            { phrase: 'trekkingschuhe test', topic: null },
          ],
        })
        assert.equal(imp.changed, 3)

        const trackSched = await svc.createSchedule(manager, a, {
          toolKind: 'tracking',
          name: 'DE Rank Tracking',
          scope: { kind: 'tracking', depth: 10, filter: 'all', protect: true },
          rhythm: {
            frequency: 'daily',
            timeOfDay: '07:00',
            timezone: 'Europe/Berlin',
            startDate: '2026-01-01',
          },
          capPerRunCents: 1 as Cents,
          capPerMonthCents: 100 as Cents,
          rules: [
            {
              event: 'budget_low',
              enabled: true,
              channels: ['in_app', 'email'],
              recipients: [owner.subject],
              bundling: 'immediate',
            },
            {
              event: 'finished',
              enabled: true,
              channels: ['in_app', 'email'],
              recipients: [owner.subject],
              bundling: 'daily_08',
            },
          ],
        })

        const horizon = Date.now() + 7 * 86_400_000
        const due = async () =>
          (await automation.dueSchedules(workerDb, horizon)).find((row) => row.id === trackSched.id)
        const selected = await due()
        assert.ok(selected)
        await setSetupModules(t, owner, ['keywords'])
        assert.equal(await due(), undefined)
        const claimed = await workerDb.process((tx) =>
          automation.claimAndAdmitSlot(tx, workerDb.queue, trackSched.id, selected.nextRunAt),
        )
        assert.deepEqual(claimed, { decision: 'paused' })
        await setSetupModules(t, owner, [])

        const blockedRun = await svc.runNow(manager, a, trackSched.id)
        assert.equal(blockedRun.status, 'blocked_budget')
        assert.equal(blockedRun.reason, 'run_cap_exceeded')
        assert.equal(blockedRun.keywordOrderId, null)

        const mailRows = (
          await t.admin.query<{ purpose: string }>(
            "SELECT purpose FROM app.mail_outbox WHERE purpose='automation'",
          )
        ).rows
        assert.ok(mailRows.length >= 1)

        const est = Math.max(2, trackSched.estimatedRunCents)
        await svc.updateSchedule(manager, a, trackSched.id, {
          capPerRunCents: Cents.parse(est),
          capPerMonthCents: Cents.parse(est + 1),
        })

        const run1 = await svc.runNow(manager, a, trackSched.id)
        assert.equal(run1.status, 'started')
        assert.ok(run1.keywordOrderId)
        // The purchase names the schedule in its own field. campaignId stays for rank campaigns.
        const purchase = await asMember(owner, a, 'read', (tx) =>
          tx.execute(
            sql`SELECT detail FROM jobs.purchase_entries(${a}::uuid,${run1.keywordOrderId}::uuid,false)`,
          ),
        )
        assert.partialDeepStrictEqual(purchase.rows[0]?.detail, {
          campaignId: null,
          scheduleId: trackSched.id,
        })
        const job = { v: 1, id: run1.keywordOrderId, workspaceId: a, organizationId: org } as const
        await context.test(
          'keyword dispatch requires a buyer and valid Connect or Cloud grants',
          async () => {
            // Reuse the queued order with different stored authorizations. Only claim locally.
            const claim = async (card: RateCard, actor = manager) => {
              await t.admin.query(
                'UPDATE jobs.automation_schedule SET created_by=$2,access_stamp=$3 WHERE id=$1',
                [trackSched.id, actor.subject, actor.expectedAccess],
              )
              await t.admin.query(
                `UPDATE jobs.keyword_order SET state='queued',lease_until=NULL,actor=$3,access_stamp=$4,
                plan=jsonb_set(jsonb_set(plan,'{rates}',$2::jsonb),'{quote}',
                  (plan->'quote')||jsonb_build_object('channel',$2::jsonb->'channel','simulated',$2::jsonb->'simulated'))
               WHERE id=$1 AND sent_at IS NULL`,
                [job.id, card, actor.subject, actor.expectedAccess],
              )
              const result = await keywordWork.claim(workerDb, job, card)
              assert.ok(result)
              assert.equal(result.sentAt, null)
              return result.allowed
            }
            assert.equal(await claim({ ...rates, channel: 'connect', connectTest: true }), false)
            assert.equal(await claim({ ...rates, simulated: false }), false)
            assert.equal(await claim(rates, editorA), false)
            assert.equal(await claim(rates), true)
            const guards = await t.admin.query<{ definer: boolean }>(
              `SELECT prosecdef AS definer FROM pg_proc WHERE oid IN (
              'jobs.keyword_allowed(jobs.keyword_order)'::regprocedure,
              'jobs.keyword_other_allowed(jobs.keyword_order)'::regprocedure)`,
            )
            assert.deepEqual(guards.rows, [{ definer: false }, { definer: false }])
          },
        )
        await closeOpenRuns(trackSched.id)

        const run2 = await svc.runNow(manager, a, trackSched.id)
        assert.equal(run2.status, 'blocked_budget')
        assert.equal(run2.reason, 'month_cap_exceeded')

        const beforeRead = await svc.listNotifications(manager, a, true)
        assert.ok(beforeRead.unreadCount >= 1)
        const marked = await svc.markNotificationsRead(manager, a, [])
        assert.ok(marked.marked >= 1)
        const afterRead = await svc.listNotifications(manager, a, false)
        assert.equal(afterRead.unreadCount, 0)
        assert.equal(afterRead.items.length, 0)

        await t.admin.query("UPDATE jobs.operation SET status='completed' WHERE workspace_id=$1", [a])
        const doneCnt = await reconcileAutomationCompletions(workerDb)
        assert.ok(doneCnt >= 1)
      },
    )

    await suite.test(
      'paid schedules need ceilings, a buyer and recipients from the website',
      async () => {
        const tracking: CreateScheduleInput = {
          toolKind: 'tracking',
          name: 'Rankings ohne Obergrenze',
          scope: { kind: 'tracking', depth: 10, filter: 'all', protect: true },
          rhythm: {
            frequency: 'daily',
            timeOfDay: '06:00',
            timezone: 'Europe/Berlin',
            startDate: '2026-01-01',
          },
        }
        await assert.rejects(svc.createSchedule(manager, a, tracking), { code: 'invalid_request' })
        await assert.rejects(
          svc.createSchedule(manager, a, { ...tracking, capPerRunCents: 50 as Cents }),
          { code: 'invalid_request' },
        )
        const capped = { ...tracking, capPerRunCents: 50 as Cents, capPerMonthCents: 500 as Cents }
        // The edit level may run audits but not buy keyword data.
        await assert.rejects(svc.createSchedule(editorA, a, capped), { code: 'forbidden' })
        const paid = await svc.createSchedule(manager, a, { ...capped, state: 'paused' })
        await assert.rejects(svc.resumeSchedule(editorA, a, paid.id), { code: 'forbidden' })
        await assert.rejects(svc.runNow(editorA, a, paid.id), { code: 'forbidden' })
        // Edit may rename a paid schedule. Its buyer stays the one who pays for runs.
        const buyer = `SELECT created_by,access_stamp,modules_stamp FROM jobs.automation_schedule WHERE id=$1`
        const before = (await t.admin.query(buyer, [paid.id])).rows
        assert.equal(
          (await svc.updateSchedule(editorA, a, paid.id, { name: 'Neuer Name' })).name,
          'Neuer Name',
        )
        assert.deepEqual((await t.admin.query(buyer, [paid.id])).rows, before)
        // Deleting belongs to manage, one by one and in bulk.
        await assert.rejects(svc.deleteSchedule(editorA, a, paid.id), { code: 'forbidden' })
        assert.deepEqual(
          await svc.bulkWorkspaceAction(editorA, a, { action: 'delete', ids: [paid.id] }),
          { affected: 0, started: [], failed: [{ id: paid.id, reason: 'forbidden' }] },
        )
        await assert.rejects(svc.updateSchedule(manager, a, paid.id, { capPerMonthCents: null }), {
          code: 'invalid_request',
        })
        // A paused schedule never starts by hand either.
        await assert.rejects(svc.runNow(manager, a, paid.id), { code: 'conflict' })
        await assert.rejects(
          t.admin.query(
            `INSERT INTO jobs.automation_schedule(workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
           modules_stamp,tool_kind,name,scope,rhythm,created_at,updated_at)
         SELECT workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,modules_stamp,'tracking','x',
           scope,rhythm,1,1 FROM jobs.automation_schedule WHERE id=$1`,
            [paid.id],
          ),
          /automation_schedule_paid_caps/,
        )

        const foreignRecipient = {
          event: 'failed' as const,
          enabled: true,
          channels: ['email' as const],
          recipients: [other.subject],
          bundling: 'immediate' as const,
        }
        await assert.rejects(svc.saveRules(manager, a, created.id, [foreignRecipient]), {
          code: 'invalid_request',
        })
        await assert.rejects(
          svc.createSchedule(manager, a, { ...auditInput, rules: [foreignRecipient] }),
          { code: 'invalid_request' },
        )
        // The database repeats the check for direct calls.
        await assert.rejects(
          asMember(owner, a, 'start', (tx) =>
            tx.execute(
              sql`SELECT app.save_automation_rules(${a},${created.id},${JSON.stringify([foreignRecipient])}::jsonb)`,
            ),
          ),
          { code: 'forbidden' },
        )
        const members = await svc.listMembers(viewer, a)
        assert.ok(!members.some((m) => m.userId === other.subject))
      },
    )

    await suite.test(
      'shared app and worker functions refuse foreign schedules and workspaces',
      async () => {
        const foreign = (await svc.listWorkspaceSchedules(stranger, c)).items.find((i) => !i.isLegacy)
        assert.ok(foreign)
        const now = Date.now()
        // A member of another organization reaches nothing through the shared functions.
        const claimed = await asMember(
          owner,
          a,
          'start',
          async (tx) =>
            (await tx.execute(sql`SELECT jobs.claim_automation_slot(${foreign.id},${now}) AS v`)).rows[0]
              ?.v,
        )
        assert.equal(claimed, null)
        await assert.rejects(
          asMember(owner, a, 'start', (tx) =>
            tx.execute(sql`SELECT jobs.advance_automation_schedule(${foreign.id},${now},NULL,NULL)`),
          ),
          { code: 'forbidden' },
        )
        await assert.rejects(
          asMember(owner, a, 'read', (tx) =>
            tx.execute(sql`SELECT app.schedule_notification_context(${foreign.id})`),
          ),
          { code: 'forbidden' },
        )
        await assert.rejects(
          asMember(owner, a, 'read', (tx) =>
            tx.execute(
              sql`SELECT jobs.automation_tracking_keywords(${c},'all',NULL,ARRAY[]::uuid[],NULL,NULL)`,
            ),
          ),
          { code: 'forbidden' },
        )
        await assert.rejects(
          asMember(owner, a, 'start', (tx) =>
            tx.execute(sql`SELECT app.record_automation_notification(${a},${org},${foreign.id},NULL,${owner.subject},
          'failed','t','m',NULL,true,false,NULL,NULL)`),
          ),
          { code: 'forbidden' },
        )
        // A reader of the same website may read but not start or advance.
        await assert.rejects(
          asMember(reader, a, 'read', (tx) =>
            tx.execute(sql`SELECT jobs.claim_automation_slot(${created.id},${now})`),
          ),
          { code: 'forbidden' },
        )
        await assert.rejects(
          asMember(reader, a, 'read', (tx) =>
            tx.execute(sql`SELECT jobs.advance_automation_schedule(${created.id},${now},NULL,NULL)`),
          ),
          { code: 'forbidden' },
        )
        // Worker-only functions stay closed to the app role.
        for (const call of [
          sql`SELECT jobs.due_automation_schedules(${now},5)`,
          sql`SELECT jobs.complete_automation_runs(${now})`,
          sql`SELECT jobs.due_automation_slot(${created.id},${now},${now})`,
          sql`SELECT jobs.miss_automation_slot(${created.id},${now},${now * 2},1)`,
          sql`SELECT jobs.fail_automation_slot(${created.id},${now},NULL,'x')`,
          sql`SELECT app.pending_automation_digests(${now})`,
        ]) {
          await assert.rejects(
            asMember(owner, a, 'start', (tx) => tx.execute(call)),
            { code: 'forbidden' },
          )
        }
      },
    )

    await suite.test('planner skips paused schedules and closes a slot that cannot start', async () => {
      const paused = await svc.createSchedule(manager, a, {
        ...auditInput,
        name: 'Pausiert',
        state: 'paused',
      })
      const due = Date.now() - 60_000
      await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE id=$2', [
        due,
        paused.id,
      ])
      await runAutomationPlannerTick(workerDb, () => rates)
      const none = await t.admin.query('SELECT 1 FROM jobs.automation_run WHERE schedule_id=$1', [
        paused.id,
      ])
      assert.equal(none.rowCount, 0)

      const closed = await workerDb.process(
        async (tx) =>
          (
            await tx.execute(
              sql`SELECT jobs.fail_automation_slot(${paused.id},${due},${due + 86_400_000},'start_error') AS v`,
            )
          ).rows[0]?.v,
      )
      assert.equal(closed, true)
      const again = await workerDb.process(
        async (tx) =>
          (
            await tx.execute(
              sql`SELECT jobs.fail_automation_slot(${paused.id},${due},${due + 86_400_000},'start_error') AS v`,
            )
          ).rows[0]?.v,
      )
      assert.equal(again, false)
    })
  } finally {
    await workerDb.close()
    await workerDb2.close()
  }
})
