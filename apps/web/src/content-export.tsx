import { useState } from 'react'
import type { Opportunities, Opportunity } from '@crawlfoundry/contracts/agent/content'
import { Dialog, ToolButton } from '@crawlfoundry/ui'
import { useContentApi, useOpportunities } from './content-api.ts'
import { listInput } from './content-overview.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { contentExport } from './export-content.ts'
import { ExportDialog } from './export-dialog.tsx'

const step = 500
// The list as a file or report: every row of the chosen view, not only the ones on screen.
export function ContentExport() {
  const { t, search, locale, site, filterText } = usePage()
  const api = useContentApi()
  const [open, setOpen] = useState(false)
  const input = search.coView
    ? { reason: 'missing' as const, sort: 'potential' as const, direction: 'desc' as const }
    : listInput(search, filterText, !site.latest)
  const query = useOpportunities({ ...input, limit: 1 }, open)
  const load = async (signal: AbortSignal, progress: (done: number) => void) => {
    const rows: Opportunity[] = []
    let part: Opportunities
    do {
      part = await api.opportunities({ ...input, offset: rows.length, limit: step }, signal)
      rows.push(...part.items)
      progress(rows.length)
    } while (part.items.length === step && rows.length < part.total)
    return rows
  }
  const data = query.isPlaceholderData ? undefined : query.data
  const close = () => setOpen(false)
  return (
    <>
      <ToolButton
        icon="download"
        label={t('coDownload')}
        busy={open && !data && query.isFetching}
        onClick={() => setOpen(true)}
      />
      {open && query.isError && (
        <Dialog title={t('coDownload')} closeLabel={t('close')} close={close} settled>
          <LoadProblem query={query} />
        </Dialog>
      )}
      {open && !query.isError && data && (
        <ExportDialog
          area={contentExport({ t, locale, domain: site.domain, data })}
          scopes={{ all: { count: data.total, load } }}
          initial="all"
          filtered={!!search.coWhy || !!filterText.trim() || !!search.coView}
          close={close}
        />
      )}
    </>
  )
}
