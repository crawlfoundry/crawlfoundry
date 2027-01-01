import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  followShare,
  linkOrigins,
  LinkReport,
  linkReportScope,
} from '@crawlfoundry/contracts/link-report'
import {
  linkReportParams,
  readLinkReport,
} from '../../packages/core/src/providers/dataforseo-link-report.ts'
import { readLinkGap } from '../../packages/core/src/providers/dataforseo-link-gap.ts'
import { target, day, selection } from './link-report-fixture.ts'

const list = (item: unknown) => ({ target, total_count: 1, items_count: 1, items: [item] })
const anchor = { type: 'backlinks_anchor', anchor: 'News', backlinks: 3 }

await test('report requests bound rows and use only endpoint-specific fields', () => {
  const totals = linkReportParams('linkTotals', target, 1, day)
  assert.ok(!('limit' in totals.body) && !('offset' in totals.body))
  assert.throws(() => linkReportParams('linkTotals', target, 2, day))
  for (const type of ['anchors', 'referrers', 'linkPages'] as const) {
    const { body, defaults } = linkReportParams(type, target, 1000, day)
    assert.equal(body.limit, 1000)
    assert.equal(defaults.offset, 0)
    assert.deepEqual(body.order_by, type === 'linkPages' ? undefined : ['backlinks,desc'])
    assert.throws(() => linkReportParams(type, target, 1001, day))
    assert.throws(() => linkReportParams(type, target, 0, day))
  }
})

await test('summary keeps zeros and distinct nofollow dimensions without retaining raw metadata', () => {
  const result = readLinkReport(
    'linkTotals',
    selection,
    {
      target,
      rank: 0,
      backlinks: 13,
      broken_backlinks: 1,
      broken_pages: 1,
      referring_domains: 4,
      referring_domains_nofollow: 2,
      referring_links_attributes: { nofollow: 3 },
      referring_links_tld: { 'co.uk': 7, '': 2 },
      referring_links_platform_types: { blogs: 8 },
      info: { ip_address: '192.0.2.1' },
    },
    day,
    1,
  )
  assert.deepEqual(result, {
    report: {
      type: 'linkTotals',
      rows: [
        {
          rank: 0,
          links: 13,
          broken: 1,
          brokenPages: 1,
          domains: 4,
          nofollowDomains: 2,
          nofollow: 3,
          tlds: [{ name: 'co.uk', count: 7 }],
          platforms: [{ name: 'blogs', count: 8 }],
          attributes: [{ name: 'nofollow', count: 3 }],
        },
      ],
    },
    partial: true,
    total: 1,
  })
  assert.throws(() => LinkReport.parse({ type: 'linkTotals', rows: [{ links: 1, nofollow: 2 }] }))
  assert.throws(() => LinkReport.parse({ type: 'linkTotals', rows: [{ links: 1, info: {} }] }))
})

await test('anchors and referring domain gaps keep rows without an index total', () => {
  const site = { domain_intersection: { '1': { target: 'news.example', backlinks: 3 } } }
  for (const [entry, read] of [
    [anchor, (data: unknown) => readLinkReport('anchors', selection, data, day, 1)],
    [site, (data: unknown) => readLinkGap(selection, data, day, 1, 'other.example')],
  ] as const) {
    for (const total_count of [null, undefined]) {
      const data = { ...list(entry), total_count }
      const empty = read({ ...data, items_count: 0, items: null })
      assert.deepEqual(empty.report.rows, [])
      assert.ok(!('total' in empty))
      const found = read(data)
      assert.equal(found.report.rows.length, 1)
      assert.ok(!('total' in found))
      assert.throws(() => read({ ...data, items_count: 0 }))
      assert.throws(() => read({ ...data, total_count: 0 }))
    }
  }
})

await test('lists preserve missing values, page scope and the purchased row limit', () => {
  const data = list(anchor)
  const result = readLinkReport('anchors', selection, { ...data, total_count: 6 }, day, 1)
  assert.deepEqual(result, {
    report: { type: 'anchors', rows: [{ anchor: 'News', links: 3 }] },
    total: 6,
    partial: true,
  })
  for (const change of [
    { target: 'other.example' },
    { total_count: 0 },
    { items_count: 0 },
    { offset: 1 },
    { items: [anchor, anchor], total_count: 2, items_count: 2 },
    { items: [{ ...anchor, rank: 1001 }] },
  ])
    assert.throws(() => readLinkReport('anchors', selection, { ...data, ...change }, day, 1))
  assert.throws(() => readLinkReport('anchors', { ...selection, page: 2 }, data, day, 1))
  assert.throws(() => readLinkReport('referrers', selection, data, day, 1))
  const ref = { type: 'backlinks_referring_domain', domain: 'news.example', backlinks: 3 }
  const { report } = readLinkReport('referrers', selection, list(ref), day, 1)
  assert.equal(linkReportScope(report, 'news.example', day), false)
  assert.throws(() =>
    readLinkReport('referrers', selection, list({ ...ref, domain: 'www.' + target }), day, 1),
  )
})

await test('domain pages use nested metrics and remove query strings', () => {
  const page = {
    type: 'backlinks_domain_page',
    domain: target,
    page: 'https://shop.example/shop?src=x',
    status_code: 404,
    backlinks: 999,
    page_summary: { backlinks: 2, rank: 77 },
  }
  assert.deepEqual(readLinkReport('linkPages', selection, list(page), day, 1), {
    report: {
      type: 'linkPages',
      rows: [{ url: 'https://shop.example/shop', status: 404, links: 2, rank: 77 }],
    },
    total: 1,
    partial: true,
  })
  for (const change of [
    { page: 'https://other.example/' },
    { page_summary: null },
    { domain: 'other.example' },
  ])
    assert.throws(() => readLinkReport('linkPages', selection, list({ ...page, ...change }), day, 1))
})

await test('monthly data covers complete UTC months only, even in a leap year', () => {
  const range = { date_from: '2023-12-01', date_to: '2024-02-29', group_range: 'month' }
  const { body } = linkReportParams('linkHistory', target, 3, day)
  assert.deepEqual(body, { target, ...range, include_subdomains: true, rank_scale: 'one_thousand' })
  assert.equal(linkReportParams('linkHistory', target, 1, '2019-02-01').body.date_from, '2019-01-30')
  assert.throws(() => linkReportParams('linkHistory', target, 2, '2019-02-01'))
  assert.throws(() => linkReportParams('linkHistory', target, 121, '2035-02-01'))
  const entry = (date: string) => ({
    type: 'backlinks_timeseries_summary',
    date: date + ' 00:00:00 +00:00',
    backlinks: 0,
    backlinks_nofollow: 0,
  })
  const data = { ...list(entry('2024-02-29')), ...range }
  const out = readLinkReport('linkHistory', selection, data, day, 3)
  const unknown = { ...data, total_count: null }
  const course = readLinkReport('linkHistory', selection, unknown, day, 3)
  assert.deepEqual(course.report, out.report)
  assert.ok(!('total' in course))
  const empty = { ...unknown, items_count: 0, items: null }
  assert.deepEqual(readLinkReport('linkHistory', selection, empty, day, 3).report.rows, [])
  assert.deepEqual(out.report.rows, [{ date: '2024-02-29', links: 0, nofollow: 0 }])
  assert.ok(out.partial)
  for (const change of [
    { group_range: 'day' },
    { date_from: '2023-11-01' },
    { total_count: 4 },
    { items: [entry('2023-11-30')] },
    { items: [entry('2024-02-28')] },
    { items: [entry('2024-03-31')] },
    { items_count: 2, total_count: 2, items: [entry('2024-01-31'), entry('2024-01-31')] },
  ])
    assert.throws(() => readLinkReport('linkHistory', selection, { ...data, ...change }, day, 3))
})

await test('a nofollow count above its total on a small domain stays unknown and keeps the paid report', () => {
  const range = { date_from: '2023-12-01', date_to: '2024-02-29', group_range: 'month' }
  const entry = {
    type: 'backlinks_timeseries_summary',
    date: '2024-02-29 00:00:00 +00:00',
    backlinks: 10,
    backlinks_nofollow: 12,
    referring_domains: 3,
    referring_domains_nofollow: 5,
    rank: 40,
  }
  const out = readLinkReport('linkHistory', selection, { ...list(entry), ...range }, day, 3)
  assert.deepEqual(out.report.rows, [{ date: '2024-02-29', links: 10, domains: 3, rank: 40 }])
  const daily = { date_from: '2024-03-03', date_to: '2024-03-04', group_range: 'day' }
  const { body } = linkReportParams('linkDays', target, 2, '2024-03-05')
  assert.equal(body.date_from, daily.date_from)
  const rows = readLinkReport(
    'linkDays',
    { ...selection, from: '2024-03-05', to: '2024-03-05' },
    { ...list({ ...entry, date: '2024-03-04 00:00:00 +00:00' }), ...daily },
    '2024-03-05',
    2,
  )
  assert.deepEqual(rows.report.rows, [{ date: '2024-03-04', links: 10, domains: 3, rank: 40 }])
})

await test('origin groups leave a remainder of the total links', () => {
  assert.deepEqual(linkOrigins([{ name: 'de', count: 40 }], 100), [
    { name: 'de', count: 40 },
    { name: null, count: 60 },
  ])
})

await test('only supplied attributes establish zero nofollow links', () => {
  const read = (extra: object) => {
    const { report } = readLinkReport(
      'linkTotals',
      selection,
      { target, backlinks: 3, ...extra },
      day,
      1,
    )
    assert.ok(report.type === 'linkTotals' && report.rows[0])
    return followShare(report.rows[0])
  }
  assert.equal(read({}), null)
  assert.equal(read({ referring_links_attributes: { nofollow: null } }), null)
  assert.equal(read({ referring_links_attributes: { ugc: 2 } }), 100)
})
