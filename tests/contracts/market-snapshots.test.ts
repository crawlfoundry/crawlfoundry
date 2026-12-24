import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  Browse,
  DomainSnapshot,
  Index,
  MarketLinks,
  SaveDocument,
  Stored,
  sameSnapshotScope,
} from '@crawlfoundry/contracts/documents'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const info = {
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  date: '2025-11-15',
  source: 'Test index',
  sourceVersion: '1',
  origin: 'snapshot',
  partial: true,
  total: 14,
} as const
const authority = { name: 'Test score', value: 67, max: 100 }
const own = { position: 13, absolute: 17, url: 'https://shop.example/garden/' }
const rival = { position: 2, url: 'https://other.example/seeds/', authority }
const keyword = {
  phrase: 'Flower seeds',
  organic: [rival, own],
  paid: [{ ...own, position: 1, absolute: 1 }],
  traffic: 52.3,
  branded: false,
  features: { snippet: 'other', ai: 'present', local: 'absent' },
  stats: {
    volume: 420,
    difficulty: 38,
    competition: null,
    cpc: { minor: 75, currency: 'EUR' },
    intent: 'commercial',
    trend: [{ month: '2025-10-01', volume: 390 }],
  },
} satisfies DomainSnapshot['rows'][number]
const rankings = {
  ...info,
  kind: 'domainSnapshot',
  authority,
  depth: 20,
  traffic: 170,
  trafficValue: { minor: 9041, currency: 'EUR' },
  rows: [keyword, { phrase: 'Vegetables', organic: [] }],
} satisfies DomainSnapshot
const link = {
  from: 'https://magazine.example/about/',
  to: 'https://plants.shop.example/',
  anchor: null,
  follow: true,
  first: '2025-10-10',
  lost: null,
  authority,
  platform: 'Journal',
  status: 404,
}
const links = { ...info, kind: 'marketLinks', links: [link] } satisfies MarketLinks

await test('dated market evidence preserves partial coverage and sparse organic and paid results', () => {
  assert.deepEqual(DomainSnapshot.parse(rankings), rankings)
  assert.deepEqual(MarketLinks.parse(links), links)
  assert.ok(DomainSnapshot.safeParse({ ...rankings, rows: [], total: 0, partial: false }).success)
  assert.ok(sameSnapshotScope(rankings, { ...rankings, date: '2025-11-14', partial: false }))
  for (const change of [
    { source: 'Other' },
    { sourceVersion: '2' },
    { depth: 100 },
    { domain: 'other.example' },
    { origin: 'history' as const },
    { market: { ...info.market, device: 'mobile' as const } },
    { market: { ...info.market, location: 'Berlin' } },
    // An excerpt of the strongest keywords says nothing about one sorted by position.
    { order: 'traffic' as const },
  ])
    assert.ok(!sameSnapshotScope(rankings, { ...rankings, ...change }))
  for (const change of [
    { maximumCents: 0 },
    { origin: 'provider' },
    { partial: false },
    { total: 1 },
    { authority: { ...authority, value: 101 } },
    { rows: [keyword, { ...keyword, phrase: '  FLOWER  seeds ' }] },
    { rows: [{ phrase: 'No observation' }] },
    { rows: [{ ...keyword, paid: [{ ...own, url: own.url + '?private=1' }] }] },
    { rows: [{ ...keyword, organic: [own, rival] }] },
    { rows: [{ ...keyword, organic: [rival, { ...own, position: 2 }] }] },
    { depth: 10 },
    { date: '2025-09-10' },
  ])
    assert.ok(!DomainSnapshot.safeParse({ ...rankings, ...change }).success)
  for (const change of [
    { to: 'https://fake-shop.example/' },
    { from: 'https://name:password@magazine.example/' },
    { lost: '2025-11-20' },
    { lost: '2025-09-01' },
    { status: 600 },
  ])
    assert.ok(!MarketLinks.safeParse({ ...links, links: [{ ...link, ...change }] }).success)
  assert.ok(!Browse.safeParse({ kind: 'links', domain: info.domain, page: 1 }).success)
})

await test('a shortened address names only its host', () => {
  const read = (hit: object) =>
    DomainSnapshot.safeParse({ ...rankings, rows: [{ ...keyword, organic: [{ ...own, ...hit }] }] })
  const { origin } = new URL(own.url)
  assert.ok(read({ url: origin + '/', cut: true }).success)
  assert.ok(!read({ url: origin + '/a', cut: true }).success)
  assert.ok(!read({ url: origin + '/', cut: false }).success)
  for (const url of ['kein', 'https://[']) assert.ok(!read({ url, cut: true }).success, url)
})

await test('private market imports share one receipt per document, independent of the view', async (suite) => {
  await using t = await local({ worker: false })
  const owner = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const stranger = await featureClient(t, 'other')
  const draft = (body: DomainSnapshot | MarketLinks) =>
    SaveDocument.parse({ id: randomUUID(), title: 'Market file', version: null, maximumCents: 0, body })
  const save = 'documents/save'
  const first = draft(rankings)
  const url = 'documents/domainSnapshot/' + first.id
  const persisted = Stored.parse(await ok(await editor.call(save, first)))
  assert.deepEqual(persisted.snapshot, { ...info, depth: 20 })
  assert.deepEqual(persisted.body, rankings)
  assert.deepEqual(Stored.parse(await ok(await editor.call(save, first))), persisted)
  assert.deepEqual(Stored.parse(await ok(await reader.call(url))), persisted)
  await expectProblem(await reader.call(save, first), 403)
  await expectProblem(await owner.call(url, undefined, t.fixture.b), 404)
  await expectProblem(await stranger.call(url, undefined, t.fixture.c), 404)
  await expectProblem(await editor.call(save, { ...first, title: 'Replacement', version: 0 }), 409)
  await expectProblem(await editor.call(save, { ...first, maximumCents: 1 }), 400)
  await expectProblem(await editor.call(save, draft({ ...rankings, date: '9999-12-31' })), 400)
  await suite.test(
    'catalogue selects observation dates, exact domains and the entire market',
    async () => {
      const older = draft({ ...rankings, date: '2025-10-12', origin: 'history' })
      for (const input of [
        older,
        draft({ ...rankings, domain: 'other.example' }),
        draft({ ...rankings, market: { ...info.market, location: 'Berlin' } }),
        draft({ ...rankings, market: { ...info.market, device: 'mobile' } }),
      ])
        await ok(await editor.call(save, input))
      const query = { kind: 'domainSnapshot', page: 1, domain: info.domain, market: info.market }
      const browse = async (filters: object) =>
        Index.parse(await ok(await reader.call('documents/browse', { ...query, ...filters })))
      const index = await browse({})
      assert.equal(index.total, 2)
      assert.deepEqual(
        index.items.map((row) => row.id),
        [first.id, older.id],
      )
      assert.deepEqual(index.items[0]?.snapshot, persisted.snapshot)
      assert.equal(index.items[1]?.snapshot?.origin, 'history')
      assert.doesNotMatch(JSON.stringify(index), /Flower|seeds|trafficValue|fingerprint|authority/)
      assert.equal((await browse({ from: info.date, to: info.date })).total, 1)
      assert.equal((await browse({ to: '2025-10-01' })).total, 0)
      const comparable = { origin: info.origin, source: info.source, sourceVersion: '1', depth: 20 }
      assert.equal((await browse({ comparable })).total, 0)
      const complete = draft({ ...rankings, partial: false, total: rankings.rows.length })
      await ok(await editor.call(save, complete))
      assert.deepEqual(
        (await browse({ comparable })).items.map((r) => r.id),
        [complete.id],
      )
      for (const change of [
        { sourceVersion: undefined },
        { sourceVersion: '2' },
        { depth: 10 },
        { origin: 'history' },
        { source: 'New' },
      ]) {
        assert.equal((await browse({ comparable: { ...comparable, ...change } })).total, 0)
      }
      await expectProblem(
        await reader.call('documents/browse', { ...query, from: info.date, to: '2025-10-01' }),
        400,
      )
    },
  )
  await suite.test('external links never enter the site-specific link collection', async () => {
    const saved = Stored.parse(await ok(await editor.call(save, draft(links))))
    assert.deepEqual(saved.snapshot, info)
    assert.deepEqual(saved.body, links)
    const old = {
      kind: 'links',
      domain: info.domain,
      date: info.date,
      partial: true,
      links: [
        {
          from: link.from,
          to: link.to,
          anchor: null,
          follow: true,
          first: null,
          lost: null,
        },
      ],
    }
    await expectProblem(await editor.call(save, { ...first, id: randomUUID(), body: old }), 400)
    await expectProblem(await owner.call('documents/links/' + saved.id), 404)
    const toggle = (feature: string, version: number) =>
      owner.call('settings/modules', { level: 'organization', feature, version, enabled: false })
    await ok(await toggle('keywords', 0))
    await expectProblem(await reader.call(url), 403)
    await expectProblem(await editor.call(save, draft(rankings)), 403)
    const path = 'documents/marketLinks/' + saved.id
    assert.deepEqual(Stored.parse(await ok(await reader.call(path))), saved)
    await ok(await toggle('backlinks', 1))
    await expectProblem(await reader.call(path), 403)
    await expectProblem(await editor.call(save, draft(links)), 403)
  })
  await suite.test(
    'manual import and repeat reads create no ranking campaign, measurement or order',
    async () => {
      const db = new Client({ connectionString: t.urls.migrate })
      await db.connect()
      try {
        const state = await db.query(
          `SELECT EXISTS(SELECT FROM data.keyword WHERE workspace_id=$1) AS keywords,
          EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=$1) AS readings,
          EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=$1) AS orders`,
          [t.fixture.a],
        )
        assert.deepEqual(state.rows, [{ keywords: false, readings: false, orders: false }])
      } finally {
        await db.end()
      }
    },
  )
})
