import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { z } from 'zod'
import type { SiteChangeInput } from '@crawlfoundry/contracts/agent/sites'
import { agentSites, settings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { effects } from './modules.ts'
import { organizationReach } from './organizations.ts'

// Websites and the own client in the hands of a connection. People use organizationService.
export async function siteCard(db: Database, actor: Principal, id: WorkspaceId) {
  const card = await workspaceQuery(db, actor, id, agentSites.Card, agentSites.card)
  return { ...card, effects }
}

export async function addSite(db: Database, actor: Principal, org: OrganizationId, domain: string) {
  const result = await db.write(actor, async (tx) => {
    await organizationReach(tx, actor, org)
    return agentSites.add(tx, domain)
  })
  if ('error' in result)
    throw new Fault(result.error, 'reason' in result ? { reason: result.reason } : {})
  return result
}
// Without an ID the client of the connection.
export async function renameOwnCustomer(
  db: Database,
  actor: Principal,
  org: OrganizationId,
  { id, name }: { id: string | null; name: string },
) {
  const renamed = await db.write(actor, async (tx) => {
    await organizationReach(tx, actor, org)
    return agentSites.renameCustomer(tx, id, name)
  })
  if (!renamed) throw new Fault('not_found')
  return { id: renamed, name }
}
export function changeSite(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: z.infer<typeof SiteChangeInput>,
) {
  return workspaceCommand(db, actor, id, async (tx, s) => {
    const { market, language, revision, tracking, ...labels } = input
    if ((market || language) && revision === undefined) throw new Fault('invalid_request')
    // Also locks the website and checks the manager behind this connection.
    const changed = await agentSites.change(tx, s, {
      hidden: labels.hidden,
      ...(revision === undefined && { name: labels.name }),
    })
    let held = await settings.crawlDefaults(tx, s)
    if (revision !== undefined && revision !== held.revision) throw new Fault('conflict')
    if (market || language || (revision !== undefined && labels.name !== undefined)) {
      const saved = await settings.store(tx, s, {
        ...held,
        ...(market && { market }),
        ...(language && { language }),
        ...(labels.name !== undefined && { name: labels.name }),
      })
      if (!saved) throw new Fault('conflict')
      held = await settings.crawlDefaults(tx, s)
    }
    if (tracking && !(await settings.saveTracking(tx, s, tracking))) throw new Fault('conflict')
    return {
      ...changed,
      name: held.name,
      market: held.market,
      language: held.language,
      revision: held.revision,
      tracking: await settings.trackingDefaults(tx, s.site),
    }
  })
}
