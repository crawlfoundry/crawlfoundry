import { logRange, logTicks } from '../../apps/web/src/log-axis.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Comparison, ComparisonRow } from '@crawlfoundry/contracts/keywords'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { documentPage, Index, LinkList, Stored } from '@crawlfoundry/contracts/documents'
import { translator } from '../../apps/web/src/messages.ts'
import { domainOverviewMessages } from '../../apps/web/src/domain-overview-messages.ts'
import {
  domainProfile,
  keywordGroups,
  landingPages,
  latestBacklinks,
  linkProfile,
  matchesTerm,
  searchHighlights,
} from '../../apps/web/src/domain-overview-data.ts'

function reading(position: number | null, prior: number | null, volume: number | null) {
  const snapshot = { depth: 100, source: 'manual', observedAt: Date.UTC(2026, 1, 7) }
  return ComparisonRow.parse({
    id: crypto.randomUUID(),
    phrase: 'Garten',
    version: 1,
    tracked: false,
    volume,
    latest: { ...snapshot, ranks: [90, position] },
    prior: { ...snapshot, observedAt: Date.UTC(2026, 1, 2), ranks: [90, prior] },
  })
}

await test('domain labels and evidence counts render in both locales', () => {
  const keys = Object.keys(domainOverviewMessages) as (keyof typeof domainOverviewMessages)[]
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    assert.equal(t('domainOverview'), locale === 'de' ? 'Domain-Übersicht' : 'Domain overview')
    for (const key of keys) {
      const text = t(key, {
        n: 1,
        value: 1.5,
        count: 2,
        limit: 100,
        domain: 'garten.example',
        total: 3,
        up: 2,
        down: 1,
        lost: 1,
        added: 0,
        current: 3,
        previous: 2,
        date: '2026-02-07',
      })
      assert.ok(text && !text.includes('{'), key)
    }
  }
})
function saved(...rows: ComparisonRow[]) {
  return Comparison.parse({
    workspaceId: crypto.randomUUID(),
    domains: ['garten.example', 'gartenbau.example'],
    total: rows.length,
    rows,
    suggestions: [],
  })
}

await test('domain profile uses the selected host, current depth and only known top ten volume', () => {
  const results = saved(
    reading(1, 2, 1000),
    reading(4, 3, null),
    reading(11, null, 600),
    reading(20, 21, 0),
    reading(21, 8, 900),
    reading(51, 45, null),
    reading(null, 8, 12000),
  )
  const rival = domainProfile(results, 1)
  assert.deepEqual(rival.bands, { top3: 1, top10: 1, top20: 2, top50: 1, top100: 1, missing: 1 })
  assert.equal(rival.hits, 6)
  assert.equal(rival.topTen, 2)
  assert.equal(rival.estimated, 1)
  assert.equal(rival.clicks, 276)
  assert.deepEqual(
    rival.opportunities.map((row) => row.position),
    [11, 20, 4],
  )
  assert.deepEqual([rival.paired, rival.up, rival.down, rival.entered, rival.lost], [7, 2, 3, 1, 1])
  const own = domainProfile(results, 0)
  assert.equal(own.hits, 7)
  assert.equal(own.clicks, null)
  assert.equal(domainProfile(saved(reading(3, 6, 0)), 1).clicks, 0)
})

await test('small click estimates are accumulated before rounding the domain total', () => {
  const rows = Array.from({ length: 100 }, () => reading(10, 9, 10))
  const profile = domainProfile(saved(...rows, reading(5, 6, null)), 1)
  assert.equal(profile.estimated, 100)
  assert.equal(profile.clicks, 24)
  assert.equal(profile.rows[0]?.clicks, 0.24)
})

await test('different depth, origin or time cannot support a gain, entry or loss', () => {
  const lost = reading(null, 3, null)
  const entered = reading(8, null, 200)
  const up = reading(7, 9, null)
  const first = reading(3, null, 500)
  assert.ok(lost.prior && entered.prior && up.prior)
  lost.prior.depth = 10
  entered.prior.source = 'file'
  up.prior.observedAt = up.latest.observedAt
  first.prior = null
  const report = domainProfile(saved(lost, entered, up, first), 1)
  assert.equal(report.paired, 0)
  assert.ok(report.rows.every((row) => row.movement === null))
})

await test('rank group boundaries are exhaustive and no-hit readings remain separate', () => {
  const rows = Array.from({ length: 100 }, (_, i) => reading(i + 1, null, null))
  const profile = domainProfile(saved(...rows, reading(null, 3, 1400)), 1)
  assert.deepEqual(
    profile.groups.map(({ label, rows }) => [label, rows.length]),
    [
      ['#1', 1],
      ['2–3', 2],
      ['4–10', 7],
      ['11–20', 10],
      ['21–30', 10],
      ['31–40', 10],
      ['41–50', 10],
      ['51–100', 50],
    ],
  )
  assert.deepEqual(
    profile.groups.flatMap((group) => group.rows.map((row) => row.position)),
    rows.map((row) => row.latest.ranks[1]),
  )
  const groups = keywordGroups(profile, translator('de'))
  const size = (id: string) => groups.find((group) => group.id === id)?.rows.length
  assert.deepEqual(
    ['top3', 'top10', 'opportunities', 'missing', 'lost', 'new', 'clicks'].map(size),
    [3, 10, 17, 1, 1, 100, 0],
  )
})

const landing = 'https://shop.gartenbau.example/rosen'
function attributed(
  position: number,
  before: number,
  volume: number | null,
  url = landing,
  prior = url,
) {
  const row = reading(position, before, volume)
  assert.ok(row.prior)
  row.latest.urls = ['https://garten.example/', url]
  row.prior.urls = ['https://garten.example/', prior]
  return row
}

await test('page movement needs the same URL on both dates, with partial estimates and exact host boundaries', () => {
  const changedSource = attributed(2, 1, null)
  assert.ok(changedSource.prior)
  changedSource.prior.source = 'file'
  const report = saved(
    attributed(3, 4, 1000),
    attributed(4, 2, null),
    attributed(11, 12, 2800),
    attributed(5, 6, 0, landing, landing + '/'),
    changedSource,
    attributed(6, 4, 0, landing + '/'),
    attributed(14, 14, 1700, landing.replace('https:', 'http:')),
    attributed(1, 3, 2000, 'https://falschgartenbau.example/'),
    reading(8, 11, 500),
  )
  const pages = landingPages(domainProfile(report, 1).rows)
  assert.equal(pages.length, 3)
  const [main, slash, http] = pages
  assert.ok(main && slash && http)
  assert.deepEqual(
    [main.url, main.terms.length, main.best, main.topTen, main.estimated, main.clicks],
    [landing, 5, 2, 4, 2, 110],
  )
  assert.deepEqual([main.paired, main.up, main.down], [3, 2, 1])
  assert.equal(main.terms.find((row) => row.previousUrl === landing + '/')?.movement, null)
  assert.deepEqual([slash.url, slash.clicks, http.clicks, http.paired], [landing + '/', 0, null, 1])
  assert.deepEqual(
    landingPages(domainProfile(report, 0).rows).map((page) => page.url),
    ['https://garten.example/'],
  )
})

await test('keyword subsets distinguish missing from zero and keep unmeasured SERP features unknown', () => {
  const displaced = attributed(1, 3, 1000)
  displaced.latest.absolute = [90, 3]
  displaced.phrase = 'Alte Rosen richtig düngen'
  const equal = attributed(1, 4, 100)
  equal.latest.absolute = [90, 1]
  const terms = saved(displaced, equal, reading(10, 4, 0), reading(3, 2, null), reading(null, 4, 1200))
  const profile = domainProfile(terms, 1)
  const groups = keywordGroups(profile, translator('en'))
  const size = (id: string) => groups.find((group) => group.id === id)?.rows.length
  for (const prefix of ['volume', 'clicks']) {
    assert.deepEqual(
      ['low', 'mid', 'high'].map((level) => size(prefix + '-' + level)),
      [1, 1, 1],
    )
  }
  assert.equal(size('longtail'), 1)
  assert.equal(size('displaced'), 1)
  const [first] = profile.rows
  assert.ok(first)
  assert.ok(matchesTerm(first, ' RICHTIG   DÜNGEN '))
  assert.ok(matchesTerm(first, 'SHOP.GARTENBAU.EXAMPLE/ROSEN'))
  assert.ok(!matchesTerm(first, 'garten.example'))
})

const page = 'https://garten.example/rosen'
const site = { workspaceId: crypto.randomUUID(), domain: 'garten.example' }
function snapshot(date: string, saved: string, partial = false) {
  return Stored.parse({
    workspaceId: site.workspaceId,
    id: crypto.randomUUID(),
    version: 1,
    kind: 'links',
    title: 'Links',
    createdAt: Date.parse(saved),
    updatedAt: Date.parse(saved),
    body: {
      kind: 'links',
      domain: site.domain,
      date,
      partial,
      links: [
        { from: 'https://blog.example/', to: page, first: null, lost: null, anchor: null, follow: true },
      ],
    },
  })
}

function listing(docs: Stored[]) {
  return (page: number) =>
    Promise.resolve(
      Index.parse({
        workspaceId: site.workspaceId,
        total: docs.length,
        items: docs
          .slice((page - 1) * documentPage, page * documentPage)
          .map(({ workspaceId, id, kind, title, version, createdAt, updatedAt }) => ({
            workspaceId,
            id,
            kind,
            title,
            version,
            createdAt,
            updatedAt,
          })),
      }),
    )
}

await test('backlinks follow measurement dates across pages and prefer complete coverage on ties', async () => {
  const imports = Array.from({ length: documentPage }, () => snapshot('2026-01-01', '2026-03-08'))
  const partial = snapshot('2026-03-06', '2026-03-07', true)
  const full = snapshot('2026-03-06', '2026-03-06')
  const older = snapshot('2026-03-01', '2026-03-05')
  const docs = [...imports, partial, full, older]
  const read = (id: string) => {
    const doc = docs.find((doc) => doc.id === id)
    assert.ok(doc && doc.id !== older.id)
    return Promise.resolve(doc)
  }
  assert.equal((await latestBacklinks(site, listing(docs), read))?.id, full.id)
  assert.equal((await latestBacklinks(site, listing([...imports, partial]), read))?.id, partial.id)
  assert.equal(await latestBacklinks(site, listing([]), read), null)
})

await test('inconsistent or cross-workspace backlink results never supply a snapshot', async () => {
  const data = snapshot('2026-01-01', '2026-03-08')
  const browse = listing([data])
  const foreign = crypto.randomUUID()
  assert.equal(
    await latestBacklinks({ ...site, workspaceId: foreign }, browse, () => assert.fail()),
    undefined,
  )
  for (const doc of [
    Stored.parse({ ...data, workspaceId: foreign }),
    { ...data, version: 2 },
    snapshot('2026-01-01', '2026-02-01'),
  ]) {
    assert.equal(await latestBacklinks(site, browse, () => Promise.resolve(doc)), undefined)
  }
})

const term = { name: 'Rosen', clicks: 0, impressions: 210, position: 5, previous: null }
const search = GoogleReport.parse({
  kind: 'search',
  partial: false,
  previous: null,
  current: {
    period: { from: '2026-02-01', to: '2026-02-07' },
    days: [],
    values: { clicks: 12, impressions: 480, position: 8 },
  },
  groups: {
    page: [
      { ...term, name: page },
      { ...term, name: page + '/', clicks: 12 },
    ],
    query: [
      { ...term, name: 'Blumen', impressions: 90, position: 12 },
      term,
      { ...term, name: 'Baum', position: null },
    ],
  },
})

await test('search suggestions respect real impressions, measured zero clicks and absent rankings', () => {
  const { queries, pages } = searchHighlights(search, undefined)
  assert.deepEqual(
    queries.map((row) => [row.name, row.reason, row.clicks]),
    [
      ['Rosen', 'lowCtr', 0],
      ['Blumen', 'near', 0],
    ],
  )
  assert.deepEqual(
    pages.map((row) => [row.name, row.links]),
    [
      [page + '/', null],
      [page, null],
    ],
  )
  assert.deepEqual(searchHighlights({ ...search, groups: {} }, undefined), { queries: [], pages: [] })
})

await test('only active external backlinks to the exact page count, partial coverage leaves unknowns', () => {
  const link = {
    from: 'https://blog.example/',
    to: page,
    first: null,
    lost: null,
    anchor: null,
    follow: true,
  }
  const snapshot = LinkList.parse({
    kind: 'links',
    domain: 'garten.example',
    date: '2026-02-07',
    partial: true,
    links: [
      link,
      { ...link, from: 'https://shop.garten.example/' },
      { ...link, from: 'https://forum.example/', lost: '2026-02-04' },
      { ...link, to: 'http://garten.example/rosen/' },
    ],
  })
  const links = linkProfile(snapshot)
  assert.equal(links.active, 2)
  assert.equal(links.domains, 1)
  assert.equal(links.lost, 1)
  const outside = {
    ...search,
    groups: {
      page: [
        { ...term, name: 'https://other.example/' },
        { ...term, name: '/rosen' },
      ],
    },
  }
  assert.deepEqual(
    searchHighlights(outside, { ...links, partial: false }).pages.map((row) => row.links),
    [null, null],
  )
  assert.deepEqual(
    searchHighlights(search, links).pages.map((row) => row.links),
    [null, 1],
  )
  assert.deepEqual(
    searchHighlights(search, linkProfile({ ...snapshot, partial: false })).pages.map((row) => row.links),
    [0, 1],
  )
})

await test('log charts have finite ticks for empty, negative, equal and mixed values', () => {
  for (const values of [[], [0], [-4, -1, 0]]) {
    assert.deepEqual(logRange(values), [1, 10])
    assert.deepEqual(logTicks(...logRange(values)), [1, 2, 5, 10])
  }
  assert.deepEqual(logTicks(0, 1), [])
  assert.deepEqual(logTicks(1, Infinity), [])
  for (const values of [
    [5, 5],
    [-2, 0, 5, 10],
  ]) {
    const [low, high] = logRange(values)
    assert.ok(0 < low && low < 5 && high > 5)
    assert.ok(logTicks(low, high).includes(5))
  }
})
