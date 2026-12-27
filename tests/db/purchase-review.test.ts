import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  agentConnections,
  automationService,
  digest,
  discoveryRunner,
  importKeywords,
  keywordBatches,
  keywordDataService,
  keywordOrderService,
  policy,
  scheduleService,
} from '@crawlfoundry/core'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { agentPurchases, keywordDiscovery, type Principal, type Tx } from '@crawlfoundry/database'
import { workspaceCommand } from '../../packages/core/src/access.ts'
import { supplierPurchase } from '../../packages/core/src/supplier-runner.ts'
import { origin, type Program } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { buying, sampled, selfHosted } from '../purchases.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { setup, type TestSystem } from '../setup.ts'
import { hosted } from './area-run-fixture.ts'

function caller(
  program: Program,
  area: 'keywords' | 'automation',
  right: 'buy' | 'write' = 'buy',
): Principal {
  return {
    kind: program.channel,
    digest: digest(program.token),
    client: '',
    resource: new URL(program.address, origin).href,
    area,
    right,
  }
}

// Release the first transaction only when PostgreSQL has the other one waiting for it.
async function blocked(admin: TestSystem['admin'], pid: number) {
  const end = Date.now() + 5000
  do {
    const { rowCount } = await admin.query(
      'SELECT FROM pg_locks WHERE NOT granted AND $1 = ANY(pg_blocking_pids(pid))',
      [pid],
    )
    if (rowCount) return true
    await delay(10)
  } while (Date.now() < end)
  return false
}

async function previews(resources: AsyncDisposableStack, count: number) {
  const t = await buying(resources, await selfHosted(resources))
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const { a } = t.fixture
  const write = <T>(work: (tx: Tx) => Promise<T>) =>
    workspaceCommand(t.app, caller(program, 'keywords'), a, work)
  const save = async (tx: Tx) => {
    const result = await agentPurchases.save(tx, a, {
      kind: 'keywords.data',
      fingerprint: digest(randomUUID()),
      input: {},
      order: {},
      quotes: [],
      needs: [],
      shown: {},
      payer: 'supplier',
      maximumCents: 1,
      supplierUsd: null,
      fresh: false,
      plan: null,
      expiresAt: Date.now() + 300000,
    })
    assert.ok('id' in result)
    return result.id
  }
  await write(async (tx) => {
    for (let i = 0; i < count; i++) await save(tx)
  })
  const open = async () =>
    (
      await t.admin.query<{ id: string }>(
        `SELECT id FROM jobs.agent_offer WHERE grant_id=$1 AND state='offered'
       ORDER BY created_at,id DESC`,
        [program.connection.id],
      )
    ).rows.map(({ id }) => id)
  const race = async (first: (tx: Tx) => Promise<string>) => {
    const pending = Promise.withResolvers<string>()
    const one = await write(async (tx) => {
      const id = await first(tx)
      const { rows } = await tx.execute(sql`SELECT pg_backend_pid() AS pid`)
      pending.resolve(write(save))
      return { id, waited: await blocked(t.admin, Number(rows[0]?.pid)) }
    })
    const two = await pending.promise
    assert.ok(one.waited)
    return [one.id, two]
  }
  return { ...t, open, race, save }
}

await test('S1 cleanup keeps the oldest preview when confirmation commits', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await previews(resources, 100)
  const oldest = (await t.open())[0] ?? assert.fail()
  await t.race(async (tx) => {
    const result = await agentPurchases.take(tx, t.fixture.a, oldest)
    assert.ok('take' in result)
    return oldest
  })
  const { rows } = await t.admin.query<{ state: string }>(
    'SELECT state FROM jobs.agent_offer WHERE id=$1',
    [oldest],
  )
  assert.equal(rows[0]?.state, 'accepted')
})

await test('S2 lowering a schedule releases the difference in the connection budget', async () => {
  await using resources = new AsyncDisposableStack()
  const installation = await selfHosted(resources)
  const t = await buying(resources, installation)
  const { owner, a } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await t.add(['rosen'])
  const offer = await t.people.preview(
    { actor: caller(program, 'automation'), site: a },
    'automation.schedule',
    {
      tool: 'tracking',
      rhythm: { frequency: 'weekly', weekdays: [1], timeOfDay: '06:00', timezone: 'UTC' },
      limits: { perRunCents: 10, perMonthCents: 10, totalCents: 50 },
    },
  )
  const { scheduleId } = await t.confirm(program, offer.previewId)
  assert.ok(scheduleId)
  const reserved = async () => (await t.budget(program)).budget?.total.reservedCents
  assert.equal(await reserved(), 50)
  const getRates = () => installation.options.providers?.keywordRates ?? assert.fail()
  const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
  const { version } = await plans.get(owner, a, scheduleId)
  await plans.save(caller(program, 'automation', 'write'), a, {
    scheduleId,
    version: version ?? assert.fail(),
    limits: { totalCents: 20 },
  })
  assert.equal(await reserved(), 20)
})

async function operator(t: TestSystem) {
  const key = randomBytes(32)
  const stub = seRankingStub()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const settings = providerSettingsService(t.app, key, providerHub(t.app, key), stub.check)
  return { settings, key, stub }
}

await test('S3 reserving usage waits for the account lock before locking settings', async () => {
  await using t = await setup()
  const { settings } = await operator(t)
  const { owner } = t.fixture
  const saved = await settings.save(owner, {
    kind: 'dataforseo',
    version: 0,
    settings: {
      login: 'api@studio.example',
      eurPerUsd: '0.9',
      keywords: true,
      domainRows: null,
      linkRows: null,
      aiSearch: false,
      dailyLimitCents: 10000,
      monthlyLimitCents: 10000,
    },
    secret: 'dataforseo-password-000000',
  })
  assert.ok(saved.ok)
  await t.admin.query('BEGIN')
  const { rows } = await t.admin.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid,pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'))",
  )
  const worker = new Client({ connectionString: t.urls.worker })
  await worker.connect()
  await worker.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    t.epoch,
    policy,
  ])
  const reserve = worker.query<{ result: string }>(
    "SELECT app.reserve_provider_usage('dataforseo',gen_random_uuid(),1) AS result",
  )
  try {
    assert.ok(await blocked(t.admin, rows[0]?.pid ?? assert.fail()))
    const found = await t.admin.query(
      "SELECT FROM app.provider_setting WHERE kind='dataforseo' FOR UPDATE SKIP LOCKED",
    )
    assert.equal(found.rowCount, 1)
  } finally {
    await t.admin.query('COMMIT')
    try {
      assert.equal((await reserve).rows[0]?.result, 'ok')
    } finally {
      await worker.end()
    }
  }
})

await test('S4 two simultaneous saves at 99 keep both new previews and exactly 100 open', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await previews(resources, 99)
  const added = await t.race(t.save)
  const open = await t.open()
  assert.equal(open.length, 100)
  for (const id of added) assert.ok(open.includes(id))
})

await test('S5 both period views include a grid before its worker starts', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await hosted(resources, {
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
    products: ['area', 'areaMaps'],
  })
  const { app, worker, cash: admin, fixture, origin, tariff: cloudCard } = cloud
  cloud.supplier.ready = true
  const t = await buying(resources, {
    app,
    worker,
    admin,
    fixture,
    options: { origin, cloudCard },
    source: () => assert.fail(),
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const offer = t.data(
    PurchasePreview,
    await t.server.call(program, 'local_preview', {
      action: 'grid',
      location: 'Hamburg',
      keywords: ['garden', 'roses'],
      center: { lat: 53.55, lon: 9.99 },
    }),
  )
  assert.ok(offer.maximumCents > 0)
  assert.equal((await t.confirm(program, offer.previewId)).state, 'accepted')
  assert.equal((await t.budget(program)).budget?.period.reservedCents, offer.maximumCents)
  const { spending } = await agentConnections.listConnections(app, fixture.owner, fixture.org)
  const entry = spending.find((item) => item.connectionId === program.connection.id)
  assert.equal(entry?.budget?.usedCents, offer.maximumCents)
})

async function add(
  t: Pick<TestSystem, 'app' | 'fixture'>,
  phrases: string[],
  market: 'DE' | 'AT' = 'DE',
  location: string | null = null,
) {
  const { owner, a } = t.fixture
  const { ids } = await importKeywords(t.app, owner, a, {
    market,
    language: 'de',
    device: 'desktop',
    location,
    engine: 'google',
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: phrases.map((phrase) => ({ phrase, topic: null })),
  })
  return ids
}

async function supplierQuote(t: TestSystem, validUntil?: number) {
  const { owner, a } = t.fixture
  const { settings, key, stub } = await operator(t)
  const saved = await settings.save(owner, {
    kind: 'seranking',
    version: 0,
    settings: { eurPer1000Units: '0.18', dailyLimitCents: 10000, monthlyLimitCents: 10000 },
    secret: seRankingKey,
  })
  assert.ok(saved.ok)
  if (validUntil)
    await t.admin.query("UPDATE app.provider_setting SET valid_until=$1 WHERE kind='seranking'", [
      validUntil,
    ])
  const orders = keywordOrderService(t.app, exampleRates({ channel: 'selfhost' }))
  const data = keywordDataService(t.app, orders, keywordBatches(orders))
  const quote = await data.quote(owner, a, {
    selection: { kind: 'ids', ids: await add(t, ['rosen']) },
    source: 'seranking',
    fresh: false,
    fillGaps: false,
  })
  return { quote, data, key, stub }
}

await test('K1 a settled unreadable answer stays failed after a restart', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const { quote, data, key, stub } = await supplierQuote(t)
  const { id, priceVersion, maximumCents } = quote.second ?? assert.fail()
  const order = await data.confirm(owner, a, randomUUID(), {
    first: null,
    second: { id, priceVersion, maximumCents },
    maximumCents,
    confirmed: true,
  })
  assert.equal(order.second, id)
  await using resources = new AsyncDisposableStack()
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const hub = providerHub(worker, key)
  await hub.refresh()
  const deps = {
    profile: () => hub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    supplier: hub.supplier,
    send: { seranking: stub.send },
  }
  stub.next = 'garbled'
  const lease = randomUUID()
  const task = await worker.process((tx) => keywordDiscovery.claim(tx, lease, id))
  assert.ok(task && task !== 'skipped')
  await supplierPurchase(worker, deps, {
    id: lease,
    task,
    inLease: (work) => worker.process(work),
    purchase: { stop: new AbortController().signal, leave: () => true },
    // The worker stops before writing the terminal state.
    close: (outcome) => {
      assert.equal(outcome.state, 'failed')
      return Promise.resolve()
    },
  })
  const settled = await t.admin.query<{ missing: number }>(
    `UPDATE data.discovery_task SET lease_until=1 WHERE id=$1
     RETURNING (progress->>'missing')::int AS missing`,
    [id],
  )
  assert.equal(settled.rows[0]?.missing, 1)
  assert.ok(await discoveryRunner(worker, deps).step(id))
  const { rows } = await t.admin.query<{ state: string; found: number; charged: number }>(
    'SELECT state,found,charged_cents::int AS charged FROM data.discovery_task WHERE id=$1',
    [id],
  )
  assert.deepEqual(rows[0], { state: 'failed', found: 0, charged: 1 })
  assert.equal(stub.paid().length, 1)
})

await test('K2 the preview names unsuitable keywords and refuses a truncated batch', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const program = await t.server.connect('mcp')
  const ids = await add(t, ['rosen'])
  const local = await add(t, ['blumen'], 'DE', 'Hamburg,Hamburg,Germany')
  const offer = await t.preview(program, { keywordIds: [...ids, ...local], data: 'metrics' })
  assert.deepEqual(offer.unsuited, { count: 1, reason: 'invalid_request' })
  assert.equal(offer.items[0]?.quantity, 1)
  for (let i = 0; i < 9; i++) {
    const phrases = Array.from({ length: 100 }, (_, j) => 'garten ' + (100 * i + j))
    ids.push(...(await add(t, phrases)))
  }
  ids.push(...(await add(t, ['hochbeet'], 'AT')))
  assert.equal(ids.length, 902)
  const reply = await t.server.call(program, 'keyword_data_preview', {
    keywordIds: ids,
    data: 'metrics',
  })
  assert.equal(reply.body.error, 'limit_reached', reply.text)
})

await test('K3 the keyword quote expires with the supplier tariff', async () => {
  await using t = await setup()
  const until = Date.now() + 120000
  const { quote } = await supplierQuote(t, until)
  assert.equal(quote.second?.expiresAt, until)
  assert.equal(quote.expiresAt, until)
  const { rows } = await t.admin.query<{ expires_at: string }>(
    'SELECT expires_at FROM data.discovery_task WHERE id=$1',
    [quote.second?.id],
  )
  assert.equal(Number(rows[0]?.expires_at), until)
})

await test('K4 personal approval shows the stored deadline without a program preview ID', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const program = await t.server.connect('mcp')
  const { owner, a } = t.fixture
  const asked = await t.buy(program, ['blumen'])
  const { number } = asked.approval ?? assert.fail()
  const { preview, offerId } = await t.people.price(owner, a, number)
  assert.ok(offerId)
  const { rows } = await t.admin.query<{ until: string }>(
    `SELECT answer->>'expiresAt' AS until FROM jobs.agent_offer
     WHERE workspace_id=$1 AND number=$2 AND answer->>'id'=$3`,
    [a, number, offerId],
  )
  assert.equal(preview.previewId, null)
  assert.equal(preview.expiresAt, new Date(Number(rows[0]?.until)).toISOString())
})
