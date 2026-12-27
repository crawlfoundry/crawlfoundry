import { z } from 'zod'
import { Day, type Window } from '@crawlfoundry/contracts/analytics'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import type {
  AnalyticsValues,
  Goals,
  Rankings,
  RealTime,
  TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { Destination } from '@crawlfoundry/contracts/sources'
import type { GoalChoice } from '@crawlfoundry/contracts/visitor-goals'
import { ProviderError } from '../sources.ts'
import { aiDays, aiRowLimit, aiSources, aiVisits, optional, type AiReading } from './ai-visits.ts'
import { keyEventPage, readCourse, type KeyEventPage } from './ga4-course.ts'
import { asJson, ProviderResponse, result, type Transport } from './provider-http.ts'
import {
  batch,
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
  metadata: z
    .object({
      currencyCode: z.string().optional(),
      subjectToThresholding: z.boolean().nullish().catch(null),
    })
    .nullish(),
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
  // Every property this sign-in may read, by its number.
  async function properties() {
    const names = new Map<string, string>()
    await pages('/accountSummaries', Accounts, (page) => {
      for (const account of page.accountSummaries ?? [])
        for (const item of account.propertySummaries ?? []) {
          const id = item.property.match(/^properties\/(\d{1,20})$/)?.[1]
          if (id) names.set(id, item.displayName ?? '')
          if (names.size > 1000) throw new ProviderError('quota')
        }
    })
    return names
  }
  async function sites(website: string): Promise<Destination[]> {
    const domain = checkedDomain(website)
    const names = await properties()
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

    const thresholds: (boolean | null | undefined)[] = []
    function quality() {
      if (thresholds.includes(true)) return { subjectToThresholding: true }
      return thresholds.every((flag) => flag === false) ? { subjectToThresholding: false } : {}
    }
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
      for (const report of response.reports) thresholds.push(report.metadata?.subjectToThresholding)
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
    return { current: a, previous: b, canReadLive, ids, reports, quality, scope: dimensionFilter }
  }
  // The events marked as key events. Null when the list is not readable: some properties
  // allow their reports only.
  async function keyEvents(target: string) {
    const found = new Map<string, { once: boolean }>()
    try {
      await pages('/properties/' + target + '/keyEvents', keyEventPage, (page: KeyEventPage) => {
        for (const { eventName, countingMethod } of page.keyEvents ?? [])
          found.set(eventName, { once: countingMethod === 'ONCE_PER_SESSION' })
      })
    } catch (error) {
      if (error instanceof ProviderResponse && error.status < 500 && error.status !== 429) return null
      throw error
    }
    return found
  }
  type Reports = Awaited<ReturnType<typeof summaries>>['reports']
  const named = ({ current, previous }: Windows) => [
    { ...dateRange(current), name: 'current' },
    { ...dateRange(previous), name: 'previous' },
  ]
  // Which visits reached a goal, bought something or searched. Without key events or a shop
  // the values are zero, only a failed read is unknown.
  async function readGoals(windows: Windows, reports: Reports): Promise<Goals> {
    const list = (
      dimensions: string[],
      metrics: string[],
      limit: number,
      dateRanges: object[] = [dateRange(windows.current)],
    ) => ({
      dateRanges,
      dimensions: dimensions.map((name) => ({ name })),
      metrics: metrics.map((name) => ({ name })),
      orderBys: [{ metric: { metricName: metrics[0] }, desc: true }],
      limit: String(limit),
    })
    const sums = ['keyEvents', 'ecommercePurchases', 'purchaseRevenue']
    const visits = ['sessions', 'keyEvents']
    const channel = 'sessionDefaultChannelGroup'
    const [total, events, channels, entries, pairs] = await reports([
      { dateRanges: named(windows), metrics: sums.map((name) => ({ name })) },
      list(['eventName'], ['keyEvents'], 200, named(windows)),
      list([channel], visits, 50),
      list(['landingPage'], visits, 200),
      list(['landingPage', channel], ['sessions'], 500),
    ])
    const [searches] = await reports([list(['searchTerm'], ['eventCount'], 100)])
    const totals = new Map(
      rows(total, sums, ['dateRange']).map((row) => [row.dimensionValues?.[0]?.value, row]),
    )
    const both = (index: number) => ({
      value: quantity(totals.get('current'), index, false) ?? 0,
      before: quantity(totals.get('previous'), index, false) ?? 0,
    })
    // Variants of one address differ only behind the path. A visit has one first page.
    function summed(entries: { key: string | null | undefined; visits: number; events: number }[]) {
      const found = new Map<string, { visits: number; events: number }>()
      for (const { key, visits, events } of entries) {
        if (!key) continue
        const known = found.get(key)
        found.set(key, {
          visits: visits + (known?.visits ?? 0),
          events: events + (known?.events ?? 0),
        })
      }
      return [...found]
    }
    const label = (row: Row, group: 'entry' | 'channel', at = 0) =>
      groupLabel(group, row.dimensionValues?.[at]?.value ?? '', accessToken)
    const visited = (report: Report | undefined, group: 'entry' | 'channel', dimension: string) =>
      summed(
        rows(report, visits, [dimension]).map((row) => ({
          key: label(row, group),
          visits: quantity(row, 0) ?? 0,
          events: quantity(row, 1, false) ?? 0,
        })),
      )
    const byEvent = new Map<string, { value: number; before: number }>()
    for (const row of rows(events, ['keyEvents'], ['eventName', 'dateRange'])) {
      const name = publicLabel(row.dimensionValues?.[0]?.value ?? '', accessToken)
      const count = quantity(row, 0, false)
      if (!name || !count) continue
      const entry = byEvent.get(name) ?? { value: 0, before: 0 }
      entry[row.dimensionValues?.[1]?.value === 'current' ? 'value' : 'before'] = count
      byEvent.set(name, entry)
    }
    const currency = total?.metadata?.currencyCode
    return {
      events: both(0),
      purchases: both(1),
      revenue: currency && /^[A-Z]{3}$/.test(currency) ? { currency, ...both(2) } : null,
      byEvent: [...byEvent]
        .map(([name, counts]) => ({ name, ...counts }))
        .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
        .slice(0, 100),
      channels: visited(channels, 'channel', channel).map(([name, counts]) => ({ name, ...counts })),
      entries: visited(entries, 'entry', 'landingPage').map(([path, counts]) => ({ path, ...counts })),
      entryChannels: summed(
        rows(pairs, ['sessions'], ['landingPage', channel]).map((row) => {
          const [path, name] = [label(row, 'entry'), label(row, 'channel', 1)]
          return {
            key: path && name ? path + '\n' + name : null,
            visits: quantity(row, 0) ?? 0,
            events: 0,
          }
        }),
      ).map(([key, { visits }]) => {
        const [path = '', name = ''] = key.split('\n')
        return { path, channel: name, visits }
      }),
      searches: rows(searches, ['eventCount'], ['searchTerm']).flatMap((row) => {
        const term = publicLabel(row.dimensionValues?.[0]?.value ?? '', accessToken)
        const count = quantity(row, 0)
        return term && count ? [{ term, count }] : []
      }),
    }
  }
  async function breakdown(windows: Windows, reports: Reports, visitors: number | null) {
    const groups: Rankings = {}
    const keys = Object.keys(dimensions) as Group[]
    // Name both ranges so each ranked row carries the period it belongs to even if Google reorders it.
    for (let i = 0; i < keys.length; i += 5) {
      const subset = keys.slice(i, i + 5)
      const reportsByGroup = await reports(
        subset.map((group) => ({
          dateRanges: named(windows),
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
        groups[key] = ranking(entries, before, visitors ?? 0)
      })
    }
    return { groups, goals: await optional(() => readGoals(windows, reports)) }
  }
  async function history(target: string, website: string, windows: Windows, choice?: GoalChoice) {
    const { current, previous, reports, scope, quality } = await summaries(target, website, windows)
    const ai = await optional(async () => {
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
    const parts = await optional(() => breakdown(windows, reports, current.values.visitors))
    const course = choice && {
      definition: choice.definition,
      reading: await optional(() =>
        readCourse(
          {
            send: request,
            // Without indentation an answer is half as long.
            url: data + target + ':batchRunReports?prettyPrint=false',
            scope,
            marked: () => keyEvents(target),
            label: {
              name: (raw) => publicLabel(raw, accessToken),
              path: (raw) => groupLabel('entry', raw, accessToken),
            },
          },
          windows,
          choice,
        ),
      ),
    }
    return {
      kind: 'traffic' as const,
      ...quality(),
      current,
      previous,
      ai,
      ...(course && { course }),
      // A saved period has room for half a megabyte, mostly taken by very long addresses.
      ...(parts &&
        Buffer.byteLength(JSON.stringify(parts)) < 300_000 && {
          breakdown: { ...parts, groupMetric: 'visitors' as const },
        }),
    }
  }
  async function report(target: string, website: string, now: number): Promise<TrafficReport> {
    const { current, previous } = dashboardWindows(lastDay(now), 30)
    const {
      current: a,
      previous: b,
      canReadLive,
      ids,
      reports,
      quality,
    } = await summaries(target, website, { current, previous })
    const { groups, goals } = await breakdown({ current, previous }, reports, a.values.visitors)
    const limits = quality()
    // The running day is no part of the report. Its own tile reads it separately.
    const running = {
      dateRanges: [{ startDate: 'today', endDate: 'today' }],
      metrics: totals.map((name) => ({ name })),
    }
    const live = canReadLive
      ? await reports([running])
          .then(([total]) => realtime(target, ids, values(rows(total, totals)[0])))
          .catch(() => null)
      : null
    return {
      kind: 'traffic',
      ...limits,
      current: a,
      previous: b,
      groups,
      groupMetric: 'visitors',
      goals,
      live,
      vitals: null,
    }
  }
  return { properties, sites, report, history }
}
