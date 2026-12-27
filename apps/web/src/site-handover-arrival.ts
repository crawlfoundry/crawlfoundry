import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'

// Websites that were accepted here and arrive as soon as the other side confirms. The page
// loads again at that moment, so this list lives outside of it.
const awaited = new Map<string, Pick<WorkspaceOverview, 'organizationId' | 'domain'>>()
export const awaitSite = (organizationId: WorkspaceOverview['organizationId'], domain: string) =>
  awaited.set(organizationId + ' ' + domain, { organizationId, domain })
export function arrivedSite(sites: WorkspaceOverview[]) {
  for (const [key, one] of awaited) {
    const site = sites.find(
      (s) => s.organizationId === one.organizationId && s.domain === one.domain && !s.archived,
    )
    if (!site) continue
    awaited.delete(key)
    return site
  }
  return undefined
}
