import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChangedPageList,
  ChangedPagesQuery,
  DepthList,
  DepthQuery,
  SeenPagesQuery,
  type SeenPageList,
  type TrafficBasis,
} from '@crawlfoundry/contracts/agent/audit'
import { pageSizes } from '@crawlfoundry/contracts/agent/common'
import { ruleLevel, type Rule } from '@crawlfoundry/contracts/evidence'
import { auditReader, auditStats, type Database, type Principal } from '@crawlfoundry/database'
import { depthWindow, isWhole, topology } from './audit-insights.ts'
import { auditPages, ordinalsOf, pairOf, readRun } from './audit-reader.ts'
import { listed, portion, windowOf } from './listing.ts'
import { partOf } from './person-or-grant.ts'
import { pathKey, searchByPage } from './search-reader.ts'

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
    of(path: string) {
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

export async function auditLinkDepth(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: DepthQuery,
  reader?: Principal,
) {
  const query = DepthQuery.parse(input)
  const window = windowOf(query)
  const { minDepth, minImpressions, sort = minImpressions ? 'impressions' : 'depth' } = query
  const traffic = await trafficOf(db, reader, site)
  return readRun(db, actor, site, query.audit, 'pages', DepthList, async ({ tx, s, run, about }) => {
    const { auditId, pagesChecked } = run.summary
    const basis = { ...about, traffic: traffic.basis }
    const network = await topology(tx, s, auditId, null)
    if (!network) return { ...basis, distribution: null, ...listed(window, 0, []) }
    // Everything beyond the click depth needs the addresses of all chosen pages.
    const whole = minDepth !== undefined || sort === 'impressions'
    const { rows, total, ...found } = depthWindow(
      network,
      pagesChecked,
      { bucket: query.bucket, filter: query.filter, page: whole ? '1' : String(window.page) },
      isWhole(run.summary),
      whole ? pagesChecked : window.size,
    )
    const chosen = rows.filter(
      ({ graph }) => minDepth === undefined || graph.depth === null || graph.depth >= minDepth,
    )
    const places = await auditReader.addressesOf(tx, s, auditId, ordinalsOf(chosen))
    const items = chosen.flatMap(({ ordinal, graph }) => {
      const place = places.get(ordinal)
      if (!place) return []
      const { clicks, impressions } = traffic.of(place.path)
      const { depth, sources, destinations, contentSources, authority } = graph
      return [{ ...place, depth, sources, destinations, contentSources, authority, clicks, impressions }]
    })
    const seen =
      traffic.known && minImpressions
        ? items.filter((row) => (row.impressions ?? 0) >= minImpressions)
        : items
    if (sort === 'impressions') seen.sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1))
    return {
      ...basis,
      distribution: {
        checked: found.checked,
        buckets: found.buckets,
        median: found.median,
        p90: found.p90,
        max: found.max,
        withoutSources: found.noSources,
        orphans: found.orphanCandidates,
      },
      ...(whole ? portion(window, seen) : listed(window, total, seen)),
    }
  })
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
    const items = found.items.map((page) => ({ ...page, ...traffic.of(page.path) }))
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
    const rows = pages
      .map((page) => ({
        ...page,
        new: query.state === 'fixed' ? [] : page.new.filter(counts),
        fixed: query.state === 'new' ? [] : page.fixed.filter(counts),
        ...traffic.of(page.path),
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
