import { searchPosition } from './search-position.ts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { Order, OrderConnection, OrderCounts, type OrderQuery } from '@crawlfoundry/contracts/orders'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const windowSchema = z.object({
  counts: OrderCounts,
  rows: z.array(Order).max(jobsPerPage + 1),
  agents: z.array(OrderConnection),
})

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
   SELECT operation_id,kind,status,created_at,mine,origin,terms,detail,grant_id,grant_client,grant_kind
   FROM jobs.run_entries(${s.site}::uuid)
   UNION ALL
   SELECT operation_id,kind,status,created_at,mine,origin,terms,detail,grant_id,grant_client,grant_kind
   FROM jobs.purchase_entries(${s.site}::uuid,${q.receipt ?? null}::uuid,${!!q.term})
 ), scoped AS MATERIALIZED (
   SELECT operation_id,kind,created_at,mine,origin,status,grant_id,grant_client,grant_kind,
     detail-'bundle' AS detail,
     CASE WHEN count(*) OVER (PARTITION BY detail->'bundle'->>'id')>1 AND ${q.receipt ?? null}::uuid IS NULL
       THEN (detail->'bundle'->>'id')::uuid END AS bundle,
     detail->'bundle'->>'kind' AS bundle_kind,
     concat_ws(' ',kind,detail->>'domain',detail->'report',
       CASE WHEN kind='domainSnapshot' OR detail->>'simulated'='true' THEN detail->'market' END) AS part,
     (${q.kind ?? null}::text IS NULL OR kind=${q.kind ?? null})
       AND (${q.origin ?? null}::text IS NULL OR origin=${q.origin ?? null})
       AND (${!q.mine} OR mine)
       AND ${searchPosition(
         sql`concat_ws(' ',${s.organization}::text,${s.domain}::text,
         (SELECT display_name FROM app.workspace WHERE id=${s.site}),operation_id,terms)`,
         q.term ?? '',
       )}>0 AS hit,
     (${q.agent ?? null}::text IS NULL
       OR (${q.agent ?? null}::text='person' AND grant_id IS NULL)
       OR (${q.agent ?? null}::text='connection' AND grant_id IS NOT NULL)
       OR (${q.agent ?? null}::text NOT IN ('person','connection') AND grant_id::text=${q.agent ?? null}::text)) AS by_agent
   FROM entries WHERE (${q.receipt ?? null}::uuid IS NULL OR operation_id=${q.receipt ?? null})
 ), parts AS MATERIALIZED (
   -- One click stays whole when one of its parts matches. The newest order of a part counts.
   SELECT *,bool_or(hit AND by_agent) OVER (PARTITION BY coalesce(bundle,operation_id)) AS chosen,
     row_number() OVER (PARTITION BY coalesce(bundle,operation_id),part
       ORDER BY created_at DESC,operation_id DESC)=1 AS newest
   FROM scoped
 ), listed AS (
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind
   FROM parts WHERE bundle IS NULL AND chosen
   UNION ALL
   SELECT bundle,'bundle',min(created_at),bool_or(mine),'manual',NULL::jsonb,
     CASE WHEN bool_and(status='queued') THEN 'queued'
       WHEN bool_or(status IN ('queued','checking')) THEN 'running'
       WHEN bool_or(status='unresolved') THEN 'unresolved'
       WHEN bool_and(status='completed') THEN 'completed'
       WHEN bool_or(status='completed') THEN 'partial'
       WHEN bool_and(status='cancelled') THEN 'cancelled' ELSE 'failed' END,
     NULL::uuid,NULL::text,NULL::text
   FROM parts WHERE bundle IS NOT NULL AND chosen AND newest GROUP BY bundle
 ), matched AS MATERIALIZED (
   SELECT *,CASE WHEN status IN ('blocked','failed','unresolved','acceptance_unknown','partial') THEN 1 ELSE 0 END AS priority
   FROM listed
 ), page AS (
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind,priority
   FROM matched WHERE (${q.status ?? null}::text IS NULL OR status=${q.status ?? null}) ${edge}
   ORDER BY priority ${order},created_at ${order},operation_id ${order},kind COLLATE "C" ${order}
   LIMIT ${jobsPerPage + 1}
 )
 SELECT coalesce((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) AS n FROM matched GROUP BY status) summary),'{}') counts,
 coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',grant_id,'client',app.grant_name(grant_client),'kind',grant_kind) ORDER BY grant_client,grant_kind,grant_id)
   FROM (SELECT DISTINCT ON (grant_id) grant_id,grant_client,grant_kind
     FROM scoped WHERE grant_id IS NOT NULL AND hit
     ORDER BY grant_id,created_at DESC) distinct_agents),'[]') agents,
 coalesce((SELECT jsonb_agg(
   jsonb_build_object(
     'operationId',operation_id,'kind',kind,'workspaceId',${s.site}::uuid,'status',status,'mine',mine,
     'createdAt',created_at,'origin',origin,'detail',coalesce(detail,(
       SELECT jsonb_build_object(
         'channel','bundle','name',min(p.bundle_kind),
         'domain',CASE WHEN count(DISTINCT p.detail->>'domain')=1 THEN min(p.detail->>'domain') END,
         'simulated',bool_or(p.detail->>'simulated'='true'),'priceVersion',NULL,
         'maximumCents',sum((p.detail->>'maximumCents')::bigint) FILTER (WHERE p.newest),
         'chargedCents',sum((p.detail->>'chargedCents')::bigint),
         'externalUsd',trim_scale(sum((p.detail->>'externalUsd')::numeric) FILTER (WHERE p.newest))::text,
         'actualUsd',trim_scale(sum((p.detail->>'actualUsd')::numeric))::text,
         'finishedAt',CASE WHEN page.status NOT IN ('queued','running') THEN max((p.detail->>'finishedAt')::bigint) END,
         'ordered',count(*) FILTER (WHERE p.newest),
         'delivered',count(*) FILTER (WHERE p.newest AND p.status='completed'),
         'parts',jsonb_agg(jsonb_build_object(
           'operationId',p.operation_id,'kind',p.kind,'workspaceId',${s.site}::uuid,'status',p.status,'mine',p.mine,
           'createdAt',p.created_at,'origin',p.origin,'detail',p.detail)
           ORDER BY p.created_at,p.operation_id) FILTER (WHERE p.newest))
       FROM parts p WHERE p.bundle=page.operation_id))) ||
   CASE WHEN grant_id IS NOT NULL
     THEN jsonb_build_object('agent',jsonb_build_object('id',grant_id,'client',app.grant_name(grant_client),'kind',grant_kind))
     ELSE '{}'::jsonb END
 ) FROM page),'[]') rows
 `)
  return windowSchema.parse(result.rows[0])
}
