import { sql } from 'drizzle-orm'
import { TreeWindow } from '@crawlfoundry/contracts/audit-insights'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Pages below one folder grouped by their next path segment, aggregated in SQL.
// Row security and the explicit workspace predicate bind the read to the active
// site. The primary key (workspace, audit, ordinal) bounds the scan to one run
// and url_ref is joined by its primary key, so no further index is needed.
// Only the 200 largest branches are returned. Status codes of a static export
// describe files, not HTTP responses, so errors stay unknown there.
export async function tree(tx: Tx, s: Scope, id: AuditId, folder: string, http: boolean) {
  const result = await tx.execute(sql`WITH below AS MATERIALIZED (
      SELECT substr(u.path,length(f.prefix)+1) AS rest,cardinality(p.issues) AS issues,p.status
      FROM (SELECT ${folder}::text AS prefix) f
      CROSS JOIN data.audit_page p
      JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
      WHERE p.workspace_id=${s.site} AND p.audit_id=${id}
        AND left(u.path,length(f.prefix))=f.prefix COLLATE "C"
    ), branches AS (
      SELECT CASE WHEN strpos(rest,'/')>0 THEN split_part(rest,'/',1)||'/' END AS segment,
        count(*)::int AS pages,count(*) FILTER(WHERE issues>0)::int AS affected,
        coalesce(sum(issues),0)::int AS issues,count(*) FILTER(WHERE status>=400)::int AS errors
      FROM below GROUP BY 1
    ), ranked AS (
      SELECT b.*,count(*) OVER () AS listed FROM branches b
      ORDER BY b.segment IS NULL DESC,b.pages DESC,b.segment COLLATE "C" LIMIT 200
    )
    SELECT jsonb_build_object(
      'pages',(SELECT count(*)::int FROM below),
      'affected',(SELECT count(*) FILTER(WHERE issues>0)::int FROM below),
      'issues',(SELECT coalesce(sum(issues),0)::int FROM below),
      'errors',(SELECT count(*) FILTER(WHERE status>=400)::int FROM below),
      'more',coalesce((SELECT max(listed)>200 FROM ranked),false),
      'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('segment',r.segment,'pages',r.pages,
        'affected',r.affected,'issues',r.issues,'errors',r.errors)
        ORDER BY r.segment IS NULL DESC,r.pages DESC,r.segment COLLATE "C") FROM ranked r),'[]'::jsonb)
    ) AS value`)
  const value = result.rows[0]?.value as
    | {
        pages: number
        affected: number
        issues: number
        errors: number
        more: boolean
        rows: {
          segment: string | null
          pages: number
          affected: number
          issues: number
          errors: number
        }[]
      }
    | undefined
  if (!value) return undefined
  return TreeWindow.parse({
    folder,
    pages: value.pages,
    affected: value.affected,
    issues: value.issues,
    errors: http ? value.errors : null,
    more: value.more,
    rows: value.rows.map(({ segment, errors, ...row }) => ({
      ...row,
      folder: segment === null ? null : folder + segment,
      errors: http ? errors : null,
    })),
  })
}
