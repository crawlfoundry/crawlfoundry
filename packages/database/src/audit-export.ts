import { and, asc, eq, gt, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { pages, urls } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Reads for streamed exports of one run under the bound site's row policies.
// Each call returns one bounded batch in crawl order, so a large run is never
// held in memory.

// Pages per finding of the run.
export async function ruleCounts(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(sql`SELECT k.rule,count(*)::int AS pages
    FROM ${pages} p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
    WHERE p.workspace_id=${s.site} AND p.audit_id=${id} GROUP BY k.rule`)
  return z.array(z.object({ rule: Rule, pages: z.int().positive() })).parse(result.rows)
}

// Pages with at least one finding, or with `rule`, after the ordinal `after`.
export async function findingPages(
  tx: Tx,
  s: Scope,
  id: AuditId,
  after: number,
  size: number,
  rule?: Rule,
) {
  return tx
    .select({
      ordinal: pages.ordinal,
      urlId: pages.urlId,
      path: urls.path,
      host: sql<string | null>`(SELECT h.name FROM data.site_host h
        WHERE h.workspace_id=${urls.workspaceId} AND h.id=${urls.host})`,
      status: pages.status,
      issues: pages.issues,
    })
    .from(pages)
    .innerJoin(urls, and(eq(urls.workspaceId, pages.workspaceId), eq(urls.id, pages.urlId)))
    .where(
      and(
        eq(pages.workspaceId, s.site),
        eq(pages.auditId, id),
        gt(pages.ordinal, after),
        rule ? sql`${pages.issues} @> ARRAY[${rule}]::text[]` : sql`cardinality(${pages.issues})>0`,
      ),
    )
    .orderBy(asc(pages.ordinal))
    .limit(size)
}
