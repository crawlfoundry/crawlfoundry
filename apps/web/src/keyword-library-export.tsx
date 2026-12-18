import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import { pageSize, type Filter, type Library } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { LoadProblem } from './evidence.tsx'
import { exportRows } from './delimited.ts'
import { originLabel, readingLabel, toEntry, type Entry } from './keyword-library-data.ts'

const header = [
  'keyword',
  'source',
  'source_at',
  'topic',
  'target_page',
  'priority',
  'lists',
  'market',
  'language',
  'device',
  'location',
  'volume',
  'difficulty',
  'competition',
  'intent',
  'cpc',
  'currency',
  'metrics_source',
  'metrics_at',
  'position',
  'change',
  'url',
  'depth',
  'position_source',
  'position_at',
]
type Props = {
  rows: Entry[]
  tracking: boolean
  selection?: boolean
  scope?: { data: Library; filter: Filter } | undefined
  // From the selection bar: starts at once, all matches minus the unticked ones.
  auto?: { except: ReadonlySet<string>; close: () => void } | undefined
}
export function ExportKeywords({ rows, tracking, selection = false, scope, auto }: Props) {
  const { client, feed, generation, site, t, locale } = usePage()
  const [dialog, open] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [failure, setFailure] = useState<unknown>()
  const request = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => request.current?.abort(), [])
  const sample = !rows[0]?.saved
  const name = (sample ? 'example-alpenrad-' : '') + (tracking ? 'rankings' : 'keywords')
  function cells({ phrase, lists, saved, metrics, position, delta, url }: Entry) {
    return [
      phrase,
      saved ? t(originLabel(saved.source)) : t('krExample'),
      saved?.adoptedAt ? new Date(saved.adoptedAt).toISOString() : null,
      saved?.topic ?? null,
      saved?.targetPage ?? null,
      saved?.priority ?? null,
      lists.join(' | '),
      saved?.market ?? null,
      saved?.language ?? null,
      saved?.device ?? null,
      saved?.location ?? null,
      metrics?.volume ?? null,
      metrics?.difficulty ?? null,
      metrics?.competition ?? null,
      metrics?.intent ?? null,
      metrics?.cpc ? metrics.cpc.minor / 100 : null,
      metrics?.cpc?.currency ?? null,
      saved?.metrics ? t(readingLabel(saved.metrics.source)) : null,
      saved?.metrics ? new Date(saved.metrics.observedAt).toISOString() : null,
      position,
      delta,
      url,
      saved?.position?.depth ?? null,
      saved?.position ? t(readingLabel(saved.position.source)) : null,
      saved?.position ? new Date(saved.position.observedAt).toISOString() : null,
    ]
  }
  function close() {
    request.current?.abort()
    request.current = null
    setProgress(undefined)
    setFailure(undefined)
    open(false)
    auto?.close()
  }
  function downloadPage() {
    if (
      !rows.length ||
      rows.some((row) => Boolean(row.saved) === sample) ||
      feed.getSnapshot().generation !== generation
    )
      return
    exportRows(name, [header, ...rows.map(cells)])
    close()
  }
  function downloadAll() {
    if (!scope || request.current || sample) return
    const { data, filter } = scope
    const controller = new AbortController()
    request.current = controller
    setFailure(undefined)
    setProgress(0)
    collect(data, filter, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) return
      request.current = null
      setFailure(error)
      setProgress(undefined)
    })
  }
  async function collect(data: Library, filter: Filter, signal: AbortSignal) {
    const csv: (string | number | null)[][] = [header]
    const ids = new Set<string>()
    for (let page = 1; page <= Math.ceil(data.total / pageSize); page++) {
      const result = await client.library({ ...filter, page }, signal)
      signal.throwIfAborted()
      if (feed.getSnapshot().generation !== generation || result.workspaceId !== site.workspaceId)
        throw new RequestError('forbidden')
      if (
        result.revision !== data.revision ||
        result.total !== data.total ||
        result.page !== page ||
        !result.items.length
      )
        throw new RequestError('conflict')
      for (const row of result.items) {
        if (ids.has(row.id)) throw new RequestError('conflict')
        ids.add(row.id)
        if (!auto?.except.has(row.id)) csv.push(cells(toEntry(row)))
      }
      setProgress(ids.size)
    }
    if (ids.size !== data.total) throw new RequestError('conflict')
    exportRows(name, csv)
    close()
  }
  const started = useRef(false)
  useEffect(() => {
    if (!auto || started.current) return
    started.current = true
    if (scope) {
      open(true)
      downloadAll()
    } else downloadPage()
  })
  return (
    <>
      {!auto && (
        <Button icon="download" onClick={() => (scope ? open(true) : downloadPage())}>
          {t(selection ? 'klExportSelected' : 'klExport')}
        </Button>
      )}
      {dialog && scope && (
        <Dialog title={t('klExport')} closeLabel={t('close')} close={close}>
          <div className="stack">
            {!auto && <p>{t('klExportHint')}</p>}
            <div className="actions" hidden={!!auto}>
              <Button icon="download" disabled={progress !== undefined} onClick={downloadPage}>
                {t('klExportPage', { count: rows.length })}
              </Button>
              <Button icon="download" disabled={progress !== undefined} onClick={downloadAll}>
                {t('klExportAll', { count: scope.data.total.toLocaleString(locale) })}
              </Button>
            </div>
            {progress !== undefined && (
              <div role="status">
                {t('klExportProgress', {
                  done: progress.toLocaleString(locale),
                  total: scope.data.total.toLocaleString(locale),
                })}
              </div>
            )}
            {failure !== undefined && <LoadProblem error={failure} />}
            <div className="actions end">
              <Button onClick={close}>{t('cancel')}</Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
