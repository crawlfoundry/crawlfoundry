import assert from 'node:assert/strict'

import { test } from 'node:test'
import { type DomainSnapshot, type MarketLinks, Stored, Index } from '@crawlfoundry/contracts/documents'
import {
  MarketLookup,
  MarketSelection,
  MarketOffers,
  MarketReceipt,
} from '@crawlfoundry/contracts/market-library'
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
await test('a confirmed licensed read is scoped, free, coalesced and produces the same receipt as the offline publication', async () => {
  const requests: MarketLookup[] = []
  let reply: unknown = { maximumCents: 0, body: snapshot }
  await using site = await local({
    worker: false,
    marketLibrary: [snapshot],
    marketGateway: (req) => {
      assert.equal(req.url, 'https://licensed.example/v1/market/latest')
      assert.equal(req.headers?.authorization, 'Bearer ' + 'test'.repeat(10))
      assert.match(req.headers?.['idempotency-key'] ?? '', /^[a-f0-9]{64}$/)
      requests.push(MarketLookup.parse(JSON.parse(req.body ?? '')))
      return Promise.resolve(JSON.stringify(reply))
    },
  })
  const owner = await featureClient(site, 'owner'),
    reader = await featureClient(site, 'reader')
  const { call } = owner
  const list = async (input = selection, workspace = site.fixture.a) =>
    MarketOffers.parse(await ok(await call(browse, input, workspace)))
  const initial = await list()
  assert.equal((await list(selection, site.fixture.b)).gateway, undefined)
  const gateway = initial.gateway
  assert.ok(gateway)
  assert.equal(gateway.host, 'licensed.example')
  assert.equal(gateway.maximumCents, 0)
  assert.equal(JSON.stringify(initial).includes('test'.repeat(10)), false)
  const request = { selection, token: gateway.token, confirmed: true, maximumCents: 0 }
  const fetch = 'documents/fetch-market'
  await expectProblem(await call(fetch, { ...request, maximumCents: 1 }), 400)
  await expectProblem(await call(fetch, { ...request, confirmed: false }), 400)
  await expectProblem(await reader.call(fetch, request), 403)
  await expectProblem(await call(fetch, request, site.fixture.b), 409)
  await expectProblem(
    await call(fetch, { ...request, selection: { ...selection, domain: 'other.example' } }),
    409,
  )
  await expectProblem(await call(fetch, { ...request, token: initial.items[0]?.token }), 409)
  assert.equal(requests.length, 0)
  const results = await Promise.all(
    [1, 2].map(async (page) =>
      MarketReceipt.parse(
        await ok(await call(fetch, { ...request, selection: { ...selection, page } })),
      ),
    ),
  )
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0], {
    domain: selection.domain,
    market: selection.market,
    from: selection.from,
    to: selection.to,
    kind: selection.kind,
    maximumCents: 0,
  })
  assert.equal(results.filter((row) => !row.reused).length, 1)
  const first = results[0]
  assert.ok(first)
  const id = first.documentId
  assert.equal(results[1]?.documentId, id)
  assert.equal((await list()).items[0]?.documentId, id)
  const stored = Stored.parse(await ok(await reader.call('documents/domainSnapshot/' + id)))
  assert.deepEqual(stored.body, { ...snapshot, delivery: 'library' })
  const query = { ...selection, kind: 'marketLinks' as const }
  const other = { ...request, selection: query, token: (await list(query)).gateway?.token }
  reply = { maximumCents: 1, body: links }
  await expectProblem(await call(fetch, other), 503)
  reply = { maximumCents: 0, body: snapshot }
  await expectProblem(await call(fetch, other), 503)
  assert.equal(Index.parse(await ok(await call('documents/browse', query))).total, 0)
  reply = { maximumCents: 0, body: links }
  assert.equal(MarketReceipt.parse(await ok(await call(fetch, other))).kind, 'marketLinks')
  const missing = { ...selection, domain: 'missing.example' }
  reply = { maximumCents: 0, body: null }
  await expectProblem(
    await call(fetch, { ...request, selection: missing, token: (await list(missing)).gateway?.token }),
    404,
  )
  await ok(
    await call('documents/remove', {
      id,
      kind: snapshot.kind,
      version: stored.version,
      confirmed: true,
    }),
  )
  await expectProblem(await call(fetch, request), 409)
})
