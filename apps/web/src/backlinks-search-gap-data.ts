import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { SearchGapRow } from '@crawlfoundry/contracts/link-gaps'
import {
  dashboardStart,
  type DashboardSpan,
  type PeriodSeries,
  type SearchResult,
} from '@crawlfoundry/contracts/monitoring'
import type { PeriodRequest, PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import type { Translate } from './messages.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { searchSnapshot } from './source-measurement.ts'

type SearchIndicator = NonNullable<WorkspaceOverview['indicators']>['search']

export function storedSearchPeriodRequest({
  enabled,
  state,
  workspaceId,
  span,
  indicator,
}: {
  enabled: boolean
  state: SourceState | undefined
  workspaceId: WorkspaceId
  span: DashboardSpan
  indicator: SearchIndicator
}): PeriodRequest | undefined {
  if (!enabled) return
  const native = searchSnapshot(state, workspaceId)
  if (!native) return
  const nativeMatches =
    Date.parse(native.current.period.from) === dashboardStart(Date.parse(native.current.period.to), span)
  if (nativeMatches) return
  const history = indicator?.history
  if (
    !history ||
    history.previousAccount ||
    state?.source?.fetchedAt !== indicator?.fetchedAt ||
    !history.saved.some((entry) => entry.span === span)
  )
    return
  return { feature: 'googleSearch', key: history.key, span, refresh: false }
}

function searchPagesFromSeries(series: PeriodSeries | null | undefined) {
  if (series?.kind !== 'search' || series.breakdown?.groups.page === undefined) return
  return {
    pages: series.breakdown.groups.page,
    period: measuredWindow(series.current),
  }
}

export function resolveSearchPeriod({
  enabled,
  state,
  workspaceId,
  span,
  indicator,
  periodResult,
}: {
  enabled: boolean
  state: SourceState | undefined
  workspaceId: WorkspaceId
  span: DashboardSpan
  indicator: SearchIndicator
  periodResult: PeriodResult | null | undefined
}): { status: 'missing' } | { status: 'ready'; pages: readonly SearchResult[]; period: Window } {
  if (!enabled) return { status: 'missing' }
  const native = searchSnapshot(state, workspaceId)
  if (!native) return { status: 'missing' }
  const nativeMatches =
    Date.parse(native.current.period.from) === dashboardStart(Date.parse(native.current.period.to), span)
  if (nativeMatches) {
    if (native.groups.page === undefined) return { status: 'missing' }
    return {
      status: 'ready',
      pages: native.groups.page,
      period: measuredWindow(native.current),
    }
  }
  const request = storedSearchPeriodRequest({ enabled, state, workspaceId, span, indicator })
  if (
    !request ||
    !periodResult ||
    periodResult.workspaceId !== workspaceId ||
    periodResult.feature !== 'googleSearch' ||
    periodResult.span !== span ||
    periodResult.key !== request.key
  )
    return { status: 'missing' }
  const resolved = searchPagesFromSeries(periodResult.series)
  if (!resolved) return { status: 'missing' }
  return { status: 'ready', ...resolved }
}

export function gapCsvRows(
  rows: readonly SearchGapRow[],
  period: Window | undefined,
  t: Translate,
): (string | number | null)[][] {
  return [
    [
      t('msPageOne'),
      t('msClicks'),
      t('msImpressions'),
      t('blDomains'),
      ...(period ? [t('gpFrom'), t('gpTo')] : []),
    ],
    ...rows.map((row) => [
      row.page,
      row.clicks,
      row.impressions,
      row.referringDomains,
      ...(period ? [period.from, period.to] : []),
    ]),
  ]
}
