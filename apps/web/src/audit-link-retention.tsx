import { Panel, State } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { usePage } from './context.ts'
import { useAuditStats } from './audit-statistics-data.tsx'

// A reduced run keeps pages, findings and link metrics, but no single links
// (audit_retention_tiers.sql). Absent before that file, which means full.
export function useLinksReduced(auditId: AuditId) {
  return useAuditStats({ part: 'run', auditId }).data?.run.retention === 'reduced'
}

// Takes the place of a single-link list of a reduced run.
export function LinksNotStored() {
  const { t } = usePage()
  return (
    <Panel>
      <State icon="link" title={t('axLinksNotStored')} description={t('axLinksNotStoredHint')} />
    </Panel>
  )
}
