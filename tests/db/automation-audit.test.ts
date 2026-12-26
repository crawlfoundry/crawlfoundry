import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { OperationId } from '@crawlfoundry/contracts/access'
import { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { Client } from 'pg'
import { automationService, policy, startSiteCrawl } from '@crawlfoundry/core'
import {
  processAudit,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'
import { withAuditStartSession } from './audit-start-session.ts'

// A local test server stands in for the website. The fetch adapter maps the public
// host name of the workspace to it, so the crawl reads real HTTP responses.
const garden = 'garten.auditfixture'

await test('a due Site Audit schedule starts the same website crawl as the New crawl button', async () => {
  const requests: string[] = []
  const website = createServer((req, res) => {
    const path = req.url ?? '/'
    requests.push(path)
    if (!['/', '/a', '/b'].includes(path)) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<html><title>Fehlt</title></html>')
      return
    }
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        '<html lang="de"><title>Seite ' +
          path +
          '</title><main><p>' +
          'Rasen und Beete brauchen Pflege. '.repeat(20) +
          '</p><a href="/a">A</a><a href="/b">B</a></main></html>',
      )
  })
  await new Promise<void>((resolve) => website.listen(0, '127.0.0.1', resolve))
  const port = (website.address() as AddressInfo).port
  const pages: FetchPage = async ({ path }) => {
    const response = await fetch('http://127.0.0.1:' + port + path)
    return { ok: true, path, status: response.status, redirects: 0, html: await response.text() }
  }

  await using t = await setup()
  const { a, b, owner, editor, reader } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(`UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1`, [a, garden])
    await t.admin.query(
      `UPDATE app.workspace SET offline=true,domain='laden.auditfixture' WHERE id=$1`,
      [b],
    )
    await work.markSiteCrawl(worker, true)
    const svc = automationService(t.app)
    const input: CreateScheduleInput = {
      toolKind: 'audit',
      name: 'Nächtlicher Site Audit',
      scope: { kind: 'audit', mode: 'standard', maxPages: 3 },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '03:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-01-01',
      },
      rules: [
        {
          event: 'finished',
          enabled: true,
          threshold: null,
          channels: ['in_app'],
          recipients: [editor.subject, reader.subject],
          bundling: 'immediate',
        },
        {
          event: 'failed',
          enabled: true,
          threshold: null,
          channels: ['in_app'],
          recipients: [editor.subject, reader.subject],
          bundling: 'immediate',
        },
      ],
    }
    const schedule = await svc.createSchedule(editor, a, input)
    const now = Date.now()
    const due = (id: string, at = now - 60_000) =>
      t.admin.query(`UPDATE jobs.automation_schedule SET next_run_at=$2,state='active' WHERE id=$1`, [
        id,
        at,
      ])
    const runs = (id: string) =>
      t.admin.query<{ id: string; status: string; reason: string | null; operation_id: string | null }>(
        `SELECT id,status,reason,operation_id FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at`,
        [id],
      )
    const operations = () =>
      t.admin.query<{
        id: string
        status: string
        actor: string
        schedule: string | null
        input: unknown
      }>(
        `SELECT id,status,actor,automation_schedule_id AS schedule,input FROM jobs.operation
         WHERE workspace_id=$1 ORDER BY created_at`,
        [a],
      )
    const tick = () => runAutomationPlannerTick(worker, undefined, () => now)

    // 1. The due date starts the crawl inside the claim, for the creator, bound to
    // the schedule. There is no claimed run left for anybody else to pick up.
    await due(schedule.id)
    const revisionB = await t.admin.query('SELECT revision FROM app.workspace WHERE id=$1', [b])
    assert.equal(await tick(), 1)
    const [run] = (await runs(schedule.id)).rows
    assert.equal(run?.status, 'started')
    const [operation] = (await operations()).rows
    assert.equal(operation?.id, run?.operation_id)
    assert.equal(operation?.actor, editor.subject)
    assert.equal(operation?.schedule, schedule.id)
    assert.deepEqual(operation?.input, { mode: 'http', pageLimit: 3, sitemap: true })
    // Write reach: one operation and one approval on this website, for the creator.
    const reach = await t.admin.query<{
      site: string
      actor: string
      approvals: number
      others: number
    }>(
      `SELECT j.workspace_id AS site,g.actor,
         (SELECT count(*)::int FROM app.public_https_approval x WHERE x.workspace_id=$2) AS approvals,
         (SELECT count(*)::int FROM jobs.operation x WHERE x.workspace_id<>$2) AS others
       FROM jobs.operation j JOIN app.public_https_approval g ON g.id=j.public_https_approval_id WHERE j.id=$1`,
      [operation?.id, a],
    )
    assert.deepEqual(reach.rows[0], { site: a, actor: editor.subject, approvals: 1, others: 0 })
    assert.deepEqual(
      (await t.admin.query('SELECT revision FROM app.workspace WHERE id=$1', [b])).rows,
      revisionB.rows,
    )

    // 2. The worker crawls the website with the regular checks and stores the pages.
    const operationId = OperationId.parse(operation?.id)
    await processAudit(worker, samples(undefined, pages), operationId)
    assert.equal((await operations()).rows[0]?.status, 'completed')
    const audit = await t.admin.query<{ pages: number }>(
      'SELECT pages_checked AS pages FROM data.audit WHERE operation_id=$1',
      [operationId],
    )
    assert.equal(audit.rows[0]?.pages, 3)
    assert.ok(requests.includes('/a') && requests.includes('/b'))

    // 3. The schedule shows the result, its run number and the job links back.
    assert.ok((await reconcileAutomationCompletions(worker)) >= 1)
    const shown = await svc.getSchedule(reader, a, schedule.id)
    assert.equal(shown.lastResult?.status, 'completed')
    assert.equal(shown.lastResult?.runNumber, 1)
    assert.equal(shown.lastResult?.summary?.pagesChecked, 3)
    assert.equal(shown.recentRuns[0]?.runNumber, 1)
    const backref = await svc.jobBackref(reader, a, operationId)
    assert.equal(backref?.scheduleId, schedule.id)
    assert.equal(backref?.runNumber, 1)

    // 4. Notifications belong to each recipient. A reader marks only their own.
    const readerInbox = await svc.listNotifications(reader, a, true)
    assert.equal(readerInbox.unreadCount, 1)
    assert.equal(readerInbox.items[0]?.event, 'finished')
    assert.equal((await svc.markNotificationsRead(reader, a, [])).marked, 1)
    assert.equal((await svc.listNotifications(reader, a, false)).unreadCount, 0)
    assert.equal((await svc.listNotifications(editor, a, false)).unreadCount, 1)
    assert.equal((await svc.listNotifications(owner, a, true)).items.length, 0)

    // 5. A second tick starts nothing twice.
    assert.equal(await tick(), 0)
    assert.equal((await operations()).rowCount, 1)

    // 6. Manual crawls do not use the scheduled quota.
    const manual = await startSiteCrawl(t.app, owner, a, randomUUID(), { pageLimit: 5 })
    let quota = (await svc.listWorkspaceSchedules(editor, a)).siteQuota
    assert.equal(quota.siteUsedThisMonth, 1)
    assert.equal(quota.siteLimit, 5)

    // 7. A website that is being crawled skips the date instead of starting twice.
    await due(schedule.id, now - 30_000)
    assert.equal(await tick(), 1)
    assert.deepEqual(
      (await runs(schedule.id)).rows.map((r) => [r.status, r.reason]),
      [
        ['completed', null],
        ['skipped', 'site_busy'],
      ],
    )
    await t.admin.query(`UPDATE jobs.operation SET status='failed' WHERE id=$1`, [manual.operationId])
    quota = (await svc.listWorkspaceSchedules(editor, a)).siteQuota
    assert.equal(quota.siteUsedThisMonth, 1)

    // 8. The crawl input is bound to the schedule. Even the migration owner cannot
    // link a different page limit, another actor or another website to a claimed run.
    await t.admin.query(
      `UPDATE jobs.operation SET status='failed' WHERE workspace_id=$1 AND status='queued'`,
      [a],
    )
    const claimedRun = await t.admin.query<{ id: string }>(
      `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,created_at)
       SELECT id,$2,workspace_id,organization_id,'claimed',0,$2 FROM jobs.automation_schedule WHERE id=$1 RETURNING id`,
      [schedule.id, now + 1],
    )
    const forge = async (pageLimit: number, actor: string) => {
      await t.admin.query('BEGIN')
      try {
        await t.admin.query(
          `SELECT set_config('cf.automation_run',$1,true),set_config('cf.epoch',$2,true),
             set_config('cf.policy',$3,true)`,
          [claimedRun.rows[0]?.id, t.epoch, policy],
        )
        return await t.admin.query(
          `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
             result_id,price,price_version,access_revision)
           SELECT gen_random_uuid(),w.organization_id,w.id,w.customer_id,$2,$3,$4,'queued',gen_random_uuid(),0,1,au.stamp
           FROM app.workspace w JOIN LATERAL app.authority($2,w.id) au ON true WHERE w.id=$1`,
          [a, actor, { mode: 'http', pageLimit, ...(pageLimit > 1 ? { sitemap: true } : {}) }, now],
        )
      } finally {
        await t.admin.query('ROLLBACK')
      }
    }
    assert.equal((await forge(3, editor.subject)).rowCount, 1)
    await assert.rejects(forge(5000, editor.subject), /insufficient_privilege/)
    await assert.rejects(forge(3, owner.subject), /insufficient_privilege/)
    await t.admin.query('DELETE FROM jobs.automation_run WHERE id=$1', [claimedRun.rows[0]?.id])

    // 9. A creator who loses write access pauses the schedule with a notice.
    await t.admin.query(`UPDATE app.membership SET level='read' WHERE user_id=$1`, [editor.subject])
    await due(schedule.id, now - 10_000)
    assert.equal(await tick(), 1)
    assert.equal((await runs(schedule.id)).rows.at(-1)?.reason, 'creator_permission')
    const paused = await svc.getSchedule(reader, a, schedule.id)
    assert.equal(paused.state, 'paused')
    assert.equal(paused.lastResult?.reason, 'creator_permission')
    const notice = await svc.listNotifications(reader, a, false)
    assert.equal(notice.items[0]?.event, 'failed')
    assert.match(notice.items[0]?.title ?? '', /pausiert/)
    assert.equal((await operations()).rowCount, 2)
    await t.admin.query(`UPDATE app.membership SET level='edit' WHERE user_id=$1`, [editor.subject])

    // 10. The quota is an installation setting. A full website blocks the date.
    await t.admin.query('UPDATE app.automation_policy SET site_runs=1')
    await due(schedule.id, now - 1_000)
    assert.equal(await tick(), 1)
    assert.deepEqual(
      [(await runs(schedule.id)).rows.at(-1)?.status, (await runs(schedule.id)).rows.at(-1)?.reason],
      ['blocked_quota', 'site_quota_exceeded'],
    )
    assert.equal((await svc.listWorkspaceSchedules(editor, a)).siteQuota.siteLimit, 1)

    // 11. The owner deletes the schedule after the approval of its finished run
    // expired. The completed run keeps its result and still names its schedule.
    await t.admin.query('BEGIN')
    await t.admin.query('ALTER TABLE jobs.operation DISABLE TRIGGER current_public_https_approval')
    await t.admin.query('UPDATE jobs.operation SET owner_verified_at=1 WHERE id=$1', [operationId])
    await t.admin.query('ALTER TABLE jobs.operation ENABLE TRIGGER current_public_https_approval')
    await t.admin.query('COMMIT')
    await assert.rejects(svc.deleteSchedule(reader, a, schedule.id), { code: 'forbidden' })
    assert.deepEqual(await svc.deleteSchedule(owner, a, schedule.id), { deleted: true })
    const kept = await t.admin.query<{ status: string; schedule: string | null }>(
      'SELECT status,automation_schedule_id AS schedule FROM jobs.operation WHERE id=$1',
      [operationId],
    )
    assert.deepEqual(kept.rows[0], { status: 'completed', schedule: schedule.id })
    assert.equal((await svc.listWorkspaceSchedules(owner, a)).items.length, 0)
  } finally {
    await worker.close()
    website.close()
  }
})

await test('a schedule without a page limit crawls up to 5000 pages', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(`UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1`, [a, garden])
    await work.markSiteCrawl(worker, true)
    const svc = automationService(t.app)
    const schedule = await svc.createSchedule(
      editor,
      a,
      CreateScheduleInput.parse({
        toolKind: 'audit',
        name: 'Großer Audit',
        scope: { kind: 'audit', mode: 'standard' },
        rhythm: {
          frequency: 'weekly',
          timeOfDay: '03:00',
          timezone: 'Europe/Berlin',
          startDate: '2026-01-01',
        },
        rules: [],
      }),
    )
    const now = Date.now()
    await t.admin.query(`UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1`, [
      schedule.id,
      now - 1000,
    ])
    assert.equal(await runAutomationPlannerTick(worker, undefined, () => now), 1)
    const op = await t.admin.query<{ input: unknown }>(
      'SELECT input FROM jobs.operation WHERE automation_schedule_id=$1',
      [schedule.id],
    )
    assert.deepEqual(op.rows[0]?.input, { mode: 'http', pageLimit: 5000, sitemap: true })
  } finally {
    await worker.close()
  }
})

// Review attack (automation_audit.sql, first draft): SQL control over one cf_app
// request connection of a foreign member must not reach a schedule's run, lease or
// creator identity.
await test('a plain cf_app connection gets nothing from schedules', async () => {
  await using t = await setup()
  const { a, editor, other } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(`UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1`, [a, garden])
    await work.markSiteCrawl(worker, true)
    const svc = automationService(t.app)
    const schedule = await svc.createSchedule(editor, a, {
      toolKind: 'audit',
      name: 'Opfer-Zeitplan',
      scope: { kind: 'audit', mode: 'standard', maxPages: 3 },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '03:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-01-01',
      },
      rules: [],
    })
    const now = Date.now()
    await t.admin.query(`UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1`, [
      schedule.id,
      now - 60_000,
    ])
    assert.equal(await runAutomationPlannerTick(worker, undefined, () => now), 1)
    const run = await t.admin.query<{ id: string; status: string }>(
      'SELECT id,status FROM jobs.automation_run WHERE schedule_id=$1',
      [schedule.id],
    )
    assert.equal(run.rows[0]?.status, 'started')
    const runId = run.rows[0]?.id

    const app = new Client({ connectionString: t.urls.app })
    await app.connect()
    const attempt = async (statement: string, values: unknown[] = []) => {
      await app.query('SAVEPOINT attempt')
      try {
        const result = await app.query<Record<string, unknown>>(statement, values)
        await app.query('RELEASE SAVEPOINT attempt')
        return result.rows
      } catch (error) {
        await app.query('ROLLBACK TO SAVEPOINT attempt')
        return error as Error
      }
    }
    try {
      await app.query('BEGIN')
      await app.query(
        `SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true),set_config('cf.credential',$3,true)`,
        [t.epoch, policy, JSON.stringify(other)],
      )
      // No credential, and a forged schedule credential: no identity, no site, no row.
      for (const credential of [
        '',
        JSON.stringify({
          kind: 'schedule',
          scheduleId: schedule.id,
          runId,
          lease: runId,
          subject: editor.subject,
        }),
      ]) {
        await app.query(`SELECT set_config('cf.credential',$1,true)`, [credential])
        assert.deepEqual(await attempt('SELECT count(*)::int AS n FROM app.identity()'), [{ n: 0 }])
        assert.deepEqual(await attempt('SELECT count(*)::int AS n FROM app.sites()'), [{ n: 0 }])
        assert.deepEqual(await attempt('SELECT count(*)::int AS n FROM app.workspace'), [{ n: 0 }])
        const permits = await attempt('SELECT app.permits($1,true) AS w', [a])
        assert.ok(permits instanceof Error || permits[0]?.w !== true)
        // Nothing hands out a run, a lease or a start.
        assert.ok(
          (await attempt(`SELECT jobs.claim_automation_slot($1,$2)`, [schedule.id, now])) instanceof
            Error,
        )
        assert.ok(
          (await attempt('SELECT app.claim_site_crawl($1,gen_random_uuid())', [a])) instanceof Error,
        )
        // Not even with the organization and the action of a request, which only a sign-in fills.
        for (const action of ['read', 'start']) {
          await app.query(`SELECT set_config('cf.org',$1,true),set_config('cf.action',$2,true)`, [
            t.fixture.org,
            action,
          ])
          for (const [statement, id] of [
            ['SELECT app.automation_members($1)', a],
            ['SELECT jobs.automation_schedules($1,0,1)', a],
            ['SELECT jobs.unified_schedules($1,0,1)', a],
            ['SELECT jobs.automation_runs_in_window($1,0,1)', a],
            [`SELECT jobs.lock_automation_payer($1,gen_random_uuid())`, a],
            ['SELECT app.schedule_notification_context($1)', schedule.id],
            ['SELECT jobs.claim_automation_slot($1,1)', schedule.id],
            [`SELECT jobs.advance_automation_schedule($1,1,1,'{}')`, schedule.id],
            [`SELECT jobs.note_automation_run($1,1,'{}')`, schedule.id],
            ['SELECT jobs.set_automation_run_requester($1)', runId],
          ])
            assert.ok((await attempt(statement!, [id])) instanceof Error, statement)
        }
        await app.query(`SELECT set_config('cf.org','',true),set_config('cf.action','',true)`)
        assert.ok((await attempt('SELECT jobs.complete_automation_runs($1)', [now])) instanceof Error)
        assert.ok(
          (await attempt(`SELECT app.site_crawl_approval($1,$2)`, [a, editor.subject])) instanceof Error,
        )
        await app.query(`SELECT set_config('cf.automation_run',$1,true)`, [runId])
        assert.ok(
          (await attempt(
            `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
               result_id,price,price_version,access_revision,automation_schedule_id,scheduled_at)
             VALUES (gen_random_uuid(),$1,$2,$1,$3,'{"mode":"http","pageLimit":3}',0,'queued',gen_random_uuid(),0,1,'x',$4,0)`,
            [t.fixture.org, a, editor.subject, schedule.id],
          )) instanceof Error,
        )
        await app.query(`SELECT set_config('cf.automation_run','',true)`)
      }
      // No function the request role may call names a scheduled crawl lease.
      const granted = await attempt(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
         WHERE n.nspname IN ('app','jobs') AND p.proname ~ 'scheduled_crawl|unreported_automation'
           AND has_function_privilege('cf_app',p.oid,'EXECUTE')`,
      )
      assert.deepEqual(granted, [])
      await app.query('ROLLBACK')
    } finally {
      await app.end()
    }
    // The run and its operation are unchanged.
    const after = await t.admin.query<{ status: string }>(
      'SELECT status FROM jobs.automation_run WHERE id=$1',
      [runId],
    )
    assert.equal(after.rows[0]?.status, 'started')
  } finally {
    await worker.close()
  }
})

// A request with a session may not link its own operation to a schedule or month.
await test('a session insert cannot set the schedule columns', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await withAuditStartSession(t, async (app, stamp) => {
    const schedule = randomUUID()
    // The same row without the schedule columns passes the insert triggers.
    await app.query('SAVEPOINT plain')
    const plain = await app.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
         result_id,price,price_version,access_revision)
       SELECT gen_random_uuid(),w.organization_id,w.id,w.customer_id,$2,'{"mode":"sample","pageLimit":5}',0,'queued',
         gen_random_uuid(),0,1,$3 FROM app.workspace w WHERE w.id=$1`,
      [a, owner.subject, stamp],
    )
    assert.equal(plain.rowCount, 1)
    await app.query('ROLLBACK TO SAVEPOINT plain')
    await assert.rejects(
      app.query(
        `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
           result_id,price,price_version,access_revision,automation_schedule_id,scheduled_at)
         SELECT gen_random_uuid(),w.organization_id,w.id,w.customer_id,$2,'{"mode":"sample","pageLimit":5}',0,'queued',
           gen_random_uuid(),0,1,$3,$4,0 FROM app.workspace w WHERE w.id=$1`,
        [a, owner.subject, stamp, schedule],
      ),
      /insufficient_privilege/,
    )
  })
})
