import { z } from 'zod'
import type { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditRef, RunRef } from '@crawlfoundry/contracts/agent/audit'
import {
  priorityLimit,
  PriorityList,
  priorityPageLimit,
  type AuditPriority,
  type PriorityKind,
} from '@crawlfoundry/contracts/audit-insights'
import { CheckedPage, Rule, ruleLevel, TechnicalFacts } from '@crawlfoundry/contracts/evidence'
import { PageRelations, proofLimit } from '@crawlfoundry/contracts/page-relations'
import { rateVital, vitalLimits } from '@crawlfoundry/contracts/vitals'
import {
  auditInsights,
  auditPerformance,
  auditReader,
  type Database,
  type LinkGraph,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { workspaceQuery } from './access.ts'
import { clickPaths } from './audit-network.ts'
import { comparableRuns, isWhole, type Run } from './audit-run.ts'
import { distribution, performanceRows, templateOf } from './audit-performance.ts'
import { exceptionsFor, runNames } from './audit-reader.ts'
import { folderOf } from './audit-structure.ts'
import { popular, trafficOf } from './audit-traffic.ts'
import { pathKey } from './search-reader.ts'

const Page = CheckedPage.pick({ urlId: true, path: true, host: true, status: true }).extend({
  ordinal: z.int().nonnegative(),
  failed: z.boolean(),
  noindex: z.boolean().nullable(),
  canonical: TechnicalFacts.shape.canonical.nullable(),
  peers: z.array(PageRelations.shape.peers.unwrap().element).max(proofLimit),
  ttfb: z.int().nonnegative().nullable(),
  issues: z.array(Rule).optional(),
})
type Page = z.infer<typeof Page>
type Place = AuditPriority['pages'][number]
// A finding with all its pages, before the traffic is known and it is ranked.
type Bare<T> = T extends unknown ? Omit<T, 'level' | 'clicks' | 'spread'> : never
type Found = Bare<AuditPriority>
type FoundOf<K extends Found['kind']> = Extract<Found, { kind: K }>
const place = ({ urlId, path, host }: Page): Place => ({
  urlId,
  path,
  ...(host && { host }),
  clicks: null,
  impressions: null,
})
const indexable = (p: Page) =>
  p.status === 200 &&
  !p.failed &&
  p.noindex === false &&
  (p.canonical === 'none' || p.canonical === 'self')
function risk(p: Page) {
  if (p.status === 404 || p.status === 410) return 'gone'
  if (p.status !== 200 || p.failed) return undefined
  if (p.noindex) return 'noindex'
  if (p.canonical === 'internal' || p.canonical === 'external') return 'canonical'
  return undefined
}

// Only named peers are evidence of a pair. Search reports fold trailing slashes,
// so a key shared by two audited addresses cannot prove either one's traffic.
export function searchPriorities(
  pages: Page[],
  previous: Set<UrlId>,
  traffic: Pick<Awaited<ReturnType<typeof trafficOf>>, 'of' | 'pages'>,
) {
  const keys = new Map<string, number>()
  for (const p of pages) {
    if (p.host) continue
    const key = pathKey(p.path)
    keys.set(key, (keys.get(key) ?? 0) + 1)
  }
  function enrich(page: Place) {
    if (page.host || keys.get(pathKey(page.path)) !== 1) return page
    const { clicks, impressions } = traffic.of(page.path)
    return { ...page, clicks, impressions }
  }
  // An entry may already have lost all its clicks since the relaunch.
  const clicks = traffic.pages.map((p) => Math.max(p.clicks, p.clicksBefore ?? 0))
  const threshold = popular(clicks)
  let unchecked = clicks.filter((n) => n >= threshold).length
  const seen = new Map<string, Place>()
  const lost: { weight: number; loss: FoundOf<'index'>; page: Place }[] = []
  for (const p of pages) {
    if (p.host) continue
    const row = enrich(place(p))
    if (indexable(p) && row.impressions) seen.set(p.path, row)
    if (!previous.has(p.urlId) || row.clicks === null) continue
    const { clicksBefore } = traffic.of(p.path)
    const weight = Math.max(row.clicks, clicksBefore ?? 0)
    if (weight < threshold) continue
    const reason = risk(p)
    if (reason || indexable(p)) unchecked--
    if (reason)
      lost.push({
        weight,
        loss: { kind: 'index', reason, clicksBefore, affected: 1, pages: [row] },
        page: row,
      })
  }
  // The heaviest page names the reason. Pages with the same reason share the repair.
  lost.sort((a, b) => b.weight - a.weight)
  const loss = lost[0]?.loss
  if (loss) {
    loss.pages = lost.filter((row) => row.loss.reason === loss.reason).map((row) => row.page)
    loss.affected = loss.pages.length
  }
  let best = 0
  let pair: Found | undefined
  for (const p of pages) {
    const first = seen.get(p.path)
    if (first?.urlId !== p.urlId) continue
    for (const peer of p.peers) {
      if (!peer.fields.includes('content')) continue
      const other = seen.get(peer.path)
      if (!other || other.urlId === p.urlId) continue
      const weight = Math.min(first.impressions!, other.impressions!)
      if (weight <= best) continue
      best = weight
      pair = { kind: 'duplicate', affected: 2, pages: [first, other] }
    }
  }
  return { enrich, unchecked, items: [...(loss ? [loss] : []), ...(pair ? [pair] : [])] }
}

type Metric = 'ttfb' | 'lcp'
type Timing = { page: Page; before: number; after: number }
type Sample = { device: 'mobile' | 'desktop'; metric: Metric; template: string; rows: Timing[] }

// Compare paired measurements only. A single slow URL cannot accuse its whole template.
export function loadingPriority(samples: Iterable<Sample>) {
  let best: FoundOf<'loading'> | undefined
  for (const { device, metric, template, rows } of samples) {
    const affected = rows.filter(
      ({ before, after }) => rateVital(metric, before) === 'good' && rateVital(metric, after) === 'poor',
    )
    if (
      affected.length < 3 ||
      affected.length * 2 <= rows.length ||
      affected.length <= (best?.affected ?? 0)
    )
      continue
    const median = (key: 'before' | 'after') =>
      distribution(
        rows.map((r) => r[key]),
        vitalLimits[metric],
      ).median!
    best = {
      kind: 'loading',
      template,
      device,
      metric,
      sample: rows.length,
      affected: affected.length,
      beforeMs: median('before'),
      afterMs: median('after'),
      times: rows.slice(0, 60).map(({ before, after }) => [before, after]),
      pages: affected.map(({ page, before, after }) => ({ ...place(page), before, after })),
    }
  }
  return best
}

async function loading(tx: Tx, s: Scope, now: Snapshot, old: Snapshot) {
  const samples = new Map<string, Sample>()
  function add(page: Page, device: Sample['device'], metric: Metric, before: number, after: number) {
    const template = templateOf(page.path)
    const key = JSON.stringify([page.host, template, device, metric])
    let sample = samples.get(key)
    if (!sample) {
      sample = { template, device, metric, rows: [] }
      samples.set(key, sample)
    }
    sample.rows.push({ page, before, after })
  }
  for (const p of now.pages) {
    const before = old.ids.get(p.urlId)
    if (before?.ttfb != null && p.ttfb !== null && p.status === 200 && before.status === 200)
      add(p, 'mobile', 'ttfb', before.ttfb, p.ttfb)
  }
  const earlier = await auditPerformance.rows(tx, s, old.run.summary.auditId)
  const current = await auditPerformance.rows(tx, s, now.run.summary.auditId)
  if (earlier?.run?.browser && current?.run && current.run.browser === earlier.run.browser) {
    for (const device of ['mobile', 'desktop'] as const) {
      const prior = new Map(performanceRows(earlier, device === 'desktop').map((p) => [p.urlId, p]))
      for (const row of performanceRows(current, device === 'desktop')) {
        const p = now.ids.get(row.urlId)
        const before = prior.get(row.urlId)
        if (
          !p ||
          before?.status !== 200 ||
          row.status !== 200 ||
          before.lab?.state !== 'measured' ||
          row.lab?.state !== 'measured' ||
          before.lab.lcp === null ||
          row.lab.lcp === null
        )
          continue
        if (
          row.lab.measuredAt &&
          row.lab.measuredAt <= Math.max(old.run.summary.checkedAt, before.lab.measuredAt ?? 0)
        )
          continue
        add(p, device, 'lcp', before.lab.lcp, row.lab.lcp)
      }
    }
  }
  return loadingPriority(samples.values())
}

export function networkOf(graph: LinkGraph) {
  const links = new Map(graph.links.map(([src, targets]) => [src, targets]))
  return { links, depth: clickPaths(links).depth, listed: new Set(graph.listed), sitemap: graph.sitemap }
}
type Network = ReturnType<typeof networkOf>

// Weak components among unreachable pages only. A shared exit to the homepage
// cannot connect two islands. Prefer a listed entry with many direct destinations.
export function islandPriority(pages: Page[], net: Network) {
  if (!net.sitemap || !net.listed.size || pages[0]?.status !== 200) return
  const parent = pages.map((p) => p.ordinal)
  const size = pages.map(() => 1)
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  const exits = new Map<number, number>()
  for (const [src, targets] of net.links) {
    if (net.depth.has(src) || pages[src]?.status !== 200) continue
    for (const dst of targets) {
      if (net.depth.has(dst) || pages[dst]?.status !== 200) continue
      exits.set(src, (exits.get(src) ?? 0) + 1)
      let a = root(src),
        b = root(dst)
      if (a === b) continue
      if (size[a]! < size[b]!) [a, b] = [b, a]
      parent[b] = a
      size[a]! += size[b]!
    }
  }
  let entry: Page | undefined
  let largest = 1
  for (const p of pages) {
    const n = size[root(p.ordinal)]!
    if (!net.listed.has(p.ordinal) || !indexable(p) || !exits.has(p.ordinal) || n < largest) continue
    if (n === largest && entry && exits.get(p.ordinal)! <= exits.get(entry.ordinal)!) continue
    entry = p
    largest = n
  }
  if (!entry) return
  const component = root(entry.ordinal)
  const peers = pages.filter((p) => p !== entry && root(p.ordinal) === component)
  return {
    kind: 'island',
    affected: largest,
    reached: net.depth.size,
    pages: [entry, ...peers].map(place),
  } as const
}

type Snapshot = {
  run: Run
  pages: Page[]
  ids: Map<UrlId, Page>
  network: Network | undefined
}

// Check the old placement only for blocks with missing shortest-path links.
// Existing links in a different position still count as paths.
export async function menuPriority(
  now: Omit<Snapshot, 'run'>,
  old: Omit<Snapshot, 'run'>,
  navigation: (start: number) => Promise<{ source: UrlId; target: UrlId }[]>,
) {
  const a = old.network,
    b = now.network
  if (!a || !b || old.pages[0]?.urlId !== now.pages[0]?.urlId) return
  let best: FoundOf<'menu'> | undefined
  let block = -1
  let menu = new Set<string>()
  for (const source of old.pages) {
    const depth = a.depth.get(source.ordinal)
    const current = now.ids.get(source.urlId)
    if (
      !current ||
      current.status !== 200 ||
      depth === undefined ||
      b.depth.get(current.ordinal) !== depth
    )
      continue
    const lost: Page[] = []
    for (const dst of a.links.get(source.ordinal) ?? []) {
      if (a.depth.get(dst) !== depth + 1) continue
      const prior = old.pages[dst]!
      const page = now.ids.get(prior.urlId)
      if (page?.status !== 200 || prior.status !== 200) continue
      if ((b.depth.get(page.ordinal) ?? Infinity) > depth + 1) lost.push(page)
    }
    if (lost.length < 2) continue
    const start = source.ordinal - (source.ordinal % 50)
    if (block !== start) {
      block = start
      menu = new Set((await navigation(start)).map((row) => row.source + row.target))
    }
    const groups = new Map<string, Page[]>()
    for (const p of lost) {
      if (!menu.has(source.urlId + p.urlId)) continue
      const folder = /^\/([^/?]+)\//.exec(p.path)?.[1]
      if (!folder) continue
      const key = JSON.stringify([p.host, folder])
      const group = groups.get(key) ?? []
      group.push(p)
      groups.set(key, group)
    }
    for (const group of groups.values()) {
      if (group.length <= (best?.affected ?? 1)) continue
      best = {
        kind: 'menu',
        source: place(current),
        affected: group.length,
        pages: group.map((page) => ({
          ...place(page),
          before: depth + 1,
          after: b.depth.get(page.ordinal) ?? null,
        })),
      }
    }
  }
  return best
}

// Every rule that is no mere notice, with the pages it was found on.
export function rulePriorities(pages: Page[], excepted: (rule: Rule, path: string) => boolean) {
  const found = new Map<Rule, Page[]>()
  for (const page of pages)
    for (const rule of page.issues ?? []) {
      if (ruleLevel(rule) === 'info' || excepted(rule, page.path)) continue
      const list = found.get(rule)
      if (list) list.push(page)
      else found.set(rule, [page])
    }
  return Array.from(found, ([rule, list]): FoundOf<'rule'> => {
    const areas = Map.groupBy(list, (page) => folderOf(page.path))
    return {
      kind: 'rule',
      rule,
      affected: list.length,
      areas: Array.from(areas, ([folder, rows]) => ({ folder, pages: rows.length }))
        .sort((a, b) => b.pages - a.pages || a.folder.localeCompare(b.folder))
        .slice(0, 5),
      pages: list.map(place),
    }
  })
}

const examples = 4
const levels = {
  index: 'error',
  menu: 'error',
  loading: 'error',
  duplicate: 'warning',
  island: 'warning',
} as const
const levelOf = (item: Found) =>
  item.kind !== 'rule' ? levels[item.kind] : ruleLevel(item.rule) === 'error' ? 'error' : 'warning'
const sum = (values: number[]) => values.reduce((all, value) => all + value, 0)

// Errors before warnings, then the clicks of all affected pages, then their number. A rule
// whose pages all belong to one of the named findings would only repeat it.
export function rankPriorities(found: Found[], most = examples): AuditPriority[] {
  const named = found.filter((item) => item.kind !== 'rule')
  const covered = named.map((item) => new Set(item.pages.map((page) => page.urlId)))
  const repeats = (item: Found) =>
    item.kind === 'rule' && covered.some((ids) => item.pages.every((page) => ids.has(page.urlId)))
  const ranked = found
    .filter((item) => !repeats(item))
    .map((item) => {
      const spread = item.pages
        .flatMap(({ clicks }) => (clicks === null ? [] : [clicks]))
        .sort((a, b) => b - a)
      // The entry of an island and the pair keep their place.
      const pages =
        item.kind === 'island' || item.kind === 'duplicate'
          ? item.pages
          : item.pages.toSorted((a, b) => (b.clicks ?? -1) - (a.clicks ?? -1))
      return {
        ...item,
        level: levelOf(item),
        clicks: spread.length ? sum(spread) : null,
        spread: spread.slice(0, 40),
        pages: pages.slice(0, most),
      }
    })
    .sort(
      (a, b) =>
        Number(b.level === 'error') - Number(a.level === 'error') ||
        (b.clicks ?? 0) - (a.clicks ?? 0) ||
        b.affected - a.affected,
    )
  // Findings across pages and runs stay in the list. Rules fill the other places.
  let free = Math.max(0, priorityLimit - named.length)
  return ranked.filter((item) => item.kind !== 'rule' || free-- > 0)
}

function complete({ summary }: Run) {
  return (
    isWhole(summary) &&
    summary.extent?.end.code === 'site_complete' &&
    summary.extent.linkMetrics === 'assessable' &&
    !summary.renderFallback &&
    (!summary.render || (summary.render.state === 'complete' && !summary.render.failed))
  )
}

async function pagesOf(tx: Tx, s: Scope, run: Run) {
  const { auditId, pagesChecked } = run.summary
  if (!pagesChecked || pagesChecked > 10000) return
  const pages: Page[] = []
  const size = 100
  await auditInsights.resize(tx, size)
  for (let offset = 0; offset < pagesChecked; offset += size) {
    const rows = await auditInsights.priorityRows(tx, s, auditId, offset / size + 1)
    for (const row of rows) pages.push(Page.parse(row))
  }
  pages.sort((x, y) => x.ordinal - y.ordinal)
  const ids = new Map(pages.map((p) => [p.urlId, p]))
  if (ids.size !== pagesChecked || pages.some((p, i) => p.ordinal !== i)) return
  const hosts = await auditReader.pageHosts(tx, s, auditId, [...ids.keys()])
  for (const page of pages) Object.assign(page, hosts.get(page.urlId))
  return { pages, ids }
}

type Read = Awaited<ReturnType<typeof pagesOf>>
async function snapshot(tx: Tx, s: Scope, run: Run, read: Read) {
  if (!read || !complete(run)) return
  const { pages, ids } = read
  const graph =
    run.retention === 'full' &&
    pages.every((p) => !p.failed && p.status !== null && [200, 204, 404, 410].includes(p.status))
      ? await auditInsights.reach(tx, s, run.summary.auditId)
      : null
  return { run, pages, ids, network: graph ? networkOf(graph) : undefined }
}

const Stored = z.strictObject({
  run: RunRef,
  before: RunRef.nullable(),
  expiresAt: z.int().positive(),
  pages: z.array(Page),
  // Only a complete crawl proves that a page is gone or that two pages compete.
  whole: z.boolean(),
  previous: z.array(CheckedPage.shape.urlId),
  items: z.custom<Found[]>(Array.isArray),
})

export async function auditPriorities(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  audit: AuditRef = 'latest',
  reader?: Principal,
  // Only this finding, with up to priorityPageLimit of its pages.
  kind?: PriorityKind,
) {
  const projection = await workspaceQuery(db, actor, site, Stored, async (tx, s) => {
    const names = await runNames(tx, s)
    const run = await names.open(AuditRef.parse(audit), 'pages')
    const read = await pagesOf(tx, s, run)
    const now = await snapshot(tx, s, run, read)
    const earlier = now && (await comparableRuns(tx, s, run))[0]
    const old =
      earlier && earlier.summary.render?.mode === run.summary.render?.mode
        ? await snapshot(tx, s, earlier, await pagesOf(tx, s, earlier))
        : undefined
    const items: Found[] = []
    if (now && old) {
      const menu = await menuPriority(now, old, (start) =>
        auditInsights.navigation(tx, s, old.run.summary.auditId, start),
      )
      if (menu) items.push(menu)
      const slow = await loading(tx, s, now, old)
      if (slow) items.push(slow)
    }
    const island = now?.network && islandPriority(now.pages, now.network)
    if (island) items.push(island)
    // Single rules need no earlier run and also count for a crawl that ended early.
    if (read && !kind) items.push(...rulePriorities(read.pages, await exceptionsFor(tx, s)))
    return {
      run: names.of(run),
      before: old ? names.of(old.run) : null,
      expiresAt: Math.min(run.expiresAt, old?.run.expiresAt ?? Infinity),
      pages: read?.pages ?? [],
      whole: now !== undefined,
      previous: old?.pages.filter(indexable).map((page) => page.urlId) ?? [],
      items,
    }
  })
  // Read search last, after the potentially expensive graph work, with its own grant.
  const { run, before, expiresAt, pages, whole, previous, items } = projection
  const traffic = await trafficOf(db, reader, site)
  const search = searchPriorities(pages, new Set(previous), traffic)
  const all: Found[] = [...(whole ? search.items : []), ...items]
  for (const item of items) {
    item.pages = item.pages.map(search.enrich)
    if (item.kind === 'menu') item.source = search.enrich(item.source)
  }
  await workspaceQuery(db, actor, site, z.literal(true), async (tx, s) => {
    const names = await runNames(tx, s)
    for (const ref of [run, before]) {
      if (ref) await names.open(ref.auditId, ref.details === 'full' ? 'links' : 'pages')
    }
    return true as const
  })
  return {
    run,
    before,
    expiresAt,
    traffic: traffic.basis,
    indexUnchecked: before && traffic.known ? search.unchecked : null,
    items: PriorityList.parse(
      kind
        ? rankPriorities(
            all.filter((item) => item.kind === kind),
            priorityPageLimit,
          )
        : rankPriorities(all),
    ),
  }
}
