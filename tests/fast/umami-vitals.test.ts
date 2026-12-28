import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  PeriodSeries,
  TrafficReport,
  VitalMetric,
  Vitals,
  type VitalDetail,
} from '@crawlfoundry/contracts/monitoring'
import { adapters, ProviderResponse, type Transport } from '@crawlfoundry/core/providers'
import { analyticsFixture } from '../tracking.ts'

// Reports end yesterday, 30 March, and cover whole UTC days.
const now = Date.parse('2026-03-31T12:23:45.123Z')
const dayEnd = Date.parse('2026-03-31') - 1
const identity = {
  actor: 'reader',
  customer: randomUUID(),
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  domain: 'garten.example',
}
type Response = (endpoint: string, metric: string | null) => unknown
function source(response?: Response) {
  const { providers, remote } = analyticsFixture()
  const { trackingSend } = providers
  assert.ok(trackingSend)
  const requests: URL[] = []
  const send: Transport = async (input) => {
    const url = new URL(input.url)
    if (url.pathname.includes('/performance/')) {
      requests.push(url)
      const result = response?.(url.pathname.split('/').at(-1) ?? '', url.searchParams.get('metric'))
      if (result !== undefined) return JSON.stringify(result)
    }
    return trackingSend(input)
  }
  const api = adapters({ ...providers, now: () => now, trackingSend: send, externalSend: send })
  const read = async (external = false, domain = identity.domain) =>
    TrafficReport.parse(
      await api.read({
        identity: { ...identity, domain },
        target: remote,
        login: external
          ? { provider: 'umami', auth: { kind: 'cloud', token: 'test-key' } }
          : { provider: 'tracking' },
      }),
    )
  const page = (path: string, domain = identity.domain, target = remote) =>
    api.vitals({ identity: { ...identity, domain }, target, login: { provider: 'tracking' } }, now, path)
  return { requests, read, remote, page }
}

await test('a new managed site shows today live without inventing yesterday or hiding failures', async () => {
  const { providers, remote } = analyticsFixture()
  const { trackingSend } = providers
  assert.ok(trackingSend)
  let reset = false
  const send: Transport = (input) => {
    const { pathname, searchParams } = new URL(input.url)
    const createdAt = new Date(now - 1000).toISOString()
    if (pathname === '/api/websites/' + remote)
      return Promise.resolve(
        JSON.stringify({
          id: remote,
          domain: identity.domain,
          createdAt,
          resetAt: reset ? createdAt : null,
        }),
      )
    if (pathname.endsWith('/pageviews'))
      return Promise.resolve(JSON.stringify({ sessions: [], pageviews: [] }))
    if (pathname.endsWith('/stats') && Number(searchParams.get('endAt')) < now)
      return Promise.resolve(
        JSON.stringify({ visitors: 0, visits: 0, pageviews: 0, bounces: 0, totaltime: 0 }),
      )
    return trackingSend(input)
  }
  const api = adapters({ ...providers, now: () => now, trackingSend: send })
  const read = () => api.read({ identity, target: remote, login: { provider: 'tracking' } })
  const report = TrafficReport.parse(await read())
  assert.equal(report.current.period.to, '2026-03-30')
  assert.equal(report.current.days.length, 30)
  assert.ok(report.current.days.every((day) => day.views === null))
  assert.equal(report.current.values.visits, null)
  assert.equal(report.previous, null)
  assert.equal(report.live?.today.views, 6)
  reset = true
  await assert.rejects(read(), { issue: 'empty' })
})

await test('tracking and Umami Cloud cover 30 whole days up to yesterday and compare the 30 days before', async () => {
  const days = 30
  for (const [to, from, previousFrom, previousTo] of [
    ['2026-02-28', '2026-01-30', '2025-12-31', '2026-01-29'],
    ['2024-02-29', '2024-01-31', '2024-01-01', '2024-01-30'],
  ] as const) {
    const { providers, remote } = analyticsFixture()
    const at = Date.parse(to + 'T08:13:27.456Z') + 86400000
    const transport = providers.trackingSend
    assert.ok(transport)
    const spans: string[][] = []
    const send: Transport = (input) => {
      const { pathname, searchParams } = new URL(input.url)
      if (pathname.endsWith('/pageviews'))
        spans.push(
          ['startAt', 'endAt'].map((key) => new Date(Number(searchParams.get(key))).toISOString()),
        )
      return transport(input)
    }
    const api = adapters({ ...providers, now: () => at, trackingSend: send, externalSend: send })
    for (const login of [
      { provider: 'tracking' },
      { provider: 'umami', auth: { kind: 'cloud', token: 'test-key' } },
    ] as const) {
      const report = TrafficReport.parse(await api.read({ identity, target: remote, login }))
      assert.deepEqual(report.current.period, { from, to })
      assert.deepEqual(report.previous?.period, { from: previousFrom, to: previousTo })
      assert.equal(report.current.days.length, days)
      assert.equal(report.previous?.days.length, days)
      assert.equal(report.vitals?.details?.lcp.daily?.length, days)
      assert.deepEqual(spans.splice(0), [
        [from + 'T00:00:00.000Z', to + 'T23:59:59.999Z'],
        [previousFrom + 'T00:00:00.000Z', previousTo + 'T23:59:59.999Z'],
      ])
    }
  }
})

await test('all five percentiles, samples and daily series share one frozen UTC traffic window', async () => {
  const { read, requests, remote } = source()
  const { vitals, current, measuredThrough } = await read()
  assert.equal(measuredThrough, now)
  assert.ok(vitals?.details)
  assert.equal(requests.length, 11)
  const paths = requests.map(({ pathname, searchParams }) => {
    assert.ok(pathname.startsWith('/api/websites/' + remote + '/performance/'))
    assert.equal(searchParams.get('startAt'), String(Date.parse('2026-03-01')))
    assert.equal(searchParams.get('endAt'), String(dayEnd))
    assert.equal(searchParams.get('unit'), 'day')
    assert.equal(searchParams.get('timezone'), 'UTC')
    assert.equal(searchParams.has('limit'), false)
    assert.equal(searchParams.has('path'), false)
    return [pathname.split('/').at(-1), searchParams.get('type'), searchParams.get('metric')]
  })
  assert.deepEqual(
    paths.filter(([name]) => name === 'stats'),
    [['stats', null, null]],
  )
  assert.deepEqual(
    VitalMetric.options.map((key) => vitals[key]),
    [1320, 115, 0.02, 930, 410],
  )
  assert.equal(vitals.count, 18)
  assert.deepEqual(
    VitalMetric.options.map((key) => vitals.details?.[key].count),
    [18, 7, 12, 15, 17],
  )
  for (const key of VitalMetric.options) {
    assert.deepEqual(paths.filter(([, , metric]) => metric === key).sort(), [
      ['chart', null, key],
      ['metrics', 'device', key],
    ])
    const { daily, devices }: VitalDetail = vitals.details[key]
    assert.ok(daily && devices)
    assert.equal(
      devices.reduce((sum, group) => {
        assert.notEqual(group.count, null)
        return sum + Number(group.count)
      }, 0),
      vitals.details[key].count,
    )
    assert.equal(daily.length, 30)
    assert.deepEqual(
      daily.map((row) => row.date),
      current.days.map((row) => row.date),
    )
    assert.equal(daily[1]?.p75, null)
    assert.equal(daily.at(-1)?.p75, vitals[key])
  }
  assert.equal(vitals.details.cls.daily?.[0]?.p75, 0)
  assert.deepEqual(vitals.details.cls.devices?.[1], { device: 'desktop', count: 6, p75: 0 })
})

await test('real field observations can exist without LCP and unnamed devices cannot invent a group', async () => {
  const { vitals } = await source((endpoint, metric) => {
    if (endpoint === 'stats')
      return { count: 0, lcp: { p75: 0 }, inp: { p75: 170 }, cls: { p75: 0 }, ttfb: { p75: 0 } }
    if (endpoint === 'chart') return { chart: [] }
    if (metric === 'inp')
      return [
        { name: 'mobile', count: 2, p75: 180 },
        { name: 'private-device', count: 3, p75: 160 },
        { name: null, count: 1, p75: 120 },
      ]
    if (metric === 'cls') return [{ name: 'tablet', count: 1, p75: 0 }]
    return [{ name: 'desktop', count: 0, p75: null }]
  }).read(true)
  assert.ok(vitals?.details)
  assert.equal(vitals.count, 6)
  assert.equal(vitals.lcp, null)
  assert.equal(vitals.inp, 170)
  assert.equal(vitals.cls, 0)
  assert.equal(vitals.fcp, null)
  assert.equal(vitals.ttfb, null)
  assert.equal(vitals.details.inp.count, 6)
  assert.deepEqual(vitals.details.inp.devices, [{ device: 'mobile', count: 2, p75: 180 }])
  assert.deepEqual(vitals.details.lcp.devices, [])
  assert.doesNotMatch(JSON.stringify(vitals), /private-device|test-key/)
})

await test('the LCP count cannot turn missing INP or CLS into a measured zero', async () => {
  const { vitals } = await source((endpoint, metric) => {
    if (endpoint === 'stats') return { count: 4, lcp: { p75: 1400 }, inp: { p75: 0 }, cls: { p75: 0 } }
    if (metric === 'inp' && endpoint === 'metrics') return []
    if (metric === 'inp') return { chart: [{ t: '2026-03-05T00:00:00Z', p75: null }] }
    throw new ProviderResponse(503)
  }).read()
  assert.ok(vitals?.details)
  assert.equal(vitals.lcp, 1400)
  assert.equal(vitals.details.lcp.count, 4)
  assert.equal(vitals.details.lcp.devices, null)
  assert.equal(vitals.inp, null)
  assert.equal(vitals.details.inp.count, 0)
  assert.equal(vitals.cls, null)
  assert.deepEqual(vitals.details.cls, { count: null, devices: null, daily: null })
})

await test('failed or malformed groups cannot supply counts and a recorded daily zero is evidence', async () => {
  const { vitals } = await source((endpoint, metric) => {
    if (endpoint === 'stats')
      return { count: 18, lcp: { p75: 1320 }, inp: { p75: 115 }, cls: { p75: 0 } }
    if (endpoint === 'metrics') {
      const invalid = { name: 'mobile', count: 1, p75: 24 }
      if (metric === 'cls') return [invalid, invalid]
      if (metric === 'inp') return [{ name: 'desktop', count: 1, p75: null }]
    }
    if (endpoint === 'chart' && metric === 'cls') return { chart: [{ t: '2026-03-05', p75: 0 }] }
    if (endpoint === 'chart' && metric === 'inp')
      return { chart: [{ t: '2026-02-28T00:00:00Z', p75: 239 }] }
    return undefined
  }).read()
  assert.ok(vitals?.details)
  assert.equal(vitals.cls, 0)
  assert.equal(vitals.details.cls.count, null)
  assert.equal(vitals.details.cls.devices, null)
  assert.equal(vitals.details.cls.daily?.[4]?.p75, 0)
  assert.equal(vitals.inp, 115)
  assert.deepEqual(vitals.details.inp, { count: null, devices: null, daily: null })
  assert.equal(vitals.fcp, null)
  assert.equal(vitals.details.fcp.count, 15)
})

await test('late observations cannot pair a stale sample count with a newer percentile', async () => {
  const { vitals } = await source((endpoint, metric) => {
    if (endpoint === 'stats') return { count: 17, lcp: { p75: 1200 }, cls: { p75: 0 } }
    if (endpoint === 'metrics' && metric === 'cls') return []
    return undefined
  }).read()
  assert.ok(vitals?.details)
  assert.equal(vitals.lcp, null)
  assert.equal(vitals.details.lcp.count, 18)
  assert.equal(vitals.cls, null)
  assert.equal(vitals.details.cls.count, null)
  assert.equal(vitals.details.cls.devices, null)
  assert.equal(vitals.details.cls.daily?.at(-1)?.p75, 0.02)
})

await test('a failed summary never causes a synthetic percentile from groups or days', async () => {
  const { vitals } = await source((endpoint) => {
    if (endpoint === 'stats') throw new ProviderResponse(503)
  }).read()
  assert.ok(vitals?.details)
  for (const key of VitalMetric.options) {
    assert.equal(vitals[key], null)
    assert.ok(vitals.details[key].count)
    assert.equal(vitals.details[key].devices?.length, 2)
    assert.equal(vitals.details[key].daily?.length, 30)
  }
})

await test('missing performance access leaves traffic intact and a host mismatch stops all reads', async () => {
  const { read, requests, page } = source(() => {
    throw new ProviderResponse(403)
  })
  await assert.rejects(read(true, 'www.garten.example'), { message: 'mismatch' })
  assert.equal(requests.length, 0)
  const report = await read()
  assert.equal(report.current.values.views, 6)
  assert.equal(report.live?.active, 1)
  assert.equal(report.vitals, null)
  await assert.rejects(page('/see'), { message: 'access' })
})

await test('path reads scope every measurement to an exact checked path without provisioning a website', async () => {
  const { page, requests } = source()
  for (const path of [
    '/one,/two',
    '/one%2C/two',
    '/one?secret=two',
    '//foreign.example',
    're./one',
    '/account',
  ]) {
    await assert.rejects(page(path), { message: 'invalid' })
  }
  await assert.rejects(page('/see', 'www.garten.example'), { message: 'mismatch' })
  await assert.rejects(page('/see', identity.domain, randomUUID()), { message: 'access' })
  assert.equal(requests.length, 0)
  const path = '/bl%C3%BCte'
  const result = await page(path)
  assert.equal(result?.details?.lcp.count, 18)
  assert.equal(requests.length, 11)
  for (const url of requests) {
    assert.deepEqual(url.searchParams.getAll('path'), ['eq.' + path])
    assert.equal(url.searchParams.get('startAt'), String(Date.parse('2026-03-01')))
    assert.equal(url.searchParams.get('endAt'), String(dayEnd))
    assert.equal(url.searchParams.has('hostname'), false)
  }
  assert.doesNotMatch(JSON.stringify(result), /bl%C3%BCte/)
})

await test('previous snapshots remain valid without projecting new measurements', () => {
  const legacy = { lcp: 1320, inp: null, cls: 0, count: 18 }
  assert.deepEqual(Vitals.parse(legacy), legacy)
  assert.equal(Vitals.safeParse({ ...legacy, details: {} }).success, false)
})

await test('Umami compares whole windows, suppresses partially erased comparisons and respects silent cloud clipping', async () => {
  const { providers, remote } = analyticsFixture()
  const transport = providers.trackingSend
  assert.ok(transport)
  const calls: URL[] = []
  let reset: string | undefined
  let requestedAt = now
  let earliest = '2025-09-01T00:00:00.000Z'
  const send: Transport = async (input) => {
    const url = new URL(input.url)
    calls.push(url)
    if (reset && url.pathname.endsWith(remote))
      return JSON.stringify({ id: remote, domain: identity.domain, resetAt: reset })
    if (url.searchParams.get('compare') === 'prev')
      return JSON.stringify({
        startDate: earliest,
        endDate: new Date(Number(url.searchParams.get('endAt'))).toISOString(),
      })
    if (url.searchParams.get('type') === 'event')
      return JSON.stringify([
        { x: 'signup', y: Number(url.searchParams.get('endAt')) === dayEnd ? 5 : 2 },
        { x: 'signup?token=private', y: 1 },
      ])
    if (url.searchParams.get('type') === 'country')
      return JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ x: 'region' + i, y: i })))
    return transport(input)
  }
  const api = adapters({ ...providers, trackingSend: send, externalSend: send, now: () => requestedAt })
  const load = (cloud = false) =>
    api.period(
      {
        identity,
        target: remote,
        login: cloud
          ? { provider: 'umami', auth: { kind: 'cloud', token: 'fake' } }
          : { provider: 'tracking' },
      },
      '2026-03-30',
      now,
      cloud ? 480 : 60,
      () => Promise.resolve(true),
    )
  const range = PeriodSeries.parse(await load())
  assert.ok(range.kind === 'traffic' && range.previous && range.breakdown)
  assert.equal(range.breakdown.groupMetric, 'visitors')
  assert.deepEqual(range.breakdown.groups.page, [{ name: '/see', value: 1, before: 1, share: 100 }])
  assert.equal(range.breakdown.groups.country?.length, 50)
  assert.deepEqual(range.breakdown.events, [{ name: 'signup', value: 5, before: 2, share: 100 }])
  assert.equal(range.breakdown.byPage?.[0]?.views, 6)
  const stats = calls.filter((url) => url.pathname.endsWith('/stats')).map((url) => url.searchParams)
  const totals = stats.filter((params) => !params.has('path'))
  assert.equal(totals.length, 2)
  assert.equal(Number(totals[0]?.get('endAt')), dayEnd)
  assert.equal(Number(totals[0]?.get('startAt')), Date.parse('2026-01-30'))
  assert.equal(Number(totals[1]?.get('endAt')), Date.parse('2026-01-30') - 1)
  assert.equal(stats.length, 3)
  const page = stats.find((params) => params.has('path'))
  assert.equal(page?.get('path'), 'eq./see')
  assert.equal(page?.get('startAt'), totals[0]?.get('startAt'))
  assert.equal(page?.get('endAt'), totals[0]?.get('endAt'))
  for (const { pathname, searchParams } of calls) {
    assert.doesNotMatch(pathname, /active|realtime|events|performance/)
    if (!pathname.endsWith('/metrics')) continue
    const expected = searchParams.get('endAt') === String(dayEnd) ? totals[0] : totals[1]
    assert.equal(searchParams.get('startAt'), expected?.get('startAt'))
    assert.equal(searchParams.get('endAt'), expected?.get('endAt'))
    assert.equal(searchParams.get('limit'), '50')
  }
  reset = range.previous.period.from + 'T00:00:01.000Z'
  assert.equal((await load()).previous, null)
  reset = undefined
  const limited = await load(true)
  assert.ok(limited.kind === 'traffic')
  assert.equal(limited.current.availableFrom, '2025-09-01')
  assert.equal(limited.current.days.find((d) => d.date === '2025-08-31')?.visitors, null)
  assert.equal(limited.previous, null)
  assert.equal(limited.breakdown?.groups.page?.[0]?.before, null)
  assert.equal(limited.breakdown?.events?.[0]?.before, null)
  assert.equal(limited.breakdown?.byPage, undefined)
  // The six-month retention window has moved since the stored report was created.
  requestedAt = Date.parse('2026-05-01T12:23:45.123Z')
  earliest = '2025-11-01T00:00:00.000Z'
  const historical = await api.period(
    { identity, target: remote, login: { provider: 'umami', auth: { kind: 'cloud', token: 'fake' } } },
    '2026-03-30',
    now,
    180,
    () => Promise.resolve(true),
  )
  assert.ok(historical.kind === 'traffic')
  assert.equal(historical.current.availableFrom, '2025-11-01')
  assert.equal(historical.current.days.find((d) => d.date === '2025-10-31')?.visitors, null)
  assert.equal(historical.current.period.to, '2026-03-30')
  assert.equal(historical.previous, null)
})

await test('unavailable Umami rankings preserve the period series while revoked access stops the read', async () => {
  const { providers, remote } = analyticsFixture()
  const transport = providers.trackingSend
  assert.ok(transport)
  let failure: 503 | 403 | 'invalidPage' | 'revoke' = 503
  let authorized = true
  const api = adapters({
    ...providers,
    trackingSend: async (input) => {
      const { pathname, searchParams } = new URL(input.url)
      if (typeof failure === 'number' && pathname.endsWith('/metrics'))
        throw new ProviderResponse(failure)
      if (searchParams.has('path'))
        return JSON.stringify({ visitors: 1, visits: 1, pageviews: 1, bounces: 2, totaltime: 0 })
      if (failure === 'revoke' && searchParams.get('type') === 'event') authorized = false
      return transport(input)
    },
  })
  const read = () =>
    api.period({ identity, target: remote, login: { provider: 'tracking' } }, '2026-03-30', now, 7, () =>
      Promise.resolve(authorized),
    )
  const range = PeriodSeries.parse(await read())
  assert.ok(range.kind === 'traffic')
  assert.equal(range.current.values.views, 6)
  assert.equal(range.previous?.days.length, 7)
  assert.equal(range.breakdown, undefined)
  failure = 403
  await assert.rejects(read(), { message: 'access' })
  failure = 'invalidPage'
  const partial = PeriodSeries.parse(await read())
  assert.ok(partial.kind === 'traffic' && partial.breakdown?.groups.page?.length)
  assert.equal(partial.breakdown.byPage?.length ?? 0, 0)
  failure = 'revoke'
  await assert.rejects(read(), { message: 'access' })
})
