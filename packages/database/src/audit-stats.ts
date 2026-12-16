import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AuditId } from '@crawlfoundry/contracts/access'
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
import { results as a, pages } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// The counts column is added by audit_run_stats.sql and read explicitly.
const stored = sql<unknown>`"data"."audit"."stats"`
const order = [sql`${desc(a.checkedAt)} NULLS LAST`, sql`${desc(a.revision)} NULLS LAST`]
const point = {
  auditId: a.id,
  checkedAt: a.checkedAt,
  pagesChecked: a.pagesChecked,
  pageLimit: a.pageLimit,
  findingCount: a.findingCount,
  warningCount: a.warningCount,
  coverage: a.coverage,
  source: a.source,
  details: sql<boolean>`exists(select from ${pages} p where p.workspace_id=${a.workspaceId} and p.audit_id=${a.id})`,
}

// Newest first. Older runs keep their counts after their details are removed.
export async function series(tx: Tx, s: Scope) {
  const rows = await tx
    .select({ ...point, stats: sql<unknown>`${stored} - 'rules'` })
    .from(a)
    .where(eq(a.workspaceId, s.site))
    .orderBy(...order)
    .limit(seriesLimit)
  return rows.map((row) => ({ ...row, stats: TrendStats.nullable().parse(row.stats ?? null) }))
}

export async function points(tx: Tx, s: Scope, ids: AuditId[]) {
  const rows = await tx
    .select({ ...point, stats: stored })
    .from(a)
    .where(and(eq(a.workspaceId, s.site), inArray(a.id, ids)))
  return rows.map((row) => ({ ...row, stats: RunStats.nullable().parse(row.stats ?? null) }))
}

export async function ruleChanges(tx: Tx, s: Scope, before: AuditId, after: AuditId) {
  const result = await tx.execute(
    sql`SELECT data.insight_rule_changes(${s.site},${before},${after}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : AuditCompare.shape.pages.unwrap().parse(value)
}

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
  return value == null ? undefined : AuditRuleChanges.omit({ workspaceId: true }).parse(value)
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
