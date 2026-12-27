import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainData } from '@crawlfoundry/contracts/data-suppliers'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import {
  concentration,
  dailyMoves,
  depthSplit,
  domainTraffic,
  historySeries,
  yearOverYear,
  movements,
  steps,
  totalsRow,
  emptyDocs,
  pageKey,
  pageList,
  rankedRows,
} from '@crawlfoundry/contracts/domain-view'
import { secondDocs, secondKpis, shownDocs, wholeList } from '@crawlfoundry/contracts/domain-view-second'
import { holdsRows } from '../../apps/web/src/supplier-reading.ts'

const domain = 'shop.example'
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const observedAt = Date.parse('2026-12-10T09:00:00Z')
const row = (keyword: string, url: string | null) => ({
  ...{ keyword, url, position: 3, previousPosition: null, newlyRanked: null },
  ...{ volume: 90, difficulty: 20, traffic: 12, cpc: null },
})
const rows = [row('gartenbank', 'https://shop.example/bank'), row('hochbeet', null)]
const second = (total: number | null, skipped = 0) =>
  DomainData.parse({
    ...{ domain, market: 'DE', supplier: 'seranking', competitors: null, missing: {} },
    overview: total === null ? null : part({ organic: { keywords: total, traffic: 40 }, paid: null }),
    keywords: { ...part(rows), skipped },
    history: part([{ month: '2026-11-01', keywords: 77, traffic: 30, missing: null }]),
  })
const part = (value: unknown) => ({ observedAt, skipped: 0, value })
const docs = (...of: Parameters<typeof second>) => secondDocs(second(...of), undefined, market)

await test('a list is only whole with a known total and without rows left out', () => {
  assert.equal(wholeList(docs(2)), true)
  assert.equal(wholeList(docs(3)), false)
  assert.equal(wholeList(docs(2, 1)), false)
  assert.equal(wholeList(docs(null)), false)
  for (const { ranked } of [docs(2), docs(2, 1), docs(null)]) assert.ok(DomainSnapshot.parse(ranked))
})

await test('without an overview the length of the list is no number of keywords', () => {
  const period = { span: 365, from: '2026-01-01' }
  const figures = secondKpis(docs(null), second(null), undefined, period)
  assert.equal(figures.get('keywords')?.value, 77)
})

await test('a keyword without a page counts for no page, not for the start page', () => {
  const { ranked } = docs(2)
  assert.deepEqual(
    rankedRows(ranked).map(({ url, host }) => [url, host]),
    [
      ['https://shop.example/bank', domain],
      [null, domain],
    ],
  )
  assert.deepEqual(
    pageList(docs(2), rankedRows(ranked)).map(({ path }) => path),
    ['/bank'],
  )
})

await test('the brand mark of the first supplier is not lent to the second one', () => {
  const list = docs(2)
  const first = { ...emptyDocs(), ranked: structuredClone(list.ranked!) }
  first.ranked.rows[0]!.branded = true
  assert.deepEqual(
    rankedRows(shownDocs(first, list).ranked).map((entry) => entry.branded),
    [false, false],
  )
})

await test('a list that was bought up to the limit is not bought again', () => {
  // Only 500 rows arrive with the page. What counts is what is stored.
  assert.equal(holdsRows({ total: 1000, skipped: 0 }, 1000), true)
  assert.equal(holdsRows({ total: 988, skipped: 12 }, 1000), true)
  assert.equal(holdsRows({ total: 1000, skipped: 0 }, 100), true)
  // Cut at the limit of the purchase, so a longer list may bring more.
  assert.equal(holdsRows({ total: 100, skipped: 0 }, 1000), false)
  assert.equal(holdsRows({ total: 990, skipped: 10 }, 5000), false)
  // The supplier had no more.
  assert.equal(holdsRows({ total: 340, skipped: 2 }, 5000), true)
  assert.equal(holdsRows({ total: 0, skipped: 0 }, 1000), true)
})

await test('pages keep subdomains apart and combine www with the main host', () => {
  const [first] = rankedRows(docs(2).ranked)
  assert.ok(first)
  const list = pageList(emptyDocs(), [
    first,
    { ...first, url: 'https://www.shop.example/bank' },
    { ...first, url: 'https://blog.shop.example/bank' },
  ])
  assert.deepEqual(
    list.map((p) => [pageKey(p.url), p.keywords]),
    [
      ['shop.example/bank', 2],
      ['blog.shop.example/bank', 1],
    ],
  )
})

await test('purchased keywords use the same domain name as programmatic brand filters', () => {
  const list = docs(2)
  list.ranked!.rows[0]!.phrase = 'S-hop Gartenbank'
  assert.equal(rankedRows(list.ranked)[0]?.branded, true)
})

await test('missing calendar months break growth and still count toward the chosen window', () => {
  const d = docs(2)
  d.history!.report = {
    type: 'history',
    rows: [
      { month: '2025-12-01', organic: { traffic: 11 } },
      { month: '2026-02-01', organic: { traffic: 20 } },
    ],
  }
  const points = historySeries(d, 2)
  assert.deepEqual(
    points.map((p) => p.traffic),
    [null, 20],
  )
  assert.equal(steps(points, (p) => p.traffic).at(-1)?.value, null)
})

await test('eighteen ranking months fill six annual comparisons and older series keep their gaps', () => {
  const d = docs(2)
  const months = Array.from({ length: 18 }, (_, i) => ({
    month: new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 10),
    organic: { traffic: i + 1 },
  }))
  d.history!.report = { type: 'history', rows: months }
  assert.deepEqual(
    yearOverYear(d).map(({ now, before }) => [now, before]),
    Array.from({ length: 6 }, (_, i) => [13 + i, 1 + i]),
  )
  d.history!.report = { type: 'history', rows: months.slice(-12) }
  assert.deepEqual(
    yearOverYear(d).map(({ now, before }) => [now, before]),
    Array.from({ length: 6 }, (_, i) => [13 + i, null]),
  )
})

await test('a second history fills a missing first history only', () => {
  const d = docs(2)
  assert.equal(shownDocs(emptyDocs(), d).history, d.history)
  assert.equal(shownDocs(d, docs(3)).history, d.history)
})

await test('advertising figures survive without an ad keyword list', () => {
  const data = second(2)
  data.overview!.value.paid = { keywords: 2, traffic: 12 }
  const saved = secondDocs(data, undefined, market)
  assert.deepEqual(totalsRow(shownDocs(emptyDocs(), saved))?.paid, data.overview!.value.paid)
})

await test('a partial list accounts only for its part of domain traffic', () => {
  const d = docs(20)
  const pages = pageList(d, rankedRows(d.ranked))
  assert.equal(concentration(pages, domainTraffic(d))?.share(1), 0.3)
  assert.deepEqual(depthSplit(pages, domainTraffic(d)).at(-1), { depth: 3, pages: null, traffic: 28 })
})

await test('movements use one population including unchanged current keywords', () => {
  const d = docs(200)
  d.totals!.report = {
    type: 'totals',
    rows: [{ organic: { keywords: 200, new: 30, up: 15, down: 20, lost: 40 } }],
  }
  const list = rankedRows(d.ranked)
  list[0]!.change = { state: 'up', by: 3 }
  assert.deepEqual(movements(d, list), { new: 30, up: 15, same: 135, down: 20, lost: 40 })
  d.totals!.report = { type: 'totals', rows: [{ organic: { keywords: 200, up: 0 } }] }
  assert.deepEqual(movements(d, list), { new: null, up: 0, same: null, down: null, lost: null })
  assert.equal(movements(emptyDocs(), []), undefined)
})

await test('churn requires both movement counts', () => {
  const d = docs(2)
  assert.equal(historySeries(d, 1)[0]?.churn, null)
})

await test('an incomplete daily domain pair switches the whole period to links', () => {
  const d = docs(2)
  d.linkChanges = {
    kind: 'linkReport',
    delivery: 'purchase',
    source: 'provider',
    partial: false,
    market,
    domain,
    date: '2026-12-10',
    report: {
      type: 'linkChanges',
      rows: [
        { date: '2026-12-08', newDomains: 1, lostDomains: 0, newLinks: 8, lostLinks: 2 },
        { date: '2026-12-09', newDomains: 3, newLinks: 5, lostLinks: 1 },
      ],
    },
  }
  assert.partialDeepStrictEqual(dailyMoves(d, 2), { byDomain: false, gained: 13, lost: 3 })
})

await test('page and link duplicates keep the stronger value for each host', () => {
  const d = docs(2)
  const urls = ['shop.example', 'www.shop.example', 'blog.shop.example'].map(
    (host) => 'https://' + host + '/a',
  )
  d.pages = {
    ...d.totals!,
    report: {
      type: 'pages',
      rows: urls.map((url, i) => ({
        url,
        organic: { traffic: [10, 20, 15][i] },
      })),
    },
  }
  d.linkPages = {
    kind: 'linkReport',
    delivery: 'purchase',
    source: 'provider',
    partial: false,
    market,
    domain,
    date: '2026-12-10',
    report: {
      type: 'linkPages',
      rows: urls.map((url, i) => ({
        url,
        links: 20,
        domains: [8, 4, 6][i],
      })),
    },
  }
  assert.deepEqual(
    pageList(d, []).map((p) => [p.traffic, p.links]),
    [
      [20, 8],
      [15, 6],
    ],
  )
})
