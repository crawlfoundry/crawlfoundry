import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PeriodSeries, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import {
  ga4,
  ProviderResponse,
  type ProviderRequest,
  type Transport,
} from '@crawlfoundry/core/providers'

const domain = 'garden.example',
  token = 'test-credential-only',
  // The report ends yesterday, 30 March. The running day is read on its own.
  now = Date.parse('2026-03-31T12:23:00Z')
const stream = (id: string, host = domain, property = '42') => ({
  name: 'properties/' + property + '/dataStreams/' + id,
  type: 'WEB_DATA_STREAM',
  webStreamData: { defaultUri: 'https://' + host },
})
function row(metrics: (number | null)[], ...labels: string[]) {
  return {
    dimensionValues: labels.map((value) => ({ value })),
    metricValues: metrics.map((value) => (value == null ? {} : { value: String(value) })),
  }
}
type Query = {
  dateRanges: { name?: string; startDate: string; endDate: string }[]
  limit?: string
  dimensions?: { name: string }[]
  metrics: { name: string }[]
  dimensionFilter: unknown
}
function batchRequests(input: ProviderRequest) {
  return (JSON.parse(input.body ?? '{}') as { requests: Query[] }).requests
}
function report(input: Query) {
  const day = input.dateRanges[0]?.endDate === '2026-03-30'
  const dimension = input.dimensions?.[0]?.name
  if (input.dateRanges[0]?.endDate === 'today') return { rows: [row([16, 17, 28, 0, 0])] }
  if (!dimension) return { rows: [row(day ? [20, 31, 53, 0.4, 47.5] : [10, 12, 22, 0.25, 4])] }
  if (dimension === 'date')
    return {
      rows: day
        ? [row([16, 17, 28, 0, 0], '20260330'), row([11, 14, 25, null, null], '20260301')]
        : [row([3], '20260228')],
    }
  const values: Record<string, string[]> = {
    countryId: ['de'],
    deviceCategory: ['mobile'],
    browser: ['Firefox'],
    operatingSystem: ['Linux'],
    languageCode: ['de-de'],
    pagePath: [
      '/welcome?secret=1',
      '/welcome#never',
      '/account/profile',
      '/secret%40mail.example',
      '/' + token,
    ],
    landingPage: ['/start'],
    sessionSource: ['https://source.example/path?secret=1', 'mail@example.org', '+12345678901234'],
    sessionDefaultChannelGroup: ['Organic Search', '(not set)', '(none)', '(other)', '(direct)', token],
  }
  return {
    dimensionHeaders: [{ name: dimension }, { name: 'dateRange' }],
    metricHeaders: [{ name: 'totalUsers' }],
    rows: (values[dimension] ?? []).flatMap((value) => [
      row([5], value, 'previous'),
      row([10], value, 'current'),
    ]),
  }
}
function sample(calls: ProviderRequest[]): Transport {
  return (input) => {
    calls.push(input)
    if (input.url.includes('/dataStreams'))
      return Promise.resolve(
        JSON.stringify({
          dataStreams: [
            stream('312', 'unrelated.example'),
            stream('123', 'www.' + domain),
            stream('222'),
            stream('333', domain, '536'),
          ],
        }),
      )
    if (input.url.endsWith(':runRealtimeReport'))
      return Promise.resolve(JSON.stringify({ rows: [row([4, 11], 'recent'), row([3, 5], 'now')] }))
    return Promise.resolve(JSON.stringify({ reports: batchRequests(input).map(report) }))
  }
}

await test('GA4 lists only verified properties, follows pagination and ignores unrelated web and app streams', async () => {
  const calls: ProviderRequest[] = []
  const source = ga4(token, (input) => {
    calls.push(input)
    const { pathname, searchParams } = new URL(input.url)
    const next = searchParams.get('pageToken')
    if (pathname.endsWith('/accountSummaries'))
      return Promise.resolve(
        JSON.stringify(
          next
            ? {
                accountSummaries: [
                  {
                    propertySummaries: [
                      { property: 'properties/42', displayName: 'Garden Shop' },
                      { property: 'properties/7', displayName: token },
                    ],
                  },
                ],
              }
            : {
                accountSummaries: [
                  {
                    propertySummaries: [
                      { property: 'properties/12', displayName: 'Other' },
                      { property: 'properties/../fake' },
                    ],
                  },
                ],
                nextPageToken: 'a+b/?=',
              },
        ),
      )
    if (pathname.includes('/42/'))
      return Promise.resolve(
        JSON.stringify(
          next
            ? {
                dataStreams: [stream('12')],
              }
            : { dataStreams: [stream('44', 'other.example')], nextPageToken: 'next' },
        ),
      )
    if (pathname.includes('/7/'))
      return Promise.resolve(JSON.stringify({ dataStreams: [stream('74', domain, '7')] }))
    return Promise.resolve(
      JSON.stringify({
        dataStreams: [
          stream('44', domain, '13'),
          stream('22', 'other.example', '12'),
          stream('24', 'www.' + domain, '12'),
          { ...stream('23', domain, '12'), type: 'ANDROID_APP_DATA_STREAM' },
          stream('98', 'someone@' + domain, '12'),
        ],
      }),
    )
  })
  const destinations = await source.sites(domain)
  assert.equal(destinations.length, 2)
  assert.deepEqual(
    destinations.find((site) => site.id === '42'),
    { id: '42', name: 'Garden Shop', domain },
  )
  assert.equal(JSON.stringify(destinations).includes(token), false)
  assert.ok(
    calls.every(
      (request) =>
        request.method === 'GET' &&
        new URL(request.url).origin === 'https://analyticsadmin.googleapis.com',
    ),
  )
  assert.equal(new URL(calls[1]?.url ?? '').searchParams.get('pageToken'), 'a+b/?=')
  assert.equal(calls.length, 6)
})

await test('GA4 checks properties beyond the first 200 and distinguishes denied access from an empty account', async () => {
  const search = (count: number) =>
    ga4(token, (input) => {
      if (input.url.includes('/accountSummaries')) {
        const propertySummaries = Array.from({ length: count }, (_, i) => ({
          property: 'properties/' + (i + 1),
        }))
        return Promise.resolve(JSON.stringify({ accountSummaries: [{ propertySummaries }] }))
      }
      if (input.url.includes('/201/'))
        return Promise.resolve(JSON.stringify({ dataStreams: [stream('123', domain, '201')] }))
      return Promise.reject(new ProviderResponse(403))
    })
  assert.deepEqual(await search(0).sites(domain), [])
  await assert.rejects(search(2).sites(domain), { issue: 'access' })
  assert.deepEqual(
    (await search(201).sites(domain.toUpperCase())).map((item) => item.id),
    ['201'],
  )
  await assert.rejects(search(1001).sites(domain), { issue: 'quota' })
})

await test('GA4 preserves explicit thresholds and leaves missing or broken flags unknown', async () => {
  for (const flag of [true, false, undefined, 'true']) {
    const send = sample([])
    const transport: Transport = (input) => {
      if (!input.url.endsWith(':batchRunReports')) return send(input)
      const reports = batchRequests(input).map((query) => ({
        ...report(query),
        metadata: { subjectToThresholding: flag },
      }))
      return Promise.resolve(JSON.stringify({ reports }))
    }
    const result = await ga4(token, transport).report('42', domain, now)
    assert.equal(
      TrafficReport.parse(result).subjectToThresholding,
      typeof flag === 'boolean' ? flag : undefined,
    )
  }
})

await test('GA4 reads 30 days and the 30 days before and keeps groups and daily totals aligned', async () => {
  const calls: ProviderRequest[] = []
  const value = TrafficReport.parse(await ga4(token, sample(calls)).report('42', domain, now))
  const { current, previous, live, groups } = value
  assert.deepEqual(current.period, { from: '2026-03-01', to: '2026-03-30' })
  assert.deepEqual(previous?.period, { from: '2026-01-30', to: '2026-02-28' })
  assert.deepEqual(current.values, { visitors: 20, visits: 31, views: 53, bounce: 40, duration: 47.5 })
  assert.equal(previous?.values.visitors, 10)
  assert.equal(previous?.days.at(-1)?.visitors, 3)
  assert.equal(previous?.days.at(-1)?.visits, null)
  assert.equal(current.days.length, 30)
  assert.equal(current.days[0]?.visitors, 11)
  assert.equal(current.days[0]?.bounce, null)
  assert.equal(current.days[5]?.visitors, null)
  assert.equal(current.days.at(-1)?.duration, 0)
  assert.equal(live?.active, 3)
  assert.equal(live?.last30, 11)
  assert.equal(live?.today.visitors, 16)
  assert.deepEqual(live?.latest, [])
  assert.equal(value.vitals, null)
  assert.equal(value.groupMetric, 'visitors')
  assert.equal(groups.exit, undefined)
  assert.deepEqual(groups.page, [{ name: '/welcome', value: 10, before: 5, share: 50 }])
  assert.deepEqual(
    groups.referrer?.map((v) => v.name),
    ['source.example'],
  )
  assert.deepEqual(
    groups.channel?.map((v) => v.name),
    ['Organic Search'],
  )
  assert.equal(groups.language?.[0]?.name, 'de-DE')
  assert.equal(groups.country?.[0]?.name, 'DE')
  assert.doesNotMatch(JSON.stringify(value), /credential|mail|account|secret|never|unrelated/)
  const requests = calls.filter((r) => r.url.endsWith(':batchRunReports')).map(batchRequests)
  assert.equal(requests[0]?.[1]?.limit, '30')
  assert.equal(requests[0]?.[3]?.limit, '30')
  for (const group of requests.slice(1, 3).flat())
    assert.deepEqual(group.dateRanges, [
      { name: 'current', startDate: '2026-03-01', endDate: '2026-03-30' },
      { name: 'previous', startDate: '2026-01-30', endDate: '2026-02-28' },
    ])
  assert.deepEqual(
    requests.map((batch) => batch.length),
    [4, 5, 4, 5, 1, 1],
  )
  assert.deepEqual(requests[5]?.[0]?.dateRanges, [{ startDate: 'today', endDate: 'today' }])
  const last = calls.at(-1)
  assert.equal(last?.url, 'https://analyticsdata.googleapis.com/v1beta/properties/42:runRealtimeReport')
  for (const call of calls) {
    assert.equal(call.headers?.authorization, 'Bearer ' + token)
    assert.ok(!call.url.includes(token) && !call.body?.includes(token))
  }
})

await test('GA4 separates the apex and www workspaces on the same property for every period, group and live query', async () => {
  for (const [website, id] of [
    [domain, '222'],
    ['www.' + domain, '123'],
  ] as const) {
    const calls: ProviderRequest[] = []
    await ga4(token, sample(calls)).report('42', website, now)
    const streamOnly = { filter: { fieldName: 'streamId', inListFilter: { values: [id] } } }
    const reports = calls.filter((r) => r.url.endsWith(':batchRunReports')).flatMap(batchRequests)
    // Nineteen reports for the two windows, six of them about goals, and one for the running day.
    assert.equal(reports.length, 20)
    for (const query of reports) {
      assert.deepEqual(query.dimensionFilter, {
        andGroup: {
          expressions: [
            { filter: { fieldName: 'hostName', stringFilter: { matchType: 'EXACT', value: website } } },
            streamOnly,
          ],
        },
      })
    }
    const live = calls.find((r) => r.url.endsWith(':runRealtimeReport'))
    assert.deepEqual(
      (JSON.parse(live?.body ?? '{}') as { dimensionFilter: unknown }).dimensionFilter,
      streamOnly,
    )
    const aliasOnly = ga4(token, () =>
      Promise.resolve(
        JSON.stringify({
          dataStreams: [stream('912', website === domain ? 'www.' + domain : domain)],
        }),
      ),
    )
    await assert.rejects(aliasOnly.report('42', website, now), { issue: 'mismatch' })
  }
})

await test('GA4 omits realtime when an ID is shared between hosts or a matching stream is missing an ID', async () => {
  for (const extra of [
    stream('123', 'www.' + domain),
    { webStreamData: { defaultUri: 'https://' + domain } },
  ]) {
    const calls: ProviderRequest[] = []
    const provider = ga4(token, (input) =>
      input.url.includes('/dataStreams')
        ? Promise.resolve(JSON.stringify({ dataStreams: [stream('123'), extra] }))
        : sample(calls)(input),
    )
    const snapshot = await provider.report('42', domain, now)
    assert.equal(snapshot.current.values.visitors, 20)
    assert.equal(snapshot.live, null)
    assert.ok(calls.every((item) => item.url.endsWith(':batchRunReports')))
  }
})

await test('GA4 keeps empty reports unknown and drops malformed realtime metrics', async () => {
  const transport: Transport = (input) => {
    if (input.url.includes('/dataStreams'))
      return Promise.resolve(JSON.stringify({ dataStreams: [stream('123')] }))
    if (input.url.endsWith(':runRealtimeReport'))
      return Promise.resolve(
        JSON.stringify({
          metricHeaders: [{ name: 'screenPageViews' }, { name: 'activeUsers' }],
          rows: [row([16, 5], 'now')],
        }),
      )
    return Promise.resolve(JSON.stringify({ reports: batchRequests(input).map(() => ({})) }))
  }
  const snapshot = TrafficReport.parse(
    await ga4(token, transport).report('42', domain.toUpperCase(), now),
  )
  assert.ok(snapshot.current.days.every((day) => day.visitors === null))
  assert.equal(snapshot.current.values.visitors, null)
  assert.equal(snapshot.previous?.values.views, null)
  assert.deepEqual(snapshot.groups.page, [])
  assert.equal(snapshot.live, null)
})

await test('GA4 rechecks stream ownership before every report and never falls back to property-wide realtime', async () => {
  let moved = false
  const calls: ProviderRequest[] = []
  const provider = ga4(token, (input) => {
    if (input.url.includes('/dataStreams')) {
      calls.push(input)
      return Promise.resolve(
        JSON.stringify({
          dataStreams: [
            { webStreamData: { defaultUri: moved ? 'https://unrelated.example' : 'https://' + domain } },
          ],
        }),
      )
    }
    return sample(calls)(input)
  })
  await assert.rejects(provider.report('42/../x', domain, now), { issue: 'mismatch' })
  await assert.rejects(provider.report('42', domain + '/other', now), { issue: 'mismatch' })
  await assert.rejects(provider.sites('invalid'), { issue: 'mismatch' })
  assert.equal(calls.length, 0)
  const snapshot = await provider.report('42', domain, now)
  assert.equal(snapshot.live, null)
  assert.equal(
    calls.some((r) => r.url.endsWith(':runRealtimeReport')),
    false,
  )
  assert.deepEqual(batchRequests(calls[1]!)[0]?.dimensionFilter, {
    filter: { fieldName: 'hostName', stringFilter: { matchType: 'EXACT', value: domain } },
  })
  moved = true
  const count = calls.length
  await assert.rejects(provider.report('42', domain, now), { issue: 'mismatch' })
  assert.equal(calls.length, count + 1)
  assert.ok(calls.at(-1)?.url.includes('/dataStreams'))
})

await test('GA4 rejects malformed, mismatched and private provider failures without leaking credentials', async () => {
  for (const bad of [
    { reports: [] },
    { reports: [{ rows: [row([3, 2, 1, 1.2])] }, {}, {}, {}] },
    { reports: [{}, { rows: [row([9], '20200101')] }, {}, {}] },
    { reports: [{ metricHeaders: [{ name: 'unexpected' }] }, {}, {}, {}] },
    { error: { message: token } },
  ]) {
    const provider = ga4(token, (input) =>
      Promise.resolve(
        JSON.stringify(input.url.includes('/dataStreams') ? { dataStreams: [stream('123')] } : bad),
      ),
    )
    await assert.rejects(provider.report('42', domain, now), { issue: 'invalid' })
  }
  for (const [status, issue] of [
    [401, 'access'],
    [429, 'quota'],
    [500, 'unavailable'],
  ] as const) {
    await assert.rejects(ga4(token, () => Promise.reject(new ProviderResponse(status))).sites(domain), {
      issue,
    })
  }
  await assert.rejects(ga4(token, () => Promise.reject(new Error(token))).sites(domain), {
    issue: 'unavailable',
    message: 'unavailable',
  })
  await assert.rejects(ga4(token, () => Promise.resolve('{"nextPageToken":"same"}')).sites(domain), {
    issue: 'invalid',
  })
})

await test('GA4 reads key events, revenue, site search and the channel of every first page', async () => {
  const named = (metric: string, dimensions: string[], rows: object[], metadata?: object) => ({
    ...(metadata && { metadata }),
    dimensionHeaders: dimensions.map((name) => ({ name })),
    metricHeaders: metric.split(' ').map((name) => ({ name })),
    rows,
  })
  let broken = false
  const answer = (query: Query) => {
    const dimensions = query.dimensions?.map(({ name }) => name) ?? []
    const metrics = query.metrics.map(({ name }) => name).join(' ')
    if (metrics.startsWith('keyEvents ecommerce'))
      return named(
        metrics,
        ['dateRange'],
        [row([12, 2, 249.9], 'current'), row([8, 0, 0], 'previous')],
        { currencyCode: 'EUR' },
      )
    if (dimensions[0] === 'eventName')
      return named(
        metrics,
        ['eventName', 'dateRange'],
        [
          row([9], 'form_sent', 'current'),
          row([6], 'form_sent', 'previous'),
          row([3], 'call', 'current'),
          row([0], 'scroll', 'current'),
        ],
      )
    if (metrics === 'sessions keyEvents')
      return named(
        metrics,
        dimensions,
        dimensions[0] === 'landingPage'
          ? [row([30, 4], '/start?utm=1'), row([10, 1], '/start'), row([5, 0], '(not set)')]
          : [row([40, 7], 'Organic Search'), row([3, 0], '(not set)')],
      )
    if (dimensions.length === 2)
      return named(metrics, dimensions, [
        row([25], '/start?utm=1', 'Organic Search'),
        row([5], '/start', 'Organic Search'),
        row([10], '/start', 'Direct'),
      ])
    if (dimensions[0] === 'searchTerm')
      return broken
        ? { error: { code: 400 } }
        : named(metrics, dimensions, [row([7], 'garden shears'), row([2], 'mail@example.org')])
    return report(query)
  }
  const send: Transport = (input) =>
    input.url.endsWith(':batchRunReports')
      ? Promise.resolve(JSON.stringify({ reports: batchRequests(input).map(answer) }))
      : sample([])(input)
  const goals = {
    events: { value: 12, before: 8 },
    purchases: { value: 2, before: 0 },
    revenue: { currency: 'EUR', value: 249.9, before: 0 },
    byEvent: [
      { name: 'form_sent', value: 9, before: 6 },
      { name: 'call', value: 3, before: 0 },
    ],
    channels: [{ name: 'Organic Search', visits: 40, events: 7 }],
    // Both variants of the address count as one page.
    entries: [{ path: '/start', visits: 40, events: 5 }],
    entryChannels: [
      { path: '/start', channel: 'Organic Search', visits: 30 },
      { path: '/start', channel: 'Direct', visits: 10 },
    ],
    searches: [{ term: 'garden shears', count: 7 }],
  }
  const provider = ga4(token, send)
  assert.deepEqual(TrafficReport.parse(await provider.report('42', domain, now)).goals, goals)
  const windows = {
    current: { from: '2026-03-01', to: '2026-03-30' },
    previous: { from: '2026-01-30', to: '2026-02-28' },
  }
  // Longer periods carry their breakdowns too.
  const period = PeriodSeries.parse(await provider.history('42', domain, windows))
  assert.ok(period.kind === 'traffic')
  assert.deepEqual(period.breakdown?.goals, goals)
  assert.deepEqual(period.breakdown?.groups.page, [
    { name: '/welcome', value: 10, before: 5, share: 50 },
  ])
  // A failed read of the goals never costs the report.
  broken = true
  const partial = TrafficReport.parse(await provider.report('42', domain, now))
  assert.equal(partial.goals, null)
  assert.equal(partial.current.values.visitors, 20)
})
