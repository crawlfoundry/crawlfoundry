import { z } from 'zod'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import {
  AuditInsightQuery,
  AuditInsights,
  type DepthBucket,
  RunSelection,
  UrlSelection,
} from '@crawlfoundry/contracts/audit-insights'
import {
  auditQueries,
  auditInsights,
  auditTree,
  type Principal,
  type Database,
  type Tx,
  type Scope,
  type LinkGraph,
  type LinkMetricsDoc,
} from '@crawlfoundry/database'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { workspaceQuery, Fault, requireAccess } from './access.ts'
import { internalAuthority } from './internal-authority.ts'

// A click path starts at the actual entry page, which may have redirected.
// Duplicate links and placements do not change path length. Count distinct
// other pages, so a link to the same page cannot conceal an isolated URL.
// The database groups distinct other targets per source in ascending order,
// which keeps the tie-break stable when several click paths are equally short.
// Depth and sources cover every checked page. Authority only ranks eligible
// pages of this run and stays null for older data or an unusable graph.
function reachability(reach: LinkGraph | null | undefined) {
  if (!reach) return null
  const authority = internalAuthority(reach)
  const destinations = new Map<number, number[]>(),
    sources = new Map<number, number>(),
    content = new Map<number, number>(),
    listed = new Set(reach.listed)
  for (const [src, targets, linked] of reach.links) {
    destinations.set(src, targets)
    for (const dst of targets) sources.set(dst, (sources.get(dst) ?? 0) + 1)
    for (const dst of linked) content.set(dst, (content.get(dst) ?? 0) + 1)
  }
  const depth = new Map([[0, 0]])
  const parent = new Map<number, number>()
  const pending = [0]
  for (const current of pending) {
    for (const next of destinations.get(current) ?? []) {
      if (depth.has(next)) continue
      depth.set(next, (depth.get(current) ?? 0) + 1)
      parent.set(next, current)
      pending.push(next)
    }
  }
  return {
    sitemap: reach.sitemap,
    // [ordinal, depth, parent, authority in tenths] of pages with a depth or an authority.
    stored() {
      const ordinals = [...new Set([...depth.keys(), ...(authority?.keys() ?? [])])].sort(
        (x, y) => x - y,
      )
      return ordinals.map((ordinal) => {
        const rated = authority?.get(ordinal)
        return [
          ordinal,
          depth.get(ordinal) ?? null,
          parent.get(ordinal) ?? null,
          rated === undefined ? null : Math.round(rated * 10),
        ] as [number, number | null, number | null, number | null]
      })
    },
    graph: (ordinal: number) => ({
      depth: depth.get(ordinal) ?? null,
      sources: sources.get(ordinal) ?? 0,
      destinations: destinations.get(ordinal)?.length ?? 0,
      contentSources: content.get(ordinal) ?? 0,
      authority: authority?.get(ordinal) ?? null,
      ...(listed.has(ordinal) ? { fromSitemap: true as const } : {}),
    }),
    route(ordinal: number) {
      if ((depth.get(ordinal) ?? Infinity) >= 24) return []
      const trail = [ordinal]
      let cursor = parent.get(ordinal)
      while (cursor !== undefined) {
        trail.push(cursor)
        cursor = parent.get(cursor)
      }
      return trail.reverse()
    },
  }
}

// Derived once at publication (data.store_link_metrics) from the network that
// readers analyzed on every request before. Null means too large to analyze.
export function deriveLinks(graph: LinkGraph | null): LinkMetricsDoc {
  const network = reachability(graph)
  return network ? { overflow: false, pages: network.stored() } : { overflow: true, pages: [] }
}

type Topology = NonNullable<ReturnType<typeof reachability>>
// The stored metrics of a run with the interface of reachability(). Older runs
// without stored metrics read the network once for this request.
export async function topology(
  tx: Tx,
  s: Scope,
  auditId: AuditId,
  ordinals: number[] | null,
  trail: number | null = null,
): Promise<Pick<Topology, 'sitemap' | 'graph' | 'route'> | null> {
  const stored = await auditInsights.linkMetrics(tx, s, auditId, ordinals, trail)
  if (!stored || stored.state === 'overflow') return null
  if (stored.state === 'missing') return reachability(await auditInsights.reach(tx, s, auditId))
  const rows = new Map(stored.rows.map((row) => [row[0], row]))
  return {
    sitemap: stored.sitemap,
    graph(ordinal: number) {
      const [
        ,
        depth = null,
        sources = 0,
        destinations = 0,
        contentSources = 0,
        rated = null,
        listed = false,
      ] = rows.get(ordinal) ?? []
      return {
        depth,
        sources,
        destinations,
        contentSources,
        authority: rated === null ? null : rated / 10,
        ...(listed ? { fromSitemap: true as const } : {}),
      }
    },
    route: (ordinal: number) => (ordinal === trail && stored.trail ? stored.trail : []),
  }
}

function depthBucket(depth: number | null): DepthBucket {
  if (depth === null) return 'unreachable'
  return (['zero', 'one', 'two', 'three'] as const)[depth] ?? (depth < 6 ? 'fourFive' : 'sixPlus')
}

// The entry point is zero clicks away. Percentiles use nearest rank over
// reachable URLs, including the entry. A missing path is not a depth of zero.
// Orphan candidates need a complete, unrestricted run that evaluated a sitemap.
// Otherwise a page without sources may only lack an unvisited referring page.
export function depthWindow(
  topology: Pick<Topology, 'sitemap' | 'graph'>,
  checked: number,
  query: Omit<Extract<AuditInsightQuery, { part: 'depth' }>, 'part'>,
  complete: boolean,
  size = 20,
) {
  const buckets = { zero: 0, one: 0, two: 0, three: 0, fourFive: 0, sixPlus: 0, unreachable: 0 }
  const ordered = Array.from({ length: checked }, (_, ordinal) => ({
    ordinal,
    graph: topology.graph(ordinal),
  })).sort((a, b) => (a.graph.depth ?? checked) - (b.graph.depth ?? checked))
  const eligible = complete && topology.sitemap
  const orphan = ({ ordinal, graph }: (typeof ordered)[number]) =>
    eligible && ordinal > 0 && !!graph.fromSitemap && !graph.sources
  let noSources = 0,
    orphans = 0,
    authorityPages = 0
  for (const row of ordered) {
    buckets[depthBucket(row.graph.depth)]++
    if (!row.graph.sources) noSources++
    if (orphan(row)) orphans++
    if (row.graph.authority !== null) authorityPages++
  }
  const reachable = checked - buckets.unreachable
  const percentile = (q: number) => ordered[Math.ceil(reachable * q) - 1]?.graph.depth ?? 0
  const { bucket, filter } = query
  // Authority filters list every rated page, including the entry page.
  const ranked = filter === 'authorityHigh' || filter === 'authorityLow'
  const matches = (row: (typeof ordered)[number]) =>
    ranked
      ? row.graph.authority !== null
      : row.ordinal > 0 &&
        (filter === 'orphans'
          ? orphan(row)
          : filter === 'noContent'
            ? !row.graph.contentSources
            : row.graph.sources === 1)
  const selected =
    bucket || filter
      ? ordered.filter(
          (row) => (!bucket || depthBucket(row.graph.depth) === bucket) && (!filter || matches(row)),
        )
      : ordered
  if (ranked) {
    const sign = filter === 'authorityHigh' ? -1 : 1
    selected.sort(
      (a, b) => sign * ((a.graph.authority ?? 0) - (b.graph.authority ?? 0)) || a.ordinal - b.ordinal,
    )
  }
  const from = (Number(query.page ?? 1) - 1) * size
  return {
    checked,
    noSources,
    orphanCandidates: eligible ? orphans : null,
    authorityPages,
    buckets,
    median: percentile(0.5),
    p90: percentile(0.9),
    max: percentile(1),
    total: selected.length,
    rows: selected.slice(from, from + size),
  }
}

export type Run = Awaited<ReturnType<typeof auditQueries.runIndex>>[number]
export const isWhole = ({ coverage, crawlLimits, interrupted }: Run['summary']) =>
  coverage === 'complete' && !crawlLimits && !interrupted
// At most three earlier runs a change may be measured against, newest first.
export async function comparableRuns(tx: Tx, s: Scope, run: Run) {
  return priorRuns(run, await auditQueries.runIndex(tx, s, undefined, run.summary.coverage))
}
function priorRuns(run: Run, recent: Run[]) {
  const current = run.summary
  return recent
    .filter(
      (r) =>
        r.available &&
        r.summary.checkedAt < current.checkedAt &&
        r.summary.domain === current.domain &&
        r.summary.source === current.source &&
        r.summary.coverage === current.coverage &&
        !current.crawlLimits &&
        !r.summary.crawlLimits &&
        (current.coverage !== 'partial' ||
          current.source !== 'export' ||
          (!!run.selection && run.selection === r.selection)) &&
        r.summary.pageLimit === current.pageLimit &&
        r.normalization === run.normalization &&
        r.ruleVersion === run.ruleVersion,
    )
    .slice(0, 3)
}

type StoredPage = NonNullable<Awaited<ReturnType<typeof auditInsights.inventory>>>['rows'][number]
type Network = Awaited<ReturnType<typeof topology>>
export function project({ ordinal, ...row }: StoredPage, network: Pick<Topology, 'graph'> | null) {
  return { ...row, graph: network?.graph(ordinal) ?? null }
}
// One page with its click path and the same address in the comparable earlier runs.
export async function readPage(tx: Tx, s: Scope, run: Run, focus: UrlId) {
  const query = { part: 'page' as const, focus }
  const { auditId } = run.summary
  const stored = (await auditInsights.inventory(tx, s, auditId, query))?.rows[0]
  if (!stored) return undefined
  const network: Network = await topology(tx, s, auditId, [stored.ordinal], stored.ordinal)
  const route = await auditInsights.route(tx, s, auditId, network?.route(stored.ordinal) ?? [])
  const prior = []
  let expiresAt = run.expiresAt
  for (const old of await comparableRuns(tx, s, run)) {
    const earlier = await auditInsights.inventory(tx, s, old.summary.auditId, query)
    if (!earlier) continue
    const previous = earlier.rows[0]
    prior.push({ run: old.summary, page: previous ? project(previous, null) : null })
    expiresAt = Math.min(expiresAt, old.expiresAt)
  }
  return { expiresAt, page: project(stored, network), route, prior }
}

export async function getAuditInsights(
  db: Database,
  actor: Principal,
  target: AuditInput,
  params: AuditInsightQuery,
) {
  requireAccess(actor)
  const { workspaceId, auditId } = AuditInput.parse(target)
  const query = AuditInsightQuery.parse(params)
  const result = await workspaceQuery(db, actor, workspaceId, AuditInsights, async (tx, s) => {
    const [run] = await auditQueries.runIndex(tx, s, auditId)
    if (!run) return undefined
    if (!run.available) throw new Fault('detail_expired')
    const base = { workspaceId, auditId, expiresAt: run.expiresAt }

    const depthDistribution = async (query: Extract<AuditInsightQuery, { part: 'depth' }>) => {
      const checked = run.summary.pagesChecked
      const network = checked && checked <= 10000 ? await topology(tx, s, auditId, null) : null
      if (!network) return { ...base, part: query.part, distribution: null }
      const { rows, ...stats } = depthWindow(network, checked, query, isWhole(run.summary))
      if (!rows.length && Number(query.page ?? 1) > 1) return undefined
      const paths = rows.length
        ? await auditInsights.route(
            tx,
            s,
            auditId,
            rows.map((row) => row.ordinal),
          )
        : []
      const endpoints = []
      for (const [index, { graph }] of rows.entries()) {
        const endpoint = paths?.[index]
        if (!endpoint) return undefined
        endpoints.push({ ...endpoint, ...graph })
      }
      return { ...base, part: query.part, distribution: { ...stats, rows: endpoints } }
    }

    const compareRuns = async (
      query: Extract<AuditInsightQuery, { part: 'selection' | 'linkChanges' }>,
    ) => {
      const [earlier] = await auditQueries.runIndex(tx, s, query.before)
      if (!earlier) return undefined
      if (!earlier.available) throw new Fault('detail_expired')
      if (earlier.summary.checkedAt >= run.summary.checkedAt) throw new Fault('invalid_request')
      // A reduced run keeps no single links to compare.
      if (
        query.part === 'linkChanges' &&
        (earlier.retention === 'reduced' || run.retention === 'reduced')
      )
        throw new Fault('detail_expired')
      if (query.part === 'selection') {
        const before = earlier.summary,
          after = run.summary
        if (
          before.source !== 'export' ||
          after.source !== 'export' ||
          before.pagesChecked > 25 ||
          after.pagesChecked > 25
        )
          throw new Fault('invalid_request')
        const rows = await auditInsights.selection(tx, s, query.before, auditId)
        const set = (id: string) =>
          new Map(rows.filter((r) => r.auditId === id).map(({ urlId, path }) => [path, { urlId, path }]))
        const first = set(query.before),
          last = set(auditId)
        if (first.size !== before.pagesChecked || last.size !== after.pagesChecked)
          throw new Fault('detail_expired')
        const earlierOnly = [...first.values()].filter((r) => !last.has(r.path))
        const laterOnly = [...last.values()].filter((r) => !first.has(r.path))
        return {
          ...base,
          expiresAt: Math.min(run.expiresAt, earlier.expiresAt),
          part: query.part,
          before,
          after,
          common: first.size - earlierOnly.length,
          earlierOnly,
          laterOnly,
        }
      }
      const window = await auditInsights.linkChanges(tx, s, auditId, query)
      if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
      return {
        ...base,
        expiresAt: Math.min(run.expiresAt, earlier.expiresAt),
        part: query.part,
        before: earlier.summary,
        after: run.summary,
        ...window,
      }
    }

    const inventory = async (query: Extract<AuditInsightQuery, { part: 'inventory' }>) => {
      // Pages without linking or linked pages need the single links.
      if (
        run.retention === 'reduced' &&
        (query.criterion === 'no_sources' || query.criterion === 'no_targets')
      )
        throw new Fault('detail_expired')
      const window = await auditInsights.inventory(tx, s, auditId, query)
      if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
      const network =
        query.graph === 'yes'
          ? await topology(
              tx,
              s,
              auditId,
              window.rows.map((row) => row.ordinal),
            )
          : null
      const rows = window.rows.map((row) => project(row, network))
      return { ...base, part: query.part, total: window.total, stats: window.stats, rows }
    }

    switch (query.part) {
      case 'titles': {
        const ids = UrlSelection.parse(query.ids.split(','))
        const rows = await auditInsights.titles(tx, s, auditId, ids)
        if (!rows || rows.length !== ids.length || rows.some((row, i) => row.urlId !== ids[i]))
          return undefined
        return { ...base, part: query.part, rows }
      }
      case 'runs': {
        const ids = RunSelection.parse(query.ids.split(','))
        if (!ids.includes(auditId)) throw new Fault('invalid_request')
        const runs = await auditInsights.runs(tx, s, ids)
        if (runs.length !== ids.length) return undefined
        return { ...base, part: query.part, runs }
      }
      case 'overview': {
        const totals = await auditInsights.overview(tx, s, auditId)
        if (!totals) return undefined
        const prior = (await comparableRuns(tx, s, run)).map((r) => r.summary)
        return { ...base, part: query.part, totals, prior }
      }
      case 'depth':
        return depthDistribution(query)
      case 'selection':
      case 'linkChanges':
        return compareRuns(query)
      case 'directories': {
        const window = await auditInsights.directories(tx, s, auditId, query)
        if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'tree': {
        const folder = query.folder ?? '/'
        const window = await auditTree.tree(tx, s, auditId, folder, run.summary.source !== 'export')
        if (!window || (folder !== '/' && !window.pages)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'links': {
        if (run.retention === 'reduced') throw new Fault('detail_expired')
        const window = await auditInsights.links(tx, s, auditId, query)
        if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'page': {
        const page = await readPage(tx, s, run, query.focus)
        return page && { ...base, part: query.part, ...page }
      }
      case 'inventory':
        return inventory(query)
    }
  })
  // Do not return an old projection after the site was reassigned or compacted
  // while a large query was waiting on the database.
  await workspaceQuery(db, actor, workspaceId, z.literal(true), async (tx, s) => {
    const also =
      result.part === 'page'
        ? result.prior.map((p) => p.run.auditId)
        : result.part === 'linkChanges' || result.part === 'selection'
          ? [result.before.auditId]
          : []
    for (const id of [auditId, ...also]) {
      const [run] = await auditQueries.runIndex(tx, s, id)
      if (!run) return undefined
      if (!run.available) throw new Fault('detail_expired')
    }
    return true as const
  })
  return result
}
