import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChangedPageList,
  ChangedPagesQuery,
  SeenPagesQuery,
  type SeenPageList,
  type TrafficBasis,
} from '@crawlfoundry/contracts/agent/audit'
import { pageSizes } from '@crawlfoundry/contracts/agent/common'
import { ruleLevel, type Rule } from '@crawlfoundry/contracts/evidence'
import { auditReader, auditStats, type Database, type Principal } from '@crawlfoundry/database'
import { pairOf } from './audit-comparison.ts'
import { auditPages, readRun } from './audit-reader.ts'
import { portion, windowOf } from './listing.ts'
import { partOf } from './person-or-grant.ts'
import { pathKey, searchByPage } from './search-reader.ts'

// The clicks a page needs to belong to the most visited quarter of all pages with clicks.
export function popular(clicks: number[]) {
  const ranked = clicks.filter((n) => n > 0).sort((a, b) => b - a)
  return ranked[Math.ceil(ranked.length / 4) - 1] ?? Infinity
}
// Pages of a run beside what they earn in search. The clicks belong to another area, so
// `reader` names who may read them. Without them a filter on clicks has no effect and the
// answer says why, so nobody takes an empty list for a good result.
const unknown = { clicks: null, impressions: null, clicksBefore: null }
export async function trafficOf(db: Database, reader: Principal | undefined, site: WorkspaceId) {
  const found = await partOf(reader, (actor) => searchByPage(db, actor, site))
  if ('missing' in found) {
    const basis: TrafficBasis = { missing: found.missing }
    return { basis, known: false, pages: [], of: () => unknown }
  }
  const { pages, readAt, period, compare, limited } = found
  const byPath = new Map(pages.map((page) => [pathKey(page.path), page]))
  const basis: TrafficBasis = { readAt, period, compare, limited }
  return {
    basis,
    known: true,
    pages,
    of(path: string, host?: string) {
      // searchByPage only covers the site's own host.
      if (host) return unknown
      const page = byPath.get(pathKey(path))
      if (page) {
        const { clicks, impressions, clicksBefore } = page
        return { clicks, impressions, clicksBefore }
      }
      // A complete report without the page: nobody saw it in search.
      return limited ? unknown : { clicks: 0, impressions: 0, clicksBefore: null }
    },
  }
}

// The list of pages beside their clicks, which are read only where somebody asks for them.
// They live in another store, so with a least number of clicks every page is looked at.
export async function auditSeenPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SeenPagesQuery,
  reader?: Principal,
): Promise<SeenPageList> {
  const { clicks, minClicks, ...filter } = SeenPagesQuery.parse(input)
  if (!clicks && !minClicks) return { ...(await auditPages(db, actor, site, filter)), traffic: null }
  const traffic = await trafficOf(db, reader, site)
  const read = async (range: Pick<SeenPagesQuery, 'audit' | 'limit' | 'offset'>) => {
    const found = await auditPages(db, actor, site, { ...filter, ...range })
    const items = found.items.map((page) => ({ ...page, ...traffic.of(page.path, page.host) }))
    return { ...found, items, traffic: traffic.basis }
  }
  if (!minClicks || !traffic.known) return read({})
  const window = windowOf(filter)
  const size = pageSizes.api.most
  const first = await read({ limit: size, offset: 0 })
  const rows = [...first.items]
  for (let { next } = first; next !== null;) {
    const more = await read({ audit: first.run.auditId, limit: size, offset: next })
    rows.push(...more.items)
    next = more.next
  }
  const chosen = rows.filter((page) => (page.clicks ?? 0) >= minClicks)
  if (!filter.sort) chosen.sort((a, b) => (b.clicks ?? 0) - (a.clicks ?? 0))
  return { ...first, ...portion(window, chosen) }
}

type Change = { clicks: number | null; clicksBefore: number | null; new: Rule[] }
const lost = ({ clicks, clicksBefore }: Change) =>
  clicks === null || clicksBefore === null ? 0 : clicksBefore - clicks
const weight = (rules: Rule[]) =>
  rules.reduce((sum, rule) => sum + (ruleLevel(rule) === 'error' ? 100 : 1), 0)
// The pages that lost most clicks first, then those with the gravest new findings.
export async function auditChangedPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ChangedPagesQuery,
  reader?: Principal,
) {
  const query = ChangedPagesQuery.parse(input)
  const window = windowOf(query)
  const traffic = await trafficOf(db, reader, site)
  const counts = (rule: Rule) =>
    (!query.rule || query.rule === rule) && (!query.severity || query.severity === ruleLevel(rule))
  return readRun(db, actor, site, query.after, 'pages', ChangedPageList, async (context) => {
    const { tx, s, run } = context
    const { earlier, compared } = await pairOf(context, query.before, 'pages')
    const pages = await auditStats.changedPages(tx, s, earlier.summary.auditId, run.summary.auditId)
    const ids = pages.map((page) => page.urlId)
    const hosts = await auditReader.pageHosts(tx, s, run.summary.auditId, ids)
    const rows = pages
      .map((page) => ({
        ...page,
        ...hosts.get(page.urlId),
        new: query.state === 'fixed' ? [] : page.new.filter(counts),
        fixed: query.state === 'new' ? [] : page.fixed.filter(counts),
        ...traffic.of(page.path, hosts.get(page.urlId)?.host),
      }))
      .filter(
        (row) =>
          row.new.length + row.fixed.length > 0 &&
          (!query.lostClicks || !traffic.known || lost(row) > 0),
      )
      .sort((a, b) => lost(b) - lost(a) || weight(b.new) - weight(a.new))
    return { ...compared, traffic: traffic.basis, ...portion(window, rows) }
  })
}
