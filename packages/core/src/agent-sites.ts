import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { agentSites, type Database, type Principal } from '@crawlfoundry/database'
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
  if ('error' in result) throw new Fault(result.error)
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
export const changeSite = (
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: agentSites.SiteChange,
) => workspaceCommand(db, actor, id, (tx, s) => agentSites.change(tx, s, input))
