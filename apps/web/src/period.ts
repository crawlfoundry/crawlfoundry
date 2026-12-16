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
  const span = selectedSpan(zeit)
  return span ? dashboardStart(now, span) : 0
}
