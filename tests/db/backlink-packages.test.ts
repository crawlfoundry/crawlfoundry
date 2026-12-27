import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { LinkPart } from '@crawlfoundry/contracts/data-suppliers'
import { purchaseService } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { linkUnits } from '../../packages/core/src/providers/link-supplies.ts'
import { agentServer, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { gardenAudit } from './content-fixture.ts'
import { exportRows } from './export-rows.ts'
import { playedSupplier } from './market-channel-fixture.ts'
import { buy, date, linking } from './market-lists-fixture.ts'

const domain = 'garten.example'
const referrer = 'magazin.example'
const basic = { delivery: 'purchase', total: 1 }

await test('packages reuse a fresh profile once and price just the expired lists', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const service = backlinkService(t.app, playedSupplier(t))
  const prices = async () => (await service.prices(owner, a, { domain })).packages ?? []
  const overview = async () => (await prices()).find((p) => p.id === 'overview')
  assert.equal((await overview())?.state, 'never')
  const rows = [
    { type: 'linkTotals', rows: [{ links: 10, domains: 3 }] },
    { type: 'linkHistory', rows: [{ date: '2024-01-31', links: 10, domains: 3 }] },
    { type: 'linkDays', rows: [{ date: date(2), links: 10, domains: 3 }] },
    { type: 'linkChanges', rows: [{ date: date(2), newLinks: 1, lostLinks: 2 }] },
  ]
  for (const report of rows)
    await buy(t, a, 'linkReport', report.type === 'linkDays' ? 1 : 0, { ...basic, report })
  assert.partialDeepStrictEqual(await overview(), { state: 'stale', selected: true, maximumCents: 5 })
  await buy(t, a, 'linkReport', 0, { ...basic, report: rows[2] })
  assert.partialDeepStrictEqual(await overview(), { state: 'fresh', selected: false, maximumCents: 0 })
  const wish = await service.packages(owner, a, { domain, packages: ['overview', 'overview', 'links'] })
  assert.equal(wish.lists.length, 10)
  assert.equal(wish.lists.filter((part) => part.lost).length, 1)
  assert.equal((await prices()).find((p) => p.id === 'links')?.maximumCents, 30)
  await assert.rejects(service.prices(other, a, { domain }), { code: 'not_found' })
  await assert.rejects(
    service.packages(owner, a, {
      domain: 'other.example',
      packages: ['competition'],
    }),
    { code: 'not_found' },
  )
  assert.deepEqual(
    LinkPart.options.map((part) => linkUnits(part, 100)),
    [100, 100, 100, 100, 110],
  )
})

await test('a referrer has stable pages, a separate domain count and a reason for missing rows', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const service = backlinkService(t.app)
  const query = {
    domain,
    span: 30,
    table: 'links',
    referrer,
    size: 10,
    sort: 'from',
    descending: false,
  } as const
  await buy(t, a, 'linkReport', 1, linking([{ domain: referrer, links: 19 }]))
  const first = await service.table(owner, a, query)
  assert.ok(first.table === 'links')
  assert.equal(first.referrer?.reason, 'no_links')
  const links = Array.from({ length: 12 }, (_, i) => ({
    from: 'https://' + (i === 11 ? 'keinmagazin.example' : 'de.magazin.example') + '/' + i,
    to: 'https://garten.example/',
    country: 'DE',
    anchor: null,
    follow: true,
    first: null,
    lost: null,
  }))
  await buy(t, a, 'marketLinks', 1, { ...basic, partial: true, total: 50, links })
  await buy(t, a, 'marketLinks', 0, {
    ...basic,
    lostOnly: true,
    links: [{ ...links[0], from: 'https://archiv.example/', lost: date(2) }],
  })
  const found = await service.table(owner, a, { ...query, page: 2 })
  assert.ok(found.table === 'links')
  assert.equal(found.total, 11)
  assert.deepEqual(found.referrer, {
    domain: referrer,
    date: date(1),
    reported: 19,
    saved: 11,
    fetched: null,
    positions: { unknown: 11 },
    missing: 8,
    reason: 'partial',
  })
  assert.deepEqual(
    found.rows.map((row) => [row.from, row.country]),
    [['https://de.magazin.example/10', 'DE']],
  )
  const lost = await service.table(owner, a, { domain, span: 30, table: 'links', filter: 'lost' })
  assert.equal(lost.total, 1)
  await assert.rejects(service.table(other, a, query), { code: 'not_found' })
})

await test('the backlink gap reads the same saved comparisons with both filters', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rivals = ['eins.example', 'zwei.example']
  for (const rival of rivals) {
    const rows = [
      { domain: referrer, links: 3, rank: 720 },
      { domain: 'klein.example', links: 1, rank: 100 },
      { domain: 'nur-' + rival, links: 4, rank: 810 },
    ]
    await buy(t, a, 'linkReport', 1, {
      ...basic,
      total: rows.length,
      report: { type: 'linkGap', rival, rows },
    })
  }
  const saved = await competitorInsightService(t.app).linkGaps(owner, a, {
    rivals,
    minRivals: 2,
    authority: { min: 50 },
  })
  assert.deepEqual(
    saved.rows.map((row) => row.domain),
    [referrer],
  )
  await using server = await agentServer(t)
  const mcp = await server.connect('mcp')
  const { body } = await server.call(mcp, 'backlinks_list', {
    site: a,
    view: 'gaps',
    rivals,
    minRivals: 2,
    authorityMin: 50,
  })
  assert.deepEqual((body.data as { items: unknown[] }).items, saved.rows)
})

await test('the profile projects two years and saved measurements without inventing values', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  const now = new Date()
  const rival = 'wettbewerb.example'
  await competitorPoolService(t.app).change(owner, a, { domain: rival, state: 'confirmed' })
  const history = Array.from({ length: 24 }, (_, i) => ({
    date: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 23 + i, 0))
      .toISOString()
      .slice(0, 10),
    domains: 2,
    links: i + 2,
    rank: 450,
  }))
  for (const report of [
    { type: 'linkHistory', rows: history },
    { type: 'linkTotals', rows: [{ links: 10, domains: 3, nofollowDomains: 2 }] },
    { type: 'anchors', rows: [{ anchor: 'Garten', links: 4, rank: 510, broken: 2 }] },
    { type: 'linkPages', rows: [{ url: 'https://garten.example/', links: 7, rank: 0 }] },
  ])
    await buy(t, a, 'linkReport', 0, { ...basic, total: report.rows.length, report })
  await buy(t, a, 'linkReport', 0, {
    ...basic,
    domain: rival,
    total: history.length,
    report: { type: 'linkHistory', rows: history },
  })
  const competition = await service.packages(owner, a, { domain, packages: ['competition'] })
  assert.deepEqual(
    competition.lists.map((p) => [p.part, p.domain, p.rival]),
    [
      ['link_history', rival, null],
      ['link_gap', domain, rival],
    ],
  )
  const view = await service.view(owner, a, { domain, span: 30 })
  assert.equal(view.totals?.nofollowDomains, 2)
  assert.equal(view.months?.points.length, 24)
  assert.equal(view.months?.points[0]?.links, 2)
  assert.equal(view.rivals[1]?.points.length, 24)
  assert.partialDeepStrictEqual(view.rivals[1]?.points[0], { links: 2, authority: 45 })
  const anchors = await service.table(owner, a, { domain, span: 30, table: 'anchors' })
  const pages = await service.table(owner, a, { domain, span: 30, table: 'pages' })
  assert.partialDeepStrictEqual(anchors.rows[0], { authority: 51, broken: 2 })
  assert.partialDeepStrictEqual(pages.rows[0], { authority: null, broken: null })
})

const exampleLink = {
  from: 'https://magazin.example/ratgeber',
  to: 'https://garten.example/rosen',
  anchor: 'Rosen',
  position: 'content',
  follow: true,
  first: null,
  lost: null,
}
const singles = { domain, span: 30, table: 'links', size: 10 } as const

await test('a broken inbound link suggests only a reachable page of this website', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  const links = ['rosen-pflege', 'alt', 'unbekannt'].map((name) => ({
    ...exampleLink,
    to: 'https://garten.example/archiv/' + name,
    status: 404,
  }))
  await buy(t, a, 'marketLinks', 0, { ...basic, total: links.length, links })
  const before = await service.table(owner, a, singles)
  assert.ok(before.rows.every((row) => !('redirectTo' in row)))
  await gardenAudit(t)
  await using server = await agentServer(t)
  const limited = await server.connect('api', { rights: without('audit', 'read') })
  let auditReads = 0
  const app: typeof t.app = {
    ...t.app,
    async read(actor, read) {
      const result = await t.app.read(actor, read)
      if (Array.isArray(result) && result.includes('https://garten.example/rosen-pflege')) auditReads++
      return result
    },
  }
  for (const table of ['pages', 'links'] as const) {
    const result = await backlinkService(app).table(owner, a, { ...singles, table })
    assert.ok(result.table === 'pages' || result.table === 'links')
    assert.equal(result.rows.length, 3)
    for (const row of result.rows) {
      const url = 'url' in row ? row.url : row.to
      const target = url.endsWith('/rosen-pflege') ? 'https://garten.example/rosen-pflege' : undefined
      assert.equal(row.redirectTo, target)
      if ('url' in row) assert.equal(row.broken, 1)
    }
    assert.equal(auditReads, 1)
    auditReads = 0
    if (table === 'pages') {
      // Export permission for pages belongs to the saved page report.
      const rows = links.map(({ to, status }) => ({ url: to, links: 1, status }))
      await buy(t, a, 'linkReport', 0, {
        ...basic,
        total: rows.length,
        report: { type: 'linkPages', rows },
      })
    }
    const saved = await exportRows({ ...t, app }, owner, a, 'backlinks.' + table, { domain, span: 30 })
    assert.equal(saved.length, links.length)
    assert.equal(auditReads, 0)
    const path = `/api/v1/sites/${a}/backlinks/${table}?domain=${domain}&fields=all`
    const denied = await server.rest(limited, 'GET', path)
    assert.equal(denied.status, 200, denied.text)
    assert.partialDeepStrictEqual(denied.body.missing, [
      { fields: ['items.redirectTo'], reason: 'no_right' },
    ])
    assert.ok(!JSON.stringify(denied.body.data).includes('redirectTo'))
  }
})

await test('exact anchors and destinations count every page and every placement', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  const links = Array.from({ length: 12 }, (_, i) => ({
    ...exampleLink,
    from: exampleLink.from + i,
    anchor: i === 11 ? 'Rosenpflege' : 'Rosen',
    to: exampleLink.to + (i === 10 ? 'pflege' : ''),
    position: i === 11 ? 'footer' : 'content',
  }))
  await buy(t, a, 'marketLinks', 0, { ...basic, total: links.length, links })
  for (const exact of [{ anchor: exampleLink.anchor }, { to: exampleLink.to }]) {
    const found = await service.table(owner, a, { ...singles, ...exact, page: 2 })
    assert.equal(found.total, 11)
    assert.equal(found.rows.length, 1)
  }
  const found = await service.table(owner, a, { ...singles, referrer })
  assert.ok(found.table === 'links')
  assert.deepEqual(found.referrer?.positions, { content: 11, footer: 1 })
})

await test('best links supplement the inventory without duplicate link entities', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  await buy(t, a, 'marketLinks', 0, { ...basic, partial: true, total: 50, links: [exampleLink] })
  await buy(t, a, 'marketLinks', 0, {
    ...basic,
    partial: true,
    linkScope: 'one_per_domain',
    total: 2,
    links: [exampleLink, { ...exampleLink, from: 'https://blog.example/artikel' }],
  })
  assert.equal((await service.table(owner, a, singles)).total, 2)
  assert.equal((await service.table(owner, a, { ...singles, referrer })).total, 1)
  const entities = await t.admin.query(
    "SELECT count(*)::int AS n FROM data.domain_entity WHERE kind='link' AND value->>'from'=$1",
    [exampleLink.from],
  )
  assert.deepEqual(entities.rows, [{ n: 1 }])
})

await test('a fresh single-domain purchase is reused only for that referrer', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = purchaseService(
    t.app,
    { keywordRates: undefined, marketSupplier: playedSupplier(t) },
    'https://app.example',
  )
  await buy(t, a, 'marketLinks', 0, { ...basic, linkScope: referrer, links: [exampleLink] })
  const offer = await service.previewBacklinks(owner, a, { domain, packages: ['links'], referrer })
  assert.equal(offer.maximumCents, 0)
  assert.equal(offer.reused.count, 1)
  assert.deepEqual(offer.orders, [])
  const prices = await backlinkService(t.app, playedSupplier(t)).prices(owner, a, { domain })
  assert.equal(prices.packages?.find((p) => p.id === 'links')?.maximumCents, 30)
})

await test('the links of each domain have a price of their own, and asking for it orders nothing', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const service = backlinkService(t.app, playedSupplier(t))
  await buy(t, a, 'marketLinks', 0, { ...basic, linkScope: referrer, links: [exampleLink] })
  const query = { domain, referrers: ['www.' + referrer, 'zweite.example', domain] }
  const { rows, canBuy } = await service.linkPrices(owner, a, query)
  assert.equal(canBuy, true)
  assert.deepEqual(
    rows.map((row) => [row.referrer, row.state, row.running, row.maximumCents]),
    [
      [referrer, 'fresh', false, 0],
      ['zweite.example', 'never', false, 5],
    ],
  )
  const orders = await t.admin.query('SELECT FROM jobs.market_order WHERE document_id IS NULL')
  assert.equal(orders.rowCount, 0)
  await assert.rejects(service.linkPrices(other, a, query), { code: 'not_found' })
  // Without a supplier there is nothing to offer.
  const bare = await backlinkService(t.app).linkPrices(owner, a, query)
  assert.deepEqual(
    bare.rows.map((row) => row.maximumCents),
    [null, null],
  )
})

await test('each package costs what the price list of the supplier says', async () => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  const service = backlinkService(
    t.app,
    productionSupplier.parse({
      provider: 'dataforseo',
      ...{ organizationId: org, workspaceId: a, customerId: customerA, grantId: randomUUID() },
      ...{ keepCopy: true, validUntil: Date.now() + 3600000, priceVersion: 1, dailyBudgetCents: 500 },
      ...{ eurPerUsd: '0.88', login: 'test@example.org', password: 'simulation-only' },
      ...{ domainSnapshot: { rows: 1000 }, marketLinks: { rows: 1000 } },
    }),
  )
  const rivals = ['eins.example', 'zwei.example', 'drei.example']
  for (const rival of rivals)
    await competitorPoolService(t.app).change(owner, a, { domain: rival, state: 'confirmed' })
  // Every request is rounded up on its own.
  const cents = (rows: number) => Math.ceil((0.024 + 0.000036 * rows) * 88)
  const months = cents(24)
  const list = cents(1000)
  assert.deepEqual([months, list], [3, 6])
  const { packages = [] } = await service.prices(owner, a, { domain })
  assert.deepEqual(
    packages.map((item) => [item.id, item.maximumCents, item.parts.map((part) => part.maximumCents)]),
    [
      ['overview', 18, [cents(1), cents(960), cents(960), months]],
      ['links', 36, [list, list, list, list, list, list]],
      ['competition', 27, rivals.flatMap(() => [months, list])],
    ],
  )
})
