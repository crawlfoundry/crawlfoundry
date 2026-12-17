import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readDomainReport } from '../../packages/core/src/providers/dataforseo-domain-report.ts'
import { readLinkReport } from '../../packages/core/src/providers/dataforseo-link-report.ts'

const day = '2024-03-19'
const domain = 'shop.example'
const rival = 'other.example'
const market = {
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} as const
const selection = { kind: 'domainSnapshot', market, domain, page: 1, from: day, to: day } as const
const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const metrics = { organic: { count: 4 } }
// A path piece of 40 or more letters and digits stays token-like for the page
// policy (ADR 0008). Readable slugs with hyphens are publishable.
const slug = '/blog/Q2hvb3NlUnVubmluZ1Nob2VzRm9yQmVnaW5uZXJzMjAyNA'
const result = (items: unknown[], total = items.length) => ({
  ...scope,
  target: domain,
  total_count: total,
  items_count: items.length,
  items,
})

await test('rivals omit own hosts and count only competitor rows', () => {
  const read = (names: string[], total?: number, target = domain) =>
    readDomainReport(
      'rivals',
      selection,
      {
        ...result(
          names.map((name) => ({ ...scope, domain: name, intersections: 2, metrics })),
          total,
        ),
        target,
      },
      day,
      10,
    )
  assert.deepEqual(read([domain, 'www.' + domain, rival]), {
    report: {
      type: 'rivals',
      rows: [{ domain: rival, intersections: 2, ownShared: { organic: { keywords: 4 } } }],
    },
    total: 1,
    partial: false,
  })
  assert.deepEqual(read([domain]), { report: { type: 'rivals', rows: [] }, total: 0, partial: false })
  assert.deepEqual(read([domain], 5), { report: { type: 'rivals', rows: [] }, total: 4, partial: true })
  assert.throws(() => read([rival], 1, rival))
  assert.throws(() => read([rival, rival]))
})

await test('ranking pages withhold unpublishable own addresses and reject foreign hosts', () => {
  const read = (...addresses: string[]) =>
    readDomainReport(
      'pages',
      selection,
      result(addresses.map((page_address) => ({ ...scope, page_address, metrics }))),
      day,
      10,
    )
  const value = read(
    'https://' + domain + slug,
    'https://user:secret@shop.example/a',
    'https://www.shop.example/shoes',
  )
  assert.deepEqual(value, {
    report: {
      type: 'pages',
      rows: [{ url: 'https://www.shop.example/shoes', organic: { keywords: 4 } }],
    },
    total: 3,
    partial: true,
  })
  assert.ok(!/secret|Q2hvb3NlUnVubmluZ/.test(JSON.stringify(value)))
  for (const address of [
    'https://' + rival + slug,
    'https://shop.example.other.example' + slug,
    'https://shop.example@other.example' + slug,
    'ftp://shop.example/a',
    'shop.example/a',
  ])
    assert.throws(() => read(address))
})

await test('gap rows with an unpublishable rival address are withheld and marked partial', () => {
  const hit = (url: string) => ({
    se_type: 'google',
    type: 'organic',
    domain: rival,
    url,
    rank_group: 2,
  })
  const row = (keyword: string, url: string) => ({
    ...scope,
    keyword_data: { ...scope, keyword },
    first_domain_serp_element: hit(url),
  })
  const items = [row('laufschuhe', 'https://' + rival + slug), row('schuhe', 'https://other.example/')]
  const data = { ...scope, target1: rival, target2: domain, total_count: 2, items_count: 2, items }
  const value = readDomainReport('gap', selection, data, day, 10, rival)
  assert.equal(value.partial, true)
  assert.equal(value.total, 2)
  assert.ok(value.report.type === 'gap')
  assert.deepEqual(
    value.report.rows.map(({ phrase, url }) => [phrase, url]),
    [['schuhe', 'https://other.example/']],
  )
})

await test('linked pages withhold unpublishable target addresses and reject foreign targets', () => {
  const page = (url: string, host = 'www.' + domain) => ({
    type: 'backlinks_domain_page',
    domain: host,
    page: url,
    page_summary: { backlinks: 2 },
  })
  const read = (...items: unknown[]) =>
    readLinkReport(
      'linkPages',
      { ...selection, kind: 'marketLinks' },
      { target: domain, total_count: items.length, items_count: items.length, items },
      day,
      10,
    )
  assert.deepEqual(
    read(page('https://www.shop.example' + slug), page('https://www.shop.example/shoes')),
    {
      report: { type: 'linkPages', rows: [{ links: 2, url: 'https://www.shop.example/shoes' }] },
      total: 2,
      partial: true,
    },
  )
  assert.deepEqual(read(page('https://www.shop.example' + slug)), {
    report: { type: 'linkPages', rows: [] },
    total: 1,
    partial: true,
  })
  for (const item of [
    page('https://' + rival + slug),
    page('https://' + rival + slug, rival),
    page('https://www.shop.example@other.example' + slug),
    page('ftp://www.shop.example/a'),
  ])
    assert.throws(() => read(item))
})
