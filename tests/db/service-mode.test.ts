import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { ProviderSettings } from '@crawlfoundry/contracts/provider-settings'
import { policy, digest } from '@crawlfoundry/core'
import {
  importProviderSettings,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { bindConnect } from '@crawlfoundry/database/operator'
import { assertMarketMode } from '@crawlfoundry/database/runtime'
import { seed } from '@crawlfoundry/database/testing'
import { createApp } from '@crawlfoundry/server/app'
import { runInstallationSupplier } from '@crawlfoundry/worker/run'
import { redeliverFromHub, selectedOrder } from '../../apps/worker/src/redeliver.ts'
import { runImport } from '../../tools/provider-import.ts'
import { disposablePostgres } from '../../tools/postgres.ts'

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
  const pg = stack.use(await disposablePostgres())
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  await migrate(urls.migrate, epoch, policy, { serviceMode })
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
  const job = selectedOrder({ CF_ORDER_ID: randomUUID(), CF_ORGANIZATION_ID: org, CF_WORKSPACE_ID: a })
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
      () => Promise.resolve({ epoch, migrate: urls.migrate, signing: key.toString('hex'), serviceMode }),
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
  const optsApp = { origin, db, auth: sessions(owner) }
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
  const result = await server.app.request(new Request(url, { headers }))
  assert.equal(result.status, 200)
  assert.equal(ProviderSettings.parse(await result.json()).directMarket, false)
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
