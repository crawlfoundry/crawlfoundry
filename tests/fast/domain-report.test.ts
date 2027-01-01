import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainReport } from '@crawlfoundry/contracts/domain-report'
import { MarketReport } from '@crawlfoundry/contracts/market-reports'
import { standardRows } from '../../packages/core/src/market-plan.ts'
import {
  domainReportParams,
  readDomainReport,
} from '../../packages/core/src/providers/dataforseo-domain-report.ts'

const day = '2024-03-19'
const domain = 'shop.example'
const rival = 'other.example'
const selection = {
  kind: 'domainSnapshot',
  market: { market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
  domain,
  page: 1,
  from: day,
  to: day,
} as const
const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const metrics = { organic: { count: 8, etv: 0, pos_1: null, pos_51_60: 1 }, paid: null }
function result(items: unknown[]) {
  return { ...scope, target: domain, total_count: items.length, items_count: items.length, items }
}

await test('all domain lists keep a missing total unknown, even with usable rows', () => {
  const keyword_data = { ...scope, keyword: 'Rose' }
  const hit = { ...scope, type: 'organic', domain: rival, url: 'https://' + rival, rank_group: 1 }
  const examples = {
    totals: { metrics },
    pages: { page_address: 'https://' + domain, metrics },
    rivals: { domain: rival, intersections: 1 },
    history: { year: 2024, month: 2, metrics },
    lostKeywords: { keyword_data },
    gap: { keyword_data, first_domain_serp_element: hit },
  }
  for (const type of Object.keys(examples) as (keyof typeof examples)[]) {
    const target = type === 'gap' ? { target1: rival, target2: domain } : { target: domain }
    const read = (items: unknown[] | null, change = {}) =>
      readDomainReport(
        type,
        selection,
        { ...scope, ...target, total_count: null, items_count: items?.length ?? 0, items, ...change },
        day,
        1,
        type === 'gap' ? rival : undefined,
      )
    for (const items of [null, [], [examples[type]]]) {
      const out = read(items)
      assert.equal(out.report.rows.length, items?.length ?? 0, type)
      assert.ok(!('total' in out), type)
    }
    assert.throws(() => read(null, { items_count: 1 }))
    assert.throws(() => read([examples[type]], { total_count: 0 }))
    assert.throws(() => read(null, { total_count: 1 }))
  }
})

await test('lost keywords never inherit a live or guessed rank', () => {
  const { body } = domainReportParams('lostKeywords', domain, 3, day)
  assert.equal(body.historical_serp_mode, 'lost')
  assert.deepEqual(body.item_types, ['organic'])
  assert.deepEqual(body.filters, ['ranked_serp_element.serp_item.rank_group', '<=', 100])
  assert.deepEqual(body.order_by, ['ranked_serp_element.serp_item.rank_group,asc'])
  const read = (element: unknown) =>
    readDomainReport(
      'lostKeywords',
      selection,
      result([
        {
          keyword_data: { ...scope, keyword: 'Rose' },
          ranked_serp_element: element,
        },
      ]),
      day,
      3,
    ).report.rows
  assert.deepEqual(read(null), [{ phrase: 'Rose', url: null, position: null }])
  const url = 'https://' + domain + '/rose'
  const hit = { type: 'organic', domain, url }
  assert.deepEqual(read({ is_lost: true, serp_item: hit }), [{ phrase: 'Rose', url, position: null }])
  assert.deepEqual(read({ is_lost: true, serp_item: { ...hit, rank_group: 8 } }), [
    { phrase: 'Rose', url, position: 8 },
  ])
  assert.throws(() => read({ is_lost: false, serp_item: hit }))
  assert.throws(() => read({ is_lost: true, serp_item: { ...hit, domain: rival } }))
})

await test('lost keywords count unusable hits separately from the supplier limit', () => {
  const row = (hit: object, lost = true) => ({
    keyword_data: { ...scope, keyword: 'Rose' },
    ranked_serp_element: { is_lost: lost, serp_item: { domain, type: 'organic', ...hit } },
  })
  const answer = result([
    row({ rank_group: 101 }),
    row({ rank_group: 100 }),
    row({ is_malicious: true }),
    row({}, false),
    row({ url: 'https://other.example/rose' }),
    { ...row({}), language_code: 'en' },
    null,
  ])
  const read = (change = {}) =>
    readDomainReport('lostKeywords', selection, { ...answer, ...change }, day, 7)
  assert.deepEqual(read(), {
    report: { type: 'lostKeywords', rows: [{ phrase: 'Rose', url: null, position: 100 }] },
    total: 7,
    skipped: 6,
    partial: true,
  })
  assert.equal(read({ total_count: 70 }).skipped, 6)
  assert.throws(() => read({ target: rival }))
  assert.throws(() => read({ items_count: 1 }))
})

await test('history uses completed UTC months and detects gaps, duplicates and extra months', () => {
  const { body } = domainReportParams('history', domain, 2, day)
  assert.equal(body.date_from, '2024-01-01')
  assert.equal(body.date_to, '2024-02-29')
  assert.equal(body.include_clickstream_data, false)
  assert.ok(!('limit' in body) && !('offset' in body))
  assert.equal(domainReportParams('history', domain, 120, day).body.date_from, '2020-10-01')
  assert.throws(() => domainReportParams('history', domain, 121, day))
  const read = (...months: number[]) =>
    readDomainReport(
      'history',
      selection,
      result(months.map((month) => ({ ...scope, year: 2024, month, metrics }))),
      day,
      2,
    )
  assert.equal(read(2).partial, true)
  assert.deepEqual(read(2, 1).report.rows[0], {
    month: '2024-01-01',
    organic: { keywords: 8, traffic: 0 },
  })
  assert.throws(() => read(1, 1))
  assert.throws(() => read(3))
})

await test('empty historical months leave gaps without discarding real zeros or weakening scope', () => {
  const empty = { ...scope, year: 2024, month: 1, metrics: { organic: null, paid: null } }
  const measured = { ...scope, year: 2024, month: 2, metrics }
  const read = (...rows: unknown[]) => readDomainReport('history', selection, result(rows), day, 2)
  const delivery = read(measured, empty)
  assert.equal(delivery.partial, true)
  assert.equal(delivery.total, 2)
  assert.deepEqual(delivery.report.rows, [{ month: '2024-02-01', organic: { keywords: 8, traffic: 0 } }])
  assert.deepEqual(read({ ...empty, metrics: null }).report.rows, [])
  assert.throws(() => read(empty, empty))
  assert.throws(() => read(measured, { ...empty, month: 3 }))
  assert.throws(() => read(measured, { ...empty, language_code: 'en' }))
  assert.throws(() => read(measured, { ...empty, metrics: { organic: { count: -1 } } }))
})

await test('totals keep zeros and distinguish unknown values from complete buckets', () => {
  const organic = { ...metrics.organic, pos_61_70: 1, pos_71_80: 1, pos_81_90: 0, pos_91_100: 0 }
  const value = result([{ ...scope, metrics: { organic, paid: { count: 0 } } }])
  const read = (input: unknown) => readDomainReport('totals', selection, input, day, 1)
  assert.deepEqual(read(value).report.rows, [
    { organic: { keywords: 8, traffic: 0, pos51_100: 3 }, paid: { keywords: 0 } },
  ])
  assert.throws(() => read({ ...value, language_code: 'en' }))
  assert.throws(() => read({ ...value, target: rival }))
  assert.throws(() => read({ ...value, items_count: 2 }))
  assert.throws(() => DomainReport.parse({ type: 'totals', rows: [{ organic: { private: 1 } }] }))
})

await test('pages bind public hosts and remove query strings', () => {
  const read = (page_address: string) =>
    readDomainReport('pages', selection, result([{ ...scope, page_address, metrics }]), day, 10)
  const value = read('https://shop.example/path?q=private')
  assert.equal(value.partial, true)
  assert.deepEqual(value.report.rows, [
    { url: 'https://shop.example/path', organic: { keywords: 8, traffic: 0 } },
  ])
  assert.throws(() => read('https://other.example/path'))
})

await test('shared target, shared rival and full rival metrics remain separate', () => {
  const data = result([
    {
      ...scope,
      domain: rival,
      intersections: 4,
      metrics,
      competitor_metrics: { organic: { count: 4 } },
      full_domain_metrics: { paid: { count: 9 } },
    },
  ])
  assert.deepEqual(readDomainReport('rivals', selection, data, day, 10).report.rows, [
    {
      domain: rival,
      intersections: 4,
      ownShared: { organic: { keywords: 8, traffic: 0 } },
      shared: { organic: { keywords: 4 } },
      full: { paid: { keywords: 9 } },
    },
  ])
})

await test('organic gaps require a hit for the rival alone in the approved market', () => {
  const { body } = domainReportParams('gap', domain, 10, day, rival)
  assert.equal(body.target1, rival)
  assert.equal(body.target2, domain)
  assert.equal(body.intersections, false)
  assert.deepEqual(body.item_types, ['organic'])
  const hit = {
    se_type: 'google',
    type: 'organic',
    domain: rival,
    url: 'https://other.example/',
    rank_group: 2,
  }
  const keyword = { ...scope, keyword: 'schuhe', keyword_info: { search_volume: 40, cpc: '1.23' } }
  const data = { ...scope, target1: rival, target2: domain, total_count: 1, items_count: 1 }
  const read = (changes = {}) =>
    readDomainReport(
      'gap',
      selection,
      {
        ...data,
        items: [{ ...scope, keyword_data: keyword, first_domain_serp_element: hit, ...changes }],
      },
      day,
      10,
      rival,
    )
  const report = read().report
  assert.ok(report.type === 'gap')
  assert.equal(report.rows[0]?.stats?.volume, 40)
  assert.equal(report.rows[0]?.stats?.cpc?.minor, 123)
  assert.throws(() => read({ second_domain_serp_element: hit }))
  assert.throws(() => read({ keyword_data: { ...keyword, language_code: 'fr' } }))
  assert.throws(() => read({ first_domain_serp_element: { ...hit, domain } }))
})

await test('a pool filter asks only for named rivals and binds the delivery to them', () => {
  const pool = ['a-rival.example', rival] as const
  const { body } = domainReportParams('rivals', domain, 2, day, undefined, pool)
  assert.deepEqual(body.filters, ['domain', 'in', [...pool]])
  assert.equal(body.limit, 2)
  assert.ok(!('filters' in domainReportParams('rivals', domain, 2, day).body))
  assert.throws(() => domainReportParams('pages', domain, 2, day, undefined, pool))
  assert.throws(() => domainReportParams('rivals', domain, 2, day, undefined, [rival, 'a.example']))
  const row = (name: string) => ({ ...scope, domain: name, intersections: 1 })
  const read = (names: string[]) =>
    readDomainReport('rivals', selection, result(names.map(row)), day, 2, undefined, pool)
  assert.deepEqual(read([rival]).report, {
    type: 'rivals',
    domains: [...pool],
    rows: [{ domain: rival, intersections: 1 }],
  })
  assert.throws(() => read(['stranger.example']))
  assert.equal(standardRows('domainSnapshot', { type: 'rivals', domains: [...pool] }), 2)
  assert.ok(MarketReport.safeParse({ type: 'rivals', domains: [...pool] }).success)
  assert.ok(!MarketReport.safeParse({ type: 'rivals', domains: [rival, 'a.example'] }).success)
  assert.ok(!MarketReport.safeParse({ type: 'pages', domains: [rival] }).success)
  assert.deepEqual(MarketReport.parse({ type: 'rivals', domains: ['Other.example'] }).domains, [
    'other.example',
  ])
})

await test('the top pages request puts highest traffic first', () => {
  assert.deepEqual(domainReportParams('pages', domain, 100, day).body.order_by, [
    'metrics.organic.etv,desc',
  ])
})
