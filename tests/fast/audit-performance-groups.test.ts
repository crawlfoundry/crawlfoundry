import assert from 'node:assert/strict'
import { test } from 'node:test'
import { UrlId } from '@crawlfoundry/contracts/access'
import {
  islandPriority,
  loadingPriority,
  menuPriority,
  networkOf,
  rankPriorities,
  rulePriorities,
  searchPriorities,
} from '../../packages/core/src/audit-priorities.ts'
import { folderOf, structureAreas } from '../../packages/core/src/audit-structure.ts'
import type { RecordedVitals } from '@crawlfoundry/contracts/sources'
import {
  comparePages,
  eligiblePaths,
  pathGroup,
  pathPattern,
} from '../../apps/web/src/audit-performance-data.ts'

await test('URL comparison uses only distinct public paths in the original candidate window', () => {
  const row = (name: string, value = 1) => ({ name, value, before: null, share: null })
  const paths = eligiblePaths([
    row('/about'),
    row('/private?ref=hidden'),
    row('/empty', 0),
    row('/login'),
    row('/blog/first'),
    ...Array.from({ length: 95 }, () => row('/about')),
    row('/outside'),
  ])
  assert.deepEqual(paths, ['/about', '/blog/first'])
  assert.equal(pathGroup('/'), 'home')
  assert.equal(pathGroup('/about'), 'root')
  assert.equal(pathGroup('/shop/'), '/shop/')
  assert.equal(pathGroup('/shop/category/shoes'), '/shop/')
})

await test('only measured URLs receive a rating, with no transfer between pages or metrics', () => {
  const sample = (path: string, p75: number | null, count: number | null) => {
    const empty = { p75: null, count: null }
    return {
      path,
      readings: { cls: { p75, count }, lcp: empty, inp: empty, fcp: empty, ttfb: empty },
    } satisfies RecordedVitals['pages'][number]
  }
  const pages = [
    sample('/shop/a', 0, 5),
    sample('/shop/b', 0.1, null),
    sample('/shop/c', 0.25, 2),
    sample('/shop/d', 0.26, 1),
    sample('/shop/empty', 0, 0),
    sample('/shop/missing', null, 3),
    sample('/unrelated', 1, 21),
  ]
  const paths = [...pages.slice(0, -1).map((page) => page.path), '/shop/no-cache']
  const report = comparePages(paths, pages, 'cls')
  assert.equal(report.measured, 4)
  assert.deepEqual(report.groups, [
    { name: '/shop/', total: 7, measured: 4, good: 2, medium: 1, poor: 1, lowest: 0, highest: 0.26 },
  ])
  assert.equal(report.rows[0]?.path, '/shop/d')
  assert.equal(report.rows.find((row) => row.path === '/shop/empty')?.p75, null)
  assert.equal(report.rows.find((row) => row.path === '/shop/no-cache')?.saved, false)
  const other = comparePages(paths, pages, 'inp')
  assert.equal(other.measured, 0)
  assert.deepEqual(
    other.groups.map(({ measured, lowest, highest }) => ({ measured, lowest, highest })),
    [{ measured: 0, lowest: null, highest: null }],
  )
})

await test('URL patterns replace IDs and end slugs while keeping depth and fixed directories', () => {
  for (const [path, pattern] of [
    ['/', 'home'],
    ['/about', '/about'],
    ['/shop/', '/shop/'],
    ['/product-42', '/product-{n}'],
    ['/a1b2c3d4e5', '/{id}'],
    ['/deadbeefcafe', '/deadbeefcafe'],
    ['/blog/first-post', '/blog/{slug}'],
    ['/blog/news/', '/blog/{slug}/'],
    ['/blog/2024', '/blog/{year}'],
    ['/blog/2024/review', '/blog/{year}/{slug}'],
    ['/blog/news/first', '/blog/news/{slug}'],
    ['/shop/123', '/shop/{n}'],
    ['/page/2/archive', '/page/{n}/{slug}'],
    ['/order/550e8400-e29b-41d4-a716-446655440000', '/order/{id}'],
    ['/p/5f3a9c2b1d/details', '/p/{id}/{slug}'],
    ['/p/item_7.html/x', '/p/item_{n}.html/{slug}'],
  ] as const)
    assert.equal(pathPattern(path), pattern, path)
})

await test('pattern groups separate equal prefixes by depth and drill down to stored pages only', () => {
  const empty = { p75: null, count: null }
  const sample = (path: string, lcp: { p75: number | null; count: number | null }) =>
    ({
      path,
      readings: { lcp, cls: empty, inp: empty, fcp: empty, ttfb: empty },
    }) satisfies RecordedVitals['pages'][number]
  const pages = [
    sample('/blog/a', { p75: 2000, count: 4 }),
    sample('/blog/b', { p75: 4100, count: 2 }),
    sample('/blog/2024/c', { p75: 0, count: 0 }),
    sample('/blog/news/d', { p75: 3000, count: null }),
  ]
  const paths = ['/blog/', '/blog/a', '/blog/b', '/blog/2024/c', '/blog/news/d', '/blog/2023/e']
  const directory = comparePages(paths, pages, 'lcp')
  assert.deepEqual(
    directory.groups.map(({ name, total }) => [name, total]),
    [['/blog/', 6]],
  )
  const report = comparePages(paths, pages, 'lcp', 'pattern')
  assert.deepEqual(report.groups, [
    {
      name: '/blog/{slug}',
      total: 2,
      measured: 2,
      good: 1,
      medium: 0,
      poor: 1,
      lowest: 2000,
      highest: 4100,
    },
    {
      name: '/blog/news/{slug}',
      total: 1,
      measured: 1,
      good: 0,
      medium: 1,
      poor: 0,
      lowest: 3000,
      highest: 3000,
    },
    {
      name: '/blog/{year}/{slug}',
      total: 2,
      measured: 0,
      good: 0,
      medium: 0,
      poor: 0,
      lowest: null,
      highest: null,
    },
    { name: '/blog/', total: 1, measured: 0, good: 0, medium: 0, poor: 0, lowest: null, highest: null },
  ])
  assert.equal(report.measured, directory.measured)
  const drill = report.rows.filter((row) => row.name === '/blog/{year}/{slug}')
  assert.deepEqual(
    drill
      .map(({ path, p75, saved }) => ({ path, p75, saved }))
      .sort((a, b) => (a.path < b.path ? -1 : 1)),
    [
      { path: '/blog/2023/e', p75: null, saved: false },
      { path: '/blog/2024/c', p75: null, saved: true },
    ],
  )
  assert.deepEqual(
    report.rows.filter((row) => row.name === '/blog/{slug}').map(({ path, p75 }) => [path, p75]),
    [
      ['/blog/b', 4100],
      ['/blog/a', 2000],
    ],
  )
})

type Checked = Parameters<typeof searchPriorities>[0][number]
function checked(ordinal: number, patch: Partial<Checked> = {}): Checked {
  return {
    ordinal,
    urlId: UrlId.parse('00000000-0000-4000-8000-' + String(ordinal).padStart(12, '0')),
    path: ordinal ? '/shop/' + ordinal : '/',
    status: 200,
    canonical: 'self',
    noindex: false,
    ttfb: null,
    failed: false,
    peers: [],
    ...patch,
  }
}
function search(pages: Checked[], old: Checked[], impressions = 70) {
  const rows = [
    { path: '/shop/1', clicks: 50, impressions: 120, clicksBefore: null },
    { path: '/shop/2', clicks: 0, impressions, clicksBefore: null },
  ]
  return searchPriorities(pages, new Set(old.map((p) => p.urlId)), {
    pages: rows,
    of: (path: string) =>
      rows.find((row) => row.path === path) ?? { clicks: null, impressions: null, clicksBefore: null },
  }).items
}

await test('a popular landing page needs a measured change in indexability', () => {
  const old = [checked(1)]
  const prior = { path: '/shop/1', clicks: 0, impressions: 0, clicksBefore: 80 }
  const found = searchPriorities([checked(1, { noindex: true })], new Set([old[0]!.urlId]), {
    pages: [prior],
    of: () => prior,
  })
  assert.equal(found.items[0]?.kind, 'index')
  assert.equal(found.unchecked, 0)
  for (const [page, reason] of [
    [checked(1, { status: 404, noindex: null, canonical: null }), 'gone'],
    [checked(1, { noindex: true }), 'noindex'],
    [checked(1, { canonical: 'internal' }), 'canonical'],
  ] as const) {
    const [item] = search([page], old)
    assert.ok(item?.kind === 'index')
    assert.equal(item.reason, reason)
    assert.equal(item.pages[0]?.clicks, 50)
    assert.deepEqual(search([page], []), [])
  }
  for (const patch of [
    { status: 503 },
    { status: null },
    { canonical: 'unresolved' },
    { host: 'shop.example.org', noindex: true },
    { failed: true, noindex: true },
  ] as const)
    assert.deepEqual(search([checked(1, patch)], old), [])
})

await test('only a named content pair with impressions for both pages can compete', () => {
  const peer = checked(2)
  const page = checked(1, { peers: [{ path: peer.path, fields: ['content'] }] })
  assert.equal(search([page, peer], [])[0]?.kind, 'duplicate')
  assert.deepEqual(search([page, peer], [], 0), [])
  assert.deepEqual(search([page, checked(2, { canonical: 'internal' })], []), [])
  assert.deepEqual(search([page, peer, checked(3, { path: peer.path + '/' })], []), [])
  page.peers = [{ path: peer.path, fields: ['title'] }]
  assert.deepEqual(search([page, peer], []), [])
})

function network(edges: [number, number[]][], listed: number[] = []) {
  return networkOf({
    overflow: false,
    eligible: [],
    sitemap: listed.length > 0,
    listed,
    links: edges.map(([src, dst]) => [src, dst, [], dst.map(() => 1)]),
  })
}

await test('a lost shared menu must have carried shortest paths to several pages', async () => {
  const pages = [checked(0), checked(1), checked(2), checked(3)]
  const snapshot = (targets: number[]) => ({
    pages,
    ids: new Map(pages.map((page) => [page.urlId, page])),
    network: network([
      [0, targets],
      [3, [1, 2]],
    ]),
  })
  const old = snapshot([1, 2, 3])
  const now = snapshot([3])
  const menu = pages.slice(1).map((page) => ({ source: pages[0]!.urlId, target: page.urlId }))
  const found = await menuPriority(now, old, () => Promise.resolve(menu))
  assert.equal(found?.source.path, '/')
  assert.deepEqual(
    found?.pages.map((p) => p.path),
    ['/shop/1', '/shop/2'],
  )
  assert.equal(await menuPriority(now, old, () => Promise.resolve([])), undefined)
  assert.equal(await menuPriority(snapshot([1, 3]), old, () => Promise.resolve(menu)), undefined)
})

await test('a new loading problem needs a majority in one matched device sample', () => {
  const rows = [1, 2, 3].map((id) => ({ page: checked(id), before: 2300, after: 4200 }))
  const mobile = { device: 'mobile', metric: 'lcp', template: '/shop/*', rows } as const
  const found = loadingPriority([mobile])
  assert.deepEqual([found?.sample, found?.beforeMs, found?.afterMs], [3, 2300, 4200])
  assert.equal(
    loadingPriority([
      { ...mobile, rows: rows.slice(0, 2) },
      { ...mobile, device: 'desktop', rows: rows.slice(2) },
    ]),
    undefined,
  )
  assert.equal(
    loadingPriority([{ ...mobile, rows: rows.map((r) => ({ ...r, before: 4100 })) }]),
    undefined,
  )
  assert.equal(
    loadingPriority([
      {
        ...mobile,
        metric: 'ttfb',
        rows: rows.map((r) => ({ ...r, before: 700, after: 1900 })),
      },
    ])?.affected,
    3,
  )
})

await test('a sitemap island with mutual links and three following links has no homepage path', () => {
  const pages = Array.from({ length: 5 }, (_, i) => checked(i))
  const edges: [number, number[]][] = [
    [1, [2]],
    [2, [1, 3]],
    [3, [4]],
    [4, [0]],
  ]
  const island = islandPriority(pages, network(edges, [1]))
  assert.equal(island?.affected, 4)
  assert.equal(island?.pages[0]?.path, '/shop/1')
  assert.equal(islandPriority(pages, network(edges)), undefined)
  assert.equal(islandPriority(pages, network([[0, [1]], ...edges], [1])), undefined)
})

await test('errors come before warnings, then clicks, then the number of pages', () => {
  const pages = [
    checked(1, { issues: ['description_missing'] }),
    checked(2, { issues: ['description_missing', 'title_missing'] }),
    checked(3, { path: '/blog/3', issues: ['description_missing', 'viewport_missing'] }),
    checked(4, { path: '/blog/4', issues: ['viewport_missing'] }),
  ]
  const found = rulePriorities(pages, (rule, path) => rule === 'viewport_missing' && path === '/blog/4')
  const rule = (name: string) => found.find((item) => item.rule === name)
  // An accepted exception is no work left to do.
  assert.equal(rule('viewport_missing')?.affected, 1)
  assert.deepEqual(rule('description_missing')?.areas, [
    { folder: '/shop/', pages: 2 },
    { folder: '/blog/', pages: 1 },
  ])
  const order = (clicks: Record<string, number>) =>
    rankPriorities(
      found.map((item) => ({
        ...item,
        pages: item.pages.map((page) => ({ ...page, clicks: clicks[page.path] ?? null })),
      })),
    )
  const plain = order({})
  const levels = plain.map((item) => item.level)
  assert.deepEqual(
    levels,
    levels.toSorted((a, b) => Number(b === 'error') - Number(a === 'error')),
  )
  // Without Search Console no clicks are claimed and the number of pages decides.
  assert.ok(plain.every((item) => item.clicks === null))
  for (const level of ['error', 'warning']) {
    const affected = plain.filter((item) => item.level === level).map((item) => item.affected)
    assert.deepEqual(
      affected,
      affected.toSorted((a, b) => b - a),
    )
  }
  const visited = order({ '/shop/1': 5, '/shop/2': 10, '/blog/3': 900 })
  const top = visited.find((item) => item.kind === 'rule' && item.rule === 'description_missing')
  assert.equal(top?.clicks, 915)
  assert.deepEqual(top?.spread, [900, 10, 5])
  assert.equal(top?.pages[0]?.path, '/blog/3')
})

await test('a rule that only repeats a named finding is not listed twice', () => {
  const page = checked(1, { noindex: true, issues: ['noindex'] })
  const [index] = search([page], [checked(1)])
  assert.ok(index)
  const rules = rulePriorities([page], () => false)
  assert.deepEqual(
    rankPriorities([index, ...rules]).map((item) => item.kind),
    ['index'],
  )
})

await test('areas follow the top folder and name the visited pages with few links', () => {
  const placed = (n: number, path: string, depth: number | null, sources: number, clicks: number) => ({
    ...{ urlId: checked(n).urlId, path, depth, sources, clicks },
  })
  assert.deepEqual(['/', '/about', '/shop/', '/shop/a/b'].map(folderOf), ['/', '/', '/shop/', '/shop/'])
  const pages = [
    placed(0, '/', 0, 3, 50),
    placed(1, '/shop/a', 1, 4, 5),
    placed(2, '/shop/new/b', 3, 1, 90),
    placed(3, '/shop/new/c', null, 0, 0),
  ]
  const areas = structureAreas(pages, pages.slice(0, 2), 40)
  const shop = areas.find((area) => area.folder === '/shop/')
  assert.deepEqual([areas[0]?.folder, shop?.pages, shop?.before?.pages], ['/shop/', 3, 1])
  assert.equal(shop?.buckets.unreachable, 1)
  assert.deepEqual(
    shop?.weakest.map(({ path, sources, clicks }) => [path, sources, clicks]),
    [['/shop/new/b', 1, 90]],
  )
  assert.deepEqual(shop?.folders, [{ folder: '/shop/new/', pages: 2, clicks: 90 }])
  // The homepage needs no links to be found.
  assert.deepEqual(areas.find((area) => area.folder === '/')?.weakest, [])
  assert.equal(structureAreas(pages, null, 40)[0]?.before, null)
})
