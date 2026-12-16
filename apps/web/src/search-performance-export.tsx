import { useLayoutEffect, useRef, useState } from 'react'
import type { SearchRowQuery } from '@crawlfoundry/contracts/analytics'
import { Button, Notice } from '@crawlfoundry/ui'
import type { GoogleReport, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { searchMetrics } from './analytics-data.ts'
import { metrics } from './analytics-labels.ts'
import { exportRows } from './delimited.ts'
import { comparison, measuredWindow } from './monitor-report-data.ts'
import { asReport } from './window-report.tsx'
import { sameSearchReport, type Group, type SearchRow } from './search-performance-data.ts'
import { toSearchRow } from './search-performance-detail.tsx'

export function SearchExport({
  data,
  sample,
  source,
  saved,
  group,
  field,
  rows,
  serverQuery,
  serverUnfilteredTotal,
  serverLimited,
}: {
  data: GoogleReport
  sample: boolean
  source: Connection | undefined
  saved: SavedPeriod | undefined
  group: Group
  field: string
  rows: SearchRow[]
  serverQuery?: Omit<SearchRowQuery, 'page' | 'pageSize'> | undefined
  serverUnfilteredTotal?: number | undefined
  serverLimited?: boolean | undefined
}) {
  const { t, client, generation, feed, site } = usePage()
  const controller = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const [error, fail] = useState<unknown>()
  useLayoutEffect(() => () => controller.current?.abort(), [])

  function save(exportList = rows, unfiltered = serverUnfilteredTotal) {
    const current = measuredWindow(data.current)
    const prior = comparison(data)?.period
    const headers = searchMetrics.map((key) => t(metrics[key]) + (key === 'ctr' ? ' (%)' : ''))
    const dates = [t('gpFrom'), t('gpTo')]
    const subset = serverQuery
      ? data.partial || !!serverLimited || group === 'queryPage' || (unfiltered ?? exportList.length) !== exportList.length
      : data.partial || group === 'queryPage' || data.groups[group]?.length !== exportList.length
    const name = (sample ? 'example-' : '') + 'search-console-' + group + '-' + current.to
    exportRows(name, [
      [
        ...(group === 'queryPage' ? [t('msQueryOne'), t('msPageOne')] : [field]),
        ...dates,
        ...headers,
        ...[...dates, ...headers].map((value) => value + ' · ' + t('msPrevious')),
        t('gpSource'),
        t('gpScope'),
      ],
      ...exportList.map((row) => [
        ...(group === 'queryPage' ? [row.query ?? null, row.page ?? null] : [row.page ?? row.query ?? row.id]),
        current.from,
        current.to,
        ...searchMetrics.map((key) => row[key]),
        prior?.from ?? null,
        prior?.to ?? null,
        ...searchMetrics.map((key) => row.prior?.[key] ?? null),
        t(sample ? 'msExampleSite' : 'msSearch'),
        t(subset ? 'gpSelection' : 'gpReport'),
      ]),
    ])
  }
  async function download() {
    if (controller.current || feed.getSnapshot().generation !== generation || !rows.length) return
    if (sample && !source) return save()
    if (sample || !source || !site.modules?.includes('googleSearch')) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setChanged(false)
    fail(undefined)
    try {
      if (serverQuery) {
        const current = await client.source('googleSearch', request.signal)
        const sourceOk =
          current.workspaceId === site.workspaceId &&
          current.source?.provider === 'gsc' &&
          current.source.id === source.id &&
          current.source.target === source.target
        if (request.signal.aborted || feed.getSnapshot().generation !== generation) return
        if (!sourceOk) {
          setChanged(true)
          return
        }
        const collected: SearchRow[] = []
        let expectedFetchedAt: number | null | undefined
        let unfiltered: number | undefined
        let valid = true
        for (let p = 1; p <= 50; p++) {
          const batch = await client.googleSearchRows(
            { ...serverQuery, page: p, pageSize: 1000 },
            request.signal,
          )
          if (request.signal.aborted || feed.getSnapshot().generation !== generation) return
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
          JSON.stringify(asReport(current.series)) === JSON.stringify(data)
      } else if (!saved && source.snapshot === data) {
        const current = await client.source('googleSearch', request.signal)
        valid = sameSearchReport(current, site.workspaceId, source)
      }
      if (request.signal.aborted || feed.getSnapshot().generation !== generation) return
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
        title={sample ? t('msSampleDownload') : t('msExport')}
        disabled={!rows.length || busy || (!sample && !source)}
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
