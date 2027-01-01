import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Principal } from '@crawlfoundry/database'
import {
  checkMailSettings,
  mailSetup,
  deliverMail,
  enqueueMail,
  mailKey,
  mailSettings,
  MailError,
  removeMailSettings,
  saveMailSettings,
  sendSmtp,
  sendTestMail,
} from '@crawlfoundry/core/mail'
import { mailWorker } from '@crawlfoundry/worker/mail'
import { signupService } from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import { fakeSmtp } from '../smtp.ts'

const password = 'Relay-Secret:7f3e'
const message = {
  key: 'alert:1',
  to: 'team@studio.example',
  subject: 'Audit alert',
  text: 'Two new errors.',
}
const local = { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 }

await test('codes are sealed, expedited and discarded at expiry or delivery failure', async () => {
  await using t = await setup({ passwordHash: 'p'.repeat(100) })
  const { owner } = t.fixture
  const key = randomBytes(32)
  const service = signupService(t.app, key, 'https://seo.example')
  await t.admin.query('UPDATE app.installation SET operator_id=$1,allow_organizations=true', [
    owner.subject,
  ])
  await t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
  await service.setRegistration(owner, { chosen: 'code' })
  const visitor = '127.0.0.1'
  const started = await service.start(
    { email: 'new@example.org', password: 'p'.repeat(16), proof: 'checked' },
    visitor,
    () => Promise.resolve('p'.repeat(100)),
  )
  const reset = await service.forgot('owner@demo.example', visitor)
  const { rows } = await t.admin.query<{
    id: string
    kind: string
    priority: number
    subject: string
    text_body: string
  }>(
    `SELECT m.id,m.person_template AS kind,j.priority,m.subject,m.text_body
     FROM app.mail_outbox m JOIN pgboss.job j ON j.id=m.id ORDER BY m.person_template`,
  )
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['code', 'reset'],
  )
  for (const r of rows) {
    assert.ok(r.priority > 0)
    assert.doesNotMatch(r.subject, /\d{6}/)
    assert.match(r.text_body, /^cf-handover-v1:/)
  }
  const worker = await t.worker()
  try {
    await t.admin.query('UPDATE app.mail_outbox SET code_until=1 WHERE id=$1', [rows[0]!.id])
    let called = 0
    const down = () => {
      called++
      return Promise.reject(new MailError('connection'))
    }
    assert.equal(await deliverMail(worker, rows[0]!.id, mailKey(key), {}, down), 'same')
    assert.equal(called, 0)
    const ambiguous = await service.start(
      { email: 'uncertain@example.org', password: 'p'.repeat(16), proof: 'checked' },
      visitor,
      () => Promise.resolve('p'.repeat(100)),
    )
    const unclear = (
      await t.admin.query<{ id: string }>('SELECT id FROM app.mail_outbox WHERE recipient=$1', [
        ambiguous.email,
      ])
    ).rows[0]!.id
    const lost = () => Promise.reject(new MailError('timeout', true))
    assert.equal(await deliverMail(worker, unclear, mailKey(key), {}, lost), 'failed')
    assert.equal(await deliverMail(worker, unclear, mailKey(key), {}, lost), 'same')
    const unknownFirst = await service.forgot('other@example.org', visitor)
    assert.deepEqual(await service.resetState(unknownFirst.ticket), {})
    assert.equal(await deliverMail(worker, rows[1]!.id, mailKey(key), {}, down), 'retry')
    assert.equal(await deliverMail(worker, rows[1]!.id, mailKey(key), {}, down), 'failed')
    assert.equal(await deliverMail(worker, rows[1]!.id, mailKey(key), {}, down), 'same')
    assert.equal(called, 2)
    assert.deepEqual(await service.resetState(reset.ticket), {})
    assert.deepEqual(await service.resetState(unknownFirst.ticket), {})
    assert.equal((await service.state(started.ticket)).reason, undefined)
    const unknownAfter = await service.forgot('absent@example.org', visitor)
    assert.deepEqual(Object.keys(unknownAfter), Object.keys(reset))
    assert.notEqual(unknownAfter.ticket, reset.ticket)
    assert.deepEqual(await service.resetState(unknownAfter.ticket), {})
    const failed = await t.admin.query(
      "SELECT FROM app.mail_outbox WHERE delivery_reason='code_undelivered'",
    )
    assert.equal(failed.rowCount, 3)
    await t.admin.query('DELETE FROM app.mail_setting')
    assert.equal((await service.state(started.ticket)).reason, 'code_undelivered')
    assert.equal((await service.resetState(reset.ticket)).reason, 'code_undelivered')
    const unknown = await service.forgot('unknown@example.org', visitor)
    assert.deepEqual(await service.resetState(unknown.ticket), await service.resetState(reset.ticket))
    assert.equal(
      (await t.admin.query("SELECT FROM app.mail_outbox WHERE text_body<>'' OR state<>'failed'"))
        .rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})

await test('kind totals count only accepted messages in the current UTC day', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query(`INSERT INTO app.mail_outbox(
    idempotency,purpose,recipient,subject,text_body,state,created_at,finished_at,person_template,failure)
    SELECT key,'message','team@example.org','subject','',state,at_ms-1,
      CASE WHEN state<>'pending' THEN at_ms END,template,CASE WHEN state='failed' THEN 'rejected' END
    FROM (VALUES
      ('known:1','sent','known',0),('known:2','sent','known',0),
      ('invitation:1','sent',NULL,0),('handover:1','sent',NULL,0),
      ('operator:1','sent',NULL,0),('report:1','sent',NULL,0),
      ('report:2','pending',NULL,0),('report:3','failed',NULL,0),
      ('report:4','sent',NULL,1),('unrelated','sent',NULL,0)
    ) fixture(key,state,template,days)
    CROSS JOIN LATERAL (SELECT billing.now_ms()-days*86400000 AS at_ms) stamp`)
  const settings = await mailSettings(t.app, owner)
  assert.deepEqual(
    settings.kinds.map((row) => [row.kind, row.today]),
    [
      ['codes', 2],
      ['notices', 1],
      ['invitations', 2],
      ['alerts', 0],
      ['reports', 1],
    ],
  )
})

await test('mail stays off until the operator configures it and delivers each key once', async () => {
  await using t = await setup()
  await using smtp = await fakeSmtp()
  const { owner, editor } = t.fixture
  const key = mailKey(randomBytes(32))
  const worker = await t.worker()
  const rows = async () =>
    (await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM app.mail_outbox')).rows[0]?.n
  const jobs = async () =>
    (
      await t.admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pgboss.job WHERE name='mail-v1'",
      )
    ).rows[0]?.n
  const enqueue = (m: Parameters<typeof enqueueMail>[2]) =>
    t.app.write(owner, (tx, queue) => enqueueMail(tx, queue, m))
  try {
    // Without configuration nothing is stored, queued or sent.
    assert.equal(await enqueue(message), null)
    assert.equal(await rows(), 0)
    assert.equal(await jobs(), 0)
    assert.equal((await worker.queue.getQueue('mail-v1'))?.retryLimit, 4)

    // Only the installation operator reads or changes the mail server.
    const api = { kind: 'api', digest: 'x', client: 'x', resource: 'x' } satisfies Principal
    for (const who of [owner, editor, api]) {
      await assert.rejects(mailSettings(t.app, who), { code: 'forbidden' })
      await assert.rejects(sendTestMail(t.app, who), { code: 'forbidden' })
    }
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const withoutPassword = {
      version: 0,
      host: 'smtp.studio.example',
      port: smtp.port,
      security: 'starttls',
      username: 'relay',
      sender: 'reports@studio.example',
    } as const
    const input = { ...withoutPassword, password }
    await assert.rejects(saveMailSettings(t.app, editor, key, input), { code: 'forbidden' })
    assert.deepEqual(await sendTestMail(t.app, owner), { ok: false, issue: 'not_configured' })

    for (const actor of [editor, api, { ...api, kind: 'mcp' as const }]) {
      await assert.rejects(checkMailSettings(t.app, actor, key, input, local), { code: 'forbidden' })
      await assert.rejects(mailSetup(t.app, actor), { code: 'forbidden' })
      await assert.rejects(sendTestMail(t.app, actor), { code: 'forbidden' })
    }
    assert.equal(smtp.commands.length, 0)
    const preview = await checkMailSettings(t.app, owner, key, input, local)
    assert.deepEqual(
      preview.steps.map((s) => s.state),
      ['done', 'done', 'done', 'open'],
    )
    assert.equal((await mailSettings(t.app, owner)).configured, false)
    assert.equal(await rows(), 0)
    const saved = await saveMailSettings(t.app, owner, key, input, local)
    assert.ok(saved.ok)
    assert.equal(saved.settings.passwordSet, true)
    assert.deepEqual(await saveMailSettings(t.app, owner, key, input), { ok: false, issue: 'conflict' })
    // Another server needs the password again, so the stored one cannot be redirected.
    assert.deepEqual(
      await saveMailSettings(t.app, owner, key, {
        ...withoutPassword,
        version: 1,
        host: 'evil.example',
      }),
      { ok: false, issue: 'password_required' },
    )
    await using deniedRelay = await fakeSmtp({
      reply: (line) => (line.startsWith('AUTH') ? '535 private detail' : undefined),
    })
    await assert.rejects(
      saveMailSettings(
        t.app,
        owner,
        key,
        {
          ...input,
          version: 1,
          port: deniedRelay.port,
          password: 'bad',
        },
        local,
      ),
      { code: 'invalid_request' },
    )
    assert.deepEqual(await mailSettings(t.app, owner), saved.settings)
    assert.equal(deniedRelay.messages.length, 0)
    assert.deepEqual(
      await saveMailSettings(
        t.app,
        owner,
        key,
        {
          ...withoutPassword,
          version: 1,
          port: deniedRelay.port,
        },
        local,
      ),
      { ok: false, issue: 'password_required' },
    )
    const kept = await saveMailSettings(t.app, owner, key, { ...withoutPassword, version: 1 }, local)
    assert.equal(
      smtp.commands.some((line) => /^(RCPT|DATA)/.test(line)),
      false,
    )
    for (let check = 0; check < 6; check++)
      await checkMailSettings(t.app, owner, key, { ...input, version: 2 }, local)
    await assert.rejects(checkMailSettings(t.app, owner, key, { ...input, version: 2 }, local), {
      code: 'rate_limited',
    })
    assert.ok(kept.ok && kept.settings.passwordSet && kept.settings.version === 2)
    const stored = await t.admin.query<{ sealed: string }>('SELECT sealed FROM app.mail_setting')
    for (const value of [saved, kept, await mailSettings(t.app, owner), stored.rows])
      assert.equal(JSON.stringify(value).includes(password), false)

    // Header injection never reaches the outbox.
    await assert.rejects(enqueue({ ...message, subject: 'Hi\r\nBcc: x@y.example' }))
    const first = await enqueue(message)
    const again = await enqueue({ ...message, text: 'Changed' })
    assert.ok(first && 'id' in first && first.created)
    assert.deepEqual(again, { id: first.id, created: false })
    assert.equal(await rows(), 1)
    assert.equal(await jobs(), 1)

    // Transient failures retry until the limit. Then the message stays failed.
    const failing = () => Promise.reject(new MailError('connection'))
    const outcomes = []
    for (let i = 0; i < 6; i++) outcomes.push(await deliverMail(worker, first.id, key, local, failing))
    assert.deepEqual(outcomes, ['retry', 'retry', 'retry', 'retry', 'failed', 'same'])
    const [failed] = (
      await t.admin.query<Record<string, unknown>>(
        'SELECT state,attempts,failure,text_body FROM app.mail_outbox WHERE id=$1',
        [first.id],
      )
    ).rows
    assert.deepEqual(failed, { state: 'failed', attempts: 5, failure: 'connection', text_body: '' })

    // A permanent failure ends at once.
    const denied = await enqueue({ ...message, key: 'alert:2' })
    assert.ok(denied && 'id' in denied)
    const auth = () => Promise.reject(new MailError('auth'))
    assert.equal(await deliverMail(worker, denied.id, key, local, auth), 'failed')

    // The queued test mail reaches the operator through the real queue and relay.
    await mailWorker(worker, key, local)
    const queued = await sendTestMail(t.app, owner)
    assert.ok(queued.ok && queued.settings.test?.state === 'pending')
    const repeated = await sendTestMail(t.app, owner)
    assert.ok(repeated.ok && repeated.settings.test?.id === queued.settings.test.id)
    let state = queued.settings
    for (let i = 0; i < 60 && state.test?.state === 'pending'; i++) {
      await delay(250)
      state = await mailSettings(t.app, owner)
    }
    assert.equal(state.test?.state, 'sent')
    assert.ok((await mailSetup(t.app, owner)).steps.every((step) => step.state === 'done'))
    assert.equal(smtp.messages.length, 1)
    assert.ok(smtp.commands.includes('RCPT TO:<owner@demo.example>'))
    const token = smtp.commands.findLast((c) => c.startsWith('AUTH PLAIN '))?.slice(11) ?? ''
    assert.equal(Buffer.from(token, 'base64').toString(), '\0relay\0' + password)
  } finally {
    await worker.close()
  }
})

await test('test deliveries are bounded and apply only to the saved mail server', async () => {
  await using t = await setup()
  await using relay = await fakeSmtp()
  const { owner } = t.fixture
  const key = mailKey(randomBytes(32))
  const config = {
    host: 'smtp.studio.example',
    port: relay.port,
    security: 'starttls',
    username: null,
    sender: 'reports@studio.example',
  }
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const worker = await t.worker()
  try {
    assert.ok((await saveMailSettings(t.app, owner, key, { ...config, version: 0 }, local)).ok)
    const limits: unknown[] = []
    const slow = { ...local, timeout: 30_000 }
    for (let i = 0; i < 3; i++) {
      const queued = await sendTestMail(t.app, owner)
      assert.ok(queued.ok && queued.settings.test)
      const id = queued.settings.test.id
      // A shorter deadline would send it again while a slow server still confirms it.
      const delivered = deliverMail(worker, id, key, slow, (config, sent, options) => {
        limits.push(options?.timeout)
        return sendSmtp(config, sent, options)
      })
      assert.equal(await delivered, 'sent')
    }
    assert.deepEqual(limits, [30_000, 30_000, 30_000])
    await assert.rejects(sendTestMail(t.app, owner), { code: 'limit_reached' })
    assert.equal(relay.messages.length, 3)
    const saved = await saveMailSettings(
      t.app,
      owner,
      key,
      {
        ...config,
        version: 1,
        sender: 'new@studio.example',
      },
      local,
    )
    assert.ok(saved.ok && saved.settings.test === null)
    assert.deepEqual(
      (await mailSetup(t.app, owner)).steps.map((s) => s.state),
      ['done', 'skipped', 'done', 'open'],
    )
  } finally {
    await worker.close()
  }
})

await test('only the operator can remove SMTP configuration and removal clears pending deliveries', async () => {
  await using t = await setup()
  const { owner, editor } = t.fixture
  const key = mailKey(randomBytes(32))
  const api = { kind: 'api', digest: 'x', client: 'x', resource: 'x' } satisfies Principal
  for (const who of [owner, editor, api]) {
    await assert.rejects(removeMailSettings(t.app, who, { version: 0, confirmed: true }), {
      code: 'forbidden',
    })
  }
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await assert.rejects(removeMailSettings(t.app, editor, { version: 0, confirmed: true }), {
    code: 'forbidden',
  })
  assert.deepEqual(await removeMailSettings(t.app, owner, { version: 0, confirmed: true }), {
    ok: false,
    issue: 'not_configured',
  })
  await using smtp = await fakeSmtp()
  const saved = await saveMailSettings(
    t.app,
    owner,
    key,
    {
      version: 0,
      host: 'smtp.studio.example',
      port: smtp.port,
      security: 'starttls',
      username: 'relay',
      password,
      sender: 'reports@studio.example',
    },
    local,
  )
  assert.ok(saved.ok && saved.settings.version === 1)
  const pending = await t.app.write(owner, (tx, queue) =>
    enqueueMail(tx, queue, { ...message, key: 'alert:remove' }),
  )
  assert.ok(pending && 'id' in pending && pending.created)
  assert.deepEqual(await removeMailSettings(t.app, owner, { version: 0, confirmed: true }), {
    ok: false,
    issue: 'conflict',
  })
  const removed = await removeMailSettings(t.app, owner, { version: 1, confirmed: true })
  assert.ok(removed.ok)
  assert.deepEqual(removed.settings, {
    kinds: [
      { kind: 'codes', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
      { kind: 'notices', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
      { kind: 'invitations', way: 'link', today: 0, limit: null },
      { kind: 'alerts', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
      { kind: 'reports', way: 'link', today: 0, limit: null },
    ],
    configured: false,
    version: 0,
    host: null,
    port: null,
    security: null,
    username: null,
    sender: null,
    passwordSet: false,
    test: null,
  })
  assert.equal((await t.admin.query('SELECT FROM app.mail_setting')).rowCount, 0)
  const [cleared] = (
    await t.admin.query<Record<string, unknown>>(
      'SELECT state,failure,text_body FROM app.mail_outbox WHERE id=$1',
      [pending.id],
    )
  ).rows
  assert.deepEqual(cleared, { state: 'failed', failure: 'setup', text_body: '' })
  assert.equal(
    await t.app.write(owner, (tx, queue) =>
      enqueueMail(tx, queue, { ...message, key: 'alert:after-remove' }),
    ),
    null,
  )
  assert.deepEqual(await removeMailSettings(t.app, owner, { version: 1, confirmed: true }), {
    ok: false,
    issue: 'conflict',
  })
  assert.deepEqual(await removeMailSettings(t.app, owner, { version: 0, confirmed: true }), {
    ok: false,
    issue: 'not_configured',
  })
  const reconfigured = await saveMailSettings(
    t.app,
    owner,
    key,
    {
      version: 0,
      host: 'smtp.studio.example',
      port: smtp.port,
      security: 'tls',
      username: null,
      sender: 'reports@studio.example',
    },
    local,
  )
  assert.ok(reconfigured.ok && reconfigured.settings.configured && reconfigured.settings.version === 1)
})
