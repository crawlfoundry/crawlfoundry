import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Button, Notice } from '@crawlfoundry/ui'
import type { Page } from './context.ts'
import { auditSourceLabel } from './audit-source.ts'
import { currentAddress } from './paths.ts'

export function auditSource(site: WorkspaceOverview) {
  return site.offline ? 'faExport' : site.origin ? auditSourceLabel('http', site.origin) : null
}

// The access list can change before the create response reaches the browser.
// Only reveal the new site after the same account has been authorized again.
export function revealAddedSite(
  { data, feed, go, path, search }: Pick<Page, 'data' | 'feed' | 'go' | 'path' | 'search'>,
  {
    organizationId,
    workspaceId,
    domain,
  }: Pick<WorkspaceOverview, 'organizationId' | 'workspaceId' | 'domain'>,
  previousHash: string,
) {
  const active = () => !document.hidden && currentAddress() === previousHash
  const snapshot = feed.getSnapshot()
  if (
    !active() ||
    (snapshot.phase === 'ready' && snapshot.data.identity.session !== data.identity.session)
  )
    return
  const release = feed.subscribe(() => {
    const next = feed.getSnapshot()
    if (next.phase === 'loading') return
    release()
    if (!active() || next.phase !== 'ready' || next.data.identity.session !== data.identity.session)
      return
    if (
      !next.data.sites.some(
        (site) =>
          site.workspaceId === workspaceId &&
          site.organizationId === organizationId &&
          site.domain === domain,
      )
    )
      return
    if (path !== '/org') return go('/audit', { site: workspaceId })
    // Keep view, reporting period and tab. A new site has no customer or jobs.
    go(
      path,
      {
        ...search,
        org: organizationId,
        site: workspaceId,
        page: undefined,
        filter: search.filter === 'none' ? search.filter : undefined,
        status: undefined,
      },
      !search.status && !search.filter && !search.page,
    )
  })
  feed.restart()
}

export function DomainHint({
  page,
  value,
  domain,
  exists,
  existing,
}: {
  page: Pick<Page, 't' | 'openSite'>
  value: string
  domain: string | null | undefined
  exists: boolean
  existing: WorkspaceOverview | undefined
}) {
  const { t } = page
  if (exists)
    return (
      <Notice
        tone="amber"
        title={t('alreadySite')}
        action={
          existing && <Button onClick={() => page.openSite(existing, '/audit')}>{t('goAudit')}</Button>
        }
      />
    )
  return (
    <p className="sub">
      {domain ? t('faDomain', { domain }) : t(/[:/?#@]/.test(value) ? 'faBareDomain' : 'domainHint')}
    </p>
  )
}
