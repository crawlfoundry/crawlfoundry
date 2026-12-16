import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DomainSnapshot, Index, LinkList, documentPage } from '@crawlfoundry/contracts/documents'
import { linkProfile, matchesTerm, pageTransitions } from '../../apps/web/src/domain-overview-data.ts'
import {
  historyCatalog,
  historyMatrix,
  historyPoint,
  historySize,
  historyWindow,
} from '../../apps/web/src/domain-overview-history-data.ts'

const domain = 'garten.example'
const hit = (position: number, slug: string) => ({ position, url: 'https://' + domain + '/' + slug })
const current = DomainSnapshot.parse({
  kind: 'domainSnapshot',
  domain,
  date: '2026-09-10',
  source: 'Quelle A',
  sourceVersion: '1',
  market: { market: 'DE', device: 'desktop', language: 'de', engine: 'google', location: null },
  origin: 'snapshot',
  depth: 20,
  partial: false,
  rows: [
    { phrase: 'Rosen', organic: [hit(5, 'neu')] },
    { phrase: 'Beet', organic: [hit(8, 'beet')] },
    { phrase: 'Wiese', organic: [] },
    { phrase: 'Stauden', organic: [hit(3, 'stauden')] },
    { phrase: 'Kräuter', organic: [{ position: 2, url: 'https://fremd.example/' }] },
    { phrase: 'Anzeige', paid: [hit(1, 'ad')] },
  ],
})
const earlier = DomainSnapshot.parse({
  ...current,
  date: '2026-06-10',
  rows: [
    { phrase: 'ROSEN', organic: [hit(9, 'alt')] },
    { phrase: 'Beet', organic: [] },
    { phrase: 'Wiese', organic: [hit(3, 'wiese')] },
    { phrase: 'Stauden', organic: [hit(3, 'stauden')] },
    { phrase: 'Kräuter', organic: [hit(1, 'kraut')] },
    { phrase: 'Früher', organic: [hit(2, 'alt')] },
  ],
})
await test('net and absolute movement count only comparable observations and retain the prior landing page', () => {
  const point = historyPoint('current', current, earlier)
  assert.equal(point.checked, 4)
  assert.equal(point.unknown, 1)
  assert.equal(point.paired, 4)
  assert.equal(point.movementCount, 2)
  assert.equal(point.movement, 2)
  assert.equal(point.net, 0)
  assert.deepEqual([point.up, point.down, point.added, point.lost, point.switched], [1, 0, 1, 1, 1])
  const [changed, entered, lost] = pageTransitions(point.rows)
  assert.deepEqual(
    changed.rows.map((row) => row.phrase),
    ['Rosen'],
  )
  assert.deepEqual(
    entered.rows.map((row) => row.phrase),
    ['Beet'],
  )
  assert.deepEqual(
    lost.rows.map((row) => row.phrase),
    ['Wiese'],
  )
  assert.ok(changed.rows[0] && matchesTerm(changed.rows[0], '/alt'))
  const before = historyPoint('earlier', earlier, null)
  const terms = historyMatrix([point, before])
  assert.equal(terms.length, 6)
  assert.equal(terms.find((row) => row.phrase === 'Rosen')?.readings.size, 2)
  assert.equal(terms.find((row) => row.phrase === 'Früher')?.readings.has('current'), false)
  assert.equal(terms.find((row) => row.phrase === 'Kräuter')?.readings.get('current')?.observed, false)
  assert.equal(terms.find((row) => row.phrase === 'Wiese')?.readings.get('current')?.observed, true)
})

await test('partial or incompatible snapshots keep their measured positions without gains, losses or URL changes', () => {
  for (const point of [
    historyPoint('now', { ...current, partial: true }, earlier),
    historyPoint('now', current, { ...earlier, partial: true }),
    historyPoint('now', current, { ...earlier, origin: 'history' }),
    historyPoint('now', current, { ...earlier, delivery: 'library' }),
    historyPoint('now', current, { ...earlier, date: current.date }),
    historyPoint('now', current, { ...earlier, depth: 10 }),
  ]) {
    assert.equal(point.hits, 3)
    assert.equal(point.paired, 0)
    assert.equal(point.net, null)
    assert.equal(point.movement, null)
    assert.equal(point.selection, null)
    assert.ok(pageTransitions(point.rows).every((group) => !group.rows.length))
  }
})

const phrases = (rows: readonly { phrase: string }[] | undefined) => rows?.map((row) => row.phrase)

await test('the keyword set change sits beside confirmed movements without counting normalized terms twice', () => {
  const point = historyPoint('current', current, earlier)
  // Confirmed movements stay as before. The checked miss for Wiese is a loss, not a missing term.
  assert.deepEqual([point.added, point.lost, point.net], [1, 1, 0])
  assert.equal(point.selection?.date, earlier.date)
  assert.deepEqual(phrases(point.selection?.current), [])
  assert.deepEqual(phrases(point.selection?.previous), ['Früher'])
  assert.equal(point.selection?.previous[0]?.position, 2)
  // An ad row is never part of the organic set, even when its term was organic before.
  const ads = historyPoint('ads', current, {
    ...earlier,
    rows: [...earlier.rows, { phrase: 'anzeige', organic: [hit(4, 'anzeige')] }],
  })
  assert.deepEqual(phrases(ads.selection?.previous), ['Früher', 'anzeige'])
  assert.deepEqual(phrases(ads.selection?.current), [])
  assert.equal(historyPoint('same', current, { ...current, date: earlier.date }).selection, null)
})

await test('purchased exports with own hits only show the changed set but no gain or loss', () => {
  const bought = DomainSnapshot.parse({
    ...current,
    delivery: 'purchase',
    depth: 100,
    total: 3,
    rows: [
      { phrase: 'Rosen', organic: [hit(3, 'rosen')] },
      { phrase: 'Hochbeet', organic: [hit(7, 'beet')] },
      { phrase: 'Anzeige', paid: [hit(1, 'ad')] },
    ],
  })
  const before = DomainSnapshot.parse({
    ...bought,
    date: earlier.date,
    total: 2,
    rows: [
      { phrase: 'rosen', organic: [hit(5, 'rosen')] },
      { phrase: 'Teich', organic: [hit(9, 'teich')] },
    ],
  })
  const point = historyPoint('bought', bought, before)
  assert.deepEqual([point.paired, point.up, point.added, point.lost, point.net], [1, 1, 0, 0, 0])
  assert.deepEqual(phrases(point.selection?.current), ['Hochbeet'])
  assert.deepEqual(phrases(point.selection?.previous), ['Teich'])
  assert.equal(point.selection?.current[0]?.position, 7)
  assert.equal(historyPoint('bought', { ...bought, partial: true }, before).selection, null)
  assert.equal(historyPoint('bought', bought, { ...before, partial: true }).selection, null)
  // Without a shared row there is no confirmed movement, while the set change remains visible.
  const apart = historyPoint('apart', bought, {
    ...before,
    total: 1,
    rows: [{ phrase: 'Teich', organic: [] }],
  })
  assert.deepEqual([apart.paired, apart.net], [0, null])
  assert.deepEqual(phrases(apart.selection?.current), ['Rosen', 'Hochbeet'])
  assert.deepEqual(phrases(apart.selection?.previous), ['Teich'])
  assert.equal(apart.selection?.previous[0]?.observed, true)
  assert.equal(apart.selection?.previous[0]?.position, null)
})

await test('the series spans catalog pages, skips unrelated versions and reads the extra baseline once', async () => {
  const workspaceId = randomUUID()
  const { rows, kind, ...meta } = current
  const items = Array.from({ length: 28 }, (_, i) => ({
    id: randomUUID(),
    kind,
    workspaceId,
    title: 'Messstand',
    createdAt: 1,
    updatedAt: 2,
    version: 1,
    snapshot: {
      ...meta,
      date: new Date(Date.parse(meta.date) - i * 86400000).toISOString().slice(0, 10),
      sourceVersion: i % 2 ? '2' : '1',
      partial: i === 24,
      total: rows.length,
    },
  }))
  const read = (page: number) =>
    Index.parse({
      workspaceId,
      total: items.length,
      items: items.slice((page - 1) * documentPage, page * documentPage),
    })
  const catalog = (page: (n: number) => Index) =>
    historyCatalog(workspaceId, current, '2026-08-01', current.date, (n) => Promise.resolve(page(n)))
  const series = await catalog(read)
  assert.equal(series?.length, 14)
  assert.ok(series)
  const { pairs, documents } = historyWindow(series, 1)
  assert.equal(pairs.length, historySize)
  assert.equal(documents.length, historySize + 1)
  assert.equal(pairs.at(-1)?.prior?.id, items.at(-2)?.id)
  assert.equal(historyWindow(series, 2).pairs[0]?.newer, series[historySize - 1]?.snapshot.date)
  assert.equal(historyWindow(series, 2).pairs[0]?.prior, undefined)
  assert.equal(
    await catalog((page) => (page === 2 ? { ...read(page), total: 29 } : read(page))),
    undefined,
  )
  assert.equal(
    await catalog((page) =>
      page === 2 ? { ...read(page), items: read(1).items.slice(0, 3) } : read(page),
    ),
    undefined,
  )
  assert.equal(
    await catalog((page) => Index.parse({ ...read(page), workspaceId: randomUUID() })),
    undefined,
  )
})

await test('local backlink examples retain their source and exact target while excluding internal, unrelated and lost rows', () => {
  const entry = {
    from: 'https://quelle.example/seite',
    to: 'https://garten.example/a',
    anchor: 'Ratgeber',
    follow: true,
    first: null,
    lost: null,
  }
  const links = linkProfile(
    LinkList.parse({
      kind: 'links',
      domain,
      date: current.date,
      partial: true,
      links: [
        entry,
        { ...entry, from: 'https://quelle.example/b', anchor: null },
        { ...entry, from: 'https://archiv.example/', lost: '2026-08-04' },
        { ...entry, from: 'https://blog.garten.example/' },
        { ...entry, to: 'https://fremd.example/' },
      ],
    }),
  )
  assert.deepEqual([links.active, links.lost, links.domains], [2, 1, 1])
  assert.equal(links.referring[0]?.key, 'quelle.example')
  assert.equal(links.referring[0]?.active, 2)
  assert.deepEqual(
    links.anchors.map((group) => group.key),
    ['', 'Ratgeber'],
  )
  assert.equal(links.anchors[1]?.links[0]?.from, entry.from)
  assert.equal(links.anchors[1]?.links[0]?.to, entry.to)
})
