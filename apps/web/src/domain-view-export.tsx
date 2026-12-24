import { useMemo } from 'react'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ExportDialog } from './export-dialog.tsx'
import {
  domainKeywordArea,
  type DomainKeywordKind,
  type DomainKeywordRow,
  type KeywordDocument,
} from './export-domain-keywords.ts'
import type { Docs } from './domain-view-data.ts'
import type { Shared } from './domain-view-model.ts'

// What a keyword list of the domain overview hands to its export.
export type KeywordShare = {
  // Key of the list, its search and selection are kept under it.
  id: string
  kind: DomainKeywordKind
  part?: string | undefined
  rows: DomainKeywordRow[]
  // The rows of every part. Ticked ones stay ticked in another part.
  every: DomainKeywordRow[]
  // How many keywords there are when only some of them are saved.
  known?: number | undefined
  picked: readonly string[]
  // The same text the search of the window reads.
  text: (row: DomainKeywordRow) => string
}

// The saved documents behind the rows. The server checks each of them.
function documentsOf(docs: Docs, kind: DomainKeywordKind, rows: DomainKeywordRow[]) {
  const used =
    kind === 'gap'
      ? [...new Set(rows.map((row) => row.rival ?? ''))].map((rival) => docs.gaps.get(rival))
      : [docs[kind]]
  return used.map((doc): KeywordDocument => {
    const id = doc && docs.ids.get(doc)
    if (!id) throw new RequestError('conflict')
    return { id, date: doc.date }
  })
}

export function ExportDomainKeywords({
  shared,
  term,
  kind,
  part,
  rows,
  every,
  known,
  picked,
  text,
  close,
}: KeywordShare & { shared: Shared; term: string; close: () => void }) {
  const { t, locale } = usePage()
  const { docs, domain, own, market } = shared
  const area = useMemo(
    () =>
      domainKeywordArea({
        t,
        locale,
        kind,
        domain,
        own,
        market,
        part,
        saved: rows,
        known,
        documents: (list) => documentsOf(docs, kind, list),
      }),
    [t, locale, kind, domain, own, market, part, rows, known, docs],
  )
  const needle = term.trim().toLowerCase()
  const hits = needle ? rows.filter((row) => text(row).toLowerCase().includes(needle)) : rows
  const byPhrase = new Map([...every, ...rows].map((row) => [row.phrase, row]))
  const chosen = picked.flatMap((phrase) => byPhrase.get(phrase) ?? [])
  return (
    <ExportDialog
      area={area}
      initial={chosen.length ? 'picked' : 'all'}
      filtered={hits.length < rows.length}
      close={close}
      scopes={{
        picked: { count: chosen.length, load: () => chosen },
        all: { count: hits.length, load: () => hits },
      }}
    />
  )
}

// Stands at the end of the tool line, beside how much of the list is loaded.
export function ShareButton({ share }: { share: () => void }) {
  const { t } = usePage()
  return (
    <Button icon="download" onClick={share}>
      {t('klExport')}
    </Button>
  )
}
