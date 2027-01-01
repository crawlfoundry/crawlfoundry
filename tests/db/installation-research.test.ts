// A self-hosted installation runs keyword research in its market service: which
// source it asks, what happens without the service, and what a stop leaves behind.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { finishPurchases, keywordDiscoveryService, policy } from '@crawlfoundry/core'
import {
  installationMeter,
  providerHub,
  providerKey,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { ProviderResponse, type ProviderRequest } from '@crawlfoundry/core/providers'
import { openDatabase, type Database } from '@crawlfoundry/database'
import { marketAccount } from '@crawlfoundry/database/market-wait'
import { researchWorker } from '@crawlfoundry/worker/discovery'
import { closeWorker, runInstallationSupplier } from '@crawlfoundry/worker/run'
import { visibilityJobs } from '../../apps/server/src/visibility.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { overview, statedReply } from './keyword-discovery-fixture.ts'

const secret = 'test-' + randomUUID()
const related = (...seeds: string[]) => ({
  kind: 'related' as const,
  modes: ['related' as const],
  seeds,
  limit: 10,
})
async function installation() {
  const t = await setup()
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const root = randomBytes(32)
  const hub = providerHub(t.app, root)
  const settings = providerSettingsService(t.app, root, hub, modelProbe)
  const lookups: string[] = []
  const paid: ProviderRequest[] = []
  // Called after a request left and before its answer arrives.
  const hold: { lookup?: () => Promise<unknown>; purchase?: () => Promise<unknown> } = {}
  const send = {
    autocomplete: async (request: ProviderRequest) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      lookups.push(q)
      await hold.lookup?.()
      return JSON.stringify([q, [q + ' test', q + ' 2026']])
    },
    dataforseo: async (request: ProviderRequest) => {
      if (request.url.endsWith('/appendix/user_data')) return priceReply()
      paid.push(request)
      await hold.purchase?.()
      return overview(request)
    },
    ai: async (request: ProviderRequest) => {
      paid.push(request)
      await hold.purchase?.()
      return statedReply
    },
  }
  const supply = (database: Database) => ({
    profile: hub.profile,
    autocomplete: () => hub.suggestions(),
    meter: installationMeter(database),
    send,
  })
  const research = (database: Database) => keywordDiscoveryService(database, supply(database))
  const discovery = research(t.app)
  const save = async (input: Parameters<typeof settings.save>[1]) =>
    assert.ok((await settings.save(owner, input)).ok)
  const create = (seeds = ['Kaffeemaschine'], service = discovery) =>
    service.create(owner, a, { seeds, market: 'DE', language: 'de', groups: ['base'] })
  const until = async (done: () => Promise<boolean> | boolean) => {
    const end = Date.now() + 15000
    while (!(await done())) {
      assert.ok(Date.now() < end, 'The market service did not pick up the task')
      await delay(50)
    }
  }
  return {
    ...{
      t,
      a,
      owner,
      root,
      hub,
      send,
      lookups,
      paid,
      hold,
      supply,
      research,
      discovery,
      settings,
      save,
      create,
      until,
    },
    direct: () => save({ kind: 'autocomplete', version: 0, settings: { mode: 'direct' } }),
    account: () =>
      save({
        kind: 'dataforseo',
        version: 0,
        secret,
        settings: {
          login: 'test@studio.example',
          eurPerUsd: '0.9',
          keywords: true,
          domainRows: null,
          linkRows: null,
          aiSearch: false,
          dailyLimitCents: 500,
          monthlyLimitCents: 1000,
        },
      }),
    models: (kind: 'openai' | 'openrouter', models: string[]) =>
      save({
        kind,
        version: 0,
        secret,
        settings: { models, eurPerUsd: '0.9', monthlyLimitCents: 500 },
      }),
    consent: (quote: Awaited<ReturnType<typeof discovery.quote>>) => ({
      id: quote.id,
      maximumCents: quote.maximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true as const,
    }),
    ready: async () => (await discovery.get(owner, a, 1)).state === 'ready',
    order: async (id: string) =>
      (await discovery.orders(owner, a, 1)).orders.find((entry) => entry.id === id),
    // The same view and the same start as in apps/worker/src/main.ts.
    service: async () => {
      const worker = await t.worker()
      const view = providerHub(worker, { providerKey: providerKey(root) })
      return { view, stop: await runInstallationSupplier(worker, view, { test: { send } }) }
    },
    // The process that held the lease is gone.
    expire: () => t.admin.query('UPDATE data.discovery_task SET lease_until=1 WHERE lease IS NOT NULL'),
  }
}

await test('the market service of a self-hosted installation runs research and books a purchase once', async () => {
  const w = await installation()
  await using t = w.t
  const { a, owner, discovery, service } = w

  // A suggestion source alone already ends the wait for the first provider.
  await w.direct()
  await marketAccount({ url: t.urls.worker, epoch: t.epoch, policy }, () =>
    Promise.reject(new Error('Still waiting')),
  )
  await w.create()
  const free = await service()
  try {
    await w.until(w.ready)
  } finally {
    await free.stop()
  }
  assert.ok((await discovery.candidates(owner, a, 1, { pageSize: 200 })).total > 0)
  assert.equal(w.paid.length, 0)

  await w.account()
  await w.models('openai', ['gpt-6-luna'])
  await w.models('openrouter', ['openai/gpt-5.2'])
  const quote = await discovery.quote(owner, a, 1, related('Kaffeemaschine'))
  assert.equal(quote.payer, 'operator')
  const key = randomUUID()
  await discovery.confirm(owner, a, 1, key, w.consent(quote))
  await discovery.confirm(owner, a, 1, key, w.consent(quote))
  // Two services during a change of release compete for the same order.
  const running = await Promise.all([service(), service()])
  try {
    await w.until(async () => (await w.order(quote.id))?.finishedAt != null)
    for (const { view } of running) {
      await view.refresh()
      // The purchase worker opens no key of an AI model.
      assert.deepEqual(view.profile().ai, {})
      assert.ok(view.profile().dataforseo?.opened)
    }
  } finally {
    await Promise.all(running.map((entry) => entry.stop()))
  }
  assert.equal(w.paid.length, 1)
  // 0.0125 USD at 0.9 is 1.125 cents, rounded up once.
  assert.partialDeepStrictEqual(await w.order(quote.id), {
    state: 'completed',
    chargedCents: 2,
    heldCents: 0,
  })
  const usage = await t.admin.query<{ kind: string; count: number }>(
    'SELECT kind,count(*)::int AS count FROM app.provider_usage GROUP BY kind',
  )
  assert.deepEqual(usage.rows, [{ kind: 'dataforseo', count: 1 }])
})

await test('a Google refusal pauses new lookups but keeps cached answers and never buys data', async () => {
  const w = await installation()
  await using t = w.t
  await w.direct()
  const live = (phrase: string) =>
    w.discovery.live(w.owner, w.a, { phrase, language: 'de', market: 'DE' })
  assert.equal((await live('Garten')).cached, false)
  for (const status of [429, 403]) {
    w.hold.lookup = () => Promise.reject(new ProviderResponse(status))
    await assert.rejects(live('Rosen'), { code: 'rate_limited' })
    assert.equal((await live('Garten')).cached, true)
    await assert.rejects(live('Tulpen'), { code: 'rate_limited' })
    await t.admin.query('UPDATE app.autocomplete_pace SET paused_until=0')
  }
  assert.deepEqual(w.lookups, ['Garten', 'Rosen', 'Rosen'])
  delete w.hold.lookup
  assert.equal((await live('Tulpen')).cached, false)
  assert.deepEqual(w.paid, [])
})

await test('a stored gateway the service cannot open is unavailable and never replaced by Google', async () => {
  const w = await installation()
  await using t = w.t
  const files = { direct: 'google-web' as const }
  // Unread settings may hold a source of their own.
  assert.equal(w.hub.suggestions(files), undefined)
  await w.hub.refresh()
  assert.deepEqual(w.hub.suggestions(files), files)

  const address = 'https://gateway.example'
  await w.save({ kind: 'autocomplete', version: 0, secret, settings: { mode: 'gateway', address } })
  assert.deepEqual(w.hub.suggestions(files), { address, token: secret })
  assert.deepEqual(await w.settings.suggestions(w.owner, false), { enabled: false, configured: true })
  assert.equal(await w.discovery.suggests(), false)
  await assert.rejects(w.settings.test(w.owner, { kind: 'autocomplete', version: 1 }), {
    code: 'not_configured',
  })
  assert.deepEqual(await w.settings.suggestions(w.owner, true), { enabled: true, configured: true })
  assert.deepEqual(w.hub.suggestions(files), { address, token: secret })
  const changed = providerHub(t.app, randomBytes(32))
  await changed.refresh()
  assert.equal(changed.suggestions(files), undefined)

  await w.create()
  const worker = await t.worker()
  // The Cloud, Connect and file profile services hold no key for these settings.
  const stop = await researchWorker(worker, providerHub(worker, undefined), {
    suggestions: files,
    test: { send: w.send },
  })
  try {
    await w.until(w.ready)
  } finally {
    await closeWorker(worker, [stop()])
  }
  assert.deepEqual(w.lookups, [])
  const { sources } = await w.discovery.get(w.owner, w.a, 1)
  assert.partialDeepStrictEqual(
    sources.find((entry) => entry.source === 'autocomplete'),
    { state: 'unavailable', issue: 'not_configured' },
  )
})

await test('direct suggestions complete saved research without a market service', async () => {
  const w = await installation()
  await using t = w.t
  await w.direct()
  const { a, owner } = w
  await using resources = new AsyncDisposableStack()
  const app = await openDatabase({
    url: t.urls.app,
    role: 'app',
    epoch: t.epoch,
    policy,
    marketService: 'missing',
  })
  resources.defer(() => app.close())
  const discovery = w.research(app)
  const worker = await openDatabase({
    url: t.urls.worker,
    role: 'worker',
    task: 'free-research',
    epoch: t.epoch,
    policy,
  })
  resources.defer(() => worker.close())
  const stop = await researchWorker(worker, providerHub(worker, undefined), {
    collectOnly: true,
    test: { send: w.send },
  })
  resources.defer(stop)
  const live = await discovery.live(owner, a, { phrase: 'espresso', market: 'DE', language: 'de' })
  assert.ok(live.suggestions.length > 0)
  const run = await w.create(['espresso', 'kaffee'], discovery)
  assert.equal(run.state, 'collecting')
  await w.until(w.ready)
  const current = await discovery.get(owner, a, run.number)
  assert.equal(current.sources.find((source) => source.source === 'autocomplete')?.state, 'done')
  const page = await discovery.candidates(owner, a, run.number, { sort: 'phrase', pageSize: 200 })
  for (const phrase of ['espresso test', 'kaffee test']) {
    assert.ok(page.rows.find((row) => row.phrase === phrase)?.sources.includes('autocomplete'))
  }
  assert.equal(w.lookups.filter((q) => q === 'espresso').length, 1)
  const price = () => discovery.quote(owner, a, run.number, related('espresso'))
  await assert.rejects(price(), { code: 'not_configured' })
  await w.account()
  await assert.rejects(price(), { code: 'service_stopped' })
  assert.deepEqual(w.paid, [])
})

await test('without a running market service a run keeps its free local sources and nothing is sold', async () => {
  const w = await installation()
  await using t = w.t
  const { a, owner } = w
  await w.direct()
  await w.account()
  const open = (marketService: 'configured' | 'missing') =>
    openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy, marketService })
  await using resources = new AsyncDisposableStack()
  const app = await open('configured')
  resources.defer(() => app.close())
  const older = await open('missing')
  resources.defer(() => older.close())
  const discovery = w.research(app)

  // A market outage can leave the suggestions-only service running.
  const typingOnly = await openDatabase({
    url: t.urls.worker,
    role: 'worker',
    task: 'suggestions',
    epoch: t.epoch,
    policy,
  })
  resources.defer(() => typingOnly.close())
  for (const service of [discovery, w.research(older)]) {
    const run = await w.create(undefined, service)
    assert.equal(run.state, 'ready')
    assert.partialDeepStrictEqual(
      run.sources.find((entry) => entry.source === 'autocomplete'),
      { state: 'unavailable', issue: 'busy' },
    )
    assert.partialDeepStrictEqual(
      run.sources.find((entry) => entry.source === 'saved'),
      { state: 'done' },
    )
  }
  const tasks = async () => (await t.admin.query('SELECT FROM data.discovery_task')).rows.length
  const quote = () => discovery.quote(owner, a, 1, related('Kaffeemaschine'))
  await assert.rejects(quote(), { code: 'service_stopped' })
  assert.equal(await tasks(), 0)

  const running = async <T>(run: () => Promise<T>) => {
    const market = await openDatabase({
      url: t.urls.worker,
      role: 'worker',
      epoch: t.epoch,
      policy,
      task: 'market',
    })
    return run().finally(() => market.close())
  }
  const offer = await running(quote)
  const key = randomUUID()
  const confirm = () => discovery.confirm(owner, a, 1, key, w.consent(offer))
  await assert.rejects(confirm(), { code: 'service_stopped' })
  assert.equal((await w.order(offer.id))?.state, 'quoted')
  assert.equal((await running(confirm)).state, 'queued')
  // A repeated confirmation returns the stored order also while the service rests.
  assert.equal((await confirm()).state, 'queued')

  assert.equal((await running(() => w.create(undefined, discovery))).state, 'collecting')
  // One process without a service of its own, as in local development.
  assert.equal((await w.create()).state, 'collecting')
})

await test('a stop ends a collection between two lookups, and the next service continues it', async () => {
  const w = await installation()
  await using t = w.t
  await w.direct()
  await w.create(['Kaffeemaschine', 'Espresso', 'Mahlwerk', 'Milchschaum'])
  // The third answer never arrives.
  w.hold.lookup = () => (w.lookups.length === 3 ? new Promise(() => undefined) : Promise.resolve())
  const first = await w.service()
  await w.until(() => w.lookups.length === 3)
  const ended = await Promise.race([first.stop().then(() => 'stopped'), delay(5000, 'still running')])
  assert.equal(ended, 'stopped')
  assert.equal(w.lookups.length, 3)

  delete w.hold.lookup
  await w.expire()
  const second = await w.service()
  try {
    await w.until(w.ready)
  } finally {
    await second.stop()
  }
  const [one, two] = w.lookups
  assert.deepEqual(
    w.lookups.filter((phrase) => phrase === one || phrase === two),
    [one, two],
  )
  const { rows } = await t.admin.query('SELECT state FROM data.discovery_task')
  assert.deepEqual(rows, [{ state: 'completed' }])
})

for (const kind of ['related', 'fanout'] as const)
  await test(`a stop stores the ${kind} purchase that left and sends the rest after the restart`, async () => {
    const w = await installation()
    await using t = w.t
    const { a, owner, discovery } = w
    await w.account()
    const model = 'google/gemini-3.8-flash'
    await w.models('openrouter', [model])
    await w.create(['Kaffeemaschine', 'Espresso'])
    const quote = await discovery.quote(
      owner,
      a,
      1,
      kind === 'related'
        ? related('Kaffeemaschine', 'Espresso')
        : {
            kind,
            scope: 'compact',
            models: [{ provider: 'openrouter', model }],
            prompts: ['Welche Kaffeemaschine passt zu mir?', 'Was kostet eine Kaffeemaschine?'],
          },
    )
    await discovery.confirm(owner, a, 1, randomUUID(), w.consent(quote))
    // The app answers AI questions, the market service buys the rest. Both stop as their main files do.
    const start = async () => {
      if (kind === 'fanout') {
        const app = await openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy })
        const jobs = visibilityJobs(app, undefined, undefined, undefined, w.supply(app))
        return async () => {
          await finishPurchases(app)
          await jobs.close()
          await app.close()
        }
      }
      const worker = await t.worker()
      const stop = await researchWorker(worker, providerHub(worker, w.root), {
        test: { send: w.send },
      })
      return () => closeWorker(worker, [stop()])
    }
    const first = await start()
    let stopped: Promise<void> | undefined
    // Hold the answer in real time. A service that does not wait closes here.
    w.hold.purchase = () => {
      stopped ??= first()
      return Promise.race([stopped, delay(300)])
    }
    await w.until(() => stopped !== undefined)
    await stopped
    assert.equal(w.paid.length, 1)
    const { rows } = await t.admin.query<{ delivered: number }>(
      "SELECT (progress->>'delivered')::int AS delivered FROM data.discovery_task WHERE id=$1",
      [quote.id],
    )
    assert.deepEqual(rows, [{ delivered: 1 }])

    delete w.hold.purchase
    await w.expire()
    const second = await start()
    try {
      await w.until(async () => (await w.order(quote.id))?.finishedAt != null)
    } finally {
      await second()
    }
    assert.equal(w.paid.length, 2)
    assert.partialDeepStrictEqual(await w.order(quote.id), { state: 'completed', heldCents: 0 })
  })
