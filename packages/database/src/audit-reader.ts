import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { UrlId, type AuditId } from '@crawlfoundry/contracts/access'
import { AnchorRow } from '@crawlfoundry/contracts/agent/audit'
import { LinkInsight, type LinkFilter } from '@crawlfoundry/contracts/audit-insights'
import { ProofValue, type Placement, type Rule } from '@crawlfoundry/contracts/evidence'
import { ExternalState } from '@crawlfoundry/contracts/external-links'
import { CrawlPath } from '@crawlfoundry/contracts/fetch'
import { pages, urls } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Reads for programs that the app's windows do not cover (audit_reader.sql).
// The size of a window is the one set with auditInsights.resize.

const Anchors = z.strictObject({ total: z.int().nonnegative(), rows: z.array(AnchorRow) })
export async function anchors(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: { target?: UrlId | undefined; term?: string | undefined; page: number },
) {
  const result = await tx.execute(
    sql`SELECT data.insight_anchors(${s.site},${id},${query.target ?? null}::uuid,${query.term ?? null},${query.page}::int) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : Anchors.parse(value)
}

const Proofs = z.strictObject({ total: z.int().nonnegative(), rows: z.array(ProofValue) })
export async function findingWindow(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: { rule: Rule; folder?: string | undefined; page: number },
) {
  const result = await tx.execute(
    sql`SELECT data.finding_window(${s.site},${id},${query.rule},${query.folder ?? null},${query.page}::int) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : Proofs.parse(value)
}

const count = z.int().nonnegative()
export const BrokenLink = z.strictObject({
  urlId: UrlId,
  path: z.string(),
  url: z.string(),
  status: count,
  anchor: z.string().nullable(),
})
export type BrokenLink = z.infer<typeof BrokenLink>
const BrokenLinks = z.record(z.string(), z.strictObject({ total: count, pages: z.array(BrokenLink) }))
// For an error page the pages that link to it, for any other page the error pages it links to.
export async function brokenLinks(tx: Tx, s: Scope, id: AuditId, pages: readonly UrlId[], most: number) {
  if (!pages.length) return {}
  const { rows } = await tx.execute(
    sql`SELECT data.broken_links(${s.site},${id},${'{' + pages.join(',') + '}'}::uuid[],${most}::int) AS value`,
  )
  return BrokenLinks.parse(rows[0]?.value ?? {})
}
const External = z.strictObject({
  total: count,
  domains: count,
  states: z.array(count).length(ExternalState.options.length),
  rows: z.array(
    z.strictObject({
      url: z.string(),
      state: count.transform((index) => ExternalState.options[index] ?? 'unchecked'),
      status: count.nullable(),
      pages: count,
      // Positions of the linking pages as pairs of first and last.
      ranges: z.array(count),
    }),
  ),
})
export async function external(
  tx: Tx,
  s: Scope,
  id: AuditId,
  query: {
    url?: string | undefined
    domain?: string | undefined
    state?: ExternalState | undefined
    status?: number | undefined
    term?: string | undefined
    page: number
  },
) {
  const state = query.state && ExternalState.options.indexOf(query.state)
  const result = await tx.execute(
    sql`SELECT data.external_links(${s.site},${id},${JSON.stringify({ ...query, state })}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : External.parse(value)
}

// Every link in crawl order, some linking pages at a time. `next` starts the next step.
export const LinkStep = z.strictObject({
  next: count.nullable(),
  rows: z.array(
    LinkInsight.pick({ anchor: true, placement: true, flags: true, status: true, count: true }).extend({
      source: CrawlPath,
      target: CrawlPath,
    }),
  ),
})
export async function linksFrom(
  tx: Tx,
  s: Scope,
  id: AuditId,
  start: number,
  query: { placement?: Placement | undefined; rel: Exclude<LinkFilter, 'weak'> },
) {
  const result = await tx.execute(
    sql`SELECT data.links_from(${s.site},${id},${start}::int,${query.placement ?? null},${query.rel}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? undefined : LinkStep.parse(value)
}

// The page of a run by its ID or at one of these paths, the first match in the given
// order. A named host reads pages of that host, otherwise those of the run's own origin.
export async function pageOf(
  tx: Tx,
  s: Scope,
  id: AuditId,
  place: { urlId: UrlId } | { paths: readonly string[]; host: string | null },
) {
  const rows = await tx
    .select({ urlId: pages.urlId, path: urls.path })
    .from(pages)
    .innerJoin(
      urls,
      and(
        eq(pages.workspaceId, s.site),
        eq(pages.auditId, id),
        eq(urls.workspaceId, pages.workspaceId),
        eq(urls.id, pages.urlId),
      ),
    )
    .where(
      'urlId' in place
        ? eq(pages.urlId, place.urlId)
        : and(
            inArray(urls.path, [...place.paths]),
            place.host === null
              ? eq(urls.host, 0)
              : sql`${urls.host}=(SELECT h.id FROM data.site_host h
                  WHERE h.workspace_id=${s.site} AND h.name=${place.host})`,
          ),
    )
  return 'urlId' in place
    ? rows[0]
    : place.paths.flatMap((path) => rows.find((row) => row.path === path) ?? [])[0]
}

// Addresses of checked pages by their position in the run.
export async function addressesOf(tx: Tx, s: Scope, id: AuditId, ordinals: readonly number[]) {
  if (!ordinals.length) return new Map<number, { urlId: UrlId; path: string }>()
  const list = '{' + ordinals.join(',') + '}'
  const { rows } = await tx.execute<{ ordinal: number; url_id: UrlId; path: string }>(
    sql`SELECT ordinal,url_id,path FROM data.audit_addresses(${s.site},${id},${list}::int[])`,
  )
  return new Map(rows.map(({ ordinal, url_id: urlId, path }) => [ordinal, { urlId, path }]))
}
