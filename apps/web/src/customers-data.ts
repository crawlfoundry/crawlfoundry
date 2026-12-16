import { periodStart } from './period.ts'
import type { WorkspaceOverview, OperationState } from '@crawlfoundry/contracts/audit'
import { canWork, type OrgView } from '@crawlfoundry/contracts/organization'
import {
  aggregate,
  liveWebsite,
  needsDailyVisits,
  type Period,
  type Reading,
  type SavedReadings,
  type Source,
  type Website as DashboardSite,
} from './dashboard-data.ts'
import { isBlocked, jobCount, underway } from './context.ts'

export type Customer = OrgView['customers'][number]
export type Website = { site: WorkspaceOverview; customer: Customer | null }

const blocksAssignment = (state: OperationState) =>
  underway(state) || state === 'acceptance_unknown' || state === 'unresolved'

export function assignmentPaused(site: WorkspaceOverview) {
  if (!site.canStart) return true
  if (site.counts) return jobCount(site, blocksAssignment) > 0
  return site.operations.some(
    (job) => job.workspaceId === site.workspaceId && blocksAssignment(job.status),
  )
}

// Both reads must agree before a website, its statistics or an assignment target can be shown.
export function websites(view: OrgView, sites: WorkspaceOverview[]): Website[] {
  if (!canWork(view.organization)) return []
  const visible = new Map(
    sites
      .filter((s) => s.organizationId === view.organization.organizationId)
      .map((s) => [s.workspaceId, s]),
  )
  const customers = new Map(view.customers.map((c) => [c.id, c]))
  return view.sites.flatMap((row) => {
    const site = visible.get(row.workspaceId)
    const customer = row.customerId === null ? null : customers.get(row.customerId)
    if (!site || site.domain !== row.domain || customer === undefined) return []
    visible.delete(row.workspaceId)
    return [{ site, customer }]
  })
}

const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim()
export const matches = (query: string, ...labels: (string | undefined)[]) =>
  !query || labels.some((text) => text !== undefined && normalize(text).includes(normalize(query)))

export function customerLabels(customers: Customer[]) {
  const names = Map.groupBy(customers, (c) => c.name)
  return (customer: Customer) =>
    names.get(customer.name)?.length === 1
      ? customer.name
      : customer.name + ' · ' + customer.id.slice(-8)
}

export function groups<T extends Website>(customers: Customer[], rows: T[], query = '') {
  const assigned = Map.groupBy(rows, (row) => row.customer?.id)
  return [...customers, null].flatMap((customer) => {
    const sites = (assigned.get(customer?.id) ?? []).filter(({ site }) =>
      matches(query, customer?.name, site.domain, site.displayName),
    )
    if (!sites.length && (!customer || !matches(query, customer.name))) return []
    return [{ customer, sites }]
  })
}

export type JobSummary = {
  active: number
  attention: number
  done: number
  limited: boolean
  latest?: WorkspaceOverview['operations'][number] | undefined
}
export function activity(site: WorkspaceOverview, period: Period, now: number): JobSummary {
  const start = periodStart(period, now)
  const operations = site.operations.filter((job) => job.workspaceId === site.workspaceId)
  const recent = operations.filter((job) => job.createdAt >= start && job.createdAt <= now)
  const count = (accept: (state: OperationState) => boolean) =>
    period === 'all' && site.counts
      ? jobCount(site, accept)
      : recent.filter((job) => accept(job.status)).length
  return {
    active: count(underway),
    attention: count(isBlocked),
    done: count((status) => status === 'completed'),
    latest: recent[0],
    limited:
      period !== 'all' &&
      jobCount(site, () => true) > operations.length &&
      operations.every((job) => job.createdAt >= start),
  }
}

export type SiteRow = DashboardSite & {
  example?: {
    group: string
    impressions: Value
    position: Value
    line: (source: MetricSource, index: number) => number[]
  }
  stored?: SavedReadings | undefined
  customer: Customer | null
  jobs: JobSummary
  visits: number | null
  partial: boolean
}
export type MetricSource = Exclude<Source, 'a'>
type Value = number | null

export function indicator({ site }: Website, source: MetricSource) {
  const feature = source === 'g' ? 'googleSearch' : 'monitoring'
  return site.modules?.includes(feature)
    ? site.indicators?.[source === 'g' ? 'search' : 'traffic']
    : undefined
}

export function siteRows(
  rows: Website[],
  period: Period,
  now: number,
  stored?: ReadonlyMap<string, SavedReadings>,
) {
  const visits = rows.some(
    (row) =>
      row.site.modules?.includes('monitoring') &&
      needsDailyVisits(row.site.indicators?.traffic, period, stored?.get(row.site.workspaceId)),
  )
  const sites = rows.map(({ site, customer }, index): SiteRow => {
    const traffic = site.modules?.includes('monitoring') ? site.indicators?.traffic : undefined
    const search = site.modules?.includes('googleSearch') ? site.indicators?.search : undefined
    const extra = stored?.get(site.workspaceId)
    const visitorValues =
      extra?.b?.series?.kind === 'traffic' ? extra.b.series.current.values : traffic?.current?.values
    const projected = liveWebsite(
      { ...site, indicators: { traffic, search } },
      index,
      site.canStart,
      period,
      visits,
      extra,
    )
    return {
      ...projected,
      stored: extra,
      customer,
      jobs: activity(site, period, now),
      partial: !extra?.g?.series && !!search?.partial,
      visits: projected.b && !visits ? (visitorValues?.visits ?? null) : null,
    }
  })
  return { sites, visits }
}

const sum = (values: Value[]) =>
  values.length && values.every((value) => value !== null) ? values.reduce((a, b) => a + b, 0) : null
export function difference(current: Value, previous: Value) {
  return current !== null && previous !== null && previous > 0
    ? ((current - previous) / previous) * 100
    : null
}
function weightedPosition(values: Reading['values'][], impressions: Value) {
  const weighted = sum(
    values.map(([, weight, , position]) =>
      weight === 0 ? 0 : weight !== null && position !== null ? weight * position : null,
    ),
  )
  return impressions && weighted !== null ? weighted / impressions : null
}

export function measurement(rows: SiteRow[], source: MetricSource) {
  const included = rows.filter(
    (row) => row[source] && !row[source].stale && row[source].values.some((v) => v !== null),
  )
  const { first, mixed, count, series } = aggregate(included, source)
  const readings = included.flatMap((row) => row[source] ?? [])
  const values: Reading['values'] = [null, null, null, null]
  const changes: Reading['values'] = [null, null, null, null]
  const partial = source === 'g' && included.some((row) => row.partial)
  if (first && !mixed) {
    values[0] = series[0]?.value ?? null
    values[1] = series[1]?.value ?? null
    const prior = readings.map((row) => row.previous ?? ([null, null, null, null] as Reading['values']))
    const before = sum(prior.map((row) => row[0]))
    changes[0] = difference(values[0], before)
    if (source === 'g') {
      const impressions = values[1]
      const oldImpressions = sum(prior.map((row) => row[1]))
      changes[1] = difference(impressions, oldImpressions)
      values[2] = values[0] !== null && impressions ? (100 * values[0]) / impressions : null
      values[3] = weightedPosition(
        readings.map((row) => row.values),
        impressions,
      )
      const position = weightedPosition(prior, oldImpressions)
      changes[3] = position !== null && values[3] !== null ? position - values[3] : null
    }
  }
  return { count, first, mixed, partial, values, changes }
}

export const jobFields = ['active', 'attention', 'done'] as const
export function metric(row: SiteRow, source: Source, index: number): Value {
  if (source === 'a') {
    const field = jobFields[index]
    return field ? row.jobs[field] : null
  }
  const reading = row[source]
  return !reading || reading.stale ? null : index === 4 ? row.visits : (reading.values[index] ?? null)
}
export function line(row: SiteRow, source: MetricSource, index: number): Value[] {
  const reading = row[source]
  if (!reading || reading.stale) return []
  if (index === 0 || index === 1) return reading.lines[index]
  if (row.example) return row.example.line(source, index)
  const report =
    row.stored?.[source]?.series?.current ??
    row.site?.indicators?.[source === 'g' ? 'search' : 'traffic']?.current
  if (!report) return []
  const byDate = new Map(
    report.days.map((day) => {
      const value =
        'clicks' in day
          ? index === 3
            ? day.position
            : day.impressions
              ? (100 * day.clicks) / day.impressions
              : null
          : index === 4
            ? day.visits
            : index === 2
              ? day.bounce
              : day.duration
      return [day.date, value] as const
    }),
  )
  const start = Date.parse(reading.from)
  return reading.lines[0].map(
    (_, i) => byDate.get(new Date(start + i * 86400000).toISOString().slice(0, 10)) ?? null,
  )
}

export type Sort = { field: number; down: boolean }
export const pageSize = 50

// Keep customer groups and their counts intact. Sort all matching websites before slicing the page.
export function siteWindow(
  rows: SiteRow[],
  source: Source,
  locale: string,
  sort: Sort | undefined,
  start: number,
) {
  const groups = Map.groupBy(rows, (row) => row.example?.group ?? row.customer?.id ?? 'none')
  let index = 0
  return [...groups].flatMap(([group, items]) => {
    const from = start - index
    index += items.length
    if (from >= items.length || from + pageSize <= 0) return []
    if (sort)
      items.sort((a, b) => {
        const x = metric(a, source, sort.field),
          y = metric(b, source, sort.field)
        if (sort.field >= 0 && (x === null || y === null)) return Number(x === null) - Number(y === null)
        const order = sort.field < 0 ? a.domain.localeCompare(b.domain, locale) : (x ?? 0) - (y ?? 0)
        return sort.down ? -order : order
      })
    return [{ group, total: items.length, items: items.slice(Math.max(0, from), from + pageSize) }]
  })
}
