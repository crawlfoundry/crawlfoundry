import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { BenchmarkState, PageProfile } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { samePlace, type Subject } from './serp-lookups.ts'

// The own page against the first results of a stored result page (serp_benchmarks.sql). The web
// server orders and reads it, the worker opens the pages: take, continue before every request, finish.

type Order = {
  lookup: string | null
  keyword: string | null
  measuredAt: number
  url: string | null
  position: number | null
  pages: { position: number; host: string; url: string | null }[]
  again: boolean
}
export async function start(tx: Tx, s: Scope, o: Order) {
  const { rows } =
    await tx.execute(sql`SELECT data.start_serp_benchmark(${s.site},${o.lookup}::uuid,${o.keyword}::uuid,
      ${o.measuredAt}::bigint,${o.url},${o.position}::integer,${JSON.stringify(o.pages)}::jsonb,${o.again}) AS value`)
  return z
    .union([
      z.strictObject({ id: z.uuid(), known: z.boolean() }),
      z.strictObject({
        error: z.enum(['rate_limited', 'limit_reached', 'unavailable', 'not_configured']),
      }),
    ])
    .parse(rows[0]?.value)
}

const at = z.coerce.number()
const Row = z.object({
  id: z.uuid(),
  state: BenchmarkState,
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  device: z.enum(['mobile', 'desktop']),
  location: z.string(),
  lookup: z.uuid().nullable(),
  keyword: z.uuid().nullable(),
  measuredAt: at,
  startedAt: at,
  finishedAt: at.nullable(),
  url: z.string().nullable(),
  position: z.int().nullable(),
  done: z.int(),
  total: z.int(),
})
export type BenchmarkRow = z.infer<typeof Row>
const columns = sql`b.id,b.state,b.phrase,b.market,b.language,b.device,b.location,b.lookup_id AS lookup,
  b.keyword_id AS keyword,b.measured_at AS "measuredAt",b.created_at AS "startedAt",b.finished_at AS "finishedAt",
  b.own_url AS url,b.own_position AS position,
  (SELECT count(*)::int FROM data.serp_benchmark_page p WHERE p.benchmark_id=b.id AND p.checked_at IS NOT NULL) AS done,
  (SELECT count(*)::int FROM data.serp_benchmark_page p WHERE p.benchmark_id=b.id) AS total`
// Newest first. own: only those with a page of the website.
export async function list(
  tx: Tx,
  s: Scope,
  {
    lookup = null,
    keyword = null,
    own = false,
  }: { lookup?: string | null; keyword?: string | null; own?: boolean },
  { limit, offset }: { limit: number; offset: number },
) {
  const where = sql`b.workspace_id=${s.site} AND (${lookup}::uuid IS NULL OR b.lookup_id=${lookup}::uuid)
    AND (${keyword}::uuid IS NULL OR b.keyword_id=${keyword}::uuid) AND (NOT ${own} OR b.own_url IS NOT NULL)`
  const { rows } = await tx.execute(sql`SELECT ${columns} FROM data.serp_benchmark b WHERE ${where}
    ORDER BY b.created_at DESC,b.id LIMIT ${limit} OFFSET ${offset}`)
  const all = await tx.execute(
    sql`SELECT count(*)::int AS total FROM data.serp_benchmark b WHERE ${where}`,
  )
  return {
    total: z.object({ total: z.int() }).parse(all.rows[0]).total,
    rows: z.array(Row).parse(rows),
  }
}
// The newest comparison of an own page with the results of a phrase in one place, of a looked-up
// page or of the saved keyword. With any also one that has no own page.
export async function newest(
  tx: Tx,
  s: Scope,
  { normalized, place }: Subject,
  keyword: string | null,
  any = false,
) {
  const { rows } =
    await tx.execute(sql`SELECT b.id FROM data.serp_benchmark b WHERE b.workspace_id=${s.site}
    AND (b.keyword_id=${keyword}::uuid OR b.lookup_id IN (SELECT l.id FROM data.serp_lookup l
      WHERE l.workspace_id=${s.site} AND l.normalized=${normalized} AND ${samePlace(place, 'l')}))
    AND (${any} OR b.own_url IS NOT NULL) ORDER BY b.created_at DESC,b.id LIMIT 1`)
  return z.object({ id: z.uuid() }).optional().parse(rows[0])?.id
}
const Page = z.object({
  place: z.int(),
  position: z.int().nullable(),
  host: z.string(),
  url: z.string().nullable(),
  state: z.enum(['waiting', 'read', 'unreachable']),
  reason: LinkCheckReason.nullable(),
  facts: PageProfile.nullable(),
})
export type BenchmarkPage = z.infer<typeof Page>
// The own page first if there is one, then the others by place.
export async function get(tx: Tx, s: Scope, id: string) {
  const { rows } = await tx.execute(
    sql`SELECT ${columns} FROM data.serp_benchmark b WHERE b.workspace_id=${s.site} AND b.id=${id}`,
  )
  const found = Row.optional().parse(rows[0])
  if (!found) return undefined
  const pages = await tx.execute(sql`SELECT p.place,p.position,p.host,p.url,
      CASE p.state WHEN 'reading' THEN 'waiting' ELSE p.state END AS state,p.reason,p.facts
    FROM data.serp_benchmark_page p WHERE p.benchmark_id=${id} ORDER BY p.place`)
  return { ...found, pages: z.array(Page).parse(pages.rows) }
}

const Ticket = z.strictObject({
  benchmark: z.uuid(),
  place: z.int().min(0),
  attempt: z.int().positive(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  url: z.string(),
})
export type BenchmarkTicket = z.infer<typeof Ticket>
export type PageFinding = {
  reason: LinkCheckReason | null
  status: number | null
  facts: PageProfile | null
}
// `at` replaces the clock of the database in tests.
export function take(db: Database, at?: number) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.take_serp_benchmark(${at ?? null}::bigint) AS value`,
    )
    return Ticket.nullable().parse(rows[0]?.value)
  })
}
export function active(db: Database, { benchmark, place }: BenchmarkTicket) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.continue_serp_benchmark(${benchmark},${place}) AS ok`,
    )
    return rows[0]?.ok === true
  })
}
export function finish(
  db: Database,
  { benchmark, place, attempt }: BenchmarkTicket,
  found: PageFinding,
  again: boolean,
  at?: number,
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.finish_serp_benchmark(${benchmark},${place},${attempt},${JSON.stringify(found)}::jsonb,
        ${again},${at ?? null}::bigint) AS ok`,
    )
    return rows[0]?.ok === true
  })
}
