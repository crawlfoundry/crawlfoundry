import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { listScopes, type Principal } from '@crawlfoundry/database'
import {
  digest,
  issueReader,
  listReaders,
  requireGrant,
  revokeReader,
  touchReader,
} from '@crawlfoundry/core'
import type { AccessRequest, Issued } from '@crawlfoundry/contracts/settings'
import { setup } from '../setup.ts'

const origin = 'http://127.0.0.1:3100'
const principal = (key: Issued): Extract<Principal, { kind: 'mcp' | 'api' }> => ({
  kind: key.kind,
  digest: digest(key.token),
  client: key.client,
  resource: key.resource,
})

await test('a reader key stays valid until revoked and never outlives its binding', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner } = t.fixture
  const request = (client: string, extra: Partial<AccessRequest> = {}): AccessRequest => ({
    requestId: randomUUID(),
    client,
    kind: 'mcp',
    domain: 'garten.example',
    scope: 'audit:read',
    confirmed: true,
    ...extra,
  })
  const expiry = (id: string) =>
    t.admin
      .query<{ finite: boolean; later: boolean }>(
        `SELECT isfinite(expires_at) AS finite,
          expires_at>clock_timestamp()+interval '61 minutes' AS later
         FROM app.access_grant WHERE id=$1`,
        [id],
      )
      .then((r) => r.rows[0])

  await suite.test('the key has a prefix, no end date and still resolves past one hour', async () => {
    const key = await issueReader(t.app, owner, a, request('desk-agent'), origin)
    assert.match(key.token, /^cfk_[a-f0-9]{64}$/)
    assert.equal(key.expires, null)
    assert.equal(key.lastUsed, null)
    // The identity check compares expires_at with the statement time. An
    // open-ended grant still passes that comparison an hour and more later.
    assert.deepEqual(await expiry(key.id), { finite: false, later: true })
    assert.equal(await requireGrant(t.app, principal(key)), a)
    const stored = await t.admin.query<{ token_hash: string }>(
      'SELECT token_hash FROM app.access_grant WHERE id=$1',
      [key.id],
    )
    assert.equal(stored.rows[0]?.token_hash, digest(key.token))
    const listed = await listReaders(t.app, owner, a)
    const raw = JSON.stringify(listed)
    assert.ok(!raw.includes(key.token) && !raw.includes(digest(key.token)))
    const row = listed.readers.find((item) => item.id === key.id)
    assert.equal(row?.expires, null)
    assert.equal(row?.lastUsed, null)
  })

  await suite.test('use is recorded without changing the grant', async () => {
    const key = await issueReader(t.app, owner, a, request('usage-agent'), origin)
    const revision = await t.admin.query<{ revision: number }>(
      'SELECT revision FROM app.workspace WHERE id=$1',
      [a],
    )
    const before = Date.now()
    await touchReader(t.app, principal(key))
    await touchReader(t.app, principal(key))
    const used = (await listReaders(t.app, owner, a)).readers.find((item) => item.id === key.id)
    assert.ok(used?.lastUsed && used.lastUsed >= before - 1000)
    const after = await t.admin.query<{ revision: number }>(
      'SELECT revision FROM app.workspace WHERE id=$1',
      [a],
    )
    assert.equal(after.rows[0]?.revision, revision.rows[0]?.revision)
  })

  await suite.test('an optional end date can only shorten a key', async () => {
    const key = await issueReader(t.app, owner, a, request('dated', { lifetimeDays: 30 }), origin)
    assert.ok(key.expires !== null)
    const days = (key.expires - Date.now()) / 86400000
    assert.ok(days > 29.9 && days <= 30)
    await assert.rejects(
      t.admin.query("UPDATE app.access_grant SET expires_at='infinity' WHERE id=$1", [key.id]),
      /A new grant is required/,
    )
    await assert.rejects(
      t.admin.query("UPDATE app.access_grant SET scope='audit:write' WHERE id=$1", [key.id]),
      /A new grant is required/,
    )
  })

  await suite.test('revocation takes effect on the next request', async () => {
    const key = await issueReader(t.app, owner, a, request('revoked-agent'), origin)
    assert.equal(await requireGrant(t.app, principal(key)), a)
    await revokeReader(t.app, owner, a, key.id)
    await assert.rejects(requireGrant(t.app, principal(key)), { code: 'unauthorized' })
    await assert.rejects(touchReader(t.app, principal(key)), { code: 'unauthorized' })
  })

  await suite.test('the key stays bound to its website and organization', async () => {
    const key = await issueReader(t.app, owner, a, request('bound-agent'), origin)
    const scopes = await t.app.read(principal(key), async (tx) => ({
      all: (await listScopes(tx)).map((s) => s.site),
      sibling: await listScopes(tx, b),
      foreign: await listScopes(tx, c),
    }))
    assert.deepEqual(scopes, { all: [a], sibling: [], foreign: [] })
    await assert.rejects(
      issueReader(t.app, owner, c, request('foreign', { domain: 'atelier.example' }), origin),
      { code: 'not_found' },
    )
    await assert.rejects(requireGrant(t.app, { ...principal(key), client: 'other-agent' }), {
      code: 'unauthorized',
    })
  })

  await suite.test('losing the owner role revokes every key at once', async () => {
    const key = await issueReader(t.app, owner, a, request('role-agent'), origin)
    assert.equal(await requireGrant(t.app, principal(key)), a)
    const live = () =>
      t.admin
        .query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.access_grant WHERE user_id=$1 AND NOT revoked',
          [owner.subject],
        )
        .then((r) => r.rows[0]?.n)
    assert.ok(((await live()) ?? 0) > 1)
    await t.admin.query("UPDATE app.membership SET role='admin' WHERE user_id=$1", [owner.subject])
    assert.equal(await live(), 0)
    await assert.rejects(requireGrant(t.app, principal(key)), { code: 'unauthorized' })
    // Restoring the role never revives an earlier key.
    await t.admin.query("UPDATE app.membership SET role='owner' WHERE user_id=$1", [owner.subject])
    assert.equal(await live(), 0)
    await assert.rejects(requireGrant(t.app, principal(key)), { code: 'unauthorized' })
  })

  await suite.test('at most twenty live keys per person and website', async () => {
    const live = (await listReaders(t.app, owner, a)).readers.length
    for (let i = live; i < 20; i++) await issueReader(t.app, owner, a, request('bulk-' + i), origin)
    await assert.rejects(issueReader(t.app, owner, a, request('bulk-extra'), origin), {
      code: 'limit_reached',
    })
  })
})
