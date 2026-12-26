import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, Site, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  IndexExport,
  IndexPageDetail,
  IndexPageList,
  IndexState,
  IndexStatus,
  indexCheckLimit,
  type IndexCommand,
  type IndexExportQuery,
  type IndexPageQuery,
  type IndexPageRequest,
} from '@crawlfoundry/contracts/index-monitor'
import { IndexObservation } from '@crawlfoundry/contracts/google'
import { identifier, type Database, type Tx } from './connection.ts'
import type { Scope } from './access.ts'

// The watch of a website in the Google index (index_monitor.sql). The web server asks
// Google and reads the search data, the worker reads the sitemap. Both work without a
// session: take, continue while requests are open, finish.

export async function state(tx: Tx, s: Scope, source: string) {
  const result = await tx.execute(sql`SELECT data.index_state(${s.site},${source}) AS value`)
  return IndexState.pick({ watch: true, offer: true }).nullable().parse(result.rows[0]?.value)
}
export async function pages(tx: Tx, s: Scope, { source, ...query }: IndexPageQuery) {
  const result = await tx.execute(
    sql`SELECT data.index_pages(${s.site},${source},${JSON.stringify(query)}::jsonb) AS value`,
  )
  return IndexPageList.omit({ workspaceId: true }).nullable().parse(result.rows[0]?.value)
}
export async function rows(tx: Tx, s: Scope, { source, filter, after }: IndexExportQuery) {
  const result = await tx.execute(
    sql`SELECT data.index_rows(${s.site},${source},${JSON.stringify(filter)}::jsonb,${after}) AS value`,
  )
  return IndexExport.omit({ workspaceId: true }).nullable().parse(result.rows[0]?.value)
}
export async function page(tx: Tx, s: Scope, { source, page }: IndexPageRequest) {
  const result = await tx.execute(
    sql`SELECT data.index_page_detail(${s.site},${source},${page}) AS value`,
  )
  return IndexPageDetail.omit({ workspaceId: true }).nullable().parse(result.rows[0]?.value)
}
export async function command(tx: Tx, s: Scope, { source, action }: IndexCommand) {
  const result = await tx.execute(sql`SELECT data.command_index(${s.site},${source},${action}) AS value`)
  return z.enum(['ok', 'conflict']).parse(result.rows[0]?.value)
}

// The stored number of a status is its position in the contract, starting at 1.
const Reading = z.strictObject({
  state: z.int().min(1).max(IndexStatus.options.length),
  crawledAt: z.int().positive().nullable(),
  canonical: z.string().min(8).max(1100).nullable(),
})
export type Reading = z.infer<typeof Reading>
const PathReading = Reading.extend({ path: z.string(), observation: IndexObservation.optional() })
const PageReading = Reading.partial().extend({ id: z.int().positive() })
export type PageReading = z.infer<typeof PageReading>

// Every request a person starts counts against the property, all or none of them.
export async function reserve(tx: Tx, s: Scope, source: string, stamp: string, wanted: number) {
  const result = await tx.execute(
    sql`SELECT data.reserve_index_check(${s.site},${source},${stamp},${wanted}) AS value`,
  )
  return z.enum(['ok', 'quota', 'gone']).parse(result.rows[0]?.value)
}
export async function save(
  tx: Tx,
  s: Scope,
  source: string,
  stamp: string,
  items: z.infer<typeof PathReading>[],
) {
  const body = JSON.stringify(z.array(PathReading).max(indexCheckLimit).parse(items))
  const result = await tx.execute(
    sql`SELECT data.save_index_check(${s.site},${source},${stamp},${body}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

const stamp = z.string().regex(/^[0-9a-f]{64}$/)
export const Ticket = z.strictObject({
  monitor: z.int().positive(),
  provider: z.literal('gsc'),
  target: z.string().min(1).max(500),
  stamp,
  identity: z.strictObject({
    site: WorkspaceId,
    org: OrganizationId,
    customer: z.uuid(),
    domain: Site.shape.domain,
    // The manager who owns the Google account.
    actor: identifier,
  }),
  google: z.strictObject({ id: z.uuid(), sealed: z.string() }),
})
export type Ticket = z.infer<typeof Ticket>
export const Batch = Ticket.extend({
  lease: z.uuid(),
  pages: z
    .array(z.strictObject({ id: z.int().positive(), path: z.string() }))
    .min(1)
    .max(indexCheckLimit),
})
export type Batch = z.infer<typeof Batch>
export type Issue = 'quota' | 'access' | 'property' | 'unavailable'

// `at` replaces the clock of the database in tests.
export function takeBatch(db: Database, at?: number) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT data.take_index_batch(${at ?? null}::bigint) AS value`)
    return Batch.nullable().parse(result.rows[0]?.value)
  })
}
export function active(db: Database, ticket: Ticket & { lease?: string }) {
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.continue_index(${ticket.monitor},${ticket.lease ?? null},${ticket.stamp}) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
export function finishBatch(
  db: Database,
  batch: Batch,
  items: PageReading[],
  issue: Issue | null,
  at?: number,
) {
  const body = JSON.stringify(z.array(PageReading).max(indexCheckLimit).parse(items))
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.finish_index_batch(${batch.monitor},${batch.lease},${batch.stamp},${body}::jsonb,${issue},${at ?? null}::bigint) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
export function takeSearch(db: Database, at?: number) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT data.take_index_search(${at ?? null}::bigint) AS value`)
    return Ticket.nullable().parse(result.rows[0]?.value)
  })
}
export type SearchPages = {
  pages: Map<string, { clicks: number; impressions: number }>
  complete: boolean
}
// Three parameters instead of one per row keep a list of 50,000 pages one statement.
export function finishSearch(db: Database, ticket: Ticket, found: SearchPages, at?: number) {
  const values = [...found.pages.values()]
  const paths = sql.param([...found.pages.keys()])
  const clicks = sql.param(values.map((row) => row.clicks))
  const impressions = sql.param(values.map((row) => row.impressions))
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.finish_index_search(${ticket.monitor},${ticket.stamp},${paths}::text[],${clicks}::int[],${impressions}::int[],${found.complete},${at ?? null}::bigint) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}

export const ListTicket = z.strictObject({
  monitor: z.int().positive(),
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  origin: z.string().regex(/^https:\/\/[a-z0-9.-]+$/),
  stamp,
})
export type ListTicket = z.infer<typeof ListTicket>
export function takeList(db: Database, at?: number) {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT data.take_index_list(${at ?? null}::bigint) AS value`)
    return ListTicket.nullable().parse(result.rows[0]?.value)
  })
}
export function listActive(db: Database, ticket: ListTicket) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.continue_index_list(${ticket.monitor},${ticket.stamp}) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
// Pages of the sitemap with the time of their last change, if the sitemap names one.
export type Sitemap = { pages: Map<string, number | null>; complete: boolean }
export function finishList(db: Database, ticket: ListTicket, found: Sitemap | null, at?: number) {
  const paths = sql.param(found && [...found.pages.keys()])
  const modified = sql.param(found && [...found.pages.values()])
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.finish_index_list(${ticket.monitor},${ticket.stamp},${paths}::text[],${modified}::bigint[],${found?.complete ?? false},${at ?? null}::bigint) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
