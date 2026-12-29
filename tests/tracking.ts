import { randomUUID } from 'node:crypto'
import { ProviderResponse, type Transport, type ProviderOptions } from '@crawlfoundry/core/providers'
import { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { z } from 'zod'

// Two measured days with different sample sizes. The summary endpoint always
// counts LCP in Umami 3.5.1, even if a metric query parameter is passed.
function performanceResponse(endpoint: string | undefined, params: URLSearchParams) {
  const measurements = {
    lcp: { desktop: 1200, mobile: 1320, count: 18 },
    inp: { desktop: 80, mobile: 115, count: 7 },
    cls: { desktop: 0, mobile: 0.02, count: 12 },
    fcp: { desktop: 850, mobile: 930, count: 15 },
    ttfb: { desktop: 290, mobile: 410, count: 17 },
  }
  if (endpoint === 'stats')
    return JSON.stringify({
      count: measurements.lcp.count,
      ...Object.fromEntries(VitalMetric.options.map((key) => [key, { p75: measurements[key].mobile }])),
    })
  const { desktop, mobile, count } = measurements[VitalMetric.parse(params.get('metric'))]
  if (endpoint === 'metrics' && params.get('type') === 'device')
    return JSON.stringify([
      { name: 'mobile', p75: mobile, count: Math.ceil(count / 2) },
      { name: 'desktop', p75: desktop, count: Math.floor(count / 2) },
    ])
  if (endpoint === 'chart') {
    const midnight = (key: string) =>
      new Date(Number(params.get(key))).toISOString().slice(0, 10) + 'T00:00:00Z'
    return JSON.stringify({
      chart: [
        { t: midnight('startAt'), p75: desktop },
        { t: midnight('endAt'), p75: mobile },
      ],
    })
  }
  throw new ProviderResponse(404)
}

// Synthetic protocol responses. The optional Umami acceptance test uses the
// unmodified tracker and an independent PostgreSQL service instead.
export function analyticsFixture() {
  const remote = randomUUID()
  const websites = new Map<string, string>([[remote, 'garten.example']])
  const now = Date.now()
  const calls: string[] = []
  const stats = { visitors: 1, visits: 2, pageviews: 6, bounces: 1, totaltime: 150 }
  // refuse: the login no longer works.
  const state: { down: boolean; refuse?: boolean; hold?: () => Promise<void> } = { down: false }
  const send: Transport = async ({ url, body }) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/^\/(api|v1)\//, '')
    calls.push(path)
    if (state.down) throw new ProviderResponse(503)
    if (path === 'auth/login' && state.refuse) throw new ProviderResponse(401)
    if (path === 'auth/login') return JSON.stringify({ token: 'private-token' })
    if (path === 'send')
      return JSON.stringify({ cache: 'example', sessionId: 'private-id', visitId: 'another' })
    if (path === 'websites') {
      if (body) {
        const row = z
          .object({ id: z.uuid(), name: z.string(), domain: z.string() })
          .parse(JSON.parse(body))
        websites.set(row.id, row.domain)
        return JSON.stringify(row)
      }
      return JSON.stringify({
        data: [{ id: remote, name: 'Eigene Blumen', domain: 'garten.example' }],
        count: 1,
      })
    }
    if (path.startsWith('realtime/'))
      return JSON.stringify({ totals: { views: 1 }, urls: { '/see': 1 } })
    const [, id, kind, endpoint] = path.split('/')
    if (!id || !websites.has(id)) throw new ProviderResponse(401)
    const domain = websites.get(id)
    if (!kind) return JSON.stringify({ id, domain, name: domain })
    if (kind === 'stats') {
      if (state.hold) await state.hold()
      return JSON.stringify(stats)
    }
    if (kind === 'pageviews') {
      const x = new Date(Number(parsed.searchParams.get('startAt'))).toISOString()
      return JSON.stringify({ sessions: [{ x, y: 1 }], pageviews: [{ x, y: 6 }] })
    }
    if (kind === 'active') return JSON.stringify({ visitors: 1 })
    if (kind === 'events')
      return JSON.stringify({
        data: [
          {
            eventType: 1,
            sessionId: 'not-public',
            urlPath: '/see?token=redacted',
            browser: 'Firefox',
            createdAt: new Date(now).toISOString(),
          },
        ],
      })
    if (kind === 'metrics') return JSON.stringify([{ x: '/see', y: 1 }])
    if (kind === 'performance') return performanceResponse(endpoint, parsed.searchParams)
    throw new ProviderResponse(404)
  }
  const providers: ProviderOptions = {
    tracking: {
      address: 'http://127.0.0.1:3109',
      username: 'technical',
      password: 'technical-password',
    },
    trackingSend: send,
    external: true,
    externalSend: send,
    now: () => now,
  }
  return { providers, state, calls, remote, websites }
}
