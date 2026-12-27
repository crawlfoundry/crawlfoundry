import { useState } from 'react'
import { calendarDay, periodWindow } from '@crawlfoundry/contracts/monitoring'
import { Button, Notice } from '@crawlfoundry/ui'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { reportWindow, type ReportReadings } from '@crawlfoundry/contracts/shared-reports'
import { usePage } from './context.ts'
import { useDocuments } from './documents.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { defaultStep, periodStep, periodSteps } from './period.ts'
import { reportApi } from './reports-api.ts'
import { day, useSourceStates } from './reports-board.tsx'
import { useReportSource } from './reports-range.tsx'

type Query = { isError: boolean; refetch: () => Promise<unknown> }
function Unavailable({ query, label }: { query: Query; label: string }) {
  const { t } = usePage()
  return (
    <Notice
      title={t('rpUnavailable', { source: label })}
      tone="amber"
      action={
        <Button
          icon="refresh"
          onClick={() => {
            query.refetch().catch(() => undefined)
          }}
        >
          {t('retry')}
        </Button>
      }
    />
  )
}

// Clicks and visits are complete up to yesterday, so a period ends there. A website without them
// has nothing to wait for: its period includes what was measured today, and as long as nobody
// chose one it reaches back to the newest measurement.
export function useReportPeriod() {
  const { search } = usePage()
  const { states, loading } = useSourceStates()
  const measured = (key: string) => states.some((state) => state.key === key && state.at !== null)
  const daily = measured('googleSearch') || measured('visitors')
  const readAt = Date.now() + (daily ? 0 : day)
  const newest = calendarDay(Math.max(0, ...states.map((state) => state.at ?? 0)))
  const reaching = periodSteps.find(
    (step) =>
      Number(step) >= Number(defaultStep) && periodWindow(Number(step), readAt).current.from <= newest,
  )
  const span = periodStep(search.zeit) ?? (daily ? undefined : reaching) ?? defaultStep
  return { span, readAt, loading, period: reportWindow({ span, readAt }) as Window }
}

// The stored figures of the selected period from the server, the same ones a saved report gets.
// Both measurement sources load a missing period first, then the server reads again.
export function useReportSnapshot(rival?: DocumentId) {
  const { t, site, data } = usePage()
  const { period, loading } = useReportPeriod()
  const api = reportApi(data.identity.session, site)
  const monitoring = useReportSource('monitoring')
  const googleSearch = useReportSource('googleSearch')
  const loaded = [monitoring, googleSearch].map((s) => s.reading?.source?.fetchedAt ?? null)
  const query = useSiteQuery(
    ['report-snapshot', period, rival ?? null, loaded],
    (signal) => api.snapshot({ period, ...(rival && { rival }) }, signal),
    !loading,
  )
  const sources = [
    { query: monitoring.query, label: t('monitoring') },
    { query: googleSearch.query, label: t('googleSearch') },
    { query, label: t('rpTitle') },
  ]
  return {
    snapshot: query.isError ? undefined : query.data,
    monitoring,
    googleSearch,
    loading: loading || monitoring.loading || googleSearch.loading || query.isLoading,
    problems: sources
      .filter(({ query }) => query.isError)
      .map(({ query, label }) => <Unavailable key={label} query={query} label={label} />),
  }
}

// The editor also shows how each measurement source covers the period, so it reads both directly.
export function useReportReadings() {
  const { t, site } = usePage()
  const { span, readAt } = useReportPeriod()
  const [choice, choose] = useState('')
  const [rivalPage, setRivalPage] = useState<number>()
  const competitors = useDocuments(
    'competitor',
    rivalPage ?? 1,
    '',
    site.modules?.includes('competition') === true && site.modules.includes('keywords'),
  )
  const options = competitors.isError
    ? []
    : (competitors.data?.items ?? [])
        .filter((r) => r.workspaceId === site.workspaceId && r.kind === 'competitor')
        .map((r) => ({ value: r.id, label: r.title }))
  const rival = options.find((r) => r.value === choice) ?? options[0]
  const { snapshot, monitoring, googleSearch, loading, problems } = useReportSnapshot(rival?.value)
  const readings = {
    ...snapshot?.readings,
    window: undefined,
    readAt,
    span,
    monitoring: monitoring.reading,
    googleSearch: googleSearch.reading,
  } satisfies ReportReadings
  return {
    site: snapshot?.site ?? { ...site, latest: null },
    readings,
    hasSnapshot: monitoring.hasSnapshot || googleSearch.hasSnapshot,
    rival,
    options,
    choose,
    rivalPage,
    rivalCount: competitors.data?.total ?? 0,
    turnPage: (page: number) => {
      choose('')
      setRivalPage(page)
    },
    missingRivalResults:
      !!rival && !!snapshot?.readings.rival && !snapshot.readings.rival.results.rows.length,
    loading: loading || competitors.isLoading,
    hints: [monitoring.hint, googleSearch.hint],
    problems: [
      ...problems,
      ...(competitors.isError
        ? [<Unavailable key="rival" query={competitors} label={t('competition')} />]
        : []),
    ],
  }
}
