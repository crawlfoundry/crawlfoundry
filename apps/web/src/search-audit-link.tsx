import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { Button } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { auditedInspectionUrl } from './google-index-data.ts'
import { findAuditPage } from './search-audit.ts'

function AuditMatch({ audit, path }: { audit: AuditSummary; path: string }) {
  const { client, site, t, openSite } = usePage()
  const { auditId } = audit
  const query = useSiteQuery(['search-audit', auditId, path], async (signal) => {
    const result = await findAuditPage(audit, path, (page) =>
      client.urls(auditId, { order: 'path', direction: 'asc', page }, signal),
    )
    if (typeof result === 'string') throw new RequestError(result)
    return result
  })
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  if (expired) return <LoadProblem error={new RequestError('detail_expired')} />
  return (
    <ResultPanel query={query}>
      {({ row }) => (
        <div className="feature-row split">
          <span>
            {row
              ? row.findings
                ? t('auUrlIssueCount', { count: row.findings })
                : t('auNoFinding')
              : t('gpNotAudited')}
          </span>
          <Button
            variant="link"
            icon="pages"
            onClick={() =>
              openSite(site, '/audit', {
                ansicht: 'urls',
                report: auditId,
                url: row?.urlId,
                auditDetail: row?.findings ? 'findings' : undefined,
              })
            }
          >
            {t(row?.findings ? 'gpAuditFindings' : row ? 'gpAuditPage' : 'urlList')}
          </Button>
        </div>
      )}
    </ResultPanel>
  )
}

export function SearchAudit({ page, source }: { page: string; source: Connection }) {
  const { site, t, locale, openSite } = usePage()
  const audit = site.latest
  const path = new URL(page).pathname
  if (auditedInspectionUrl(path, site, source) !== page) return null
  if (!audit)
    return site.origin || site.offline ? (
      <div className="feature-row split">
        <span className="sub">{t('gpNoAudit')}</span>
        <Button variant="link" onClick={() => openSite(site, '/audit')}>
          {t('goAudit')}
        </Button>
      </div>
    ) : null
  if (
    audit.source === 'sample' ||
    audit.workspaceId !== site.workspaceId ||
    audit.domain !== site.domain
  )
    return null
  return (
    <section className="gp-related">
      <h3>{t('audit')}</h3>
      <div className="sub">
        {t(`${audit.source}Source`)} · {displayDate(audit.checkedAt, locale)}
        {audit.coverage === 'partial' && ' · ' + t('partial')}
      </div>
      <AuditMatch audit={audit} path={path} />
    </section>
  )
}
