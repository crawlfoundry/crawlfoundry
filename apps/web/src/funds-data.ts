import type { Funds } from '@crawlfoundry/contracts/funds'
import {
  SpendResult,
  type SpendTool,
  SpendingJobsRequest,
  SpendingSort,
  type SpendingJob,
  type SpendingReport,
  type SpendSum,
} from '@crawlfoundry/contracts/spending-report'
import type { Search } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { triggerName } from './organization-activity.ts'
import { euro, usd } from './order-money-data.ts'

// What the bars, breakdowns and figures count. The two currencies are never added.
export type Unit = 'cents' | 'usd' | 'jobs'
export type Split = 'tool' | 'site'

export const size = (sum: SpendSum, unit: Unit) => (unit === 'usd' ? Number(sum.usd) : sum[unit])
export const show = (sum: SpendSum, unit: Unit, locale: Locale) =>
  unit === 'usd'
    ? usd(sum.usd, locale)
    : unit === 'cents'
      ? euro(sum.cents, locale)
      : sum.jobs.toLocaleString(locale)

// ---------- Names ----------
const tools: Record<SpendTool, Label> = {
  audit: 'audit',
  metrics: 'odMetrics',
  serp: 'odSerp',
  tracking: 'fundsTracking',
  domainSnapshot: 'odDomain',
  marketLinks: 'fundsLinks',
  visibility: 'odQuery',
  discovery: 'fundsDiscovery',
  area: 'fundsArea',
  agent: 'fundsAgent',
  companyBrief: 'odBrief',
  reviewAnswer: 'odReviewAnswer',
  websiteAnalysis: 'odWebsiteAnalysis',
  localVolume: 'odVolume',
  connect: 'koConnect',
}
export const toolName = (t: Translate, tool: SpendTool | null) => t(tool ? tools[tool] : 'fundsHidden')
export const siteName = (t: Translate, part: SpendingReport['sites'][number]) =>
  part.domain ?? t(part.site === 'others' ? 'fundsOthers' : 'fundsNoSite')
export const results = {
  running: 'fundsRunning',
  delivered: 'fundsDelivered',
  partial: 'fundsPartial',
  none: 'fundsNothing',
  cancelled: 'fundsCancelled',
  unclear: 'fundsUnclear',
} as const satisfies Record<SpendResult, Label>
const units = { pages: 'fundsPages', keywords: 'fundsWords', rows: 'fundsRows' } as const
export const jobSize = (t: Translate, job: SpendingJob) =>
  job.size ? t(units[job.size.unit], { count: job.size.count }) : '–'
export const startedBy = (t: Translate, job: SpendingJob) =>
  job.trigger ? triggerName(t, job.trigger) : '–'

// ---------- Parts of the bars and breakdowns ----------
export type SpendPart = SpendSum & {
  id: string
  name: string
  tone: string
  domain?: string | undefined
  note?: string | undefined
  // Several websites in one row cannot be filtered.
  fixed: boolean
  days: Map<string, SpendSum>
}
// Websites beyond the ten colours share a neutral one.
const colours = 10
export function parts(report: SpendingReport, split: Split, t: Translate): SpendPart[] {
  const byDay = (days: SpendingReport['days']) => new Map(days.map((day) => [day.date, day]))
  if (split === 'tool')
    return report.tools.map((part) => ({
      ...part,
      id: part.tool ?? 'none',
      name: toolName(t, part.tool),
      tone: part.tool ?? 'other',
      fixed: false,
      days: byDay(part.days),
    }))
  return report.sites.map((part, i) => ({
    ...part,
    id: part.site,
    name: siteName(t, part),
    tone: siteTone(part.domain, i),
    domain: part.domain ?? undefined,
    note: part.site === 'none' ? t('fundsNoSiteNote') : undefined,
    fixed: part.site === 'others',
    days: byDay(part.days),
  }))
}
const siteTone = (domain: string | null, i: number) =>
  domain && i >= 0 && i < colours ? 'site-' + (i + 1) : 'other'
export function jobTone(report: SpendingReport, job: SpendingJob, split: Split) {
  if (split === 'tool') return job.tool ?? 'other'
  return siteTone(
    job.domain,
    report.sites.findIndex((part) => part.site === job.workspaceId),
  )
}
export function share(part: number, whole: number, locale: Locale) {
  const ratio = whole ? part / whole : 0
  const percent = (n: number) => n.toLocaleString(locale, { style: 'percent' })
  return ratio > 0 && ratio < 0.01 ? '< ' + percent(0.01) : percent(ratio)
}

// ---------- Axis ----------
// A round top whose marks have at most two decimals.
export function axis(peak: number, unit: Unit) {
  const step = unit === 'usd' ? 0.01 : 1
  const least = Math.max(4, peak / step)
  const power = 10 ** Math.floor(Math.log10(least))
  const heads = power === 1 ? [4, 6, 8] : [1, 2, 4, 5, 6, 8]
  const top = (heads.find((head) => head * power >= least) ?? 10) * power
  const count = top % 4 ? 2 : 4
  return {
    top: top * step,
    marks: Array.from({ length: count + 1 }, (_, i) => (top * (count - i)) / count),
  }
}
export function mark(value: number, unit: Unit, locale: Locale) {
  if (unit === 'jobs') return { text: value.toLocaleString(locale), unit: '' }
  const text = unit === 'usd' ? usd((value / 100).toFixed(2), locale) : euro(value, locale)
  // A narrow screen drops the currency of the marks.
  const parts = /^(.*\d)(\s\D+)$/.exec(text)
  return parts ? { text: parts[1]!, unit: parts[2]! } : { text, unit: '' }
}
export const dayText = (date: string, locale: Locale, form: 'short' | 'long' | 'weekday' = 'short') =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: form === 'short' ? 'short' : 'long',
    ...(form === 'weekday' ? { weekday: 'long' } : {}),
  }).format(Date.parse(date))
export const monthText = (date: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long' }).format(Date.parse(date))
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

// The course of the month under the bars: from which of the shown days on it runs,
// what was used before that day, and the total at the end of each day.
export function course({ days, month }: SpendingReport) {
  if (!month) return null
  const totals = new Map(month.days.map((day) => [day.date, day.cents]))
  const from = days.findIndex((day) => totals.has(day.date))
  const shown = days.slice(from).map((day) => totals.get(day.date))
  if (from < 0 || !shown.every((cents) => cents !== undefined)) return null
  const before = month.days[month.days.findIndex((day) => day.date === days[from]?.date) - 1]
  return {
    from,
    before: before?.cents ?? 0,
    totals: shown,
    maximum: month.maximumCents,
    reserved: month.reservedCents,
    taken: month.consumedCents + month.reservedCents,
  }
}

// ---------- Limits ----------
export type Limit = Funds['limits'][number]
export function limits({ limits }: Funds) {
  const money = (period: Limit['period']) =>
    limits.find((limit) => !limit.domain && limit.unit === 'cents' && limit.period === period)
  const [monthly, daily] = [money('monthly'), money('daily')]
  const parallel = limits.filter((limit) => limit.period === 'parallel')
  return {
    monthly,
    daily,
    parallel,
    others: limits.filter((limit) => limit !== monthly && limit !== daily && !parallel.includes(limit)),
  }
}

// ---------- Filter in the address ----------
// day: filter, tool: term, website: entry, result: status, split: ansicht.
export type SpendFilter = {
  day?: string | undefined
  tool?: SpendingJobsRequest['tool']
  site?: SpendingJobsRequest['site']
  // undelivered: the jobs behind the amount without a complete result.
  result?: SpendResult | 'undelivered' | undefined
}
const Fields = SpendingJobsRequest.shape
export function readFilter(search: Search): SpendFilter {
  const result = SpendResult.safeParse(search.status).data
  return {
    day: Fields.day.safeParse(search.filter).data,
    tool: Fields.tool.safeParse(search.term).data,
    site: Fields.site.safeParse(search.entry).data,
    result: search.status === 'undelivered' ? 'undelivered' : result,
  }
}
export function readSort(search: Search) {
  const column = SpendingSort.safeParse(search.doSort?.replace(/^-/, '')).data
  return column
    ? { sort: column, descending: search.doSort?.startsWith('-') === true }
    : ({ sort: 'time', descending: true } as const)
}
export const jobsFilter = ({ result, ...filter }: SpendFilter) =>
  result === 'undelivered' ? { ...filter, undelivered: true as const } : { ...filter, result }

// ---------- Export ----------
export function jobRows(
  jobs: SpendingJob[],
  { wallet, supplier }: Pick<SpendingReport, 'wallet' | 'supplier'>,
  t: Translate,
) {
  const time = (at: number | null) => (at === null ? null : new Date(at).toISOString())
  return [
    [
      t('fundsDate'),
      t('fundsJob'),
      t('fundsWebsite'),
      t('fundsStart'),
      t('fundsEnd'),
      t('fundsSize'),
      t('fundsBy'),
      t('fundsResult'),
      ...(wallet ? [t('fundsFromBalance') + ' (EUR)'] : []),
      ...(supplier ? [t('fundsSupplierCost') + ' (USD)'] : []),
      t('fundsReference'),
      // A new column goes last. Someone may already read this file by position.
      ...(supplier ? [t('fundsOpenCost') + ' (USD)'] : []),
    ],
    ...jobs.map((job) => [
      job.date,
      toolName(t, job.tool),
      job.domain,
      time(job.startedAt),
      time(job.endedAt),
      job.size && jobSize(t, job),
      job.trigger && startedBy(t, job),
      t(results[job.result]),
      // Plain numbers, exact to the cent and to every stored decimal.
      ...(wallet ? [job.cents === null ? null : (job.cents / 100).toFixed(2)] : []),
      ...(supplier ? [job.usd] : []),
      job.operationId,
      ...(supplier ? [job.openUsd] : []),
    ]),
  ]
}
