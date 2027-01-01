import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SearchRowQuery } from '@crawlfoundry/contracts/analytics'
import { Inspection, type Inspect } from '@crawlfoundry/contracts/google'
import { GoogleReport, PeriodSeries, searchAiStart } from '@crawlfoundry/contracts/monitoring'
import {
  ProviderResponse,
  searchConsole,
  type ProviderRequest,
  type Transport,
} from '@crawlfoundry/core/providers'
import {
  SEARCH_ROW_BATCH_SIZE,
  SEARCH_ROW_PAGE_LIMIT,
  searchRowWindows,
  type StreamedSearchRow,
} from '../../packages/core/src/providers/search-console.ts'

const domain = 'shop.garden.example'
const origin = 'https://' + domain
const prefix = origin + '/de.blog/'
const grant = 'sc-domain:garden.example'
const token = 'synthetic-access-credential'
const now = Date.parse('2026-03-16T05:30:00Z')
const sites = 'https://www.googleapis.com/webmasters/v3/sites'
const inspect = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'
const input: Inspect = {
  source: '10000000-0000-4000-8000-000000000001',
  paths: [prefix + 'plants'],
  language: 'de',
}
const catalog = (...ids: string[]) => ({
  siteEntry: ids.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteOwner' })),
})
const privateUrls = [
  'https://other.garden.example/de.blog/detail',
  'https://shop.garden.example.com/de.blog/detail',
  prefix + 'entry?key=private',
  prefix + 'entry#fragment',
  prefix + 'entry?',
  prefix + 'entry#',
  prefix + 'login/session',
  prefix + 'account',
  prefix + 'alice%40example.org',
  prefix + '%2523secret',
  prefix + '%2e%2e/de.blog/traversal',
  prefix + token,
  'https://user:pass@' + domain + '/de.blog/path',
  'https://' + domain + ':8443/de.blog/detail',
  'ftp://' + domain + '/de.blog/transfer',
]
const outsidePrefix = [
  origin + '/de.blog-other/sibling',
  origin + '/en/other',
  'http://' + domain + '/de.blog/wrong-scheme',
]

type Query = {
  dimensions: string[]
  type: string
  scope?: string
  startDate: string
  endDate: string
  rowLimit: number
  startRow?: number
  dataState: string
  dimensionFilterGroups: { filters: { dimension: string; operator: string; expression: string }[] }[]
}
const queryOf = (item: ProviderRequest) => JSON.parse(item.body ?? '{}') as Query
function stub(reply: (input: ProviderRequest) => unknown) {
  const calls: ProviderRequest[] = []
  const send: Transport = (item) => {
    calls.push(item)
    return Promise.resolve(JSON.stringify(reply(item)))
  }
  return { calls, provider: searchConsole(token, send) }
}
function values(clicks: number, impressions = 50, position: number | null = 2.25) {
  return { clicks, impressions, position }
}
function analytics(q: Query, pairLimit = 500) {
  const current = q.endDate === '2026-03-12'
  const group = q.dimensions[0]
  // Devices and countries by day: one response for the whole window.
  if (q.dimensions.length === 2 && group === 'date') {
    assert.ok(q.dimensions[1] === 'device' || q.dimensions[1] === 'country')
    assert.equal(q.rowLimit, 25000)
    const part = q.dimensions[1] === 'device' ? 'MOBILE' : 'deu'
    return {
      rows: [
        { keys: [q.startDate, part], ...values(5, 12, null) },
        { keys: [q.endDate, part], ...values(3, 9) },
        { keys: [q.endDate, 'unlisted'], ...values(1) },
      ],
    }
  }
  if (q.dimensions.length === 2) {
    assert.deepEqual(q.dimensions, ['query', 'page'])
    assert.equal(q.rowLimit, pairLimit)
    return {
      rows: [
        { keys: ['wintergärten', prefix + 'plants'], ...values(current ? 8 : 3) },
        { keys: ['wintergärten', prefix + (current ? 'new' : 'old')], ...values(2) },
        { keys: [token, prefix + 'plants'], ...values(7) },
        ...privateUrls.map((path) => ({ keys: ['wintergärten', path], ...values(1) })),
      ],
    }
  }
  if (!group) {
    if (q.type === 'video' || (q.type === 'news' && !current)) return {}
    if (q.type === 'discover') return { rows: [{ clicks: 2, impressions: 9 }] }
    return { rows: [values(current ? 24 : 9)] }
  }
  if (group === 'date')
    return {
      rows: [
        { keys: [q.endDate], ...values(0, 0, 0) },
        { keys: [q.startDate], ...values(5, 12, null) },
      ],
    }
  const keys: Record<string, string[]> = {
    query: [
      'wintergärten',
      current ? 'bäume im märz' : 'bäume im februar',
      token,
      'mail@other.example',
      'user +49 1234 123456',
      'private?user=someone',
    ],
    page: [prefix + 'plants', ...privateUrls],
    country: ['deu', 'not a country'],
    device: ['MOBILE', token],
    searchAppearance: ['AMP_BLUE_LINK', 'https://other.example/'],
  }
  return {
    responseAggregationType: 'byPage',
    rows: (keys[group] ?? []).map((key) => ({ keys: [key], ...values(current ? 12 : 5) })),
  }
}

await test('GSC pages the same scoped window, marks partial reports and distinguishes loss of access', async () => {
  const offsets: number[] = []
  const { provider } = stub((item) => {
    if (item.url === sites) return catalog(grant)
    if (item.url.endsWith('/sitemaps')) return {}
    const q = queryOf(item)
    if (q.dimensions[0] === 'country') throw new ProviderResponse(503)
    if (q.dimensions[0] === 'query' && q.endDate === '2026-03-12') {
      const offset = q.startRow ?? 0
      const pairs = q.dimensions.length === 2
      if (!pairs) offsets.push(offset)
      assert.equal(q.rowLimit, pairs ? 500 : 1000)
      assert.equal(
        q.dimensionFilterGroups[0]?.filters[0]?.expression,
        '^https?://shop\\.garden\\.example/',
      )
      return {
        rows: Array.from({ length: pairs ? 500 : offset ? 1 : 1000 }, (_, i) => ({
          keys: ['garden ' + (offset + i), ...(pairs ? [prefix + 'plants'] : [])],
          ...values(1),
        })),
      }
    }
    return analytics(q)
  })
  const snapshot = GoogleReport.parse(await provider.report(grant, domain, now))
  assert.deepEqual(offsets, [0, 1000])
  assert.equal(snapshot.groups.query?.length, 1001)
  assert.equal(snapshot.queryPages?.length, 2500)
  assert.deepEqual(snapshot.limited, ['queryPage'])
  assert.deepEqual(snapshot.unavailable, ['country'])
  assert.equal(snapshot.groups.country, undefined)
  assert.equal(snapshot.current.values.clicks, 24)
  const revoked = stub((item) => {
    if (item.url === sites) return catalog(grant)
    if (queryOf(item).dimensions[0] === 'country') throw new ProviderResponse(403)
    return analytics(queryOf(item))
  })
  await assert.rejects(revoked.provider.report(grant, domain, now), { issue: 'access' })
})

await test('Google rich results expose only safe issues in an inspection', async () => {
  const { provider } = stub((item) =>
    item.url === sites
      ? catalog(prefix)
      : {
          inspectionResult: {
            richResultsResult: {
              verdict: 'FAIL',
              detectedItems: [
                {
                  richResultType: 'Product',
                  items: [
                    {
                      name: 'Plants',
                      issues: [
                        { severity: 'ERROR', issueMessage: 'Missing price' },
                        { severity: 'WARNING', issueMessage: token },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
  )
  const rows = await provider.inspect(prefix, domain, input)
  assert.deepEqual(rows[0]?.richIssues, [
    { category: 'Product', item: 'Plants', severity: 'ERROR', message: 'Missing price' },
  ])
})

await test('GSC filters grants to readable domain ancestors and exact same-host public URL prefixes', async () => {
  const child = 'sc-domain:' + domain
  const { provider, calls } = stub(() => ({
    siteEntry: [
      ...catalog(
        grant,
        grant,
        child,
        'sc-domain:other.example',
        'sc-domain:den.example',
        'sc-domain:shop.' + domain,
        ...privateUrls,
        'https://garden.example/',
        'https://www.' + domain + '/',
        prefix + 'account/',
        prefix + '?',
      ).siteEntry,
      { siteUrl: prefix, permissionLevel: 'siteFullUser' },
      { siteUrl: origin + '/', permissionLevel: 'siteRestrictedUser' },
      { siteUrl: origin + '/unverified/', permissionLevel: 'siteUnverifiedUser' },
      { siteUrl: origin + '/unknown/', permissionLevel: 'superAdmin' },
    ],
  }))
  assert.deepEqual(
    await provider.sites(domain.toUpperCase()),
    [grant, child, prefix, origin + '/'].map((id) => ({ id, name: id, domain })),
  )
  assert.deepEqual(calls, [{ url: sites, method: 'GET', headers: { authorization: 'Bearer ' + token } }])
})

await test('GSC scopes every total and breakdown to one host and compares final Pacific calendar days across DST', async () => {
  const { provider, calls } = stub((item) => {
    if (item.url === sites) return catalog(grant)
    if (item.url.endsWith('/sitemaps')) return {}
    return analytics(queryOf(item))
  })
  const snapshot = GoogleReport.parse(await provider.report(grant, domain, now))
  const { current, previous, groups } = snapshot
  // The window ends yesterday (UTC) like every source. Final days end three Pacific
  // days back: later days are not delivered yet, and the window before is read over
  // the same 27 days.
  assert.deepEqual(current.period, { from: '2026-02-14', to: '2026-03-15' })
  assert.equal(current.availableTo, '2026-03-12')
  assert.deepEqual(previous?.period, { from: '2026-01-15', to: '2026-02-13' })
  assert.equal(previous?.availableTo, '2026-02-10')
  assert.deepEqual(current.values, values(24))
  assert.deepEqual(previous?.values, values(9))
  assert.deepEqual(current.days, [
    { date: current.period.from, ...values(5, 12, null) },
    { date: '2026-03-12', ...values(0, 0, null) },
  ])
  assert.equal(snapshot.partial, true)
  assert.deepEqual(snapshot.sitemaps, [])
  assert.deepEqual(snapshot.queryPages, [
    { name: 'wintergärten', page: prefix + 'plants', ...values(8), previous: values(3) },
    { name: 'wintergärten', page: prefix + 'new', ...values(2), previous: null },
  ])
  assert.deepEqual(groups.query, [
    { name: 'wintergärten', ...values(12), previous: values(5) },
    { name: 'bäume im märz', ...values(12), previous: null },
  ])
  assert.deepEqual(
    groups.type?.map((row) => row.name),
    ['web', 'image', 'news', 'discover', 'googleNews'],
  )
  assert.equal(groups.type?.find((row) => row.name === 'news')?.previous, null)
  assert.deepEqual(groups.type?.slice(-2), [
    { name: 'discover', ...values(2, 9, null), previous: values(2, 9, null) },
    { name: 'googleNews', ...values(24, 50, null), previous: values(9, 50, null) },
  ])
  assert.deepEqual(
    groups.page?.map((row) => row.name),
    [prefix + 'plants'],
  )
  assert.equal(groups.appearance?.[0]?.name, 'AMP_BLUE_LINK')
  assert.equal(groups.device?.[0]?.name, 'MOBILE')
  assert.equal(groups.country?.[0]?.name, 'deu')
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /credential|mail@|other\.example|private|fragment|session|traversal/,
  )
  assert.equal(calls.filter((item) => item.url === sites).length, 1)
  for (const item of calls) {
    assert.equal(item.headers?.authorization, 'Bearer ' + token)
    assert.ok(!item.body?.includes(token) && !item.url.includes(token))
    if (item.url === sites || item.url.endsWith('/sitemaps')) continue
    assert.equal(item.method, 'POST')
    assert.equal(item.url, sites + '/' + encodeURIComponent(grant) + '/searchAnalytics/query')
    const q = queryOf(item)
    assert.equal(q.dataState, 'final')
    assert.deepEqual(q.dimensionFilterGroups, [
      {
        filters: [
          {
            dimension: 'page',
            operator: 'includingRegex',
            expression: '^https?://shop\\.garden\\.example/',
          },
        ],
      },
    ])
    assert.equal(
      q.dimensions.length,
      q.rowLimit === 1 ? 0 : q.rowLimit === 500 || q.rowLimit === 25000 ? 2 : 1,
    )
  }
})

await test('GSC uses the same 30 days for both the native report and its stored trend', async () => {
  // Read at noon UTC: the window ends yesterday, Search Console has delivered up to
  // three Pacific days back. Both windows are read over the same 28 delivered days.
  for (const [at, from, to, delivered, previousFrom, previousTo, previousDelivered, length] of [
    [
      '2027-01-03',
      '2026-12-04',
      '2027-01-02',
      '2026-12-31',
      '2026-11-04',
      '2026-12-03',
      '2026-12-01',
      28,
    ],
    [
      '2024-03-03',
      '2024-02-02',
      '2024-03-02',
      '2024-02-29',
      '2024-01-03',
      '2024-02-01',
      '2024-01-30',
      28,
    ],
    [
      '2026-04-02',
      '2026-03-03',
      '2026-04-01',
      '2026-03-30',
      '2026-02-01',
      '2026-03-02',
      '2026-02-28',
      28,
    ],
  ] as const) {
    const instant = Date.parse(at + 'T12:00:00Z')
    const { provider, calls } = stub((item) => {
      if (item.url === sites) return catalog(grant)
      if (item.url.endsWith('/sitemaps')) return {}
      const q = queryOf(item)
      return analytics(q, q.rowLimit)
    })
    const report = GoogleReport.parse(await provider.report(grant, domain, instant))
    const stored = PeriodSeries.parse(await provider.history(grant, domain, to, 30, instant))
    assert.deepEqual(report.current.period, { from, to })
    assert.equal(report.current.availableTo, delivered)
    assert.deepEqual(report.previous?.period, { from: previousFrom, to: previousTo })
    assert.equal(report.previous?.availableTo, previousDelivered)
    assert.deepEqual(stored.current, report.current)
    assert.deepEqual(stored.previous, report.previous)
    const all = calls.filter((item) => item.body).map(queryOf)
    // Google's AI answers have a window and a query of their own.
    assert.equal(all.filter((q) => q.scope === 'generativeAi').length > 0, delivered >= searchAiStart)
    const queries = all.filter((q) => !q.scope)
    const dayQueries = queries.filter((q) => q.dimensions.join() === 'date')
    assert.equal(dayQueries.length, 4)
    // The report and its stored trend each read devices and countries by day.
    assert.equal(
      queries.filter((q) => q.dimensions.length === 2 && q.dimensions[0] === 'date').length,
      4,
    )
    for (const q of queries) {
      if (q.dimensions.join() === 'date') assert.equal(q.rowLimit, length)
      assert.deepEqual(
        { from: q.startDate, to: q.endDate },
        q.endDate === delivered
          ? { from, to: delivered }
          : { from: previousFrom, to: previousDelivered },
      )
    }
  }
})

await test('GSC preserves missing comparison, omitted days and unavailable sitemaps without inventing totals', async () => {
  const { provider, calls } = stub((item) => {
    if (item.url === sites) return catalog(prefix)
    if (item.url.endsWith('/sitemaps')) throw new ProviderResponse(403)
    const q = queryOf(item)
    if (q.type === 'googleNews' || q.dimensions.length === 2) throw new ProviderResponse(400)
    if (q.endDate === '2026-02-10' || q.dimensions[0] === 'date') return {}
    if (q.dimensions[0] === 'page')
      return { rows: [prefix + 'plants', ...outsidePrefix].map((p) => ({ keys: [p], ...values(2) })) }
    return analytics(q)
  })
  const snapshot = GoogleReport.parse(await provider.report(prefix, domain, now))
  assert.equal(snapshot.queryPages, undefined)
  assert.equal(snapshot.previous, null)
  assert.deepEqual(snapshot.current.days, [])
  assert.deepEqual(snapshot.current.values, values(24))
  assert.equal(snapshot.sitemaps, null)
  assert.deepEqual(snapshot.groups.page, [{ name: prefix + 'plants', ...values(2), previous: null }])
  assert.ok(snapshot.groups.query?.every((row) => row.previous === null))
  assert.ok(snapshot.groups.type?.every((row) => row.name !== 'googleNews'))
  for (const item of calls.filter((r) => r.body)) {
    assert.equal(
      queryOf(item).dimensionFilterGroups[0]?.filters[0]?.expression,
      '^https://shop\\.garden\\.example/de\\.blog/',
    )
  }
  const empty = stub((item) => (item.url === sites ? catalog(grant) : {}))
  await assert.rejects(empty.provider.report(grant, domain, now), { issue: 'empty' })
  assert.equal(empty.calls.length, 2)
})

await test('GSC sitemaps keep only submitted web counts and distinguish unknown fields, explicit zero and invalid times', async () => {
  const path = prefix + 'sitemap.xml'
  const { provider, calls } = stub((item) =>
    item.url === sites
      ? catalog(prefix)
      : {
          sitemap: [
            {
              path,
              lastSubmitted: '2026-03-01T04:30:00+02:00',
              lastDownloaded: '2026-03-10T01:02:03.123456789Z',
              warnings: '0',
              errors: 2,
              isPending: false,
              contents: [
                { type: 'image', submitted: '66' },
                { type: 'web', submitted: '23', indexed: '22' },
              ],
            },
            {
              path: prefix + 'empty.xml',
              lastDownloaded: '2026-02-31',
              lastSubmitted: 'yesterday',
              contents: [{ type: 'web', indexed: '12' }],
            },
            { path: prefix + 'zero.xml', contents: [{ type: 'web', submitted: 0 }] },
            { path, errors: 99 },
            ...[...outsidePrefix, ...privateUrls].map((path) => ({ path })),
          ],
        },
  )
  const items = await provider.maps(prefix, domain)
  assert.deepEqual(items, [
    {
      path,
      submittedAt: Date.parse('2026-03-01T02:30:00Z'),
      downloadedAt: Date.parse('2026-03-10T01:02:03.123Z'),
      pending: false,
      errors: 2,
      warnings: 0,
      pages: 23,
    },
    {
      path: prefix + 'empty.xml',
      submittedAt: null,
      downloadedAt: null,
      pending: null,
      errors: null,
      warnings: null,
      pages: null,
    },
    {
      path: prefix + 'zero.xml',
      submittedAt: null,
      downloadedAt: null,
      pending: null,
      errors: null,
      warnings: null,
      pages: 0,
    },
  ])
  assert.deepEqual(
    calls.map((item) => [item.method, item.url]),
    [
      ['GET', sites],
      ['GET', sites + '/' + encodeURIComponent(prefix) + '/sitemaps'],
    ],
  )
  for (const errors of [false, '', -1, 1.25, '99999999999999999999']) {
    const bad = stub((item) => (item.url === sites ? catalog(prefix) : { sitemap: [{ path, errors }] }))
    await assert.rejects(bad.provider.maps(prefix, domain), { issue: 'invalid' })
  }
})

await test('GSC validates an entire inspection batch before sending a URL, including exact URL prefix and host', async () => {
  const { calls, provider } = stub(() => catalog(prefix))
  for (const raw of [...privateUrls, ...outsidePrefix]) {
    await assert.rejects(provider.inspect(prefix, domain, { ...input, paths: [...input.paths, raw] }), {
      issue: 'mismatch',
    })
  }
  for (const paths of [
    [],
    [...input.paths, ...input.paths],
    ['a', 'b', 'c', 'd'].map((p) => prefix + p),
  ]) {
    await assert.rejects(provider.inspect(prefix, domain, { ...input, paths }), { issue: 'invalid' })
  }
  await assert.rejects(
    provider.inspect(grant, domain, { ...input, paths: ['https://other.garden.example/'] }),
    { issue: 'mismatch' },
  )
  assert.equal(calls.length, 0)
})

await test('GSC inspection retains only verified canonical URLs, referring pages, sitemaps and safe status fields', async () => {
  const refs = Array.from({ length: 15 }, (_, i) => prefix + 'ref-' + i)
  const { provider, calls } = stub((item) => {
    if (item.url === sites) return catalog(prefix)
    return {
      inspectionResult: {
        inspectionResultLink: 'https://other.example/?secret=1',
        indexStatusResult: {
          verdict: 'PASS',
          coverageState: 'Gesendet und indexiert',
          robotsTxtState: 'ALLOWED',
          indexingState: 'INDEXING_ALLOWED',
          pageFetchState: 'SUCCESSFUL',
          googleCanonical: outsidePrefix[0],
          userCanonical: prefix + 'plants',
          lastCrawlTime: '2026-03-06T12:23:34.555999Z',
          sitemap: [...privateUrls, ...outsidePrefix, prefix + 'sitemap.xml', prefix + 'sitemap.xml'],
          referringUrls: [...outsidePrefix, ...privateUrls, refs[0], ...refs],
        },
        richResultsResult: { verdict: 'NEUTRAL', detectedItems: [{ name: token }] },
        ampResult: { verdict: 'FAIL', ampUrl: privateUrls[1] },
      },
    }
  })
  const results = await provider.inspect(prefix, domain, input)
  assert.deepEqual(Inspection.parse(results[0]), {
    url: prefix + 'plants',
    verdict: 'PASS',
    coverage: 'Gesendet und indexiert',
    robots: 'ALLOWED',
    indexing: 'INDEXING_ALLOWED',
    fetch: 'SUCCESSFUL',
    crawledAt: Date.parse('2026-03-06T12:23:34.555Z'),
    googleCanonical: null,
    userCanonical: prefix + 'plants',
    richResults: 'NEUTRAL',
    amp: 'FAIL',
    referring: refs.slice(0, 10),
    sitemaps: [prefix + 'sitemap.xml'],
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.method, 'POST')
  assert.equal(calls[1]?.url, inspect)
  assert.equal(calls[1]?.headers?.authorization, 'Bearer ' + token)
  assert.deepEqual(JSON.parse(calls[1]?.body ?? ''), {
    siteUrl: prefix,
    inspectionUrl: input.paths[0],
    languageCode: 'de-DE',
  })
  const absent = stub((item) =>
    item.url === sites
      ? catalog(grant)
      : {
          inspectionResult: {
            indexStatusResult: {
              verdict: 'VERDICT_UNSPECIFIED',
              coverageState: token,
              robotsTxtState: 'name@example.org',
              indexingState: 'UNKNOWN',
              pageFetchState: token,
              lastCrawlTime: '0',
              googleCanonical: privateUrls[0],
            },
            richResultsResult: { verdict: token },
          },
        },
  )
  const paths = ['one', 'two', 'three'].map((path) => prefix + path)
  const redacted = await absent.provider.inspect(grant, domain, { ...input, paths, language: 'en' })
  assert.deepEqual(
    redacted,
    paths.map((url) => ({
      url,
      verdict: null,
      coverage: null,
      robots: null,
      indexing: null,
      fetch: null,
      crawledAt: null,
      googleCanonical: null,
      userCanonical: null,
      richResults: null,
      amp: null,
      referring: [],
      sitemaps: [],
    })),
  )
  assert.equal(
    (JSON.parse(absent.calls[1]?.body ?? '') as { languageCode: string }).languageCode,
    'en-US',
  )
})

await test('GSC checks every grant again for reads and never sends requests on a workspace mismatch', async () => {
  let authorized = true
  const { provider, calls } = stub(() =>
    authorized ? catalog(grant) : catalog('sc-domain:other.example'),
  )
  await provider.sites(domain)
  authorized = false
  await assert.rejects(provider.report(grant, domain, now), { issue: 'mismatch' })
  await assert.rejects(provider.maps(grant, domain), { issue: 'mismatch' })
  await assert.rejects(provider.inspect(grant, domain, input), { issue: 'mismatch' })
  await assert.rejects(provider.report('sc-domain:example.org', domain, now), { issue: 'mismatch' })
  await assert.rejects(provider.report(grant, domain + '|other.example', now), { issue: 'mismatch' })
  assert.equal(calls.length, 4)
  assert.ok(calls.every((item) => item.url === sites))
})

await test('GSC rejects invalid totals, wrong aggregation and duplicate or out-of-period rows with sanitized failures', async () => {
  for (const broken of [
    { rows: [values(1), values(2)] },
    { rows: [{ ...values(1), keys: ['unexpected'] }] },
    { rows: [values(1, 0)] },
    { rows: [values(-1)] },
    { rows: [values(1.25)] },
    { rows: [values(2, 7, 0)] },
    { error: { message: token } },
    { rows: [values(5)], responseAggregationType: 'byProperty' },
  ]) {
    const { provider } = stub((item) => (item.url === sites ? catalog(grant) : broken))
    await assert.rejects(provider.report(grant, domain, now), { issue: 'invalid', message: 'invalid' })
  }
  for (const keys of [['bad date'], ['2026-02-10'], ['2026-02-11', '2026-02-11']]) {
    const { provider } = stub((item) =>
      item.url === sites
        ? catalog(grant)
        : queryOf(item).dimensions.length
          ? { rows: keys.map((key) => ({ keys: [key], ...values(2) })) }
          : { rows: [values(3)] },
    )
    await assert.rejects(provider.report(grant, domain, now), { issue: 'invalid', message: 'invalid' })
  }
  for (const [status, issue] of [
    [401, 'access'],
    [403, 'access'],
    [429, 'quota'],
    [500, 'unavailable'],
  ] as const) {
    const { provider } = stub(() => {
      throw new ProviderResponse(status)
    })
    await assert.rejects(provider.sites(domain), { issue, message: issue })
  }
  await assert.rejects(searchConsole(token, () => Promise.reject(new Error(token))).sites(domain), {
    issue: 'unavailable',
    message: 'unavailable',
  })
  await assert.rejects(
    searchConsole(token, () => Promise.resolve(JSON.stringify({ error: { message: token } }))).sites(
      domain,
    ),
    { issue: 'invalid' },
  )
  await assert.rejects(searchConsole(token + '\n', () => Promise.resolve('{}')).sites(domain), {
    issue: 'access',
  })
})

await test('GSC saves scoped rankings and real query-page pairs for the selected window only', async () => {
  const { calls, provider } = stub((item) =>
    item.url === sites ? catalog(grant) : analytics(queryOf(item), 300),
  )
  // The database supplies an empty object for a period without a selection.
  const data = PeriodSeries.parse(await provider.history(grant, domain, '2026-03-12', 7, now, {}))
  assert.equal(data.kind, 'search')
  assert.deepEqual(data.current.period, { from: '2026-03-06', to: '2026-03-12' })
  assert.deepEqual(data.previous?.period, { from: '2026-02-27', to: '2026-03-05' })
  assert.ok(data.breakdown)
  const { groups, queryPages, partial, totals } = data.breakdown
  assert.equal(totals, 'direct')
  assert.equal(partial, true)
  assert.deepEqual(Object.keys(groups).sort(), [
    'appearance',
    'country',
    'device',
    'page',
    'query',
    'type',
  ])
  assert.deepEqual(groups.query?.[0], { name: 'wintergärten', ...values(12), previous: values(5) })
  assert.deepEqual(groups.page, [{ name: prefix + 'plants', ...values(12), previous: values(5) }])
  assert.deepEqual(queryPages, [
    { name: 'wintergärten', page: prefix + 'plants', ...values(8), previous: values(3) },
    { name: 'wintergärten', page: prefix + 'new', ...values(2), previous: null },
  ])
  assert.deepEqual(groups.type?.[0], { name: 'web', ...values(24), previous: values(9) })
  assert.equal(calls.filter((item) => item.url === sites).length, 1)
  for (const item of calls.slice(1)) {
    assert.equal(item.url, sites + '/' + encodeURIComponent(grant) + '/searchAnalytics/query')
    const q = queryOf(item)
    assert.deepEqual(
      { from: q.startDate, to: q.endDate },
      q.endDate === '2026-03-12' ? data.current.period : data.previous?.period,
    )
    assert.equal(
      q.dimensionFilterGroups[0]?.filters[0]?.expression,
      '^https?://shop\\.garden\\.example/',
    )
  }
})

await test('GSC history bounds each ranking and flags unsupported groups without hiding quota or access loss', async () => {
  const { provider, calls } = stub((item) => {
    if (item.url === sites) return catalog(grant)
    const q = queryOf(item)
    if (q.dimensions[0] === 'country') throw new ProviderResponse(400)
    if (q.dimensions[0] === 'date' || q.endDate !== '2026-03-12') throw new ProviderResponse(503)
    if (q.dimensions[0] === 'query' || q.dimensions[0] === 'page')
      return {
        rows: Array.from({ length: q.rowLimit }, (_, i) => ({
          keys: q.dimensions.map((d) => (d === 'query' ? 'garden ' : prefix) + i),
          ...values(1),
        })),
      }
    return analytics(q)
  })
  const data = PeriodSeries.parse(await provider.history(grant, domain, '2026-03-12', 90, now))
  assert.equal(data.kind, 'search')
  assert.equal(data.previous, null)
  assert.deepEqual(data.current.days, [])
  assert.deepEqual(data.current.values, values(24))
  assert.ok(data.breakdown)
  assert.deepEqual(data.breakdown.limited, ['page', 'query', 'queryPage'])
  assert.deepEqual(data.breakdown.unavailable, ['country', 'date', 'previous'])
  assert.equal(data.breakdown.groups.query?.length, 300)
  assert.equal(data.breakdown.groups.page?.length, 300)
  assert.equal(data.breakdown.queryPages?.length, 300)
  assert.equal(
    calls.some((item) => queryOf(item).startRow !== undefined),
    false,
  )
  const empty = stub((item) => (item.url === sites ? catalog(grant) : {}))
  await assert.rejects(empty.provider.history(grant, domain, '2026-03-12', 90, now), { issue: 'empty' })
  assert.equal(empty.calls.length, 2)
  for (const [status, issue] of [
    [403, 'access'],
    [429, 'quota'],
  ] as const) {
    const blocked = stub((item) => {
      if (item.url === sites) return catalog(grant)
      const q = queryOf(item)
      if (q.dimensions[0] === 'page') throw new ProviderResponse(status)
      return analytics(q)
    })
    await assert.rejects(blocked.provider.history(grant, domain, '2026-03-12', 90, now), { issue })
  }
})

await test('GSC selection history requests only exact filtered totals and daily rows', async () => {
  const page = prefix + 'plants'
  const query = 'wintergärten'
  for (const match of [{ page }, { query }, { page, query }]) {
    const { provider, calls } = stub((item) =>
      item.url === sites ? catalog(grant) : analytics(queryOf(item)),
    )
    const data = PeriodSeries.parse(await provider.history(grant, domain, '2026-03-12', 7, now, match))
    assert.equal(data.kind, 'search')
    assert.equal(data.breakdown, undefined)
    assert.equal(calls[0]?.url, sites)
    const requests = calls.slice(1).map(queryOf)
    assert.deepEqual(
      requests.map((q) => q.dimensions),
      [[], ['date'], [], ['date']],
    )
    for (const q of requests) {
      assert.equal(q.type, 'web')
      assert.deepEqual(
        q.dimensionFilterGroups[0]?.filters.slice(1),
        Object.entries(match).map(([dimension, expression]) => ({
          dimension,
          expression,
          operator: 'equals',
        })),
      )
    }
  }
})

await test('long Search Console ranges stop at the current Pacific history boundary and keep whole-day gaps', async () => {
  const { calls, provider } = stub((item) =>
    item.url === sites ? catalog(grant) : analytics(queryOf(item), 300),
  )
  const data = PeriodSeries.parse(await provider.history(grant, domain, '2026-03-05', 480, now))
  assert.equal(data.kind, 'search')
  assert.equal(data.current.period.from, '2024-11-11')
  assert.equal(data.current.availableFrom, '2024-11-16')
  assert.equal(data.previous, null)
  assert.equal(data.current.days.length, 2)
  const queries = calls.filter((item) => item.url !== sites).map(queryOf)
  assert.equal(queries.length, 15)
  assert.ok(data.breakdown)
  // Shares by day start where Google's history starts, one value per day.
  assert.equal(data.breakdown.daily?.device?.from, '2024-11-16')
  assert.equal(data.breakdown.daily?.device?.parts[0]?.name, 'MOBILE')
  assert.equal(data.breakdown.daily?.device?.parts[0]?.clicks.length, 475)
  assert.equal(data.breakdown.daily?.device?.parts[0]?.clicks.at(-1), 3)
  assert.equal(data.breakdown.daily?.device?.parts[0]?.clicks[0], 5)
  assert.ok(data.breakdown.groups.type?.every((row) => row.previous === null))
  assert.ok(data.breakdown.queryPages?.every((row) => row.previous === null))
  for (const q of queries) {
    assert.equal(q.startDate, '2024-11-16')
    assert.equal(q.endDate, '2026-03-05')
    assert.equal(q.dataState, 'final')
    if (q.dimensions.join() === 'date')
      assert.equal(q.rowLimit, 1 + (Date.parse(q.endDate) - Date.parse(q.startDate)) / 86400000)
    if (!q.dimensions.length) assert.equal(q.rowLimit, 1)
    assert.equal(q.dimensionFilterGroups[0]?.filters[0]?.dimension, 'page')
    assert.ok(q.dimensionFilterGroups[0]?.filters[0]?.expression.includes('shop\\.garden\\.example'))
  }
  const before = calls.length
  await assert.rejects(provider.history(grant, domain, '2023-08-28', 365, now), { issue: 'empty' })
  assert.equal(calls.length, before)
})

await test('GSC streamRows paginates with rowLimit 25000 and startRow up to 50000 in bounded batches', async () => {
  const { delivered: windows } = searchRowWindows(30, now)
  assert.deepEqual(windows.period, { from: '2026-02-14', to: '2026-03-12' })
  // The previous window has the same length as the current one (rangeEnding).
  assert.deepEqual(windows.previous, { from: '2026-01-15', to: '2026-02-10' })
  const year = searchRowWindows(30, now, 'year')
  assert.deepEqual(year.previous, { from: '2025-02-14', to: '2025-03-15' })
  assert.deepEqual(year.delivered.previous, { from: '2025-02-14', to: '2025-03-12' })
  assert.throws(() => searchRowWindows(180, now, 'year'))
  const report = searchRowWindows(30, now)
  assert.equal(report.clipped, false)
  assert.deepEqual(report.period, { from: '2026-02-14', to: '2026-03-15' })
  assert.deepEqual(report.previous, { from: '2026-01-15', to: '2026-02-13' })

  // 480 days up to the last final day stay inside Google's 16 months.
  const horizon = searchRowWindows(480, now)
  assert.equal(horizon.clipped, false)
  assert.equal(horizon.previous, null)
  assert.equal(horizon.period.to, '2026-03-15')
  assert.equal(horizon.delivered.period.to, '2026-03-12')

  const seenCurrent = { query: 0, page: 0, queryPage: 0 }
  const seenPrev = { query: 0, page: 0, queryPage: 0 }
  const chunkSizes: number[] = []

  const { calls, provider } = stub((item) => {
    if (item.url === sites) return catalog(grant)
    const q = queryOf(item)
    if (!q.dimensions.length) return { rows: [values(999, 50_000, 4.2)] }
    const isCurrent = q.endDate === windows.period.to
    const offset = q.startRow ?? 0
    assert.equal(q.rowLimit, SEARCH_ROW_PAGE_LIMIT)
    assert.ok(offset < 50_000)
    if (!isCurrent) {
      if (offset > 0) return {}
      return {
        rows: Array.from({ length: 120 }, (_, i) => ({
          keys:
            q.dimensions.length === 2
              ? [`q-${i}`, `${prefix}p-${i}`]
              : [q.dimensions[0] === 'page' ? `${prefix}p-${i}` : `q-${i}`],
          clicks: 3,
          impressions: 20,
          position: 5.5,
        })),
      }
    }
    const dim = q.dimensions.length === 2 ? 'queryPage' : q.dimensions[0]
    const count = dim === 'page' && offset === 25_000 ? 1_200 : 25_000
    return {
      rows: Array.from({ length: count }, (_, idx) => {
        const i = offset + idx
        return {
          keys:
            dim === 'queryPage'
              ? [`query ${i}`, `${prefix}p-${i}`]
              : [dim === 'page' ? `${prefix}p-${i}` : `query ${i}`],
          clicks: (i % 17) + 1,
          impressions: (i % 90) + 20,
          position: 1 + (i % 25),
        }
      }),
    }
  })

  const summary = await provider.streamRows(grant, domain, windows, {
    onCurrentBatch: (dim, rows: StreamedSearchRow[]) => {
      assert.ok(rows.length > 0 && rows.length <= SEARCH_ROW_BATCH_SIZE)
      chunkSizes.push(rows.length)
      seenCurrent[dim] += rows.length
      return Promise.resolve()
    },
    onPreviousBatch: (dim, rows: StreamedSearchRow[]) => {
      seenPrev[dim] += rows.length
      return Promise.resolve()
    },
  })

  assert.deepEqual(seenCurrent, { query: 50_000, page: 26_200, queryPage: 50_000 })
  assert.deepEqual(seenPrev, { query: 120, page: 120, queryPage: 120 })
  assert.ok(chunkSizes.every((size) => size <= 2_500))
  assert.deepEqual([...summary.limited].sort(), ['query', 'queryPage'])
  assert.deepEqual(summary.unavailable, [])
  assert.equal(summary.hasPrevious, true)

  const analyticsCalls = calls.filter((c) => c.url !== sites).map(queryOf)
  const queryStartRows = analyticsCalls
    .filter(
      (q) => q.endDate === windows.period.to && q.dimensions.length === 1 && q.dimensions[0] === 'query',
    )
    .map((q) => q.startRow ?? 0)
  assert.deepEqual(queryStartRows, [0, 25_000])
})

await test('GSC streamRows sanitizes PII, marks partial limits and unavailable sections, and preserves fatal failures', async () => {
  const { delivered: windows } = searchRowWindows(30, now)
  const overlongPage = prefix + 'x'.repeat(1030)
  const { provider } = stub((item) => {
    if (item.url === sites) return catalog(grant)
    const q = queryOf(item)
    if (!q.dimensions.length) {
      return q.endDate === windows.period.to
        ? { rows: [values(10, 100, 3.1)] }
        : (() => {
            throw new ProviderResponse(503)
          })()
    }
    if (q.dimensions.length === 2) throw new ProviderResponse(400)
    if (q.dimensions[0] === 'query') {
      if ((q.startRow ?? 0) > 0) throw new ProviderResponse(400)
      return {
        rows: [
          { keys: ['valid term'], ...values(4, 40, 2) },
          { keys: [token], ...values(9, 90, 1) },
          { keys: ['person@example.com'], ...values(1, 10, 4) },
          ...Array.from({ length: 24_997 }, (_, i) => ({ keys: [`extra-${i}`], ...values(1, 5, 8) })),
        ],
      }
    }
    return {
      rows: [
        { keys: [prefix + 'plants'], ...values(4, 40, 2) },
        { keys: [overlongPage], ...values(3, 30, 3) },
        ...privateUrls.map((u) => ({ keys: [u], ...values(1, 5, 9) })),
      ],
    }
  })

  const batches: Record<string, StreamedSearchRow[]> = { query: [], page: [], queryPage: [] }
  const summary = await provider.streamRows(grant, domain, windows, {
    onCurrentBatch: (dim, rows) => {
      batches[dim]?.push(...rows)
      return Promise.resolve()
    },
    onPreviousBatch: () => Promise.resolve(),
  })

  // 25,000 delivered rows minus the row with the access token and the e-mail address.
  assert.equal(batches.query?.length, 24_998)
  assert.ok(!batches.query?.some((r) => r.key === token || r.key.includes('@')))
  assert.equal(batches.query?.[0]?.key, 'valid term')
  assert.deepEqual(
    batches.page?.map((r) => r.key),
    [prefix + 'plants'],
  )
  assert.deepEqual(batches.queryPage, [])
  assert.deepEqual(summary.limited, ['query'])
  assert.deepEqual([...summary.unavailable].sort(), ['previous', 'queryPage'])
  assert.equal(summary.hasPrevious, false)

  for (const [status, issue] of [
    [401, 'access'],
    [403, 'access'],
    [429, 'quota'],
  ] as const) {
    const { provider: blocked } = stub((item) => {
      if (item.url === sites) return catalog(grant)
      const q = queryOf(item)
      if (q.dimensions[0] === 'page') throw new ProviderResponse(status)
      return q.dimensions.length
        ? { rows: [{ keys: ['ok'], ...values(1, 10, 2) }] }
        : { rows: [values(1)] }
    })
    await assert.rejects(
      blocked.streamRows(grant, domain, windows, { onCurrentBatch: () => Promise.resolve() }),
      { issue },
    )
  }

  assert.throws(() =>
    SearchRowQuery.parse({ dimension: 'query', pivot: { field: 'query', value: 'x' } }),
  )
  assert.throws(() => SearchRowQuery.parse({ dimension: 'query', pageSize: 1001 }))
  assert.throws(() => SearchRowQuery.parse({ dimension: 'query', span: 180, compare: 'year' }))
  assert.ok(SearchRowQuery.safeParse({ dimension: 'query', span: 90, compare: 'year' }).success)
  assert.throws(() => SearchRowQuery.parse({ dimension: 'query', search: 'x'.repeat(201) }))
  assert.doesNotThrow(() =>
    SearchRowQuery.parse({
      dimension: 'queryPage',
      pivot: { field: 'page', value: prefix + 'plants' },
      pageSize: 1000,
    }),
  )
})
