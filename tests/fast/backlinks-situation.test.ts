import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strongFrom } from '@crawlfoundry/contracts/backlink-check'
import { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import { MarketLink } from '@crawlfoundry/contracts/documents'
import { LinkReport, linkReportScope } from '@crawlfoundry/contracts/link-report'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { sort } from '../../packages/core/src/backlinks-analysis.ts'
import { anchorKind, linkScore, readTable } from '../../packages/core/src/backlinks.ts'
import {
  linkReportParams,
  readLinkReport,
} from '../../packages/core/src/providers/dataforseo-link-report.ts'
import { target, day, selection } from './link-report-fixture.ts'

await test('daily series end yesterday, keep their own fields and reject days outside the range', () => {
  const days = linkReportParams('linkDays', target, 3, day).body
  assert.deepEqual(days, {
    target,
    include_subdomains: true,
    rank_scale: 'one_thousand',
    group_range: 'day',
    date_from: '2024-03-28',
    date_to: '2024-03-30',
  })
  const changes = linkReportParams('linkChanges', target, 3, day).body
  assert.ok(!('rank_scale' in changes))
  assert.throws(() => linkReportParams('linkChanges', target, 1001, day))
  const range = { date_from: '2024-03-28', date_to: '2024-03-30', group_range: 'day' }
  const item = (date: string) => ({
    type: 'backlinks_timeseries_new_lost_summary',
    date: date + ' 00:00:00 +00:00',
    new_backlinks: 4,
    lost_backlinks: 1,
    new_referring_domains: 2,
    lost_referring_domains: null,
  })
  const data = { target, items_count: 1, items: [item('2024-03-29')], ...range }
  const out = readLinkReport('linkChanges', selection, data, day, 3)
  assert.deepEqual(out.report.rows, [{ date: '2024-03-29', newLinks: 4, lostLinks: 1, newDomains: 2 }])
  assert.throws(() =>
    readLinkReport('linkChanges', selection, { ...data, items: [item('2024-03-31')] }, day, 3),
  )
  assert.throws(() => readLinkReport('linkChanges', selection, { ...data, date_to: day }, day, 3))
})

await test('stored daily reports never contain the day of the fetch and rows follow completed days', () => {
  const report = LinkReport.parse({ type: 'linkDays', rows: [{ date: '2024-03-30', links: 3 }] })
  assert.ok(linkReportScope(report, target, day))
  assert.ok(!linkReportScope(report, target, '2024-03-30'))
  assert.throws(() =>
    LinkReport.parse({
      type: 'linkChanges',
      rows: [
        { date: '2024-03-30', newLinks: 1, lostLinks: 0 },
        { date: '2024-03-29', newLinks: 1, lostLinks: 0 },
      ],
    }),
  )
  assert.equal(reportRowLimit('linkDays', 5000, '2019-01-11'), 10)
})

await test('single links keep optional supplier facts within bounds', () => {
  const base = {
    from: 'https://a.example/x',
    to: 'https://shop.example/',
    anchor: 'Shop',
    follow: true,
    first: null,
    lost: null,
  }
  assert.ok(
    MarketLink.safeParse({
      ...base,
      attributes: ['nofollow'],
      type: 'image',
      position: 'footer',
      domainRank: 640,
      country: 'DE',
      spam: 12,
      seen: day,
    }).success,
  )
  assert.ok(!MarketLink.safeParse({ ...base, domainRank: 1001 }).success)
  assert.ok(!MarketLink.safeParse({ ...base, country: 'de' }).success)
  assert.ok(!MarketLink.safeParse({ ...base, spam: 101 }).success)
})

await test('lists accept only their own filters and sort columns', () => {
  const query = { domain: target, span: 30 as const, table: 'domains' as const }
  assert.ok(BacklinkTableQuery.safeParse({ ...query, filter: 'spam', sort: 'authority' }).success)
  assert.ok(!BacklinkTableQuery.safeParse({ ...query, filter: 'brand' }).success)
  assert.ok(!BacklinkTableQuery.safeParse({ ...query, sort: 'anchor' }).success)
  assert.ok(!BacklinkTableQuery.safeParse({ ...query, size: 30 }).success)
  assert.ok(!BacklinkTableQuery.safeParse({ ...query, span: 60 }).success)
})

await test('link strength weighs measured parts and names one next step', () => {
  const none = linkScore(
    { authority: null, domains: 0, links: 0, nofollow: null, spam: null, broken: null, ips: null },
    { strongShare: null, topAnchorShare: null, growth: null },
  )
  assert.ok(none)
  assert.equal(none.total, 0)
  assert.equal(none.action, 'earnFirstLinks')
  const healthy = linkScore(
    { authority: 60, domains: 400, links: 2400, nofollow: 300, spam: 5, broken: 0, ips: 380 },
    { strongShare: 0.4, topAnchorShare: 0.1, growth: 0.05 },
  )
  const spammy = linkScore(
    { authority: 60, domains: 400, links: 2400, nofollow: 300, spam: 80, broken: 0, ips: 380 },
    { strongShare: 0.4, topAnchorShare: 0.1, growth: 0.05 },
  )
  assert.ok(healthy && spammy)
  assert.ok(healthy.total > spammy.total)
  assert.ok(healthy.total >= 0 && healthy.total <= 100)
  assert.equal(anchorKind('Shop Example', target), 'brand')
  assert.equal(anchorKind('https://shop.example/rosen', target), 'url')
  assert.equal(anchorKind(null, target), 'empty')
})

// ---------------------------------------------------------------- one folder

const now = '2026-12-20'
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
// One saved page of a list. Without more pages it is the whole list.
const saved = (date: string, partial: boolean, links: object[], total = links.length, parts = 1) => ({
  kind: 'marketLinks' as const,
  workspace_id: 'site',
  list: date,
  day: date,
  page: 1,
  parts,
  stored: parts === 1 ? links.length : total,
  whole: !partial,
  total,
  body: {
    kind: 'marketLinks',
    domain: target,
    date,
    market,
    source: 'Backlinks',
    origin: 'snapshot',
    delivery: 'purchase',
    globalLinks: true,
    partial,
    total,
    links,
  },
})
const link = (from: string, path: string, first = '2024-01-01', anchor = 'Rosen') => ({
  from: 'https://' + from + '.example/post',
  to: 'https://' + target + path,
  anchor,
  follow: true,
  first,
  lost: null,
  domainRank: 700,
})
type Documents = Parameters<typeof sort>[0]
function table(documents: object[], query: object) {
  return readTable({
    domain: target,
    own: false,
    at: now,
    window: windowEnding(Date.parse(now) - 86400000, 30),
    data: sort(documents as Documents, target),
    workspaceId: crypto.randomUUID() as Parameters<typeof readTable>[0]['workspaceId'],
    query: BacklinkTableQuery.parse({
      domain: target,
      span: 30,
      target: { scope: 'folder', path: '/blog' },
      ...query,
    }),
  })
}

await test('a folder keeps new and lost links of the whole list and counts them itself', () => {
  const documents = [
    saved(now, false, [
      link('a', '/blog/x', '2026-12-10'),
      link('b', '/blog'),
      link('c', '/blogger', '2026-12-10'),
    ]),
    saved('2026-11-20', false, [link('b', '/blog'), link('d', '/blog/alt'), link('e', '/shop')]),
  ]
  const links = table(documents, { table: 'links' })
  assert.deepEqual(
    [links.counts.all, links.counts.new, links.counts.lost, links.loaded, links.partial],
    [3, 1, 1, 3, false],
  )
  assert.ok(links.rows.every((row) => 'to' in row && row.to.includes('/blog')))
  assert.ok(!JSON.stringify(links.rows).includes('/blogger'))
})

await test('sort and pages of a folder leave no gap and no double row', () => {
  const documents = [
    saved(
      now,
      true,
      Array.from({ length: 60 }, (_, i) => link('r' + i, i % 2 ? '/blog/' + i : '/shop/' + i)),
      48200,
    ),
  ]
  const pages = [1, 2, 3].map((page) =>
    table(documents, { table: 'links', size: 10, page, sort: 'from', descending: false }),
  )
  const seen = pages.flatMap((page) => page.rows.map((row) => ('from' in row ? row.from : '')))
  assert.equal(seen.length, 30)
  assert.equal(new Set(seen).size, 30)
  assert.deepEqual([pages[0]?.total, pages[0]?.loaded, pages[0]?.reported], [30, 60, 48200])
})

await test('domains and anchors of a folder are counted from the saved links', () => {
  const documents = [
    saved(
      now,
      true,
      [link('a', '/blog/x'), link('a', '/blog/y', '2023-01-01', 'Tulpen'), link('b', '/shop')],
      900,
    ),
  ]
  const domains = table(documents, { table: 'domains' })
  assert.deepEqual(
    domains.rows.map((row) => 'domain' in row && 'spam' in row && [row.domain, row.links, row.spam]),
    [['a.example', 2, null]],
  )
  assert.equal(domains.partial, true)
  assert.equal(table(documents, { table: 'anchors' }).total, 2)
  assert.ok(
    !BacklinkTableQuery.safeParse({
      domain: target,
      span: 30,
      table: 'domains',
      filter: 'lost',
      target: { scope: 'folder', path: '/blog' },
    }).success,
  )
  // Without saved links there is no day, and the page names what is missing.
  assert.equal(table([], { table: 'domains' }).date, null)
})

await test('a strong domain of a folder is one from the shared limit on, by its best link', () => {
  const ranked = (from: string, path: string, authority: number) => ({
    ...link(from, path),
    domainRank: authority * 10,
  })
  const strong = table(
    [
      saved(now, false, [
        ranked('a', '/blog/x', strongFrom),
        ranked('b', '/blog/x', strongFrom - 1),
        ranked('c', '/blog/x', strongFrom - 1),
        ranked('c', '/blog/y', strongFrom + 1),
        ranked('d', '/shop', 90),
      ]),
    ],
    { table: 'domains', filter: 'strong', sort: 'domain', descending: false },
  )
  assert.deepEqual(
    strong.rows.map((row) => 'domain' in row && row.domain),
    ['a.example', 'c.example'],
  )
  assert.deepEqual([strong.counts.all, strong.counts.strong], [3, 2])
})

await test('a list longer than the view says so for a folder and never exports counted rows in parts', () => {
  const folder = { scope: 'folder', path: '/blog' }
  const documents = [saved(now, true, [link('a', '/blog/x'), link('b', '/shop')], 25000, 25)]
  const links = table(documents, { table: 'links' })
  assert.deepEqual(
    [links.total, links.loaded, links.partial, links.excerpt],
    [1, 2, true, { parts: 25, rows: 25000 }],
  )
  for (const name of ['domains', 'anchors']) {
    const counted = table(documents, { table: name })
    assert.deepEqual(
      [counted.total, counted.excerpt, counted.partial, counted.reported],
      [1, undefined, true, 25000],
    )
    const query = { domain: target, span: 30, table: name, part: 2 }
    assert.ok(BacklinkTableQuery.safeParse(query).success)
    assert.ok(!BacklinkTableQuery.safeParse({ ...query, target: folder }).success)
  }
})

await test('a list fetched for the folder counts links only when it holds all of a domain', () => {
  const blog = { scope: 'folder', path: '/blog' }
  const list = (type: 'targetReferrers' | 'targetLinks', day = now, extra: object = {}) => ({
    id: crypto.randomUUID(),
    type,
    date: day,
    partial: true,
    total: 90,
    rows: [
      link('a', '/blog/x', '2026-12-10'),
      link('a', '/blog/y'),
      { ...link('b', '/'), toCut: true as const },
    ],
    ...extra,
  })
  type Fetched = NonNullable<Parameters<typeof readTable>[0]['fetched']>
  const read = (lists: object[], query: object, saved: object[] = []) =>
    readTable({
      domain: target,
      own: false,
      at: now,
      window: windowEnding(Date.parse(now) - 86400000, 30),
      data: sort(saved as Documents, target),
      workspaceId: crypto.randomUUID() as Parameters<typeof readTable>[0]['workspaceId'],
      query: BacklinkTableQuery.parse({ domain: target, span: 30, target: blog, ...query }),
      fetched: lists as Fetched,
    })
  const one = list('targetReferrers')
  const all = list('targetLinks')

  const links = read([one, all], { table: 'links' })
  assert.deepEqual(links.fetched, { id: all.id, type: 'targetLinks' })
  assert.deepEqual([links.counts.all, links.counts.new, links.counts.lost], [3, 1, undefined])
  // An older bookmark of lost links shows the whole list instead of an empty one.
  assert.equal(read([all], { table: 'links', filter: 'lost' }).total, 3)
  assert.ok(links.rows.some((row) => 'toCut' in row && row.toCut))

  const domains = read([one, all], { table: 'domains' })
  assert.deepEqual(domains.fetched, { id: one.id, type: 'targetReferrers' })
  assert.ok(domains.rows.every((row) => 'links' in row && row.links === null))
  assert.deepEqual(
    read([all], { table: 'domains', sort: 'domain', descending: false }).rows.map(
      (row) => 'links' in row && row.links,
    ),
    [2, 1],
  )
  // Its strong domains follow the same limit.
  const weak = { ...one, rows: [{ ...link('a', '/blog/x'), domainRank: strongFrom * 10 - 10 }] }
  assert.equal(read([one], { table: 'domains', filter: 'strong' }).total, 2)
  assert.equal(read([weak], { table: 'domains', filter: 'strong' }).total, 0)
  // Anchor texts are counted from every link or not at all.
  assert.equal(read([one], { table: 'anchors' }).fetched, undefined)
  assert.equal(read([all], { table: 'anchors' }).fetched?.id, all.id)

  // A complete list of the domain that is as new wins, an excerpt does not.
  const whole = saved(now, false, [link('c', '/blog/z')])
  assert.equal(read([all], { table: 'links' }, [whole]).fetched, undefined)
  const excerpt = saved(now, true, [link('c', '/blog/z')], 900)
  assert.equal(read([all], { table: 'links' }, [excerpt]).fetched?.id, all.id)
  // The second delivery of a folder names no lost link either.
  const before = saved('2026-11-20', false, [link('d', '/blog/alt')])
  assert.equal(read([all], { table: 'links' }, [before]).counts.lost, undefined)
})
