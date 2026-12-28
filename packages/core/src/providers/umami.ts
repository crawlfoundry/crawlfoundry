import { z } from 'zod'
import { ProviderError } from '../sources.ts'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  analyticsGroups,
  type AnalyticsValues,
  type RealTime,
  type TrafficReport,
  type DashboardSpan,
  type PeriodSeries,
  type Rankings,
} from '@crawlfoundry/contracts/monitoring'
import { sameWebsite, type Destination, type Login } from '@crawlfoundry/contracts/sources'
import { result, asJson, ProviderResponse, type Transport } from './provider-http.ts'
import {
  batch,
  dayMs,
  dayName,
  filledDays,
  missing,
  dashboardWindows,
  comparisonCutoff,
  type Windows,
  ranking,
  zero,
  lastDay,
} from './periods.ts'
import { optional } from './ai-visits.ts'
import { umamiAi } from './umami-ai.ts'
import { umamiVitals } from './umami-vitals.ts'

export type ManagedUmami = { address: string; username: string; password: string }
type Account =
  | Exclude<Extract<Login, { provider: 'umami' }>['auth'], { kind: 'linked' }>
  | { kind: 'session'; address: string; token: string }
const monthlyWindows = (now: number) => dashboardWindows(lastDay(now), 30)
// Umami reads a comma as a list of paths. A path with a comma is never one exact filter.
const MeasurementPath = PagePath.max(500).refine((path) => !/,|%2c/i.test(path))
const count = z.int().nonnegative()
const Total = z.object({
  visitors: count,
  visits: count,
  pageviews: count,
  bounces: count,
  totaltime: z.number().nonnegative(),
})
const Series = z.array(z.object({ x: z.string().min(10).max(64), y: count })).max(550)
const Trend = z.object({ sessions: Series, pageviews: Series })
const Site = z.object({
  id: z.uuid(),
  name: z.string().nullish(),
  domain: z.string(),
  createdAt: z.iso.datetime({ offset: true }).nullish(),
  resetAt: z.iso.datetime({ offset: true }).nullish(),
})
const Point = z.object({ x: z.string().nullable(), y: count })
const Metrics = z.array(Point).max(1000)
const RealTimeData = z.object({
  totals: z.object({ views: count, visitors: count.optional() }),
  urls: z.record(z.string(), count),
})
const Event = z.object({
  eventType: count,
  sessionId: z.string(),
  urlPath: z.string().nullish(),
  createdAt: z.string(),
  referrerDomain: z.string().nullish(),
  device: z.string().nullish(),
  browser: z.string().nullish(),
  city: z.string().nullish(),
  country: z.string().nullish(),
  os: z.string().nullish(),
})
const Events = z.object({ data: z.array(Event).max(200) })
function values(s: z.infer<typeof Total>): AnalyticsValues {
  const { visitors, visits, bounces, pageviews: views, totaltime } = s
  return {
    visitors,
    visits,
    views,
    bounce: visits ? (bounces * 100) / visits : null,
    duration: visits ? totaltime / visits : null,
  }
}
function name(value: string | null | undefined, limit = 500) {
  return value && value.length <= limit && !/[\p{Cc}\p{Cs}]/u.test(value) ? value.trim() || null : null
}
function path(value: string | null | undefined) {
  return MeasurementPath.safeParse(value?.split(/[?#]/, 1)[0]).data
}
function optionalFailure(error: unknown) {
  if (error instanceof ProviderError && error.issue === 'access') throw error
  return undefined
}
function recent(events: z.infer<typeof Events> | null, domain: string, now: number) {
  const visits = new Map<string, RealTime['latest'][number]>()
  const rows = (events?.data ?? [])
    .filter((e) => e.eventType === 1 && e.sessionId)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  for (const e of rows) {
    const at = Date.parse(e.createdAt),
      first = path(e.urlPath)
    if (!first || !Number.isFinite(at) || at < now - 7 * dayMs || at > now) continue
    const ref = name(e.referrerDomain, 253)
      ?.toLowerCase()
      .replace(/^www\./, '')
    const source = ref && ref !== domain.replace(/^www\./, '') ? ref : null
    const visit = visits.get(e.sessionId)
    if (visit) {
      visit.views = (visit.views ?? 0) + 1
      visit.at = at
      visit.source ??= source
    } else
      visits.set(e.sessionId, {
        at,
        path: first,
        views: 1,
        source,
        device: name(e.device, 80),
        browser: name(e.browser, 80),
        city: name(e.city, 120),
        os: name(e.os, 80),
        country: name(e.country, 80),
      })
  }
  return [...visits.values()].sort((a, b) => b.at - a.at).slice(0, 20)
}
const span = (window: Window, end: number) =>
  'startAt=' +
  Date.parse(window.from) +
  '&endAt=' +
  Math.min(end, Date.parse(window.to) + dayMs - 1) +
  '&unit=day&timezone=UTC'

export function umami(auth: Account, send: Transport) {
  const base =
    auth.kind === 'cloud' ? 'https://api.umami.is/v1' : auth.address.replace(/\/$/, '') + '/api'
  let pending: Promise<string> | undefined
  function login() {
    if (auth.kind === 'session') return Promise.resolve(auth.token)
    if (auth.kind !== 'server') throw new ProviderError('access')
    pending ??= result(
      send,
      { url: base + '/auth/login', ...asJson({ username: auth.username, password: auth.password }) },
      z.object({ token: z.string().min(1), user: z.object({ role: z.string() }).optional() }),
    ).then((value) => value.token)
    return pending
  }
  async function request<T>(
    query: string,
    schema: z.ZodType<T>,
    create?: object,
    retry = true,
  ): Promise<T> {
    const headers: Record<string, string> =
      auth.kind === 'cloud'
        ? { 'x-umami-api-key': auth.token }
        : { authorization: 'Bearer ' + (await login()) }
    try {
      const post = create ? asJson(create) : undefined
      return await result(
        send,
        { url: base + query, ...post, headers: { ...headers, ...post?.headers } },
        schema,
      )
    } catch (error) {
      if (retry && auth.kind === 'server' && error instanceof ProviderResponse && error.status === 401) {
        if (pending && 'Bearer ' + (await pending) === headers.authorization) pending = undefined
        return request(query, schema, create, false)
      }
      throw error
    }
  }
  async function sites(): Promise<Destination[]> {
    const result: Destination[] = []
    for (let page = 1; page <= 10; page++) {
      const rows = await request(
        '/websites?includeTeams=true&pageSize=100&page=' + page,
        z.union([z.object({ data: z.array(Site), count: count.optional() }), z.array(Site)]),
      )
      const data = Array.isArray(rows) ? rows : rows.data
      for (const item of data) {
        const domain = WebsiteDomain.safeParse(item.domain.toLowerCase())
        if (domain.success)
          result.push({ id: item.id, name: name(item.name) ?? domain.data, domain: domain.data })
      }
      if (Array.isArray(rows) || !data.length || (rows.count ?? 0) <= page * 100) break
    }
    return result
  }
  async function ensure(
    id: string,
    domain: string,
    managed: boolean,
    create = false,
    name = domain.slice(0, 100),
  ) {
    const query = '/websites/' + z.uuid().parse(id)
    let site: z.infer<typeof Site>
    try {
      site = await request(query, Site)
    } catch (e) {
      if (!(e instanceof ProviderResponse) || ![401, 403, 404].includes(e.status)) throw e
      if (!managed) {
        // Umami refuses a deleted website like a wrong key. Its own list tells them apart.
        const known = await sites().catch(() => undefined)
        throw known && !known.some((item) => item.id === id) ? new ProviderError('mismatch') : e
      }
      if (!create) throw e
      const created = await request('/websites', Site, { id, domain, name })
      if (created.id !== id || created.domain !== domain) throw new ProviderError('mismatch')
      site = await request(query, Site)
    }
    if (
      site.id !== id ||
      (managed ? site.domain !== domain : !sameWebsite(WebsiteDomain.parse(site.domain), domain))
    )
      throw new ProviderError('mismatch')
    return site
  }
  async function live(id: string, now: number, domain: string, offset = 0): Promise<RealTime | null> {
    const base = '/websites/' + z.uuid().parse(id),
      start = Date.parse(dayName(now - offset * 60000)) + offset * 60000
    const [active, today, latest, real] = await Promise.all([
      request(base + '/active', z.object({ visitors: count })).catch(() => null),
      request(base + '/stats?startAt=' + start + '&endAt=' + now, Total).catch(() => null),
      request(
        base + '/events?startAt=' + (now - 7 * dayMs) + '&endAt=' + now + '&page=1&pageSize=200',
        Events,
      ).catch(() => null),
      request('/realtime/' + id, RealTimeData).catch(() => null),
    ])
    if (!active && !today && !latest && !real) return null
    const totals = new Map<string, number>()
    for (const [raw, views] of Object.entries(real?.urls ?? {})) {
      const p = path(raw)
      if (p) totals.set(p, (totals.get(p) ?? 0) + views)
    }
    const pages = [...totals]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([path, views]) => ({ path, views }))
    return {
      active: active?.visitors ?? null,
      today: today ? values(today) : missing,
      latest: recent(latest, domain, now),
      visitors30: real?.totals.visitors ?? null,
      pages,
      last30: real?.totals.views ?? null,
      topPage: pages[0]?.path ?? null,
    }
  }
  async function vitals(id: string, domain: string, managed: boolean, now: number, path: string) {
    // Path reads must never create a site or widen a rejected filter. Umami
    // interprets commas as OR and operator prefixes as search expressions.
    const target = MeasurementPath.safeParse(path)
    if (!target.success) throw new ProviderError('invalid')
    await ensure(id, domain, managed)
    const { current } = monthlyWindows(now)
    const query = new URLSearchParams({ path: 'eq.' + target.data })
    const dates = filledDays(current, () => missing).map(({ date }) => date)
    return umamiVitals(request, '/websites/' + id, span(current, now) + '&' + query.toString(), dates)
  }
  async function summaries(
    id: string,
    site: z.infer<typeof Site>,
    windows: Windows,
    now: number,
    requestedAt = now,
  ) {
    const root = '/websites/' + id
    // A migrated site can have traffic before creation. A reset, on the
    // other hand, is a hard boundary which must never be relaxed.
    const first = site.resetAt ?? (auth.kind === 'cloud' ? site.createdAt : undefined)
    const cutoff = first ? Date.parse(first) : 0
    // The provider applies retention at request time, even for an older saved report.
    const cloudBoundary = dashboardWindows(dayName(requestedAt), 180).current.from
    async function read(window: Window, end: number, comparison: boolean) {
      const startAt = Date.parse(window.from)
      if (comparison && cutoff > startAt) return null
      let available = cutoff
      // Cloud may silently shorten old ranges. A comparison response echoes
      // the effective bounds even when its actual buckets are monthly.
      if (auth.kind === 'cloud' && window.from < cloudBoundary) {
        const bounds = await request(
          root + '/pageviews?' + span(window, end) + '&compare=prev',
          z.object({
            startDate: z.iso.datetime({ offset: true }),
            endDate: z.iso.datetime({ offset: true }),
          }),
        )
        const until = Math.min(end, Date.parse(window.to) + dayMs - 1)
        if (Date.parse(bounds.endDate) !== until || Date.parse(bounds.startDate) < startAt)
          throw new ProviderError('invalid')
        available = Math.max(available, Date.parse(bounds.startDate))
      }
      if (comparison && available > startAt) return null
      let availableFrom = available > startAt ? dayName(available) : undefined
      if (availableFrom && availableFrom > window.to) throw new ProviderError('empty')
      // Keep unique totals separate from short day-level chunks.
      const stats = await request(root + '/stats?' + span(window, end), Total)
      const intervals: Window[] = []
      for (let start = Date.parse(window.from); start <= Date.parse(window.to); start += 175 * dayMs) {
        const to = dayName(Math.min(start + 174 * dayMs, Date.parse(window.to)))
        if (!availableFrom || to >= availableFrom) intervals.push({ from: dayName(start), to })
      }
      const views = new Map<string, number>(),
        visitors = new Map<string, number>()
      await batch(intervals, 2, async (part) => {
        const trend = await request(root + '/pageviews?' + span(part, end), Trend)
        for (const [name, target] of [
          ['sessions', visitors],
          ['pageviews', views],
        ] as const) {
          for (const row of trend[name]) {
            const date = row.x.slice(0, 10)
            if (
              !z.iso.date().safeParse(date).success ||
              date < part.from ||
              date > part.to ||
              target.has(date)
            )
              throw new ProviderError('invalid')
            target.set(date, row.y)
          }
        }
      })
      if (!first && site.createdAt && Date.parse(site.createdAt) > startAt) {
        const created = dayName(Date.parse(site.createdAt))
        const observed = [...views]
          .filter(([, n]) => n > 0)
          .map(([d]) => d)
          .sort()[0]
        const earliest = observed && observed < created ? observed : created
        if (earliest > window.from) {
          if (comparison) return null
          if (earliest > window.to) throw new ProviderError('empty')
          availableFrom = earliest
        }
      }
      const days = filledDays(window, (day) => {
        if (availableFrom && day < availableFrom) return missing
        return {
          ...(views.get(day) ? missing : zero),
          visitors: visitors.get(day) ?? 0,
          views: views.get(day) ?? 0,
        }
      })
      return { period: window, values: values(stats), days, ...(availableFrom ? { availableFrom } : {}) }
    }
    const current = await read(windows.current, now, false)
    if (!current) throw new ProviderError('empty')
    const previous = current.availableFrom
      ? null
      : await read(windows.previous, comparisonCutoff(windows.current, now), true)
    return { kind: 'traffic' as const, current, previous }
  }
  async function history(
    id: string,
    domain: string,
    managed: boolean,
    through: string,
    now: number,
    period: DashboardSpan,
    requestedAt = now,
  ): Promise<PeriodSeries> {
    const site = await ensure(id, domain, managed)
    const series = await summaries(id, site, dashboardWindows(through, period), now, requestedAt)
    // Long histories share the storage budget with up to 16 months of daily
    // values and their comparison. Keep the leading rows without per-day calls.
    const details = await breakdown(id, series, now, 50).catch(optionalFailure)
    const { period: window } = series.current
    const prior = series.previous?.period
    const ai = await optional(() =>
      umamiAi(
        request,
        '/websites/' + id,
        (part) => span(part, now),
        {
          current: window,
          previous: prior ? span(prior, comparisonCutoff(window, now)) : null,
        },
        path,
        auth.kind === 'cloud' ? 100 : 500,
      ),
    )
    return { ...series, measuredThrough: now, ...(details ? { breakdown: details } : {}), ai }
  }

  async function breakdown(
    id: string,
    { current, previous }: Pick<TrafficReport, 'current' | 'previous'>,
    now: number,
    limit = auth.kind === 'cloud' ? 100 : 500,
  ) {
    const root = '/websites/' + id
    const range = span(current.period, now)
    const priorRange = previous?.values.views
      ? span(previous.period, comparisonCutoff(current.period, now))
      : undefined
    const groups: Rankings = {}
    const metrics = (dates: string, type: string, size = limit) =>
      request(root + '/metrics?' + dates + '&type=' + type + '&limit=' + size, Metrics)
    const readGroup = async (key: (typeof analyticsGroups.options)[number], dates: string) => {
      const rows = await metrics(dates, key === 'page' ? 'path' : key)
      const entries = new Map<string, number>()
      for (const row of rows) {
        const label = ['page', 'entry', 'exit'].includes(key)
          ? path(row.x)
          : (name(row.x) ?? (key === 'referrer' ? 'Direct' : null))
        if (!label) continue
        const sum = (entries.get(label) ?? 0) + row.y
        if (!Number.isSafeInteger(sum)) throw new ProviderError('invalid')
        entries.set(label, sum)
      }
      return entries
    }
    await batch(analyticsGroups.options, 3, async (key) => {
      const entries = current.values.views ? await readGroup(key, range) : new Map<string, number>()
      const prior = priorRange ? await readGroup(key, priorRange) : undefined
      groups[key] = ranking(entries, prior, current.values.visitors).slice(0, limit)
    })
    const eventLimit = Math.min(100, limit)
    const readEvents = async (dates: string) => {
      const rows = await metrics(dates, 'event', eventLimit)
      return new Map(
        rows.flatMap(({ x, y }) =>
          x && /^[\p{L}][\p{L}\p{N} _.:-]{0,79}$/u.test(x) ? [[x, y] as const] : [],
        ),
      )
    }
    const events = current.values.views ? await readEvents(range).catch(optionalFailure) : undefined
    const priorEvents =
      events && priorRange ? await readEvents(priorRange).catch(optionalFailure) : undefined
    const paths = (groups.page ?? []).slice(0, 10)
    const byPage =
      auth.kind !== 'cloud'
        ? await batch(paths, 2, async (row) => {
            const target = MeasurementPath.safeParse(row.name)
            if (!target.success) return null
            const stats = await request(
              root +
                '/stats?' +
                range +
                '&' +
                new URLSearchParams({ path: 'eq.' + target.data }).toString(),
              Total,
            ).catch(optionalFailure)
            return stats && stats.bounces <= stats.visits
              ? { path: target.data, ...values(stats) }
              : null
          })
        : []
    return {
      groups,
      ...(events?.size ? { events: ranking(events, priorEvents).slice(0, eventLimit) } : {}),
      ...(byPage.length ? { byPage: byPage.filter((row) => row !== null) } : {}),
      groupMetric: 'visitors' as const,
    }
  }

  async function report(
    id: string,
    domain: string,
    managed: boolean,
    now: number,
  ): Promise<TrafficReport> {
    const site = await ensure(id, domain, managed, true)
    const root = '/websites/' + id
    const windows = monthlyWindows(now)
    const series = await summaries(id, site, windows, now).catch((error: unknown) => {
      // Today's installation has no completed day yet. Keep previous days
      // unknown, while still allowing live verification of the new script.
      if (
        managed &&
        !site.resetAt &&
        site.createdAt &&
        dayName(Date.parse(site.createdAt)) === dayName(now) &&
        error instanceof ProviderError &&
        error.issue === 'empty'
      )
        return null
      throw error
    })
    if (!series) {
      const current = windows.current
      return {
        kind: 'traffic',
        measuredThrough: now,
        current: { period: current, values: missing, days: filledDays(current, () => missing) },
        previous: null,
        groups: {},
        groupMetric: 'visitors',
        vitals: null,
        live: await live(id, now, domain),
      }
    }
    const details = await breakdown(id, series, now)
    const { current, previous } = series
    const priorCutoff = comparisonCutoff(current.period, now)
    // Umami's daily sessions are visitors. Only the day-specific stats endpoint
    // can provide visits, bounces and duration. Do not query empty dates.
    if (managed || auth.kind !== 'cloud') {
      await batch(
        [...current.days, ...(previous?.days ?? [])].filter((d) => d.views),
        3,
        async (day) => {
          const stats = await request(
            root +
              '/stats?' +
              span({ from: day.date, to: day.date }, day.date < current.period.from ? priorCutoff : now),
            Total,
          )
          Object.assign(day, values(stats))
        },
      )
    }
    const measurements = await umamiVitals(
      request,
      root,
      span(current.period, now),
      current.days.map(({ date }) => date),
    ).catch(() => null)
    return {
      ...series,
      ...details,
      measuredThrough: now,
      vitals: measurements,
      live: await live(id, now, domain),
    }
  }
  async function current(id: string, domain: string, managed: boolean, now: number, offset: number) {
    await ensure(id, domain, managed)
    return live(id, now, domain, offset)
  }
  return { sites, report, live, vitals, history, current, ensure }
}
