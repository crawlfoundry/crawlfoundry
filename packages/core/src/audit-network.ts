import type { AuditId } from '@crawlfoundry/contracts/access'
import type { AuditInsightQuery, DepthBucket } from '@crawlfoundry/contracts/audit-insights'
import {
  auditInsights,
  type LinkGraph,
  type LinkMetricsDoc,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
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
  const { depth, parent } = clickPaths(destinations)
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

export function clickPaths(destinations: Map<number, number[]>) {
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
  return { depth, parent }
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

export function depthBucket(depth: number | null): DepthBucket {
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
  // Only these pages are listed. The figures still describe the whole run.
  within?: Set<number>,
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
    bucket || filter || within
      ? ordered.filter(
          (row) =>
            (!bucket || depthBucket(row.graph.depth) === bucket) &&
            (!filter || matches(row)) &&
            (!within || within.has(row.ordinal)),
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

type StoredPage = NonNullable<Awaited<ReturnType<typeof auditInsights.inventory>>>['rows'][number]
export function project({ ordinal, ...row }: StoredPage, network: Pick<Topology, 'graph'> | null) {
  return { ...row, graph: network?.graph(ordinal) ?? null }
}
