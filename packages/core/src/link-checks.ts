import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { parse, children, pageLabels, withinPageBudget, type PageSource } from './page-parser.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { domainKey, pageKey } from '@crawlfoundry/contracts/backlinks'
import type { Fetched, FetchJob, FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  LinkCheckDetail,
  LinkCheckId,
  LinkCheckQuery,
  LinkChecks,
  LinkCheckStart,
  LinkCheckStarted,
  type LinkChange,
  type LinkCheckReason,
} from '@crawlfoundry/contracts/link-checks'
import { nextCursor, skipOf, sortBy } from '@crawlfoundry/contracts/market-insights'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  backlinks,
  linkChecks,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { linkKey, pageAuthority, singleLinks, sort, today } from './backlinks-analysis.ts'
import { inTarget } from '@crawlfoundry/contracts/market-target'
import { fetchedFor } from './backlinks.ts'
import { briefAddress, twin } from './company-brief.ts'
import { Fault, noCrawler } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { release } from './saved-lists.ts'

// Checks for free whether the links of a saved list still stand (docs/backlinks.md). The web
// server orders the check, the worker opens the pages through the protected fetch service.

// The lists that name the single links of a domain, as the page shows them.
const lists = async (tx: Tx, s: Scope, domain: string, day: string) => [
  ...(await backlinks.linkDocuments(tx, s, [domain], day, 1, { depth: 10 })),
  ...(await backlinks.linkSelections(tx, s, domain, day)),
]

export function linkCheckService(db: Database, { file = false } = {}) {
  return {
    // Only links the saved lists of the domain name as standing, so nobody names a page freely.
    start(actor: Principal, id: WorkspaceId, input: LinkCheckStart) {
      const { domain: wanted, selection, target } = LinkCheckStart.parse(input)
      return moduleCommand('backlinks', db, actor, id, async (tx, s) => {
        const domain = wanted ?? marketDomain(s.domain)
        const saved = singleLinks(sort(await lists(tx, s, domain, today()), domain), today())
        const standing = saved.links.flatMap(({ link, lost }) => (lost ? [] : [link]))
        const known = new Map(standing.map((link) => [linkKey(link), link]))
        let day = saved.day
        if (target && selection.kind === 'links') {
          const lists = await fetchedFor(tx, s, { domain, target }, today())
          const list = lists.find((item) => item.type === 'targetLinks') ?? lists[0]
          if (list && (!saved.current || saved.current.partial || saved.current.date < list.date)) {
            known.clear()
            for (const link of list.rows) if (!link.fromCut) known.set(linkKey(link), link)
            day = list.date
          }
        }
        if (!day) throw new Fault('not_found')
        const chosen =
          selection.kind === 'links'
            ? [...new Set(selection.links.map(linkKey))].map((name) => known.get(name))
            : sortBy(
                standing.filter(
                  (link) =>
                    selection.minAuthority === undefined ||
                    (pageAuthority(link) ?? -1) >= selection.minAuthority,
                ),
                pageAuthority,
                true,
              ).slice(0, selection.count)
        const links = chosen.map((link) => {
          if (!link || (target && !inTarget(link.to, domain, target))) throw new Fault('not_found')
          return {
            host: new URL(link.from).hostname,
            from: link.from,
            to: link.to,
            anchor: link.anchor,
            follow: link.follow,
          }
        })
        if (!links.length) throw new Fault('not_found')
        const started = await linkChecks.start(tx, s, domain, day, links)
        if ('error' in started)
          throw started.error === 'not_configured' ? noCrawler() : new Fault(started.error)
        const [check] = await linkChecks.list(tx, s, started.id)
        return LinkCheckStarted.parse({ workspaceId: s.site, check })
      })
    },
    stop(actor: Principal, id: WorkspaceId, check: LinkCheckId) {
      const wanted = LinkCheckId.parse(check)
      return moduleCommand('backlinks', db, actor, id, async (tx, s) => {
        if (!(await linkChecks.stop(tx, s, wanted))) throw new Fault('not_found')
        const [stopped] = await linkChecks.list(tx, s, wanted)
        return LinkCheckStarted.parse({ workspaceId: s.site, check: stopped })
      })
    },
    // The newest twenty checks.
    list(actor: Principal, id: WorkspaceId) {
      return moduleQuery('backlinks', db, actor, id, LinkChecks, async (tx, s) => ({
        workspaceId: s.site,
        checks: await linkChecks.list(tx, s),
      }))
    },
    get(actor: Principal, id: WorkspaceId, input: LinkCheckQuery) {
      const { id: wanted, state, limit, cursor } = LinkCheckQuery.parse(input)
      return moduleQuery('backlinks', db, actor, id, LinkCheckDetail, async (tx, s) => {
        const [check] = await linkChecks.list(tx, s, wanted)
        if (!check) throw new Fault('not_found')
        if (file || actor.kind !== 'session') {
          // The links are those of saved lists, so their release counts for them too.
          const saved = await lists(tx, s, check.domain, check.day)
          if (singleLinks(sort(saved, check.domain), check.day).day !== check.day)
            throw new Fault(actor.kind === 'session' ? 'forbidden' : 'not_shared')
          await release(tx, { ...s, file: file && actor.kind }, saved)
        }
        const skip = skipOf(cursor)
        const { total, rows } = await linkChecks.rows(tx, wanted, { state, limit, skip })
        return {
          workspaceId: s.site,
          check,
          total,
          rows,
          nextCursor: nextCursor(skip, rows.length, total),
        }
      })
    },
  }
}

// ---------------------------------------------------------------- reading a page

type Found = { to: string; anchor: string; follow: boolean }
const attribute = (node: Tree.Element, name: string) =>
  node.attrs.find((attr) => attr.name === name)?.value
const plain = (text: string) => foldWhitespace(text).trim()
export function eachPageLink(
  html: PageSource,
  page: string,
  visit: (to: string, node: Tree.Element, follow: boolean) => void,
) {
  const links: Tree.Element[] = []
  let base = page
  let follow = true
  const stack: Tree.Node[] = [parse(html)]
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node) {
      const href = attribute(node, 'href')
      if (node.tagName === 'base' && href) base = URL.parse(href, page)?.href ?? base
      if (
        node.tagName === 'meta' &&
        attribute(node, 'name')?.toLowerCase() === 'robots' &&
        /\b(nofollow|none)\b/i.test(attribute(node, 'content') ?? '')
      )
        follow = false
      if ((node.tagName === 'a' || node.tagName === 'area') && href) links.push(node)
    }
    children(node, stack)
  }
  // Inside out, so the monitor can reuse the labels of nested links.
  let previous: string | undefined
  let address: string | undefined
  for (let i = links.length - 1; i >= 0; i--) {
    const node = links[i]!
    const href = attribute(node, 'href')!
    if (href !== previous) {
      previous = href
      const to = URL.parse(href, base)
      address = to && /^https?:$/.test(to.protocol) ? to.href.slice(0, 2100).toWellFormed() : undefined
    }
    if (address) visit(address, node, follow)
  }
}

// Every link of a page with its full address, text and whether search engines may follow it.
export function pageLinks(html: PageSource, page: string, followed = true): Found[] {
  const links: Found[] = []
  const { collect } = pageLabels('monitor', html)
  eachPageLink(html, page, (to, node, follow) => {
    links.push({
      to,
      anchor: collect(node).toWellFormed(),
      follow: followed && follow && !/\bnofollow\b/i.test(attribute(node, 'rel') ?? ''),
    })
  })
  return links.reverse()
}

const unread = (reason: LinkCheckReason, status: number | null = null): linkChecks.Finding => ({
  ...{ state: 'unreachable', reason, status, changes: [] },
  ...{ target: null, anchor: null, follow: null },
})
// Compares a saved link with the links its page has now. Another page of the same domain counts
// as a changed target. A page without any link says nothing: scripts probably add them.
export function judgeLink(
  saved: { to: string; anchor: string | null; follow: boolean | null },
  found: readonly Found[],
  status: number,
): linkChecks.Finding {
  if (!found.length) return unread('unsupported', status)
  const same = (a: string | null, b: string) =>
    a === null || plain(a).slice(0, 300).toLowerCase() === b.toLowerCase()
  const exact = found.filter((link) => pageKey(link.to) === pageKey(saved.to))
  const candidates = exact.length
    ? exact
    : found.filter((link) => domainKey(link.to) === domainKey(saved.to))
  const compared = candidates.map((link) => ({
    link,
    changes: [
      ...(exact.length ? [] : ['target' as const]),
      ...(same(saved.anchor, link.anchor) ? [] : ['anchor' as const]),
      ...(saved.follow === null || saved.follow === link.follow ? [] : ['follow' as const]),
    ] satisfies LinkChange[],
  }))
  // A page can link twice. The link closest to the saved one counts.
  const [best] = compared.toSorted((a, b) => a.changes.length - b.changes.length)
  if (!best) return { ...unread('unsupported', status), state: 'gone', reason: null }
  return {
    state: best.changes.length ? 'changed' : 'present',
    reason: null,
    status,
    changes: best.changes,
    target: best.link.to,
    anchor: best.link.anchor || null,
    follow: best.link.follow,
  }
}

// Saved addresses have no query (publicUrl). A script without its query is another page, so what
// it lacks proves nothing.
const needsQuery = /\.(?:php\d?|aspx?|jsp|cgi|cfm|pl)$/i
const pageTimeout = 40_000
type Reader = Pick<linkChecks.Ticket, 'organizationId' | 'workspaceId'> & {
  run: string
  signal: AbortSignal
  permit: () => Promise<boolean>
}
// Opens one page through the protected fetch service. The permit is asked before each request.
export async function openPage(
  fetch: FetchPage,
  address: { origin: string; path: string },
  { run, organizationId, workspaceId, signal, permit }: Reader,
) {
  const read = async (origin: string) => {
    const job: FetchJob = {
      ...{ run, origin, path: address.path },
      binding: { kind: 'public', organizationId, workspaceId, approvalId: run },
    }
    const limit = AbortSignal.any([signal, AbortSignal.timeout(pageTimeout)])
    return { origin, reply: await fetch(job, limit, permit) }
  }
  const first = await read(address.origin)
  // Many websites answer only with or only without "www".
  return !first.reply.ok && (first.reply.reason === 'redirect' || first.reply.reason === 'dns')
    ? read(twin(address.origin))
    : first
}
// Why an answer shows no page. Null: it does.
export const refusal = (reply: Fetched): { reason: LinkCheckReason; status: number | null } | null =>
  !reply.ok
    ? { reason: reply.reason === 'throttled' ? 'busy' : reply.reason, status: null }
    : reply.status === 200
      ? null
      : { reason: 'status', status: reply.status }
const passing = new Set<LinkCheckReason>(['interrupted', 'busy', 'unreachable'])
// Whether the same page may answer in a moment.
export const mayPass = (found: { reason: LinkCheckReason | null; status: number | null }) =>
  (found.reason !== null && passing.has(found.reason)) || (found.status !== null && found.status >= 500)
// Reads the next page that is due and stores what became of its link. False when none is due.
export async function readLinkCheck(db: Database, fetch: FetchPage, signal: AbortSignal, at?: number) {
  const ticket = signal.aborted ? null : await linkChecks.take(db, at)
  if (!ticket) return false
  const { check: run, organizationId, workspaceId } = ticket
  const address = briefAddress(ticket.from)
  if (!address) {
    await linkChecks.finish(db, ticket, unread('address'), false, at)
    return true
  }
  const permit = () => linkChecks.active(db, ticket)
  const { origin, reply } = await openPage(fetch, address, {
    ...{ run, organizationId, workspaceId, signal, permit },
  })
  const found = !reply.ok
    ? unread(reply.reason === 'throttled' ? 'busy' : reply.reason)
    : reply.status === 404 || reply.status === 410
      ? { ...unread('status', reply.status), state: 'gone' as const, reason: null }
      : reply.status !== 200
        ? unread('status', reply.status)
        : (withinPageBudget(() =>
            judgeLink(
              ticket,
              pageLinks(reply.html, origin + reply.path, !reply.robots?.nofollow),
              reply.status,
            ),
          ) ?? unread('oversize', reply.status))
  const proven = found.state !== 'gone' || !needsQuery.test(address.path)
  await linkChecks.finish(
    db,
    ticket,
    proven ? found : unread('incomplete', found.status),
    mayPass(found),
    at,
  )
  return true
}
