import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { searchSummary, type Window } from '@crawlfoundry/contracts/analytics'
import { trafficTotals } from '@crawlfoundry/contracts/monitoring'
import {
  SiteFigures,
  SiteFiguresQuery,
  type SearchFigures,
  type VisitFigures,
} from '@crawlfoundry/contracts/site-figures'
import { measuredCalendar, searchKind, visitorKind } from '@crawlfoundry/contracts/measured-calendar'
import {
  auditStats,
  bind,
  listScopes,
  measuredReports,
  organizations as records,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { organizationReader } from './organizations.ts'

type Item = SiteFigures['items'][number]
type Client = Item['customer']
type Compared<T> = { current: T; previous: T | null } | null

// Clicks and visits of the period from the stored reports, never from the source itself.
async function figuresOf(
  tx: Tx,
  s: Scope,
  customer: Client,
  period: Window,
  compare: Window | null,
): Promise<Item> {
  await bind(tx, s, 'read')
  const google = await measuredReports.days(tx, s, 'googleSearch')
  const traffic = await measuredReports.days(tx, s, 'monitoring')
  const [latest, previous = null] = await auditStats.latestRuns(tx, s)
  const read = <T>(calendar: {
    of: (window: Window) => { values: T | null }
    compare: (
      window: Window,
      before: Window,
    ) => { current: { values: T | null }; compare: { values: T | null }; change: object | null }
  }): Compared<T> => {
    const found = compare && calendar.compare(period, compare)
    const { values } = found ? found.current : calendar.of(period)
    return values && { current: values, previous: found?.change ? found.compare.values : null }
  }
  const visits = traffic && read(measuredCalendar(traffic.reports, visitorKind))
  const plain = ({ views, visits, bounce, duration }: VisitFigures) => ({
    ...{ views, visits, bounce, duration },
  })
  return {
    workspaceId: s.site,
    domain: s.domain,
    customer,
    websites: 1,
    search: google && read(measuredCalendar(google.reports, searchKind)),
    visits: visits && {
      current: plain(visits.current),
      previous: visits.previous && plain(visits.previous),
    },
    audit: latest ? { latest, previous } : null,
  }
}

function added<T>(parts: readonly Compared<T>[], sum: (rows: T[]) => T | undefined): Compared<T> {
  const known = parts.filter((part) => part !== null)
  const current = sum(known.map((part) => part.current))
  if (!current) return null
  const before = known.flatMap((part) => part.previous ?? [])
  return { current, previous: (before.length === known.length && sum(before)) || null }
}
const searchSum = (rows: SearchFigures[]) =>
  searchSummary(
    rows.flatMap(({ clicks, impressions, position }) =>
      clicks === null || impressions === null ? [] : { clicks, impressions, position },
    ),
  )
const visitSum = (rows: VisitFigures[]): VisitFigures | undefined => {
  const total = trafficTotals(rows.map((row) => ({ ...row, visitors: null, date: '' })))
  if (!total) return undefined
  const { visits, views, bounce, duration } = total
  return { visits, views, bounce, duration }
}
export function clientFigures(sites: readonly Item[]): Item[] {
  return [...Map.groupBy(sites, (site) => site.customer?.id)].map(([, own]) => ({
    workspaceId: null,
    domain: null,
    customer: own[0]?.customer ?? null,
    websites: own.length,
    search: added(
      own.map((site) => site.search),
      (rows) => (rows.length ? searchSum(rows) : undefined),
    ),
    visits: added(
      own.map((site) => site.visits),
      (rows) => (rows.length ? visitSum(rows) : undefined),
    ),
    audit:
      own
        .flatMap((site) => site.audit ?? [])
        .sort((a, b) => (a.latest.health ?? 101) - (b.latest.health ?? 101))[0] ?? null,
  }))
}

export function siteFigures(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  raw: SiteFiguresQuery,
) {
  const { by, period, compare, customer, q, limit, cursor } = SiteFiguresQuery.parse(raw)
  const words = q?.toLowerCase() ?? ''
  return organizationReader(db).query(actor, organization, async (tx) => {
    const view = await records.view(tx, organization)
    const clients = new Map(view.customers.map((client) => [client.id, client]))
    const sites = view.sites
      .map((site) => ({ ...site, client: clients.get(site.customerId ?? '') ?? null }))
      .filter(
        ({ domain, client }) =>
          (!customer || (client?.id ?? 'none') === customer) &&
          [domain, client?.name].some((part) => part?.toLowerCase().includes(words)),
      )
    // A page of clients holds all their websites.
    const keyOf = (site: (typeof sites)[number]) =>
      by === 'site' ? site.workspaceId : (site.client?.id ?? 'none')
    const keys = [...new Set(sites.map(keyOf))]
    const start = Number(cursor ?? 0)
    const next = start + limit
    const chosen = new Set<string>(keys.slice(start, next))
    const scopes = new Map((await listScopes(tx)).map((s) => [s.site, s]))
    const rows: Item[] = []
    for (const site of sites) {
      const s = scopes.get(site.workspaceId)
      if (s && chosen.has(keyOf(site))) rows.push(await figuresOf(tx, s, site.client, period, compare))
    }
    return SiteFigures.parse({
      organizationId: organization,
      items: by === 'site' ? rows : clientFigures(rows),
      total: keys.length,
      nextCursor: next < keys.length ? String(next) : null,
    })
  })
}
