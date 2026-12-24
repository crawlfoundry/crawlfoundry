// Market data and purchases saved under the www name of a website before both names were
// joined: they are found, reused and never bought a second time (market-domain.ts).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { SaveDocument } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import {
  browseDocuments,
  buyMarket,
  marketSeriesService,
  quoteMarket,
  storeDocument,
} from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { marketSeries } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { terms } from '../../packages/core/src/market-plan.ts'
import { setup } from '../setup.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'

const bare = 'garden.example'
const www = 'www.garden.example'
const today = new Date().toISOString().slice(0, 10)
const selection = (domain: string, kind: 'domainSnapshot' | 'marketLinks' = 'domainSnapshot') =>
  MarketSelection.parse({ kind, domain, from: today, to: today, page: 1, market })
const info = { date: today, market, origin: 'snapshot', partial: false, source: 'Test' } as const
const imported = (body: SaveDocument['body']): SaveDocument => ({
  id: randomUUID() as SaveDocument['id'],
  version: null,
  title: 'Import',
  maximumCents: 0,
  body,
})
const words = (domain: string, phrase = 'roses') =>
  imported({
    ...info,
    kind: 'domainSnapshot',
    domain,
    depth: 100,
    rows: [{ phrase, organic: [{ position: 12, url: 'https://garden.example/roses/' }] }],
  })
await test('data saved under the www name is found and reused under both names', async () => {
  await using t = await setup()
  const { a, b, c, owner, other } = t.fixture
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [a, www])
  const config = marketSupplier(t, a)
  const profile = domainProfileService(t.app, config)

  // The own website keeps its full name in an import, whatever name the person typed.
  const saved = await storeDocument(t.app, owner, a, words(bare))
  assert.equal(saved.body.kind === 'domainSnapshot' && saved.body.domain, www)
  const rival = await storeDocument(t.app, owner, a, words('www.rival.example'))
  assert.equal(rival.body.kind === 'domainSnapshot' && rival.body.domain, 'rival.example')
  await storeDocument(
    t.app,
    owner,
    a,
    imported({ ...info, kind: 'marketLinks', domain: www, links: [], total: 0 }),
  )

  for (const domain of [bare, www]) {
    const list = await browseDocuments(t.app, owner, a, { kind: 'domainSnapshot', domain, page: 1 })
    assert.deepEqual([list.total, list.items[0]?.id], [1, saved.id])
    const query = { domain, group: 'keywords', market } as const
    const ranked = (await profile.status(owner, a, query)).modules.find((m) => m.module === 'ranked')
    assert.deepEqual([ranked?.state, ranked?.fresh, ranked?.price], ['ready', true, null])
    const { documents } = await profile.modules(owner, a, {
      domains: [domain],
      group: 'keywords',
      market,
    })
    assert.deepEqual([documents.length, documents[0]?.body.domain], [1, bare])
    const rows = await profile.entities(owner, a, { domain, kind: 'keyword', page: 1, pageSize: 20 })
    assert.deepEqual([rows.total, rows.rows[0]?.key], [1, 'roses'])
    // Nothing is charged for it again, and no offer for the www name stays behind.
    const request = { selection: selection(domain), refresh: false }
    const quote = await quoteMarket(t.app, owner, a, request, config)
    assert.deepEqual([quote.domain, quote.documentId, quote.maximumCents], [bare, saved.id, 0])
    const report = { type: 'totals' } as const
    const priced = await quoteMarket(t.app, owner, a, { ...request, report }, config)
    assert.ok(priced.maximumCents > 0)
  }
  const offers = await t.admin.query<{ domain: string }>(
    "SELECT DISTINCT plan#>>'{selection,domain}' AS domain FROM jobs.market_order WHERE state='quoted'",
  )
  assert.deepEqual(offers.rows, [{ domain: bare }])

  // Agents read the profile of the own website by its full name.
  const evidence = await t.admin.query<{ profile: { domain: string } | null }>(
    "SELECT data.evidence_domain($1,50)->'profile' AS profile",
    [a],
  )
  assert.equal(evidence.rows[0]?.profile?.domain, www)

  // The check list opens the entry it shows and deletes it under either name.
  const backlinks = backlinkService(t.app, config)
  const { checks } = await backlinks.checks(owner, a)
  assert.deepEqual(
    checks.map(({ domain, own }) => [domain, own]),
    [[bare, true]],
  )
  assert.ok((await backlinks.view(owner, a, { domain: bare, span: 30 })).modules.links)
  assert.equal((await backlinks.removeCheck(owner, a, { domain: bare, date: today })).removed, 1)

  // A list in both names shows the current one, and other clients see neither.
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT workspace_id,$2,kind,title,jsonb_set(jsonb_set(body,'{domain}',to_jsonb($3::text)),
       '{rows,0,phrase}','"tulips"'),$4,created_at,updated_at FROM data.document WHERE id=$1`,
    [saved.id, randomUUID(), bare, 'c'.repeat(64)],
  )
  const both = await browseDocuments(t.app, owner, a, { kind: 'domainSnapshot', domain: www, page: 1 })
  assert.equal(both.total, 2)
  const merged = await profile.entities(owner, a, {
    domain: www,
    kind: 'keyword',
    page: 1,
    pageSize: 20,
  })
  assert.deepEqual(
    merged.rows.map((row) => row.key),
    ['tulips'],
  )
  for (const [actor, site] of [
    [owner, b],
    [other, c],
  ] as const) {
    const query = { kind: 'domainSnapshot', domain: www, page: 1 } as const
    assert.equal((await browseDocuments(t.app, actor, site, query)).total, 0)
    const seen = { domain: www, group: 'keywords' } as const
    assert.deepEqual((await profile.latest(actor, site, seen)).figures, [])
  }
})

await test('an open purchase or series under the www name stops a second one', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [a, www])
  const config = marketSupplier(t, a)

  // The purchase as the server stored it before the names were joined.
  const bought = await quoteMarket(
    t.app,
    owner,
    a,
    { selection: selection(bare), refresh: true },
    config,
  )
  const { id, priceVersion, maximumCents, pricing } = bought
  const externalUsd = pricing?.externalUsd
  const consent = { id, priceVersion, maximumCents, confirmed: true as const, externalUsd }
  await buyMarket(t.app, owner, a, consent, config)
  const plan = terms({ selection: selection(www), refresh: true }, config)
  await t.admin.query('ALTER TABLE jobs.market_order DISABLE TRIGGER USER')
  const moved = await t.admin.query(
    `UPDATE jobs.market_order SET purchase_key=$2,scope_key=$3,plan=$4::jsonb WHERE id=$1`,
    [id, plan.key, plan.scope, JSON.stringify(plan)],
  )
  assert.equal(moved.rowCount, 1)
  await t.admin.query('ALTER TABLE jobs.market_order ENABLE TRIGGER USER')
  for (const domain of [bare, www]) {
    const request = { selection: selection(domain), refresh: true }
    const again = await quoteMarket(t.app, owner, a, request, config)
    assert.deepEqual([again.domain, again.pending, again.maximumCents], [bare, true, 0])
  }
  const status = await domainProfileService(t.app, config).status(owner, a, {
    domain: bare,
    group: 'keywords',
    market,
  })
  const ranked = status.modules.find((m) => m.module === 'ranked')
  assert.deepEqual([ranked?.state, ranked?.price], ['running', null])

  // The access of the supplier has to outlast the planned runs.
  const lasting = { ...config, validUntil: Date.now() + 70 * 86_400_000 }
  const service = marketSeriesService(t.app, lasting)
  const series = { cadence: 'weekly', maximumRuns: 2, firstAt: null } as const
  const request = { ...series, selection: selection(bare) }
  assert.equal((await service.preview(owner, a, request)).state, 'quoted')
  const first = { ...series, selection: selection(www) }
  const running = await moduleCommand('keywords', t.app, owner, a, (tx, s) =>
    marketSeries.preview(tx, s, first, terms({ ...first, refresh: true }, lasting), 'f'.repeat(64)),
  )
  assert.ok(typeof running !== 'string')
  await t.admin.query("UPDATE jobs.market_series SET state='active',next_at=slots[2] WHERE id=$1", [
    running.id,
  ])
  await assert.rejects(service.preview(owner, a, request), { code: 'conflict' })
  const device = { ...market, market: 'AT' } as const
  const elsewhere = { ...request, selection: { ...request.selection, market: device } }
  assert.equal((await service.preview(owner, a, elsewhere)).state, 'quoted')
})
