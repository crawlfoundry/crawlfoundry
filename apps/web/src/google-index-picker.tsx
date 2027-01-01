import { useState } from 'react'
import { Button, Check, DataTable, Dialog, Notice } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { useSource } from './overview-sources.ts'
import { useInspectionDraft } from './search-audit-inspection.ts'
import { auditedInspectionUrl } from './google-index-data.ts'
import { inspectionSource, useHistory, Verdict } from './google-index-history.tsx'

type Rows = { path: string }[]

function Choices({ rows }: { rows: Rows }) {
  const { site, t, locale } = usePage()
  const draft = useInspectionDraft()
  const state = useSource('googleSearch')
  const source = inspectionSource(state.data)
  const query = useHistory(source)
  const [picked, select] = useState<string[]>([])
  if (!source)
    return (
      <ResultPanel query={state}>
        {() => <Notice tone="amber" icon="warning" title={t('giPickAccess')} />}
      </ResultPanel>
    )
  const checks = new Map(query.data?.items.map((r) => [r.url, r]))
  const choices = rows.flatMap(({ path }) => {
    const url = auditedInspectionUrl(path, site, source)
    return url ? [{ path, url, record: checks.get(url) }] : []
  })
  const selected = choices.filter((row) => picked.includes(row.url))
  if (!choices.length) return <p>{t('giPickNone')}</p>
  return (
    <ResultPanel query={query}>
      {() => (
        <div className="stack gi-pick">
          <p>{t('giPickExplanation')}</p>
          <div className="feature-row split">
            <span role="status">{t('giPickCount', { count: selected.length })}</span>
            <Button
              icon="search"
              disabled={!selected.length}
              onClick={() => draft.open(source, selected.map((r) => r.url).join('\n'))}
            >
              {t('giReview')}
            </Button>
          </div>
          <DataTable
            caption={t('giPick')}
            empty={<p>{t('giPickNone')}</p>}
            rows={choices}
            identify={(row) => row.url}
            columns={[
              {
                id: 'path',
                title: 'URL',
                mobile: true,
                display: ({ path, url }) => (
                  <Check
                    key={url}
                    label={path}
                    checked={picked.includes(url)}
                    disabled={selected.length >= 3 && !picked.includes(url)}
                    change={(value) =>
                      select(value ? [...picked, url] : picked.filter((entry) => entry !== url))
                    }
                  />
                ),
              },
              {
                id: 'state',
                title: t('giHistoryStatus'),
                mobile: true,
                display: ({ record }) =>
                  record ? (
                    <div className="stack compact">
                      <span>
                        <Verdict observation={record.current} />
                      </span>
                      {record.failure && <span className="sub">{t('giAttention')}</span>}
                      <span className="sub">{displayDate(record.checkedAt, locale)}</span>
                    </div>
                  ) : (
                    <span className="sub">{t('giPickMissing')}</span>
                  ),
              },
            ]}
          />
        </div>
      )}
    </ResultPanel>
  )
}

export function InspectionPicker({ rows, auditId }: { rows: Rows; auditId: string }) {
  const { site, t } = usePage()
  const [open, show] = useState(false)
  if (
    !rows.length ||
    site.latest?.auditId !== auditId ||
    !site.modules?.includes('googleSearch') ||
    !site.indicators?.search?.management?.permitted
  )
    return null
  return (
    <>
      <Button icon="search" onClick={() => show(true)}>
        {t('giPick')}
      </Button>
      {open && (
        <Dialog title={t('giPick')} closeLabel={t('close')} close={() => show(false)}>
          <Choices key={auditId + site.accessRevision} rows={rows} />
        </Dialog>
      )}
    </>
  )
}
