import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { Order, OrderCounts, type OrderQuery } from '@crawlfoundry/contracts/orders'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const windowSchema = z.object({ counts: OrderCounts, rows: z.array(Order).max(jobsPerPage + 1) })

// The two SQL projections enforce their own module and receipt permissions.
// Apply the same predicates before counting and paging, keeping at most one
// page plus a lookahead from each workspace in application memory.
export async function orderWindow(tx: Tx, s: Scope, q: OrderQuery) {
  const [direction, priority, created, id, kind, workspace] = q.cursor?.split('.') ?? []
  const before = direction === 'before'
  const order = before ? sql`asc` : sql`desc`
  const compare = before ? sql`>` : sql`<`
  const edge = q.cursor
    ? sql`AND (priority,created_at,operation_id,kind COLLATE "C",${s.site}::uuid)
  ${compare} (${priority}::int,${created}::bigint,${id}::uuid,${kind}::text,${workspace}::uuid)`
    : sql``
  const result = await tx.execute(sql`
 WITH entries AS (
   SELECT * FROM jobs.run_entries(${s.site}::uuid)
   UNION ALL SELECT * FROM jobs.purchase_entries(${s.site}::uuid,${q.receipt ?? null}::uuid,${!!q.term})
 ), matched AS MATERIALIZED (
   SELECT operation_id,kind,created_at,mine,origin,detail,
     status,
     CASE WHEN status IN ('blocked','failed','unresolved','acceptance_unknown','partial') THEN 1 ELSE 0 END AS priority
   FROM entries
   WHERE (${q.receipt ?? null}::uuid IS NULL OR operation_id=${q.receipt ?? null})
     AND (${q.kind ?? null}::text IS NULL OR kind=${q.kind ?? null})
     AND (${q.origin ?? null}::text IS NULL OR origin=${q.origin ?? null})
     AND (${!q.mine} OR mine)
     AND strpos(lower(concat_ws(' ',${s.organization}::text,${s.domain}::text,
       (SELECT display_name FROM app.workspace WHERE id=${s.site}),operation_id,terms)),lower(${q.term ?? ''}::text))>0
 ), page AS (
   SELECT * FROM matched WHERE (${q.status ?? null}::text IS NULL OR status=${q.status ?? null}) ${edge}
   ORDER BY priority ${order},created_at ${order},operation_id ${order},kind COLLATE "C" ${order}
   LIMIT ${jobsPerPage + 1}
 )
 SELECT coalesce((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) AS n FROM matched GROUP BY status) summary),'{}') counts,
 coalesce((SELECT jsonb_agg(jsonb_build_object(
   'operationId',operation_id,'kind',kind,'workspaceId',${s.site}::uuid,'status',status,'mine',mine,
   'createdAt',created_at,'origin',origin,'detail',detail)) FROM page),'[]') rows
 `)
  return windowSchema.parse(result.rows[0])
}
