// Shared schedules after a restore, and digest mails that must not block each other
// (schedule_recovery.sql).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { deliverMail } from '@crawlfoundry/core/mail'
import { automationService, policy } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import {
  listScopes,
  mail as outbox,
  openDatabase,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { marketSupplier } from './market-channel-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'
import { setup } from '../setup.ts'

const rhythm: CreateScheduleInput['rhythm'] = {
  frequency: 'weekly',
  weekdays: [1],
  timeOfDay: '07:00',
  timezone: 'Europe/Berlin',
  startDate: new Date().toISOString().slice(0, 10),
}
const audit: CreateScheduleInput = {
  toolKind: 'audit',
  name: 'Audit',
  scope: { kind: 'audit', mode: 'standard', maxPages: 25 },
  rhythm,
  rules: [],
}
async function stamped(db: Database, who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) {
  const [scope] = await db.read(who, (tx) => listScopes(tx, site))
  assert.ok(scope)
  return { ...who, expectedAccess: scope.stamp }
}

await test('restored schedules wait paused until a member switches them on again', async () => {
  await using t = await setup()
  const { a, org, owner, editor } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const offer = marketSupplier(t, a)
  const before = automationService(t.app, undefined, undefined, () => offer)
  const manager = await stamped(t.app, owner, a)
  const free = await before.createSchedule(manager, a, audit)
  const paid = await before.createSchedule(manager, a, {
    toolKind: 'links',
    name: 'Backlinks',
    scope: { kind: 'links' },
    rhythm,
    capPerRunCents: Cents.parse(500),
    capPerMonthCents: Cents.parse(1000),
    rules: [],
  })
  await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=1')
  const sessions = await t.admin.query<{ row: object }>('SELECT to_jsonb(s) AS row FROM auth.session s')

  const epoch = await restore(t.urls.migrate, policy)
  const stored = async () =>
    (
      await t.admin.query<{ state: string; next_run_at: string | null; created_by: string }>(
        'SELECT state,next_run_at,created_by FROM jobs.automation_schedule ORDER BY tool_kind',
      )
    ).rows
  const waiting = { state: 'paused', next_run_at: null, created_by: owner.subject }
  assert.deepEqual(await stored(), [waiting, waiting])

  // The operator resumes the copy and reauthorizes another member than the author.
  await t.admin.query('UPDATE app.installation SET paused=false')
  await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [editor.subject])
  await t.admin.query(
    'INSERT INTO auth.session SELECT * FROM jsonb_populate_recordset(NULL::auth.session,$1)',
    [JSON.stringify(sessions.rows.map(({ row }) => row))],
  )
  await using cleanup = new AsyncDisposableStack()
  const open = async (role: 'app' | 'worker') => {
    const db = await openDatabase({ url: t.urls[role], role, epoch, policy })
    cleanup.defer(() => db.close())
    return db
  }
  const app = await open('app')
  const worker = await open('worker')
  const plan = () => runAutomationPlannerTick(worker, undefined, Date.now, () => offer)
  const runs = async () =>
    (
      await t.admin.query<{ tool_kind: string; status: string; actor: string | null }>(
        `SELECT s.tool_kind,concat_ws(':',r.status,r.reason) AS status,m.actor FROM jobs.automation_run r
         JOIN jobs.automation_schedule s ON s.id=r.schedule_id
         LEFT JOIN jobs.market_order m ON m.id=r.market_order_id ORDER BY s.tool_kind`,
      )
    ).rows
  await plan()
  assert.deepEqual(await runs(), [])

  const svc = automationService(app, undefined, undefined, () => offer)
  const member = await stamped(app, editor, a)
  // Another change alone starts nothing.
  await svc.updateSchedule(member, a, free.id, { name: 'Neuer Name' })
  assert.partialDeepStrictEqual(await stored(), [{ state: 'paused' }, { state: 'paused' }])
  await svc.resumeSchedule(member, a, free.id)
  // A paid schedule needs a member who may buy.
  await assert.rejects(svc.resumeSchedule(member, a, paid.id))
  await assert.rejects(svc.updateSchedule(member, a, paid.id, { state: 'active' }))
  assert.partialDeepStrictEqual(await stored(), [{ state: 'active' }, { state: 'paused' }])
  await t.admin.query("UPDATE app.membership SET level='manage',revision=revision+1 WHERE user_id=$1", [
    editor.subject,
  ])
  // A reactivated member starts without a spending allowance.
  await t.admin.query('SELECT billing.member_limit($1,$2,1000)', [org, editor.subject])
  const buyer = await stamped(app, editor, a)
  await svc.resumeSchedule(buyer, a, paid.id)
  const active = { state: 'active', created_by: editor.subject }
  assert.partialDeepStrictEqual(await stored(), [active, active])
  await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$1', [Date.now() - 1000])
  await plan()
  assert.deepEqual(await runs(), [
    { tool_kind: 'audit', status: 'started', actor: null },
    { tool_kind: 'links', status: 'started', actor: editor.subject },
  ])
})

await test('digest mails', async (suite) => {
  await using t = await setup()
  const { a, org, owner, editor, reader } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const svc = automationService(t.app)
  const plan = await svc.createSchedule(await stamped(t.app, owner, a), a, {
    ...audit,
    rules: [
      {
        event: 'finished',
        enabled: true,
        channels: ['email'],
        bundling: 'daily_08',
        recipients: [owner.subject, editor.subject, reader.subject],
      },
    ],
  })
  const collect = (who: string, count: number, schedule = plan.id) =>
    t.admin.query(
      `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,
         rule_id,event,title,message,email_digest_status,email_digest_due_at,created_at)
       SELECT $1,$2,$3,$4,(SELECT id FROM app.automation_rule WHERE schedule_id=$3),'finished','Lauf abgeschlossen',repeat('x',300),'pending',1,n
       FROM generate_series(1,$5::int) n`,
      [a, org, schedule, who, count],
    )
  const open = async (who: string) =>
    (
      await t.admin.query<{ status: string; mailed: boolean; n: number }>(
        `SELECT email_digest_status status,delivered_email mailed,count(*)::int n
         FROM app.automation_notification WHERE recipient_user_id=$1 GROUP BY 1,2 ORDER BY 1,2`,
        [who],
      )
    ).rows
  const mails = async () =>
    (
      await t.admin.query<{ id: string; recipient: string; text_body: string }>(
        "SELECT id,recipient,text_body FROM app.mail_outbox WHERE purpose='automation' ORDER BY recipient",
      )
    ).rows

  await suite.test('new functions keep their rights', () => checkFunctionAccess(t.admin))

  await suite.test('without mail settings the entries close and do not claim a mail', async () => {
    await collect(owner.subject, 1)
    await reconcileAutomationCompletions(worker)
    assert.deepEqual(await open(owner.subject), [{ status: 'sent', mailed: false, n: 1 }])
    await t.admin.query('DELETE FROM app.automation_notification')
    await t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('mail.example',465,'tls','cf@demo.example',1,1)`)
  })

  await suite.test('a long digest is shortened and a broken one holds back nobody', async () => {
    await outbox.setOrigin(t.app, 'https://studio.example')
    await collect(owner.subject, 700)
    await collect(reader.subject, 1)
    await collect(editor.subject, 1)
    const address = await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
      reader.subject,
    ])
    const rename = (email: string) =>
      t.admin.query('UPDATE auth."user" SET email=$2 WHERE id=$1', [reader.subject, email])
    await rename('not an address')
    await assert.rejects(reconcileAutomationCompletions(worker), AggregateError)
    const sent = await mails()
    assert.equal(sent.length, 2)
    const long = sent.find((mail) => mail.recipient === 'owner@demo.example')!
    assert.equal(long.text_body, '')
    const messages: string[] = []
    const send = (_: unknown, mail: { text: string }) => {
      messages.push(mail.text)
      return Promise.resolve()
    }
    const results = await Promise.all([
      deliverMail(worker, long.id, Buffer.alloc(32), {}, send),
      deliverMail(worker, long.id, Buffer.alloc(32), {}, send),
    ])
    assert.deepEqual(results.sort(), ['same', 'sent'])
    assert.equal(await deliverMail(worker, long.id, Buffer.alloc(32), {}, send), 'same')
    assert.equal(messages.length, 1)
    assert.ok(messages[0]!.length <= 100_000)
    assert.match(messages[0]!, /garten\.example.*Audit.*Lauf abgeschlossen\nxxx/)
    assert.match(messages[0]!, /und [1-9]\d+ weitere Meldungen in Crawl Foundry/)
    assert.match(messages[0]!, /https:\/\/studio\.example\//)
    assert.match(messages[0]!, /Alarme in deinem Konto abbestellen/)
    const editorMail = sent.find((row) => row.id !== long.id)!
    assert.equal(await deliverMail(worker, editorMail.id, Buffer.alloc(32), {}, async () => {}), 'sent')
    assert.deepEqual(await open(owner.subject), [{ status: 'sent', mailed: true, n: 700 }])
    assert.deepEqual(await open(editor.subject), [{ status: 'sent', mailed: true, n: 1 }])
    assert.deepEqual(await open(reader.subject), [{ status: 'pending', mailed: false, n: 1 }])
    await rename(address.rows[0]!.email)
    await reconcileAutomationCompletions(worker)
    assert.equal((await mails()).length, 3)
    const pending = (await mails()).find((row) => row.recipient === address.rows[0]!.email)!
    await t.admin.query('DELETE FROM app.assignment WHERE user_id=$1 AND target=$2', [reader.subject, a])
    assert.equal(await deliverMail(worker, pending.id, Buffer.alloc(32), {}, send), 'same')
    assert.equal(messages.length, 1)
    assert.deepEqual(await open(reader.subject), [{ status: 'sent', mailed: false, n: 1 }])
  })

  await suite.test('only live schedules remain in an already queued digest', async () => {
    await t.admin.query('DELETE FROM app.automation_notification')
    await t.admin.query('DELETE FROM app.mail_outbox')
    const second = await svc.createSchedule(await stamped(t.app, owner, a), a, {
      ...audit,
      name: 'Removed',
      rules: [
        {
          event: 'finished',
          enabled: true,
          channels: ['email'],
          bundling: 'daily_08',
          recipients: [owner.subject],
        },
      ],
    })
    await collect(owner.subject, 1)
    await collect(owner.subject, 1, second.id)
    await reconcileAutomationCompletions(worker)
    const rows = await mails()
    assert.equal(rows.length, 1)
    await t.admin.query(
      "UPDATE jobs.automation_schedule SET state='paused',deleted_at=billing.now_ms() WHERE id=$1",
      [second.id],
    )
    const sent: string[] = []
    assert.equal(
      await deliverMail(worker, rows[0]!.id, Buffer.alloc(32), {}, (_, item) => {
        sent.push(item.text)
        return Promise.resolve()
      }),
      'sent',
    )
    assert.match(sent[0]!, /Audit/)
    assert.doesNotMatch(sent[0]!, /Removed/)
    assert.deepEqual(await open(owner.subject), [
      { status: 'sent', mailed: false, n: 1 },
      { status: 'sent', mailed: true, n: 1 },
    ])
  })

  await suite.test('the sixth immediate alert joins the next digest', async () => {
    await t.admin.query('DELETE FROM app.automation_notification')
    await t.admin.query('DELETE FROM app.mail_outbox')
    const immediate = await svc.createSchedule(await stamped(t.app, owner, a), a, {
      ...audit,
      name: 'Immediate',
      rules: [
        {
          event: 'finished',
          enabled: true,
          channels: ['email'],
          bundling: 'immediate',
          recipients: [owner.subject],
        },
      ],
    })
    await t.admin.query(
      `INSERT INTO jobs.automation_run(id,schedule_id,slot_at,workspace_id,organization_id,status,
      cost_cents,created_at,finished_at,alert_state)
      SELECT gen_random_uuid(),id,billing.now_ms()-n*1000,workspace_id,organization_id,'completed',
        0,billing.now_ms()-n*1000,billing.now_ms(),'pending'
      FROM jobs.automation_schedule CROSS JOIN generate_series(1,7) n WHERE id=$1`,
      [immediate.id],
    )
    await reconcileAutomationCompletions(worker)
    assert.equal((await mails()).length, 5)
    assert.deepEqual(await open(owner.subject), [
      { status: 'pending', mailed: false, n: 2 },
      { status: 'sent', mailed: false, n: 5 },
    ])
    const full: string[] = []
    assert.equal(
      await deliverMail(worker, (await mails())[0]!.id, Buffer.alloc(32), {}, (_, item) => {
        full.push(item.text)
        return Promise.resolve()
      }),
      'sent',
    )
    assert.match(
      full[0]!,
      /Automatisierter Lauf beendet.*\n\nWebsite: garten\.example\nZeitplan: Immediate/,
    )
    assert.match(full[0]!, /https:\/\/studio\.example\//)
    assert.match(full[0]!, /abbestellen/)
    await reconcileAutomationCompletions(worker, () => Date.now() + 86400000)
    assert.equal((await mails()).length, 6)
    const summary = await t.admin.query(
      "SELECT cardinality(alert_ids) AS size FROM app.mail_outbox WHERE person_template='digest'",
    )
    assert.deepEqual(summary.rows, [{ size: 2 }])
  })

  await suite.test('a full mail queue keeps the digest for later', async () => {
    await t.admin.query('DELETE FROM app.automation_notification')
    await t.admin.query('DELETE FROM app.mail_outbox')
    await t.admin
      .query(`INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at)
      SELECT 'full:'||n,'message','x@demo.example','x','x',floor(extract(epoch FROM clock_timestamp())*1000)
      FROM generate_series(1,1000) n`)
    await collect(owner.subject, 2)
    await reconcileAutomationCompletions(worker)
    assert.deepEqual(await open(owner.subject), [{ status: 'pending', mailed: false, n: 2 }])
    await t.admin.query("DELETE FROM app.mail_outbox WHERE purpose='message'")
    await reconcileAutomationCompletions(worker)
    assert.equal(
      await deliverMail(worker, (await mails())[0]!.id, Buffer.alloc(32), {}, async () => {}),
      'sent',
    )
    assert.deepEqual(await open(owner.subject), [{ status: 'sent', mailed: true, n: 2 }])
    assert.equal((await mails()).length, 1)
  })
})
