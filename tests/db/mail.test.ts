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
