import type { AssetCoverage } from '@crawlfoundry/contracts/audit-stats'
import { searchPosition } from './search-position.ts'
import { and, asc, desc, eq, sql, type SQLWrapper } from 'drizzle-orm'
import type { AuditId, OperationId, PackageId } from '@crawlfoundry/contracts/access'
import {
  SiteIndicators,
  jobsPerPage,
  ownedPageLimit,
  type JobQuery,
  type AuditSummary,
  type Operation,
} from '@crawlfoundry/contracts/audit'
import { defaultPageLimit, type RunRetention } from '@crawlfoundry/contracts/audit'
import { results as a, operations as j, pages, urls, workspaces } from './schema.ts'
import type { Tx } from './connection.ts'
import { site, type Scope } from './access.ts'
import { Modules, OverviewAreas } from '@crawlfoundry/contracts/modules'
import { StorageError } from './connection.ts'
import { ComputeRates } from './admission.ts'

// Project only counts and depth from manual selection rules. Never return the
// operator's excluded paths or raw job inputs on a dashboard or in a report.
// Whether page details of the run are still stored. The one expression behind
// RunInfo.details, RunSnapshot.available and RunPoint.details. Columns of the
// outer row are qualified, since drizzle renders bare names inside subqueries.
export const hasDetails = sql<boolean>`exists(select from ${pages} p
  where p.workspace_id=${a}.workspace_id and p.audit_id=${a}.id)`
// full, reduced (pages and link metrics without single links) or none
// (audit_retention_tiers.sql). Link lists and comparisons need full.
export const retention = sql<RunRetention>`coalesce(data.link_retention(${a}.workspace_id,${a}.id),'none')`
type CaptureInfo = Pick<
  AuditSummary,
  'publicHttps' | 'renderFallback' | 'crawlLimits' | 'interrupted' | 'extent' | 'render' | 'device'
>
// The reach of a run with a request log (audit_crawl_log.sql) for CrawlExtent.
// Evaluated inside captureInfo, where `jobs` is the publishing job. Without a
// value the key is dropped by jsonb_strip_nulls.
const extent = sql`case when ${a}.crawl_mode is not null then jsonb_build_object(
  'pageLimit',${a.pageLimit},
  'pagesChecked',${a.pagesChecked},
  'end',case
    when ${a.interrupted} then jsonb_build_object('code','interrupted')
    when ${a}.crawl_stop='limit' then jsonb_build_object('code','page_limit','value',${a.pageLimit})
    when ${a}.crawl_stop='time' then jsonb_build_object('code','time_limit')
    when ${a}.crawl_stop='throttled' then jsonb_build_object('code','rate_limited','value',${a}.crawl_throttled)
    when ${a}.crawl_stop='unreachable' then jsonb_build_object('code','unreachable')
    when ${a}.crawl_stop='skipped' then jsonb_build_object('code','pages_skipped','value',nullif(${a}.crawl_blocked,0))
    else jsonb_build_object('code','site_complete','value',${a.pagesChecked}) end,
  'linkMetrics',case when ${a.coverage}='complete' and not ${a.interrupted} and ${a}.crawl_mode='links'
    and not jobs.input ?| array['scope','urls'] then 'assessable' else 'not_assessable' end
) end`
// A saved interim result exists only for a confirmed free public HTML audit.
// Report it only as partial and never derive it from an unapproved job.
// Summaries, overviews and the run history all read this one projection.
export const captureInfo = sql<CaptureInfo | null>`case when ${a.source} in ('http','rendered') then (
  select jsonb_strip_nulls(jsonb_build_object(
    'publicHttps',true,
    'renderFallback',case when ${a.source}='http' and jobs.input ? 'render' then true end,
    'crawlLimits',case when jobs.input ? 'scope' then jsonb_build_object(
      'maxDepth',jobs.input#>'{scope,maxDepth}',
      'included',coalesce(jsonb_array_length(jobs.input#>'{scope,include}'),0),
      'excluded',coalesce(jsonb_array_length(jobs.input#>'{scope,exclude}'),0)
    ) end,
    'interrupted',case when ${a.source}='http' and ${a.coverage}='partial' and ${a.interrupted}
      and jobs.input->>'mode'='http' and jobs.https_approval_id is null and jobs.price=0
      and not jobs.input ?| array['render','packageId'] then true end,
    'extent',${extent},
    'render',${a}.render,
    'device',${a}.device
  )) from ${j} jobs where jobs.workspace_id=${a}.workspace_id and jobs.result_id=${a}.id
    and jobs.public_https_approval_id is not null
) end`
export function withOrigin<T extends { captureInfo: CaptureInfo | null }>({ captureInfo, ...row }: T) {
  const flags: CaptureInfo = captureInfo ?? {}
  return { ...row, ...flags }
}
const summaryColumns = {
  auditId: a.id,
  workspaceId: a.workspaceId,
  domain: a.domain,
  revision: a.revision,
  source: a.source,
  captureInfo,
  checkedAt: a.checkedAt,
  pageLimit: a.pageLimit,
  pagesChecked: a.pagesChecked,
  findingCount: a.findingCount,
  warningCount: a.warningCount,
  coverage: a.coverage,
  nextAction: a.nextAction,
}
export async function summary(tx: Tx, s: Scope, auditId?: AuditId) {
  const [row] = await tx
    .select(summaryColumns)
    .from(a)
    .where(and(eq(a.workspaceId, s.site), auditId ? eq(a.id, auditId) : undefined))
    .orderBy(sql`${desc(a.checkedAt)} NULLS LAST`, sql`${desc(a.revision)} NULLS LAST`)
    .limit(1)
  return row && (withOrigin(row) satisfies AuditSummary)
}
// Only local paths from the current run. An export cannot prove reachability.
export async function knownPaths(tx: Tx, s: Scope, terms?: string[]) {
  // Row security alone makes a missing audit grant look like an empty run.
  const { rows: access } = await tx.execute(
    sql`SELECT app.channel()='app' OR app.grant_allows(${s.site},'audit','read') AS allowed`,
  )
  if (access[0]?.allowed !== true) throw new StorageError('forbidden')
  if (terms?.length === 0) return []
  const run = await summary(tx, s)
  if (!run || run.domain !== s.domain || run.source === 'sample') return []
  if (!terms && run.source === 'export') return []
  const encoded = terms?.map((term) => encodeURIComponent(term).toLowerCase())
  const patterns = encoded?.map((term) => '%' + term + '%')
  // Split at punctuation and escaped ASCII separators, keeping encoded UTF-8 words intact.
  const rank = encoded
    ? [
        desc(sql`(select count(distinct word)
        from regexp_split_to_table(lower(${urls.path}), '%[0-7][0-9a-f]|[^[:alnum:]%]+') as parts(word)
        where word = any(${sql.param(encoded)}::text[]))`),
      ]
    : []
  const rows = await tx
    .select({ path: urls.path, origin: workspaces.origin })
    .from(pages)
    .innerJoin(urls, and(eq(urls.workspaceId, pages.workspaceId), eq(urls.id, pages.urlId)))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .where(
      and(
        eq(pages.workspaceId, s.site),
        eq(pages.auditId, run.auditId),
        eq(urls.host, 0),
        terms ? sql`${urls.path} ILIKE ANY(${sql.param(patterns)}::text[])` : eq(pages.status, 200),
      ),
    )
    .orderBy(...rank, asc(pages.ordinal))
    .limit(terms ? 500 : ownedPageLimit)
  return rows.map(({ path, origin }) => (origin ?? 'https://' + s.domain) + path)
}

export async function runIndex(
  tx: Tx,
  s: Scope,
  auditId?: AuditId,
  coverage?: AuditSummary['coverage'],
) {
  const rows = await tx
    .select({
      summary: summaryColumns,
      // A received export is readable without its original payer's job.
      operationId: sql<OperationId | null>`(select jobs.id from ${j} jobs
        where jobs.workspace_id=${a}.workspace_id and jobs.result_id=${a}.id and jobs.status='completed')`,
      ruleVersion: a.ruleVersion,
      assets: sql<AssetCoverage | null>`"data"."audit"."stats"->'assets'`,
      normalization: a.normalization,
      expiresAt: sql<number>`data.expiry(${a.checkedAt})`.mapWith(Number),
      // Only a scoped digest is needed for filtered audit trends. Do not
      // return it in RunInfo or expose the underlying selection.
      selection: sql<string | null>`case when ${a.source}='export' and ${a.coverage}='partial'
         then data.export_selection(${a.workspaceId},${a.id}) end`,
      available: hasDetails,
      retention,
    })
    .from(a)
    .where(
      and(
        eq(a.workspaceId, s.site),
        auditId ? eq(a.id, auditId) : undefined,
        coverage ? eq(a.coverage, coverage) : undefined,
      ),
    )
    .orderBy(sql`${desc(a.checkedAt)} NULLS LAST`, sql`${desc(a.revision)} NULLS LAST`)
    .limit(auditId ? 1 : 4)
  return rows.map(({ summary, ...row }) => ({ ...row, summary: withOrigin(summary) }))
}
const jobColumns = {
  operationId: j.id,
  packageId: sql<PackageId | null>`${j.input}->>'packageId'`,
  workspaceId: j.workspaceId,
  status: j.status,
  // The initiator in its session or a manager of the organization (paid_cancel.sql).
  canCancel: sql<boolean>`${j.status} in ('queued','running','acceptance_unknown')
    and ${j.cancelRequestedAt} is null and app.config('credential')::jsonb->>'kind'='session'
    and ((${j.actor}=app.config('actor') and ${j.accessRevision}=app.config('stamp'))
      or app.cancel_manager(${j.organizationId}))`,
  cancelRequested: sql<boolean>`${j.cancelRequestedAt} is not null`,
  // A free run surely charged nothing. A priced crawl charged what it checked. A
  // flat priced run's charge is in the orders list.
  chargedCents: sql<
    number | null
  >`case when ${j.status} in ('completed','blocked','unresolved','failed','cancelled')
    then case when ${j.computeLabUrls} is not null then billing.audit_capture(${j.id})
    else coalesce(${j.computeCharged},case when ${j.price}=0 and ${j.computeVersion} is null then 0 end) end end`,
  retryCents: sql<number | null>`case when ${j.status} in ('blocked','unresolved','failed','cancelled')
    then ${j.price}+coalesce(${j.computeMaximum},0) end`,
  crawlCharge: sql<Operation['crawlCharge']>`case when ${j.computeVersion} is not null then
    (case when ${j.computeLabUrls} is not null then '{"combined":true}'::jsonb else '{}'::jsonb end)
    || jsonb_build_object('priceVersion',${j.computeVersion},
    'maximumCents',${j.computeMaximum},'chargedCents',${j.computeCharged},'pages',${j.computePages},
    'renderedPages',${j.computeRendered},'lighthouse',case when ${j.computeLab}>0
      then coalesce(billing.lab_charge_of(${j.id}),json_build_object('maximumCents',${j.computeLab},
        'chargedCents',null,'urls',null,'reserved',${j.computeLabUrls} is not null and ${j.status} in ('queued','running','acceptance_unknown'),
        'skipped',billing.lab_skipped(${j.id}))::jsonb) end) end`,
  createdAt: j.createdAt,
  // Counts of a running confirmed public crawl. Null for every other job.
  progress: sql<
    Operation['progress']
  >`case when ${j.status}='running' and ${j.publicHttpsApprovalId} is not null
    then jobs.crawl_progress(${j.workspaceId},${j.id}) end`,
  reason: j.reason,
  auditId: sql<AuditId | null>`case when ${j.status}='completed' then ${j.resultId} end`,
}
export async function cancelAudit(tx: Tx, s: Scope, operationId: OperationId) {
  const result = await tx.execute(sql`SELECT jobs.cancel_audit(${s.site},${operationId}) AS accepted`)
  return result.rows[0]?.accepted === true
}
export async function recent(tx: Tx, s: Scope, operationId?: OperationId) {
  const rows = await tx
    .select(jobColumns)
    .from(j)
    .where(and(eq(j.workspaceId, s.site), operationId ? eq(j.id, operationId) : undefined))
    .orderBy(desc(j.createdAt), desc(j.id))
    .limit(operationId ? 1 : 50)
  return rows satisfies Operation[]
}
// Project only the same public fields used by summary() and recent().
// Both subqueries execute under the current site's RLS binding.
function named(columns: Record<string, SQLWrapper>) {
  return sql.join(
    Object.entries(columns).map(([field, column]) => sql`${column} AS ${sql.identifier(field)}`),
    sql`, `,
  )
}
const summaryFields = named(summaryColumns)
const jobFields = named(jobColumns)
const siteId = sql.placeholder('site')
const overviewQuery = sql`(WITH recent AS MATERIALIZED (
    SELECT ${jobFields} FROM ${j} WHERE ${j.workspaceId}=${siteId}
    ORDER BY ${j.createdAt} DESC,${j.id} DESC LIMIT 50
  ), totals AS MATERIALIZED (
    SELECT ${j.status} AS state,count(*) AS n FROM ${j}
    WHERE ${j.workspaceId}=${siteId} AND (SELECT count(*)=50 FROM recent) GROUP BY ${j.status}
  ), receipt AS MATERIALIZED (
    SELECT data.received_audits(${siteId}) AS ids
  ), latest AS (
    -- The singleton array favors the ordered index even before ANALYZE.
    -- A bitmap scan would recheck publication rights for the entire history.
    SELECT ${summaryFields} FROM ${a} WHERE ${a.workspaceId}=ANY(ARRAY[${siteId}::uuid])
    ORDER BY ${a.checkedAt} DESC NULLS LAST,${a.revision} DESC NULLS LAST LIMIT 1
  )
  SELECT ${workspaces.origin},${workspaces.offline},${workspaces.displayName} AS "displayName",
    ${workspaces.pageLimit} AS "pageLimit",${workspaces}.overview_hidden AS "overviewHidden",
    app.preferences(${siteId})->'canManage' AS "canManage",
    CASE WHEN ${workspaces.origin} IS NULL THEN false ELSE app.http_ready(${siteId}) END AS "httpReady",
    app.module_settings(${siteId}) AS features,data.site_indicators(${siteId}) AS indicators,
    billing.compute_rates() AS rates, app.lab_pages(${siteId}) AS sample,
    billing.free_audit_pages(${workspaces.organizationId}) AS free,
    NULLIF((SELECT ids FROM receipt),'{}'::uuid[]) AS "receivedAudits",
    -- Most new customers cannot see a single earlier audit. Skip the
    -- historical RLS scan unless a visible operation was published.
    CASE WHEN EXISTS(SELECT FROM recent WHERE status='completed')
           OR EXISTS(SELECT FROM totals WHERE state='completed')
           OR (SELECT cardinality(ids)>0 FROM receipt)
      THEN (SELECT (to_jsonb(latest)-'captureInfo') || coalesce(latest."captureInfo",'{}'::jsonb) FROM latest) END AS latest,
    coalesce((SELECT json_agg(r ORDER BY r."createdAt" DESC,r."operationId" DESC) FROM recent r),'[]'::json) AS operations,
    (SELECT json_object_agg(state,n) FROM totals) AS counts
  FROM ${workspaces} WHERE ${workspaces.id}=${siteId}) AS overview`

// Crawl prices of the overview, all null without an active price version.
function crawlPrices(value: unknown, sample: unknown) {
  const rates = ComputeRates.nullable().parse(value)
  return {
    crawlCentsPer1000Pages: rates?.pagesPer1000 ?? null,
    renderedCentsPer1000Pages: rates?.renderedPer1000 ?? null,
    lighthouseCentsPer100Urls: rates?.lighthousePer100 ?? null,
    crawlPriceVersion: rates?.version ?? null,
    ...(rates && { lighthousePageLimit: sample }),
  }
}
export async function overview(tx: Tx, s: Scope) {
  // Keep the statement unnamed. A generic plan cached on an empty installation
  // can keep checking publication rights for every audit as the history grows.
  const [record] = await tx
    .select({ value: sql<Record<string, unknown>>`row_to_json(overview)` })
    .from(overviewQuery)
    .execute({ site: s.site })
  return overviewRow(s, record?.value)
}

export async function overviews(tx: Tx, scopes: Scope[]) {
  if (!scopes.length) return []
  const { rows } = await tx.execute<{ site: string; stamp: string; value: Record<string, unknown> }>(
    sql`SELECT site,stamp,card || CASE WHEN activity THEN
      app.dashboard_activity(site,org,person,stamp,card->>'receivedAudits' IS NOT NULL)
      ELSE '{"operations":[],"latest":null,"counts":null}'::jsonb END AS value
      FROM app.dashboard_sites()`,
  )
  const bySite = new Map(rows.map((row) => [row.site, row]))
  return scopes.map((s) => {
    const row = bySite.get(s.site)
    if (row?.stamp !== s.stamp) throw new StorageError('forbidden')
    return overviewRow(s, row.value)
  })
}

function overviewRow(s: Scope, row: Record<string, unknown> | undefined) {
  if (!row?.features) throw new StorageError('forbidden')
  const features = Modules.parse(row.features)
  if (features.workspaceId !== s.site) throw new StorageError('forbidden')
  return {
    ...site(s),
    modules: features.installation.filter((f) => features.organization.includes(f)),
    ...(features.owner ? { canAddSite: true as const } : {}),
    ...(row.indicators ? { indicators: SiteIndicators.parse(row.indicators) } : {}),
    ...(Array.isArray(row.overviewHidden) && row.overviewHidden.length
      ? { overviewHidden: OverviewAreas.parse(row.overviewHidden) }
      : {}),
    ...(row.canManage === true && s.writable ? { canManage: true as const } : {}),
    ...(row.receivedAudits ? { receivedAudits: row.receivedAudits } : {}),
    origin: row.origin,
    httpReady: row.httpReady,
    ...(row.offline ? { offline: true as const } : {}),
    ...(row.displayName ? { displayName: row.displayName } : {}),
    ...(row.pageLimit !== defaultPageLimit ? { pageLimit: row.pageLimit } : {}),
    // The active price of our own computing. Null: crawls are free here (compute_price.sql).
    ...crawlPrices(row.rates, row.sample),
    ...(row.free ? { freeAuditPages: row.free } : {}),
    latest: row.latest,
    operations: row.operations,
    ...(row.counts ? { counts: row.counts } : {}),
  }
}

// Merge at most one page per authorized workspace. Each statement still
// runs under that workspace's ordinary RLS policy, including customer changes.
export async function operationWindow(tx: Tx, s: Scope, query: JobQuery) {
  const term = query.term
  const filters = and(
    eq(j.workspaceId, s.site),
    query.status ? eq(j.status, query.status) : undefined,
    term
      ? sql`${searchPosition(sql`concat_ws(' ',${j.id}::text,${s.organization}::text,${s.domain}::text,${workspaces.displayName},'Site Audit')`, term)}>0`
      : undefined,
  )
  const priority = query.history
    ? sql`0::integer`
    : sql`case when ${j.status} in ('blocked','unresolved','failed','acceptance_unknown') then 1 else 0 end`
  const [direction, rank, created, id] = query.cursor?.split('.') ?? []
  const preceding = direction === 'before'
  const order = preceding ? asc : desc
  const tuple = sql`(${priority},${j.createdAt},${j.id})`
  const edge = sql`(${Number(rank)}::integer,${Number(created)}::bigint,${id}::uuid)`
  const inside = query.cursor ? (preceding ? sql`${tuple}>${edge}` : sql`${tuple}<${edge}`) : undefined
  const joined = eq(workspaces.id, j.workspaceId)
  const [result] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(j)
    .innerJoin(workspaces, joined)
    .where(filters)
  const rows = result?.total
    ? await tx
        .select({ operation: jobColumns, priority: sql<number>`${priority}` })
        .from(j)
        .innerJoin(workspaces, joined)
        .where(and(filters, inside))
        .orderBy(order(priority), order(j.createdAt), order(j.id))
        .limit(jobsPerPage + 1)
    : []
  return { total: result?.total ?? 0, rows }
}
