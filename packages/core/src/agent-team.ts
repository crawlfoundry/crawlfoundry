import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  agentTeam,
  customerInvoices,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { organizationReach } from './organizations.ts'

// The organization as a connection reads it. SQL limits every answer to its websites and
// refuses the balance and the invoices to one that may not buy (team_opening.sql).
export function organizationForPrograms(db: Database, actor: Principal, id: OrganizationId) {
  const read = <T>(load: (tx: Tx, id: OrganizationId) => Promise<T>) =>
    db.read(actor, async (tx) => {
      await organizationReach(tx, actor, id)
      return load(tx, id)
    })
  return {
    balance: () => read(agentTeam.balance),
    limits: () => read(agentTeam.limits),
    invoices: (page: number) => read((tx) => customerInvoices.page(tx, id, page)),
    activity: (query: agentTeam.ActivityQuery) => read((tx) => agentTeam.activity(tx, id, query)),
    people: () => read(agentTeam.people),
  }
}
