import { canAdminister } from '@crawlfoundry/contracts/organization'
import type { Search } from './context.ts'
import { clientBlocks, clientHits, organizationBlocks } from './dashboard-blocks.ts'
import { groupsOf, type Website } from './dashboard-data.ts'
import type { Translate } from './messages.ts'
import { useOrganizationViews } from './organization-views.ts'

type Input = { t: Translate; rows: Website[]; search: Search; term: string; websites: boolean }

// What the list of the dashboard shows: clients with their figures, or every
// website on its own. `rows` are the websites of the chosen organization.
export function useClientList(only: string | undefined, { t, rows, search, term, websites }: Input) {
  const { views: all, clientOf, pending, failed } = useOrganizationViews(only)
  const views = all.filter((view) => !search.org || view.organization.organizationId === search.org)
  // Without a readable client list every website still shows on its own.
  const clients =
    websites &&
    !failed &&
    views.some((view) => view.customers.length > 0) &&
    (rows.length !== 1 || views.some((view) => canAdminister(view.organization)))
  const grouped = clients && search.liste !== 'all' && !search.filter && !term
  const clientName = (row: Website) => clientOf.get(row.id)?.name
  // A search finds websites and clients, a filter means one website.
  const hits = clients && term ? clientHits({ t, rows, views, clientOf }, term) : []
  const several = groupsOf(rows).length > 1
  const owner = (row: Website) =>
    [clientName(row), several ? row.organization : undefined].filter(Boolean).join(' · ')
  return {
    // The only organization in view. Its crawls stand below the plain list.
    single: pending || grouped || views.length !== 1 ? undefined : views[0],
    pending: websites && pending,
    clients,
    clientName,
    hits,
    blocks(visible: Website[]) {
      if (grouped) return clientBlocks({ t, rows: visible, views, clientOf })
      if (!clients) return organizationBlocks(visible)
      return [{ id: 'all', rows: [...hits, ...visible] }]
    },
    owner,
    // The client and the organization, wherever no head above names them.
    note: (row: Website) => (grouped || !clients ? '' : owner(row)),
  }
}
