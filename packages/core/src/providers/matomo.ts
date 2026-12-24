import { z } from 'zod'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type {
  AnalyticsValues,
  Rankings,
  RealTime,
  TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { sameWebsite, type Destination, type Login } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../sources.ts'
import {
  aiDays,
  aiRowLimit,
  aiSources,
  aiVisits,
  optionalAiVisits,
  type AiReading,
} from './ai-visits.ts'
import { breakdown, label, periodDays, type Breakdown } from './external-analytics.ts'
import { dayMs, dayName, dashboardWindows, ranking, zero, type Windows, lastDay } from './periods.ts'
import { result, type Transport } from './provider-http.ts'

const dimensions = [
  ['country', 'UserCountry.getCountry'],
  ['device', 'DevicesDetection.getType'],
  ['browser', 'DevicesDetection.getBrowsers'],
  ['os', 'DevicesDetection.getOsFamilies'],
  ['language', 'UserLanguage.getLanguageCode'],
  ['page', 'Actions.getPageUrls'],
  ['entry', 'Actions.getEntryPageUrls'],
  ['exit', 'Actions.getExitPageUrls'],
  ['referrer', 'Referrers.getWebsites'],
  ['channel', 'Referrers.getReferrerType'],
] as const
const row = z.record(z.string(), z.unknown())
const error = z.object({ result: z.literal('error'), message: z.string().optional() })
const numeric = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\d+(?:\.0+)?$/)
      .transform(Number),
  ])
  .pipe(z.int().nonnegative())
const siteId = z
  .union([z.int().positive().transform(String), z.string()])
  .pipe(z.string().regex(/^[1-9]\d{0,11}$/))
const count = (value: unknown) => (value == null || value === '' ? null : numeric.parse(value))
const dates = (period: Window) => period.from + ',' + period.to
type Request = Record<string, string>

// A Matomo property may include aliases. Limit all analytics queries to the
// workspace host, including the trailing slash to exclude lookalike domains.
function scope(idSite: string, domain: string) {
  const host = WebsiteDomain.parse(domain)
  return { idSite, segment: 'pageUrl=^https://' + host + '/,pageUrl=^http://' + host + '/' }
}

// OR binds tighter than AND in a Matomo segment. The names cover the channel of
// AI assistants as well as older versions that list them among websites.
const aiSegment = aiSources.map((name) => 'referrerName==' + encodeURIComponent(name)).join(',')

function failed(raw: unknown) {
  const issue = error.safeParse(raw)
  if (!issue.success) return false
  const reason = issue.data.message ?? ''
  if (/quota|rate limit|too many requests/i.test(reason)) throw new ProviderError('quota')
  if (/access|token|permission|authentica|authoriz|forbidden/i.test(reason))
    throw new ProviderError('access')
  return true
}

function values(raw: unknown): AnalyticsValues {
  if (Array.isArray(raw) && raw.length === 0) return zero
  const item = row.parse(raw)
  const visitors = count(item.nb_uniq_visitors)
  const visits = count(item.nb_visits)
  // Actions include events, downloads and outlinks.
  const views = count(item.nb_pageviews)
  if (visitors === null && visits === null && views === null) throw new ProviderError('invalid')
  const bounces = count(item.bounce_count),
    seconds = count(item.sum_visit_length)
  return {
    visitors,
    visits,
    views,
    bounce: visits && bounces !== null ? (100 * bounces) / visits : null,
    duration: visits && seconds !== null ? seconds / visits : null,
  }
}

function series(period: Window, daily: unknown, range: unknown) {
  if (failed(daily) || failed(range)) throw new ProviderError('invalid')
  const rows = Array.isArray(daily) && daily.length === 0 ? {} : row.parse(daily)
  const days = periodDays(
    period,
    Object.entries(rows).map(([date, data]) => [date, values(data)]),
  )
  // Range visitors must come from the server. Summing daily visitors counts
  // repeat visits as distinct people and sum_daily_nb_uniq_visitors does too.
  return { period, values: values(range), days }
}

export function matomo(login: Extract<Login, { provider: 'matomo' }>, send: Transport) {
  const address = login.address.replace(/\/$/, '')
  const url = address.endsWith('/index.php') ? address : address + '/index.php'
  async function bulk(requests: Request[]) {
    const form = new URLSearchParams({
      module: 'API',
      method: 'API.getBulkRequest',
      format: 'JSON',
      token_auth: login.token,
    })
    requests.forEach((request, i) =>
      form.set(
        'urls[' + i + ']',
        new URLSearchParams({ ...request, language: 'en', format_metrics: '0' }).toString(),
      ),
    )
    const response = await result(
      send,
      {
        url,
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      },
      z.unknown(),
    )
    if (failed(response)) throw new ProviderError('access')
    return z.array(z.unknown()).length(requests.length).parse(response)
  }

  async function sites(domain: string): Promise<Destination[]> {
    const requested = WebsiteDomain.parse(domain)
    const [data] = await bulk([
      {
        method: 'SitesManager.getSitesWithAtLeastViewAccess',
        limit: '1000',
        filter_limit: '1000',
        filter_column: 'main_url',
        filter_pattern: '^https?://' + requested.replaceAll('.', '\\.') + '([/:]|$)',
      },
    ])
    if (failed(data)) throw new ProviderError('access')
    const sites: Destination[] = []
    for (const item of z.array(row).max(1000).parse(data)) {
      const id = siteId.safeParse(item.idsite).data
      const address = typeof item.main_url === 'string' ? URL.parse(item.main_url) : null
      if (!id || !address || !/^https?:$/.test(address.protocol) || address.username || address.password)
        continue
      const host = WebsiteDomain.safeParse(address.hostname).data
      if (host && sameWebsite(host, requested))
        sites.push({ id, domain: host, name: host + ' · #' + id })
    }
    return sites
  }

  async function groups(idSite: string, domain: string, window: Window) {
    const groups: Partial<Record<keyof Rankings, Breakdown>> = {}
    const site = scope(idSite, domain)
    for (let i = 0; i < dimensions.length; i += 5) {
      const segment = dimensions.slice(i, i + 5)
      const reports = await bulk(
        segment.map(([key, method]) => ({
          ...site,
          method,
          period: 'range',
          date: dates(window),
          filter_limit: '100',
          ...(['page', 'entry', 'exit'].includes(key) ? { flat: '1' } : {}),
        })),
      )
      segment.forEach(([key], j) => {
        if (failed(reports[j])) return // Optional plugins may be unavailable.
        const items = z.array(row).max(500).parse(reports[j])
        const field = key === 'entry' || key === 'exit' ? key + '_nb_visits' : 'nb_visits'
        const rows: [unknown, number | null][] = items.map((item) => [
          key === 'country' ? (item.code ?? item.label) : (item.url ?? item.label),
          count(item[field]),
        ])
        if (!rows.length || rows.some(([, n]) => n !== null))
          groups[key] = breakdown(key, rows, domain, login.token, key !== 'page')
      })
    }
    return groups
  }

  async function live(idSite: string, domain: string, now: number): Promise<RealTime | null> {
    const site = scope(idSite, domain)
    const [active, recent, day, visits] = await bulk([
      { method: 'Live.getCounters', ...site, lastMinutes: '5' },
      { method: 'Live.getCounters', ...site, lastMinutes: '30' },
      { method: 'API.get', ...site, period: 'day', date: 'today' },
      {
        method: 'Live.getLastVisitsDetails',
        ...site,
        period: 'range',
        date: dayName(now - 6 * dayMs) + ',' + dayName(now),
        countVisitorsToFetch: '50',
        filter_limit: '50',
      },
    ])
    if (failed(active) || failed(recent) || failed(day) || failed(visits)) return null
    const latest: RealTime['latest'] = []
    const recentPages = new Map<string, number>()
    for (const visit of z.array(row).max(50).parse(visits)) {
      const actions = z
        .array(row)
        .parse(visit.actionDetails ?? [])
        .filter((a) => a.type === 'action')
      const at = (count(visit.lastActionTimestamp) ?? 0) * 1000
      const path = label('entry', actions[0]?.url, domain, login.token)
      if (!at || !path || at > now) continue
      latest.push({
        at,
        path,
        views: actions.filter((action) => label('page', action.url, domain, login.token)).length,
        source:
          visit.referrerType === 'direct'
            ? null
            : (label('referrer', visit.referrerName, domain, login.token) ?? null),
        device: label('device', visit.deviceType, domain, login.token) ?? null,
        browser: label('browser', visit.browserName, domain, login.token) ?? null,
        city: null,
      })
      for (const action of actions) {
        const timestamp = (count(action.timestamp) ?? 0) * 1000
        if (timestamp < now - 1800000 || timestamp > now) continue
        const url = label('page', action.url, domain, login.token)
        if (url) recentPages.set(url, (recentPages.get(url) ?? 0) + 1)
      }
    }
    const current = z.array(row).parse(active)[0],
      last = z.array(row).parse(recent)[0]
    return {
      active: count(current?.visitors),
      today: values(day),
      last30: count(last?.pageviews ?? last?.nb_pageviews),
      topPage: ranking(recentPages)[0]?.name ?? null,
      latest: latest.sort((a, b) => b.at - a.at),
    }
  }

  async function totals(target: string, domain: string, periods: Windows) {
    if (!siteId.safeParse(target).success || !(await sites(domain)).some((s) => s.id === target))
      throw new ProviderError('mismatch')
    const request = (window: Window, period: 'day' | 'range') => ({
      method: 'API.get',
      ...scope(target, domain),
      period,
      date: dates(window),
    })
    const [daily, range, prior, priorDaily] = await bulk([
      request(periods.current, 'day'),
      request(periods.current, 'range'),
      request(periods.previous, 'range'),
      request(periods.previous, 'day'),
    ])
    const current = series(periods.current, daily, range)
    const previous = series(periods.previous, priorDaily, prior)
    return { kind: 'traffic' as const, current, previous }
  }

  async function ai(target: string, domain: string, periods: Windows) {
    const site = scope(target, domain)
    const segment = site.segment + ';' + aiSegment
    const request = (method: string, window: Window, period: 'day' | 'range' = 'range') => ({
      ...site,
      segment,
      method,
      period,
      date: dates(window),
    })
    const list = { filter_limit: String(aiRowLimit) }
    const read = (data: unknown) => {
      if (failed(data)) throw new ProviderError('invalid')
      return data
    }
    const rows = (data: unknown, name: string, field: string) =>
      z
        .array(row)
        .max(500)
        .parse(read(data))
        .map((item): [unknown, number | null] => [item[name] ?? item.label, count(item[field])])
    // No visit in a period arrives as an empty list instead of a record.
    const visits = (data: unknown) =>
      Array.isArray(data) && !data.length ? 0 : (count(row.parse(read(data)).nb_visits) ?? 0)
    async function reading(window: Window): Promise<AiReading> {
      const [total, sources, pages] = await bulk([
        request('API.get', window),
        { ...request('Referrers.getAll', window), ...list },
        { ...request('Actions.getEntryPageUrls', window), ...list, flat: '1' },
      ])
      return {
        total: visits(total),
        sources: rows(sources, 'label', 'nb_visits'),
        pages: rows(pages, 'url', 'entry_nb_visits'),
      }
    }
    const [daily] = await bulk([request('API.get', periods.current, 'day')])
    const days = Array.isArray(daily) && !daily.length ? {} : row.parse(read(daily))
    return aiVisits(
      'visits',
      aiDays(
        periods.current,
        Object.entries(days).map(([day, data]) => [day, visits(data)]),
      ),
      await reading(periods.current),
      await reading(periods.previous),
      (raw) => label('entry', raw, domain, login.token),
    )
  }
  async function history(target: string, domain: string, periods: Windows) {
    const series = await totals(target, domain, periods)
    return { ...series, ai: await optionalAiVisits(() => ai(target, domain, periods)) }
  }

  async function report(target: string, domain: string, now: number): Promise<TrafficReport> {
    const periods = dashboardWindows(lastDay(now), 30)
    const { current, previous } = await totals(target, domain, periods)
    const currentLists = await groups(target, domain, periods.current)
    const previousLists = previous.values.visits ? await groups(target, domain, periods.previous) : {}
    const rankings: Rankings = {}
    for (const [key] of dimensions) {
      const list = currentLists[key]
      if (list) rankings[key] = ranking(list, previousLists[key], current.values.visits ?? 0)
    }
    return {
      kind: 'traffic',
      current,
      previous,
      groups: rankings,
      groupMetric: 'visits',
      live: await live(target, domain, now),
      vitals: null,
    }
  }
  return { sites, report, history }
}
