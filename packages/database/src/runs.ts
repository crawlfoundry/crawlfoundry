import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Purchase, OrderConnection, OrderOrigin } from '@crawlfoundry/contracts/orders'
import { Run, RunState, Work, work, type RunQuery } from '@crawlfoundry/contracts/runs'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export { work }
const Row = z.object({
  id: z.uuid(),
  state: RunState,
  mine: z.boolean(),
  origin: OrderOrigin,
  createdAt: z.int(),
  agent: OrderConnection.nullable(),
  bundleId: z.uuid().nullable(),
  // Whose right decides for a program, and whether this one may stop runs there. Null for people.
  area: AgentArea.nullable(),
  runnable: z.boolean().nullable(),
  // Whether the amounts of the supplier are for whoever asks.
  supplier: z.boolean(),
  progress: z.object({ checked: z.int(), planned: z.int() }).nullable(),
  second: Run.shape.second,
  // Of the kinds below. The others carry it in their detail.
  supplierUsd: Run.shape.cost.shape.supplierUsd,
  entry: z.union([Work, Purchase]),
})
export type RunRow = z.infer<typeof Row>
export type WorkEntry = z.infer<typeof Work>
export type RunFilter = Omit<z.output<typeof RunQuery>, 'cursor' | 'limit'> & {
  id?: string
  before?: { at: number; id: string }
  // Only runs that ended in this time, oldest end first. The key is that of the cursor.
  ended?: { after: number; id: string; until: number }
  size: number
}

const columns = sql`operation_id,kind,status,created_at,mine,origin,terms,detail,grant_id,grant_client,grant_kind`
type Selection = Pick<RunFilter, 'from' | 'to' | 'kinds'> & {
  ids?: SQL
  brief?: boolean
  briefRuns?: boolean
  open?: boolean
}
export function entries(
  scope: Scope | { org: string },
  id: string | null,
  search: boolean,
  selection: Selection,
) {
  const site = 'site' in scope ? scope.site : null
  const { kinds, from, to, ids, brief, open } = selection
  const selectionArgs = sql`${ids ?? sql.param(id ? [id] : null)}::uuid[],${sql.param(kinds ?? null)}::text[],
    ${from ?? 0}::bigint,${to ?? null}::bigint,${!!open}`
  const filter = sql`${selectionArgs},${!!brief}`
  const sources: SQL[] = []
  const include = (...names: string[]) => !kinds || kinds.some((kind) => names.includes(kind))
  if (site) {
    if (include('audit', 'visibility'))
      sources.push(
        sql`jobs.run_entries(${site}::uuid,${selectionArgs},${!!brief || !!selection.briefRuns})`,
      )
    if (
      include(
        'metrics',
        'serp',
        'tracking',
        'domainSnapshot',
        'marketLinks',
        'companyBrief',
        'reviewAnswer',
        'websiteAnalysis',
        'answerLab',
        'studyWording',
        'contentComparison',
        'localVolume',
      )
    )
      sources.push(sql`jobs.purchase_entries(${site}::uuid,${id}::uuid,${search},${filter})`)
    if (include('area', 'agent', 'discovery'))
      sources.push(sql`jobs.work_entries(${site}::uuid,${filter})`)
    if (include('linkCheck')) sources.push(sql`jobs.link_check_entries(${site}::uuid,${filter})`)
  }
  if (!site || include('domainCheck'))
    sources.push(sql`jobs.check_entries(${scope.org}::uuid,${site}::uuid,${filter})`)
  return sql.join(
    sources.map((source) => sql`SELECT ${columns} FROM ${source}`),
    sql` UNION ALL `,
  )
}
const endedAt = sql`(detail->>'finishedAt')::bigint`
// Their supplier's bill is read for the rows of the page only.
const billed = [...work, 'visibility'] as const
// One website of a bound scope, or the checks of an organization that belong to none.
// Every projection enforces its own module and receipt permissions. A connection sees only
// the areas it may read, and nothing that belongs to no website.
export async function list(tx: Tx, scope: Scope | { org: string }, f: RunFilter) {
  const site = 'site' in scope ? scope.site : null
  // Audit and visibility searches use terms. Only schedule and end filters need their details.
  const briefRuns =
    !!site &&
    !!f.q &&
    !f.agentId &&
    !f.scheduleId &&
    !f.ended &&
    (!f.kinds || f.kinds.some((k) => k === 'audit' || k === 'visibility'))
  const source = entries(scope, f.id ?? null, f.q !== undefined, {
    ...f,
    briefRuns,
    ...(f.agentId && { kinds: ['agent'] }),
    ...(f.before && { to: Math.min(f.to ?? Infinity, f.before.at + 1) }),
  })
  const text = (value: string | undefined) => sql`${value ?? null}::text`
  const order = f.ended ? sql`${endedAt},operation_id` : sql`created_at DESC,operation_id DESC`
  const { after = null, until = null, id: last = null } = f.ended ?? {}
  const list = (values: readonly string[] | undefined) => sql`${sql.param(values ?? null)}::text[]`
  // Compare the recorded grant with the live customer grant, never a caller-supplied ID.
  const own = f.ownConnection
    ? sql`AND grant_id=(SELECT app.caller_grant() WHERE app.grant_allows(${site}::uuid,'sites','read'))`
    : sql``
  const page = briefRuns
    ? sql`SELECT p.operation_id,p.kind,p.status,p.created_at,p.mine,p.origin,p.grant_id,p.grant_client,
          p.grant_kind,p.state,p.area,p.running,coalesce(r.detail,p.detail) AS detail
        FROM picked p LEFT JOIN (${entries(scope, null, false, {
          kinds: ['audit', 'visibility'],
          ids: sql`ARRAY(SELECT operation_id FROM picked WHERE kind IN ('audit','visibility'))`,
        })}) r USING (operation_id,kind)`
    : sql`SELECT * FROM picked`
  const result = await tx.execute(sql`
 WITH reach AS MATERIALIZED (SELECT app.granted_areas(${site}::uuid,'read') AS shown,app.granted_areas(${site}::uuid,'run') AS running),
 entries AS (SELECT e.*,jobs.run_state(e.status) AS state,jobs.run_area(e.kind,e.detail->>'step') AS area,r.shown,r.running
   FROM (${source}) e CROSS JOIN reach r), picked AS (
   SELECT * FROM entries WHERE (shown IS NULL OR area=ANY(shown)) AND (${f.id ?? null}::uuid IS NULL OR operation_id=${f.id ?? null}::uuid)
     ${own}
     AND (${text(f.agentId)} IS NULL OR (kind='agent' AND detail->>'agentId'=lower(${text(f.agentId)})))
     AND (${list(f.kinds)} IS NULL OR kind=ANY(${list(f.kinds)}))
     AND (${list(f.states)} IS NULL OR state=ANY(${list(f.states)}))
     AND (${text(f.origin)} IS NULL OR origin=${text(f.origin)})
     AND (${text(f.scheduleId)} IS NULL OR ${text(f.scheduleId)} IN (detail->>'scheduleId',detail->>'campaignId',detail->>'seriesId'))
     AND (${f.mine ?? null}::boolean IS NULL OR mine=${f.mine ?? null}::boolean)
     AND (${text(f.q)} IS NULL OR ${searchPosition(sql`concat_ws(' ',terms,detail->>'subject')`, text(f.q))}>0)
     AND (${after}::bigint IS NULL OR (state NOT IN ('queued','running') AND ${endedAt}>=${after}::bigint AND ${endedAt}<${until}::bigint
       AND (${endedAt},operation_id::text COLLATE "C")>(${after}::bigint,${last}::text)))
     AND created_at>=coalesce(${f.from ?? null}::bigint,0) AND (${f.to ?? null}::bigint IS NULL OR created_at<${f.to ?? null}::bigint)
     AND (${f.before?.at ?? null}::bigint IS NULL OR (created_at,operation_id)<(${f.before?.at ?? null}::bigint,${f.before?.id ?? null}::uuid))
   ORDER BY ${order} LIMIT ${f.size}
 ), page AS (${page})
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',operation_id,'state',state,'mine',mine,'origin',origin,'createdAt',created_at,
   'agent',CASE WHEN grant_id IS NOT NULL THEN jsonb_build_object('id',grant_id,'client',app.grant_name(grant_client),'kind',grant_kind) END,
   'bundleId',detail->'bundle'->>'id','supplier',billing.supplier_shown(operation_id),'area',area,'runnable',area=ANY(running),
   'progress',CASE WHEN kind='audit' AND state='running' THEN jobs.crawl_progress(${site}::uuid,operation_id) END,
   'second',CASE WHEN kind IN ('serp','tracking') THEN jobs.second_run(${site}::uuid,operation_id) END,
   'supplierUsd',CASE WHEN kind=ANY(${list(billed)}) THEN jobs.run_supplier_usd(${scope.org}::uuid,${site}::uuid,kind,operation_id) END,
   'entry',CASE WHEN kind=ANY(${sql.param([...work])}::text[]) THEN jsonb_build_object('kind',kind,'detail',detail)
     ELSE jsonb_build_object('operationId',operation_id,'kind',kind,'workspaceId',${site}::uuid,'status',status,'mine',mine,
       'createdAt',created_at,'origin',origin,'detail',detail-'bundle') END)
   ORDER BY ${order}),'[]') AS rows FROM page`)
  return z.array(Row).parse(result.rows[0]?.rows)
}
// A person of the organization, or a connection to it.
export const member = async (tx: Tx, org: string) =>
  (
    await tx.execute(
      sql`SELECT app.org_info(${org}::uuid) IS NOT NULL OR app.grant_opens_team(${org}::uuid,NULL) AS value`,
    )
  ).rows[0]?.value === true
// May this person, or a connection with the right to run, stop what others started?
export const manager = async (tx: Tx, org: string) =>
  (await tx.execute(sql`SELECT app.cancel_manager(${org}::uuid) AS value`)).rows[0]?.value === true

export async function stopCheck(tx: Tx, team: string, number: number, run: string) {
  const result = await tx.execute(sql`SELECT jobs.stop_check_run(${team},${number},${run}) AS value`)
  return z.boolean().nullable().parse(result.rows[0]?.value)
}

const Stopped = z.enum(['ok', 'ended', 'already_sent', 'forbidden', 'not_found'])
const functions = {
  visibility: sql`jobs.cancel_visibility_batch`,
  area: sql`jobs.cancel_area_run`,
  agent: sql`jobs.cancel_agent_run`,
}
export type StoppableWork = keyof typeof functions
export const cancel = async (tx: Tx, s: Scope, kind: StoppableWork, id: string) =>
  Stopped.parse(
    (await tx.execute(sql`SELECT ${functions[kind]}(${s.site}::uuid,${id}::uuid) AS value`)).rows[0]
      ?.value,
  )
