import type {
  OrganizationChange,
  OrganizationResult,
  OrgView,
} from '@crawlfoundry/contracts/organization'
import type { ClientChoice } from './client-pick.tsx'
import { bareDomain } from './domain-input.ts'

export type SiteSteps = {
  view: () => Promise<OrgView>
  change: (view: OrgView, command: OrganizationChange) => Promise<OrganizationResult>
}
// Nothing was added: this domain already lies in the archive or the trash.
export class ClosedDomain extends Error {}
export type SiteDraft = { domain: string; client: ClientChoice }
type Client = OrgView['customers'][number]
export type SiteOutcome =
  // `missing` names the client the new website still has to be assigned to.
  | { site: OrgView['sites'][number]; missing?: Client }
  // Nothing but perhaps the client exists. `view` is absent when nobody knows.
  | { site?: undefined; error: unknown; view?: OrgView; client?: Client }

const sameName = (a: string, b: string) =>
  a.trim().normalize('NFC').toLowerCase() === b.trim().normalize('NFC').toLowerCase()

// What of the draft the organization already holds.
export function madeSoFar(view: OrgView, { domain, client }: SiteDraft) {
  return {
    client:
      typeof client === 'object'
        ? view.customers.find((c) => sameName(c.name, client.name))
        : view.customers.find((c) => c.id === client),
    site: view.sites.find((s) => bareDomain(s.domain) === bareDomain(domain)),
  }
}

// Client, website and assignment are three commands. Every step reads the
// organization first and only adds what is missing, so a repeated attempt
// continues where the last one stopped and nothing exists twice.
async function complete(steps: SiteSteps, draft: SiteDraft) {
  let view = await steps.view()
  let { client, site } = madeSoFar(view, draft)
  if (typeof draft.client === 'object' && !client) {
    await steps.change(view, { action: 'addCustomer', name: draft.client.name.trim() })
    view = await steps.view()
    client = madeSoFar(view, draft).client
  }
  if (draft.client !== '' && !client) throw new Error('The client is missing')
  if (!site) {
    const added = await steps.change(view, {
      action: 'addSite',
      domain: draft.domain,
      confirmed: true,
    })
    if (added.closed) throw new ClosedDomain()
    view = await steps.view()
    site = madeSoFar(view, draft).site
  }
  if (!site) throw new Error('The website is missing')
  if (client && site.customerId !== client.id)
    await steps.change(view, {
      action: 'assign',
      workspaceId: site.workspaceId,
      customerId: client.id,
    })
  return site
}

export async function addWebsite(steps: SiteSteps, draft: SiteDraft): Promise<SiteOutcome> {
  try {
    return { site: await complete(steps, draft) }
  } catch (error) {
    // An answer can get lost after the command went through. The organization
    // itself says what exists now.
    const view = await steps.view().catch(() => undefined)
    if (!view) return { error }
    const { client, site } = madeSoFar(view, draft)
    if (!site || error instanceof ClosedDomain) return { error, view, ...(client ? { client } : {}) }
    return client && site.customerId !== client.id ? { site, missing: client } : { site }
  }
}

// A new website changes the access of the session, so the page around the dialog
// loads again. What is still open for it waits here for the website settings.
const open = new Map<string, string>()
export const openAssignment = {
  set: (workspaceId: string, customerId: string) => open.set(workspaceId, customerId),
  read: (workspaceId: string) => open.get(workspaceId),
  clear: (workspaceId: string) => open.delete(workspaceId),
}
