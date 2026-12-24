import { z } from 'zod'
import { Day, type Window } from '@crawlfoundry/contracts/analytics'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import type {
  AnalyticsValues,
  Rankings,
  RealTime,
  TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { Destination } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../sources.ts'
import {
  aiDays,
  aiRowLimit,
  aiSources,
  aiVisits,
  optionalAiVisits,
  type AiReading,
} from './ai-visits.ts'
import { asJson, ProviderResponse, result, type Transport } from './provider-http.ts'
import {
  batch,
  dayName,
  filledDays,
  missing,
  dashboardWindows,
  ranking,
  type Windows,
  windowLength,
  lastDay,
} from './periods.ts'

const admin = 'https://analyticsadmin.googleapis.com/v1beta'
const data = 'https://analyticsdata.googleapis.com/v1beta/properties/'
const totals = ['totalUsers', 'sessions', 'screenPageViews', 'bounceRate', 'averageSessionDuration']
const dimensions = {
  country: 'countryId',
  device: 'deviceCategory',
  browser: 'browser',
  os: 'operatingSystem',
  language: 'languageCode',
  page: 'pagePath',
  entry: 'landingPage',
  referrer: 'sessionSource',
  channel: 'sessionDefaultChannelGroup',
} as const
type Group = keyof typeof dimensions
const pageFields = { nextPageToken: z.string().max(4096).optional(), error: z.never().optional() }
const Accounts = z.object({
  ...pageFields,
  accountSummaries: z
    .array(
      z.object({
        propertySummaries: z
          .array(z.object({ property: z.string(), displayName: z.string().optional() }))
          .optional(),
      }),
    )
    .optional(),
})
const Streams = z.object({
  ...pageFields,
  dataStreams: z
    .array(
      z.object({
        name: z.string().optional(),
        type: z.string().optional(),
        webStreamData: z.object({ defaultUri: z.string().optional() }).optional(),
      }),
    )
    .optional(),
})
const Header = z.array(z.object({ name: z.string() }))
const Row = z.object({
  dimensionValues: z
    .array(z.object({ value: z.string().optional() }))
    .max(2)
    .optional(),
  metricValues: z.array(z.object({ value: z.string().nullish() })).max(5),
})
type Row = z.infer<typeof Row>
const Report = z.object({
  error: z.never().optional(),
  rows: z.array(Row).max(500).optional(),
  metricHeaders: Header.optional(),
  dimensionHeaders: Header.optional(),
})
const Reports = z.object({ reports: z.array(Report).max(5), error: z.never().optional() })
type Report = z.infer<typeof Report>

function invalid(): never {
  throw new ProviderError('invalid')
}
function quantity(row: Row | undefined, at: number, integer = true) {
  const raw = row?.metricValues[at]?.value
  if (raw == null || raw === '') return null
  const n = Number(raw)
  if (
    !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw) ||
    !Number.isFinite(n) ||
    (integer && !Number.isSafeInteger(n))
  )
    invalid()
  return n
}
function values(row?: Row): AnalyticsValues {
  const ratio = quantity(row, 3, false)
  if (ratio != null && ratio > 1) invalid()
  return {
    visitors: quantity(row, 0),
    visits: quantity(row, 1),
    views: quantity(row, 2),
    bounce: ratio == null ? null : ratio * 100,
    duration: quantity(row, 4, false),
  }
}
function rows(report: Report | undefined, metrics: string[], dimensions: string[] = []) {
  if (!report) invalid()
  for (const [headers, expected] of [
    [report.metricHeaders, metrics],
    [report.dimensionHeaders, dimensions],
  ] as const) {
    if (
      headers &&
      (headers.length !== expected.length || headers.some((h, i) => h.name !== expected[i]))
    )
      invalid()
  }
  return report.rows ?? []
}
function series(period: Window, total: Report | undefined, daily: Report | undefined) {
  const summary = rows(total, totals)
  if (summary.length > 1) invalid()
  const days = new Map<string, AnalyticsValues>()
  for (const row of rows(daily, totals, ['date'])) {
    const raw = row.dimensionValues?.[0]?.value ?? ''
    const date = raw.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
    if (!Day.safeParse(date).success || date < period.from || date > period.to || days.has(date))
      invalid()
    days.set(date, values(row))
  }
  // A missing row can be suppressed by Google. Only provider totals count unique visitors.
  return {
    period,
    values: values(summary[0]),
    days: filledDays(period, (day) => days.get(day) ?? missing),
  }
}
function publicLabel(raw: string, secret: string) {
  const text = raw.trim()
  return text &&
    !text.includes(secret) &&
    text.length <= 100 &&
    /^[\p{L}\p{N} ._()&+-]+$/u.test(text) &&
    !/^\((not set|direct|none|other)\)$/i.test(text) &&
    !/\d{10}|[a-z0-9_-]{36}/i.test(text)
    ? text
    : null
}
function groupLabel(group: Group, raw: string, secret: string) {
  if (raw.includes(secret)) return null
  if (group === 'page' || group === 'entry')
    return PagePath.max(500).safeParse(raw.split(/[?#]/, 1)[0]).data
  if (group === 'country') return /^[a-z]{2}$/i.test(raw) ? raw.toUpperCase() : null
  if (group === 'language') {
    try {
      return Intl.getCanonicalLocales(raw.replaceAll('_', '-'))[0]
    } catch {
      return null
    }
  }
  if (group === 'referrer') {
    const url = URL.parse(raw)
    if (url)
      return /^https?:$/.test(url.protocol) && !url.username && !url.password
        ? WebsiteDomain.safeParse(url.hostname).data
        : null
    return publicLabel(raw.split(/[/?#]/, 1)[0] ?? '', secret)
  }
  return publicLabel(raw, secret)
}
function domainOf(raw: string) {
  if (!raw || /[\p{Cc}\\@\s]/u.test(raw)) return null
  const parsed = URL.parse(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
  if (!parsed || parsed.username || parsed.password || parsed.port) return null
  return WebsiteDomain.safeParse(parsed.hostname.replace(/\.$/, '')).data ?? null
}
function checkedDomain(raw: string) {
  const domain = WebsiteDomain.safeParse(raw).data
  if (!domain) throw new ProviderError('mismatch')
  return domain
}
function inList(fieldName: string, values: string[]) {
  return { filter: { fieldName, inListFilter: { values } } }
}

export function ga4(accessToken: string, send: Transport) {
  const request: Transport = async (input) => {
    if (!/^[a-z0-9._~+/-]+=*$/i.test(accessToken)) throw new ProviderError('access')
    try {
      return await send({
        ...input,
        headers: { ...input.headers, authorization: 'Bearer ' + accessToken },
      })
    } catch (e) {
      if (e instanceof ProviderError) throw e
      throw new ProviderError('unavailable')
    }
  }
  async function pages<T extends { nextPageToken?: string | undefined }>(
    path: string,
    schema: z.ZodType<T>,
    read: (page: T) => void,
  ) {
    const url = new URL(admin + path)
    url.searchParams.set('pageSize', '200')
    const seen = new Set<string>()
    for (;;) {
      const page = await result(request, { url: url.href, method: 'GET' }, schema)
      read(page)
      const next = page.nextPageToken
      if (!next) return
      if (seen.has(next) || seen.size >= 9) invalid()
      seen.add(next)
      url.searchParams.set('pageToken', next)
    }
  }
  async function streams(id: string, domain: string) {
    const ids = new Set<string>()
    const otherIds = new Set<string>()
    let matched = false
    let anonymous = false
    await pages('/properties/' + id + '/dataStreams', Streams, (page) => {
      for (const stream of page.dataStreams ?? []) {
        if (stream.type && stream.type !== 'WEB_DATA_STREAM') continue
        const name = stream.name?.match(/^properties\/(\d{1,20})\/dataStreams\/(\d{1,20})$/)
        if (stream.name && name?.[1] !== id) continue
        const current = domainOf(stream.webStreamData?.defaultUri ?? '')
        const streamId = name?.[2]
        if (current !== domain) {
          if (streamId) otherIds.add(streamId)
          continue
        }
        matched = true
        if (streamId) ids.add(streamId)
        else anonymous = true
      }
    })
    // Realtime has no hostName filter. Only use IDs exclusively assigned to this host.
    const live = !anonymous && ids.size > 0 && ![...ids].some((id) => otherIds.has(id))
    return { matched, ids: [...ids], live }
  }
  async function sites(website: string): Promise<Destination[]> {
    const domain = checkedDomain(website)
    const names = new Map<string, string>()
    await pages('/accountSummaries', Accounts, (page) => {
      for (const account of page.accountSummaries ?? [])
        for (const item of account.propertySummaries ?? []) {
          const id = item.property.match(/^properties\/(\d{1,20})$/)?.[1]
          if (id) names.set(id, item.displayName ?? '')
          if (names.size > 1000) throw new ProviderError('quota')
        }
    })
    let denied = 0
    const eligible = await batch([...names], 5, async ([id, label]) => {
      try {
        const { matched } = await streams(id, domain)
        return matched
          ? [{ id, name: publicLabel(label, accessToken) ?? domain + ' · ' + id, domain }]
          : []
      } catch (e) {
        if (
          e instanceof ProviderResponse &&
          (e.status === 404 || (e.status === 403 && e.issue === 'access'))
        ) {
          if (e.status === 403) denied++
          return []
        }
        throw e
      }
    })
    if (denied && denied === names.size) throw new ProviderError('access')
    return eligible.flat().sort((a, b) => a.name.localeCompare(b.name))
  }
  async function realtime(id: string, ids: string[], today: AnalyticsValues): Promise<RealTime | null> {
    const metrics = ['activeUsers', 'screenPageViews']
    const body = asJson({
      metrics: metrics.map((name) => ({ name })),
      dimensionFilter: inList('streamId', ids),
      minuteRanges: [
        { name: 'now', startMinutesAgo: 4, endMinutesAgo: 0 },
        { name: 'recent', startMinutesAgo: 29, endMinutesAgo: 0 },
      ],
    })
    const response = await result(
      request,
      { url: data + id + ':runRealtimeReport', method: 'POST', ...body },
      Report,
    )
    const list = rows(response, metrics, ['dateRange'])
    const find = (range: string) => list.find((r) => r.dimensionValues?.some((d) => d.value === range))
    return {
      active: quantity(find('now'), 0),
      last30: quantity(find('recent'), 1),
      today,
      topPage: null,
      latest: [],
    }
  }
  const dateRange = ({ from: startDate, to: endDate }: Window) => ({ startDate, endDate })
  async function summaries(target: string, website: string, { current, previous }: Windows) {
    if (!/^\d{1,20}$/.test(target)) throw new ProviderError('mismatch')
    const domain = checkedDomain(website)
    const { matched, ids, live: canReadLive } = await streams(target, domain)
    if (!matched) throw new ProviderError('mismatch')
    const site = {
      filter: { fieldName: 'hostName', stringFilter: { matchType: 'EXACT', value: domain } },
    }
    const dimensionFilter = ids.length
      ? { andGroup: { expressions: [site, inList('streamId', ids)] } }
      : site

    async function reports(requests: object[], only?: object) {
      const scope = only ? { andGroup: { expressions: [dimensionFilter, only] } } : dimensionFilter
      const body = asJson({
        requests: requests.map((report) => ({ ...report, dimensionFilter: scope })),
      })
      const response = await result(
        request,
        { url: data + target + ':batchRunReports', method: 'POST', ...body },
        Reports,
      )
      if (response.reports.length !== requests.length) invalid()
      return response.reports
    }
    const metrics = totals.map((name) => ({ name }))
    const summary = await reports(
      [current, previous].flatMap((period) => {
        const query = { dateRanges: [dateRange(period)], metrics }
        return [query, { ...query, dimensions: [{ name: 'date' }], limit: String(windowLength(period)) }]
      }),
    )
    const a = series(current, summary[0], summary[1]),
      b = series(previous, summary[2], summary[3])
    return { current: a, previous: b, canReadLive, ids, reports }
  }
  async function history(target: string, website: string, windows: Windows) {
    const { current, previous, reports } = await summaries(target, website, windows)
    const ai = await optionalAiVisits(async () => {
      const metrics = [{ name: 'sessions' }]
      const orderBys = [{ metric: { metricName: 'sessions' }, desc: true }]
      const requests = (['sessionSource', 'landingPage'] as const).flatMap((name) =>
        [windows.current, windows.previous].map((period) => ({
          dateRanges: [dateRange(period)],
          dimensions: [{ name }],
          metrics,
          orderBys,
          limit: String(aiRowLimit),
        })),
      )
      const daily = {
        dateRanges: [dateRange(windows.current)],
        dimensions: [{ name: 'date' }],
        metrics,
        limit: String(windowLength(windows.current)),
      }
      // Lists compare without regard to case unless asked otherwise.
      const answer = await reports([daily, ...requests], inList('sessionSource', aiSources))
      const read = (index: number, dimension: string): AiReading['sources'] =>
        rows(answer[index], ['sessions'], [dimension]).map((row) => [
          row.dimensionValues?.[0]?.value,
          quantity(row, 0),
        ])
      const reading = (index: number) => ({
        sources: read(index, 'sessionSource'),
        pages: read(index + 2, 'landingPage'),
      })
      return aiVisits(
        'visits',
        aiDays(
          windows.current,
          read(0, 'date').map(([day, n]) => [
            String(day).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
            n ?? 0,
          ]),
        ),
        reading(1),
        reading(2),
        (raw) => groupLabel('entry', raw, accessToken),
      )
    })
    return { kind: 'traffic' as const, current, previous, ai }
  }
  async function report(target: string, website: string, now: number): Promise<TrafficReport> {
    const { current, previous } = dashboardWindows(lastDay(now), 30)
    const {
      current: a,
      previous: b,
      canReadLive,
      ids,
      reports,
    } = await summaries(target, website, { current, previous })
    const groups: Rankings = {}
    const keys = Object.keys(dimensions) as Group[]
    // Name both ranges so each ranked row carries the period it belongs to even if Google reorders it.
    for (let i = 0; i < keys.length; i += 5) {
      const subset = keys.slice(i, i + 5)
      const reportsByGroup = await reports(
        subset.map((group) => ({
          dateRanges: [
            { ...dateRange(current), name: 'current' },
            { ...dateRange(previous), name: 'previous' },
          ],
          dimensions: [{ name: dimensions[group] }],
          metrics: [{ name: 'totalUsers' }],
          orderBys: [{ metric: { metricName: 'totalUsers' }, desc: true }],
          limit: '200',
        })),
      )
      subset.forEach((key, index) => {
        const entries = new Map<string, number>(),
          before = new Map<string, number>()
        for (const row of rows(reportsByGroup[index], ['totalUsers'], [dimensions[key], 'dateRange'])) {
          const label = groupLabel(key, row.dimensionValues?.[0]?.value ?? '', accessToken)
          const range = row.dimensionValues?.[1]?.value
          const count = quantity(row, 0)
          if (!label || count === null) continue
          if (range !== 'current' && range !== 'previous') invalid()
          const group = range === 'current' ? entries : before
          // Collapsed query variants can overlap. They must never be added as unique users.
          if (group.has(label)) continue
          group.set(label, count)
        }
        groups[key] = ranking(entries, before, a.values.visitors ?? 0)
      })
    }
    // The running day is no part of the report. Its own tile reads it separately.
    const day = dayName(now)
    const running = {
      dateRanges: [dateRange({ from: day, to: day })],
      metrics: totals.map((name) => ({ name })),
    }
    const live = canReadLive
      ? await reports([running])
          .then(([total]) => realtime(target, ids, values(rows(total, totals)[0])))
          .catch(() => null)
      : null
    return {
      kind: 'traffic',
      current: a,
      previous: b,
      groups,
      groupMetric: 'visitors',
      live,
      vitals: null,
    }
  }
  return { sites, report, history }
}
