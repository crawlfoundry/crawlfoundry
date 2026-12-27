import { agentConnections, Fault, ownBudget } from '@crawlfoundry/core'
import type { Call } from './registry.ts'

// Names in the tools of the organization: websites by domain, people without their address.
type Organization = Pick<Call<'organization'>, 'connection'>
export function websiteOf({ connection }: Organization, name: string) {
  const site = agentConnections.resolveSite(connection.sites, name)
  if (!site) throw new Fault('not_found')
  if (site === 'ambiguous')
    throw new Fault('invalid_request', { fields: [{ path: 'website', issue: 'ambiguous' }] })
  return site
}
export const domainOf = ({ connection }: Organization, id: string | null) =>
  connection.sites.find((site) => site.id === id)?.domain ?? null
// What this connection may still spend without asking. Null for one that may not buy.
export const buys = ({ connection }: Organization) =>
  Object.values(connection.rights).some((rights) => rights.includes('buy'))
export const budgetOf = async (call: Pick<Call<'organization'>, 'db' | 'actor' | 'connection'>) =>
  buys(call) ? ownBudget(call.db, call.actor) : null
// Some people entered their address as their name.
export const nameOf = (name: string | null) => (name?.includes('@') ? null : name)
