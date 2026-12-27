import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DomainPart } from '@crawlfoundry/contracts/data-suppliers'
import { discoveryRunner } from '@crawlfoundry/core'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { domainProfileService, supplierDomainService } from '@crawlfoundry/core/domain-profile'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { readDomain } from '../../packages/core/src/providers/domain-supplies.ts'
import { rankedKeyword, rivalDomain, seRankingKey, seRankingStub } from '../seranking.ts'
import { setup } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'

const target = { domain: 'garten.example', market: 'GB' } as const
const profile = { domain: target.domain, group: 'keywords' } as const
const request = { ...target, parts: DomainPart.options }

async function world(t: Awaited<ReturnType<typeof setup>>) {
  const { owner, a } = t.fixture
  const stub = seRankingStub()
  const key = randomBytes(32)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const settings = providerSettingsService(t.app, key, providerHub(t.app, key), stub.check)
  const saved = await settings.save(owner, {
    kind: 'seranking',
    version: 0,
    settings: { eurPer1000Units: '0.18', dailyLimitCents: 10000, monthlyLimitCents: 10000 },
    secret: seRankingKey,
  })
  assert.ok(saved.ok)
  const worker = await t.worker()
  const hub = providerHub(worker, key)
  await hub.refresh()
  const runner = discoveryRunner(worker, {
    profile: () => hub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    supplier: hub.supplier,
    receiptDelays: [],
    send: { seranking: (r) => stub.send(r) },
  })
  const orders = supplierDomainService(t.app)
  const insights = domainInsightService(t.app)
  async function buy(parts: DomainPart[]) {
    const quote = await orders.quote(owner, a, { ...target, parts })
    assert.ok(quote.second)
    const { id, priceVersion, maximumCents } = quote.second
    const consent = { id, priceVersion, maximumCents, confirmed: true }
    const idem = randomUUID()
    await orders.confirm(owner, a, idem, consent)
    assert.deepEqual(await orders.confirm(owner, a, idem, consent), { id })
    assert.ok(await runner.step(id))
    assert.equal(await runner.step(id), false)
    const order = (await orders.list(owner, a)).items.find((item) => item.id === id)
    assert.ok(order)
    assert.ok(order.chargedCents !== null && order.chargedCents <= maximumCents)
    return order
  }
  return { orders, insights, stub, buy, [Symbol.asyncDispose]: () => worker.close() }
}

await test('one supplier leaves the domain profile byte for byte unchanged', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const settings = providerSettingsService(t.app, key, providerHub(t.app, key), seRankingStub().check)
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
  const actual = await domainProfileService(t.app).latest(owner, a, profile)
  assert.equal(
    JSON.stringify(actual),
    JSON.stringify({ workspaceId: a, domain: target.domain, figures: [] }),
  )
})

await test('four separate receipts, a continuous calendar and a customer-wide profile', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, c, owner, reader, other, org, customerA } = t.fixture
  const sibling = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'shop.example')",
    [sibling, org, customerA],
  )
  const quote = await w.orders.quote(owner, a, request)
  assert.deepEqual(
    quote.parts,
    request.parts.map((part) => ({ part, units: 100 })),
  )
  assert.partialDeepStrictEqual(quote.second, { units: 400, maximumCents: 8 })
  assert.equal(quote.remainingCents, 5000)
  assert.ok(quote.second)
  const { id, priceVersion } = quote.second
  const consent = { id, priceVersion, maximumCents: 8, confirmed: true }
  assert.equal(
    await code(() =>
      w.orders.confirm(owner, a, randomUUID(), {
        ...consent,
        maximumCents: 7,
      }),
    ),
    'conflict',
  )
  assert.equal(await code(() => w.orders.confirm(other, c, randomUUID(), consent)), 'not_found')
  assert.equal(await code(() => w.orders.quote(reader, a, request)), 'forbidden')
  assert.equal(w.stub.paid().length, 0)
  const order = await w.buy(request.parts)
  assert.partialDeepStrictEqual(order, { state: 'completed', delivered: 4, chargedCents: 8 })
  assert.equal(w.stub.paid().length, 4)
  assert.ok(w.stub.paid().every((r) => new URL(r.url).searchParams.get('source') === 'uk'))
  assert.equal(w.stub.requests.length, 12)
  const data = await w.insights.supplied(reader, a, target)
  assert.deepEqual(data.keywords?.value, [
    {
      ...{ keyword: 'garden', position: 4, previousPosition: 6, newlyRanked: false },
      ...{ url: 'https://garten.example/shop', volume: 22400, difficulty: 59, traffic: 836 },
      cpc: { minor: 64, currency: 'USD' },
    },
  ])
  assert.equal(data.keywords.skipped, 0)
  assert.deepEqual(data.competitors?.value, [
    { domain: 'other.example', commonKeywords: 1076, traffic: 291 },
  ])
  assert.ok(!JSON.stringify(data).includes('price'))
  assert.deepEqual(
    data.history?.value.map((r) => r.month),
    ['2025-11-01', '2025-12-01', '2026-01-01'],
  )
  assert.deepEqual(data.history?.value[1], {
    month: '2025-12-01',
    traffic: null,
    keywords: null,
    missing: 'unavailable',
  })
  assert.deepEqual(await w.insights.supplied(owner, sibling, target), data)
  assert.equal((await w.orders.quote(owner, sibling, request)).second, null)
  assert.equal(await code(() => w.orders.confirm(owner, a, randomUUID(), consent)), 'conflict')
  const latest = domainProfileService(t.app)
  const check = { kind: 'suppliedKeywords', ...target, observedAt: data.keywords.observedAt } as const
  assert.ok((await latest.exportDecision(reader, a, check)).allowed)
  assert.equal((await latest.exportDecision(owner, b, check)).allowed, false)
  assert.equal((await latest.exportDecision(owner, a, { ...check, observedAt: 1 })).allowed, false)
  const shared = await latest.latest(owner, sibling, profile)
  assert.deepEqual(shared.figures, [])
  assert.deepEqual(shared.second, {
    supplier: 'seranking',
    market: 'GB',
    observedAt: data.overview?.observedAt,
    overview: { organic: { keywords: 21, traffic: 203 }, paid: { keywords: 2, traffic: 12 } },
  })
  for (const [actor, site] of [
    [owner, b],
    [other, c],
  ] as const) {
    assert.equal((await w.insights.supplied(actor, site, target)).overview, null)
    assert.equal((await latest.latest(actor, site, profile)).second, undefined)
  }
  assert.equal(await code(() => w.insights.supplied(other, a, target)), 'not_found')
  assert.equal((await w.insights.supplied(owner, a, { ...target, market: 'DE' })).overview, null)
})

await test('244 means a site too large, with no charge', async () => {
  await using t = await setup()
  await using w = await world(t)
  w.stub.next = 244
  assert.partialDeepStrictEqual(await w.buy(['overview']), {
    state: 'failed',
    delivered: 0,
    chargedCents: 0,
    reason: 'too_large',
  })
  assert.equal(w.stub.balance, 5000)
  // Status 244 is a success to HTTP. If the balance shows a price, that price is charged.
  const send = w.stub.send
  w.stub.send = (r) => {
    if (new URL(r.url).pathname.startsWith('/v1/domain/')) w.stub.balance -= 100
    return send(r)
  }
  w.stub.next = 244
  assert.partialDeepStrictEqual(await w.buy(['overview']), {
    state: 'failed',
    chargedCents: 2,
    reason: 'too_large',
  })
})

await test('a paid list keeps every readable row and stores how many were left out', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const answers: Record<string, unknown> = {
    keywords: [
      ...Array.from({ length: 997 }, (_, i) => ({ ...rankedKeyword, keyword: 'garden ' + i })),
      { keyword: 'bare', position: 9 },
      { ...rankedKeyword, keyword: 'new', prev_pos: null, volume: 'many', url: 'garten', cpc: -1 },
      { ...rankedKeyword, position: undefined },
      { ...rankedKeyword, keyword: 'beyond the limit' },
    ],
    competitors: [{ ...rivalDomain, traffic_sum: null }, { ...rivalDomain, domain: 'no domain' }, 7],
    history: [
      { year: 2026, month: 1, keywords_count: 5, traffic_sum: 9 },
      { year: 2026, month: 1, keywords_count: 6, traffic_sum: 9 },
      { year: 2026, month: 13, keywords_count: 5, traffic_sum: 9 },
    ],
  }
  const send = w.stub.send
  w.stub.send = async (r) => {
    const raw = await send(r)
    const answer = answers[new URL(r.url).pathname.split('/').at(-1) ?? '']
    return answer ? JSON.stringify(answer) : raw
  }
  assert.partialDeepStrictEqual(await w.buy(['keywords', 'competitors', 'history']), {
    state: 'completed',
    delivered: 3,
    chargedCents: 6,
  })
  const data = await w.insights.supplied(owner, a, target)
  assert.equal(data.keywords?.value.length, 999)
  assert.equal(data.keywords.skipped, 1)
  const unknown = { url: null, volume: null, cpc: null }
  assert.deepEqual(data.keywords.value.slice(-2), [
    {
      ...{ keyword: 'bare', position: 9, previousPosition: null, newlyRanked: null },
      ...{ ...unknown, difficulty: null, traffic: null },
    },
    {
      ...{ keyword: 'new', position: 4, previousPosition: null, newlyRanked: true },
      ...{ ...unknown, difficulty: 59, traffic: 836 },
    },
  ])
  assert.partialDeepStrictEqual(data.competitors, {
    skipped: 2,
    value: [{ domain: 'other.example', commonKeywords: 1076, traffic: null }],
  })
  assert.partialDeepStrictEqual(data.history, {
    skipped: 2,
    value: [{ month: '2026-01-01', keywords: 5, traffic: 9 }],
  })
})

await test('a full list and a missing paid part are readable', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...rankedKeyword, keyword: 'garden ' + i }))
  const full = readDomain('keywords', { state: 'answered', raw: JSON.stringify(rows) })
  assert.ok(full && Array.isArray(full.value))
  assert.deepEqual([full.value.length, full.skipped], [1000, 0])
  const raw = JSON.stringify({ organic: { keywords_count: 3, traffic_sum: 4 } })
  assert.deepEqual(readDomain('overview', { state: 'answered', raw }), {
    value: { organic: { keywords: 3, traffic: 4 }, paid: null },
    skipped: 0,
  })
  assert.deepEqual(readDomain('keywords', { state: 'answered', raw: '[]' }), { value: [], skipped: 0 })
})

for (const next of [429, 'lose_unpaid', 'lose'] as const) {
  await test('second of three requests fails once: ' + next, async () => {
    await using t = await setup()
    await using w = await world(t)
    const { owner, a } = t.fixture
    const send = w.stub.send
    w.stub.send = (r) => {
      if (new URL(r.url).pathname === '/v1/domain/keywords') w.stub.next = next
      return send(r)
    }
    const order = await w.buy(['overview', 'keywords', 'history'])
    assert.partialDeepStrictEqual(order, {
      state: 'partial',
      asked: 2,
      delivered: 1,
      chargedCents: next === 'lose' ? 4 : 2,
      reason: next === 429 ? 'busy' : next === 'lose' ? 'lost_answer' : 'unavailable',
    })
    assert.equal(w.stub.paid().length, 2)
    const data = await w.insights.supplied(owner, a, target)
    assert.ok(data.overview)
    assert.equal(data.history, null)
    assert.equal(data.keywords, null)
    assert.equal(data.missing.keywords, 'unavailable')
  })
}

await test('missing required fields and oversized answers are unreadable', () => {
  for (const part of DomainPart.options)
    assert.equal(readDomain(part, { state: 'answered', raw: part === 'overview' ? '{}' : '[{}]' }), null)
  assert.equal(
    readDomain('keywords', { state: 'answered', raw: '[]' + ' '.repeat(8 * 1024 * 1024) }),
    null,
  )
})
