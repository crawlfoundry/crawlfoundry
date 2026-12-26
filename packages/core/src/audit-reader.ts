import { z } from 'zod'
import { AuditId, type OperationId, type UrlId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AuditSummary, RunRetention } from '@crawlfoundry/contracts/audit'
import {
  AnchorList,
  AnchorQuery,
  AuditLog,
  AuditOverview,
  AuditProgress,
  AuditRuns,
  AuditStatistics,
  AuditTimeline,
  AuditTreeView,
  AuditTrends,
  CompareLinksQuery,
  ComparePagesQuery,
  commonMetrics,
  CompareQuery,
  ComparedPages,
  DeviceList,
  DevicesQuery,
  ExternalLinkList,
  ExternalLinksQuery,
  FindingList,
  FindingListQuery,
  FindingPages,
  FindingPagesQuery,
  LinkComparison,
  LinkList,
  LinkListQuery,
  LinkSummary,
  LinkSummaryQuery,
  LogQuery,
  OverviewQuery,
  PageList,
  PageListQuery,
  PerformancePages,
  PerformancePagesQuery,
  PerformanceQuery,
  PerformanceView,
  RepeatedLinks,
  RunComparison,
  RunsQuery,
  StatisticsQuery,
  StatisticsSection,
  StructuredList,
  StructuredQuery,
  TimelineQuery,
  TreeQuery,
  TrendMetric,
  TrendsQuery,
  graphFields,
  pageValues,
  pickStatistics,
  runLevels,
  trendMetric,
  type AuditRef,
  type FindingRow,
  type PageField,
  type RuleInfo,
  type RunRef,
} from '@crawlfoundry/contracts/agent/audit'
import type { ListRange } from '@crawlfoundry/contracts/agent/common'
import { ruleText, type RuleLocale } from '@crawlfoundry/contracts/audit-export'
import { covers, isActive } from '@crawlfoundry/contracts/audit-preferences'
import {
  comparison,
  findingMove,
  goneRules,
  healthLevel,
  rankRules,
  ruleComparable,
  runHealth,
  trendBaseline,
  type CommonCounts,
} from '@crawlfoundry/contracts/audit-stats'
import { AuditDevices } from '@crawlfoundry/contracts/audit-devices'
import { Rule, ruleCategory, RuleLevel, ruleLevel } from '@crawlfoundry/contracts/evidence'
import { ExternalState } from '@crawlfoundry/contracts/external-links'
import {
  addresses,
  auditCrawlLog,
  auditExceptions,
  auditInsights,
  auditPerformance,
  auditQueries,
  auditReader,
  auditStats,
  auditTree,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { pageQuery } from '@crawlfoundry/contracts/fetch'
import { appPaths } from './addresses.ts'
import { Fault, workspaceQuery } from './access.ts'
import { comparableRuns, depthWindow, isWhole, project, topology, type Run } from './audit-insights.ts'
import { performanceRows, performanceSummary, sortRows } from './audit-performance.ts'
import { listed, portion, windowOf, type Window } from './listing.ts'

// The Site Audit for programs: every answer names its run, lists come in windows and
// the figures come from the same functions as in the app. A run is addressed by its
// ID, its number or as the newest one.
type Site = WorkspaceId
type Kept = 'figures' | 'pages' | 'links'
type Labels = Pick<
  AuditSummary,
  'auditId' | 'source' | 'coverage' | 'checkedAt' | 'pagesChecked' | 'pageLimit'
> & { retention?: RunRetention | undefined; ruleVersion?: number | null | undefined }

export async function runNames(tx: Tx, s: Scope) {
  const slugs = await addresses.slugs(tx)
  const { runs } = await addresses.numbers(tx, s)
  const numbers = new Map(runs)
  const org = slugs.organizations[s.org],
    ws = slugs.sites[s.site]
  const label = (run: Labels): RunRef => {
    const number = numbers.get(run.auditId) ?? null
    return {
      auditId: run.auditId,
      number,
      source: run.source,
      coverage: run.coverage,
      checkedAt: run.checkedAt,
      pagesChecked: run.pagesChecked,
      pageLimit: run.pageLimit,
      details: run.retention ?? 'none',
      ruleVersion: run.ruleVersion ?? null,
      view: org && ws && number ? appPaths.run(org, ws, number) : null,
    }
  }
  // A run whose pages or links are gone still has its figures.
  const open = async (ref: AuditRef, kept: Kept): Promise<Run> => {
    const id =
      ref === 'latest'
        ? undefined
        : (AuditId.safeParse(ref).data ?? runs.find(([, number]) => number === Number(ref))?.[0])
    const [run] = ref !== 'latest' && !id ? [] : await auditQueries.runIndex(tx, s, id)
    if (!run) throw new Fault('not_found')
    if ((kept !== 'figures' && !run.available) || (kept === 'links' && run.retention === 'reduced'))
      throw new Fault('detail_expired')
    return run
  }
  return { label, open, of: (run: Run) => label({ ...run, ...run.summary }) }
}
type Names = Awaited<ReturnType<typeof runNames>>
export type RunContext = { tx: Tx; s: Scope; run: Run; about: { run: RunRef }; names: Names }

export async function readRun<S extends z.ZodType>(
  db: Database,
  actor: Principal,
  site: Site,
  audit: AuditRef,
  kept: Kept,
  schema: S,
  read: (context: RunContext) => Promise<z.input<S> | undefined>,
) {
  let seen: AuditId | undefined
  const result = await workspaceQuery(db, actor, site, schema, async (tx, s) => {
    const names = await runNames(tx, s)
    const run = await names.open(audit, kept)
    seen = run.summary.auditId
    return read({ tx, s, run, about: { run: names.of(run) }, names })
  })
  // The run may have lost its pages while a large read waited for the database.
  if (kept !== 'figures' && seen) {
    const id = seen
    await workspaceQuery(db, actor, site, z.literal(true), async (tx, s) => {
      await (await runNames(tx, s)).open(id, kept)
      return true as const
    })
  }
  return result
}
export async function sized({ tx }: RunContext, range: ListRange) {
  const window = windowOf(range)
  await auditInsights.resize(tx, window.size)
  return window
}
const figures = async ({ tx, s }: RunContext, run: Run) =>
  (await auditStats.points(tx, s, [run.summary.auditId]))[0]

// A page by its ID or by its address, complete or only the path. Tracking parameters
// and a final slash the run does not know never hide the page.
type PagePlace = { pageId?: UrlId | undefined; url?: string | undefined }
export async function pageFor({ tx, s, run }: RunContext, { pageId, url }: PagePlace) {
  if (!pageId && !url) return null
  const place = pageId ? { urlId: pageId } : url ? placeOf(url, s.domain) : undefined
  const page = place && (await auditReader.pageOf(tx, s, run.summary.auditId, place))
  if (!page) throw new Fault('not_found')
  return page
}
const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')
export function placeOf(address: string, domain: string) {
  const url = URL.parse(address, 'https://' + domain)
  const query = url && pageQuery(url.search)
  if (!url || !/^https?:$/.test(url.protocol) || query === undefined || query === null) return undefined
  const { pathname } = url
  const other = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname + '/'
  const suffix = query && '?' + query
  const host = bareHost(url.hostname) === bareHost(new URL('https://' + domain).hostname)
  return {
    paths: [pathname + suffix, ...(other ? [other + suffix] : [])],
    host: host ? null : url.hostname,
  }
}

export function auditRuns(db: Database, actor: Principal, site: Site, input: z.input<typeof RunsQuery>) {
  const window = windowOf(RunsQuery.parse(input))
  return workspaceQuery(db, actor, site, AuditRuns, async (tx, s) => {
    const names = await runNames(tx, s)
    const points = await auditStats.series(tx, s, { limit: window.size, offset: window.offset })
    return listed(
      window,
      await auditStats.count(tx, s),
      points.map((point) => {
        const { error, warning, notice } = runLevels(point)
        return {
          ...names.label(point),
          health: runHealth(point.stats),
          errors: error,
          warnings: warning,
          notices: notice,
        }
      }),
    )
  })
}

// Every rule with findings and every rule that no longer has any, compared with the
// chosen or the newest comparable earlier run.
async function findingRows(context: RunContext, compare: AuditRef | undefined, locale: RuleLocale) {
  const { tx, s, run, names } = context
  const comparable = await comparableRuns(tx, s, run)
  const baseline = trendBaseline(comparable.map((r) => r.summary))
  const earlier = compare
    ? await names.open(compare, 'figures')
    : comparable.find((r) => r.summary.auditId === baseline?.auditId)
  if (compare && earlier && earlier.summary.checkedAt >= run.summary.checkedAt)
    throw new Fault('invalid_request')
  const point = await figures(context, run)
  const now = point?.stats?.rules ?? {}
  const before = earlier && (await figures(context, earlier))?.stats?.rules
  const matches = (rule: Rule) => !!earlier && ruleComparable(earlier.ruleVersion, run.ruleVersion, rule)
  const covered = run.available ? await auditExceptions.covered(tx, s, run.summary.auditId) : undefined
  const older = (await auditStats.series(tx, s)).filter((r) => r.checkedAt < run.summary.checkedAt)
  const since = (rule: Rule) => {
    let first: Pick<RunRef, 'auditId' | 'checkedAt'> = run.summary
    for (const r of older) {
      if (
        r.source !== run.summary.source ||
        r.coverage !== run.summary.coverage ||
        r.pageLimit !== run.summary.pageLimit ||
        !ruleComparable(r.ruleVersion, run.ruleVersion, rule)
      )
        return null
      if (!r.stats?.rules?.[rule]) break
      first = r
    }
    return { auditId: first.auditId, checkedAt: first.checkedAt }
  }
  const row = (rule: Rule, pages: number, rank: number | null): FindingRow => {
    const { title, fix } = ruleText(rule, locale)
    const delta = pages - (before?.[rule] ?? 0)
    return {
      rule,
      title,
      severity: ruleLevel(rule),
      category: ruleCategory(rule),
      rank,
      pages,
      excepted: covered ? (covered[rule] ?? 0) : null,
      change: before && matches(rule) ? { pages: delta, move: findingMove(pages, delta) } : null,
      since: pages ? since(rule) : null,
      fix,
    }
  }
  return {
    stats: point?.stats ?? null,
    earlier,
    compared: earlier ? names.of(earlier) : null,
    previous: earlier ? ((await figures(context, earlier))?.stats ?? null) : null,
    covered,
    rows: [
      ...rankRules(now).map(({ rule, count, rank }) => row(rule, count, rank)),
      ...goneRules(now, before ?? {})
        .filter(({ rule }) => matches(rule))
        .map(({ rule }) => row(rule, 0, null)),
    ],
  }
}

const exampleCount = 3
async function examplesOf(
  context: RunContext,
  earlier: Run | undefined,
  rows: FindingRow[],
  wanted: boolean,
) {
  const { tx, s, run } = context
  if (!wanted || !run.available) return rows.map((row) => ({ ...row, examples: null }))
  await sized(context, {})
  const covered = await exceptionsFor(tx, s)
  const examples = []
  for (const row of rows) {
    const { rule, change } = row
    const { auditId } = run.summary
    const found = await auditReader.findingWindow(tx, s, auditId, { rule, page: 1 })
    const news =
      earlier?.available && change && change.pages > 0
        ? await auditStats.rulePages(tx, s, {
            ...{ before: earlier.summary.auditId, after: auditId },
            ...{ rule, state: 'new', page: 1 },
          })
        : undefined
    const fresh = new Set(news?.rows.map(({ urlId }) => urlId))
    const pages = (found?.rows ?? []).map(({ urlId, path, status }) => ({
      ...{ urlId, path, status, excepted: covered(rule, path) },
    }))
    pages.sort((a, b) => Number(fresh.has(b.urlId)) - Number(fresh.has(a.urlId)))
    examples.push({ ...row, examples: pages.slice(0, exampleCount) })
  }
  return examples
}

export function auditOverview(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof OverviewQuery>,
) {
  const query = OverviewQuery.parse(input)
  return readRun(db, actor, site, query.audit, 'figures', AuditOverview, async (context) => {
    const { stats, previous, earlier, compared, covered, rows } = await findingRows(
      context,
      query.compare,
      query.locale ?? 'en',
    )
    const score = runHealth(stats)
    const { error, warning, notice } = runLevels({ ...context.run.summary, stats })
    const open = rows.filter((row) => row.pages)
    const excepted = Object.values(covered ?? {})
    const groups = Map.groupBy(open, (row) => row.category)
    // Errors weigh most in the score.
    const moved = (sign: 1 | -1) =>
      rows
        .filter((row) => sign * (row.change?.pages ?? 0) > 0)
        .sort(
          (a, b) =>
            RuleLevel.options.indexOf(a.severity) - RuleLevel.options.indexOf(b.severity) ||
            sign * ((b.change?.pages ?? 0) - (a.change?.pages ?? 0)),
        )
        .slice(0, 5)
    const shown = (list: FindingRow[]) => examplesOf(context, earlier, list, query.examples === true)
    return {
      ...context.about,
      compared,
      health: {
        score,
        level: score === null ? null : healthLevel(score),
        previous: runHealth(previous),
      },
      pages: {
        checked: context.run.summary.pagesChecked,
        withErrors: stats?.errors ?? null,
        withFindings: stats?.affected ?? null,
      },
      findings: { errors: error, warnings: warning, notices: notice },
      exceptions: covered
        ? { rules: excepted.length, findings: excepted.reduce((sum, pages) => sum + pages, 0) }
        : null,
      categories: [...groups].map(([category, list]) => ({
        category,
        rules: list.length,
        findings: list.reduce((sum, row) => sum + row.pages, 0),
      })),
      fixFirst: await shown(open.slice(0, 5)),
      worse: await shown(moved(1)),
      better: moved(-1),
    }
  })
}

export function auditTrends(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof TrendsQuery>,
) {
  const { days, metrics = ['health', 'pages', 'errors', 'warnings', 'notices'] } =
    TrendsQuery.parse(input)
  return workspaceQuery(db, actor, site, AuditTrends, async (tx, s) => {
    const names = await runNames(tx, s)
    const start = days ? Date.now() - days * 86_400_000 : 0
    const runs = await auditStats.series(tx, s)
    const total = await auditStats.count(tx, s)
    const chosen = runs.filter((run) => run.checkedAt >= start)
    return {
      metrics,
      total,
      truncated: chosen.length === runs.length && total > runs.length,
      points: chosen.reverse().map((run) => ({
        auditId: run.auditId,
        number: names.label(run).number,
        checkedAt: run.checkedAt,
        complete: run.coverage === 'complete',
        values: Object.fromEntries(metrics.map((metric) => [metric, trendMetric[metric](run)])),
      })),
    }
  })
}

export function auditStatistics(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof StatisticsQuery>,
) {
  const { audit, sections = StatisticsSection.options } = StatisticsQuery.parse(input)
  return readRun(db, actor, site, audit, 'figures', AuditStatistics, async (context) => {
    const stats = (await figures(context, context.run))?.stats
    return {
      ...context.about,
      checked: context.run.summary.pagesChecked,
      sections: stats ? pickStatistics(stats, sections) : {},
    }
  })
}

const orders: Record<
  NonNullable<z.infer<typeof FindingListQuery>['sort']>,
  (a: FindingRow, b: FindingRow) => number
> = {
  priority: () => 0,
  pages: (a, b) => b.pages - a.pages,
  change: (a, b) => (b.change?.pages ?? 0) - (a.change?.pages ?? 0),
  rule: (a, b) => (a.rule < b.rule ? -1 : 1),
}
export function auditFindingList(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof FindingListQuery>,
) {
  const query = FindingListQuery.parse(input)
  const window = windowOf(query)
  return readRun(db, actor, site, query.audit, 'figures', FindingList, async (context) => {
    const { compared, rows } = await findingRows(context, undefined, query.locale ?? 'en')
    const chosen = rows
      .filter(
        (row) =>
          (!query.severity || row.severity === query.severity) &&
          (!query.category || row.category === query.category) &&
          (query.move ? row.change?.move === query.move : row.pages > 0) &&
          (query.excepted === undefined ||
            (row.pages > 0 && row.excepted === row.pages) === query.excepted),
      )
      .sort(orders[query.sort ?? 'priority'])
    return { ...context.about, compared, ...portion(window, chosen) }
  })
}

export function ruleInfo(rule: Rule, locale: RuleLocale = 'en'): RuleInfo {
  return { rule, severity: ruleLevel(rule), category: ruleCategory(rule), ...ruleText(rule, locale) }
}
export function auditRules({
  severity,
  category,
  locale,
}: Pick<z.infer<typeof FindingListQuery>, 'severity' | 'category' | 'locale'>) {
  return Rule.options
    .map((rule) => ruleInfo(rule, locale))
    .filter(
      (row) => (!severity || row.severity === severity) && (!category || row.category === category),
    )
}

// Two rules that report one fault, each on its own page.
export const sameCause: Partial<Record<Rule, Rule>> = {
  link_broken: 'http_error',
  http_error: 'link_broken',
}
const urlIdsOf = (rows: readonly { urlId: UrlId }[]) => rows.map(({ urlId }) => urlId)
export function auditFindingPages(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof FindingPagesQuery>,
) {
  const query = FindingPagesQuery.parse(input)
  return readRun(db, actor, site, query.audit, 'pages', FindingPages, async (context) => {
    const { tx, s, run, about } = context
    const window = await sized(context, query)
    const found = await auditReader.findingWindow(tx, s, run.summary.auditId, {
      rule: query.rule,
      folder: query.folder,
      page: window.page,
    })
    if (!found) return undefined
    const covered = await exceptionsFor(tx, s)
    const other = sameCause[query.rule]
    const links = other
      ? await auditReader.brokenLinks(tx, s, run.summary.auditId, urlIdsOf(found.rows), 3)
      : {}
    const cause = (urlId: UrlId) => {
      const { total, pages } = links[urlId] ?? { total: 0, pages: [] }
      return other && total ? { rule: other, total, pages: pages.map(({ path }) => path) } : null
    }
    return {
      ...about,
      rule: ruleInfo(query.rule, query.locale),
      ...listed(
        window,
        found.total,
        found.rows.map(({ urlId, path, status, count, from, requested, placement, excerpt }) => ({
          urlId,
          path,
          status,
          count,
          from,
          requested,
          placement,
          excerpt,
          excepted: covered(query.rule, path),
          sameCause: cause(urlId),
        })),
      ),
    }
  })
}
export async function exceptionsFor(tx: Tx, s: Scope) {
  const now = Date.now()
  const active = (await auditExceptions.list(tx, s)).filter((entry) => isActive(entry, now))
  return (rule: Rule, path: string) => active.some((entry) => entry.rule === rule && covers(entry, path))
}

export function auditPages(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof PageListQuery>,
) {
  const query = PageListQuery.parse(input)
  const fields: PageField[] = query.fields ?? ['status', 'title', 'indexability', 'findings']
  const single = query.criterion === 'no_sources' || query.criterion === 'no_targets'
  const kept = single ? 'links' : 'pages'
  return readRun(db, actor, site, query.audit, kept, PageList, async (context) => {
    const { tx, s, run, about } = context
    const window = await sized(context, query)
    const { auditId } = run.summary
    const found = await auditInsights.inventory(tx, s, auditId, {
      part: 'inventory',
      page: String(window.page),
      kind: query.kind,
      order: query.sort,
      direction: query.direction,
      criterion: query.criterion,
      structure: query.markup,
      markupType: query.schema,
      folder: query.folder,
      term: query.search,
    })
    if (!found) return undefined
    const ordinals = found.rows.map((row) => row.ordinal)
    const network =
      ordinals.length && fields.some((field) => graphFields.includes(field))
        ? await topology(tx, s, auditId, ordinals)
        : null
    return {
      ...about,
      ...listed(
        window,
        found.total,
        found.rows.map((row) => {
          const page = project(row, network)
          return { urlId: page.urlId, path: page.path, ...pageValues(page, fields) }
        }),
      ),
    }
  })
}

export function auditTreeView(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof TreeQuery>,
) {
  const { audit, folder = '/' } = TreeQuery.parse(input)
  return readRun(db, actor, site, audit, 'pages', AuditTreeView, async ({ tx, s, run, about }) => {
    const { auditId, source } = run.summary
    const tree = await auditTree.tree(tx, s, auditId, folder, source !== 'export')
    return tree && (folder === '/' || tree.pages) ? { ...about, ...tree } : undefined
  })
}

export function auditLinks(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof LinkListQuery>,
) {
  const query = LinkListQuery.parse(input)
  return readRun(db, actor, site, query.audit, 'links', LinkList, async (context) => {
    const page = await pageFor(context, query)
    const window = await sized(context, query)
    const found = await linkWindow(context, window, {
      ...(page && { focus: page.urlId, side: query.direction ?? 'in' }),
      area: query.placement,
      rel: query.rel,
      term: query.search,
    })
    return (
      found && {
        ...context.about,
        page,
        occurrences: found.occurrences,
        ...listed(window, found.total, found.rows),
      }
    )
  })
}
export const linkWindow = (
  { tx, s, run }: RunContext,
  { page }: Window,
  query: Omit<Parameters<typeof auditInsights.links>[3], 'part' | 'page'>,
) => auditInsights.links(tx, s, run.summary.auditId, { part: 'links', page: String(page), ...query })

export function auditLinkSummary(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof LinkSummaryQuery>,
) {
  const { audit } = LinkSummaryQuery.parse(input)
  return readRun(db, actor, site, audit, 'pages', LinkSummary, async (context) => {
    const { tx, s, run, about } = context
    const { auditId, pagesChecked } = run.summary
    const stats = (await figures(context, run))?.stats
    const links =
      run.retention === 'reduced' ? undefined : await linkWindow(context, windowOf({ limit: 1 }), {})
    const network = await topology(tx, s, auditId, null)
    const ranked = async (filter: 'authorityHigh' | 'authorityLow') => {
      if (!network) return []
      const { rows } = depthWindow(network, pagesChecked, { filter }, isWhole(run.summary), 10)
      const places = await auditReader.addressesOf(tx, s, auditId, ordinalsOf(rows))
      return rows.flatMap(({ ordinal, graph: { authority, sources } }) => {
        const place = places.get(ordinal)
        return place && authority !== null ? [{ ...place, authority, sources }] : []
      })
    }
    return {
      ...about,
      totals: stats?.linkTotals ?? null,
      kinds: links?.distribution ?? null,
      pages: stats?.links
        ? {
            withoutSources: stats.links.noSources,
            oneSource: stats.links.oneSource,
            withoutContentLinks: stats.links.noContent,
            orphans: stats.links.orphans ?? null,
          }
        : null,
      structure: stats?.structure ?? null,
      strongest: await ranked('authorityHigh'),
      weakest: await ranked('authorityLow'),
    }
  })
}
export const ordinalsOf = (rows: readonly { ordinal: number }[]) => rows.map((row) => row.ordinal)

export function auditAnchors(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof AnchorQuery>,
) {
  const query = AnchorQuery.parse(input)
  return readRun(db, actor, site, query.audit, 'links', AnchorList, async (context) => {
    const { tx, s, run, about } = context
    const page = await pageFor(context, query)
    const window = await sized(context, query)
    const found = await auditReader.anchors(tx, s, run.summary.auditId, {
      target: page?.urlId,
      term: query.search,
      page: window.page,
    })
    return found && { ...about, page, ...listed(window, found.total, found.rows) }
  })
}

export function auditRepeatedLinks(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof LinkSummaryQuery>,
) {
  const { audit } = LinkSummaryQuery.parse(input)
  return readRun(db, actor, site, audit, 'pages', RepeatedLinks, async ({ tx, s, run, about }) => {
    const links = await auditStats.repeated(tx, s, run.summary.auditId)
    return links && { ...about, links }
  })
}

// Positions of pages packed as pairs of first and last.
const unpacked = (ranges: readonly number[]) =>
  ranges.flatMap((first, i) =>
    i % 2 ? [] : Array.from({ length: (ranges[i + 1] ?? first) - first + 1 }, (_, n) => first + n),
  )
// Every external address of the run. Lists of single links expire together.
export function auditExternalLinks(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof ExternalLinksQuery>,
) {
  const { search, url, audit, limit, offset, ...query } = ExternalLinksQuery.parse(input)
  const range = { limit, offset }
  return readRun(db, actor, site, audit, 'links', ExternalLinkList, async (context) => {
    const { tx, s, run, about } = context
    const { auditId } = run.summary
    const at = (ordinals: readonly number[]) => auditReader.addressesOf(tx, s, auditId, ordinals)
    const window = await sized(context, range)
    const place = url === undefined ? undefined : URL.parse(url)
    const found = await auditReader.external(tx, s, auditId, {
      ...query,
      term: search,
      ...(url === undefined
        ? { page: window.page }
        : { page: 1, url: place ? place.origin + place.pathname : url }),
    })
    if (!found) return { ...about, kind: 'missing' as const, missing: 'not_measured' as const }
    if (url !== undefined) {
      const [link] = found.rows
      if (!link) throw new Fault('not_found')
      const { ranges, ...rest } = link
      const { items, ...page } = portion(window, unpacked(ranges))
      const known = await at(items)
      return {
        kind: 'pages' as const,
        ...{ ...about, ...page, link: rest },
        items: items.flatMap((ordinal) => known.get(ordinal) ?? []),
      }
    }
    const examples = found.rows.map(({ ranges }) => unpacked(ranges).slice(0, 3))
    const known = await at([...new Set(examples.flat())])
    return {
      kind: 'addresses' as const,
      ...about,
      domains: found.domains,
      states: Object.fromEntries(
        ExternalState.options.map((state, i) => [state, found.states[i] ?? 0]),
      ) as Record<ExternalState, number>,
      ...listed(
        window,
        found.total,
        found.rows.map(({ url, state, status, pages }, i) => ({
          ...{ url, state, status, pages },
          examples: (examples[i] ?? []).flatMap((ordinal) => known.get(ordinal) ?? []),
        })),
      ),
    }
  })
}

export function auditLog(db: Database, actor: Principal, site: Site, input: z.input<typeof LogQuery>) {
  const { audit, order, cursor, status } = LogQuery.parse(input)
  const [key, ordinal] = cursor?.split('-').map(Number) ?? []
  return readRun(db, actor, site, audit, 'pages', AuditLog, async ({ tx, s, run, about }) => {
    const page = await auditCrawlLog.pages(tx, s, run.summary.auditId, {
      newest: order === 'desc',
      after: key === undefined || ordinal === undefined ? undefined : { key, ordinal },
      answered: status && Number(status[0]),
    })
    return page && { ...about, ...page }
  })
}
export function auditTimeline(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof TimelineQuery>,
) {
  const { audit } = TimelineQuery.parse(input)
  return readRun(db, actor, site, audit, 'pages', AuditTimeline, async ({ tx, s, run, about }) => {
    const timeline = await auditCrawlLog.timeline(tx, s, run.summary.auditId)
    return timeline && { ...about, ...timeline }
  })
}
export function auditProgress(db: Database, actor: Principal, site: Site, operationId: OperationId) {
  return workspaceQuery(db, actor, site, AuditProgress, async (tx, s) => ({
    operationId,
    progress: await auditCrawlLog.live(tx, s, operationId),
  }))
}

export function auditStructuredData(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof StructuredQuery>,
) {
  const query = StructuredQuery.parse(input)
  return readRun(db, actor, site, query.audit, 'pages', StructuredList, async (context) => {
    const { tx, s, run, about } = context
    const window = await sized(context, query)
    const found = await auditInsights.inventory(tx, s, run.summary.auditId, {
      part: 'inventory',
      page: String(window.page),
      structure: query.state ?? 'with',
      markupType: query.type,
    })
    const stats = (await figures(context, run))?.stats
    return (
      found && {
        ...about,
        coverage: stats?.markup ?? null,
        types: stats?.structuredTypes ?? null,
        ...listed(
          window,
          found.total,
          found.rows.map(({ urlId, path, facts }) => ({
            urlId,
            path,
            structured: facts?.structured ?? null,
          })),
        ),
      }
    )
  })
}

export function auditPerformanceView(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof PerformanceQuery>,
) {
  const { audit, device } = PerformanceQuery.parse(input)
  return readRun(db, actor, site, audit, 'pages', PerformanceView, async ({ tx, s, run, about }) => {
    const loaded = await auditPerformance.rows(tx, s, run.summary.auditId)
    return loaded && { ...about, performance: performanceSummary(loaded, device === 'desktop') }
  })
}
export function auditPerformancePages(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof PerformancePagesQuery>,
) {
  const query = PerformancePagesQuery.parse(input)
  const window = windowOf(query)
  return readRun(db, actor, site, query.audit, 'pages', PerformancePages, async (context) => {
    const { tx, s, run, about } = context
    const loaded = await auditPerformance.rows(tx, s, run.summary.auditId)
    if (!loaded) return undefined
    const rows = performanceRows(loaded, query.device === 'desktop')
    const chosen = query.lab ? rows.filter((row) => row.lab) : rows
    return { ...about, ...portion(window, sortRows(chosen, query.sort ?? 'elapsed')) }
  })
}

export function auditDevices(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof DevicesQuery>,
) {
  const query = DevicesQuery.parse(input)
  const window = windowOf(query)
  return readRun(db, actor, site, query.audit, 'pages', DeviceList, async ({ tx, s, run, about }) => {
    const value = await auditPerformance.devices(tx, s, run.summary.auditId)
    if (value == null) return undefined
    const { summary, rules, pages } = AuditDevices.parse(value)
    return { ...about, summary, rules, ...portion(window, pages) }
  })
}

// Two runs. Without a named earlier run the newest comparable one.
export async function pairOf(context: RunContext, before: AuditRef | undefined, kept: Kept) {
  const { tx, s, run, names } = context
  const earlier = before
    ? await names.open(before, kept)
    : (await comparableRuns(tx, s, run)).find((r) => kept !== 'links' || r.retention === 'full')
  if (!earlier) throw new Fault('not_found')
  if (earlier.summary.checkedAt >= run.summary.checkedAt) throw new Fault('invalid_request')
  return { earlier, compared: { before: names.of(earlier), after: context.about.run } }
}
export function auditComparison(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof CompareQuery>,
) {
  const query = CompareQuery.parse(input)
  return readRun(db, actor, site, query.after, 'figures', RunComparison, async (context) => {
    const { tx, s, run } = context
    const { earlier, compared } = await pairOf(context, query.before, 'figures')
    const before = await figures(context, earlier),
      after = await figures(context, run)
    if (!before || !after) return undefined
    const { keep, levels, fresh } = comparison([before, after], after)
    const [first, last] = [levels(before), levels(after)]
    const alike = { errors: 'error', warnings: 'warning', notices: 'notice' } as const
    const level = (metric: TrendMetric) =>
      metric in alike ? alike[metric as keyof typeof alike] : undefined
    const change = (was: number | null, is: number | null) => ({
      ...{ before: was, after: is },
      difference: was === null || is === null ? null : is - was,
    })
    const both =
      earlier.available && run.available
        ? await auditStats.commonPages(tx, s, earlier.summary.auditId, run.summary.auditId, keep)
        : null
    // Named like the figures of the whole audits and counted the same way.
    const shared = ({ health, levels: found, errorPages, affected }: CommonCounts) => ({
      ...{ health, errors: found.error, warnings: found.warning, notices: found.notice },
      ...{ pages_with_errors: errorPages, pages_with_findings: affected },
    })
    return {
      ...compared,
      metrics: TrendMetric.options.map((metric) => {
        const key = level(metric)
        const was = key ? first[key] : trendMetric[metric](before)
        const is = key ? last[key] : trendMetric[metric](after)
        return { metric, ...change(was, is) }
      }),
      common: both && {
        pages: both.pages,
        metrics: commonMetrics.map((metric) => ({
          metric,
          ...change(shared(both.before)[metric], shared(both.after)[metric]),
        })),
      },
      notCompared: fresh,
    }
  })
}
export function auditComparedPages(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof ComparePagesQuery>,
) {
  const query = ComparePagesQuery.parse(input)
  return readRun(db, actor, site, query.after, 'pages', ComparedPages, async (context) => {
    const { tx, s, run } = context
    const { earlier, compared } = await pairOf(context, query.before, 'pages')
    const window = await sized(context, query)
    const ids = { before: earlier.summary.auditId, after: run.summary.auditId }
    if (query.rule && query.state) {
      const { rule, state } = query
      const found = await auditStats.rulePages(tx, s, { ...ids, rule, state, page: window.page })
      return (
        found && {
          kind: 'pages' as const,
          ...compared,
          rule,
          state,
          ...listed(window, found.total, found.rows),
        }
      )
    }
    const changes = await auditStats.ruleChanges(tx, s, ids.before, ids.after)
    const rows = Rule.options.flatMap((rule) => {
      const change = changes?.[rule]
      return change ? [{ rule, ...change }] : []
    })
    return { kind: 'rules' as const, ...compared, ...portion(window, rows) }
  })
}
export function auditComparedLinks(
  db: Database,
  actor: Principal,
  site: Site,
  input: z.input<typeof CompareLinksQuery>,
) {
  const query = CompareLinksQuery.parse(input)
  return readRun(db, actor, site, query.after, 'links', LinkComparison, async (context) => {
    const { earlier, compared } = await pairOf(context, query.before, 'links')
    const window = await sized(context, query)
    const found = await auditInsights.linkChanges(context.tx, context.s, context.run.summary.auditId, {
      part: 'linkChanges',
      before: earlier.summary.auditId,
      state: query.state,
      term: query.search,
      page: String(window.page),
    })
    return found && { ...compared, counts: found.counts, ...listed(window, found.total, found.rows) }
  })
}
