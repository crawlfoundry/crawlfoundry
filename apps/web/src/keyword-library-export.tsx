import { useMemo, useState } from 'react'
import { ToolButton } from '@crawlfoundry/ui'
import {
  largestPage,
  type Filter,
  type KeywordRow,
  type Library,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ExportDialog } from './export-dialog.tsx'
import { keywordArea } from './export-keywords.ts'
import { toEntry } from './keyword-library-data.ts'
import { placeName } from './place-names.ts'
import { selection } from './keyword-library-state.ts'

// Sorting and paging do not narrow a list, every other field does.
const narrowed = (filter: Filter) =>
  Object.values(selection(filter)).some((value) => value !== undefined)

// all: every match except the unticked ones. Otherwise the ticked rows.
export type PickedKeywords = { rows: KeywordRow[]; all: boolean; except: readonly string[] }

// The page head. An empty result has nothing to export.
export function ExportButton(scope: { data: Library; filter: Filter; picked: PickedKeywords }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  if (!scope.data.total) return null
  return (
    <>
      <ToolButton icon="download" label={t('klExport')} onClick={() => setOpen(true)} />
      {open && <ExportKeywords {...scope} close={() => setOpen(false)} />}
    </>
  )
}

export function ExportKeywords({
  data,
  filter,
  picked,
  fromSelection = false,
  close,
}: {
  // The visible page with the size of the whole result.
  data: Library
  filter: Filter
  picked: PickedKeywords
  fromSelection?: boolean
  close: () => void
}) {
  const { client, feed, generation, site, t, locale } = usePage()
  const place = data.local?.place
  const town = place ? placeName(place, locale) : undefined
  const leading = data.suppliers?.leading
  const area = useMemo(
    () =>
      keywordArea({
        ...{ t, locale, domain: site.domain, town, eurPerUsd: site.eurPerUsd },
        suppliers: leading && { leading, picked: filter.supplier },
      }),
    [t, locale, site.domain, site.eurPerUsd, town, leading, filter.supplier],
  )
  // Reads every page of one unchanged result. A change in between must not
  // drop or repeat a keyword, so it ends the export with a conflict.
  async function collect(signal: AbortSignal, progress: (done: number) => void) {
    const rows: KeywordRow[] = []
    const ids = new Set<string>()
    for (let page = 1; page <= Math.ceil(data.total / largestPage); page++) {
      const result = await client.library({ ...filter, page, size: largestPage }, signal)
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
        rows.push(row)
      }
      progress(ids.size)
    }
    if (ids.size !== data.total) throw new RequestError('conflict')
    return rows.map(toEntry)
  }
  const unticked = new Set(picked.except)
  return (
    <ExportDialog
      area={area}
      initial={fromSelection ? 'picked' : 'all'}
      filtered={narrowed(filter)}
      close={close}
      scopes={{
        picked: picked.all
          ? {
              count: Math.max(0, data.total - unticked.size),
              load: async (signal, progress) =>
                (await collect(signal, progress)).filter((row) => !unticked.has(row.id)),
            }
          : { count: picked.rows.length, load: () => picked.rows.map(toEntry) },
        page: { count: data.items.length, load: () => data.items.map(toEntry) },
        all: { count: data.total, load: collect },
      }}
    />
  )
}
