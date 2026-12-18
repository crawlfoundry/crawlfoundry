import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import { MarketLink } from '@crawlfoundry/contracts/documents'
import { LinkReport, linkReportScope } from '@crawlfoundry/contracts/link-report'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { anchorKind, linkScore } from '../../packages/core/src/backlinks.ts'
import {
  linkReportParams,
  readLinkReport,
} from '../../packages/core/src/providers/dataforseo-link-report.ts'

const target = 'shop.example'
const day = '2024-03-31'
const selection = {
  kind: 'marketLinks',
  domain: target,
  market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
  from: day,
  to: day,
  page: 1,
} as const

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
  assert.ok(healthy.total > spammy.total)
  assert.ok(healthy.total >= 0 && healthy.total <= 100)
  assert.equal(anchorKind('Shop Example', target), 'brand')
  assert.equal(anchorKind('https://shop.example/rosen', target), 'url')
  assert.equal(anchorKind(null, target), 'empty')
})
