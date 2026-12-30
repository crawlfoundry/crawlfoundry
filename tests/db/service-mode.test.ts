import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ProviderResult, ProviderSettings } from '@crawlfoundry/contracts/provider-settings'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AccountList, OAuthStart } from '@crawlfoundry/contracts/google'
import { Candidates, ConnectResult, SourceState } from '@crawlfoundry/contracts/sources'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { googleFixture } from '../google.ts'
import { Capabilities } from '@crawlfoundry/contracts/session'
import { policy, digest } from '@crawlfoundry/core'
import {
  importProviderSettings,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { installation as services, openDatabase } from '@crawlfoundry/database'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { bindConnect, releaseConnect } from '@crawlfoundry/database/operator'
import { assertMarketMode } from '@crawlfoundry/database/runtime'
import { seed } from '@crawlfoundry/database/testing'
import { createApp } from '@crawlfoundry/server/app'
import { runInstallationSupplier } from '@crawlfoundry/worker/run'
import { redeliverFromHub, selectedOrder } from '../../apps/worker/src/redeliver.ts'
import { runImport } from '../../tools/provider-import.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'

const direct = {
  kind: 'dataforseo' as const,
  settings: {
    login: 'test@example.org',
    eurPerUsd: '1',
    keywords: true,
    domainRows: null,
    linkRows: null,
    aiSearch: false,
    dailyLimitCents: 100,
    monthlyLimitCents: 500,
  },
  secret: 'not-a-real-credential',
}
const denied = { code: 'forbidden' }
const stale = { code: 'recovery_required' }
const origin = 'https://crawl.example'
function sessions(owner: Awaited<ReturnType<typeof seed>>['owner']) {
  return {
    actor: () => Promise.resolve(owner),
    login: () => Promise.resolve([]),
    logout: () => Promise.resolve([]),
    renewed: () => [],
    close: () => Promise.resolve(),
  }
}

async function installation(stack: AsyncDisposableStack, serviceMode: 'selfhost' | 'cloud') {
  const pg = stack.use(await sharedPostgres())
  const { urls, epoch } = await pg.live(serviceMode)
  const { owner, org, a } = await seed(urls.migrate, epoch)
  const client = new Client({ connectionString: urls.migrate })
  await client.connect()
  stack.defer(() => client.end())
  await client.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  return { urls, owner, org, a, epoch, client }
}

await test('cloud rejects direct credentials before body parsing, through the hub, CLI import and SQL', async () => {
  await using stack = new AsyncDisposableStack()
  const serviceMode = 'cloud'
  const { urls, owner, org, a, epoch, client } = await installation(stack, serviceMode)
  const opts = { epoch, url: urls.app, policy, role: 'app' as const }
  await assert.rejects(openDatabase(opts), stale)
  await assert.rejects(
    openDatabase({ ...opts, url: urls.worker, role: 'worker', serviceMode: 'connect-cloud' }),
    stale,
  )
  const db = await openDatabase({ ...opts, serviceMode })
  stack.defer(() => db.close())
  const key = randomBytes(32)
  const hub = providerHub(db, key)
  await assert.rejects(runInstallationSupplier(db, hub), /Direct supplier unavailable/)
  const job = selectedOrder({
    CF_ORDER_ID: randomUUID(),
    CF_ORGANIZATION_ID: org,
    CF_WORKSPACE_ID: a,
  })
  assert.equal(
    await redeliverFromHub(
      db,
      { ...hub, refresh: () => assert.fail('Unexpected credential read') },
      job,
    ),
    null,
  )
  const settings = providerSettingsService(db, key, hub, () =>
    assert.fail('Unexpected provider request'),
  )
  await assert.rejects(settings.save(owner, direct), denied)
  await assert.rejects(settings.test(owner, direct), denied)
  await assert.rejects(settings.remove(owner, direct), denied)
  await assert.rejects(importProviderSettings(urls.migrate, epoch, key, [direct], false), denied)
  await assert.rejects(
    importProviderSettings(urls.migrate, epoch, key, [direct], false, serviceMode),
    denied,
  )
  await assert.rejects(
    runImport(
      'DATAFORSEO_LOGIN=test@example.org\nDATAFORSEO_PASSWORD=demo',
      ['--production', '--daily-eur', '1', '--monthly-eur', '5', '--areas', 'keywords'],
      () =>
        Promise.resolve({
          epoch,
          migrate: urls.migrate,
          signing: key.toString('hex'),
          serviceMode,
        }),
    ),
    /does not accept a direct market account/,
  )
  await assert.rejects(
    client.query("SELECT app.import_provider_setting('dataforseo',0,$1,'sealed',NULL)", [
      JSON.stringify(direct.settings),
    ]),
    { code: '42501' },
  )
  assert.equal(
    (await client.query("SELECT FROM app.provider_setting WHERE kind='dataforseo'")).rowCount,
    0,
  )
  const optsApp = { origin, db, auth: sessions(owner), providers: { externalSend: modelProbe } }
  await assert.rejects(createApp({ ...optsApp, origin: 'http://localhost' }), /Invalid market/)
  const server = await createApp(optsApp)
  stack.defer(() => server.close())
  const url = origin + '/api/v1/operator/providers'
  const headers = {
    host: 'crawl.example',
    origin,
    'x-crawl-session': digest(owner.sessionId),
    'content-type': 'application/json',
  }
  const post = (path: string, body: string, kind?: string) => {
    const req = new Request(url + path, {
      method: 'POST',
      headers: { ...headers, ...(kind && { 'x-crawl-provider': kind }) },
      body,
    })
    return { req, response: server.app.request(req) }
  }
  // The operator of a hosted installation needs the second step before anything opens.
  assert.equal((await server.app.request(new Request(url, { headers }))).status, 403)
  await client.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
  const result = await server.app.request(new Request(url, { headers }))
  assert.equal(result.status, 200)
  const settingsView = ProviderSettings.parse(await result.json())
  assert.equal(settingsView.directMarket, false)
  assert.equal(settingsView.cloudMarket, 'missing')
  const savedState = process.env.CF_JAVASCRIPT_STATE
  const enabled = process.env.CF_RENDER_ENABLED
  const renderer = async () => {
    const response = await server.app.request(new Request(url, { headers }))
    assert.equal(response.status, 200)
    return ProviderSettings.parse(await response.json()).renderer
  }
  try {
    delete process.env.CF_RENDER_ENABLED
    process.env.CF_JAVASCRIPT_STATE = 'memory'
    assert.equal(await renderer(), 'memory')
    process.env.CF_JAVASCRIPT_STATE = 'unexpected'
    assert.equal(await renderer(), undefined)
    process.env.CF_RENDER_ENABLED = '1'
    assert.equal(await renderer(), 'stopped')
    const worker = await openDatabase({ ...opts, url: urls.worker, role: 'worker', serviceMode })
    stack.defer(() => worker.close())
    await services.heartbeat(worker, true, false, true)
    assert.equal(await renderer(), 'ready')
    await services.heartbeat(worker, true, false, false)
    assert.equal(await renderer(), 'stopped')
    await services.heartbeat(worker, true, false, true)
    await client.query("UPDATE app.service_check SET seen=0 WHERE name='renderer'")
    assert.equal(await renderer(), 'stopped')
  } finally {
    if (savedState === undefined) delete process.env.CF_JAVASCRIPT_STATE
    else process.env.CF_JAVASCRIPT_STATE = savedState
    if (enabled === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = enabled
  }
  for (const path of ['', '/test', '/remove']) {
    for (const kind of [undefined, 'dataforseo']) {
      const { req, response } = post(path, 'invalid body', kind)
      assert.equal((await response).status, 403)
      assert.equal(req.bodyUsed, false)
    }
    assert.equal((await post(path, JSON.stringify(direct), 'openai').response).status, 403)
  }
  const allowed = {
    kind: 'openai',
    version: 0,
    settings: { models: ['gpt-6-luna'], eurPerUsd: '0.92', monthlyLimitCents: 2000 },
    secret: 'sk-openai-secret-0000-9c1d',
  }
  const saved = await post('', JSON.stringify(allowed), 'openai').response
  assert.equal(saved.status, 200)
  assert.equal(
    (await settings.view(owner)).items.some((i) => i.kind === 'openai'),
    true,
  )
  await assert.rejects(client.query("UPDATE app.installation SET service_mode='selfhost'"), {
    code: '42501',
  })
  await assert.rejects(migrate(urls.migrate, epoch, policy), /mode mismatch/)
  await assert.rejects(restore(urls.migrate, policy), /mode mismatch/)
  assert.equal(
    (await client.query('SELECT FROM app.installation WHERE epoch=$1 AND NOT paused', [epoch])).rowCount,
    1,
  )
  const restored = await restore(urls.migrate, policy, serviceMode)
  assert.equal(
    (
      await client.query(
        "SELECT FROM app.installation WHERE epoch=$1 AND paused AND service_mode='cloud'",
        [restored],
      )
    ).rowCount,
    1,
  )
  await assert.rejects(
    db.entry(() => Promise.resolve()),
    stale,
  )
})

for (const withHistory of [true, false]) {
  const network = withHistory ? 'linked Umami' : 'nginx'
  await test(`Cloud can connect Search Console with ${network} without opening other external sources`, async () => {
    await using stack = new AsyncDisposableStack()
    const { urls, owner, epoch, a, client } = await installation(stack, 'cloud')
    const db = await openDatabase({ epoch, url: urls.app, policy, role: 'app', serviceMode: 'cloud' })
    stack.defer(() => db.close())
    const { providers, scope, state } = googleFixture()
    const { google, externalSend } = providers
    assert.ok(google && externalSend)
    const { clientId, clientSecret: secret } = google
    const domain = (
      await client.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [a])
    ).rows[0]!.domain
    const site = 'sc-domain:' + domain
    state.accounts = { cloud: { sites: [site, 'sc-domain:unrelated.example'] } }
    const linked = {
      workspaceId: a,
      domain,
      id: randomUUID(),
      address: 'https://stats.example',
      scriptOrigin: 'https://stats.example',
      token: 'fixture-only',
    }
    const server = await createApp({
      origin,
      db,
      auth: sessions(owner),
      connectionKey: randomBytes(32),
      providers: {
        external: false,
        ...(withHistory ? { linkedUmami: [linked] } : { cloudGoogle: true }),
        externalSend(request) {
          if (
            request.url === 'https://oauth2.googleapis.com/token' &&
            new URLSearchParams(request.body).get('code') === 'invalid-authorization-code'
          )
            return Promise.reject(new ProviderResponse(400, '{"error":"invalid_grant"}'))
          return externalSend(request)
        },
      },
    })
    stack.defer(() => server.close())
    const headers: Record<string, string> = {
      host: 'crawl.example',
      origin,
      'x-crawl-session': digest(owner.sessionId),
    }
    const call = (path: string, value?: object) =>
      server.app.request(
        new Request(origin + '/api/v1/' + path, {
          method: value ? 'POST' : 'GET',
          headers: {
            ...headers,
            ...(value && { 'content-type': 'application/json' }),
            ...(path === 'operator/providers' && { 'x-crawl-provider': 'google' }),
          },
          ...(value && { body: JSON.stringify(value) }),
        }),
      )
    const save = () =>
      call('operator/providers', {
        kind: 'google',
        version: 0,
        settings: { clientId, testing: true },
        secret,
      })
    assert.equal((await save()).status, 403)
    await client.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
    const saved = await save()
    assert.equal(saved.status, 200)
    const reply = await saved.text()
    assert.ok(!reply.includes(secret))
    assert.equal(ProviderResult.parse(JSON.parse(reply)).ok, true)
    const view = Dashboard.parse(await (await call('dashboard')).json())
    const workspace = view.sites.find((s) => s.workspaceId === a)
    assert.ok(workspace)
    headers['x-crawl-access'] = workspace.accessRevision
    const ask = async (path: string, value?: object): Promise<unknown> => {
      const response = await call('workspaces/' + a + '/' + path, value)
      assert.equal(response.status, 200)
      return response.json()
    }
    const monitoring = SourceState.parse(await ask('sources/monitoring'))
    assert.equal(monitoring.linkedSite, withHistory ? linked.id : undefined)
    assert.equal(monitoring.linkedOnly, withHistory ? true : undefined)
    assert.deepEqual(monitoring.providers.toSorted(), withHistory ? ['ga4', 'umami'] : ['ga4'])
    assert.deepEqual(SourceState.parse(await ask('sources/googleSearch')).providers, ['gsc'])
    const start = OAuthStart.parse(
      await ask('google/begin', { provider: 'gsc', label: 'Cloud', shared: false }),
    )
    const params = new URL(start.url).searchParams
    assert.equal(params.get('scope'), scope.gsc)
    assert.equal(params.get('redirect_uri'), origin + '/api/v1/google/callback')
    const callback = new URL('google/callback', origin + '/api/v1/')
    callback.searchParams.set('state', params.get('state') ?? '')
    callback.searchParams.set('code', 'fixture-gsc-cloud')
    assert.equal(
      (await server.app.request(new Request(callback, { headers: { host: 'crawl.example' } }))).status,
      303,
    )
    const [account] = AccountList.parse(await ask('google/gsc')).accounts
    assert.ok(account?.own && !account.shared)
    assert.deepEqual(AccountList.parse(await ask('google/ga4')).accounts, [])
    const found = Candidates.parse(await ask('sources/sites', { provider: 'gsc', account: account.id }))
    assert.ok(found.ok)
    assert.deepEqual(
      found.items.map((row) => row.id),
      [site],
    )
    const choose = (target: string) =>
      ask('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'gsc', account: account.id }, target },
      })
    assert.deepEqual(await choose('sc-domain:unrelated.example'), { ok: false, issue: 'mismatch' })
    const connected = ConnectResult.parse(await choose(site))
    assert.ok(connected.ok && connected.state.source)
    assert.equal(connected.state.source.failure, null)
    const stored = SourceState.parse(await ask('sources/googleSearch')).source
    assert.ok(stored?.snapshot?.kind === 'search')
    assert.equal(stored.target, site)
    assert.equal(stored.snapshot.current.values.clicks, 19)
    assert.equal(SourceState.parse(await ask('sources/monitoring')).linkedSite, monitoring.linkedSite)
    assert.deepEqual(AccountList.parse(await ask('google/ga4')).accounts, [])
  })
}

await test('Connect binding is explicit, one way, restartable and fences already open sessions', async () => {
  await using stack = new AsyncDisposableStack()
  const { epoch, urls, client: admin, owner } = await installation(stack, 'selfhost')
  const app = await openDatabase({ url: urls.app, role: 'app', policy, epoch })
  stack.defer(() => app.close())
  const key = randomBytes(32)
  const mode = 'connect-local'
  await assert.rejects(bindConnect(urls.migrate, randomUUID(), mode))
  await assert.rejects(admin.query("UPDATE app.installation SET service_mode='connect-local'"), {
    code: '42501',
  })
  const [stored] = await importProviderSettings(urls.migrate, epoch, key, [direct], false)
  assert.equal(stored?.issue, 'ok')
  await assert.rejects(bindConnect(urls.migrate, epoch, mode), { code: '42501' })
  assert.equal(
    (await admin.query("SELECT FROM app.installation WHERE NOT paused AND service_mode='selfhost'"))
      .rowCount,
    1,
  )
  await admin.query("DELETE FROM app.provider_setting WHERE kind='dataforseo'")
  await bindConnect(urls.migrate, epoch, mode)
  await bindConnect(urls.migrate, epoch, mode)
  await assert.rejects(bindConnect(urls.migrate, epoch, 'connect-cloud'), /mode mismatch/)
  await assert.rejects(
    app.entry(() => Promise.resolve()),
    stale,
  )
  await assert.rejects(importProviderSettings(urls.migrate, epoch, key, [direct], false), denied)
  const db = await openDatabase({ url: urls.app, role: 'app', policy, epoch, serviceMode: mode })
  stack.defer(() => db.close())
  const opts = { origin, db, auth: sessions(owner) }
  await assert.rejects(createApp(opts), /Invalid market/)
  const server = await createApp({ ...opts, connectDisabled: true })
  stack.defer(() => server.close())
  // The browser learns the former pairing here and then names a next step that exists.
  const capabilities = Capabilities.parse(
    await (
      await server.app.request(origin + '/api/v1/capabilities', {
        headers: { host: 'crawl.example' },
      })
    ).json(),
  )
  assert.deepEqual([capabilities.formerConnect, capabilities.connect], [true, undefined])
})

await test('the former buyer side returns to a normal self-host once and only when nothing is open', async () => {
  await using stack = new AsyncDisposableStack()
  const { epoch, urls, client: admin, org, owner } = await installation(stack, 'selfhost')
  const release = () => releaseConnect(urls.migrate, epoch)
  const mode = async () =>
    (
      await admin.query<{ mode: string }>(
        'SELECT service_mode AS mode FROM app.installation WHERE NOT paused',
      )
    ).rows[0]?.mode
  await release()
  await bindConnect(urls.migrate, epoch, 'connect-local')
  await admin.query("SELECT set_config('cf.epoch',$1,false)", [epoch])
  // An expired pairing of the former profile that nobody revoked.
  const pairing = randomUUID()
  await admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
       price_version,daily_limit,issued_at,expires_at)
     SELECT $1,'local',$2,user_id,incarnation,$3,gen_random_uuid(),$4,2,500,1000,2000
     FROM app.membership WHERE organization_id=$2 AND user_id=$5`,
    [pairing, org, epoch, digest('former key'), owner.subject],
  )
  // Nobody changes the role past the command, not even with its own setting.
  await assert.rejects(admin.query("UPDATE app.installation SET service_mode='selfhost'"), {
    code: '42501',
  })
  await admin.query(
    `INSERT INTO billing.connect_sale(id,grant_id,operation_id,fingerprint,maximum,exposure,sent_at,state)
     VALUES(gen_random_uuid(),$1,gen_random_uuid(),$2,1,1,1500,'sent')`,
    [pairing, digest('open')],
  )
  await assert.rejects(release(), { code: '42501' })
  assert.equal(await mode(), 'connect-local')
  await admin.query('DELETE FROM billing.connect_sale WHERE grant_id=$1', [pairing])
  await release()
  await release()
  assert.equal(await mode(), 'selfhost')
  const { rows } = await admin.query<{ ended: boolean }>(
    'SELECT revoked_at IS NOT NULL AS ended FROM billing.connect_grant WHERE id=$1',
    [pairing],
  )
  assert.deepEqual(rows, [{ ended: true }])
  // The account of the installation can be chosen again, the old profile cannot.
  await assert.rejects(bindConnect(urls.migrate, epoch, 'connect-local'), { code: '42501' })
  const [stored] = await importProviderSettings(urls.migrate, epoch, randomBytes(32), [direct], false)
  assert.equal(stored?.issue, 'ok')
  const db = await openDatabase({ url: urls.app, role: 'app', policy, epoch })
  stack.defer(() => db.close())
})

await test('the relay side of the former profile keeps its role', async () => {
  await using stack = new AsyncDisposableStack()
  const { epoch, urls } = await installation(stack, 'selfhost')
  await bindConnect(urls.migrate, epoch, 'connect-cloud')
  await assert.rejects(releaseConnect(urls.migrate, epoch), /mode mismatch/)
})

await test('worker startup rejects wrong roles before opening a direct supplier or redelivery secret', () => {
  for (const mode of ['cloud', 'connect-local', 'connect-cloud'] as const) {
    assert.throws(() => assertMarketMode(mode, { CF_MARKET_MODE: 'installation' }, 'redeliver'))
    assert.throws(() => assertMarketMode(mode, { CF_MARKET_SUPPLIER: '1' }, 'market'))
    assert.throws(() => assertMarketMode(mode, {}, 'market'))
    assertMarketMode(mode, {}, 'mail')
  }
  assert.throws(() => assertMarketMode('cloud', { CF_CONNECT_PROFILE: randomUUID() }, 'app'))
  assert.throws(() => assertMarketMode('connect-cloud', { CF_CONNECT_PROFILE: randomUUID() }, 'market'))
  assert.throws(() => assertMarketMode('connect-local', {}, 'app'))
  assert.throws(() =>
    assertMarketMode(
      'connect-local',
      { CF_CONNECT_DISABLED: '1', CF_CONNECT_PROFILE: randomUUID() },
      'app',
    ),
  )
  assertMarketMode('connect-local', { CF_CONNECT_DISABLED: '1' }, 'app')
  assertMarketMode('connect-local', { CF_CONNECT_PROFILE: randomUUID() }, 'market')
  assertMarketMode('cloud', { CF_MARKET_MODE: 'cloud' }, 'market')
  assertMarketMode('selfhost', { CF_MARKET_MODE: 'installation' }, 'redeliver')
})

await test('an open domain check keeps the service mode, also on the way back from Connect', async () => {
  await using stack = new AsyncDisposableStack()
  const { epoch, urls, client: admin, org, owner } = await installation(stack, 'selfhost')
  const mode = async () =>
    (
      await admin.query<{ mode: string }>(
        'SELECT service_mode AS mode FROM app.installation WHERE NOT paused',
      )
    ).rows[0]?.mode
  const check = randomUUID()
  await admin.query(
    `INSERT INTO jobs.check_order(id,organization_id,epoch,actor,kind,input,payer,channel,scope_key,
       price_version,eur_per_usd,external_usd,external_cents,maximum_cents,daily_cents,simulated,state,created_at,expires_at,accepted_at)
     VALUES($1,$2,$3,$4,'links','{}','operator','selfhost',$5,1,0.92,0.18,17,0,500,false,'accepted',$6,$6::bigint+600000,$6)`,
    [check, org, epoch, owner.subject, digest('account'), Date.now()],
  )
  const state = (value: 'accepted' | 'quoted') =>
    admin.query(
      `UPDATE jobs.check_order SET state=$2,accepted_at=CASE WHEN $2='accepted' THEN created_at END WHERE id=$1`,
      [check, value],
    )

  await assert.rejects(bindConnect(urls.migrate, epoch, 'connect-local'), { code: '42501' })
  assert.equal(await mode(), 'selfhost')
  await state('quoted')
  await bindConnect(urls.migrate, epoch, 'connect-local')
  assert.equal(await mode(), 'connect-local')

  await state('accepted')
  await assert.rejects(releaseConnect(urls.migrate, epoch), { code: '42501' })
  assert.equal(await mode(), 'connect-local')
  await state('quoted')
  await releaseConnect(urls.migrate, epoch)
  assert.equal(await mode(), 'selfhost')
})
