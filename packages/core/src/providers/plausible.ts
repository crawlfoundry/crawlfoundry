import { z } from 'zod'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { AnalyticsValues, Rankings, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { sameWebsite, type Destination, type Login } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../sources.ts'
import { breakdown, periodDays } from './external-analytics.ts'
import {
  batch,
  dayName,
  dashboardWindows,
  ranking,
  zero,
  type Windows,
  windowLength,
  lastDay,
} from './periods.ts'
import { asJson, ProviderResponse, result, type Transport } from './provider-http.ts'

const measures = ['visitors', 'visits', 'pageviews', 'bounce_rate', 'visit_duration']
const dimensions = [
  ['country', 'visit:country'],
  ['device', 'visit:device'],
  ['browser', 'visit:browser'],
  ['os', 'visit:os'],
  ['page', 'event:page'],
  ['entry', 'visit:entry_page'],
  ['exit', 'visit:exit_page'],
  ['referrer', 'visit:source'],
  ['channel', 'visit:channel'],
] as const
const metric = z.number().nonnegative().nullable()
const rows = z
  .array(z.object({ dimensions: z.array(z.string().nullable()), metrics: z.array(metric) }))
  .max(500)
const response = z.object({
  results: rows,
  query: z
    .object({
      site_id: z.string(),
      metrics: z.array(z.string()),
      dimensions: z.array(z.string()).optional(),
    })
    .optional(),
})
const count = z.int().nonnegative().nullable()
const metrics = z.tuple([count, count, count, z.number().min(0).max(100).nullable(), metric])
function values(row: z.infer<typeof rows>[number]): AnalyticsValues {
  const [visitors, visits, views, bounce, duration] = metrics.parse(row.metrics)
  return { visitors, visits, views, bounce: visits ? bounce : null, duration: visits ? duration : null }
}

const range = (period: Window) => [period.from, period.to]
const timestamp = (at: number) => new Date(at).toISOString().slice(0, 19) + 'Z'

export function plausible(login: Extract<Login, { provider: 'plausible' }>, send: Transport) {
  const address = (login.address ?? 'https://plausible.io').replace(/\/$/, '')
  const url = address.endsWith('/api/v2/query') ? address : address + '/api/v2/query'
  async function query(
    site: string,
    date: string | string[],
    metrics: string[],
    dimension?: string,
    limit = 100,
  ) {
    const ranked = dimension && dimension !== 'time:day'
    const body = asJson({
      site_id: site,
      date_range: date,
      metrics,
      filters: [['is', 'event:hostname', [site]]],
      ...(dimension ? { dimensions: [dimension] } : {}),
      ...(ranked ? { order_by: [['visitors', 'desc']] } : {}),
      ...(dimension ? { pagination: { limit, offset: 0 } } : {}),
    })
    const data = await result(
      send,
      {
        url,
        method: 'POST',
        body: body.body,
        headers: { ...body.headers, authorization: 'Bearer ' + login.token },
      },
      response,
    )
    // Plausible returns measurements in request order. Reject a response for
    // a different site or metric ordering instead of mislabelling its columns.
    const echo = data.query
    if (echo && echo.site_id !== site) throw new ProviderError('mismatch')
    if (
      echo &&
      (echo.metrics.join() !== metrics.join() || (echo.dimensions ?? []).join() !== (dimension ?? ''))
    )
      throw new ProviderError('invalid')
    if (
      (!dimension && data.results.length > 1) ||
      data.results.some(
        (r) => r.metrics.length !== metrics.length || r.dimensions.length !== (dimension ? 1 : 0),
      )
    )
      throw new ProviderError('invalid')
    return data.results
  }
  async function sites(domain: string): Promise<Destination[]> {
    const host = WebsiteDomain.parse(domain)
    try {
      await query(host, 'day', ['visitors'])
      return [{ id: host, name: host, domain: host }]
    } catch (error) {
      if (error instanceof ProviderResponse && [400, 404].includes(error.status)) return []
      throw error
    }
  }
  async function series(site: string, period: Window) {
    const [total] = await query(site, range(period), measures)
    const byDay = await query(site, range(period), measures, 'time:day', windowLength(period))
    if (!total && byDay.length) throw new ProviderError('invalid')
    // Plausible omits empty day buckets. A missing measurement within a real
    // bucket is still null and aggregate visitors are always read independently.
    const days = periodDays(
      period,
      byDay.map((row) => [row.dimensions[0] ?? '', values(row)]),
      zero,
    )
    return { period, values: total ? values(total) : zero, days }
  }
  async function history(target: string, domain: string, periods: Windows) {
    if (WebsiteDomain.safeParse(target).data !== target || !sameWebsite(target, domain))
      throw new ProviderError('mismatch')
    // The domain itself is the site ID. Every request rechecks its permission.
    const current = await series(target, periods.current)
    const previous = await series(target, periods.previous)
    return { kind: 'traffic' as const, current, previous }
  }
  async function report(target: string, domain: string, now: number): Promise<TrafficReport> {
    const { current, previous } = await history(target, domain, dashboardWindows(lastDay(now), 30))
    const groups: Rankings = {}
    await batch(dimensions, 3, async ([key, dimension]) => {
      const read = async (period: Window) => {
        const data = await query(target, range(period), ['visitors'], dimension)
        return breakdown(
          key,
          data.map((row) => [row.dimensions[0], count.parse(row.metrics[0])]),
          domain,
          login.token,
          false,
        )
      }
      try {
        const list = await read(current.period)
        const before = list.size && previous.values.visitors ? await read(previous.period) : undefined
        groups[key] = ranking(list, before, current.values.visitors ?? 0)
      } catch (error) {
        // Older self-hosted versions may not support all dimensions.
        if (!(error instanceof ProviderResponse) || error.status !== 400) throw error
      }
    })
    const active = await query(target, [timestamp(now - 300000), timestamp(now)], ['visitors'])
    // The running day is no part of the report. Its own tile reads it separately.
    const day = dayName(now)
    const { visitors, visits, views, bounce, duration } = (await series(target, { from: day, to: day }))
      .values
    return {
      kind: 'traffic',
      current,
      previous,
      groups,
      groupMetric: 'visitors',
      vitals: null,
      live: {
        active: active[0] ? count.parse(active[0].metrics[0]) : 0,
        today: { visitors, visits, views, bounce, duration },
        last30: null,
        topPage: null,
        latest: [],
      },
    }
  }
  return { sites, report, history }
}
