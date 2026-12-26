import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentInfo, LinkList, MarketLinks } from '@crawlfoundry/contracts/documents'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import {
  normalizeGapUrl,
  pickLatestMarketLinks,
  referringDomainsByPage,
  searchGapRows,
  sortSearchGapRows,
} from '@crawlfoundry/contracts/link-gaps'
import {
  gapCsvRows,
  resolveSearchPeriod,
  storedSearchPeriodRequest,
} from '../../apps/web/src/backlinks-search-gap-data.ts'
import { csvCell } from '../../apps/web/src/delimited.ts'
import { translator } from '../../apps/web/src/messages.ts'

const domain = 'garten.example'
const workspaceId = WorkspaceId.parse(randomUUID())

const baseLink = {
  from: 'https://rosen.example/beitrag',
  to: 'https://garten.example/ratgeber/',
  anchor: 'Ratgeber',
  follow: true,
  first: '2026-02-10',
  lost: null,
}

const savedLinks = LinkList.parse({
  kind: 'links',
  domain,
  date: '2026-03-31',
  partial: false,
  links: [
    baseLink,
    {
      ...baseLink,
      from: 'https://alt.example/post',
      to: 'https://garten.example/verloren',
      lost: '2026-03-20',
    },
    {
      ...baseLink,
      from: 'https://blog.garten.example/intern',
      to: 'https://garten.example/intern-ziel',
    },
    {
      ...baseLink,
      from: 'https://neu.example/zukunft',
      to: 'https://garten.example/zukunft',
      first: '2026-04-01',
    },
  ],
})

const savedMarketLinks = MarketLinks.parse({
  kind: 'marketLinks',
  domain,
  date: '2026-03-31',
  partial: false,
  market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
  source: 'Linkarchiv',
  origin: 'snapshot',
  links: [
    {
      ...baseLink,
      from: 'https://partner.example/empfehlung',
      to: 'http://SHOP.GARTEN.EXAMPLE/blumen',
    },
  ],
})

await test('URL normalization unifies scheme, host case and trailing slash while preserving path case and subdomains', () => {
  assert.equal(normalizeGapUrl('https://garten.example/', domain), 'garten.example/')
  assert.equal(normalizeGapUrl('http://GARTEN.EXAMPLE', domain), 'garten.example/')
  assert.equal(normalizeGapUrl('HTTPS://Garten.Example/Magazin/', domain), 'garten.example/Magazin')
  assert.equal(normalizeGapUrl('http://garten.example/Magazin', domain), 'garten.example/Magazin')
  assert.notEqual(
    normalizeGapUrl('https://garten.example/Magazin/', domain),
    normalizeGapUrl('https://garten.example/magazin/', domain),
  )
  assert.equal(normalizeGapUrl('https://shop.garten.example/a/', domain), 'shop.garten.example/a')
  assert.equal(normalizeGapUrl('https://other.example/a/', domain), undefined)
  assert.equal(normalizeGapUrl('https://notgarten.example/', domain), undefined)
  assert.equal(normalizeGapUrl('https://garten.example/suche?q=secret', domain), undefined)
  assert.equal(normalizeGapUrl('https://garten.example/#top', domain), undefined)
})

await test('gap matching keeps only own pages with clicks and zero active external referring domains', () => {
  const report = GoogleReport.parse({
    kind: 'search',
    partial: false,
    current: {
      period: { from: '2026-03-02', to: '2026-03-31' },
      days: [],
      values: { clicks: 100, impressions: 1000, position: 5 },
    },
    previous: null,
    groups: {
      page: [
        // Matches baseLink (https://garten.example/ratgeber/) despite http, host case and missing trailing slash
        {
          name: 'http://GARTEN.EXAMPLE/ratgeber',
          clicks: 40,
          impressions: 500,
          position: 3,
          previous: null,
        },
        // Matches savedMarketLinks (http://SHOP.GARTEN.EXAMPLE/blumen)
        {
          name: 'https://shop.garten.example/blumen/',
          clicks: 25,
          impressions: 300,
          position: 4,
          previous: null,
        },
        // Only lost link -> 0 active referring domains
        {
          name: 'https://garten.example/verloren/',
          clicks: 12,
          impressions: 200,
          position: 6,
          previous: null,
        },
        // Only internal link from subdomain -> 0 external referring domains
        {
          name: 'https://garten.example/intern-ziel',
          clicks: 8,
          impressions: 90,
          position: 7,
          previous: null,
        },
        // Future first-seen link ignored -> 0 referring domains
        {
          name: 'https://garten.example/zukunft',
          clicks: 5,
          impressions: 60,
          position: 9,
          previous: null,
        },
        // Zero clicks -> excluded
        {
          name: 'https://garten.example/ohne-klicks',
          clicks: 0,
          impressions: 120,
          position: 11,
          previous: null,
        },
        // Two normalized variants merge their clicks and impressions and prefer https
        { name: 'http://garten.example/kombi', clicks: 3, impressions: 40, position: 8, previous: null },
        {
          name: 'https://GARTEN.EXAMPLE/kombi/',
          clicks: 7,
          impressions: 110,
          position: 5,
          previous: null,
        },
        // Foreign domain ignored
        {
          name: 'https://fremd.example/seite',
          clicks: 99,
          impressions: 999,
          position: 1,
          previous: null,
        },
      ],
    },
  })

  const otherDomainLinks = LinkList.parse({
    kind: 'links',
    domain: 'other.example',
    date: '2026-03-31',
    partial: false,
    links: [{ ...baseLink, to: 'https://other.example/verloren' }],
  })
  assert.equal(referringDomainsByPage([otherDomainLinks], domain).size, 0)

  const rows = searchGapRows(
    report.groups.page ?? [],
    [savedLinks, savedMarketLinks, otherDomainLinks],
    domain,
  )
  assert.deepEqual(
    rows.map((r) => [r.page, r.clicks, r.impressions, r.referringDomains]),
    [
      ['https://garten.example/verloren/', 12, 200, 0],
      ['https://garten.example/intern-ziel', 8, 90, 0],
      ['https://garten.example/zukunft', 5, 60, 0],
      ['https://garten.example/kombi/', 10, 150, 0],
    ],
  )
})

await test('sorting and pagination cover all columns and natural numeric ordering across pages', () => {
  const rows = Array.from({ length: 23 }, (_, i) => ({
    id: `garten.example/p-${i + 1}`,
    page: `https://garten.example/p-${i + 1}`,
    clicks: i + 1,
    impressions: (25 - i) * 10,
    referringDomains: 0 as const,
  }))
  const byClicks = sortSearchGapRows(rows, { column: 'clicks', descending: true }, 'de')
  assert.equal(byClicks[0]?.clicks, 23)
  assert.equal(
    byClicks
      .slice(20, 40)
      .map((r) => r.clicks)
      .join(','),
    '3,2,1',
  )

  const byImpressionsAsc = sortSearchGapRows(rows, { column: 'impressions', descending: false }, 'de')
  assert.equal(byImpressionsAsc[0]?.impressions, 30)

  const byPageAsc = sortSearchGapRows(rows, { column: 'page', descending: false }, 'de')
  assert.equal(byPageAsc[0]?.page, 'https://garten.example/p-1')
  assert.equal(byPageAsc[1]?.page, 'https://garten.example/p-2')
  assert.equal(byPageAsc[9]?.page, 'https://garten.example/p-10')

  const byDomains = sortSearchGapRows(rows, { column: 'referringDomains', descending: false }, 'de')
  assert.equal(byDomains[0]?.clicks, 23)
})

await test('period resolution handles native snapshots, stored periods, missing breakdowns and restored sources', () => {
  const key = 'a'.repeat(64)
  const nativeReport = GoogleReport.parse({
    kind: 'search',
    partial: false,
    current: {
      period: { from: '2026-03-02', to: '2026-03-31' },
      days: [],
      values: { clicks: 10, impressions: 100, position: 5 },
    },
    previous: null,
    groups: {
      page: [
        { name: 'https://garten.example/a', clicks: 10, impressions: 100, position: 5, previous: null },
      ],
    },
  })
  const state = SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: false,
    providers: [],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garten.example',
      label: domain,
      restored: false,
      createdAt: 100,
      attemptedAt: 200,
      fetchedAt: 200,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: nativeReport,
    },
  })
  const indicator = {
    fetchedAt: 200,
    stale: false,
    current: nativeReport.current,
    previous: null,
    history: {
      key,
      canRefresh: false,
      saved: [{ span: 7 as const, at: 200 }],
    },
  }

  assert.equal(
    storedSearchPeriodRequest({ enabled: true, state, workspaceId, span: 30, indicator }),
    undefined,
  )
  const nativeResolved = resolveSearchPeriod({
    enabled: true,
    state,
    workspaceId,
    span: 30,
    indicator,
    periodResult: undefined,
  })
  assert.equal(nativeResolved.status, 'ready')
  if (nativeResolved.status === 'ready') assert.equal(nativeResolved.pages.length, 1)

  // Saved 7-day period resolves read-only
  const req7 = storedSearchPeriodRequest({ enabled: true, state, workspaceId, span: 7, indicator })
  assert.deepEqual(req7, { feature: 'googleSearch', key, span: 7, refresh: false })

  const period7 = PeriodResult.parse({
    workspaceId,
    feature: 'googleSearch',
    key,
    span: 7,
    selection: null,
    fetchedAt: 200,
    stale: false,
    issue: null,
    series: {
      kind: 'search',
      current: {
        period: { from: '2026-03-25', to: '2026-03-31' },
        days: [],
        values: { clicks: 4, impressions: 50, position: 4 },
      },
      previous: null,
      breakdown: {
        partial: false,
        groups: {
          page: [
            {
              name: 'https://garten.example/7d',
              clicks: 4,
              impressions: 50,
              position: 4,
              previous: null,
            },
          ],
        },
      },
    },
  })
  const resolved7 = resolveSearchPeriod({
    enabled: true,
    state,
    workspaceId,
    span: 7,
    indicator,
    periodResult: period7,
  })
  assert.equal(resolved7.status, 'ready')
  if (resolved7.status === 'ready') assert.equal(resolved7.pages[0]?.name, 'https://garten.example/7d')

  // Unsaved 90-day period -> missing (never falls back to 30-day pages)
  assert.equal(
    storedSearchPeriodRequest({ enabled: true, state, workspaceId, span: 90, indicator }),
    undefined,
  )
  assert.equal(
    resolveSearchPeriod({
      enabled: true,
      state,
      workspaceId,
      span: 90,
      indicator,
      periodResult: undefined,
    }).status,
    'missing',
  )

  // Missing page breakdown in saved period -> missing
  assert.equal(
    resolveSearchPeriod({
      enabled: true,
      state,
      workspaceId,
      span: 7,
      indicator,
      periodResult: {
        ...period7,
        series: period7.series?.kind === 'search' ? { ...period7.series, breakdown: undefined } : null,
      },
    }).status,
    'missing',
  )

  // Disabled module, restored source or wrong workspace -> missing
  assert.equal(
    resolveSearchPeriod({
      enabled: false,
      state,
      workspaceId,
      span: 30,
      indicator,
      periodResult: undefined,
    }).status,
    'missing',
  )
  assert.equal(
    resolveSearchPeriod({
      enabled: true,
      state: { ...state, source: state.source && { ...state.source, restored: true } },
      workspaceId,
      span: 30,
      indicator,
      periodResult: undefined,
    }).status,
    'missing',
  )
  assert.equal(
    resolveSearchPeriod({
      enabled: true,
      state,
      workspaceId: WorkspaceId.parse(randomUUID()),
      span: 30,
      indicator,
      periodResult: undefined,
    }).status,
    'missing',
  )
})

await test('marketLinks picker prefers latest date and complete global snapshots', () => {
  const mk = (id: string, date: string, partial: boolean, globalLinks?: true) =>
    DocumentInfo.parse({
      workspaceId,
      id,
      kind: 'marketLinks',
      title: id,
      createdAt: 1,
      updatedAt: 1,
      version: 1,
      snapshot: {
        domain,
        date,
        market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
        source: 'Index',
        origin: 'snapshot',
        partial,
        ...(globalLinks ? { globalLinks } : {}),
      },
    })
  const olderFull = mk(randomUUID(), '2026-03-20', false, true)
  const latestPartial = mk(randomUUID(), '2026-03-31', true)
  const latestFull = mk(randomUUID(), '2026-03-31', false, true)
  const foreign = DocumentInfo.parse({
    ...latestFull,
    id: randomUUID(),
    snapshot: { ...latestFull.snapshot!, domain: 'other.example' },
  })
  assert.equal(
    pickLatestMarketLinks([olderFull, latestPartial, latestFull, foreign], domain)?.id,
    latestFull.id,
  )
  assert.equal(pickLatestMarketLinks([foreign], domain), undefined)
})

await test('CSV export and localization keys work cleanly in German and English', () => {
  const de = translator('de')
  const en = translator('en')
  const rows = [
    {
      id: 'garten.example/test',
      page: 'https://garten.example/test',
      clicks: 15,
      impressions: 240,
      referringDomains: 0 as const,
    },
  ]
  const csvDe = gapCsvRows(rows, { from: '2026-03-01', to: '2026-03-31' }, de)
  assert.deepEqual(csvDe[0], ['Seite', 'Klicks', 'Impressionen', 'Verweisende Domains', 'Von', 'Bis'])
  assert.deepEqual(csvDe[1], ['https://garten.example/test', 15, 240, 0, '2026-03-01', '2026-03-31'])
  assert.equal(csvCell('=SUM(A1)'), '"\'=SUM(A1)"')

  const csvEn = gapCsvRows(rows, { from: '2026-03-01', to: '2026-03-31' }, en)
  assert.deepEqual(csvEn[0], ['Page', 'Clicks', 'Impressions', 'Referring domains', 'From', 'To'])

  for (const t of [de, en]) {
    assert.ok(t('blSearchGap'))
    assert.ok(t('blGapNoSources'))
    assert.ok(t('blGapNoBacklinks', { domain }))
    assert.ok(t('blGapNoSearch'))
    assert.ok(t('blGapEmpty'))
  }
})
