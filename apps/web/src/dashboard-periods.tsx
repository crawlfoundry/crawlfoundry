import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  calendarMonths,
  reportSpans,
  dashboardStart,
  type DashboardSpan,
} from '@crawlfoundry/contracts/monitoring'
import type { PeriodRequest, PeriodResult } from '@crawlfoundry/contracts/sources'
import { Button } from '@crawlfoundry/ui'
import { useQueries } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { workspaceApi, errorLabel, RequestError } from './api.ts'
import type { Page } from './context.ts'
import { type Period, type Source, type SavedReadings } from './dashboard-data.ts'
import type { Label, Translate } from './messages.ts'
import { sourceIssue } from './source-info.tsx'

type Board = Pick<Page, 't' | 'generation' | 'data' | 'feed'>
type Metric = Exclude<Source, 'a'>
type Target = {
  site: WorkspaceOverview
  field: Metric
  request: Omit<PeriodRequest, 'refresh'>
  at: number | undefined
  canRefresh: boolean
}

export function periodName(t: Translate, n: DashboardSpan) {
  const months = calendarMonths(n)
  if (months === 1) return t('dbMonth')
  return months ? t('dbMonths', { n: months }) : t('dbDays', { n })
}

export function periodOptions(t: Translate) {
  return reportSpans.map((n) => ({ value: `${n}` as const, label: periodName(t, n) }))
}

const reportFor = (site: WorkspaceOverview, key: Metric) =>
  site.indicators?.[key === 'g' ? 'search' : 'traffic']

function targetsFor(sites: WorkspaceOverview[], period: Period) {
  const span = reportSpans.find((n) => String(n) === period)
  if (!span) return []
  const targets: Target[] = []
  for (const site of sites)
    for (const field of ['b', 'g'] as const) {
      const report = reportFor(site, field)
      const feature = field === 'b' ? 'monitoring' : 'googleSearch'
      if (
        !report?.current ||
        !report.history ||
        report.history.previousAccount ||
        !site.modules?.includes(feature) ||
        Date.parse(report.current.period.from) ===
          dashboardStart(Date.parse(report.current.period.to), span)
      )
        continue
      const { key, saved, canRefresh } = report.history
      targets.push({
        site,
        field,
        request: { feature, key, span },
        canRefresh,
        at: saved.find((p) => p.span === span)?.at,
      })
    }
  return targets
}

async function retrieve(session: string, target: Target, refresh: boolean, signal: AbortSignal) {
  const { site, request } = target
  const data = await workspaceApi(session, site).sourcePeriod({ ...request, refresh }, signal)
  if (!refresh && data.series && data.fetchedAt !== target.at) throw new RequestError('proxy')
  return data
}

// Selecting a date or following a link may only read stored data.
export function useDashboardPeriods(page: Board, sites: WorkspaceOverview[], period: Period) {
  const targets = targetsFor(sites, period)
  const saved = targets.filter((t) => t.at !== undefined)
  const queries = useQueries({
    queries: saved.map((target) => {
      const { site, request, at } = target
      return {
        queryKey: [
          'feature',
          page.generation,
          site.workspaceId,
          site.accessRevision,
          site.revision,
          'dashboard-period',
          request.key,
          request.span,
          at,
        ],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          try {
            return await retrieve(page.data.identity.session, target, false, signal)
          } catch (error) {
            if (
              !signal.aborted &&
              error instanceof RequestError &&
              ['unauthorized', 'forbidden', 'not_found', 'conflict'].includes(error.code)
            )
              page.feed.refresh()
            throw error
          }
        },
        retry: false,
        gcTime: 0,
      }
    }),
  })
  const readings = new Map<string, SavedReadings>()
  const pending = new Set<Target>(),
    failed = new Set<Target>()
  saved.forEach((target, i) => {
    const query = queries[i]
    if (query?.isError || !query?.data) {
      if (query?.isError) failed.add(target)
      else pending.add(target)
      return
    }
    const id = target.site.workspaceId
    const row = readings.get(id) ?? {}
    row[target.field] = query.data
    readings.set(id, row)
  })
  function controls(source: Source, ids: string[]) {
    const visible = new Set(ids)
    const scope = targets.filter((t) => t.field === source && visible.has(t.site.workspaceId))
    if (!scope.length) return null
    const key = JSON.stringify([
      page.generation,
      source,
      period,
      scope.map((t) => [t.request.key, t.site.accessRevision, t.canRefresh]),
    ])
    return (
      <PeriodFetch
        key={key}
        page={page}
        scope={scope}
        readings={readings}
        loading={scope.some((t) => pending.has(t))}
        retry={
          scope.some((t) => failed.has(t))
            ? () => {
                for (const t of scope)
                  if (failed.has(t)) queries[saved.indexOf(t)]?.refetch().catch(() => undefined)
                page.feed.refresh()
              }
            : undefined
        }
      />
    )
  }
  return { readings, controls }
}

function PeriodFetch({
  page,
  scope,
  readings,
  loading,
  retry,
}: {
  page: Board
  scope: Target[]
  readings: Map<string, SavedReadings>
  loading: boolean
  retry: (() => void) | undefined
}) {
  const { t } = page
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const [busy, setBusy] = useState('')
  const [problems, setProblems] = useState<{ domain: string; label: Label }[]>([])
  const result = (target: Target): PeriodResult | undefined =>
    readings.get(target.site.workspaceId)?.[target.field]
  const missing = scope.filter(
    (t) => !t.at || result(t)?.series === null || result(t)?.stale || result(t)?.issue,
  )
  const allowed = missing.filter((t) => t.canRefresh)
  async function refresh() {
    if (controller.current || !allowed.length) return
    const run = new AbortController()
    controller.current = run
    setProblems([])
    for (const target of allowed) {
      if (run.signal.aborted) return
      const domain = target.site.domain
      setBusy(domain)
      let label: Label | undefined
      try {
        const data = await retrieve(page.data.identity.session, target, true, run.signal)
        if (data.issue) label = sourceIssue[data.issue]
      } catch (error) {
        label = errorLabel(error)
      }
      if (run.signal.aborted) return
      if (label) setProblems((list) => [...list, { domain, label }])
    }
    controller.current = null
    setBusy('')
    page.feed.refresh()
  }
  const first = allowed[0]
  if (!busy && !missing.length && !retry && !loading) return null
  const headline = retry
    ? 'dbPeriodLocal'
    : loading
      ? 'loading'
      : !first
        ? 'dbPeriodMissingReader'
        : missing.some((t) => !t.at)
          ? 'dbPeriodMissing'
          : missing.some((t) => result(t)?.issue)
            ? 'scStale'
            : 'dbPeriodUpdate'
  return (
    <div className="db-period">
      <div role="status">
        {busy ? t('dbPeriodFetching', { name: busy }) : t(headline)}
        {!busy && first && (
          <span className="db-muted" title={allowed.map((t) => t.site.domain).join(', ')}>
            {allowed.length === 1
              ? first.site.domain
              : t('dbPeriodMore', { name: first.site.domain, n: allowed.length - 1 })}
          </span>
        )}
        {problems.map(({ domain, label }, i) => (
          <div key={i}>
            {domain} · {t(label)}
          </div>
        ))}
      </div>
      {retry && <Button onClick={retry}>{t('retry')}</Button>}
      {first && (
        <Button
          icon="refresh"
          disabled={!!busy || loading}
          onClick={() => {
            refresh().catch((error: unknown) => {
              controller.current = null
              setBusy('')
              setProblems([{ domain: first.site.domain, label: errorLabel(error) }])
            })
          }}
        >
          {allowed.length === 1 ? t('dbFetchPeriod') : t('dbFetchSites', { n: allowed.length })}
        </Button>
      )}
    </div>
  )
}
