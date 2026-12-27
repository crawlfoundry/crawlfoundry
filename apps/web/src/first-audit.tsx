import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Page } from './context.ts'
import { auditSourceLabel } from './audit-source.ts'
import { currentAddress, pendingView } from './paths.ts'

export function auditSource(site: WorkspaceOverview) {
  return site.offline ? 'faExport' : site.origin ? auditSourceLabel('http', site.origin) : null
}

// Only reveal the new site after the same account has been authorized for it, and only where
// the person still waits for it.
export function revealAddedSite(
  { data, feed }: Pick<Page, 'data' | 'feed'>,
  {
    organizationId,
    workspaceId,
    domain,
  }: Pick<WorkspaceOverview, 'organizationId' | 'workspaceId' | 'domain'>,
  previousHash: string,
  // Its client is still open: the website settings show and change it.
  unassigned = false,
) {
  const next = feed.getSnapshot()
  if (
    document.hidden ||
    currentAddress() !== previousHash ||
    next.phase !== 'ready' ||
    next.data.identity.session !== data.identity.session ||
    !next.data.sites.some(
      (site) =>
        site.workspaceId === workspaceId &&
        site.organizationId === organizationId &&
        site.domain === domain,
    )
  )
    return
  // The address book of this render does not know the new site yet, so the view
  // waits in the address module like a new organization does (paths.ts).
  pendingView.set(unassigned ? '/einstellungen' : '/audit', { site: workspaceId }, true)
}
