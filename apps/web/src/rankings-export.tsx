import { useMemo, useRef, useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import {
  rankingPageLimit,
  type KeywordTableQuery,
  type RankingRow,
  type RankingTable,
} from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ExportDialog } from './export-dialog.tsx'
import { rankingArea } from './export-rankings.ts'
import { tableQuery, type Rankings } from './rankings-data.ts'

// Button of the page head, dialog and ticked rows of the export. The table exports what
// it shows, every other tab all tracked keywords, so the button stands on each of them.
export function useRankingExport(
  r: Rankings,
  {
    query,
    filtered,
    total,
    table,
    blocked,
  }: {
    query: KeywordTableQuery
    filtered: boolean
    total: number
    table: RankingTable | undefined
    blocked: boolean
  },
) {
  const { t } = usePage()
  const [selection, select] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<'head' | 'picked'>()
  const some = (table ? table.total : total) > 0
  // A row was on the screen when it was ticked, so its keyword is known here.
  const seen = useRef(new Map<string, RankingRow>())
  for (const row of table?.items ?? []) seen.current.set(row.id, row)
  return {
    picked: {
      ...{ selection, select, export: () => setOpen('picked') },
      rows: () => [...selection].flatMap((id) => seen.current.get(id) ?? []),
    },
    button: !blocked && total > 0 && (
      <Button
        icon="download"
        className="icon-only"
        disabled={!some}
        aria-label={t('klExport')}
        title={t('klExport')}
        onClick={() => setOpen('head')}
      />
    ),
    dialog: !blocked && some && open && (
      <ExportRankings
        r={r}
        query={table ? query : tableQuery(r, {})}
        total={table ? table.total : total}
        page={table?.items}
        selection={selection}
        fromSelection={open === 'picked'}
        filtered={!!table && filtered}
        close={() => setOpen(undefined)}
      />
    ),
  }
}

function ExportRankings({
  r,
  query,
  total,
  page,
  selection,
  fromSelection,
  filtered,
  close,
}: {
  r: Rankings
  query: KeywordTableQuery
  // Every match of the query. The dialog names this number before the export.
  total: number
  // The visible rows of the table. The overview has none.
  page: RankingRow[] | undefined
  selection: ReadonlySet<string>
  fromSelection: boolean
  filtered: boolean
  close: () => void
}) {
  const { feed, generation, site, t, locale } = usePage()
  const area = useMemo(() => rankingArea({ t, locale, domain: site.domain }), [t, locale, site.domain])
  // Reads page by page until every wanted row is there. A list that changes in
  // between could drop or repeat a keyword, so that ends the export.
  async function collect(
    query: KeywordTableQuery,
    signal: AbortSignal,
    done: (rows: Map<string, RankingRow>, total: number) => boolean,
  ) {
    const rows = new Map<string, RankingRow>()
    let known: number | undefined
    for (let page = 1; ; page++) {
      const result = await r.api.keywords(
        { ...query, facets: false, page, pageSize: rankingPageLimit },
        signal,
      )
      signal.throwIfAborted()
      if (feed.getSnapshot().generation !== generation || result.workspaceId !== site.workspaceId)
        throw new RequestError('forbidden')
      known ??= result.total
      if (result.total !== known || result.page !== page) throw new RequestError('conflict')
      for (const row of result.items) {
        if (rows.has(row.id)) throw new RequestError('conflict')
        rows.set(row.id, row)
      }
      if (done(rows, known)) return rows
      if (!result.items.length || rows.size >= known) throw new RequestError('conflict')
    }
  }
  // Ticked rows stay ticked under another filter, so all keywords are searched.
  async function ticked(signal: AbortSignal) {
    const rows = new Map(page?.map((row) => [row.id, row]))
    const every = (list: Map<string, RankingRow>) => [...selection].every((id) => list.has(id))
    const found = every(rows) ? rows : await collect(tableQuery(r, {}), signal, every)
    return [...found.values()].filter((row) => selection.has(row.id))
  }
  return (
    <ExportDialog
      area={area}
      initial={fromSelection ? 'picked' : 'all'}
      filtered={filtered}
      close={close}
      scopes={{
        ...(page && {
          picked: { count: selection.size, load: ticked },
          page: { count: page.length, load: () => page },
        }),
        all: {
          count: total,
          load: async (signal, progress) => [
            ...(
              await collect(query, signal, (rows, known) => {
                if (known !== total) throw new RequestError('conflict')
                progress(rows.size)
                return rows.size === known
              })
            ).values(),
          ],
        },
      }}
    />
  )
}
