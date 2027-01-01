import { status as publicStatus, schedule as publicSchedule } from './source-actions.ts'
import {
  Findings,
  FindingsInput,
  Log,
  LogInput,
  NoInput,
  OneRuleInput,
  Performance,
  PerformanceInput,
  Progress,
  ProgressInput,
  RulePages,
  RulePagesInput,
  Rules,
  RulesInput,
  RuleText,
  RunInput,
  RunRow,
  Runs,
  sample,
  Statistics,
  StatisticsInput,
  Summary,
  SummaryInput,
  Timeline,
  Trends,
  TrendsInput,
  Websites,
  WebsitesInput,
} from '@crawlfoundry/contracts/agent/audit-api'
import { assetRequestLimit } from '@crawlfoundry/contracts/fetch'
import { OperationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  auditFindingList,
  auditFindingPages,
  auditLog,
  auditOverview,
  auditPerformanceView,
  auditProgress,
  getOperation,
  auditRules,
  auditRuns,
  auditStatistics,
  auditTimeline,
  auditTrends,
  ruleInfo,
} from '../index.ts'
import { auditLinksTool, auditPagesTool, comparedViews } from './audit-pages.ts'
import {
  about,
  findingCount,
  findingOf,
  missingAudit,
  pageRef,
  paths,
  ruleOf,
  runOf,
  time,
  windowed,
  without,
} from './audit-parts.ts'
import {
  auditPreviewTool,
  auditSettingsTool,
  auditStartTool,
  crawlRest,
  exceptionsView,
  settingsViews,
} from './audit-settings.ts'
import { pageDetailsTool, pageRest } from './page-details.ts'
import { slice } from './paging.ts'
import { speedTools } from './chrome-speed.ts'
import { comparisonTrash } from './site-comparison.ts'
import { indexNowTools } from './index-now.ts'
import { area, capability, tool, type Answer } from './registry.ts'

// The Site Audit: what is wrong, where, since when and what to do about it.
const read = { right: 'read' } as const

type Overview = Answer<ReturnType<typeof summaryOf>>
type Exemplified = { examples: { path: string }[] | null }
// One page per finding, then the next ones as long as the whole answer stays short.
function pathsOf(rows: Exemplified[]) {
  const shown = new Map(rows.map((row) => [row, row.examples && ([] as string[])]))
  let room = 1500
  for (const turn of [0, 1, 2])
    for (const [row, paths] of shown) {
      const path = row.examples?.[turn]?.path
      if (!paths || !path || path.length > room) continue
      room -= path.length
      paths.push(path)
    }
  return (row: Exemplified) => ({ paths: shown.get(row) ?? null })
}
const summaryOf = (
  found: Awaited<ReturnType<typeof auditOverview>>,
  paths = pathsOf([...found.worse, ...found.fixFirst]),
) => ({
  run: runOf(found.run),
  before: found.compared && runOf(found.compared),
  score: {
    value: found.health.score,
    level: found.health.level,
    before: found.health.previous,
  },
  pages: found.pages,
  findings: found.findings,
  exceptions: found.exceptions,
  categories: found.categories,
  worse: found.worse.map((row) => ({ ...findingOf(row), ...paths(row) })),
  better: found.better.map(findingOf),
  fixFirst: found.fixFirst.map((row) => ({ ...findingOf(row), fix: row.fix, ...paths(row) })),
})
const summary = capability({
  id: 'audit.overview',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  title: { de: 'Audit im Überblick', en: 'Audit at a glance' },
  text: {
    de: 'Health Score von 0 bis 100 mit dem Wert davor, was ihn verändert hat, Befunde je Kategorie und was zuerst zu beheben ist.',
    en: 'Health score from 0 to 100 with the one before, what moved it, findings per category and what to fix first.',
  },
  input: SummaryInput,
  output: Summary,
  rest: { method: 'GET', path: '/audits/{auditId}/overview' },
  untrusted: ['worse.paths', 'fixFirst.paths'],
  example: { auditId: sample.audit },
  async run({ db, actor, site }, { auditId, before, language }): Promise<Overview> {
    const found = await auditOverview(db, actor, site.id, {
      ...{ audit: auditId, compare: before, locale: language, examples: true },
    })
    return { data: summaryOf(found), ...about(found.run) }
  },
})
const statistics = capability({
  id: 'audit.statistics',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  title: { de: 'Verteilungen', en: 'Distributions' },
  text: {
    de: 'Seiten nach Status, Indexierbarkeit, Links, Klicktiefe, Größe und Schwere.',
    en: 'Pages by status, indexability, links, click depth, size and severity.',
  },
  input: StatisticsInput,
  output: Statistics,
  rest: { method: 'GET', path: '/audits/{auditId}/statistics' },
  example: { auditId: sample.audit, sections: ['http', 'indexing'] },
  async run({ db, actor, site }, { auditId, sections }) {
    const { run, ...data } = await auditStatistics(db, actor, site.id, {
      audit: auditId,
      sections: sections ?? ['http', 'indexing', 'links', 'depth', 'severity'],
    })
    return { data: { run: runOf(run), ...data }, ...about(run, 'statistics') }
  },
})
const performance = capability({
  id: 'audit.performance',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Leistung im Überblick', en: 'Performance at a glance' },
  text: {
    de: 'Antwortzeiten, Seitengröße und Laborwerte über alle Seiten.',
    en: 'Answer times, page size and lab values over all pages.',
  },
  input: PerformanceInput,
  output: Performance,
  rest: { method: 'GET', path: '/audits/{auditId}/performance' },
  untrusted: ['performance.templates'],
  example: { auditId: sample.audit },
  async run({ db, actor, site }, { auditId, device }) {
    const { run, performance } = await auditPerformanceView(db, actor, site.id, {
      ...{ audit: auditId, device },
    })
    return { data: { run: runOf(run), performance }, ...about(run, 'performance') }
  },
})
const trends = capability({
  id: 'audit.trends',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Entwicklung', en: 'Trends' },
  text: {
    de: 'Eine oder mehrere Kennzahlen über alle Audits.',
    en: 'One or more figures over all audits.',
  },
  input: TrendsInput,
  output: Trends,
  rest: { method: 'GET', path: '/audits/trends' },
  example: { metrics: ['health', 'pages'] },
  async run({ db, actor, site }, query) {
    const { metrics, total, points } = await auditTrends(db, actor, site.id, query)
    return {
      data: {
        metrics,
        audits: total,
        points: points.map(({ auditId, number, checkedAt, complete, values }) => ({
          ...{ id: auditId, number, at: instant(checkedAt), complete, values },
        })),
      },
      asOf: points.at(-1)?.checkedAt,
      source: 'crawl',
      link: paths.auditRun(null, 'history'),
    }
  },
})
const runRow = ({
  run,
  health,
  ...levels
}: { run: Parameters<typeof runOf>[0]; health: number | null } & {
  errors: number
  warnings: number
  notices: number
}) => ({ ...runOf(run), score: health, ...levels })
const runs = capability({
  id: 'audit.runs',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  brief: ['number', 'at', 'pages', 'complete', 'score', 'errors', 'warnings', 'notices'],
  title: { de: 'Audits auflisten', en: 'List audits' },
  text: {
    de: 'Alle fertigen Audits, das neueste zuerst. Nummer oder ID gilt überall als auditId.',
    en: 'All finished audits, the newest first. Their number or ID works everywhere as auditId.',
  },
  input: NoInput,
  output: Runs,
  rest: { method: 'GET', path: '/audits' },
  example: {},
  async run({ db, actor, site, ...call }) {
    const { items, total, next } = await windowed(call, (range) => auditRuns(db, actor, site.id, range))
    return {
      data: {
        items: items.map(({ health, errors, warnings, notices, ...run }) =>
          runRow({ run, health, errors, warnings, notices }),
        ),
      },
      ...{ total, next },
      asOf: items[0]?.checkedAt,
      source: 'crawl',
      link: paths.auditRun(null, 'history'),
    }
  },
})
const perMinute = (perSecond: number) => Math.round(perSecond * 600) / 10
const progress = capability({
  id: 'audit.progress',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Stand eines Crawls', en: 'State of a crawl' },
  text: {
    de: 'Ob ein gestarteter Crawl wartet, läuft oder fertig ist, mit geprüften und wartenden Seiten. Ein fertiger nennt seine auditId.',
    en: 'Whether a started crawl waits, runs or is done, with checked and waiting pages. A finished one names its auditId.',
  },
  input: ProgressInput,
  output: Progress,
  rest: { method: 'GET', path: '/audits/{runId}/progress' },
  example: { runId: sample.run },
  async run({ db, actor, site }, { runId }) {
    const id = OperationId.parse(runId)
    const { status: state, reason, auditId } = await getOperation(db, actor, site.id, id)
    const { progress } = await auditProgress(db, actor, site.id, id)
    return {
      data: {
        runId,
        ...{ state, reason, auditId },
        pageLimit: progress?.pageLimit ?? null,
        checked: progress?.checked ?? null,
        queued: progress?.queued ?? null,
        errors: progress?.errors ?? null,
        failed: progress?.failed ?? null,
        pagesPerMinute: progress && perMinute(progress.perSecond),
        startedAt: time(progress?.startedAt),
        lastPageAt: time(progress?.lastAt),
      },
      asOf: progress?.updatedAt,
      source: 'crawl',
      link: paths.audit,
    }
  },
})
// The log reads 100 rows at a time after a key. The rest of a page is remembered by it.
const logRows = 100
const log = capability({
  id: 'audit.log',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  paged: true,
  title: { de: 'Crawl-Protokoll', en: 'Crawl log' },
  text: {
    de: 'Jeder Abruf mit Zeit, Status, Größe, Versuchen und Weiterleitungen.',
    en: 'Every request with time, status, size, tries and redirects.',
  },
  input: LogInput,
  output: Log,
  rest: { method: 'GET', path: '/audits/{auditId}/log' },
  untrusted: ['items.path'],
  example: { auditId: sample.audit },
  async run({ db, actor, site, page }, { auditId, ...filter }) {
    type Part = Awaited<ReturnType<typeof auditLog>>
    const parts: Part[] = []
    let cursor = page.after ?? undefined
    do {
      const part = await auditLog(db, actor, site.id, { ...filter, audit: auditId, cursor })
      parts.push(part)
      cursor = part.next ?? undefined
    } while (cursor && parts.length * logRows < page.limit)
    const [first] = parts
    if (!first) throw new Error('A list was not read')
    const rows = parts.flatMap((part) => part.rows)
    const shown = rows.slice(0, page.limit)
    const last = shown.at(-1)
    const more = shown.length < rows.length && last
    return {
      data: {
        run: runOf(first.run),
        logged: first.logged,
        items: shown.map(({ fetchedAt, hops, ...row }) => ({
          ...pageRef(without(row, 'ordinal')),
          at: time(fetchedAt),
          redirects: hops,
        })),
      },
      total: first.total,
      next: more ? `${last.fetchedAt ?? 0}-${last.ordinal}` : (cursor ?? null),
      ...about(first.run, 'history'),
    }
  },
})
const timeline = capability({
  id: 'audit.timeline',
  own: ['strategist', 'watcher', 'technical_maker'],
  ...read,
  title: { de: 'Verlauf des Crawls', en: 'Course of the crawl' },
  text: {
    de: 'Tempo, Antwortzeit und Fehler je Minute, dazu warum der Crawl endete.',
    en: 'Speed, answer time and errors per minute, and why the crawl ended.',
  },
  input: RunInput,
  output: Timeline,
  rest: { method: 'GET', path: '/audits/{auditId}/timeline' },
  example: { auditId: sample.audit },
  async run({ db, actor, site }, { auditId }) {
    const { run, crawl, startedAt, endedAt, bucket, median, p90, points } = await auditTimeline(
      ...([db, actor, site.id, { audit: auditId }] as const),
    )
    return {
      data: {
        run: runOf(run),
        startedAt: time(startedAt),
        endedAt: time(endedAt),
        stop: crawl?.stop ?? null,
        ...{ median, p90, minutesPerPoint: bucket / 60_000 },
        points: points.map(({ at, clientError, serverError, ...point }) => ({
          ...{ at: instant(at), ...point, clientErrors: clientError, serverErrors: serverError },
        })),
      },
      ...about(run, 'history'),
    }
  },
})
const overviewTool = tool(
  {
    name: 'audit_overview',
    title: { de: 'Site Audit im Überblick', en: 'Site Audit at a glance' },
    text: {
      de: 'Zeigt den technischen Zustand der Website: Health Score, warum er gestiegen oder gefallen ist, was zuerst zu beheben ist, dazu Verteilungen, Entwicklung, Audits, laufende Crawls und Einstellungen. compare zeigt, was sich zwischen zwei Audits verändert hat, compare_findings, compare_pages und compare_links nennen die Befunde, Seiten samt Klicks und Links dazu. Ohne Angabe das letzte Audit gegen das vorherige vergleichbare. Erste Anlaufstelle für technische Fragen. not_found heißt, es gibt noch kein Audit, dann hilft audit_start. Kostet nichts.',
      en: 'Shows the technical state of the website: health score, why it rose or fell, what to fix first, and distributions, trends, audits, running crawls and settings. compare shows what changed between two audits, compare_findings, compare_pages and compare_links name the findings, pages with their clicks and links behind it. Without before and after it takes the latest audit and the comparable one before. Start here for technical questions. not_found means there is no audit yet, audit_start begins one. Costs nothing.',
    },
  },
  {
    view: {
      ...{ summary, statistics, performance, trends, runs, progress, log, timeline },
      ...settingsViews,
      ...comparedViews,
    },
  },
)

const list = capability({
  id: 'audit.findings',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  title: { de: 'Befunde auflisten', en: 'List findings' },
  text: {
    de: 'Befunde je Regel, das Wichtigste zuerst, mit Seitenzahl, Veränderung und seit wann.',
    en: 'Findings per rule, the most important first, with pages, change and since when.',
  },
  input: FindingsInput,
  output: Findings,
  rest: { method: 'GET', path: '/audits/{auditId}/findings' },
  example: { auditId: sample.audit, severity: 'error' },
  async run({ db, actor, site, ...call }, { auditId, language, ...filter }) {
    const missing = await missingAudit({ db, actor, site }, auditId)
    if (missing) return { data: { run: null, before: null, items: [] }, missing }
    const { items, first, ...page } = await windowed(call, (range) =>
      auditFindingList(db, actor, site.id, {
        ...{ ...filter, ...range, audit: auditId, locale: language },
      }),
    )
    return {
      data: {
        run: runOf(first.run),
        before: first.compared && runOf(first.compared),
        ...(first.run.assets && { assetRequestLimit }),
        items: items.map((row) => ({ ...findingOf(row), excepted: row.excepted })),
      },
      ...page,
      ...about(first.run, 'findings'),
      missing: items.some((row) => row.pages && !row.since)
        ? [{ fields: ['items.since'], reason: 'no_comparison' }]
        : [],
    }
  },
})
const rulePages = capability({
  id: 'audit.finding_pages',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  paged: true,
  title: { de: 'Betroffene Seiten einer Regel', en: 'Pages of one finding' },
  text: {
    de: 'Eine Regel mit Erklärung, Behebung und allen betroffenen Seiten samt Beleg.',
    en: 'One rule with explanation, fix and all affected pages with proof.',
  },
  input: RulePagesInput,
  output: RulePages,
  rest: { method: 'GET', path: '/audits/{auditId}/findings/{rule}' },
  untrusted: ['items.path', 'items.from', 'items.requested', 'items.excerpt', 'items.sameCause.pages'],
  example: { auditId: sample.audit, rule: 'title_missing' },
  async run({ db, actor, site, ...call }, { auditId, rule, folder, language }) {
    const query = { audit: auditId, rule: ruleOf(rule), folder, locale: language }
    const { items, first, ...page } = await windowed(call, (range) =>
      auditFindingPages(db, actor, site.id, { ...query, ...range }),
    )
    return {
      data: {
        run: runOf(first.run),
        rule: first.rule,
        ...(first.run.assets && { assetRequestLimit }),
        items: items.map(({ count, ...row }) => ({ ...pageRef(row), ...findingCount(rule, count) })),
      },
      ...page,
      ...about(first.run, 'findings', rule),
    }
  },
})
const findingsTool = tool(
  {
    name: 'audit_findings',
    title: { de: 'Befunde des Site Audits', en: 'Findings of the Site Audit' },
    text: {
      de: 'Zeigt die wichtigsten Fehler, Warnungen und Hinweise des Audits zuerst. view rule nennt zu einer Regel die Behebung und alle Seiten, exceptions die angenommenen Befunde. Kostet nichts.',
      en: 'Lists the most important audit errors, warnings and notices first. view rule gives the fix and all pages of one rule, exceptions the accepted findings. Costs nothing.',
    },
  },
  { view: { list, rule: rulePages, exceptions: exceptionsView } },
)

const one = capability({
  id: 'audit.run',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  title: { de: 'Ein Audit lesen', en: 'Read one audit' },
  text: {
    de: 'Stand, Umfang und Score eines Audits.',
    en: 'State, size and score of one audit.',
  },
  input: RunInput,
  output: RunRow,
  rest: { method: 'GET', path: '/audits/{auditId}' },
  example: { auditId: 'latest' },
  async run({ db, actor, site }, { auditId }) {
    const { run, health, findings } = await auditOverview(db, actor, site.id, { audit: auditId })
    return { data: runRow({ run, health: health.score, ...findings }), ...about(run) }
  },
})
const ruleCatalog = capability({
  id: 'audit.rules',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  reach: 'connection',
  paged: true,
  title: { de: 'Regeln des Site Audits', en: 'Rules of the Site Audit' },
  text: {
    de: 'Alle Regeln mit Bedeutung, Grund und Behebung.',
    en: 'All rules with their meaning, reason and fix.',
  },
  input: RulesInput,
  output: Rules,
  rest: { method: 'GET', path: '/audit-rules' },
  example: { category: 'meta' },
  run({ page }, { language, ...filter }) {
    const { items, ...rest } = slice(page, auditRules({ ...filter, locale: language }))
    return Promise.resolve({ data: { items }, ...rest })
  },
})
const oneRule = capability({
  id: 'audit.rule',
  own: ['strategist', 'watcher', 'technical_maker', 'reviewer'],
  ...read,
  reach: 'connection',
  title: { de: 'Eine Regel lesen', en: 'Read one rule' },
  text: {
    de: 'Bedeutung, Grund und Behebung einer Regel.',
    en: 'Meaning, reason and fix of one rule.',
  },
  input: OneRuleInput,
  output: RuleText,
  rest: { method: 'GET', path: '/audit-rules/{rule}' },
  example: { rule: 'http_error' },
  run: (_, { rule, language }) => Promise.resolve({ data: ruleInfo(ruleOf(rule), language) }),
})
const websites = capability({
  id: 'audit.websites',
  ...read,
  reach: 'organization',
  paged: true,
  title: { de: 'Audits aller Websites', en: 'Audits of all websites' },
  text: {
    de: 'Der letzte Stand jeder Website dieser Verbindung, der schlechteste Score zuerst.',
    en: 'The latest state of every website of this connection, the worst score first.',
  },
  input: WebsitesInput,
  output: Websites,
  rest: { method: 'GET', path: '/audits' },
  example: {},
  async run({ db, actor, connection, page }, { sort = 'score' }) {
    const rows = []
    for (const { id, domain } of connection.sites) {
      const { items } = await auditRuns(db, actor, WorkspaceId.parse(id), { limit: 2 })
      const [last, before] = items
      rows.push({
        ...{ id, domain, score: last?.health ?? null, scoreBefore: before?.health ?? null },
        ...{ auditId: last?.auditId ?? null, at: time(last?.checkedAt) },
        ...{ pages: last?.pagesChecked ?? null, errors: last?.errors ?? null },
        warnings: last?.warnings ?? null,
      })
    }
    rows.sort((a, b) =>
      sort === 'score'
        ? (a.score ?? 101) - (b.score ?? 101)
        : sort === 'date'
          ? (b.at ?? '').localeCompare(a.at ?? '')
          : a.domain.localeCompare(b.domain),
    )
    const { items, ...rest } = slice(page, rows)
    return { data: { items }, ...rest, source: 'crawl' }
  },
})

export const audit = area(
  'audit',
  { de: 'Site Audit', en: 'Site Audit' },
  {
    tools: [
      ...[overviewTool, findingsTool, auditPagesTool, pageDetailsTool, auditLinksTool],
      ...[auditPreviewTool, auditStartTool, auditSettingsTool],
      ...[...speedTools, ...indexNowTools],
    ],
    rest: [
      one,
      ruleCatalog,
      oneRule,
      websites,
      ...pageRest,
      ...crawlRest,
      ...comparisonTrash,
      publicStatus,
      publicSchedule,
    ],
  },
)
