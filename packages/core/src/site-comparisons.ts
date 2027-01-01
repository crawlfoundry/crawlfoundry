import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  comparedPages,
  comparedRules,
  comparedSite,
  SiteComparison,
  type ComparedFacts,
} from '@crawlfoundry/contracts/site-comparison'
import {
  domainProfile,
  siteComparisons as store,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { workspaceCommand, workspaceQuery } from './access.ts'
import { trafficOf } from './audit-traffic.ts'
import { today } from './domain-insights.ts'
import { Fault, noCrawler } from './fault.ts'
import { withinPageBudget } from './page-parser.ts'
import { mayPass, openPage, refusal } from './link-checks.ts'
import { moduleQuery } from './modules.ts'
import { bareHost } from './own-address.ts'
import { briefAddress } from './page-address.ts'
import { partOf } from './person-or-grant.ts'
import { analyze, check } from './rules.ts'
import { pathKey } from './search-reader.ts'

// Some pages of the website beside as many of every confirmed competitor. The web server orders
// it, the worker opens the pages through the protected fetch service (site_comparisons.sql).

// Which pages matter is known from areas with rights of their own. For a person in the app all
// are the same.
type Areas = 'domains' | 'rankings' | 'backlinks' | 'search_console'
export type KnownReaders = Partial<Record<Areas, Principal | undefined>>
const everything = (actor: Principal): KnownReaders =>
  actor.kind === 'session'
    ? { domains: actor, rankings: actor, backlinks: actor, search_console: actor }
    : {}

const Listed = z.object({
  report: z.object({
    type: z.enum(['pages', 'linkPages']),
    rows: z.array(z.object({ url: z.string() })),
  }),
})
const Addresses = z.array(z.string())
// Saved addresses of these websites, the most important ones first: pages with the most visitors
// from search, pages in saved results, pages others link to.
async function savedAddresses(db: Database, site: WorkspaceId, hosts: string[], readers: KnownReaders) {
  const names = hosts.flatMap((host) => [bareHost(host), 'www.' + bareHost(host)])
  const lists =
    (feature: 'keywords' | 'backlinks', kind: 'domainReport' | 'linkReport') =>
    async (reader: Principal) =>
      moduleQuery(feature, db, reader, site, Addresses, async (tx, s) => {
        const saved = await domainProfile.documents(tx, s, hosts, [kind], today(), 1)
        const found = saved.flatMap(({ id, body }) => {
          const list = Listed.safeParse(body).data
          return list ? [{ id, urls: list.report.rows.map(({ url }) => url) }] : []
        })
        // A program sees only lists that may leave the app.
        const ids = found.map(({ id }) => id)
        const open = reader.kind === 'session' || (await domainProfile.released(tx, s, ids))
        return open ? found.flatMap(({ urls }) => urls) : []
      })
  const parts = [
    await partOf(readers.domains, lists('keywords', 'domainReport')),
    await partOf(readers.rankings, (reader) =>
      moduleQuery('keywords', db, reader, site, Addresses, async (tx, s) => {
        const day = Math.floor(Date.now() / 86400000)
        return (await store.ranked(tx, s, names, day)).map(({ url }) => url)
      }),
    ),
    await partOf(readers.backlinks, lists('backlinks', 'linkReport')),
  ]
  return parts.flatMap((part) => (Array.isArray(part) ? part : []))
}
// As the crawler opens it: public, with https and without a query.
const opened = (raw: string) => {
  const address = briefAddress(raw)
  return address && address.origin + address.path
}
// Up to nine pages of one website beside its start page, each once.
function chosen(host: string, addresses: string[]) {
  const seen = new Set([pathKey('/')])
  const pages: { host: string; url: string }[] = []
  for (const raw of addresses) {
    const address = briefAddress(raw)
    if (!address || bareHost(new URL(address.origin).hostname) !== bareHost(host)) continue
    const key = pathKey(address.path)
    if (seen.has(key)) continue
    seen.add(key)
    pages.push({ host, url: address.origin + address.path })
    if (pages.length === comparedPages - 1) break
  }
  return pages
}

export async function siteComparison(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  id: string | null = null,
  readers = everything(actor),
): Promise<SiteComparison> {
  const {
    hosts,
    comparison: stored,
    ...found
  } = await workspaceQuery(
    ...([db, actor, site, z.custom<Awaited<ReturnType<typeof store.read>>>()] as const),
    (tx, s) => store.read(tx, s, id),
  )
  if (id && !stored) throw new Fault('not_found')
  const { pages, ...comparison } = stored ?? { pages: [] }
  const foreign = hosts.flatMap(({ host, own }) => (own ? [] : [host]))
  // Addresses of competitors come from purchased lists too. A program reads those it may see there.
  const hidden =
    actor.kind !== 'session' &&
    pages.some(({ host, source }) => source === 'known' && foreign.includes(host))
  const visible = hidden ? new Set((await savedAddresses(db, site, foreign, readers)).map(opened)) : null
  const named = ({ host, url, source }: { host: string; url: string; source: string }) =>
    !visible || source !== 'known' || !foreign.includes(host) || visible.has(url) ? url : null
  return SiteComparison.parse({
    ...{ workspaceId: site, ...found, comparison: stored && comparison },
    sites: hosts.map((entry) => {
      const own = pages.filter(({ host }) => host === entry.host)
      const list = own.map(({ host, ...page }) => ({ ...page, url: named({ host, ...page }) }))
      return { ...comparedSite(entry, own), list }
    }),
  })
}

// Free. While one is running this answers with that one.
export async function startSiteComparison(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  readers = everything(actor),
) {
  const { hosts, mayRun, domain } = await workspaceQuery(
    ...([db, actor, site] as const),
    z.custom<Awaited<ReturnType<typeof store.read>> & { domain: string }>(),
    async (tx, s) => ({ ...(await store.read(tx, s, null)), domain: s.domain }),
  )
  if (!mayRun) throw new Fault('forbidden')
  const names = hosts.map(({ host }) => host)
  const { pages: visited } = await trafficOf(db, readers.search_console, site)
  const addresses = [
    ...visited
      .filter(({ clicks }) => clicks > 0)
      .toSorted((a, b) => b.clicks - a.clicks)
      .map(({ path }) => 'https://' + domain + path),
    ...(await savedAddresses(db, site, names, readers)),
  ]
  const pages = names.flatMap((host) => chosen(host, addresses))
  const started = await workspaceCommand(db, actor, site, (tx, s) => store.start(tx, s, pages))
  if ('id' in started) return siteComparison(db, actor, site, started.id, readers)
  if (started.error === 'not_configured') throw noCrawler()
  throw started.error === 'no_competitor'
    ? new Fault('invalid_request', { fields: [{ path: 'site', issue: 'no_competitor' }] })
    : new Fault(started.error)
}

// ---------------------------------------------------------------- reading a page

type Reply = Extract<Awaited<ReturnType<FetchPage>>, { ok: true }>
// Counts of one page and the rules of the audit it breaks, with the links of its own website.
export function comparedPage(reply: Reply, origin: string) {
  const { facts, links } = analyze(reply.html, origin, reply.path, { robots: reply.robots })
  const { technical: t, content, structured } = facts
  const ms = reply.response?.ttfb ?? reply.elapsed ?? null
  if (t && ms !== null) t.response = reply.response ?? { ttfb: ms, transferred: 0 }
  const counted: ComparedFacts = {
    ...{ ms, bytes: t?.bytes ?? 0 },
    ...{ scripts: t?.scripts ?? 0, styles: t?.stylesheets ?? 0, images: t?.images ?? 0 },
    ...{ missingAlt: facts.missingAlt, titles: facts.titles, descriptions: facts.descriptions },
    ...{ headings: facts.headings, structured: structured?.entities ?? 0, noindex: facts.noindex },
    rules: check(facts).flatMap(({ rule }) => (comparedRules.has(rule) ? [rule] : [])),
  }
  return {
    // Without any word its scripts probably write the page, so nothing can be said about it.
    empty: !content?.words,
    facts: counted,
    links: [...new Set(links.map(({ path }) => path))].filter(
      (path) => !path.includes('?') && ![pathKey('/'), pathKey(reply.path)].includes(pathKey(path)),
    ),
  }
}
// Reads the next page that is due and stores its counts. False when none is due.
export async function readComparedPage(
  db: Database,
  fetch: FetchPage,
  signal: AbortSignal,
  at?: number,
) {
  const ticket = signal.aborted ? null : await store.take(db, at)
  if (!ticket) return false
  const address = briefAddress(ticket.url)
  if (!address) {
    await store.finish(db, ticket, { reason: 'address', status: null, facts: null }, false, at)
    return true
  }
  const { origin, reply } = await openPage(fetch, address, {
    ...{ run: ticket.comparison, signal, permit: () => store.active(db, ticket) },
    ...{ organizationId: ticket.organizationId, workspaceId: ticket.workspaceId },
  })
  const refused = refusal(reply)
  const page = !refused && reply.ok ? withinPageBudget(() => comparedPage(reply, origin)) : null
  const found: store.ComparedFinding =
    page && !page.empty
      ? { reason: null, status: 200, facts: page.facts }
      : { ...(refused ?? { reason: page ? 'unsupported' : 'oversize', status: 200 }), facts: null }
  if (ticket.home && page && !page.empty)
    found.links = page.links.slice(0, 3 * comparedPages).map((path) => origin + path)
  await store.finish(db, ticket, found, mayPass(found), at)
  return true
}
