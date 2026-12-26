import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainData } from '@crawlfoundry/contracts/data-suppliers'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { emptyDocs, pageList, rankedRows } from '@crawlfoundry/contracts/domain-view'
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
