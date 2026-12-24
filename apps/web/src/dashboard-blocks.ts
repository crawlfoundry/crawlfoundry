import type { OrgView } from '@crawlfoundry/contracts/organization'
import { clientRow, customerLabels, matches, type ClientRow, type Customer } from './customers-data.ts'
import { groupsOf, type Website } from './dashboard-data.ts'
import type { Translate } from './messages.ts'

type Lead = 'loose' | 'clients'
// One block of the list. Without a title its rows stand on their own. `lead`
// names what the head offers there: assigning websites or adding a client.
export type Block = {
  id: string
  title?: string
  lead?: { kind: Lead; view: OrgView }
  rows: (Website | ClientRow)[]
}
type Input = {
  t: Translate
  rows: Website[]
  views: OrgView[]
  clientOf: ReadonlyMap<string, Customer>
}

// Websites without a client come first, they still need a decision. Every
// client follows as one row with the figures of its websites.
export function clientBlocks({ t, rows, views, clientOf }: Input): Block[] {
  const owners = new Map<string, OrgView>(views.map((view) => [view.organization.organizationId, view]))
  const listed = groupsOf(rows)
  for (const { organization, customers } of views)
    if (customers.length && !listed.some((group) => group.id === organization.organizationId))
      listed.push({ id: organization.organizationId, name: organization.name, rows: [] })
  const several = listed.length > 1
  const working = views.filter((view) => view.customers.length).length > 1
  const loose = listed.flatMap(({ id, name, rows: own }): Block[] => {
    const view = owners.get(id)
    const open = own.filter((row) => !clientOf.has(row.id))
    if (!open.length) return []
    if (!view?.customers.length) return [{ id: 'loose-' + id, title: name, rows: open }]
    return [
      {
        id: 'loose-' + id,
        title: working ? t('dbLooseIn', { name }) : t('dbLoose'),
        lead: { kind: 'loose', view },
        rows: open,
      },
    ]
  })
  const clients = listed.flatMap(({ id, name, rows: own }): Block[] => {
    const view = owners.get(id)
    if (!view?.customers.length) return []
    const label = customerLabels(view.customers)
    return [
      {
        id: 'clients-' + id,
        title: working || several ? t('dbClientsOf', { name }) : t('dbClients'),
        lead: { kind: 'clients', view },
        rows: view.customers.map((client) =>
          clientRow(
            { ...client, name: label(client) },
            { organizationId: id, name },
            own.filter((row) => clientOf.get(row.id)?.id === client.id),
          ),
        ),
      },
    ]
  })
  return [...loose, ...clients]
}

// Clients whose name matches a search, on top of the matching websites.
export function clientHits({ rows, views, clientOf }: Input, query: string): ClientRow[] {
  return views.flatMap(({ organization, customers }) => {
    const label = customerLabels(customers)
    return customers
      .filter((client) => matches(query, client.name))
      .map((client) =>
        clientRow(
          { ...client, name: label(client) },
          organization,
          rows.filter((row) => clientOf.get(row.id)?.id === client.id),
        ),
      )
  })
}

export function organizationBlocks(rows: Website[]): Block[] {
  const listed = groupsOf(rows)
  return listed.map((group) => ({
    id: group.id,
    ...(listed.length > 1 ? { title: group.name } : {}),
    rows: group.rows,
  }))
}
