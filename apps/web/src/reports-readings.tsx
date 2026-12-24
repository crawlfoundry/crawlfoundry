import { useState } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useBrowse, useDocuments } from './documents.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { useLatestBacklinks } from './backlinks-source.ts'
import { periodStart } from './period.ts'
import { useReportSource } from './reports-range.tsx'
import { matchesComparison, overlaps } from './domains-data.ts'
import { deadline, visibleWork } from './action-data.ts'
import { useDeadlines } from './evidence.tsx'
import { usePackages } from './use-packages.ts'
import { useImpact } from './action-api.ts'
import { reportWindow, type Readings } from './reports-data.ts'
import { useRankDepth } from './reports-rankings.ts'

export function useReportReadings() {
  const { t, site, client, search } = usePage()
  const now = Date.now()
  const span = search.zeit ?? '30'
  const since = periodStart(span, now)
  const work = usePackages()
  const impact = useImpact()
  const expiredThrough = useDeadlines(work.data?.map(deadline) ?? [])
  const monitoring = useReportSource('monitoring')
  const googleSearch = useReportSource('googleSearch')
  const tracked = { tracked: true, order: 'changed', desc: true, page: 1, since } as const
  const keywords = useSiteQuery(
    ['library', tracked],
    (signal) => client.library(tracked, signal),
    site.modules?.includes('keywords') ?? false,
  )
  const band = {
    tracked: true,
    positionBand: 'pos11_20',
    order: 'position',
    desc: false,
    page: 1,
  } as const
  const near = useSiteQuery(
    ['library', band],
    (signal) => client.library(band, signal),
    site.modules?.includes('keywords') ?? false,
  )
  const visibility = useSiteQuery(
    ['visibility', { page: 1 }],
    (signal) => client.visibility({ page: 1 }, signal),
    site.modules?.includes('visibility') ?? false,
  )
  const links = useLatestBacklinks()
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
  const comparison = useSiteQuery(
    ['reports', 'comparison', rival?.value, since],
    async (signal) => {
      if (!rival) return null
      const record = await client.document('competitor', rival.value, signal)
      if (
        record.workspaceId !== site.workspaceId ||
        record.id !== rival.value ||
        record.body.kind !== 'competitor'
      )
        throw new RequestError('proxy')
      const { domain, market } = record.body
      if (overlaps(domain, [site.domain])) return null
      const settings = await client.settings(signal)
      if (settings.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const { language } = settings
      const results = await client.compare(
        { domains: [domain], page: 1, device: 'desktop', language, market, location: null, since },
        signal,
      )
      if (!matchesComparison(results, site, [domain], since)) throw new RequestError('proxy')
      return { domain, market, language, results }
    },
    !!rival,
  )
  const rankDepth = useRankDepth(reportWindow({ span, readAt: now }), now)
  const area = useBrowse(
    { kind: 'areaMeasurement', page: 1 },
    site.modules?.includes('keywords') ?? false,
  )
  const local = area.isError
    ? undefined
    : (area.data?.items ?? []).flatMap((item) =>
        item.workspaceId === site.workspaceId && item.area ? [item.area] : [],
      )
  function availableReadings(): Readings {
    return {
      work: work.isError ? undefined : visibleWork(work.data ?? [], expiredThrough),
      impact: impact.isError ? undefined : (impact.data?.view ?? undefined),
      monitoring: monitoring.reading,
      googleSearch: googleSearch.reading,
      keywords: keywords.isError ? undefined : keywords.data,
      near: near.isError || near.data?.workspaceId !== site.workspaceId ? undefined : near.data,
      readAt: now,
      span,
      visibility: visibility.isError ? undefined : visibility.data,
      links: links.isSuccess ? (links.data ?? undefined) : undefined,
      rival: !comparison.isError && rival ? (comparison.data ?? undefined) : undefined,
      rankDepth: rankDepth.value,
      local,
    }
  }
  const sources = [
    { query: work, label: t('rpWork') },
    { query: impact, label: t('acImpact') },
    { query: monitoring.query, label: t('monitoring') },
    { query: googleSearch.query, label: t('googleSearch') },
    { query: keywords, label: t('rankings') },
    { query: visibility, label: t('visibility') },
    { query: links, label: t('blTitle') },
    { query: competitors, label: t('competition') },
    { query: comparison, label: t('competition') },
  ]
  return {
    readings: availableReadings(),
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
    missingRivalResults: comparison.isSuccess && !comparison.data?.results.rows.length,
    loading: monitoring.loading || googleSearch.loading || sources.some(({ query }) => query.isLoading),
    hints: [monitoring.hint, googleSearch.hint],
    problems: sources
      .filter(({ query }) => query.isError)
      .map(({ query, label }) => (
        <Notice
          key={label}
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
      )),
  }
}
