import { z } from 'zod'
import { impactDays } from '@crawlfoundry/contracts/agents'
import {
  Day,
  Property,
  SearchValue,
  Window,
  pacificDay,
  searchSummary,
  type SearchRowDimension,
  type SearchRowSpan,
} from '@crawlfoundry/contracts/analytics'
import { shortText } from '@crawlfoundry/contracts/documents'
import { Inspection, Inspect, propertyReach, publicInspectionPage } from '@crawlfoundry/contracts/google'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { shiftDay, windowEnding, yearLimit } from '@crawlfoundry/contracts/monitoring'
import type {
  GoogleReport,
  DashboardSpan,
  PeriodSeries,
  SearchDailyGroup,
  SearchGroup,
  SearchSection,
  SearchResult,
  Sitemap,
} from '@crawlfoundry/contracts/monitoring'
import type { Destination, SourceFailure } from '@crawlfoundry/contracts/sources'
import {
  impactReading,
  pageExpressions,
  yearShift,
  type ImpactRequest,
  type SearchDays,
} from '../impact-reading.ts'
import { ProviderError, problem } from '../sources.ts'
import { result, asJson, type Transport } from './provider-http.ts'
import { batch, dayName, dayMs, dashboardWindows, lastDay } from './periods.ts'
import { googleAi, optionalSearchFailure } from './search-ai.ts'
import { searchAiStart, type SearchAiDays } from '@crawlfoundry/contracts/monitoring'
import { inspected } from './search-console-inspection.ts'
import { collectTermDays, termDayCount, termRowLimit, type TermRequest } from './search-console-terms.ts'

export const SEARCH_ROW_PAGE_LIMIT = 25_000
export const SEARCH_ROW_MAX_ROWS = 50_000
export const SEARCH_ROW_BATCH_SIZE = 2_500
// More days than Search Console keeps.
const dailyLimit = 1000

export type StreamedSearchRow = {
  key: string
  page?: string
  clicks: number
  impressions: number
  position: number | null
}

export type SearchRowSink = {
  onCurrentBatch: (dimension: SearchRowDimension, rows: StreamedSearchRow[]) => Promise<void>
  onPreviousBatch?: (dimension: SearchRowDimension, rows: StreamedSearchRow[]) => Promise<void>
}

const api = 'https://www.googleapis.com/webmasters/v3/sites'
const inspection = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'
const Sites = z.object({
  error: z.never().optional(),
  siteEntry: z
    .array(z.object({ siteUrl: z.string(), permissionLevel: z.string() }))
    .max(5000)
    .optional(),
})
const Results = z.object({
  rows: z
    .array(
      z.object({
        keys: z.array(z.string()).max(2).optional(),
        clicks: z.number(),
        impressions: z.number(),
        position: z.number().nonnegative().nullish(),
      }),
    )
    .max(SEARCH_ROW_PAGE_LIMIT)
    .optional(),
  responseAggregationType: z.literal('byPage').optional(),
  error: z.never().optional(),
})
// Sitemap counts are int64 strings on the wire. An omitted count is not evidence of zero.
const count = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.int().nonnegative())
  .nullish()
const mapIndex = z.object({
  sitemap: z
    .array(
      z.object({
        path: z.string(),
        lastSubmitted: z.string().optional(),
        lastDownloaded: z.string().optional(),
        isPending: z.boolean().nullish(),
        errors: count,
        warnings: count,
        contents: z.array(z.object({ type: z.string(), submitted: count })).optional(),
      }),
    )
    .optional(),
  error: z.never().optional(),
})
const timestamp = z.union([z.iso.datetime({ offset: true }), z.iso.date()])
function time(v?: string) {
  const ms = v && timestamp.safeParse(v).success ? Date.parse(v) : null
  return ms && ms > 0 ? ms : null
}
function checkedDomain(raw: string) {
  const domain = WebsiteDomain.safeParse(raw).data
  if (!domain) throw new ProviderError('mismatch')
  return domain
}
function match(property: string, domain: string) {
  return propertyReach(property, domain) !== null
}
function page(raw: string | undefined, domain: string, target: string, secret: string) {
  if (!raw || raw.includes(secret)) return null
  const normalized = publicInspectionPage(raw, domain, target)
  if (!normalized || normalized.includes(secret)) return null
  const url = new URL(normalized)
  if (decodeURIComponent(url.pathname).includes(secret)) return null
  return url.href
}
// A domain grant can span other workspaces. Constrain even totals and query rows at Google.
function siteFilter(target: string, domain: string) {
  const expression = target.startsWith('sc-domain:')
    ? '^https?://' + domain.replaceAll('.', '\\.') + '/'
    : '^' + target.replaceAll('.', '\\.')
  return { dimension: 'page', operator: 'includingRegex', expression }
}
function safeText(value: string | undefined, secret: string, length: number) {
  const text = shortText(length).safeParse(value).data
  if (
    !text ||
    text.includes(secret) ||
    /@|%40|https?:\/\/|[?&][^\s=]+=|(?:\d[ ().-]?){10}|[\da-z_-]{40}|[\p{Cf}]/iu.test(text)
  )
    return null
  return text
}
// Search Console delivers final days about three days late, in Pacific days.
const finalDay = (now: number) => dayName(Date.parse(pacificDay(now)) - 3 * dayMs)
// A report ends yesterday like every other source. Days after the final day are
// not delivered yet: the requests end there and the previous window is read over
// the same number of days, so both stay comparable.
function deliveredPart(window: Window, current: Window, through: string): Window {
  if (through >= current.to) return window
  const days = (Date.parse(through) - Date.parse(current.from)) / dayMs
  return { from: window.from, to: dayName(Date.parse(window.from) + days * dayMs) }
}
const measured = ({ period, availableTo }: { period: Window; availableTo?: string | undefined }) =>
  availableTo ? { from: period.from, to: availableTo } : period
// Google keeps 16 calendar months. That is its own limit, not a period of ours.
function historyStart(now: number) {
  const end = new Date(Date.parse(pacificDay(now)) + dayMs)
  const month = end.getUTCMonth() - 16
  const last = new Date(Date.UTC(end.getUTCFullYear(), month + 1, 0)).getUTCDate()
  return dayName(Date.UTC(end.getUTCFullYear(), month, Math.min(last, end.getUTCDate())))
}
export function searchRowWindows(
  span: SearchRowSpan,
  now: number,
  compare: 'previous' | 'year' = 'previous',
) {
  if (compare === 'year' && span > yearLimit) throw new ProviderError('invalid')
  const { current, previous } = windowEnding(Date.parse(lastDay(now)), span, compare)
  const earliest = historyStart(now)
  const clipped = current.from < earliest
  const prior = span >= 365 || previous.from < earliest ? null : previous
  const through = finalDay(now)
  return {
    period: current,
    previous: prior,
    clipped,
    delivered: {
      period: { ...deliveredPart(current, current, through), ...(clipped && { from: earliest }) },
      previous: prior && deliveredPart(prior, current, through),
    },
  }
}
function metrics(row: NonNullable<z.infer<typeof Results>['rows']>[number], feed = false) {
  const measured = SearchValue.safeParse({
    clicks: row.clicks,
    impressions: row.impressions,
    position: row.impressions && !feed ? (row.position ?? null) : null,
  })
  if (!measured.success) throw new ProviderError('invalid')
  return measured.data
}
export function searchConsole(accessToken: string, send: Transport) {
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
  async function owner(target: string, domain: string) {
    const host = checkedDomain(domain)
    if (
      !Property.safeParse(target).success ||
      !match(target, host) ||
      (!target.startsWith('sc-domain:') && target !== 'https://' + host + '/')
    )
      return false
    const found = await result(request, { url: api, method: 'GET' }, Sites)
    return (
      found.siteEntry?.some((row) => row.siteUrl === target && row.permissionLevel === 'siteOwner') ??
      false
    )
  }
  async function sites(website: string) {
    const domain = checkedDomain(website)
    const found = await result(request, { url: api, method: 'GET' }, Sites)
    const items = new Map<string, Destination>()
    for (const entry of found.siteEntry ?? []) {
      if (!['siteOwner', 'siteFullUser', 'siteRestrictedUser'].includes(entry.permissionLevel)) continue
      const target = Property.safeParse(entry.siteUrl)
      if (!target.success || !match(target.data, domain) || target.data.includes(accessToken)) continue
      if (
        !target.data.startsWith('sc-domain:') &&
        (!target.data.endsWith('/') || !page(entry.siteUrl, domain, target.data, accessToken))
      )
        continue
      items.set(target.data, { id: target.data, name: target.data, domain })
      if (items.size > 1000) throw new ProviderError('quota')
    }
    return [...items.values()]
  }
  async function ensure(target: string, domain: string) {
    if (
      !Property.safeParse(target).success ||
      !match(target, domain) ||
      !(await sites(domain)).some((d) => d.id === target)
    )
      throw new ProviderError('mismatch')
  }
  async function readSitemaps(target: string, domain: string) {
    const response = await result(
      request,
      { url: api + '/' + encodeURIComponent(target) + '/sitemaps', method: 'GET' },
      mapIndex,
    )
    const items = new Map<string, Sitemap>()
    for (const m of response.sitemap ?? []) {
      const path = page(m.path, domain, target, accessToken)
      if (!path || items.has(path)) continue
      items.set(path, {
        path,
        submittedAt: time(m.lastSubmitted),
        downloadedAt: time(m.lastDownloaded),
        pending: m.isPending ?? null,
        errors: m.errors ?? null,
        warnings: m.warnings ?? null,
        pages: m.contents?.find((c) => c.type === 'web')?.submitted ?? null,
      })
      if (items.size === 100) break
    }
    return [...items.values()]
  }
  async function maps(target: string, website: string) {
    const domain = checkedDomain(website)
    await ensure(target, domain)
    return readSitemaps(target, domain)
  }
  async function inspectUrl(
    target: string,
    domain: string,
    url: string,
    language: Inspect['language'],
  ): Promise<Inspection> {
    const scoped = (raw?: string) => page(raw, domain, target, accessToken)
    const body = asJson({
      inspectionUrl: url,
      siteUrl: target,
      languageCode: language === 'de' ? 'de-DE' : 'en-US',
    })
    const { inspectionResult: r } = await result(
      request,
      { url: inspection, method: 'POST', ...body },
      inspected,
    )
    const status = r.indexStatusResult ?? {}
    const list = (items: string[] | undefined) =>
      [...new Set((items ?? []).flatMap((value) => scoped(value) ?? []))].slice(0, 10)
    const richIssues: NonNullable<Inspection['richIssues']> = []
    for (const group of r.richResultsResult?.detectedItems ?? []) {
      const category = safeText(group.richResultType, accessToken, 100)
      if (!category) continue
      for (const item of group.items ?? []) {
        for (const issue of item.issues ?? []) {
          const message = safeText(issue.issueMessage, accessToken, 300)
          if (
            richIssues.length < 30 &&
            message &&
            (issue.severity === 'ERROR' || issue.severity === 'WARNING')
          ) {
            richIssues.push({
              category,
              item: safeText(item.name, accessToken, 160),
              severity: issue.severity,
              message,
            })
          }
        }
      }
    }
    return Inspection.parse({
      ...(richIssues.length ? { richIssues } : {}),
      url,
      verdict: status.verdict ?? null,
      coverage: safeText(status.coverageState, accessToken, 300),
      robots: status.robotsTxtState ?? null,
      indexing: status.indexingState ?? null,
      fetch: status.pageFetchState ?? null,
      crawledAt: time(status.lastCrawlTime),
      googleCanonical: scoped(status.googleCanonical),
      userCanonical: scoped(status.userCanonical),
      richResults: r.richResultsResult?.verdict ?? null,
      amp: r.ampResult?.verdict ?? null,
      referring: list(status.referringUrls),
      sitemaps: list(status.sitemap),
    })
  }
  async function inspect(target: string, website: string, input: Inspect) {
    const domain = checkedDomain(website)
    const checked = Inspect.safeParse(input)
    if (!checked.success || !Property.safeParse(target).success) throw new ProviderError('invalid')
    const urls = checked.data.paths.map((raw) => {
      const url = page(raw, domain, target, accessToken)
      if (!url) throw new ProviderError('mismatch')
      return url
    })
    if (new Set(urls).size !== urls.length) throw new ProviderError('invalid')
    await ensure(target, domain)
    return batch(urls, 2, (url) => inspectUrl(target, domain, url, checked.data.language))
  }
  // The watch of the index: a failed address never costs the answers of the others. A used-up
  // quota or a lost login ends the batch, the rest stays undefined.
  async function inspectEach(target: string, website: string, urls: readonly string[]) {
    const domain = checkedDomain(website)
    await ensure(target, domain)
    let stopped = false
    const answers = Array.from<Inspection | SourceFailure>({ length: urls.length })
    await batch([...urls.keys()], 3, async (i) => {
      if (stopped) return
      const url = page(urls[i], domain, target, accessToken)
      try {
        if (!url) throw new ProviderError('invalid')
        answers[i] = await inspectUrl(target, domain, url, 'en')
      } catch (error) {
        const issue = problem(error)
        stopped ||= issue === 'quota' || issue === 'access'
        answers[i] = issue
      }
    })
    return answers
  }
  // Clicks and impressions per page of the last 28 final days, without queries. Google splits a
  // page by protocol and by jump marks, here both belong to the page.
  async function pageClicks(target: string, website: string, now: number) {
    const domain = checkedDomain(website)
    await ensure(target, domain)
    const to = finalDay(now)
    const pages = new Map<string, { clicks: number; impressions: number }>()
    // An answer may hold 4 MiB, so 25,000 rows at once would not fit.
    const rowLimit = 5000
    let complete = false
    for (let startRow = 0; startRow < SEARCH_ROW_MAX_ROWS && !complete; startRow += rowLimit) {
      const { rows = [] } = await result(
        request,
        {
          url: api + '/' + encodeURIComponent(target) + '/searchAnalytics/query',
          method: 'POST',
          ...asJson({
            startDate: shiftDay(to, -27),
            endDate: to,
            type: 'web',
            dataState: 'final',
            rowLimit,
            ...(startRow && { startRow }),
            dimensions: ['page'],
            dimensionFilterGroups: [{ filters: [siteFilter(target, domain)] }],
          }),
        },
        Results,
      )
      for (const row of rows) {
        const url = page(row.keys?.[0]?.split('#')[0], domain, target, accessToken)
        if (!url) continue
        const { clicks, impressions } = metrics(row)
        const path = new URL(url).pathname
        const known = pages.get(path)
        pages.set(path, {
          clicks: clicks + (known?.clicks ?? 0),
          impressions: impressions + (known?.impressions ?? 0),
        })
      }
      complete = rows.length < rowLimit
    }
    return { pages, complete }
  }
  async function termDays(target: string, website: string, input: TermRequest, now: number) {
    const domain = checkedDomain(website)
    await ensure(target, domain)
    const url = api + '/' + encodeURIComponent(target) + '/searchAnalytics/query'
    const [earliest, first] = [historyStart(now), shiftDay(input.through, 1 - termDayCount)]
    const from = first < earliest ? earliest : first
    const to = input.through < finalDay(now) ? input.through : finalDay(now)
    if (to < from) throw new ProviderError('empty')
    const site = siteFilter(target, domain)
    return collectTermDays({ from, to }, input.terms, async (expression, startRow) => {
      const chosen = { dimension: 'query', operator: 'includingRegex', expression }
      const body = asJson({
        ...{ startDate: from, endDate: to, type: 'web', dataState: 'final', rowLimit: termRowLimit },
        ...(startRow && { startRow }),
        dimensions: ['date', 'query'],
        dimensionFilterGroups: [{ filters: [site, chosen] }],
      })
      const { rows = [] } = await result(request, { url, method: 'POST', ...body }, Results)
      return rows.map((row) => ({ keys: row.keys, ...metrics(row) }))
    })
  }
  type Match = { page?: string | undefined; query?: string | undefined }
  async function measurements(
    target: string,
    website: string,
    mode: 'report' | 'history',
    match?: Match,
  ) {
    const domain = checkedDomain(website)
    await ensure(target, domain)
    const url = api + '/' + encodeURIComponent(target) + '/searchAnalytics/query'
    const filters = [siteFilter(target, domain)]
    if (match?.page) {
      if (page(match.page, domain, target, accessToken) !== match.page)
        throw new ProviderError('mismatch')
      filters.push({ dimension: 'page', operator: 'equals', expression: match.page })
    }
    if (match?.query) {
      if (safeText(match.query, accessToken, 1024) !== match.query) throw new ProviderError('mismatch')
      filters.push({ dimension: 'query', operator: 'equals', expression: match.query })
    }
    const limited = new Set<SearchSection>()
    const unavailable = new Set<SearchSection>()
    // Optional reports may be unsupported or temporarily unavailable. Never
    // downgrade revocation, quota failures or malformed responses to empty rows.
    async function optional<T>(section: SearchSection, load: () => Promise<T>) {
      try {
        return await load()
      } catch (e) {
        optionalSearchFailure(e)
        unavailable.add(section)
        return null
      }
    }
    const query = async (range: Window, dimension?: string, type = 'web') => {
      const dimensions = dimension === 'queryPage' ? ['query', 'page'] : dimension ? [dimension] : []
      const paged = dimension === 'queryPage' || dimension === 'query' || dimension === 'page'
      // Saved periods take just the first page of each ranking.
      const pages = paged && mode === 'report' ? 5 : 1
      const rowLimit = paged
        ? mode === 'history'
          ? 300
          : dimension === 'queryPage'
            ? 500
            : 1000
        : dimension === 'date'
          ? 1 + (Date.parse(range.to) - Date.parse(range.from)) / dayMs
          : dimension
            ? 250
            : 1
      const rows: NonNullable<z.infer<typeof Results>['rows']> = []
      for (let index = 0; index < pages; index++) {
        const input = asJson({
          startDate: range.from,
          endDate: range.to,
          type,
          dataState: 'final',
          rowLimit,
          ...(index ? { startRow: index * rowLimit } : {}),
          dimensions,
          dimensionFilterGroups: [{ filters }],
        })
        const fetchPage = () => result(request, { url, method: 'POST', ...input }, Results)
        const response = paged && index > 0 ? await optional(dimension, fetchPage) : await fetchPage()
        if (!response) {
          if (paged) limited.add(dimension)
          break
        }
        const pageRows = response.rows ?? []
        if (
          pageRows.length > rowLimit ||
          pageRows.some((r) => (r.keys?.length ?? 0) !== dimensions.length)
        )
          throw new ProviderError('invalid')
        rows.push(...pageRows)
        if (pageRows.length < rowLimit) break
        if (paged && index + 1 === pages) limited.add(dimension)
      }
      return rows
    }
    // One dimension for every day of the range, in a single response. Shares
    // over time are an addition: a failed or cut response leaves them out.
    const dayLimit = 25000
    const byDay = async (range: Window, dimension: SearchDailyGroup) => {
      try {
        const input = asJson({
          startDate: range.from,
          endDate: range.to,
          type: 'web',
          dataState: 'final',
          rowLimit: dayLimit,
          dimensions: ['date', dimension],
          dimensionFilterGroups: [{ filters }],
        })
        const rows = (await result(request, { url, method: 'POST', ...input }, Results)).rows ?? []
        if (rows.length >= dayLimit || rows.some((row) => row.keys?.length !== 2)) return null
        return rows
      } catch (e) {
        optionalSearchFailure(e)
        return null
      }
    }
    const detail = Boolean(match?.page || match?.query)
    const series = async (range: Window) => {
      const [total] = await query(range)
      if (!total) return null
      const dates = detail
        ? await query(range, 'date')
        : ((await optional('date', () => query(range, 'date'))) ?? [])
      const seen = new Set<string>()
      const days = dates
        .map((row) => {
          const date = Day.safeParse(row.keys?.[0]).data
          if (!date || date < range.from || date > range.to || seen.has(date))
            throw new ProviderError('invalid')
          seen.add(date)
          return { date, ...metrics(row) }
        })
        .sort((a, b) => a.date.localeCompare(b.date))
      return { period: range, values: metrics(total), days }
    }
    async function periods(current: Window, previous: Window | null, through: string) {
      if (through < current.from) throw new ProviderError('empty')
      const read = async (window: Window) => {
        const part = deliveredPart(window, current, through)
        const data = await series(part)
        return data && part.to < window.to ? { ...data, period: window, availableTo: part.to } : data
      }
      const a = await read(current)
      if (!a) throw new ProviderError('empty')
      const b = !previous
        ? null
        : detail
          ? await read(previous)
          : await optional('previous', () => read(previous))
      return { current: a, previous: b }
    }
    return { query, byDay, periods, detail, domain, optional, limited, unavailable, url }
  }

  async function history(
    target: string,
    website: string,
    through: string,
    span: DashboardSpan,
    now: number,
    match?: Match,
  ): Promise<PeriodSeries> {
    const windows = dashboardWindows(through, span)
    const earliest = historyStart(now)
    if (through < earliest) throw new ProviderError('empty')
    const source = await measurements(target, website, 'history', match)
    const clipped = windows.current.from < earliest
    // Search Console has a limited historical horizon. Never compare a
    // complete year with a preceding period that cannot be fully supplied.
    const data = await source.periods(
      clipped ? { from: earliest, to: through } : windows.current,
      span >= 365 || windows.previous.from < earliest ? null : windows.previous,
      through < finalDay(now) ? through : finalDay(now),
    )
    const current = clipped
      ? { ...data.current, period: windows.current, availableFrom: earliest }
      : data.current
    return {
      kind: 'search',
      current,
      previous: data.previous,
      ...(source.detail ? {} : { breakdown: await sections(target, source, data) }),
    }
  }

  async function report(
    target: string,
    website: string,
    now: number,
    saved: SearchAiDays = [],
  ): Promise<GoogleReport> {
    const source = await measurements(target, website, 'report')
    const { current, previous } = dashboardWindows(lastDay(now), 30)
    const data = await source.periods(current, previous, finalDay(now))
    const breakdown = await sections(
      target,
      source,
      data,
      deliveredPart(previous, current, finalDay(now)),
    )
    const sitemaps = await readSitemaps(target, source.domain).catch(() => null)
    const to = finalDay(now)
    const searchAi =
      to < searchAiStart
        ? undefined
        : await googleAi(request, source.url, siteFilter(target, source.domain)).report(
            to,
            historyStart(now),
            saved,
            (raw) => page(raw, source.domain, target, accessToken),
          )
    return { kind: 'search', ...data, ...breakdown, sitemaps, ...(searchAi && { searchAi }) }
  }

  async function sections(
    target: string,
    { query, byDay, domain, optional, limited, unavailable }: Awaited<ReturnType<typeof measurements>>,
    { current: a, previous: b }: Pick<GoogleReport, 'current' | 'previous'>,
    previousTypeWindow = b ? measured(b) : undefined,
  ): Promise<Omit<GoogleReport, 'kind' | 'current' | 'previous' | 'sitemaps'>> {
    const current = measured(a)
    const groups: GoogleReport['groups'] = {}
    const gone: NonNullable<GoogleReport['gone']> = {}
    const breakdown = async (range: Window, group: Exclude<SearchGroup, 'type'>) => {
      const rows = await query(range, group === 'appearance' ? 'searchAppearance' : group)
      const result = new Map<string, SearchValue>()
      for (const row of rows) {
        const key = row.keys?.[0]
        const name =
          group === 'page' ? page(key, domain, target, accessToken) : safeText(key, accessToken, 1024)
        if (
          !name ||
          (group === 'country' && !/^[a-z]{3}$/i.test(name)) ||
          (group === 'device' && !/^(?:DESKTOP|MOBILE|TABLET)$/.test(name)) ||
          (group === 'appearance' && !/^[A-Z][A-Z0-9_]*$/.test(name))
        )
          continue
        if (result.has(name)) throw new ProviderError('invalid')
        result.set(name, metrics(row))
      }
      return result
    }
    await batch(['query', 'page', 'country', 'device', 'appearance'] as const, 2, async (group) => {
      const rows = await optional(group, () => breakdown(current, group))
      if (!rows) return
      const prior = b && rows.size ? await optional(group, () => breakdown(measured(b), group)) : null
      if (prior && (group === 'query' || group === 'page') && !limited.has(group)) {
        gone[group] = [...prior]
          .filter(([name, value]) => value.clicks > 0 && !rows.has(name))
          .sort(([, a], [, b]) => b.clicks - a.clicks)
          .slice(0, 500)
          .map(([name, value]) => ({ name, ...value }))
      }
      groups[group] = [...rows].map(([name, value]) => ({
        name,
        ...value,
        previous: prior?.get(name) ?? null,
      }))
    })
    // A query and a landing page must occur together in the underlying
    // response. Separate top queries and top pages cannot establish that link.
    async function pairs(range: Window) {
      const rows = await query(range, 'queryPage')
      const byPair = new Map<string, SearchValue & { name: string; page: string }>()
      for (const row of rows) {
        const name = safeText(row.keys?.[0], accessToken, 1024)
        const address = page(row.keys?.[1], domain, target, accessToken)
        if (!name || !address || address.length > 1024) continue
        const key = JSON.stringify([name, address])
        if (byPair.has(key)) throw new ProviderError('invalid')
        byPair.set(key, { name, page: address, ...metrics(row) })
      }
      return byPair
    }
    const queryPages: GoogleReport['queryPages'] = []
    const latest = await optional('queryPage', () => pairs(current))
    if (latest) {
      const prior = b && latest.size ? await optional('queryPage', () => pairs(measured(b))) : null
      let budget = 1024 * 1024
      for (const [key, value] of latest) {
        const reference = prior?.get(key)
        const entry = {
          ...value,
          previous: reference
            ? {
                clicks: reference.clicks,
                impressions: reference.impressions,
                position: reference.position,
              }
            : null,
        }
        budget -= Buffer.byteLength(JSON.stringify(entry))
        if (budget < 0) {
          limited.add('queryPage')
          break
        }
        queryPages.push(entry)
      }
    }
    const types: SearchResult[] = [{ name: 'web', ...a.values, previous: b?.values ?? null }]
    const other = await batch(['image', 'video', 'news', 'discover', 'googleNews'], 2, async (name) => {
      const row = (await optional('type', () => query(current, undefined, name)))?.[0]
      if (!row) return []
      const feed = name === 'discover' || name === 'googleNews'
      const old =
        previousTypeWindow &&
        (await optional('type', () => query(previousTypeWindow, undefined, name)))?.[0]
      return [{ name, ...metrics(row, feed), previous: old ? metrics(old, feed) : null }]
    })
    groups.type = types.concat(other.flat())
    // Devices and the largest countries for every day of the period.
    const daily: NonNullable<GoogleReport['daily']> = {}
    const length = 1 + Math.round((Date.parse(current.to) - Date.parse(current.from)) / dayMs)
    for (const group of ['device', 'country'] as const) {
      const names = (groups[group] ?? [])
        .toSorted((x, y) => y.clicks - x.clicks || y.impressions - x.impressions)
        .slice(0, 6)
        .map((row) => row.name)
      if (!names.length || length < 2 || length > 550) continue
      const rows = await byDay(current, group)
      if (!rows) continue
      const parts = new Map(
        names.map((name) => [
          name,
          { name, clicks: Array<number>(length).fill(0), impressions: Array<number>(length).fill(0) },
        ]),
      )
      for (const row of rows) {
        const date = Day.safeParse(row.keys?.[0]).data
        if (!date || date < current.from || date > current.to) throw new ProviderError('invalid')
        const part = parts.get(row.keys?.[1] ?? '')
        if (!part) continue
        const index = Math.round((Date.parse(date) - Date.parse(current.from)) / dayMs)
        const value = metrics(row)
        part.clicks[index] = value.clicks
        part.impressions[index] = value.impressions
      }
      daily[group] = { from: current.from, parts: [...parts.values()] }
    }
    return {
      groups,
      ...(Object.keys(gone).length ? { gone } : {}),
      ...(Object.keys(daily).length ? { daily } : {}),
      ...(latest ? { queryPages } : {}),
      ...(unavailable.size ? { unavailable: [...unavailable].sort() } : {}),
      ...(limited.size ? { limited: [...limited].sort() } : {}),
      partial: true,
      totals: 'direct',
    }
  }

  async function streamRows(
    target: string,
    website: string,
    windows: { period: Window; previous: Window | null },
    sink: SearchRowSink,
  ) {
    const currentRange = Window.parse(windows.period)
    const previousRange = windows.previous ? Window.parse(windows.previous) : null
    if (previousRange && previousRange.to >= currentRange.from) throw new ProviderError('invalid')
    const domain = checkedDomain(website)
    await ensure(target, domain)
    const url = api + '/' + encodeURIComponent(target) + '/searchAnalytics/query'
    const filters = [siteFilter(target, domain)]
    const limited = new Set<SearchRowDimension>()
    const unavailable = new Set<SearchRowDimension | 'previous'>()

    async function optionalDimension<T>(
      section: SearchRowDimension | 'previous',
      load: () => Promise<T>,
    ) {
      try {
        return await load()
      } catch (e) {
        optionalSearchFailure(e)
        unavailable.add(section)
        return null
      }
    }

    async function fetchPage(range: Window, dimensions: string[], rowLimit: number, startRow: number) {
      const body = asJson({
        startDate: range.from,
        endDate: range.to,
        type: 'web',
        dataState: 'final',
        rowLimit,
        ...(startRow ? { startRow } : {}),
        dimensions,
        dimensionFilterGroups: [{ filters }],
      })
      const response = await result(request, { url, method: 'POST', ...body }, Results)
      const rows = response.rows ?? []
      if (rows.length > rowLimit || rows.some((r) => (r.keys?.length ?? 0) !== dimensions.length))
        throw new ProviderError('invalid')
      return rows
    }

    function normalizeRow(
      dim: SearchRowDimension,
      row: NonNullable<z.infer<typeof Results>['rows']>[number],
    ): StreamedSearchRow | null {
      if (dim === 'query') {
        const key = safeText(row.keys?.[0], accessToken, 1024)
        return key ? { key, ...metrics(row) } : null
      }
      if (dim === 'page') {
        const address = page(row.keys?.[0], domain, target, accessToken)
        return address && address.length <= 1024 ? { key: address, ...metrics(row) } : null
      }
      const key = safeText(row.keys?.[0], accessToken, 1024)
      const address = page(row.keys?.[1], domain, target, accessToken)
      if (!key || !address || address.length > 1024) return null
      return { key, page: address, ...metrics(row) }
    }

    async function streamDimension(
      range: Window,
      dim: SearchRowDimension,
      onBatch: (dimension: SearchRowDimension, rows: StreamedSearchRow[]) => Promise<void>,
      isPrevious: boolean,
    ) {
      const apiDimensions = dim === 'queryPage' ? ['query', 'page'] : [dim]
      for (let startRow = 0; startRow < SEARCH_ROW_MAX_ROWS; startRow += SEARCH_ROW_PAGE_LIMIT) {
        const rowLimit = Math.min(SEARCH_ROW_PAGE_LIMIT, SEARCH_ROW_MAX_ROWS - startRow)
        const load = () => fetchPage(range, apiDimensions, rowLimit, startRow)
        const pageRows = await (isPrevious
          ? load()
          : startRow === 0
            ? optionalDimension(dim, load)
            : optionalDimension(dim, load).then((rows) => {
                if (!rows) {
                  unavailable.delete(dim)
                  limited.add(dim)
                }
                return rows
              }))
        if (!pageRows) break
        const rawCount = pageRows.length
        let chunk: StreamedSearchRow[] = []
        let seen = new Set<string>()
        for (let i = 0; i < pageRows.length; i++) {
          const raw = pageRows[i]
          if (!raw) continue
          const normalized = normalizeRow(dim, raw)
          if (!normalized) continue
          const dedup =
            normalized.page !== undefined ? normalized.key + '\0' + normalized.page : normalized.key
          if (seen.has(dedup)) continue
          seen.add(dedup)
          chunk.push(normalized)
          if (chunk.length >= SEARCH_ROW_BATCH_SIZE) {
            const flush = chunk
            chunk = []
            seen = new Set<string>()
            await onBatch(dim, flush)
          }
        }
        pageRows.length = 0
        if (chunk.length) await onBatch(dim, chunk)
        if (rawCount < rowLimit) break
        if (!isPrevious && startRow + rowLimit >= SEARCH_ROW_MAX_ROWS) limited.add(dim)
      }
    }

    const total = await fetchPage(currentRange, [], 1, 0)
    if (!total.length) throw new ProviderError('empty')
    metrics(total[0]!)

    const order: readonly SearchRowDimension[] = ['query', 'page', 'queryPage']
    for (const dim of order) {
      await streamDimension(currentRange, dim, sink.onCurrentBatch, false)
    }

    let previousOk = false
    if (previousRange && sink.onPreviousBatch) {
      const onPreviousBatch = sink.onPreviousBatch
      const loaded = await optionalDimension('previous', async () => {
        const prevTotal = await fetchPage(previousRange, [], 1, 0)
        if (!prevTotal.length) return false
        metrics(prevTotal[0]!)
        for (const dim of order) {
          if (unavailable.has(dim)) continue
          await streamDimension(previousRange, dim, onPreviousBatch, true)
        }
        return true
      })
      previousOk = loaded === true && !unavailable.has('previous')
    }

    return {
      period: currentRange,
      previousPeriod: previousOk ? previousRange : null,
      limited: [...limited],
      unavailable: [...unavailable],
      hasPrevious: previousOk,
    }
  }

  // One implemented task: its pages before and after the change, the whole
  // website over the same days and both one year earlier. Final days only.
  async function impact(target: string, website: string, input: ImpactRequest, now: number) {
    const { pages, windows } = input
    await ensure(target, website)
    const domain = checkedDomain(website)
    const url = api + '/' + encodeURIComponent(target) + '/searchAnalytics/query'
    const read = async (
      range: Window,
      dimension: 'date' | 'query',
      expression: string,
      limit: number,
    ) => {
      const body = asJson({
        startDate: range.from,
        endDate: range.to,
        type: 'web',
        dataState: 'final',
        rowLimit: limit,
        dimensions: [dimension],
        dimensionFilterGroups: [
          { filters: [{ dimension: 'page', operator: 'includingRegex', expression }] },
        ],
      })
      const rows = (await result(request, { url, method: 'POST', ...body }, Results)).rows ?? []
      if (rows.length > limit || rows.some((row) => row.keys?.length !== 1))
        throw new ProviderError('invalid')
      return rows
    }
    const expressions = pageExpressions(pages)
    const collect = async (load: (expression: string) => ReturnType<typeof read>, list: string[]) => {
      const found = new Map<string, SearchValue[]>()
      for (const expression of list)
        for (const row of await load(expression)) {
          const name = row.keys?.[0] ?? ''
          found.set(name, [...(found.get(name) ?? []), metrics(row)])
        }
      return found
    }
    const combined = (rows: SearchValue[]): SearchValue => {
      const { clicks, impressions, position } = searchSummary(rows)
      return { clicks, impressions, position }
    }
    const through = finalDay(now)
    const earliest = historyStart(now)
    const start = shiftDay(windows.before.from, yearShift)
    const range = {
      from: start < earliest ? earliest : start,
      to: windows.after.to < through ? windows.after.to : through,
    }
    if (range.from > range.to) throw new ProviderError('empty')
    const days = async (list: string[]): Promise<SearchDays> => {
      const rows = await collect((expression) => read(range, 'date', expression, dailyLimit), list)
      if (
        [...rows.keys()].some((day) => !Day.safeParse(day).success || day < range.from || day > range.to)
      )
        throw new ProviderError('invalid')
      return new Map([...rows].map(([day, values]) => [day, combined(values)]))
    }
    const whole = '^https?://(www\\.)?' + domain.replace(/^www\./, '').replaceAll('.', '\\.') + '/'
    const reading = impactReading(windows, await days([whole]), await days(expressions))
    if (reading.before.days < impactDays || reading.after.days < impactDays)
      return { ...reading, terms: null }
    const ai = await googleAi(request, url, siteFilter(target, domain)).impact(windows, expressions)
    if (ai && reading.before.metrics && reading.after.metrics) {
      reading.before.metrics.searchAi = ai.before
      reading.after.metrics.searchAi = ai.after
    }
    // Search terms the pages were not shown for before the change.
    const after = await collect((e) => read(windows.after, 'query', e, 1000), expressions)
    const before = after.size
      ? await collect((e) => read(windows.before, 'query', e, SEARCH_ROW_PAGE_LIMIT), expressions)
      : after
    // A cut list cannot tell which terms are new.
    if ([...before.values()].flat().length >= SEARCH_ROW_PAGE_LIMIT) return { ...reading, terms: null }
    const terms = [...after]
      .flatMap(([name, values]) => {
        const term = safeText(name, accessToken, 200)
        const { clicks, position } = combined(values)
        if (!term || before.has(name) || position === null) return []
        const rounded = Math.min(100, Math.round(position * 10) / 10)
        return [{ term, clicks, position: rounded, pageOne: rounded <= 10 }]
      })
      .sort((a, b) => b.clicks - a.clicks || a.position - b.position)
      .slice(0, 100)
    return { ...reading, terms }
  }

  return {
    ...{ sites, report, impact, inspect, inspectEach, pageClicks, maps, history, owner },
    ...{ streamRows, termDays },
  }
}
