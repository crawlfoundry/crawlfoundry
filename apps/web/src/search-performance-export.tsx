import { useLayoutEffect, useRef, useState } from 'react'
import type { SearchRowQuery, Window } from '@crawlfoundry/contracts/analytics'
import { Button, Notice } from '@crawlfoundry/ui'
import { seriesReport, type GoogleReport, type SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { searchMetrics } from './analytics-data.ts'
import { metrics } from './analytics-labels.ts'
import { exportRows } from './delimited.ts'
import { comparison, deliveredWindow } from './monitor-report-data.ts'
import {
  sameSearchReport,
  toSearchRow,
  type DetailedSearchRow,
  type Group,
} from './search-performance-data.ts'

export function SearchExport({
  data,
  source,
  saved,
  group,
  field,
  rows,
  serverQuery,
  serverUnfilteredTotal,
  serverLimited,
  beside,
}: {
  data: GoogleReport
  source: Connection | undefined
  saved: SavedPeriod | undefined
  group: Group
  field: string
  rows: DetailedSearchRow[]
  serverQuery?: Omit<SearchRowQuery, 'page' | 'pageSize'> | undefined
  serverUnfilteredTotal?: number | undefined
  serverLimited?: boolean | undefined
  // The whole weeks of Bing beside the rows. Alone means that Google has no report.
  beside?: { period: Window; alone: boolean } | undefined
}) {
  const { t, client, generation, feed, site } = usePage()
  const controller = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const [error, fail] = useState<unknown>()
  const allowed = !!source || !!beside?.alone
  useLayoutEffect(() => () => controller.current?.abort(), [])

  function save(exportList: DetailedSearchRow[] = rows, unfiltered = serverUnfilteredTotal) {
    const headers = searchMetrics.map((key) => t(metrics[key]) + (key === 'ctr' ? ' (%)' : ''))
    const dates = [t('gpFrom'), t('gpTo')]
    const subset = serverQuery
      ? data.partial ||
        !!serverLimited ||
        group === 'queryPage' ||
        (unfiltered ?? exportList.length) !== exportList.length
      : data.partial || group === 'queryPage' || data.groups[group]?.length !== exportList.length
    const google = beside?.alone ? undefined : googleCells(dates, headers)
    const bing = beside && bingCells(beside.period, [...dates, ...headers])
    const file = google
      ? 'search-console-' + group + '-' + google.to
      : 'bing-' + group + '-' + beside?.period.to
    exportRows(file, [
      [
        ...(group === 'queryPage' ? [t('msQueryOne'), t('msPageOne')] : [field]),
        ...(google?.head ?? []),
        ...(bing?.head ?? []),
        t('gpSource'),
        t('gpScope'),
      ],
      ...exportList.map((row) => [
        ...(group === 'queryPage'
          ? [row.query ?? null, row.page ?? null]
          : [row.page ?? row.query ?? row.id]),
        ...(google?.cells(row) ?? []),
        ...(bing?.cells(row) ?? []),
        [...(google ? [t('msSearch')] : []), ...(bing ? [t('biTitle')] : [])].join(', '),
        t(subset ? 'gpSelection' : 'gpReport'),
      ]),
    ])
  }
  function googleCells(dates: string[], headers: string[]) {
    const current = deliveredWindow(data.current)
    const previous = comparison(data)
    const prior = previous && deliveredWindow(previous)
    return {
      to: current.to,
      head: [...dates, ...headers, ...[...dates, ...headers].map((v) => v + ' · ' + t('msPrevious'))],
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
      current.source.target === source.target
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
        let expectedFetchedAt: number | null | undefined
        let unfiltered: number | undefined
        let valid = true
        for (let p = 1; p <= 50; p++) {
          const batch = await client.googleSearchRows(
            { ...serverQuery, page: p, pageSize: 1000 },
            request.signal,
          )
          if (stale()) return
          if (batch.source === 'none') {
            valid = false
            break
          }
          if (expectedFetchedAt === undefined) expectedFetchedAt = batch.fetchedAt
          else if (batch.fetchedAt !== expectedFetchedAt) {
            valid = false
            break
          }
          unfiltered = batch.unfilteredTotal
          for (const item of batch.items) collected.push(toSearchRow(item))
          if (collected.length >= batch.total || batch.items.length < 1000) break
        }
        if (valid) save(collected, unfiltered)
        else setChanged(true)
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
          JSON.stringify(seriesReport(current.series)) === JSON.stringify(data)
      } else if (!saved && source.snapshot === data) {
        const current = await client.source('googleSearch', request.signal)
        valid = sameSearchReport(current, site.workspaceId, source)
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
