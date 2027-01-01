import type { AuditId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DepthList, DepthQuery } from '@crawlfoundry/contracts/agent/audit'
import {
  AuditFolder,
  StructureWindow,
  structureAreaLimit,
  type DepthBucket,
  type StructureArea,
} from '@crawlfoundry/contracts/audit-insights'
import { auditReader, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { depthBucket, depthWindow, topology } from './audit-network.ts'
import { comparableRuns, isWhole, type Run } from './audit-run.ts'
import { ordinalsOf, readRun } from './audit-reader.ts'
import { listed, portion, windowOf } from './listing.ts'
import { popular, trafficOf } from './audit-traffic.ts'

export type Placed = {
  urlId: UrlId
  path: string
  host?: string | undefined
  depth: number | null
  sources: number
  clicks: number | null
}
const none = () =>
  ({ zero: 0, one: 0, two: 0, three: 0, fourFive: 0, sixPlus: 0, unreachable: 0 }) satisfies Record<
    DepthBucket,
    number
  >

// The top folder of a page, "/" for a page outside a folder.
export function folderOf(path: string) {
  const folder = AuditFolder.safeParse(/^\/[^/?]+\//.exec(path)?.[0] ?? '/')
  return folder.success ? folder.data : '/'
}
// Nearest rank over the pages with a path, like the click depth of the whole run.
function middle(pages: Pick<Placed, 'depth'>[]) {
  const known = pages.flatMap(({ depth }) => (depth === null ? [] : [depth])).sort((a, b) => a - b)
  return known[Math.ceil(known.length / 2) - 1] ?? null
}
function buckets(pages: Pick<Placed, 'depth'>[]) {
  const counts = none()
  for (const page of pages) counts[depthBucket(page.depth)]++
  return counts
}
const clicksOf = (pages: Pick<Placed, 'clicks'>[]) => {
  const known = pages.flatMap(({ clicks }) => (clicks === null ? [] : [clicks]))
  return known.length ? known.reduce((sum, clicks) => sum + clicks, 0) : null
}
const most = (a: Placed, b: Placed) =>
  (b.clicks ?? -1) - (a.clicks ?? -1) || a.path.localeCompare(b.path)

// Pages grouped by top folder. The entry page starts every path, so it never counts as weak.
export function structureAreas(
  pages: Placed[],
  before: Placed[] | null,
  threshold: number,
): StructureArea[] {
  const groups = Map.groupBy(pages, (page) => folderOf(page.path))
  const ranked = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  const own = ranked.slice(0, ranked.length > structureAreaLimit ? structureAreaLimit - 1 : undefined)
  const named = new Set(own.map(([folder]) => folder))
  const earlier =
    before &&
    Map.groupBy(before, (page) => {
      const folder = folderOf(page.path)
      return named.has(folder) ? folder : null
    })
  const rest = ranked.slice(own.length).flatMap(([, list]) => list)
  const all: [string | null, Placed[]][] = rest.length ? [...own, [null, rest]] : own
  return all.map(([folder, list]) => {
    const old = earlier?.get(folder) ?? []
    const weak = list
      .filter((p) => p.depth !== 0 && p.sources <= 2 && p.clicks !== null && p.clicks >= threshold)
      .sort(most)
    const below = Map.groupBy(
      folder && folder !== '/' ? list : [],
      (page) => /^\/[^/?]+\/[^/?]+\//.exec(page.path)?.[0] ?? '',
    )
    below.delete('')
    return {
      folder,
      pages: list.length,
      buckets: buckets(list),
      median: middle(list),
      before: earlier && { pages: old.length, buckets: buckets(old), median: middle(old) },
      clicks: clicksOf(list),
      weak: buckets(weak),
      weakest: weak.slice(0, 4).map(({ urlId, path, host, clicks, sources, depth }) => ({
        ...{ urlId, path, clicks: clicks ?? 0, sources, depth },
        ...(host && { host }),
      })),
      folders: [...below]
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .slice(0, 4)
        .map(([name, rows]) => ({ folder: name, pages: rows.length, clicks: clicksOf(rows) })),
    }
  })
}

// The homepage starts every path. It has no depth to judge and belongs to no area.
const areaPages = (pages: Placed[]) => pages.filter((page) => page.depth !== 0)

type Traffic = Awaited<ReturnType<typeof trafficOf>>
// Every page of a run with its place in the link network. Null: too large to analyze.
export async function placedPages(tx: Tx, s: Scope, run: Run, traffic?: Traffic) {
  const { auditId, pagesChecked } = run.summary
  if (!pagesChecked || pagesChecked > 10000) return null
  const network = await topology(tx, s, auditId, null)
  if (!network) return null
  const ordinals = Array.from({ length: pagesChecked }, (_, ordinal) => ordinal)
  const places = await auditReader.addressesOf(tx, s, auditId, ordinals)
  const ids = Array.from(places.values(), (place) => place.urlId)
  const hosts = traffic ? await auditReader.pageHosts(tx, s, auditId, ids) : undefined
  return Array.from(places, ([ordinal, place]): Placed & { ordinal: number } => {
    const { depth, sources } = network.graph(ordinal)
    const host = hosts?.get(place.urlId)?.host
    const clicks = traffic?.of(place.path, host).clicks ?? null
    return { ...place, ordinal, depth, sources, clicks, ...(host && { host }) }
  })
}

export async function auditStructure(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  auditId: AuditId,
  reader?: Principal,
) {
  const traffic = await trafficOf(db, reader, site)
  let expiresAt = 0
  const window = await readRun(
    db,
    actor,
    site,
    auditId,
    'pages',
    StructureWindow,
    async ({ tx, s, run }) => {
      const now = await placedPages(tx, s, run, traffic)
      const earlier = now && (await comparableRuns(tx, s, run))[0]
      const old = earlier ? await placedPages(tx, s, earlier) : null
      expiresAt = Math.min(run.expiresAt, (old && earlier?.expiresAt) || Infinity)
      return {
        checked: run.summary.pagesChecked,
        search: traffic.known,
        before:
          old && earlier
            ? { auditId: earlier.summary.auditId, checkedAt: earlier.summary.checkedAt }
            : null,
        areas:
          now &&
          structureAreas(
            areaPages(now),
            old && areaPages(old),
            popular(traffic.pages.map((page) => page.clicks)),
          ),
      }
    },
  )
  return { ...window, expiresAt }
}

// The pages of a run by clicks from the homepage, beside what they earn in search.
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
    const placed = (await placedPages(tx, s, run, traffic)) ?? []
    const within = query.folder
      ? new Set(placed.flatMap((p) => (folderOf(p.path) === query.folder ? [p.ordinal] : [])))
      : undefined
    // Everything beyond the click depth needs the addresses of all chosen pages.
    const whole = minDepth !== undefined || sort === 'impressions'
    const { rows, total, ...found } = depthWindow(
      network,
      pagesChecked,
      { bucket: query.bucket, filter: query.filter, page: whole ? '1' : String(window.page) },
      isWhole(run.summary),
      whole ? pagesChecked : window.size,
      within,
    )
    const chosen = rows.filter(
      ({ graph }) => minDepth === undefined || graph.depth === null || graph.depth >= minDepth,
    )
    const places = await auditReader.addressesOf(tx, s, auditId, ordinalsOf(chosen))
    const ids = Array.from(places.values(), (place) => place.urlId)
    const hosts = await auditReader.pageHosts(tx, s, auditId, ids)
    const items = chosen.flatMap(({ ordinal, graph }) => {
      const place = places.get(ordinal)
      if (!place) return []
      const host = hosts.get(place.urlId)
      const { clicks, impressions } = traffic.of(place.path, host?.host)
      const { depth, sources, destinations, contentSources, authority } = graph
      return [
        {
          ...place,
          ...host,
          depth,
          sources,
          destinations,
          contentSources,
          authority,
          clicks,
          impressions,
        },
      ]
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
        areas: structureAreas(placed, null, Infinity).map(
          ({ folder, pages, buckets, median, clicks }) => ({ folder, pages, buckets, median, clicks }),
        ),
      },
      ...(whole ? portion(window, seen) : listed(window, total, seen)),
    }
  })
}
