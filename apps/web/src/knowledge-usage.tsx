import { useState, type ReactNode } from 'react'
import { type DocumentInfo } from '@crawlfoundry/contracts/documents'
import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { EntriesTable } from './knowledge-entries.tsx'
import { available, briefing, selectedEntries, today } from './knowledge-index.ts'

function Preview({
  selection,
  day,
  back,
}: {
  selection: DocumentInfo[]
  day: string
  back: () => void
}) {
  const { client, locale, t, site } = usePage()
  const [message, setMessage] = useState<{ locale: typeof locale; key: 'copied' | 'copyFailed' }>()
  const query = useSiteQuery(
    ['knowledge-brief', site.revision, day, selection.map((row) => [row.id, row.version])],
    (signal) => selectedEntries(site.workspaceId, selection, client.briefing, signal),
  )
  function copy(text: string) {
    if (!navigator.clipboard || day !== today()) return setMessage({ locale, key: 'copyFailed' })
    navigator.clipboard.writeText(text).then(
      () => setMessage({ locale, key: 'copied' }),
      () => setMessage({ locale, key: 'copyFailed' }),
    )
  }
  return (
    <section className="kn-preview stack compact" aria-label={t('knExcerpt')}>
      <div>
        <Button variant="link" icon="left" onClick={back}>
          {t('knChangeSelection')}
        </Button>
      </div>
      <ResultPanel query={query}>
        {(docs) => {
          const text = briefing(site.domain, docs, t, locale)
          return (
            <>
              <div className="feature-row split">
                <h2>{t('knSelected', { count: selection.length })}</h2>
                <div className="feature-row">
                  {message?.locale === locale && (
                    <span className="sub" role="status">
                      {t(message.key)}
                    </span>
                  )}
                  <Button icon="copy" onClick={() => copy(text)}>
                    {t('copy')}
                  </Button>
                </div>
              </div>
              <p className="sub">{t('knUsageHint')}</p>
              <pre>{text}</pre>
            </>
          )
        }}
      </ResultPanel>
    </section>
  )
}

export function KnowledgeUsage({
  footer,
  visible,
  day,
  open,
}: {
  footer: ReactNode
  visible: DocumentInfo[]
  day: string
  open: (id: string) => void
}) {
  const { t } = usePage()
  // Keep the version the reader actually selected, including across pages.
  const [chosen, set] = useState(new Map<string, DocumentInfo>())
  const [preview, show] = useState(false)
  const selection = [...chosen.values()].sort(
    (a, b) =>
      Number(b.kind === 'profile') - Number(a.kind === 'profile') ||
      b.updatedAt - a.updatedAt ||
      a.id.localeCompare(b.id),
  )
  const selected = new Set(chosen.keys())
  function toggle(row: DocumentInfo, checked: boolean) {
    const next = new Map(chosen)
    if (checked && available(row, today())) next.set(row.id, row)
    else next.delete(row.id)
    set(next)
  }
  if (preview && selection.length)
    return <Preview selection={selection} day={day} back={() => show(false)} />
  return (
    <>
      <div className="kn-usage stack compact">
        <p>{t('knUseText')}</p>
        <div className="feature-row split">
          <span className="sub" role="status">
            {t('knSelected', { count: selection.length })}
          </span>
          <div className="feature-row">
            {selection.length > 0 && (
              <Button variant="ghost" onClick={() => set(new Map())}>
                {t('knClearSelection')}
              </Button>
            )}
            <Button icon="book" disabled={!selection.length} onClick={() => show(true)}>
              {t('knPreview')}
            </Button>
          </div>
        </div>
      </div>
      <EntriesTable rows={visible} day={day} open={open} selection={{ selected, toggle }} />
      {footer}
    </>
  )
}
