import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { AccountResult, AccountState } from '@crawlfoundry/contracts/account'
import { Setup } from '@crawlfoundry/contracts/session'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation, local } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem, login, readHeaders } from '../client.ts'

await test('setup accepts a missing choice and both previous choices', () => {
  const look = Setup.pick({ theme: true })
  assert.deepEqual(look.parse({}), {})
  for (const theme of ['system', 'dark', 'light']) assert.equal(look.parse({ theme }).theme, theme)
  assert.equal(look.safeParse({ theme: 'other' }).success, false)
})

function cookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

async function browser(origin: string, value: string) {
  const root = origin + '/api/v1'
  const dashboard = await fetch(root + '/dashboard', { headers: { cookie: value } })
  assert.equal(dashboard.status, 200)
  const { identity } = Dashboard.parse(await dashboard.json())
  const headers = {
    origin,
    cookie: value,
    'X-Crawl-Session': identity.session,
    'content-type': 'application/json',
  }
  const read = (extra: Record<string, string> = {}) =>
    fetch(root + '/account', { headers: { ...headers, ...extra } })
  const change = (input: unknown) =>
    fetch(root + '/account', { method: 'POST', headers, body: JSON.stringify(input) })
  const state = async () => AccountState.parse(await (await read()).json())
  const latest = async () =>
    Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie: value } })).json())
  return { read, change, identity, state, latest }
}

await test('personal settings are session-bound for every role and never expose another user or a credential', async () => {
  await using t = await local({ worker: false })
  const reader = await browser(t.origin, await login(t, 'reader'))
  const second = await browser(t.origin, await login(t, 'reader'))
  const owner = await browser(t.origin, await login(t, 'owner'))
  const prior = await owner.state()
  const initial = await reader.state()
  assert.equal(initial.email, 'reader@demo.example')
  assert.equal(initial.passwordEnabled, false)
  assert.ok(initial.expiresAt > Date.now() && initial.createdAt < initial.expiresAt)
  assert.ok(initial.otherSessions >= 1)
  await expectProblem(await reader.read({ 'X-Crawl-Session': '' }), 403)
  await expectProblem(await reader.read({ 'X-Crawl-Session': owner.identity.session }), 403)
  await expectProblem(await reader.read(readHeaders(t.fixture.grant)), 403)
  await expectProblem(await reader.change({ action: 'profile', name: '   ' }), 400)
  const profile = { action: 'profile', name: '  Käthe Weiß  ' }
  await expectProblem(await reader.change({ ...profile, email: prior.email }), 400)
  await expectProblem(await reader.change({ action: 'revoke', userId: owner.identity.subject }), 400)
  await expectProblem(
    await reader.change({ action: 'password', current: t.password, password: secret() }),
    403,
  )
  const saved = AccountResult.parse(await (await reader.change(profile)).json())
  assert.ok(saved.ok)
  assert.equal(saved.account.name, 'Käthe Weiß')
  assert.equal((await second.state()).name, saved.account.name)
  const dark = { action: 'appearance', appearance: { locale: 'en', theme: 'dark' }, expected: null }
  const light = { ...dark, appearance: { locale: 'de', theme: 'light' } }
  assert.equal((await reader.latest()).appearance, undefined)
  await expectProblem(await reader.change({ ...dark, userId: owner.identity.subject }), 400)
  await expectProblem(
    await reader.change({ ...dark, appearance: { locale: 'en', theme: 'other' } }),
    400,
  )
  const [x, y] = await Promise.all([reader.change(dark), second.change(light)])
  const firstSave = AccountResult.parse(await x.json()),
    otherSave = AccountResult.parse(await y.json())
  assert.notEqual(firstSave.ok, otherSave.ok)
  const winner = firstSave.ok ? firstSave : otherSave
  assert.ok(winner.ok && winner.account.appearance)
  const current = winner.account.appearance
  const user = await second.latest()
  assert.deepEqual(user.appearance, current)
  assert.equal((await owner.latest()).appearance, undefined)
  assert.deepEqual((await second.state()).appearance, current)
  const repeated = AccountResult.parse(await (await reader.change(firstSave.ok ? dark : light)).json())
  assert.ok(repeated.ok)
  assert.deepEqual(repeated.account.appearance, current)
  const reset = { ...dark, expected: current.version, appearance: null }
  const savedAgain = AccountResult.parse(
    await (await reader.change({ ...(firstSave.ok ? light : dark), expected: current.version })).json(),
  )
  assert.ok(savedAgain.ok && savedAgain.account.appearance)
  assert.notEqual(savedAgain.account.appearance.version, current.version)
  assert.deepEqual(await (await second.change(reset)).json(), { ok: false, issue: 'conflict' })
  assert.notEqual((await second.latest()).orgRevision, user.orgRevision)
  assert.equal((await second.latest()).orgAccess, user.orgAccess)
  assert.deepEqual((await second.latest()).sites, user.sites)
  const cleared = AccountResult.parse(
    await (await reader.change({ ...reset, expected: savedAgain.account.appearance.version })).json(),
  )
  assert.ok(cleared.ok)
  const afterClear = cleared.account.appearance
  assert.ok(afterClear && afterClear.version !== savedAgain.account.appearance.version)
  assert.equal(afterClear.choice, undefined)
  assert.deepEqual((await second.latest()).appearance, afterClear)
  assert.deepEqual(await (await second.change(dark)).json(), { ok: false, issue: 'conflict' })
  assert.deepEqual((await reader.state()).appearance, afterClear)
  let expected = afterClear.version
  for (const theme of ['system', 'light', 'dark']) {
    const appearance = { locale: 'de', theme }
    const response = AccountResult.parse(
      await (await reader.change({ action: 'appearance', appearance, expected })).json(),
    )
    assert.ok(response.ok && response.account.appearance)
    expected = response.account.appearance.version
    assert.deepEqual((await second.latest()).appearance?.choice, appearance)
    assert.equal(response.account.email, initial.email)
    assert.notEqual(response.account.email, prior.email)
  }
  const revoked = AccountResult.parse(await (await reader.change({ action: 'revoke' })).json())
  assert.ok(revoked.ok)
  assert.equal(revoked.account.otherSessions, 0)
  await expectProblem(await second.read(), 401)
  assert.deepEqual(await owner.state(), prior)
  assert.deepEqual(await reader.state(), revoked.account)
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
      reader.identity.subject,
    ])
    await expectProblem(await reader.read(), 403)
    await expectProblem(await reader.change(profile), 403)
    await expectProblem(await reader.change(dark), 403)
    await admin.query('UPDATE auth.session SET "expiresAt"=now() WHERE "userId"=$1', [
      owner.identity.subject,
    ])
    await expectProblem(await owner.change(profile), 401)
  } finally {
    await admin.end()
  }
})

await test('a confirmed password change wins once against competing sessions and old in-flight logins', async () => {
  await using t = await blankInstallation({ worker: false })
  const root = t.origin + '/api/v1'
  const headers = { origin: t.origin, 'content-type': 'application/json' }
  const email = 'accounts@owner.example'
  const current = secret()
  const post = (path: string, password: string, extra = {}) =>
    fetch(root + path, { method: 'POST', headers, body: JSON.stringify({ email, password, ...extra }) })
  const setup = await post('/setup', current, {
    code: await issueCode(t.urls.migrate, t.epoch),
    organization: 'Küste',
  })
  const first = await browser(t.origin, cookie(setup))
  const second = await browser(t.origin, cookie(await post('/login', current)))
  const initial = await first.state()
  assert.equal(initial.appearance?.choice?.theme, 'system')
  assert.ok(initial.passwordEnabled)
  assert.equal(initial.otherSessions, 1)
  const change = { action: 'password', current, password: secret() }
  await expectProblem(await first.change({ ...change, password: 'short' }), 400)
  assert.deepEqual(await (await first.change({ ...change, current: secret() })).json(), {
    ok: false,
    issue: 'current',
  })
  assert.deepEqual(await (await first.change({ ...change, password: current })).json(), {
    ok: false,
    issue: 'same',
  })
  assert.deepEqual(await first.state(), initial)
  const other = { ...change, password: secret() }
  const [a, b, racing] = await Promise.all([
    first.change(change),
    second.change(other),
    post('/login', current),
  ])
  assert.equal(Number(a.ok) + Number(b.ok), 1)
  const [winner, loser] = a.ok ? [first, second] : [second, first]
  const result = AccountResult.parse(await (a.ok ? a : b).json())
  assert.ok(result.ok)
  assert.equal(result.account.otherSessions, 0)
  assert.deepEqual(await winner.state(), result.account)
  await expectProblem(await loser.read(), 401)
  if (racing.ok) {
    await expectProblem(await fetch(root + '/dashboard', { headers: { cookie: cookie(racing) } }), 401)
  } else assert.equal(racing.status, 401)
  assert.equal((await post('/login', current)).status, 401)
  assert.equal((await post('/login', a.ok ? other.password : change.password)).status, 401)
  assert.equal((await post('/login', a.ok ? change.password : other.password)).status, 200)
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET paused=true')
    await expectProblem(await winner.change({ action: 'profile', name: 'After restore' }), 503)
  } finally {
    await admin.end()
  }
})
