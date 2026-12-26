import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BingRows } from '@crawlfoundry/contracts/bing'
import type { SearchRowQuery } from '@crawlfoundry/contracts/analytics'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { besideBing } from '../../packages/core/src/search-beside.ts'
import { paginateSnapshot } from '../../packages/core/src/search-rows.ts'

const site = '00000000-0000-4000-8000-000000000001' as WorkspaceId
const google = (name: string, clicks: number, position: number) => ({
  ...{ name, clicks, impressions: clicks * 20, position },
  previous: { clicks: 10, impressions: 200, position: position + 1 },
})
const series = (from: string, to: string) => ({
  ...{ period: { from, to }, days: [] },
  values: { clicks: 100, impressions: 2000, position: 5 },
})
const report = (groups: GoogleReport['groups']): GoogleReport => ({
  ...{ kind: 'search', partial: false, totals: 'direct', groups },
  ...{ current: series('2026-11-24', '2026-12-23'), previous: series('2026-10-25', '2026-11-23') },
})
const bing = (name: string, clicks: number, position: number | null, before = 4) => ({
  ...{ name, clicks, impressions: clicks * 10, position },
  ...{ clicksBefore: before, impressionsBefore: before * 10 },
})
const found = (items: BingRows['items'], compared = true): BingRows => ({
  ...{ total: items.length, from: '2026-11-23', to: '2026-12-20', compared, items },
})

await test('queries of Google and Bing meet in one table', async (suite) => {
  const data = report({
    query: [
      google('hochbeet bepflanzen', 90, 4.2),
      google('pflanzkübel', 60, 2.3),
      google('kompost', 30, 4.4),
      google('oleander', 20, 6),
    ],
  })
  const beside = besideBing(
    'garten.example',
    'query',
    data.groups.query ?? [],
    found([
      bing('Hochbeet  bepflanzen', 9, 2.1),
      bing('pflanzkübel', 2, 9.6),
      bing('kompost', 5, 5.1),
      bing('nur bing', 1, 0.4, 0),
      bing('zeile\nmit umbruch', 1, 3),
    ]),
  )
  const read = (query: Partial<SearchRowQuery> = {}) =>
    paginateSnapshot(site, data, 1, { dimension: 'query', beside: 'all', ...query }, beside)
  const names = (query?: Partial<SearchRowQuery>) => read(query).items.map(({ name }) => name)

  await suite.test('names meet without regard to case and spaces', () => {
    const page = read()
    assert.deepEqual(page.beside, {
      period: { from: '2026-11-23', to: '2026-12-20' },
      counts: { all: 5, bing: 1, google: 1, only: 1 },
    })
    const [first] = page.items
    assert.partialDeepStrictEqual(first, {
      name: 'hochbeet bepflanzen',
      ...{ clicks: 90, position: 4.2 },
      bing: { name: 'Hochbeet  bepflanzen', clicks: 9, ctr: 10, position: 2.1, clicksChange: 125 },
    })
    assert.equal(page.items.find(({ name }) => name === 'oleander')?.bing, null)
    assert.partialDeepStrictEqual(page.items.at(-1), {
      ...{ name: 'nur bing', impressions: 0, position: null, previous: null },
      bing: { position: 1, clicksChange: null },
    })
  })
  await suite.test('ahead means more than one place', () => {
    assert.deepEqual(names({ beside: 'bing' }), ['hochbeet bepflanzen'])
    assert.deepEqual(names({ beside: 'google' }), ['pflanzkübel'])
    assert.deepEqual(names({ beside: 'only' }), ['nur bing'])
    // The sides keep their counts while one of them is chosen, and follow the other filters.
    assert.equal(read({ beside: 'only' }).beside?.counts.all, 5)
    assert.deepEqual(read({ search: 'pflanz' }).beside?.counts, { all: 2, bing: 1, google: 1, only: 0 })
    assert.equal(read({ beside: 'bing' }).counts.all, 1)
  })
  await suite.test('every column of Bing sorts, rows without a value come last', () => {
    assert.equal(names({ sort: 'bingClicks', direction: 'asc' })[0], 'nur bing')
    assert.equal(names({ sort: 'bingClicks', direction: 'asc' }).at(-1), 'oleander')
    assert.equal(names({ sort: 'gap', direction: 'desc' })[0], 'hochbeet bepflanzen')
    assert.equal(names({ sort: 'bingPosition', direction: 'desc' })[0], 'pflanzkübel')
    assert.equal(names({ sort: 'clicks', direction: 'asc' }).at(-1), 'nur bing')
  })
})

await test('a page keeps one row, whatever its addresses are', () => {
  const data = report({
    page: [
      google('https://garten.example/rosen', 50, 5),
      google('http://www.garten.example/rosen', 3, 7),
      google('https://shop.garten.example/rosen', 80, 5),
    ],
  })
  const beside = besideBing(
    'garten.example',
    'page',
    data.groups.page ?? [],
    found([bing('/rosen', 6, 3), bing('/nur-bing', 2, 8)], false),
  )
  const { items } = paginateSnapshot(site, data, 1, { dimension: 'page', beside: 'all' }, beside)
  assert.deepEqual(
    items.map(({ name, bing: other }) => [name, other?.clicks ?? null, other?.before ?? null]),
    [
      ['https://shop.garten.example/rosen', null, null],
      ['https://garten.example/rosen', 6, null],
      ['http://www.garten.example/rosen', null, null],
      ['https://garten.example/nur-bing', 2, null],
    ],
  )
})
