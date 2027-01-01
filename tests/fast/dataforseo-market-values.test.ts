import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readMarketValues } from '@crawlfoundry/core/dataforseo'

const domain = 'shop.example'
const day = '2025-02-01'
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
} as const
const selection = { domain, kind: 'domainSnapshot', from: day, to: day, page: 1, market } as const
const links = { ...selection, kind: 'marketLinks' } as const
const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const hit = {
  se_type: 'google',
  type: 'organic',
  rank_group: 3,
  rank_absolute: 7,
  domain: 'www.shop.example',
  url: 'https://www.shop.example/shoes',
  etv: 12.75,
}
const ranking = {
  se_type: 'google',
  is_lost: false,
  serp_item: hit,
  last_updated_time: '2025-01-30 20:30:45 +00:00',
}
const keyword = {
  ...scope,
  keyword: 'Sportschuhe',
  keyword_info: {
    search_volume: 0,
    competition: 0.23,
    cpc: '1.045',
    monthly_searches: [{ year: 2025, month: 1, search_volume: 20 }],
  },
  keyword_properties: { keyword_difficulty: 0 },
  search_intent_info: { main_intent: 'commercial' },
}
const item = { se_type: 'google', keyword_data: keyword, ranked_serp_element: ranking }
const result = { ...scope, target: domain, items_count: 1, total_count: 1, items: [item] }

await test('ranked keywords preserve observed sparse organic ranks, traffic and optional metrics', () => {
  assert.deepEqual(readMarketValues(selection, result, day, 1), {
    kind: 'domainSnapshot',
    domain,
    date: day,
    market,
    source: 'Ranked keywords',
    origin: 'snapshot',
    depth: 100,
    partial: false,
    total: 1,
    rows: [
      {
        phrase: 'Sportschuhe',
        organic: [{ position: 3, absolute: 7, url: hit.url }],
        traffic: 12.75,
        stats: {
          volume: 0,
          competition: 23,
          difficulty: 0,
          cpc: { minor: 105, currency: 'USD' },
          intent: 'commercial',
          trend: [{ month: '2025-01-01', volume: 20 }],
        },
      },
    ],
  })
  const raw = {
    ...item,
    keyword_data: { ...scope, keyword: 'Laufschuhe' },
    ranked_serp_element: {
      ...ranking,
      serp_item: { ...hit, url: hit.url + '?token=secret#frag', etv: null },
    },
  }
  const out = readMarketValues(selection, { ...result, items: [raw] }, day, 1)
  assert.ok(out.kind === 'domainSnapshot' && out.partial)
  assert.deepEqual(out.rows, [
    { phrase: 'Laufschuhe', organic: [{ position: 3, absolute: 7, url: hit.url }] },
  ])
  assert.ok(readMarketValues(selection, { ...result, total_count: 60 }, day, 1).partial)
})

await test('ranked keywords keep result page types, rank changes and link strength', () => {
  const rich = {
    ...item,
    keyword_data: {
      ...keyword,
      avg_backlinks_info: {
        backlinks: 1534.66,
        dofollow: 980.04,
        referring_domains: 120.25,
        rank: 211.3,
        main_domain_rank: 402.9,
      },
    },
    ranked_serp_element: {
      ...ranking,
      serp_item_types: ['organic', 'featured_snippet', 'people_also_ask', 'organic', 'future_box'],
      serp_item: {
        ...hit,
        rank_changes: { previous_rank_absolute: 9, is_new: false, is_up: true, is_down: false },
        rank_info: { page_rank: 87, main_domain_rank: 310 },
        backlinks_info: { backlinks: 14, referring_domains: 5, dofollow: 9 },
      },
    },
  }
  const out = readMarketValues(selection, { ...result, items: [rich] }, day, 1)
  assert.ok(out.kind === 'domainSnapshot')
  const [row] = out.rows
  assert.deepEqual(row?.organic, [
    {
      position: 3,
      absolute: 7,
      url: hit.url,
      authority: { name: 'Page rank', value: 87, max: 1000 },
      change: { state: 'up', previous: 9 },
      links: { links: 14, domains: 5, follow: 9, domainRank: 310 },
    },
  ])
  // Unknown types are dropped. A missing AI answer stays unknown.
  assert.deepEqual(row?.serpTypes, ['featured_snippet', 'people_also_ask'])
  assert.deepEqual(row?.features, { snippet: 'present', local: 'absent' })
  assert.deepEqual(row?.serpLinks, {
    links: 1534.7,
    domains: 120.3,
    follow: 980,
    rank: 211.3,
    domainRank: 402.9,
  })
  const fresh = {
    ...rich,
    ranked_serp_element: {
      ...rich.ranked_serp_element,
      serp_item: {
        ...rich.ranked_serp_element.serp_item,
        rank_changes: { previous_rank_absolute: null, is_new: true, is_up: false, is_down: false },
      },
    },
  }
  const [newRow] = (readMarketValues(selection, { ...result, items: [fresh] }, day, 1) as typeof out)
    .rows
  assert.deepEqual(newRow?.organic?.[0]?.change, { state: 'new' })
  // Unreadable optional facts are absent and never reject the delivery.
  const odd = {
    ...rich,
    keyword_data: { ...keyword, avg_backlinks_info: { backlinks: 'many' } },
    ranked_serp_element: {
      ...ranking,
      serp_item_types: 'organic',
      serp_item: { ...hit, rank_changes: { previous_rank_absolute: 0 }, rank_info: { page_rank: 2000 } },
    },
  }
  const [plain] = (readMarketValues(selection, { ...result, items: [odd] }, day, 1) as typeof out).rows
  assert.deepEqual(plain?.organic, [{ position: 3, absolute: 7, url: hit.url }])
  assert.equal(plain?.serpTypes, undefined)
  assert.equal(plain?.serpLinks, undefined)
})

await test('a path that is not stored costs only the address, never the row or the list', () => {
  const at = (url: string, keywordText: string, host = 'www.shop.example') => ({
    ...item,
    keyword_data: { ...keyword, keyword: keywordText },
    ranked_serp_element: { ...ranking, serp_item: { ...hit, url, domain: host } },
  })
  const read = (...items: unknown[]) => {
    const total = items.length
    const list = { ...result, items, items_count: total, total_count: total }
    const out = readMarketValues(selection, list, day, 10)
    assert.ok(out.kind === 'domainSnapshot')
    return out
  }
  const base = 'https://www.shop.example'
  for (const path of ['/login', '/api/x', '/..', '/login?token=geheim', '/' + 'wort-'.repeat(500)])
    for (const place of [0, 1, 2]) {
      const list = [at(base + '/a', 'eins'), at(base + '/b', 'zwei')]
      list.splice(place, 0, at(base + path, 'konto'))
      const out = read(...list)
      assert.deepEqual([out.rows.length, out.partial, out.total], [3, false, 3], path.slice(0, 20))
      const [found] = out.rows[place]?.organic ?? []
      assert.deepEqual([found?.position, found?.url, found?.cut], [3, base + '/', true])
      assert.equal(out.rows[place]?.traffic, 12.75)
      assert.doesNotMatch(JSON.stringify(out), /login|api|geheim|wort-/)
    }
  // The start page itself stays a page.
  assert.equal(read(at(base + '/', 'start')).rows[0]?.organic?.[0]?.cut, undefined)
  for (const wrong of [
    'http://localhost/a',
    'https://name:wort@www.shop.example/a',
    'https://other.example/a',
  ]) {
    const out = read(at(wrong, 'falsch'), at(base + '/a', 'eins'))
    assert.deepEqual([out.rows.map((row) => row.phrase), out.partial], [['eins'], true], wrong)
    assert.throws(() => read(at(wrong, 'falsch')), /No publishable/)
  }
  // A foreign website is another order.
  assert.throws(() =>
    read(at('https://fremd.example/a', 'fremd', 'fremd.example'), at(base + '/a', 'eins')),
  )
})

await test('rankings require matching desktop, national and organic scope at each level', () => {
  for (const change of [{ location: 'Hamburg' }, { device: 'mobile' as const }])
    assert.throws(() =>
      readMarketValues({ ...selection, market: { ...market, ...change } }, result, day, 1),
    )
  for (const change of [{ location_code: 2040 }, { language_code: 'en' }, { device: 'mobile' }]) {
    assert.throws(() => readMarketValues(selection, { ...result, ...change }, day, 1))
    const row = { ...item, keyword_data: { ...keyword, ...change } }
    assert.throws(() => readMarketValues(selection, { ...result, items: [row] }, day, 1))
  }
  for (const change of [
    { type: 'paid' },
    { rank_group: 101 },
    { rank_absolute: 1 },
    { url: 'http://other.example' },
    { url: 'https://notshop.example', domain: 'notshop.example' },
  ]) {
    const row = { ...item, ranked_serp_element: { ...ranking, serp_item: { ...hit, ...change } } }
    assert.throws(() => readMarketValues(selection, { ...result, items: [row] }, day, 1))
  }
  const lost = { ...item, ranked_serp_element: { ...ranking, is_lost: true } }
  assert.throws(() => readMarketValues(selection, { ...result, items: [lost] }, day, 1))
})

const backlink = {
  type: 'backlink',
  domain_from: 'ref.example',
  url_from: 'https://ref.example/home?token=secret',
  domain_to: domain,
  url_to: 'https://shop.example/#target',
  is_lost: false,
  first_seen: '2024-12-15 09:00:00 +00:00',
  last_seen: '2025-01-30 09:00:00 +00:00',
  page_from_rank: 560,
  domain_from_rank: 930,
  anchor: null,
  dofollow: false,
  page_from_status_code: 200,
  url_to_status_code: 301,
}
const backlinks = {
  target: domain,
  mode: 'as_is',
  custom_mode: null,
  total_count: 1,
  items_count: 1,
  items: [backlink],
}

await test('backlinks keep global coverage partial and distinguish referring rank and target status', () => {
  assert.deepEqual(readMarketValues(links, backlinks, day, 10), {
    kind: 'marketLinks',
    domain,
    date: day,
    market,
    source: 'Backlinks · global',
    globalLinks: true,
    origin: 'snapshot',
    partial: true,
    total: 1,
    links: [
      {
        from: 'https://ref.example/home',
        to: 'https://shop.example/',
        anchor: null,
        follow: false,
        first: '2024-12-15',
        lost: null,
        authority: { name: 'Page rank', value: 560, max: 1000 },
        status: 301,
        domainRank: 930,
        seen: '2025-01-30',
      },
    ],
  })
  assert.throws(() => readMarketValues(links, { ...backlinks, mode: 'one_per_domain' }, day, 10))
  // One unpublishable source page leaves out that link, never the paid page.
  const odd = { ...backlink, url_from: 'https://user:pass@ref.example/' }
  const mixed = readMarketValues(
    links,
    { ...backlinks, total_count: 2, items_count: 2, items: [odd, backlink] },
    day,
    10,
  )
  assert.equal(mixed.kind === 'marketLinks' && mixed.links.length, 1)
  for (const change of [
    { url_to: 'https://othershop.example', domain_to: 'othershop.example' },
    { domain_from: domain, url_from: 'https://shop.example/' },
    { url_from: 'https://user:pass@ref.example/' },
    { is_lost: true },
    { first_seen: '2025-02-01 09:00:00 +00:00' },
    { page_from_rank: 1001 },
  ])
    assert.throws(() =>
      readMarketValues(links, { ...backlinks, items: [{ ...backlink, ...change }] }, day, 10),
    )
})

await test('backlink excerpts preserve whole Unicode characters on both edges', () => {
  const row = {
    ...backlink,
    page_from_title: 'a'.repeat(299) + '🥶',
    text_pre: '🥶' + 'b'.repeat(199),
    text_post: 'c'.repeat(198) + '🥶!',
  }
  const future = { ...backlink, first_seen: '2025-02-02 09:00:00 +00:00', last_seen: null }
  const hidden = {
    ...backlink,
    url_from: 'https://ref.example/private/info',
    page_from_title: 'withheld',
  }
  const mixed = { ...backlinks, items: [future, hidden, row], items_count: 3, total_count: 3 }
  const result = readMarketValues(links, mixed, day, 3)
  assert.ok(result.kind === 'marketLinks')
  assert.equal(result.links.length, 1)
  assert.equal(result.links[0]?.title, 'a'.repeat(299))
  assert.equal(result.links[0]?.before, 'b'.repeat(199))
  assert.equal(result.links[0]?.after, 'c'.repeat(198) + '🥶')
  assert.doesNotMatch(JSON.stringify(result), /secret|withheld|private/)
})

await test('snapshots distinguish a confirmed empty list from an unknown index size', () => {
  for (const [request, response] of [
    [selection, result],
    [links, backlinks],
  ] as const) {
    for (const total_count of [null, undefined]) {
      const data = { ...response, total_count }
      const empty = readMarketValues(request, { ...data, items_count: 0, items: null }, day, 1)
      assert.equal(empty.total, 0)
      assert.deepEqual(empty.kind === 'marketLinks' ? empty.links : empty.rows, [])
      const hits = readMarketValues(request, data, day, 1)
      assert.ok(!('total' in hits))
      assert.equal((hits.kind === 'marketLinks' ? hits.links : hits.rows).length, 1)
      assert.throws(() => readMarketValues(request, { ...data, items_count: 0 }, day, 1))
    }
  }
})

await test('the consented target, day, first page, counts and limit are binding, even for empty data', () => {
  for (const [request, response] of [
    [selection, result],
    [links, backlinks],
  ] as const) {
    for (const change of [
      { target: 'other.example' },
      { offset: 1 },
      { total_count: 0 },
      { items_count: 2 },
      { items: null },
      { items_count: 0, items: [] },
      { total_count: 2, items_count: 2, items: [...response.items, ...response.items] },
    ])
      assert.throws(() => readMarketValues(request, { ...response, ...change }, day, 1))
    assert.throws(() => readMarketValues({ ...request, page: 2 }, response, day, 1))
    assert.throws(() => readMarketValues(request, response, '2025-02-02', 1))
    assert.throws(() => readMarketValues(request, response, day, 1001))
    const out = readMarketValues(
      request,
      { ...response, total_count: 0, items_count: 0, items: null },
      day,
      1,
    )
    assert.deepEqual(out.kind === 'marketLinks' ? out.links : out.rows, [])
  }
})
