import { useState } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { yearLimit, type DashboardSpan } from '@crawlfoundry/contracts/monitoring'
import {
  againstOf,
  compareAddress,
  compareChoice,
  noYear,
  overviewAgainst,
  sourcesOf,
  spanOf,
  yearFrom,
  type Against,
} from './comparison.ts'
import { usePage, type Page } from './context.ts'
import type { useDashboardPeriods } from './dashboard-periods.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { Toast } from './page-toast.tsx'
import { periodKey } from './window-report.tsx'

// Whether a source knows the year before the open period. Undefined until that is certain.
function useYear(
  source: ReturnType<typeof sourcesOf>[number] | undefined,
  span: DashboardSpan,
  wanted: boolean,
) {
  const { client } = usePage()
  const request = source && {
    ...{ feature: source.feature, key: source.history.key, span },
    ...{ refresh: false, compare: 'year' as const },
  }
  const { data, isPlaceholderData } = useSiteQuery(
    periodKey(request),
    (signal) => client.sourcePeriod(request!, signal),
    wanted && !!request,
  )
  // Without the longest period the known days say nothing: it is still to come.
  const complete =
    source && (!source.history.canRefresh || source.history.saved.some((saved) => saved.span === 480))
  if (!complete || isPlaceholderData || !data?.comparison) return
  return 'reason' in data.comparison
    ? { missing: true, first: data.comparison.availableFrom }
    : { missing: false, first: null }
}

export function useOverviewCompare() {
  const page = usePage()
  const { t, locale, search, go, path } = page
  const [asked, ask] = useState(false)
  const value = overviewAgainst(page)
  const never = noYear(page)
  const span = spanOf(page)
  const sources = sourcesOf(page)
  const wanted = !never && (asked || value === 'year')
  const years = [useYear(sources[0], span, wanted), useYear(sources[1], span, wanted)]
  const missing = sources.length > 0 && sources.every((_, index) => years[index]?.missing)
  // The earliest day of any source opens the comparison.
  const since = years.flatMap((year) => year?.first ?? []).sort()[0]
  const reason = never ? t(never) : missing ? yearFrom(t, locale, since, span) : undefined
  return {
    compare: compareChoice(t, {
      value,
      change: (next) => go(path, { ...search, compare: compareAddress(next) }),
      blocked: reason === undefined ? undefined : { year: reason },
      opened: () => ask(true),
    }),
    told: useYearTold(value === 'year' ? reason : undefined),
  }
}

// Says once why the chosen year shows no earlier figures. The page itself keeps its places.
function useYearTold(reason: string | undefined) {
  const { t } = usePage()
  const [closed, close] = useState<string>()
  if (reason === undefined || closed === reason) return null
  return (
    <Toast icon="info" close={() => close(reason)}>
      {reason === t('prYearMissing') ? reason : t('prYearTold', { when: reason })}
    </Toast>
  )
}

// Several websites in one list: the dashboard and the page of a client.
export function boardAgainst(page: Pick<Page, 'search'>, sites: WorkspaceOverview[]): Against {
  const value = againstOf(page.search)
  return value === 'year' && boardNever(page, sites) ? 'previous' : value
}
const boardNever = (page: Pick<Page, 'search'>, sites: WorkspaceOverview[]) =>
  spanOf(page) > yearLimit && sites.some((site) => site.indicators?.search?.history)

export function useBoardCompare(
  sites: WorkspaceOverview[],
  source: 'a' | 'b' | 'g',
  { readings, status }: ReturnType<typeof useDashboardPeriods>,
  change: (compare: Against | undefined) => void,
) {
  const page = usePage()
  const { t, locale } = page
  const value = boardAgainst(page, sites)
  const ids = sites.map((site) => site.workspaceId)
  const years =
    value === 'year' && source !== 'a' && !status(source, ids).loading
      ? ids.flatMap((id) => readings.get(id)?.[source]?.comparison ?? [])
      : []
  const first = years.flatMap((year) => ('reason' in year ? (year.availableFrom ?? []) : [])).sort()[0]
  const reason = boardNever(page, sites)
    ? t('prYearLong')
    : years.length > 0 && years.every((year) => 'reason' in year)
      ? yearFrom(t, locale, first, spanOf(page))
      : undefined
  return {
    compare: compareChoice(t, {
      value,
      change: (next) => change(compareAddress(next)),
      blocked: reason === undefined ? undefined : { year: reason },
    }),
    told: useYearTold(value === 'year' ? reason : undefined),
  }
}
