import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Page } from './context.ts'
import { auditSourceLabel } from './audit-source.ts'
import { currentAddress, pendingView } from './paths.ts'

export function auditSource(site: WorkspaceOverview) {
  return site.offline ? 'faExport' : site.origin ? auditSourceLabel('http', site.origin) : null
}

// The access list can change before the create response reaches the browser.
// Only reveal the new site after the same account has been authorized again.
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
    // The address book of this render does not know the new site yet, so the view
    // waits in the address module like a new organization does (paths.ts).
    if (unassigned) return pendingView.set('/einstellungen', { site: workspaceId })
    pendingView.set('/audit', { site: workspaceId })
  })
  feed.restart()
}
