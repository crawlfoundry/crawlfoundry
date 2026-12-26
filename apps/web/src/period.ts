import type { Page, Search } from './context.ts'
import { dashboardSpans, nearestStep, periodWindow } from '@crawlfoundry/contracts/monitoring'

export function showsOverviewPeriod({ search, site }: Pick<Page, 'search' | 'site'>) {
  const { search: google, traffic } = site.indicators ?? {}
  if (search.tab === 'google') return !!google?.history
  if (search.tab === 'besucher' || search.tab === 'ziele') return !!traffic?.history
  return !search.tab && !!(google?.history || traffic?.history)
}

export function selectedSpan(zeit: Search['zeit']) {
  return dashboardSpans.find((n) => String(n) === zeit)
}

// The six steps of every page, in fixed days: 7 d, 1 m, 3 m, 6 m, 12 m and 16 m.
export const periodSteps = ['7', '30', '90', '180', '365', '480'] as const
export type PeriodStep = (typeof periodSteps)[number]
export const defaultStep: PeriodStep = '30'

// An address of an older version names the nearest step that is at least as long:
// 28 reads as 30, 60 and 84 as 90.
export function periodStep(zeit: Search['zeit']): PeriodStep | undefined {
  if (!zeit) return undefined
  return `${nearestStep(zeit === 'all' ? 30 : Number(zeit))}`
}

export function pageSearch(search: Search): Search {
  const zeit = periodStep(search.zeit)
  return zeit === search.zeit ? search : { ...search, zeit }
}

// First instant of the window of a step: fixed days back, ending yesterday.
export function periodStart(zeit: Search['zeit'], now = Date.now()) {
  const span = selectedSpan(zeit)
  return span ? Date.parse(periodWindow(span, now).current.from) : 0
}
