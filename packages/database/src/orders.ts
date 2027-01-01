import { searchPosition } from './search-position.ts'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { entries } from './runs.ts'
import { RunKind, work } from '@crawlfoundry/contracts/runs'
import {
  Order,
  OwnAgent,
  OrderConnection,
  OrderCounts,
  OrderStatus,
  orderServices,
  WebsiteStates,
  type StatesQuery,
  type OrderQuery,
} from '@crawlfoundry/contracts/orders'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const windowSchema = z.object({
  counts: OrderCounts,
  rows: z.array(Order).max(jobsPerPage + 1),
  agents: z.array(OrderConnection),
  own_agents: z.array(OwnAgent),
})

type Place = Scope | { org: string; organization: string }
const services = JSON.stringify(orderServices)

function kindsOf(q: OrderQuery) {
  if (q.kind) return [q.kind]
  if (q.agentState || q.agent?.startsWith('agent:')) return ['agent' as const]
  if (q.service) return RunKind.options.filter((kind) => orderServices[kind] === q.service)
  return undefined
}

function orderSearch(s: Place, term: string) {
  const place = sql`concat_ws(' ',${s.organization}::text,${'domain' in s ? s.domain : null}::text,
    (SELECT display_name FROM app.workspace WHERE id=${'site' in s ? s.site : null}))`
  // Only a phrase can span the spaces between fields.
  if (term.includes(' '))
    return sql`${searchPosition(sql`concat_ws(' ',${place},operation_id,terms,detail->>'subject')`, term)}>0`
  return sql`((SELECT ${searchPosition(place, term)}>0)
    OR ${searchPosition(sql`terms`, term)}>0
    OR ${searchPosition(sql`operation_id::text`, term)}>0
    OR ${searchPosition(sql`detail->>'subject'`, term)}>0)`
}

// Only actual bundles need the two windows. Count and page the resulting rows.
function listed(s: Place | null, q: OrderQuery, batch?: SQL) {
  const kinds = kindsOf(q)
  const open = !!q.state && q.state !== 'completed' && q.state !== 'cancelled'
  const source = !s
    ? batch!
    : open && q.service && !q.term && !q.receipt
      ? serviceEntries(s, q)
      : entries(s, q.receipt ?? null, !!q.term, {
          ...q,
          ...(kinds && { kinds }),
          open,
          brief: !q.receipt,
        })
  const search = s && q.term ? orderSearch(s, q.term) : sql`true`
  return sql`
 WITH entries AS (${source}),
 scoped AS MATERIALIZED (
   SELECT operation_id,kind,created_at,mine,origin,status,grant_id,grant_client,grant_kind,
     detail-'bundle' AS detail,
     CASE WHEN ${q.receipt ?? null}::uuid IS NULL THEN (detail->'bundle'->>'id')::uuid END AS bundle,
     detail->'bundle'->>'kind' AS bundle_kind,
     (${q.kind ?? null}::text IS NULL OR kind=${q.kind ?? null})
       AND (${q.origin ?? null}::text IS NULL OR origin=${q.origin ?? null})
       AND (${!q.mine} OR mine)
       AND ${search} AS hit,
     (${q.agent ?? null}::text IS NULL
       OR (${q.agent ?? null}::text='person' AND grant_id IS NULL AND kind<>'agent')
       OR (${q.agent ?? null}::text='connection' AND grant_id IS NOT NULL)
       OR (kind='agent' AND 'agent:'||(detail->>'agentId')=lower(${q.agent ?? null}::text))
       OR grant_id::text=lower(${q.agent ?? null}::text)) AS by_agent
   FROM entries WHERE (${q.receipt ?? null}::uuid IS NULL OR operation_id=${q.receipt ?? null})
 ), parts AS MATERIALIZED (
   SELECT *,count(*) OVER (PARTITION BY bundle) AS size,
     bool_or(hit AND by_agent) OVER (PARTITION BY bundle) AS chosen,
     row_number() OVER (PARTITION BY bundle,kind,detail->>'domain',detail->'report',
       CASE WHEN kind='domainSnapshot' OR detail->>'simulated'='true' THEN detail->'market' END
       ORDER BY created_at DESC,operation_id DESC)=1 AS newest
   FROM scoped WHERE bundle IS NOT NULL
 ), listed AS (
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind,kind AS source
   FROM scoped WHERE bundle IS NULL AND hit AND by_agent
   UNION ALL
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind,kind
   FROM parts WHERE size=1 AND chosen
   UNION ALL
   SELECT bundle,'bundle',min(created_at),bool_or(mine),'manual',NULL::jsonb,
     CASE WHEN bool_and(status='queued') THEN 'queued'
       WHEN bool_or(status IN ('queued','checking')) THEN 'running'
       WHEN bool_or(status='unresolved') THEN 'unresolved'
       WHEN bool_and(status='completed') THEN 'completed'
       WHEN bool_or(status='completed') THEN 'partial'
       WHEN bool_and(status='cancelled') THEN 'cancelled' ELSE 'failed' END,
     NULL::uuid,NULL::text,NULL::text,min(kind)
   FROM parts WHERE size>1 AND chosen AND newest GROUP BY bundle
 ), classified AS (
   SELECT *,jobs.run_state(status) AS state,${services}::jsonb->>source AS service,
     CASE WHEN kind='agent' THEN CASE
       WHEN status IN ('queued','running') THEN 'running'
       WHEN detail->>'awaiting'='true' THEN 'waiting'
       WHEN status='completed' THEN 'completed' END END AS agent_state
   FROM listed
   WHERE (created_at>=${q.from ?? 0}::bigint OR (${!s} AND kind='agent'))
     AND (${q.to ?? null}::bigint IS NULL OR created_at<${q.to ?? null}::bigint)
 )`
}

// The projections have already removed purchases and costs this actor may not see.
// An unrelated success must never close a failure on the same website.
const pageEntries = sql`
  WITH attempts AS MATERIALIZED (
    SELECT e.*,CASE
      WHEN kind='audit' AND crawl IS NOT NULL THEN jsonb_build_array(kind,crawl,origin)
      WHEN kind='metrics' AND (p.data->'metrics') ? operation_id::text THEN
        jsonb_build_array(kind,p.data->'metrics'->(operation_id::text),detail->'simulated')
      WHEN kind='linkCheck' AND detail->>'subject' IS NOT NULL THEN jsonb_build_array(kind,detail->'subject')
      WHEN kind IN ('marketLinks','domainSnapshot') THEN jsonb_build_array(kind,detail->'domain',
        detail->'report',CASE WHEN kind='domainSnapshot' OR detail->>'simulated'='true' THEN detail->'market' END)
      WHEN kind='visibility' AND detail->>'promptId' IS NOT NULL THEN
        jsonb_build_array(kind,detail->'promptId',detail->'model')
      WHEN detail->>'scheduleId' IS NOT NULL THEN jsonb_build_array(kind,detail->'scheduleId')
      WHEN kind='agent' AND detail->>'taskId' IS NOT NULL THEN
        jsonb_build_array(kind,detail->'agentId',detail->'taskId')
      WHEN kind='domainCheck' AND detail->>'number' IS NOT NULL THEN jsonb_build_array(kind,detail->'number')
    END AS retry_key
    FROM jsonb_to_recordset(p.data->'entries') AS e(operation_id uuid,kind text,status text,
      created_at bigint,mine boolean,origin text,detail jsonb,grant_id uuid,grant_client text,grant_kind text,crawl jsonb)
  ), marked AS (
    SELECT *,max(created_at) FILTER(WHERE status='completed') OVER (PARTITION BY retry_key) AS succeeded
    FROM attempts
  )
  SELECT * FROM marked WHERE jobs.run_state(status)<>'failed' OR (
    (retry_key IS NULL OR succeeded IS NULL OR succeeded<=created_at)
    AND (kind NOT IN ('serp','tracking') OR p.data->'gaps' ? operation_id::text)
  )`

// Use the very same retry and bundle selection when opening a service cell.
function serviceEntries(s: Place, q: OrderQuery) {
  const scope = 'site' in s ? s : undefined
  return sql`SELECT e.* FROM (SELECT app.dashboard_inputs(
    ${scope?.site ?? null}::uuid,${s.org}::uuid,${scope?.actor ?? null},${scope?.stamp ?? null},NULL::text[],
    ${q.from ?? 0}::bigint,${q.to ?? null}::bigint,false) AS data WHERE app.channel()='app') p
    CROSS JOIN LATERAL (${pageEntries}) e`
}

export async function openStates(tx: Tx, places: Place[], q: StatesQuery) {
  const page = places.map((s) =>
    'site' in s
      ? { site: s.site, org: s.org, actor: s.actor, stamp: s.stamp, targets: marketNames(s.domain) }
      : { org: s.org },
  )
  const result = await tx.execute(sql`
    WITH input AS MATERIALIZED (
      SELECT i.site,i.org,app.dashboard_inputs(i.site,i.org,i.actor,i.stamp,i.targets,
        ${q.from ?? 0}::bigint,${q.to ?? null}::bigint,${!!q.figures},${!!q.currentAgents}) AS data
      FROM jsonb_to_recordset(${JSON.stringify(page)}::jsonb) i(site uuid,org uuid,actor text,stamp text,targets text[])
      WHERE app.channel()='app'
    )
    SELECT p.site,p.org,p.data-'entries'-'gaps'-'metrics' AS facts,cells.summary,cells.cost
    FROM input p CROSS JOIN LATERAL (
      ${listed(null, q, pageEntries)}, totals AS (
        SELECT service,CASE WHEN created_at>=${q.from ?? 0}::bigint THEN state END AS state,
          agent_state,count(*) AS n FROM classified
        WHERE state NOT IN ('completed','cancelled') OR agent_state IS NOT NULL
        GROUP BY 1,2,3
      )
      SELECT jsonb_build_object('states',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'workspaceId',p.site,'organizationId',p.org,'service',service,'state',state,'count',n)) FROM (
          SELECT service,state,sum(n) n FROM totals WHERE state NOT IN ('completed','cancelled')
          GROUP BY service,state ORDER BY service,state
        ) cells),'[]'),
        'agents',jsonb_build_object('running',coalesce(sum(n) FILTER (WHERE agent_state='running'),0),
          'waiting',coalesce(sum(n) FILTER (WHERE agent_state='waiting'),0),
          'completed',coalesce(sum(n) FILTER (WHERE agent_state='completed'),0))) AS summary,
        -- A paid run that failed still counts, also once a later one of its task has succeeded.
        (SELECT sum((e->'detail'->>'chargedCents')::bigint) FROM jsonb_array_elements(p.data->'entries') e
         WHERE e->>'kind'='agent' AND (e->>'created_at')::bigint>=${q.from ?? 0}::bigint) AS cost
      FROM totals
    ) cells`)
  return result.rows.map((row) => ({
    site: WorkspaceId.nullable().parse(row.site),
    summary: WebsiteStates.parse(row.summary),
    facts: row.facts,
    cost: z.coerce.number().int().nonnegative().nullable().parse(row.cost),
  }))
}

export async function orderWindow(tx: Tx, s: Place, q: OrderQuery) {
  const site = 'site' in s ? s.site : null
  const [direction, priority, created, id, kind, workspace] = q.cursor?.split('.') ?? []
  const before = direction === 'before'
  const order = before ? sql`asc` : sql`desc`
  const compare = before ? sql`>` : sql`<`
  const kinds = kindsOf(q)
  // Classify each possible status once per filter, not once per matching order.
  const state = q.state
    ? sql`status=ANY(ARRAY(SELECT value FROM unnest(${sql.param(OrderStatus.options)}::text[]) value
        WHERE jobs.run_state(value)=${q.state}))`
    : sql`true`
  const receipts = entries(s, null, false, {
    ...(kinds && { kinds }),
    ids: sql`ARRAY(SELECT operation_id FROM selected WHERE (detail IS NULL AND kind<>'bundle') OR kind='agent')`,
  })
  const edge = q.cursor
    ? sql`AND (priority,created_at,operation_id,kind COLLATE "C",${site ?? s.org}::uuid)
  ${compare} (${priority}::int,${created}::bigint,${id}::uuid,${kind}::text,${workspace}::uuid)`
    : sql``
  const result = await tx.execute(sql`
 ${listed(s, q)}, matched AS NOT MATERIALIZED (
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind,
     CASE WHEN status IN ('blocked','failed','unresolved','acceptance_unknown','partial') THEN 1 ELSE 0 END AS priority
   FROM classified
   WHERE (${q.service ?? null}::text IS NULL OR service=${q.service ?? null})
     AND ${state}
     AND (${q.agentState ?? null}::text IS NULL OR agent_state=${q.agentState ?? null})
 ), selected AS MATERIALIZED (
   SELECT operation_id,kind,created_at,mine,origin,detail,status,grant_id,grant_client,grant_kind,priority
   FROM matched WHERE (${q.status ?? null}::text IS NULL OR status=${q.status ?? null}) ${edge}
   ORDER BY priority ${order},created_at ${order},operation_id ${order},kind COLLATE "C" ${order}
   LIMIT ${jobsPerPage + 1}
 ), page AS (
   SELECT p.operation_id,p.kind,p.created_at,p.mine,p.origin,coalesce(r.detail-'bundle',p.detail) AS detail,
     p.status,p.grant_id,p.grant_client,p.grant_kind,p.priority,jobs.run_state(p.status) AS state
   FROM selected p LEFT JOIN (${receipts}) r USING (operation_id,kind)
   ORDER BY p.priority ${order},p.created_at ${order},p.operation_id ${order},p.kind COLLATE "C" ${order}
 )
 SELECT coalesce((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) AS n FROM matched GROUP BY status) summary),'{}') counts,
 coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',grant_id,'client',app.grant_name(grant_client),'kind',grant_kind) ORDER BY grant_client,grant_kind,grant_id)
   FROM (SELECT DISTINCT ON (grant_id) grant_id,grant_client,grant_kind
     FROM scoped WHERE grant_id IS NOT NULL AND hit
     ORDER BY grant_id,created_at DESC) distinct_agents),'[]') agents,
 coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id)
   FROM (SELECT DISTINCT detail->>'agentId' AS id,detail->>'subject' AS name
     FROM scoped WHERE kind='agent' AND hit AND detail->>'agentId' IS NOT NULL) available),'[]') own_agents,
 coalesce((SELECT jsonb_agg(
   jsonb_build_object(
     'operationId',operation_id,'kind',kind,'workspaceId',${site}::uuid,'organizationId',${s.org}::uuid,'state',state,'status',status,'mine',mine,
     'createdAt',created_at,'origin',origin,'detail',coalesce(CASE WHEN kind=ANY(${sql.param([...work])}::text[]) THEN detail||'{"channel":"work"}'::jsonb ELSE detail END,(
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
           'operationId',p.operation_id,'kind',p.kind,'workspaceId',${site}::uuid,'status',p.status,'mine',p.mine,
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
