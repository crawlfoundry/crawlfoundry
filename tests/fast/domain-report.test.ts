import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainReport } from '@crawlfoundry/contracts/domain-report'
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
