import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SignupRequests } from '@crawlfoundry/contracts/signup'
import { Capabilities, OperatorStatus } from '@crawlfoundry/contracts/session'
import { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { MailResult, MailSettings, MailSetup } from '@crawlfoundry/contracts/mail'
import { issueCode } from '@crawlfoundry/database/operator'
import { openDatabase, signup } from '@crawlfoundry/database'
import { digest, policy } from '@crawlfoundry/core'
import { blankInstallation, local } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { fakeSmtp } from '../smtp.ts'

function sessionCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

async function operatorClient(origin: string, cookie: string) {
  const root = origin + '/api/v1'
  const dashboard = await fetch(root + '/dashboard', { headers: { cookie } })
  assert.equal(dashboard.status, 200)
  const { identity } = Dashboard.parse(await dashboard.json())
  const headers = {
    origin,
    cookie,
    'X-Crawl-Session': identity.session,
    'content-type': 'application/json',
  }
  const get = (extra: Record<string, string> = {}) =>
    fetch(root + '/operator/mail', { headers: { ...headers, ...extra } })
  const steps = async () =>
    MailSetup.parse(await (await fetch(root + '/operator/mail/setup', { headers })).json())
  const post = (
    suffix: '' | '/test' | '/remove' | '/check',
    body: unknown,
    extra: Record<string, string> = {},
  ) =>
    fetch(root + '/operator/mail' + suffix, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  const registration = async (body?: unknown) =>
    SignupRequests.parse(
      await (
        await fetch(root + '/operator/registration', {
          headers,
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        })
      ).json(),
    )
  const sources = async () =>
    SetupSources.parse(await (await fetch(root + '/operator/setup/sources', { headers })).json())
  const status = async () =>
    OperatorStatus.parse(await (await fetch(root + '/operator', { headers })).json())
  return { get, post, steps, registration, sources, status }
}

await test('local startup runs the mail worker and only the operator can configure, test and remove SMTP settings', async () => {
  await using smtp = await fakeSmtp()
  await using denied = await local({ worker: false })
  const owner = await operatorClient(denied.origin, await login(denied, 'owner'))
  const editor = await operatorClient(denied.origin, await login(denied, 'editor'))
  for (const client of [owner, editor]) {
    await expectProblem(await client.get(), 403)
    await expectProblem(await client.post('/remove', { version: 0, confirmed: true }), 403)
  }
  await expectProblem(
    await fetch(denied.origin + '/api/v1/operator/mail', { headers: readHeaders(denied.fixture.grant) }),
    403,
  )

  await using t = await blankInstallation({
    mail: { resolve: () => Promise.resolve('127.0.0.1'), plaintext: true, timeout: 5000 },
  })
  const password = secret()
  const setup = await fetch(t.origin + '/api/v1/setup', {
    method: 'POST',
    headers: { origin: t.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      code: await issueCode(t.urls.migrate, t.epoch),
      organization: 'Nord Studio',
      email: 'operator@studio.example',
      password,
    }),
  })
  assert.equal(setup.status, 200)
  const operator = await operatorClient(t.origin, sessionCookies(setup))
  await expectProblem(await operator.get({ 'X-Crawl-Session': '' }), 403)
  await expectProblem(
    await operator.post('/remove', { version: 0, confirmed: true }, { origin: 'https://other.example' }),
    403,
  )
  await expectProblem(await operator.post('/remove', { version: 0, confirmed: false }), 400)
  await expectProblem(await operator.post('/remove', { version: 0 }), 400)

  const initial = MailSettings.parse(await (await operator.get()).json())
  assert.equal(initial.configured, false)
  assert.equal(initial.version, 0)
  assert.deepEqual(MailResult.parse(await (await operator.post('/test', {})).json()), {
    ok: false,
    issue: 'not_configured',
  })
  assert.deepEqual(
    MailResult.parse(await (await operator.post('/remove', { version: 0, confirmed: true })).json()),
    { ok: false, issue: 'not_configured' },
  )

  const smtpPassword = 'Mail-Secret:91a4'
  const draft = {
    version: 0,
    host: 'smtp.studio.example',
    port: smtp.port,
    security: 'starttls',
    username: 'relay',
    password: smtpPassword,
    sender: 'reports@studio.example',
  }
  const preview = MailSetup.parse(await (await operator.post('/check', draft)).json())
  assert.deepEqual(
    preview.steps.map((s) => s.state),
    ['done', 'done', 'done', 'open'],
  )
  assert.ok((await operator.steps()).steps.every((s) => s.state === 'open'))
  assert.equal(smtp.messages.length, 0)
  await expectProblem(await operator.post('/test', { to: 'other@studio.example' }), 400)
  await using deniedRelay = await fakeSmtp({
    reply: (line) => (line.startsWith('AUTH') ? '535 private detail' : undefined),
  })
  const failed = MailSetup.parse(
    await (await operator.post('/check', { ...draft, port: deniedRelay.port })).json(),
  )
  assert.equal(failed.steps[1]?.reason, 'auth')
  assert.equal(JSON.stringify(failed).includes('private detail'), false)
  const saved = MailResult.parse(await (await operator.post('', draft)).json())
  assert.ok(saved.ok && saved.settings.configured && saved.settings.version === 1)

  assert.equal((await operator.sources()).uses.mail, 'own')
  assert.equal((await operator.registration({ allowed: true })).way, 'code')
  const db = await openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.close())
  const request = (name: string) =>
    db.entry((tx) =>
      signup.request(tx, name + '@studio.example', digest('test'), digest(name), digest('code')),
    )
  assert.deepEqual(await request('before'), { step: 'code', known: false })
  assert.equal((await operator.registration({ chosen: 'approval' })).way, 'approval')
  const confirm = () => db.entry((tx) => signup.confirm(tx, db.queue, digest('before'), digest('code')))
  assert.deepEqual(await confirm(), { result: 'gone' })
  assert.deepEqual(await request('waiting'), { step: 'approval', known: false })
  const entry = async () =>
    Capabilities.parse(await (await fetch(t.origin + '/api/v1/capabilities')).json())
  const invitation = (await entry()).invitation
  assert.equal((await operator.registration({ chosen: 'closed' })).way, 'closed')
  assert.equal((await entry()).invitation, invitation)
  const reopened = await operator.registration({ allowed: true })
  assert.equal(reopened.chosen, 'approval')
  assert.equal(reopened.way, 'approval')
  assert.equal((await entry()).signup, 'approval')
  assert.deepEqual(await confirm(), { result: 'gone' })
  const switched = await operator.registration({ chosen: 'code' })
  assert.equal(switched.way, 'code')
  assert.deepEqual(
    switched.requests.map((row) => row.email),
    ['waiting@studio.example'],
  )
  assert.equal((await db.entry((tx) => signup.state(tx, digest('waiting'))))?.step, 'approval')
  assert.equal((await confirm()).result, 'done')
  const { events } = await operator.status()
  for (const event of ['registration_approval', 'registration_code'])
    assert.equal(events.filter((row) => row.event === event).length, 1)
  const queued = MailResult.parse(await (await operator.post('/test', {})).json())
  assert.ok(queued.ok && queued.settings.test?.state === 'pending')
  let latest = queued.settings
  for (let i = 0; i < 60 && latest.test?.state === 'pending'; i++) {
    await delay(250)
    latest = MailSettings.parse(await (await operator.get()).json())
  }
  assert.equal(latest.test?.state, 'sent')
  assert.equal(smtp.messages.length, 1)
  assert.ok((await operator.steps()).steps.every((s) => s.state === 'done'))
  const rejected = await operator.post('', { ...draft, version: 1, port: deniedRelay.port })
  assert.equal(rejected.status, 400)
  assert.equal((await rejected.text()).includes('private detail'), false)
  assert.equal(MailSettings.parse(await (await operator.get()).json()).port, smtp.port)
  assert.ok(smtp.commands.includes('RCPT TO:<operator@studio.example>'))

  assert.deepEqual(
    MailResult.parse(await (await operator.post('/remove', { version: 0, confirmed: true })).json()),
    { ok: false, issue: 'conflict' },
  )
  const removed = MailResult.parse(
    await (await operator.post('/remove', { version: 1, confirmed: true })).json(),
  )
  assert.ok(removed.ok)
  const fallback = await operator.registration()
  assert.equal(fallback.chosen, 'code')
  assert.equal(fallback.way, 'approval')
  assert.equal((await operator.sources()).uses.mail, 'missing')
  assert.equal(removed.settings.configured, false)
  assert.equal(removed.settings.version, 0)
  assert.equal(removed.settings.host, null)
  assert.equal(removed.settings.passwordSet, false)
  assert.deepEqual(MailResult.parse(await (await operator.post('/test', {})).json()), {
    ok: false,
    issue: 'not_configured',
  })
})
