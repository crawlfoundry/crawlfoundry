import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CompareLinksQuery,
  ComparePagesQuery,
  commonMetrics,
  CompareQuery,
  ComparedPages,
  LinkComparison,
  RunComparison,
  TrendMetric,
  runLevels,
  trendMetric,
  type AuditRef,
} from '@crawlfoundry/contracts/agent/audit'
import { comparison, healthBreak, type CommonCounts } from '@crawlfoundry/contracts/audit-stats'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { auditInsights, auditStats, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { comparableRuns } from './audit-run.ts'
import { figures, readRun, sized, type Kept, type RunContext } from './audit-reader.ts'
import { listed, portion } from './listing.ts'

type Site = WorkspaceId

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
    const comparable = Rule.options.some(keep)
    const [first, last] = [levels(before), comparable ? levels(after) : runLevels(after)]
    const alike = { errors: 'error', warnings: 'warning', notices: 'notice' } as const
    const level = (metric: TrendMetric) =>
      metric in alike ? alike[metric as keyof typeof alike] : undefined
    const change = (was: number | null, is: number | null) => ({
      ...{ before: was, after: is },
      difference: was === null || is === null ? null : is - was,
    })
    const both =
      earlier.available && run.available && comparable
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
        const gap =
          (key || ['health', 'pages_with_errors', 'pages_with_findings'].includes(metric)) &&
          (!both ||
            healthBreak(before, after) !== undefined ||
            both.pages !== before.pagesChecked ||
            both.pages !== after.pagesChecked ||
            both.before.findings !== before.findingCount ||
            both.after.findings !== after.findingCount)
        return { metric, ...change(gap ? null : was, is) }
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
      return change ? [{ rule, new: change.new, fixed: change.fixed, unchanged: change.unchanged }] : []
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
