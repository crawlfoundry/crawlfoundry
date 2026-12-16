import { and, desc, eq, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AuditId, OperationId } from '@crawlfoundry/contracts/access'
import {
  CrawlLive,
  CrawlLogPage,
  CrawlTimeline,
  crawlHistoryPageSize,
  crawlLogPageSize,
} from '@crawlfoundry/contracts/audit-crawl-log'
import { results as a } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Request log, timeline and live state come from definer functions in
// audit_crawl_read.sql. They return null outside the bound session scope.
export async function pages(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: { newest: boolean; after?: { key: number; ordinal: number } | undefined },
) {
  const result = await tx.execute(
    sql`SELECT data.crawl_log(${s.site},${id},${query.newest},${query.after?.key ?? null}::bigint,
      ${query.after?.ordinal ?? null}::int,${crawlLogPageSize}::int) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : CrawlLogPage.parse(value)
}

export async function timeline(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(sql`SELECT data.crawl_timeline(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : CrawlTimeline.parse(value)
}

export async function live(tx: Tx, s: Scope, id: OperationId) {
  const result = await tx.execute(sql`SELECT jobs.crawl_live(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? null : CrawlLive.parse(value)
}

// The counts column is added by audit_run_stats.sql and read explicitly.
const stored = sql<unknown>`"data"."audit"."stats"`
const HistoryRow = z.object({
  auditId: z.string(),
  checkedAt: z.number(),
  source: z.enum(['sample', 'http', 'export', 'rendered']),
  coverage: z.enum(['complete', 'partial']),
  pagesChecked: z.number(),
  findingCount: z.number(),
  warningCount: z.number(),
  checked: z.number().nullable(),
  errors: z.number().nullable(),
  rules: z.record(z.string(), z.number()).nullable(),
})
// Every run of the bound site, newest first, in pages.
export async function history(tx: Tx, s: Scope, before?: { checkedAt: number; auditId: AuditId }) {
  const rows = await tx
    .select({
      auditId: a.id,
      checkedAt: a.checkedAt,
      source: a.source,
      coverage: a.coverage,
      pagesChecked: a.pagesChecked,
      findingCount: a.findingCount,
      warningCount: a.warningCount,
      checked: sql<number | null>`(${stored}->>'checked')::int`,
      errors: sql<number | null>`(${stored}->>'errors')::int`,
      rules: sql<unknown>`${stored}->'rules'`,
    })
    .from(a)
    .where(
      and(
        eq(a.workspaceId, s.site),
        before
          ? or(
              lt(a.checkedAt, before.checkedAt),
              and(eq(a.checkedAt, before.checkedAt), lt(a.id, before.auditId)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(a.checkedAt), desc(a.id))
    .limit(crawlHistoryPageSize + 1)
  return z.array(HistoryRow).parse(rows)
}

// Milliseconds from the first claim of each run's job to its resolution.
export async function durations(tx: Tx, s: Scope, ids: AuditId[]) {
  if (!ids.length) return new Map<string, number>()
  const result = await tx.execute(
    sql`SELECT data.crawl_durations(${s.site},${sql.param(ids)}::uuid[]) AS value`,
  )
  const value = z.record(z.string(), z.int().nonnegative()).parse(result.rows[0]?.value ?? {})
  return new Map(Object.entries(value))
}
