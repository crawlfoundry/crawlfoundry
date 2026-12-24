import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  OperatorOrganizations,
  OperatorUser,
  OperatorUserResult,
  OperatorUsers,
} from '@crawlfoundry/contracts/operator-users'
import { Client } from 'pg'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'

async function client(t: Local, cookie: string) {
  const root = t.origin + '/api/v1'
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
    post: (path: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(root + path, {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(body),
      }),
  }
}
const signIn = (t: Local, profile: string, password = t.password) =>
  fetch(t.origin + '/api/v1/login', {
    method: 'POST',
    headers: { origin: t.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: profile + '@demo.example', password }),
  })

await test('the operator blocks, unblocks, resets and deletes accounts over HTTP', async () => {
  await using t = await local({ worker: false })
  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  try {
    const { owner, editor, reader, org } = t.fixture
    await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const operator = await client(t, await login(t, 'owner'))
    const editorCookie = await login(t, 'editor')
    const member = await client(t, editorCookie)

    const list = await operator.post('/operator/users/search', { page: 1 })
    assert.equal(list.status, 200)
    const raw = await list.text()
    assert.doesNotMatch(raw, /password|token|ipAddress|session/i)
    assert.equal(OperatorUsers.parse(JSON.parse(raw)).total, 4)
    await expectProblem(await member.post('/operator/users/search', { page: 1 }), 403, 'forbidden')
    await expectProblem(await member.get('/operator/users/' + reader.subject), 403, 'forbidden')
    await expectProblem(
      await fetch(t.origin + '/api/v1/operator/users/' + reader.subject, {
        headers: readHeaders(t.fixture.grant),
      }),
      403,
    )
    await expectProblem(await operator.get('/operator/users/unbekannt'), 404, 'not_found')
    await expectProblem(await operator.post('/operator/users/search', { page: 0 }), 400)
    await expectProblem(
      await operator.post('/operator/users/search', { page: 1 }, { origin: 'https://evil.example' }),
      403,
    )

    const path = '/operator/users/' + editor.subject
    const read = async () => OperatorUser.parse(await (await operator.get(path)).json())
    const change = async (body: object) =>
      operator.post(path + '/change', { revision: (await read()).revision, change: body })
    const blocked = await change({ action: 'block', reason: 'Test' })
    assert.equal(blocked.status, 200)
    assert.equal(OperatorUserResult.parse(await blocked.json()).user?.state, 'blocked')
    // The old session ends, a new sign-in looks like a wrong password.
    await expectProblem(await member.get('/dashboard'), 401, 'unauthorized')
    await expectProblem(await signIn(t, 'editor'), 401, 'unauthorized')
    await expectProblem(await change({ action: 'resetPassword' }), 403, 'forbidden')
    assert.equal((await change({ action: 'unblock', reason: 'Test' })).status, 200)
    await login(t, 'editor')
    assert.ok((await read()).lastLoginAt)

    await expectProblem(await change({ action: 'resetPassword' }), 409, 'mail_unavailable')
    await db.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
    const sent = await change({ action: 'resetPassword' })
    assert.equal(sent.status, 200)
    const mail = await db.query<{ text_body: string }>('SELECT text_body FROM app.mail_outbox')
    const token = /\/reset#([A-Za-z0-9_-]{43})/.exec(mail.rows[0]!.text_body)![1]!
    assert.ok(!(await sent.text()).includes(token))
    const reset = (body: unknown) =>
      fetch(t.origin + '/api/v1/password-reset', {
        method: 'POST',
        headers: { origin: t.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    await expectProblem(await reset({ token, password: 'kurz' }), 400)
    await expectProblem(
      await reset({ token: 'x'.repeat(43), password: 'ein neues Passwort' }),
      404,
      'not_found',
    )
    assert.equal((await reset({ token, password: 'ein neues Passwort' })).status, 200)
    await expectProblem(await signIn(t, 'editor'), 401)
    assert.equal((await signIn(t, 'editor', 'ein neues Passwort')).status, 200)
    await expectProblem(await reset({ token, password: 'ein neues Passwort' }), 404, 'not_found')

    const organizations = OperatorOrganizations.parse(
      await (await operator.post('/operator/organizations/search', { page: 1 })).json(),
    )
    assert.equal(organizations.total, 2)
    const credit = { requestId: crypto.randomUUID(), cents: 2500, reason: 'Kulanz' }
    const booked = await operator.post(`/operator/organizations/${org}/credit`, credit)
    assert.deepEqual(await booked.json(), { availableCents: 2500 })
    await expectProblem(await member.post(`/operator/organizations/${org}/credit`, credit), 401)
    await expectProblem(
      await operator.post(`/operator/organizations/${org}/credit`, {
        ...credit,
        requestId: crypto.randomUUID(),
        cents: 50001,
      }),
      400,
    )

    const removed = await change({ action: 'delete', reason: 'Test', email: 'editor@demo.example' })
    assert.deepEqual(await removed.json(), { user: null })
    await expectProblem(await operator.get(path), 404, 'not_found')
    await expectProblem(await signIn(t, 'editor', 'ein neues Passwort'), 401)
  } finally {
    await db.end()
  }
})
