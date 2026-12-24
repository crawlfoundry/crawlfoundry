import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { dashboard } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { hashPassword, sessions, sessionIdleSeconds } from '@crawlfoundry/server/auth'
import { createApp } from '@crawlfoundry/server/app'
import { secret } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'

const origin = 'http://127.0.0.1:3100'
const email = 'owner@demo.example'
const day = 24 * 3600 * 1000
const cookieOf = (cookies: string[]) => cookies.map((cookie) => cookie.split(';')[0]).join('; ')

await test('a session slides with use, ends after seven idle days and never outlives 30 days', async () => {
  const password = secret()
  await using t = await setup({ passwordHash: await hashPassword(password) })
  const auth = await sessions(t.urls.auth, origin, secret(), t.epoch)
  const expiry = async (id: string) =>
    (
      await t.admin.query<{ expires: Date; updated: Date }>(
        'SELECT "expiresAt" AS expires,"updatedAt" AS updated FROM auth.session WHERE id=$1',
        [id],
      )
    ).rows[0]
  const sites = async (actor: Principal) => (await dashboard(t.app, actor)).sites.length
  const unauthorized = { code: 'unauthorized' }
  try {
    const login = await auth.login({ email, password }, new Headers({ origin }))
    const token = login.find((cookie) => cookie.startsWith('cf.session_token='))
    assert.match(token ?? '', new RegExp(`Max-Age=${sessionIdleSeconds}`))
    const headers = () => new Headers({ origin, cookie: cookieOf(login) })
    const first = headers()
    const actor = await auth.actor(first)
    assert.ok(actor.kind === 'session')
    assert.deepEqual(auth.renewed(first), [], 'a fresh session needs no renewal')
    assert.equal(await sites(actor), 2)
    const fresh = await expiry(actor.sessionId)
    assert.ok(fresh && Math.abs(fresh.expires.getTime() - Date.now() - 7 * day) < 60000)

    // Within the hour nothing is written.
    await auth.actor(headers())
    assert.deepEqual(await expiry(actor.sessionId), fresh)

    // Two hours after the last write the next request slides the end and renews the cookie.
    await t.admin.query(
      `UPDATE auth.session SET "expiresAt"=now()+interval '7 days'-interval '2 hours' WHERE id=$1`,
      [actor.sessionId],
    )
    const sliding = headers()
    await auth.actor(sliding)
    const renewed = auth.renewed(sliding)
    assert.ok(renewed.some((c) => c.startsWith('cf.session_token=') && c.includes('Max-Age=604800')))
    assert.deepEqual(auth.renewed(sliding), [], 'reading clears the renewal')
    const slid = await expiry(actor.sessionId)
    assert.ok(slid && Math.abs(slid.expires.getTime() - Date.now() - 7 * day) < 60000)
    await auth.actor(headers())
    assert.deepEqual(await expiry(actor.sessionId), slid, 'at most one write per hour')

    // The renewed cookie reaches the browser through any session request.
    await t.admin.query(
      `UPDATE auth.session SET "expiresAt"=now()+interval '7 days'-interval '2 hours' WHERE id=$1`,
      [actor.sessionId],
    )
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [actor.subject])
    const service = await createApp({ db: t.app, auth, origin, events: { listen: false } })
    try {
      const response = await service.app.request(origin + '/api/v1/operator', {
        headers: { origin, host: '127.0.0.1:3100', cookie: cookieOf(login) },
      })
      assert.equal(response.status, 200)
      assert.ok(response.headers.getSetCookie().some((c) => c.startsWith('cf.session_token=')))
      const quiet = await service.app.request(origin + '/api/v1/operator', {
        headers: { origin, host: '127.0.0.1:3100', cookie: cookieOf(login) },
      })
      assert.equal(quiet.status, 200)
      assert.deepEqual(quiet.headers.getSetCookie(), [])
    } finally {
      await service.close()
    }

    // Seven idle days end the session, in the server and in SQL.
    await t.admin.query(`UPDATE auth.session SET "expiresAt"=now()-interval '1 second' WHERE id=$1`, [
      actor.sessionId,
    ])
    await assert.rejects(dashboard(t.app, actor), unauthorized)
    await assert.rejects(auth.actor(headers()), unauthorized)

    // The database clock decides. A server clock that runs behind never revives an ended session.
    const lagging = await auth.login({ email, password }, new Headers({ origin }))
    const behind = () => new Headers({ origin, cookie: cookieOf(lagging) })
    const ended = await auth.actor(behind())
    assert.ok(ended.kind === 'session')
    await t.admin.query(`UPDATE auth.session SET "expiresAt"=now()-interval '1 second' WHERE id=$1`, [
      ended.sessionId,
    ])
    const stopped = await expiry(ended.sessionId)
    mock.timers.enable({ apis: ['Date'], now: Date.now() - 60000 })
    try {
      const late = behind()
      await assert.rejects(auth.actor(late), unauthorized)
      assert.deepEqual(auth.renewed(late), [])
    } finally {
      mock.timers.reset()
    }
    assert.deepEqual(await expiry(ended.sessionId), stopped)

    // SQL refuses to move the end of an ended session forward, whoever writes.
    await assert.rejects(
      t.admin.query(`UPDATE auth.session SET "expiresAt"=now()+interval '7 days' WHERE id=$1`, [
        ended.sessionId,
      ]),
      { code: 'CF403' },
    )
    await assert.rejects(
      t.admin.query(
        `UPDATE auth.session SET "expiresAt"="expiresAt"+interval '1 millisecond',"updatedAt"=now() WHERE id=$1`,
        [ended.sessionId],
      ),
      { code: 'CF403' },
    )
    assert.deepEqual(await expiry(ended.sessionId), stopped)
    // Other columns and an earlier end stay writable.
    await t.admin.query(
      `UPDATE auth.session SET "expiresAt"="expiresAt"-interval '1 minute' WHERE id=$1`,
      [ended.sessionId],
    )
    await assert.rejects(auth.actor(behind()), unauthorized)

    // A session used every day still ends 30 days after sign-in.
    const second = await auth.login({ email, password }, new Headers({ origin }))
    const later = () => new Headers({ origin, cookie: cookieOf(second) })
    const capped = await auth.actor(later())
    assert.ok(capped.kind === 'session')
    await t.admin.query(
      `UPDATE auth.session SET "createdAt"=now()-interval '30 days'+interval '1 hour',
       "expiresAt"=now()+interval '6 days' WHERE id=$1`,
      [capped.sessionId],
    )
    const near = await expiry(capped.sessionId)
    assert.ok(near && Math.abs(near.expires.getTime() - Date.now() - 3600000) < 60000)
    const last = later()
    await auth.actor(last)
    assert.deepEqual(auth.renewed(last), [], 'no renewal past the cap')
    assert.deepEqual(await expiry(capped.sessionId), near)
    await t.admin.query(`UPDATE auth.session SET "expiresAt"=now()+interval '40 days' WHERE id=$1`, [
      capped.sessionId,
    ])
    assert.deepEqual((await expiry(capped.sessionId))?.expires, near?.expires)
    await t.admin.query(
      `UPDATE auth.session SET "createdAt"=now()-interval '30 days'-interval '1 second' WHERE id=$1`,
      [capped.sessionId],
    )
    await assert.rejects(dashboard(t.app, capped), unauthorized)
    await assert.rejects(auth.actor(later()), unauthorized)
  } finally {
    await auth.close()
  }
})

await test('switching accounts preserves the other session and rechecks its site grant', async () => {
  const first = secret(),
    second = secret()
  await using t = await setup({ passwordHash: await hashPassword(first) })
  const { reader, other, a, c, org } = t.fixture
  await t.admin.query('UPDATE auth.account SET password=$1 WHERE "userId"=$2', [
    await hashPassword(second),
    other.subject,
  ])
  const auth = await sessions(t.urls.auth, origin, secret(), t.epoch)
  const login = async (name: string, password: string, headers = new Headers({ origin })) => {
    const cookies = await auth.login({ email: name + '@demo.example', password }, headers)
    return new Headers({ origin, cookie: cookieOf(cookies) })
  }
  const sites = async (headers: Headers) =>
    (await dashboard(t.app, await auth.actor(headers))).sites.map((site) => site.workspaceId)
  try {
    const old = await login('reader', first)
    const independent = await login('reader', first)
    await assert.rejects(login('other', first), { code: 'unauthorized' })
    const switched = await login('other', second, old)
    await assert.rejects(auth.actor(old), { code: 'unauthorized' })
    assert.deepEqual(await Promise.all([sites(independent), sites(switched)]), [[a], [c]])
    await t.admin.query(
      'DELETE FROM app.assignment WHERE user_id=$1 AND organization_id=$2 AND target=$3',
      [reader.subject, org, a],
    )
    assert.deepEqual(await Promise.all([sites(independent), sites(switched)]), [[], [c]])
  } finally {
    await auth.close()
  }
})
