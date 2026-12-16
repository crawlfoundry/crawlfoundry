import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { Badge, Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useInsights } from './audit-state.tsx'

export function AuditSelection({ before, after }: { before: AuditSummary; after: AuditSummary }) {
  if (
    before.source !== 'export' ||
    after.source !== 'export' ||
    (before.coverage === 'complete' && after.coverage === 'complete')
  )
    return null
  return <SelectionDiff before={before.auditId} after={after.auditId} />
}

function SelectionDiff({ before, after }: { before: AuditId; after: AuditId }) {
  const { t, site, openSite } = usePage()
  const query = useInsights(after, { part: 'selection', before })
  const data = query.data
  if (!data) return query.status
  const changed = data.earlierOnly.length + data.laterOnly.length > 0
  const mixed = data.before.coverage !== data.after.coverage
  const list = (report: AuditId, rows: { urlId: UrlId; path: string }[]) =>
    rows.length > 0 && (
      <div className="stack compact">
        <h3>{t(report === before ? 'auSelectionEarlier' : 'auSelectionLater')}</h3>
        <ul>
          {rows.map((row) => (
            <li key={row.urlId}>
              <Button
                variant="link"
                onClick={() => openSite(site, '/audit', { ansicht: 'urls', report, url: row.urlId })}
              >
                <bdi>{row.path}</bdi>
              </Button>
            </li>
          ))}
        </ul>
      </div>
    )
  return (
    <div className="audit-foot stack compact audit-selection-diff">
      <div className="actions">
        <Badge tone={changed || mixed ? 'amber' : 'neutral'}>{t('partial')}</Badge>
        <strong>
          {changed
            ? t('auSelectionDifferent')
            : mixed
              ? t('auSelectionMixed')
              : t('auSelectionSame', { count: data.common })}
        </strong>
      </div>
      {(mixed || changed) && <p className="sub">{t('auSelectionCommon', { count: data.common })}</p>}
      {changed && (
        <details>
          <summary>{t('auSelectionDetail')}</summary>
          <div>
            {list(before, data.earlierOnly)}
            {list(after, data.laterOnly)}
          </div>
        </details>
      )}
    </div>
  )
}
