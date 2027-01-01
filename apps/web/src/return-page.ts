import { StartPayment } from '@crawlfoundry/contracts/payments'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { addressBook, addressStore, load } from './address-book.ts'
import type { Route, Search, SessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { isOrgRoute, isWorkspaceRoute } from './path-words.ts'
import { fromPath, routeAt } from './paths.ts'

// The page somebody came from to top up. The payment provider returns to a fixed address, so
// this tab remembers the last page before the balance, with its filters. The server stores only
// the path and checks it again.
const key = 'cf.return'
const funds: Route = '/org/guthaben'

export function noteVisit(route: Route, search: Search) {
  if (route === funds) {
    // Whoever comes from a connected installation goes back to it.
    if (search.connect) sessionStorage.removeItem(key)
    return
  }
  const page =
    route === '/dashboard' ||
    route === '/' ||
    route === '/lauf' ||
    route === '/tools' ||
    isOrgRoute(route) ||
    isWorkspaceRoute(route)
  if (page) sessionStorage.setItem(key, location.pathname + location.search)
  else sessionStorage.removeItem(key)
}

// What a new purchase names as its way back. An address the server would refuse is left out,
// it must never stop a purchase.
export function returnPage(route: Route) {
  const path = route === funds ? sessionStorage.getItem(key)?.split('?')[0] : location.pathname
  return StartPayment.shape.returnPath.safeParse(path).data
}

const labels: Partial<Record<Route, Label>> = {
  '/': 'payToDashboard',
  '/dashboard': 'payToDashboard',
  '/lauf': 'payToJob',
  '/tools': 'payToCheck',
  '/org/rechnungen': 'payToInvoices',
  '/uebersicht': 'payToOverview',
  '/action': 'payToActions',
  '/audit': 'payToAudit',
  '/keywords': 'payToResearch',
  '/keyword': 'payToResearch',
  '/ergebnisse': 'payToResearch',
  '/datenbank': 'payToLibrary',
  '/rankings': 'payToRankings',
  '/gebiet': 'payToLocal',
  '/backlinks': 'payToBacklinks',
  '/wissen': 'payToKnowledge',
  '/content': 'payToContent',
  '/berichte': 'payToReports',
  '/domain': 'payToDomain',
  '/domains': 'payToCompetitors',
  '/ki/prompts': 'payToVisibility',
  '/ki/explorer': 'payToVisibility',
  '/ki/checker': 'payToVisibility',
  '/ki/tracking': 'payToVisibility',
  '/ki/zitate': 'payToVisibility',
  '/chat': 'payToChat',
}

// The confirmed path as a link of this app, with the filters this tab still knows.
export function wayBack({ data, go, feed }: Pick<SessionPage, 'data' | 'go' | 'feed'>, path: string) {
  const kept = sessionStorage.getItem(key)
  const href = kept?.split('?')[0] === path ? kept : path
  const params = new URLSearchParams(href.slice(path.length))
  const found = (now: Dashboard) => fromPath(path, params, addressBook(now, addressStore.version()))
  const route = found(data).state?.route ?? routeAt(path)
  // A numbered page loads the numbers of its website first.
  async function open() {
    const { missing } = found(data)
    if (missing.length) await load(data, missing)
    const { state } = found(data)
    if (state) go(state.route, state.search, true)
    else location.assign(href)
  }
  // The dashboard address also holds the lists of all jobs and of the services.
  const place = route === '/dashboard' && path !== '/' ? undefined : route
  const jobs = /\/(jobs|schedules)$/.test(path) ? 'payToJobs' : 'back'
  return { href, label: (place && labels[place]) ?? jobs, open: () => void open().catch(feed.fail) }
}
