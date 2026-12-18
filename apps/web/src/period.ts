import type { Page, Search } from './context.ts'
import { dashboardSpans, dashboardStart } from '@crawlfoundry/contracts/monitoring'

export function showsOverviewPeriod({ search, site }: Pick<Page, 'search' | 'site'>) {
  const { search: google, traffic } = site.indicators ?? {}
  if (search.tab === 'google') return !!google?.history
  if (search.tab === 'besucher') return !!traffic?.history
  return !search.tab && !!(google?.history || traffic?.history)
}

export function selectedSpan(zeit: Search['zeit']) {
  return dashboardSpans.find((n) => String(n) === zeit)
}

export function periodStart(zeit: Search['zeit'], now = Date.now()) {
  // Twelve weeks are no stored span: the same fixed days as four weeks, three times.
  if (zeit === '84') return dashboardStart(now, 28) - 56 * 86400000
  const span = selectedSpan(zeit)
  return span ? dashboardStart(now, span) : 0
}

// Pages that only cut their own rows by date use fixed days: 4 and 12 weeks. Pages on
// stored source reports keep the calendar months those reports are saved in.
export type PeriodKind = 'days' | 'months'
export const periodSteps = {
  days: ['7', '28', '84', '180', '365', '480'],
  months: ['7', '30', '90', '180', '365', '480'],
} as const
export type PeriodStep = (typeof periodSteps)[PeriodKind][number]

export function periodKind(path: Page['path'], search: Search): PeriodKind {
  return path === '/domains' ||
    path === '/gebiet' ||
    (path === '/backlinks' && search.ansicht !== 'seiten')
    ? 'days'
    : 'months'
}

// An address written on another page or by an older version names the nearest step
// that is at least as long. Fixed-day pages always have a period.
export function periodStep<K extends PeriodKind>(
  kind: K,
  zeit: Search['zeit'],
): (typeof periodSteps)[K][number] | undefined {
  if (!zeit) return kind === 'days' ? '28' : undefined
  const days = zeit === 'all' ? 30 : Number(zeit)
  const index = [7, 30, 90, 180, 365].findIndex((limit) => days <= limit)
  return periodSteps[kind][index < 0 ? 5 : index]
}

export function pageSearch(path: Page['path'], search: Search): Search {
  const zeit = periodStep(periodKind(path, search), search.zeit)
  return zeit === search.zeit ? search : { ...search, zeit }
}
