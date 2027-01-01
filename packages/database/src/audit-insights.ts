import { and, eq, inArray, sql } from 'drizzle-orm'
import { files } from './history.ts'
import { results, operations, pages, urls } from './schema.ts'
import { linkHosts } from './audit-reader.ts'
import { captureInfo, hasDetails, retention, withOrigin } from './audit.ts'
import { z } from 'zod'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import {
  AuditTotals,
  DirectoryWindow,
  InventoryStats,
  LinkChangeWindow,
  Route,
  LinkInsight,
  LinkWindow,
  PageInsight,
  PageTitles,
  type AuditInsightQuery,
  type RunSnapshot,
} from '@crawlfoundry/contracts/audit-insights'
import { Rule, ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { pageSizes } from '@crawlfoundry/contracts/agent/common'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const errors = Rule.options.filter((rule) => ruleSeverity(rule) === 'error')
// The session projection only compares two bounded local exports. URL and
// page policies independently enforce the active workspace and expiry.
export function selection(tx: Tx, s: Scope, before: AuditId, after: AuditId) {
  return tx
    .select({ auditId: pages.auditId, urlId: pages.urlId, path: urls.path })
    .from(pages)
    .innerJoin(urls, and(eq(urls.workspaceId, pages.workspaceId), eq(urls.id, pages.urlId)))
    .where(and(eq(pages.workspaceId, s.site), inArray(pages.auditId, [before, after])))
    .orderBy(urls.path)
    .limit(51)
}

export async function overview(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(
    sql`SELECT data.insight_overview(${s.site},${id},ARRAY[${sql.join(
      errors.map((rule) => sql`${rule}`),
      sql`,`,
    )}]::text[]) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : AuditTotals.parse(value)
}

// Read the same public fields as an individual run. No raw job inputs or
// evidence excerpts are returned while browsing the history table.
export async function runs(tx: Tx, s: Scope, ids: AuditId[]): Promise<RunSnapshot[]> {
  const rows = await tx
    .select({
      auditId: results.id,
      operationId: operations.id,
      source: results.source,
      captureInfo,
      checkedAt: results.checkedAt,
      pagesChecked: results.pagesChecked,
      pageLimit: results.pageLimit,
      findingCount: results.findingCount,
      warningCount: results.warningCount,
      coverage: results.coverage,
      available: hasDetails,
      retention,
    })
    .from(results)
    .innerJoin(
      operations,
      and(eq(operations.workspaceId, results.workspaceId), eq(operations.resultId, results.id)),
    )
    .where(and(eq(results.workspaceId, s.site), inArray(results.id, ids)))
  return rows.map(withOrigin)
}

const ordinal = z.int().nonnegative()
// One window holds the rows chosen with `resize`, twenty for the app.
const linkWindow = LinkWindow.extend({ rows: z.array(LinkInsight).max(pageSizes.api.most) })
const changeWindow = LinkChangeWindow.extend({
  rows: z.array(LinkChangeWindow.shape.rows.element).max(pageSizes.api.most),
})
export async function resize(tx: Tx, rows: number) {
  await tx.execute(sql`SELECT set_config('cf.window',${String(rows)},true)`)
}
const windowSchema = z.strictObject({
  total: z.int().nonnegative(),
  stats: InventoryStats,
  rows: z.array(PageInsight.omit({ graph: true }).extend({ ordinal })).max(pageSizes.api.most),
})
const rowsSchema = windowSchema.omit({ stats: true })
export async function inventoryRows(
  tx: Tx,
  s: Scope,
  id: AuditId,
  filter: Extract<AuditInsightQuery, { part: 'inventory' }>,
) {
  const { rows } =
    await tx.execute(sql`SELECT data.inventory_rows(${s.site},${id},${filter.kind ?? 'all'},
    ${filter.order ?? 'path'},${filter.direction === 'desc'},${Number(filter.page ?? 1)},${filter.structure ?? 'all'},
    ${filter.term ?? null},${filter.criterion ?? null},${filter.folder ?? null},${filter.markupType ?? null}) AS value`)
  return rows[0]?.value == null ? undefined : rowsSchema.parse(rows[0].value)
}
// Keep bulky observations inside the existing, permission-checked inventory window.
export async function priorityRows(tx: Tx, s: Scope, id: AuditId, page: number) {
  const { rows } = await tx.execute(sql`
    SELECT (p->>'ordinal')::int AS ordinal, p->>'urlId' AS "urlId", p->>'path' AS path,
      (p->>'status')::int AS status,
      (p#>>'{facts,noindex}')::boolean AS noindex, p#>>'{facts,technical,canonical}' AS canonical,
      (p#>>'{facts,technical,response,ttfb}')::int AS ttfb,
      coalesce(p->'facts' ? 'renderFailure' OR
        p#>'{facts,render}' ?| ARRAY['failure','deadline','redirect'],false) AS failed,
      coalesce(p#>'{facts,relations,peers}','[]'::jsonb) AS peers, p->'issues' AS issues
    FROM jsonb_array_elements(data.inventory_rows(${s.site},${id},'all','path',false,
      ${page}::int,'all',NULL,NULL,NULL,NULL)->'rows') p`)
  return rows
}

// The file reader covers fifty source pages. Project only identities, never anchor text.
export async function navigation(tx: Tx, s: Scope, id: AuditId, start: number) {
  const { rows } = await tx.execute<{ source: UrlId; target: UrlId }>(sql`
    SELECT DISTINCT e#>>'{source,urlId}' AS source,e#>>'{target,urlId}' AS target
    FROM jsonb_array_elements(data.links_from(${s.site},${id},${start}::int,'navigation','all')->'rows') e`)
  return rows
}

export async function inventory(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: Extract<AuditInsightQuery, { part: 'inventory' | 'page' }>,
) {
  const focus = query.part === 'page' ? query.focus : null
  const filter = query.part === 'inventory' ? query : { part: 'inventory' as const }
  if (filter.structure === 'fields' && !files.includes('structured_profiles.sql')) return undefined
  const result =
    await tx.execute(sql`SELECT data.insight_inventory(${s.site},${id},${focus},${filter.kind ?? 'all'},${filter.order ?? 'path'},
    ${filter.direction === 'desc'},${Number(filter.page ?? 1)},${filter.structure ?? 'all'},${filter.term ?? null},
    ${filter.criterion ?? null},${filter.folder ?? null},false,${filter.markupType ?? null}::text) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : windowSchema.parse(value)
}

export async function directories(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: Extract<AuditInsightQuery, { part: 'directories' }>,
) {
  if (query.structure === 'fields' && !files.includes('structured_profiles.sql')) return undefined
  const result =
    await tx.execute(sql`SELECT data.insight_inventory(${s.site},${id},NULL,${query.kind ?? 'all'},'path',true,
    ${Number(query.page ?? 1)},${query.structure ?? 'all'},${query.term ?? null},${query.criterion ?? null},NULL,true,
    ${query.markupType ?? null}::text) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : DirectoryWindow.parse(value)
}

export async function linkChanges(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: Extract<AuditInsightQuery, { part: 'linkChanges' }>,
) {
  const result =
    await tx.execute(sql`SELECT data.insight_link_changes(${s.site},${id},${query.before},${query.state ?? null},
    ${Number(query.page ?? 1)},${query.term ?? null}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : changeWindow.parse(value)
}

export async function titles(tx: Tx, s: Scope, id: AuditId, urls: UrlId[]) {
  const result = await tx.execute(
    sql`SELECT data.insight_titles(${s.site},${id},ARRAY[${sql.join(
      urls.map((url) => sql`${url}`),
      sql`,`,
    )}]::uuid[]) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : PageTitles.parse(value)
}

export async function route(tx: Tx, s: Scope, id: AuditId, ordinals: number[]) {
  if (!ordinals.length || ordinals.length > 24) return null
  const result = await tx.execute(
    sql`SELECT data.insight_route(${s.site},${id},ARRAY[${sql.join(
      ordinals.map((i) => sql`${i}`),
      sql`,`,
    )}]::int[]) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) return null
  const paths = Route.parse(value)
  return paths.length === ordinals.length ? paths : null
}

// Distinct other targets per source page, sorted, the content subset and one
// direct link weight per target. Eligible pages may receive relative authority.
// Never more than 500000 logical links or 10000 pages. Overflow means unknown.
export const reachSchema = z.union([
  z.strictObject({ overflow: z.literal(true) }),
  z.strictObject({
    overflow: z.literal(false),
    links: z
      .array(
        z
          .tuple([
            ordinal,
            z.array(ordinal),
            z.array(ordinal),
            z.array(z.number().nonnegative().max(10)),
          ])
          .refine(([, targets, , weights]) => weights.length === targets.length),
      )
      .max(10000),
    listed: z.array(ordinal).max(10000),
    eligible: z.array(ordinal).max(10000),
    sitemap: z.boolean(),
  }),
])
export async function reach(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(sql`SELECT data.insight_reach(${s.site},${id}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) return undefined
  const parsed = reachSchema.parse(value)
  return parsed.overflow ? null : parsed
}

// Link metrics stored at publication (audit_link_metrics.sql). missing: an
// older run, read the network with reach(). overflow: too large to analyze.
// Rows: [ordinal, depth, sources, destinations, contentSources, authority in
// tenths, listed]. trail: the stored click path to the requested ordinal.
const metricRow = z.tuple([
  ordinal,
  ordinal.nullable(),
  ordinal,
  ordinal,
  ordinal,
  z.int().min(0).max(1000).nullable(),
  z.boolean(),
])
export const metricsSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('missing') }),
  z.strictObject({ state: z.literal('overflow') }),
  z.strictObject({
    state: z.literal('stored'),
    sitemap: z.boolean(),
    rows: z.array(metricRow).max(10000),
    trail: z.array(ordinal).max(25).nullable(),
  }),
])
export type StoredMetrics = Extract<z.infer<typeof metricsSchema>, { state: 'stored' }>
export async function linkMetrics(
  tx: Tx,
  s: Scope,
  id: AuditId,
  ordinals: number[] | null,
  trail: number | null = null,
) {
  const list =
    ordinals === null
      ? sql`NULL::int[]`
      : ordinals.length
        ? sql`ARRAY[${sql.join(
            ordinals.map((i) => sql`${i}`),
            sql`,`,
          )}]::int[]`
        : sql`'{}'::int[]`
  const result = await tx.execute(
    sql`SELECT data.insight_link_metrics(${s.site},${id},${list},${trail}::int) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : metricsSchema.parse(value)
}

export async function links(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: Extract<AuditInsightQuery, { part: 'links' }>,
) {
  const result =
    await tx.execute(sql`SELECT data.insight_links(${s.site},${id},${query.focus ?? null},${query.side ?? null},
    ${query.area ?? null},${query.rel ?? 'all'},${Number(query.page ?? 1)},${query.term ?? null}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) return undefined
  const window = linkWindow.parse(value)
  await linkHosts(tx, s, id, window)
  return window
}
