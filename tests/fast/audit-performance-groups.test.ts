import assert from 'node:assert/strict'
import { test } from 'node:test'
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
