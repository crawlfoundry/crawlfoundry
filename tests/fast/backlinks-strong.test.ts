import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { backlinkReport, filterDomains } from '@crawlfoundry/contracts/backlink-check'
import { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { dayMs, readView, type Read } from '../../packages/core/src/backlinks-analysis.ts'
import { redirectFinder } from '../../packages/core/src/page-matches.ts'
import { readTable } from '../../packages/core/src/backlinks.ts'

const workspaceId = WorkspaceId.parse('10000000-0000-4000-8000-000000000001')
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const domain = 'garten.example'
const now = '2026-12-24'
const earlier = '2026-11-09'
const day = (from: string, days: number) =>
  new Date(Date.parse(from) + days * dayMs).toISOString().slice(0, 10)

const saved = <T>(date: string, report: T) => ({ date, partial: false, total: undefined, report })
const totals = (date: string, domains: number) =>
  saved(date, {
    type: 'linkTotals' as const,
    rows: [{ links: domains * 4, rank: 412, domains, nofollow: 40, broken: 4, spam: 18, ips: domains }],
  })
const referrers = (date: string, ranks: Record<string, number>) =>
  saved(date, {
    type: 'referrers' as const,
    rows: Object.entries(ranks).map(([name, rank]) => ({
      domain: name + '.example',
      links: 3,
      rank,
      first: '2025-01-01',
    })),
  })
const anchors = (date: string) =>
  saved(date, { type: 'anchors' as const, rows: [{ anchor: 'Rosen', links: 9, domains: 3 }] })

const before = { a: 710, b: 600, c: 590, d: 450, e: 120, weg: 800, mittel: 450 }
const today = { a: 710, b: 600, c: 590, d: 450, e: 120 }
// Fast growth up to the earlier check, slow growth since then.
const course = saved(now, {
  type: 'linkDays' as const,
  rows: Array.from({ length: 120 }, (_, i) => {
    const date = day(now, i - 120)
    return { date, links: 400, domains: date < earlier ? 100 + i : 176, rank: 400 }
  }),
})
const empty: Read['data'] = {
  reports: {
    linkTotals: [],
    anchors: [],
    referrers: [],
    linkPages: [],
    linkHistory: [],
    linkDays: [],
    linkChanges: [],
  },
  links: [],
  lost: [],
  selected: [],
}
const data = (reports: Partial<Read['data']['reports']> = {}): Read['data'] => ({
  ...empty,
  reports: {
    ...empty.reports,
    linkTotals: [totals(now, 176), totals(earlier, 170)],
    referrers: [referrers(now, today), referrers(earlier, before)],
    anchors: [anchors(now), anchors(earlier)],
    linkDays: [course],
    ...reports,
  },
})
const read = (at: string, from = data()): Read => ({
  domain,
  own: true,
  at,
  window: windowEnding(Date.parse(at) - dayMs, 30),
  data: from,
})
const view = (at: string, from?: Read['data']) => readView(read(at, from), market, workspaceId)
const table = (filter: string, from?: Read['data']) =>
  readTable({
    ...read(now, from),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'domains', filter }),
  })

await test('the change of the link strength is the difference of the two checks it compares', () => {
  const [last, first] = [view(now).score, view(earlier).score]
  assert.ok(last && first)
  assert.equal(last.total, 63)
  assert.notEqual(last.parts.momentum, first.parts.momentum)
  assert.equal(last.change, last.total - first.total)
})

await test('checks with different known figures show no change', () => {
  for (const partial of [
    { referrers: [referrers(now, today)] },
    { anchors: [anchors(now)] },
    { linkDays: [saved(now, { ...course.report, rows: course.report.rows.slice(-30) })] },
  ]) {
    const { score } = view(now, data(partial))
    assert.equal(score?.total, 63)
    assert.equal(score?.change, null)
  }
})

await test('strong means an authority of 60 or more in the card, its list and the lost domains', () => {
  const { authority, steps } = view(now)
  // The card counts the four bars from 60 on as strong.
  const counted = authority?.buckets.slice(6).reduce((sum, count) => sum + count, 0)
  const strong = table('strong')
  assert.ok(strong.table === 'domains')
  // The lost domain with an authority of 80 is not part of the card.
  assert.deepEqual(
    strong.rows.map((row) => row.domain),
    ['a.example', 'b.example'],
  )
  assert.equal(counted, 2)
  assert.equal(strong.counts.strong, counted)
  assert.deepEqual(
    steps.find((step) => step.id === 'lost'),
    { id: 'lost', count: 2, detail: 1 },
  )
})

await test('the free check lists strong domains from 60 and rates them as before', () => {
  const report = backlinkReport({
    domain,
    date: now,
    totals: { links: 9, rank: 312, domains: 5 },
    referrers: { total: 5, rows: referrers(now, today).report.rows },
  })
  assert.deepEqual(
    filterDomains(report.domains, 'strong').map((row) => row.domain),
    ['a.example', 'b.example'],
  )
  assert.deepEqual([report.strength.strong, report.strength.rating], [4, 'medium'])
})

const singleList = (size: number): Read['data']['links'][number] => ({
  domain,
  market,
  date: now,
  origin: 'snapshot',
  source: 'sample',
  kind: 'marketLinks',
  partial: false,
  gone: [],
  held: size,
  links: Array.from({ length: size }, (_, i) => ({
    from: 'https://other.example/' + i,
    to: 'https://garten.example/missing',
    status: 404,
    first: null,
    lost: null,
    anchor: null,
    follow: null,
  })),
})

await test('a folder alone, a different site and tied paths do not identify a redirect', () => {
  const site = 'https://garten.example'
  const find = redirectFinder([site + '/shop/rosen', site + '/blog/rosen', site + '/pflege'])
  assert.equal(find(site + '/rosen'), undefined)
  assert.equal(find(site + '/shop/tulpen'), undefined)
  assert.equal(find('https://fremd.example/alt/pflege'), undefined)
  assert.equal(find(site + '/alt/pflege'), site + '/pflege')
  assert.equal(find(site + '/pflege'), undefined)
  const unique = redirectFinder([site + '/airride-nachruesten/'])
  assert.equal(unique(site + '/airride/'), site + '/airride-nachruesten/')
})

await test('redirects keep the host, short folders and regional language', () => {
  const site = 'https://garten.example'
  for (const folder of ['de', 'de-at', 'x', '42']) {
    const target = site + '/' + folder + '/rosen'
    const find = redirectFinder([target])
    assert.equal(find(site + '/' + folder + '/rosen-alt'), target)
    for (const other of ['en', 'de-ch', 'at-de', 'y', '24', 'archiv'])
      assert.equal(find(site + '/' + other + '/rosen-alt'), undefined)
    assert.equal(find(site + '/rosen-alt'), undefined)
    assert.equal(find('https://www.garten.example/' + folder + '/rosen-alt'), undefined)
    assert.equal(find('https://shop.garten.example/' + folder + '/rosen-alt'), undefined)
  }
})

await test('reported broken links without a status count in both the step and the page filter', () => {
  const url = 'https://garten.example/alt'
  const rows = [
    { url, links: 2, broken: 2 },
    { url: url + '-leer', links: 0, status: 404 },
    { url: url + '-neu', links: 3, status: 200 },
  ]
  const from = data({ linkPages: [saved(now, { type: 'linkPages', rows })] })
  const pages = readTable({
    ...read(now, from),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'pages', filter: 'broken' }),
  })
  assert.ok(pages.table === 'pages')
  assert.deepEqual(
    pages.rows.map((row) => row.url),
    [url],
  )
  assert.deepEqual(
    view(now, from).steps.find((step) => step.id === 'broken'),
    {
      id: 'broken',
      count: pages.total,
      detail: 2,
    },
  )
})

await test('without a page report the broken step and the list group active links by target', () => {
  const from = { ...empty, links: [singleList(2)] }
  const pages = readTable({
    ...read(now, from),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'pages', filter: 'broken' }),
  })
  assert.ok(pages.table === 'pages')
  assert.equal(pages.rows[0]?.broken, 2)
  const domains = readTable({
    ...read(now, { ...data({ referrers: [referrers(now, { other: 600 })] }), links: [singleList(3)] }),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'domains' }),
  })
  assert.ok(domains.table === 'domains')
  assert.equal(domains.rows[0]?.broken, 3)
  assert.deepEqual(view(now, from).steps, [{ id: 'broken', count: 1, detail: 2 }])
  assert.deepEqual(
    pages.rows.map((row) => [row.status, row.links]),
    [[404, 2]],
  )
})

await test('a shortened list counts stored rows before filters, even without a supplier total', () => {
  const result = table('lost', data({ referrers: [{ ...referrers(now, today), partial: true }] }))
  assert.partialDeepStrictEqual(result, { loaded: 5, partial: true, reported: null, total: 0 })
})

await test('a missing daily domain figure keeps the monthly count unknown in either order', () => {
  const linkHistory = [
    saved(now, { type: 'linkHistory' as const, rows: [{ date: '2026-11-30', links: 200 }] }),
  ]
  const rows: Read['data']['reports']['linkChanges'][number]['report']['rows'] = [
    { date: '2026-11-01', newLinks: 4, lostLinks: 2, newDomains: 2 },
    { date: '2026-11-30', newLinks: 1, lostLinks: 2, lostDomains: 1 },
  ]
  const series = (values: typeof rows) =>
    view(
      now,
      data({
        linkHistory,
        linkChanges: [{ ...saved(now, { type: 'linkChanges' as const, rows: values }), total: 90 }],
      }),
    ).months?.points.at(-1)
  assert.partialDeepStrictEqual(series(rows), {
    date: '2026-11-30',
    newLinks: 5,
    lostLinks: 4,
    newDomains: null,
    lostDomains: null,
  })
  assert.partialDeepStrictEqual(series(rows.map((row) => ({ newDomains: 0, lostDomains: 0, ...row }))), {
    newDomains: 2,
    lostDomains: 1,
  })
})

await test('a change series ends the day before purchase, even in a newer daily chart', () => {
  const changes = (date: string) =>
    view(
      now,
      data({
        linkChanges: [{ ...saved(date, { type: 'linkChanges' as const, rows: [] }), total: 90 }],
      }),
    )
  assert.equal(changes(earlier).changes, null)
  const partial = changes(day(now, -5))
  assert.equal(partial.changes?.until, day(now, -6))
  assert.equal(partial.course?.points.at(-1)?.newLinks, null)
  assert.equal(partial.course?.points.at(-6)?.newLinks, 0)
})

await test('a domain with unknown follow state has no nofollow count in a folder', () => {
  const result = readTable({
    ...read(now, { ...empty, links: [singleList(1)] }),
    workspaceId,
    query: BacklinkTableQuery.parse({
      domain,
      span: 30,
      table: 'domains',
      target: { scope: 'page', path: '/missing' },
    }),
  })
  assert.ok(result.table === 'domains')
  assert.equal(result.rows[0]?.nofollow, null)
})

await test('an absent supplier rank does not enter the weakest band', () => {
  const list = singleList(1)
  list.links[0]!.authority = { name: 'rank', value: 0, max: 1000 }
  const result = readTable({
    ...read(now, { ...empty, links: [list] }),
    workspaceId,
    query: BacklinkTableQuery.parse({ domain, span: 30, table: 'links' }),
  })
  assert.ok(result.table === 'links')
  assert.equal(result.rows[0]?.authority, null)
  assert.equal(result.groups?.bands[0], 0)
})
