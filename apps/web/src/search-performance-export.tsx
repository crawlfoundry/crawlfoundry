import { useLayoutEffect, useRef, useState } from 'react'
import type { SearchRowPage, SearchRowQuery, Window } from '@crawlfoundry/contracts/analytics'
import { Button, Notice } from '@crawlfoundry/ui'
import {
  seriesReport,
  type GoogleReport,
  type ReportData,
  type SavedPeriod,
} from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { comparedReport } from './compared-report.ts'
import { earlierName, overviewAgainst, type Against } from './comparison.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { searchMetrics } from './analytics-data.ts'
import { metrics } from './analytics-labels.ts'
import { exportRows } from './delimited.ts'
import { comparison, deliveredWindow } from './monitor-report-data.ts'
import {
  sameExportPage,
  sameSearchReport,
  toSearchRow,
  type DetailedSearchRow,
  type Group,
} from './search-performance-data.ts'

// The year before is no part of the stored report, so only the period itself is checked then.
function sameFigures(stored: ReportData, shown: ReportData, against: Against) {
  const plain = (report: ReportData) =>
    JSON.stringify(comparedReport(report, against === 'previous' ? 'previous' : 'none'))
  return plain(stored) === plain(shown)
}

export function SearchExport({
  data,
  source,
  saved,
  group,
  field,
  rows,
  serverQuery,
  shown,
  earlier,
  beside,
}: {
  data: GoogleReport
  source: Connection | undefined
  saved: SavedPeriod | undefined
  group: Group
  field: string
  rows: DetailedSearchRow[]
  serverQuery?: Omit<SearchRowQuery, 'page' | 'pageSize'> | undefined
  shown?: SearchRowPage | undefined
  // Whether the rows know what they are compared with.
  earlier: boolean
  // The whole weeks of Bing beside the rows. Alone means that Google has no report.
  beside?: { period: Window; alone: boolean } | undefined
}) {
  const place = usePage()
  const { t, client, generation, feed, site } = place
  const against = overviewAgainst(place)
  const controller = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const [error, fail] = useState<unknown>()
  const allowed = !!source || !!beside?.alone
  useLayoutEffect(() => () => controller.current?.abort(), [])

  function save(exportList: DetailedSearchRow[] = rows, unfiltered = shown?.unfilteredTotal) {
    const headers = searchMetrics.map((key) => t(metrics[key]) + (key === 'ctr' ? ' (%)' : ''))
    const dates = [t('gpFrom'), t('gpTo')]
    const subset = serverQuery
      ? data.partial ||
        !!shown?.limited ||
        group === 'queryPage' ||
        (unfiltered ?? exportList.length) !== exportList.length
      : data.partial || group === 'queryPage' || data.groups[group]?.length !== exportList.length
    const google = beside?.alone ? undefined : googleCells(dates, headers)
    const ai = google && group === 'page' && data.searchAi?.status === 'ready' ? data.searchAi : null
    const aiPages = new Map(ai?.pages.map((row) => [row.name, row]))
    const bing = beside && bingCells(beside.period, [...dates, ...headers])
    const file = google
      ? 'search-console-' + group + '-' + google.to
      : 'bing-' + group + '-' + beside?.period.to
    exportRows(file, [
      [
        ...(group === 'queryPage' ? [t('msQueryOne'), t('msPageOne')] : [field]),
        ...(google?.head ?? []),
        ...(ai
          ? [
              ...dates.map((name) => t('kvGoogleAi') + ' · ' + name),
              t('kvAiClicks'),
              t('kvAiImpressions'),
            ]
          : []),
        ...(bing?.head ?? []),
        t('gpSource'),
        t('gpScope'),
      ],
      ...exportList.map((row) => [
        ...(group === 'queryPage'
          ? [row.query ?? null, row.page ?? null]
          : [row.page ?? row.query ?? row.id]),
        ...(google?.cells(row) ?? []),
        ...(ai
          ? [
              ai.current.period.from,
              ai.current.period.to,
              aiPages.get(row.page ?? row.id)?.clicks ?? null,
              aiPages.get(row.page ?? row.id)?.impressions ?? null,
            ]
          : []),
        ...(bing?.cells(row) ?? []),
        [...(google ? [t('msSearch')] : []), ...(bing ? [t('biTitle')] : [])].join(', '),
        t(subset ? 'gpSelection' : 'gpReport'),
      ]),
    ])
  }
  function googleCells(dates: string[], headers: string[]) {
    const current = deliveredWindow(data.current)
    const previous = comparison(data)
    const prior = shown ? (earlier ? shown.previousPeriod : null) : previous && deliveredWindow(previous)
    return {
      to: current.to,
      head: [
        ...dates,
        ...headers,
        ...[...dates, ...headers].map((v) => v + ' · ' + earlierName(t, against)),
      ],
      // A row that only Bing names has no figures at Google, not zero.
      cells: (row: DetailedSearchRow) => [
        ...[current.from, current.to],
        ...searchMetrics.map((key) => (beside && !row.impressions ? null : row[key])),
        ...[prior?.from ?? null, prior?.to ?? null],
        ...searchMetrics.map((key) => row.prior?.[key] ?? null),
      ],
    }
  }
  const bingCells = (period: Window, head: string[]) => ({
    head: head.map((value) => value + ' · Bing'),
    cells: ({ bing }: DetailedSearchRow) => [
      ...[period.from, period.to],
      ...searchMetrics.map((key) => bing?.[key] ?? null),
    ],
  })
  async function unchanged(source: Connection, signal: AbortSignal) {
    const current = await client.source('googleSearch', signal)
    return (
      current.workspaceId === site.workspaceId &&
      current.source?.provider === 'gsc' &&
      current.source.id === source.id &&
      current.source.target === source.target &&
      (!data.searchAi ||
        (current.source.fetchedAt === source.fetchedAt &&
          current.source.snapshot?.kind === 'search' &&
          JSON.stringify(current.source.snapshot.searchAi) === JSON.stringify(data.searchAi)))
    )
  }
  async function download() {
    if (controller.current || feed.getSnapshot().generation !== generation || !rows.length) return
    if (!allowed || !site.modules?.includes('googleSearch')) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setChanged(false)
    fail(undefined)
    try {
      const stale = () => request.signal.aborted || feed.getSnapshot().generation !== generation
      if (serverQuery) {
        const same = !source || (await unchanged(source, request.signal))
        if (stale()) return
        if (!same) {
          setChanged(true)
          return
        }
        const collected: DetailedSearchRow[] = []
        if (!shown || shown.workspaceId !== site.workspaceId || !shown.total) {
          setChanged(true)
          return
        }
        for (let p = 1; collected.length < shown.total; p++) {
          const batch = await client.googleSearchRows(
            { ...serverQuery, page: p, pageSize: 1000 },
            request.signal,
          )
          if (stale()) return
          if (!sameExportPage(shown, batch, p)) {
            setChanged(true)
            return
          }
          for (const item of batch.items) collected.push(toSearchRow(item, earlier))
        }
        save(collected)
        return
      }
      if (!source) return
      // Re-authorize the exact stored rows on export. A matching source alone
      // does not guarantee that its historical breakdown is unchanged.
      const history = site.indicators?.search?.history
      let valid = false
      if (saved && history && !history.previousAccount) {
        const current = await client.sourcePeriod(
          { feature: 'googleSearch', key: history.key, span: saved.span, refresh: false },
          request.signal,
        )
        valid =
          current.fetchedAt === saved.at &&
          current.series?.kind === 'search' &&
          sameFigures(seriesReport(current.series), data, against)
      } else if (!saved && source.snapshot?.current === data.current) {
        const current = await client.source('googleSearch', request.signal)
        valid = sameSearchReport(current, site.workspaceId, source, (fresh, shown) =>
          sameFigures(fresh, shown, against),
        )
      }
      if (stale()) return
      if (valid) save()
      else setChanged(true)
    } catch (reason) {
      if (!request.signal.aborted) fail(reason)
    } finally {
      if (!request.signal.aborted) {
        setBusy(false)
        controller.current = null
      }
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        icon={busy ? 'loading' : 'download'}
        className="count"
        title={t('msExport')}
        disabled={!rows.length || busy || !allowed}
        onClick={() => {
          download().catch((reason: unknown) => fail(reason))
        }}
      >
        {t(busy ? 'gpCheckExport' : 'msExport')}
      </Button>
      {changed && <Notice alert title={t('gpChanged')} tone="amber" />}
      {!!error && <LoadProblem error={error} />}
    </>
  )
}
