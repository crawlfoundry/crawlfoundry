// Monthly histories and the purchase lock of the domain profile (domain_months.sql,
// docs/adr/0011-domain-profile.md): a stale history only buys the missing months,
// readers see the series composed from every observation, and confirming a
// purchase never pays twice for the customer, also on refresh.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { market, marketReceipt, marketSupplier } from './market-channel-fixture.ts'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { buyMarket, quoteMarket } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { freshTerms } from '../../packages/core/src/market-plan.ts'
import { marketPrice } from '../../packages/core/src/providers/dataforseo-config.ts'
import { setup, type TestSystem } from '../setup.ts'

const today = new Date().toISOString().slice(0, 10)
// The end of the month `back` months before the current one (1 = last completed month).
const monthEnd = (back: number) => {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back + 1, 0))
    .toISOString()
    .slice(0, 10)
}
const monthStart = (back: number) => monthEnd(back).slice(0, 8) + '01'

async function save(t: TestSystem, workspace: string, kind: string, date: string, body: object) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [
      workspace,
      id,
      kind,
      JSON.stringify({
        kind,
        date,
        market,
        partial: false,
        source: 'Fixture',
        delivery: 'purchase',
        ...body,
      }),
      randomUUID().replaceAll('-', '').repeat(2),
      Date.parse(date + 'T12:00:00Z'),
    ],
  )
  await marketReceipt(t, workspace, id)
  return id
}
const linkHistory = (domain: string, months: [number, number][]) => ({
  domain,
  report: {
    type: 'linkHistory',
    rows: months.map(([back, links]) => ({
      date: monthEnd(back),
      links,
      domains: Math.floor(links / 10),
    })),
  },
})
const domainHistory = (domain: string, months: [number, number][]) => ({
  domain,
  report: {
    type: 'history',
    rows: months.map(([back, keywords]) => ({ month: monthStart(back), organic: { keywords } })),
  },
})
const selection = (kind: 'domainSnapshot' | 'marketLinks', domain: string) =>
  MarketSelection.parse({ kind, domain, from: today, to: today, page: 1, market })
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('monthly histories buy missing months and purchases never pay twice', async (suite) => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  const a2 = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,'garten-shop.example')`,
    [a2, org, customerA],
  )
  for (const site of [a, a2])
    await t.admin.query(
      "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'cents','daily',500)",
      [site],
    )
  await t.admin.query('UPDATE app.customer SET name=id::text WHERE organization_id=$1', [org])
  const config = marketSupplier(t, a)
  const config2 = marketSupplier(t, a2)
  const profile = domainProfileService(t.app)

  await suite.test(
    'optional keyword modules have their own ceilings outside the regular total',
    async () => {
      const preview = domainProfileService(t.app, config)
      const request = { domain: 'ads.example', group: 'keywords' as const, market }
      const { items } = await preview.prices(owner, a, request)
      const status = await preview.status(owner, a, request)
      const rows = config.domainSnapshot!.rows
      const { maximumCents } = marketPrice(
        'domainSnapshot',
        rows,
        config.dataforseo!.eurPerUsd,
        undefined,
        'connect',
      )
      const connect = {
        ...config,
        wallet: { channel: 'connect' as const, scope: 'a'.repeat(64) },
        domainSnapshot: { rows, maximumCents },
        marketLinks: undefined,
      }
      const choice = { selection: selection('domainSnapshot', request.domain), refresh: true }
      assert.throws(() => freshTerms({ ...choice, report: { type: 'lostKeywords' } }, connect), {
        code: 'not_configured',
      })
      const connected = await domainProfileService(t.app, connect).status(owner, a, request)
      assert.partialDeepStrictEqual(
        connected.modules.find((m) => m.module === 'lostKeywords'),
        {
          state: 'missing',
          reason: 'not_configured',
          price: null,
        },
      )
      assert.ok(connected.modules.find((m) => m.module === 'ranked')?.price)
      const extras = ['paid', 'lostKeywords']
      for (const module of extras) {
        const row = items.find((item) => item.module === module)
        assert.ok(row && row.maximumCents > 0)
        assert.deepEqual(status.modules.find((item) => item.module === module)?.price, {
          rows: row.rows,
          maximumCents: row.maximumCents,
        })
      }
      assert.equal(
        status.dueCents,
        items
          .filter((item) => !extras.includes(item.module))
          .reduce((sum, item) => sum + item.maximumCents, 0),
      )
      assert.deepEqual((await preview.prices(t.fixture.reader, a, request)).items, [])
      await assert.rejects(preview.prices(t.fixture.other, a, request), { code: 'not_found' })
    },
  )

  await suite.test('a stale history buys only the months after the stored ones', async () => {
    // Another website of the customer bought eleven months up to three months ago.
    const months = Array.from({ length: 11 }, (_, i) => [13 - i, 1000 + i] as [number, number])
    await save(t, a2, 'linkReport', monthStart(1), linkHistory('links.example', months))
    const quote = (domain: string, rows?: number) =>
      quoteMarket(
        t.app,
        owner,
        a,
        {
          selection: selection('marketLinks', domain),
          refresh: true,
          report: { type: 'linkHistory' },
          ...(rows !== undefined && { rows }),
        },
        config,
      )
    const missing = await quote('links.example')
    assert.equal(missing.rows, 2)
    const preview = domainProfileService(t.app, config)
    const request = { domain: 'links.example', group: 'backlinks' as const, market }
    const profilePrice = (await preview.prices(owner, a, request)).items.find(
      (m) => m.module === 'linkHistory',
    )
    const status = (await preview.status(owner, a, request)).modules.find(
      (m) => m.module === 'linkHistory',
    )
    assert.deepEqual(status?.price, { rows: missing.rows, maximumCents: missing.maximumCents })
    assert.deepEqual(profilePrice, { module: 'linkHistory', ...status?.price })
    assert.equal(missing.pricing?.externalUsd, '0.024072')
    assert.equal(missing.maximumCents, 3)
    // Without stored months, or with a window reaching further back, the whole window.
    assert.equal((await quote('fresh-links.example')).rows, 12)
    assert.equal((await quote('links.example', 24)).rows, 24)

    // The purchase of today delivers the two months and renews an older one.
    await save(
      t,
      a,
      'linkReport',
      today,
      linkHistory('links.example', [
        [3, 5000],
        [2, 1200],
        [1, 1300],
      ]),
    )
    const read = await profile.modules(owner, a, {
      domains: ['links.example'],
      group: 'backlinks',
      market,
    })
    const rows = (read.documents[0]?.body.report as { rows: { date: string; links: number }[] }).rows
    assert.equal(rows.length, 13)
    assert.deepEqual(rows.slice(-3), [
      { date: monthEnd(3), links: 5000, domains: 500 },
      { date: monthEnd(2), links: 1200, domains: 120 },
      { date: monthEnd(1), links: 1300, domains: 130 },
    ])
    assert.equal(rows[0]?.date, monthEnd(13))
    // Every month is known now: a refresh renews only the newest one.
    assert.equal((await quote('links.example')).rows, 1)
  })

  await suite.test('the search history composes per market and keeps segments', async () => {
    await save(
      t,
      a,
      'domainReport',
      monthStart(1),
      domainHistory('rank.example', [
        [3, 10],
        [2, 20],
      ]),
    )
    await save(t, a2, 'domainReport', today, domainHistory('rank.example', [[1, 30]]))
    const read = await profile.modules(owner, a, {
      domains: ['rank.example'],
      group: 'keywords',
      market,
    })
    const history = read.documents.find((d) => (d.body.report as { type: string }).type === 'history')
    assert.deepEqual((history?.body.report as { rows: unknown[] }).rows, [
      { month: monthStart(3), organic: { keywords: 10 } },
      { month: monthStart(2), organic: { keywords: 20 } },
      { month: monthStart(1), organic: { keywords: 30 } },
    ])
    const quote = await quoteMarket(
      t.app,
      owner,
      a,
      {
        selection: selection('domainSnapshot', 'rank.example'),
        refresh: false,
        report: { type: 'history' },
        rows: 3,
      },
      config,
    )
    assert.equal(quote.rows, 1)

    const request = {
      selection: selection('domainSnapshot', 'fresh-rank.example'),
      refresh: true,
      report: { type: 'history' as const },
    }
    await assert.rejects(quoteMarket(t.app, t.fixture.other, a, request, config), { code: 'not_found' })
    const full = await quoteMarket(t.app, owner, a, request, config)
    assert.deepEqual([full.rows, full.pricing?.externalUsd, full.maximumCents], [18, '0.1416', 14])
    assert.equal(
      await code(() =>
        buyMarket(
          t.app,
          owner,
          a,
          {
            id: full.id,
            priceVersion: full.priceVersion,
            maximumCents: 13,
            externalUsd: '0.1344',
            confirmed: true,
          },
          config,
        ),
      ),
      'conflict',
    )
    const months = Array.from({ length: 18 }, (_, i): [number, number] => [18 - i, i + 1])
    await save(t, a, 'domainReport', today, domainHistory('fresh-rank.example', months))
    const stored = await profile.modules(owner, a, {
      domains: ['fresh-rank.example'],
      group: 'keywords',
      market,
    })
    const series = stored.documents.find((d) => (d.body.report as { type: string }).type === 'history')
    assert.deepEqual(series?.body.report, domainHistory('fresh-rank.example', months).report)
    assert.equal((await quoteMarket(t.app, owner, a, request, config)).rows, 1)
  })

  await suite.test('an open order of another website blocks the second purchase', async () => {
    const request = { selection: selection('domainSnapshot', 'shop.example'), refresh: true }
    const first = await quoteMarket(t.app, owner, a, request, config)
    const second = await quoteMarket(t.app, owner, a2, request, config2)
    const confirm = (q: typeof first) => ({
      id: q.id,
      priceVersion: q.priceVersion,
      maximumCents: q.maximumCents,
      confirmed: true as const,
      externalUsd: q.pricing?.externalUsd,
    })
    await buyMarket(t.app, owner, a, confirm(first), config)
    assert.equal(await code(() => buyMarket(t.app, owner, a2, confirm(second), config2)), 'conflict')
    const orders = await t.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM jobs.market_order WHERE state='queued' AND plan#>>'{selection,domain}'='shop.example'",
    )
    assert.equal(orders.rows[0]?.n, 1)
  })

  await suite.test('a refresh reuses a copy bought today on another website', async () => {
    const request = { selection: selection('domainSnapshot', 'today.example'), refresh: true }
    const late = await quoteMarket(t.app, owner, a2, request, config2)
    assert.ok(late.maximumCents > 0)
    const rows = [{ phrase: 'rose', organic: [{ position: 3, url: 'https://today.example/rose' }] }]
    const doc = await save(t, a, 'domainSnapshot', today, {
      domain: 'today.example',
      origin: 'snapshot',
      depth: 100,
      total: 1,
      rows,
    })
    const confirm = {
      id: late.id,
      priceVersion: late.priceVersion,
      maximumCents: late.maximumCents,
      confirmed: true as const,
      externalUsd: late.pricing?.externalUsd,
    }
    assert.equal(await code(() => buyMarket(t.app, owner, a2, confirm, config2)), 'conflict')
    const again = await quoteMarket(t.app, owner, a2, request, config2)
    assert.equal(again.documentId, doc)
    assert.equal(again.maximumCents, 0)
  })
})
