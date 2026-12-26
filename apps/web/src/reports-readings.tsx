import { useState } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { reportWindow, type ReportReadings } from '@crawlfoundry/contracts/shared-reports'
import { usePage } from './context.ts'
import { useDocuments } from './documents.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { defaultStep, periodStep } from './period.ts'
import { reportApi } from './reports-api.ts'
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

export function useReportPeriod() {
  const { search } = usePage()
  const span = periodStep(search.zeit) ?? defaultStep
  const readAt = Date.now()
  return { span, readAt, period: reportWindow({ span, readAt }) as Window }
}

// The stored figures of the selected period from the server, the same ones a saved report gets.
// Both measurement sources load a missing period first, then the server reads again.
export function useReportSnapshot(rival?: DocumentId) {
  const { t, site, data } = usePage()
  const { period } = useReportPeriod()
  const api = reportApi(data.identity.session, site)
  const monitoring = useReportSource('monitoring')
  const googleSearch = useReportSource('googleSearch')
  const loaded = [monitoring, googleSearch].map((s) => s.reading?.source?.fetchedAt ?? null)
  const query = useSiteQuery(['report-snapshot', period, rival ?? null, loaded], (signal) =>
    api.snapshot({ period, ...(rival && { rival }) }, signal),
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
    loading: monitoring.loading || googleSearch.loading || query.isLoading,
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
