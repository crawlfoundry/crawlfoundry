// More keywords and their volumes from the second supplier on a real database (supplier_ideas.sql):
// one supplier per purchase, the price before it, one candidate from both and one volume everywhere.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import type { DiscoveryQuote } from '@crawlfoundry/contracts/keyword-discovery'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  addReading,
  dataSourceService,
  discoveryRunner,
  importKeywords,
  keyword,
  keywordDiscoveryService,
  library,
} from '@crawlfoundry/core'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { rankingService } from '@crawlfoundry/core/rankings'
import { keywordDiscovery, type Principal } from '@crawlfoundry/database'
import { resolveScope } from '../../packages/core/src/access.ts'
import { recordAgreement } from '../../packages/database/src/purchase-channel.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { agentServer } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { setup } from '../setup.ts'
import { code, overview } from './keyword-discovery-fixture.ts'
import { at, iso, page, today } from './rankings-fixture.ts'

type System = Awaited<ReturnType<typeof setup>>
const seranking = {
  kind: 'seranking' as const,
  version: 0,
  settings: {
    eurPer1000Units: '0.18',
    dailyLimitCents: 10000,
    monthlyLimitCents: 10000,
  },
  secret: seRankingKey,
}
const dataforseo = {
  kind: 'dataforseo' as const,
  version: 0,
  settings: {
    ...{
      login: 'api@studio.example',
      eurPerUsd: '0.9',
      keywords: true,
      domainRows: null,
    },
    ...{
      linkRows: null,
      aiSearch: false,
      dailyLimitCents: 10000,
      monthlyLimitCents: 10000,
    },
  },
  secret: 'dataforseo-password-000000',
}
const idea = (phrase: string, volume: number | null) => ({
  ...{ keyword: phrase, volume, cpc: 1.2, competition: 0.41, difficulty: 35 },
  ...{ intents: ['C', 'I', 'L'], serp_features: [], history_trend: null },
})
const related = {
  kind: 'related' as const,
  modes: ['suggestions' as const],
  limit: 50,
}

async function world(t: System) {
  const { owner, a } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const stub = seRankingStub()
  stub.ideas = {
    Kaffeemaschine: [
      idea('Kaffeemaschine Test', 900),
      idea('kaffeemaschine leise', 700),
      idea('kaffeemaschine selten', null),
    ],
  }
  const first: ProviderRequest[] = []
  // What the first supplier finds for the same term.
  const found = ['kaffeemaschine test', 'kaffeemaschine kaufen']
  const send = {
    seranking: stub.send,
    dataforseo: (request: ProviderRequest) => {
      if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
      first.push(request)
      return Promise.resolve(overview(request, found))
    },
  }
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const settings = providerSettingsService(t.app, key, hub, stub.check)
  const worker = await t.worker()
  const workerHub = providerHub(worker, key)
  const runner = discoveryRunner(worker, {
    ...{
      profile: () => workerHub.profile(),
      autocomplete: () => undefined,
      send,
    },
    ...{
      meter: installationMeter(worker),
      supplier: workerHub.supplier,
      receiptDelays: [],
    },
  })
  const discovery = keywordDiscoveryService(t.app, {
    ...{ profile: () => hub.profile(), autocomplete: () => undefined, send },
    ...{ meter: installationMeter(t.app), channel: () => 'selfhost' as const },
  })
  const sources = dataSourceService(t.app)
  const drain = async () => {
    for (let i = 0; i < 20; i++) if (!(await runner.step())) return
    throw new Error('Tasks did not settle')
  }
  const confirm = (q: DiscoveryQuote, number = 1, who: Principal = owner, site = a) =>
    discovery.confirm(who, site, number, randomUUID(), {
      ...{
        id: q.id,
        maximumCents: q.maximumCents,
        priceVersion: q.priceVersion,
        confirmed: true,
      },
    })
  const orders = async (number = 1) => (await discovery.orders(owner, a, number)).orders
  return {
    ...{ stub, first, discovery, drain, confirm, orders },
    connect: async (...entries: (typeof seranking | typeof dataforseo)[]) => {
      for (const entry of entries) assert.ok((await settings.save(owner, entry)).ok, entry.kind)
      await hub.refresh()
      await workerHub.refresh()
    },
    start: async (site = a) => {
      const input = {
        seeds: ['Kaffeemaschine'],
        market: 'DE',
        language: 'de',
        groups: ['base'],
      }
      const run = await discovery.create(owner, site, input)
      await drain()
      return run
    },
    lead: (kind: 'keywordMetrics' | 'keywordDiscovery', supplier: 'seranking' | 'dataforseo') =>
      sources.choose(owner, a, { kind, supplier }),
    buy: async (raw: object = related, number = 1) => {
      const { id } = await confirm(await discovery.quote(owner, a, number, raw), number)
      await drain()
      return (await orders(number)).find((o) => o.id === id)!
    },
    candidates: async (who: Principal = owner, query: object = {}) =>
      new Map(
        (
          await discovery.candidates(who, a, 1, {
            page: 1,
            pageSize: 100,
            ...query,
          })
        ).rows.map((row) => [row.key, row]),
      ),
    add: async (phrases: string[]) =>
      (
        await importKeywords(t.app, owner, a, {
          ...{
            market: 'DE',
            language: 'de',
            location: null,
            engine: 'google',
            device: 'desktop',
          },
          ...{ source: 'manual', list: null, tracked: false, maximumCents: 0 },
          entries: phrases.map((phrase) => ({ phrase, topic: null })),
        })
      ).ids.map((id) => KeywordId.parse(id)),
    [Symbol.asyncDispose]: () => worker.close(),
  }
}
type World = Awaited<ReturnType<typeof world>>
const tasks = async (t: System) =>
  (
    await t.admin.query<{ kind: string }>("SELECT kind FROM data.discovery_task WHERE kind<>'collect'")
  ).rows.map((r) => r.kind)

await test('with one supplier a research buys and shows what it always did', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo)
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, related)
  assert.equal((await w.discovery.preview(owner, a, 1, related)).comparison, undefined)
  assert.equal(
    await code(() => w.discovery.preview(owner, a, 1, { ...related, supplier: 'seranking' })),
    'not_configured',
  )
  assert.ok(!('supplier' in quote))
  assert.ok(quote.externalUsd && quote.lines.every((l) => l.currency === 'USD'))
  const { id } = await w.confirm(quote)
  await w.drain()
  const [order] = await w.orders()
  assert.equal(order?.id, id)
  assert.equal(order.state, 'completed')
  assert.ok(!('supplier' in order) && !('reason' in order))
  assert.equal(w.first.length, 1)
  assert.equal(w.stub.requests.length, 0)
  assert.deepEqual(await tasks(t), ['related'])
  const row = (await w.candidates()).get('kaffeemaschine test')
  assert.equal(row?.metrics?.volume, 100)
  assert.ok(row.metrics.cpc && !('supplier' in row.metrics))
  assert.deepEqual(row.sources, ['related'])
  assert.ok(row.provenance.every((p) => !('supplier' in p)))
})

await test('both connected accounts can be queried separately without changing the leading one', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  await w.start()
  const original = await w.discovery.preview(owner, a, 1, related)
  assert.equal(original.comparison?.primary, 'dataforseo')
  const order = async (supplier: 'dataforseo' | 'seranking') => {
    const wish = { ...related, supplier }
    const preview = await w.discovery.preview(owner, a, 1, wish)
    assert.equal(preview.supplier ?? 'dataforseo', supplier)
    return w.discovery.quote(owner, a, 1, wish, preview.previewId)
  }
  const first = await order('dataforseo')
  const second = await order('seranking')
  await w.confirm(first)
  assert.equal(
    await code(() => w.confirm({ ...second, maximumCents: Cents.parse(second.maximumCents + 1) })),
    'conflict',
  )
  await w.drain()
  assert.equal((await w.orders()).find((o) => o.id === first.id)?.state, 'completed')
  await w.confirm(second)
  await w.drain()
  const same = (await w.candidates()).get('kaffeemaschine test')
  assert.deepEqual(
    same?.origins?.map((o) => o.supplier),
    ['dataforseo', 'seranking'],
  )
  assert.equal((await w.discovery.preview(owner, a, 1, related)).reused, 1)
  await w.buy({ ...related, modes: ['ideas'], supplier: 'seranking' })
  const questions = await w.discovery.preview(owner, a, 1, {
    ...related,
    modes: ['questions'],
    supplier: 'seranking',
  })
  assert.deepEqual([questions.reused, questions.purchased], [1, 0])
  assert.equal(w.stub.askedIdeas().filter(([name]) => name === 'questions').length, 1)
})

await test('the leading supplier delivers related keywords for the price shown before', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  await w.start()
  await w.lead('keywordDiscovery', 'seranking')
  const wish = { ...related, modes: ['related', 'suggestions', 'ideas'] }
  const preview = await w.discovery.preview(owner, a, 1, wish)
  // 3 requests with 50 keywords, 10 credits each, 0.18 EUR for 1,000 credits.
  assert.deepEqual(
    [preview.maximumCents, preview.purchased, preview.externalUsd, preview.payer, preview.supplier],
    [27, 150, null, 'operator', 'seranking'],
  )
  assert.deepEqual(
    preview.lines.map((l) => [l.id, l.quantity, l.unitPrice, l.currency]),
    ['relatedKeywords:row', 'keywordSuggestions:row', 'keywordIdeas:row'].map((id) => [
      ...[id, 50, '0.0018', 'EUR'],
    ]),
  )
  const order = await w.buy(wish)
  assert.deepEqual(w.stub.askedIdeas(), [
    ['related', 'de', 'Kaffeemaschine', 50],
    ['similar', 'de', 'Kaffeemaschine', 50],
    ['questions', 'de', 'Kaffeemaschine', 50],
  ])
  assert.equal(w.first.length, 0)
  assert.deepEqual(
    [order.kind, order.state, order.found, order.supplier, order.progress],
    ['related', 'completed', 3, 'seranking', { done: 3, total: 3 }],
  )
  // 90 credits left the balance, 1.62 cents.
  assert.deepEqual(order.chargedCents, 2)
  const receipt = await w.discovery.receipt(owner, a, 1, order.id)
  assert.deepEqual([receipt.kind, receipt.area], ['related', 'keyword_data'])
  assert.deepEqual((await w.discovery.list(owner, a)).runs[0]?.purchases, ['related'])

  const rows = await w.candidates()
  const row = rows.get('kaffeemaschine test')
  assert.equal(row?.metrics?.volume, 900)
  assert.deepEqual([row.metrics.supplier, row.metrics.cpc], ['seranking', null])
  assert.deepEqual(row.metrics.additionalIntents, ['informational', 'local'])
  assert.deepEqual(row.sources, ['related'])
  assert.deepEqual(
    row.provenance.map((p) => [p.source, p.seed, p.order, p.supplier]),
    row.provenance.map(() => ['related', 'Kaffeemaschine', order.id, 'seranking']),
  )
  assert.equal(rows.get('kaffeemaschine selten')?.metrics?.volume, null)
  assert.equal((await w.candidates(owner, { order: order.id })).size, 3)
  // The same again costs nothing. Another number of rows is a new purchase.
  const again = await w.discovery.quote(owner, a, 1, wish)
  assert.deepEqual([again.maximumCents, again.reused], [0, 1])
  assert.equal(w.stub.askedIdeas().length, 3)
})

await test('a lost answer is never asked for again', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect(dataforseo, seranking)
  await w.start()
  await w.lead('keywordDiscovery', 'seranking')
  w.stub.next = 'lose'
  const lost = await w.buy()
  assert.deepEqual([lost.state, lost.reason, lost.found], ['failed', 'lost_answer', 0])
  assert.equal(lost.chargedCents, 1)
  await w.drain()
  assert.equal(w.stub.askedIdeas().length, 1)
  // Not carried out: the balance stood still, so nothing is charged.
  w.stub.next = 'lose_unpaid'
  const unpaid = await w.buy()
  assert.deepEqual([unpaid.state, unpaid.reason, unpaid.chargedCents], ['failed', 'unavailable', 0])
  assert.equal(w.stub.askedIdeas().length, 2)
  // An unreadable answer is paid and nothing of it is shown.
  w.stub.next = 'garbled'
  const garbled = await w.buy()
  assert.deepEqual([garbled.state, garbled.found, garbled.chargedCents], ['failed', 0, 1])
  assert.equal((await w.candidates()).has('kaffeemaschine leise'), false)
  assert.equal((await t.admin.query('SELECT FROM data.supplier_idea')).rowCount, 0)
})

await test('a purchase belongs to one research of its own website', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a, b } = t.fixture
  await w.connect(dataforseo, seranking)
  await w.start()
  await w.start(b)
  await w.lead('keywordDiscovery', 'seranking')
  const quote = await w.discovery.quote(owner, a, 1, related)
  const rename = (run: string) =>
    t.admin.query(
      `UPDATE data.discovery_task SET plan=jsonb_set(plan,'{run}',to_jsonb($2::text)) WHERE id=$1`,
      [quote.id, run],
    )
  const runs = await t.admin.query<{ id: string; site: string }>(
    'SELECT id,workspace_id AS site FROM data.discovery_run',
  )
  const runIn = (site: string) => runs.rows.find((r) => r.site === site)!.id
  // Neither the service nor the database accepts the research of another website.
  await rename(runIn(b))
  assert.equal(await code(() => w.confirm(quote)), 'not_found')
  const direct = t.app.write(owner, async (tx) => {
    const { maximumCents, priceVersion } = quote
    const s = await resolveScope(tx, a, 'start')
    return keywordDiscovery.admit(tx, s, quote.id, randomUUID(), maximumCents, priceVersion)
  })
  assert.equal(await direct, 'conflict')
  await rename(runIn(a))
  // Two people with a price for the same keywords: only the first one buys.
  const other = await w.discovery.quote(owner, a, 1, related)
  await w.confirm(quote)
  assert.equal(await code(() => w.confirm(other)), 'conflict')
  // The research moves to another website before anything left: nothing is asked for.
  await rename(runIn(b))
  await w.drain()
  assert.equal(w.stub.askedIdeas().length, 0)
  assert.equal((await t.admin.query('SELECT FROM data.supplier_idea')).rowCount, 0)
  // Rows of the other website stay invisible.
  await rename(runIn(a))
  await w.buy()
  const rows = await w.discovery.candidates(owner, b, 1, {
    page: 1,
    pageSize: 100,
  })
  assert.ok(rows.rows.every((row) => row.metrics === null))
})

const bothSuppliers = async (w: World) => {
  await w.start()
  await w.buy()
  await w.lead('keywordDiscovery', 'seranking')
  await w.buy()
}
await test('a term from both suppliers is one candidate with the figures of one of them', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  await bothSuppliers(w)
  assert.deepEqual((await tasks(t)).sort(), ['related', 'supplier_ideas'])
  const named = async () => {
    const { rows, counts } = await w.discovery.candidates(owner, a, 1, {
      page: 1,
      pageSize: 100,
    })
    const same = rows.filter((row) => row.key === 'kaffeemaschine test')
    assert.equal(same.length, 1)
    assert.deepEqual(same[0]?.sources, ['related'])
    assert.equal(counts.sources.related, 4)
    const { volume, supplier, cpc } = same[0].metrics!
    return [volume, supplier, cpc === null]
  }
  // The first supplier leads the volumes, so its figures stay, whole.
  assert.deepEqual(await named(), [100, undefined, false])
  await w.lead('keywordMetrics', 'seranking')
  assert.deepEqual(await named(), [900, 'seranking', true])
  // What only one of them knows is shown whoever leads.
  const rows = await w.candidates()
  assert.equal(rows.get('kaffeemaschine kaufen')?.metrics?.volume, 200)
  assert.equal(rows.get('kaffeemaschine leise')?.metrics?.volume, 700)
})

// One measurement a day with the own website at this place.
async function measured(t: System, ids: KeywordId[], day: number, place: number) {
  const { owner, a } = t.fixture
  for (const id of ids)
    await addReading(t.app, owner, a, {
      id,
      reading: {
        ...{ kind: 'serp' as const, source: 'manual' as const, costCents: 0 as const },
        observedAt: at(day),
        value: {
          depth: 10,
          results: Array.from({ length: 10 }, (_, i) => ({
            ...{ absolute: i + 1, organic: i + 1, title: null },
            url: i + 1 === place ? page('kaffee') : `https://www.rival${i}.example/`,
          })),
        },
      },
    })
}

await test('visibility counts with the volume the table shows', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.connect(dataforseo, seranking)
  const [both, only] = await w.add(['kaffeemaschine test', 'kaffeemaschine leise'])
  assert.ok(both && only)
  const rankings = rankingService(t.app, exampleRates())
  const measure = (day: number) => measured(t, [both, only], day, 2)
  // Measured before anybody knew a volume: it is added later.
  await measure(today - 3)
  await bothSuppliers(w)
  const volumes = async () => {
    const period = { from: iso(today - 6), to: iso(today) }
    const table = await library(t.app, owner, a, {
      ...{ page: 1, order: 'phrase', desc: false, size: 50 },
    })
    const ranked = await rankings.table(owner, a, {
      period,
      filter: {},
      sort: 'volume',
      desc: true,
    })
    const points = await t.admin.query<{
      id: string
      day: number
      volume: number | null
    }>('SELECT keyword_id AS id,day,volume::int FROM data.rank_point WHERE workspace_id=$1', [a])
    return [both, only].map((id) => ({
      table: table.items.find((row) => row.id === id)?.metrics?.value.volume,
      ranking: ranked.items.find((row) => row.id === id)?.volume,
      newest: points.rows.filter((p) => p.id === id).sort((x, y) => y.day - x.day)[0]?.volume,
    }))
  }
  const same = (volume: number) => ({
    table: volume,
    ranking: volume,
    newest: volume,
  })
  assert.deepEqual(await volumes(), [same(100), same(700)])
  // Each volume names where it came from. The research keeps no supplier.
  const sources = async () => {
    const period = { from: iso(today - 6), to: iso(today) }
    const { items } = await rankings.table(owner, a, { period, filter: {} })
    return [both, only].map((id) => {
      const { volumeSource, cpc, cpcSource } = items.find((row) => row.id === id)!
      assert.ok(volumeSource && volumeSource.observedAt > at(today - 1))
      // The second supplier names no click price that rankings show.
      assert.equal(cpcSource === undefined, cpc === null)
      return [volumeSource.source, volumeSource.supplier]
    })
  }
  assert.deepEqual(await sources(), [
    ['research', undefined],
    ['provider', 'seranking'],
  ])
  // Another supplier leads: the next measurement counts with its volume, an older one stays.
  await w.lead('keywordMetrics', 'seranking')
  await measure(today - 1)
  assert.deepEqual(await volumes(), [same(900), same(700)])
  assert.deepEqual(await sources(), [
    ['provider', 'seranking'],
    ['provider', 'seranking'],
  ])
  const { entry, metricsHistory } = await keyword(t.app, owner, a, both)
  assert.partialDeepStrictEqual(entry.metrics, { source: 'provider', supplier: 'seranking' })
  assert.deepEqual(
    metricsHistory.map((r) => r.value.volume),
    [900],
  )
  const old = await t.admin.query<{ volume: number }>(
    'SELECT volume::int FROM data.rank_point WHERE keyword_id=$1 AND day=$2',
    [both, today - 3],
  )
  assert.equal(old.rows[0]?.volume, 100)
})

await test('programs see nothing of the second supplier before an agreement', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a } = t.fixture
  await w.connect(dataforseo, seranking)
  const added = await w.add(['kaffeemaschine leise'])
  await t.admin.query('UPDATE data.keyword SET tracked=true WHERE workspace_id=$1', [a])
  await measured(t, added, today - 3, 2)
  await measured(t, added, today - 1, 7)
  await w.start()
  await w.lead('keywordDiscovery', 'seranking')
  await w.lead('keywordMetrics', 'seranking')
  await w.buy()
  await using server = await agentServer(t)
  const program = await server.connect('api')
  const seen = async (path: string, all = false) => {
    const reply = await server.rest(
      program,
      'GET',
      `/api/v1/sites/${a}/${path}${all ? '?fields=all' : ''}`,
    )
    assert.equal(reply.status, 200, reply.text)
    return reply.text
  }
  const ideas = 'research-runs/1/keywords'
  for (const path of [ideas, 'keywords']) assert.ok(!(await seen(path)).includes('"volume":700'), path)
  for (const path of [ideas, 'keywords']) {
    const full = await seen(path, true)
    assert.ok(full.includes('"reason":"not_shared"'), path)
    assert.ok(!full.includes('"volume":700'), path)
    assert.ok(!full.includes('additionalIntents'), path)
    assert.ok(!full.includes('kaffeemaschine selten'), path)
    assert.ok(!(await seen(path)).includes('additionalIntents'), path)
  }
  // A figure that stays in the app does not leave its source behind either.
  for (const path of ['rankings/keywords', 'rankings/movers']) {
    const text = await seen(path)
    assert.ok(text.includes('kaffeemaschine leise') && !text.includes('volumeMeasured'), path)
  }
  // The term itself came from the purchase too.
  assert.ok(!(await seen(ideas)).includes('kaffeemaschine selten'))

  // A stored ranking does not name the supplier of its volume, so nothing counted with it leaves.
  const { rows: points } = await t.admin.query('SELECT DISTINCT volume::int FROM data.rank_point')
  assert.deepEqual(points, [{ volume: 700 }])
  const clicks = z.object({ estimatedClicks: z.number().nullable() })
  const counted = async () => {
    const read = async <T extends z.ZodType>(path: string, data: T) => {
      const reply = await server.rest(program, 'GET', `/api/v1/sites/${a}/rankings/${path}`)
      assert.equal(reply.status, 200, reply.text)
      const missing = z.array(z.object({ reason: z.string() })).parse(reply.body.missing)
      return {
        values: data.parse(reply.body.data),
        told: missing.some(({ reason }) => reason === 'not_shared'),
      }
    }
    const summary = await read(
      'summary',
      z.object({
        current: clicks.extend({ visibilityByVolume: z.number().nullable() }),
        demand: z.unknown(),
      }),
    )
    const timeline = await read('timeline', z.object({ points: z.array(clicks) }))
    const movers = await read(
      'movers?baseline=previous',
      z.object({ down: z.array(z.object({ volume: z.number().nullable() })) }),
    )
    const competitors = await read('competitors', z.object({ weightedByVolume: z.boolean() }))
    const { current, demand } = summary.values
    return {
      clicks: current.estimatedClicks !== null,
      byVolume: current.visibilityByVolume !== null,
      demand: demand !== null,
      days: timeline.values.points.some(({ estimatedClicks }) => estimatedClicks !== null),
      moved: movers.values.down.map(({ volume }) => volume),
      weighted: competitors.values.weightedByVolume,
      told: [summary.told, timeline.told, movers.told],
    }
  }
  assert.deepEqual(await counted(), {
    ...{ clicks: false, byVolume: false, demand: false, days: false },
    ...{ moved: [null], weighted: false, told: [true, true, true] },
  })

  const { rows } = await t.admin.query<{ epoch: string; account: string }>(
    'SELECT i.epoch,m.account_hash AS account FROM app.installation i, data.supplier_idea m LIMIT 1',
  )
  const { epoch, account } = rows[0] ?? assert.fail()
  const agreement = {
    ...{
      epoch,
      channel: 'selfhost' as const,
      supplier: 'seranking' as const,
      reference: 'TEST-1',
    },
    ...{
      accountHash: account,
      uses: ['api' as const],
      startsAt: Date.now() - 1000,
      endsAt: null,
    },
    products: ['keywordDiscovery' as const],
  }
  await recordAgreement(t.admin, agreement, 'a'.repeat(64))
  assert.ok((await seen(ideas)).includes('"volume":700'))
  for (const path of [ideas, 'keywords']) {
    assert.ok(!(await seen(path)).includes('additionalIntents'), path)
    assert.ok((await seen(path, true)).includes('"additionalIntents":["informational","local"]'), path)
  }
  assert.ok((await seen('keywords')).includes('"volume":700'))
  assert.deepEqual(await counted(), {
    ...{ clicks: true, byVolume: true, demand: true, days: true },
    ...{ moved: [700], weighted: true, told: [false, false, false] },
  })
})
