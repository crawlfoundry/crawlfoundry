import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID, randomBytes } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import { digest, googleAccounts, websiteSources } from '@crawlfoundry/core'
import { adapters, ProviderResponse, type Transport } from '@crawlfoundry/core/providers'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { googleFixture } from '../google.ts'
import { google, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { due, erase, switchOn } from './closure-fixture.ts'
import { setup } from '../setup.ts'

const forbidden = { code: 'forbidden' }
const acceptsPair: Transport = () =>
  Promise.reject(new ProviderResponse(400, '{"error":"invalid_grant"}'))
const [initial, renewed] = ['a'.repeat(100), 'b'.repeat(100)] as const

const joint = { providers: ['gsc', 'ga4'] as GoogleProvider[], label: 'Studio', shared: false }
const stateOf = ({ url }: { url: string }) => new URL(url).searchParams.get('state') ?? ''

await test('joint grants renew in place and only the last deletion revokes at Google', async () => {
  await using t = await setup()
  const { owner, other, a, b, c } = t.fixture
  const { providers, calls, scope } = googleFixture()
  const accounts = googleAccounts(t.app, 'https://app.example', randomBytes(32), providers)
  const release = () => accounts.release(new AbortController().signal)
  const revoked = () => calls.filter((path) => path === '/revoke').length
  const seals = async (): Promise<{ id: string; sealed: string }[]> =>
    (
      await t.admin.query<{ id: string; sealed: string }>(
        'SELECT id,sealed FROM app.google_account ORDER BY provider',
      )
    ).rows
  const current = async (provider: GoogleProvider) => {
    const item = (await accounts.list(owner, a, provider)).accounts[0]
    assert.ok(item)
    return { provider, account: item.id }
  }
  for (const order of ['gsc', 'ga4', 'together']) {
    const before = revoked()
    const state = stateOf(await accounts.begin(owner, a, joint))
    await assert.rejects(accounts.finish(other, state, 'fixture-both'), forbidden)
    const result = await accounts.finish(owner, state, 'fixture-both')
    assert.doesNotMatch(JSON.stringify(result), /private-|fixture-|sealed|grantHash/)
    assert.ok('accounts' in result && result.accounts.length === 2)
    await assert.rejects(accounts.finish(owner, state, 'fixture-both'), forbidden)
    const gsc = await current('gsc')
    const ga4 = await current('ga4')
    assert.notEqual(gsc.account, ga4.account)
    await assert.rejects(accounts.begin(other, c, { provider: 'gsc', renew: gsc.account }), forbidden)
    const old = await seals()
    const renewal = await accounts.begin(owner, b, { provider: 'ga4', renew: ga4.account })
    assert.equal(new URL(renewal.url).searchParams.get('scope'), scope.ga4 + ' ' + scope.gsc)
    assert.equal((await accounts.finish(owner, stateOf(renewal), 'fixture-both')).status, ga4.account)
    const next = await seals()
    assert.deepEqual(
      next.map((x) => x.id),
      old.map((x) => x.id),
    )
    assert.ok(next.every((x, i) => x.sealed !== old[i]?.sealed))
    assert.equal(await release(), false)
    if (order === 'together') {
      await Promise.all([accounts.forget(owner, a, gsc), accounts.forget(owner, b, ga4)])
    } else {
      const first = order === 'gsc' ? gsc : ga4
      const last = first === gsc ? ga4 : gsc
      await accounts.forget(owner, a, first)
      assert.equal(await release(), false)
      assert.equal(revoked(), before)
      assert.ok(await accounts.authorize(owner, b, last))
      await accounts.forget(owner, b, last)
    }
    await Promise.all([release(), release()])
    assert.equal(revoked(), before + 1)
    assert.equal(await release(), false)
  }
})

await test('partial renewal only replaces the approved account and a queued release checks reuse', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const { providers, calls } = googleFixture()
  const accounts = googleAccounts(t.app, 'https://app.example', randomBytes(32), providers)
  const sign = async () =>
    accounts.finish(owner, stateOf(await accounts.begin(owner, a, joint)), 'fixture-both')
  const result = await sign()
  assert.ok('accounts' in result)
  const gsc = result.accounts.find((row) => row.provider === 'gsc')
  const ga4 = result.accounts.find((row) => row.provider === 'ga4')
  assert.ok(gsc && ga4)
  const renewal = await accounts.begin(owner, a, { provider: 'gsc', renew: gsc.id })
  assert.partialDeepStrictEqual(await accounts.finish(owner, stateOf(renewal), 'fixture-ga4'), {
    status: 'partial',
    missing: ['gsc'],
    accounts: [ga4],
  })
  assert.ok(await accounts.authorize(owner, a, { provider: 'gsc', account: gsc.id }))
  assert.ok(await accounts.authorize(owner, a, { provider: 'ga4', account: ga4.id }))
  await accounts.forget(owner, a, { provider: 'gsc', account: gsc.id })
  assert.equal((await t.admin.query('SELECT FROM app.google_release')).rowCount, 1)
  await sign()
  assert.equal(await accounts.release(new AbortController().signal), false)
  assert.ok(!calls.includes('/revoke'))
  const rights = await t.admin.query(
    `SELECT has_table_privilege('cf_app','app.google_release','SELECT') readable,
     has_function_privilege('cf_worker','app.google_release_next(boolean)','EXECUTE') worker`,
  )
  assert.deepEqual(rights.rows, [{ readable: false, worker: false }])
  await assert.rejects(
    t.app.write(owner, (tx) => google.nextRelease(tx, true)),
    forbidden,
  )
})

await test('no revocation goes out while any Google account or sign-in is left', async () => {
  await using t = await setup()
  const { owner, other, a, c } = t.fixture
  const { providers } = googleFixture()
  const answer = providers.externalSend
  assert.ok(answer)
  const key = randomBytes(32)
  const draft = { provider: 'gsc', label: 'Studio', shared: false } as const
  let sent = 0
  let meanwhile: (() => Promise<unknown>) | undefined
  const send: Transport = async (request) => {
    if (!request.url.endsWith('/revoke')) return answer(request)
    sent++
    await meanwhile?.()
    throw new ProviderResponse(503)
  }
  const service = (external: boolean) =>
    googleAccounts(t.app, 'https://app.example', key, { ...providers, external, externalSend: send })
  const accounts = service(true)
  const release = (from = accounts) => from.release(new AbortController().signal)
  const waiting = async () => (await t.admin.query('SELECT FROM app.google_release')).rowCount
  const sign = async (person: Principal, site: WorkspaceId, code: string) => {
    const { status } = await accounts.finish(
      person,
      stateOf(await accounts.begin(person, site, draft)),
      code,
    )
    return { provider: 'gsc', account: status } as const
  }
  // Two sign-ins of possibly the same Google person in two organizations, one from before this release.
  const first = await sign(owner, a, 'fixture-gsc')
  const second = await sign(other, c, 'fixture-gsc-b')
  await t.admin.query('UPDATE app.google_account SET grant_hash=NULL WHERE id=$1', [second.account])
  await accounts.forget(owner, a, first)
  assert.equal(await waiting(), 1)
  assert.equal(await release(), false)
  assert.deepEqual([sent, await waiting()], [0, 0])
  assert.ok(await accounts.authorize(other, c, second))
  // The last account is gone, but somebody is signing in right now.
  const state = stateOf(await accounts.begin(owner, a, draft))
  await accounts.forget(other, c, second)
  assert.equal(await release(), false)
  assert.deepEqual([sent, await waiting()], [0, 1])
  const { status: account } = await accounts.finish(owner, state, 'fixture-gsc')
  assert.equal(await release(), false)
  assert.deepEqual([sent, await waiting()], [0, 0])
  // A request on its way refuses new sign-ins at once. An open transaction would keep them waiting.
  await accounts.forget(owner, a, { provider: 'gsc', account })
  meanwhile = async () => {
    await assert.rejects(accounts.begin(owner, a, draft), { code: 'unavailable' })
  }
  assert.equal(await release(), true)
  meanwhile = undefined
  assert.deepEqual([sent, await waiting()], [1, 1])
  // The failed revocation never follows a sign-in that came after it.
  await t.admin.query('UPDATE app.google_release SET due=1')
  const late = await sign(owner, a, 'fixture-gsc')
  assert.equal(await release(), false)
  assert.deepEqual([sent, await waiting()], [1, 0])
  // Without outside connections nothing is sent, and the stored access still ends after a day.
  await accounts.forget(owner, a, late)
  assert.equal(await release(service(false)), false)
  assert.equal(await waiting(), 1)
  await t.admin.query('UPDATE app.google_release SET expires_at=1')
  assert.equal(await release(service(false)), false)
  assert.deepEqual([sent, await waiting()], [1, 0])
})

await test('a renewal never takes another Google account for the connected one', async () => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const { providers, state, property } = googleFixture()
  const origin = 'https://app.example'
  const key = randomBytes(32)
  const accounts = googleAccounts(t.app, origin, key, providers)
  const { authorize, dailyAccess } = accounts
  const sites = websiteSources(t.app, {
    ...{ origin, key, authorize, dailyAccess },
    ...adapters(providers, accounts.network),
  })
  const signed = await accounts.finish(
    owner,
    stateOf(await accounts.begin(owner, a, joint)),
    'fixture-both',
  )
  assert.ok('accounts' in signed)
  for (const { provider, id } of signed.accounts) {
    const login = { provider, account: id }
    const input = { login, target: provider === 'gsc' ? property : '42' }
    assert.ok((await sites.connect(owner, a, { request: randomUUID(), input })).ok)
  }
  const [first] = signed.accounts
  assert.ok(first)
  const seals = async () =>
    (await t.admin.query<{ id: string }>('SELECT id,sealed FROM app.google_account ORDER BY id')).rows
  // Started from a website that reads with neither account.
  const renew = async () => {
    const url = await accounts.begin(owner, b, { provider: first.provider, renew: first.id })
    return accounts.finish(owner, stateOf(url), 'fixture-both')
  }
  const before = await seals()
  state.analytics = ['43']
  assert.partialDeepStrictEqual(await renew(), { status: 'failed', reason: 'other_account' })
  state.analyticsDown = true
  assert.partialDeepStrictEqual(await renew(), { status: 'failed', reason: 'unavailable' })
  assert.deepEqual(await seals(), before)
  state.analytics = ['42', '43']
  state.analyticsDown = false
  assert.equal((await renew()).status, first.id)
  assert.notDeepEqual(await seals(), before)
})

await test('a partial grant completes setup and disabled modules never enter the prompt', async () => {
  await using t = await setup()
  const { owner, a, org } = t.fixture
  const { providers, scope } = googleFixture()
  const key = randomBytes(32)
  const origin = 'https://app.example'
  const accounts = googleAccounts(t.app, origin, key, providers)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const hub = providerHub(t.app, key, { origin, google: providers.google })
  await hub.refresh()
  const service = providerSettingsService(t.app, key, hub, acceptsPair)
  const partial = await accounts.finish(
    owner,
    stateOf(await accounts.begin(owner, a, joint)),
    'fixture-gsc',
  )
  assert.partialDeepStrictEqual(partial, { status: 'partial', missing: ['ga4'] })
  const steps = (await service.setup(owner, 'google')).steps
  assert.equal(steps.find((s) => s.id === 'login')?.state, 'done')
  assert.equal(
    steps.some((s) => s.id === 'attempt' || s.id === 'grant'),
    false,
  )
  const disabled = (modules: string[]) =>
    t.admin.query(
      'UPDATE app.organization SET disabled_modules=$1,modules_version=modules_version+1 WHERE id=$2',
      [modules, org],
    )
  await disabled(['googleSearch'])
  const start = await accounts.begin(owner, a, joint)
  assert.deepEqual(start.providers, ['ga4'])
  assert.equal(new URL(start.url).searchParams.get('scope'), scope.ga4)
  assert.partialDeepStrictEqual(await accounts.finish(owner, stateOf(start), 'fixture-both'), {
    status: 'failed',
    reason: 'missing_scope',
  })
  assert.deepEqual((await accounts.list(owner, a, 'ga4')).accounts, [])
  await disabled(['googleSearch', 'monitoring'])
  await assert.rejects(accounts.begin(owner, a, joint), forbidden)
})

await test('legacy Google accounts keep their single scope and seal', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const { providers, scope } = googleFixture()
  const accounts = googleAccounts(t.app, 'https://app.example', randomBytes(32), providers)
  const draft = { provider: 'gsc', shared: false, label: 'Legacy' } as const
  const state = stateOf(await accounts.begin(owner, a, draft))
  const { status: account } = await accounts.finish(owner, state, 'fixture-gsc')
  await t.admin.query('UPDATE app.google_account SET grant_hash=NULL,client_id=NULL WHERE id=$1', [
    account,
  ])
  assert.ok(await accounts.authorize(owner, a, { provider: 'gsc', account }))
  const renew = await accounts.begin(owner, a, { provider: 'gsc', renew: account })
  assert.equal(new URL(renew.url).searchParams.get('scope'), scope.gsc)
  assert.equal((await accounts.finish(owner, stateOf(renew), 'fixture-gsc')).status, account)
  assert.deepEqual((await accounts.list(owner, a, 'ga4')).accounts, [])
})

await test('account and organization erasure each release a shared grant once', async () => {
  await using t = await setup()
  const { owner, editor, org, a } = t.fixture
  const { providers, calls } = googleFixture()
  const accounts = googleAccounts(t.app, 'https://app.example', randomBytes(32), providers)
  await t.admin.query(
    "UPDATE app.membership SET level='manage',scope='all' WHERE user_id=$1 AND organization_id=$2",
    [editor.subject, org],
  )
  const sign = async (person: typeof owner) => {
    const state = stateOf(await accounts.begin(person, a, joint))
    const result = await accounts.finish(person, state, 'fixture-both')
    assert.ok('accounts' in result && result.accounts.length === 2)
  }
  const release = () => accounts.release(new AbortController().signal)
  await sign(editor)
  await switchOn(t)
  const person = randomUUID()
  await t.admin.query(
    `INSERT INTO app.closure(id,kind,target,state,actor,epoch,at,due_at)
     VALUES($1,'person',$2,'scheduled',$2,$3,1,2)`,
    [person, editor.subject, t.epoch],
  )
  assert.equal((await erase(t, person)).state, 'erased')
  assert.ok(await release())
  assert.equal(await release(), false)
  await sign(owner)
  const team = await due(t, 'organization', org, org, owner.subject)
  assert.equal((await erase(t, team)).state, 'children')
  const children = await t.admin.query<{ id: string }>('SELECT id FROM app.closure WHERE parent=$1', [
    team,
  ])
  for (const { id } of children.rows) assert.equal((await erase(t, id)).state, 'erased')
  assert.equal((await erase(t, team)).state, 'erased')
  assert.ok(await release())
  assert.equal(await release(), false)
  assert.equal(calls.filter((path) => path === '/revoke').length, 2)
})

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

await test('Google file fallback, live client switch and renewal of a bound website', async () => {
  await using t = await setup()
  const { owner, other, a, c } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const origin = 'https://app.example'
  const { providers, property, calls, state: fixture } = googleFixture()
  const file = providers.google
  assert.ok(file)
  const hub = providerHub(t.app, key, { origin, google: file })
  const service = providerSettingsService(t.app, key, hub, undefined, acceptsPair)
  await hub.refresh()
  const options = {
    ...providers,
    get google() {
      return hub.profile().google
    },
  }
  const accounts = googleAccounts(t.app, origin, key, options)
  const sites = websiteSources(t.app, {
    origin,
    key,
    ...adapters(options, accounts.network),
    authorize: accounts.authorize,
    dailyAccess: accounts.dailyAccess,
  })
  const draft = { provider: 'gsc', label: 'Studio', shared: false } as const
  const start = async () => new URL((await accounts.begin(owner, a, draft)).url).searchParams
  const step = async (id: string) =>
    (await service.setup(owner, 'google')).steps.find((s) => s.id === id)
  // An index watch whose sign-in stopped working waits with this reason.
  const stopWatch = () => t.admin.query("UPDATE data.index_monitor SET reason='access'")
  const watch = async () =>
    (await t.admin.query<{ reason: string | null }>('SELECT reason FROM data.index_monitor')).rows
  assert.deepEqual((await step('client'))?.copy, [{ id: 'source', value: 'file' }])
  assert.equal((await service.view(owner)).items.length, 0)
  const foreign = await accounts.list(other, c, 'gsc')
  assert.equal(foreign.configured, true)
  // The address of the installation is for its operator. The seven days of an app in testing concern everyone.
  assert.ok(!('callback' in foreign))
  assert.equal(typeof foreign.testing, 'boolean')
  const params = await start()
  const state = params.get('state') ?? ''
  const attempt = await step('attempt')
  assert.equal(attempt?.state, 'open')
  assert.ok(attempt?.checkedAt)
  await t.admin.query(
    "UPDATE app.oauth_check SET checked_at=checked_at-60000 WHERE step='google.attempt'",
  )
  assert.equal((await step('attempt'))?.reason, 'no_return')
  assert.equal(params.get('redirect_uri'), origin + '/api/v1/google/callback')
  await assert.rejects(accounts.finish(other, state, 'fixture-gsc'), forbidden)
  const { status: account } = await accounts.finish(owner, state, 'fixture-gsc')
  const login = { provider: 'gsc', account } as const
  assert.equal(await step('attempt'), undefined)
  assert.equal((await step('login'))?.state, 'done')
  assert.equal((await step('search_console'))?.state, 'open')
  assert.ok(
    (await sites.connect(owner, a, { request: randomUUID(), input: { login, target: property } })).ok,
  )
  assert.equal((await step('search_console'))?.state, 'done')
  await t.admin.query(
    `INSERT INTO data.index_monitor(workspace_id,source,property,reason,started_at,round_at)
     SELECT workspace_id,id,repeat('a',64),'access',1,1 FROM data.measurement_source WHERE provider='gsc'`,
  )
  const pending = await start()
  const clientId = 'second.apps.googleusercontent.com'
  const input = {
    kind: 'google',
    version: 0,
    settings: { clientId, testing: false },
    secret: 'private-replacement-secret',
  }
  // The file has changed since this account was sealed. Never assume the current ID.
  await t.admin.query('UPDATE app.google_account SET client_id=NULL WHERE id=$1', [account])
  const changed = providerHub(t.app, key, { origin, google: { ...file, clientId } })
  const migrated = providerSettingsService(t.app, key, changed, undefined, acceptsPair)
  const binding = async () =>
    (
      await t.admin.query<{ client_id: string | null }>(
        'SELECT client_id FROM app.google_account WHERE id=$1',
        [account],
      )
    ).rows[0]?.client_id
  assert.deepEqual((await migrated.preview(owner, { kind: 'google', clientId })).impact, {
    accounts: 1,
    connections: 1,
  })
  assert.equal(await binding(), null)
  const original = await migrated.preview(owner, { kind: 'google', clientId: file.clientId })
  assert.deepEqual(original.impact, { accounts: 0, connections: 0 })
  assert.equal(await binding(), file.clientId)
  assert.doesNotMatch(JSON.stringify(original), /private-gsc|fixture-access|sealed/)
  const preview = await service.preview(owner, { kind: 'google', clientId })
  assert.deepEqual(preview.impact, { accounts: 1, connections: 1 })
  assert.deepEqual((await service.preview(owner, { kind: 'google', clientId: file.clientId })).impact, {
    accounts: 0,
    connections: 0,
  })
  assert.deepEqual(await service.save(owner, input), { ok: false, issue: 'conflict' })
  assert.deepEqual(await service.save(owner, { ...input, impact: { accounts: 1, connections: 0 } }), {
    ok: false,
    issue: 'conflict',
  })
  const saved = await service.save(owner, { ...input, impact: preview.impact })
  assert.ok(saved.ok)
  assert.doesNotMatch(JSON.stringify(saved), /private-|fixture-client|replacement-secret/)
  assert.equal((await step('login'))?.state, 'open')
  assert.equal((await step('grant'))?.reason, 'client_changed')
  await assert.rejects(accounts.finish(owner, pending.get('state') ?? '', 'fixture-gsc'), forbidden)
  assert.equal((await start()).get('client_id'), clientId)
  const before = calls.length
  await assert.rejects(accounts.authorize(owner, a, login), {
    issue: 'access',
    reason: 'client_changed',
  })
  assert.equal(calls.length, before)
  assert.deepEqual(await watch(), [{ reason: 'access' }])
  const remove = { kind: 'google', version: 1, confirmed: true }
  assert.ok((await service.remove(owner, remove)).ok)
  assert.equal((await start()).get('client_id'), file.clientId)
  assert.equal((await step('login'))?.state, 'open')
  assert.deepEqual(await watch(), [{ reason: null }])
  assert.equal((await sites.list(owner, a, login)).ok, true)
  const { clientSecret: secret, ...settings } = file
  assert.ok((await service.save(owner, { kind: 'google', version: 0, settings, secret })).ok)
  assert.equal((await sites.list(owner, a, login)).ok, true)
  await stopWatch()
  const renewal = await accounts.begin(owner, a, { provider: 'gsc', renew: account })
  const value = new URL(renewal.url).searchParams.get('state') ?? ''
  assert.equal((await accounts.finish(owner, value, 'fixture-gsc')).status, account)
  assert.equal((await step('login'))?.state, 'done')
  assert.equal(await step('grant'), undefined)
  assert.deepEqual(await watch(), [{ reason: null }])
  // Another Google account without this property changes neither the access nor the state of the login.
  fixture.accounts = { fremd: { sites: ['sc-domain:other.example'] } }
  const swapped = stateOf(await accounts.begin(owner, a, { provider: 'gsc', renew: account }))
  assert.partialDeepStrictEqual(await accounts.finish(owner, swapped, 'fixture-gsc-fremd'), {
    status: 'failed',
    reason: 'other_account',
  })
  assert.equal((await step('login'))?.state, 'done')
  assert.equal((await sites.list(owner, a, login)).ok, true)
  const googleStatus = async () => (await service.view(owner)).items.find((row) => row.kind === 'google')
  assert.equal((await googleStatus())?.testOutcome, 'ok')
  assert.equal((await googleStatus())?.testedAt, (await step('login'))?.checkedAt)
  const stale = await start()
  assert.ok((await service.save(owner, { kind: 'google', version: 1, settings })).ok)
  assert.equal((await googleStatus())?.testOutcome, null)
  await assert.rejects(accounts.finish(owner, stale.get('state') ?? '', 'fixture-gsc'), forbidden)
  assert.equal((await step('login'))?.state, 'open')

  // Copies with different account IDs cannot be opened, and rotate out of the first batch.
  await t.admin.query(
    `INSERT INTO app.google_account(id,organization_id,epoch,user_id,provider,label,shared,sealed,created_at)
     SELECT gen_random_uuid(),organization_id,epoch,user_id,provider,'Legacy '||n,shared,sealed,created_at
     FROM app.google_account CROSS JOIN generate_series(1,101) n WHERE id=$1`,
    [account],
  )
  const checked = async () =>
    (
      await t.admin.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM app.google_account WHERE client_checked_at IS NOT NULL AND client_id IS NULL',
      )
    ).rows[0]?.n
  const draftPreview = { kind: 'google', clientId: file.clientId }
  await assert.rejects(service.preview(other, draftPreview), forbidden)
  assert.equal(await checked(), 0)
  assert.deepEqual((await service.preview(owner, draftPreview)).impact, {
    accounts: 101,
    connections: 0,
  })
  assert.equal(await checked(), 100)
  await service.preview(owner, draftPreview)
  assert.equal(await checked(), 101)
})

await test('only typed Google refusals survive the exchange or a disabled service', async () => {
  await using t = await setup()
  const { owner, other, a } = t.fixture
  let operator = owner
  const appoint = async (actor: typeof owner) => {
    operator = actor
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [actor.subject])
  }
  await appoint(owner)
  const key = randomBytes(32)
  const origin = 'https://app.example'
  const world = googleFixture()
  const hub = providerHub(t.app, key, { origin })
  const service = providerSettingsService(t.app, key, hub, undefined, acceptsPair)
  const client = world.providers.google
  assert.ok(client)
  const { clientSecret: secret, ...settings } = client
  assert.ok((await service.save(owner, { kind: 'google', version: 0, settings, secret })).ok)
  let refusal: ProviderResponse | undefined
  const simulated = world.providers.externalSend
  assert.ok(simulated)
  const send: Transport = async (request) => {
    if (refusal) throw refusal
    return simulated(request)
  }
  const accounts = googleAccounts(t.app, origin, key, {
    external: true,
    externalSend: send,
    get google() {
      return hub.profile().google
    },
  })
  const read = async (id: string) => {
    const setup = await service.setup(operator, 'google')
    assert.doesNotMatch(JSON.stringify(setup), /fixture-client|echo-this|fixture-access|private-gsc/)
    return setup.steps.find((s) => s.id === id)
  }
  const finish = async (error: string | null = null, detail: string | null = null) => {
    const url = await accounts.begin(owner, a, { provider: 'gsc', shared: false, label: 'Studio' })
    return accounts.finish(
      owner,
      new URL(url.url).searchParams.get('state') ?? '',
      error ? null : 'fixture-gsc',
      error,
      detail,
    )
  }
  for (const [code, detail, reason] of [
    ['access_denied', null, 'cancelled'],
    ['access_denied', 'not_tester', 'not_tester'],
    ['redirect_uri_mismatch', null, 'redirect_mismatch'],
  ] as const) {
    await finish(code, detail)
    assert.equal((await read('login'))?.reason, reason)
  }
  for (const [error, reason] of [
    ['invalid_client', 'invalid_client'],
    ['invalid_grant', 'grant_expired'],
    ['server_error', 'unavailable'],
    ['redirect_uri_mismatch', 'redirect_mismatch'],
  ] as const) {
    refusal = new ProviderResponse(400, JSON.stringify({ error, error_description: 'echo-this' }))
    await finish()
    assert.equal((await read('login'))?.reason, reason)
  }
  refusal = undefined
  for (const [flag, reason] of [
    ['badScope', 'missing_scope'],
    ['noRefresh', 'missing_refresh'],
  ] as const) {
    world.state[flag] = true
    await finish()
    assert.equal((await read('login'))?.reason, reason)
    world.state[flag] = false
  }
  refusal = new ProviderResponse(
    403,
    '{"error":"access_denied","error_description":"developer-approved testers only echo-this"}',
  )
  await finish()
  assert.equal((await read('login'))?.reason, 'not_tester')
  refusal = undefined
  // No manager can replace the operator's last failed sign-in.
  await appoint(other)
  await finish('invalid_client')
  assert.equal((await read('login'))?.reason, 'not_tester')
  refusal = new ProviderResponse(400, '{"error":"invalid_grant"}')
  await finish()
  assert.equal((await read('login'))?.reason, 'not_tester')
  refusal = new ProviderResponse(401, '{"error":"deleted_client"}')
  assert.equal((await finish()).status, 'failed')
  assert.equal((await read('login'))?.reason, 'not_tester')
  await appoint(owner)
  await finish()
  assert.equal((await read('login'))?.reason, 'invalid_client')
  refusal = undefined
  const { status: account } = await finish()
  const first = (await read('login'))?.checkedAt
  assert.ok(first)
  // One person's withdrawn access is no fault of the installation.
  refusal = new ProviderResponse(400, '{"error":"invalid_grant"}')
  await assert.rejects(accounts.authorize(owner, a, { provider: 'gsc', account }), {
    issue: 'access',
    reason: 'grant_expired',
  })
  assert.equal(await read('grant'), undefined)
  refusal = new ProviderResponse(400, '{"error":"unauthorized_client","error_description":"echo-this"}')
  await assert.rejects(accounts.authorize(owner, a, { provider: 'gsc', account }), {
    issue: 'access',
    reason: 'client_changed',
  })
  assert.equal((await read('grant'))?.reason, 'client_changed')
  refusal = new ProviderResponse(
    403,
    '{"error":{"details":[{"reason":"SERVICE_DISABLED"}],"message":"echo-this"}}',
  )
  for (const [id, host] of [
    ['search_console', 'www'],
    ['analytics_admin', 'analyticsadmin'],
    ['analytics_data', 'analyticsdata'],
  ] as const) {
    await assert.rejects(accounts.network()({ url: 'https://' + host + '.googleapis.com/' }), {
      issue: 'setup',
    })
    assert.equal((await read(id))?.reason, id + '_disabled')
  }
  assert.equal((await read('login'))?.checkedAt, first)
  // Saved while Google answers: this read is dropped and may be repeated, nobody signs in again.
  refusal = undefined
  world.state.hold = async () => {
    delete world.state.hold
    assert.ok((await service.save(owner, { kind: 'google', version: 1, settings })).ok)
  }
  await assert.rejects(accounts.authorize(owner, a, { provider: 'gsc', account }), {
    issue: 'unavailable',
  })
  assert.equal((await read('login'))?.state, 'open')
  assert.equal((await read('analytics_data'))?.state, 'open')
})
