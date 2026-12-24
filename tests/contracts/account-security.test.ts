import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { AccountResult, AccountSessions, AccountState } from '@crawlfoundry/contracts/account'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'

await test('sessions and the address of an account are changed by its own person only', async () => {
  await using t = await local({ worker: false })
  const root = t.origin + '/api/v1'
  const client = async (cookie: string) => {
    const { identity } = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const headers = {
      origin: t.origin,
      cookie,
      'X-Crawl-Session': identity.session,
      'content-type': 'application/json',
    }
    return {
      get: (path: string) => fetch(root + path, { headers }),
      change: (body: unknown) =>
        fetch(root + '/account', { method: 'POST', headers, body: JSON.stringify(body) }),
    }
  }
  const first = await client(await login(t, 'editor'))
  const second = await client(await login(t, 'editor'))
  const reader = await client(await login(t, 'reader'))
  const raw = await first.get('/account/sessions')
  assert.equal(raw.status, 200)
  assert.match(raw.headers.get('cache-control') ?? '', /no-store/)
  const { sessions } = AccountSessions.parse(await raw.json())
  // The newest other session is the second browser.
  const other = sessions.filter((s) => !s.current)[0]
  assert.ok(other)
  await expectProblem(
    await fetch(root + '/account/sessions', { headers: readHeaders(t.fixture.grant) }),
    403,
  )
  assert.deepEqual(await (await reader.change({ action: 'endSession', id: other.id })).json(), {
    ok: false,
    issue: 'conflict',
  })
  assert.equal((await second.get('/account')).status, 200)
  assert.ok(
    AccountResult.parse(await (await first.change({ action: 'endSession', id: other.id })).json()).ok,
  )
  await expectProblem(await second.get('/account'), 401)
  await expectProblem(await first.change({ action: 'endSession', id: 'x' }), 400)

  // The demo keeps its shared addresses.
  const state = AccountState.parse(await (await first.get('/account')).json())
  assert.equal(state.mail, false)
  await expectProblem(
    await first.change({ action: 'email', email: 'neu@studio.example', current: t.password }),
    403,
    'forbidden',
  )
  const confirm = (token: string, headers: Record<string, string> = {}) =>
    fetch(root + '/email-change', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ token }),
    })
  await expectProblem(await confirm('kurz'), 400)
  await expectProblem(await confirm('x'.repeat(43)), 404, 'not_found')
  await expectProblem(await confirm('x'.repeat(43), { origin: 'https://evil.example' }), 403)

  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  try {
    const token = 'y'.repeat(43)
    await db.query(
      `INSERT INTO app.email_change(user_id,email,token_hash,epoch,created_at,expires_at)
       SELECT $1,'neu@studio.example',$2,epoch,1,9999999999999 FROM app.installation`,
      [t.fixture.editor.subject, createHash('sha256').update(token).digest('hex')],
    )
    const confirmed = await confirm(token)
    assert.deepEqual(await confirmed.json(), { email: 'neu@studio.example' })
    const signIn = (email: string) =>
      fetch(root + '/login', {
        method: 'POST',
        headers: { origin: t.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: t.password }),
      })
    await expectProblem(await signIn('editor@demo.example'), 401)
    assert.equal((await signIn('neu@studio.example')).status, 200)
  } finally {
    await db.end()
  }
})
