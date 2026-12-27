import { useMemo } from 'react'
import { Dialog, Loading } from '@crawlfoundry/ui'
import type {
  BacklinkTable,
  BacklinkTableName,
  BacklinkTableQuery,
} from '@crawlfoundry/contracts/backlinks'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ExportDialog } from './export-dialog.tsx'
import { backlinkAreas, loadedText, type AnyBacklink, type BacklinkRows } from './export-backlinks.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { ownSources, useBacklinkMerged, useBacklinks, type BacklinkTarget } from './backlinks-state.ts'

const pageSize = 100
type Saved<R> = { date: string | null; total: number; page: number; rows: R[]; workspaceId: string }

// Every page of one saved list. Another day or size in between is another list.
function useCollect() {
  const { feed, generation, site } = usePage()
  return async <R,>(
    first: { date: string | null; total: number },
    read: (page: number) => Promise<Saved<R>>,
    signal: AbortSignal,
    progress: (done: number) => void,
  ) => {
    const rows: R[] = []
    for (let page = 1; rows.length < first.total; page++) {
      const batch = await read(page)
      signal.throwIfAborted()
      if (feed.getSnapshot().generation !== generation || batch.workspaceId !== site.workspaceId)
        throw new RequestError('forbidden')
      if (
        batch.date !== first.date ||
        batch.total !== first.total ||
        batch.page !== page ||
        !batch.rows.length
      )
        throw new RequestError('conflict')
      rows.push(...batch.rows)
      progress(rows.length)
    }
    if (rows.length !== first.total) throw new RequestError('conflict')
    return rows
  }
}

// A list longer than the view comes part by part, a thousand saved rows each. The server
// filters and sorts every part on its own, so the order is made here once all of them arrived.
function useCollectParts() {
  const { feed, generation, site } = usePage()
  return async <T extends BacklinkTableName>(
    first: Pick<BacklinkTable, 'date' | 'excerpt'>,
    { sort, descending = true }: BacklinkTableQuery,
    read: (pick: { part: number } | { rest: number }) => Promise<Page<T>>,
    signal: AbortSignal,
    progress: (done: number) => void,
  ) => {
    const { parts, rows: stored, rest = 0 } = first.excerpt ?? { parts: 0, rows: 0 }
    const found = new Map<string, BacklinkRows[T]>()
    // The links fetched for single domains stand beside the list and follow its parts.
    for (let step = 1; step <= parts + rest; step++) {
      const batch = await read(step <= parts ? { part: step } : { rest: step - parts })
      signal.throwIfAborted()
      if (feed.getSnapshot().generation !== generation || batch.workspaceId !== site.workspaceId)
        throw new RequestError('forbidden')
      if (
        batch.date !== first.date ||
        batch.rows.length !== batch.total ||
        (step <= parts && (batch.excerpt?.parts !== parts || batch.excerpt.rows !== stored))
      )
        throw new RequestError('conflict')
      // The pages of a supplier can overlap. Every entry leaves once.
      for (const row of batch.rows) if (!found.has(nameOf(row))) found.set(nameOf(row), row)
      progress(step <= parts ? Math.min(step * 1000, stored) : found.size)
    }
    const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
    const valueOf = (row: AnyBacklink) =>
      (row as Record<string, unknown>)[sort ?? ('from' in row ? 'authority' : 'links')] ?? null
    return [...found.values()].sort((a, b) => {
      const [x, y] = [valueOf(a), valueOf(b)]
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      const delta =
        typeof x === 'number' && typeof y === 'number'
          ? x - y
          : collator.compare(x as string, y as string)
      return descending ? -delta : delta
    })
  }
}
const nameOf = (row: AnyBacklink) =>
  'from' in row
    ? row.from + '\n' + row.to
    : 'domain' in row
      ? row.domain
      : 'url' in row
        ? row.url
        : JSON.stringify(row.anchor)

type Query<T> = BacklinkTableQuery & { table: T }
// One page of the list the query names. The server answers with that list only.
type Page<T extends BacklinkTableName> = Omit<BacklinkTable, 'table' | 'rows'> & {
  rows: BacklinkRows[T][]
}
const pageOf = <T extends BacklinkTableName>(table: T, data: BacklinkTable): Page<T> => {
  if (data.table !== table) throw new RequestError('conflict')
  const rows: AnyBacklink[] = data.rows
  return { ...data, rows: rows as BacklinkRows[T][] }
}
export function ExportBacklinks<T extends BacklinkTableName>({
  target,
  query,
  data,
  picked,
  fromSelection = false,
  filtered = false,
  close,
}: {
  target: BacklinkTarget
  query: Query<T>
  // The visible page. The situation has no table and offers all rows only.
  data: BacklinkTable
  picked?: BacklinkRows[T][]
  fromSelection?: boolean
  filtered?: boolean
  close: () => void
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const collect = useCollect()
  const collectParts = useCollectParts()
  const { rows, domain, date, excerpt } = pageOf(query.table, data)
  const reported = (data.reported ?? 0) > (excerpt?.rows ?? data.total) ? data.reported : null
  const { part } = target
  const own = useBacklinkMerged(ownSources, query.others === true).data?.sources
  const area = useMemo(
    () =>
      backlinkAreas[query.table]({
        t,
        locale,
        domain,
        date,
        span: target.span,
        reported,
        ...(part && { part: { target: part, loaded: loadedText(data, t, locale) } }),
        ...('fromLinks' in data && data.fromLinks === true && { fromLinks: true }),
        ...(data.fetched && { fetched: data.fetched }),
        ...(own && { own: { search: own.search.date, visits: own.visits } }),
      }),
    [t, locale, query.table, domain, date, target.span, reported, part, data, own],
  )
  return (
    <ExportDialog
      area={area}
      initial={fromSelection ? 'picked' : 'all'}
      filtered={filtered}
      close={close}
      scopes={{
        ...(picked && {
          picked: { count: picked.length, load: () => picked },
          page: { count: rows.length, load: () => rows },
        }),
        all: {
          // How many links single domains add is known once they are read.
          count: excerpt ? excerpt.rows + (excerpt.rest ?? 0) * 1000 : data.total,
          most: !!excerpt && (filtered || !!part || !!excerpt.rest),
          load: (signal, progress) =>
            excerpt
              ? collectParts<T>(
                  data,
                  query,
                  async (pick) => pageOf(query.table, await api.table({ ...query, ...pick }, signal)),
                  signal,
                  progress,
                )
              : collect<BacklinkRows[T]>(
                  data,
                  async (page) =>
                    pageOf(query.table, await api.table({ ...query, page, size: pageSize }, signal)),
                  signal,
                  progress,
                ),
        },
      }}
    />
  )
}

// The situation shows cards instead of a list. Its export is the list behind them.
export function ExportSituation({ target, close }: { target: BacklinkTarget; close: () => void }) {
  const { t } = usePage()
  const api = useBacklinks()
  const query = {
    table: 'domains',
    domain: target.domain,
    span: target.span,
    ...(target.at && { at: target.at }),
    ...(target.part && { target: target.part }),
    ...(target.own && !target.part && !target.at && { others: true }),
    sort: 'authority',
  } as const
  const first = useSiteQuery(['backlinks-export', query], (signal) => api.table(query, signal))
  // The rows of a folder or page are counted from saved links.
  const missing = !!target.part && first.data?.date === null
  if (first.data && !missing)
    return <ExportBacklinks target={target} query={query} data={first.data} close={close} />
  return (
    <Dialog title={t('exTitle', { area: t('b2Table_domains') })} closeLabel={t('close')} close={close}>
      {missing ? (
        <p className="sub">{t('tgNeedsLinks')}</p>
      ) : first.isError ? (
        <LoadProblem query={first} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Dialog>
  )
}
