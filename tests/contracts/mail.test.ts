import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { MailResult, MailSettings } from '@crawlfoundry/contracts/mail'
import { issueCode } from '@crawlfoundry/database/operator'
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
  const post = (suffix: '' | '/test' | '/remove', body: unknown, extra: Record<string, string> = {}) =>
    fetch(root + '/operator/mail' + suffix, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  return { get, post }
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
  const saved = MailResult.parse(
    await (
      await operator.post('', {
        version: 0,
        host: 'smtp.studio.example',
        port: smtp.port,
        security: 'starttls',
        username: 'relay',
        password: smtpPassword,
        sender: 'reports@studio.example',
      })
    ).json(),
  )
  assert.ok(saved.ok && saved.settings.configured && saved.settings.version === 1)

  const queued = MailResult.parse(await (await operator.post('/test', {})).json())
  assert.ok(queued.ok && queued.settings.test?.state === 'pending')
  let latest = queued.settings
  for (let i = 0; i < 60 && latest.test?.state === 'pending'; i++) {
    await delay(250)
    latest = MailSettings.parse(await (await operator.get()).json())
  }
  assert.equal(latest.test?.state, 'sent')
  assert.equal(smtp.messages.length, 1)
  assert.ok(smtp.commands.includes('RCPT TO:<operator@studio.example>'))

  assert.deepEqual(
    MailResult.parse(await (await operator.post('/remove', { version: 0, confirmed: true })).json()),
    { ok: false, issue: 'conflict' },
  )
  const removed = MailResult.parse(
    await (await operator.post('/remove', { version: 1, confirmed: true })).json(),
  )
  assert.ok(removed.ok)
  assert.equal(removed.settings.configured, false)
  assert.equal(removed.settings.version, 0)
  assert.equal(removed.settings.host, null)
  assert.equal(removed.settings.passwordSet, false)
  assert.deepEqual(MailResult.parse(await (await operator.post('/test', {})).json()), {
    ok: false,
    issue: 'not_configured',
  })
})
