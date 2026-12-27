import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { connectService } from '@crawlfoundry/core/connect-installation'
import {
  guidedSetup,
  importKeywords,
  keywordOrderService,
  policy,
  quoteMarket,
} from '@crawlfoundry/core'
import { providerHub, providerKey, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { openDatabase } from '@crawlfoundry/database'
import { marketAccount } from '@crawlfoundry/database/market-wait'
import { setup } from '../setup.ts'
import { market } from './market-channel-fixture.ts'
import { keywords } from './rankings-fixture.ts'

await test('the suggestions service must be polling its own queue', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const app = await openDatabase({
    url: t.urls.app,
    role: 'app',
    epoch: t.epoch,
    policy,
    marketService: 'configured',
  })
  try {
    const key = randomBytes(32)
    const hub = providerHub(app, key, { autocomplete: true })
    const service = providerSettingsService(app, key, hub)
    const guide = guidedSetup(app, hub, connectService(app, key, 'https://studio.example', hub.refresh))
    const health = async () => (await guide.services(owner)).suggestions
    const down = { ready: false, reason: 'unavailable' }
    assert.deepEqual(await health(), down)
    const stopped = { enabled: true, configured: true, stopped: true }
    assert.deepEqual(await service.suggestions(owner), stopped)
    const worker = await openDatabase({
      url: t.urls.worker,
      role: 'worker',
      task: 'suggestions',
      epoch: t.epoch,
      policy,
    })
    try {
      assert.deepEqual(await service.suggestions(owner), { enabled: true, configured: true })
      assert.deepEqual(await health(), { ready: true, reason: null })
    } finally {
      await worker.close()
    }
    assert.deepEqual(await service.suggestions(owner), stopped)
    assert.deepEqual(await health(), down)
  } finally {
    await app.close()
  }
})

await test('no price is shown while the market service is down, and it waits for the account without queues', async () => {
  await using t = await setup()
  const { owner, org, a, customerA } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const open = (marketService: 'configured' | 'missing') =>
    openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy, marketService })
  const app = await open('configured')
  const older = await open('missing')
  const key = randomBytes(32)
  const hub = providerHub(app, key)
  const service = providerSettingsService(app, key, hub, modelProbe)
  const state = async (db = app) => {
    const { market } = await providerSettingsService(db, key, hub).view(owner)
    return market
  }
  const connection = { url: t.urls.worker, epoch: t.epoch, policy }
  try {
    assert.equal(await state(), 'stopped')
    assert.equal(await state(older), 'missing')
    // Local development runs everything in one process and reports nothing.
    assert.equal(await state(t.app), undefined)

    // Another installation is refused before the service reports ready.
    await assert.rejects(
      marketAccount({ ...connection, epoch: randomUUID() }, () => Promise.reject(new Error('ready'))),
      { code: '42501' },
    )
    assert.equal(await state(), 'stopped')

    let waiting!: () => void
    const ready = new Promise<void>((resolve) => (waiting = resolve))
    let found = false
    const account = marketAccount(
      connection,
      () => {
        waiting()
        return Promise.resolve()
      },
      20,
    ).then(() => (found = true))
    await ready
    assert.equal(await state(), 'ready')
    assert.equal(found, false)

    const saved = await service.save(owner, {
      kind: 'dataforseo',
      version: 0,
      secret: randomUUID(),
      settings: {
        login: 'test@studio.example',
        eurPerUsd: '1',
        keywords: true,
        domainRows: 100,
        linkRows: null,
        aiSearch: false,
        dailyLimitCents: 500,
        monthlyLimitCents: 1000,
      },
    })
    assert.ok(saved.ok)
    await account

    // The waiting connection is gone and the worker has not started yet.
    const scope = { org, site: a, customer: customerA }
    const day = new Date().toISOString().slice(0, 10)
    const selection = MarketSelection.parse({
      domain: 'plants.example',
      kind: 'domainSnapshot',
      from: day,
      to: day,
      page: 1,
      market,
    })
    const domain = () => quoteMarket(app, owner, a, { selection, refresh: true }, hub.supplier(scope))
    const { ids } = await importKeywords(app, owner, a, keywords([{ phrase: 'rosen', topic: null }]))
    const phrases = () =>
      keywordOrderService(app, hub.rates(scope)).quote(owner, a, {
        kind: 'metrics',
        depth: null,
        targets: ids.map((id) => ({ id, version: 0 })),
        fresh: true,
      })
    await assert.rejects(domain(), { code: 'service_stopped' })
    await assert.rejects(phrases(), { code: 'service_stopped' })
    const { rows } = await t.admin.query('SELECT FROM jobs.market_order')
    assert.equal(rows.length, 0)

    const worker = await openDatabase({ ...connection, role: 'worker', task: 'market' })
    try {
      assert.equal(await state(), 'ready')
      assert.ok((await domain()).maximumCents > 0)
      assert.ok(Number((await phrases()).externalUsd) > 0)
      // The next start finds the account at once and never reports waiting.
      await marketAccount(connection, () => Promise.reject(new Error('waiting')))
      await providerHub(worker, { providerKey: providerKey(key) }).refresh()
    } finally {
      await worker.close()
    }
    await assert.rejects(domain(), { code: 'service_stopped' })
  } finally {
    await Promise.all([app.close(), older.close()])
  }
})

await test('a lost database connection ends the wait for the account with an error', async () => {
  await using t = await setup()
  const second = new Client({ connectionString: t.urls.worker })
  await second.connect()
  let waiting!: () => void
  const ready = new Promise<void>((resolve) => (waiting = resolve))
  const account = marketAccount(
    { url: t.urls.worker, epoch: t.epoch, policy },
    () => {
      waiting()
      return Promise.resolve()
    },
    500,
  )
  const ended = assert.rejects(account)
  await ready
  const { rowCount } = await second.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND application_name='cf-market'",
  )
  await second.end()
  assert.equal(rowCount, 1)
  await ended
})
