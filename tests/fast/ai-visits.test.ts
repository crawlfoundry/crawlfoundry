import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { PeriodSeries, type AiVisits } from '@crawlfoundry/contracts/monitoring'
import {
  adapters,
  ga4,
  ProviderResponse,
  type ProviderRequest,
  type Transport,
} from '@crawlfoundry/core/providers'
import { analyticsServices } from '../analytics-services.ts'

const identity = {
  actor: 'reader',
  customer: randomUUID(),
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  domain: 'garten.example',
}
const through = '2026-04-30'
const now = Date.parse('2026-05-01T12:00:00Z')

function visits(data: unknown): AiVisits {
  const series = PeriodSeries.parse(data)
  assert.ok(series.kind === 'traffic' && series.ai)
  return series.ai
}
const windows = {
  current: { from: '2026-04-24', to: through },
  previous: { from: '2026-04-17', to: '2026-04-23' },
}

await test('Matomo, Plausible and Cloudflare report visits from AI services by day, service and first page', async () => {
  const { providers, configurations, sensitive } = analyticsServices()
  const api = adapters(providers)
  assert.ok(api.period)
  for (const { login, target } of configurations) {
    const data = await api.period({ identity, login, target }, through, now, 7, () =>
      Promise.resolve(true),
    )
    const ai = visits(data)
    assert.deepEqual([ai.unit, ai.value, ai.before], ['visits', 5, 2], login.provider)
    assert.deepEqual(ai.days, [0, 0, 0, 0, 0, 0, 5])
    // Two spellings of one service are one row. Matomo keeps the unnamed rest in the total.
    assert.deepEqual(
      ai.services,
      login.provider === 'matomo'
        ? [
            { id: 'chatgpt', value: 3, before: 1 },
            { id: 'perplexity', value: 1, before: 1 },
          ]
        : [
            { id: 'chatgpt', value: 4, before: 2 },
            { id: 'perplexity', value: 1, before: 0 },
          ],
    )
    assert.deepEqual(ai.pages, [{ path: '/rosen', value: 4, before: 2 }])
    assert.doesNotMatch(JSON.stringify(ai), sensitive)
  }
})

await test('a refused AI read leaves the measured totals untouched', async () => {
  const { providers, configurations } = analyticsServices()
  const { login, target } = configurations[1]
  const api = adapters({
    ...providers,
    externalSend: (request) =>
      request.body?.includes('visit:entry_page')
        ? Promise.reject(new ProviderResponse(400))
        : providers.externalSend(request),
  })
  const data = PeriodSeries.parse(
    await api.period?.({ identity, login, target }, through, now, 7, () => Promise.resolve(true)),
  )
  assert.ok(data.kind === 'traffic')
  assert.equal(data.current.values.visits, 4)
  assert.equal(data.ai, null)
})

await test('GA4 narrows its own website filter to AI services', async () => {
  const bodies: string[] = []
  const send: Transport = ({ url, body = '' }) => {
    if (url.includes('/dataStreams'))
      return Promise.resolve(
        JSON.stringify({
          dataStreams: [
            {
              name: 'properties/42/dataStreams/123',
              type: 'WEB_DATA_STREAM',
              webStreamData: { defaultUri: 'https://garten.example' },
            },
          ],
        }),
      )
    bodies.push(body)
    const { requests } = JSON.parse(body) as {
      requests: { dimensions?: { name: string }[]; dateRanges: { endDate: string }[] }[]
    }
    const row = (value: string, n: number) => ({
      dimensionValues: [{ value }],
      metricValues: [{ value: String(n) }],
    })
    return Promise.resolve(
      JSON.stringify({
        reports: requests.map(({ dimensions, dateRanges }) => {
          const prior = dateRanges[0]?.endDate !== through
          if (!body.includes('sessionSource')) return {}
          switch (dimensions?.[0]?.name) {
            case 'date':
              return { rows: [row('20260429', 2), row('20260430', 3)] }
            case 'sessionSource':
              return { rows: prior ? [] : [row('chatgpt.com', 4), row('claude.ai', 1)] }
            case undefined:
            default:
              return { rows: prior ? [] : [row('/rosen', 3), row('(not set)', 2)] }
          }
        }),
      }),
    )
  }
  const ai = visits(await ga4('test-credential-only', send).history('42', identity.domain, windows))
  assert.deepEqual([ai.value, ai.before], [5, 0])
  assert.deepEqual(ai.days, [0, 0, 0, 0, 0, 2, 3])
  assert.deepEqual(
    ai.services.map(({ id }) => id),
    ['chatgpt', 'claude'],
  )
  assert.deepEqual(ai.pages, [{ path: '/rosen', value: 3, before: 0 }])
  // The website and its stream stay part of the filter.
  assert.match(bodies[1] ?? '', /"hostName".*"garten[.]example".*"streamId".*"sessionSource"/)
})

function umamiSite(filtered: boolean) {
  const id = randomUUID()
  const requests: string[] = []
  const send: Transport = ({ url }: ProviderRequest) => {
    const { pathname, searchParams: q } = new URL(url)
    requests.push(pathname + '?' + q.toString())
    const start = Number(q.get('startAt'))
    const prior = start < Date.parse(windows.current.from)
    const referrer = q.get('referrer')
    const kind = pathname.split('/').at(-1)
    const reply = () => {
      if (kind === id)
        return { id, domain: identity.domain, createdAt: '2025-01-01T00:00:00Z', resetAt: null }
      if (kind === 'stats') return { visitors: 9, visits: 9, pageviews: 20, bounces: 1, totaltime: 9 }
      if (kind === 'pageviews') {
        const y = referrer && filtered ? 5 : 20
        const x = new Date(start).toISOString()
        return { sessions: [{ x, y: 9 }], pageviews: [{ x, y }] }
      }
      if (kind !== 'expanded') return []
      const row = (name: string | null, pageviews: number) => ({ name, pageviews, visitors: 1 })
      if (q.get('type') === 'referrer')
        return [
          row('google.com', 9),
          row('chatgpt.com', prior ? 3 : 4),
          row('gemini.google.com', 1),
          row(null, 2),
        ]
      assert.equal(referrer, 'eq.chatgpt.com,gemini.google.com')
      return [row('/rosen?utm_source=chatgpt.com', 4), row('/', 1)]
    }
    return Promise.resolve(JSON.stringify(reply()))
  }
  const api = adapters({ external: true, externalSend: send, now: () => now })
  const login = { provider: 'umami' as const, auth: { kind: 'cloud' as const, token: 'test' } }
  const read = () =>
    api.period?.({ identity, login, target: id }, through, now, 7, () => Promise.resolve(true))
  return { read, requests }
}

await test('Umami counts page views opened from AI services', async () => {
  const { read, requests } = umamiSite(true)
  const ai = visits(await read())
  assert.deepEqual([ai.unit, ai.value, ai.before], ['arrivals', 5, 4])
  assert.deepEqual(ai.days, [5, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(ai.services, [
    { id: 'chatgpt', value: 4, before: 3 },
    { id: 'gemini', value: 1, before: 1 },
  ])
  assert.deepEqual(
    ai.pages.map(({ path, value }) => [path, value]),
    [
      ['/rosen', 4],
      ['/', 1],
    ],
  )
  assert.equal(requests.filter((url) => url.includes('/expanded')).length, 4)
})

await test('an Umami version that ignores the referrer filter yields no AI figures', async () => {
  const series = PeriodSeries.parse(await umamiSite(false).read())
  assert.ok(series.kind === 'traffic')
  assert.equal(series.ai, null)
  assert.equal(series.current.values.views, 20)
})
