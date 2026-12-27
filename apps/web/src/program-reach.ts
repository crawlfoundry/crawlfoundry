import type {
  ChangeConnection,
  Connection,
  ConnectionScope,
  ConnectionTarget,
} from '@crawlfoundry/contracts/agent/connections'
import type { Locale, Translate } from './messages.ts'
import { customerName } from './program-guide.ts'

// Where a program or a key works, on three levels: organization, client, website. The page
// thinks in switches. The server keeps rules, and both translate into each other here.
type SiteId = Connection['sites'][number]['id']
// open: a program may work here. An archived website is only read.
export type Spot = { id: SiteId; domain: string; open: boolean }
// alone: the frame of a website without a client. It shows as this website.
export type Client = { id: string; name: string; alone: boolean; sites: Spot[] }
export type Reach = {
  // Every client and website, also those that come later.
  everywhere: boolean
  // Switched on as a whole or one by one.
  clients: readonly string[]
  sites: readonly SiteId[]
  // Exceptions.
  offClients: readonly string[]
  offSites: readonly SiteId[]
}
export type Node = 'all' | { client: string } | { site: SiteId }

export const nowhere: Reach = { everywhere: false, clients: [], sites: [], offClients: [], offSites: [] }
export const everywhere: Reach = { ...nowhere, everywhere: true }

const without = <T>(list: readonly T[], gone: readonly T[]) => list.filter((x) => !gone.includes(x))
export const allSites = (tree: readonly Client[]) => tree.flatMap(({ sites }) => sites)
export const openSites = (tree: readonly Client[]) => allSites(tree).filter(({ open }) => open)
export const clientAt = (tree: readonly Client[], site: string) =>
  tree.find(({ sites }) => sites.some(({ id }) => id === site))
export const sameNode = (a: Node, b: Node) => JSON.stringify(a) === JSON.stringify(b)

// What the page shows: every client with its websites. Programs work only on those among the
// targets, the others lie in the archive.
export function treeOf(
  customers: readonly {
    customerId: string
    name: string | null
    sites: readonly Pick<ConnectionTarget['customers'][number]['sites'][number], 'id' | 'domain'>[]
  }[],
  target: ConnectionTarget | undefined,
): Client[] {
  const open = new Set(target?.customers.flatMap(({ sites }) => sites.map(({ id }) => id)))
  return customers
    .map((customer) => ({
      id: customer.customerId,
      name: customerName(customer),
      alone: customer.name === null && customer.sites.length === 1,
      sites: customer.sites.map(({ id, domain }) => ({ id, domain, open: open.has(id) })),
    }))
    .sort((a, b) => Number(a.alone) - Number(b.alone) || a.name.localeCompare(b.name))
}

const whole = (reach: Reach, client: string) =>
  !reach.offClients.includes(client) && (reach.everywhere || reach.clients.includes(client))
export function reaches(reach: Reach, client: Client | undefined, site: string) {
  if (!client || reach.offClients.includes(client.id)) return false
  if (reach.offSites.some((id) => id === site)) return false
  return whole(reach, client.id) || reach.sites.some((id) => id === site)
}
export const reached = (reach: Reach, tree: readonly Client[]) =>
  tree.flatMap((client) => client.sites.filter((s) => s.open && reaches(reach, client, s.id)))
// Nothing is on and nothing can join.
export const isNowhere = ({ everywhere, clients, sites }: Reach) =>
  !everywhere && !clients.length && !sites.length

// The state of one switch. from: the level that switched it on. off: which level keeps it off.
export type Look = {
  on: boolean | 'mixed'
  from: 'here' | 'all' | 'client' | 'sites'
  off?: 'here' | 'client' | 'whole'
  count: number
  of: number
}
export function look(reach: Reach, node: Node, tree: readonly Client[]): Look {
  if (node === 'all') {
    const count = reached(reach, tree).length
    const of = openSites(tree).length
    if (reach.everywhere) return { on: true, from: 'here', count, of }
    return { on: isNowhere(reach) ? false : 'mixed', from: 'sites', count, of }
  }
  if ('site' in node) {
    const client = clientAt(tree, node.site)
    const on = reaches(reach, client, node.site)
    const by = !client || !whole(reach, client.id) ? 'here' : reach.everywhere ? 'all' : 'client'
    const count = Number(on)
    if (on) return { on, from: by, count, of: 1 }
    if (!client || client.alone || !reach.offClients.includes(client.id))
      return { on, from: 'here', ...offBy[by], count, of: 1 }
    return { on, from: 'here', off: 'client', count, of: 1 }
  }
  const client = tree.find(({ id }) => id === node.client)
  const sites = client?.sites.filter(({ open }) => open) ?? []
  const count = sites.filter(({ id }) => reaches(reach, client, id)).length
  const of = sites.length
  if (reach.offClients.includes(node.client)) return { on: false, from: 'here', off: 'here', count, of }
  if (whole(reach, node.client))
    return { on: count < of ? 'mixed' : true, from: reach.everywhere ? 'all' : 'here', count, of }
  return { on: count > 0 && (count === of || 'mixed'), from: 'sites', count, of }
}
const offBy = { all: { off: 'here' }, client: { off: 'whole' }, here: {} } as const

// Where a click leads: a middle position switches everything on.
export const flipped = (now: Look) => now.on !== true
// No program works on an archived website, so none can be switched on for it alone. Its
// exception from a client or from everything can end.
export function mayTurn(reach: Reach, node: Node, tree: readonly Client[]) {
  if (node === 'all' || 'client' in node) return true
  const client = clientAt(tree, node.site)
  return (
    !!client?.sites.some(({ id, open }) => id === node.site && open) ||
    !!(client && (whole(reach, client.id) || reaches(reach, client, node.site)))
  )
}
// A switch further up clears everything below it.
export function flip(reach: Reach, node: Node, on: boolean, tree: readonly Client[]): Reach {
  if (node === 'all') return on ? everywhere : nowhere
  if ('client' in node) {
    const { client } = node
    const inside = tree.find(({ id }) => id === client)?.sites.map(({ id }) => id) ?? []
    return {
      everywhere: reach.everywhere,
      sites: without(reach.sites, inside),
      offSites: without(reach.offSites, inside),
      clients: [...without(reach.clients, [client]), ...(on && !reach.everywhere ? [client] : [])],
      offClients: [...without(reach.offClients, [client]), ...(!on && reach.everywhere ? [client] : [])],
    }
  }
  const { site } = node
  const client = clientAt(tree, site)
  if (!client) return reach
  const rest = client.sites.filter(({ id }) => id !== site)
  if (on) {
    // One website of a client that is off: the client comes back without the others.
    const back = reach.offClients.includes(client.id)
    const next: Reach = {
      ...reach,
      offClients: without(reach.offClients, [client.id]),
      offSites: without([...reach.offSites, ...(back ? rest.map(({ id }) => id) : [])], [site]),
    }
    return reaches(next, client, site) ? next : { ...next, sites: [...next.sites, site] }
  }
  const next = { ...reach, sites: without(reach.sites, [site]) }
  if (!whole(reach, client.id)) return next
  // Without its last website the whole client is off, so later ones stay out too.
  return client.alone || rest.some(({ id }) => reaches(reach, client, id))
    ? { ...next, offSites: [...without(reach.offSites, [site]), site] }
    : flip(reach, { client: client.id }, false, tree)
}

// The rules of a stored connection as switches. Whatever its rules no longer cover is no
// exception, and what was chosen from today's websites stands there one by one.
export function reachOf(connection: Connection, tree: readonly Client[]): Reach {
  const { selection, customers = [], excludedCustomers = [], excludedSites = [], sites } = connection
  const rules = selection === 'allIncludingFuture'
  const clients = selection === 'selected' ? without(customers, excludedCustomers) : []
  const base: Reach = {
    ...nowhere,
    everywhere: rules,
    clients,
    offClients: rules ? excludedCustomers : [],
  }
  return {
    ...base,
    offSites: excludedSites.filter((id) => {
      const client = clientAt(tree, id)
      return !!client && whole(base, client.id)
    }),
    sites: rules
      ? []
      : sites.map(({ id }) => id).filter((id) => !clients.includes(clientAt(tree, id)?.id ?? '')),
  }
}
const sorted = ({ everywhere, clients, sites, offClients, offSites }: Reach) =>
  JSON.stringify([everywhere, ...[clients, sites, offClients, offSites].map((list) => [...list].sort())])
export const sameReach = (a: Reach, b: Reach) => sorted(a) === sorted(b)

const filled = <T extends Record<string, readonly unknown[]>>(lists: T) =>
  Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length))
// The whole choice, for a new connection and to replace the rules of an old one. An archived
// website can stay an exception, but nothing new opens for it.
export function selectionOf(
  reach: Reach,
  tree: readonly Client[],
): Pick<ConnectionScope, 'selection' | 'sites' | 'customers' | 'excludedSites' | 'excludedCustomers'> {
  const open = new Set(openSites(tree).map(({ id }) => id))
  return reach.everywhere
    ? {
        selection: 'allIncludingFuture',
        ...filled({ excludedSites: reach.offSites, excludedCustomers: reach.offClients }),
      }
    : {
        selection: 'selected',
        ...filled({
          customers: reach.clients,
          sites: reach.sites.filter((id) => open.has(id)),
          excludedSites: reach.offSites,
        }),
      }
}

export type Move =
  // replaces: it writes every rule again, so nobody may have changed them meanwhile.
  | { kind: 'change'; change: ChangeConnection; replaces: boolean }
  // Nothing is left. That ends the connection.
  | { kind: 'end' }
  // An address of one client never reaches another one.
  | { kind: 'again' }
export const isBound = ({ customerId, selection }: Connection) => !!customerId && !selection
// The smallest command that leads from what is stored to what the person wants.
export function moveTo(connection: Connection, next: Reach, tree: readonly Client[]): Move {
  if (isNowhere(next)) return { kind: 'end' }
  const now = reachOf(connection, tree)
  const open = new Set(openSites(tree).map(({ id }) => id))
  if (isBound(connection)) {
    const own = tree.find(({ id }) => id === connection.customerId)
    const wanted = new Set(
      tree.flatMap((client) => client.sites.filter((s) => reaches(next, client, s.id))).map((s) => s.id),
    )
    const inside = own?.sites.filter(({ id }) => wanted.has(id)) ?? []
    if (next.everywhere || inside.length !== wanted.size) return { kind: 'again' }
    const gone = without(now.sites, [...wanted])
    if (!inside.some(({ id }) => !now.sites.includes(id)))
      return { kind: 'change', change: { removeSites: gone }, replaces: false }
    const sites = inside.filter((s) => s.open).map(({ id }) => id)
    return sites.length ? { kind: 'change', change: { sites }, replaces: true } : { kind: 'again' }
  }
  const replacement: Move =
    next.everywhere || next.clients.length || next.sites.some((id) => open.has(id))
      ? { kind: 'change', change: selectionOf(next, tree), replaces: true }
      : { kind: 'end' }
  if (now.everywhere !== next.everywhere) return replacement
  const added = <T>(from: readonly T[], to: readonly T[]) => without(to, from)
  const covered = (site: SiteId) => whole(next, clientAt(tree, site)?.id ?? '')
  const less = {
    removeCustomers: [...added(next.clients, now.clients), ...added(now.offClients, next.offClients)],
    removeSites: [...added(next.sites, now.sites), ...added(now.offSites, next.offSites)],
  }
  const more = {
    customers: [...added(now.clients, next.clients), ...added(next.offClients, now.offClients)],
    sites: [
      ...added(now.sites, next.sites),
      // Under a client that is off now nothing comes back.
      ...added(next.offSites, now.offSites).filter(covered),
    ],
  }
  if (!more.customers.length && !more.sites.length)
    return { kind: 'change', change: filled(less), replaces: false }
  const { customers = [], excludedCustomers = [], excludedSites = [] } = connection
  const back = (client: string) =>
    excludedCustomers.includes(client) && (now.everywhere || customers.includes(client))
  const free = (site: SiteId) => {
    const client = clientAt(tree, site)?.id ?? ''
    return (
      (!excludedCustomers.includes(client) || more.customers.includes(client)) &&
      (open.has(site) || excludedSites.includes(site)) &&
      (excludedSites.includes(site) || whole(now, client))
    )
  }
  if (
    less.removeCustomers.length ||
    less.removeSites.length ||
    !more.customers.every(back) ||
    !more.sites.every(free)
  )
    return replacement
  // Exceptions from before the client was switched off end together with that.
  const under = excludedSites.filter(
    (id) => more.customers.includes(clientAt(tree, id)?.id ?? '') && !next.offSites.includes(id),
  )
  return {
    kind: 'change',
    change: filled({
      restoreCustomers: more.customers,
      restoreSites: [...new Set([...more.sites, ...under])],
    }),
    replaces: false,
  }
}

type Say = { t: Translate; locale: Locale }
const clientName = (tree: readonly Client[], id: string) =>
  tree.find((client) => client.id === id)?.name ?? ''
const domainOf = (tree: readonly Client[], id: string) =>
  allSites(tree).find((site) => site.id === id)?.domain ?? ''
// Exceptions of a program that works everywhere, as far as people still see them.
function exceptions(reach: Reach, tree: readonly Client[], { t, locale }: Say) {
  const clients = reach.offClients.filter((id) => clientName(tree, id))
  const sites = reach.offSites.filter((id) => domainOf(tree, id))
  if (clients.length + sites.length === 1)
    return clients[0] ? clientName(tree, clients[0]) : domainOf(tree, sites[0]!)
  return new Intl.ListFormat(locale).format([
    ...(clients.length ? [t('vaClients', { count: clients.length })] : []),
    ...(sites.length ? [t('vaSites', { count: sites.length })] : []),
  ])
}
// For fields and windows: the main thing and a small line below it.
export function reachText(reach: Reach, tree: readonly Client[], say: Say): readonly [string, string] {
  const { t } = say
  if (reach.everywhere) {
    const except = exceptions(reach, tree, say)
    return [t('vaEverywhere'), except ? t('vaExcept', { names: except }) : t('vaFutureToo')]
  }
  const on = reached(reach, tree)
  if (isNowhere(reach)) return [t('vaNowhere'), t('vaNothingOn')]
  const [client] = reach.clients
  const sites = t('vaSites', { count: on.length })
  if (client !== undefined && !reach.sites.length)
    return reach.clients.length === 1
      ? [clientName(tree, client), reach.offSites.length ? sites : t('vaWholeClient')]
      : [t('vaClients', { count: reach.clients.length }), sites]
  const owners = tree.filter((c) => c.sites.some((s) => on.some(({ id }) => id === s.id)))
  const [first] = on
  if (on.length === 1 && first && owners[0])
    return [first.domain, owners[0].alone ? t('vaNoClient') : owners[0].name]
  return [
    sites,
    owners.length === 1 ? (owners[0]?.name ?? '') : t('vaOfClients', { count: owners.length }),
  ]
}
export const reachLine = (reach: Reach, tree: readonly Client[], say: Say) =>
  reachText(reach, tree, say).join(reach.everywhere && exceptions(reach, tree, say) ? ' ' : ', ')

// The place within a sentence: everywhere, except for some, or for a client or website.
export function whereText(reach: Reach, tree: readonly Client[], say: Say) {
  const { t } = say
  if (reach.everywhere) {
    const names = exceptions(reach, tree, say)
    return names ? t('vaSumExcept', { names }) : t('vaSumEverywhere')
  }
  const on = reached(reach, tree).length
  if (!on && !reach.clients.length) return t('vaSumYours')
  const [first, second] = reachText(reach, tree, say)
  return t('vaSumOn', { place: on > 1 ? `${first} (${second})` : first })
}
// The whole agreement as one sentence. amount: what it may spend in 30 days without asking.
export type Terms = { program: string; writes: boolean; asks: boolean; amount: string | undefined }
export function termsText(
  { program, writes, asks, amount }: Terms,
  reach: Reach,
  tree: readonly Client[],
  say: Say,
) {
  const { t } = say
  const where = whereText(reach, tree, say)
  return amount
    ? t('vaSum_buy', { program, where, amount })
    : t(writes ? (asks ? 'vaSum_ask' : 'vaSum_none') : 'vaSum_view', { program, where })
}

// One line at the place of the tree where the person stands.
export function nodeText(reach: Reach, node: Node, tree: readonly Client[], say: Say): string {
  const { t } = say
  const now = look(reach, node, tree)
  if (node === 'all') {
    if (reach.everywhere) return reachLine(reach, tree, say)
    if (isNowhere(reach)) return t('vaNowhere')
    if (now.of && now.count === now.of) return t('vaAllToday', { count: now.of })
    return t('vaSome', { count: now.count, of: now.of })
  }
  if ('client' in node) {
    if (now.off) return t('vaOffHere')
    if (now.on === 'mixed') return t('vaSome', { count: now.count, of: now.of })
    if (!now.on) return t('vaNowhere')
    return now.from === 'all'
      ? t('vaFromAll')
      : now.from === 'here'
        ? t('vaWholeClientToo')
        : t('vaAllToday', { count: now.of })
  }
  if (now.on)
    return t(now.from === 'all' ? 'vaFromAll' : now.from === 'client' ? 'vaFromClient' : 'vaByItself')
  return t(
    now.off === 'client'
      ? 'vaOffClient'
      : now.off === 'whole'
        ? 'vaOffWhole'
        : now.off
          ? 'vaOffHere'
          : 'vaNowhere',
  )
}
// Why a switch looks the way it does and what a click does.
export function switchHint(now: Look, node: Node, t: Translate) {
  if (now.on === 'mixed')
    return node === 'all' ? t('vaMixedAll') : t('vaMixed', { count: now.count, of: now.of })
  if (now.on && node !== 'all' && now.from === 'all') return t('vaInheritAll')
  if (now.on && node !== 'all' && now.from === 'client') return t('vaInheritClient')
  return undefined
}
