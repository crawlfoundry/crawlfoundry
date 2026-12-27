// The second supplier of SEO data on a real database (data_suppliers.sql): who leads, one price for
// both suppliers, gaps filled once, the balance as receipt and never a second purchase.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'drizzle-orm'
import type { KeywordDataQuote, KeywordDataQuoteRequest } from '@crawlfoundry/contracts/data-suppliers'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  dataSourceService,
  discoveryRunner,
  importKeywords,
  keyword,
  keywordBatches,
  keywordDataService,
  keywordOrderService,
  library,
} from '@crawlfoundry/core'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { recordAgreement } from '../../packages/database/src/purchase-channel.ts'
import { logOutput } from '../../packages/core/src/log.ts'
import { agentServer } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { setup } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'

type System = Awaited<ReturnType<typeof setup>>
const market = { market: 'DE', language: 'de', location: null, engine: 'google' } as const
const seranking = {
  kind: 'seranking' as const,
  version: 0,
  settings: { eurPer1000Units: '0.18', dailyLimitCents: 10000, monthlyLimitCents: 10000 },
  secret: seRankingKey,
}
const dataforseo = {
  kind: 'dataforseo' as const,
  version: 0,
  settings: {
    ...{ login: 'api@studio.example', eurPerUsd: '0.9', keywords: true, domainRows: null },
    ...{ linkRows: null, aiSearch: false, dailyLimitCents: 10000, monthlyLimitCents: 10000 },
  },
  secret: 'dataforseo-password-000000',
}

async function world(t: System, stub = seRankingStub()) {
  const { owner, a, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const settings = providerSettingsService(t.app, key, hub, stub.check)
  const rates = exampleRates({ channel: 'selfhost' })
  const orders = keywordOrderService(t.app, rates)
  const batches = keywordBatches(orders)
  const data = keywordDataService(orders.db, orders, batches)
  const sources = dataSourceService(t.app)
  const worker = await t.worker()
  const workerHub = providerHub(worker, key)
  const runner = discoveryRunner(worker, {
    profile: () => workerHub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    supplier: workerHub.supplier,
    receiptDelays: [],
    send: { seranking: stub.send },
  })
  const connect = async (...entries: (typeof seranking | typeof dataforseo)[]) => {
    const before = stub.checks.length
    for (const entry of entries) assert.ok((await settings.save(owner, entry)).ok, entry.kind)
    assert.deepEqual(
      stub.checks.slice(before),
      entries.map((entry) => entry.kind),
    )
    await workerHub.refresh()
  }
  const add = async (phrases: string[], site = a, device: 'desktop' | 'mobile' = 'desktop') =>
    (
      await importKeywords(orders.db, owner, site, {
        ...{ ...market, device, source: 'manual', list: null, tracked: false, maximumCents: 0 },
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      })
    ).ids.map((id) => KeywordId.parse(id))
  const request = (ids: KeywordId[], more: Partial<KeywordDataQuoteRequest> = {}) => ({
    selection: { kind: 'ids' as const, ids },
    ...{ source: 'leading' as const, fillGaps: true, fresh: false, ...more },
  })
  const consent = (q: KeywordDataQuote) => ({
    first: q.first?.quotes.length
      ? {
          orders: q.first.quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
            ...{ id, priceVersion, maximumCents, externalUsd, confirmed: true as const },
          })),
          ...{ maximumCents: q.first.maximumCents, externalUsd: q.first.externalUsd },
          confirmed: true as const,
        }
      : null,
    second: q.second && {
      ...{ id: q.second.id, priceVersion: q.second.priceVersion },
      maximumCents: q.second.maximumCents,
    },
    maximumCents: q.maximumCents,
    confirmed: true as const,
  })
  const drain = async () => {
    for (let i = 0; i < 20; i++) if (!(await runner.step())) return
    throw new Error('Tasks did not settle')
  }
  // Delivers the orders of the first supplier. omit: the row it has no data for.
  const deliver = async (q: KeywordDataQuote, omit?: number, fail = false) => {
    for (const { id } of q.first?.quotes ?? [])
      await processKeywordOrder(
        worker,
        { v: 1, id, workspaceId: a, organizationId: org },
        {
          rates,
          simulate: (r) =>
            fail
              ? Promise.resolve(refusal(metrics(r)))
              : Promise.resolve(metrics(r, omit === undefined ? {} : { omit })),
        },
      )
  }
  const rows = async (site = a, who: Principal = owner) =>
    new Map(
      (
        await library(orders.db, who, site, { page: 1, order: 'phrase', desc: false, size: 50 })
      ).items.map((row) => [row.phrase, row.metrics]),
    )
  const task = async (id: string | null) =>
    (
      await t.admin.query<{ state: string; charged: number; held: number; progress: object }>(
        `SELECT state,charged_cents::int AS charged,held_cents::int AS held,progress FROM data.discovery_task WHERE id=$1`,
        [id],
      )
    ).rows[0]
  const buy = async (q: KeywordDataQuote) => {
    const done = await data.confirm(owner, a, randomUUID(), consent(q))
    assert.equal(done.open, null)
    return done
  }
  return {
    ...{ stub, hub, settings, orders, data, sources, worker, runner, connect, add, request, consent },
    ...{ drain, deliver, rows, task, buy, key },
    [Symbol.asyncDispose]: () => worker.close(),
  }
}

await test('settings of the second supplier: sealed key, free check, first connected stays first', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, editor, a, b } = t.fixture
  // Nobody else sets it up or reads who leads for the installation.
  assert.equal(await code(() => w.settings.save(editor, seranking)), 'forbidden')
  assert.equal(await code(() => w.sources.installation(editor)), 'forbidden')
  await w.connect(dataforseo)
  // One supplier: everything as before.
  assert.equal((await w.sources.website(owner, a)).second, false)
  assert.equal(
    await code(() => w.sources.chooseForAll(owner, { kind: 'keywordMetrics', supplier: 'seranking' })),
    'not_configured',
  )
  await w.connect(seranking)
  const view = await w.settings.view(owner)
  const item = view.items.find(({ kind }) => kind === 'seranking')
  assert.equal(item?.hint, seRankingKey.slice(-4))
  assert.ok(!JSON.stringify(view).includes(seRankingKey))
  const stored = await t.admin.query<{ row: string }>(
    "SELECT p::text AS row FROM app.provider_setting p WHERE kind='seranking'",
  )
  assert.ok(!stored.rows[0]?.row.includes(seRankingKey))
  assert.equal((await w.settings.test(owner, { kind: 'seranking', version: 1 })).outcome, 'ok')
  w.stub.status = 'expired'
  assert.equal((await w.settings.test(owner, { kind: 'seranking', version: 1 })).outcome, 'unavailable')
  assert.equal(w.stub.paid().length, 0)

  const leading = async (site: typeof a) =>
    (await w.sources.website(owner, site)).kinds.map((k) => k.leading)
  assert.deepEqual(new Set(await leading(a)), new Set(['dataforseo']))
  await w.sources.chooseForAll(owner, { kind: 'keywordMetrics', supplier: 'seranking' })
  assert.deepEqual(await leading(a), ['seranking', 'dataforseo', 'dataforseo', 'dataforseo'])
  // A website may differ and later follow the installation again.
  await w.sources.choose(owner, a, { kind: 'keywordMetrics', supplier: 'dataforseo' })
  assert.equal((await leading(a))[0], 'dataforseo')
  assert.equal((await leading(b))[0], 'seranking')
  await w.sources.choose(owner, a, { kind: 'keywordMetrics', supplier: null })
  assert.equal((await leading(a))[0], 'seranking')
})

await test('who leads belongs to the managers of the website', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, other, reader, grant } = t.fixture
  await w.connect(dataforseo, seranking)
  const choice = { kind: 'keywordMetrics', supplier: 'seranking' }
  for (const who of [other, reader, grant.identity as Principal])
    assert.ok(['forbidden', 'not_found'].includes(await code(() => w.sources.choose(who, a, choice))))
  assert.equal(await code(() => w.sources.website(other, a)), 'not_found')
  // Also past the service.
  for (const query of [
    sql`SELECT app.set_data_source(${a}::uuid,'keywordMetrics','seranking')`,
    sql`SELECT app.data_sources(${a}::uuid)`,
  ])
    await assert.rejects(t.app.read(other, (tx) => tx.execute(query)))
  const seen = await t.app.read(other, (tx) =>
    tx.execute(sql`SELECT app.leading_supplier(${a}::uuid,'keywordMetrics') AS value`),
  )
  assert.equal(seen.rows[0]?.value, null)
})

await test('the second supplier alone: price, consent, one request, values with their origin', async (c) => {
  await using t = await setup()
  await using w = await world(t, seRankingStub(['kompost']))
  const { owner, a, b, other, reader } = t.fixture
  const lines = capture(c)
  await w.connect(seranking)
  const ids = await w.add(['hochbeet', 'kompost', 'rasen'])
  const twins = await w.add(['hochbeet'], a, 'mobile')
  const quote = await w.data.quote(owner, a, w.request([...ids, ...twins]))
  assert.equal(quote.supplier, 'seranking')
  assert.equal(quote.first, null)
  // The same term on another device is asked for once. 100 credits × 0.18 € / 1,000 = 1.8 ct.
  assert.partialDeepStrictEqual(quote.second, { keywords: 3, units: 100, maximumCents: 2 })
  assert.equal(quote.maximumCents, 2)
  assert.equal(quote.counts.reused, 1)
  // The preview names what the limits still allow.
  assert.equal(quote.remainingCents, 5000)
  assert.deepEqual(w.stub.checks, ['seranking'])
  assert.equal(w.stub.requests.length, 0)

  const wrong = { ...w.consent(quote), maximumCents: 1 }
  assert.equal(await code(() => w.data.confirm(owner, a, randomUUID(), wrong)), 'conflict')
  for (const who of [other, reader])
    assert.ok(
      ['forbidden', 'not_found'].includes(
        await code(() => w.data.confirm(who, a, randomUUID(), w.consent(quote))),
      ),
    )
  assert.equal(await code(() => w.data.confirm(owner, b, randomUUID(), w.consent(quote))), 'not_found')
  const key = randomUUID()
  const done = await w.data.confirm(owner, a, key, w.consent(quote))
  // The same key repeats the answer, another one buys nothing.
  assert.deepEqual(await w.data.confirm(owner, a, key, w.consent(quote)), done)
  assert.equal(await code(() => w.data.confirm(owner, a, randomUUID(), w.consent(quote))), 'conflict')
  // Ordered terms are not offered again.
  const waiting = await w.data.quote(owner, a, w.request(ids))
  assert.equal(waiting.second, null)
  assert.equal(waiting.counts.pending, 3)

  await w.drain()
  assert.equal(w.stub.paid().length, 1)
  assert.equal(w.stub.paid()[0]?.url, 'https://api.seranking.com/v1/keywords/export?source=de')
  // 30 credits by the balance = 0.54 ct.
  const row = await w.task(done.second)
  assert.partialDeepStrictEqual(row, { state: 'completed', charged: 1, held: 0 })
  assert.partialDeepStrictEqual(row?.progress, {
    ...{ asked: 3, delivered: 2, reason: null },
    balance: { before: 5000, after: 4970, measured: true },
  })
  const usage = await t.admin.query('SELECT kind,cost_cents::int AS cost FROM app.provider_usage')
  assert.deepEqual(usage.rows, [{ kind: 'seranking', cost: 1 }])
  const [order] = (await w.data.list(owner, a)).items
  assert.partialDeepStrictEqual(order, { state: 'completed', asked: 3, delivered: 2, chargedCents: 1 })

  const values = await w.rows()
  const reading = values.get('rasen')
  assert.partialDeepStrictEqual(reading, {
    ...{ source: 'provider', supplier: 'seranking', costCents: null },
    value: { volume: 902, difficulty: 35, competition: 41, cpc: null, intent: 'commercial' },
  })
  assert.equal(values.get('kompost') ?? null, null)
  // The other device shares the value, the history has one series.
  const detail = await keyword(t.app, owner, a, twins[0]!)
  assert.equal(detail.entry.metrics?.value.volume, 900)
  assert.deepEqual(
    detail.metricsHistory.map((r) => r.source === 'provider' && r.supplier),
    ['seranking'],
  )
  // Known for 30 days, unknown for 90.
  const again = await w.data.quote(owner, a, w.request(ids))
  assert.partialDeepStrictEqual(again, { second: null, maximumCents: 0 })
  assert.partialDeepStrictEqual(again.counts, { reused: 2, unknown: 1 })
  await t.admin.query('UPDATE data.supplier_metric SET observed_at=observed_at-31*86400000::bigint')
  assert.partialDeepStrictEqual((await w.data.quote(owner, a, w.request(ids))).counts, {
    ...{ reused: 0, unknown: 1 },
  })
  assert.equal((await w.rows(b)).size, 0)
  assert.ok(!lines().includes(seRankingKey) && !lines().includes('hochbeet'))
})

await test('gaps of the first supplier are filled once inside one maximum', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const ids = await w.add(['hochbeet', 'kompost', 'rasen'])
  const plain = await w.data.quote(owner, a, w.request(ids, { fillGaps: false }))
  assert.equal(plain.supplier, 'dataforseo')
  assert.equal(plain.second, null)
  const quote = await w.data.quote(owner, a, w.request(ids))
  assert.equal(quote.first?.keywords, 3)
  assert.equal(quote.second?.keywords, 3)
  assert.equal(quote.maximumCents, plain.maximumCents + (quote.second?.maximumCents ?? 0))
  const done = await w.buy(quote)
  // Nothing leaves for the second supplier before the first one has answered.
  await w.drain()
  assert.equal(w.stub.requests.length, 0)
  await w.deliver(quote, 1)
  await w.drain()
  assert.equal(w.stub.paid().length, 1)
  const [asked] = w.stub.asked()
  assert.equal(asked?.length, 1)
  assert.partialDeepStrictEqual(await w.task(done.second), { state: 'completed', charged: 1 })
  const values = await w.rows()
  const origin = [...values].map(([phrase, r]) => [phrase, r?.source === 'provider' && r.supplier])
  assert.deepEqual(
    origin.filter(([, supplier]) => supplier),
    [[asked?.[0], 'seranking']],
  )
  assert.ok([...values.values()].every((r) => r?.value.volume != null))
  // Whoever leads decides which value is shown. Nothing is mixed or bought again.
  assert.equal((await w.data.quote(owner, a, w.request(ids))).maximumCents, 0)
})

await test('no gap, and a first supplier that fails: nothing is asked and nothing charged', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const full = await w.data.quote(owner, a, w.request(await w.add(['hochbeet', 'kompost'])))
  const first = await w.buy(full)
  await w.deliver(full)
  await w.drain()
  assert.partialDeepStrictEqual(await w.task(first.second), { state: 'completed', charged: 0 })
  const broken = await w.data.quote(owner, a, w.request(await w.add(['rasen'])))
  assert.ok(broken.second)
  const second = await w.buy(broken)
  await w.deliver(broken, undefined, true)
  await w.drain()
  const row = await w.task(second.second)
  assert.partialDeepStrictEqual(row, { state: 'failed', charged: 0 })
  assert.partialDeepStrictEqual(row?.progress, { reason: 'first_failed' })
  assert.equal(w.stub.paid().length, 0)
})

await test('a volume from a research closes a gap for 30 days, unless fresh values are asked for', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const idea = (key: string, days: number) =>
    t.admin.query(
      `INSERT INTO data.supplier_idea(workspace_id,market,language,key,supplier,volume,trend,measured_at,account_hash)
       SELECT $1,market,language,data.rank_fold(normalized),'seranking',70,'[]',$3,$4 FROM data.keyword
       WHERE workspace_id=$1 AND phrase=$2`,
      [a, key, Date.now() - days * 86400000, 'a'.repeat(64)],
    )
  for (const [phrase, days, fresh, asked] of [
    ['kompost', 29, false, 0],
    ['rasen', 31, false, 1],
    ['hochbeet', 1, true, 2],
  ] as const) {
    // The first supplier knows one of the two, so its order succeeds and leaves one gap.
    const phrases = [phrase, phrase + ' erde']
    const ids = await w.add(phrases)
    for (const each of phrases) assert.equal((await idea(each, days)).rowCount, 1)
    const quote = await w.data.quote(owner, a, w.request(ids, { fresh }))
    assert.ok(quote.second)
    const { second } = await w.buy(quote)
    await w.deliver(quote, 0)
    await w.drain()
    assert.equal((await w.task(second))?.state, 'completed')
    assert.equal(w.stub.paid().length, asked, phrase)
  }
})

await test('a lost answer is never bought twice, the balance says what it cost', async (c) => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(seranking)
  const order = async (phrase: string) =>
    (await w.buy(await w.data.quote(owner, a, w.request(await w.add([phrase]))))).second
  const settled = async (id: string | null) => {
    const row = await w.task(id)
    return [row?.state, row?.charged, row?.held, (row?.progress as { reason?: string }).reason]
  }
  await c.test('carried out: charged by the balance', async () => {
    w.stub.next = 'lose'
    const id = await order('hochbeet')
    await w.drain()
    assert.deepEqual(await settled(id), ['failed', 1, 0, 'lost_answer'])
    assert.equal(w.stub.paid().length, 1)
  })
  await c.test('not carried out: free', async () => {
    w.stub.next = 'lose_unpaid'
    const id = await order('kompost')
    await w.drain()
    assert.deepEqual(await settled(id), ['failed', 0, 0, 'unavailable'])
    assert.equal(w.stub.paid().length, 2)
  })
  await c.test('refused: free', async () => {
    for (const [status, reason] of [
      [403, 'refused'],
      [429, 'busy'],
      [400, 'unavailable'],
    ] as const) {
      w.stub.next = status
      const id = await order('rasen ' + status)
      await w.drain()
      assert.deepEqual(await settled(id), ['failed', 0, 0, reason])
    }
  })
  await c.test('an unreadable answer costs what it used', async () => {
    w.stub.next = 'garbled'
    const id = await order('beet')
    await w.drain()
    assert.deepEqual(await settled(id), ['failed', 1, 0, 'unavailable'])
  })
  await c.test('a worker that died after sending is cleared up by the next one', async () => {
    const sent = w.stub.paid().length
    const id = await order('erde')
    // The intent is stored, then the worker is gone.
    await w.worker.process(async (tx) => {
      const lease = randomUUID()
      await tx.execute(sql`SELECT data.claim_discovery_task(${lease},${id}::uuid)`)
      const { rows } = await tx.execute(
        sql`SELECT data.supplier_send(${id}::uuid,${lease}::uuid,0,100,${w.stub.balance}) AS value`,
      )
      assert.equal(rows[0]?.value, 'ok')
    })
    await t.admin.query('UPDATE data.discovery_task SET lease_until=1 WHERE id=$1', [id])
    w.stub.balance -= 10
    await w.drain()
    assert.deepEqual(await settled(id), ['failed', 1, 0, 'lost_answer'])
    assert.equal(w.stub.paid().length, sent)
  })
  await c.test('nobody knows: the maximum stays reserved and nothing is asked again', async () => {
    const id = await order('torf')
    const send = w.stub.paid().length
    w.stub.next = 'vanish'
    await w.drain()
    assert.deepEqual(await settled(id), ['unresolved', 0, 2, 'lost_answer'])
    w.stub.silent = false
    assert.equal(w.stub.paid().length, send + 1)
  })
})

await test('limits, a short balance and a changed account stop the purchase before it leaves', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(seranking)
  const quoteFor = async (phrase: string) => w.data.quote(owner, a, w.request(await w.add([phrase])))
  w.stub.balance = 99
  const poor = await w.buy(await quoteFor('hochbeet'))
  await w.drain()
  assert.partialDeepStrictEqual((await w.task(poor.second))?.progress, { reason: 'balance' })
  assert.equal(w.stub.paid().length, 0)
  w.stub.balance = 5000

  // The account changes between consent and request.
  const late = await w.buy(await quoteFor('kompost'))
  const old = await quoteFor('rasen')
  const changed = {
    ...seranking,
    version: 1,
    settings: { ...seranking.settings, eurPer1000Units: '0.2' },
  }
  assert.ok((await w.settings.save(owner, changed)).ok)
  await w.drain()
  assert.partialDeepStrictEqual(await w.task(late.second), { state: 'failed', charged: 0 })
  assert.equal(w.stub.paid().length, 0)
  assert.equal(await code(() => w.data.confirm(owner, a, randomUUID(), w.consent(old))), 'conflict')

  // The limit of the account binds at admission.
  const tight = { ...changed, version: 2, settings: { ...changed.settings, dailyLimitCents: 1 } }
  assert.ok((await w.settings.save(owner, tight)).ok)
  const dear = await quoteFor('beet')
  assert.equal(
    await code(() => w.data.confirm(owner, a, randomUUID(), w.consent(dear))),
    'limit_reached',
  )
  assert.equal(w.stub.paid().length, 0)
})

await test('programs read the second supplier only once an agreement names their way in', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await using server = await agentServer(t)
  await w.connect(seranking)
  const [id] = await w.add(['hochbeet'])
  assert.ok(id)
  await w.buy(await w.data.quote(owner, a, w.request([id])))
  await w.drain()
  assert.equal((await w.rows()).get('hochbeet')?.value.volume, 900)
  const program = await server.connect('api')
  // What a program sees of the keyword: always the keyword, its figures only when they are released.
  const seen = async () => {
    const reply = await server.rest(program, 'GET', `/api/v1/sites/${a}/keywords/${id}`)
    assert.equal(reply.status, 200, reply.text)
    assert.ok(reply.text.includes('hochbeet'))
    return reply.text.includes('"volume":900')
  }
  assert.equal(await seen(), false)
  const { rows } = await t.admin.query<{ epoch: string; account: string }>(
    'SELECT i.epoch,m.account_hash AS account FROM app.installation i, data.supplier_metric m',
  )
  const { epoch, account } = rows[0] ?? assert.fail()
  const agreement = {
    ...{ epoch, channel: 'selfhost' as const, supplier: 'seranking' as const, reference: 'TEST-1' },
    ...{ products: ['keywordMetrics' as const], startsAt: Date.now() - 1000, endsAt: null },
  }
  // An agreement for another account or another use opens nothing.
  const other = { ...agreement, accountHash: '0'.repeat(64), uses: ['api' as const, 'mcp' as const] }
  await recordAgreement(t.admin, other, 'a'.repeat(64))
  await recordAgreement(t.admin, { ...other, accountHash: account, uses: ['report'] }, 'b'.repeat(64))
  assert.equal(await seen(), false)
  await recordAgreement(t.admin, { ...other, accountHash: account }, 'c'.repeat(64))
  assert.equal(await seen(), true)
})

await test('one supplier: the same quote and the same values as before', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo)
  const ids = await w.add(['hochbeet', 'kompost'])
  const quote = await w.data.quote(owner, a, w.request(ids))
  assert.partialDeepStrictEqual(quote, { supplier: 'dataforseo', second: null, blocked: null })
  assert.equal(quote.first?.keywords, 2)
  assert.deepEqual(new Set(Object.values(quote.counts)), new Set([0]))
  const done = await w.buy(quote)
  assert.equal(done.second, null)
  await w.deliver(quote, 0)
  await w.drain()
  assert.equal(w.stub.requests.length, 0)
  for (const reading of (await w.rows()).values()) assert.ok(!reading || !('supplier' in reading))
  assert.deepEqual((await w.data.list(owner, a)).items, [])
  // Nobody can name the second supplier without an account of it.
  assert.equal(
    await code(() => w.data.quote(owner, a, w.request(ids, { source: 'seranking' }))),
    'not_configured',
  )
})

await test('both have a value: the leading one is shown, whole and unmixed', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const ids = await w.add(['hochbeet'])
  const first = await w.data.quote(owner, a, w.request(ids))
  await w.buy(first)
  await w.deliver(first)
  await w.drain()
  // Asked on purpose, for a comparison.
  await w.buy(await w.data.quote(owner, a, w.request(ids, { source: 'seranking' })))
  await w.drain()
  const shown = async () => {
    const reading = (await w.rows()).get('hochbeet')
    return [reading?.source === 'provider' && reading.supplier, reading?.value.volume]
  }
  assert.deepEqual(await shown(), [undefined, 40])
  await w.sources.choose(owner, a, { kind: 'keywordMetrics', supplier: 'seranking' })
  assert.deepEqual(await shown(), ['seranking', 900])
  await w.sources.choose(owner, a, { kind: 'keywordMetrics', supplier: null })
  assert.deepEqual(await shown(), [undefined, 40])
})

await test('a chosen supplier counts for rows, order, totals and coverage', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const ids = await w.add(['beide', 'erster', 'zweiter'])
  // The first supplier knows two of them and the second one another two.
  const first = await w.data.quote(owner, a, w.request(ids.slice(0, 2)))
  await w.buy(first)
  await w.deliver(first)
  await w.drain()
  const [both, , last] = ids
  const at = Date.now() - 1000
  const rest = { competition: 40, cpc: null, intent: 'commercial', trend: [] }
  for (const [id, volume, difficulty] of [
    [both, 900, 20],
    [last, 300, 70],
  ])
    await t.admin.query(
      `INSERT INTO data.supplier_metric(workspace_id,keyword_id,supplier,observed_at,value,account_hash)
       VALUES($1,$2,'seranking',$3,$4,$5)`,
      [a, id, at, JSON.stringify({ volume, difficulty, ...rest }), 'a'.repeat(64)],
    )
  const read = async (supplier?: 'dataforseo' | 'seranking') => {
    const page = await library(w.orders.db, owner, a, {
      ...{ page: 1, order: 'volume', desc: true, size: 50, supplier },
    })
    const rows = page.items.map((row) => [row.phrase, row.metrics?.value.volume ?? null])
    return { rows, volume: page.summary?.volume, counted: page.summary?.volumeCount }
  }
  const second = await read('seranking')
  assert.deepEqual(second.rows, [
    ['beide', 900],
    ['zweiter', 300],
    ['erster', null],
  ])
  assert.deepEqual([second.volume, second.counted], [1200, 2])
  const own = await read('dataforseo')
  assert.equal(own.counted, 2)
  assert.deepEqual(own.rows.at(-1), ['zweiter', null])
  const all = await read()
  assert.equal(all.counted, 3)
  assert.equal(all.volume, own.volume! + 300)
  assert.deepEqual(all.rows[0], ['zweiter', 300])
})

// The first supplier refuses the task of an order.
function refusal(raw: string) {
  const reply = JSON.parse(raw) as { cost: number; tasks_error: number; tasks: object[] }
  const tasks = reply.tasks.map((row) => ({
    ...row,
    ...{ status_code: 40501, cost: 0, result: null, result_count: 0 },
  }))
  return JSON.stringify({ ...reply, cost: 0, tasks_error: 1, tasks })
}

// What the services write to their log while a test runs.
function capture(c: TestContext) {
  const lines: string[] = []
  c.mock.method(logOutput, 'write', (line: string) => {
    lines.push(line)
  })
  return () => lines.join('\n')
}
