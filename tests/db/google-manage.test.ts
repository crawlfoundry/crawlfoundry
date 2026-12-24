import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import { digest } from '@crawlfoundry/core'
import { google, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'

const forbidden = { code: 'forbidden' }
const [initial, renewed] = ['a'.repeat(100), 'b'.repeat(100)] as const

await test('only its own person renews, renames or shares a Google account', async () => {
  await using s = await setup()
  const { app: db, admin } = s
  const { owner, editor, reader, other, a, b, c, org } = s.fixture
  // A second manager of the same organization is the closest possible stranger.
  await admin.query(
    `UPDATE app.membership SET level='manage',scope='all' WHERE user_id=$1 AND organization_id=$2`,
    [editor.subject, org],
  )
  type Run = Parameters<typeof moduleCommand<void>>[4]
  const on = (actor: Principal, site: WorkspaceId, run: Run) =>
    moduleCommand('googleSearch', db, actor, site, run)
  const request = async (input: Parameters<typeof google.begin>[2], actor = owner, site = a) => {
    const state = digest(randomUUID())
    await on(actor, site, (tx, scope) => google.begin(tx, scope, input, state))
    return state
  }
  const claim = (state: string, actor = owner) => db.write(actor, (tx) => google.finish(tx, state))
  const draft = { provider: 'gsc', label: 'Agentur', shared: false } as const
  const account = randomUUID()
  const first = await request(draft)
  assert.equal((await claim(first))?.renews, undefined)
  await on(owner, a, (tx, scope) => google.register(tx, scope, 'gsc', account, first, initial))
  const stored = async () => {
    const result = await admin.query<{ id: string; label: string; shared: boolean; sealed: string }>(
      'SELECT id,label,shared,sealed FROM app.google_account ORDER BY created_at',
    )
    return result.rows
  }
  const untouched = [{ id: account, label: 'Agentur', shared: false, sealed: initial }]

  const renew = { provider: 'gsc', renew: account } as const
  const change = { ...draft, account, label: 'Fremd', shared: true }
  for (const shared of [false, true]) {
    await admin.query('UPDATE app.google_account SET shared=$1', [shared])
    for (const [actor, site] of [
      [editor, a],
      [reader, a],
      [other, c],
      [other, a],
    ] as const) {
      await assert.rejects(request(renew, actor, site))
      await assert.rejects(on(actor, site, (tx, scope) => google.change(tx, scope, change)))
    }
  }
  await admin.query('UPDATE app.google_account SET shared=false')
  // The account of one service never stands in for the other one.
  await assert.rejects(request({ ...renew, provider: 'ga4' }), forbidden)
  await assert.rejects(
    on(owner, a, (tx, scope) => google.change(tx, scope, { ...change, provider: 'ga4' })),
    forbidden,
  )
  await assert.rejects(request({ ...renew, renew: randomUUID() }), forbidden)
  assert.deepEqual(await stored(), untouched)

  const store = (state: string, actor = owner, site = a, kind: GoogleProvider = 'gsc') =>
    on(actor, site, (tx, scope) => google.renew(tx, scope, kind, account, state, renewed))
  // A renewal needs its own claimed request. A plain sign-in cannot replace a login.
  const plain = await request(draft)
  await claim(plain)
  await assert.rejects(store(plain), forbidden)
  const unclaimed = await request(renew)
  await assert.rejects(store(unclaimed), forbidden)
  assert.equal(await claim(unclaimed, editor), null)
  assert.equal((await claim(unclaimed))?.renews, account)
  assert.equal(await claim(unclaimed), null)
  await assert.rejects(store(unclaimed, editor), forbidden)
  await assert.rejects(store(unclaimed, owner, b), forbidden)
  assert.deepEqual(await stored(), untouched)
  await store(unclaimed)
  await assert.rejects(store(unclaimed), forbidden)
  assert.deepEqual(await stored(), [{ ...untouched[0], sealed: renewed }])

  await on(owner, a, (tx, scope) => google.change(tx, scope, { ...change, label: 'Studio' }))
  assert.deepEqual(await stored(), [{ id: account, label: 'Studio', shared: true, sealed: renewed }])

  // A removed account takes its open renewal along, so nothing can bring it back.
  const open = await request(renew)
  await claim(open)
  await on(owner, a, async (tx, scope) => {
    assert.ok(await google.forget(tx, scope, { provider: 'gsc', account }))
  })
  assert.equal((await admin.query('SELECT 1 FROM app.google_request')).rowCount, 0)
  await assert.rejects(store(open), forbidden)
  assert.deepEqual(await stored(), [])

  // Only the app role calls the new functions. Tables stay closed for it.
  const { rows } = await admin.query<{ role: string; allowed: number }>(
    `SELECT r.rolname AS role,count(*) FILTER(WHERE has_function_privilege(r.oid,p.oid,'EXECUTE'))::int AS allowed
     FROM pg_proc p CROSS JOIN pg_roles r
     WHERE p.pronamespace='app'::regnamespace AND p.proname IN('begin_google_renewal','renew_google','change_google')
       AND r.rolname IN('cf_app','cf_worker') GROUP BY r.rolname ORDER BY r.rolname`,
  )
  assert.deepEqual(rows, [
    { role: 'cf_app', allowed: 3 },
    { role: 'cf_worker', allowed: 0 },
  ])
})
