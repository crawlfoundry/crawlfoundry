import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import type { ScheduleCommand } from '@crawlfoundry/contracts/shared-reports'
import {
  changeModule,
  getModules,
  readDocument,
  reportDelivery,
  sharedReports,
  storeDocument,
} from '@crawlfoundry/core'
import {
  printReport,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { listScopes, mail, type Principal } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { october } from '../capabilities/reports.ts'
import { setup } from '../setup.ts'

const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)

await test('a report schedule issues one frozen edition per slot', async (suite) => {
  await using t = await setup()
  const { a, c, owner, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    const stamped = async (who: Principal & { kind: 'session' }, site: string) => {
      const [scope] = await t.app.read(who, (tx) => listScopes(tx, site as typeof a))
      assert.ok(scope)
      return { ...who, expectedAccess: scope.stamp }
    }
    const manager = await stamped(owner, a)
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, manager, a, {
      id,
      title: 'Monthly overview',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'report',
        language: 'en',
        layout: 'ledger',
        period: { from: '2026-01-01', to: '2026-01-31' },
        intro: 'Results for this period.',
        sections: [{ heading: 'Search', date: '2026-02-01', source: 'Manual', text: 'Text' }],
      },
    })
    // Stored visits cover the last ten weeks. The edition must not fetch anything new.
    const today = Date.parse(iso(Date.now()))
    const days = Array.from({ length: 70 }, (_, i) => ({
      date: iso(today - (70 - i) * dayMs),
      visitors: null,
      visits: 10,
      views: 30,
      bounce: 50,
      duration: 60,
    }))
    const [site] = (
      await t.admin.query<{ organization_id: string; customer_id: string }>(
        'SELECT organization_id,customer_id FROM app.workspace WHERE id=$1',
        [a],
      )
    ).rows
    assert.ok(site)
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,epoch,provider,target,label,
        fingerprint,created_at,fetched_at,snapshot) VALUES($1,$2,$3,'monitoring',$4,'tracking','garten','Tracking',$5,$6,$6,$7)`,
      [
        a,
        site.organization_id,
        site.customer_id,
        t.epoch,
        'f'.repeat(64),
        Date.now() - 1000,
        JSON.stringify({
          kind: 'traffic',
          current: {
            period: { from: days[0]?.date, to: days.at(-1)?.date },
            values: { visitors: null, visits: 770, views: 2100, bounce: 50, duration: 60 },
            days,
          },
          previous: null,
          groups: {},
          live: null,
          vitals: null,
          groupMetric: 'visits',
        }),
      ],
    )
    const save: ScheduleCommand = { id, version: null, action: 'save', cadence: 'weekly', day: 1 }

    await suite.test('the read role cannot create a schedule', async () => {
      const viewer = await stamped(reader, a)
      await assert.rejects(sharedReports.changeSchedule(t.app, viewer, a, save), { code: 'forbidden' })
      const view = await sharedReports.schedule(t.app, viewer, a, id)
      assert.equal(view.canChange, false)
      assert.equal(view.schedule, null)
    })

    await suite.test('another organization cannot see or change the schedule', async () => {
      const stranger = await stamped(other, c)
      // A foreign workspace does not reveal whether it exists.
      await assert.rejects(sharedReports.changeSchedule(t.app, stranger, a, save), { code: 'not_found' })
      await assert.rejects(sharedReports.schedule(t.app, stranger, a, id), { code: 'not_found' })
      // The report identity does not resolve in the caller's own workspace either.
      await assert.rejects(sharedReports.changeSchedule(t.app, stranger, c, save), { code: 'not_found' })
      await assert.rejects(sharedReports.schedule(t.app, stranger, c, id), { code: 'not_found' })
    })

    const created = await sharedReports.changeSchedule(t.app, manager, a, save)
    assert.equal(created.schedule?.state, 'active')
    assert.ok((created.schedule?.nextAt ?? 0) > Date.now())
    // Report schedules run on the shared schedule system (automation_legacy.sql). A due
    // slot becomes one edition through the worker's planner.
    const due = async (at: number) => {
      await reconcileAutomationCompletions(worker)
      await t.admin.query(
        "UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE tool_kind='reports' AND scope->>'reportId'=$2",
        [at, id],
      )
      await runAutomationPlannerTick(worker, undefined, () => Date.now())
    }
    const jobs = async () =>
      (
        await t.admin.query(
          "SELECT id FROM pgboss.job WHERE name='report-edition-v1' ORDER BY created_on",
        )
      ).rows.map((row: { id: string }) => row.id)

    await suite.test('a slot creates exactly one edition, even when repeated', async () => {
      const saved = await reportDelivery.savePlan(t.app, manager, 'https://app.example', a, id, {
        version: 0,
        recipients: ['report@kunde.example'],
        note: null,
      })
      assert.equal(saved.mailReady, false)
      const slot = Date.now() - 1000
      await due(slot)
      await runAutomationPlannerTick(worker, undefined, () => Date.now())
      // The old dispatcher no longer issues anything for this report.
      await sharedReports.issueEditions(worker)
      const [delivery, ...rest] = await jobs()
      assert.ok(delivery)
      assert.deepEqual(rest, [])
      assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
      assert.equal(await sharedReports.processEdition(worker, delivery), 'same')
      // The same slot queued again is rejected by the run's unique slot.
      await due(slot)
      assert.equal((await jobs()).length, 1)
      const view = await sharedReports.schedule(t.app, manager, a, id)
      assert.equal(view.editions.length, 1)
      const [edition] = view.editions
      assert.equal(edition?.state, 'ready')
      assert.equal(edition?.documentId, delivery)
      assert.equal(edition?.mail?.state, 'planned')
      await reportDelivery.sendDue(worker)
      assert.equal(
        (await sharedReports.schedule(t.app, manager, a, id)).editions[0]?.mail?.state,
        'planned',
      )
      await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [delivery])
      await reportDelivery.sendDue(worker)
      assert.equal(
        (await sharedReports.schedule(t.app, manager, a, id)).editions[0]?.mail?.state,
        'unavailable',
      )
      assert.equal((await t.admin.query('SELECT 1 FROM app.mail_outbox')).rowCount, 0)
      const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * dayMs
      assert.deepEqual(edition?.period, { from: iso(monday - 7 * dayMs), to: iso(monday - dayMs) })
      const record = await readDocument(t.app, manager, a, 'report', DocumentId.parse(delivery))
      const body = Report.parse(record.body)
      assert.equal(body.layout, 'ledger')
      assert.deepEqual(body.period, edition?.period)
      assert.match(record.title, /^Monthly overview · /)
      const visits = body.sections
        .find((section) => section.heading === 'Visitors')
        ?.metrics?.find((metric) => metric.label === 'Visits')
      assert.equal(visits?.value, '70')
      assert.equal(visits?.previous, '70')
      // An edition is an ordinary report and can be released like any other.
      const state = await sharedReports.state(t.app, manager, a, DocumentId.parse(delivery))
      assert.equal(state.eligible, true)
    })

    await suite.test('a paused schedule creates nothing', async () => {
      let current = await sharedReports.schedule(t.app, manager, a, id)
      assert.ok(current.schedule)
      current = await sharedReports.changeSchedule(t.app, manager, a, {
        id,
        version: current.schedule.version,
        action: 'pause',
      })
      assert.equal(current.schedule?.nextAt, null)
      await sharedReports.issueEditions(worker)
      assert.equal((await jobs()).length, 1)
      // A slot queued before the pause is skipped when the job runs.
      assert.ok(current.schedule)
      current = await sharedReports.changeSchedule(t.app, manager, a, {
        id,
        version: current.schedule.version,
        action: 'resume',
      })
      await due(Date.now() - 500)
      const queued = (await jobs())[1]
      assert.ok(queued && current.schedule)
      await sharedReports.changeSchedule(t.app, manager, a, {
        id,
        version: current.schedule.version,
        action: 'pause',
      })
      assert.equal(await sharedReports.processEdition(worker, queued), 'same')
      const view = await sharedReports.schedule(t.app, manager, a, id)
      assert.deepEqual(
        view.editions.map((row) => row.state),
        ['skipped', 'ready'],
      )
      assert.equal(
        (await t.admin.query("SELECT FROM data.document WHERE kind='report' AND workspace_id=$1", [a]))
          .rowCount,
        2,
      )
    })

    await suite.test('REST and MCP show the same skipped and ready editions as the report', async () => {
      await using server = await agentServer(t)
      const { schedule, editions } = await sharedReports.schedule(t.app, manager, a, id)
      const api = await server.connect('api', { rights: { reports: ['read'] } })
      const mcp = await server.connect('mcp', { rights: { reports: ['read'] } })
      const path = (site: string) => `/api/v1/sites/${site}/reports/${id}/schedule`
      for (const result of [
        await server.rest(api, 'GET', path(a)),
        await server.call(mcp, 'reports_site_read', { view: 'schedule', reportId: id }),
      ]) {
        assert.equal(result.status, 200, result.text)
        assert.deepEqual(result.body.data, { id, schedule, editions })
      }
      assert.equal((await server.rest(api, 'GET', path(c))).status, 404)
      const missing = await server.call(mcp, 'reports_site_read', {
        view: 'schedule',
        reportId: randomUUID(),
      })
      assert.equal(missing.status, 404)
    })

    await suite.test('a switched off module lets the schedule rest and take up again', async () => {
      const { schedule } = await sharedReports.schedule(t.app, manager, a, id)
      assert.ok(schedule)
      await sharedReports.changeSchedule(t.app, manager, a, {
        id,
        version: schedule.version,
        action: 'resume',
      })
      const toggle = async (enabled: boolean) => {
        const { organizationVersion } = await getModules(t.app, owner, a)
        await changeModule(t.app, owner, a, {
          ...{ level: 'organization', version: organizationVersion, feature: 'reports', enabled },
        })
      }
      await toggle(false)
      const before = await jobs()
      await due(Date.now() - 300)
      const stored = await t.admin.query(
        "SELECT state FROM jobs.automation_schedule WHERE tool_kind='reports' AND scope->>'reportId'=$1",
        [id],
      )
      assert.deepEqual(stored.rows, [{ state: 'active' }])
      assert.deepEqual(await jobs(), before)
      await toggle(true)
      await runAutomationPlannerTick(worker, undefined, () => Date.now())
      const edition = (await jobs()).find((job) => !before.includes(job))
      assert.ok(edition)
      assert.equal(await sharedReports.processEdition(worker, edition), 'ready')
    })

    await suite.test(
      'an editor can schedule mail to managed recipients while allowed to edit',
      async () => {
        const { editor, org } = t.fixture
        const author = await stamped(editor, a)
        const { schedule } = await sharedReports.schedule(t.app, author, a, id)
        assert.ok(schedule)
        const plan = await reportDelivery.plan(t.app, manager, a, id)
        assert.deepEqual(plan.recipients, ['report@kunde.example'])
        await assert.rejects(
          reportDelivery.savePlan(t.app, author, 'https://app.example', a, id, {
            version: plan.version,
            recipients: ['other@kunde.example'],
            note: null,
          }),
          { code: 'forbidden' },
        )
        await sharedReports.changeSchedule(t.app, author, a, { ...save, version: schedule.version })
        const issue = async () => {
          const before = await jobs()
          await due(Date.now() - 100)
          const delivery = (await jobs()).find((job) => !before.includes(job))
          assert.ok(delivery)
          assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
          return delivery
        }
        const kept = process.env.CF_RENDER_ENABLED
        try {
          process.env.CF_RENDER_ENABLED = '1'
          const saved = await reportDelivery.savePlan(t.app, manager, 'https://app.example', a, id, {
            version: plan.version,
            recipients: plan.recipients,
            note: plan.note,
            pdf: true,
          })
          assert.equal(saved.pdf, true)
          delete process.env.CF_RENDER_ENABLED
          const keep = await reportDelivery.savePlan(t.app, manager, 'https://app.example', a, id, {
            version: saved.version,
            recipients: saved.recipients,
            note: saved.note,
          })
          assert.equal(keep.pdf, true)
          const off = await reportDelivery.savePlan(t.app, manager, 'https://app.example', a, id, {
            version: keep.version,
            recipients: keep.recipients,
            note: keep.note,
            pdf: false,
          })
          assert.equal(off.pdf, false)
          process.env.CF_RENDER_ENABLED = '1'
          await reportDelivery.savePlan(t.app, manager, 'https://app.example', a, id, {
            version: off.version,
            recipients: off.recipients,
            note: off.note,
            pdf: true,
          })
        } finally {
          if (kept === undefined) delete process.env.CF_RENDER_ENABLED
          else process.env.CF_RENDER_ENABLED = kept
        }
        const first = await issue()
        const second = await issue()
        await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [first])
        await t.admin.query(
          `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
         VALUES('smtp.test',587,'starttls','reports@studio.example',1,1)`,
        )
        await reportDelivery.sendDue(worker, undefined, 1)
        const status = async (delivery: string) => {
          const view = await sharedReports.schedule(t.app, await stamped(owner, a), a, id)
          return view.editions.find((e) => e.documentId === delivery)?.mail?.state
        }
        assert.equal(await status(first), 'pending')
        const { rows } = await t.admin.query<{ job: string; message: string }>(
          'SELECT p.job,m.id AS message FROM app.report_print p JOIN app.mail_outbox m ON m.report_id=p.delivery WHERE p.delivery=$1',
          [first],
        )
        const task = rows[0] ?? assert.fail()
        await printReport(
          worker,
          task.job,
          () => Promise.resolve({ ok: true, pdf: Buffer.from('%PDF-1.7') }),
          (page) => Promise.resolve('<p>' + page.title + '</p>'),
        )
        const claimed = await mail.claim(worker, task.message)
        assert.ok(claimed && 'attachment' in claimed && claimed.attachment?.name === 'report.pdf')
        assert.equal(await status(second), 'planned')
        await t.admin.query(
          "UPDATE app.membership SET level='read' WHERE organization_id=$1 AND user_id=$2",
          [org, editor.subject],
        )
        await reportDelivery.sendDue(worker)
        assert.equal(await status(second), 'access')
        assert.deepEqual((await t.admin.query('SELECT recipient FROM app.mail_outbox')).rows, [
          { recipient: 'report@kunde.example' },
        ])
      },
    )
  } finally {
    await worker.close()
  }
})

await test('planned PDFs respect the mail limit, the frozen version and the active claim', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const worker = await t.worker()
  const previous = process.env.CF_RENDER_ENABLED
  try {
    process.env.CF_RENDER_ENABLED = '1'
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,1)`,
    )
    for (const reason of ['too_large', 'edited', 'complete']) {
      const report = DocumentId.parse(randomUUID())
      await storeDocument(t.app, manager, a, {
        id: report,
        title: 'October',
        version: null,
        maximumCents: 0,
        body: october,
      })
      const delivery = randomUUID()
      const sent = await reportDelivery.deliver(t.app, manager, 'https://app.example', a, report, {
        recipients: ['report@kunde.example'],
        expiry: '30d',
        confirmed: true,
        delivery,
        at: Date.now() + 600000,
        pdf: true,
      })
      assert.equal(sent.state, 'planned')
      await t.admin.query('UPDATE app.report_send SET due_at=1 WHERE id=$1', [delivery])
      await reportDelivery.sendDue(worker)
      const task = await t.admin.query<{ job: string; id: string }>(
        'SELECT p.job,m.id FROM app.report_print p JOIN app.mail_outbox m ON m.report_id=p.delivery WHERE p.delivery=$1',
        [delivery],
      )
      const { job, id } = task.rows[0] ?? assert.fail()
      const projection = await t.admin.query(
        `SELECT app.report_mail_state(p,'pending') AS previous,app.report_mail_status(p) AS original,
          app.report_mail_state(lost,'sent') AS state,app.report_mail_status(lost) AS status,
          app.report_mail_status(waiting) AS waiting,
          app.report_mail_status(active)->'connect' ? 'nextAttemptAt' AS lease
         FROM app.report_delivery_recipient p
         CROSS JOIN LATERAL jsonb_populate_record(p,jsonb_build_object(
           'consent','confirmed','report_hash',repeat('a',64),'report_unclear',true)) lost
         CROSS JOIN LATERAL jsonb_populate_record(p,jsonb_build_object(
           'consent','asked','question_at',123456789,'report_due',4102444800000,
           'question_reserved_at',111,'origin_hash',repeat('b',64))) waiting
         CROSS JOIN LATERAL jsonb_populate_record(waiting,jsonb_build_object(
           'report_attempt',gen_random_uuid())) active
         WHERE p.delivery_id=$1`,
        [delivery],
      )
      assert.deepEqual(projection.rows, [
        {
          previous: 'pending',
          original: {},
          waiting: {
            connect: {
              consent: 'asked',
              askedAt: 123456789,
              nextAttemptAt: 4102444800000,
              sentAt: null,
              failure: null,
              waiting: 'unavailable',
            },
          },
          lease: false,
          state: 'pending',
          status: { connect: { consent: 'confirmed', sentAt: null, failure: null, unclear: true } },
        },
      ])
      const pdf = Buffer.alloc(reason === 'too_large' ? 7_000_001 : 7_000_000, 65)
      pdf.write('%PDF-1.7')
      await printReport(
        worker,
        job,
        () => Promise.resolve({ ok: true, pdf }),
        (page) => Promise.resolve(page.title),
      )
      if (reason === 'edited')
        await t.admin.query("UPDATE data.document SET title='Edited' WHERE workspace_id=$1 AND id=$2", [
          a,
          report,
        ])
      const claim = await mail.claim(worker, id)
      assert.ok(claim && 'attachment' in claim)
      assert.match(claim.text, /\/r\//)
      if (reason === 'complete') {
        assert.ok(claim.attachment)
        assert.equal(claim.attachment.bytes, pdf.length)
        assert.equal(Buffer.from(claim.attachment.content, 'base64').length, 233472)
        assert.equal(await mail.reportPart(worker, id, claim.attempt + 1, 233473), null)
        const next = await mail.reportPart(worker, id, claim.attempt, 233473)
        assert.deepEqual(Buffer.from(next ?? '', 'base64'), pdf.subarray(233472, 466944))
      } else {
        assert.equal(claim.attachment, null)
        const history = await reportDelivery.deliveries(t.app, manager, a, report)
        assert.equal(
          history.items[0]?.recipients[0]?.pdfFailure,
          reason === 'edited' ? 'not_shared' : reason,
        )
      }
      await mail.finish(worker, id, claim.attempt, 'sent', { tooLarge: false, uncertain: false })
      assert.equal(await mail.reportPart(worker, id, claim.attempt, 233473), null)
    }
  } finally {
    if (previous === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = previous
    await worker.close()
  }
})
