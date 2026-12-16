import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  type DomainSnapshot,
  type MarketLinks,
  Stored,
  Index,
  sameSnapshotScope,
} from '@crawlfoundry/contracts/documents'
import { MarketSelection, MarketOffers, MarketReceipt } from '@crawlfoundry/contracts/market-library'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'
import { local } from '../../tools/local.ts'

const info = {
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  date: '2025-11-15',
  origin: 'snapshot',
  partial: false,
  source: 'Test',
  sourceVersion: '1',
} as const
const snapshot = {
  ...info,
  kind: 'domainSnapshot',
  depth: 100,
  rows: [{ phrase: 'roses', organic: [{ position: 12, url: 'https://shop.example/garden/' }] }],
} satisfies DomainSnapshot
const links = { ...info, kind: 'marketLinks', links: [], total: 0 } satisfies MarketLinks
const selection = MarketSelection.parse({
  kind: snapshot.kind,
  market: info.market,
  domain: info.domain,
  from: '2025-11-01',
  to: '2025-11-30',
  page: 1,
})
const browse = 'documents/market-offers'
const take = 'documents/take-market'

await test('operator releases are website-bound, independent, reusable and not forged by imports', async () => {
  await using site = await local({ worker: false, marketLibrary: [snapshot, links] })
  const owner = await featureClient(site, 'owner')
  const reader = await featureClient(site, 'reader')
  const editor = await featureClient(site, 'editor')
  const { call } = owner
  const list = async (input = selection, workspace = site.fixture.a) =>
    MarketOffers.parse(await ok(await call(browse, input, workspace)))
  const initial = await list()
  const offer = initial.items[0]
  assert.ok(offer)
  assert.equal(offer.info.delivery, 'library')
  assert.equal(initial.total, 1)
  assert.equal(offer.documentId, null)
  assert.equal(JSON.stringify(initial).includes('roses'), false)
  assert.equal((await list(selection, site.fixture.b)).enabled, false)
  await expectProblem(await call(browse, selection, site.fixture.c), 404)
  await expectProblem(await reader.call(browse, selection), 403)
  for (const other of [
    { market: { ...info.market, device: 'mobile' } },
    { market: { ...info.market, location: 'Berlin' } },
    { to: '2025-11-14' },
    { from: '2025-11-16' },
    { domain: 'other.example' },
  ]) {
    assert.equal((await list(MarketSelection.parse({ ...selection, ...other }))).total, 0)
  }
  const request = { selection, token: offer.token, confirmed: true, maximumCents: 0 }
  await expectProblem(await call(take, { ...request, maximumCents: 1 }), 400)
  await expectProblem(await call(take, { ...request, confirmed: false }), 400)
  await expectProblem(await call(take, request, site.fixture.b), 409)
  await expectProblem(await reader.call(take, request), 403)
  await expectProblem(
    await call(take, { ...request, selection: { ...selection, kind: 'marketLinks' } }),
    409,
  )
  await expectProblem(
    await call(take, request, site.fixture.a, { 'X-Crawl-Access': '0'.repeat(64) }),
    403,
  )
  assert.equal(Index.parse(await ok(await call('documents/browse', selection))).total, 0)
  const manual = {
    body: snapshot,
    title: 'Same source',
    id: randomUUID(),
    version: null,
    maximumCents: 0,
  }
  const imported = Stored.parse(await ok(await call('documents/save', manual)))
  assert.equal((await list()).items[0]?.documentId, null)
  const saved = await Promise.all(
    [owner, editor, owner].map(async (actor) =>
      MarketReceipt.parse(await ok(await actor.call(take, request))),
    ),
  )
  assert.equal(saved.filter((r) => !r.reused).length, 1)
  assert.equal(new Set(saved.map((r) => r.documentId)).size, 1)
  const id = saved[0]?.documentId
  assert.ok(id)
  assert.notEqual(imported.id, id)
  const stored = Stored.parse(await ok(await reader.call('documents/domainSnapshot/' + id)))
  assert.deepEqual(stored.body, { ...snapshot, delivery: 'library' })
  assert.ok(stored.snapshot)
  assert.equal(sameSnapshotScope(snapshot, stored.snapshot), false)
  await expectProblem(
    await call('documents/save', { ...manual, body: stored.body, id: randomUUID() }),
    409,
  )
  assert.equal((await list()).items[0]?.documentId, id)
  const comparable = {
    origin: info.origin,
    source: info.source,
    sourceVersion: '1',
    depth: snapshot.depth,
    delivery: 'library',
  }
  const history = Index.parse(await ok(await call('documents/browse', { ...selection, comparable })))
  assert.equal(history.total, 1)
  assert.equal(history.items[0]?.id, id)
  assert.deepEqual(history.items[0]?.snapshot, stored.snapshot)
  const linkQuery = { ...selection, kind: 'marketLinks' as const }
  const empty = (await list(linkQuery)).items[0]
  assert.ok(empty)
  assert.equal(empty.count, 0)
  assert.equal(empty.info.total, 0)
  const receipt = MarketReceipt.parse(
    await ok(await call(take, { ...request, selection: linkQuery, token: empty.token })),
  )
  assert.equal(receipt.kind, 'marketLinks')
  assert.equal((await list(linkQuery)).items[0]?.documentId, receipt.documentId)
  await ok(
    await call('documents/remove', {
      id,
      kind: snapshot.kind,
      version: stored.version,
      confirmed: true,
    }),
  )
  assert.equal((await list()).total, 0)
  await expectProblem(await call(take, request), 409)
  assert.equal((await list(linkQuery)).total, 1)
})
