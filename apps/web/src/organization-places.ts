import { canInvite, canWork, type Organization } from '@crawlfoundry/contracts/organization'
import type { Route, Search } from './context.ts'
import type { Translate } from './messages.ts'

type Place = { route: Route; search: Search }
const sources = {
  besucher: 'b',
  google: 'g',
  agenten: 'a',
  ki: undefined,
  ziele: undefined,
  budget: undefined,
} as const

// Websites and clients of an organization used to be two tabs of their own. The
// dashboard lists them now and every client has a page. The former addresses
// read as the new ones before anything renders, so nothing flashes.
export function currentPlace(
  place: Place,
  organizations: Organization[],
  sites: { workspaceId: string; organizationId: string }[],
): Place {
  const { route, search } = place
  // Both used to be pages of one website. The tools ask for the website themselves now.
  if (route === '/ki/explorer' || route === '/ki/checker') {
    const { site, check } = search
    const tool = route === '/ki/explorer' ? 'prompts' : 'checker'
    const org = sites.find((own) => own.workspaceId === site)?.organizationId
    return { route: '/tools', search: { tool, site, ...(check && org && { check, org }) } }
  }
  // The list of notes was all there was. A page or a filter of it still means that list.
  if (route === '/wissen' && !search.entry && !search.status && (search.page || search.filter))
    return { route, search: { ...search, status: 'note' } }
  if ((route !== '/org' && route !== '/org/kunden') || (route === '/org/kunden' && search.kunde))
    return place
  const chosen = organizations.find((o) => o.organizationId === search.org)
  // An unknown organization stays "not available". Whoever sees no websites
  // there keeps the reports, the balance or the team as the first page.
  if (search.org ? !chosen || !canWork(chosen) : !organizations.some(canWork)) return place
  const { filter, tab, zeit } = search
  const org = organizations.length > 1 ? search.org : undefined
  const own = sites.filter((site) => site.organizationId === chosen?.organizationId)
  // Whoever was invited to exactly one website starts there, not on a list.
  if (chosen && chosen.scope !== 'all' && own.length === 1)
    return { route: '/uebersicht', search: { site: own[0]?.workspaceId, zeit } }
  const website = sites.some((site) => site.workspaceId === filter)
  if (filter && filter !== 'none' && filter !== 'mine' && !website && search.org)
    return { route: '/org/kunden', search: { org: search.org, kunde: filter, zeit, tab } }
  return {
    route: '/dashboard',
    search: { org, zeit, quelle: tab && sources[tab], filter: website ? filter : undefined },
  }
}

// Where the team, the balance and the history of an organization start.
export function organizationPlace(o: Organization | undefined): Route {
  return o?.role === 'member' && o.level === 'customer' ? '/org/berichte' : '/org/team'
}
// What waits there for this person.
export function organizationLabel(o: Organization | undefined, t: Translate) {
  if (o?.role === 'member' && o.level === 'customer') return t('orgCustomerReports')
  if (o?.billing) return t('orgArea')
  return t(o && canInvite(o) ? 'orgAreaTeam' : 'orgAreaOwn')
}
