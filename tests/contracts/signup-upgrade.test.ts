// An installation that was in use before self-service accounts came (registration.sql,
// second_factor.sql). Its people, its open sessions and its operator must get in as before.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Capabilities } from '@crawlfoundry/contracts/session'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { createApp } from '@crawlfoundry/server/app'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'

const origin = 'http://127.0.0.1:3101'

await test('the people of an existing installation still get in after the upgrade', async (s) => {
  await using resources = new AsyncDisposableStack()
  const pg = resources.use(await sharedPostgres())
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const [password, signing] = [secret(), secret()]
  const f = await seed(urls.migrate, epoch, { origin, passwordHash: await hashPassword(password) })
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ source }) => source.includes('ADD COLUMN allow_registration'))
  assert.ok(cut > 0)
  await db.query('BEGIN')
  for (const { id, source, digest } of pending.slice(0, cut)) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
  await db.query('COMMIT')
  // The state of a local installation in daily use: an operator and an open browser.
  await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  const { rows } = await db.query<{ token: string }>('SELECT token FROM auth.session WHERE id=$1', [
    f.owner.sessionId,
  ])
  const token = rows[0]?.token
  assert.ok(token)
  const signed = createHmac('sha256', signing).update(token).digest('base64')
  const open = 'cfdev.session_token=' + encodeURIComponent(token + '.' + signed)
  await db.query('UPDATE app.installation SET paused=true')
  await migrate(urls.migrate, epoch, policy)
  await db.query('UPDATE app.installation SET paused=false')

  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  resources.defer(() => app.close())
  const auth = await sessions(urls.auth, origin, signing, epoch, 'cfdev')
  resources.defer(() => auth.close())
  const server = await createApp({ db: app, auth, origin })
  resources.defer(() => server.close())
  const send = async (path: string, cookie = '', body?: unknown, session = '') =>
    server.app.request(origin + '/api/v1' + path, {
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
      headers: {
        origin,
        host: '127.0.0.1:3101',
        cookie,
        'content-type': 'application/json',
        ...(session && { 'X-Crawl-Session': session }),
      },
    })
  const cookies = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ')

  const { signup, setup, mail } = Capabilities.parse(await (await send('/capabilities')).json())
  assert.deepEqual({ signup, setup, mail }, { signup: 'closed', setup: false, mail: false })

  await s.test('the open browser stays signed in, also in the admin area', async () => {
    const dashboard = await send('/dashboard', open)
    assert.equal(dashboard.status, 200)
    const { directory, identity } = Dashboard.parse(await dashboard.json())
    assert.equal(directory?.operator, true)
    const read = (path: string) => send(path, open, undefined, identity.session)
    assert.equal((await read('/operator')).status, 200)
    assert.equal((await read('/operator/registration')).status, 200)
    assert.deepEqual(await (await read('/account/factor')).json(), {
      enabled: false,
      required: false,
      codesLeft: null,
    })
  })

  await s.test('everybody signs in with the old password and is asked for nothing more', async () => {
    for (const { subject } of [f.owner, f.editor, f.reader]) {
      const person = await db.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
        subject,
      ])
      const answer = await send('/login', '', { email: person.rows[0]?.email, password })
      assert.equal(answer.status, 200)
      assert.deepEqual(await answer.json(), { authenticated: true })
      assert.equal((await send('/dashboard', cookies(answer))).status, 200)
    }
  })

  await s.test('a few wrong passwords and many right ones lock nobody out', async () => {
    const login = (given: string) => send('/login', '', { email: 'owner@demo.example', password: given })
    for (let i = 0; i < 9; i++) assert.equal((await login('falsch')).status, 401)
    for (let i = 0; i < 12; i++) assert.equal((await login(password)).status, 200)
  })
})
