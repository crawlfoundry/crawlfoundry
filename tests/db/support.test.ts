import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { mail, type Principal } from '@crawlfoundry/database'
import { mailKey, saveMailSettings } from '@crawlfoundry/core/mail'
import { reportProblem, supportLimit, supportStatus } from '@crawlfoundry/core/support'
import { fakeSmtp } from '../smtp.ts'
import { setup } from '../setup.ts'

const recipient = 'support@operator.example'
const origin = 'https://app.example'
const report = { kind: 'bug', message: 'Der Export bricht nach 10 Zeilen ab.', page: '/dashboard' }

await test('a problem report reaches the operator outbox, scoped and limited per person', async () => {
  await using t = await setup()
  const { a, c, owner, reader, other } = t.fixture
  const options = { recipient, origin, now: () => Date.UTC(2026, 11, 19, 9, 30) }
  const outbox = async () =>
    (
      await t.admin.query<{
        recipient: string
        subject: string
        text_body: string
        reply_to: string | null
      }>(
        "SELECT recipient,subject,text_body,reply_to FROM app.mail_outbox WHERE purpose='message' ORDER BY created_at,id",
      )
    ).rows

  // No recipient configured: nothing is accepted or stored.
  assert.deepEqual(await reportProblem(t.app, owner, report, { origin }), {
    ok: false,
    issue: 'not_configured',
  })
  // A recipient without a mail server: nothing is stored either.
  assert.deepEqual(await reportProblem(t.app, owner, report, options), {
    ok: false,
    issue: 'not_configured',
  })
  assert.equal((await outbox()).length, 0)

  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await using smtp = await fakeSmtp()
  const saved = await saveMailSettings(
    t.app,
    owner,
    mailKey(randomBytes(32)),
    {
      version: 0,
      host: 'smtp.operator.example',
      port: smtp.port,
      security: 'starttls',
      username: null,
      sender: 'noreply@operator.example',
    },
    { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
  )
  assert.ok(saved.ok)

  // Machine credentials, foreign workspaces and forged fields are refused.
  const api = { kind: 'api', digest: 'x', client: 'x', resource: 'x' } satisfies Principal
  await assert.rejects(reportProblem(t.app, api, report, options), { code: 'forbidden' })
  await assert.rejects(reportProblem(t.app, other, { ...report, workspaceId: a }, options))
  await assert.rejects(reportProblem(t.app, owner, { ...report, workspaceId: c }, options))
  await assert.rejects(
    reportProblem(t.app, owner, { ...report, organizationId: 'x' }, options),
    /invalid|unrecognized/i,
  )

  // A reader may report. Organization and workspace follow from the server scope.
  assert.deepEqual(await reportProblem(t.app, reader, { ...report, workspaceId: a }, options), {
    ok: true,
  })
  const [first] = await outbox()
  assert.ok(first)
  assert.equal(first.recipient, recipient)
  assert.match(first.subject, /^Crawl Foundry · Bug · Der Export/)
  const scope = (
    await t.admin.query<{ domain: string; name: string }>(
      'SELECT w.domain,o.name FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id WHERE w.id=$1',
      [a],
    )
  ).rows[0]
  assert.ok(scope)
  assert.ok(first.text_body.includes('Workspace: ' + scope.domain))
  assert.ok(first.text_body.includes('Organisation / Organization: ' + scope.name))
  assert.ok(first.text_body.includes('Seite / Page: /dashboard'))
  assert.ok(first.text_body.includes('2026-12-19T09:30:00.000Z'))
  assert.ok(first.reply_to?.includes('@'))
  assert.doesNotMatch(first.text_body, new RegExp(reader.sessionId))

  // Ten reports per person and hour, then the limit. Another person is unaffected.
  for (let i = 1; i < supportLimit; i++)
    assert.deepEqual(await reportProblem(t.app, reader, report, options), { ok: true })
  // The next slots open at the full hour, 30 minutes after 09:30.
  await assert.rejects(reportProblem(t.app, reader, report, options), {
    code: 'rate_limited',
    details: { retryAfter: 1800 },
  })
  assert.deepEqual(await reportProblem(t.app, owner, report, options), { ok: true })
  const later = { ...options, now: () => Date.UTC(2026, 11, 19, 10, 1) }
  assert.deepEqual(await reportProblem(t.app, reader, report, later), { ok: true })
  assert.equal((await outbox()).length, supportLimit + 2)
})

await test('without a support address reports go to the operator, and only a person learns the address', async () => {
  await using t = await setup()
  const { owner, reader } = t.fixture
  const options = { origin }
  const api = { kind: 'api', digest: 'x', client: 'x', resource: 'x' } satisfies Principal
  const sent = async () =>
    (
      await t.admin.query<{ recipient: string }>(
        "SELECT recipient FROM app.mail_outbox WHERE purpose='message' ORDER BY created_at,id",
      )
    ).rows.map((row) => row.recipient)

  // No operator and no mail server: off.
  assert.deepEqual(await supportStatus(t.app, reader), { available: false })
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  // Without a mail server the person writes from their own mail program to the
  // support address or the operator.
  const operatorEmail = (
    await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [owner.subject])
  ).rows[0]?.email
  assert.deepEqual(await supportStatus(t.app, reader), { available: false, contact: operatorEmail })
  assert.deepEqual(await supportStatus(t.app, reader, recipient), {
    available: false,
    contact: recipient,
  })
  await using smtp = await fakeSmtp()
  const saved = await saveMailSettings(
    t.app,
    owner,
    mailKey(randomBytes(32)),
    {
      version: 0,
      host: 'smtp.operator.example',
      port: smtp.port,
      security: 'starttls',
      username: null,
      sender: 'noreply@operator.example',
    },
    { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true },
  )
  assert.ok(saved.ok)
  assert.deepEqual(await supportStatus(t.app, reader), { available: true })
  await assert.rejects(supportStatus(t.app, api), { code: 'forbidden' })

  const email = (
    await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [owner.subject])
  ).rows[0]?.email
  assert.ok(email)
  assert.deepEqual(await reportProblem(t.app, reader, report, options), { ok: true })
  // A configured support address wins over the operator.
  assert.deepEqual(await reportProblem(t.app, reader, report, { ...options, recipient }), { ok: true })
  assert.deepEqual(await sent(), [email, recipient])

  // Other roles and machine credentials never read the operator address.
  // An unknown grant never reaches the database, the worker role is refused by it.
  await assert.rejects(
    t.app.read(api, (tx) => mail.supportRecipient(tx)),
    { code: 'unauthorized' },
  )
  const worker = await t.worker()
  try {
    await assert.rejects(
      worker.process((tx) => mail.supportRecipient(tx)),
      /forbidden|permission denied/,
    )
  } finally {
    await worker.close()
  }
})
