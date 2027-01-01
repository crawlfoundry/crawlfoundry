import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Comparison, ComparisonRow, ComparisonQuery } from '@crawlfoundry/contracts/keywords'
import {
  candidate,
  comparisonQuery,
  matchesComparison,
  comparable,
  distribution,
  domainComparison,
  gapRivals,
  headToHead,
  inScope,
  movement,
  movements,
  overlapRatio,
  opportunities,
  score,
  searchIntent,
  standing,
  topTenGaps,
} from '../../apps/web/src/domains-data.ts'

function row(...ranks: (number | null)[]) {
  return ComparisonRow.parse({
    id: crypto.randomUUID(),
    phrase: 'Rosen schneiden',
    version: 0,
    tracked: false,
    volume: null,
    latest: { observedAt: 1700000000000, source: 'manual', depth: 100, ranks },
    prior: { observedAt: 1699999900000, source: 'manual', depth: 100, ranks },
  })
}

await test('an unreadable own place is neither a loss nor a competitor opportunity', () => {
  const reading = row(null, 2)
  assert.ok(reading.prior)
  reading.prior.ranks[0] = 4
  reading.latest.observed = [false, true]
  assert.equal(standing(reading.latest, 1), 'dmUncertain')
  assert.equal(movement(reading, 0), null)
  assert.deepEqual(topTenGaps([reading]), [])
  assert.deepEqual(opportunities([reading], 1), [])
  assert.equal(movement(reading, 1), 0)
})

await test('domains normalize without visiting URLs and reject nested scopes in both directions', () => {
  const existing = ['garten.example', 'shop.verlag.example']
  assert.deepEqual(candidate('  HTTPS://BÜCHER.example/ ', existing), {
    domain: 'xn--bcher-kva.example',
  })
  assert.equal(candidate('vorgarten.example', existing).domain, 'vorgarten.example')
  for (const name of [
    'Garten.Example',
    'magazin.garten.example',
    'verlag.example',
    'shop.verlag.example',
  ]) {
    assert.equal(candidate(name, existing).error, 'dmDuplicate')
  }
  assert.deepEqual(
    candidate('https://www.x-werk1.example/WERKSTATT_LEISTUNGEN/CMS_LDA_UMBAU_BEISPIEL', existing),
    { domain: 'www.x-werk1.example' },
  )
  assert.deepEqual(candidate('https://shop.example/path', existing), { domain: 'shop.example' })
  assert.deepEqual(candidate('https://shop.example/search?token=1', existing), {
    domain: 'shop.example',
  })
  // An unclear text names the website the field asks about. Its sign-in never travels.
  assert.deepEqual(candidate('https://me:password@shop.example/', existing), { domain: 'shop.example' })
  // Without a website the reason is the message every website field shows.
  for (const [name, error] of [
    ['127.0.0.1', 'diPrivate'],
    ['localhost', 'diPrivate'],
    ['garten', 'diIncomplete'],
    ['', 'diEmpty'],
  ] as const) {
    assert.deepEqual(candidate(name, existing), { error })
  }
})

await test('only the requested workspace and ordered positions can supply a domain comparison', () => {
  const site = { workspaceId: crypto.randomUUID(), domain: 'garten.example' }
  const competitors = ['shop.example', 'ratgeber.example']
  const market = {
    market: 'AT',
    location: 'Wien',
    language: 'de',
    device: 'mobile',
    engine: 'google',
  } as const
  assert.deepEqual(ComparisonQuery.parse(comparisonQuery(market, competitors, 2)), {
    market: 'AT',
    location: 'Wien',
    language: 'de',
    device: 'mobile',
    domains: competitors,
    page: 2,
  })
  const data = Comparison.parse({
    workspaceId: site.workspaceId,
    domains: [site.domain, ...competitors],
    total: 1,
    rows: [row(4, 8, null)],
    suggestions: [],
  })
  assert.equal(matchesComparison(data, site, competitors), true)
  const since = 1700000000000
  assert.equal(ComparisonQuery.parse(comparisonQuery(market, competitors, 1, since)).since, since)
  assert.equal(matchesComparison(data, site, competitors, since), false)
  const current = { ...data, rows: [{ ...row(4, 8, null), prior: null }] }
  assert.equal(matchesComparison(current, site, competitors, since), true)
  assert.equal(matchesComparison(current, site, competitors, since + 1), false)
  assert.equal(
    matchesComparison(data, { ...site, workspaceId: crypto.randomUUID() }, competitors),
    false,
  )
  assert.equal(matchesComparison(data, site, [...competitors].reverse()), false)
  assert.equal(matchesComparison({ ...data, rows: [row(4, 8)] }, site, competitors), false)
  assert.equal(matchesComparison({ ...data, rows: [row(4, 4, null)] }, site, competitors), false)
  const outside = row(4, 8, null)
  outside.latest.depth = 7
  assert.equal(matchesComparison({ ...data, rows: [outside] }, site, competitors), false)
  assert.equal(
    matchesComparison(
      { ...data, rows: [{ ...row(4, 8, null), prior: row(4, 8).prior }] },
      site,
      competitors,
    ),
    false,
  )
})

await test('a missing result is neither a loss nor a shared keyword, and position bands do not overlap', () => {
  const rows = [row(1, 2, null), row(3, 1, 7), row(null, 3, 4), row(5, null, 2), row(null, null, null)]
  assert.deepEqual(score(rows, 1), {
    dmShared: 2,
    dmOnlyRival: 1,
    dmOnlyUs: 1,
    dmAhead: 1,
    dmBehind: 1,
    dmNeither: 1,
    dmEqual: 0,
  })
  assert.equal(standing(row(1, 2, null).latest, 2), 'dmOnlyUs')
  assert.deepEqual(
    distribution(
      [1, 3, 4, 10, 11, 20, 21, 50, 51, 100, null].map((n) => row(n, 1)),
      0,
    ),
    { top3: 2, top10: 2, top20: 2, top50: 2, top100: 2, missing: 1 },
  )
})

await test('history requires an earlier reading from the same source with identical depth', () => {
  const entry = row(3, 4)
  assert.equal(comparable(entry), entry.prior)
  assert.equal(comparable({ ...entry, prior: null }), null)
  for (const prior of [entry.latest, { ...entry.latest, observedAt: entry.latest.observedAt + 1 }]) {
    assert.equal(comparable({ ...entry, prior }), null)
  }
  assert.equal(comparable({ ...entry, latest: { ...entry.latest, source: 'file' } }), null)
  assert.equal(comparable({ ...entry, latest: { ...entry.latest, depth: 10 } }), null)
})

await test('comparison links must belong to their exact domain and absolute results cannot precede organic ones', () => {
  const site = { workspaceId: crypto.randomUUID(), domain: 'garten.example' }
  const domains = [site.domain, 'shop.example']
  const current = row(2, 1)
  current.latest.urls = ['https://garten.example/a', 'https://blog.shop.example/b']
  current.latest.absolute = [4, 3]
  function accepts(entry: ComparisonRow) {
    const data = Comparison.parse({
      workspaceId: site.workspaceId,
      domains,
      total: 1,
      rows: [entry],
      suggestions: [],
    })
    return matchesComparison(data, site, domains.slice(1))
  }
  assert.equal(accepts(current), true)
  const impostor = { ...current.latest, urls: ['https://garten.example/a', 'https://badshop.example/b'] }
  assert.equal(accepts({ ...current, latest: impostor }), false)
  assert.equal(accepts({ ...current, prior: impostor }), false)
  assert.equal(accepts({ ...current, latest: { ...current.latest, absolute: [1, 3] } }), false)
})

await test('sample shares count matches, short readings have per-domain denominators and unrelated readings yield no trend', () => {
  const partial = row(null, 1, null)
  partial.latest.depth = 1
  partial.latest.urls = [null, 'https://shop.example/rosen', null]
  partial.latest.absolute = [null, 3, null]
  const shared = row(2, 1, null)
  shared.stats = {
    intent: 'informational',
    cpc: null,
    difficulty: null,
    observedAt: shared.latest.observedAt,
  }
  shared.latest.urls = ['https://garten.example/pflege', 'https://shop.example/rosen', null]
  assert.ok(shared.prior)
  shared.prior.ranks = [null, 3, 10]
  const stale = row(20, null, null)
  assert.ok(stale.prior)
  stale.prior.source = 'file'
  const data = Comparison.parse({
    workspaceId: crypto.randomUUID(),
    domains: ['garten.example', 'shop.example', 'magazin.example'],
    total: 400,
    rows: [shared, partial, stale],
    suggestions: [],
  })
  const sample = domainComparison(data)
  assert.equal(sample.matches, 4)
  assert.equal(sample.paired, 1)
  assert.deepEqual(
    sample.domains.map((r) => r.share),
    [0.5, 0.5, 0],
  )
  assert.deepEqual(
    sample.domains.map((r) => [r.top3Base, r.top10Base]),
    [
      [2, 2],
      [3, 3],
      [2, 2],
    ],
  )
  assert.deepEqual(
    sample.domains.map((r) => [r.knownUrls, r.pages, r.knownIntent]),
    [
      [1, 1, 1],
      [2, 1, 1],
      [0, null, 0],
    ],
  )
  assert.deepEqual(
    sample.domains.map((r) => r.trend),
    [
      { before: 0, now: 1 },
      { before: 1, now: 1 },
      { before: 1, now: 0 },
    ],
  )
  const noPairs = domainComparison({ ...data, rows: [partial] })
  assert.equal(noPairs.domains[0]?.top10Base, 0)
  assert.ok(noPairs.domains.every((r) => r.trend === null))
  const empty = domainComparison({ ...data, rows: [row(null, null, null)] })
  assert.ok(empty.domains.every((r) => r.share === null))
})

await test('intent filters distinguish pair gaps from exclusive and shared results across five competitors', () => {
  const onlyShop = row(null, 3, null, null, null, null)
  onlyShop.stats = {
    intent: 'transactional',
    cpc: null,
    difficulty: null,
    observedAt: onlyShop.latest.observedAt,
  }
  const shared = row(2, 1, 3, 5, 9, 15)
  const onlyOwn = row(2, null, null, null, null, null)
  const twoRivals = row(null, 1, 2, null, null, null)
  const none = row(null, null, null, null, null, null)
  const entries = [onlyShop, shared, onlyOwn, twoRivals, none]
  const select = (scope: Parameters<typeof inScope>[1], rival = 1) =>
    entries.filter((entry) => inScope(entry, scope, rival))
  assert.deepEqual(select('dmAllShared'), [shared])
  assert.deepEqual(select('dmOwnExclusive'), [onlyOwn])
  assert.deepEqual(select('dmRivalExclusive'), [onlyShop])
  assert.deepEqual(select('dmRivalExclusive', 2), [])
  assert.deepEqual(select('dmAnyRival', 4), [onlyShop, twoRivals])
  assert.deepEqual(select('dmOnlyRival', 2), [twoRivals])
  assert.deepEqual(select('dmAnyRival').map(searchIntent), ['transactional', 'unknown'])
})

await test('the head-to-head table uses one keyword set, inclusive top 10 and pair-specific gaps', () => {
  const data = Comparison.parse({
    workspaceId: crypto.randomUUID(),
    domains: ['garten.example', 'shop.example', 'ratgeber.example'],
    total: 4,
    suggestions: [],
    rows: [row(4, 3, null), row(null, 1, 7), row(10, null, 2), row(11, 14, null)],
  })
  assert.deepEqual(headToHead(data), [
    { domain: 'garten.example', found: 3, top3: 0, top10: 2, shared: null, gaps: null },
    { domain: 'shop.example', found: 3, top3: 2, top10: 2, shared: 2, gaps: 1 },
    { domain: 'ratgeber.example', found: 2, top3: 1, top10: 2, shared: 1, gaps: 1 },
  ])
  const [ours, shop, guide] = headToHead(data, 1)
  assert.equal(ours?.gaps, 1)
  assert.equal(shop?.shared, null)
  assert.equal(guide?.shared, 1)
  assert.equal(guide?.gaps, 1)
  assert.equal(overlapRatio(1, 3, 2), 0.25)
  assert.equal(overlapRatio(0, 0, 1), 0)
  assert.equal(overlapRatio(0, 0, 0), null)
})

await test('top-ten gaps need a full top ten and count each rival once for five competitors', () => {
  const first = row(11, 10, 4, 12, 3, 1)
  const second = { ...row(null, 10, null, null, null, 2), volume: 1000 }
  const zero = { ...row(null, null, null, 2, null, null), volume: 0 }
  const unknown = row(null, 1, null, null, null, null)
  const shallow = row(null, 2, null, null, null, 1)
  shallow.latest.depth = 2
  const ownTopTen = row(10, 1, 2, 3, 4, 5)
  const outside = row(11, 12, null, 15, 16, 20)
  assert.deepEqual(gapRivals(first), [
    { index: 5, rank: 1 },
    { index: 4, rank: 3 },
    { index: 2, rank: 4 },
    { index: 1, rank: 10 },
  ])
  assert.deepEqual(topTenGaps([shallow, outside, unknown, second, zero, first, ownTopTen]), [
    first,
    second,
    zero,
    unknown,
  ])
})

await test('position changes distinguish entered and lost results from unknown history', () => {
  function pair(before: number | null, after: number | null) {
    return { ...row(after, 10), prior: row(before, 10).prior }
  }
  const mixed = pair(3, 8)
  mixed.latest.source = 'file'
  assert.equal(movement(mixed, 0), null)
  assert.equal(movement(pair(null, null), 0), null)
  assert.equal(movement(pair(3, 8), 0), -5)
  assert.equal(movement(pair(8, 3), 0), 5)
  const rows = [
    mixed,
    pair(2, 1),
    pair(3, 3),
    pair(null, 2),
    pair(null, null),
    pair(1, 2),
    pair(8, null),
  ]
  assert.deepEqual(movements(rows, 0), {
    dmEntered: 1,
    dmImproved: 1,
    dmFell: 1,
    dmDropped: 1,
    dmStable: 1,
  })
  assert.equal(movements(rows, 1).dmStable, 6)
})
