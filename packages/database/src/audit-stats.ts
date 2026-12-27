import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { UrlId, type AuditId } from '@crawlfoundry/contracts/access'
import {
  AuditCompare,
  AuditRuleChanges,
  RunRepeatedLink,
  RunStats,
  repeatedRunLimit,
  TrendStats,
  runHealth,
  seriesLimit,
  type ChangeState,
} from '@crawlfoundry/contracts/audit-stats'
import type { CrawlExtent } from '@crawlfoundry/contracts/audit'
import { Rule, ruleLevel, ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { pageSizes } from '@crawlfoundry/contracts/agent/common'
import { results as a } from './schema.ts'
import { captureInfo, hasDetails, retention } from './audit.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// The counts column is added by audit_run_stats.sql and read explicitly.
const stored = sql<unknown>`"data"."audit"."stats"`
const order = [sql`${desc(a.checkedAt)} NULLS LAST`, sql`${desc(a.revision)} NULLS LAST`]
const point = {
  auditId: a.id,
  number: sql<number>`"data"."audit"."number"`,
  checkedAt: a.checkedAt,
  pagesChecked: a.pagesChecked,
  pageLimit: a.pageLimit,
  findingCount: a.findingCount,
  warningCount: a.warningCount,
  coverage: a.coverage,
  source: a.source,
  details: hasDetails,
  retention,
  extent: sql<CrawlExtent | null>`(${captureInfo})->'extent'`,
  ruleVersion: a.ruleVersion,
}
// The contract omits an absent extent instead of sending null. Counts from
// before links.orphans still know it when no page lacked a referring page.
function withExtent<
  T extends { extent: CrawlExtent | null; stats: Pick<RunStats, 'links' | 'sitemap'> | null },
>({ extent, ...row }: T) {
  const links = row.stats?.links
  if (links && row.stats?.sitemap && links.orphans === undefined && links.noSources === 0)
    links.orphans = 0
  return { ...row, ...(extent ? { extent } : {}) }
}

// Newest first. Older runs keep their counts after their details are removed.
// Rule counts stay, so deltas and trends compare only rules both runs checked.
export async function series(tx: Tx, s: Scope, window: { limit?: number; offset?: number } = {}) {
  const rows = await tx
    .select({ ...point, stats: stored })
    .from(a)
    .where(eq(a.workspaceId, s.site))
    .orderBy(...order)
    .limit(window.limit ?? seriesLimit)
    .offset(window.offset ?? 0)
  return rows.map((row) => withExtent({ ...row, stats: TrendStats.nullable().parse(row.stats ?? null) }))
}

export async function count(tx: Tx, s: Scope) {
  const [row] = await tx
    .select({ runs: sql<number>`count(*)::int` })
    .from(a)
    .where(eq(a.workspaceId, s.site))
  return row?.runs ?? 0
}

export async function points(tx: Tx, s: Scope, ids: AuditId[]) {
  const rows = await tx
    .select({ ...point, stats: stored })
    .from(a)
    .where(and(eq(a.workspaceId, s.site), inArray(a.id, ids)))
  return rows.map((row) => withExtent({ ...row, stats: RunStats.nullable().parse(row.stats ?? null) }))
}

// Counts over the pages both runs checked (CommonPages). Pages match by URL
// identity, so both runs must share one normalization. Reads only the issue
// lists of matching pages, at most one row per page of the smaller run.
export async function commonPages(
  tx: Tx,
  s: Scope,
  before: AuditId,
  after: AuditId,
  keep: (rule: Rule) => boolean = () => true,
) {
  const same = await tx
    .select({ ok: sql<boolean>`count(distinct ${a.normalization})=1 and count(${a.normalization})=2` })
    .from(a)
    .where(and(eq(a.workspaceId, s.site), inArray(a.id, [before, after])))
  if (!same[0]?.ok) return null
  const result = await tx.execute(sql`SELECT before_issues AS before,after_issues AS after
    FROM data.common_pages(${s.site},${before},${after})`)
  const rows = z.array(z.object({ before: z.array(Rule), after: z.array(Rule) })).parse(result.rows)
  const counts = (lists: Rule[][]) => {
    const found = { error: 0, warning: 0, notice: 0 }
    let findings = 0,
      warnings = 0,
      errorPages = 0,
      affected = 0,
      warned = 0,
      noticed = 0
    for (const all of lists) {
      const list = all.filter(keep)
      findings += list.length
      const levels = new Set(list.map(ruleLevel))
      for (const rule of list) {
        const level = ruleLevel(rule)
        found[level === 'info' ? 'notice' : level]++
      }
      warnings += list.filter((rule) => ruleSeverity(rule) === 'warning').length
      if (list.length) affected++
      if (levels.has('error')) errorPages++
      else if (levels.has('warning')) warned++
      else if (list.length) noticed++
    }
    const levels = { error: errorPages, warning: warned, notice: noticed }
    const health = runHealth({ checked: lists.length, errors: errorPages, affected, levels })
    return { findings, warnings, errorPages, affected, health, levels: found }
  }
  return AuditCompare.shape.common
    .unwrap()
    .unwrap()
    .parse({
      pages: rows.length,
      before: counts(rows.map((row) => row.before)),
      after: counts(rows.map((row) => row.after)),
    })
}

export async function ruleChanges(tx: Tx, s: Scope, before: AuditId, after: AuditId) {
  const result = await tx.execute(
    sql`SELECT data.insight_rule_changes(${s.site},${before},${after}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : AuditCompare.shape.pages.unwrap().parse(value)
}

const RulePages = z.strictObject({
  total: AuditRuleChanges.shape.total,
  rows: z.array(AuditRuleChanges.shape.rows.element).max(pageSizes.api.most),
})
export async function rulePages(
  tx: Tx,
  s: Scope,
  query: { before: AuditId; after: AuditId; rule: string; state: ChangeState; page: number },
) {
  const result = await tx.execute(
    sql`SELECT data.insight_rule_pages(${s.site},${query.before},${query.after},${query.rule},
      ${query.state},${query.page}::int) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : RulePages.parse(value)
}

// Every page whose findings differ, over the rules both runs checked (website_opening.sql).
const FindingChanges = z.array(
  z.object({ url_id: UrlId, path: z.string(), fresh: z.array(Rule), gone: z.array(Rule) }),
)
export async function changedPages(tx: Tx, s: Scope, before: AuditId, after: AuditId) {
  const { rows } = await tx.execute(
    sql`SELECT url_id,path,fresh,gone FROM data.changed_pages(${s.site},${before},${after})`,
  )
  return FindingChanges.parse(rows).map(({ url_id: urlId, path, fresh, gone }) => ({
    urlId,
    path,
    new: fresh,
    fixed: gone,
  }))
}

// Template links of a run with stored details (audit_live_template.sql).
// Undefined for a run the session may not read or whose details expired.
export async function repeated(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(sql`SELECT data.insight_repeated(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : z.array(RunRepeatedLink).max(repeatedRunLimit).parse(value)
}

const RunState = z.object({
  auditId: z.string(),
  checkedAt: z.number(),
  pagesChecked: z.number(),
  findingCount: z.number(),
  warningCount: z.number(),
  coverage: z.enum(['complete', 'partial']),
  checked: z.number().nullable(),
  errors: z.number().nullable(),
  affected: z.number().nullable(),
  levels: z.object({ error: z.number(), warning: z.number(), notice: z.number() }).nullable(),
})
// The two newest runs of the bound site for the organization overview.
export async function latestRuns(tx: Tx, s: Scope) {
  const rows = await tx
    .select({
      auditId: a.id,
      checkedAt: a.checkedAt,
      pagesChecked: a.pagesChecked,
      findingCount: a.findingCount,
      warningCount: a.warningCount,
      coverage: a.coverage,
      checked: sql<number | null>`(${stored}->>'checked')::int`,
      errors: sql<number | null>`(${stored}->>'errors')::int`,
      affected: sql<number | null>`(${stored}->>'affected')::int`,
      levels: sql<unknown>`${stored}->'levels'`,
    })
    .from(a)
    .where(eq(a.workspaceId, s.site))
    .orderBy(...order)
    .limit(2)
  return z
    .array(RunState)
    .parse(rows)
    .map((row) => ({
      auditId: row.auditId as AuditId,
      checkedAt: row.checkedAt,
      pagesChecked: row.pagesChecked,
      errors: row.findingCount - row.warningCount,
      warnings: row.warningCount,
      coverage: row.coverage,
      health:
        row.checked === null || row.errors === null
          ? null
          : runHealth({
              checked: row.checked,
              errors: row.errors,
              affected: row.affected,
              levels: row.levels,
            }),
    }))
}
